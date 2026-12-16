// A shipment's header writes of Marble's Shipment Detail (mr-marble plan/MR-Upgrade.md §11 Stock and shipping): its schedule
// (schedule#Shipment) and its other parties (store#ShipmentParty), and a person's pack#ShipmentProduct and cancel#Shipment. The shipment is one
// of a facility of the user's organizations (its first origin, else its last destination, as unship#Shipment reads it); the
// user holds one of the warehouse permissions of a shipment's work. CC0 plus patent grant.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const posting = ec.resource.script("component://mr-mantle/service/mantle/shipment/StockPosting.js")
const {find, one, rows, call, denied, ms} = lib
const blank = value => value == null || String(value).trim() === ""
const WORK = ["SHIPMENT_PICK", "SHIPMENT_PACK", "SHIPMENT_SHIP", "STOCK_RECEIVE"]

function shipmentOf(shipmentId, lock = true) {
    const shipment = blank(shipmentId) ? null : find("mantle.shipment.Shipment", {shipmentId}).forUpdate(lock).one()
    const segments = shipment
        ? rows("mantle.shipment.ShipmentRouteSegment", {shipmentId}).sort((a, b) =>
              String(a.shipmentRouteSegmentSeqId).localeCompare(String(b.shipmentRouteSegmentSeqId))
          )
        : []
    const facilityId =
        segments.find(row => row.originFacilityId)?.originFacilityId ||
        [...segments].reverse().find(row => row.destinationFacilityId)?.destinationFacilityId
    if (!shipment || !facilityId) denied("RECORD_UNAVAILABLE", "Shipment " + (shipmentId || "") + " is not available")
    posting.facility(posting.scope(), facilityId)
    return shipment
}
// Input to Scheduled, at the shipment's lastUpdatedStamp (required: STALE_REVISION)
function schedule(p) {
    posting.requirePermission(WORK)
    const shipment = shipmentOf(p.shipmentId)
    if (p.lastUpdatedStamp == null || ms(shipment.lastUpdatedStamp) !== ms(p.lastUpdatedStamp))
        denied("STALE_REVISION", "Shipment " + shipment.shipmentId + " changed; reload before scheduling it")
    if (shipment.statusId !== "ShipInput")
        denied("STATUS_FLOW", "Shipment " + shipment.shipmentId + " is " + shipment.statusId + "; only an input one is scheduled")
    call("update#mantle.shipment.Shipment", {shipmentId: shipment.shipmentId, statusId: "ShipScheduled"})
    return {statusId: "ShipScheduled"}
}
// a party in a role on the shipment, once; with remove Y the row removed
function storeParty(p) {
    posting.requirePermission(WORK)
    const shipment = shipmentOf(p.shipmentId)
    const key = {shipmentId: shipment.shipmentId, partyId: String(p.partyId || ""), roleTypeId: String(p.roleTypeId || "")}
    const existing = key.partyId && key.roleTypeId ? one("mantle.shipment.ShipmentParty", key) : null
    if (p.remove === "Y" || p.remove === true || p.remove === "true") {
        if (!existing) denied("PARTY_ROLE_UNAVAILABLE", "The party is not in that role on the shipment")
        call("delete#mantle.shipment.ShipmentParty", key)
        return {removed: true}
    }
    if (!key.partyId || !one("mantle.party.Party", {partyId: key.partyId}))
        denied("PARTY_UNAVAILABLE", "Choose an existing party")
    if (!key.roleTypeId || !one("mantle.party.RoleType", {roleTypeId: key.roleTypeId})) denied("ROLE_INVALID", "Choose a role")
    if (!existing) call("create#mantle.shipment.ShipmentParty", key)
    return {removed: false, alreadyAdded: !!existing}
}
// pack#ShipmentProduct's check for a person's call (a screen, REST, an app's service; EntityLib.personCall): the warehouse
// pack permission (SHIPMENT_PACK) and a shipment of a facility of the user's organizations; Mantle's own callers beneath
// (the warehouse and production services) pass. pack#ShipmentProductScan, which a screen offers too, asks it itself.
function requirePersonPack(shipmentId) {
    if (!lib.personCall()) return
    posting.requirePermission("SHIPMENT_PACK")
    shipmentOf(shipmentId, false)
}
// pack#ShipmentItemSource's check for a person's call: requirePersonPack for the shipment of the source line (a line not
// found is refused as not available)
function requirePersonPackSource(shipmentItemSourceId) {
    if (!lib.personCall()) return
    const source = blank(shipmentItemSourceId) ? null : one("mantle.shipment.ShipmentItemSource", {shipmentItemSourceId})
    if (!source) denied("RECORD_UNAVAILABLE", "Shipment line " + (shipmentItemSourceId || "") + " is not available")
    requirePersonPack(source.shipmentId)
}
// unpack#ShipmentItemIssuance's check for a person's call: requirePersonPack for the shipment the issuance was packed on (an
// issuance not found, or of no shipment, is refused as not available)
function requirePersonPackIssuance(assetIssuanceId) {
    if (!lib.personCall()) return
    const issuance = blank(assetIssuanceId) ? null : one("mantle.product.issuance.AssetIssuance", {assetIssuanceId})
    if (!issuance || blank(issuance.shipmentId))
        denied("RECORD_UNAVAILABLE", "Issuance " + (assetIssuanceId || "") + " is not available")
    requirePersonPack(issuance.shipmentId)
}
// produce#AvailableAssemblies's check for a person's call (Shipment Detail's and Pack Shipment's Produce, which name any work
// effort and shipment): with a shipment, requirePersonPack for it, since the pack beneath sees this Mantle service and passes;
// with none, the receive permission (STOCK_RECEIVE) of what it receives. Either way the work effort's facility, where the kits
// are received, is one of the user's organizations (a work effort not found, or of no facility, is refused as not available).
function requirePersonProduce(workEffortId, shipmentId) {
    if (!lib.personCall()) return
    if (!blank(shipmentId)) requirePersonPack(shipmentId)
    else posting.requirePermission("STOCK_RECEIVE")
    const effort = blank(workEffortId) ? null : one("mantle.work.effort.WorkEffort", {workEffortId})
    if (!effort || blank(effort.facilityId))
        denied("RECORD_UNAVAILABLE", "Work effort " + (workEffortId || "") + " is not available")
    posting.facility(posting.scope(), effort.facilityId)
}
// cancel#Shipment's check for a person's call: one of the warehouse permissions of a shipment's work and a shipment of a
// facility of the user's organizations (its first origin, else its last destination; a drop shipment, which passes through
// no facility of ours, is refused to a person and cancelled by Mantle's own order and return services). A packed shipment,
// whose cancel unpacks it and cancels an outgoing one's invoices, takes SHIPMENT_PACK or SHIPMENT_SHIP; a shipped one also
// SHIPMENT_UNSHIP, since cancelling it un-ships it, which unship#Shipment keeps for that permission. Mantle's own callers
// beneath (an order's or a return's cancel, receiving) pass.
function requirePersonCancel(shipmentId) {
    if (!lib.personCall()) return
    posting.requirePermission(WORK)
    const shipment = shipmentOf(shipmentId, false)
    if (shipment.statusId === "ShipShipped") posting.requirePermission("SHIPMENT_UNSHIP")
    if (["ShipPacked", "ShipShipped"].includes(shipment.statusId)) posting.requirePermission(["SHIPMENT_PACK", "SHIPMENT_SHIP"])
}
;({
    schedule,
    storeParty,
    requirePersonPack,
    requirePersonPackSource,
    requirePersonPackIssuance,
    requirePersonProduce,
    requirePersonCancel
})
