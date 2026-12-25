// Sales orders (mantle.order.SalesOrderServices, Q and S of IronStone Sales design §12.1; design §6 Orders and OrderDetail's
// sales-order context, §13.1, §16; impl-sales P11, §4 Nov 11 and Nov 13, F11, F12, F15, F52, F60, F61).
//
// - The seller's approval setting (SalesPolicy.orderApprovalRequired, SalesApprovals.js orderGateOn), respected globally: a sales
//   part (an internal vendor, a customer that is not internal) whose seller has it on is never approved automatically
//   (autoApprove#Order asks approvalWaits; every automatic approval goes through it, F52), and approve#Order's sales direction asks
//   SALES_ORDER_APPROVE in the user's sales scope and a current decision of each order rule the order meets (gateRefusal, from
//   PurchaseOrders.js approveRefusal). The callers that approve as built leave such an order placed: Customer Service's replacement
//   orders (ReturnServices.xml) and Projects' estimate approval (ProjectServices.xml, §4 Q12). With the setting off, its default,
//   every caller approves as before.
// - Sales' verbs over the native primitives (the guard before the primitive, never in place of it): create#SalesOrder (a direct
//   order, purpose OrpSalesOrder, through create#Order), its draft lines (SalesQuotes.js' line editor), place#SalesOrder (place#Order),
//   approve#SalesOrder (the order rules decided, then approve#Order and its credit check), hold#SalesOrder and release#SalesOrderHold
//   (a Manual or a Change hold only, through hold#Order and release#OrderHold, which check the permission of the type), cancel of the
//   remainder (cancel#OrderItem of each open line), clone#SalesOrder and apply#SalesOrderBatch (approve, close remainders, hold
//   or release, each order on its own through the verbs above, so none skips the credit check, F12).
// - Access (SalesAccess.js orderOf): an order of the caller's sales scope, theirs, their team's or (SALES_TEAM_VIEW) the
//   organization's; an approver (SALES_ORDER_APPROVE) sees one awaiting approval or on hold, to decide it. Another's is missing.
// - find#SalesOrders (OrderList): the scoped orders by saved list (awaiting approval, held, to fulfill, part fulfilled, to invoice,
//   recent, drafts), with holds and shipped and billed progress by line unit and currency; carts, bases and templates excluded.
// - send#OrderConfirmation (X1, §4 Nov 11): a storeless sales order of Sales' (a direct order, an accepted quote) placed or approved
//   sends Customer Service's stored confirmation (OrderConfirmations.js, F15) through the delivery ledger (MdsrcSalesOrder-
//   Confirmation), once to a recipient for what it tells (OrderNotices.js); a store order keeps its store mail.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const salesAccess = ec.resource.script("component://mr-mantle/service/mantle/sales/SalesAccess.js")
const {find, one, rows, denied, call, ms} = lib
const orderFacts = ec.resource.script("component://mr-mantle/service/mantle/order/OrderFacts.js")
const lineUnits = ec.resource.script("component://mr-mantle/service/mantle/order/LineUnits.js")
const customFinds = ec.resource.script("component://mr-mantle/service/mantle/record/CustomFieldFind.js")
const orderFinds = ec.resource.script("component://mr-mantle/service/mantle/order/OrderFinds.js")
const {addressText, correctionOf, shipToOf} = orderFacts
const approvals = () => ec.resource.script("component://mr-mantle/service/mantle/order/SalesApprovals.js")
const quotes = () => ec.resource.script("component://mr-mantle/service/mantle/order/SalesQuotes.js")
const orderNotes = () => ec.resource.script("component://mr-mantle/service/mantle/order/OrderNotes.js")
const edits = () => ec.resource.script("component://mr-mantle/service/mantle/order/SalesOrderEdits.js")
const approvedOrders = () => ec.resource.script("component://mr-mantle/service/mantle/order/ApprovedOrders.js")
const orderChanges = () => ec.resource.script("component://mr-mantle/service/mantle/order/OrderChanges.js")
const confirmations = () => ec.resource.script("component://mr-mantle/service/mantle/order/OrderConfirmations.js")
const productPolicy = () => ec.resource.script("component://mr-mantle/service/mantle/product/ProductPolicy.js")
const notices = () => ec.resource.script("component://mr-mantle/service/mantle/order/OrderNotices.js")

const ORDER = "mantle.order.OrderHeader"
const PART = "mantle.order.OrderPart"
const ITEM = "mantle.order.OrderItem"
const HOLD = "mantle.order.OrderHoldReason"
const PART_PARTY = "mantle.order.OrderPartParty"
const ORDER_LINK = "mantle.sales.opportunity.SalesOpportunityOrder"
const SOURCE = "mantle.shipment.ShipmentItemSource"
const BILLING = "mantle.order.OrderItemBilling"
const RESPONSE = "mantle.sales.quote.SalesQuoteResponse"
const SYSTEM_APPROVAL = "SalesSystemApproval"
const confirmationSource = "MdsrcSalesOrderConfirmation"
const confirmationTemplate = "MANTLE_SALES_ORDER_CONFIRMATION"
const confirmationEmailLocation = "component://mr-mantle/template/order/SalesOrderConfirmationEmail.html.fancy"
const lineTypes = ["ItemProduct", "ItemShipping"]
const salesHolds = ["OhtManual", "OhtChange"]
const openStatuses = ["OrderPlaced", "OrderProcessing", "OrderApproved", "OrderHold"]
const lists = {
    recent: null,
    draft: ["OrderOpen"],
    awaiting: ["OrderPlaced"],
    held: ["OrderHold"],
    blocked: ["OrderPlaced", "OrderHold"],
    toFulfill: null,
    partFulfilled: null,
    toInvoice: null,
    cancelled: ["OrderCancelled"]
}
// the lists that compare what was ordered, shipped and billed of each line (OrderFinds.js): anything left to ship, that of an order
// shipped in part, and shipped beyond what is billed
const lineLists = {toFulfill: "toShip", partFulfilled: "partShipped", toInvoice: "toInvoice"}

const {
    blank,
    textOrNull: text,
    yes: flag,
    enumText,
    statusText
} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const L = value => ec.l10n.localize(value)
const revisionOf = order => Number(order?.orderRevision ?? 1)
const partyName = partyId => (partyId ? lib.partyNames([partyId])[partyId] || partyId : "")
// an order's status in Sales' words (StatusLabels.js salesOrder): Awaiting approval, On hold or In revision, never "by Customer"
const statusLabels = () => ec.resource.script("component://mr-mantle/service/mantle/other/StatusLabels.js")
const orderText = (statusId, context) => statusLabels().statusLabel(statusId, "salesOrder", context)
const moneyText = (value, currencyUomId) =>
    value == null ? "" : ec.l10n.formatCurrency(ec.l10n.roundCurrency(toDecimal(value), currencyUomId), currencyUomId)
const quantityText = value => (value == null ? "" : String(Number(String(value))))
const dayText = value => (value == null || value === "" ? "" : ec.l10n.format(new Date(ms(value)), "d MMM yyyy"))

// ===== the seller's approval setting =====
const isSalesPart = part =>
    !!part?.vendorPartyId &&
    salesAccess.isInternal(part.vendorPartyId) &&
    !!part.customerPartyId &&
    (part.organizationPartyId === part.vendorPartyId || !salesAccess.isInternal(part.customerPartyId))
// The sales parts of a list whose seller has the approval setting on.
function gatedParts(parts) {
    return Array.from(parts || []).filter(part => isSalesPart(part) && approvals().orderGateOn(part.vendorPartyId))
}
// Whether an order (or the part) waits for a Sales approver: a sales part whose seller has the setting on (autoApprove#Order, the
// replacement orders, Projects' estimate approval).
function approvalWaits(orderId, orderPartSeqId) {
    if (blank(orderId)) return false
    const parts = rows(PART, {orderId: String(orderId)}).filter(
        part => blank(orderPartSeqId) || part.orderPartSeqId === String(orderPartSeqId)
    )
    return gatedParts(parts).length > 0
}
// approve#Order's refusal for the gated parts (SalesApprovals.js orderApproveRefusal), or null.
function gateRefusal(orderId, parts) {
    const order = one(ORDER, {orderId: String(orderId)})
    if (!order) return null
    for (const part of parts) {
        const refusal = approvals().orderApproveRefusal(order, part)
        if (refusal) return refusal
    }
    return null
}
// Sales' own approval of an accepted net-terms order as the system (respond#Quote, the seller's approveNetTermsOrders while the
// approval setting is off): a claim for the one order that only this module sets, never a request parameter.
const systemApproval = orderId => !blank(orderId) && ec.context.sharedMap[SYSTEM_APPROVAL] === String(orderId)
function asSystemApproval(orderId, work) {
    const shared = ec.context.sharedMap,
        before = shared[SYSTEM_APPROVAL]
    shared[SYSTEM_APPROVAL] = String(orderId)
    try {
        return work()
    } finally {
        if (before == null) delete shared[SYSTEM_APPROVAL]
        else shared[SYSTEM_APPROVAL] = before
    }
}
// respond#Quote's option (SalesPolicy.approveNetTermsOrders, design §5, F60): an accepted order still placed, with the seller's
// approval setting off and no Sales rule open on it, approved as the system through approve#Order, whose credit check may hold it
// instead. Answers whether an approval was tried.
function approveAccepted(orderId) {
    const order = one(ORDER, {orderId: String(orderId)})
    if (!order || order.statusId !== "OrderPlaced") return false
    const parts = rows(PART, {orderId: order.orderId}).filter(isSalesPart)
    if (!parts.length || gatedParts(parts).length) return false
    if (!parts.every(part => approvals().policyOf(part.vendorPartyId)?.approveNetTermsOrders === "Y")) return false
    if (Array.from(approvals().preApproveWarnings({orderId: order.orderId}).approveWarnings || []).length) return false
    asSystemApproval(order.orderId, () => call("mantle.order.OrderServices.approve#Order", {orderId: order.orderId}))
    return true
}

// ===== the order the caller works on =====
function requireRevision(order, given) {
    if (blank(given)) denied("REVISION_REQUIRED", "Reload the order and try again (revision " + revisionOf(order) + ")")
    if (Number(given) !== revisionOf(order))
        denied("REVISION_CHANGED", "Order " + order.orderId + " changed; its current revision is " + revisionOf(order))
}
const isDirectDraft = so => so.order.orderPurposeEnumId === salesAccess.orderPurposes.direct && so.order.statusId === "OrderOpen"
function requireDirectDraft(so) {
    if (!isDirectDraft(so))
        denied("ORDER_NOT_DRAFT", "Order " + so.order.orderId + " is " + orderText(so.order.statusId) + ", not a draft")
}
const linesOf = orderId => rows(ITEM, {orderId}).filter(item => lineTypes.includes(item.itemTypeEnumId) && !item.parentItemSeqId)

// ===== create#SalesOrder, place#SalesOrder =====
function createOrder(p) {
    return quotes().createDraft(p)
}
// The outcome of a placement or an approval: placed, approved or held (the order or a part on hold, or a hold open).
function outcomeOf(orderId) {
    const order = one(ORDER, {orderId})
    const held =
        order.statusId === "OrderHold" ||
        rows(PART, {orderId}).some(part => part.statusId === "OrderHold") ||
        rows(HOLD, {orderId}).some(row => !row.releasedDate)
    return {
        orderId,
        statusId: order.statusId,
        orderRevision: revisionOf(order),
        outcome: held
            ? "held"
            : ["OrderApproved", "OrderSent", "OrderCompleted", "OrderProcessing"].includes(order.statusId)
              ? "approved"
              : order.statusId === "OrderPlaced"
                ? "placed"
                : "other"
    }
}
// The lines of an order whose product cannot be sold now, each in the words a new line of it is refused with
// (ProductPolicy.js unusableLines): {orderItemSeqId, productId, reason}.
const unsoldLines = (orderId, orderPartSeqId = null) => productPolicy().execute("unusableLines", {orderId, orderPartSeqId}).lines
const unsoldText = lines =>
    lines.map(line => `${L("Line")} ${line.orderItemSeqId}, ${line.productId}: ${L(line.reason)}`).join("; ")
function requireSellable(orderId, orderPartSeqId = null) {
    const lines = unsoldLines(orderId, orderPartSeqId)
    if (lines.length) denied("PRODUCT_NOT_USABLE", unsoldText(lines))
}
// The same for a person's place#Order of a sales order; a bought one is its supplier's (PurchaseOrders.js).
function requirePersonSellable(orderId, orderPartSeqId) {
    const parts = rows(PART, blank(orderPartSeqId) ? {orderId} : {orderId, orderPartSeqId})
    if (parts.some(part => part.vendorPartyId && salesAccess.isInternal(part.vendorPartyId)))
        requireSellable(orderId, orderPartSeqId)
}
function placeOrder(p) {
    const userScope = salesAccess.scope()
    const so = salesAccess.requireEditableOrder(userScope, text(p.orderId))
    requireDirectDraft(so)
    requireRevision(so.order, p.orderRevision)
    if (!linesOf(so.order.orderId).some(item => item.itemTypeEnumId === "ItemProduct"))
        denied("LINES_REQUIRED", "Add a product line to order " + so.order.orderId + " first")
    requireSellable(so.order.orderId)
    orderNotes().requirePricedLines(so.order.orderId)
    // follow-up 5: a draft made before its seller had a default facility ships from it once placed (reservation needs one)
    approvals().applyDefaultFacility(so.order.orderId)
    // every placement goes through place#Order (impl-sales §2)
    call("mantle.order.OrderServices.place#Order", {orderId: so.order.orderId})
    return outcomeOf(so.order.orderId)
}

// ===== check#SalesOrderAddress (Big-Reviews1 E:C1-9) =====
// The order's carrier gateway, as Mantle's shipment lookup finds it for a part (ShipmentServices create#OrderPartShipment):
// the store's binding of the part's carrier, else the seller's DefaultShipmentGatewayConfigId; never one the caller names, nor
// the user's own preference (SEC-BAP-101). Null when there is none.
function orderGateway(order, part) {
    let gatewayId = null
    if (order.productStoreId && part.carrierPartyId)
        gatewayId = one("mantle.product.store.ProductStoreShippingGateway", {
            productStoreId: order.productStoreId,
            carrierPartyId: part.carrierPartyId
        })?.shippingGatewayConfigId
    if (!gatewayId && part.vendorPartyId)
        gatewayId = call("mantle.party.PartyServices.get#PartySettingValue", {
            partyId: part.vendorPartyId,
            partySettingTypeId: "DefaultShipmentGatewayConfigId"
        }).settingValue
    return gatewayId ? one("mantle.shipment.carrier.ShippingGatewayConfig", {shippingGatewayConfigId: gatewayId}) : null
}
// Whether the order's ship-to may be checked or its correction confirmed now: one who may change it, the order a direct draft
// or open, with an address.
function addressEditable(so) {
    return !!so.canEdit && (isDirectDraft(so) || openStatuses.includes(so.order.statusId)) && !!so.part.postalContactMechId
}
// Whether the order's ship-to may be checked now: as above, with a gateway that checks addresses.
function addressCheckable(so) {
    return addressEditable(so) && !blank(orderGateway(so.order, so.part)?.validateAddressServiceName)
}
// The part a verb is for: the one named, else the order's first.
function partNamed(target, orderPartSeqId) {
    if (blank(orderPartSeqId)) return target
    const part = target.parts.find(row => row.orderPartSeqId === String(orderPartSeqId))
    if (!part) denied("PART_REQUIRED", "Part " + orderPartSeqId + " is not on order " + target.order.orderId)
    return Object.assign({}, target, {part})
}
// The order a ship-to check or its confirmation is for: one the caller may change (SALES_ORDER_EDIT), a direct draft or open,
// with a ship-to on the part named (the first when none is).
function addressTarget(p) {
    const userScope = salesAccess.scope()
    const orderId = text(p.orderId)
    const target = partNamed(salesAccess.requireEditableOrder(userScope, orderId), p.orderPartSeqId)
    if (!isDirectDraft(target) && !openStatuses.includes(target.order.statusId))
        denied("ORDER_NOT_OPEN", "Order " + orderId + " is " + orderText(target.order.statusId))
    if (!target.part.postalContactMechId) denied("ADDRESS_REQUIRED", "Order " + orderId + " has no ship-to address to check")
    return target
}
// check#SalesOrderAddress: the ship-to sent to the order's own gateway. The order is not named to validate#PostalAddress, so
// nothing of the order changes: a corrected address the gateway answers is the customer's, a draft that confirm#SalesOrderAddress
// puts on the order once a person confirms it (Big-Reviews1 E:C1-9, the coordinator's decision: a provider's answer is a draft).
function checkAddress(p) {
    const target = addressTarget(p)
    const orderId = target.order.orderId
    const contactMechId = target.part.postalContactMechId
    const gateway = orderGateway(target.order, target.part)
    if (blank(gateway?.validateAddressServiceName))
        denied("GATEWAY_UNAVAILABLE", "No carrier gateway of order " + orderId + " checks addresses")
    call("mantle.shipment.CarrierServices.validate#PostalAddress", {
        contactMechId,
        partyId: target.part.customerPartyId,
        shippingGatewayConfigId: gateway.shippingGatewayConfigId
    })
    const shipTo = shipToOf(one(PART, {orderId, orderPartSeqId: target.part.orderPartSeqId}))
    return Object.assign({orderId}, shipTo)
}
// ===== update#SalesOrderFacility (follow-up 5) =====
// Whether a sales order is Sales' own (a direct order, an accepted quote or an occurrence of a Sales recurring base), whose facility
// Sales sets; a store's or another app's order keeps the facility its owner gave it (follow-up 5 review).
function salesOwned(order) {
    if ([salesAccess.orderPurposes.direct, salesAccess.quotePurpose].includes(order.orderPurposeEnumId)) return true
    return !!order.parentOrderId && one(ORDER, {orderId: order.parentOrderId})?.orderPurposeEnumId === "OrpRecurringTemplate"
}
// The facility a part ships from, changed at the revision read: of an order as its other edits are (SalesOrderEdits.js changeFacility),
// of a quote while it is a draft; only a warehouse, store or plant of the seller (SalesApprovals.js facilityRefusal).
function updateFacility(p) {
    const userScope = salesAccess.scope()
    const orderId = text(p.orderId)
    if (salesAccess.orderOf(userScope, orderId)) return edits().execute("changeFacility", p)
    const target = partNamed(salesAccess.requireQuote(userScope, orderId, true), p.orderPartSeqId)
    if (!["OrderOpen", "OrderBeingChanged"].includes(target.order.statusId))
        denied(
            "QUOTE_NOT_DRAFT",
            "Quote " + orderId + " is " + statusLabels().statusLabel(target.order.statusId, "salesQuote") + ", not a draft"
        )
    requireRevision(target.order, p.orderRevision)
    const facilityId = text(p.facilityId)
    if (!facilityId) denied("FACILITY_REQUIRED", "Choose the facility to ship from")
    const refused = approvals().facilityRefusal(target.part.vendorPartyId, facilityId)
    if (refused) denied("FACILITY_INVALID", refused)
    if (target.part.facilityId !== facilityId)
        call("update#" + PART, {orderId, orderPartSeqId: target.part.orderPartSeqId, facilityId})
    return {orderId, facilityId, orderRevision: revisionOf(one(ORDER, {orderId}))}
}

// The order under its lock, taken after its shipments and parts as every change of an order takes them (OrderChanges.js
// lockShipmentsOf): one that waits for another sees what it did, and the two never wait for each other.
function lockOrder(orderId) {
    orderChanges().lockShipmentsOf(orderId)
    return find(ORDER, {orderId}).forUpdate(true).one()
}

// ===== approve#SalesOrder =====
// The approval of a placed sales order the caller sees, at the revision they read: SALES_ORDER_APPROVE where the seller's setting
// is on, SALES_ORDER_APPROVE (approve#Order then asks a sales scope that covers the seller) or ORDER_APPROVE elsewhere
// (PERMISSION_DENIED); each order rule it meets decided by the caller (a decision of its step of the order's SapOrder approval;
// SELF_APPROVAL for its owner, who entered or placed it, unless the rule allows it; APPROVER_INVALID outside its group); then
// approve#Order, whose credit check may hold it (outcome held). Pre-approval warnings refuse nothing. The same operation key
// answers the first result.
function approveOrder(p) {
    const userScope = salesAccess.scope()
    // a retry answers the first result even once the approval took the order out of the approver's sight (the key is the caller's)
    const seller = blank(p.orderId) ? null : rows(PART, {orderId: String(p.orderId)})[0]?.vendorPartyId || null
    const operation = !blank(p.operationKey)
        ? lib.operation(p, "SalesOrderApprove", seller, {orderId: text(p.orderId), orderRevision: p.orderRevision ?? null})
        : null
    if (operation?.old) return lib.previous(operation)
    const so = salesAccess.orderOf(userScope, text(p.orderId))
    if (!so) denied("RECORD_UNAVAILABLE", "Order " + (p.orderId || "") + " is not available")
    const gated = gatedParts(so.parts).length > 0
    // with the setting on SALES_ORDER_APPROVE, else it or ORDER_APPROVE (the approver by side, PurchaseOrders.js
    // approvePermissions)
    if (
        gated
            ? !userScope.capabilities.orderApprove
            : !userScope.capabilities.orderApprove && !ec.user.hasPermission("ORDER_APPROVE")
    )
        denied(
            "PERMISSION_DENIED",
            (gated ? "SALES_ORDER_APPROVE" : "SALES_ORDER_APPROVE or ORDER_APPROVE") +
                " is required to approve order " +
                so.order.orderId
        )
    const order = lockOrder(so.order.orderId)
    if (order.statusId !== "OrderPlaced")
        denied("ORDER_NOT_PLACED", "Order " + order.orderId + " is " + orderText(order.statusId) + ", not waiting for approval")
    requireRevision(order, p.orderRevision)
    orderNotes().requirePricedLines(order.orderId)
    const decidedCount = approvals().decideOrderRules(userScope, order, so.part)
    const approved = call("mantle.order.OrderServices.approve#Order", {orderId: order.orderId})
    const result = Object.assign(outcomeOf(order.orderId), {
        decidedCount,
        creditHeld: !!approved.creditHeld,
        creditWarning: approved.creditWarning || null
    })
    if (operation) lib.complete(operation, ORDER, order.orderId, result)
    return Object.assign(result, {alreadyApplied: false})
}

// ===== holds =====
// hold#SalesOrder: a Manual or a Change hold of an order the caller sees (hold#Order checks the type's permission: ORDER_APPROVE,
// or SALES_ORDER_APPROVE in a sales scope that covers the seller, for Manual; ORDER_CHANGE_HOLD_RELEASE or SALES_ORDER_CHANGE for
// Change; the order desk's ORDER_CHANGE_APPLY too); Sales never places a Credit, Purchase or Payment hold. A revision given is the
// one the user read, and must be the order's.
function holdOrder(p) {
    const userScope = salesAccess.scope()
    const so = salesAccess.editableOrderOf(userScope, text(p.orderId))
    if (!so) denied("RECORD_UNAVAILABLE", "Order " + (p.orderId || "") + " is not available")
    if (!blank(p.orderRevision)) requireRevision(so.order, p.orderRevision)
    const holdTypeEnumId = text(p.holdTypeEnumId) || "OhtManual"
    if (!salesHolds.includes(holdTypeEnumId)) denied("HOLD_TYPE_INVALID", "Sales places a Manual or a Change hold")
    const holdComment = text(p.holdComment)
    if (!holdComment) denied("COMMENT_REQUIRED", "Give the reason for the hold")
    const out = call("mantle.order.OrderServices.hold#Order", {orderId: so.order.orderId, holdTypeEnumId, holdComment})
    return Object.assign(outcomeOf(so.order.orderId), {orderHoldReasonId: out.orderHoldReasonId, alreadyHeld: !!out.alreadyHeld})
}
// release#SalesOrderHold: a Manual or a Change hold of an order the caller sees, released with its comment (release#OrderHold checks
// the type's permission and returns the order where it was once no other hold is open).
function releaseHold(p) {
    const userScope = salesAccess.scope()
    const reason = blank(p.orderHoldReasonId) ? null : one(HOLD, {orderHoldReasonId: String(p.orderHoldReasonId)})
    const so = reason ? salesAccess.editableOrderOf(userScope, reason.orderId) : null
    if (!reason || !so) denied("HOLD_UNAVAILABLE", "The hold is not available")
    if (!salesHolds.includes(reason.holdTypeEnumId))
        denied("HOLD_TYPE_DENIED", enumText(reason.holdTypeEnumId) + " holds are released by their owner, not in Sales")
    if (!blank(p.orderRevision)) requireRevision(so.order, p.orderRevision)
    const releaseComment = text(p.releaseComment)
    if (!releaseComment) denied("COMMENT_REQUIRED", "Give the reason for the release")
    call("mantle.order.OrderServices.release#OrderHold", {orderHoldReasonId: reason.orderHoldReasonId, releaseComment})
    return outcomeOf(so.order.orderId)
}

// ===== cancel the remainder, clone =====
// What is left of a line cancelled (cancel#OrderItem) with its share of the tax and discounts. On an approved order nothing else is
// worked out again, which handle#OrderMajorChange then does not say, as for the whole order (cancel#Order).
function cancelLine(orderId, orderItemSeqId) {
    const shared = ec.context.sharedMap,
        flag = "OrderCancel" + orderId
    shared[flag] = true
    try {
        return call("mantle.order.OrderServices.cancel#OrderItem", {orderId, orderItemSeqId})
    } finally {
        delete shared[flag]
    }
}
// cancel#SalesOrderRemainder: each line's quantity not yet issued cancelled (cancel#OrderItem; the shipped and billed history kept),
// for an order the caller may change, at its revision, while it is open and none of its open lines waits for a proposed change
// (SalesOrderEdits.js remainderRefusal).
function cancelRemainder(p) {
    const {order: seen, orderDesk} = salesAccess.requireEditableOrder(salesAccess.scope(), text(p.orderId))
    const {orderId} = seen
    const order = lockOrder(orderId)
    const refused = edits().refusals.remainder(orderFacts.factsOf(orderId), orderDesk)
    if (refused) denied(refused.code, refused.message)
    if (!openStatuses.includes(order.statusId)) denied("ORDER_NOT_OPEN", "Order " + orderId + " is " + orderText(order.statusId))
    requireRevision(order, p.orderRevision)
    let cancelledCount = 0
    for (const item of linesOf(orderId)) {
        // quantity is what the line still asks for: a cancel takes what it cancels off it
        if (toDecimal(item.quantity ?? 0).compare(0) <= 0) continue
        const out = cancelLine(orderId, item.orderItemSeqId)
        if (out.quantityCancelled != null && toDecimal(out.quantityCancelled).compare(0) > 0) cancelledCount++
    }
    if (!cancelledCount) denied("NOTHING_TO_CANCEL", "Order " + orderId + " has no quantity left to cancel")
    approvedOrders().recordAuthor(one(ORDER, {orderId}), rows(PART, {orderId}))
    return Object.assign(outcomeOf(orderId), {cancelledCount})
}
// clone#SalesOrder: a copy of an order the caller may change as a new direct order draft (clone#Order without files, notes or payments;
// retaxed). It is the caller's in Sales; one the order desk makes stays with the order's own representative. The lines whose product
// is not sold any more are copied and named in a warning: the copy is not placed with them. With an operation key, a repeat of the
// same request by the same user answers the first copy.
function cloneOrder(p) {
    const userScope = salesAccess.scope()
    const so = salesAccess.requireEditableOrder(userScope, text(p.orderId))
    const operation = blank(p.operationKey)
        ? null
        : lib.operation(p, "SalesOrderCopy", so.part.vendorPartyId, {orderId: so.order.orderId})
    if (operation?.old) return lib.previous(operation)
    const cloned = call("mantle.order.OrderServices.clone#Order", {
        baseOrderId: so.order.orderId,
        statusId: "OrderOpen",
        orderPurposeEnumId: salesAccess.orderPurposes.direct,
        orderName: so.order.orderName ? L("Copy of") + " " + so.order.orderName : null,
        productItemsOnly: false,
        copyContent: false,
        copyNote: false,
        copyPayment: false,
        copyItemWorkEffort: false
    })
    const orderId = cloned.orderId
    // follow-up 5: a copy keeps the order's facility, else takes the seller's default
    approvals().applyDefaultFacility(orderId)
    const part = rows(PART, {orderId})[0]
    if (!so.orderDesk) {
        for (const row of rows(PART_PARTY, {orderId, roleTypeId: salesAccess.quoteRoles.owner}))
            call("delete#" + PART_PARTY, {
                orderId,
                orderPartSeqId: row.orderPartSeqId,
                partyId: row.partyId,
                roleTypeId: row.roleTypeId
            })
        if (userScope.partyId)
            call("create#" + PART_PARTY, {
                orderId,
                orderPartSeqId: part.orderPartSeqId,
                partyId: userScope.partyId,
                roleTypeId: salesAccess.quoteRoles.owner
            })
    }
    for (const {orderPartSeqId} of rows(PART, {orderId}))
        call("update#" + PART, {orderId, orderPartSeqId, otherPartyOrderId: null, otherPartyOrderDate: null})
    call("mantle.order.OrderServices.handle#OrderMajorChange", {orderId, orderPartSeqId: part.orderPartSeqId})
    const unsold = unsoldLines(orderId)
    if (unsold.length)
        ec.message.addMessage(
            ec.resource.expand("Order ${orderId} cannot be placed with what is not sold now. ${lines}", "", {
                orderId,
                lines: unsoldText(unsold)
            }),
            "warning"
        )
    const result = {orderId, orderRevision: revisionOf(one(ORDER, {orderId}))}
    if (operation) lib.complete(operation, ORDER, orderId, result)
    return result
}

// ===== apply#SalesOrderBatch =====
// One operation on the orders chosen ("orderId@revision", or an ID alone where the operation needs no revision), each on its own
// through its verb, in its own transaction; a refused one is named with its reason and the rest go on. approve goes through
// approve#SalesOrder with its own operation key, so its credit check runs (F12), and close through cancel#SalesOrderRemainder: both
// for who reads orders in Sales. hold places a Manual hold, a Change hold for who may only place that, and release releases what
// people placed by hand: both for the order desk too.
const batchVerbs = {
    approve: ({orderId, orderRevision, operationKey}) =>
        lib.probe("mantle.order.SalesOrderServices.approve#SalesOrder", {orderId, orderRevision, operationKey}),
    close: ({orderId, orderRevision}) =>
        lib.probe("mantle.order.SalesOrderServices.cancel#SalesOrderRemainder", {orderId, orderRevision}),
    hold: ({orderId, orderRevision, reason}) =>
        lib.probe("mantle.order.SalesOrderServices.hold#SalesOrder", {
            orderId,
            orderRevision,
            holdTypeEnumId: handHoldType(orderId),
            holdComment: reason
        }),
    release: ({orderId, reason}) => {
        if (!salesAccess.editableOrderOf(salesAccess.scope(), orderId))
            denied("RECORD_UNAVAILABLE", "Order " + orderId + " is not available")
        const holds = rows(HOLD, {orderId}).filter(byHand)
        if (!holds.length) denied("NO_HOLD", "Order " + orderId + " has no hold that a person placed")
        // those the caller may release, and with none of them the refusal of the first
        const own = holds.filter(holdRules().releaseAllowed)
        let out = null
        for (const {orderHoldReasonId} of own.length ? own : holds.slice(0, 1))
            out = lib.probe("mantle.order.SalesOrderServices.release#SalesOrderHold", {orderHoldReasonId, releaseComment: reason})
        return out
    }
}
// an open hold a person placed, not one that goes with a change or a revision of the order
const byHand = hold =>
    !hold.releasedDate && salesHolds.includes(hold.holdTypeEnumId) && blank(hold.recordId) && blank(hold.startedRevision)
// the hold the caller may place on the order: hold#Order checks it again
const holdRules = () => ec.resource.script("component://mr-mantle/service/mantle/order/PurchaseOrders.js")
const handHoldType = orderId =>
    salesHolds.find(type =>
        holdRules().holdAllowed(orderId, null, type, one("moqui.basic.Enumeration", {enumId: type})?.enumCode)
    ) || salesHolds[0]
// Whether the caller may hold orders of theirs, and release what a person held: the approval of a Manual hold in any of their sales
// scope, a Change hold's permissions, or the order desk's reach. Which order and which hold is checked for each.
function batchAllowed(userScope) {
    const byPermission = salesHolds.some(type => {
        const enumCode = one("moqui.basic.Enumeration", {enumId: type})?.enumCode
        return !!enumCode && ec.user.hasPermission(enumCode)
    })
    const change = ec.user.hasPermission("ORDER_CHANGE_APPLY") || ec.user.hasPermission("SALES_ORDER_CHANGE")
    const manual =
        !!userScope.capabilities.orderApprove || ec.user.hasPermission("ORDER_APPROVE") || !!salesAccess.deskScope(userScope)
    return {hold: byPermission || manual || change, release: byPermission || manual}
}
// An error's words for a person: its first line, without the code
const plainly = text =>
    String(text || "")
        .split("\n")[0]
        .replace(/^(Error: )*([A-Z][A-Z_]+: )?/, "")
function applyBatch(p) {
    const operation = text(p.operation)
    if (!Object.hasOwn(batchVerbs, operation)) denied("OPERATION_INVALID", "Choose approve, close, hold or release")
    const userScope = salesAccess.scope()
    const byReason = ["hold", "release"].includes(operation)
    if (!byReason || !salesAccess.deskScope(userScope)) salesAccess.requireCapability(userScope, "anyRead")
    if (byReason && !batchAllowed(userScope)[operation])
        denied(
            "PERMISSION_DENIED",
            operation === "hold" ? L("You may not hold orders") : L("You may not release the holds of orders")
        )
    const reason = text(p.reason)
    if (byReason && !reason) denied("COMMENT_REQUIRED", "Give the reason for the " + operation)
    if (blank(p.operationKey)) denied("OPERATION_KEY_REQUIRED", "A batch carries an operation key")
    const value = p.orderKeys
    const keys = Array.from(
        new Set(
            (value == null ? [] : typeof value === "string" ? value.split(",") : Array.from(value))
                .map(key => text(key))
                .filter(Boolean)
        )
    )
    if (!keys.length) denied("SELECTION_REQUIRED", "Choose the orders")
    const results = []
    for (const key of keys) {
        const [orderId, orderRevision = ""] = key.split("@")
        const operationKey = (String(p.operationKey) + "-" + orderId).slice(-40)
        try {
            const {outcome} = batchVerbs[operation]({orderId, orderRevision, operationKey, reason})
            results.push({orderId, ok: true, reasonCode: null, outcome, message: operation === "approve" ? L(outcome || "") : ""})
        } catch (error) {
            const message = String(error.message || error).replace(/^Error: /, "")
            const reasonCode = lib.reasonCode(message)
            const refused = {hold: "You may not hold this order", release: "You may not release this order's hold"}[operation]
            results.push({
                ...{orderId, ok: false, reasonCode},
                message: refused && reasonCode === "PERMISSION_DENIED" ? L(refused) : plainly(message)
            })
        }
    }
    return {results, successCount: results.filter(row => row.ok).length}
}

// ===== find#SalesOrders =====
// The scoped sales orders (design §6 OrderList) of a saved list, filtered by organization, customer, opportunity, owner (mine),
// store and text, paged in the query; each row with its customer (unnamed when the account is not the caller's to see), seller,
// state, total, holds and progress (shipped by line unit, billed by currency), and for the awaiting list its pre-approval warnings.
function internalPartyIds() {
    return Array.from(new Set(rows("mantle.party.PartyRole", {roleTypeId: "OrgInternal"}).map(row => row.partyId)))
}
function findOrders(p) {
    const userScope = salesAccess.scope()
    salesAccess.requireCapability(userScope, "anyRead")
    const organizationPartyId = text(p.organizationPartyId)
    if (organizationPartyId) salesAccess.requireOrganization(userScope, organizationPartyId)
    const list = text(p.list) || "recent"
    if (!Object.hasOwn(lists, list)) denied("LIST_INVALID", "Choose an order list")
    const factory = ec.entity.conditionFactory
    const conditions = []
    const add = (field, operator, value) => conditions.push(factory.makeCondition(field, operator, value))
    const or = (...parts) => conditions.push(factory.makeCondition(parts, "or"))
    let none = false
    if (organizationPartyId) add("vendorPartyId", "equals", organizationPartyId)
    else if (userScope.organizationPartyIds != null) {
        if (!userScope.organizationPartyIds.length) none = true
        else add("vendorPartyId", "in", Array.from(userScope.organizationPartyIds))
    }
    const internal = internalPartyIds()
    add("vendorPartyId", "in", internal)
    // the page's own rule (SalesAccess.js orderIn, isSalesOrder): every part sold by the order's organization, the first to a customer
    conditions.push(orderFinds.oneSeller(), orderFinds.firstPart())
    add("firstCustomerPartyId", "is-not-null", null)
    add("organizationPartyId", "in", organizationPartyId ? [organizationPartyId] : internal)
    // Sales' kind (SalesAccess.js isSalesOrder): no template or base, a quote once placed, an open order only when it is a direct draft
    or(
        factory.makeCondition("orderPurposeEnumId", "is-null", null),
        factory.makeCondition("orderPurposeEnumId", "not-in", salesAccess.orderExcludedPurposes)
    )
    or(
        factory.makeCondition("orderPurposeEnumId", "is-null", null),
        factory.makeCondition("orderPurposeEnumId", "not-equals", salesAccess.quotePurpose),
        factory.makeCondition("placedDate", "is-not-null", null)
    )
    or(
        factory.makeCondition("statusId", "not-equals", "OrderOpen"),
        factory.makeCondition("orderPurposeEnumId", "equals", salesAccess.orderPurposes.direct)
    )
    // the caller's and their teams' (null: the organization's every one); an approver also the orders awaiting approval or held
    let ids = salesAccess.assignedOrderIds(userScope)
    const narrow = found => {
        ids = ids == null ? found : ids.filter(id => found.includes(id))
    }
    const ownerPartyId = flag(p.mine) ? userScope.partyId : text(p.ownerPartyId)
    const withRole = (roleTypeId, partyId) =>
        Array.from(find(PART_PARTY, {roleTypeId, partyId}).selectField("orderId").list()).map(row => row.orderId)
    const approverReach = ids != null && salesAccess.orderApprover(userScope) && !ownerPartyId
    // P14: a change operator also the organization's placed, approved and held orders, read only (SalesAccess.js orderOf)
    const changeReach = ids != null && !!userScope.capabilities.orderChange && !ownerPartyId
    if (ownerPartyId) narrow(withRole(salesAccess.quoteRoles.owner, ownerPartyId))
    if (text(p.salesOpportunityId)) {
        const linked = rows(ORDER_LINK, {salesOpportunityId: text(p.salesOpportunityId)}).map(row => row.orderId)
        if (ids == null || !(approverReach || changeReach)) narrow(linked)
        else {
            ids = ids.filter(id => linked.includes(id))
            add("orderId", "in", linked.length ? linked : ["_NONE_"])
        }
    }
    if (ids != null) {
        if (approverReach || changeReach) {
            // P12 (the user's call of Nov 14): and the orders the approver decided, read only, once approved (SalesAccess.js orderOf)
            const decided = approverReach ? salesAccess.decidedOrderIds() : []
            const reach = [factory.makeCondition("orderId", "in", ids.length ? ids : ["_NONE_"])]
            if (approverReach)
                reach.push(
                    factory.makeCondition("statusId", "in", ["OrderPlaced", "OrderHold"]),
                    factory.makeCondition("orderId", "in", decided.length ? decided : ["_NONE_"])
                )
            if (changeReach) reach.push(factory.makeCondition("statusId", "in", salesAccess.changeStatuses))
            or(...reach)
        } else if (!ids.length) none = true
        else add("orderId", "in", ids)
    }
    if (text(p.customerPartyId)) add("customerPartyId", "equals", text(p.customerPartyId))
    if (text(p.productStoreId)) add("productStoreId", "equals", text(p.productStoreId))
    const term = text(p.text)
    if (term)
        conditions.push(
            factory.makeCondition(
                ["orderId", "orderName", "otherPartyOrderId"].map(field =>
                    factory.makeCondition(field, "contains", term).ignoreCase()
                ),
                "or"
            )
        )
    if (none) conditions.push(factory.makeCondition("orderId", "equals", "_NONE_"))
    const custom = customFinds.of(ORDER, p.customFind)
    const within = name =>
        orderFinds.search(
            lineLists[name] || "all",
            lists[name] ? conditions.concat(factory.makeCondition("statusId", "in", lists[name])) : conditions,
            custom
        )
    const search = within(list)
    // the order's own fields and its first part's, so an order is one row whatever its parts name
    const fields =
        "orderId,orderName,statusId,entryDate,placedDate,grandTotal,currencyUomId,orderRevision,productStoreId,orderPurposeEnumId," +
        "firstVendorPartyId,firstCustomerPartyId,firstOtherPartyOrderId"
    const orderBy = text(p.orderByField)
    const sort =
        orderBy && /^[-+^]?(orderName|entryDate|placedDate|grandTotal)$/.test(orderBy)
            ? [orderBy, "orderId"]
            : ["-entryDate", "orderId"]
    const paged = lib.page(search.query(fields, sort.join(",")), p, "orderList", search.count(), {
        noLimitCap: 1000
    })
    const orderIds = paged.rows.map(row => row.orderId)
    const pageRows = paged.rows.map(row =>
        Object.assign(row.getMap(), {
            vendorPartyId: row.firstVendorPartyId,
            customerPartyId: row.firstCustomerPartyId,
            otherPartyOrderId: row.firstOtherPartyOrderId
        })
    )
    const names = lib.partyNames(pageRows.flatMap(row => [row.vendorPartyId, row.customerPartyId]))
    const owners = {}
    if (orderIds.length)
        for (const row of find(PART_PARTY)
            .condition("orderId", "in", orderIds)
            .condition("roleTypeId", salesAccess.quoteRoles.owner)
            .list())
            owners[row.orderId] = row.partyId
    const ownerNames = lib.partyNames(Object.values(owners))
    const holds = {}
    const holdTypes = {}
    if (orderIds.length)
        for (const row of find(HOLD).condition("orderId", "in", orderIds).condition("releasedDate", "is-null", null).list()) {
            ;(holds[row.orderId] = holds[row.orderId] || []).push(enumText(row.holdTypeEnumId))
            ;(holdTypes[row.orderId] = holdTypes[row.orderId] || []).push(row.holdTypeEnumId)
        }
    const progress = progressOf(orderIds)
    // a held order held only for a change reads In revision (StatusLabels.js revisionHolds), from the holds read above
    const inRevision = new Set(Object.keys(holdTypes).filter(orderId => holdTypes[orderId].every(type => type === "OhtChange")))
    const orderList = pageRows.map(row => {
        const account = salesAccess.accountOf(userScope, row.customerPartyId)
        const out = {
            orderId: row.orderId,
            orderName: row.orderName || row.orderId,
            statusId: row.statusId,
            statusText: orderText(row.statusId, {inRevision: inRevision.has(row.orderId)}),
            orderRevision: revisionOf(row),
            customerPartyId: account ? row.customerPartyId : null,
            customerName: account ? names[row.customerPartyId] || row.customerPartyId : "",
            organizationName: names[row.vendorPartyId] || row.vendorPartyId,
            otherPartyOrderId: row.otherPartyOrderId || "",
            kindText: kindText(row),
            grandTotal: row.grandTotal,
            currencyUomId: row.currencyUomId,
            totalText: moneyText(row.grandTotal ?? 0, row.currencyUomId),
            placedText: dayText(row.placedDate),
            entryText: dayText(row.entryDate),
            ownerName: owners[row.orderId] ? ownerNames[owners[row.orderId]] || owners[row.orderId] : "",
            holdsText: Array.from(new Set(holds[row.orderId] || [])).join(", "),
            shippedText: progress[row.orderId]?.shippedText || "",
            billedText: progress[row.orderId]?.billedText || "",
            warningsText: ""
        }
        if (list === "awaiting") out.warningsText = warningsOf(row.orderId).join("; ")
        return out
    })
    const result = Object.assign({}, paged)
    delete result.rows
    result.orderList = custom ? custom.onto(orderList) : orderList
    result.more = search.more
    const {hold: canHold, release: canRelease} = batchAllowed(userScope)
    Object.assign(result, {canHold, canRelease})
    // how many each saved list has of what is asked for
    result.counts = flag(p.withCounts)
        ? Object.fromEntries(Object.keys(lists).map(name => [name, name === list ? paged.orderListCount : within(name).count()]))
        : null
    return result
}
// The kind of an order for its row: direct, an accepted quote, a store's, or another app's.
function kindText(row) {
    if (row.orderPurposeEnumId === salesAccess.orderPurposes.direct) return L("Direct")
    if (row.orderPurposeEnumId === salesAccess.quotePurpose) return L("From quote")
    if (row.productStoreId) return L("Store")
    return L("Other")
}
// Shipped quantities per line unit and billed amounts per currency, never summed across units (design §6).
function progressOf(orderIds) {
    const found = {}
    if (!orderIds.length) return found
    const items = Array.from(find(ITEM).condition("orderId", "in", orderIds).condition("itemTypeEnumId", "ItemProduct").list())
    const shipped = {}
    const sources = Array.from(find(SOURCE).condition("orderId", "in", orderIds).list())
    // packed is not shipped yet
    const shipmentIds = Array.from(new Set(sources.map(row => row.shipmentId)))
    const gone = new Set(
        shipmentIds.length
            ? Array.from(
                  find("mantle.shipment.Shipment")
                      .condition("shipmentId", "in", shipmentIds)
                      .condition("statusId", "in", orderFacts.shippedStatuses)
                      .list()
              ).map(row => row.shipmentId)
            : []
    )
    for (const row of sources.filter(row => gone.has(row.shipmentId))) {
        const key = row.orderId + "/" + row.orderItemSeqId
        shipped[key] = toDecimal(shipped[key] ?? 0).add(toDecimal(row.quantity ?? 0))
    }
    const billed = {}
    for (const row of Array.from(find(BILLING).condition("orderId", "in", orderIds).list()))
        billed[row.orderId] = toDecimal(billed[row.orderId] ?? 0).add(
            toDecimal(row.amount ?? 0).multiply(toDecimal(row.quantity ?? 1))
        )
    const orders = Object.fromEntries(
        Array.from(find(ORDER).condition("orderId", "in", orderIds).list()).map(row => [row.orderId, row])
    )
    for (const orderId of orderIds) {
        const units = {}
        for (const item of items.filter(row => row.orderId === orderId)) {
            const unit = item.quantityUomId || "OTH_ea"
            const entry = (units[unit] = units[unit] || {ordered: toDecimal(0), shipped: toDecimal(0)})
            entry.ordered = entry.ordered.add(item.quantity ?? 0)
            // shipped in the product's stock unit
            entry.shipped = entry.shipped.add(lineUnits.of(item).line(shipped[orderId + "/" + item.orderItemSeqId]))
        }
        const order = orders[orderId]
        found[orderId] = {
            shippedText: Object.entries(units)
                .map(
                    ([unit, entry]) =>
                        quantityText(entry.shipped) + " / " + quantityText(entry.ordered) + (unit === "OTH_ea" ? "" : " " + unit)
                )
                .join(", "),
            billedText: billed[orderId]
                ? moneyText(billed[orderId], order?.currencyUomId) +
                  " / " +
                  moneyText(order?.grandTotal ?? 0, order?.currencyUomId)
                : ""
        }
    }
    return found
}
// The pre-approval warnings of an order (check#OrderPreApprove: credit, purchase, store and Sales), shown to the person approving;
// none when the check fails.
function warningsOf(orderId) {
    ec.message.pushErrors()
    try {
        const out = ec.service
            .sync()
            .name("mantle.order.OrderInfoServices.check#OrderPreApprove")
            .parameters({orderId})
            .disableAuthz()
            .call()
        if (ec.message.hasError()) throw new Error(ec.message.getErrorsString())
        return Array.from(out?.approveWarnings || []).map(String)
    } catch (error) {
        ec.logger.error("Pre-approval warnings of order " + orderId + " were not read: " + String(error.message).split("\n")[0])
        return []
    } finally {
        ec.message.clearErrors()
        ec.message.popErrors()
    }
}

// ===== get#SalesOrder =====
// OrderDetail's sales-order context (design §6): an order the caller sees (else orderFound false), its facts with names, its lines
// with shipped and billed quantities, holds, the approval (the setting, the order rules and their states, the warnings), shipments
// and, for a holder of RECEIVABLE_VIEW or ACCOUNTING_VIEW, invoices and payments; what the caller may do now. No cost or margin.
function getOrder(p) {
    const userScope = salesAccess.scope()
    const so = salesAccess.orderOf(userScope, text(p.orderId))
    if (!so) return {orderFound: false}
    const order = so.order
    const orderId = order.orderId
    const part = so.part
    const roleParty = roleTypeId => rows(PART_PARTY, {orderId, roleTypeId})[0]?.partyId || null
    const ownerPartyId = roleParty(salesAccess.quoteRoles.owner)
    const teamPartyId = roleParty(salesAccess.quoteRoles.team)
    const contactPartyId = roleParty(salesAccess.quoteRoles.contact)
    const account = salesAccess.accountOf(userScope, so.customerPartyId)
    const store = order.productStoreId ? one("mantle.product.store.ProductStore", {productStoreId: order.productStoreId}) : null
    const facts = orderFacts.factsOf(orderId)
    const shippedBy = {}
    const shipmentIds = []
    // only goods that have left are shipped, not those packed
    const left = facts.shipments.filter(row => orderFacts.shippedStatuses.includes(row.statusId)).map(row => row.shipmentId)
    for (const row of facts.sources) {
        if (left.includes(row.shipmentId))
            shippedBy[row.orderItemSeqId] = toDecimal(shippedBy[row.orderItemSeqId] ?? 0).add(toDecimal(row.quantity ?? 0))
        if (!shipmentIds.includes(row.shipmentId)) shipmentIds.push(row.shipmentId)
    }
    const billedBy = {}
    const {invoiceIds} = facts
    for (const row of facts.billings) {
        billedBy[row.orderItemSeqId] = toDecimal(billedBy[row.orderItemSeqId] ?? 0).add(toDecimal(row.quantity ?? 0))
    }
    // tax as the order totals it (get#OrderTotals, each line rounded to the currency; Big-Reviews1 3.6)
    const taxTotal = orderFacts.totalsOf(facts.items, order.currencyUomId).tax
    const lines = facts.items
        .filter(item => lineTypes.includes(item.itemTypeEnumId) && !item.parentItemSeqId)
        .map(item => {
            const quantity = toDecimal(item.quantity ?? 0)
            const product = item.productId ? one("mantle.product.Product", {productId: item.productId}) : null
            return {
                orderItemSeqId: item.orderItemSeqId,
                itemTypeEnumId: item.itemTypeEnumId,
                productId: item.productId || null,
                productName: product?.productName || "",
                description: item.itemDescription || product?.productName || enumText(item.itemTypeEnumId),
                quantityText: quantityText(quantity),
                cancelledText: item.quantityCancelled ? quantityText(item.quantityCancelled) : "",
                unitText: moneyText(item.unitAmount ?? 0, order.currencyUomId),
                totalText: moneyText(toDecimal(item.unitAmount ?? 0).multiply(quantity), order.currencyUomId),
                shippedText: shippedBy[item.orderItemSeqId]
                    ? quantityText(facts.lines.get(String(item.orderItemSeqId)).inLineUnit(shippedBy[item.orderItemSeqId]))
                    : "",
                billedText: billedBy[item.orderItemSeqId] ? quantityText(billedBy[item.orderItemSeqId]) : "",
                priceSourceText: item.priceSource === "manual" ? L("Entered") : item.priceSource === "free" ? L("Free") : ""
            }
        })
    const holds = orderFacts.openHolds(facts).map(row => {
        const holdType = one("moqui.basic.Enumeration", {enumId: row.holdTypeEnumId})
        return {
            orderHoldReasonId: row.orderHoldReasonId,
            holdTypeEnumId: row.holdTypeEnumId,
            typeText: holdType?.description || row.holdTypeEnumId,
            comment: row.holdComment || "",
            placedText: lib.dateText(row.placedDate),
            canRelease:
                salesHolds.includes(row.holdTypeEnumId) &&
                ((!!holdType?.enumCode && ec.user.hasPermission(holdType.enumCode)) ||
                    (row.holdTypeEnumId === "OhtManual" && !!userScope.capabilities.orderApprove))
        }
    })
    const waiting = ["OrderPlaced", "OrderHold"].includes(order.statusId)
    const approval = waiting ? approvals().orderApprovalOf(userScope, order, part) : null
    const warnings = waiting ? warningsOf(orderId) : []
    const gated = gatedParts(so.parts).length > 0
    const canApprove =
        order.statusId === "OrderPlaced" &&
        (gated
            ? !!userScope.capabilities.orderApprove
            : !!userScope.capabilities.orderApprove || ec.user.hasPermission("ORDER_APPROVE")) &&
        Array.from(approval?.requirements || []).every(row => row.state === "approved" || row.canDecide)
    const shipments = shipmentIds.map(shipmentId => {
        const shipment = one("mantle.shipment.Shipment", {shipmentId})
        return {
            shipmentId,
            statusText: statusText(shipment?.statusId),
            shippedText: lib.dateText(shipment?.shipAfterDate || shipment?.estimatedShipDate || shipment?.lastUpdatedStamp)
        }
    })
    const money = lib.access.has("RECEIVABLE_VIEW") || lib.access.has("ACCOUNTING_VIEW")
    const invoices = money
        ? invoiceIds.map(invoiceId => {
              const invoice = one("mantle.account.invoice.Invoice", {invoiceId})
              return {
                  invoiceId,
                  statusText: statusText(invoice?.statusId),
                  dateText: dayText(invoice?.invoiceDate),
                  totalText: moneyText(invoice?.invoiceTotal ?? 0, invoice?.currencyUomId || order.currencyUomId)
              }
          })
        : []
    const payments = money
        ? facts.payments.map(payment => ({
              paymentId: payment.paymentId,
              statusText: statusText(payment.statusId),
              amountText: moneyText(payment.amount ?? 0, payment.amountUomId || order.currencyUomId)
          }))
        : []
    const accepted = rows(RESPONSE, {orderId}).find(row => row.responseTypeEnumId === "SqrAccept") || null
    const editable = so.canEdit
    const canChangeHold = ec.user.hasPermission("ORDER_CHANGE_HOLD_RELEASE") || ec.user.hasPermission("SALES_ORDER_CHANGE")
    const holdTypes = ["OrderPlaced", "OrderProcessing", "OrderApproved", "OrderHold"].includes(order.statusId)
        ? [
              ec.user.hasPermission("ORDER_APPROVE") || userScope.capabilities.orderApprove
                  ? {value: "OhtManual", label: L("Manual")}
                  : null,
              canChangeHold ? {value: "OhtChange", label: L("Change")} : null
          ].filter(Boolean)
        : []
    const link = rows(ORDER_LINK, {orderId})[0]
    const opportunity = link ? salesAccess.opportunityOf(userScope, link.salesOpportunityId) : null
    return {
        orderFound: true,
        order: {
            orderId,
            orderName: order.orderName || "",
            orderRevision: revisionOf(order),
            statusId: order.statusId,
            statusText: orderText(order.statusId, {orderId}),
            kindText: kindText(order),
            direct: order.orderPurposeEnumId === salesAccess.orderPurposes.direct,
            fromQuote: order.orderPurposeEnumId === salesAccess.quotePurpose,
            organizationPartyId: so.organizationPartyId,
            organizationName: partyName(so.organizationPartyId),
            customerPartyId: account ? so.customerPartyId : null,
            customerName: partyName(so.customerPartyId),
            contactName: partyName(contactPartyId),
            ownerName: partyName(ownerPartyId),
            teamName: partyName(teamPartyId),
            storeName: store?.storeName || "",
            storeless: !order.productStoreId,
            currencyUomId: order.currencyUomId,
            otherPartyOrderId: part.otherPartyOrderId || "",
            entryText: lib.dateText(order.entryDate),
            placedText: lib.dateText(order.placedDate),
            approvedText: lib.dateText(order.approvedDate),
            requiredText: dayText(part.shipBeforeDate),
            // follow-up 5: the facility the part ships from
            facilityId: part.facilityId || null,
            facilityName: part.facilityId ? approvals().facilityName(part.facilityId) : "",
            // Big-Reviews1 E:C1-9: the ship-to and its last check
            shipTo: shipToOf(part),
            salesOpportunityId: opportunity ? link.salesOpportunityId : null,
            opportunityName: opportunity ? opportunity.opportunity.opportunityName : "",
            acceptedText: accepted
                ? [
                      L("Accepted"),
                      lib.dateText(accepted.respondedDate),
                      accepted.otherPartyOrderId ? "PO " + accepted.otherPartyOrderId : ""
                  ]
                      .filter(Boolean)
                      .join(" · ")
                : "",
            totalText: moneyText(order.grandTotal ?? 0, order.currencyUomId),
            taxText: moneyText(taxTotal, order.currencyUomId),
            approverOnly: so.approverOnly
        },
        lines,
        holds,
        approval,
        warnings,
        shipments,
        invoices,
        payments,
        showMoney: money,
        history: quotes().history(orderId, "salesOrder"),
        can: {
            editDraft: editable && isDirectDraft(so),
            place: editable && isDirectDraft(so) && lines.some(line => line.itemTypeEnumId === "ItemProduct"),
            approve: canApprove,
            hold: holdTypes.length > 0,
            holdTypes,
            cancelRemainder:
                editable &&
                openStatuses.includes(order.statusId) &&
                !edits().refusals.remainder(facts, false) &&
                lines.some(line => line.productId && facts.lines.get(String(line.orderItemSeqId)).open > 0),
            // Big-Reviews1 E:C1-9: the ship-to checked by the order's carrier gateway (check#SalesOrderAddress), and its
            // correction confirmed (confirm#SalesOrderAddress)
            checkAddress: addressCheckable(so),
            confirmAddress: addressEditable(so) && !!correctionOf(part) && !edits().refusals.part(facts, part),
            clone: editable,
            // follow-up 5: until it is approved, while nothing is reserved or shipped (update#SalesOrderFacility)
            changeFacility: editable && salesOwned(order) && !edits().refusals.facility(facts, part)
        }
    }
}

// ===== send#OrderConfirmation (X1) =====
// Whether an order is a storeless sales order of Sales' kinds (a direct order, an accepted quote), placed or later.
function confirmable(order, part) {
    if (!order || !part || order.productStoreId || !order.placedDate) return false
    if (![salesAccess.orderPurposes.direct, salesAccess.quotePurpose].includes(order.orderPurposeEnumId)) return false
    return isSalesPart(part)
}
// The recipient of a confirmation: the order's contact, else its customer.
function recipientOf(orderId, part) {
    return rows(PART_PARTY, {orderId, roleTypeId: salesAccess.quoteRoles.contact})[0]?.partyId || part.customerPartyId
}
// send#OrderConfirmation (OrderPlacedSalesConfirmation, after the placement or approval commits): queue the confirmation and try it
// now, when the recipient was told nothing yet or the order's lines, prices, delivery or total are not what they were last told; the
// build stores and attaches the order as it is. A hold's release, which places or approves the order again, sends none twice. A
// store order, a purchase order and another app's order send nothing. Never fails its caller: a failure is logged with the order.
function sendConfirmation(p) {
    try {
        const order = blank(p.orderId) ? null : one(ORDER, {orderId: String(p.orderId)})
        const part = order ? rows(PART, {orderId: order.orderId})[0] : null
        if (!confirmable(order, part)) return {queued: false}
        const recipientPartyId = recipientOf(order.orderId, part)
        const notice = notices().confirmation(order.orderId, recipientPartyId, confirmationSource)
        if (!notice.due) return {queued: false}
        const templateKey = approvals().policyOf(part.vendorPartyId)?.confirmationEmailTemplateId || confirmationTemplate
        // The placement rule supplies only the order ID. The order fixes the party, template and delivery key.
        const delivery = {
            eventKey: "SalesOrderConfirmation:" + order.orderId + "@" + notice.number,
            recordEntityName: ORDER,
            recordId: order.orderId,
            contentDigest: notice.contentDigest,
            sourceEnumId: confirmationSource,
            recipientPartyId,
            templateKey,
            // the seller (Marketing P3): the delivery meets its suppressions (a hard bounce) beside every organization's
            organizationPartyId: part.vendorPartyId,
            transactional: true,
            sendNow: true
        }
        const out = ec.service.sync().name("mantle.party.MessageServices.queue#Delivery")
            .parameters(delivery).disableAuthz().throwOnError(true).call()
        return {queued: !!out.created, deliveryId: out.deliveryId, statusId: out.statusId}
    } catch (error) {
        ec.logger.error("Order " + p.orderId + "'s confirmation was not sent: " + String(error.message).split("\n")[0])
        ec.message.clearErrors()
        return {queued: false}
    }
}
// A party's current email, its primary one first (get#PrimaryEmailAddress; Big-Reviews1 3.7).
function emailOf(partyId) {
    const email = ec.service.sync().name("mantle.party.ContactServices.get#PrimaryEmailAddress")
        .parameters({partyId, anyPurpose: true}).disableAuthz().throwOnError(true).call()
    return text(email.emailAddress)
}
// Sales P17 (impl-sales §4, F42, F48; design-sales §10 CustomerOrder): the recipient's bearer link to the order's PASS Sales page,
// the SalesOrder kind's OrderView capability (as Shop's checkout issues its own; a storeless order's opens the organization's Sales
// mount, ExternalAccess.js recordPage), made for each attempt as a quote's is (the ledger keeps no token) and lasting as Shop's
// order link does; null with no published Sales site, and the mail then carries none.
const orderLinkDays = 366
function orderLink(order, part) {
    const apps = ec.resource.script("component://mr-mantle/service/mantle/public/PublicApps.js")
    if (!apps.sitesFor("sales", part.vendorPartyId).length) return null
    try {
        return (
            ec.resource.script("component://mr-mantle/service/mantle/party/ExternalAccess.js").create({
                recordType: "SalesOrder",
                recordId: order.orderId,
                scopes: "OrderView",
                validDays: orderLinkDays,
                issuerKind: "organization"
            }).url || null
        )
    } catch (error) {
        ec.message.clearErrors()
        ec.logger.error("No PASS link for order " + order.orderId + ": " + String(error.message).split("\n")[0])
        return null
    }
}
// build#OrderConfirmationMessage (each attempt): the stored confirmation of the order as it is (store#PlacedOrderConfirmation's
// document, made again only when the order changed), from the selling organization's own email (never a person's; none fails the
// delivery, sent again once it has one), to the recipient's current email; suppressed once the order is cancelled or no longer
// confirmable, or a later confirmation follows it.
function buildConfirmation(p) {
    const orderId = String(p.eventKey || "")
        .replace(/^SalesOrderConfirmation:/, "")
        .replace(/@\d+$/, "")
    const order = one(ORDER, {orderId})
    const part = order ? rows(PART, {orderId})[0] : null
    if (!confirmable(order, part)) return {suppress: "The order is not a storeless sales order"}
    if (order.statusId === "OrderCancelled") return {suppress: "The order is cancelled"}
    const delivery = one("mantle.party.MessageDelivery", {messageDeliveryId: p.deliveryId})
    const told = notices().toldBeside(delivery)
    if (told.after) return {suppress: "A later confirmation of the order follows"}
    const fromAddress = emailOf(part.vendorPartyId)
    if (!fromAddress) throw new Error(partyName(part.vendorPartyId) + " has no email address to send the confirmation from")
    const stored = confirmations().storeAsSystem(orderId)
    const location = String(stored.contentLocation)
    const stream = ec.resource.getLocationStream(location)
    if (!stream) throw new Error("The confirmation of order " + orderId + " is not there")
    let contentBytes
    try {
        contentBytes = stream.readAllBytes()
    } finally {
        stream.close()
    }
    const toAddress = emailOf(String(p.recipientPartyId || ""))
    const subject = L("Order confirmation") + " " + orderId + " · " + partyName(part.vendorPartyId)
    const body = ec.resource.template(confirmationEmailLocation, {
        orderId,
        customerName: partyName(part.customerPartyId),
        sellerName: partyName(part.vendorPartyId),
        placedText: lib.dateText(order.placedDate),
        reference: part.otherPartyOrderId || "",
        totalText: moneyText(order.grandTotal ?? 0, order.currencyUomId),
        changed: told.before,
        // P17: this recipient's own link to the order's page
        orderUrl: orderLink(order, part) || ""
    })
    return Object.assign(toAddress ? {toAddress} : {}, {
        bodyParameters: {subject, fromAddress, fromName: partyName(part.vendorPartyId)},
        body,
        contentDigest: stored.contentDigest,
        attachments: [{fileName: location.substring(location.lastIndexOf("/") + 1), contentType: "application/pdf", contentBytes}]
    })
}

// ===== get#SalesWorkSummary =====
// Insights' attention counts and Home's (impl-sales P11; owner contract with Insights): each the count of the scoped list it opens.
function workSummary(p) {
    const userScope = salesAccess.scope()
    salesAccess.requireCapability(userScope, "anyRead")
    const organization = text(p.organizationPartyId) ? {organizationPartyId: text(p.organizationPartyId)} : {}
    const count = (work, field) => {
        ec.message.pushErrors()
        try {
            const out = work()
            if (ec.message.hasError()) throw new Error(ec.message.getErrorsString())
            return Number(out[field] || 0)
        } catch (error) {
            ec.logger.error("Sales work count " + field + " is unavailable: " + String(error.message).split("\n")[0])
            return null
        } finally {
            ec.message.clearErrors()
            ec.message.popErrors()
        }
    }
    const quoteCount = filters =>
        count(() => quotes().execute("findQuotes", Object.assign({pageSize: 1}, organization, filters)), "quoteListCount")
    const orderCount = list => count(() => findOrders(Object.assign({pageSize: 1, list}, organization)), "orderListCount")
    return {
        counts: {
            quotesToSend: quoteCount({state: "proposed", issue: "unsent"}),
            quotesExpiring: quoteCount({state: "open", validity: "expiring"}),
            ordersAwaitingApproval: orderCount("awaiting"),
            ordersBlocked: orderCount("blocked")
        }
    }
}

const operations = {
    createOrder,
    placeOrder,
    updateFacility,
    checkAddress,
    approveOrder,
    holdOrder,
    releaseHold,
    cancelRemainder,
    cloneOrder,
    applyBatch,
    findOrders,
    getOrder,
    sendConfirmation,
    buildConfirmation,
    workSummary
}
;({
    // for approve#Order, autoApprove#Order and the callers that approve as built, never a service's parameters
    isSalesPart,
    gatedParts,
    approvalWaits,
    gateRefusal,
    systemApproval,
    // P11: respond#Quote's net-terms option (SalesQuoteIssues.js)
    approveAccepted,
    // the edits of an order (SalesOrderEdits.js) and the order record (OrderRecords.js)
    openStatuses,
    salesHolds,
    requireRevision,
    revisionOf,
    isDirectDraft,
    unsoldLines,
    requirePersonSellable,
    orderText,
    kindText,
    addressCheckable,
    cancelLine,
    addressEditable,
    addressTarget,
    salesOwned,
    warningsOf,
    confirmable,
    recipientOf,
    execute: (op, parameters) => {
        if (!operations[op]) throw new Error("Unknown sales order operation " + op)
        return lib.refuseConflict(() => operations[op](parameters || {}))
    }
})
