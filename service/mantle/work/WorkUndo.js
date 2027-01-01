// The user's own last change of an item's status taken back (TaskServices.xml undo#TaskStatus): for the few seconds after a slip, whatever the
// flow of the item says, as a flow leads from Complete only on to In Progress. What was written besides is read from the audit log by
// the transaction of the change, and taken back with it: the resolution, the percent, the dates of a finished item, the next one of a
// repeating item when nobody touched it, and a request that followed the item. A reminder needs nothing: one of an open item is due
// again. What other items had of it stays: duplicates that were completed with it are items of their own, whose change the user takes
// back there, and somebody who was told of it was told. A question for help or a swap that ended as the
// item closed stays ended (WorkHelp.js), and is asked again. The audit log keeps both changes, this one with its reason.
//
// The service has asked whether the user may change the item, and that it is no managed work. CC0 plus patent grant.
const {find, one, toMillis, unique} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {denied} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {WORK, DONE, itemOf} = ec.resource.script("component://mr-mantle/service/mantle/work/WorkItems.js")
const {past, save} = ec.resource.script("component://mr-mantle/service/mantle/work/WorkRows.js")
// Tasks worked by a service of their own, as chores, are taken back by it, with what they keep besides
const {ownServicePurposes} = ec.resource.script("component://mr-mantle/service/mantle/work/WorkScope.js")
const AUDIT = "moqui.entity.EntityAuditLog"
const REQUEST = "mantle.request.Request"
const [PARTY, ASSOC, LABEL, INSTANCE] = ["Party", "Assoc", "CategoryAppl", "RecurrenceInstance"].map(name => WORK + name)
const FOLLOWER = "mantle.record.RecordFollower"
const RECENT = "moqui.screen.UserRecentRecord"
// How long after a change it may be taken back
const WITHIN = 10 * 60000
// A date that a change of status wrote is as old as the change, but for the time between the two writes
const TOGETHER = 10000
const REASON = "Taken back"

const nothing = () => denied("NOTHING_TO_UNDO", ec.l10n.localize("There is nothing to take back"))
// The rows of the log about an item, its people, links and labels, from a time on, newest first
function logOf(workEffortId, fromMillis) {
    const ids = (entity, key, field) => Array.from(find(entity, {[field]: workEffortId}).selectField(key).list(), row => row[key])
    const about = [
        [WORK, [workEffortId]],
        [LABEL, [workEffortId]],
        [PARTY, ids(PARTY, "workEffortPartyId", "workEffortId")],
        [ASSOC, unique(["workEffortId", "toWorkEffortId"].flatMap(field => ids(ASSOC, "workEffortAssocId", field)))]
    ]
    return about
        .filter(([, keys]) => keys.length)
        .flatMap(([changedEntityName, keys]) =>
            Array.from(
                find(AUDIT, {changedEntityName})
                    .condition("pkPrimaryValue", "in", keys)
                    .condition("changedDate", "greater-equals", new Date(fromMillis))
                    .orderBy("-changedDate,-auditHistorySeqId")
                    .useCache(false)
                    .list()
            )
        )
}
// Whether the item was changed by the change alone: nothing in the log since, and nothing put on it
function isUntouched(work, transactionId, fromMillis) {
    const {workEffortId} = work
    if (logOf(workEffortId, fromMillis).some(row => row.changedInTransactionId !== transactionId)) return false
    if (find(WORK, {parentWorkEffortId: workEffortId}).count()) return false
    if (ec.resource.script("component://mr-mantle/service/mantle/work/WorkHelp.js").isAskedAbout(WORK, workEffortId)) return false
    return past(() => work.findRelatedFk([WORK, PARTY, ASSOC, LABEL, INSTANCE]).length) === 0
}
// The next one that the change made of a repeating item goes again, or stays when somebody has done something with it: then no second one is
// made when the item is finished later. Answers the one that stays.
function takeNextBack(workEffortId, transactionId, fromMillis) {
    const seriesWorkEffortId = one(INSTANCE, {workEffortId})?.seriesWorkEffortId || workEffortId
    const made = Array.from(
        find(AUDIT, {changedEntityName: WORK, changedFieldName: "statusId", changeOperation: "create", changedInTransactionId: transactionId})
            .condition("changedDate", "greater-equals", new Date(fromMillis))
            .list(),
        row => row.pkPrimaryValue
    )
    let kept = null
    for (const nextId of unique(made)) {
        if (!find(INSTANCE, {workEffortId: nextId, seriesWorkEffortId}).count()) continue
        const next = find(WORK, {workEffortId: nextId}).useCache(false).forUpdate(true).one()
        if (!next) continue
        if (!isUntouched(next, transactionId, fromMillis)) {
            kept = nextId
            continue
        }
        for (const [entity, conditions] of [
            [PARTY, {workEffortId: nextId}],
            [LABEL, {workEffortId: nextId}],
            [ASSOC, {toWorkEffortId: nextId}],
            [INSTANCE, {workEffortId: nextId}],
            [FOLLOWER, {recordEntityName: WORK, recordId: nextId}],
            [RECENT, {recordEntityName: WORK, recordId: nextId}]
        ])
            for (const row of find(entity, conditions).useCache(false).list()) past(() => row.delete())
        past(() => next.delete())
    }
    return kept
}
// A request that moved with the item goes back with it, when nobody moved it since
function takeRequestsBack(transactionId, fromMillis) {
    const moves = find(AUDIT, {changedEntityName: REQUEST, changedFieldName: "statusId", changeOperation: "update", changedInTransactionId: transactionId})
    for (const {pkPrimaryValue: requestId, oldValueText, newValueText} of moves
        .condition("changedDate", "greater-equals", new Date(fromMillis))
        .list()) {
        const request = find(REQUEST, {requestId}).useCache(false).forUpdate(true).one()
        if (!request || request.statusId !== newValueText || !oldValueText) continue
        request.set("statusId", oldValueText)
        if (newValueText === "ReqCompleted") request.set("requestResolutionEnumId", "RrUnresolved")
        save(request)
    }
}
// When the item was completed, of one that was completed before
function completedAt(workEffortId, beforeMillis) {
    const rows = find(AUDIT, {changedEntityName: WORK, changedFieldName: "statusId", pkPrimaryValue: workEffortId, newValueText: "WeComplete"})
        .condition("changedDate", "less", new Date(beforeMillis))
        .orderBy("-changedDate")
        .limit(1)
        .list()
    return Array.from(rows)[0]?.changedDate || null
}
// Writes the row with the reason on the log's row of its status
function saveWithReason(row) {
    const name = "statusId_changeReason"
    const had = ec.context.containsKey(name)
    const before = had ? ec.context.get(name) : null
    ec.context.put(name, REASON)
    try {
        save(row)
    } finally {
        if (had) ec.context.put(name, before)
        else ec.context.remove(name)
    }
}
/* {oldStatusId, statusId, nextWorkEffortId (the next one of a repeating item, which stays as somebody has changed it)} */
function undo(workEffortId) {
    // the item's row until the end, so that nobody changes it meanwhile
    const row = find(WORK, {workEffortId}).useCache(false).forUpdate(true).one()
    if (ownServicePurposes().includes(row.purposeEnumId) || !itemOf(workEffortId))
        denied("NOT_UNDONE_HERE", ec.l10n.localize("This is taken back where it was done"))
    const fromMillis = toMillis(ec.user.nowTimestamp) - WITHIN
    const log = logOf(workEffortId, fromMillis)
    const last = log.find(entry => entry.changedEntityName === WORK && entry.changedFieldName === "statusId")
    if (!last || last.changeOperation === "create" || last.changeReason === REASON || last.changedByUserId !== ec.user.userId) nothing()
    if (!last.oldValueText || last.newValueText !== row.statusId) nothing()
    const at = toMillis(last.changedDate)
    const others = ({changedByUserId, changedInTransactionId, changedDate}) =>
        changedByUserId && changedByUserId !== ec.user.userId && changedInTransactionId !== last.changedInTransactionId && toMillis(changedDate) >= at
    if (log.some(others)) denied("CHANGED_SINCE", ec.l10n.localize("Somebody has changed it since"))

    const {oldValueText: statusId, newValueText: oldStatusId, changedInTransactionId: transactionId} = last
    const written = Array.from(log).filter(entry => entry.changedInTransactionId === transactionId && entry.changedEntityName === WORK)
    const isWritten = field => !!row[field] && Math.abs(toMillis(row[field]) - at) <= TOGETHER
    row.set("statusId", statusId)
    const resolution = written.find(entry => entry.changedFieldName === "resolutionEnumId")
    if (resolution) row.set("resolutionEnumId", resolution.oldValueText || null)
    // a phone sends the percent with the status; one that was changed since stays
    const percent = written.find(entry => entry.changedFieldName === "percentComplete")
    if (percent && String(row.percentComplete ?? "") === (percent.newValueText ?? ""))
        row.set("percentComplete", percent.oldValueText ? Number(percent.oldValueText) : null)
    if (oldStatusId === "WeInProgress" && isWritten("actualStartDate")) row.set("actualStartDate", null)
    if (DONE.includes(oldStatusId) && !DONE.includes(statusId) && isWritten("actualCompletionDate"))
        row.set("actualCompletionDate", null)
    if (["WeComplete", "WeClosed"].includes(statusId) && !row.actualCompletionDate)
        row.set("actualCompletionDate", completedAt(workEffortId, at))

    const {asked} = ec.resource.script("component://mr-mantle/service/mantle/work/WorkRules.js")
    const {settled} = ec.resource.script("component://mr-mantle/service/mantle/work/WorkFieldRules.js")
    // the next one first: nothing is to follow from the item being open again
    const nextWorkEffortId = takeNextBack(workEffortId, transactionId, fromMillis)
    asked(workEffortId, statusId, () => settled(workEffortId, () => saveWithReason(row)))
    takeRequestsBack(transactionId, fromMillis)
    ec.service.sync().name("mantle.smithy.SmithyIssueServices.note#TaskStatus").parameters({workEffortId, oldStatusId}).disableAuthz().call()
    return {oldStatusId, statusId, nextWorkEffortId}
}
;({undo, WITHIN, REASON})
