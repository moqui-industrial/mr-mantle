// The one order in which a transaction locks the records of an order, its shipments, returns and invoices. Two that take them in
// this order wait for each other and never each for the other. Whatever takes more than one of them goes by it, and a service that
// comes to a later kind on its way locks the earlier ones it will need first:
//
//   1. shipments
//   2. order parts
//   3. order headers
//   4. order lines (LineUnits.js lock)
//   5. returns, then their items
//   6. what moves for a line: shipment sources, reservations, issuances, receipts, lots, stock
//   7. the organizations whose books it comes to (Party): a posting locks its organization where its postings are guarded, and each
//      finance operation does.
//      Also the customer whose credit limit an approval asks (Credit.js), alone and before any organization
//   8. invoices
//   9. payments
//   10. financial accounts, as an invoice or a payment posts to them
//
// Several of a kind by their ids. A kind that is not needed is left out, one locked already is locked again at no cost, and a
// record made in the transaction needs no lock. The organization comes late, as all of its postings and finance operations wait
// for it: a pack holds it only while it issues its invoice. So a finance operation that changes what an order's lines have billed,
// or what a return has credited, locks those lines and returns before its organization (invoice, LineUnits.js lock). And whoever locks
// a payment and may record money of it, a capture above all, locks its organizations before it (payment, GatewaySends.js
// organizationsFirst): the gateway has the money by then, so that transaction must not be the one that fails. A capture has its
// payment before the invoice it is applied to, so whoever ends the payments of an invoice does not wait for them in a ring with it
// (GatewaySends.js lockToEnd).
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {rowsIn, unique} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {find, rows} = lib
const SHIPMENT = "mantle.shipment.Shipment",
    SOURCE = "mantle.shipment.ShipmentItemSource",
    PART = "mantle.order.OrderPart",
    ORDER = "mantle.order.OrderHeader",
    LINE = "mantle.order.OrderItem",
    RETURN = "mantle.order.return.ReturnHeader",
    ITEM = "mantle.order.return.ReturnItem"
const lineUnits = () => ec.resource.script("component://mr-mantle/service/mantle/order/LineUnits.js")
// Each lets another transaction add a row that names the record, which does not change it: a match that has a line adds its billing
// link, which names the order that an invoice of all of it has.
const locked = query => Array.from(query.forNoKeyUpdate(true).list())

// An order for a change of it or an invoice of all of it: its shipments, its parts, its header, which it answers,
// and its lines.
function order(orderId) {
    if (!orderId) return null
    if (ec.context.sharedMap[ORDER_LOCKED] !== orderId)
        for (const shipmentId of unique(rows(SOURCE, {orderId}).map(row => row.shipmentId)).sort())
            locked(find(SHIPMENT, {shipmentId}))
    const header = totals(orderId)
    locked(find(LINE, {orderId}).orderBy("orderItemSeqId"))
    return header
}
// The same for work that calls a service which locks the order too, as a rule's invoice of it does: that one does not look for its
// shipments again. One made since is not locked, and who packs it may wait for the order's parts, which this work has.
const ORDER_LOCKED = "OrderLockedByCaller"
function withOrder(orderId, action) {
    order(orderId)
    const context = ec.context.sharedMap,
        before = context[ORDER_LOCKED]
    context[ORDER_LOCKED] = orderId
    try {
        return action()
    } finally {
        context[ORDER_LOCKED] = before
    }
}
// An order whose totals follow a line added or a change of a line or a part, or that gets a shipment: its parts, then its header,
// which it answers.
function totals(orderId) {
    locked(find(PART, {orderId}).orderBy("orderPartSeqId"))
    return locked(find(ORDER, {orderId}))[0] || null
}
// A shipment to be packed, shipped, received or billed, which it answers, with the parts, headers and lines of the orders on it and the
// returns it brings or sends back.
function shipment(shipmentId) {
    const found = find(SHIPMENT, {shipmentId}).forNoKeyUpdate(true).one()
    if (!found) return null
    const sources = rows(SOURCE, {shipmentId})
    ordersOf(sources, true)
    returns(sources.map(row => row.returnId))
    return found
}
// Sources of a shipment, before stock is issued to them or taken back: the shipment, with the parts, headers and lines they are of.
function sources(list) {
    for (const shipmentId of unique(Array.from(list, row => row.shipmentId)).sort()) locked(find(SHIPMENT, {shipmentId}))
    ordersOf(Array.from(list), false)
}
// The parts, headers and lines that sources name; wholeParts: every line of the parts, their charges among them.
function ordersOf(list, wholeParts) {
    const seqs = new Map()
    for (const {orderId, orderItemSeqId} of list.filter(row => row.orderId && row.orderItemSeqId))
        seqs.set(orderId, (seqs.get(orderId) || new Set()).add(orderItemSeqId))
    const orderIds = [...seqs.keys()].sort(),
        lines = new Map(),
        parts = new Map()
    for (const orderId of orderIds) {
        const all = wholeParts ? rows(LINE, {orderId}) : rowsIn(LINE, "orderItemSeqId", seqs.get(orderId), {orderId})
        const own = new Set(all.filter(line => seqs.get(orderId).has(line.orderItemSeqId)).map(line => line.orderPartSeqId))
        parts.set(orderId, [...own].sort())
        lines.set(orderId, all.filter(line => own.has(line.orderPartSeqId)))
    }
    for (const orderId of orderIds)
        for (const orderPartSeqId of parts.get(orderId)) locked(find(PART, {orderId, orderPartSeqId}))
    for (const orderId of orderIds) locked(find(ORDER, {orderId}))
    lineUnits().lock(orderIds.flatMap(orderId => lines.get(orderId)))
}
// What a shipment's issuances and receipts moved, before several are undone one after another and each is posted as it is: the stock,
// then the organizations whose books it comes to. The caller has the shipment.
function movements(list) {
    const moved = Array.from(list)
    for (const assetId of unique(moved.map(row => row.assetId)).sort()) locked(find("mantle.product.asset.Asset", {assetId}))
    organizations(moved.map(row => row.organizationPartyId))
}
function returns(returnIds) {
    const ids = unique(returnIds).sort()
    for (const returnId of ids) locked(find(RETURN, {returnId}))
    for (const returnId of ids) locked(find(ITEM, {returnId}).orderBy("returnItemSeqId"))
}
// The order lines that return items are of, for what comes back with them (ReturnAdjustments.js): with the part of each, as its own
// discount is shared over its lines.
function returnedLines(items) {
    const lines = Array.from(items).filter(row => row.orderId && row.orderItemSeqId)
    for (const orderId of unique(lines.map(row => row.orderId)).sort()) {
        const seqs = lines.filter(row => row.orderId === orderId).map(row => row.orderItemSeqId)
        const parts = rows(LINE, {orderId}).filter(row => seqs.includes(row.orderItemSeqId)).map(row => row.orderPartSeqId)
        for (const orderPartSeqId of unique(parts).sort()) locked(find(PART, {orderId, orderPartSeqId}))
    }
    lineUnits().lock(lines)
}
// A return to be cancelled, closed or settled, which may end its shipment: the shipments it is on, the lines it returns, then the return.
function wholeReturn(returnId) {
    if (!returnId) return
    for (const shipmentId of unique(rows(SOURCE, {returnId}).map(row => row.shipmentId)).sort()) locked(find(SHIPMENT, {shipmentId}))
    returnedLines(rows(ITEM, {returnId}))
    returns([returnId])
}
// What an invoice billed and credited, before it is cancelled or its links change: the order lines, and the returns.
function invoice(invoiceId) {
    lineUnits().lock(rows("mantle.order.OrderItemBilling", {invoiceId}))
    returns(rows("mantle.order.return.ReturnItemBilling", {invoiceId}).map(row => row.returnId))
}
// The organizations among the parties whose books a posting locks (postingGuardEnabled).
function guarded(partyIds) {
    const {accountingPolicy} = ec.resource.script("component://mr-mantle/service/mantle/ledger/AccountingPolicy.js")
    const ids = rowsIn("mantle.party.PartyRole", "partyId", unique(partyIds), {roleTypeId: "OrgInternal"}).map(row => row.partyId)
    return unique(ids).sort().filter(partyId => accountingPolicy(partyId)?.postingGuardEnabled === "Y")
}
// The organizations among the parties, whose books what follows posts to, where the posting will lock them.
function organizations(partyIds) {
    for (const partyId of guarded(partyIds)) locked(find("mantle.party.Party", {partyId}))
}
// All the organizations among the parties, before their invoices and payments: a finance operation has them whether their postings are
// guarded or not.
function finance(partyIds) {
    for (const partyId of unique(partyIds).sort()) if (lib.isInternalParty(partyId)) lib.lockOrganization(partyId)
}
// The organizations of a payment that is about to be taken, sent or given back, unless it has the status already.
function payment(paymentId, statusId) {
    const found = ec.entity.find("mantle.account.payment.Payment").condition({paymentId}).useCache(false).disableAuthz().one()
    if (found && found.statusId !== statusId) organizations([found.fromPartyId, found.toPartyId])
}
;({
    order,
    withOrder,
    totals,
    shipment,
    sources,
    movements,
    returns,
    returnedLines,
    wholeReturn,
    invoice,
    guarded,
    organizations,
    finance,
    payment
})
