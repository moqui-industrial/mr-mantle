// The organization scope of stock records for the current user (impl-warehouse §2), on Mantle's one facility and stock
// scope rule (mantle/facility/FacilityScope.js: the user's organizations by party relationship, narrowed to the active one
// when it is theirs, every organization for a system administrator or warehouse administrator access). An asset is in scope
// when its owner or its facility's owner is one of them; a facility when its owner is. Whether they read cost
// (ACCOUNTING_VIEW). An app narrows this further (Warehouse's facility scope); nothing here widens what an app allows.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const facilityScope = ec.resource.script("component://mr-mantle/service/mantle/facility/FacilityScope.js")
const {one, denied} = lib
const {blank} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const access = lib.access

function scope() {
    if (!ec.user.userId) denied("PERMISSION_DENIED", "A signed-in user is required")
    const shared = facilityScope.scope()
    return {
        systemAdmin: shared.systemAdmin,
        organizationIds: shared.organizationPartyIds,
        financeRead: access.has("ACCOUNTING_VIEW")
    }
}
// Movement history belongs to the posting organization, independent of changes to the master.
function history(userScope, query) {
    const ids = userScope.organizationIds
    return ids == null ? query : query.condition("organizationPartyId", "in", ids.length ? ids : ["_NA_"])
}
function ownerAllowed(userScope, partyId) {
    return facilityScope.owns({organizationPartyIds: userScope.organizationIds}, partyId)
}
function facilityAllowed(userScope, facility) {
    return !!facility && ownerAllowed(userScope, facilityScope.facilityOrganization(facility))
}
function assetAllowed(userScope, asset) {
    if (!asset) return false
    if (userScope.organizationIds == null) return true
    if (ownerAllowed(userScope, asset.ownerPartyId)) return true
    const facility = asset.facilityId ? one("mantle.facility.Facility", {facilityId: asset.facilityId}) : null
    return facilityAllowed(userScope, facility)
}
// The ids of the facilities in scope, for a query condition; null for every facility.
function facilityIds(userScope) {
    return facilityScope.facilityIdsFor(userScope.organizationIds)
}
// A permission the user must hold, refused with PERMISSION_DENIED.
function requirePermission(permission) {
    if (!access.has(permission)) denied("PERMISSION_DENIED", permission + " is required")
}
// The owner stock is received for: one of the organizations (null for every one), or a party outside the install (a
// supplier's consignment stock). Another internal organization's is not the user's to name.
function requireReceiptOwner(organizationIds, ownerPartyId) {
    if (blank(ownerPartyId) || facilityScope.owns({organizationPartyIds: organizationIds}, ownerPartyId)) return
    if (one("mantle.party.PartyRole", {partyId: ownerPartyId, roleTypeId: "OrgInternal"}))
        denied("RECORD_UNAVAILABLE", "Owner " + ownerPartyId + " is not available")
}
// A cost given by hand for a receipt needs financial read (ACCOUNTING_VIEW; COST_NOT_PERMITTED).
function requireCostRead(cost) {
    if (!blank(cost) && !access.has("ACCOUNTING_VIEW")) denied("COST_NOT_PERMITTED", "Setting a cost needs financial read")
}
// receive#Asset's check for a person's call (a screen, REST, an app's service; EntityLib.personCall), asked when the owner is
// known and before anything is written: STOCK_RECEIVE; the facility, and the asset, the container and the work effort when
// named, of the user's organizations; the owner (requireReceiptOwner) and a given cost (requireCostRead). Stock of a shipment,
// an order or a return is received through its own receipt (RECEIPT_PATH), which a system administrator may still name here
// (REST). Mantle's receipts beneath check their own, and a call with no user passes.
const RECEIPT_SOURCES = ["shipmentId", "shipmentItemSourceId", "orderId", "returnId"]
function requirePersonReceive(p) {
    if (!lib.personCall()) return
    requirePermission("STOCK_RECEIVE")
    if (!access.systemAdmin() && RECEIPT_SOURCES.some(field => !blank(p[field])))
        denied("RECEIPT_PATH", "Stock of a shipment, an order or a return is received through its own receipt")
    requireCostRead(p.acquireCost)
    const userScope = scope()
    if (userScope.organizationIds == null) return
    const unavailable = (label, id) => denied("RECORD_UNAVAILABLE", label + " " + id + " is not available")
    const facilityOpen = facilityId => facilityAllowed(userScope, one("mantle.facility.Facility", {facilityId}))
    if (!facilityOpen(p.facilityId)) unavailable("Facility", p.facilityId)
    if (!blank(p.assetId) && !assetAllowed(userScope, one("mantle.product.asset.Asset", {assetId: p.assetId})))
        unavailable("Asset", p.assetId)
    if (!blank(p.containerId)) {
        const container = one("mantle.product.asset.Container", {containerId: p.containerId})
        if (!container || (container.facilityId && !facilityOpen(container.facilityId))) unavailable("Container", p.containerId)
    }
    if (!blank(p.workEffortId)) {
        const effort = one("mantle.work.effort.WorkEffort", {workEffortId: p.workEffortId})
        if (!effort || (effort.organizationPartyId && !ownerAllowed(userScope, effort.organizationPartyId)))
            unavailable("Work effort", p.workEffortId)
    }
    requireReceiptOwner(userScope.organizationIds, p.ownerPartyId)
}

;({
    scope,
    history,
    ownerAllowed,
    facilityAllowed,
    assetAllowed,
    facilityIds,
    requirePermission,
    requireReceiptOwner,
    requireCostRead,
    requirePersonReceive
})
