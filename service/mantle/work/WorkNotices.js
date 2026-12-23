// The notices of a work item's changes, on the topic WorkItemChanged: one for a save, to the item's followers, its assignees and
// its reporter, but the one who made it; and one for the two items of a link, and for all the items of a bulk action or an
// import (together), with their number and the first of them. Each user is asked for as themselves (RecordReaders.js): one who
// may not open the item is told nothing, and the notice names only what its reader may see (WorkHistory.js), so readers who see
// different things get different notices.
//
// They are asked for in the apps that open work items (RecordLinkScreen), and one who has none of these in the app the change was
// made in, which may show more than its user may know: there only the staff on the item are told, and no other item is named.
//
// changed runs in the rule of the audit log's rows (WorkEffort.secas.xml) and registers one notify#WorkItemChanged for an item
// in a transaction, which send does once it is committed. An item being made, and hours left alone (logged time moves them),
// tell no one. A change with no user (a mirror's commit) has no author.
//
// Not inert: it registers work and reads as other users.
const {find, one, blank, unique} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {WORK, itemOf, itemsOf, visibleProjects, accessOf, mayName, employed, nameOf} = ec.resource.script(
    "component://mr-mantle/service/mantle/work/WorkItems.js"
)
const {AUDIT, ASSOC, PARTY, readRows, savesOf, changesOf, reader} = ec.resource.script(
    "component://mr-mantle/service/mantle/work/WorkHistory.js"
)
const readers = ec.resource.script("component://mr-mantle/service/mantle/record/RecordReaders.js")
const TOPIC = "WorkItemChanged"
const TOGETHER = TOPIC + "|together"
const SUMMARY = 200
const FIRST_ITEMS = 5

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
const notify = (name, parameters) =>
    ec.service
        .special()
        .name("mantle.work.TaskServices." + name)
        .parameters({...parameters, accessScreenLocation: readers.stackScreens().join(",")})
        .registerOnCommit()
// The first audit row of a write: its item is told of when the transaction commits, or the items at both ends of a link, in one
// notice to one who is on both.
function changed(row) {
    const changes = []
    for (const workEffortId of unique(itemIds(row))) {
        const key = TOPIC + "|" + workEffortId + "|" + (row.changedByUserId || "")
        const first = ec.context.sharedMap[key]
        if (first && inPlace(first)) continue
        ec.context.sharedMap[key] = row.auditHistorySeqId
        const made = row.changedEntityName === WORK && row.changeOperation === "create"
        const change = {workEffortId, auditHistorySeqId: row.auditHistorySeqId}
        if (ec.context.sharedMap[TOGETHER]) {
            if (made || itemOf(workEffortId))
                ec.context.sharedMap[TOGETHER] = ec.context.sharedMap[TOGETHER].concat([{...change, made}])
        } else if (!made && itemOf(workEffortId)) changes.push(change)
    }
    if (changes.length > 1) notify("notify#WorkItemsChanged", {changes})
    else if (changes.length) notify("notify#WorkItemChanged", changes[0])
}
// A new link or person of a work item. Its audit rows are written before the row itself, so changed() finds no item by them;
// they are read here once the row is there.
function added(entityName, row) {
    if (!itemsOf([row.workEffortId, row.toWorkEffortId].filter(id => id)).size) return
    const pkPrimaryValue = entityName === ASSOC ? row.workEffortAssocId : row.workEffortPartyId
    const rows = Array.from(find(AUDIT, {changedEntityName: entityName, pkPrimaryValue, changeOperation: "create"}).list())
    const first = rows.find(audit => audit.auditHistorySeqId === audit.changeId)
    if (first) changed(first)
}
// Registers the one notice of the changes. Those committed already, each in a transaction of its own, are told of now, so
// also when the caller fails after them; the others when the transaction in place commits.
function notifyTogether(changes) {
    const committed = ec.transaction.runRequireNew(null, "The changes of work items were not told of", () => {
        const seqIds = changes.map(change => change.auditHistorySeqId)
        const rows = find(AUDIT).condition("auditHistorySeqId", "in", seqIds).selectField("auditHistorySeqId").list()
        const seen = new Set(Array.from(rows, row => row.auditHistorySeqId))
        if (seen.size) notify("notify#WorkItemsChanged", {changes: changes.filter(change => seen.has(change.auditHistorySeqId))})
        return seen
    })
    const pending = changes.filter(change => !committed.has(change.auditHistorySeqId))
    if (pending.length) notify("notify#WorkItemsChanged", {changes: pending})
}
// Runs body, a change of several items, whether in a transaction or each in its own: what it changes is told in one notice a
// user.
function together(body) {
    if (ec.context.sharedMap[TOGETHER]) return body()
    ec.context.sharedMap[TOGETHER] = []
    try {
        return body()
    } finally {
        const all = Array.from(ec.context.sharedMap[TOGETHER])
        ec.context.sharedMap[TOGETHER] = null
        const made = new Set(all.filter(change => change.made).map(change => change.workEffortId))
        const changes = all.filter(change => !made.has(change.workEffortId))
        if (changes.length) notifyTogether(changes)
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
// The saves of each item by its first rows, as one: {item, save}.
function savedItems(changes) {
    const items = itemsOf(changes.map(change => change.workEffortId))
    const saved = new Map()
    for (const {workEffortId, auditHistorySeqId} of changes) {
        const item = items.get(String(workEffortId))
        const save = item ? saveFrom(item.workEffortId, auditHistorySeqId) : null
        if (!save || save.items.some(({row, field}) => field && row.changeOperation === "create")) continue
        const before = saved.get(item.workEffortId)
        saved.set(item.workEffortId, {item, save: before ? {...before.save, items: before.save.items.concat(save.items)} : save})
    }
    return Array.from(saved.values())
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
// What the signed-in reader is told of an item's save, in the app they are asked in; null for nothing.
function toldOf({item, save}, app, read) {
    const access = accessOf(item, app.projects)
    if (!access.visible || (!app.listed && !access.isOwner && !access.isParty)) return null
    const changeList = changesOf(save, read).map(({fieldName, label, text}) => ({fieldName, label, text}))
    if (changeList.every(change => change.fieldName === "remainingWorkTime")) return null
    return {workEffortId: item.workEffortId, workEffortName: item.workEffortName, changeList}
}
const clipped = text => (text.length > SUMMARY ? text.slice(0, SUMMARY - 1) + "…" : text)
const wordsOf = changeList => clipped(changeList.map(change => change.label + ": " + change.text).join("; "))
// A notice of one item with its changes, or of several with their number and the first of them.
function messageOf(told, authorUserId) {
    const [first] = told
    const author = authorUserId ? one("moqui.security.UserAccount", {userId: authorUserId}) : null
    const root = told.length === 1 ? one(WORK, {workEffortId: first.workEffortId})?.rootWorkEffortId : null
    const shown = told.slice(0, FIRST_ITEMS)
    const more =
        told.length > shown.length ? ec.resource.expand(", and ${count} more", "", {count: told.length - shown.length}) : ""
    return {
        workEffortId: first.workEffortId,
        workEffortName: first.workEffortName || first.workEffortId,
        rootWorkEffortId: root || null,
        projectName: root ? one(WORK, {workEffortId: root})?.workEffortName || null : null,
        authorUserId: authorUserId || null,
        authorName: authorUserId ? author?.userFullName || author?.username || "Someone" : null,
        itemCount: told.length,
        ...(told.length === 1
            ? {changeList: first.changeList, summary: wordsOf(first.changeList)}
            : {
                  itemList: shown.map(({changeList, ...item}) => ({...item, summary: wordsOf(changeList)})),
                  summary: clipped(shown.map(nameOf).join(", ")) + more
              }),
        recordEntityName: WORK,
        recordId: first.workEffortId
    }
}
// Tells of the changes, each {workEffortId, auditHistorySeqId} (the first audit row of a save): one notice a user.
function send({changes, accessScreenLocation}) {
    const saved = savedItems(changes)
    if (!saved.length) return []
    const authorUserId = saved[0].save.first.changedByUserId
    const itemsFor = new Map()
    for (const entry of saved)
        for (const userId of audience(entry.item, entry.save, authorUserId)) {
            if (!itemsFor.has(userId)) itemsFor.set(userId, [])
            itemsFor.get(userId).push(entry)
        }
    const listed = readers.appsOf(WORK)
    const notices = new Map()
    readers.eachReader(
        Array.from(itemsFor.keys()),
        listed.concat([readers.screenList(accessScreenLocation)]),
        changes.length === 1 ? "work item " + saved[0].item.workEffortId : saved.length + " changed work items",
        (account, screens) => {
            const app = {listed: listed.includes(screens)}
            if (app.listed ? !readers.limited() : !employed()) return
            app.projects = visibleProjects()
            const read = reader(id => app.listed && mayName(id, app.projects))
            const told = itemsFor
                .get(account.userId)
                .map(entry => toldOf(entry, app, read))
                .filter(item => item)
            if (!told.length) return
            const key = JSON.stringify(told)
            if (!notices.has(key)) notices.set(key, {told, userIds: []})
            notices.get(key).userIds.push(account.userId)
        }
    )
    const toldUserIds = []
    for (const {told, userIds} of notices.values()) {
        try {
            const notice = ec
                .makeNotificationMessage()
                .topic(TOPIC)
                .userIds(userIds)
                .directOnly()
                .message(messageOf(told, authorUserId))
            if (told.length === 1) notice.record(WORK, told[0].workEffortId)
            notice.send()
            toldUserIds.push(...userIds)
        } catch (error) {
            ec.logger.error(
                "Changes of " +
                    told
                        .map(item => item.workEffortId)
                        .slice(0, FIRST_ITEMS)
                        .join(", ") +
                    " not told to " +
                    userIds.length +
                    " users: " +
                    error
            )
        }
    }
    return toldUserIds
}

;({changed, added, together, send})
