// The records of a proposed order change (mantle.order.OrderChangeServices): its Request with what only a proposal has
// (OrderChangeRequest), and its lines, RequestItems with their action and proposed price (OrderChangeRequestItem). They are read
// together in the views RequestAndOrderChange and RequestItemAndOrderChange; a write names the fields of both and is parted here
// between the entities. The caller checks access to the order and the request: the change's own part, found as its order is, is
// written past the filters, for a customer proposing a change and for one who works the request.
const {find, one, rows, call, uncheckedCall} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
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
    "appliedDate"
]
const itemFields = ["changeActionEnumId", "proposedUnitAmount", "itemTypeEnumId", "pickExceptionId"]

// One proposal, null for a request that is none; its request locked first when asked.
function read(requestId, lock = false) {
    if (requestId == null || requestId === "") return null
    if (lock && !find(REQUEST, {requestId}).selectField("requestId").forUpdate(true).one()) return null
    return one(VIEW, {requestId})
}
const itemsOf = requestId => rows(ITEM_VIEW, {requestId})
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
;({CHANGE, CHANGE_ITEM, VIEW, ITEM_VIEW, read, itemsOf, create, update, createItem})
