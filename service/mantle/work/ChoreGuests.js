// Chores of a guest (mr-home plan/design-home-auto.md §1.1): the app, and CHORE_DO with it, come with the first chore that names them and end with the last,
// by the rule of an app that is given with a thing (party/Household.js keepApp), whose comment says what of it an organizer's own switch keeps. A chore is theirs
// while it names them, paused too, or while they have the open time of one. Every writer of a chore's people is a service of chores and calls settle(): who may
// name them was asked before (ChorePeople.js naming). It is called with the household held, which comes before the chore (Chores.js). Chores stays while a Done or a Skip may
// bring something of theirs back, so what one ends, which holds the chore alone, is left to the job. An Undo (ChoreActs.js reopen) gives nothing and brings back what was
// theirs: Chores with it where it had ended with the last chore, and not where an organizer had turned it off.
//
// Not inert: whose request it is counts at each call. CC0 plus patent grant.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {find, rows, active, ms} = lib
const {unique, rowsIn} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const chores = ec.resource.script("component://mr-mantle/service/mantle/work/ChoreAccess.js")
const {APP_KEY} = ec.resource.script("component://mr-mantle/service/mantle/work/ChorePeople.js")
const times = () => ec.resource.script("component://mr-mantle/service/mantle/work/ChoreTimes.js")
const household = () => ec.resource.script("component://mr-mantle/service/mantle/party/Household.js")
const {CHORE, PARTICIPANT, OCCURRENCE, CLOSED, PURPOSE, isOn} = chores
const PARTY = "mantle.work.effort.WorkEffortParty"
const DETAIL = OCCURRENCE + "Detail"
const APP = "mantle.party.HouseholdMemberApp"
const GUEST = "HmkGuest"
const all = query => Array.from(query.useCache(false).list())

// The chores of a household that name a person (ids), ended ones too
function namedIn(organizationPartyId, partyId) {
    const on = all(find(PARTICIPANT, {partyId})).filter(row => active(row))
    return rowsIn(CHORE, "choreId", unique(on.map(row => row.choreId)), {organizationPartyId})
}
// The open times of its chores that a person has (ids of the chores)
function havingIn(organizationPartyId, partyId) {
    const query = find(OCCURRENCE + "OfPerson", {
        partyId,
        roleTypeId: "Assignee",
        organizationPartyId,
        purposeEnumId: PURPOSE,
        outcomeEnumId: null
    })
        .condition("statusId", "not-in", CLOSED)
        .conditionDate("fromDate", "thruDate", ec.user.nowTimestamp)
    const has = all(query).filter(row => isOn({roleTypeId: "Assignee", statusId: row.partyStatusId}))
    if (!has.length) return []
    const held = rowsIn(OCCURRENCE, "workEffortId", unique(has.map(row => row.workEffortId)))
    return unique(held.map(row => row.choreId))
}
const hasAny = (organizationPartyId, partyId) =>
    namedIn(organizationPartyId, partyId).some(row => row.statusId !== "ChoreEnded") ||
    havingIn(organizationPartyId, partyId).length > 0
// Whether a Done or a Skip may still be taken back that they pressed, or that was of a chore or a time of theirs, by whomever: one of the last day of a chore ends it, and
// one that they had alone leaves them nothing
function mayComeBack(organizationPartyId, partyId) {
    const is = ec.entity.conditionFactory
    // until the end of the day after it, wherever that is
    const since = new Date(ms(ec.user.nowTimestamp) - 3 * 86400000)
    const lately = ["doneDate", "lookedDate"].map(field => is.makeCondition(field, "greater-equals", since))
    const closed = all(
        find(DETAIL, {organizationPartyId})
            .condition("outcomeEnumId", "in", ["ChoDone", "ChoSkipped"])
            .condition(is.makeCondition(lately, "or"))
    )
    if (!closed.length) return false
    const {DID, OFF_LIST, undosOf} = times()
    const ids = closed.map(row => row.workEffortId)
    // who has one only for having done it has it no more then
    const had = rowsIn(PARTY, "workEffortId", ids, {partyId, roleTypeId: "Assignee"}).filter(
        row => row.statusId === OFF_LIST || (active(row) && row.expectationEnumId !== DID)
    )
    const on = new Set([
        ...had.map(row => row.workEffortId),
        ...namedIn(organizationPartyId, partyId).map(row => row.choreId)
    ])
    const theirs = closed.filter(row => row.closedByPartyId === partyId || on.has(row.choreId) || on.has(row.workEffortId))
    if (!theirs.length) return false
    const byId = new Map(rowsIn(CHORE, "choreId", unique(theirs.map(row => row.choreId))).map(row => [row.choreId, row]))
    const undos = undosOf(theirs.map(row => ({chore: byId.get(row.choreId), work: row, time: row})))
    return Array.from(undos.values()).some(undo => undo.thruDate)
}
// What Chores stays on for, of a guest
const isWanted = (organizationPartyId, partyId) =>
    hasAny(organizationPartyId, partyId) || mayComeBack(organizationPartyId, partyId)
// The place of a guest whose bundle has the app at all; null for everybody else
function guestOf(organizationPartyId, partyId) {
    const member = households.membershipOf(organizationPartyId, partyId)
    const isGuest = member?.memberKindEnumId === GUEST && !!member.householdBundleId
    const {householdBundleId} = member || {}
    return isGuest && rows("mantle.party.HouseholdBundleApp", {householdBundleId, appKey: APP_KEY}).length ? member : null
}
function keep(organizationPartyId, partyId, how = {}) {
    const member = guestOf(organizationPartyId, partyId)
    if (member) household().keepApp(member, APP_KEY, {...how, isWanted: () => isWanted(organizationPartyId, partyId)})
}
// After a change of who is on a chore or has it. before and after: the party ids of those who had to do with it. given: of those who have now, whom it was given to by this:
// whom the chore newly names, or who was given a time of it. back: to whom it came back
function settle(organizationPartyId, before, after, {given = [], back = []} = {}) {
    for (const partyId of given) keep(organizationPartyId, partyId, {isGiven: true})
    for (const partyId of back) keep(organizationPartyId, partyId, {isBack: true})
    for (const partyId of before.filter(id => !after.includes(id))) keep(organizationPartyId, partyId)
}
// After somebody became a guest, whose chores stay (party/Household.js changeKind). hadApp: whether Chores was on for them until then: one that an organizer had turned
// off stays off
const becameGuest = (organizationPartyId, partyId, hadApp) => keep(organizationPartyId, partyId, {isGiven: hadApp})
// For the job (ChoreTimes.js run): of the guests whom a rule gave Chores those who have no chore any more, as the last one was done, or its day passed, and cannot be taken
// back. Each in a transaction of its own by alone(who, body); one that fails is logged and keeps no other
function sweep(alone) {
    const on = all(find(APP, {appKey: APP_KEY, byRule: "Y"}).conditionDate("fromDate", "thruDate", ec.user.nowTimestamp))
    const places = rowsIn("mantle.party.HouseholdMember", "householdMemberId", unique(on.map(row => row.householdMemberId)), {
        memberKindEnumId: GUEST
    })
    const isOver = ({organizationPartyId, partyId}) => !isWanted(organizationPartyId, partyId)
    for (const place of places.filter(row => active(row) && isOver(row)))
        alone("of guest " + place.partyId, () => keep(place.organizationPartyId, place.partyId))
}
;({APP_KEY, settle, becameGuest, namedIn, havingIn, sweep})
