// The lines and parts a copy of an order has, and the fields it does not take (OrderServices.xml clone#Order).
//
// A copy of a live order leaves out what is cancelled whole: such lines, the lines under them (a discount, a tax), a cancelled or
// rejected part, and a part left without lines. An order cancelled or rejected as a whole is copied to be ordered again, so each of
// its lines has the quantity it was ordered with, what is left and what was cancelled in one step or several, and a line under it
// the amount it had for that quantity (cancel#OrderItem lowers the one's quantity or prorates its amount with the other's).
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const orderFacts = ec.resource.script("component://mr-mantle/service/mantle/order/OrderFacts.js")
const {rows, ms} = lib

const ITEM = "mantle.order.OrderItem"
const isZero = value => toDecimal(value ?? 0).isZero()

// The amount a line under a cancelled one had when its parent was ordered. Each cancel wrote the parent's quantity, then the
// prorated amount, so the audit log is read back through them to the amount for the quantity ordered; where no row has that one (a
// tax line made again between two cancels), the oldest amount is prorated up.
function amountAsOrdered(item, parent, currencyUomId) {
    const changes = (orderItemSeqId, changedFieldName) =>
        rows("moqui.entity.EntityAuditLog", {
            changedEntityName: ITEM,
            changedFieldName,
            pkPrimaryValue: item.orderId,
            pkSecondaryValue: orderItemSeqId
        })
    const newestFirst = changes(parent.orderItemSeqId, "quantity")
        .concat(changes(item.orderItemSeqId, "unitAmount"))
        .sort((a, b) => ms(b.changedDate) - ms(a.changedDate) || Number(b.auditHistorySeqId) - Number(a.auditHistorySeqId))
    let amount = item.unitAmount
    let quantity = null
    for (const row of newestFirst) {
        if (row.oldValueText == null || (quantity && quantity.compare(parent.quantity) === 0)) break
        if (row.changedFieldName === "unitAmount") amount = toDecimal(row.oldValueText)
        else quantity = toDecimal(row.oldValueText)
    }
    if (!quantity || isZero(quantity) || quantity.compare(parent.quantity) === 0) return amount
    // a line counted with its parent keeps its amount: its own quantity came back
    if (toDecimal(item.quantity ?? 0).compare(parent.quantity) === 0) return amount
    return ec.l10n.roundCurrency(
        toDecimal(amount ?? 0)
            .multiply(parent.quantity)
            .divide(quantity, 6, "HALF_UP"),
        currencyUomId
    )
}
// The lines of an order cancelled as a whole, as they were ordered.
function asOrdered(order, items) {
    const cancelled = new Map(items.filter(item => !isZero(item.quantityCancelled)).map(item => [item.orderItemSeqId, item]))
    for (const item of cancelled.values()) item.set("quantity", toDecimal(item.quantity ?? 0).add(item.quantityCancelled))
    for (const item of items) {
        const parent = cancelled.get(item.parentItemSeqId)
        if (parent) item.set("unitAmount", amountAsOrdered(item, parent, order.currencyUomId))
    }
    return items
}
// {items, leftOutParts, ordered}: the rows of the lines to copy, the numbers of the parts to leave out, and whether the lines are
// as they were ordered rather than as they are.
function contentOf(orderId) {
    const {order, parts, items} = orderFacts.factsOf(orderId)
    if (!orderFacts.movedParts([order]).length) return {items: asOrdered(order, items), leftOutParts: [], ordered: true}
    const standing = orderFacts.movedParts(parts).map(part => part.orderPartSeqId)
    const byId = new Map(items.map(item => [item.orderItemSeqId, item]))
    const leftOut = item =>
        orderFacts.cancelledWhole(item) ||
        (!!item.orderPartSeqId && !standing.includes(item.orderPartSeqId)) ||
        (byId.has(item.parentItemSeqId) && leftOut(byId.get(item.parentItemSeqId)))
    const kept = items.filter(item => !leftOut(item))
    const linesIn = (list, part) => list.some(item => item.orderPartSeqId === part.orderPartSeqId)
    const leftOutParts = parts.filter(
        part => !standing.includes(part.orderPartSeqId) || (linesIn(items, part) && !linesIn(kept, part))
    )
    // an order has a part, though nothing is left to copy into it
    if (leftOutParts.length === parts.length) leftOutParts.shift()
    return {items: kept, leftOutParts: leftOutParts.map(part => part.orderPartSeqId), ordered: false}
}

// What is the base order's alone, by record: its ids in other systems and its number for people, where and in which visit's
// checkout it was entered, its work in process, its shipment's tracking number, what its supplier acknowledged and promised, that
// it was its customer's first, and the customer's order line a drop-ship purchase line is for.
const ownFields = {
    header: [
        "externalId",
        "externalRevision",
        "displayId",
        "originId",
        "originUrl",
        "syncStatusId",
        "systemMessageRemoteId",
        "terminalId",
        "marketingVisitorKeyHash",
        "processingStatusId"
    ],
    part: [
        "trackingNumber",
        "acknowledgedRevision",
        "acknowledgementEnumId",
        "acknowledgedDate",
        "acknowledgementNote",
        "isNewCustomer",
        "dontCancelSetUserId"
    ],
    line: ["externalItemSeqId", "promisedDate", "promisedQuantity", "salesOrderId", "salesOrderItemSeqId"]
}
// A purchase order's other party is its supplier, whose number and date for the order are the base's; a customer's purchase order
// may cover many orders.
const supplierFields = ["otherPartyOrderId", "otherPartyOrderDate"]
const isPurchase = part =>
    ec.resource.script("component://mr-mantle/service/mantle/order/PurchaseOrders.js").isPurchasePart(part)
// Clears them on a row about to be copied. A copy is entered by who makes it; one a job with no such user makes keeps the base's.
function leaveOut(kind, row) {
    for (const field of ownFields[kind]) row.set(field, null)
    if (kind === "part" && supplierFields.some(field => row[field] != null) && isPurchase(row))
        for (const field of supplierFields) row.set(field, null)
    if (kind === "header") row.set("enteredByPartyId", ec.user.userAccount?.partyId || row.enteredByPartyId)
}

;({contentOf, leaveOut})
