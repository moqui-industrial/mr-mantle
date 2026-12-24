// What a hold of a sent purchase order takes back first (mantle.order.OrderServices.hold#Order), and what the release of a hold
// reason lets go of (release#OrderHold, PurchaseRevisions.js releaseRevisionHold), under the order's locks. Whether an order or a
// part is on hold follows from its open reasons alone, in whatever order they were placed and released.
const {one, rows, call} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const orderFacts = ec.resource.script("component://mr-mantle/service/mantle/order/OrderFacts.js")
const ORDER = "mantle.order.OrderHeader"
const HOLD = "OrderHold"

// Once a reason is released: each part it held (its own, or every part of the order) that no open reason holds goes back to the
// status it had before (OrderFacts.js standingStatus), and then the order, unless every part of it is still on hold. A part
// cancelled or completed on hold is not on hold any more and stays as it is. statusFor may change the status one returns to.
function returnFromHold(reason, statusFor = status => status) {
    const {orderId} = reason
    const facts = orderFacts.factsOf(orderId)
    const open = orderFacts.openHolds(facts)
    if (open.some(row => !row.orderPartSeqId)) return
    const {order, parts} = facts
    const approvedDate = statusId => (statusId === "OrderApproved" ? ec.user.nowTimestamp : null)
    const released = part => !reason.orderPartSeqId || reason.orderPartSeqId === part.orderPartSeqId
    const onHold = parts.filter(part => part.statusId === HOLD)
    const free = onHold.filter(part => released(part) && !open.some(row => row.orderPartSeqId === part.orderPartSeqId))
    for (const part of free) {
        const statusId = statusFor(orderFacts.standingStatus(facts, part, reason))
        call("mantle.order.OrderServices.update#OrderStatus", {
            orderId,
            orderPartSeqId: part.orderPartSeqId,
            statusId,
            approvedDate: approvedDate(statusId)
        })
    }
    // where every part has the same status, the last part's update gave it to the order (update#OrderStatus)
    const allHeld = parts.length > 0 && onHold.length - free.length === parts.length
    if (allHeld || one(ORDER, {orderId}).statusId !== HOLD) return
    const statusId = statusFor(orderFacts.standingStatus(facts, null, reason))
    const values = {orderId, statusId, holdReturnStatusId: null}
    if (!order.approvedDate && approvedDate(statusId)) values.approvedDate = approvedDate(statusId)
    call("update#" + ORDER, values)
}

// Once an order is completed, cancelled or rejected no hold is open on it. The one a change or a revision places while it is applied
// is released by that, which names it (recordId).
function orderEnded(orderId) {
    const {statusId} = one(ORDER, {orderId})
    const {description} = one("moqui.basic.StatusItem", {statusId}) || {}
    for (const {orderHoldReasonId, holdTypeEnumId, recordId, releasedDate} of rows("mantle.order.OrderHoldReason", {orderId}))
        if (!releasedDate && !(holdTypeEnumId === "OhtChange" && recordId))
            call("update#mantle.order.OrderHoldReason", {
                orderHoldReasonId,
                releasedDate: ec.user.nowTimestamp,
                releaseComment: "The order is " + (description || statusId)
            })
}

// A purchase order, or the part given, back from Sent to Approved, to which the release of its hold returns it: only what was sent.
function unsend(orderId, orderPartSeqId, parts) {
    const statusId = "OrderApproved"
    for (const part of Array.from(parts).filter(row => row.statusId === "OrderSent"))
        call("mantle.order.OrderServices.update#OrderStatus", {orderId, orderPartSeqId: part.orderPartSeqId, statusId})
    if (!orderPartSeqId) call("update#" + ORDER, {orderId, statusId})
}

;({returnFromHold, orderEnded, unsend})
