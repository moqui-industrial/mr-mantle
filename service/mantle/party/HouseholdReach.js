// Whom somebody writes to first, calls and finds by the households they are in, and what of another household's does not reach a child who is a guest there
// (mr-home plan/design-core-apps.md §4.8, where the rules have their numbers). Asked by HOME's Comms at each search and message, so whole households are read
// at once, in as many finds for a large family as for a small one. Persons and households by their parties. The caller says nothing of a trust that is
// missing: who is refused reads what they read of somebody who is not here. CC0 plus patent grant.
const {find, unique, rowsIn} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const {TRUSTED} = households
const [PROFILE, MEMBER, RELATIONSHIP] = [
    "mantle.party.HouseholdProfile",
    "mantle.party.HouseholdMember",
    "mantle.party.PartyRelationship"
]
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

// The parties that a person may write to first by the households they live in. Each lives there too or is a guest there, but
//   a child who is a guest, alone where a household of the child's trusts this one (T6);
//   for a child, where this household keeps it so, a guest from a household that it trusts (T9).
// A child who is a guest somewhere has the people who live there, where a household of the child's trusts that one (T6); any other guest has nobody by it. And
// where one's own household and another trust each other, all who live in the two have each other (T3). wanted: the parties that are asked about, null for all
function reachOf(partyId, wanted = null) {
    const {mine, known} = placesOf(partyId)
    const homes = unique(mine.filter(lives).map(placeOf))
    if (!homes.length) return new Set()
    const childHomes = mine.filter(isChild).map(placeOf)
    const visits = childHomes.length ? unique(mine.map(placeOf)).filter(id => !homes.includes(id)) : []
    const people = membersIn("organizationPartyId", [...homes, ...visits])
    const isAtHome = row => homes.includes(placeOf(row))
    const found = new Set(people.filter(row => isAtHome(row) && lives(row)).map(row => row.partyId))
    if (wanted?.every(id => found.has(id))) return found
    const {trusts, both, profileOf} = trustAround(homes, known)

    const guests = people.filter(row => isAtHome(row) && !lives(row) && !found.has(row.partyId))
    const elsewhere = membersIn("partyId", unique(guests.map(row => row.partyId))).filter(lives)
    for (const guest of guests) {
        const home = placeOf(guest)
        const theirs = elsewhere.filter(row => row.partyId === guest.partyId)
        const isLetBy = theirs.filter(isChild).map(placeOf)
        const isHeld = childHomes.includes(home) && profileOf(home)?.childWritesTrustedOnly === "Y"
        if (isLetBy.length && !isLetBy.some(id => trusts(id, home))) continue
        if (isHeld && !theirs.some(row => trusts(home, placeOf(row)))) continue
        found.add(guest.partyId)
    }
    const open = visits.filter(id => childHomes.some(home => trusts(home, id)))
    for (const row of people) if (lives(row) && open.includes(placeOf(row))) found.add(row.partyId)
    for (const row of membersIn("organizationPartyId", unique(homes.flatMap(both)))) if (lives(row)) found.add(row.partyId)
    return found
}

// The givers whose files, drives, calendars, contact books and live locations do not reach a child by the child's name (T7): of the households where the child is
// a guest those that no household of the child's trusts, and the people who live there, but who lives with the child or in a household that is trusted.
// Empty for everybody else
function apartFrom(partyId) {
    const {mine, known} = placesOf(partyId)
    const childHomes = mine.filter(isChild).map(placeOf)
    const homes = mine.filter(lives).map(placeOf)
    const visits = childHomes.length ? unique(mine.map(placeOf)).filter(id => !homes.includes(id)) : []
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
// Whether of two people one is a child whom the other's things do not reach
const areApart = (partyId, otherPartyId) => apartFrom(partyId).has(otherPartyId) || apartFrom(otherPartyId).has(partyId)

;({reachOf, apartFrom, areApart})
