// An order part made like another, the lines that move between two, and the payment of what moved: for a line sent by a supplier
// (DropShip.js route) and for lines sent to another address or part (SalesOrderEdits.js moveLines). Who calls these has checked the
// caller, the order and what may move, and holds the order's locks.
const {one, rows, call, map} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const PART = "mantle.order.OrderPart",
    ITEM = "mantle.order.OrderItem",
    copied = ["mantle.order.OrderPartParty", "mantle.order.OrderPartContactMech", "mantle.order.OrderPartTerm"]

// A new part with what the part given has (its seller, customer, people, ship-to, delivery, terms and status) but the values given,
// with no line yet: its orderPartSeqId.
function newPart(part, values) {
    const {orderId} = part
    const existing = rows(PART, {orderId}).map(row => Number(row.orderPartSeqId) || 0)
    const orderPartSeqId = String(Math.max(0, ...existing) + 1).padStart(2, "0")
    call("create#" + PART, Object.assign(map(part), {partTotal: 0, lastUpdatedStamp: null}, values, {orderPartSeqId}))
    for (const entityName of copied)
        for (const row of rows(entityName, {orderId, orderPartSeqId: part.orderPartSeqId}))
            call("create#" + entityName, Object.assign(map(row), {orderPartSeqId, lastUpdatedStamp: null}))
    return orderPartSeqId
}
// Lines moved to a part, each with its child items (its discounts, tax and other adjustments), so each part totals its own lines.
function moveLines(orderId, orderItemSeqIds, orderPartSeqId) {
    const moving = Array.from(orderItemSeqIds)
    for (let i = 0; i < moving.length; i++)
        for (const child of rows(ITEM, {orderId, parentItemSeqId: moving[i]})) moving.push(child.orderItemSeqId)
    for (const orderItemSeqId of moving) call("update#" + ITEM, {orderId, orderItemSeqId, orderPartSeqId})
}
// A payment of another part by the same method, not sent anywhere: of the part's total, or of the amount given.
function payLike(payment, orderPartSeqId, amount = null) {
    call(
        "mantle.order.OrderServices.add#OrderPartPayment",
        Object.assign(
            {
                orderId: payment.orderId,
                orderPartSeqId,
                paymentTypeEnumId: payment.paymentTypeEnumId || "PtInvoicePayment",
                paymentInstrumentEnumId: payment.paymentInstrumentEnumId,
                paymentMethodId: payment.paymentMethodId,
                paymentGatewayConfigId: payment.paymentGatewayConfigId,
                finAccountId: payment.finAccountId,
                statusId: payment.statusId
            },
            amount == null ? {} : {amount}
        )
    )
}

;({newPart, moveLines, payLike})
