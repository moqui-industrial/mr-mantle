// Which organizations are households, who is in one, and the household a request is in (mr-home plan/design-core-apps.md §3).
// A household is an internal organization that also has the role OrgHousehold (entity mantle.party.HouseholdProfile). A business
// never finds, counts or offers one. The roles are read from the cache, as the entity filters ask at each find; on a server with
// no household every answer here is the one there was before.
//
// A request is a business's (the default), one household's, or HOME's with no household. The mode is one key of the user context,
// with the user it was entered for: calls beneath the request share it, and another sign-in, a job or work started apart from it does
// not have it, and a queued call enters the household again (QueuedContext.js). service/mantle/Access.js and get#PartyOrganizationInfo answer by it. CC0 plus patent grant.
const {find} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const HOUSEHOLD = "OrgHousehold"
const MEMBER = "mantle.party.HouseholdMember"
const KEY = "scopeMode"
// The organization in use for who is in HOME and finds no organization's records (a guest, a person in no household): no party's
// id, so that a filter set that applies only while an organization is in use holds them too. Never an organization of a record.
const NO_ORGANIZATION = "_NO_ORG_"

const having = roleTypeId => Array.from(find("mantle.party.PartyRole", {roleTypeId}).useCache(true).list(), role => role.partyId)
// a customer's party may have the role OrgHousehold alone, and is none
function ids() {
    const households = having(HOUSEHOLD)
    if (!households.length) return households
    const internal = new Set(having("OrgInternal"))
    return households.filter(partyId => internal.has(partyId)).sort()
}
const isHousehold = partyId => !!partyId && ids().includes(String(partyId))
// The internal organizations that are businesses, for a list that offers or counts them
function businessIds() {
    const households = new Set(ids())
    return having("OrgInternal")
        .filter(partyId => !households.has(partyId))
        .sort()
}

// Whether organizations are every business there is, so that what all of them share is no other's. Who works for none is not of
// every one because the server has households alone, and in a household's request nothing is every business's.
function everyBusiness(partyIds) {
    const own = Array.from(partyIds || [])
    return !mode() && (own.length > 0 || !ids().length) && businessIds().every(partyId => own.includes(partyId))
}

// The mode of the request, {userId, householdPartyId, memberKind}, or null in a business's; householdPartyId is null in HOME with
// no household.
function mode() {
    const kept = ec.user.context[KEY]
    return kept && ec.user.userId && kept.userId === ec.user.userId ? kept : null
}
// Whether the mode's household opens its records to the user, as it does to a member or child and not to a guest
const inside = current => !!current.householdPartyId && current.memberKind !== "HmkGuest"
// Of organizations a person works in, those the request may know: the household in use, or the businesses
function inMode(partyIds) {
    const list = Array.from(partyIds || [])
    const current = mode()
    if (current) return list.filter(partyId => inside(current) && partyId === current.householdPartyId)
    const households = new Set(ids())
    return households.size ? list.filter(partyId => !households.has(partyId)) : list
}
// A filter's map that leaves out the records of the households but those of kept (the one in use), by the field that names a
// record's organization. A record with none stays: a not-in list alone finds no empty field.
function except(field, kept = []) {
    const others = ids().filter(partyId => !Array.from(kept).includes(partyId))
    return others.length ? {_join: "or", _list: [{[field]: null}, {[field]: others, _comp: "not-in"}]} : {}
}

// The current memberships of a household (or of the households a person is in), read past the cache: one ended counts at once
const current = conditions =>
    Array.from(find(MEMBER, conditions).conditionDate("fromDate", "thruDate", ec.user.nowTimestamp).useCache(false).list())
const membershipOf = (organizationPartyId, partyId) =>
    (organizationPartyId && partyId && current({organizationPartyId, partyId})[0]) || null
// The household's people by party: its members and children, with guests too when asked
const peopleOf = (organizationPartyId, guests = false) =>
    current({organizationPartyId})
        .filter(row => guests || row.memberKindEnumId !== "HmkGuest")
        .map(row => row.partyId)

// Put the request in a household of the signed-in user, or in HOME with none (no organizationPartyId). Answers the mode, or null
// when they are not in that household, leaving the request as it was. The caller fills the organization filters after it.
function enter(organizationPartyId) {
    if (!ec.user.userId) return null
    let row = null
    if (organizationPartyId) {
        const role = find("mantle.party.PartyRole", {partyId: organizationPartyId, roleTypeId: HOUSEHOLD}).useCache(false).one()
        row = role && membershipOf(organizationPartyId, ec.user.userAccount?.partyId)
        if (!row) return null
    }
    ec.user.context[KEY] = {
        userId: ec.user.userId,
        householdPartyId: row ? organizationPartyId : null,
        memberKind: row ? row.memberKindEnumId : null
    }
    return mode()
}

;({
    ids,
    isHousehold,
    businessIds,
    everyBusiness,
    inMode,
    except,
    mode,
    inside,
    enter,
    membershipOf,
    peopleOf,
    NO_ORGANIZATION,
    KEY
})
