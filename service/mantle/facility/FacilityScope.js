// Resolve the calling area's grant before using an outside selection. A null organization list means
// unrestricted access, an empty list means no access. The default area is Warehouse for stock operations.
// For a facility without an owner, use the nearest owning ancestor.
const access = ec.resource.script("component://mr-mantle/service/mantle/product/ProductAccess.js")

function scope(area = "WAREHOUSE") {
    const systemAdmin = access.systemAdmin()
    const allOrganizations = access.areaAdmin(area)
    const info = ec.user.userId ? access.organizations() : {}
    const memberPartyIds = Array.from(info.userOrgIds || [])
    const filtered = Array.from(info.filterOrgIds || []).filter(partyId => memberPartyIds.includes(partyId))
    const activeOrganizationPartyId = allOrganizations || memberPartyIds.includes(info.activeOrgId) ? info.activeOrgId || null : null
    return {
        systemAdmin,
        allOrganizations,
        memberPartyIds,
        activeOrganizationPartyId,
        ownPartyIds: filtered.length ? filtered : memberPartyIds,
        organizationPartyIds: allOrganizations ? (activeOrganizationPartyId ? [activeOrganizationPartyId] : null) : filtered.length ? filtered : memberPartyIds
    }
}
// A Warehouse grant cannot confer access to Customer Service.
function requestScope() {
    return scope("CUSTOMER_SERVICE")
}
// Whether the scope covers an organization (an owner of a facility, stock or product).
function owns(userScope, partyId) {
    return !!partyId && (!userScope.organizationPartyIds || userScope.organizationPartyIds.includes(partyId))
}
// Whether a product row may be named on the scope's records: its organization's, or one with no owner
function ownsProduct(userScope, product) {
    return !!product && (!product.ownerPartyId || product.ownerPartyId === "_NA_" || owns(userScope, product.ownerPartyId))
}
// a facility tree deeper than this is taken to be a cycle
const facilityDepth = 12
// Only an ownerless root is known to be unowned. Missing parents, cycles and overly deep paths cannot grant access.
function nearestOwner(row, lookup) {
    for (let depth = 0; row && depth < facilityDepth; depth++) {
        if (row.ownerPartyId) return row.ownerPartyId
        if (!row.parentFacilityId) return null
        row = lookup(row.parentFacilityId)
    }
    return undefined
}
// Stock work uses only the user's organizations, or the one an administrator chose (activeOrgId). Trading also needs suppliers'
// and unowned facilities. Compute the lists from the same tree and keep each positive so an unset context grants no facilities.
function facilitySets(filterOrgIds, activeOrgId = null) {
    const own = new Set(Array.from(filterOrgIds || []))
    const internal = new Set(
        Array.from(
            ec.entity
                .find("mantle.party.PartyRole")
                .condition("roleTypeId", "OrgInternal")
                .selectField("partyId")
                .disableAuthz()
                .list(),
            row => row.partyId
        )
    )
    const facilities = new Map(
        Array.from(
            ec.entity
                .find("mantle.facility.Facility")
                .selectField("facilityId,parentFacilityId,ownerPartyId")
                .disableAuthz()
                .list(),
            row => [row.facilityId, row]
        )
    )
    const filterFacilityIds = []
    const thirdPartyFacilityIds = []
    const activeFacilityIds = []
    for (const [id, row] of facilities) {
        const owner = nearestOwner(row, parent => facilities.get(parent))
        if (own.has(owner)) filterFacilityIds.push(id)
        else if (owner !== undefined && !internal.has(owner)) thirdPartyFacilityIds.push(id)
        if (activeOrgId && owner === activeOrgId) activeFacilityIds.push(id)
    }
    return {
        filterFacilityIds: filterFacilityIds.sort(),
        thirdPartyFacilityIds: thirdPartyFacilityIds.sort(),
        activeFacilityIds: activeFacilityIds.sort()
    }
}
function setupFacilityFilters(filterOrgIds, activeOrgId) {
    const {filterFacilityIds, thirdPartyFacilityIds, activeFacilityIds} = facilitySets(filterOrgIds, activeOrgId)
    ec.user.context.thirdPartyFacilityIds = thirdPartyFacilityIds
    ec.user.context.activeFacilityIds = activeFacilityIds
    ec.user.context.filterFacilityIds = filterFacilityIds
    return filterFacilityIds
}
// The lists follow a facility the request writes: a new one takes its place in them, and another owner or parent may change the
// place of the facilities below it too.
function follow(facility, original) {
    const context = ec.user.context
    if (!context.filterFacilityIds) return
    if (original) {
        if (["ownerPartyId", "parentFacilityId"].some(name => (original[name] || null) !== (facility[name] || null)))
            setupFacilityFilters(context.filterOrgIds, context.activeOrgId)
        return
    }
    const owner = nearestOwner(facility, facilityRow)
    const own = Array.from(context.filterOrgIds || []).includes(owner)
    const add = name => {
        context[name] = Array.from(context[name] || []).concat(facility.facilityId)
    }
    if (own) add("filterFacilityIds")
    else if (owner !== undefined && !(owner && isInternal(owner))) add("thirdPartyFacilityIds")
    if (owner && owner === context.activeOrgId) add("activeFacilityIds")
}
// Use the caller's area for a selected organization. Do not replace member filters with an administrator's selection.
function facilityIdsFor(organizationIds) {
    if (organizationIds == null) return null
    if (!organizationIds.length) return []
    return facilitySets(organizationIds).filterFacilityIds
}
// Read with authorization off: a scope is computed for a caller already checked, and a service granted without inheritance (the
// map adapters', mantle/other/MapPlaces.js) has no entity grant of its own.
function facilityRow(facilityId) {
    return ec.entity.find("mantle.facility.Facility").condition("facilityId", facilityId).disableAuthz().one()
}
const isInternal = partyId =>
    !!ec.entity.find("mantle.party.PartyRole").condition({partyId, roleTypeId: "OrgInternal"}).disableAuthz().one()
// A facility's organization (the facility row or its id): its owner, else its nearest owning ancestor's (a room loaded without
// an owner of its own belongs to its building's organization, as Maintenance reads it; impl-maintenance P2, the user's call R8);
// null for a missing facility or one no ancestor owns. An owned facility is its owner's, as before.
function facilityOrganization(facility) {
    return nearestOwner(typeof facility === "string" ? facilityRow(facility) : facility, facilityRow) ?? null
}
// Whether the scope covers a facility (the row or its id) by its organization (facilityOrganization).
function ownsFacility(userScope, facility) {
    return owns(userScope, facilityOrganization(facility))
}
// The facility a person's call of an older service writes to: one of the user's organizations (Mantle's own callers check theirs).
function requirePersonFacility(facilityId) {
    const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
    if (!lib.personCall()) return
    const userScope = scope()
    if (facilityRow(facilityId) && (!userScope.organizationPartyIds || ownsFacility(userScope, facilityId))) return
    lib.denied("RECORD_UNAVAILABLE", "Facility " + (facilityId || "") + " is not available")
}
// Whether a look-up names a facility to the user: one of their organizations, one no organization owns, and a supplier's or a
// customer's, which trading needs; not another internal organization's. Any for one of every organization, with authorization
// off and in a call with no user.
function named(facilityId) {
    if (!ec.user.userId || ec.artifactExecution.authzDisabled() || scope().allOrganizations) return true
    const {filterFacilityIds, thirdPartyFacilityIds} = ec.user.context
    return [filterFacilityIds, thirdPartyFacilityIds].some(ids => Array.from(ids || []).includes(facilityId))
}
// The organization a new record is for when none is named, from any app's scope ({activeOrganizationPartyId,
// organizationPartyIds: null for every organization, partyId: the user's when absent}): the active one, else the scope's only
// one, else the only one of the scope the user works for themselves (a current PrtAgent or PrtEmployee relationship; with every
// organization, an internal one); null when that leaves a choice. A user's scope holds their organization's rollup children too
// (get#PartyInternalOrgIds), so "the scope's only one" alone leaves a representative of Retail, whose scope also holds Retail's
// Returns Center, with an empty field (impl-sales F111). Sales (SalesAccess.js) and the apps' contexts read it here.
function defaultOrganization(userScope) {
    if (!userScope) return null
    if (userScope.activeOrganizationPartyId) return userScope.activeOrganizationPartyId
    const ids = userScope.organizationPartyIds == null ? null : Array.from(userScope.organizationPartyIds)
    if (ids?.length === 1) return ids[0]
    const partyId = userScope.partyId || ec.user.userAccount?.partyId
    if ((ids != null && !ids.length) || !partyId) return null
    let query = ec.entity
        .find("mantle.party.PartyRelationship")
        .condition("fromPartyId", partyId)
        .condition("relationshipTypeEnumId", "in", ["PrtAgent", "PrtEmployee"])
        .conditionDate("fromDate", "thruDate", ec.user.nowTimestamp)
        .selectField("toPartyId")
        .disableAuthz()
    if (ids != null) query = query.condition("toPartyId", "in", ids)
    const own = Array.from(new Set(Array.from(query.list()).map(row => row.toPartyId))).filter(
        id => ids != null || isInternal(id)
    )
    return own.length === 1 ? own[0] : null
}
;({
    scope,
    requestScope,
    owns,
    ownsProduct,
    facilityOrganization,
    setupFacilityFilters,
    follow,
    facilityIdsFor,
    ownsFacility,
    requirePersonFacility,
    named,
    defaultOrganization
})
