// What follows from a person's work for another company of ours: a warehouse packs, ships and receives for a sister company, a
// cancelled line leaves a shipment in its name. The order's completion, the invoices and the notices are that company's, which the
// user has no part in: a service that has checked what the user works on (the shipment, the order, the asset) runs them here as
// the system, with all they start in turn. Such records name no user of their own: who the work is for is kept with it (worker),
// as the drafter of an invoice (InvoiceOrganizations.js), as who issued or received stock (userId) and in the reason of a status
// change or a reservation's stock detail (reason). A single write of a record is ScriptLib's uncheckedCall.
// What is of an organization of the user's, or of outside parties only, runs as the user.
const {one, rows, rowsIn, call} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {scope, owns} = ec.resource.script("component://mr-mantle/service/mantle/facility/FacilityScope.js")
const internal = partyId => !!one("mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"})
const WORKER = "OtherCompany.workerUserId"
// The user the system does this work for; null when a user does it, or the system on its own
const worker = () => (ec.user.userId ? null : ec.context.sharedMap[WORKER] || null)
// Who does the work, for a record that names its user
const userId = () => ec.user.userId || worker()
// What the history of a change made here says of them, as StockOwnership.js issue says it; null where the record names its user
const reason = () => (worker() ? "Changed by user " + worker() : null)
// Whether a user works on deals (for each record the parties it is between) of which one is another company's
function areOthers(deals) {
    if (!ec.user.userId) return false
    const userScope = scope()
    return deals.some(deal => {
        const partyIds = deal.filter(Boolean)
        return !partyIds.some(partyId => owns(userScope, partyId)) && partyIds.some(internal)
    })
}
// The work, for deals
function run(deals, work) {
    if (!areOthers(deals)) return work()
    const workerUserId = ec.user.userId
    return ec.artifactExecution.runAsSystem(() => {
        // the shared map of the system's own scope, gone with it
        ec.context.sharedMap[WORKER] = workerUserId
        return work()
    })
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
// Whether the shipment is another company's, for a service that calls itself again for it once it has checked what the user names
const isOthersShipment = shipmentId => areOthers(dealsOfShipment(shipmentId))
// Whether an organization is another company's, for work that is done in its name alone
const isOthers = partyId => areOthers([[partyId]])
// Less of a reservation, whose order and asset may each be another company's
function reduceReservation(parameters) {
    const {orderId, assetId} = one("mantle.product.issuance.AssetReservation", {assetReservationId: parameters.assetReservationId})
    const asset = one("mantle.product.asset.Asset", {assetId})
    const deals = [...partsOf([orderId]), [asset?.ownerPartyId]]
    return callFor(deals, "mantle.product.AssetServices.reduce#AssetReservation", parameters)
}
// The invoice of a cancelled shipment
const cancelInvoice = ({invoiceId, fromPartyId, toPartyId}) =>
    run([[fromPartyId, toPartyId]], () =>
        call("update#mantle.account.invoice.Invoice", {invoiceId, statusId: "InvoiceCancelled", statusId_changeReason: reason()})
    )
;({worker, userId, reason, run, callFor, callForOrder, callForShipment, isOthers, isOthersShipment, reduceReservation, cancelInvoice})
