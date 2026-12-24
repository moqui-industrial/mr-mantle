// The commercial terms of an approved order, where its organization has its orders approved by someone else: a purchase order
// whose buyer's approval gate is on (PurchaseOrders.js gatedParts), a sales order whose seller's approval setting is on
// (SalesOrders.js gatedParts). An approval is of the revision that was approved, and shipping, receiving, sending and billing
// read the order's status, so a person changes the lines, parties and terms only while the order is not approved: an approved
// one goes back to Placed first (its approvers are then asked at the new revision), one sent is changed by its revision
// (PurchaseRevisions.js) or order change (OrderChanges.js, SalesOrderChanges.js), which ask them again. Orders not yet
// approved, organizations with the setting off, and Mantle's own services beneath (personCall) go on.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {one, rows, denied} = lib
const ORDER = "mantle.order.OrderHeader",
    PART = "mantle.order.OrderPart",
    APPROVAL = "mantle.approval.Approval"
const purchases = () => ec.resource.script("component://mr-mantle/service/mantle/order/PurchaseOrders.js")
const sales = () => ec.resource.script("component://mr-mantle/service/mantle/order/SalesOrders.js")
const approvals = () => ec.resource.script("component://mr-mantle/service/mantle/approval/Approvals.js")
// the statuses that shipping, receiving and billing take as approved
const approvedStatuses = ["OrderApproved", "OrderSent", "OrderProcessing", "OrderCompleted"]

// The roles of a part that say who looks after it, no party to its terms (Order.eecas.xml OrderPartPartyRevision)
const ASSIGNMENT_ROLES = ["SalesRepresentative", "SalesTeam"]
// How a sales part is handled in the warehouse, which its approver does not decide. A purchase part's are terms (its delivery
// date is one, PurchaseRevisions.js).
const HANDLING = [
    "priority",
    "shipAfterDate",
    "shipBeforeDate",
    "estimatedShipDate",
    "estimatedDeliveryDate",
    "shippingInstructions",
    "isGift",
    "giftMessage"
]

// Whether an order of these parts is approved by someone else: a part's organization has its setting on
const gated = parts => purchases().gatedParts(parts).length > 0 || sales().gatedParts(parts).length > 0
// Whether the order, or a part of it, is approved, or on a hold that returns to an approved status: a hold of the whole order
// gives each part its own status back (OrderFacts.js standingStatus)
function approved(order, parts) {
    const orderFacts = ec.resource.script("component://mr-mantle/service/mantle/order/OrderFacts.js")
    const facts = orderFacts.factsOf(order.orderId)
    return [null, ...parts].some(part => approvedStatuses.includes(orderFacts.standingStatus(facts, part)))
}
// A person's change of the order's lines, parties or terms, asked before it: refused on an approved order of an organization
// that has its orders approved; on one placed and not approved yet the user is one of those who wrote it, whom its approval
// does not take as its approver (PurchaseApprovals.js and SalesApprovals.js orderAuthors).
function requireChange(orderId) {
    if (!lib.personCall()) return
    const order = one(ORDER, {orderId})
    const parts = order ? rows(PART, {orderId}) : []
    if (!parts.length || !gated(parts)) return
    if (approved(order, parts))
        denied(
            "ORDER_APPROVED",
            "Order " + orderId + " is approved: change it by a revision or an order change, or take it back to Placed first"
        )
    recordAuthor(order, parts)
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

;({ASSIGNMENT_ROLES, HANDLING, gated, requireChange, recordAuthor, handlingOnly, purchaseStands})
