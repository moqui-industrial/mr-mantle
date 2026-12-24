// The notices of assignments to work items, on the topic WorkItemAssigned: a person is told of an item someone else assigned to
// them as it is assigned, and of the items that a change of several (WorkNotices.js together) assigned to them once for all,
// when what it did is committed. An assignment that was refused, or taken back meanwhile, is not told of. Of a confidential
// issue's task only those who may see it are told (mr-pass design-smithy §8.3).
//
// Not inert: it registers work.
const {find, one, unique} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {WORK, nameOf} = ec.resource.script("component://mr-mantle/service/mantle/work/WorkItems.js")
const FIRST_ITEMS = 5
const MARKED_ROLLBACK = 1

// Of the assignments ({workEffortId, partyId}) those that are in place.
function standing(assignments) {
    const by = new Map()
    for (const {workEffortId, partyId} of assignments) by.set(partyId, (by.get(partyId) || []).concat(workEffortId))
    const on = new Set()
    for (const [partyId, ids] of by)
        for (const row of find(WORK + "Party", {partyId, roleTypeId: "Assignee"})
            .condition("workEffortId", "in", ids)
            .conditionDate("fromDate", "thruDate", null)
            .list())
            if (!["WeptDeclined", "WeptUnassigned"].includes(row.statusId)) on.add(partyId + "|" + row.workEffortId)
    return assignments.filter(({workEffortId, partyId}) => on.has(partyId + "|" + workEffortId))
}
const register = assignments =>
    ec.service
        .special()
        .name("mantle.work.TaskServices.notify#TasksAssigned")
        .parameters({assignments, authorUserId: ec.user.userId})
        .registerOnCommit()
// Registers the notices of the assignments a change of several items made: those committed already, each on its own, are told of
// now, the others when the transaction in place commits.
function notifyTogether(assignments) {
    const committed = new Set(
        ec.transaction.runRequireNew(null, "The assignments of work items were not told of", () => {
            const there = standing(assignments)
            if (there.length) register(there)
            return there
        })
    )
    const pending = assignments.filter(assignment => !committed.has(assignment))
    if (pending.length && ec.transaction.isTransactionInPlace() && ec.transaction.getStatus() !== MARKED_ROLLBACK)
        register(pending)
}
function nameOfUser(userId) {
    const account = userId ? one("moqui.security.UserAccount", {userId}) : null
    const party = account?.partyId ? one("mantle.party.PartyDetail", {partyId: account.partyId}) : null
    if (!party) return account?.username || "System"
    return party.organizationName || [party.firstName, party.lastName].filter(Boolean).join(" ") || party.partyId
}
// A notice of one item, or of several with their number and the first of them.
function messageOf(items, authorUserId) {
    const [first] = items
    const projectId = first.rootWorkEffortId
    const shown = items.slice(0, FIRST_ITEMS)
    const more =
        items.length > shown.length ? ec.resource.expand(", and ${count} more", "", {count: items.length - shown.length}) : ""
    return {
        workEffortId: first.workEffortId,
        workEffortName: first.workEffortName || first.workEffortId,
        rootWorkEffortId: projectId,
        projectName: one(WORK, {workEffortId: projectId})?.workEffortName || projectId,
        assignedByName: nameOfUser(authorUserId),
        itemCount: items.length,
        ...(items.length > 1 ? {summary: shown.map(nameOf).join(", ") + more} : {}),
        recordEntityName: WORK,
        recordId: first.workEffortId
    }
}
// Tells the users of the parties of their assignments, all of tasks of projects, but the user who made them.
function send(assignments, authorUserId) {
    const ids = unique(assignments.map(({workEffortId}) => workEffortId))
    const items = new Map(Array.from(find(WORK).condition("workEffortId", "in", ids).list(), row => [row.workEffortId, row]))
    const partyIds = unique(assignments.map(({partyId}) => partyId))
    for (const {userId, partyId} of find("moqui.security.UserAccount")
        .condition("partyId", "in", partyIds)
        .selectField("userId,partyId")
        .list()) {
        if (userId === authorUserId) continue
        const theirs = unique(assignments.filter(row => row.partyId === partyId).map(({workEffortId}) => workEffortId))
        const hidden = new Set(
            Array.from(
                ec.service
                    .sync()
                    .name("mantle.smithy.SmithyIssueServices.get#HiddenTaskIds")
                    .parameters({userId, workEffortIdList: theirs})
                    .disableAuthz()
                    .call()?.workEffortIdList || []
            )
        )
        const told = theirs.filter(id => !hidden.has(id) && items.has(id)).map(id => items.get(id))
        if (!told.length) continue
        ec.makeNotificationMessage()
            .topic("WorkItemAssigned")
            .userId(userId)
            .message(messageOf(told, authorUserId))
            .reasonEnumId("NrAssignment")
            .record(WORK, told[0].workEffortId)
            .send()
    }
}

;({standing, notifyTogether, send})
