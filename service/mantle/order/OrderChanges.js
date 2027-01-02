// Order changes (CS-ORDER-CHANGE, CX-ORDER-CHANGE; design-customer-service §4 OrderChanges and OrderChangeDetail, D9, D7;
// impl-customer-service §4, P10; OrderChangeServices.xml, OrderChangeRecords.js, entity/order/OrderChangeEntities.xml). A proposal is the RqtOrderChange Request
// of a sales order: its organization the order's seller, its customer a Customer RequestParty,
// its lines RequestItems linked to the order's lines by RequestItemOrder. Its revision is the time of the last change to its
// audit-logged key fields (the kind, the consent, the order revision it binds, the commercial fields, and each line's action,
// product, quantity, unit, ship date, proposed price and status), so a decision made before a change no longer counts. Its
// approval is the one approval model's (mantle.approval, kind OakOrderChange on the Request: asked when it is saved, decided
// here, held at apply; plans/archive/Data-Model-Review.md M5), with what a decision saw in OrderChangeApprovalFact, and who filed or
// re-saved it are its ApprovalContributor rows. Cancel and substitute are applied here under ORDER_CHANGE_APPROVE and ORDER_CHANGE_APPLY;
// the commercial kinds are filed and decided under SALES_APPROVE and applied by the order's owner under SALES_ORDER_CHANGE
// (impl-sales P14: SalesOrderChanges.js, called here for those kinds, with Sales' filers and readers beside these). Apply
// runs every check again under the order's lock, holds the order with the Change reason (hold#Order) and releases it
// (release#OrderHold), and either commits whole or leaves the order as it was. Quantities are in the order line's unit, which
// these orders share with the product's stock unit (a line in another unit is refused, UNIT_UNSUPPORTED).
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const facilityScope = ec.resource.script("component://mr-mantle/service/mantle/facility/FacilityScope.js")
const cases = () => ec.resource.script("component://mr-mantle/service/mantle/request/SupportCases.js")
const confirmations = () => ec.resource.script("component://mr-mantle/service/mantle/order/OrderConfirmations.js")
const orderRecords = () => ec.resource.script("component://mr-mantle/service/mantle/order/OrderRecords.js")
// impl-sales P14: the order owner's part of the commercial kinds
const sales = () => ec.resource.script("component://mr-mantle/service/mantle/order/SalesOrderChanges.js")
const engine = () => ec.resource.script("component://mr-mantle/service/mantle/approval/Approvals.js")
const orderRules = () => ec.resource.script("component://mr-mantle/service/mantle/order/SalesApprovals.js")
const records = () => ec.resource.script("component://mr-mantle/service/mantle/order/OrderChangeRecords.js")
const {find, one, rows, call, denied, access, ms} = lib
const {taxTypes} = ec.resource.script("component://mr-mantle/service/mantle/order/OrderItemKinds.js")

const REQUEST = "mantle.request.Request",
    ITEM = "mantle.request.RequestItem",
    ITEM_ORDER = "mantle.request.RequestItemOrder",
    REQUEST_PARTY = "mantle.request.RequestParty",
    APPROVAL = "mantle.approval.Approval",
    DECISION = "mantle.approval.ApprovalDecision",
    FACT = "mantle.request.support.OrderChangeApprovalFact",
    ORDER = "mantle.order.OrderHeader",
    PART = "mantle.order.OrderPart",
    ORDER_ITEM = "mantle.order.OrderItem",
    CONTENT = "mantle.order.OrderContent",
    EXCEPTION = "mantle.shipment.ShipmentPickException",
    SOURCE = "mantle.shipment.ShipmentItemSource",
    SHIPMENT = "mantle.shipment.Shipment",
    CHANGE = "mantle.order.OrderChangeRequest",
    CHANGE_ITEM = "mantle.order.OrderChangeRequestItem",
    CHANGE_VIEW = "mantle.order.RequestAndOrderChange"
const changeType = "RqtOrderChange"
const kindId = "OakOrderChange"
const topic = "OrderChangeApproval"
const appliedContentType = "OctOrderChangeApplied"
const appliedKinds = ["OckCancel", "OckSubstitute"]
// the line actions each kind takes; the kinds with none change the order's part (address, method, carrier)
const kindActions = {
    OckCancel: ["OclCancel"],
    OckSubstitute: ["OclSubstitute"],
    OckPrice: ["OclPrice"],
    OckQuantity: ["OclQuantity"],
    OckShipDate: ["OclShipDate"],
    OckAddress: [],
    OckShipMethod: [],
    OckCarrier: [],
    OckCharge: ["OclCharge"]
}
const requestRevisionFields = [
    "orderChangeKindEnumId",
    "expectedOrderRevision",
    "customerConsentRef",
    "cancellationReason",
    "addressContactMechId",
    "shipmentMethodEnumId",
    "carrierPartyId",
    // impl-sales P14: the part an address, ship method or carrier change applies to
    "orderPartSeqId",
    // the total its approvers decide, once the change was tried
    "foundTotal"
]
const itemRevisionFields = [
    "statusId",
    "productId",
    "quantity",
    "quantityUomId",
    "requiredByDate"
]
const changeItemRevisionFields = ["changeActionEnumId", "proposedUnitAmount", "itemTypeEnumId"]
const readPermissions = [
    "ORDER_CHANGE_REQUEST",
    "ORDER_CHANGE_APPROVE",
    "ORDER_CHANGE_APPLY",
    "SALES_APPROVE",
    "SALES_ORDER_CHANGE"
]
// impl-sales P14: a Sales manager or reader of the organization's orders (SALES_TEAM_VIEW) lists the organization's commercial
// proposals (Sales' Changes); a cancel or substitute only of an order they see (OrderDetail's Changes; P14 review)
const ownerListPermission = "SALES_TEAM_VIEW"
const amountPermissions = ["PRICE_VIEW", "ACCOUNTING_VIEW", "RECEIVABLE_VIEW", "ORDER_APPROVE"]
const financePermissions = ["ACCOUNTING_VIEW", "RECEIVABLE_VIEW"]
const changeableOrderStatuses = ["OrderOpen", "OrderPlaced", "OrderProcessing", "OrderApproved", "OrderHold"]
const shippedStatuses = ["ShipShipped", "ShipDelivered"]
// Whether an order takes a change of the kind. Packing completes an order, and until the package ships it is opened again for a line
// cancelled or substituted (the lines' own checks say what of them): a completed order takes no other change.
const isChangeable = ({order}, kind) =>
    changeableOrderStatuses.includes(order.statusId) || (order.statusId === "OrderCompleted" && appliedKinds.includes(kind))
const substituteTypes = ["PatEquivalent", "PatReplacement"]
const defaultApprovalDays = 7

const {
    blank,
    textOrNull: text,
    yes: truthy,
    statusText,
    enumText
} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const number = value => (value == null || value === "" ? 0 : Number(String(value)))
const quantityText = value => ec.l10n.format(toDecimal(value ?? 0), "#,##0.###")
const has = permission => access.has(permission)
const hasAny = permissions => permissions.some(has)
const partyName = partyId => (partyId ? lib.partyNames([partyId])[partyId] || partyId : "")
const isInternal = partyId => !!partyId && !!one("mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"})
const productText = productId => {
    const product = productId ? one("mantle.product.Product", {productId}) : null
    return product ? [product.pseudoId || product.productId, product.productName].filter(Boolean).join(" · ") : productId || ""
}
const money = (value, currencyUomId) =>
    value == null ? "" : currencyUomId ? ec.l10n.formatCurrency(lib.money(value, currencyUomId), currencyUomId) : String(value)
const revisionText = revision => (revision ? lib.dateText(revision) : "")
// impl-sales P14: and a Sales reader who sees the order (Sales shows its own orders' prices), or its approver or change operator
const amountRead = ch =>
    hasAny(amountPermissions) ||
    (!!ch && !ch.applied && hasAny(["SALES_APPROVE", "SALES_ORDER_APPROVE", "SALES_ORDER_CHANGE"])) ||
    (!!ch && sales().seesOrder(ch.so.orderId))

// ===== the order =====
const orderLocks = () => ec.resource.script("component://mr-mantle/service/mantle/order/OrderLocks.js")
// A sales order: every part sold by an internal organization to an outside party. Scoped, one of the user's organizations
// sells it; a missing order, a purchase order and another organization's are refused alike (RECORD_UNAVAILABLE).
const orderUnavailable = orderId => denied("RECORD_UNAVAILABLE", "Order " + (orderId || "") + " is not available")
function orderOf(orderId, options = {}) {
    const unavailable = () => orderUnavailable(orderId)
    if (blank(orderId)) unavailable()
    const order = options.lock ? orderLocks().order(orderId) : one(ORDER, {orderId})
    const parts = order ? rows(PART, {orderId}) : []
    if (!parts.length || !parts.every(part => isInternal(part.vendorPartyId) && !isInternal(part.customerPartyId))) unavailable()
    if (options.scoped !== false) {
        const userScope = facilityScope.scope()
        if (!parts.every(part => facilityScope.owns(userScope, part.vendorPartyId))) unavailable()
    }
    return {
        order,
        parts,
        orderId: String(orderId),
        organizationPartyId: parts[0].vendorPartyId,
        customerPartyIds: Array.from(new Set(parts.map(part => part.customerPartyId).filter(Boolean))),
        currencyUomId: order.currencyUomId || null,
        revision: number(order.orderRevision || 1)
    }
}
// Customer Service P15: the Support app's claim (CustomerOrders.js asCustomer) that the signed-in account acts for a customer of
// the organization (an invited contact, or the customer's own account), checked there by ExternalAccess, never a request's input.
const SUPPORT_CLAIM = "SupportCustomerClaim"
const supportClaim = () => ec.context.sharedMap[SUPPORT_CLAIM] || null
// Whether the user is on the customer's side of the order: its customer, or a current contact or employee of it, or the
// Support app's claim for its customer.
function customerSide(so) {
    const claim = supportClaim()
    if (claim && claim.organizationPartyId === so.organizationPartyId && so.customerPartyIds.includes(claim.customerPartyId))
        return true
    const partyId = ec.user.userAccount?.partyId || null
    if (!partyId) return false
    const sides = cases().customerSidesOf(partyId)
    return so.customerPartyIds.some(customerPartyId => sides.includes(customerPartyId))
}

// ===== the proposal =====
// A proposal of an order of the user's organizations (or, unscoped, the customer's own): the request, its order, the kind
// and whether the user filed it. A missing request, another type and another organization's are refused alike.
function changeOf(requestId, options = {}) {
    const unavailable = () => denied("RECORD_UNAVAILABLE", "Order change " + (requestId || "") + " is not available")
    if (blank(requestId)) unavailable()
    const request = records().read(requestId, options.lock)
    if (!request || request.requestTypeEnumId !== changeType || blank(request.orderId)) unavailable()
    let so
    try {
        so = orderOf(request.orderId, {lock: options.lockOrder, scoped: options.scoped})
    } catch (error) {
        if (lib.reasonCode(error) === "RECORD_UNAVAILABLE") unavailable()
        throw error
    }
    return changeFrom(request, so)
}
function changeFrom(request, so) {
    const partyId = ec.user.userAccount?.partyId || null
    return {
        request,
        requestId: String(request.requestId),
        so,
        kind: request.orderChangeKindEnumId,
        applied: appliedKinds.includes(request.orderChangeKindEnumId),
        own: !!partyId && request.filedByPartyId === partyId
    }
}
function requireRead(ch) {
    // impl-sales P14: a Sales reader who sees the order reads its changes (the order's owner, OrderDetail's Changes)
    if (!ch.own && !hasAny(readPermissions) && !sales().seesOrder(ch.so.orderId) && !isApprover(ch))
        denied("PERMISSION_DENIED", readPermissions.join(" or ") + " is required to read order changes")
}
// The permission that decides a kind: ORDER_CHANGE_APPROVE for cancel and substitute, Sales' SALES_APPROVE for the rest.
const approvePermission = kind => (appliedKinds.includes(kind) ? "ORDER_CHANGE_APPROVE" : "SALES_APPROVE")

// ===== the seller's order rules =====
// The rules of the seller's sales orders (SalesApprovals.js: discount, price floor, amount, free line) that a change of an approved
// order meets, as the order would be with it: {requirements, amount: the order's total then}. Who decides such a rule on an order
// decides the change, in place of the kind's permission. An order not approved yet is judged when it is, and a cancel asks
// nobody unless the order's total rises by it, as it may by the shipping it is then charged.
// The total is an estimate, until the change was tried and the total it came to met a rule (judgeTotal): then it is that one.
const noRules = {requirements: [], amount: null}
function rulesFor(ch) {
    const change = alteredBy(ch)
    if (!change) return noRules
    const requirements = orderRules()
        .changeRequirements(ch.so.order, ch.so.parts[0], change)
        .filter(row => !change.lowers || row.ruleTypeEnumId === "SarAmount")
    if (change.lowers && !requirements.length) return noRules
    return {
        requirements,
        amount: lib.money(change.after, ch.so.currencyUomId)
    }
}
// The order as the change would make it (SalesOrderChanges.js altered), or null when no rule judges it
function alteredBy(ch) {
    if (!openStatuses.includes(ch.request.statusId) || !isApproved(ch.so)) return null
    if (!orderRules().orderRuleTexts(ch.so.organizationPartyId, true).length) return null
    const {lines} = checkLines(ch, linesOf(ch.requestId), false)
    const change = sales().altered(
        ch.so,
        lines,
        ({substitute, facts}) => resolverPrice(substitute.productId, substitute.quantity, ch.so, facts.item.orderPartSeqId),
        ch.request.foundTotal
    )
    return Object.assign(change, {lowers: ch.kind === "OckCancel"})
}
// Whether an order is changed by a proposal alone, a part of it is, or either was before its hold (ApprovedOrders.js)
function isApproved(so) {
    const facts = factsOf(so.orderId)
    const {settled} = ec.resource.script("component://mr-mantle/service/mantle/order/SalesOrderEdits.js")
    return [null, ...facts.parts].some(part => {
        const standing = standingStatus(facts, part)
        return standing === "OrderCompleted" || settled(facts, standing)
    })
}
// What the engine is asked with: the amount rules read the order's total as the change would make it
const askedAmount = (ch, {amount}) => (amount == null ? {} : {amount, currencyUomId: ch.so.currencyUomId})
// Whether an approval is of what the change comes to now: the price of a new line may have moved since it was asked
const sameAmount = (approval, {requirements, amount}) =>
    !requirements.length || (approval.amount != null && toDecimal(approval.amount).eq(amount))
// The total an order comes to with a change, once its writes are done and its shipping and tax are worked out, judged by the seller's
// amount rules: change is what alteredBy answered before them. When it meets one the change is not approved for, totalFound has the
// total and the refusal undoes the change (apart): an approval stands for the total it was given, for one above an estimate only
// by its tax, and for one above a total found before only by its shipping and tax, by no more than approvedRise.
let totalFound = null
// The most that shipping and tax may add to a found total that was approved, counted from the first one approved: 1 % of it or 1.00
const approvedRise = approved => {
    const share = toDecimal(approved).divide(100, 2, "DOWN")
    return share.compare(1) < 0 ? share : toDecimal(1)
}
function judgeTotal(ch, change) {
    if (!change) return
    const total = toDecimal(one(ORDER, {orderId: ch.so.orderId}).grandTotal ?? 0)
    const requirements = orderRules()
        .changeRequirements(ch.so.order, ch.so.parts[0], Object.assign({}, change, {after: total}))
        .filter(row => row.ruleTypeEnumId === "SarAmount")
    if (!requirements.length) return
    const approval = approvalsOf(ch.requestId)[0] || null
    const taxNow = rows(ORDER_ITEM, {orderId: ch.so.orderId})
        .filter(row => taxTypes.includes(row.itemTypeEnumId))
        .reduce((sum, row) => sum.add(orderRules().amountOf(row)), toDecimal(0))
    const taxOnly =
        ch.request.foundTotal == null &&
        total.subtract(taxNow).compare(change.after.subtract(change.taxTotal).subtract(change.taxDelta)) <= 0
    const {foundTotal, foundCharges, approvedTotal} = ch.request
    const charges = chargesOf(ch.so.orderId)
    const slightRise =
        approvedTotal != null &&
        total.subtract(charges).compare(toDecimal(foundTotal).subtract(foundCharges ?? 0)) <= 0 &&
        total.subtract(approvedTotal).compare(approvedRise(approvedTotal)) <= 0
    const covered = approval?.amount != null && (taxOnly || slightRise || total.compare(approval.amount) <= 0)
    // by the decisions themselves: the approval's state is of the order as it was before the writes
    const approved = approval
        ? rows(DECISION, {approvalId: approval.approvalId, decisionEnumId: "AdrApproved"}).map(row => row.approvalPolicyId)
        : []
    const open = requirements.filter(row => !covered || !approved.includes(row.approvalPolicyId))
    if (!open.length) return
    totalFound = {foundTotal: total, foundCharges: charges}
    denied(
        "NOT_APPROVED",
        (amountRead(ch)
            ? "With its shipping and tax worked out the order comes to " + money(total, ch.so.currencyUomId)
            : "The order's total with its shipping and tax worked out") +
            (amountRead(ch) ? ", which meets " : " meets ") +
            rulesText(ch, {requirements: open}) +
            ". Nothing was changed; the change waits for that approval"
    )
}
// The shipping and tax of an order as it is now
const chargesOf = orderId =>
    rows(ORDER_ITEM, {orderId})
        .filter(row => row.itemTypeEnumId === "ItemShipping" || taxTypes.includes(row.itemTypeEnumId))
        .reduce((sum, row) => sum.add(orderRules().amountOf(row)), toDecimal(0))
// Work that applies a change, in a transaction of its own, as everything of it is undone when its total is refused, also what would
// have been sent once it was saved: {out}, or {found, message} of that refusal, found the total and its shipping and tax.
function apart(work) {
    totalFound = null
    try {
        return {out: ec.transaction.runRequireNew(null, "Error applying an order change", work)}
    } catch (error) {
        if (totalFound == null) throw error
        ec.message.clearErrors()
        return {found: totalFound, message: String(error.message || error).replace(/^(?:Error: )?(?:NOT_APPROVED: )?/, "")}
    }
}
// Why the user may not decide a change that meets rules, {code, message}, as they decide one on an order: who wrote the change decides
// only a rule that lets the author of an order decide it.
function ruleRefusal(ch, {requirements}) {
    const wrote = proposedBy(ch.request, ec.user.userAccount?.partyId || null)
    const userScope = ec.resource.script("component://mr-mantle/service/mantle/sales/SalesAccess.js").scope()
    const refusals = requirements.map(row =>
        wrote && !row.selfApprovalAllowed ? ownChange : orderRules().orderDecideRefusal(userScope, ch.so.order, row)
    )
    return refusals.every(Boolean) ? refusals[0] : null
}
const ownChange = {code: "SELF_APPROVAL", message: "Another approver decides a change you proposed or changed"}
// the rules for who reads the change, without their figures for one who does not see its amounts
const rulesText = (ch, {requirements}) =>
    requirements.map(row => (amountRead(ch) ? row.ruleText : row.plainRuleText) + ": " + row.approverText).join("; ")
const decidedByUser = ch => decisionsOf(ch.requestId).some(row => row.decision.decidedByUserId === (ec.user.userId || "_NA_"))
// Whether the user decides, or decided, the change by the seller's rules
function isApprover(ch) {
    if (decidedByUser(ch)) return true
    const rules = rulesFor(ch)
    return rules.requirements.length > 0 && !ruleRefusal(ch, rules)
}

const linesOf = requestId =>
    records()
        .itemsOf(requestId)
        .filter(item => item.statusId !== "ReqCancelled")
        .sort((a, b) => String(a.requestItemSeqId).localeCompare(String(b.requestItemSeqId)))
        .map(item => {
            const link = rows(ITEM_ORDER, {requestId, requestItemSeqId: item.requestItemSeqId})[0] || null
            return {item, orderItemSeqId: link?.orderItemSeqId || item.orderItemSeqId || null}
        })
// A line the order has no more, by the words its proposal kept
const goneText = (item, orderItemSeqId, orderId) =>
    "Line " +
    [orderItemSeqId, item.description || productText(item.productId)].filter(Boolean).join(" · ") +
    " is not on order " +
    orderId
// Why no change of a line is proposed: the order works it out from its others (SalesOrderEdits.js)
const workedOut = (so, item) =>
    ec.resource.script("component://mr-mantle/service/mantle/order/SalesOrderEdits.js").refusals.workedOut(
        {order: so.order},
        so.parts.find(part => part.orderPartSeqId === item.orderPartSeqId),
        item
    )
// The proposal's revision: the time of the last change to its audit-logged key fields (0 before any).
function revisionOf(requestId) {
    let latest = 0
    for (const [entity, fields] of [
        [CHANGE, requestRevisionFields],
        [ITEM, itemRevisionFields],
        [CHANGE_ITEM, changeItemRevisionFields]
    ]) {
        const row = Array.from(
            find("moqui.entity.EntityAuditLog", {changedEntityName: entity, pkPrimaryValue: requestId})
                .condition("changedFieldName", "in", fields)
                .orderBy("-changedDate")
                .limit(1)
                .list()
        )[0]
        if (row) latest = Math.max(latest, Number(ms(row.changedDate)))
    }
    return latest
}
// The proposal's approvals (the one approval model), newest first.
const approvalsOf = requestId =>
    Array.from(
        find(APPROVAL, {approvalKindEnumId: kindId, recordEntityName: REQUEST, recordId: requestId})
            .orderBy(["-requestedDate", "-approvalId"])
            .list()
    )
// The decisions of a proposal's approvals, newest first: each {decision, approval, fact}.
function decisionsOf(requestId) {
    const approvals = approvalsOf(requestId)
    if (!approvals.length) return []
    const byId = Object.fromEntries(approvals.map(row => [row.approvalId, row]))
    return Array.from(find(DECISION).condition("approvalId", "in", Object.keys(byId)).list())
        .sort(
            (a, b) =>
                ms(b.decisionDate) - ms(a.decisionDate) || String(b.approvalDecisionId).localeCompare(String(a.approvalDecisionId))
        )
        .map(row => ({decision: row, approval: byId[row.approvalId], fact: one(FACT, {approvalDecisionId: row.approvalDecisionId})}))
}
// The proposal's approval at its revision as a list reads it: approved (its latest approval approved at the revision) and
// expired (every approval of it past its date). Apply asks the engine (holds), which evaluates the rules in force as well.
function approvalOf(requestId, revision) {
    const approval = approvalsOf(requestId)[0] || null
    if (!approval || approval.statusId !== "ApvApproved" || String(approval.recordRevision) !== String(revision))
        return {approval: null, expired: false}
    const approvals = rows(DECISION, {approvalId: approval.approvalId}).filter(row => row.decisionEnumId === "AdrApproved")
    const now = ms(ec.user.nowTimestamp)
    const expired = approvals.length > 0 && approvals.every(row => row.expireDate && ms(row.expireDate) <= now)
    return {approval: approvals.length ? approval : null, expired}
}
// The proposal's state for lists and the detail: requested, needsInfo, approved, applied, rejected, cancelled or stale.
function stateOf(request, so, revision) {
    if (request.statusId === "ReqCompleted") return "applied"
    if (request.statusId === "ReqCancelled") return request.requestResolutionEnumId === "RrRejected" ? "rejected" : "cancelled"
    if (number(request.expectedOrderRevision) !== so.revision) return "stale"
    if (request.statusId === "ReqWaitingCustomer") return "needsInfo"
    const {approval, expired} = approvalOf(request.requestId, revision)
    return approval && !expired && approvalStands(changeFrom(request, so), approval) ? "approved" : "requested"
}
// Whether an approval of the change is of all that is required of it now (a rule set since, a price moved)
const approvalStands = (ch, approval) =>
    sameAmount(approval, rulesFor(ch)) && engine().holds(kindId, ch.requestId, ch.so.organizationPartyId).holds
const stateTexts = {
    requested: "Requested",
    needsInfo: "Needs information",
    approved: "Approved",
    applied: "Applied",
    rejected: "Rejected",
    cancelled: "Cancelled",
    stale: "Stale"
}
const openStatuses = ["ReqSubmitted", "ReqWaitingCustomer"]

// ===== the facts of an order line =====
// What a line has: its quantity, cancelled, reserved, picked, issued (packed on a shipment not shipped yet), shipped and
// billed (on a finalized invoice, or one still in process from the pack), and the shipments it is on (OrderFacts.js).
const {lineFacts, finishedRefusal, factsOf, standingStatus, liveParts} = ec.resource.script(
    "component://mr-mantle/service/mantle/order/OrderFacts.js"
)
// The fingerprint of the fulfillment facts a preview shows and apply compares (STOCK_CHANGED).
const factsVersion = facts =>
    lib.hash(facts.map(f => [f.orderItemSeqId, f.quantity, f.cancelled, f.reserved, f.picked, f.issued, f.shipped, f.short]))

// ===== the substitute =====
// A product that may stand in for a line's product: a current PatEquivalent or PatReplacement association of it.
function substituteAssoc(productId, substituteProductId) {
    return (
        rows("mantle.product.ProductAssoc", {productId, toProductId: substituteProductId}).find(
            row => substituteTypes.includes(row.productAssocTypeEnumId) && lib.active(row)
        ) || null
    )
}
// Whether a product may be sold to the order's customer now (check#ProductUsable, Products P2): {usable, reason}.
function usableForSale(productId, quantity, so) {
    ec.message.pushErrors()
    try {
        const out =
            ec.service
                .sync()
                .name("mantle.product.ProductServices.check#ProductUsable")
                .parameters({
                    productId,
                    usage: "Sell",
                    quantity,
                    vendorPartyId: so.organizationPartyId,
                    customerPartyId: so.customerPartyIds[0] || null,
                    productStoreId: so.order.productStoreId || null
                })
                .disableAuthz()
                .call() || {}
        if (ec.message.hasError()) return {usable: false, reason: ec.message.getErrorsString()}
        return {usable: out.usable !== false, reason: out.reason || null}
    } finally {
        ec.message.clearErrors()
        ec.message.popErrors()
    }
}
// The price the order's resolver gives a product (Products P5, get#OrderProductPrice), or null when none.
function resolverPrice(productId, quantity, so, orderPartSeqId) {
    ec.message.pushErrors()
    try {
        const out =
            ec.service
                .sync()
                .name("mantle.product.PriceServices.get#OrderProductPrice")
                .parameters({productId, quantity, orderId: so.orderId, orderPartSeqId})
                .disableAuthz()
                .call() || {}
        return ec.message.hasError() || out.price == null ? null : out.price
    } finally {
        ec.message.clearErrors()
        ec.message.popErrors()
    }
}
// What is available to promise of a product for the order part (get#AvailableForOrder: its facility, store, vendor and
// customer, so another owner's stock is not counted), or null when the part has no facility or the read fails.
function availableFor(productId, so, orderPartSeqId) {
    if (!so.parts.find(part => part.orderPartSeqId === orderPartSeqId)?.facilityId) return null
    ec.message.pushErrors()
    try {
        const out =
            ec.service
                .sync()
                .name("mantle.product.AssetServices.get#AvailableForOrder")
                .parameters({productId, orderId: so.orderId, orderPartSeqId})
                .disableAuthz()
                .call() || {}
        return ec.message.hasError() || out.availableToPromiseTotal == null ? null : number(out.availableToPromiseTotal)
    } finally {
        ec.message.clearErrors()
        ec.message.popErrors()
    }
}

// ===== checking a proposal's lines =====
// How much of a line draft invoices bill beside those of its packed shipments, which a change releases by itself: an invoice made
// before the goods ship, which Accounting changes or cancels first.
function draftOutsidePacks(facts) {
    const packInvoiceIds = new Set(
        Array.from(facts.packed.keys()).flatMap(shipmentId =>
            packing()
                .invoicesOf(shipmentId)
                .filter(row => row.statusId === "InvoiceInProcess")
                .map(row => row.invoiceId)
        )
    )
    const packBilled = rows("mantle.order.OrderItemBilling", {orderId: facts.item.orderId, orderItemSeqId: facts.orderItemSeqId})
        .filter(row => packInvoiceIds.has(row.invoiceId))
        .reduce((sum, row) => sum.add(row.quantity ?? 0), toDecimal(0))
    return facts.units.exceeds(facts.billedInProcess, packBilled)
        ? number(toDecimal(facts.billedInProcess).subtract(packBilled))
        : 0
}
// Each line against the order as it is now: {lines: [{line, facts, cancelQuantity, reopen, substitute}], conflicts}. With
// strict, the first conflict is refused by its code (apply); otherwise each is listed (preview, save).
function checkLines(ch, lineRows, strict) {
    // impl-sales P14: a commercial kind's lines are the order owner's to check (SalesOrderChanges.js)
    if (!ch.applied) return sales().checkLines(ch, lineRows, strict, salesTools)
    const so = ch.so
    const conflicts = []
    const conflict = (code, message) => {
        if (strict) denied(code, message)
        conflicts.push({code, message})
    }
    const checked = []
    for (const {item, orderItemSeqId} of lineRows) {
        const facts = orderItemSeqId ? lineFacts(so.orderId, orderItemSeqId) : null
        if (!facts) {
            conflict("LINE_UNAVAILABLE", goneText(item, orderItemSeqId, so.orderId))
            continue
        }
        const refused = workedOut(so, facts.item)
        if (refused) conflict(refused.code, refused.message)
        const quantity = number(item.quantity)
        const entry = {item, orderItemSeqId, facts, quantity, cancelQuantity: 0, reopen: [], substitute: null}
        const found = conflicts.length
        // whether what comes off and what is shipped or billed are more than the line has, by more than the rounding of a unit
        const beyond = (off, taken) => facts.units.exceeds(toDecimal(off).add(toDecimal(taken)), facts.quantity)
        // what comes off is on no invoice, but for the packed quantity's draft
        const billedStays = off => {
            const draft = draftOutsidePacks(facts)
            if (!beyond(off, toDecimal(facts.billedFinal).add(draft))) return
            const billed = [
                facts.billedFinal > 0 ? quantityText(facts.billedFinal) + " on a finalized invoice" : "",
                draft > 0 ? quantityText(draft) + " on a draft invoice, which Accounting changes or cancels first" : ""
            ]
            conflict("BILLING_CONFLICT", "Line " + orderItemSeqId + " has " + billed.filter(Boolean).join(" and "))
        }
        if (item.changeActionEnumId === "OclCancel") {
            const shipped = facts.inLineUnit(facts.shipped)
            if (beyond(quantity, shipped))
                conflict(
                    "ALREADY_SHIPPED",
                    "Line " +
                        orderItemSeqId +
                        " has " +
                        quantityText(shipped) +
                        " shipped; only " +
                        quantityText(Math.max(0, facts.quantity - shipped)) +
                        " can be cancelled, and a return handles the rest"
                )
            billedStays(quantity)
            entry.cancelQuantity = Math.min(quantity, Math.max(0, facts.quantity - shipped))
            // between pack and ship: the packed quantity comes off its package first, counted in stock units as a package is
            let need = number(facts.units.stock(Math.max(0, entry.cancelQuantity - facts.open)))
            for (const [shipmentId, packedQuantity] of facts.packed) {
                if (need <= 0) break
                const invoices = packing()
                    .invoicesOf(shipmentId)
                    .filter(row => row.statusId !== "InvoiceCancelled")
                const finalized = invoices.find(row => row.statusId !== "InvoiceInProcess")
                if (finalized)
                    conflict(
                        "BILLING_CONFLICT",
                        "Invoice " +
                            finalized.invoiceId +
                            " of shipment " +
                            shipmentId +
                            " is final, so its package stays closed; a credit memo corrects it"
                    )
                let left = Math.min(need, packedQuantity)
                for (const content of rows("mantle.shipment.ShipmentPackageContent", {shipmentId, productId: facts.productId})) {
                    if (left <= 0) break
                    const take = Math.min(left, number(content.quantity))
                    if (take <= 0) continue
                    entry.reopen.push({
                        shipmentId,
                        shipmentPackageSeqId: content.shipmentPackageSeqId,
                        productId: facts.productId,
                        quantity: take
                    })
                    left -= take
                    need -= take
                }
            }
            if (need > 0)
                conflict(
                    "STOCK_CHANGED",
                    "Line " + orderItemSeqId + " has " + quantityText(facts.inLineUnit(need)) + " issued outside a package"
                )
        } else if (item.changeActionEnumId === "OclSubstitute") {
            const exception = item.pickExceptionId ? one(EXCEPTION, {shipmentPickExceptionId: item.pickExceptionId}) : null
            const source = exception ? one(SOURCE, {shipmentItemSourceId: exception.shipmentItemSourceId}) : null
            if (!exception || !source || source.orderId !== so.orderId || source.orderItemSeqId !== orderItemSeqId) {
                conflict("SUBSTITUTE_INVALID", "Line " + orderItemSeqId + " has no short pick " + (item.pickExceptionId || ""))
                checked.push(entry)
                continue
            }
            const shipment = one(SHIPMENT, {shipmentId: exception.shipmentId})
            if (shippedStatuses.includes(shipment?.statusId))
                conflict("ALREADY_SHIPPED", "Shipment " + exception.shipmentId + " has shipped; a return handles it")
            if (!substituteAssoc(facts.productId, item.productId))
                conflict(
                    "SUBSTITUTE_INVALID",
                    productText(item.productId) + " is not an equivalent or replacement of " + productText(facts.productId)
                )
            const usable = usableForSale(item.productId, quantity, so)
            if (!usable.usable)
                conflict("PRODUCT_NOT_USABLE", productText(item.productId) + " cannot be sold now: " + (usable.reason || ""))
            if (exception.resolutionEnumId === "SpresSubstitute" && ch.request.statusId === "ReqCompleted")
                conflict("CHANGE_CLOSED", "Short pick " + exception.shipmentPickExceptionId + " is already substituted")
            entry.cancelQuantity = Math.min(facts.inLineUnit(number(exception.quantityShort)), facts.open)
            billedStays(entry.cancelQuantity)
            entry.substitute = {exception, shipment, productId: item.productId, quantity}
        }
        entry.open = conflicts.length === found
        checked.push(entry)
    }
    // a line nothing else stops, of a finished part; a quantity off its package takes a completed part back to Approved first
    const partOf = entry => so.parts.find(part => part.orderPartSeqId === entry.facts.item.orderPartSeqId)
    const reopened = checked.filter(entry => entry.reopen.length).map(partOf)
    for (const entry of checked.filter(row => row.open && !reopened.includes(partOf(row)))) {
        const refusal = finishedRefusal(so.orderId, partOf(entry))
        if (refusal) conflict(refusal.code, refusal.message)
    }
    return {lines: checked, conflicts}
}
const packing = () => ec.resource.script("component://mr-mantle/service/mantle/shipment/Packing.js")

// ===== notices =====
// The proposal's approvers' unread notices, read once it is decided, withdrawn or changed.
function clearNotices(requestId) {
    const messageIds = rows("moqui.security.user.NotificationMessage", {
        topic,
        recordEntityName: REQUEST,
        recordId: requestId
    }).map(row => row.notificationMessageId)
    if (!messageIds.length) return
    for (const user of Array.from(
        find("moqui.security.user.NotificationMessageUser")
            .condition("notificationMessageId", "in", messageIds)
            .condition("viewedDate", "is-null", null)
            .list()
    ))
        call("update#moqui.security.user.NotificationMessageUser", {
            notificationMessageId: user.notificationMessageId,
            userId: user.userId,
            viewedDate: ec.user.nowTimestamp
        })
}
// The proposal asked for approval at its revision (the engine: superseding what waited at an earlier one, its stage told to
// who may decide it now, OrderChangeApproval), answering how many may decide it.
function askApproval(ch) {
    let asked
    try {
        asked = engine().request({
            approvalKindEnumId: kindId,
            recordEntityName: REQUEST,
            recordId: ch.requestId,
            organizationPartyId: ch.so.organizationPartyId,
            justification: ch.request.description || null,
            ...askedAmount(ch, rulesFor(ch))
        })
    } catch (error) {
        // one already waiting at this revision stands
        if (lib.reasonCode(error) !== "APPROVAL_PENDING") throw error
        ec.message.clearErrors()
        asked = engine().summary(kindId, ch.requestId, ch.so.organizationPartyId)
    }
    return (asked?.steps || [])
        .filter(step => step.stateText === "Waiting")
        .reduce((count, step) => count + step.approverPartyIds.length, 0)
}

// ===== save =====
function linesFrom(p, kind) {
    const actions = kindActions[kind]
    const lines = Array.from(p.lines || [])
    if (actions.length && !lines.length) denied("LINES_REQUIRED", "Choose the order lines the change is for")
    const named = appliedKinds.includes(kind) ? [] : lines.map(line => text(line.orderItemSeqId)).filter(Boolean)
    const twice = named.find((id, index) => named.indexOf(id) !== index)
    if (twice) denied("LINE_REPEATED", "Give line " + twice + " once")
    return lines.map(line => {
        const action = text(line.changeActionEnumId) || actions[0]
        if (!actions.includes(action))
            denied("ACTION_INVALID", enumText(action) + " is not a line of a " + enumText(kind) + " change")
        // a charge is a new line of its own: no order line or product, once
        if (action === "OclCharge")
            return {
                orderItemSeqId: null,
                changeActionEnumId: action,
                itemTypeEnumId: text(line.itemTypeEnumId),
                description: text(line.itemDescription),
                quantity: 1,
                proposedUnitAmount: blank(line.proposedUnitAmount) ? null : line.proposedUnitAmount
            }
        const quantity = blank(line.quantity) ? null : number(line.quantity)
        if (["OclCancel", "OclSubstitute", "OclQuantity"].includes(action) && !(quantity > 0))
            denied("QUANTITY_INVALID", "Give a quantity above zero for line " + (line.orderItemSeqId || ""))
        return {
            orderItemSeqId: text(line.orderItemSeqId),
            changeActionEnumId: action,
            productId: text(line.productId),
            quantity,
            quantityUomId: text(line.quantityUomId),
            requiredByDate: blank(line.requiredByDate) ? null : line.requiredByDate,
            proposedUnitAmount: blank(line.proposedUnitAmount) ? null : line.proposedUnitAmount,
            pickExceptionId: text(line.pickExceptionId)
        }
    })
}
// Whether the user filed or re-saved the proposal (its ApprovalContributor rows), so decides it only where the policy allows
// self-approval (SEC-BAP-111).
const proposedBy = (request, partyId) =>
    (!!partyId && partyId === request.filedByPartyId) ||
    (!!ec.user.userId && engine().contributorsOf(REQUEST, request.requestId).includes(ec.user.userId))
// ask: whether the approvers are asked now (propose asks them itself, only when the change is not applied at once). found: the
// total the change came to when it was tried (judgeTotal), {foundTotal, foundCharges}.
function save(p, ask = true, found = null) {
    const existing = blank(p.requestId) ? null : changeOf(p.requestId, {lock: true, scoped: hasAny(readPermissions)})
    const orderId = existing ? existing.so.orderId : text(p.orderId)
    const staff = has("ORDER_CHANGE_REQUEST")
    // impl-sales P14: a commercial kind filed in Sales by a change operator or the order's editor (SalesOrderChanges.js canFile)
    const askedKind = text(p.orderChangeKindEnumId) || existing?.kind || null
    const salesFiler =
        !staff &&
        !!askedKind &&
        Object.hasOwn(kindActions, askedKind) &&
        !appliedKinds.includes(askedKind) &&
        sales().canFile(orderId)
    let so
    if (staff || salesFiler) so = orderOf(orderId, {lock: true})
    else {
        // a customer contact's own order: unscoped, then checked as theirs
        so = orderOf(orderId, {lock: true, scoped: false})
        if (!customerSide(so)) {
            // who does not see the order is told no more than for one that does not exist
            if (!sales().seesOrder(orderId)) {
                if (!hasAny(readPermissions)) orderUnavailable(orderId)
                orderOf(orderId)
            }
            denied("PERMISSION_DENIED", "ORDER_CHANGE_REQUEST is required")
        }
    }
    if (existing && !existing.own && !staff && !salesFiler) denied("PERMISSION_DENIED", "ORDER_CHANGE_REQUEST is required")
    const kind = text(p.orderChangeKindEnumId) || existing?.kind
    if (!Object.hasOwn(kindActions, kind || "")) denied("KIND_INVALID", "Choose what the change is")
    if (!staff && !salesFiler && kind !== "OckCancel") denied("PERMISSION_DENIED", "A customer may ask only to cancel")
    const operation = !blank(p.operationKey)
        ? lib.operation(p, "OrderChangeSave", so.organizationPartyId, {
              requestId: p.requestId || null,
              orderId,
              kind,
              lines: p.lines || [],
              reason: p.reason || null,
              part: Object.fromEntries(
                  ["orderPartSeqId", "addressContactMechId", "shipmentMethodEnumId", "carrierPartyId"].map(name => [name, text(p[name])])
              ),
              customerConsentRef: text(p.customerConsentRef)
          })
        : null
    if (operation?.old) return lib.previous(operation)
    if (existing && !openStatuses.includes(existing.request.statusId))
        denied("CHANGE_CLOSED", "Order change " + existing.requestId + " is " + statusText(existing.request.statusId))
    if (!isChangeable(so, kind))
        denied("ORDER_STATE", "Order " + so.orderId + " is " + statusText(so.order.statusId) + " and cannot be changed")
    // a quote not yet placed changes by its own verbs (SalesQuoteGuard.js), never an order change
    const quoteRefusal = ec.resource.script("component://mr-mantle/service/mantle/order/SalesQuoteGuard.js").refusalOf(so.orderId)
    if (quoteRefusal) denied("QUOTE_VERB_REQUIRED", quoteRefusal.replace(/^QUOTE_VERB_REQUIRED: /, ""))
    if (p.expectedOrderRevision != null && number(p.expectedOrderRevision) !== so.revision)
        denied("STALE_ORDER", "Order " + so.orderId + " is at revision " + so.revision + " now; review it again")
    const lines = linesFrom(p, kind)
    // impl-sales P14: a commercial kind's fields (a price, an increase or a new line, a date, the part and its new address, method or
    // carrier), checked by the order's owner; its conflicts with the order are the preview's
    for (const {orderItemSeqId} of lines.filter(line => line.orderItemSeqId)) {
        const item = one(ORDER_ITEM, {orderId: so.orderId, orderItemSeqId})
        const refused = item && workedOut(so, item)
        if (refused) denied(refused.code, refused.message)
    }
    const ownerFields = appliedKinds.includes(kind) ? {orderPartSeqId: null} : sales().validateSave(so, kind, lines, p)
    if (kind === "OckSubstitute" && blank(p.customerConsentRef) && blank(existing?.request?.customerConsentRef))
        denied("CONSENT_REQUIRED", "Record the customer's consent to the substitute")
    const values = {
        orderChangeKindEnumId: kind,
        expectedOrderRevision: so.revision,
        description: text(p.reason) ?? existing?.request?.description ?? null,
        cancellationReason: text(p.cancellationReason),
        customerConsentRef: text(p.customerConsentRef) ?? existing?.request?.customerConsentRef ?? null,
        addressContactMechId: text(p.addressContactMechId),
        shipmentMethodEnumId: text(p.shipmentMethodEnumId),
        carrierPartyId: text(p.carrierPartyId),
        orderPartSeqId: ownerFields.orderPartSeqId,
        foundTotal: null,
        foundCharges: null,
        approvedTotal: null,
        ...found
    }
    const filer = ec.user.userAccount?.partyId || null
    let requestId
    if (existing) {
        requestId = existing.requestId
        records().update(Object.assign({requestId}, values))
        for (const old of rows(ITEM, {requestId}).filter(row => row.statusId !== "ReqCancelled"))
            call("update#" + ITEM, {requestId, requestItemSeqId: old.requestItemSeqId, statusId: "ReqCancelled"})
    } else {
        if (!blank(p.caseRequestId) && !one(REQUEST, {requestId: p.caseRequestId}))
            denied("RECORD_UNAVAILABLE", "Case " + p.caseRequestId + " is not available")
        requestId = records().create(
            Object.assign(values, {
                requestTypeEnumId: changeType,
                organizationPartyId: so.organizationPartyId,
                statusId: "ReqSubmitted",
                requestName: enumText(kind) + " · order " + so.orderId,
                requestDate: ec.user.nowTimestamp,
                orderId: so.orderId,
                currencyUomId: so.currencyUomId,
                productStoreId: so.order.productStoreId || null,
                filedByPartyId: filer,
                caseRequestId: text(p.caseRequestId)
            })
        )
        const since = ec.user.nowTimestamp
        for (const customerPartyId of so.customerPartyIds)
            call("create#" + REQUEST_PARTY, {requestId, partyId: customerPartyId, roleTypeId: "Customer", fromDate: since})
    }
    // the lines: each a RequestItem with its order line
    const seqStart = rows(ITEM, {requestId}).length
    lines.forEach((line, index) => {
        const orderItem = line.orderItemSeqId ? one(ORDER_ITEM, {orderId: so.orderId, orderItemSeqId: line.orderItemSeqId}) : null
        if (line.changeActionEnumId === "OclCharge") {
            const {changeActionEnumId, itemTypeEnumId, description, quantity} = line
            records().createItem({
                requestId,
                requestItemSeqId: String(seqStart + index + 1).padStart(2, "0"),
                statusId: "ReqSubmitted",
                changeActionEnumId,
                itemTypeEnumId,
                description,
                quantity,
                proposedUnitAmount: lib.money(line.proposedUnitAmount, so.currencyUomId)
            })
            return
        }
        // impl-sales P14: a new line (a quantity increase with a product and no order line), linked to no order line yet
        if (!orderItem && line.changeActionEnumId === "OclQuantity" && !line.orderItemSeqId && line.productId) {
            const requestItemSeqId = String(seqStart + index + 1).padStart(2, "0")
            records().createItem({
                requestId,
                requestItemSeqId,
                statusId: "ReqSubmitted",
                changeActionEnumId: line.changeActionEnumId,
                productId: line.productId,
                quantity: line.quantity,
                quantityUomId: line.quantityUomId || null,
                requiredByDate: line.requiredByDate || null
            })
            return
        }
        if (!orderItem) denied("LINE_UNAVAILABLE", "Line " + (line.orderItemSeqId || "") + " is not on order " + so.orderId)
        const product = line.changeActionEnumId === "OclSubstitute" ? line.productId : line.productId || orderItem.productId
        if (line.changeActionEnumId === "OclSubstitute" && !product)
            denied("SUBSTITUTE_INVALID", "Choose the substitute product for line " + line.orderItemSeqId)
        const requestItemSeqId = String(seqStart + index + 1).padStart(2, "0")
        records().createItem({
            requestId,
            requestItemSeqId,
            statusId: "ReqSubmitted",
            changeActionEnumId: line.changeActionEnumId,
            orderItemSeqId: line.orderItemSeqId,
            productId: product,
            quantity: line.quantity ?? orderItem.quantity,
            quantityUomId: line.quantityUomId || orderItem.quantityUomId || null,
            requiredByDate: line.requiredByDate || orderItem.requiredByDate || null,
            proposedUnitAmount: line.proposedUnitAmount,
            pickExceptionId: line.pickExceptionId,
            description: orderItem.itemDescription || null
        })
        call("create#" + ITEM_ORDER, {
            requestId,
            requestItemSeqId,
            orderId: so.orderId,
            orderItemSeqId: line.orderItemSeqId,
            quantity: line.quantity ?? orderItem.quantity
        })
    })
    const ch = changeOf(requestId, {scoped: false})
    // the lines as the order is now: an applied kind's conflicts are refused when filed
    if (ch.applied) checkLines(ch, linesOf(requestId), true)
    const revision = revisionOf(requestId)
    // who saved the proposal is its contributor: none of them decides it (SEC-BAP-111)
    engine().contribute(REQUEST, requestId, {creator: !existing, revision})
    // an approval of an earlier revision no longer counts: one waiting is superseded, one approved voided
    engine().recordChanged(kindId, requestId, {voidApproved: true, reason: "The proposal changed"})
    let result = {requestId, sourceRevision: revision, statusId: "ReqSubmitted", immediate: false, notifiedCount: 0}
    // a customer's own cancel, applied at once under customerImmediateCancel when nothing on it has moved: a decision the
    // service policy applied (no decider), which stands only for the apply that follows
    if (!staff && !salesFiler && !existing && immediateCancelAllowed(ch)) {
        const policy = cases().policyOf(so.organizationPartyId)
        const recorded = engine().record({
            approvalKindEnumId: kindId,
            recordEntityName: REQUEST,
            recordId: requestId,
            organizationPartyId: so.organizationPartyId,
            decisionSourceEnumId: "AdsPolicy",
            reason: "Applied at once under the service policy (customerImmediateCancel)",
            expireDate: ec.user.nowTimestamp
        })
        call("create#" + FACT, {
            approvalDecisionId: recorded.approvalDecisionId,
            organizationPartyId: so.organizationPartyId || null,
            orderRevision: so.revision,
            servicePolicyId: policy.servicePolicyId
        })
        applyChange(changeOf(requestId, {lock: true, lockOrder: true, scoped: false}), {sourceRevision: revision}, {policy: true})
        result = Object.assign(result, {statusId: "ReqCompleted", immediate: true, stateText: "Cancelled"})
    } else {
        result.notifiedCount = ask ? askApproval(ch) : 0
        result.stateText = staff || salesFiler ? stateTexts.requested : "Cancellation requested"
    }
    if (operation) lib.complete(operation, REQUEST, requestId, result)
    return Object.assign(result, {alreadyApplied: false})
}
// customerImmediateCancel (P2's ServicePolicy flag, off by default): on, and the order not approved, nothing on its lines
// reserved, picked, shipped or invoiced.
function immediateCancelAllowed(ch) {
    const policy = cases().policyOf(ch.so.organizationPartyId)
    if (policy?.customerImmediateCancel !== "Y") return false
    if (ch.kind !== "OckCancel" || !["OrderOpen", "OrderPlaced"].includes(ch.so.order.statusId)) return false
    return linesOf(ch.requestId).every(({orderItemSeqId}) => {
        const facts = orderItemSeqId ? lineFacts(ch.so.orderId, orderItemSeqId) : null
        return (
            !!facts &&
            facts.reserved === 0 &&
            facts.picked === 0 &&
            facts.issued === 0 &&
            facts.billedFinal + facts.billedInProcess === 0 &&
            facts.sources.length === 0
        )
    })
}

// ===== withdraw =====
function withdraw(p) {
    // P15 (F162): the filer may withdraw their own, unscoped as save is
    const ch = changeOf(p.requestId, {
        lock: true,
        scoped: hasAny(readPermissions) || hasAny(["ORDER_CHANGE_APPROVE", "SALES_APPROVE"])
    })
    if (!ch.own && !has(approvePermission(ch.kind)))
        denied("PERMISSION_DENIED", "Only who filed it or " + approvePermission(ch.kind) + " may withdraw it")
    if (!openStatuses.includes(ch.request.statusId))
        denied("CHANGE_CLOSED", "Order change " + ch.requestId + " is " + statusText(ch.request.statusId))
    if (blank(p.reason)) denied("REASON_REQUIRED", "Say why the change is withdrawn")
    call("update#" + REQUEST, {requestId: ch.requestId, statusId: "ReqCancelled", requestResolutionEnumId: "RrWontFix"})
    call("mantle.request.RequestServices.add#RequestComment", {requestId: ch.requestId, body: "Withdrawn: " + String(p.reason).trim()})
    engine().recordChanged(kindId, ch.requestId, {always: true, voidApproved: true, reason: "Withdrawn: " + String(p.reason).trim()})
    clearNotices(ch.requestId)
    return {statusId: "ReqCancelled"}
}

// ===== decide =====
function decide(p) {
    const ch = changeOf(p.requestId, {lock: true})
    const permission = approvePermission(ch.kind)
    const rules = rulesFor(ch)
    // of a change that meets the seller's rules their approvers decide, else a holder of the kind's permission
    const refused = rules.requirements.length
        ? ruleRefusal(ch, rules)
        : has(permission) || (!openStatuses.includes(ch.request.statusId) && decidedByUser(ch))
          ? null
          : {code: "PERMISSION_DENIED", message: permission + " is required to decide a " + enumText(ch.kind) + " change"}
    if (refused) denied(refused.code, refused.message)
    const decision = String(p.decision || "approve")
    if (!["approve", "refuse"].includes(decision)) denied("DECISION_INVALID", "Approve or refuse")
    const operation = !blank(p.operationKey)
        ? lib.operation(p, "OrderChangeDecide", ch.so.organizationPartyId, {
              requestId: ch.requestId,
              sourceRevision: p.sourceRevision ?? null,
              decision
          })
        : null
    if (operation?.old) return lib.previous(operation)
    if (!openStatuses.includes(ch.request.statusId))
        denied("CHANGE_CLOSED", "Order change " + ch.requestId + " is " + statusText(ch.request.statusId))
    const revision = revisionOf(ch.requestId)
    if (blank(p.sourceRevision)) denied("REVISION_REQUIRED", "Name the revision of the proposal you decide")
    if (number(p.sourceRevision) !== revision)
        denied(
            "STALE_REVISION",
            "Order change " + ch.requestId + " changed since (revision of " + revisionText(revision) + "); review it again"
        )
    if (decision === "approve" && number(ch.request.expectedOrderRevision) !== ch.so.revision)
        denied(
            "STALE_ORDER",
            "Order " +
                ch.so.orderId +
                " is at revision " +
                ch.so.revision +
                ", the proposal was made at revision " +
                number(ch.request.expectedOrderRevision)
        )
    const policy = cases().policyOf(ch.so.organizationPartyId)
    const partyId = ec.user.userAccount?.partyId || null
    // checked here first, so the refusal names the proposal; the engine checks it again with the rest of who may decide. A rule says
    // itself whether an author decides it (ruleRefusal).
    if (!rules.requirements.length && policy?.orderChangeSelfApproval !== "Y" && proposedBy(ch.request, partyId))
        denied(ownChange.code, ownChange.message)
    if (decision === "refuse" && blank(p.reason)) denied("REASON_REQUIRED", "Give the reason for the refusal")
    const days = number(policy?.orderChangeApprovalDays) || defaultApprovalDays
    const now = ec.user.nowTimestamp
    const expireDate = decision === "approve" ? new Date(Number(ms(now)) + days * 86400000) : null
    // the approval at this revision: one approved that still holds (not expired) answers another approval; one no longer
    // waiting (voided when the order's revision moved, or approved but expired) is asked again, as the proposal's own request,
    // so the decider is not its requester
    let latest = approvalsOf(ch.requestId)[0] || null
    if (latest?.statusId === "ApvApproved" && String(latest.recordRevision) === String(revision) && approvalStands(ch, latest)) {
        if (decision !== "approve") denied("NOT_PENDING", "Order change " + ch.requestId + " is approved; withdraw it to stop it")
        const first = rows(DECISION, {approvalId: latest.approvalId}).find(row => row.decisionEnumId === "AdrApproved")
        return {
            approvalId: latest.approvalId,
            approvalDecisionId: first?.approvalDecisionId || null,
            decisionEnumId: "AdrApproved",
            expireDate: first?.expireDate || null,
            statusId: ch.request.statusId,
            complete: true,
            alreadyApplied: false
        }
    }
    const waits = latest?.statusId === "ApvPending" && String(latest.recordRevision) === String(revision)
    if (waits && !sameAmount(latest, rules))
        engine().recordChanged(kindId, ch.requestId, {always: true, reason: "What the change comes to moved"})
    if (!waits || !sameAmount(latest, rules))
        engine().request({
            approvalKindEnumId: kindId,
            recordEntityName: REQUEST,
            recordId: ch.requestId,
            organizationPartyId: ch.so.organizationPartyId,
            systemRequest: true,
            ...askedAmount(ch, rules)
        })
    const decided = engine().decide({
        approvalKindEnumId: kindId,
        recordEntityName: REQUEST,
        recordId: ch.requestId,
        organizationPartyId: ch.so.organizationPartyId,
        recordRevision: String(revision),
        decision,
        reason: text(p.reason),
        expireDate
    })
    // what the decision saw beside the model's fields: the order's revision and the policy row
    for (const approvalDecisionId of Array.from(decided.approvalDecisionIds || []))
        call("create#" + FACT, {
            approvalDecisionId,
            organizationPartyId: ch.so.organizationPartyId || null,
            orderRevision: ch.so.revision,
            servicePolicyId: policy?.servicePolicyId || null
        })
    let statusId = ch.request.statusId
    const {foundTotal, approvedTotal} = ch.request
    if (decision === "approve" && decided.complete && foundTotal != null && approvedTotal == null)
        records().update({requestId: ch.requestId, approvedTotal: foundTotal})
    if (decision === "refuse") {
        call("update#" + REQUEST, {requestId: ch.requestId, statusId: "ReqCancelled", requestResolutionEnumId: "RrRejected"})
        statusId = "ReqCancelled"
    }
    const result = {
        approvalId: decided.approvalId,
        approvalDecisionId: decided.approvalDecisionId,
        decisionEnumId: decided.decisionEnumId,
        expireDate: decision === "approve" ? expireDate : null,
        statusId,
        complete: !!decided.complete
    }
    if (operation) lib.complete(operation, DECISION, decided.approvalDecisionId, result)
    return Object.assign(result, {alreadyApplied: false})
}
// The OrderChangeApproval topic's handlers: the decision at the revision the message names, never the current one.
function decideMessage(p, decision) {
    if (p.recordEntityName && p.recordEntityName !== REQUEST) denied("SOURCE_INVALID", "Not an order change")
    const message = p.message || {}
    if (message.sourceRevision == null || message.sourceRevision === "")
        denied("REVISION_REQUIRED", "The approval names no revision of the proposal; open it to decide")
    return decide({requestId: p.recordId, sourceRevision: message.sourceRevision, decision, reason: p.reason})
}

// ===== apply =====
// One whose total meets a rule it is not approved for is undone and waits for that rule's approver, with the total it came to.
function apply(p) {
    const saved = !blank(p.requestId) && one(REQUEST, {requestId: p.requestId})
    const {out, found, message} = apart(() => {
        // a transaction of its own reads only what is saved
        if (saved && !one(REQUEST, {requestId: p.requestId}))
            denied("NOT_SAVED", "Order change " + p.requestId + " is not saved yet; apply it once the work that wrote it is done")
        return applyOnce(p)
    })
    if (!found) return out
    ec.transaction.runRequireNew(null, "Error asking for the approval of an order change", () => {
        const ch = changeOf(p.requestId, {lock: true, lockOrder: true})
        // changed or closed meanwhile, it is another proposal than the one tried
        const same = openStatuses.includes(ch.request.statusId) && number(ch.request.expectedOrderRevision) === ch.so.revision
        if (!same || (!blank(p.sourceRevision) && number(p.sourceRevision) !== revisionOf(ch.requestId))) return
        records().update({requestId: ch.requestId, ...found})
        engine().recordChanged(kindId, ch.requestId, {
            always: true,
            voidApproved: true,
            reason: "The order's total with the change is another than the one approved"
        })
        askApproval(changeOf(ch.requestId))
    })
    return denied("NOT_APPROVED", message)
}
function applyOnce(p) {
    // impl-sales P14: a commercial kind is applied by the order's owner under SALES_ORDER_CHANGE (SalesOrderChanges.js)
    if (!has("ORDER_CHANGE_APPLY") && !has("SALES_ORDER_CHANGE"))
        denied("PERMISSION_DENIED", "ORDER_CHANGE_APPLY is required to apply an order change")
    const first = changeOf(p.requestId)
    if (first.applied && !has("ORDER_CHANGE_APPLY"))
        denied("PERMISSION_DENIED", "ORDER_CHANGE_APPLY is required to apply an order change")
    if (!first.applied && !has("SALES_ORDER_CHANGE"))
        denied(
            "FORBIDDEN",
            "A " +
                enumText(first.kind) +
                " change is the order owner's to apply (Sales); Customer Service applies cancel and substitute only"
        )
    const operation = lib.operation(p, "OrderChangeApply", first.so.organizationPartyId, {
        requestId: first.requestId,
        sourceRevision: p.sourceRevision ?? null,
        expectedOrderRevision: p.expectedOrderRevision ?? null,
        previewVersion: p.previewVersion ?? null
    })
    if (operation.old) return lib.previous(operation)
    if (!truthy(p.confirmed)) denied("CONFIRMATION_REQUIRED", "Confirm the change; nothing changes until you do")
    if (blank(p.previewVersion)) denied("PREVIEW_REQUIRED", "Preview the change before applying it")
    // the one lock order: the proposal, the order's shipments, then the order (orderOf)
    const ch = changeOf(p.requestId, {lock: true, lockOrder: true})
    const result = applyChange(ch, p, {policy: false})
    lib.complete(operation, REQUEST, ch.requestId, result)
    return Object.assign(result, {alreadyApplied: false})
}
// ===== propose =====
// Why the user may not decide and apply a change of the kind at once: null when the organization's ServicePolicy allows
// self-approval (orderChangeSelfApproval) and they hold the kind's approval, its owner's apply permission and the release of the
// Change hold an apply places.
function oneStepRefusal(so, kind) {
    if (cases().policyOf(so.organizationPartyId)?.orderChangeSelfApproval !== "Y")
        return {code: "SELF_APPROVAL", message: "Another approver decides a change you propose"}
    const permission = approvePermission(kind)
    if (!has(permission)) return {code: "PERMISSION_DENIED", message: permission + " is required to approve it"}
    if (appliedKinds.includes(kind) ? !has("ORDER_CHANGE_APPLY") : !sales().mayApply({so}))
        return {
            code: "PERMISSION_DENIED",
            message: (appliedKinds.includes(kind) ? "ORDER_CHANGE_APPLY" : "SALES_ORDER_CHANGE") + " is required to apply it"
        }
    if (!has("ORDER_CHANGE_HOLD_RELEASE"))
        return {code: "PERMISSION_DENIED", message: "ORDER_CHANGE_HOLD_RELEASE is required to apply it"}
    return null
}
// The kinds of change the user may propose of an order, each with whether they may also approve and apply it at once (oneStep),
// and why none may be proposed now, "" when one may: {kinds: [{value, label, oneStep}], reason}.
function proposals(orderId) {
    let so
    try {
        so = orderOf(orderId)
    } catch (error) {
        if (lib.reasonCode(error) !== "RECORD_UNAVAILABLE") throw error
        return {kinds: [], reason: ""}
    }
    const kinds = has("ORDER_CHANGE_REQUEST")
        ? Object.keys(kindActions)
        : sales().canFile(so.orderId)
          ? Object.keys(kindActions).filter(kind => !appliedKinds.includes(kind))
          : []
    return {
        kinds: kinds.map(kind => ({value: kind, label: enumText(kind), oneStep: !oneStepRefusal(so, kind)})),
        reason: changeableOrderStatuses.includes(so.order.statusId)
            ? ""
            : "Order " + so.orderId + " is " + statusText(so.order.statusId) + " and takes no change"
    }
}
// get#OrderChangeOptions: what may be proposed for an order (proposals) and what its part's delivery is chosen from, for who may
// propose one.
function changeOptions(p) {
    const so = orderOf(text(p.orderId))
    const {kinds, reason} = proposals(so.orderId)
    if (!kinds.length) denied("PERMISSION_DENIED", "You may not propose a change of order " + so.orderId)
    const approvalRules = isApproved(so)
        ? orderRules().orderRuleTexts(so.organizationPartyId, amountRead({applied: false, so}))
        : []
    const [first] = liveParts(so.parts).concat(so.parts)
    return Object.assign({kinds, reason, approvalRules}, sales().deliveryOptions(so, p.orderPartSeqId || first.orderPartSeqId))
}
// propose#OrderChange: a change filed from its order, and with applyNow also approved and applied, all in the one transaction and
// by the same checks as the three steps. One that cannot go through at once (another approver decides, a conflict with the order as
// it is) is filed and waits, with the reason; one refused while it is applied is not filed either, but one whose total then meets a
// rule: that one is undone, and filed again with the total it came to, for the rule's approver.
function propose(p) {
    if (!truthy(p.applyNow)) return proposeOnce(p, false)
    if (blank(p.expectedOrderRevision)) denied("REVISION_REQUIRED", "Reload the order and try again")
    const {out, found} = apart(() => proposeOnce(p, true))
    return found ? proposeOnce(p, true, found) : out
}
function proposeOnce(p, now, found = null) {
    const filed = save(Object.assign({}, p, {requestId: null}), !now, found)
    const ch = changeOf(filed.requestId, {scoped: false})
    const answer = extra =>
        Object.assign(
            {
                requestId: filed.requestId,
                sourceRevision: filed.sourceRevision,
                outcome: "waiting",
                conflicts: [],
                reason: "",
                orderId: ch.so.orderId
            },
            extra
        )
    if (filed.alreadyApplied || filed.immediate || !now)
        return answer({outcome: ch.request.statusId === "ReqCompleted" ? "applied" : "waiting"})
    const waits = (reason, conflicts = []) => {
        askApproval(ch)
        return answer({reason, conflicts})
    }
    const refused = oneStepRefusal(ch.so, ch.kind)
    if (refused) return waits(refused.message)
    const rules = rulesFor(ch)
    if (rules.requirements.length)
        return waits(
            (found && amountRead(ch)
                ? "With its shipping and tax worked out the order comes to " + money(found.foundTotal, ch.so.currencyUomId) + ". "
                : "") + rulesText(ch, rules)
        )
    const seen = preview({requestId: ch.requestId}).preview
    if (seen.conflicts.length) return waits(seen.conflicts[0].message, seen.conflicts)
    if (!decide({requestId: ch.requestId, sourceRevision: filed.sourceRevision, decision: "approve"}).complete)
        return waits("Another approver decides it too")
    applyOnce({
        requestId: ch.requestId,
        sourceRevision: filed.sourceRevision,
        previewVersion: seen.previewVersion,
        confirmed: "Y",
        operationKey: "propose:" + ch.requestId
    })
    return answer({outcome: "applied"})
}
// A change applied, and what the order's payments have left over then given to its unpaid invoices.
function applyChange(ch, p, options) {
    const result = writeChange(ch, p, options)
    ec.resource
        .script("component://mr-mantle/service/mantle/account/OrderSettlement.js")
        .settleLater(ch.so.orderId, "Order change " + ch.requestId + " was applied")
    return result
}
// The checks under the lock and the writes; a policy decision (a customer's immediate cancel) skips the user's preview.
function writeChange(ch, p, options) {
    const so = ch.so
    if (ch.request.statusId === "ReqCompleted") denied("CHANGE_CLOSED", "Order change " + ch.requestId + " is already applied")
    if (!openStatuses.includes(ch.request.statusId))
        denied("CHANGE_CLOSED", "Order change " + ch.requestId + " is " + statusText(ch.request.statusId))
    const revision = revisionOf(ch.requestId)
    if (!blank(p.sourceRevision) && number(p.sourceRevision) !== revision)
        denied(
            "STALE_REVISION",
            "Order change " + ch.requestId + " changed since (revision of " + revisionText(revision) + "); review it again"
        )
    const expected = number(ch.request.expectedOrderRevision)
    if (expected !== so.revision || (!blank(p.expectedOrderRevision) && number(p.expectedOrderRevision) !== expected))
        denied(
            "STALE_ORDER",
            "Order " + so.orderId + " is at revision " + so.revision + ", the proposal was made at revision " + expected
        )
    // at the action the engine evaluates the approval again: at the proposal's revision, every requirement in force met by
    // decisions not expired; a policy's decision (a customer's immediate cancel) stands only for the apply that follows it
    const held = engine().holds(kindId, ch.requestId, so.organizationPartyId)
    if (!held.holds && !(options.policy && held.reason === "EXPIRED")) {
        if (held.reason === "EXPIRED" || (held.reason === "REQUIREMENT_UNMET" && approvalOf(ch.requestId, revision).expired))
            denied("APPROVAL_EXPIRED", "The approval of order change " + ch.requestId + " has expired")
        const rules = rulesFor(ch)
        denied(
            "NOT_APPROVED",
            "Order change " +
                ch.requestId +
                " is not approved at its revision" +
                (rules.requirements.length ? " (" + rulesText(ch, rules) + ")" : "")
        )
    }
    if (!options.policy && !sameAmount(approvalsOf(ch.requestId)[0], rulesFor(ch)))
        denied(
            "NOT_APPROVED",
            "What order change " + ch.requestId + " comes to changed since it was approved; it is asked for again"
        )
    const closed = ec.resource
        .script("component://mr-mantle/service/mantle/ledger/PostingGuard.js")
        .fiscal(so.organizationPartyId, ec.user.nowTimestamp, false)
        .findings.find(row => row.code === "PERIOD_CLOSED")
    if (closed) denied("CLOSED_PERIOD", "The fiscal period of today is closed for " + partyName(so.organizationPartyId))
    // the order as it is before the writes, for the judgment of the total they make
    const change = options.policy ? null : alteredBy(ch)
    const judge = () => judgeTotal(ch, change)
    // impl-sales P14: a commercial kind's checks and writes are the order owner's (SalesOrderChanges.js)
    if (!ch.applied) return sales().apply(ch, p, revision, Object.assign({judge}, salesTools))
    const lineRows = linesOf(ch.requestId)
    const checked = checkLines(ch, lineRows, true)
    if (!options.policy && String(p.previewVersion) !== factsVersion(checked.lines.map(line => line.facts)))
        denied(
            "STOCK_CHANGED",
            "What is reserved, picked or packed on order " + so.orderId + " changed since the preview; preview it again"
        )
    // 1. a packed quantity off its package (the order goes back to Approved by the reopen)
    const reopened = []
    for (const line of checked.lines)
        for (const take of line.reopen) {
            call("mantle.shipment.WarehouseTaskServices.reopen#ShipmentPackageForChange", {
                organizationPartyId: so.organizationPartyId,
                shipmentId: take.shipmentId,
                shipmentPackageSeqId: take.shipmentPackageSeqId,
                productId: take.productId,
                quantity: take.quantity,
                reason: "Order change " + ch.requestId,
                confirmed: "Y"
            })
            reopened.push(take)
        }
    // 2. the Change hold (a customer's immediate cancel of an order not approved, with nothing on it, needs none)
    let hold = null
    if (!options.policy)
        hold = call("mantle.order.OrderServices.hold#Order", {
            orderId: so.orderId,
            holdTypeEnumId: "OhtChange",
            recordEntityName: "mantle.request.Request",
            recordId: ch.requestId,
            holdComment: "Applying order change " + ch.requestId
        })
    // 3. the lines
    const cancelled = [],
        added = []
    for (const line of checked.lines) {
        if (line.substitute) {
            const part = line.facts.item.orderPartSeqId
            const created = call("mantle.order.OrderServices.create#OrderItem", {
                orderId: so.orderId,
                orderPartSeqId: part,
                productId: line.substitute.productId,
                quantity: line.substitute.quantity,
                itemTypeEnumId: "ItemProduct",
                requireInventory: false
            })
            added.push({
                orderItemSeqId: created.orderItemSeqId,
                productId: line.substitute.productId,
                quantity: line.substitute.quantity
            })
            call("update#" + EXCEPTION, {shipmentPickExceptionId: line.substitute.exception.shipmentPickExceptionId, resolutionEnumId: "SpresSubstitute"})
        }
        if (line.cancelQuantity > 0) {
            call("mantle.order.OrderServices.cancel#OrderItem", {
                orderId: so.orderId,
                orderItemSeqId: line.orderItemSeqId,
                cancelQuantity: line.cancelQuantity
            })
            cancelled.push({orderItemSeqId: line.orderItemSeqId, quantity: line.cancelQuantity})
        }
    }
    judge()
    // 4. the hold released; another open hold (a Credit hold) keeps the order held
    let stillHeld = false
    if (hold && !hold.alreadyHeld) {
        const released = call("mantle.order.OrderServices.release#OrderHold", {
            orderHoldReasonId: hold.orderHoldReasonId,
            releaseComment: "Order change " + ch.requestId + " applied"
        })
        stillHeld = !!released.stillHeld
    }
    // 5. a substitute joins its short pick's shipment, for Warehouse to pick, once the order is released
    for (const line of checked.lines.filter(row => row.substitute)) {
        const part = one(PART, {orderId: so.orderId, orderPartSeqId: line.facts.item.orderPartSeqId})
        const shipment = one(SHIPMENT, {shipmentId: line.substitute.exception.shipmentId})
        if (
            ["OrderApproved", "OrderSent"].includes(part.statusId) &&
            ["ShipInput", "ShipScheduled", "ShipPicked"].includes(shipment?.statusId)
        )
            call("mantle.shipment.ShipmentServices.add#OrderPartToShipment", {
                orderId: so.orderId,
                orderPartSeqId: part.orderPartSeqId,
                shipmentId: shipment.shipmentId
            })
    }
    // 6. the proposal applied, its PDF stored
    records().update({
        requestId: ch.requestId,
        statusId: "ReqCompleted",
        requestResolutionEnumId: "RrCompleted",
        appliedDate: ec.user.nowTimestamp
    })
    const orderContentId = storeApplied(ch, checked.lines, revision)
    clearNotices(ch.requestId)
    const after = one(ORDER, {orderId: so.orderId})
    return {
        requestId: ch.requestId,
        orderId: so.orderId,
        statusId: after.statusId,
        orderRevision: number(after.orderRevision || 1),
        cancelled,
        added,
        reopened,
        stillHeld,
        orderContentId
    }
}
// The applied change's PDF as the order's OrderContent; a render that fails is logged and the change stays.
function storeApplied(ch, lines, revision, givenPrintLines = null) {
    ec.message.pushErrors()
    try {
        // impl-sales P14: a commercial change gives its own lines (before and after in its words)
        const printLines =
            givenPrintLines ||
            lines.map((line, index) => {
                const before = quantityText(line.facts.quantity) + " × " + productText(line.facts.productId)
                const left = line.facts.quantity - line.cancelQuantity
                const after = line.substitute
                    ? quantityText(left) +
                      " × " +
                      productText(line.facts.productId) +
                      " + " +
                      quantityText(line.substitute.quantity) +
                      " × " +
                      productText(line.substitute.productId)
                    : quantityText(left) + " × " + productText(line.facts.productId)
                return {seq: index + 1, actionText: enumText(line.item.changeActionEnumId), beforeText: before, afterText: after}
            })
        const html = ec.resource.template("component://mr-mantle/template/order/OrderChangeApplied.print.html.fancy", {
            orderId: ch.so.orderId,
            requestId: ch.requestId,
            organizationName: partyName(ch.so.organizationPartyId),
            customerName: ch.so.customerPartyIds.map(partyName).join(", "),
            kindText: enumText(ch.kind),
            reasonText: ch.request.description || "",
            appliedText: lib.dateText(ec.user.nowTimestamp),
            revisionText: revisionText(revision),
            lines: printLines
        })
        const pdf = ec.resource.xslFoTransform(html, null, null, "application/pdf")
        const location =
            "dbresource://mantle/content/order-change/" +
            ch.so.orderId +
            "/" +
            ch.requestId +
            "/OrderChange-" +
            ch.requestId +
            ".pdf"
        ec.resource.getLocationReference(location).putBytes(pdf)
        return call("create#" + CONTENT, {
            orderId: ch.so.orderId,
            orderContentTypeEnumId: appliedContentType,
            partyId: ch.so.customerPartyIds[0] || null,
            roleTypeId: ch.so.customerPartyIds.length ? "Customer" : null,
            contentLocation: location,
            contentDate: ec.user.nowTimestamp,
            userId: ec.user.userId,
            description: "Order change " + ch.requestId + " applied " + lib.dateText(ec.user.nowTimestamp)
        }).orderContentId
    } catch (error) {
        ec.logger.error("The PDF of order change " + ch.requestId + " was not stored: " + error.message)
        return null
    } finally {
        ec.message.clearErrors()
        ec.message.popErrors()
    }
}
const appliedContentOf = ch =>
    rows(CONTENT, {orderId: ch.so.orderId, orderContentTypeEnumId: appliedContentType}).find(row =>
        String(row.contentLocation || "").includes("/" + ch.requestId + "/")
    ) || null

// ===== the confirmation email =====
// impl-sales P20 (design-sales §16 Change confirmation): Sales' change operator, who applies a commercial change of an order of their
// sales scope (SalesOrderChanges.js mayApply: SALES_ORDER_CHANGE), sends its confirmation too, as Customer Service's applier does.
const mayConfirm = ch => hasAny(["ORDER_CHANGE_APPLY", "SUPPORT_CASE_EDIT"]) || (!!ch && sales().mayApply(ch))
function confirm(p) {
    if (!hasAny(["ORDER_CHANGE_APPLY", "SUPPORT_CASE_EDIT", "SALES_ORDER_CHANGE"]))
        denied("PERMISSION_DENIED", "ORDER_CHANGE_APPLY, SUPPORT_CASE_EDIT or SALES_ORDER_CHANGE is required")
    const ch = changeOf(p.requestId)
    if (!mayConfirm(ch)) denied("RECORD_UNAVAILABLE", "Order change " + (p.requestId || "") + " is not available")
    const recipient = String(p.toAddress || "")
        .trim()
        .toLowerCase()
    const operation = lib.operation(p, "OrderChangeConfirm", ch.so.organizationPartyId, {
        requestId: ch.requestId,
        recipient,
        emailAccountId: p.emailAccountId || null
    })
    if (operation.old) return lib.previous(operation)
    if (ch.request.statusId !== "ReqCompleted") denied("NOT_APPLIED", "Order change " + ch.requestId + " is not applied")
    const content = appliedContentOf(ch)
    if (!content) denied("NOT_STORED", "Order change " + ch.requestId + " has no stored PDF to send")
    if (!recipient) denied("RECIPIENT_REQUIRED", "Give the address to send the confirmation to")
    if (!/^[^\s<>@,;]+@[^\s<>@,;]+\.[^\s<>@,;]+$/.test(recipient))
        denied("RECIPIENT_INVALID", recipient + " is not an email address")
    const allowed = confirmations().allowedRecipients(ch.so.customerPartyIds)
    if (!allowed.has(recipient))
        denied("RECIPIENT_UNCHECKED", recipient + " is not an address of the customer or of its contacts")
    const account = confirmations().senderAccount(p.emailAccountId, ch.so.organizationPartyId)
    const fileName = String(content.contentLocation).substring(String(content.contentLocation).lastIndexOf("/") + 1)
    const body =
        (p.note ? "<p>" + escapeHtml(p.note).replace(/\n/g, "<br>") + "</p>" : "") +
        "<p>" +
        escapeHtml(ec.l10n.localize("Attached is the change made to your order") + " " + ch.so.orderId + ".") +
        "</p>"
    const draft = lib.call("org.moqui.mail.EmailClientServices.save#Draft", {
        emailAccountId: account.emailAccountId,
        toAddresses: recipient,
        subject: ec.l10n.localize("Change to your order") + " " + ch.so.orderId + " · " + partyName(ch.so.organizationPartyId),
        body,
        attachmentList: [{attachmentLocation: content.contentLocation, fileName, contentType: "application/pdf"}]
    })
    const sent = lib.call("mantle.party.CommunicationServices.send#EmailDraft", {
        emailMessageId: draft.emailMessageId,
        recordEntityName: ORDER,
        recordId: ch.so.orderId
    })
    call("create#mantle.order.OrderEmailMessage", {
        orderId: ch.so.orderId,
        emailMessageId: draft.emailMessageId,
        partyId: allowed.get(recipient),
        roleTypeId: ch.so.customerPartyIds.includes(allowed.get(recipient)) ? "Customer" : null,
        orderContentId: content.orderContentId
    })
    const result = {
        requestId: ch.requestId,
        orderId: ch.so.orderId,
        orderContentId: content.orderContentId,
        emailMessageId: draft.emailMessageId,
        recipient,
        status: sent.sent ? "sent" : sent.sendError ? "failed" : "queued"
    }
    lib.complete(operation, "moqui.basic.email.EmailMessage", draft.emailMessageId, result)
    return Object.assign(result, {alreadyApplied: false})
}
const escapeHtml = value =>
    String(value ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")

// ===== reads =====
function lineRowsOf(ch, checked) {
    const amounts = amountRead(ch)
    const currency = ch.so.currencyUomId
    return checked.lines.map(line => {
        const f = line.facts
        const sub = line.substitute
        const subPrice = sub && amounts ? resolverPrice(sub.productId, sub.quantity, ch.so, f.item.orderPartSeqId) : null
        return {
            requestItemSeqId: line.item.requestItemSeqId,
            orderItemSeqId: line.orderItemSeqId,
            changeActionEnumId: line.item.changeActionEnumId,
            actionText: enumText(line.item.changeActionEnumId),
            productId: f.productId,
            productText: line.newLine?.itemDescription || productText(f.productId),
            quantityText: quantityText(f.quantity),
            cancelledText: quantityText(f.cancelled),
            reservedText: quantityText(f.inLineUnit(f.reserved)),
            pickedText: quantityText(f.inLineUnit(f.picked)),
            packedText: quantityText(f.inLineUnit([...f.packed.values()].reduce((sum, value) => sum + value, 0))),
            shippedText: quantityText(f.inLineUnit(f.shipped)),
            billedText: quantityText(f.billedFinal + f.billedInProcess),
            shortText: quantityText(f.inLineUnit(f.short)),
            proposedQuantityText: quantityText(line.quantity),
            cancelQuantityText: quantityText(line.cancelQuantity),
            // impl-sales P14: a commercial line says what it becomes (a price, a quantity, a date, a new line)
            afterText:
                (amounts ? line.afterText : (line.plainText ?? line.afterText)) ??
                quantityText(f.quantity - line.cancelQuantity) +
                    (sub ? " + " + quantityText(sub.quantity) + " × " + productText(sub.productId) : ""),
            priceText: amounts ? money(f.item.unitAmount, currency) : null,
            proposedPriceText:
                amounts && line.item.proposedUnitAmount != null ? money(line.item.proposedUnitAmount, currency) : null,
            substituteProductId: sub?.productId || null,
            substituteText: sub ? productText(sub.productId) : null,
            substitutePriceText: sub ? (amounts ? (subPrice == null ? "No price" : money(subPrice, currency)) : null) : null,
            substituteAvailableText: sub
                ? quantityText(availableFor(sub.productId, ch.so, f.item.orderPartSeqId) ?? 0)
                : null,
            substituteAssocText: sub ? enumText(substituteAssoc(f.productId, sub.productId)?.productAssocTypeEnumId) : null,
            pickExceptionId: line.item.pickExceptionId || null,
            reopenText: line.reopen
                .map(
                    take => quantityText(take.quantity) + " from package " + take.shipmentPackageSeqId + " of " + take.shipmentId
                )
                .join(", "),
            requiredByText: line.item.requiredByDate ? lib.dateText(line.item.requiredByDate) : ""
        }
    })
}
// What the user may do with a proposal, each with why not.
function actionsOf(ch, state, revision) {
    const kindPermission = approvePermission(ch.kind)
    const open = openStatuses.includes(ch.request.statusId)
    const partyId = ec.user.userAccount?.partyId || null
    const policy = cases().policyOf(ch.so.organizationPartyId)
    const selfBlocked = policy?.orderChangeSelfApproval !== "Y" && proposedBy(ch.request, partyId)
    const rules = rulesFor(ch)
    const refused = !rules.requirements.length
        ? !has(kindPermission)
            ? kindPermission + " is required"
            : selfBlocked
              ? "Another approver decides a change you proposed"
              : null
        : ruleRefusal(ch, rules)?.message || null
    const why = (ok, reason) => ({allowed: !!ok, reason: ok ? null : reason})
    return {
        save: why(open && has("ORDER_CHANGE_REQUEST"), open ? "ORDER_CHANGE_REQUEST is required" : "The change is closed"),
        decide: why(
            open && !refused && state !== "stale",
            !open ? "The change is closed" : refused || "The order changed since the proposal"
        ),
        // impl-sales P14: a commercial kind by the order's owner, SALES_ORDER_CHANGE in the seller's sales scope
        apply: ch.applied
            ? why(
                  state === "approved" && has("ORDER_CHANGE_APPLY"),
                  state !== "approved" ? "It is not approved" : "ORDER_CHANGE_APPLY is required"
              )
            : why(
                  state === "approved" && sales().mayApply(ch),
                  !sales().mayApply(ch) ? "The order's owner (Sales) applies this kind" : "It is not approved"
              ),
        withdraw: why(
            open && (ch.own || has(kindPermission)),
            open ? "Only who filed it or an approver" : "The change is closed"
        ),
        confirm: why(ch.request.statusId === "ReqCompleted" && mayConfirm(ch), "Only an applied change is confirmed")
    }
}
function ruleRowsOf(ch, revision) {
    const rules = rulesFor(ch)
    if (!rules.requirements.length) return []
    const latest = approvalsOf(ch.requestId)[0] || null
    const asked = latest && String(latest.recordRevision) === String(revision) && sameAmount(latest, rules)
    return orderRules().changeRuleRows(rules.requirements, asked ? latest : null, amountRead(ch))
}
function get(p) {
    const ch = changeOf(p.requestId)
    requireRead(ch)
    const revision = revisionOf(ch.requestId)
    const state = stateOf(ch.request, ch.so, revision)
    const checked = checkLines(ch, linesOf(ch.requestId), false)
    const decisions = decisionsOf(ch.requestId).map(({decision: row, approval}) => ({
        approvalDecisionId: row.approvalDecisionId,
        decisionText: engine().decisionTexts[row.decisionEnumId] || enumText(row.decisionEnumId),
        decisionEnumId: row.decisionEnumId,
        decidedByName: row.decidedByPartyId
            ? partyName(row.decidedByPartyId)
            : row.decisionSourceEnumId === "AdsPolicy"
              ? "The service policy"
              : "",
        reason: row.reason || "",
        decidedText: lib.dateText(row.decisionDate),
        expireText: row.expireDate ? lib.dateText(row.expireDate) : "",
        revisionText: revisionText(number(row.recordRevision)),
        current: ["ApvPending", "ApvApproved"].includes(approval.statusId) && String(row.recordRevision) === String(revision)
    }))
    const content = appliedContentOf(ch)
    const r = ch.request
    const actions = actionsOf(ch, state, revision)
    const {allowed: confirms} = actions.confirm
    return {
        change: {
            requestId: ch.requestId,
            orderId: ch.so.orderId,
            orderName: ch.so.order.orderName || "",
            orderStatusText: statusText(ch.so.order.statusId),
            organizationPartyId: ch.so.organizationPartyId,
            organizationName: partyName(ch.so.organizationPartyId),
            customerPartyIds: ch.so.customerPartyIds,
            customerName: ch.so.customerPartyIds.map(partyName).join(", "),
            kindEnumId: ch.kind,
            kindText: enumText(ch.kind),
            appliedHere: ch.applied,
            statusId: r.statusId,
            state,
            stateText: stateTexts[state],
            reason: r.description || "",
            cancellationReason: r.cancellationReason || "",
            customerConsentRef: r.customerConsentRef || "",
            caseRequestId: r.caseRequestId || null,
            requestedByName: partyName(r.filedByPartyId),
            requestedText: lib.dateText(r.requestDate),
            appliedText: r.appliedDate ? lib.dateText(r.appliedDate) : "",
            sourceRevision: revision,
            revisionText: revisionText(revision),
            expectedOrderRevision: number(r.expectedOrderRevision),
            orderRevision: ch.so.revision,
            addressContactMechId: r.addressContactMechId || null,
            shipmentMethodText: enumText(r.shipmentMethodEnumId),
            carrierName: r.carrierPartyId ? partyName(r.carrierPartyId) : "",
            lines: lineRowsOf(ch, checked),
            conflicts: checked.conflicts,
            decisions,
            orderContentId: content?.orderContentId || null,
            amountsWithheld: !amountRead(ch),
            // impl-sales P14: a part kind's part and its value before and after
            orderPartSeqId: checked.partChange?.part?.orderPartSeqId || r.orderPartSeqId || null,
            partBeforeText: checked.partChange?.beforeText || "",
            partAfterText: checked.partChange?.afterText || "",
            // the seller's rules the change meets, each with who decides it and its state
            rules: ruleRowsOf(ch, revision),
            actions,
            // the customer's addresses a confirmation may go to and the accounts the user sends from
            confirmRecipients: confirms ? orderRecords().recipientOptions(ch.so.customerPartyIds) : [],
            confirmSenders: confirms ? orderRecords().senderOptions() : []
        }
    }
}
function preview(p) {
    const ch = changeOf(p.requestId)
    requireRead(ch)
    const revision = revisionOf(ch.requestId)
    const checked = checkLines(ch, linesOf(ch.requestId), false)
    const conflicts = checked.conflicts.slice()
    if (number(ch.request.expectedOrderRevision) !== ch.so.revision)
        conflicts.unshift({
            code: "STALE_ORDER",
            message:
                "Order " +
                ch.so.orderId +
                " is at revision " +
                ch.so.revision +
                ", the proposal was made at revision " +
                number(ch.request.expectedOrderRevision)
        })
    // impl-sales P14: a commercial kind's effects (the total, tax, freight and credit) for the order's owner; to anyone who cannot apply
    // it, the reminder that the owner does
    const effects = ch.applied ? null : sales().effects(ch, checked, amountRead(ch))
    if (!ch.applied && !sales().mayApply(ch))
        conflicts.push({code: "FORBIDDEN", message: "The order's owner (Sales) decides and applies this kind"})
    let paidText = null
    if (hasAny(financePermissions)) {
        const paid = ec.resource.script("component://mr-mantle/service/mantle/order/OrderGroups.js").displayPayments(ch.so.orderId)
            .filter(row => ["PmntDelivered", "PmntConfirmed"].includes(row.statusId))
            .reduce((sum, row) => sum.add(toDecimal(row.amount ?? 0)), toDecimal(0))
        paidText = money(paid, ch.so.currencyUomId)
    }
    const holds = rows("mantle.order.OrderHoldReason", {orderId: ch.so.orderId})
        .filter(row => !row.releasedDate)
        .map(row => enumText(row.holdTypeEnumId))
    return {
        preview: {
            requestId: ch.requestId,
            orderId: ch.so.orderId,
            sourceRevision: revision,
            expectedOrderRevision: number(ch.request.expectedOrderRevision),
            orderRevision: ch.so.revision,
            lines: lineRowsOf(ch, checked),
            conflicts,
            blocked: conflicts.length > 0,
            heldText: holds.join(", "),
            paidText,
            amountsWithheld: !amountRead(ch),
            effects,
            partBeforeText: checked.partChange?.beforeText || "",
            partAfterText: checked.partChange?.afterText || "",
            rules: ruleRowsOf(ch, revision),
            previewVersion: ch.applied ? factsVersion(checked.lines.map(line => line.facts)) : checked.version
        }
    }
}
function findChanges(p) {
    // impl-sales P14: one order's changes for a Sales reader who sees it (OrderDetail's Changes); the organization's commercial ones
    // for a Sales manager or reader of the organization's orders
    const orderSeen = !blank(p.orderId) && !hasAny(readPermissions) && sales().seesOrder(p.orderId)
    const ownerKindsOnly = !hasAny(readPermissions) && !orderSeen && has(ownerListPermission)
    if (!hasAny(readPermissions) && !orderSeen && !ownerKindsOnly)
        denied(
            "PERMISSION_DENIED",
            readPermissions.concat(ownerListPermission).join(" or ") + " is required to read order changes"
        )
    const userScope = facilityScope.scope()
    let query = ec.entity
        .find(CHANGE_VIEW)
        .condition("requestTypeEnumId", changeType)
        .disableAuthz()
    if (!blank(p.orderId)) query = query.condition("orderId", p.orderId)
    if (!blank(p.caseRequestId)) query = query.condition("caseRequestId", p.caseRequestId)
    if (!blank(p.requestedByPartyId)) query = query.condition("filedByPartyId", p.requestedByPartyId)
    if (p.fromDate) query = query.condition("requestDate", "greater-equals", p.fromDate)
    if (p.thruDate) query = query.condition("requestDate", "less", p.thruDate)
    // impl-sales P14: by kind, or by who applies it (applied: Customer Service's cancel and substitute; owner: the commercial kinds)
    if (!blank(p.orderChangeKindEnumId)) query = query.condition("orderChangeKindEnumId", p.orderChangeKindEnumId)
    if (p.kindGroup === "applied") query = query.condition("orderChangeKindEnumId", "in", appliedKinds)
    else if (p.kindGroup === "owner" || ownerKindsOnly) query = query.condition("orderChangeKindEnumId", "not-in", appliedKinds)
    // the user's organizations' orders: their organization, read in the query
    const orgIds = userScope.organizationPartyIds
    const partyFilter = (roleTypeId, partyIds) =>
        Array.from(
            find(REQUEST_PARTY, {roleTypeId})
                .condition("partyId", "in", partyIds)
                .conditionDate("fromDate", "thruDate", null)
                .selectField("requestId")
                .distinct(true)
                .list()
        ).map(row => row.requestId)
    let ids = null
    const narrow = list => (ids = ids == null ? list : ids.filter(id => list.includes(id)))
    if (orgIds) query = query.condition("organizationPartyId", "in", orgIds.length ? orgIds : ["_NA_"])
    if (!blank(p.organizationPartyId)) query = query.condition("organizationPartyId", p.organizationPartyId)
    if (!blank(p.customerPartyId)) narrow(partyFilter("Customer", [p.customerPartyId]))
    if (!blank(p.approverUserId)) {
        const approvalIds = Array.from(
            find(DECISION, {decidedByUserId: p.approverUserId}).selectField("approvalId").distinct(true).list()
        ).map(row => row.approvalId)
        narrow(
            approvalIds.length
                ? Array.from(
                      find(APPROVAL, {approvalKindEnumId: kindId, recordEntityName: REQUEST})
                          .condition("approvalId", "in", approvalIds)
                          .selectField("recordId")
                          .distinct(true)
                          .list()
                  ).map(row => row.recordId)
                : []
        )
    }
    if (ids != null) {
        if (!ids.length) return lib.pageList([], p, "changeList")
        query = query.condition("requestId", "in", ids.slice(0, 2000))
    }
    const all = Array.from(query.orderBy("-requestDate").limit(500).list())
    const rowsOut = []
    for (const request of all) {
        let so
        try {
            so = orderOf(request.orderId, {scoped: true})
        } catch (error) {
            continue
        }
        const revision = revisionOf(request.requestId)
        const state = stateOf(request, so, revision)
        if (!blank(p.state) && p.state !== state) continue
        const decision =
            decisionsOf(request.requestId).find(row => !["ApvSuperseded", "ApvVoided"].includes(row.approval.statusId))
                ?.decision || null
        const lines = linesOf(request.requestId)
        const held = rows("mantle.order.OrderHoldReason", {orderId: so.orderId}).some(row => !row.releasedDate)
        rowsOut.push({
            requestId: request.requestId,
            orderId: so.orderId,
            orderRevision: so.revision,
            caseRequestId: request.caseRequestId || null,
            customerName: so.customerPartyIds.map(partyName).join(", "),
            kindText: enumText(request.orderChangeKindEnumId),
            linesText: lines
                .map(
                    ({item, orderItemSeqId}) =>
                        enumText(item.changeActionEnumId) +
                        " " +
                        (item.itemTypeEnumId
                            ? item.description
                            : quantityText(item.quantity) + " × " + productText(item.productId)) +
                        (orderItemSeqId ? " (line " + orderItemSeqId + ")" : "")
                )
                .join("; "),
            reason: request.description || "",
            requestedByName: partyName(request.filedByPartyId),
            requestedText: lib.dateText(request.requestDate),
            decidedText: decision ? enumText(decision.decisionEnumId) + " " + lib.dateText(decision.decisionDate) : "",
            approverName: decision?.decidedByPartyId ? partyName(decision.decidedByPartyId) : "",
            conflictText: state === "stale" ? "The order changed since" : held ? "The order is held" : "",
            state,
            stateText: stateTexts[state]
        })
    }
    return lib.pageList(rowsOut, p, "changeList")
}

// ===== the approval kind's hook =====
// answer#ApprovalKind (mantle.approval.ApprovalServices define#Kind) of OakOrderChange: the proposal's revision (revisionOf), its
// notice's words (OrderChangeApproval's message: the proposal, its order, revision, kind, customer, organization and filer, never
// an amount), self-approval where the organization's ServicePolicy allows it (orderChangeSelfApproval), and the default step's
// candidates: the holders of the kind's permission on the organization's staff (ORDER_CHANGE_APPROVE for cancel and substitute,
// SALES_APPROVE for the commercial kinds). Who filed or re-saved it are the record's contributors (ApprovalContributor). A change
// that meets the seller's order rules (rulesFor) has a step for each instead, decided by who decides the rule on an order.
function answerKind(p) {
    const requestId = p.recordId == null ? null : String(p.recordId)
    const request = records().read(requestId)
    switch (p.hookOperation) {
        case "kind":
            return {
                decidePermissionIds: ["SALES_APPROVE", "SALES_ORDER_APPROVE", "ORDER_APPROVE"],
                readPermissionIds: [],
                defaultRoleText: "Order change approver",
                roleTexts: {},
                ruleKindEnumId: "SapOrder",
                approvers: true,
                holdsPermission: true
            }
        case "revision":
            return {revision: requestId ? String(revisionOf(requestId)) : "0"}
        case "describe": {
            if (!request) return {label: "order change " + (requestId || ""), message: {}}
            const parts = request.orderId ? rows(PART, {orderId: request.orderId}) : []
            const customers = Array.from(new Set(parts.map(part => part.customerPartyId).filter(Boolean)))
            return {
                label: enumText(request.orderChangeKindEnumId).toLowerCase() + " change of order " + request.orderId,
                message: {
                    requestId,
                    orderId: request.orderId,
                    sourceRevision: revisionOf(requestId),
                    kindText: enumText(request.orderChangeKindEnumId),
                    customerName: customers.map(partyName).join(", "),
                    organizationName: partyName(request.organizationPartyId),
                    requestedByName: partyName(request.filedByPartyId)
                }
            }
        }
        case "facts": {
            const organizationPartyId = p.organizationPartyId || request?.organizationPartyId || null
            const policy = organizationPartyId ? cases().policyOf(organizationPartyId) : null
            const selfApprovalAllowed = policy?.orderChangeSelfApproval === "Y" ? "Y" : null
            const none = {matchedPolicies: [], excludedPartyIds: [], selfApprovalAllowed}
            if (!request?.orderId) return none
            const ch = changeOf(requestId, {scoped: false})
            const {requirements} = rulesFor(ch)
            if (!requirements.length) return none
            // who wrote the change decides a rule it meets only where the rule lets an author of the order decide it
            const filers = request.filedByPartyId
                ? rows("moqui.security.UserAccount", {partyId: request.filedByPartyId}).map(row => row.userId)
                : []
            const writers = filers.concat(engine().contributorsOf(REQUEST, requestId))
            return orderRules().changeRuleFacts(ch.so.order, requirements, writers)
        }
        case "approvers":
        case "mayDecide":
        case "holdsPermission":
            // the kind's own step goes to its candidates
            if (p.hookOperation !== "holdsPermission" && !p.approvalPolicyId)
                return p.hookOperation === "approvers" ? {candidateUserIds: null} : {mayDecide: false}
            return orderRules().changeRuleHook(p)
        case "candidates": {
            if (!request) return {candidatePartyIds: []}
            const at = ms(p.at) ?? ms(ec.user.nowTimestamp)
            return {
                candidatePartyIds: engine().holdersOf(
                    approvePermission(request.orderChangeKindEnumId),
                    p.organizationPartyId || request.organizationPartyId,
                    at
                )
            }
        }
        case "completed":
            // decide#OrderChange acts on the engine's answer itself
            return {}
    }
    throw new Error("Unknown approval hook operation " + p.hookOperation)
}

// impl-sales P14: what SalesOrderChanges.js uses of this module
const salesTools = {
    lineFacts: (orderId, orderItemSeqId) => lineFacts(orderId, orderItemSeqId),
    invoicesOf: shipmentId => packing().invoicesOf(shipmentId),
    draftOutsidePacks: facts => draftOutsidePacks(facts),
    storeApplied: (ch, lines, revision, printLines) => storeApplied(ch, lines, revision, printLines),
    clearNotices: requestId => clearNotices(requestId),
    // the approvals of the order's other open proposals no longer hold once its revision moves
    voidApproval: (requestId, reason) => engine().recordChanged(kindId, requestId, {always: true, voidApproved: true, reason}),
    linesOf: requestId => linesOf(requestId),
    goneText: (item, orderItemSeqId, orderId) => goneText(item, orderItemSeqId, orderId),
    workedOut: (so, item) => workedOut(so, item)
}
// work with artifact authorization off
function unfiltered(work) {
    const wasDisabled = ec.artifactExecution.disableAuthz()
    try {
        return work()
    } finally {
        if (!wasDisabled) ec.artifactExecution.enableAuthz()
    }
}
const operations = {
    save,
    propose,
    changeOptions,
    withdraw,
    get,
    preview,
    decide,
    approveMessage: p => decideMessage(p, "approve"),
    refuseMessage: p => decideMessage(p, "refuse"),
    apply,
    confirm,
    find: findChanges,
    answerKind
}
;({
    revisionOf,
    stateTexts,
    // P15: the Support app's customer read of its cancel request (CustomerOrders.js)
    lineFacts,
    linesOf,
    stateOf,
    changeOf,
    // why no change of an order's line is proposed as the order works it out itself, or null, for the lines a form offers
    workedOut: item => {
        const {orderId, orderPartSeqId} = item
        return workedOut({order: one(ORDER, {orderId}), parts: rows(PART, {orderId, orderPartSeqId})}, item)
    },
    // whether the user sees the amounts of an order's changes, for the files they are stored in
    readsAmounts: orderId =>
        unfiltered(() => {
            const access = ec.resource.script("component://mr-mantle/service/mantle/sales/SalesAccess.js")
            // or of a quote, who sees it in Sales
            return amountRead({applied: false, so: {orderId}}) || !!access.quoteOf(access.scope(), orderId)
        }),
    // the kinds an order's page offers to propose (OrderRecords.js)
    proposals,
    // a direct edit takes the same locks in the same order (SalesOrderEdits.js)
    // whether the user decides, or decided, a change by the seller's order rules, for the link to it
    isApprover: requestId =>
        unfiltered(() => {
            try {
                return isApprover(changeOf(requestId))
            } catch (error) {
                if (lib.reasonCode(error) === "RECORD_UNAVAILABLE") return false
                throw error
            }
        }),
    // each operation checks its own permission and organization, and reads and writes with artifact authorization off
    execute: (op, parameters) => {
        if (!operations[op]) throw new Error("Unknown order change operation " + op)
        return unfiltered(() => lib.refuseConflict(() => operations[op](parameters)))
    }
})
