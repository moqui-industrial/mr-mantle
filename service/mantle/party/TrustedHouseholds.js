// The households that a household trusts, as its organizers choose them (mr-home plan/design-core-apps.md §4.8, design-media.md §8; HouseholdServices.xml). What
// trust opens is said by each rule that asks for it (Households.js trust). It is no list of the households of the server: offered are those alone that a guest
// of this one lives in, and those where somebody who lives here is a guest, and any other is refused as one that does not exist, after the same reads. The other household
// is told nothing. A trust is kept when the last guest between the two leaves, and ends with a date. CC0 plus patent grant.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const access = ec.resource.script("component://mr-mantle/service/mantle/Access.js")
const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const household = ec.resource.script("component://mr-mantle/service/mantle/party/Household.js")
const {text, unique, rowsIn} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {rows} = lib
const [VIEW, ACCESS] = ["HOUSEHOLD_VIEW", "HOUSEHOLD_ACCESS_MANAGE"]
const [MEMBER, RELATIONSHIP] = ["mantle.party.HouseholdMember", "mantle.party.PartyRelationship"]
const {TRUSTED} = households
const lives = row => households.LIVES_THERE.includes(row.memberKindEnumId)
const says = (words, values) => ec.resource.expand(words, "", values)

const currentOf = organizationPartyId =>
    household.current(RELATIONSHIP, {fromPartyId: organizationPartyId, relationshipTypeEnumId: TRUSTED})
// What this household knows of others by its people: {offered: the ids of those that may be named, described}
function around(home) {
    const people = household.current(MEMBER, {organizationPartyId: home})
    const own = people.filter(lives).map(row => row.partyId)
    const guests = people.filter(row => !lives(row)).map(row => row.partyId)
    const placesOf = new Map(
        own
            .concat(guests)
            .map(partyId => [partyId, households.membershipsOf(partyId).filter(row => row.organizationPartyId !== home)])
    )
    const homesOf = partyId => (placesOf.get(partyId) || []).filter(lives).map(row => row.organizationPartyId)
    const visited = own.flatMap(partyId =>
        placesOf
            .get(partyId)
            .filter(row => !lives(row))
            .map(row => row.organizationPartyId)
    )
    const found = unique(guests.flatMap(homesOf).concat(visited))
    const profiles = rowsIn("mantle.party.HouseholdProfile", "organizationPartyId", found)
    const closed = new Set(profiles.filter(row => row.closedDate).map(row => row.organizationPartyId))
    const nameOf = partyId => lib.partyName(partyId, {stored: true})
    const byName = partyIds =>
        partyIds.map(partyId => ({partyId, name: nameOf(partyId)})).sort((a, b) => a.name.localeCompare(b.name))
    // Its own name where somebody who lives here is or was in it, and else by the guest who lives in it, or who did
    function described(organizationPartyId) {
        const were = rows(MEMBER, {organizationPartyId})
        const from = byName(guests.filter(partyId => homesOf(partyId).includes(organizationPartyId)))
        const guestNameList = from.map(guest => guest.name)
        if (were.some(row => own.includes(row.partyId)))
            return {organizationPartyId, name: nameOf(organizationPartyId), guestNameList}
        const lived = unique(were.filter(lives).map(row => row.partyId))
        const [guest] = from.length
            ? from
            : byName(
                  lived.filter(
                      partyId => rows(MEMBER, {organizationPartyId: home, partyId, memberKindEnumId: "HmkGuest"}).length > 0
                  )
              )
        if (!guest)
            return {organizationPartyId, name: ec.l10n.localize("A household that nobody here knows any more"), guestNameList}
        const isOneOf = homesOf(guest.partyId).length > 1
        return {
            organizationPartyId,
            name: says(isOneOf ? "One of ${name}'s households" : "${name}'s household", {name: guest.name}),
            guestNameList
        }
    }
    return {offered: found.filter(id => !closed.has(id)), described}
}
const listed = list =>
    list.sort((a, b) => a.name.localeCompare(b.name) || (a.organizationPartyId < b.organizationPartyId ? -1 : 1))

// get#TrustedHouseholds
function list(p) {
    const {id} = household.reading(p.organizationPartyId)
    household.requireIn(VIEW, id)
    const canChange = access.hasIn(ACCESS, id) && !lib.one("mantle.party.HouseholdProfile", {organizationPartyId: id})?.closedDate
    const {offered, described} = around(id)
    const trusted = new Map(currentOf(id).map(row => [row.toPartyId, row]))
    return {
        trustedList: listed(Array.from(trusted, ([partyId, {fromDate}]) => ({...described(partyId), fromDate}))),
        offerList: canChange ? listed(offered.filter(partyId => !trusted.has(partyId)).map(described)) : [],
        canChange
    }
}
// The household of a change, held, and what is known around it, read before anything is refused
function changing(p) {
    const {organizationPartyId} = household.open(p.organizationPartyId)
    household.requireIn(ACCESS, organizationPartyId)
    const trustedPartyId = text(p.trustedPartyId)
    const row = currentOf(organizationPartyId).find(each => each.toPartyId === trustedPartyId)
    return {organizationPartyId, trustedPartyId, row, ...around(organizationPartyId)}
}
// add#TrustedHousehold
function add(p) {
    const {organizationPartyId, trustedPartyId, row, offered, described} = changing(p)
    if (!row && !offered.includes(trustedPartyId)) household.missing()
    if (row) return {trusted: {...described(trustedPartyId), fromDate: row.fromDate}}
    // who they are, before anything opens by it; ending one asks nothing
    household.confirmUser()
    const fromDate = ec.user.nowTimestamp
    const {partyRelationshipId} = household.make(RELATIONSHIP, {
        relationshipTypeEnumId: TRUSTED,
        fromPartyId: organizationPartyId,
        fromRoleTypeId: "OrgHousehold",
        toPartyId: trustedPartyId,
        toRoleTypeId: "OrgHousehold",
        fromDate
    })
    // who made it: the entity keeps by itself only who ended it
    household.make("moqui.entity.EntityAuditLog", {
        changedEntityName: RELATIONSHIP,
        changedFieldName: "fromDate",
        pkPrimaryValue: partyRelationshipId,
        newValueText: String(lib.ms(fromDate)),
        changedDate: fromDate,
        changedByUserId: ec.user.userId
    })
    household.tellTrust(organizationPartyId)
    return {trusted: {...described(trustedPartyId), fromDate}}
}
// end#TrustedHousehold
function end(p) {
    const {organizationPartyId, row} = changing(p)
    if (!row) household.missing()
    household.change(RELATIONSHIP, {partyRelationshipId: row.partyRelationshipId, thruDate: ec.user.nowTimestamp})
    household.tellTrust(organizationPartyId)
}

;({list, add, end})
