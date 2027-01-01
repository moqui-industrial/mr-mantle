// Whom somebody writes to first, calls and finds by the households they are in, and what somebody gives by name that does not reach whom it is for, where
// one of the two is a child (mr-home plan/design-core-apps.md §4.8, where the rules have their numbers). Asked at each search, message, file and place, so whole
// households are read at once, in as many finds for a large family as for a small one. Persons and households by their parties. The caller says nothing of a trust
// that is missing: who is refused reads what they read of somebody who is not here. CC0 plus patent grant.
const {find, unique, rowsIn} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const {TRUSTED} = households
const [PROFILE, MEMBER, RELATIONSHIP] = [
    "mantle.party.HouseholdProfile",
    "mantle.party.HouseholdMember",
    "mantle.party.PartyRelationship"
]
const ACCOUNT = "moqui.security.UserAccount"
const lives = row => households.LIVES_THERE.includes(row.memberKindEnumId)
const isChild = row => row.memberKindEnumId === "HmkChild"
const placeOf = row => row.organizationPartyId
const current = search => Array.from(search.conditionDate("fromDate", "thruDate", ec.user.nowTimestamp).useCache(false).list())
const membersIn = (field, ids) => (ids.length ? current(find(MEMBER).condition(field, "in", ids)) : [])
// A person's memberships, {mine}, with every household of the server, {known}, which is read once
function placesOf(partyId) {
    const rows = partyId ? membersIn("partyId", [partyId]) : []
    const known = rows.length ? new Set(households.ids()) : new Set()
    return {mine: rows.filter(row => known.has(placeOf(row))), known}
}

// Whom some households trust and who trusts them, by one read: trusts(household, other), both(household): those that trust it as it does them, and
// profileOf. As Households.js trust: neither of the two is closed
function trustAround(homes, known) {
    const is = ec.entity.conditionFactory
    const either = is.makeCondition(
        [is.makeCondition("fromPartyId", "in", homes), is.makeCondition("toPartyId", "in", homes)],
        "or"
    )
    const rows = homes.length ? current(find(RELATIONSHIP, {relationshipTypeEnumId: TRUSTED}).condition(either)) : []
    const ends = unique([...homes, ...rows.flatMap(row => [row.fromPartyId, row.toPartyId])])
    const profiles = new Map(rowsIn(PROFILE, "organizationPartyId", ends).map(row => [row.organizationPartyId, row]))
    const here = new Set(ends.filter(partyId => known.has(partyId) && !profiles.get(partyId)?.closedDate))
    const pairs = new Set(
        rows.filter(row => here.has(row.fromPartyId) && here.has(row.toPartyId)).map(row => row.fromPartyId + ">" + row.toPartyId)
    )
    const trusts = (home, other) => pairs.has(home + ">" + other)
    return {
        trusts,
        both: home => ends.filter(other => trusts(home, other) && trusts(other, home)),
        profileOf: partyId => profiles.get(partyId)
    }
}

// Of people, guests who live in no household here above all, those whose account is guarded: each is a child, whom nobody's trust covers
function guardedOf(partyIds) {
    const {guardedAmong} = ec.resource.script("component://framework/service/org/moqui/agent/AccountPolicy.js")
    const accounts = rowsIn(ACCOUNT, "partyId", unique(partyIds))
    const guarded = accounts.length ? guardedAmong(accounts.map(account => account.userId)) : new Set()
    return new Set(accounts.filter(account => guarded.has(account.userId)).map(account => account.partyId))
}

// Whom a person may write to first by the households they live in, {found, held}: found lives there too or is a guest there, but
//   a child who is a guest, alone where a household of the child's trusts this one (T6), and so not one who lives nowhere here;
//   for a child, where this household keeps it so, a guest from a household that it trusts (T9): the others are held.
// A child who is a guest somewhere has the people who live there, where a household of the child's trusts that one (T6); any other guest has nobody by it. And
// where one's own household and another trust each other, all who live in the two have each other (T3). wanted: the parties that are asked about, null for all
function firstOf(partyId, wanted = null) {
    const {mine, known} = placesOf(partyId)
    const homes = unique(mine.filter(lives).map(placeOf))
    const [found, held] = [new Set(), new Set()]
    if (!homes.length) return {found, held}
    const childHomes = mine.filter(isChild).map(placeOf)
    const visits = childHomes.length ? unique(mine.map(placeOf)).filter(id => !homes.includes(id)) : []
    const people = membersIn("organizationPartyId", [...homes, ...visits])
    const isAtHome = row => homes.includes(placeOf(row))
    for (const row of people) if (isAtHome(row) && lives(row)) found.add(row.partyId)
    if (wanted?.every(id => found.has(id))) return {found, held}
    const {trusts, both, profileOf} = trustAround(homes, known)

    const guests = people.filter(row => isAtHome(row) && !lives(row) && !found.has(row.partyId))
    const elsewhere = membersIn("partyId", unique(guests.map(row => row.partyId))).filter(lives)
    const homesOf = guest => elsewhere.filter(row => row.partyId === guest.partyId)
    const strays = guests.filter(guest => !homesOf(guest).length)
    const guarded = strays.length ? guardedOf(strays.map(row => row.partyId)) : new Set()
    for (const guest of guests) {
        const home = placeOf(guest)
        const theirs = homesOf(guest)
        const isLetBy = theirs.filter(isChild).map(placeOf)
        const isHeld = childHomes.includes(home) && profileOf(home)?.childWritesTrustedOnly === "Y"
        if (guarded.has(guest.partyId) || (isLetBy.length && !isLetBy.some(id => trusts(id, home)))) continue
        if (isHeld && !theirs.some(row => trusts(home, placeOf(row)))) held.add(guest.partyId)
        else found.add(guest.partyId)
    }
    const open = visits.filter(id => childHomes.some(home => trusts(home, id)))
    for (const row of people) if (lives(row) && open.includes(placeOf(row))) found.add(row.partyId)
    for (const row of membersIn("organizationPartyId", unique(homes.flatMap(both)))) if (lives(row)) found.add(row.partyId)
    return {found, held: new Set(Array.from(held).filter(id => !found.has(id)))}
}
const reachOf = (partyId, wanted = null) => firstOf(partyId, wanted).found

// ----- a child and the people of another household -----
// A child who is a guest of a household that no household of theirs trusts is kept apart from it and from who lives there (T7), but who lives with the child or in a
// household that is trusted. This side of it: the child asks. Empty for everybody else
function strangersTo({mine, known}, partyId) {
    const childHomes = mine.filter(isChild).map(placeOf)
    const homes = mine.filter(lives).map(placeOf)
    const isAlone = mine.length > 0 && !homes.length && guardedOf([partyId]).size > 0
    const visits = childHomes.length || isAlone ? unique(mine.map(placeOf)).filter(id => !homes.includes(id)) : []
    if (!visits.length) return new Set()
    const {trusts} = trustAround(childHomes, known)
    const isTrusted = id => childHomes.some(home => trusts(home, id))
    const apart = visits.filter(id => !isTrusted(id))
    const there = unique(
        membersIn("organizationPartyId", apart)
            .filter(lives)
            .map(row => row.partyId)
    )
    const isNear = row => lives(row) && (homes.includes(placeOf(row)) || isTrusted(placeOf(row)))
    const near = new Set(
        membersIn("partyId", there)
            .filter(isNear)
            .map(row => row.partyId)
    )
    return new Set([...apart, ...there.filter(id => !near.has(id))])
}
// The other side: the children who are guests where this person lives, {apart}, and those whose things do not reach the person, {shut}: these, and the children of a
// household where the person is a guest, unless the person lives in a household that one of the child's trusts, or the child holds the right to invite guests
// there (T10). Neither has a child whom the person lives with
function childrenFrom({mine, known}) {
    const homes = unique(mine.filter(lives).map(placeOf))
    const visits = unique(mine.map(placeOf)).filter(id => !homes.includes(id))
    const around = membersIn("organizationPartyId", [...homes, ...visits])
    const guests = around.filter(row => homes.includes(placeOf(row)) && !lives(row)).map(row => row.partyId)
    const hosts = around.filter(row => visits.includes(placeOf(row)) && isChild(row))
    const ids = unique([...guests, ...hosts.map(row => row.partyId)])
    if (!ids.length) return {apart: [], shut: []}
    const elsewhere = membersIn("partyId", ids).filter(lives)
    const strays = guests.filter(id => !elsewhere.some(row => row.partyId === id))
    const guarded = strays.length ? guardedOf(strays) : new Set()
    const {trusts} = trustAround(unique(elsewhere.filter(isChild).map(placeOf)), known)
    const isApart = id => {
        const theirs = elsewhere.filter(row => row.partyId === id)
        if (!theirs.length) return guarded.has(id)
        const isNear = row => homes.includes(placeOf(row)) || (isChild(row) && homes.some(home => trusts(placeOf(row), home)))
        return theirs.some(isChild) && !theirs.some(isNear)
    }
    const far = ids.filter(isApart)
    const mayShare = id => hosts.some(row => row.partyId === id && invites(row))
    return {apart: far.filter(id => guests.includes(id)), shut: far.filter(id => !mayShare(id))}
}
// Whether a child shares with every guest of the household, as who may invite guests does
function invites({partyId, organizationPartyId}) {
    const {heldIn} = ec.resource.script("component://mr-mantle/service/mantle/Access.js")
    const userIds = rowsIn(ACCOUNT, "partyId", [partyId]).map(account => account.userId)
    return heldIn(userIds, "HOUSEHOLD_GUEST_INVITE", organizationPartyId).length > 0
}
// The givers whose files, drives, calendars, events, contact books and live locations do not reach a person by the person's name, both rules in one (T7, T10)
function apartFrom(partyId) {
    const places = placesOf(partyId)
    if (!places.mine.length) return new Set()
    return new Set([...strangersTo(places, partyId), ...childrenFrom(places).shut])
}
// For chat and calls, asked by either of the two: {apart, answers}. apart: a child who is a guest there and the people there, who write to each other and call only in
// the rooms with others that they share. answers: the children among them who may write to this person first, as a guest of their own home, and whom this one
// answers in the conversation that is there
function pairsOf(partyId) {
    const places = placesOf(partyId)
    if (!places.mine.length) return {apart: new Set(), answers: new Set()}
    const [mine, theirs] = [strangersTo(places, partyId), childrenFrom(places).apart]
    const found = mine.size ? reachOf(partyId) : new Set()
    const answers = new Set(theirs.filter(id => reachOf(id, [partyId]).has(partyId)))
    const isOpen = id => found.has(id) || answers.has(id)
    return {apart: new Set([...mine, ...theirs].filter(id => !isOpen(id))), answers}
}
const keptApart = partyId => pairsOf(partyId).apart
// Whether what the user gives a person by name reaches them; true with no households
const reaches = (partyId, giverPartyId = ec.user.userAccount?.partyId) =>
    !partyId || !giverPartyId || partyId === giverPartyId || !households.ids().length || !apartFrom(partyId).has(giverPartyId)
// Whether the user may be a child as these rules have it: one in a household, or a guest alone. An adult gives to whom they like
function isHeldBack() {
    const {mine} = placesOf(ec.user.userAccount?.partyId)
    return mine.some(isChild) || (mine.length > 0 && !mine.some(lives))
}
// Whether a child (the user) gives things by name to a person, true for everybody else and of somebody of no household here: what an adult gives somebody else's child
// is taken, and does not arrive, and nobody is told that
function mayGive(partyId) {
    const me = ec.user.userAccount?.partyId
    return !partyId || partyId === me || !isHeldBack() || !childrenFrom(placesOf(partyId)).shut.includes(me)
}
// Of accounts (ids) that a notice with the words of a giver is for, those it reaches
function reachedUsers(userIds, giverPartyId = ec.user.userAccount?.partyId) {
    const ids = Array.from(userIds || [])
    if (!ids.length || !giverPartyId || !households.ids().length) return ids
    const partyOf = new Map(rowsIn(ACCOUNT, "userId", ids).map(account => [account.userId, account.partyId]))
    return ids.filter(id => reaches(partyOf.get(id), giverPartyId))
}
// Who gives a thing from now on, as somebody (the user) gives it to a person who has it already: who gave it before, or the user where that one's does not reach
function giverAfter(partyId, {userId, ownerPartyId}) {
    if (!partyId || !households.ids().length) return userId || null
    const before = userId ? rowsIn(ACCOUNT, "userId", [userId])[0]?.partyId : ownerPartyId
    return before && !reaches(partyId, before) ? ec.user.userId : userId || null
}

;({guardedOf, reachOf, firstOf, apartFrom, pairsOf, keptApart, reaches, isHeldBack, mayGive, reachedUsers, giverAfter})
