// An empty string pins "no selection". Never re-read the worker's current preference in that case.
function selection() {
    return (ec.user.context.queuedActiveOrgId ?? ec.user.getPreference("ACTIVE_ORGANIZATION")) || null
}

const areaOf = (lib, serviceName, artifactAuthzId) =>
    (artifactAuthzId ? lib.one("moqui.security.ArtifactAuthz", {artifactAuthzId}) : null)?.artifactGroupId ||
    serviceName.split(".").slice(0, 2).join(".")

// The dispatcher compares the result with the original scope. Keep only stable identifiers, never service inputs.
// Work asked for in a household keeps it, or HOME's having none (""): the worker enters it again, which reads the membership anew.
// The scope has householdPartyId only then, so that of a business's call is what it was.
// Rebuild filters from current records, even if a caller has already populated its user context.
function restore(serviceName, parameters, artifactAuthzId, submittedScope) {
    const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
    const partyId = ec.user.userAccount?.partyId || ""
    const context = ec.user.context
    const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
    const home = submittedScope ? submittedScope.householdPartyId : households.mode() ? lib.access.household() || "" : null
    if (home != null) {
        if (!households.enter(home || null)) throw new Error("The queued household is no longer available")
        const info = lib.access.organizations()
        context.commerceStoreIds = null
        return {
            area: areaOf(lib, serviceName, artifactAuthzId),
            partyId,
            householdPartyId: home,
            activeOrgId: info.activeOrgId,
            organizationPartyId: parameters?.organizationPartyId || "",
            members: Array.from(info.userOrgIds || []),
            storeIds: []
        }
    }
    const requested = submittedScope ? submittedScope.activeOrgId : selection()
    context.queuedActiveOrgId = requested || ""
    const info = ec.service.sync().name("mantle.party.PartyServices.get#PartyOrganizationInfo").disableAuthz().call()
    const activeOrgId = info.activeOrgId || ""
    if (requested && requested !== activeOrgId) throw new Error("The queued organization is no longer available")
    const members = Array.from(info.userOrgIds || []).sort()
    context.userOrgIds = members
    context.activeOrgId = activeOrgId || null
    context.filterOrgIds = Array.from(info.filterOrgIds || [])
    context.filterOwnPartyId = lib.access.ownPartyApart(info)
    ec.resource.script("component://mr-mantle/service/mantle/facility/FacilityScope.js")
        .setupFacilityFilters(context.filterOrgIds, context.activeOrgId)

    const area = areaOf(lib, serviceName, artifactAuthzId)
    const storeIds = partyId && !lib.access.systemAdmin()
        ? Array.from(new Set(lib.rows("mantle.product.store.ProductStoreParty", {partyId, roleTypeId: "StoreStaff"})
              .filter(row => lib.active(row)).map(row => row.productStoreId))).sort()
        : []
    context.commerceStoreIds = storeIds.length ? storeIds : null
    const organizationPartyId = parameters?.organizationPartyId || ""
    return {area, partyId, activeOrgId, organizationPartyId, members, storeIds}
}
;({selection, restore})
