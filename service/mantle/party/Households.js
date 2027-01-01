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
// The enumeration types a field's value may be of, in a record of this organization: a household has kinds of places, things and boxes
// that no list of a business's offers, each in a type beside the one that every organization has
const homeKinds = {FacilityType: "HomeFacilityType", AssetClass: "HomeAssetClass", ContainerType: "HomeContainerType"}
const kindTypes = (enumTypeId, partyId) =>
    homeKinds[enumTypeId] && isHousehold(partyId) ? [enumTypeId, homeKinds[enumTypeId]] : [enumTypeId]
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
// Whether an organization is a household the request is not in: its records are shown to nobody by their rank, as an
// administrator held to no organization is shown every other record
const foreign = partyId => isHousehold(partyId) && !inMode([partyId]).length
// Whether an organization of this server is not of what the request is of: a household in a business's request, and in HOME's every other than the
// household in use. What it shares with a person is theirs to see there too, once they turn it on (mr-home plan/design-core-apps.md §3.3)
function elsewhere(partyId) {
    const current = mode()
    if (!current) return isHousehold(partyId)
    return !!partyId && partyId !== current.householdPartyId && having("OrgInternal").includes(String(partyId))
}

// ----- the filters of MANTLE_PRIVATE_CONTACT (data/10-seed/01OrganizationFilterSets.xml) -----
// They keep the records of households out of every business's request, an administrator's that is held to no organization too,
// and hold a household's request to its own. A record with no organization stays, for the other filters and the services: a
// not-in list alone finds no empty field. On a server with no household they are no condition at all.
const either = (...parts) => ({_join: "or", _list: parts})
// A map as the condition of a service's own find; one with _not is a filter's alone
function conditionOf({_join = "and", _list = [], _comp, _exists, _on, _where, ...fields}) {
    if ("_not" in fields) throw new Error("A condition is made of no map with _not")
    const factory = ec.entity.conditionFactory
    const parts = Object.entries(fields).map(([field, value]) =>
        factory.makeCondition(field, _comp || (value === null ? "is-null" : Array.isArray(value) ? "in" : "equals"), value)
    )
    if (_exists) parts.push(factory.makeConditionExists(_exists, _on, conditionOf(_where)))
    return factory.makeCondition(parts.concat(_list.map(conditionOf)), _join)
}
// By the field that names a record's organization; own is a further map of the user's own records, wherever they are
function limit(field, own = null) {
    const now = mode()
    if (!now) {
        const households = ids()
        return households.length ? either({[field]: null}, {[field]: households, _comp: "not-in"}, ...(own ? [own] : [])) : {}
    }
    return either({[field]: null}, ...(inside(now) ? [{[field]: now.householdPartyId}] : []), ...(own ? [own] : []))
}
// A find of every organization's records, by somebody held to none, past the filters: every organization is every business, so a household's are left
// out. fields name the organization, of the record or of what it is joined to
const ofBusinesses = (query, ...fields) =>
    ids().length ? fields.reduce((narrowed, field) => narrowed.condition(conditionOf(limit(field))), query) : query
// The same of parties, which a list of every organization, supplier or customer offers: neither a household the request is not in nor a party
// that one owns, but for the user themself
const notInRequest = () => ids().filter(foreign)
function ofBusinessParties(query) {
    const households = notInRequest()
    if (!households.length) return query
    const outside = field => either({[field]: null}, {[field]: households, _comp: "not-in"})
    const own = ec.user.userAccount?.partyId
    return query.condition(
        conditionOf(either(...(own ? [{partyId: own}] : []), {_list: [outside("partyId"), outside("ownerPartyId")]}))
    )
}
// That rule for parties read already: a function of one, which has the households once for all of them
function isBusinessParty() {
    const households = new Set(notInRequest())
    const own = ec.user.userAccount?.partyId
    return ({partyId, ownerPartyId}) => partyId === own || !(households.has(partyId) || households.has(ownerPartyId))
}
// The same of records that name a place alone (a box)
const inBusinessPlaces = (query, field = "facilityId") =>
    ids().length
        ? query.condition(
              conditionOf(
                  either(
                      {[field]: null},
                      {_exists: "mantle.facility.Facility", _on: {[field]: "facilityId"}, _where: limit("ownerPartyId")}
                  )
              )
          )
        : query
// Where a person's own work is shown (what they own or are on, whatever organization filter finds): that of the household in use
// in its request, a guest's too, that of no household in a business's, and what is of no organization in every one
function here(field = "organizationPartyId") {
    const now = mode()
    if (!now) return limit(field)
    return either({[field]: null}, ...(now.householdPartyId ? [{[field]: now.householdPartyId}] : []))
}
// Of a record that names no organization itself, but another record that does: as that one. Asked as "none that is another's", so a row whose
// record is missing, or names no organization, stays. used is the household whose records the request finds
function limitBy(entityName, key, owner, field, used) {
    const now = mode()
    const households = ids()
    if (!now && !households.length) return {}
    const others = now
        ? {_list: [{[owner]: null, _comp: "is-not-null"}].concat(used ? [{[owner]: used, _comp: "!="}] : [])}
        : {[owner]: households}
    return {_exists: entityName, _on: {[field]: key}, _not: true, _where: others}
}
// A record of a piece of work, as that work
const limitWork = (field = "workEffortId") =>
    limitBy("mantle.work.effort.WorkEffort", "workEffortId", "organizationPartyId", field, mode()?.householdPartyId)
// What stands in a place, as that place (a box, Container): a guest finds none of the household's, as they find none of its places
function limitPlace(field = "facilityId") {
    const now = mode()
    return limitBy(
        "mantle.facility.Facility",
        "facilityId",
        "ownerPartyId",
        field,
        now && inside(now) ? now.householdPartyId : null
    )
}
// A thing, as its owner
function limitThing(field = "assetId") {
    const now = mode()
    return limitBy(
        "mantle.product.asset.Asset",
        "assetId",
        "ownerPartyId",
        field,
        now && inside(now) ? now.householdPartyId : null
    )
}
// Of a record that names a thing, a place or a piece of work, or more than one of them (a reading, a service of a thing): none of them is another's
function limitParts({thing, place, work}) {
    const parts = [thing && limitThing(thing), place && limitPlace(place), work && limitWork(work)].filter(
        part => part && Object.keys(part).length
    )
    return parts.length ? {_join: "and", _list: parts} : {}
}
// The household's tasks that a guest in its request has (HouseholdTasks.js) and those of the chores they are on (ChoreAccess.js), which are all of
// its work that they see; none for anybody else
function guestTasks() {
    const now = mode()
    if (!now?.householdPartyId || inside(now)) return []
    const rows = find("mantle.work.effort.WorkEffortParty", {partyId: ec.user.userAccount?.partyId || [], roleTypeId: "Assignee"})
        .conditionDate("fromDate", "thruDate", ec.user.nowTimestamp)
        .selectField("workEffortId,statusId")
        .disableAuthz()
        .list()
    const {namedTasks} = ec.resource.script("component://mr-mantle/service/mantle/work/ChoreAccess.js")
    return Array.from(rows)
        .filter(({statusId}) => !["WeptDeclined", "WeptUnassigned"].includes(statusId))
        .map(({workEffortId}) => workEffortId)
        .concat(namedTasks(ec.user.userAccount?.partyId || [], now.householdPartyId))
}
// The comments of the household that a guest finds beside their own: those on these tasks. A list of maps, empty in every other request
function guestNotes() {
    const workEffortId = guestTasks()
    if (!workEffortId.length) return []
    return [
        {
            noteWriterOrganizationPartyId: mode().householdPartyId,
            _exists: "mantle.work.effort.WorkEffortCommEvent",
            _on: {communicationEventId: "communicationEventId"},
            _where: {workEffortId}
        }
    ]
}
// Parties: a business finds none that a household owns, but the user themself. A household finds its own, its people whoever
// owns their party (filterOwnPartyId, Access.js) and the user's personal contacts, and not the parties every business shares.
function limitParty() {
    const own = ec.user.context.filterOwnPartyId || ec.user.userAccount?.partyId || []
    const now = mode()
    if (!now) return limit("ownerPartyId", {partyId: ec.user.userAccount?.partyId || []})
    return either(
        {partyId: own},
        {privateOwnerUserId: ec.user.userId},
        ...(inside(now) ? [{ownerPartyId: now.householdPartyId}] : [])
    )
}

// Relationships: those with the household itself, as limit has them, and in its request those that say who somebody is to somebody else
// (HouseholdContacts.js), where both are parties found there: what two people of it are to each other at work is not told. A business's
// request has none of that kind, but one's own, where either is a party that a household owns
const HOME_RELATIONSHIPS = ["PrtContact", "PrtFriend", "PrtSpouse", "PrtChild"]
// That a household trusts another (below) is found in no request at all: the services of its settings answer it, to its own people
const TRUSTED = "PrtTrustedHousehold"
function limitRelationship() {
    const limits = relationshipLimits()
    const others = either({relationshipTypeEnumId: null}, {relationshipTypeEnumId: TRUSTED, _comp: "!="})
    return Object.keys(limits).length ? {_list: [others, limits]} : limits
}
function relationshipLimits() {
    const now = mode()
    const own = ec.user.context.filterOwnPartyId || ec.user.userAccount?.partyId || []
    if (!now) {
        const households = ids()
        if (!households.length) return {}
        const others = field => ({
            _exists: "mantle.party.Party",
            _on: {[field]: "partyId"},
            _not: true,
            _where: {ownerPartyId: households}
        })
        const kinds = either(
            {relationshipTypeEnumId: null},
            {relationshipTypeEnumId: HOME_RELATIONSHIPS, _comp: "not-in"},
            {fromPartyId: own},
            {_list: [others("fromPartyId"), others("toPartyId")]}
        )
        return {_list: [limit("toPartyId"), kinds]}
    }
    const owned = either({privateOwnerUserId: ec.user.userId}, ...(inside(now) ? [{ownerPartyId: now.householdPartyId}] : []))
    const known = field => either({[field]: own}, {_exists: "mantle.party.Party", _on: {[field]: "partyId"}, _where: owned})
    return either(limit("toPartyId"), {relationshipTypeEnumId: HOME_RELATIONSHIPS, _list: [known("fromPartyId"), known("toPartyId")]})
}

// The current memberships of a household (or of the households a person is in), read past the cache: one ended counts at once
const current = conditions =>
    Array.from(find(MEMBER, conditions).conditionDate("fromDate", "thruDate", ec.user.nowTimestamp).useCache(false).list())
const membershipOf = (organizationPartyId, partyId) =>
    (organizationPartyId && partyId && current({organizationPartyId, partyId})[0]) || null
// The households a person is in now, a row for each
function membershipsOf(partyId) {
    const rows = partyId ? current({partyId}) : []
    // all of them read once, not for each
    const known = rows.length ? ids() : []
    return rows.filter(row => known.includes(row.organizationPartyId))
}
// Whether a person has or had a place in any household
const wasInOne = partyId => !!partyId && find(MEMBER, {partyId}).useCache(false).limit(1).list().length > 0
// The household's people by party: its members and children, with guests too when asked
const peopleOf = (organizationPartyId, guests = false) =>
    current({organizationPartyId})
        .filter(row => guests || row.memberKindEnumId !== "HmkGuest")
        .map(row => row.partyId)

// ----- the households that one trusts (mr-home plan/design-core-apps.md §4.8) -----
// A relationship PrtTrustedHousehold from the household that trusts to the one it trusts, for a period, made and ended in its settings
// (TrustedHouseholds.js). It holds in that one direction and gives nobody anything by itself: each rule that asks here says what it opens.
// The answers for a piece of work, as each is read once and kept: make another after a change. Persons and households by their parties.
const LIVES_THERE = ["HmkMember", "HmkChild"]
function trust() {
    const once = read => {
        const kept = new Map()
        return key => {
            if (!kept.has(key)) kept.set(key, read(key))
            return kept.get(key)
        }
    }
    const placesOf = once(partyId => membershipsOf(partyId).filter(row => LIVES_THERE.includes(row.memberKindEnumId)))
    // the ids of those that a household trusts now, a Set: neither of the two is closed
    const trustedBy = once(organizationPartyId => {
        const rows = find("mantle.party.PartyRelationship", {fromPartyId: organizationPartyId, relationshipTypeEnumId: TRUSTED})
            .conditionDate("fromDate", "thruDate", ec.user.nowTimestamp)
            .useCache(false)
            .list()
        const found = Array.from(rows, row => row.toPartyId).filter(isHousehold)
        if (!found.length) return new Set()
        const closed = find("mantle.party.HouseholdProfile")
            .condition("organizationPartyId", "in", found.concat(organizationPartyId))
            .condition("closedDate", "is-not-null", null)
            .useCache(false)
            .list()
        const gone = new Set(Array.from(closed, row => row.organizationPartyId))
        return new Set(gone.has(organizationPartyId) ? [] : found.filter(id => !gone.has(id)))
    })
    // whether a household trusts one for this child: of two that they live in as a child either is enough. Never for who is no child
    const forChild = (childPartyId, organizationPartyId) =>
        placesOf(childPartyId).some(
            row => row.memberKindEnumId === "HmkChild" && trustedBy(row.organizationPartyId).has(organizationPartyId)
        )
    // whether a person comes from a household that the child's trusts: they live in it, and are no guest there
    const comesTo = (childPartyId, partyId) =>
        placesOf(partyId).some(({organizationPartyId}) => forChild(childPartyId, organizationPartyId))
    return {trustedBy, forChild, comesTo}
}

// The user groups that a setting names, comma separated
const idsOfSetting = setting =>
    String(ec.factory.getConfValue(setting) || "")
        .split(",")
        .map(id => id.trim())
        .filter(Boolean)
// Whether a user group is one that people are in by being in a household: a household's audience group, which opens nothing of its own,
// and those the application with households names (mantle@household-account-groups; none as Mantle ships)
const namedGroups = () => idsOfSetting("mantle@household-account-groups")
// The groups whose members work on this server or run it, also with no relationship to a business
const staffGroups = () => idsOfSetting("mantle@household-staff-groups")
// Whether a user group is one of those an application with households names, for a list of groups
function opensApp() {
    const named = new Set(namedGroups())
    return userGroupId => named.has(userGroupId)
}
function isHouseholdGroup(userGroupId) {
    if (namedGroups().includes(userGroupId)) return true
    return find("mantle.party.HouseholdProfile", {audienceUserGroupId: userGroupId}).limit(1).list().length > 0
}
// All of them that are here, for a list of groups to choose from: those of the households there are, and on a server with none nothing is left out
function groupIds() {
    if (!ids().length) return new Set()
    const profiles = find("mantle.party.HouseholdProfile").selectField("audienceUserGroupId").disableAuthz().list()
    return new Set(namedGroups().concat(Array.from(profiles, row => row.audienceUserGroupId).filter(Boolean)))
}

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
    foreign,
    elsewhere,
    here,
    kindTypes,
    conditionOf,
    limit,
    limitWork,
    limitPlace,
    limitParts,
    ofBusinesses,
    ofBusinessParties,
    isBusinessParty,
    inBusinessPlaces,
    limitParty,
    limitRelationship,
    HOME_RELATIONSHIPS,
    TRUSTED,
    LIVES_THERE,
    trust,
    guestTasks,
    guestNotes,
    mode,
    inside,
    enter,
    membershipOf,
    membershipsOf,
    wasInOne,
    peopleOf,
    opensApp,
    staffGroups,
    isHouseholdGroup,
    groupIds,
    NO_ORGANIZATION,
    KEY
})
