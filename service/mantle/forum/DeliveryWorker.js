/* Item-isolated durable delivery. Workers are internal-only. CC0 plus patent grant.
   The fan-out of a post's outbox (prepare) makes each member's in-app notice (ForumDelivery) and queues their email on the
   delivery ledger (MessageDelivery, source MdsrcForumNotice; a digest MdsrcForumDigest), in the page's transaction; the ledger
   builds each email at its attempt with build#ForumNotice / build#ForumDigest (the member's access, preference and verified
   address again, a fresh unsubscribe token, the thread and list headers), checks the member's site stop (PartyConsent
   PcpForumNotice) and the blocks of every organization (MessageSuppression), records the attempt before the hand-off and keeps an
   uncertain outcome for review (decision R11). dispatch attempts the forum's due mail a site at a time in turn; the ledger's own
   run#Deliveries also takes it. */
// hemp: mr-mantle:process/NotifyMembers
const F = 'mantle.forum.',
    S = 'mantle.public.',
    E = 'mantle.party.communication.',
    D = 'mantle.party.MessageDelivery',
    OUTBOX = 'mantle.forum.ForumOutbox'
// the ledger's sources of the forum's mail
const SOURCES = { notice: 'MdsrcForumNotice', digest: 'MdsrcForumDigest' }
const FORUM_SOURCES = [SOURCES.notice, SOURCES.digest]
const { checkedFind: find, checkedOne: one } = ec.resource.script('component://framework/service/org/moqui/ScriptLib.js')
const write = (n, p) => {
    const v = ec.entity.makeValue(n)
    for (const [k, x] of Object.entries(p)) v.set(k, x)
    v.create()
    return v
}
const set = (v, p) => {
    if (v.forumDeliveryId) p = { ...p, revision: Number(v.revision || 0) + 1 }
    // a lifecycle moves only along its flow (Data-Model-Review #31)
    if (p.statusId && v.statusId && p.statusId !== v.statusId && !one('moqui.basic.StatusFlowTransition', { statusFlowId: 'Default', statusId: v.statusId, toStatusId: p.statusId })) {
        const e = new Error('Status change not allowed from ' + v.statusId + ' to ' + p.statusId)
        e.moquiErrorKind = 'Conflict'
        throw e
    }
    for (const [k, x] of Object.entries(p)) v.set(k, x)
    v.update()
}
const now = () => ec.user.nowTimestamp
const time = () => ec.user.timestampMillis(now())
const firstLine = (error) =>
    String(error?.message || error || '')
        .split('\n')[0]
        .slice(0, 200)
// the forum's shared core, loaded once for the run (ForumCore.js loads no worker at its top level)
const core = ec.resource.script('component://mr-mantle/service/mantle/forum/ForumCore.js')
const policy = () =>
    ec.resource.script('component://mr-mantle/service/mantle/forum/Forum.js')
/* Whether the member stopped this site's forum mail (R11): the latest PartyConsent of PcpForumNotice of the site, or the latest
   global one when it withdraws (a site's grant never undoes a global withdrawal). The ledger checks the same at each attempt. */
function forumStopped(siteId, partyId) {
    const latest = (siteScope) =>
        Array.from(
            find('mantle.party.PartyConsent', {
                partyId,
                purposeEnumId: 'PcpForumNotice',
                contactMechId: null,
                contactListId: null,
                organizationPartyId: null,
                siteId: siteScope,
            })
                .orderBy('-consentDate,-partyConsentId')
                .limit(1)
                .list(),
        )[0]
    if (latest(null)?.statusId === 'PconWithdrawn') return true
    return latest(siteId)?.statusId === 'PconWithdrawn'
}
/* The effective preference of a member for a post: topic, then category, then site, for the watch group and the email group
   separately (one ForumPreference row a scope, each group empty until set: it inherits). The member's stop of the site's forum
   mail (consent) wins over every mode. */
function effective(siteId, partyId, scopes) {
    let watch = null,
        watchScope = null,
        email = null,
        emailScope = null,
        includeOwn = false,
        digestPeriod = null
    for (const [scopeType, scopeId] of scopes) {
        if (!scopeId) continue
        const pref = one(F + 'ForumPreference', {
            siteId,
            partyId,
            scopeTypeCode: scopeType,
            scopeId,
        })
        if (!pref) continue
        if (!watch && pref.watchLevelEnumId) {
            watch = core.wordOf('watchLevel', pref.watchLevelEnumId)
            watchScope = { scopeType, scopeId }
        }
        if (!email && pref.emailModeEnumId) {
            email = core.wordOf('emailMode', pref.emailModeEnumId)
            emailScope = { scopeType, scopeId }
            includeOwn = pref.includeOwn === 'Y'
            digestPeriod = core.wordOf('digestPeriod', pref.digestPeriodEnumId)
        }
    }
    if (forumStopped(siteId, partyId)) {
        email = 'None'
        emailScope = { scopeType: 'site', scopeId: '_SITE_' }
    }
    return {
        watch: watch || 'Normal',
        watchScope,
        email: email || 'Notifications',
        emailScope,
        includeOwn,
        digestPeriod,
    }
}
const mentioned = (box, event) => {
    const handles = policy()
        .mentionHandles(event.body || '')
        .slice(0, 20)
    const out = new Set()
    for (const handle of handles) {
        const v = Array.from(
            find(S + 'PublicSiteProfile', { siteId: box.siteId })
                .condition('handle', 'equals', handle)
                .limit(1)
                .list(),
        )[0]
        if (v) out.add(v.partyId)
    }
    return out
}
/* The record topic (an issue's conversation) of an outbox item's post, or null. */
function recordOf(box) {
    const st = one(F + 'ForumPostState', {
        communicationEventId: box.communicationEventId,
    })
    const t = st
        ? one(F + 'ForumTopic', { rootCommEventId: st.rootCommEventId })
        : null
    return t?.kindCode === 'record' ? t : null
}
/* A record's post: the topic's and the scope category's watchers, the mentioned and the parent post's author, each
   kept only while that party may read the record (recordAccess) and that post (postAccess: a staff post is its
   Owners'). Site membership is not asked: a role on the repository is what lets an account read. */
function recordAudience(box, partyId, t) {
    const event = one(E + 'CommunicationEvent', {
            communicationEventId: box.communicationEventId,
        }),
        st = one(F + 'ForumPostState', {
            communicationEventId: box.communicationEventId,
        })
    if (!event || !st || st.statusId !== 'FpsApproved') return null
    const own = event.fromPartyId === partyId
    if (own) return null
    if (policy().memberMutes(box.siteId, partyId, event.fromPartyId))
        return null
    // postAccess also refuses while the record's first post is held or removed, but for its author and moderators:
    // nobody is told of an issue that is not reviewed yet, by a mention or a watch.
    const a = core.recordAccess(t.rootCommEventId, partyId)
    if (!a?.canRead || !core.postAccess(box.communicationEventId, partyId))
        return null
    const pref = effective(box.siteId, partyId, [
        ['topic', st.rootCommEventId],
        ['category', t.contactListId],
    ])
    if (pref.watch === 'Muted') return null
    const isRoot = st.communicationEventId === st.rootCommEventId
    const parent = event.parentCommEventId
        ? one(E + 'CommunicationEvent', {
              communicationEventId: event.parentCommEventId,
          })
        : null
    const reason =
        parent?.fromPartyId === partyId && !isRoot
            ? 'reply'
            : mentioned(box, event).has(partyId)
              ? 'mention'
              : pref.watch === 'Watching'
                ? 'watching'
                : pref.watch === 'WatchingFirstPost' && isRoot
                  ? 'first-post'
                  : // the Owners of a confidential record hear of what is filed there, whatever they watch
                    a.confidential && a.canReadStaff
                    ? 'watching'
                    : null
    if (!reason) return null
    return {
        event,
        st,
        private: false,
        record: core.recordPage(t.rootCommEventId, partyId),
        listId: t.contactListId,
        reason,
        inApp: true,
        email: ['Notifications', 'EveryPost'].includes(pref.email),
        everyPost: false,
        scope:
            pref.watch.startsWith('Watching') &&
            pref.watchScope &&
            pref.watchScope.scopeType !== 'site'
                ? pref.watchScope
                : { scopeType: 'topic', scopeId: st.rootCommEventId },
    }
}
/* Whether and how one member hears about one post, decided again at send time. The answer names the reason, whether
   an in-app notice is due, whether email is due, and the scope an opt-out link stops. */
function audience(box, partyId) {
    const record = recordOf(box)
    if (record) return recordAudience(box, partyId, record)
    const membership = one(S + 'PublicSiteParty', {
        siteId: box.siteId,
        partyId,
    })
    if (
        !membership ||
        membership.statusId !== 'PspActive' ||
        (membership.thruDate &&
            ec.user.timestampMillis(membership.thruDate) <= time())
    )
        return null
    const event = one(E + 'CommunicationEvent', {
            communicationEventId: box.communicationEventId,
        }),
        st = one(F + 'ForumPostState', {
            communicationEventId: box.communicationEventId,
        })
    if (!event || !st || st.statusId !== 'FpsApproved') return null
    const own = event.fromPartyId === partyId
    // A member who muted or blocked the author hears nothing of that author's posts.
    if (!own && policy().memberMutes(box.siteId, partyId, event.fromPartyId))
        return null
    const topicRow = one(F + 'ForumTopic', {
        rootCommEventId: st.rootCommEventId,
    })
    const isPrivate = topicRow?.kindCode === 'private'
    if (isPrivate) {
        if (!policy().conversationAccess(topicRow, partyId).canRead) return null
    } else {
        const a = policy().categoryAccess(event.contactListId, partyId)
        if (
            !a ||
            !(
                a.canRead ||
                (a.canReadOwn &&
                    (own ||
                        find(E + 'CommunicationEvent', {
                            rootCommEventId: st.rootCommEventId,
                            fromPartyId: partyId,
                        }).count() > 0))
            )
        )
            return null
        // A discussion gated by its source (a withdrawn article) sends nothing while the source is unreadable.
        if (!policy().sourceGate(st.rootCommEventId, partyId)) return null
        const rootState = one(F + 'ForumPostState', {
                communicationEventId: st.rootCommEventId,
            }),
            rootEvent = one(E + 'CommunicationEvent', {
                communicationEventId: st.rootCommEventId,
            })
        if (
            rootState?.statusId !== 'FpsApproved' &&
            rootEvent?.fromPartyId !== partyId &&
            !a.canModerate
        )
            return null
    }
    const pref = effective(
        box.siteId,
        partyId,
        isPrivate
            ? [
                  ['topic', st.rootCommEventId],
                  ['site', '_SITE_'],
              ]
            : [
                  ['topic', st.rootCommEventId],
                  ['category', event.contactListId],
                  ['site', '_SITE_'],
              ],
    )
    // Explicit Muted silences ordinary forum notices, mentions included.
    if (pref.watch === 'Muted') return null
    const isRoot = st.communicationEventId === st.rootCommEventId
    const parent = event.parentCommEventId
        ? one(E + 'CommunicationEvent', {
              communicationEventId: event.parentCommEventId,
          })
        : null
    const reason = own
        ? null
        : isPrivate
          ? 'private'
          : parent?.fromPartyId === partyId && !isRoot
            ? 'reply'
            : mentioned(box, event).has(partyId)
              ? 'mention'
              : pref.watch === 'Watching'
                ? 'watching'
                : pref.watch === 'WatchingFirstPost' &&
                    isRoot &&
                    pref.watchScope?.scopeType !== 'topic'
                  ? 'first-post'
                  : null
    // Mailing-list mode sends every visible post in its scope, and the member's own only when asked.
    const everyPost =
        pref.email === 'EveryPost' &&
        !isPrivate &&
        pref.emailScope?.scopeType !== 'topic' &&
        (!own || pref.includeOwn)
    if (!reason && !everyPost) return null
    const inApp = !!reason
    const email =
        (pref.email === 'Notifications' && inApp) ||
        (pref.email === 'EveryPost' && (everyPost || inApp))
    // An opt-out link stops the delivery that caused this mail: the mailing-list or watched scope, else the topic.
    const scope = everyPost
        ? pref.emailScope
        : pref.watch.startsWith('Watching') &&
            pref.watchScope &&
            pref.watchScope.scopeType !== 'site'
          ? pref.watchScope
          : { scopeType: 'topic', scopeId: st.rootCommEventId }
    return {
        event,
        st,
        private: isPrivate,
        reason: reason || 'every-post',
        inApp,
        email,
        everyPost,
        scope,
    }
}
/* Who can be notified at all: the parent post's author and mentioned members, then the topic, category and site
   watchers and mailing-list subscribers, each paged by party. Private conversations notify their participants only. */
function candidateSources(box) {
    const event = one(E + 'CommunicationEvent', {
            communicationEventId: box.communicationEventId,
        }),
        st = one(F + 'ForumPostState', {
            communicationEventId: box.communicationEventId,
        })
    if (!event || !st) return []
    if (
        one(F + 'ForumTopic', { rootCommEventId: st.rootCommEventId })
            ?.kindCode === 'private'
    )
        return [
            (after, limit) =>
                Array.from(
                    find(F + 'ForumParticipant', {
                        rootCommEventId: st.rootCommEventId,
                        endedDate: null,
                    })
                        .condition('partyId', 'greater', after || '')
                        .orderBy('partyId')
                        .limit(limit)
                        .list(),
                ).map((row) => row.partyId),
        ]
    const parent = event.parentCommEventId
        ? one(E + 'CommunicationEvent', {
              communicationEventId: event.parentCommEventId,
          })
        : null
    const isRoot = st.communicationEventId === st.rootCommEventId
    const paged = (entity, fields) => (after, limit) =>
        Array.from(
            find(F + entity, { siteId: box.siteId, ...fields })
                .condition('partyId', 'greater', after || '')
                .orderBy('partyId')
                .limit(limit)
                .list(),
        ).map((row) => row.partyId)
    const watchers = (scopeType, scopeId, watchLevel) =>
        paged('ForumPreference', {
            scopeTypeCode: scopeType,
            scopeId,
            watchLevelEnumId: core.idOf('watchLevel', watchLevel),
        })
    // A record: the parent post's author, the mentioned, and the watchers of the topic and of its scope category.
    const record = recordOf(box)
    if (record)
        return [
            (after) =>
                after
                    ? []
                    : [
                          ...new Set([
                              ...(parent?.fromPartyId
                                  ? [parent.fromPartyId]
                                  : []),
                              ...mentioned(box, event),
                          ]),
                      ].sort(),
            (after) =>
                after ? [] : core.recordOwners(record.rootCommEventId),
            watchers('topic', st.rootCommEventId, 'Watching'),
            watchers('category', record.contactListId, 'Watching'),
            ...(isRoot
                ? [
                      watchers(
                          'category',
                          record.contactListId,
                          'WatchingFirstPost',
                      ),
                  ]
                : []),
        ]
    const subscribers = (scopeType, scopeId) =>
        paged('ForumPreference', {
            scopeTypeCode: scopeType,
            scopeId,
            emailModeEnumId: 'FemEveryPost',
        })
    return [
        (after) =>
            after
                ? []
                : [
                      ...new Set([
                          ...(parent?.fromPartyId ? [parent.fromPartyId] : []),
                          ...mentioned(box, event),
                          // The author's own mailing-list copy, when asked for, is decided per member.
                          event.fromPartyId,
                      ]),
                  ].sort(),
        watchers('topic', st.rootCommEventId, 'Watching'),
        watchers('category', event.contactListId, 'Watching'),
        watchers('site', '_SITE_', 'Watching'),
        ...(isRoot
            ? [
                  watchers(
                      'category',
                      event.contactListId,
                      'WatchingFirstPost',
                  ),
                  watchers('site', '_SITE_', 'WatchingFirstPost'),
              ]
            : []),
        subscribers('category', event.contactListId),
        subscribers('site', '_SITE_'),
    ]
}
function prepare(p) {
    const box = find(F + 'ForumOutbox', { forumOutboxId: p.outboxId })
        .forUpdate(true)
        .one()
    if (!box || box.statusId !== 'FobPending') return { done: true }
    const sources = candidateSources(box)
    let position = { source: 0, after: null }
    try {
        if (box.cursor) position = JSON.parse(box.cursor)
    } catch (e) {
        // A cursor from before candidate sources restarts; existing deliveries are not duplicated.
    }
    let examined = 0
    while (position.source < sources.length && examined < 100) {
        const want = 100 - examined
        const partyIds = sources[position.source](position.after, want)
        for (const partyId of partyIds) {
            examined++
            position.after = partyId
            const allowed = audience(box, partyId)
            if (!allowed) continue
            if (
                allowed.inApp &&
                !one(F + 'ForumDelivery', {
                    forumOutboxId: box.forumOutboxId,
                    partyId,
                    channelCode: 'in-app',
                })
            )
                write(F + 'ForumDelivery', {
                    forumDeliveryId: ec.entity.sequencedIdPrimary(F + 'ForumDelivery', 0, 50),
                    siteId: box.siteId,
                    forumOutboxId: box.forumOutboxId,
                    partyId,
                    channelCode: 'in-app',
                    reasonCode: allowed.reason,
                    statusId: 'FdlPending',
                    attempts: 0,
                    revision: 1,
                    dueDate: now(),
                })
            // the email is the ledger's, queued with this page (one per outbox and member)
            if (allowed.email)
                queueMail(box, partyId, SOURCES.notice, allowed.reason)
        }
        // A source that returned less than asked for is exhausted.
        if (partyIds.length < want)
            position = { source: position.source + 1, after: null }
    }
    const done = position.source >= sources.length
    set(box, {
        cursor: JSON.stringify(position),
        statusId: done ? 'FobPrepared' : 'FobPending',
    })
    return { prepared: examined, done }
}
/* One member's forum email of an outbox on the ledger, in the caller's transaction: its event the outbox, its template the
   site's notice template now (a site with no mail settings queues none), promotional with the member's site stop as its
   consent (sent unless withdrawn), no organization (so every organization's blocks apply). */
function queueMail(box, partyId, sourceEnumId, reason) {
    const settings = core.mailSettings(box.siteId)
    if (!settings?.templateId) return null
    return ec.service
        .sync()
        .throwOnError(true)
        .name('mantle.party.MessageServices.queue#Delivery')
        .parameters({
            eventKey:
                (sourceEnumId === SOURCES.digest ? 'forumDigest:' : 'forum:') +
                box.forumOutboxId,
            sourceEnumId,
            recipientPartyId: partyId,
            templateKey: settings.templateId,
            siteId: box.siteId,
            transactional: false,
            marketingPurposeEnumId: 'PcpForumNotice',
            consentOptOut: true,
            recordEntityName: OUTBOX,
            recordId: box.forumOutboxId,
            bodyParameters: { reason },
            inTransaction: true,
        })
        .disableAuthz()
        .call()
}
function claim(p) {
    const v = find(F + 'ForumDelivery', { forumDeliveryId: p.deliveryId })
        .forUpdate(true)
        .one()
    if (
        !v ||
        !['FdlPending', 'FdlRetry'].includes(v.statusId) ||
        ec.user.timestampMillis(v.dueDate) > time()
    )
        return { claimed: false }
    set(v, {
        statusId: 'FdlSending',
        startedDate: now(),
        attempts: Number(v.attempts) + 1,
    })
    return { claimed: true }
}
/* An in-app notice, decided again at send time: sent, or suppressed when the member no longer hears of it. */
function deliver(p) {
    const v = find(F + 'ForumDelivery', { forumDeliveryId: p.deliveryId })
        .forUpdate(true)
        .one()
    if (!v || v.statusId !== 'FdlSending') return {}
    const box = one(OUTBOX, { forumOutboxId: v.forumOutboxId })
    const allowed = box ? audience(box, v.partyId) : null
    if (v.channelCode !== 'in-app' || !allowed || !allowed.inApp) {
        set(v, { statusId: 'FdlSuppressed' })
        return { state: 'suppressed' }
    }
    set(v, { statusId: 'FdlSent' })
    return { state: 'sent' }
}
/* The ledger's delivery of a forum source and its outbox, for a build. */
function ledgerDelivery(p) {
    const delivery = one(D, { messageDeliveryId: p.deliveryId })
    const box =
        delivery?.recordEntityName === OUTBOX && delivery.recordId
            ? one(OUTBOX, { forumOutboxId: delivery.recordId })
            : null
    return { delivery, box }
}
/* build#ForumNotice (the ledger's MdsrcForumNotice, at each attempt): the member's audience of the post again (suppressed when
   they no longer hear of it by email), then the message: the thread under the earlier mail of the topic and the parent post,
   the scoped reply address, the list's headers and the links. */
function buildNotice(p) {
    const { delivery, box } = ledgerDelivery(p)
    if (!delivery || !box) return { suppress: 'The forum event is gone' }
    const partyId = delivery.recipientPartyId
    const allowed = audience(box, partyId)
    if (!allowed || !allowed.email)
        return { suppress: 'The member no longer hears of this post by email' }
    const event = allowed.event,
        st = allowed.st,
        // Replies thread under the earlier mail this member received for the topic and the parent post.
        sentId = (postId) => {
            for (const ob of Array.from(
                find(OUTBOX, {
                    communicationEventId: postId,
                    eventTypeCode: 'post',
                })
                    .limit(5)
                    .list(),
            )) {
                const d = Array.from(
                    find(D, {
                        recordEntityName: OUTBOX,
                        recordId: ob.forumOutboxId,
                        recipientPartyId: partyId,
                        sourceEnumId: SOURCES.notice,
                    })
                        .limit(1)
                        .list(),
                )[0]
                if (d?.providerMessageId) return d.providerMessageId
            }
            return null
        },
        rootRef =
            st.communicationEventId !== st.rootCommEventId
                ? sentId(st.rootCommEventId)
                : null,
        parentRef =
            event.parentCommEventId &&
            event.parentCommEventId !== st.rootCommEventId
                ? sentId(event.parentCommEventId)
                : null
    // A category's post is linked in the forum it is read in: its group's or repository's forum when an app binds it to
    // one (so a list of a group on a site with no forum mount still has its links and its list headers), else the site's.
    const categoryBase =
        allowed.record || allowed.private || !event.contactListId
            ? null
            : core.forumPath(box.siteId, event.contactListId)
    return mailBuild(
        box.siteId,
        partyId,
        allowed.scope,
        (urls) => ({
            // A scoped reply address, when the site routes mail: replying posts as this member in this thread.
            replyTo: policy().replyAddress(
                box.siteId,
                st.rootCommEventId,
                event.contactListId || allowed.listId || null,
                partyId,
                // the post this mail is about: a reply to an Owners only post of a record is posted Owners only
                st.communicationEventId,
            ),
            listId: allowed.record?.listId || null,
            // a mailing list's own headers, by the category's address (a topic of a category in list mode)
            listHeaders:
                allowed.record || allowed.private || categoryBase == null
                    ? null
                    : policy().listHeaders(
                          box.siteId,
                          event.contactListId,
                          urls.origin + categoryBase,
                      ),
            inReplyTo: parentRef || rootRef,
            references: [rootRef, parentRef].filter(Boolean).join(' '),
            bodyParameters: {
                unsubscribeUrl: urls.unsubscribeUrl,
                // A record's post is on its record's page (an issue's), not in the forum.
                postUrl: allowed.record
                    ? urls.origin + allowed.record.path
                    : urls.origin +
                      (categoryBase ?? urls.forumBase) +
                      '/p/' +
                      encodeURIComponent(st.communicationEventId),
                // Private conversation mail is a minimal notice: no subject or text leaves the site. A record's title is
                // its page's (a confidential issue's names only its number).
                title: allowed.private
                    ? 'New private message'
                    : allowed.record
                      ? allowed.record.title
                      : event.subject,
                // Mailing-list mode carries the sanitized post; other notices link to it.
                body: allowed.everyPost
                    ? core.memberHtml(event.body || '', box.siteId, true)
                    : null,
                reason: allowed.reason,
                siteId: box.siteId,
                rootCommEventId: st.rootCommEventId,
                postId: st.communicationEventId,
            },
        }),
        !allowed.record && categoryBase == null,
    )
}
/* The message of one forum email to the member through the site's registered settings and verified address, with an opt-out
   token for scope, as a build's answer (the ledger sends it, records the attempt first and keeps its outcome). build(urls)
   supplies the template parameters and thread references. Settings, a recipient or the site's mounts missing is an error (the
   delivery fails); an address that is not verified suppresses it. The blocks of the address (every organization's) and the
   member's site stop are the ledger's checks. */
function mailBuild(siteId, partyId, scope, build, needsForum = true) {
    // checked again against the operator's registration at send time (SEC-PFS-99)
    const settings = core.mailSettings(siteId),
        ua = Array.from(
            find('moqui.security.UserAccount', { partyId })
                .orderBy('userId')
                .limit(100)
                .list(),
        ).find((u) => u.disabled !== 'Y')
    if (!settings || !ua?.emailAddress)
        throw new Error('Mail settings or verified recipient are unavailable')
    if (
        !ec.resource
            .script(
                'component://mr-mantle/service/mantle/public/ConfirmedAddress.js',
            )
            .verified(ua.userId)
    )
        return { suppress: 'The member has no verified address' }
    const token = ec.user.randomString(64),
        host = one(S + 'PublicSiteHost', { siteId, canonical: 'Y' }),
        mountBase = (app) => {
            const m = Array.from(
                find(S + 'PublicSiteApp', { siteId, appCode: app }).list(),
            ).find(
                (row) => row.disabled !== 'Y',
            )
            return m ? (m.pathPrefix === '/' ? '' : m.pathPrefix) : null
        },
        accountBase = mountBase('account'),
        forumBase = mountBase('forum')
    if (!host || accountBase == null || (needsForum && forumBase == null))
        throw new Error(
            'Canonical public host or account/forum mount is not configured',
        )
    write(F + 'ForumOptOut', {
        tokenHash: ec.user.singleUseCodeHash(token),
        siteId,
        partyId,
        scopeTypeCode: scope.scopeType,
        scopeId: scope.scopeId,
        expireDate: time() + 365 * 86400000,
    })
    const origin = 'https://' + host.hostname,
        unsubscribeUrl =
            origin +
            accountBase +
            '/Unsubscribe?token=' +
            encodeURIComponent(token),
        oneClickUrl =
            origin +
            accountBase +
            '/Unsubscribe/oneClick?token=' +
            encodeURIComponent(token)
    const built = build({ origin, forumBase, unsubscribeUrl })
    return {
        toAddress: ua.emailAddress,
        bodyParameters: built.bodyParameters,
        extraHeaders: {
            'List-Unsubscribe': '<' + oneClickUrl + '>',
            'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
            // a record's mail names its repository, so a filter can tell a repository's mail; a mailing list's
            // names the list, with where to post to it and where its archive is
            'List-Id': (built.listId || siteId) + '.' + host.hostname,
            ...(built.listHeaders || {}),
        },
        ...(built.inReplyTo ? { inReplyTo: built.inReplyTo } : {}),
        ...(built.references ? { references: built.references } : {}),
        ...(built.replyTo ? { replyToAddresses: built.replyTo } : {}),
    }
}
/* ---- Digests ---- */
const slug = (title) =>
    String(title || 'topic')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '') || 'topic'
/* The topics a digest may name for this member now: readable, approved, not muted, still in a Digest scope. */
function digestTopics(siteId, partyId, rootIds) {
    const out = []
    for (const rootCommEventId of rootIds) {
        const t = one(F + 'ForumTopic', { rootCommEventId })
        if (!t || t.siteId !== siteId || t.kindCode !== 'category') continue
        if (t.unlisted === 'Y') continue
        const a = policy().categoryAccess(t.contactListId, partyId)
        if (!a?.canRead) continue
        if (!policy().sourceGate(rootCommEventId, partyId)) continue
        const rootState = one(F + 'ForumPostState', {
            communicationEventId: rootCommEventId,
        })
        if (rootState?.statusId !== 'FpsApproved') continue
        const pref = effective(siteId, partyId, [
            ['topic', rootCommEventId],
            ['category', t.contactListId],
            ['site', '_SITE_'],
        ])
        if (pref.watch === 'Muted' || pref.email !== 'Digest') continue
        const event = one(E + 'CommunicationEvent', {
            communicationEventId: rootCommEventId,
        })
        out.push({ rootCommEventId, title: event?.subject || '' })
    }
    return out
}
/* One member's due digest becomes a pending delivery naming recently active topics; the send rechecks each one. */
function prepareDigest(p) {
    const key = { siteId: p.siteId, partyId: p.partyId }
    const state =
        find(F + 'ForumDigestState', key)
            .forUpdate(true)
            .one() ||
        write(F + 'ForumDigestState', { ...key, lastSentDate: null })
    const membership = one(S + 'PublicSiteParty', key)
    if (!membership || membership.statusId !== 'PspActive') return { prepared: false }
    // the period of the site's email group, else of a scope that chose Digest
    const sitePref = one(F + 'ForumPreference', {
        ...key,
        scopeTypeCode: 'site',
        scopeId: '_SITE_',
    })
    const period =
        ((sitePref?.emailModeEnumId && sitePref.digestPeriodEnumId) ||
            Array.from(
                find(F + 'ForumPreference', {
                    ...key,
                    emailModeEnumId: 'FemDigest',
                })
                    .limit(1)
                    .list(),
            )[0]?.digestPeriodEnumId) === 'FdpWeekly'
            ? 7 * 86400000
            : 86400000
    const last = state.lastSentDate
        ? ec.user.timestampMillis(state.lastSentDate)
        : 0
    if (last && time() - last < period) return { prepared: false }
    const since = last || time() - period
    const recent = Array.from(
        find(F + 'ForumTopic', { siteId: p.siteId, kindCode: 'category' })
            .condition('lastActivity', 'greater', new Date(since))
            .orderBy('-lastActivity,rootCommEventId')
            .limit(200)
            .list(),
    ).map((t) => t.rootCommEventId)
    const topics = digestTopics(p.siteId, p.partyId, recent).slice(0, 20)
    set(state, { lastSentDate: now() })
    if (!topics.length) return { prepared: false }
    const outboxId = ec.entity.sequencedIdPrimary(OUTBOX, 0, 50)
    write(F + 'ForumOutbox', {
        forumOutboxId: outboxId,
        siteId: p.siteId,
        communicationEventId: topics[0].rootCommEventId,
        eventTypeCode: 'digest',
        statusId: 'FobComplete',
        cursor: JSON.stringify(topics.map((t) => t.rootCommEventId)),
        createdDate: now(),
    })
    // the digest's email, on the ledger with this transaction
    queueMail(
        { forumOutboxId: outboxId, siteId: p.siteId },
        p.partyId,
        SOURCES.digest,
        'digest',
    )
    set(state, { lastOutboxId: outboxId })
    return { prepared: true, topics: topics.length }
}
/* build#ForumDigest (the ledger's MdsrcForumDigest, at each attempt): the digest's topics the member may still read and still
   gets as a digest (suppressed when none is left), with their links. */
function buildDigest(p) {
    const { delivery, box } = ledgerDelivery(p)
    if (!delivery || !box) return { suppress: 'The forum digest is gone' }
    let ids = []
    try {
        ids = JSON.parse(box.cursor || '[]')
    } catch (e) {
        ids = []
    }
    const topics = digestTopics(box.siteId, delivery.recipientPartyId, ids)
    if (!topics.length)
        return { suppress: "No topic of the digest is still the member's" }
    return mailBuild(
        box.siteId,
        delivery.recipientPartyId,
        { scopeType: 'site', scopeId: '_SITE_' },
        (urls) => ({
            bodyParameters: {
                unsubscribeUrl: urls.unsubscribeUrl,
                postUrl: urls.origin + (urls.forumBase || '/'),
                title:
                    'Your forum digest: ' +
                    topics.length +
                    (topics.length === 1 ? ' active topic' : ' active topics'),
                topics: topics.map((t) => ({
                    title: t.title,
                    url:
                        urls.origin +
                        urls.forumBase +
                        '/t/' +
                        encodeURIComponent(t.rootCommEventId) +
                        '/' +
                        slug(t.title),
                })),
                reason: 'digest',
                siteId: box.siteId,
            },
        }),
    )
}
/* The digest job: every member with a Digest scope, each prepared in its own transaction. */
function digests() {
    let prepared = 0,
        failed = 0,
        after = { siteId: '', partyId: '' }
    const seen = new Set(),
        deadline = time() + 20000
    for (;;) {
        const cf = ec.entity.conditionFactory
        const batch = Array.from(
            find(F + 'ForumPreference', { emailModeEnumId: 'FemDigest' })
                .condition(
                    cf.makeCondition(
                        [
                            cf.makeCondition('siteId', 'greater', after.siteId),
                            cf.makeCondition(
                                [
                                    cf.makeCondition(
                                        'siteId',
                                        'equals',
                                        after.siteId,
                                    ),
                                    cf.makeCondition(
                                        'partyId',
                                        'greater',
                                        after.partyId,
                                    ),
                                ],
                                'and',
                            ),
                        ],
                        'or',
                    ),
                )
                .orderBy('siteId,partyId,scopeTypeCode,scopeId')
                .limit(200)
                .list(),
        )
        for (const row of batch) {
            const key = row.siteId + '|' + row.partyId
            if (seen.has(key)) continue
            seen.add(key)
            try {
                if (
                    ec.service
                        .sync()
                        .throwOnError(true)
                        .name(
                            'mantle.forum.DeliveryWorkerServices.prepare#Digest',
                        )
                        .parameters({
                            siteId: row.siteId,
                            partyId: row.partyId,
                        })
                        .requireNewTransaction(true)
                        .call().result.prepared
                )
                    prepared++
            } catch (e) {
                ec.message.clearErrors()
                failed++
                ec.logger.error(
                    'Forum digest for ' + key + ' failed: ' + firstLine(e),
                )
            }
        }
        if (batch.length < 200 || time() > deadline) break
        const last = batch[batch.length - 1]
        // The next page starts after the last member seen; a member's remaining scope rows are skipped by key.
        after = { siteId: last.siteId, partyId: last.partyId }
    }
    return { prepared, failed }
}
function reconcile(p) {
    const v = find(F + 'ForumDelivery', { forumDeliveryId: p.deliveryId })
        .forUpdate(true)
        .one()
    if (
        v?.statusId === 'FdlSending' &&
        ec.user.timestampMillis(v.startedDate || v.dueDate) < time() - 300000
    )
        // An in-app notice has no outside effect, so it simply retries (the mail is the ledger's, which reconciles its own).
        set(v, { statusId: 'FdlRetry', dueDate: now() })
    return { state: v ? core.wordOf('deliveryStatus', v.statusId) : undefined }
}
/* At most max of rows (oldest first within a site) taken a site at a time in turn (SEC-PFS-107): a site with thousands
   of every-post subscribers does not put every other site's notices behind its own. */
function bySiteTurns(rows, max) {
    const sites = new Map()
    for (const row of rows) {
        if (!sites.has(row.siteId)) sites.set(row.siteId, [])
        sites.get(row.siteId).push(row)
    }
    const queues = Array.from(sites.values())
    const out = []
    for (let i = 0; out.length < max && queues.some((queue) => i < queue.length); i++)
        for (const queue of queues) if (i < queue.length && out.length < max) out.push(queue[i])
    return out
}
/* The oldest rows of each site that has any, read site by site (SEC-PFS-107): the sites first (at most 1,000), then a
   share of max rows of each, oldest first, so one site's backlog cannot fill the read; the sites then go in the order of
   their oldest row, so with more sites than a run takes the ones waiting longest go first, and bySiteTurns takes them in
   turn. query() is the entity find with its conditions; ageField the first field of orderBy. */
function oldestBySite(query, orderBy, ageField, max) {
    const sites = Array.from(query().selectField('siteId').distinct(true).limit(1000).list())
        .map((row) => row.siteId)
        .filter(Boolean)
    const share = Math.max(5, Math.ceil(max / Math.max(1, sites.length)))
    const age = (row) => {
        const value = row[ageField]
        return value == null ? Number.MAX_SAFE_INTEGER : Number(ec.user.timestampMillis(value))
    }
    const groups = sites
        .map((siteId) => Array.from(query().condition('siteId', siteId).orderBy(orderBy).limit(share).list()))
        .filter((rows) => rows.length)
        .sort((a, b) => age(a[0]) - age(b[0]))
    return bySiteTurns(groups.flat(), max)
}
function dispatch() {
    const failures = []
    let processed = 0
    for (const item of Array.from(
        find(F + 'ForumDelivery', { statusId: 'FdlSending' })
            .orderBy('dueDate,forumDeliveryId')
            .limit(100)
            .list(),
    )) {
        try {
            ec.service
                .sync()
                .throwOnError(true)
                .name('mantle.forum.DeliveryWorkerServices.reconcile#Delivery')
                .parameters({ deliveryId: item.forumDeliveryId })
                .requireNewTransaction(true)
                .call()
        } catch (error) {
            ec.message.clearErrors()
            ec.logger.error(
                'Forum delivery reconciliation failed for ' +
                    item.forumDeliveryId +
                    ': ' +
                    firstLine(error),
            )
            failures.push(item.forumDeliveryId)
        }
    }
    let open = oldestBySite(() => find(F + 'ForumOutbox', { statusId: 'FobPending' }), 'createdDate,forumOutboxId', 'createdDate', 100)
    // Each page is its own transaction; one page of each outbox in turn, sites taking turns, until done or the run's time
    // budget is spent (SEC-PFS-107: a large list's outbox no longer takes the whole run)
    const deadline = time() + 20000
    while (open.length && time() <= deadline) {
        const more = []
        for (const item of open) {
            try {
                const page = ec.service
                    .sync()
                    .throwOnError(true)
                    .name('mantle.forum.DeliveryWorkerServices.prepare#Outbox')
                    .parameters({ outboxId: item.forumOutboxId })
                    .requireNewTransaction(true)
                    .call().result
                processed++
                if (!page.done) more.push(item)
            } catch (e) {
                ec.message.clearErrors()
                ec.logger.error(
                    'Forum outbox ' + item.forumOutboxId + ' failed: ' + firstLine(e),
                )
                failures.push(item.forumOutboxId)
            }
            if (time() > deadline) break
        }
        open = more
    }
    for (const item of oldestBySite(
        () => find(F + 'ForumDelivery', {}).condition('statusId', 'in', ['FdlPending', 'FdlRetry']),
        'dueDate,forumDeliveryId',
        'dueDate',
        100,
    )) {
        try {
            const c = ec.service
                .sync()
                .throwOnError(true)
                .name('mantle.forum.DeliveryWorkerServices.claim#Delivery')
                .parameters({ deliveryId: item.forumDeliveryId })
                .requireNewTransaction(true)
                .call().result
            if (c.claimed)
                ec.service
                    .sync()
                    .throwOnError(true)
                    .name('mantle.forum.DeliveryWorkerServices.send#Delivery')
                    .parameters({ deliveryId: item.forumDeliveryId })
                    .requireNewTransaction(true)
                    .call()
            processed++
        } catch (e) {
            ec.message.clearErrors()
            ec.logger.error(
                'Forum delivery ' +
                    item.forumDeliveryId +
                    ' failed; inspect uncertain attempt: ' +
                    firstLine(e),
            )
            failures.push(item.forumDeliveryId)
        }
    }
    // the forum's mail on the ledger: the due deliveries a site at a time in turn, each attempt its own (claim, hand-off,
    // answer); one that fails is logged and the rest go on. The ledger's run#Deliveries takes any left after a missed run.
    for (const item of oldestBySite(
        () =>
            find(D, {})
                .condition('sourceEnumId', 'in', FORUM_SOURCES)
                .condition('statusId', 'in', ['MdsQueued', 'MdsRetry'])
                .condition('nextAttemptDate', 'less-equals', now()),
        'nextAttemptDate,messageDeliveryId',
        'nextAttemptDate',
        100,
    )) {
        try {
            ec.service
                .sync()
                .throwOnError(true)
                .name('mantle.party.MessageServices.attempt#Delivery')
                .parameters({ deliveryId: item.messageDeliveryId })
                .disableAuthz()
                .call()
            processed++
        } catch (e) {
            ec.message.clearErrors()
            ec.logger.error(
                'Forum mail ' +
                    item.messageDeliveryId +
                    ' was not attempted: ' +
                    firstLine(e),
            )
            failures.push(item.messageDeliveryId)
        }
    }
    return { processed, failedItemIds: failures }
}
function execute(op, p) {
    const was = ec.artifactExecution.disableAuthz()
    try {
        return {
            prepare,
            claim,
            deliver,
            reconcile,
            dispatch,
            prepareDigest,
            digests,
            buildNotice,
            buildDigest,
        }[op](p || {})
    } finally {
        if (!was) ec.artifactExecution.enableAuthz()
    }
}
;({ execute, SOURCES, FORUM_SOURCES, forumStopped, effective })
