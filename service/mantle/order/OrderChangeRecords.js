// The records of a proposed order change (mantle.order.OrderChangeServices): its Request with what only a proposal has
// (OrderChangeRequest), and its lines, RequestItems with their action and proposed price (OrderChangeRequestItem). They are read
// together in the views RequestAndOrderChange and RequestItemAndOrderChange; a write names the fields of both and is parted here
// between the entities. The caller checks access to the order and the request: the change's own part, found as its order is, is
// written past the filters, for a customer proposing a change and for one who works the request.
const {find, one, rows, call, uncheckedCall} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {kindOf} = ec.resource.script("component://mr-mantle/service/mantle/order/OrderItemKinds.js")
const REQUEST = "mantle.request.Request",
    ITEM = "mantle.request.RequestItem",
    CHANGE = "mantle.order.OrderChangeRequest",
    CHANGE_ITEM = "mantle.order.OrderChangeRequestItem",
    VIEW = "mantle.order.RequestAndOrderChange",
    ITEM_VIEW = "mantle.order.RequestItemAndOrderChange"
const changeFields = [
    "orderId",
    "orderPartSeqId",
    "orderChangeKindEnumId",
    "expectedOrderRevision",
    "customerConsentRef",
    "cancellationReason",
    "addressContactMechId",
    "shipmentMethodEnumId",
    "carrierPartyId",
    "caseRequestId",
    "foundTotal",
    "foundCharges",
    "approvedTotal",
    "appliedDate"
]
const itemFields = ["changeActionEnumId", "orderItemSeqId", "proposedUnitAmount", "itemTypeEnumId", "pickExceptionId"]

// One proposal, null for a request that is none; its request locked first when asked.
function read(requestId, lock = false) {
    if (requestId == null || requestId === "") return null
    if (lock && !find(REQUEST, {requestId}).selectField("requestId").forUpdate(true).one()) return null
    return one(VIEW, {requestId})
}
const itemsOf = requestId => rows(ITEM_VIEW, {requestId})
// A line the order works out from its others (a promotion's, shipping, tax) goes each time they are worked out again: the request
// lines that name it keep its words and no link to it, so that no proposal or case holds the order (Order.eecas.xml).
function releaseLine(item) {
    if (item.isPromo !== "Y" && !["tax", "shipping"].includes(kindOf(item))) return
    const {orderId, orderItemSeqId} = item
    for (const {requestItemOrderId, requestId, requestItemSeqId} of rows("mantle.request.RequestItemOrder", {
        orderId,
        orderItemSeqId
    })) {
        const line = one(ITEM, {requestId, requestItemSeqId})
        if (line && !line.description && item.itemDescription)
            uncheckedCall("update#" + ITEM, {requestId, requestItemSeqId, description: item.itemDescription})
        uncheckedCall("delete#mantle.request.RequestItemOrder", {requestItemOrderId})
    }
}
// data parted in two: the fields named, and the rest
function parted(data, names) {
    const own = {},
        rest = {}
    for (const [name, value] of Object.entries(data)) (names.includes(name) ? own : rest)[name] = value
    return [own, rest]
}
function create(data) {
    const [own, request] = parted(data, changeFields)
    const requestId = call("create#" + REQUEST, request).requestId
    uncheckedCall("create#" + CHANGE, Object.assign({requestId}, own))
    return requestId
}
function update(data) {
    const [own, request] = parted(data, changeFields),
        requestId = data.requestId
    if (Object.keys(request).length > 1) call("update#" + REQUEST, request)
    if (Object.keys(own).length) uncheckedCall("update#" + CHANGE, Object.assign({requestId}, own))
}
function createItem(data) {
    const [own, item] = parted(data, itemFields)
    const {requestId, requestItemSeqId} = data
    call("create#" + ITEM, item)
    uncheckedCall("create#" + CHANGE_ITEM, Object.assign({requestId, requestItemSeqId}, own))
}
;({CHANGE, CHANGE_ITEM, VIEW, ITEM_VIEW, read, itemsOf, releaseLine, create, update, createItem})
