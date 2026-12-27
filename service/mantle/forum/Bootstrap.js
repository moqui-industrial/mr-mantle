/* Disabled-site, checkpointed legacy metadata conversion. Each root is its own transaction. */
const F = 'mantle.forum.',
    E = 'mantle.party.communication.'
const { checkedFind: find, checkedOne: one } = ec.resource.script('component://framework/service/org/moqui/ScriptLib.js')
const create = (n, p) => {
    const v = ec.entity.makeValue(n)
    for (const [k, x] of Object.entries(p)) v.set(k, x)
    v.create()
    return v
}
const update = (v, p) => {
    // a job's status moves along its flow, as every forum write does (ForumCore.js checkStatusMove)
    ec.resource
        .script('component://mr-mantle/service/mantle/forum/ForumCore.js')
        .checkStatusMove(v, p)
    for (const [k, x] of Object.entries(p)) v.set(k, x)
    v.update()
}
function root(p) {
    const run = one(F + 'ForumJobRun', { forumJobRunId: p.runId })
    if (!run) return {}
    const config = JSON.parse(run.checkpoint),
        category = one(F + 'ForumCategory', {
            contactListId: config.contactListId,
        })
    if (category?.statusId === 'FcsPublished')
        throw new Error('Conversion requires a disabled category')
    const root = one(E + 'CommunicationEvent', {
        communicationEventId: p.rootCommEventId,
    })
    if (!root || root.contactListId !== config.contactListId)
        throw new Error('Conversion root is not in its category')
    let topic = find(F + 'ForumTopic', { rootCommEventId: p.rootCommEventId })
        .forUpdate(true)
        .one()
    if (!topic)
        topic = create(F + 'ForumTopic', {
            rootCommEventId: p.rootCommEventId,
            siteId: category?.siteId || null,
            contactListId: config.contactListId,
            kindCode: 'category',
            revision: 1,
            nextOrdinal: 1,
            visiblePostCount: 0,
        })
    if (
        one(F + 'ForumJobItem', { forumJobRunId: p.runId, itemId: p.rootCommEventId })
            ?.statusId === 'FjiComplete'
    )
        return { alreadyComplete: true }
    const cf = ec.entity.conditionFactory,
        events = [],
        condition = cf.makeCondition(
            [
                cf.makeCondition(
                    'communicationEventId',
                    'equals',
                    p.rootCommEventId,
                ),
                cf.makeCondition(
                    'rootCommEventId',
                    'equals',
                    p.rootCommEventId,
                ),
            ],
            'or',
        )
    // Workers page the source; no public request performs this conversion.
    for (let offset = 0; ; offset += 100) {
        const batch = Array.from(
            find(E + 'CommunicationEvent', {
                contactListId: config.contactListId,
            })
                .condition(condition)
                .orderBy('entryDate,communicationEventId')
                .offset(offset)
                .limit(100)
                .list(),
        )
        events.push(...batch)
        if (batch.length < 100) break
    }
    const states = Array.from(
            find(F + 'ForumPostState', {
                rootCommEventId: p.rootCommEventId,
            }).list(),
        ),
        existing = new Map(states.map((s) => [s.communicationEventId, s]))
    const changes = events.some(
        (e, i) =>
            existing.has(e.communicationEventId) &&
            Number(existing.get(e.communicationEventId).ordinal) !== i + 1,
    )
    if (
        changes &&
        find(F + 'ForumTopicUser', {
            rootCommEventId: p.rootCommEventId,
        }).count() > 0
    )
        throw new Error(
            'Tracking positions need explicit reconciliation before ordinals change',
        )
    if (changes) {
        let temporary = -1
        for (const state of states) update(state, { ordinal: temporary-- })
    }
    let visible = 0,
        lastActivity = root.entryDate
    for (let i = 0; i < events.length; i++) {
        const event = events[i],
            old = existing.get(event.communicationEventId),
            statusId =
                old?.statusId ||
                (event.statusId === 'CeCancelled' ? 'FpsDeleted' : 'FpsApproved')
        if (old) update(old, { ordinal: i + 1 })
        else
            create(F + 'ForumPostState', {
                communicationEventId: event.communicationEventId,
                rootCommEventId: p.rootCommEventId,
                ordinal: i + 1,
                revision: 1,
                approvedRevision: statusId === 'FpsApproved' ? 1 : null,
                statusId,
            })
        if (
            !one(F + 'ForumPostRevision', {
                communicationEventId: event.communicationEventId,
                revision: 1,
            })
        )
            create(F + 'ForumPostRevision', {
                communicationEventId: event.communicationEventId,
                revision: 1,
                sourceFormatCode: 'html',
                sourceText: event.body || '',
                sanitizedBody: StringUtilities.cleanHtml(event.body || ''),
                editorPartyId: event.fromPartyId,
                editedDate: event.entryDate,
                publicHistoryAllowed: 'N',
            })
        if (statusId === 'FpsApproved') {
            visible++
            lastActivity = event.entryDate
        }
    }
    update(topic, {
        siteId: category?.siteId || null,
        contactListId: config.contactListId,
        nextOrdinal: events.length + 1,
        visiblePostCount: visible,
        lastActivity,
        revision: Number(topic.revision) + 1,
    })
    const key = { forumJobRunId: p.runId, itemId: p.rootCommEventId },
        item = one(F + 'ForumJobItem', key)
    item
        ? update(item, {
              statusId: 'FjiComplete',
              errorText: null,
              attempts: Number(item.attempts) + 1,
          })
        : create(F + 'ForumJobItem', { ...key, statusId: 'FjiComplete', attempts: 1 })
    return { postCount: events.length }
}
function dispatch() {
    const failed = []
    for (const run of Array.from(
        find(F + 'ForumJobRun', { jobTypeCode: 'bootstrap', statusId: 'FjrPending' })
            .limit(20)
            .list(),
    )) {
        // One run with a bad checkpoint must not stop the others.
        try {
            dispatchRun(run, failed)
        } catch (e) {
            ec.message.clearErrors()
            ec.logger.error(
                'Forum conversion run ' +
                    run.forumJobRunId +
                    ' could not continue: ' +
                    String(e?.message || e).split('\n')[0],
            )
        }
    }
    return { failedRootIds: failed }
}
function dispatchRun(run, failed) {
    const config = JSON.parse(run.checkpoint)
    let query = find(E + 'CommunicationEvent', {
        contactListId: config.contactListId,
        rootCommEventId: null,
    })
    if (config.after)
        query = query.condition(
            'communicationEventId',
            'greater',
            config.after,
        )
    const roots = Array.from(
        query.orderBy('communicationEventId').limit(10).list(),
    )
    for (const event of roots) {
        const key = { forumJobRunId: run.forumJobRunId, itemId: event.communicationEventId }
        if (one(F + 'ForumJobItem', key)?.statusId === 'FjiComplete') {
            config.after = event.communicationEventId
            continue
        }
        try {
            ec.service
                .sync()
                .throwOnError(true)
                .name('mantle.forum.BootstrapServices.convert#Root')
                .parameters({
                    runId: run.forumJobRunId,
                    rootCommEventId: event.communicationEventId,
                })
                .requireNewTransaction(true)
                .call()
            update(run, { successCount: Number(run.successCount) + 1 })
        } catch (e) {
            ec.message.clearErrors()
            ec.logger.error(
                'Forum conversion failed for root ' +
                    event.communicationEventId +
                    ' in run ' +
                    run.forumJobRunId +
                    ': ' +
                    String(e?.message || e).split('\n')[0],
            )
            const item = one(F + 'ForumJobItem', key)
            item
                ? update(item, {
                      statusId: 'FjiFailed',
                      errorText:
                          'Root conversion failed; inspect correlation log',
                      attempts: Number(item.attempts) + 1,
                  })
                : create(F + 'ForumJobItem', {
                      ...key,
                      statusId: 'FjiFailed',
                      attempts: 1,
                      errorText:
                          'Root conversion failed; inspect correlation log',
                  })
            update(run, { failedCount: Number(run.failedCount) + 1 })
            failed.push(event.communicationEventId)
        }
        config.after = event.communicationEventId
        update(run, { checkpoint: JSON.stringify(config) })
    }
    update(run, { checkpoint: JSON.stringify(config) })
    if (roots.length < 10)
        update(run, {
            statusId: Number(run.failedCount) > 0 ? 'FjrFailed' : 'FjrComplete',
        })
}
function execute(op, p) {
    const was = ec.artifactExecution.disableAuthz()
    try {
        return op === 'root' ? root(p) : dispatch()
    } finally {
        if (!was) ec.artifactExecution.enableAuthz()
    }
}
;({ execute })
