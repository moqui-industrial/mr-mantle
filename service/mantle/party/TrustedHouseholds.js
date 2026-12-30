// The households that a household trusts, as its organizers choose them (mr-home plan/design-core-apps.md §4.8, design-media.md §8; HouseholdServices.xml). What
// trust opens is said by each rule that asks for it (Households.js trust). It is no list of the households of the server: offered are those alone that a guest
// of this one lives in, those where somebody who lives here is a guest, and those that invited a child whose sign-in this one keeps and wait for its organizer to agree. Any
// other is refused as one that does not exist, after the same reads. The other household
// is told nothing. A trust is kept when the last guest between the two leaves, and ends with a date. CC0 plus patent grant.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const access = ec.resource.script("component://mr-mantle/service/mantle/Access.js")
const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const household = ec.resource.script("component://mr-mantle/service/mantle/party/Household.js")
const {text, unique, rowsIn, yes: truthy} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {rows, denied} = lib
const [VIEW, ACCESS] = ["HOUSEHOLD_VIEW", "HOUSEHOLD_ACCESS_MANAGE"]
const [MEMBER, RELATIONSHIP] = ["mantle.party.HouseholdMember", "mantle.party.PartyRelationship"]
const {TRUSTED} = households
const lives = row => households.LIVES_THERE.includes(row.memberKindEnumId)
const PROFILE = "mantle.party.HouseholdProfile"
const closedAmong = partyIds =>
    new Set(
        rowsIn(PROFILE, "organizationPartyId", partyIds)
            .filter(row => row.closedDate)
            .map(row => row.organizationPartyId)
    )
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
    const children = people.filter(row => row.memberKindEnumId === "HmkChild").map(row => row.partyId)
    const inviting = ec.resource
        .script("component://mr-mantle/service/mantle/party/HouseholdInvitations.js")
        .confirming(home)
        .filter(row => children.includes(lib.one("moqui.security.UserAccount", {userId: row.acceptedUserId})?.partyId))
        .map(row => row.organizationPartyId)
    const found = unique(guests.flatMap(homesOf).concat(visited, inviting))
    const closed = closedAmong(found)
    const nameOf = partyId => lib.partyName(partyId, {stored: true})
    const byName = partyIds =>
        partyIds.map(partyId => ({partyId, name: nameOf(partyId)})).sort((a, b) => a.name.localeCompare(b.name))
    // Its own name where somebody who lives here is or was in it, or a child is invited to it, whose invitation gives the name; and else by the guest who lives in
    // it, or who did
    function described(organizationPartyId) {
        const were = rows(MEMBER, {organizationPartyId})
        const from = byName(guests.filter(partyId => homesOf(partyId).includes(organizationPartyId)))
        const guestNameList = from.map(guest => guest.name)
        if (inviting.includes(organizationPartyId) || were.some(row => own.includes(row.partyId)))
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
        // a guest here who lives elsewhere now: that one may be offered beside this
        if (!from.length && guests.includes(guest.partyId))
            return {organizationPartyId, name: says("Where ${name} lived before", {name: guest.name}), guestNameList}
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
    const profile = lib.one(PROFILE, {organizationPartyId: id})
    const canChange = access.hasIn(ACCESS, id) && !profile?.closedDate
    const {offered, described} = around(id)
    const trusted = new Map(currentOf(id).map(row => [row.toPartyId, row]))
    const closed = closedAmong(Array.from(trusted.keys()))
    return {
        trustedList: listed(
            Array.from(trusted, ([partyId, {fromDate}]) => ({...described(partyId), fromDate, isClosed: closed.has(partyId)}))
        ),
        offerList: canChange ? listed(offered.filter(partyId => !trusted.has(partyId)).map(described)) : [],
        childWritesTrustedOnly: profile?.childWritesTrustedOnly === "Y",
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
    if (row && closedAmong([trustedPartyId]).size)
        denied("HOUSEHOLD_CLOSED", "That household is closed, and trusting it opens nothing")
    if (row) return {trusted: {...described(trustedPartyId), fromDate: row.fromDate}}
    if (!lib.one("moqui.basic.Enumeration", {enumId: TRUSTED}))
        denied("NOT_SET_UP", "This server cannot keep whom a household trusts yet: who runs it loads its seed data first")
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
    const {organizationPartyId, trustedPartyId, row} = changing(p)
    if (!row) household.missing()
    // each of the pair, as rows may have been loaded beside it
    const thruDate = ec.user.nowTimestamp
    const pair = rows(RELATIONSHIP, {
        fromPartyId: organizationPartyId,
        toPartyId: trustedPartyId,
        relationshipTypeEnumId: TRUSTED
    })
    for (const {partyRelationshipId} of pair.filter(each => !each.thruDate || lib.ms(each.thruDate) > lib.ms(thruDate)))
        household.change(RELATIONSHIP, {partyRelationshipId, thruDate})
    // what a rule asks of the trust as it is read is closed by this; where somebody is, is not
    const children = household.current(MEMBER, {organizationPartyId, memberKindEnumId: "HmkChild"}).map(each => each.partyId)
    ec.resource.script("component://mr-mantle/service/mantle/party/HouseholdThings.js").endPlacesApart(children)
    household.tellTrust(organizationPartyId)
}
// store#ChildWriting: whether a child of the household writes first only to guests from a household it trusts (HouseholdReach.js). To let them write to every
// guest again asks who somebody is, as that opens something
function storeWriting(p) {
    const {organizationPartyId} = household.open(p.organizationPartyId)
    household.requireIn(ACCESS, organizationPartyId)
    const childWritesTrustedOnly = truthy(p.trustedOnly) ? "Y" : "N"
    const isOnlyTrusted = lib.one(PROFILE, {organizationPartyId})?.childWritesTrustedOnly === "Y"
    if (isOnlyTrusted === (childWritesTrustedOnly === "Y")) return
    if (isOnlyTrusted) household.confirmUser()
    household.change(PROFILE, {organizationPartyId, childWritesTrustedOnly})
}

;({list, add, end, storeWriting})
