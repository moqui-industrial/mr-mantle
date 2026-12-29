// The notices of the changes of work items, on the topic WorkItemChanged: one a user for all that a transaction changed, to an
// item's followers, its assignees and its reporter, but the one who made the change; and one for all the transactions of a bulk
// action or an import (together). One of several items has their number and the first of them. Each user is asked for as
// themselves (RecordReaders.js): one who may not open the item is told nothing, and the notice names only what its reader may
// see (WorkHistory.js), so readers who see different things get different notices.
//
// They are asked for in the apps that open work items (RecordLinkScreen), and one who has none of these in the app the change was
// made in, which may show more than its user may know: there only the staff on the item are told, and no other item is named.
//
// The work of a household is quiet (mr-home plan/design-projects.md HP-NOTICE): nobody is told that something was done, begun, skipped or
// opened again, a follower neither, and its owner, assignees and reporter are told of its other changes only when they chose to
// follow them. They are asked in the household's request, in its words (StatusWords.js), wherever they hold a screen for it.
//
// A note written together with changes of its item is quoted in the notice of them to a reader who may read it, and its own notice
// (notify#RecordFollowers) goes to its other followers.
//
// changed runs in the rule of the audit log's rows (WorkEffort.secas.xml) and registers one notify#WorkItemChanged for the
// transaction, which send does once it is committed: it reads what the transaction wrote by the id its rows share, so no change
// of another one is in its notice. An item being made, and hours left alone (logged time moves them), tell no one. A change with
// no user (a mirror's commit), or of several, has no author.
//
// Not inert: it registers work and reads as other users.
const {find, one, unique, toMillis} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {WORK, itemOf, itemsOf, visibleProjects, accessOf, mayName, employed, nameOf} = ec.resource.script(
    "component://mr-mantle/service/mantle/work/WorkItems.js"
)
const {AUDIT, ASSOC, PARTY, changedIn, madeIn, changesOf, onlyRemaining, reader} = ec.resource.script(
    "component://mr-mantle/service/mantle/work/WorkHistory.js"
)
const assignments = ec.resource.script("component://mr-mantle/service/mantle/work/WorkAssigned.js")
const readers = ec.resource.script("component://mr-mantle/service/mantle/record/RecordReaders.js")
const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const {inHousehold} = ec.resource.script("component://mr-mantle/service/mantle/Access.js")
const recordNotes = ec.resource.script("component://mr-mantle/service/mantle/record/RecordNotes.js")
const TOPIC = "WorkItemChanged"
const TOGETHER = TOPIC + "|together"
const ASSIGNED = TOPIC + "|assigned"
const NOTES = TOPIC + "|notes"
const REGISTERED = "registered"
const MARKED_ROLLBACK = 1
const SUMMARY = 200
const FIRST_ITEMS = 5
// What the work of a household tells nobody: that its status changed, and the resolution that goes with it
const QUIET = ["statusId", "resolutionEnumId"]

// ===== in the transaction of the change =====

function itemIds(row) {
    if (row.changedEntityName === PARTY) return [one(PARTY, {workEffortPartyId: row.pkPrimaryValue})?.workEffortId]
    if (row.changedEntityName !== ASSOC) return [row.pkPrimaryValue]
    const link = one(ASSOC, {workEffortAssocId: row.pkPrimaryValue})
    return link ? [link.workEffortId, link.toWorkEffortId] : []
}
// The first time of the transactions, each {transactionId, from (the time of its first row)}.
const firstOf = changes => new Date(changes.reduce((first, change) => Math.min(first, change.from), Infinity))
// Registers the notice of the transactions, and of the notes written with them, for when the one in place commits. One marked to
// be rolled back, as by a part that was refused, does not, and has nothing to tell.
function notify(changes, notes = []) {
    if (ec.transaction.getStatus() === MARKED_ROLLBACK) return
    ec.service
        .special()
        .name("mantle.work.TaskServices.notify#WorkItemChanged")
        .parameters({
            transactionIds: changes.map(change => change.transactionId),
            fromDate: changes.length ? firstOf(changes) : null,
            notes,
            accessScreenLocation: readers.stackScreens().join(",")
        })
        .registerOnCommit()
}
// The first audit row of a write: when it is about a work item, its transaction is told of once it commits. Every write of the
// transaction comes here, so the first of them has its time, less a minute for a clock that is set back meanwhile.
function changed(row) {
    const {changedInTransactionId: transactionId, changedDate} = row.changedInTransactionId
        ? row
        : one(AUDIT, {auditHistorySeqId: row.auditHistorySeqId})
    const shared = ec.context.sharedMap
    const key = TOPIC + "|" + transactionId
    if (shared[key] === REGISTERED) return
    const from = shared[key] ?? toMillis(changedDate) - 60000
    shared[key] = from
    for (const workEffortId of unique(itemIds(row))) {
        const itemKey = key + "|" + workEffortId
        if (shared[itemKey]) continue
        shared[itemKey] = true
        const made = row.changedEntityName === WORK && row.changeOperation === "create"
        // together tells no one of an item it made, in whatever transaction it changes it
        if (made ? !shared[TOGETHER] : !itemOf(workEffortId)) continue
        if (shared[TOGETHER]) shared[TOGETHER] = shared[TOGETHER].concat([{transactionId, from}])
        else notify([{transactionId, from}])
        shared[key] = REGISTERED
        return
    }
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
// A note on a work item, written in a body of together: {recordId, communicationEventId, subject, body, recordUrl, authorUserId,
// excludeUserIds (told of it already)}. Its followers are told with the changes. false outside of one: the caller tells them.
function noted(note) {
    const shared = ec.context.sharedMap
    if (!shared[TOGETHER]) return false
    shared[NOTES] = (shared[NOTES] || []).concat([note])
    return true
}
// An assignment {workEffortId, partyId} made in a body of together, which tells its people of all of them at the end; false
// outside of one: the caller tells of it.
function assigned(assignment) {
    const shared = ec.context.sharedMap
    if (!shared[TOGETHER]) return false
    shared[ASSIGNED] = (shared[ASSIGNED] || []).concat([assignment])
    return true
}
// Registers the one notice of the transactions and the notes. Those committed already, each on its own, are told of now, so also
// when the caller fails after them; the one in place when it commits.
function notifyTogether(changes, notes) {
    const ids = changes.map(change => change.transactionId)
    const inPlace = ec.transaction.isTransactionInPlace()
    const committed = ec.transaction.runRequireNew(null, "The changes of work items were not told of", () => {
        if (!ids.length) {
            if (!inPlace) notify([], notes)
            return new Set()
        }
        const rows = find(AUDIT)
            .condition("changedInTransactionId", "in", ids)
            .condition("changedDate", "greater-equals", firstOf(changes))
            .selectField("changedInTransactionId")
            .distinct(true)
            .list()
        const seen = new Set(Array.from(rows, row => row.changedInTransactionId))
        const told = changes.filter(change => seen.has(change.transactionId))
        if (told.length || (!inPlace && notes.length)) notify(told, inPlace ? [] : notes)
        return seen
    })
    const pending = changes.filter(change => !committed.has(change.transactionId))
    if (inPlace && (pending.length || notes.length)) notify(pending, notes)
}
// Runs body, a change of several items, whether in a transaction or each in its own: what it changes is told in one notice a
// user, and what it assigns to them in another.
function together(body) {
    if (ec.context.sharedMap[TOGETHER]) return body()
    ec.context.sharedMap[TOGETHER] = []
    try {
        return body()
    } finally {
        const keys = [TOGETHER, NOTES, ASSIGNED]
        const [changes, notes, assigned] = keys.map(key => Array.from(ec.context.sharedMap[key] || []))
        keys.forEach(key => (ec.context.sharedMap[key] = null))
        if (changes.length || notes.length) notifyTogether(changes, notes)
        if (assigned.length) assignments.notifyTogether(assigned)
    }
}

// ===== after the commit =====

// The work items the transactions changed, each with its rows as one save: {item, save}. One they made is left out, and the link
// to a copy they made is no change of the original.
function savedItems(transactionIds, fromDate) {
    const changed = changedIn(transactionIds, fromDate)
    const made = new Set(Array.from(changed.keys()).filter(id => madeIn(changed.get(id))))
    for (const [id, rows] of changed) {
        const own = rows.filter(({link}) => !(link?.kind[0] === "clonedBy" && made.has(link.otherId)))
        own.length ? changed.set(id, own) : changed.delete(id)
    }
    const items = itemsOf(Array.from(changed.keys()).filter(id => !made.has(id)))
    return Array.from(changed.keys())
        .filter(id => items.has(id))
        .map(id => ({item: items.get(id), save: {items: changed.get(id)}}))
}
const householdOf = ({organizationPartyId}) => (households.isHousehold(organizationPartyId) ? organizationPartyId : null)
const followersOf = item => Array.from(find("mantle.record.RecordFollower", {recordEntityName: WORK, recordId: item.workEffortId}).list())
// Who is told: a follower as their row says; the assignees and the reporter unless their row says no; and the topic's
// subscribers to every notice. Not who made the change, nor whom it assigns, whom WorkItemAssigned tells. Of a household's
// work who chose to follow its changes, and nobody else.
function audience(item, save, authorUserIds) {
    if (householdOf(item)) return followersWhoChose(item, save, authorUserIds)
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
    for (const row of followersOf(item))
        if (row.notifyChanges === "Y") told.add(row.userId)
        else told.delete(row.userId)
    for (const account of accounts) if (assigned.includes(account.partyId)) told.delete(account.userId)
    for (const userId of authorUserIds) told.delete(userId)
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
// The followers of a household's item who chose to be told of its changes, but whom the save names on it: they have it in their Today.
function followersWhoChose(item, save, authorUserIds) {
    const named = save.items.filter(({row, party}) => party && row.changeOperation === "create").map(({party}) => party.partyId)
    const partyOf = userId => one("moqui.security.UserAccount", {userId})?.partyId
    return unique(followersOf(item).filter(row => row.notifyChanges === "Y").map(row => row.userId))
        .filter(userId => !authorUserIds.includes(userId) && !named.includes(partyOf(userId)))
}
// What the signed-in reader is told of an item's save, in the app they are asked in; null for nothing.
function toldOf({item, save}, app, read) {
    const access = accessOf(item, app.projects)
    if (!access.visible || (!app.listed && !app.household && !access.isOwner && !access.isParty)) return null
    const changeList = changesOf(save, read)
        .map(({fieldName, label, text}) => ({fieldName, label, text}))
        .filter(({fieldName}) => !app.household || !QUIET.includes(fieldName))
    if (!changeList.length || onlyRemaining(changeList)) return null
    return {workEffortId: item.workEffortId, workEffortName: item.workEffortName, changeList}
}
// Whether the signed-in reader may read a note of an item they may open.
const readable = event =>
    event.audienceEnumId === recordNotes.PRIVATE
        ? ec.resource.script("component://mr-mantle/service/mantle/work/PrivateNotes.js").readable(event)
        : recordNotes.writerReadable(event)
// What the reader is told of an item, with the note written with its changes when they may read it.
function quoting(told, notes) {
    const note = notes.find(({recordId}) => recordId === told.workEffortId)
    const event = note ? one(recordNotes.EVENT, {communicationEventId: note.communicationEventId}) : null
    if (!event || !readable(event)) return told
    const text = clipped(
        StringUtilities.stripTags(String(event.body ?? ""), " ")
            .replace(/\s+/g, " ")
            .trim()
    )
    return {
        ...told,
        communicationEventId: event.communicationEventId,
        changeList: told.changeList.concat({fieldName: "note", label: ec.l10n.localize("Note"), text})
    }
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
            ? {
                  changeList: first.changeList,
                  communicationEventId: first.communicationEventId || null,
                  summary: wordsOf(first.changeList)
              }
            : {
                  itemList: shown.map(({changeList, ...item}) => ({...item, summary: wordsOf(changeList)})),
                  summary: clipped(shown.map(nameOf).join(", ")) + more
              }),
        recordEntityName: WORK,
        recordId: first.workEffortId
    }
}
// Tells of what the transactions changed, none of them before a time, and of the notes written with it: one notice a user.
function send({transactionIds, fromDate, notes, accessScreenLocation}) {
    const saved = transactionIds.length ? savedItems(transactionIds, fromDate) : []
    const {toldUserIds, quoted} = saved.length ? tell(saved, notes, accessScreenLocation) : {toldUserIds: [], quoted: new Map()}
    // the followers of a note whose notice of the changes had not the note
    for (const {excludeUserIds, ...note} of notes) {
        if (!one(recordNotes.EVENT, {communicationEventId: note.communicationEventId})) continue
        const out = ec.service
            .sync()
            .name("mantle.party.CommunicationServices.notify#RecordFollowers")
            .parameters({
                ...note,
                recordEntityName: WORK,
                kind: "notes",
                excludeUserIds: excludeUserIds.concat(quoted.get(note.communicationEventId) || []),
                accessScreenLocation
            })
            .disableAuthz()
            .call()
        toldUserIds.push(...Array.from(out?.notifiedUserIds || []))
    }
    return unique(toldUserIds)
}
// Tells of the saved items: who was told, and who with each note.
function tell(saved, notes, accessScreenLocation) {
    const authorUserIds = unique(saved.flatMap(({save}) => save.items.map(({row}) => row.changedByUserId)))
    const authorUserId = authorUserIds.length === 1 ? authorUserIds[0] : null
    const itemsFor = new Map()
    for (const entry of saved)
        for (const userId of audience(entry.item, entry.save, authorUserIds)) {
            if (!itemsFor.has(userId)) itemsFor.set(userId, [])
            itemsFor.get(userId).push(entry)
        }
    const listed = readers.appsOf(WORK)
    // who holds none of these is asked in HOME, about their household's work alone
    const ofHomes = readers.appsOf(WORK, true)
    const notices = new Map()
    readers.eachReader(
        Array.from(itemsFor.keys()),
        listed.concat([readers.screenList(accessScreenLocation)], ofHomes),
        saved.length === 1 ? "work item " + saved[0].item.workEffortId : saved.length + " changed work items",
        (account, screens) => {
            const isListed = listed.includes(screens)
            const isHomes = ofHomes.includes(screens)
            const entriesFor = itemsFor.get(account.userId)
            const toldIn = household => {
                const app = {listed: isListed, household, projects: visibleProjects()}
                const read = reader(id => (app.listed || !!household) && mayName(id, app.projects))
                return entriesFor
                    .filter(({item}) => householdOf(item) === household)
                    .map(entry => toldOf(entry, app, read))
                    .filter(item => item)
                    .map(item => (app.listed || household ? quoting(item, notes) : item))
            }
            // a household's work in its own request, for who is in it; the rest as a business's, for who works for one
            const told = Array.from(new Set(entriesFor.map(({item}) => householdOf(item))))
                .flatMap(household => {
                    if (household) return inHousehold(household, () => toldIn(household)) || []
                    return !isHomes && (isListed ? readers.limited() : employed()) ? toldIn(null) : []
                })
                // an item with a note first, as a notice of many names only the first of them
                .sort((one, other) => !one.communicationEventId - !other.communicationEventId)
            if (!told.length) return
            const key = JSON.stringify(told)
            if (!notices.has(key)) notices.set(key, {told, userIds: []})
            notices.get(key).userIds.push(account.userId)
        }
    )
    const toldUserIds = []
    const quoted = new Map()
    for (const {told, userIds} of notices.values()) {
        try {
            const notice = ec
                .makeNotificationMessage()
                .topic(TOPIC)
                .userIds(userIds)
                .directOnly()
                .message(messageOf(told, authorUserId))
            if (told.length === 1) notice.record(WORK, told[0].workEffortId)
            // the topic's link is the business's
            const {openUrl} = ec.resource.script("component://mr-mantle/service/mantle/record/RecordRoutes.js")
            const [{workEffortId: firstId}] = told
            const url = householdOf(one(WORK, {workEffortId: firstId})) && openUrl(WORK, firstId)
            if (url) notice.link(url)
            notice.send()
            toldUserIds.push(...userIds)
            for (const {communicationEventId} of told.slice(0, FIRST_ITEMS))
                if (communicationEventId)
                    quoted.set(
                        communicationEventId,
                        (quoted.get(communicationEventId) || []).concat(Array.from(notice.getNotifyUserIds() ?? []))
                    )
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
    return {toldUserIds, quoted}
}

;({changed, added, noted, assigned, together, send})
