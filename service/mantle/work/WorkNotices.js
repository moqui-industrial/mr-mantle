// The notices of a work item's changes: one for a save, on the topic WorkItemChanged, to the item's followers, its assignees and
// its reporter, but the one who made it. Each user is asked for as themselves (RecordReaders.js): one who may not open the item
// is told nothing, and the notice names only what its reader may see (WorkHistory.js), so readers who see different things get
// different notices.
//
// changed runs in the rule of the audit log's rows (WorkEffort.secas.xml) and registers one notify#WorkItemChanged for an item
// in a transaction, which send does once it is committed. An item being made, and hours left alone (logged time moves them),
// tell no one.
//
// Not inert: it registers work and reads as other users.
const {find, one, blank, unique} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {WORK, itemOf, itemsOf, accessOf, readerScreens} = ec.resource.script(
    "component://mr-mantle/service/mantle/work/WorkItems.js"
)
const {AUDIT, ASSOC, PARTY, LABEL, readRows, savesOf, changesOf} = ec.resource.script(
    "component://mr-mantle/service/mantle/work/WorkHistory.js"
)
const readers = ec.resource.script("component://mr-mantle/service/mantle/record/RecordReaders.js")
const TOPIC = "WorkItemChanged"
const SUMMARY = 200

// ===== in the transaction of the change =====

function itemIds(row) {
    if (row.changedEntityName === PARTY) return [one(PARTY, {workEffortPartyId: row.pkPrimaryValue})?.workEffortId]
    if (row.changedEntityName !== ASSOC) return [row.pkPrimaryValue]
    const link = one(ASSOC, {workEffortAssocId: row.pkPrimaryValue})
    return link ? [link.workEffortId, link.toWorkEffortId] : []
}
// Whether the audit row was written in the transaction in place: another one does not see it yet.
const inPlace = auditHistorySeqId =>
    !ec.transaction.runRequireNew(null, "A change's audit row was not read", () => find(AUDIT, {auditHistorySeqId}).count()) &&
    find(AUDIT, {auditHistorySeqId}).count() > 0
// The first audit row of a write: its item is told of when the transaction commits.
function changed(row) {
    if (!row.changedByUserId) return
    for (const workEffortId of unique(itemIds(row))) {
        const key = TOPIC + "|" + workEffortId + "|" + row.changedByUserId
        const first = ec.context.sharedMap[key]
        if (first && inPlace(first)) continue
        ec.context.sharedMap[key] = row.auditHistorySeqId
        const made = row.changedEntityName === WORK && row.changeOperation === "create"
        if (made || !itemOf(workEffortId)) continue
        ec.service
            .special()
            .name("mantle.work.TaskServices.notify#WorkItemChanged")
            .parameters({
                workEffortId,
                auditHistorySeqId: row.auditHistorySeqId,
                accessScreenLocation: readers.stackScreens().join(",")
            })
            .registerOnCommit()
    }
}

// ===== after the commit =====

// The rows of the save from its first row on.
function saveFrom(workEffortId, auditHistorySeqId) {
    const {found} = readRows(workEffortId, null, 200)
    for (const save of savesOf(found)) {
        const at = save.items.findIndex(item => item.row.auditHistorySeqId === auditHistorySeqId)
        if (at >= 0) return {...save, items: save.items.slice(at)}
    }
    return null
}
// Who is told: a follower as their row says; the assignees and the reporter unless their row says no; and the topic's
// subscribers to every notice. Not who made the change, nor who it assigns, whom WorkItemAssigned tells.
function audience(item, save, userId) {
    const now = ec.user.nowTimestamp
    const people = Array.from(
        find(PARTY, {workEffortId: item.workEffortId})
            .condition("roleTypeId", "in", ["Assignee", "Reporter"])
            .conditionDate("fromDate", "thruDate", now)
            .list()
    ).filter(row => !["WeptDeclined", "WeptUnassigned"].includes(row.statusId))
    const assigned = item.rootWorkEffortId
        ? save.items
              .filter(({row, party}) => party?.roleTypeId === "Assignee" && row.changeOperation === "create")
              .map(({party}) => party.partyId)
        : []
    const partyIds = unique(people.map(row => row.partyId).concat(item.ownerPartyId))
    const accounts = partyIds.length
        ? Array.from(find("moqui.security.UserAccount").condition("partyId", "in", partyIds).selectField("userId,partyId").list())
        : []
    const told = new Set(accounts.map(account => account.userId))
    const topic = find("moqui.security.user.NotificationTopicUser", {topic: TOPIC, allNotifications: "Y"})
    for (const row of topic.selectField("userId").list()) told.add(row.userId)
    for (const row of find("mantle.record.RecordFollower", {recordEntityName: WORK, recordId: item.workEffortId}).list())
        if (row.notifyChanges === "Y") told.add(row.userId)
        else told.delete(row.userId)
    for (const account of accounts) if (assigned.includes(account.partyId)) told.delete(account.userId)
    told.delete(userId)
    return told.size
        ? Array.from(
              ec.service
                  .sync()
                  .name("mantle.party.CommunicationServices.filter#ClientAudience")
                  .parameters({userIds: Array.from(told)})
                  .disableAuthz()
                  .call()?.userIds || []
          )
        : []
}
function send({workEffortId, auditHistorySeqId, accessScreenLocation}) {
    const item = itemOf(workEffortId)
    const save = item ? saveFrom(workEffortId, auditHistorySeqId) : null
    if (!save || save.items.some(({row, field}) => field && row.changeOperation === "create")) return []
    const authorUserId = save.first.changedByUserId
    const userIds = audience(item, save, authorUserId)
    const set = readerScreens()
    const notices = new Map()
    readers.eachReader(
        userIds,
        set.length ? set : readers.screenList(accessScreenLocation),
        "work item " + workEffortId,
        account => {
            if (!accessOf(item).visible) return
            const changeList = changesOf(save).map(({fieldName, label, text}) => ({fieldName, label, text}))
            if (changeList.every(change => change.fieldName === "remainingWorkTime")) return
            const project = item.rootWorkEffortId ? one(WORK, {workEffortId: item.rootWorkEffortId})?.workEffortName : null
            const key = JSON.stringify(changeList)
            if (!notices.has(key)) notices.set(key, {changeList, projectName: project, userIds: []})
            notices.get(key).userIds.push(account.userId)
        }
    )
    const author = one("moqui.security.UserAccount", {userId: authorUserId})
    const told = []
    for (const {changeList, projectName, userIds} of notices.values()) {
        const summary = changeList.map(change => change.label + ": " + change.text).join("; ")
        try {
            ec.makeNotificationMessage()
                .topic(TOPIC)
                .userIds(userIds)
                .directOnly()
                .message({
                    workEffortId,
                    workEffortName: item.workEffortName || workEffortId,
                    rootWorkEffortId: item.rootWorkEffortId || null,
                    projectName: projectName || null,
                    authorUserId,
                    authorName: author?.userFullName || author?.username || "Someone",
                    changeList,
                    summary: summary.length > SUMMARY ? summary.slice(0, SUMMARY - 1) + "…" : summary,
                    recordEntityName: WORK,
                    recordId: workEffortId
                })
                .record(WORK, workEffortId)
                .send()
            told.push(...userIds)
        } catch (error) {
            ec.logger.error("Changes of work item " + workEffortId + " not told to " + userIds.length + " users: " + error)
        }
    }
    return told
}

;({changed, send})
