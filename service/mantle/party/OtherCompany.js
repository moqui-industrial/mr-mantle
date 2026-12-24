// What follows from a person's work for another company of ours: a warehouse packs, ships and receives for a sister company, a
// cancelled line leaves a shipment in its name. The order's completion, the invoices and the notices are that company's, which the
// user has no part in: a service that has checked what the user works on (the shipment, the order, the asset) runs them here as
// the system, with all they start in turn (such records name no user). A single write of a record is ScriptLib's uncheckedCall.
// What is of an organization of the user's, or of outside parties only, runs as the user.
const {one, rows, rowsIn, call} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {scope, owns} = ec.resource.script("component://mr-mantle/service/mantle/facility/FacilityScope.js")
const internal = partyId => !!one("mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"})
// deals: for each record the parties it is between
function run(deals, work) {
    if (!ec.user.userId) return work()
    const userScope = scope()
    const others = deals.some(deal => {
        const partyIds = deal.filter(Boolean)
        return !partyIds.some(partyId => owns(userScope, partyId)) && partyIds.some(internal)
    })
    return others ? ec.artifactExecution.runAsSystem(work) : work()
}
function partsOf(orderIds) {
    const parts = rowsIn("mantle.order.OrderPart", "orderId", [...new Set(orderIds.filter(Boolean))])
    return parts.map(part => [part.vendorPartyId, part.customerPartyId])
}
function dealsOfShipment(shipmentId) {
    const shipment = one("mantle.shipment.Shipment", {shipmentId})
    const orderIds = rows("mantle.shipment.ShipmentItemSource", {shipmentId}).map(source => source.orderId)
    return [[shipment?.fromPartyId, shipment?.toPartyId], ...partsOf(orderIds)]
}
// A service for the deals, for an order and for a shipment (with the orders on it): its results
const callFor = (deals, name, parameters) => run(deals, () => call(name, parameters))
const callForOrder = (orderId, name, parameters) => callFor(partsOf([orderId]), name, parameters)
const callForShipment = (shipmentId, name, parameters) => callFor(dealsOfShipment(shipmentId), name, parameters)
// Less of a reservation, whose order and asset may each be another company's
function reduceReservation(parameters) {
    const {orderId, assetId} = one("mantle.product.issuance.AssetReservation", {assetReservationId: parameters.assetReservationId})
    const asset = one("mantle.product.asset.Asset", {assetId})
    const deals = [...partsOf([orderId]), [asset?.ownerPartyId]]
    return callFor(deals, "mantle.product.AssetServices.reduce#AssetReservation", parameters)
}
;({callFor, callForOrder, callForShipment, reduceReservation})
