// The commercial terms of an approved order: its lines, parties, ship-to, facility and terms. An approval is of the revision that
// was approved, and shipping, receiving, sending and billing read the order's status, so a person changes them only while the order
// is not approved.
//
// - A sales order, or a part of it, approved or sent, on hold too, or in processing where its seller's approval setting is on,
//   changes by a proposed change (OrderChanges.js, SalesOrderChanges.js), whoever approved it: the order page's own refusals
//   (SalesOrderEdits.js refusals), in its words. What is left of one that shipped in part may be cancelled at once. Nobody takes
//   its approval back: a move to a status before it is refused in the same words (statusRefusal). A change that names a part, or a
//   line of it, goes by that part, as on the order page; with the setting on, one that names neither waits once any part is approved.
//   Of the order's own fields those a part is billed or shipped by (HEADER_TERMS) stay from then on, whatever the setting.
// - A purchase order whose buyer's approval gate is on (PurchaseOrders.js gatedParts), once approved, changes by its revision
//   (PurchaseRevisions.js) or order change, or goes back to Placed first; its approvers are then asked at the new revision. One sent
//   changes by its revision or order change alone.
//
// Orders not yet approved, purchase orders with the gate off, how a sales part is handled (HANDLING), and Mantle's own services
// beneath (personCall: a proposed change applied, a hold released, a receipt, a drop shipment) go on.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {find, one, rows, denied} = lib
const ORDER = "mantle.order.OrderHeader",
    PART = "mantle.order.OrderPart",
    APPROVAL = "mantle.approval.Approval"
const purchases = () => ec.resource.script("component://mr-mantle/service/mantle/order/PurchaseOrders.js")
const sales = () => ec.resource.script("component://mr-mantle/service/mantle/order/SalesOrders.js")
const salesAccess = () => ec.resource.script("component://mr-mantle/service/mantle/sales/SalesAccess.js")
const orderFacts = () => ec.resource.script("component://mr-mantle/service/mantle/order/OrderFacts.js")
const pageEdits = () => ec.resource.script("component://mr-mantle/service/mantle/order/SalesOrderEdits.js")
const pageRefusals = () => pageEdits().refusals
const changes = () => ec.resource.script("component://mr-mantle/service/mantle/order/OrderChanges.js")
const approvals = () => ec.resource.script("component://mr-mantle/service/mantle/approval/Approvals.js")
// the statuses that shipping, receiving and billing take as approved
const approvedStatuses = ["OrderApproved", "OrderSent", "OrderProcessing", "OrderCompleted"]

// The roles of a part that say who looks after it, no party to its terms (Order.eecas.xml OrderPartPartyRevision)
const ASSIGNMENT_ROLES = ["SalesRepresentative", "SalesTeam"]
// How a sales part is handled in the warehouse, which its approver does not decide. A purchase part's are terms (its delivery
// date is one, PurchaseRevisions.js).
const HANDLING = [
    "partName",
    "priority",
    "shipAfterDate",
    "shipBeforeDate",
    "estimatedShipDate",
    "estimatedPickUpDate",
    "estimatedDeliveryDate",
    "dontCancelSetDate",
    "reservationAutoEnumId",
    "maySplit",
    "signatureRequiredEnumId",
    "trackingNumber",
    "shippingInstructions",
    "isGift",
    "giftMessage"
]

// The order's own fields that its parts are billed or shipped by. Its name, references and notes are none.
const HEADER_TERMS = [
    "currencyUomId",
    "productStoreId",
    "billingAccountId",
    "orderPurposeEnumId",
    "organizationPartyId",
    "buyerOrganizationPartyId",
    "enteredByPartyId"
]

// Whether an order of these parts is approved by someone else: a part's organization has its setting on
const gated = parts => purchases().gatedParts(parts).length > 0 || sales().gatedParts(parts).length > 0
// Whether the order, or a part of it, is approved, or on a hold that returns to an approved status: a hold of the whole order
// gives each part its own status back (OrderFacts.js standingStatus)
const approved = facts => [null, ...facts.parts].some(part => approvedStatuses.includes(orderFacts().standingStatus(facts, part)))
// Whether an order, or the part of it given, counts as completed or as one the order page takes as settled (OrderFacts.js
// standingStatus)
function settled(facts, part = null) {
    const {standingStatus} = orderFacts()
    const over = status => status === "OrderCompleted" || pageEdits().settled(facts, status)
    return over(standingStatus(facts)) || (!!part && over(standingStatus(facts, part)))
}
// Of a purchase order approved, and of a sales order that has another part approved, for a change that names no part of it (named):
// a sales part not approved yet changes, as on the order's page.
function gateRefusal(facts, named) {
    const {orderId, parts} = facts
    if (!gated(parts) || !approved(facts)) return null
    const bought = purchases().gatedParts(parts).length > 0
    if (!bought && named && sales().isSalesPart(named)) return null
    const message = bought
        ? " is approved: change it by a revision or an order change, or take it back to Placed first"
        : " has an approved part; propose a change of it"
    return {code: "ORDER_APPROVED", message: "Order " + orderId + message}
}
// Why the terms of an order, or of the part given, do not change now: {code, message}, or null. what is the page's refusal that
// answers for a sales order: "part"; "facility", which a proposed change does not cover; or "order", for the order's own fields,
// which a part approved before the others leaves open. facts: the order's, read once by who asks for several parts.
function refusalOf(orderId, orderPartSeqId = null, what = "part", facts = orderFacts().factsOf(orderId)) {
    if (!facts.order || !facts.parts.length) return null
    const part = facts.parts.find(
        row =>
            (!orderPartSeqId || row.orderPartSeqId === String(orderPartSeqId)) &&
            sales().isSalesPart(row) &&
            settled(facts, what === "order" ? null : row)
    )
    if (!part) {
        const named = row =>
            orderPartSeqId ? row.orderPartSeqId === String(orderPartSeqId) : what === "order" && sales().isSalesPart(row)
        return gateRefusal(facts, facts.parts.find(named))
    }
    return what === "order" ? pageRefusals().order(facts) : pageRefusals()[what](facts, part)
}
// Why these values of the order's own fields are not written now, {code, message}, or null: those a sales part is billed and shipped
// by (HEADER_TERMS) stay once any part is approved, with the approval setting off too.
function headerRefusal(orderId, values, facts = orderFacts().factsOf(orderId)) {
    const refused = refusalOf(orderId, null, "order", facts)
    if (refused || !facts.order) return refused
    const changed = HEADER_TERMS.some(name => name in values && String(values[name] ?? "") !== String(facts.order[name] ?? ""))
    if (!changed || !facts.parts.some(part => sales().isSalesPart(part) && settled(facts, part))) return null
    return {
        code: "ORDER_APPROVED",
        message:
            "Order " +
            orderId +
            " has an approved part: its currency, store, billing account, purpose, organizations and who entered it stay as they are"
    }
}
// Why lines of a part are not cancelled now, {code, message}, or null: of a sales part as the order page cancels what is left of an
// order (SalesOrderEdits.js remainderRefusal), of another as any change of it.
function cancelRefusal(orderId, orderPartSeqId, facts = orderFacts().factsOf(orderId)) {
    const part = facts.order && facts.parts.find(row => row.orderPartSeqId === String(orderPartSeqId))
    if (!part) return null
    if (!sales().isSalesPart(part)) return refusalOf(orderId, orderPartSeqId, "part", facts)
    if (part.statusId === "OrderCompleted") return pageRefusals().part(facts, part)
    const orderDesk = !!salesAccess().editableOrderOf(salesAccess().scope(), orderId)?.orderDesk
    return pageRefusals().remainder(Object.create(facts, {parts: {value: [part]}}), orderDesk)
}
// The same of a whole part: with other parts of the order left it is lines cancelled, and the last one (or one cancelled together
// with the others, withPartSeqIds) is the order cancelled, which is not refused here.
function partCancelRefusal(orderId, orderPartSeqId, withPartSeqIds = [], facts = orderFacts().factsOf(orderId)) {
    const left = facts.parts.filter(
        row =>
            row.orderPartSeqId !== String(orderPartSeqId) &&
            !["OrderCancelled", "OrderRejected"].includes(row.statusId) &&
            !withPartSeqIds.includes(row.orderPartSeqId)
    )
    return left.length ? cancelRefusal(orderId, orderPartSeqId, facts) : null
}
// The statuses that take no approval away. A hold keeps it, unless it is told to return to another status.
const afterApproval = ["OrderApproved", "OrderSent", "OrderHold", "OrderCompleted", "OrderCancelled", "OrderRejected"]
// Why a person does not give an order, or the part given, this status, {code, message}, or null: none becomes approved but by its
// approval, whose checks are approve#Order's (the approver's permission, the decisions its rules ask for, open holds, the customer's
// credit). So neither a write of the status, nor a hold told to return to it, approves what is not approved yet. In processing counts as
// approved where a side has its approval setting on.
function approvalRefusal(orderId, orderPartSeqId, statusId, facts = null) {
    const processing = statusId === "OrderProcessing"
    if (!approvedStatuses.includes(statusId)) return null
    const read = facts || orderFacts().factsOf(orderId)
    const {standingStatus} = orderFacts()
    const named = read.parts.filter(row => !orderPartSeqId || row.orderPartSeqId === String(orderPartSeqId))
    const asked = processing ? named.filter(part => gated([part])) : named
    if (processing && !asked.length) return null
    const waits = row => !["OrderCancelled", "OrderRejected"].includes(row.statusId) &&
        !approvedStatuses.includes(standingStatus(read, row === read.order ? null : row))
    if (!asked.some(waits) && (orderPartSeqId || processing || !read.order || !waits(read.order))) return null
    return {
        code: "APPROVAL_REQUIRED",
        message: "Order " + orderId + (orderPartSeqId ? " part " + orderPartSeqId : "") + " is not approved yet; approve it instead"
    }
}
// Why an order, or the part given, does not move to this status, {code, message}, or null: approvalRefusal, and a sales part that
// counts as settled does not go back to a status before its approval, nor onto a hold that returns there (holdReturnStatusId). A
// purchase order does.
function statusRefusal(orderId, orderPartSeqId, statusId, holdReturnStatusId = null, facts = null) {
    const moved = statusId === "OrderHold" && holdReturnStatusId ? holdReturnStatusId : statusId
    const unapproved = moved && approvalRefusal(orderId, orderPartSeqId, moved, facts)
    if (unapproved) return unapproved
    if (!moved || afterApproval.includes(moved)) return null
    const read = facts || orderFacts().factsOf(orderId)
    if (!read.order) return null
    const {standingStatus} = orderFacts()
    const over = status => status === "OrderCompleted" || pageEdits().settled(read, status)
    const part = read.parts.find(
        row =>
            (!orderPartSeqId || row.orderPartSeqId === String(orderPartSeqId)) &&
            sales().isSalesPart(row) &&
            row.statusId !== moved &&
            (over(standingStatus(read, row)) || (!orderPartSeqId && over(standingStatus(read))))
    )
    return part ? pageRefusals().part(read, part) : null
}
// The order's shipments, parts and header locked in the order page's order (SalesOrderEdits.js open), so that an approval at the
// same moment is either seen by what is read after this or waits. A deadlock is told as a change saved at the same moment.
function lockOrder(orderId) {
    lib.refuseConflict(() => {
        changes().lockShipmentsOf(orderId)
        find(ORDER, {orderId}).forUpdate(true).one()
    })
}
// Refused, or else the user is one of those who wrote an order that waits for its approval (recordAuthor)
function allow(orderId, refused) {
    if (refused) denied(refused.code, refused.message)
    const order = one(ORDER, {orderId})
    if (order) recordAuthor(order, rows(PART, {orderId}))
}
// A person's change of the order's lines, parties or terms, or of the part's, asked before it (refusalOf); on one placed and not
// approved yet the user is one of those who wrote it, whom its approval does not take as its approver (PurchaseApprovals.js and
// SalesApprovals.js orderAuthors).
function requireChange(orderId, orderPartSeqId = null, what = "part") {
    if (!lib.personCall()) return
    lockOrder(orderId)
    allow(orderId, refusalOf(orderId, orderPartSeqId, what))
}
// The same of the order's own fields, values those a call gives (update#OrderHeader)
function requireHeaderChange(orderId, values) {
    if (!lib.personCall()) return
    lockOrder(orderId)
    allow(orderId, headerRefusal(orderId, values))
}
const partOfLine = (orderId, orderItemSeqId) => one("mantle.order.OrderItem", {orderId, orderItemSeqId})?.orderPartSeqId || null
// The same of one line: its part's, and that of the part it moves to
function requireLineChange(orderId, orderItemSeqId, orderPartSeqId = null) {
    if (!lib.personCall()) return
    const from = partOfLine(orderId, orderItemSeqId)
    requireChange(orderId, from)
    if (orderPartSeqId && String(orderPartSeqId) !== from) requireChange(orderId, orderPartSeqId)
}
// A line a person puts under another (parentItemSeqId) is in that line's part, whose shipment bills it: under a line of another part
// it would change what that part bills while its own part is the one asked.
function requireParentPart(orderId, orderPartSeqId, parentItemSeqId) {
    if (!lib.personCall() || !parentItemSeqId) return
    if (partOfLine(orderId, parentItemSeqId) !== String(orderPartSeqId))
        denied("PARENT_LINE_OTHER_PART", "A line under another line is in the same part of the order as that line")
}
// A person's cancel of a line's open quantity (cancel#OrderItem, reject#OrderItem), and of one part (cancel#OrderPart,
// reject#OrderPart; OrderBatch.js and change#OrderPartsStatus ask it before they call cancel#OrderPart)
function requireLineCancel(orderId, orderItemSeqId) {
    if (!lib.personCall()) return
    lockOrder(orderId)
    allow(orderId, cancelRefusal(orderId, partOfLine(orderId, orderItemSeqId)))
}
function requirePartCancel(orderId, orderPartSeqId, withPartSeqIds = []) {
    lockOrder(orderId)
    allow(orderId, partCancelRefusal(orderId, orderPartSeqId, withPartSeqIds))
}
// A move of an order, or of the part given, to a status, asked before it. The services a person calls ask it on a person's call
// (update#OrderStatus, place#Order, propose#Order); the order batch and change#OrderPartsStatus before they call one. Approved itself is
// approve#Order's, to which update#OrderStatus and they pass it on.
function requireStatus(orderId, orderPartSeqId, statusId, holdReturnStatusId = null) {
    if (["OrderApproved", "OrderHold", "OrderCancelled", "OrderRejected"].includes(statusId) && !holdReturnStatusId) return
    lockOrder(orderId)
    const refused = statusRefusal(orderId, orderPartSeqId, statusId, holdReturnStatusId)
    if (refused) denied(refused.code, refused.message)
}
// The same of a person's own write of the header or a part (the entity over REST, a screen's form), which no service of Mantle's
// makes (Order.eecas.xml OrderStatusKept, OrderPartStatusKept). A script's with authorization off is the system's.
function keepStatus(value) {
    if (!ec.user.userId || ec.artifactExecution.authzDisabled() || lib.mantleInStack()) return
    const {orderId, orderPartSeqId} = value
    // a hold that keeps no status to return to counts as Placed (OrderFacts.js standingStatus)
    const statusId = value.statusId === "OrderHold" ? value.holdReturnStatusId || "OrderPlaced" : value.statusId
    // none is made approved; one on hold is released, and one sent or completed goes back by approve#Order
    const before = orderPartSeqId ? one(PART, {orderId, orderPartSeqId}) : one(ORDER, {orderId})
    if (before ? value.statusId === "OrderApproved" && before.statusId !== "OrderApproved" : approvedStatuses.includes(statusId))
        denied("APPROVAL_REQUIRED", "Order " + (orderId || "") + " gets this status by its approval; approve it instead")
    const refused = statusRefusal(value.orderId, value.orderPartSeqId || null, statusId)
    if (refused) denied(refused.code, refused.message)
}
// Who changed an order that waits for its approval, placed or on hold, is one of those who wrote it: its approval does not take them
// as its approver. For the change here, and for the services that check it themselves (SalesOrderEdits.js).
function recordAuthor(order, parts) {
    if (["OrderPlaced", "OrderHold"].includes(order.statusId) && gated(parts))
        approvals().contribute(ORDER, order.orderId, {revision: order.orderRevision ?? 1})
}
// Whether an update of a sales part that waits for an approval, or has it, changed how it is handled only, or the customer's
// reference: no commercial change, so its approval stands (handle#OrderPartChange; original: the part before the update)
function handlingOnly(orderId, orderPartSeqId, original) {
    const part = one(PART, {orderId, orderPartSeqId})
    if (!part || purchases().isPurchasePart(part) || !gated([part])) return false
    const other = ["otherPartyOrderId", "otherPartyOrderDate", "isNewCustomer", "lastUpdatedStamp"]
    return Object.keys(original)
        .filter(name => !HANDLING.includes(name) && !other.includes(name))
        .every(name => String(part[name] ?? "") === String(original[name] ?? ""))
}
// Whether the approval given to a purchase order stands for what the order is now: its latest one is approved at the present
// revision. An order nobody was asked to approve (approved with the gate off) has none, and stands on its status.
function purchaseStands(order, organizationPartyId) {
    const latest = rows(APPROVAL, {
        approvalKindEnumId: "PasOrder",
        recordEntityName: ORDER,
        recordId: String(order.orderId),
        organizationPartyId
    }).sort((a, b) => lib.ms(b.requestedDate) - lib.ms(a.requestedDate))[0]
    return !latest || (latest.statusId === "ApvApproved" && latest.recordRevision === String(order.orderRevision ?? 1))
}

;({
    ASSIGNMENT_ROLES,
    HANDLING,
    gated,
    refusalOf,
    cancelRefusal,
    partCancelRefusal,
    statusRefusal,
    approvalRefusal,
    requireStatus,
    keepStatus,
    lockOrder,
    requireChange,
    requireHeaderChange,
    requireLineChange,
    requireParentPart,
    requireLineCancel,
    requirePartCancel,
    recordAuthor,
    handlingOnly,
    purchaseStands
})
