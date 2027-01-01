// A household's chores as its people come and go (mr-home plan/design-home-auto.md §1.1, §11; plan/design-core-apps.md §4.6): a guest who is named on one by an
// invitation and taken off it on their page, what ends with the place of somebody who leaves, what a person who takes over a place has with it, and the chores that
// need someone. Chores.js writes what a chore is and ChoreTimes.js its times. Each change holds the household first, which its caller does for somebody who leaves or
// takes a place (party/Household.js), then the chores in the order of their ids, and after them the questions about them (WorkHelp.js).
//
// Not inert: whose request it is counts at each call. CC0 plus patent grant.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {find, one, uncheckedCall, denied, active, ms} = lib
const {text, unique, rowsIn} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const access = ec.resource.script("component://mr-mantle/service/mantle/Access.js")
const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const chores = ec.resource.script("component://mr-mantle/service/mantle/work/ChoreAccess.js")
const times = ec.resource.script("component://mr-mantle/service/mantle/work/ChoreTimes.js")
const people = ec.resource.script("component://mr-mantle/service/mantle/work/ChorePeople.js")
const definitions = ec.resource.script("component://mr-mantle/service/mantle/work/Chores.js")
const guests = ec.resource.script("component://mr-mantle/service/mantle/work/ChoreGuests.js")
const {CHORE, PARTICIPANT, OCCURRENCE, CLOSED, rightsIn, isOn} = chores
const DETAIL = OCCURRENCE + "Detail"
const PARTY = "mantle.work.effort.WorkEffortParty"
const LOG = "moqui.entity.EntityAuditLog"
const [ONE, TURNS, ANYONE] = ["ChaOne", "ChaTurns", "ChaAnyone"]
const GUEST = "HmkGuest"
const PEOPLE = 50
const LISTED = 50
const L = words => ec.l10n.localize(words)
const refuse = (reason, words) => denied(reason, L(words))
const missing = () => refuse("RECORD_UNAVAILABLE", "That chore is not available")
const all = query => Array.from(query.useCache(false).list())
const sorted = ids => unique(ids.filter(Boolean)).sort()
const raised = ({choreId, revision}, fields) =>
    uncheckedCall("update#" + CHORE, {choreId, ...fields, revision: Number(revision) + 1})

// ===== a guest on a chore =====
// Who puts a guest on a chore or takes one off changes that chore: any of them by who arranges the chores, else one of their own (Chores.js mayEdit)
const changes = (chore, rights) => definitions.mayEdit(chore, definitions.idsOn(chore.choreId), rights)
// To take one off gives them nothing, so who arranges the chores need not do any
const mayTakeOff = (organizationPartyId, rights) => rights.hasEdit || people.mayNameGuests(organizationPartyId, rights)
// A chore of the household in use that the user may put a guest on, as an invitation offers it: {choreId, choreName, takesTurns: whether somebody does it already, with whom
// the guest would take turns}; null for any other, and for one that has ended
function forGuest(choreId) {
    const chore = chores.seenChore(text(choreId))
    if (!chore || chore.statusId === "ChoreEnded") return null
    const {organizationPartyId, choreName, assignmentEnumId} = chore
    const rights = rightsIn(organizationPartyId)
    if (!people.mayNameGuests(organizationPartyId, rights) || !changes(chore, rights)) return null
    return {
        choreId: chore.choreId,
        choreName,
        takesTurns: assignmentEnumId !== ANYONE && definitions.idsOn(chore.choreId).length > 0
    }
}
// The chore that p names and the guest, for a change by whom mayChange(organizationPartyId, rights) admits, with the household and the chore held
function forGuestChange(p, mayChange) {
    const organizationPartyId = definitions.holdHome(p.organizationPartyId)
    const partyId = text(p.partyId)
    const chore = chores.seenChore(text(p.choreId))
    if (!chore) missing()
    const rights = rightsIn(organizationPartyId)
    if (!households.inside(households.mode()) || !mayChange(organizationPartyId, rights)) refuse(...people.NOT_BY_YOU)
    if (!changes(chore, rights))
        refuse("PERMISSION_DENIED", "Somebody else is on this chore: who arranges the chores changes it")
    if (households.membershipOf(organizationPartyId, partyId)?.memberKindEnumId !== GUEST)
        refuse("PARTY_UNAVAILABLE", "Choose a guest of the household")
    return {organizationPartyId, partyId, rights, chore: times.holdChore(chore.choreId)}
}
// add#ChoreGuest: after those who are on it, with whom they take turns. On one that is for anyone they find it, and may take it as anyone may. Once: who is on it stays as they are
function addGuest(p) {
    const {organizationPartyId, partyId, rights, chore} = forGuestChange(p, people.mayNameGuests)
    const {choreId, assignmentEnumId} = chore
    const before = definitions.idsOn(choreId)
    if (before.includes(partyId)) return {choreId, isChanged: false}
    if (chore.statusId === "ChoreEnded") refuse("CHORE_ENDED", "This chore has ended")
    const no = people.naming(organizationPartyId, rights)(partyId)
    if (no) refuse(...no)
    if (before.length >= PEOPLE) refuse("PEOPLE_TOO_MANY", "That is more people than a chore has")
    const had = definitions.aroundOf(choreId)
    definitions.storePeople(choreId, [...before, partyId])
    raised(chore, {assignmentEnumId: assignmentEnumId === ONE && before.length ? TURNS : assignmentEnumId})
    times.apart(() => times.settle(choreId))
    guests.settle(organizationPartyId, had, definitions.aroundOf(choreId), {given: [partyId]})
    return {choreId, isChanged: true}
}
// remove#ChoreGuest: off it and off the open time of it, if they have it
function removeGuest(p) {
    const {organizationPartyId, partyId, chore} = forGuestChange(p, mayTakeOff)
    const {choreId} = chore
    const had = definitions.aroundOf(choreId)
    if (!had.includes(partyId)) return {choreId, isChanged: false}
    times.apart(() => takeOff(choreId, partyId))
    guests.settle(organizationPartyId, had, definitions.aroundOf(choreId))
    return {choreId, isChanged: true}
}
// The chores that a guest has in the household in use, which the user may know of: all of them for who organizes it (isAll) or arranges its chores, else the ones that the user
// made, or invited the guest to (isGiven(choreId)). Each {choreId, choreName, canEnd}
function ofGuest(organizationPartyId, partyId, {isAll, isGiven}) {
    const rights = rightsIn(organizationPartyId)
    const named = guests.namedIn(organizationPartyId, partyId).filter(row => row.statusId !== "ChoreEnded")
    const ids = named.map(row => row.choreId)
    const others = guests.havingIn(organizationPartyId, partyId).filter(choreId => !ids.includes(choreId))
    const mine = ec.user.userAccount?.partyId
    const isKnown = ({choreId, createdByPartyId}) =>
        isAll || rights.hasEdit || (!!mine && createdByPartyId === mine) || isGiven(choreId)
    const canEnd = row =>
        households.inside(households.mode()) &&
        mayTakeOff(organizationPartyId, rights) &&
        !!chores.seenChore(row.choreId) &&
        changes(row, rights)
    return [...named, ...rowsIn(CHORE, "choreId", others)]
        .filter(isKnown)
        .map(row => ({choreId: row.choreId, choreName: row.choreName, canEnd: canEnd(row)}))
        .sort((a, b) => a.choreName.localeCompare(b.choreName))
}

// ===== somebody is on a chore no more =====
// Ends the part of a person in a chore inside apart(): their turn, when they are away and their reminder with their row, and the open time that they have, with the
// reminder copied to it and what was asked about it. The round goes on with the next one after them, and what they had by a swap goes back to whose turn it is. With one
// left nobody takes turns, and with nobody left the chore needs someone, until somebody is put on it
function takeOff(choreId, partyId, {hasLeft = false} = {}) {
    const chore = times.holdChore(choreId)
    const theirs = chores.peopleOf(choreId).filter(row => row.partyId === partyId)
    for (const {fromDate} of theirs)
        uncheckedCall("update#" + PARTICIPANT, {choreId, partyId, fromDate, thruDate: ec.user.nowTimestamp})
    const fields = {}
    // what has ended stays as it was
    if (chore.statusId !== "ChoreEnded") {
        if (theirs.length && chore.assignmentEnumId === TURNS && definitions.idsOn(choreId).length < 2)
            fields.assignmentEnumId = ONE
        // anyone who may looks in their place
        if (hasLeft && chore.lookPartyId === partyId) fields.lookPartyId = null
    }
    if (theirs.length || Object.keys(fields).length) raised(chore, fields)
    const openId = times.openOf(choreId)
    if (openId && chores.assigneesOf(openId).includes(partyId)) times.handBack(times.hold(openId), partyId)
    times.settle(choreId)
}
// A person's place in the household has ended (party/Household.js endPlace), which the caller holds. Nothing of it comes back when they do; what they did stays in the history,
// with their name
function leave(organizationPartyId, partyId) {
    const looking = all(
        find(CHORE, {organizationPartyId, lookPartyId: partyId}).condition("statusId", "not-equals", "ChoreEnded")
    )
    const on = [...guests.namedIn(organizationPartyId, partyId), ...looking].map(row => row.choreId)
    times.apart(() => {
        for (const choreId of sorted([...on, ...guests.havingIn(organizationPartyId, partyId)]))
            takeOff(choreId, partyId, {hasLeft: true})
    })
}

// ===== one person in place of another =====
const PERSONS = [
    [CHORE, "choreId", ["lookPartyId", "createdByPartyId"]],
    [OCCURRENCE, "workEffortId", ["turnPartyId", "doneByPartyId", "closedByPartyId", "lookedByPartyId"]]
]
// Two parties are one person: everywhere, by a merge (DuplicateServices merge#Parties, which has asked who may and moves the assignments itself), or in one household, where
// somebody with an account takes the place that was made for them without one (party/Household.js takePlace). The one who stays is on the chores of the other, looks at them
// and has their turns and what they did; who is on a chore as both keeps the place of the one who stays. A chore keeps who added it. The households are held before, and the
// questions of the two follow after (WorkHelp.js mergeParties)
function mergeParties(toPartyId, fromPartyId, organizationPartyId = null) {
    // a server with no household has no chore
    if (!households.ids().length) return
    const of = organizationPartyId ? {organizationPartyId} : {}
    const assigned = all(
        find("mantle.work.effort.WorkEffortAndParty", {partyId: fromPartyId, purposeEnumId: chores.PURPOSE, ...of}).selectField(
            "workEffortId"
        )
    ).map(row => row.workEffortId)
    const [ofChore, ofTime] = [CHORE, DETAIL].map((entity, at) => {
        const is = ec.entity.conditionFactory
        const by = PERSONS[at][2].map(field => is.makeCondition(field, "equals", fromPartyId))
        return all(find(entity, of).condition(is.makeCondition(by, "or")).selectField("choreId")).map(row => row.choreId)
    })
    const named = all(find(PARTICIPANT, {partyId: fromPartyId})).map(row => row.choreId)
    const ids = [...named, ...ofChore, ...ofTime, ...rowsIn(OCCURRENCE, "workEffortId", unique(assigned)).map(row => row.choreId)]
    const here = new Set(rowsIn(CHORE, "choreId", sorted(ids), of).map(row => row.choreId))
    const was = ec.artifactExecution.disableAuthz()
    try {
        chores.own(() => {
            for (const choreId of sorted(ids).filter(id => here.has(id))) {
                times.holdChore(choreId)
                mergeOn(choreId, toPartyId, fromPartyId)
                if (organizationPartyId) handTimes(choreId, toPartyId, fromPartyId)
            }
        })
    } finally {
        if (!was) ec.artifactExecution.enableAuthz()
    }
}
function mergeOn(choreId, toPartyId, fromPartyId) {
    for (const row of all(find(PARTICIPANT, {choreId, partyId: fromPartyId}))) {
        const isTwice = active(row) && definitions.idsOn(choreId).includes(toPartyId)
        const moved = row.cloneValue()
        moved.set("partyId", toPartyId)
        if (isTwice) moved.set("thruDate", ec.user.nowTimestamp)
        row.delete()
        if (!one(PARTICIPANT, moved.getPrimaryKeys())) moved.create()
    }
    // the log knows who was said to have done an open one before, by the party of then: whoever that is now had a part in the work too, and does not look at it
    const openId = times.openOf(choreId)
    if (openId && wasSaid(openId, fromPartyId)) {
        const {doneByPartyId} = one(OCCURRENCE, {workEffortId: openId})
        for (const partyId of [toPartyId, doneByPartyId === fromPartyId ? toPartyId : doneByPartyId])
            uncheckedCall("update#" + OCCURRENCE, {workEffortId: openId, doneByPartyId: partyId})
    }
    for (const [entity, key, fields] of PERSONS)
        for (const field of fields)
            for (const row of all(find(entity, {choreId, [field]: fromPartyId})))
                uncheckedCall("update#" + entity, {[key]: row[key], [field]: toPartyId})
}
const wasSaid = (workEffortId, partyId) =>
    find(LOG, {
        pkPrimaryValue: workEffortId,
        changedEntityName: OCCURRENCE,
        changedFieldName: "doneByPartyId",
        newValueText: partyId
    })
        .useCache(false)
        .count() > 0
// The times of a chore that the one before had, done ones too, are those of who takes their place. Where that person had one at the same moment themself, as they were of
// the household before, they have theirs
function handTimes(choreId, toPartyId, fromPartyId) {
    const {transfer} = ec.resource.script("component://mr-mantle/service/mantle/work/WorkPartyPeriods.js")
    const workEffortIds = all(find(OCCURRENCE, {choreId}).orderBy("workEffortId")).map(row => row.workEffortId)
    const rows = Array.from(rowsIn(PARTY, "workEffortId", workEffortIds)).filter(row =>
        [toPartyId, fromPartyId].includes(row.partyId)
    )
    const end = row => ms(row.thruDate) ?? Infinity
    for (const row of rows.filter(each => each.partyId === fromPartyId)) {
        const {workEffortId, workEffortPartyId, roleTypeId} = row
        const own = rows.filter(
            each => each.partyId === toPartyId && each.workEffortId === workEffortId && each.roleTypeId === roleTypeId
        )
        times.hold(workEffortId)
        if (!own.some(each => ms(each.fromDate) < end(row) && ms(row.fromDate) < end(each))) transfer(row, toPartyId)
        else if (active(row)) uncheckedCall("update#" + PARTY, {workEffortPartyId, thruDate: ec.user.nowTimestamp})
    }
}

// ===== needs someone =====
// find#UnassignedChores: the chores that somebody did who is here no more, or was taken off, and whom nobody is on now, and those whose open time was somebody's until their
// place ended and is nobody's since, for who manages the people of the household and sees its chores. One that nobody takes this time alone is not here, nor whose: who gives
// one up is told of to nobody, and not either once they are gone. One that has an account that is closed for a time keeps what they have, and nothing of it is here
function findUnassigned(p) {
    const organizationPartyId = definitions.home(p.organizationPartyId)
    if (!access.hasIn("HOUSEHOLD_MEMBER_MANAGE", organizationPartyId))
        refuse("PERMISSION_DENIED", "An organizer of the household does that, or gives you leave to")
    if (!rightsIn(organizationPartyId).hasView) return {choreList: []}
    const list = all(
        find(CHORE, {organizationPartyId})
            .condition("statusId", "in", ["ChoreActive", "ChorePaused"])
            .selectField("choreId,choreName,assignmentEnumId")
            .orderBy("choreName,choreId")
    )
    const ids = list.map(row => row.choreId)
    const on = Map.groupBy(rowsIn(PARTICIPANT, "choreId", ids), row => row.choreId)
    const open = all(
        find(DETAIL, {organizationPartyId, outcomeEnumId: null})
            .condition("statusId", "not-in", CLOSED)
            .selectField("workEffortId,choreId")
    )
    const timeOf = new Map(open.map(row => [row.choreId, row.workEffortId]))
    const had = Map.groupBy(
        Array.from(
            rowsIn(
                PARTY,
                "workEffortId",
                open.map(row => row.workEffortId),
                {roleTypeId: "Assignee"}
            )
        ),
        row => row.workEffortId
    )
    // who was here at a moment: a time that was given up before its person left was not taken off them by that
    const places = Map.groupBy(all(find("mantle.party.HouseholdMember", {organizationPartyId})), row => row.partyId)
    const wasHere = ({partyId, thruDate}) =>
        (places.get(partyId) || []).some(
            place => ms(place.fromDate) <= ms(thruDate) && (place.thruDate == null || ms(place.thruDate) > ms(thruDate))
        )
    const lastOf = rows => rows.reduce((last, row) => (!last || ms(row.thruDate) >= ms(last.thruDate) ? row : last), null)
    const needs = list.flatMap(({choreId, choreName, assignmentEnumId}) => {
        const theirs = Array.from(on.get(choreId) || [])
        const times = had.get(timeOf.get(choreId)) || []
        const isNobodys = assignmentEnumId !== ANYONE && !theirs.some(row => active(row))
        const last = lastOf(isNobodys ? theirs : times)
        const isLeft = !isNobodys && !!last && !times.some(row => active(row) && isOn(row)) && last.thruDate != null && !wasHere(last)
        return isNobodys || isLeft ? [{choreId, choreName, formerPartyId: last?.partyId || null}] : []
    })
    return {
        choreList: needs
            .slice(0, LISTED)
            .map(({formerPartyId, ...row}) => ({
                ...row,
                formerName: formerPartyId ? lib.partyName(formerPartyId, {stored: true}) : null
            }))
    }
}
;({forGuest, addGuest, removeGuest, ofGuest, leave, mergeParties, findUnassigned})
