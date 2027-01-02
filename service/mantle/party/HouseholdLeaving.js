// What a person who leaves a household leaves behind (mr-home plan/design-core-apps.md §4.6): the open tasks of the household that
// were theirs to do have nobody and wait for an organizer to give them on, their turns at its chores end and the round goes on, what they asked and were asked about its work ends, they follow none of its records, what
// they shared with it is shared no more, and the help for a child to sign in passes to another household of the child. What each app
// of the application keeps besides is asked of the app before (mr-home get#LeavingItems). Called by Household.js endMember, in its
// transaction. CC0 plus patent grant.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const household = ec.resource.script("component://mr-mantle/service/mantle/party/Household.js")
const {find, one, rows, active, uncheckedCall} = lib
const WORK = "mantle.work.effort.WorkEffort"
const PARTY = "mantle.work.effort.WorkEffortParty"
const MEMBER = "mantle.party.HouseholdMember"
const DONE = ["WeComplete", "WeClosed", "WeCancelled"]
const LISTED = 50

// The assignments of the household's open tasks
function assignments(organizationPartyId, conditions = {}) {
    const open = Array.from(
        find(WORK, {organizationPartyId, workEffortTypeEnumId: "WetTask"})
            .condition("statusId", "not-in", DONE)
            .selectField("workEffortId")
            .useCache(false)
            .list(),
        row => row.workEffortId
    )
    if (!open.length) return []
    return Array.from(
        find(PARTY, {roleTypeId: "Assignee", ...conditions})
            .condition("workEffortId", "in", open)
            .orderBy("workEffortId,fromDate")
            .useCache(false)
            .list()
    )
}
const theirs = (organizationPartyId, partyId) => assignments(organizationPartyId, {partyId}).filter(row => active(row))
// Their turns, reminders and open times of the household's chores, before its other tasks (work/ChorePlaces.js)
const endChores = (organizationPartyId, partyId) =>
    ec.resource.script("component://mr-mantle/service/mantle/work/ChorePlaces.js").leave(organizationPartyId, partyId)
// Nobody does them for now: the household's history keeps who did. Who leaves by themselves is in the household's request no more, where
// those that follow the task are told of the change, so that is the system's work.
// onlyRepairs: of somebody who stays as a guest, who keeps the tasks that were given to them and sees no repair any more
function unassign(organizationPartyId, partyId, {onlyRepairs = false} = {}) {
    const {lockWork} = ec.resource.script("component://mr-mantle/service/mantle/work/WorkPeriods.js")
    const {isRepair} = ec.resource.script("component://mr-mantle/service/mantle/work/RepairTasks.js")
    const thruDate = ec.user.nowTimestamp
    const end = () => {
        for (const {workEffortId, workEffortPartyId} of theirs(organizationPartyId, partyId)) {
            const repair = isRepair(one(WORK, {workEffortId}))
            if (onlyRepairs && !repair) continue
            lockWork(workEffortId)
            uncheckedCall("update#" + PARTY, {workEffortPartyId, thruDate})
            // a page that was opened before says so when somebody presses a button there
            if (repair) ec.resource.script("component://mr-mantle/service/mantle/work/HouseholdRepairs.js").touch(workEffortId)
        }
    }
    if (partyId === ec.user.userAccount?.partyId) ec.artifactExecution.runAsSystem(end)
    else end()
}
// What a person has of the household's things, in these roles: rows of AssetPartyAssignment (Belongings.js OWNER, OPERATOR)
const HAS = "mantle.product.asset.AssetPartyAssignment"
const thingsOf = (organizationPartyId, partyId, roleTypeIds) =>
    Array.from(rows(HAS, {partyId})).filter(
        row =>
            roleTypeIds.includes(row.roleTypeId) &&
            active(row) &&
            one("mantle.product.asset.Asset", {assetId: row.assetId})?.ownerPartyId === organizationPartyId
    )
function endHaving({assetPartyAssignmentId, assetId, fromDate}) {
    const thruDate = ec.user.nowTimestamp
    // a form of the thing that was opened before finds it changed
    uncheckedCall("update#mantle.product.asset.Asset", {assetId, besideDate: thruDate})
    // one of this same moment was never so
    if (lib.ms(fromDate) >= lib.ms(thruDate)) uncheckedCall("delete#" + HAS, {assetPartyAssignmentId})
    else uncheckedCall("update#" + HAS, {assetPartyAssignmentId, thruDate})
}
// They drive its vehicles no more, as they left or are a guest now, so that who is told of the papers is somebody there. What was theirs says so
// still: it stays in the house
function endDriving(organizationPartyId, partyId) {
    const end = () => thingsOf(organizationPartyId, partyId, ["Operator"]).forEach(endHaving)
    if (partyId === ec.user.userAccount?.partyId) ec.artifactExecution.runAsSystem(end)
    else end()
}
// What is theirs and what they drive is of who takes their place
function handThings(organizationPartyId, fromPartyId, toPartyId) {
    for (const row of thingsOf(organizationPartyId, fromPartyId, ["Owner", "Operator"])) {
        endHaving(row)
        const {assetId, roleTypeId} = row
        uncheckedCall("create#" + HAS, {assetId, roleTypeId, partyId: toPartyId, fromDate: ec.user.nowTimestamp})
    }
}
// The records of the household that they follow: who left is told of none of them any more, and who is a guest now (isGuest, once their place as one is there) of those alone that they may
// open. What they follow elsewhere stays.
const FOLLOWER = "mantle.record.RecordFollower"
function endFollows(organizationPartyId, partyId, {isGuest = false} = {}) {
    const {householdOf} = ec.resource.script("component://mr-mantle/service/mantle/record/RecordRoutes.js")
    for (const {userId} of rows("moqui.security.UserAccount", {partyId}))
        for (const {recordEntityName, recordId} of rows(FOLLOWER, {userId})) {
            if (householdOf(recordEntityName, recordId) !== organizationPartyId) continue
            if (isGuest && opensFor(userId, recordEntityName, recordId)) continue
            uncheckedCall("delete#" + FOLLOWER, {recordEntityName, recordId, userId})
        }
}
const opensFor = (userId, recordEntityName, recordId) =>
    Array.from(
        uncheckedCall("mantle.party.CommunicationServices.filter#RecordVisibleUsers", {
            ...{recordEntityName, recordId},
            userIds: [userId],
            anyApp: true
        }).visibleUserIds || []
    ).includes(userId)
// What they asked of somebody there and nobody answered, and what they were asked: an answer they gave stays with its question
const endQuestions = (organizationPartyId, partyId) =>
    ec.resource.script("component://mr-mantle/service/mantle/work/WorkHelp.js").endOfPerson(organizationPartyId, partyId)
// The tasks given to the person of a place are those of who takes it: they are one person (Household.js takePlace)
function handTasks(organizationPartyId, fromPartyId, toPartyId) {
    const {transfer} = ec.resource.script("component://mr-mantle/service/mantle/work/WorkPartyPeriods.js")
    const {lockWork} = ec.resource.script("component://mr-mantle/service/mantle/work/WorkPeriods.js")
    const was = ec.artifactExecution.disableAuthz()
    try {
        const own = theirs(organizationPartyId, toPartyId).map(row => row.workEffortId)
        for (const row of theirs(organizationPartyId, fromPartyId)) {
            lockWork(row.workEffortId)
            if (!own.includes(row.workEffortId)) transfer(row, toPartyId)
        }
    } finally {
        if (!was) ec.artifactExecution.enableAuthz()
    }
}
// find#UnassignedTasks: those that somebody who is here no more had and nobody has now, for who manages the people. One that the user may
// not see is left out, as it is anywhere else, and so is one that an app gives on by a service of its own, as a chore (find#UnassignedChores)
// or a repair (HouseholdRepairs.js leftBehind).
function findUnassigned(p) {
    const {id} = household.reading(p.organizationPartyId)
    household.requireIn("HOUSEHOLD_MEMBER_MANAGE", id)
    const here = households.peopleOf(id, true)
    const byTask = new Map()
    for (const row of assignments(id)) byTask.set(row.workEffortId, (byTask.get(row.workEffortId) || []).concat(row))
    const {recordSeen} = ec.resource.script("component://mr-mantle/service/mantle/search/SearchScope.js")
    const hasOwnService = ec.resource.script("component://mr-mantle/service/mantle/work/WorkScope.js").isOwnService()
    const taskList = []
    for (const [workEffortId, assigned] of byTask) {
        const last = assigned[assigned.length - 1]
        if (taskList.length >= LISTED || assigned.some(row => active(row)) || here.includes(last.partyId)) continue
        const work = one(WORK, {workEffortId})
        if (hasOwnService(work) || !recordSeen("MantleTask", workEffortId)) continue
        taskList.push({
            workEffortId,
            workEffortName: work.workEffortName,
            formerName: lib.partyName(last.partyId, {stored: true})
        })
    }
    return {taskList}
}
// The household of the place keeps the child's sign-in no more. Another one where they are a child does from now, the one they have been in
// longest, and what is allowed to their account stays, for it to say. With none what was allowed goes off, and nothing goes on, as who agreed
// to it looks after the child no more. The child is told, but not who is an adult now, for whom it says nothing.
const LET_GO =
    "No household keeps your sign-in now, so this is off for your account: links that work without an account, mail accounts of other servers, outside numbers, and AI agents or captions around you."
function passSignIn(member, isAdultNow = false) {
    const {partyId} = member
    const others = rows(MEMBER, {partyId, memberKindEnumId: "HmkChild"}).filter(row => active(row))
    const next = others.sort((a, b) => lib.ms(a.fromDate) - lib.ms(b.fromDate))[0]
    if (next) {
        uncheckedCall("update#" + MEMBER, {householdMemberId: next.householdMemberId, managesSignIn: "Y"})
        return
    }
    const accounts = rows("moqui.security.UserAccount", {partyId})
    const changed = accounts.filter(
        ({userId}) => uncheckedCall("org.moqui.agent.AccountPolicyServices.withdraw#Allowances", {userId}).changed
    )
    if (changed.length && !isAdultNow) household.tell(member, null, LET_GO)
}

;({endChores, unassign, endDriving, endFollows, endQuestions, handTasks, handThings, findUnassigned, passSignIn})
