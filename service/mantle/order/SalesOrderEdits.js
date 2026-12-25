// The edits of a sales order by one who may change it (SalesOrderServices.xml): its lines, header, delivery, facility, payments and
// promotion codes, and its cancel, for a direct order's draft and for an order placed, processing or held. An approved, sent or
// completed order or part, one on hold that was approved or sent before it, and a line on a shipment, billed or returned change only by
// a proposed change (OrderChanges.js).
//
// - Who: SalesAccess.js requireEditableOrder, the order's editor in Sales or at the order desk (SALES_ORDER_EDIT).
// - Every edit runs in one frame (open, finish): the order's shipments, parts and header locked in Warehouse's lock order, so a pick,
//   a pack, an approval or another edit is either seen by the checks or waits; the revision the user read (REVISION_CHANGED when
//   another edit came first: the second is refused, never merged); the status; the line's quantities (OrderFacts.js); then the native
//   services, which keep the taxes, promotions, totals and reservations.
// - A change of what is sold, its price or its delivery (commercial) always moves the order's revision, so an approval or a proposal
//   made before it no longer counts. A part whose total rose is checked against the customer's credit, on hold too: a release of its
//   credit hold covers no more than the exposure it was given at.
// - Payments: an edit of the order never authorizes, captures or voids one. An editor adds one, changes one not authorized yet and
//   sends one to its gateway for authorization; a gateway that takes the money at once, a capture, a void and a refund stay with
//   PAYMENT_EDIT. The order's payments never come to more than its total.
// - The refusals (orderRefusal, linesRefusal, lineRefusal, deliveryRefusal, paymentRefusal...) answer {code, message} or null, so the
//   order record (OrderRecords.js) says why an action is not open now in the words the service would refuse it with.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const salesAccess = ec.resource.script("component://mr-mantle/service/mantle/sales/SalesAccess.js")
const orderFacts = ec.resource.script("component://mr-mantle/service/mantle/order/OrderFacts.js")
const {taxTypes} = ec.resource.script("component://mr-mantle/service/mantle/order/OrderItemKinds.js")
const salesOrders = ec.resource.script("component://mr-mantle/service/mantle/order/SalesOrders.js")
const changes = () => ec.resource.script("component://mr-mantle/service/mantle/order/OrderChanges.js")
const orderChangeRules = () => ec.resource.script("component://mr-mantle/service/mantle/order/SalesOrderChanges.js")
const quotes = () => ec.resource.script("component://mr-mantle/service/mantle/order/SalesQuotes.js")
const salesApprovals = () => ec.resource.script("component://mr-mantle/service/mantle/order/SalesApprovals.js")
const shipmentRecords = () => ec.resource.script("component://mr-mantle/service/mantle/shipment/ShipmentRecords.js")
const approvedOrders = () => ec.resource.script("component://mr-mantle/service/mantle/order/ApprovedOrders.js")
const orderParts = () => ec.resource.script("component://mr-mantle/service/mantle/order/OrderParts.js")
const orderNotes = () => ec.resource.script("component://mr-mantle/service/mantle/order/OrderNotes.js")
const cardEntries = () => ec.resource.script("component://mr-mantle/service/mantle/account/CardEntries.js")
const paymentRuns = () => ec.resource.script("component://mr-mantle/service/mantle/account/PaymentRuns.js")
const gatewaySends = () => ec.resource.script("component://mr-mantle/service/mantle/account/GatewaySends.js")
const {find, one, rows, denied, call, ms, access} = lib
const {
    blank,
    textOrNull: text,
    yes: flag,
    rowsIn,
    statusText,
    quantityText
} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const L = value => ec.l10n.localize(value)

const ORDER = "mantle.order.OrderHeader"
const PART = "mantle.order.OrderPart"
const ITEM = "mantle.order.OrderItem"
const PAYMENT = "mantle.account.payment.Payment"
const PROMO = "mantle.order.OrderPromoCode"
const ORDERS = "mantle.order.OrderServices."
const editableStatuses = ["OrderPlaced", "OrderProcessing", "OrderHold"]
const {approvedStatuses} = orderFacts
const changeablePayments = ["PmntProposed", "PmntPromised"]
const authorizablePayments = changeablePayments.concat("PmntDeclined")
const newLineCap = 100

const refusal = (code, message) => ({code, message})
const refuse = found => {
    if (found) denied(found.code, found.message)
}
const moneyText = (value, currencyUomId) => ec.l10n.formatCurrency(lib.money(value, currencyUomId), currencyUomId)
// Of these fields the ones a call names: one it leaves out stays as it is, and null or a blank clears one that may be empty.
const given = (p, names) => names.filter(name => name in p && p[name] !== undefined)

// ===== what may be changed now =====
// Every refusal below starts from the status the order, and its part, counts as (OrderFacts.js standingStatus): a held one that was
// approved or sent before its hold is refused as an approved one, with what may be done instead.
const byProposal = "propose a change of it"
// Whether what counts as this status is settled, and changes by a proposal: approved or sent, or in processing where a seller of the
// order has the approval setting on, as an order in processing can be billed over REST (create#EntireOrderPartInvoice) and bought
// from a supplier (DropShip.js route) before anyone approves it.
const settled = (facts, standing) =>
    approvedStatuses.includes(standing) || (standing === "OrderProcessing" && salesOrders.gatedParts(facts.parts).length > 0)
function statusRefusal(facts, code, name, {statusId}, standing, instead) {
    const proposed = settled(facts, standing)
    const before = approvedStatuses.includes(standing) ? "approved" : "in processing"
    const state =
        proposed && statusId === "OrderHold"
            ? " was " + before + " before its hold"
            : " is " + salesOrders.orderText(statusId, {orderId: facts.orderId})
    return refusal(code, name + state + (proposed ? "; " + instead : " and takes no change"))
}
// The order itself: a direct order's draft, or placed, processing or held.
function orderRefusal(facts, instead = byProposal) {
    const {order} = facts
    const standing = orderFacts.standingStatus(facts)
    if ((editableStatuses.includes(standing) && !settled(facts, standing)) || salesOrders.isDirectDraft({order})) return null
    const code = approvedStatuses.includes(standing) ? "ORDER_APPROVED" : "ORDER_NOT_EDITABLE"
    return statusRefusal(facts, code, "Order " + facts.orderId, order, standing, instead)
}
function partRefusal(facts, part, instead = byProposal) {
    const refused = orderRefusal(facts, instead)
    const standing = orderFacts.standingStatus(facts, part)
    if (refused || (editableStatuses.concat("OrderOpen").includes(standing) && !settled(facts, standing))) return refused
    const name = "Part " + part.orderPartSeqId + " of order " + facts.orderId
    return statusRefusal(facts, "PART_NOT_EDITABLE", name, part, standing, instead)
}
const itemsOfPart = (facts, part) => facts.items.filter(item => item.orderPartSeqId === part.orderPartSeqId)
// What a part's lines come to (its products, promotions, tax and shipping): not once any of it is on an invoice, as its tax and
// promotions are then no longer worked out (handle#OrderMajorChange).
function linesRefusal(facts, part) {
    const refused = partRefusal(facts, part)
    if (refused) return refused
    const seqIds = itemsOfPart(facts, part).map(item => item.orderItemSeqId)
    return facts.billings.some(row => seqIds.includes(row.orderItemSeqId))
        ? refusal(
              "PART_BILLED",
              "Part " + part.orderPartSeqId + " of order " + facts.orderId + " is on an invoice; propose a change"
          )
        : null
}
// One line: nothing of it shipped, picked or packed, billed or returned.
function lineRefusal(line) {
    const at = "Line " + line.orderItemSeqId
    if (line.item.isPromo === "Y") return refusal("PROMOTION_LINE", at + " is a promotion's and follows it")
    if (line.shipped > 0)
        return refusal(
            "ALREADY_SHIPPED",
            at + " has " + quantityText(line.inLineUnit(line.shipped)) + " shipped; propose a change or make a return"
        )
    if (line.picked > 0 || line.issued > 0)
        return refusal("ACTIVE_PICK", at + " is picked for a shipment; propose a change once Warehouse puts it back")
    if (line.billedFinal + line.billedInProcess > 0)
        return refusal(
            "BILLING_CONFLICT",
            at + " has " + quantityText(line.billedFinal + line.billedInProcess) + " on an invoice; propose a change"
        )
    if (line.returned > 0)
        return refusal(
            "ALREADY_RETURNED",
            at + " has " + quantityText(line.inLineUnit(line.returned)) + " on a return and takes no change"
        )
    return null
}
// A line worked out from the others, which goes each time they are: no change of it is proposed.
function workedOutRefusal(facts, part, item) {
    const at = "Line " + item.orderItemSeqId
    if (item.isPromo === "Y") return refusal("PROMOTION_LINE", at + " is a promotion's and follows it")
    if (taxTypes.includes(item.itemTypeEnumId)) return refusal("TAX_CALCULATED", at + " is tax, which is worked out again")
    return part && shippingRefusal(facts, part, item.itemTypeEnumId)
}
// A store order's shipping charge is worked out from its method (calculate#OrderPartShipping), unless its part turns that off.
function shippingRefusal(facts, part, itemTypeEnumId) {
    if (itemTypeEnumId !== "ItemShipping" || !facts.order.productStoreId || part.disableShippingCalc === "Y") return null
    return refusal("SHIPPING_CALCULATED", "The store works out the shipping charge; change the shipment method")
}
const onShipment = line => line.sources.length > 0
// A line's description and required-by date, which a shipment being planned does not follow.
const lineDetailsRefusal = (facts, part, line) => lineRefusal(line) || shippingRefusal(facts, part, line.item.itemTypeEnumId)
// A line's quantity, unit and price: not once it is on a shipment, which follows its quantity and is packed whatever the order's
// status.
function changeLineRefusal(facts, part, line) {
    const refused = lineDetailsRefusal(facts, part, line)
    if (refused || !onShipment(line)) return refused
    return refusal(
        "LINE_ON_SHIPMENT",
        "Line " + line.orderItemSeqId + " is on shipment " + line.sources[0].shipmentId + "; propose a change of it"
    )
}
// A line that another record names stays on the order: its stock reservations are in the stock history, and a shipment, an invoice,
// a return or a case names it even once it is cancelled.
function deleteRefusal(facts, line) {
    const refused = lineRefusal(line)
    if (refused) return refused
    const at = "Line " + line.orderItemSeqId
    if (onShipment(line))
        return refusal(
            "LINE_ON_SHIPMENT",
            at + " is on shipment " + line.sources[0].shipmentId + "; cancel what is left of it instead"
        )
    return facts.recordedLines.has(line.orderItemSeqId)
        ? refusal("LINE_RECORDED", at + " has reserved stock or is named by another record; cancel what is left of it instead")
        : null
}
function closeRefusal(line) {
    const refused = lineRefusal(line)
    if (refused) return refused
    if (!line.productId) return refusal("ITEM_TYPE_INVALID", "Line " + line.orderItemSeqId + " is a charge; delete it instead")
    return line.quantity > 0
        ? null
        : refusal("NOTHING_TO_CANCEL", "Line " + line.orderItemSeqId + " has no quantity left to cancel")
}
// Where and how a part ships, and its terms: not once it is on a shipment or an invoice.
function deliveryRefusal(facts, part) {
    const refused = linesRefusal(facts, part)
    if (refused) return refused
    for (const item of itemsOfPart(facts, part)) {
        const line = facts.lines.get(String(item.orderItemSeqId))
        if (line.issued > 0 || onShipment(line))
            return refusal(
                "PART_ON_SHIPMENT",
                "Part " +
                    part.orderPartSeqId +
                    " of order " +
                    facts.orderId +
                    " is on shipment " +
                    (line.sources[0]?.shipmentId || "") +
                    "; propose a change of its delivery"
            )
    }
    return null
}
// Lines moved to another part, or a line moved into one: where neither part's delivery is settled, and no hold is on the part alone,
// which a line would leave behind or come under.
function movePartRefusal(facts, part) {
    const refused = deliveryRefusal(facts, part)
    if (refused) return refused
    return orderFacts.openHolds(facts).some(row => row.orderPartSeqId === part.orderPartSeqId)
        ? refusal("PART_ON_HOLD", "Part " + part.orderPartSeqId + " of order " + facts.orderId + " is on hold; release it first")
        : null
}
// One line of such a part: its own, not a promotion's, the store's shipping charge, or one a supplier ships by its purchase order.
function moveLineRefusal(facts, part, line) {
    const refused = orderFacts.cancelledWhole(line.item)
        ? refusal("LINE_CANCELLED", "Line " + line.orderItemSeqId + " is cancelled")
        : lineDetailsRefusal(facts, part, line)
    if (refused || !facts.dropShipped.has(line.orderItemSeqId)) return refused
    return refusal(
        "LINE_DROP_SHIPPED",
        "Line " + line.orderItemSeqId + " is on a purchase order the supplier ships to the customer; it stays in its part"
    )
}
// Where a part ships from, which no proposed change covers: not once stock of the order is reserved or on a shipment.
function facilityRefusal(facts, part) {
    const refused = partRefusal(facts, part, "a proposed change does not cover where it ships from, Warehouse moves it")
    if (refused || !(facts.reservations.length || facts.sources.length)) return refused
    return refusal("FACILITY_LOCKED", "Stock of order " + facts.orderId + " is reserved or shipped; Warehouse moves it")
}
// The order's promotion codes: a store's order, no part of it billed and no line of it shipped or picked.
function promoRefusal(facts) {
    if (!facts.order.productStoreId) return refusal("PROMO_STORE_ONLY", "Promotion codes apply to a store's order")
    for (const part of facts.parts) {
        const refused = linesRefusal(facts, part)
        if (refused) return refused
    }
    const moved = Array.from(facts.lines.values()).find(line => line.issued > 0 || line.picked > 0 || line.returned > 0)
    return moved ? lineRefusal(moved) : null
}
// The whole order: every part of it still to be cancelled, and every line.
function cancelRefusal(facts) {
    const refused = orderRefusal(facts)
    if (refused) return refused
    for (const part of facts.parts) {
        const partRefused = part.statusId === "OrderCancelled" ? null : partRefusal(facts, part)
        if (partRefused) return partRefused
    }
    for (const line of facts.lines.values()) {
        const moved = line.item.isPromo === "Y" ? null : lineRefusal(line)
        if (moved) return moved
    }
    return null
}
// What is left of an order (cancel#SalesOrderRemainder), by its open lines' parts. Sales closes the rest of an approved order at once,
// when some of it has shipped; before that it is the whole order, whose cancel is proposed. The order desk always proposes it, and so
// does everyone for an order or a part held after its approval.
function remainderRefusal(facts, orderDesk) {
    const shipped = Array.from(facts.lines.values()).some(line => line.shipped > 0)
    const proposed = (row, standing) => settled(facts, standing) && (orderDesk || !shipped || row.statusId === "OrderHold")
    if (proposed(facts.order, orderFacts.standingStatus(facts))) return orderRefusal(facts)
    const open = facts.parts.filter(part =>
        itemsOfPart(facts, part).some(item => item.productId && facts.lines.get(String(item.orderItemSeqId)).open > 0)
    )
    const approved = open.find(part => proposed(part, orderFacts.standingStatus(facts, part)))
    return approved ? partRefusal(facts, approved) : null
}
// The order's payments: what is left to pay for, and whether one may be changed or authorized.
// What the order still needs beyond its live payments, below zero when they come to more.
const remainingOf = facts => toDecimal(facts.order.grandTotal ?? 0).subtract(orderFacts.paymentTotals(facts.payments).live)
function addPaymentRefusal(facts) {
    const refused = orderRefusal(facts)
    if (refused || remainingOf(facts).compare(0) > 0) return refused
    return refusal("NOTHING_DUE", "The payments of order " + facts.orderId + " cover its total")
}
function paymentRefusal(facts, payment, statuses) {
    const part = facts.parts.find(row => row.orderPartSeqId === payment.orderPartSeqId)
    const refused = part ? partRefusal(facts, part) : orderRefusal(facts)
    if (refused) return refused
    if (payment.isGroupPayment === "Y")
        return refusal("GROUP_PAYMENT", "The payment is shared with the other orders of its checkout")
    return statuses.includes(payment.statusId)
        ? null
        : refusal("PAYMENT_NOT_EDITABLE", "Payment " + payment.paymentId + " is " + statusText(payment.statusId))
}
// A payment its gateway has not answered stays as it was sent, and is not sent again (GatewaySends.js).
function unansweredRefusal(payment) {
    const why = gatewaySends().unanswered(payment)
    return why && refusal(why.reasonCode, why.message)
}
const changePaymentRefusal = (facts, payment) => paymentRefusal(facts, payment, changeablePayments) || unansweredRefusal(payment)
// The gateway a payment is authorized at (authorize#StorePayment, authorize#SinglePayment): its method's, its own, its store's for
// the instrument, else the local one for a financial account.
function gatewayOf(facts, payment) {
    const method = payment.paymentMethodId
        ? one("mantle.account.method.PaymentMethod", {paymentMethodId: payment.paymentMethodId})
        : null
    const paymentGatewayConfigId =
        method?.paymentGatewayConfigId ||
        payment.paymentGatewayConfigId ||
        (facts.order.productStoreId && payment.paymentInstrumentEnumId
            ? one("mantle.product.store.ProductStorePaymentGateway", {
                  productStoreId: facts.order.productStoreId,
                  paymentInstrumentEnumId: payment.paymentInstrumentEnumId
              })?.paymentGatewayConfigId
            : null) ||
        (payment.paymentInstrumentEnumId === "PiFinancialAccount" ? "FinancialAccountLocal" : null)
    return paymentGatewayConfigId ? one("mantle.account.method.PaymentGatewayConfig", {paymentGatewayConfigId}) : null
}
function authorizeRefusal(facts, payment) {
    const refused = paymentRefusal(facts, payment, authorizablePayments)
    if (refused) return refused
    // placing a draft authorizes its payments (place#Order)
    if (!editableStatuses.includes(facts.order.statusId))
        return refusal("ORDER_NOT_PLACED", "The payments of a draft are authorized when it is placed")
    if (!payment.paymentMethodId && !payment.finAccountId)
        return refusal("PAYMENT_METHOD_REQUIRED", "Payment " + payment.paymentId + " has no payment method to authorize")
    // an approval that is not recorded yet is what authorizing it answers
    const notAnswered = gatewaySends().approved(payment.paymentId) ? null : unansweredRefusal(payment)
    if (notAnswered) return notAnswered
    if (gatewaySends().takenThere(payment))
        return refusal(
            "GATEWAY_TAKEN_OTHER",
            "The gateway took money for payment " + payment.paymentId + " that is not recorded here; Accounting settles it"
        )
    // one declined on the customer's payment page is closed (authorize#OrderPayments)
    if (
        payment.statusId === "PmntDeclined" &&
        rows("mantle.account.payment.PortalPaymentAttempt", {paymentId: payment.paymentId}).some(row => row.settledDate)
    )
        return refusal(
            "PAYMENT_ATTEMPT",
            "Payment " + payment.paymentId + " was made on the customer's payment page; add a new one"
        )
    // the payments authorized, taken or promised never come to more than the total: a declined one counts again once it is sent
    if (orderFacts.exceedsOrder(facts.order, facts.payments, payment.paymentId))
        return refusal(
            "PAYMENT_EXCEEDS_ORDER",
            "With payment " + payment.paymentId + " the payments of order " + facts.orderId + " come to more than its total"
        )
    const authorizeServiceName = gatewayOf(facts, payment)?.authorizeServiceName
    if (!authorizeServiceName) return refusal("GATEWAY_UNAVAILABLE", "No payment gateway authorizes payment " + payment.paymentId)
    // a sale takes the money at once: a capture
    if (authorizeServiceName.includes("authorizeAndCapture") && !access.has("PAYMENT_EDIT"))
        return refusal("CAPTURE_DENIED", "The gateway takes the money at once, which needs PAYMENT_EDIT")
    return null
}

// ===== the frame of an edit =====
// The order the caller changes, under its locks at the revision they read, unless refusalOf refuses it: {userScope, orderId,
// organizationPartyId, facts, revision, partTotals}.
function open(p, refusalOf = orderRefusal) {
    const userScope = salesAccess.scope()
    const {order: seen, organizationPartyId} = salesAccess.requireEditableOrder(userScope, text(p.orderId))
    const orderId = seen.orderId
    changes().lockShipmentsOf(orderId)
    const order = find(ORDER, {orderId}).forUpdate(true).one()
    salesOrders.requireRevision(order, p.orderRevision)
    const facts = orderFacts.factsOf(orderId)
    refuse(refusalOf(facts))
    return {
        userScope,
        orderId,
        organizationPartyId,
        facts,
        revision: salesOrders.revisionOf(order),
        partTotals: new Map(facts.parts.map(part => [part.orderPartSeqId, toDecimal(part.partTotal ?? 0)]))
    }
}
// The part an edit is for: the one named, else the order's only live one.
function partOf(edit, orderPartSeqId) {
    const {parts} = edit.facts
    if (blank(orderPartSeqId) && (parts.length === 1 || orderFacts.liveParts(parts).length === 1)) return firstPart(parts)
    const part = parts.find(row => row.orderPartSeqId === String(orderPartSeqId ?? ""))
    if (!part) denied("PART_REQUIRED", "Choose the part of order " + edit.facts.orderId)
    return part
}
const firstPart = parts => orderFacts.liveParts(parts)[0] || parts[0]
// The line an edit is for, with its part.
function lineOf(edit, orderItemSeqId, orderPartSeqId) {
    const item = quotes().lineOf(edit.facts, orderItemSeqId)
    if (!blank(orderPartSeqId) && item.orderPartSeqId !== String(orderPartSeqId))
        denied("ITEM_UNAVAILABLE", "Line " + item.orderItemSeqId + " is not in part " + orderPartSeqId)
    const part = partOf(edit, item.orderPartSeqId)
    refuse(linesRefusal(edit.facts, part))
    return {line: edit.facts.lines.get(String(item.orderItemSeqId)), part}
}
// The end of an edit. A commercial one moves the revision when its writes did not, checks the credit of each part placed or
// processing, or that a hold returns to that, whose total rose, and makes its editor one of those who may not approve the order. A
// move of lines, which raises one part by what another loses, is checked only when the order's total rose.
function finish(edit, commercial, extra, moved = false) {
    const {orderId} = edit
    let order = one(ORDER, {orderId})
    if (commercial) {
        if (salesOrders.revisionOf(order) === edit.revision) call(ORDERS + "increment#OrderRevision", {orderId})
        const after = orderFacts.factsOf(orderId)
        const rose = !moved || toDecimal(order.grandTotal ?? 0).compare(edit.facts.order.grandTotal ?? 0) > 0
        for (const part of rose ? after.parts : [])
            if (
                ["OrderPlaced", "OrderProcessing"].includes(orderFacts.standingStatus(after, part)) &&
                toDecimal(part.partTotal ?? 0).compare(edit.partTotals.get(part.orderPartSeqId) ?? 0) > 0
            )
                call("mantle.account.CreditServices.evaluate#OrderCredit", {
                    orderId,
                    orderPartSeqId: part.orderPartSeqId,
                    placeHold: true,
                    forEdit: true
                })
        order = one(ORDER, {orderId})
        approvedOrders().recordAuthor(order, after.parts)
        // what its payments have left over now pays its unpaid invoices
        ec.resource
            .script("component://mr-mantle/service/mantle/account/OrderSettlement.js")
            .settleLater(orderId, "Order " + orderId + " was changed")
    }
    return Object.assign({orderId, orderRevision: salesOrders.revisionOf(order), statusId: order.statusId}, extra)
}
// Several writes as one change of a part, or of each part given: its promotions, shipping and tax worked out once, after them all,
// unless the part is cancelled by then.
function asOneChange(edit, parts, work) {
    const {orderId} = edit
    const partSeqIds = [].concat(parts).map(part => part.orderPartSeqId)
    const shared = ec.context.sharedMap,
        keys = partSeqIds.map(orderPartSeqId => "OrderMajorChange" + orderId + orderPartSeqId)
    for (const key of keys) shared[key] = true
    let out
    try {
        out = work()
    } finally {
        for (const key of keys) delete shared[key]
    }
    for (const orderPartSeqId of partSeqIds)
        if (one(PART, {orderId, orderPartSeqId}).statusId !== "OrderCancelled")
            call(ORDERS + "handle#OrderMajorChange", {orderId, orderPartSeqId})
    return out
}

// ===== lines =====
const targetOf = (edit, part) => ({
    order: edit.facts.order,
    part,
    organizationPartyId: edit.organizationPartyId,
    customerPartyId: part.customerPartyId,
    placed: !salesOrders.isDirectDraft(edit.facts)
})
// Whether a change of a line leaves its quantity, unit and price as they are.
const detailsOnly = (item, p) =>
    blank(p.unitAmount) &&
    !flag(p.freeLine) &&
    !flag(p.useCalculatedPrice) &&
    (blank(p.quantity) || Number(String(p.quantity)) === Number(String(item.quantity ?? 1))) &&
    (blank(p.quantityUomId) || text(p.quantityUomId) === item.quantityUomId)
// store#SalesOrderLine: a line changed, or a new one on the part named (SalesQuotes.js writeLine).
function storeLine(p) {
    const edit = open(p)
    let part
    if (blank(p.orderItemSeqId)) {
        part = partOf(edit, p.orderPartSeqId)
        refuse(linesRefusal(edit.facts, part) || shippingRefusal(edit.facts, part, text(p.itemTypeEnumId)))
    } else {
        const found = lineOf(edit, p.orderItemSeqId, p.orderPartSeqId)
        part = found.part
        if (found.line.productId && given(p, ["quantity"]).length && blank(p.quantity))
            denied("QUANTITY_REQUIRED", "Give a quantity; to take the line off the order, remove it or cancel what is left")
        const refusalOf = detailsOnly(found.line.item, p) ? lineDetailsRefusal : changeLineRefusal
        refuse(refusalOf(edit.facts, part, found.line))
    }
    const cleared = given(p, ["requiredByDate", "itemDescription"]).filter(name => blank(p[name]))
    const {orderItemSeqId} = quotes().writeLine(edit.userScope, targetOf(edit, part), p, cleared)
    if (!blank(p.orderItemSeqId)) {
        const {item} = edit.facts.lines.get(orderItemSeqId)
        const {quantity} = one(ITEM, {orderId: edit.orderId, orderItemSeqId})
        const quantityCancelled = orderFacts.cancelledAfter(item, quantity)
        if (quantityCancelled) call("update#" + ITEM, {orderId: edit.orderId, orderItemSeqId, quantityCancelled})
    }
    return finish(edit, true, {orderItemSeqId})
}
// add#SalesOrderLines: several product lines as one change, all or none.
function addLines(p) {
    const edit = open(p)
    const part = partOf(edit, p.orderPartSeqId)
    refuse(linesRefusal(edit.facts, part))
    const lines = Array.from(p.lines || []).filter(line => !blank(line?.productId))
    if (!lines.length) denied("LINES_REQUIRED", "Choose at least one product")
    if (lines.length > newLineCap) denied("TOO_MANY_LINES", "Add at most " + newLineCap + " lines at a time")
    const target = targetOf(edit, part)
    const orderItemSeqIds = asOneChange(edit, part, () =>
        lines.map((line, index) => {
            const values = Object.assign({orderId: edit.orderId}, lib.pick(line, newLineFields))
            try {
                return quotes().writeLine(edit.userScope, target, values).orderItemSeqId
            } catch (error) {
                const code = lib.reasonCode(error)
                if (!code) throw error
                const said = String(error.message).replace(/^Error: /, "")
                const message = said.startsWith(code + ": ") ? said.slice(code.length + 2) : said
                ec.message.clearErrors()
                return denied(code, "Item " + (index + 1) + " (" + line.productId + "): " + message)
            }
        })
    )
    return finish(edit, true, {orderItemSeqIds})
}
const newLineFields = [
    "productId",
    "quantity",
    "quantityUomId",
    "itemDescription",
    "requiredByDate",
    "unitAmount",
    "overrideReason",
    "freeLine"
]
// delete#SalesOrderLine: the line and its tax and discount lines removed.
function deleteLine(p) {
    const edit = open(p)
    const {line, part} = lineOf(edit, p.orderItemSeqId)
    refuse(deleteRefusal(edit.facts, line) || shippingRefusal(edit.facts, part, line.item.itemTypeEnumId))
    call(ORDERS + "delete#OrderItem", {orderId: edit.orderId, orderItemSeqId: line.orderItemSeqId})
    return finish(edit, true)
}
// close#SalesOrderLine: the line kept with all of its quantity cancelled; the last open line closed cancels the order.
function closeLine(p) {
    const edit = open(p)
    const {line} = lineOf(edit, p.orderItemSeqId)
    refuse(closeRefusal(line))
    if (salesOrders.isDirectDraft(edit.facts)) denied("ORDER_NOT_PLACED", "Delete the line of a draft instead")
    salesOrders.cancelLine(edit.orderId, line.orderItemSeqId)
    return finish(edit, true)
}

// ===== header and delivery =====
function dateOf(value, label) {
    if (blank(value)) return null
    const millis = ms(value)
    if (!Number.isFinite(millis)) denied("DATE_INVALID", label + " is not a date")
    return new Date(millis)
}
// The values given that differ from the row's, "" clearing one.
const changedIn = (row, values) =>
    Object.fromEntries(
        Object.entries(values).filter(([name, value]) => {
            const from = row[name],
                time = value instanceof Date
            return time ? ms(from) !== value.getTime() : String(value ?? "") !== String(from ?? "")
        })
    )
// The changed fields of a part written, as a person's change of it is checked (OrderNotes.js requirePartChange).
function writePart(edit, part, values) {
    const changed = changedIn(part, values)
    if (!Object.keys(changed).length) return false
    const key = {orderId: edit.orderId, orderPartSeqId: part.orderPartSeqId}
    orderNotes().requirePartChange(edit.orderId, part.orderPartSeqId, changed)
    call("update#" + PART, Object.assign(changed, key))
    return true
}
// update#SalesOrder: the order's name, and its customer reference and settlement term (on the part named, else on each part).
function updateOrder(p) {
    const edit = open(p)
    const {facts} = edit
    const asked = given(p, ["orderName", "otherPartyOrderId", "settlementTermId"])
    const terms = asked.includes("settlementTermId")
    if (
        !blank(p.settlementTermId) &&
        !one("mantle.account.invoice.SettlementTerm", {settlementTermId: String(p.settlementTermId)})
    )
        denied("TERM_INVALID", "Choose a settlement term")
    if (asked.includes("orderName") && (text(p.orderName) || "") !== (facts.order.orderName || ""))
        call(ORDERS + "update#OrderHeader", {orderId: edit.orderId, orderName: text(p.orderName) || ""})
    let commercial = false
    for (const part of blank(p.orderPartSeqId) ? facts.parts : [partOf(edit, p.orderPartSeqId)]) {
        const values = {}
        if (asked.includes("otherPartyOrderId")) values.otherPartyOrderId = text(p.otherPartyOrderId)
        if (terms) values.settlementTermId = text(p.settlementTermId)
        if (!Object.keys(values).length) continue
        const newTerm = terms && (part.settlementTermId || "") !== (values.settlementTermId || "")
        refuse(newTerm ? linesRefusal(facts, part) : partRefusal(facts, part))
        writePart(edit, part, values)
        commercial = commercial || newTerm
    }
    return finish(edit, commercial)
}
const shipToFields = ["postalContactMechId", "telecomContactMechId", "carrierPartyId", "shipmentMethodEnumId"]
const dateFields = {
    shipAfterDate: "Ship after",
    shipBeforeDate: "Ship by",
    estimatedShipDate: "Estimated ship date",
    estimatedDeliveryDate: "Estimated delivery"
}
const noteFields = ["shippingInstructions", "giftMessage", "isGift", "maySplit", "signatureRequiredEnumId"]
// A part's place in line for short stock (reReserve#Assets, the shipment's priority), 1 the first and 9 the last; blank is the usual 5.
function priorityOf(value) {
    const priority = blank(value) ? 5 : Number(String(value))
    if (!Number.isInteger(priority) || priority < 1 || priority > 9)
        denied("PRIORITY_INVALID", "Give a priority from 1, first in line for short stock, to 9")
    return priority
}
// update#SalesOrderPart: where, how and when a part ships: a current address of its customer or a new one (address: the postal
// fields and a phone number, no other contact of the customer), the carrier and method, the dates, its priority, instructions and
// gift.
function updatePart(p) {
    const edit = open(p)
    const part = partOf(edit, p.orderPartSeqId)
    refuse(partRefusal(edit.facts, part))
    return finish(edit, writeDelivery(edit, part, p), {orderPartSeqId: part.orderPartSeqId})
}
// The delivery given written to a part: whether its address, phone, carrier or method changed.
function writeDelivery(edit, part, p) {
    const {facts} = edit
    const values = {}
    for (const name of given(p, shipToFields.concat(noteFields))) values[name] = text(p[name])
    if (given(p, ["carrierAndShipmentMethod"]).length) {
        const [carrierPartyId, shipmentMethodEnumId] = String(p.carrierAndShipmentMethod ?? "").split(":")
        Object.assign(values, {carrierPartyId: carrierPartyId || null, shipmentMethodEnumId: shipmentMethodEnumId || null})
    }
    for (const name of given(p, Object.keys(dateFields))) values[name] = dateOf(p[name], dateFields[name])
    if (given(p, ["priority"]).length) values.priority = priorityOf(p.priority)
    const next = Object.assign({}, lib.map(part), values)
    if (next.shipAfterDate && next.shipBeforeDate && ms(next.shipBeforeDate) < ms(next.shipAfterDate))
        denied("DATE_INVALID", "Ship by is before ship after")
    const address = p.address && Object.values(p.address).some(value => !blank(value)) ? Object.assign({}, p.address) : null
    const shipTo = Object.keys(changedIn(part, values)).filter(name => shipToFields.includes(name))
    if (shipTo.length || address) refuse(deliveryRefusal(facts, part))
    const rules = orderChangeRules()
    if (shipTo.includes("postalContactMechId")) rules.requireCustomerAddress(part, values.postalContactMechId)
    if (shipTo.includes("telecomContactMechId") && values.telecomContactMechId) requirePhone(part, values.telecomContactMechId)
    // the method, with its carrier, may be left open until the part ships; the address stays one of the customer's
    if (shipTo.includes("shipmentMethodEnumId") && values.shipmentMethodEnumId) rules.requireMethod(values.shipmentMethodEnumId)
    if (shipTo.includes("carrierPartyId") && values.carrierPartyId) rules.requireCarrier(values.carrierPartyId)
    if (address) {
        const {extras} = ec.resource.script("component://mr-mantle/service/mantle/party/PartyNotes.js").shipToContact(address, [])
        if (extras.length || address.partyId || address.postalContactMechId)
            denied("ADDRESS_INVALID", "A new ship-to address takes an address and a phone number only")
        if (blank(address.address1) || blank(address.city)) denied("ADDRESS_REQUIRED", "Give the address and city")
        orderNotes().execute("storePartAddress", {
            orderId: edit.orderId,
            orderPartSeqId: part.orderPartSeqId,
            contactInfo: address
        })
    }
    writePart(edit, part, values)
    return shipTo.length > 0 || !!address
}
// move#SalesOrderLines: lines of one part moved whole to another part of the order, or to a new one of the same seller and customer
// for another delivery. What was written for the first parcel (its instructions and gift) stays with it. The last line moved cancels
// the part it leaves, and its shipping and tax, when entered by hand, go with the lines. Stock reserved for a line stays reserved, as
// both parts ship from one place. Nothing is authorized or voided: the payment still to be sent follows its part's total, and a part
// that has none gets one like it for what the order still needs.
const newPartFields = ["postalContactMechId", "telecomContactMechId", "address", "carrierAndShipmentMethod"].concat(
    Object.keys(dateFields)
)
function moveLines(p) {
    const edit = open(p)
    const {orderId, facts} = edit
    const seqIds = [...new Set(Array.from(p.orderItemSeqIds || []).map(String))]
    if (!seqIds.length) denied("LINES_REQUIRED", "Choose the lines to move")
    const lines = seqIds.map(id => facts.lines.get(quotes().lineOf(facts, id).orderItemSeqId))
    const from = partOf(edit, lines[0].item.orderPartSeqId)
    if (lines.some(line => line.item.orderPartSeqId !== from.orderPartSeqId))
        denied("ITEM_UNAVAILABLE", "Choose lines of one part of order " + orderId)
    refuse(movePartRefusal(facts, from))
    for (const line of lines) refuse(moveLineRefusal(facts, from, line))
    const known = blank(p.toOrderPartSeqId) ? null : partOf(edit, p.toOrderPartSeqId)
    if (known) requireSibling(facts, from, known, seqIds)
    const staying = itemsOfPart(facts, from).filter(item => !seqIds.includes(item.orderItemSeqId) && keepsPart(facts, from, item))
    const left = staying.every(item => item.itemTypeEnumId === "ItemShipping") ? [] : staying
    if (!left.length && !known)
        denied("ALL_LINES", "Part " + from.orderPartSeqId + " has no other line; change where it ships instead")
    // a charge or a discount ships nothing by itself
    if (!known && !lines.some(line => line.productId)) denied("LINES_REQUIRED", "Choose at least one product to ship there")
    if (left.length && !left.some(item => item.productId) && lines.some(line => line.productId))
        denied(
            "CHARGES_LEFT",
            "Part " + from.orderPartSeqId + " would keep line " + left[0].orderItemSeqId + " and no product; move that one too"
        )
    if (!known && blank(p.postalContactMechId) && !Object.values(p.address || {}).some(value => !blank(value)))
        denied("ADDRESS_REQUIRED", "Choose the address the lines ship to")
    const waiting = ownPayments(facts, from).filter(row => changeablePayments.includes(row.statusId))
    if (!left.length) refuse(emptyPartRefusal(facts, from))
    const to =
        known ||
        one(PART, {
            orderId,
            orderPartSeqId: orderParts().newPart(from, {
                partName: null,
                trackingNumber: null,
                shippingInstructions: null,
                isGift: null,
                giftMessage: null
            })
        })
    asOneChange(edit, [from, to], () => {
        if (!known) writeDelivery(edit, to, Object.fromEntries(given(p, newPartFields).map(name => [name, p[name]])))
        // a store works each part's promotions out again, and none of those before counts in that
        if (facts.order.productStoreId)
            for (const item of [from, to].flatMap(part => (part.disablePromotions === "Y" ? [] : itemsOfPart(facts, part))))
                if (item.isPromo === "Y") call(ORDERS + "delete#OrderItem", {orderId, orderItemSeqId: item.orderItemSeqId})
        orderParts().moveLines(orderId, seqIds, to.orderPartSeqId)
        if (left.length) return
        // of what goes with the lines, what is worked out again for their new part is not charged twice
        const taxed = isTaxed(facts, to)
        for (const item of rows(ITEM, {orderId, orderPartSeqId: from.orderPartSeqId})) {
            if (item.parentItemSeqId || orderFacts.cancelledWhole(item)) continue
            const entered = taxTypes.includes(item.itemTypeEnumId)
                ? !taxed
                : item.isPromo !== "Y" && !shippingRefusal(facts, to, item.itemTypeEnumId)
            if (entered) orderParts().moveLines(orderId, [item.orderItemSeqId], to.orderPartSeqId)
            else call(ORDERS + "delete#OrderItem", {orderId, orderItemSeqId: item.orderItemSeqId})
        }
        call(ORDERS + "cancel#OrderPart", {orderId, orderPartSeqId: from.orderPartSeqId})
    })
    for (const {orderPartSeqId} of [from, to]) call(ORDERS + "update#OrderPartTotal", {orderId, orderPartSeqId})
    if (!left.length)
        for (const {paymentId} of waiting) {
            const {lastUpdatedStamp} = one(PAYMENT, {paymentId})
            call("update#" + PAYMENT, {paymentId, statusId: "PmntCancelled", lastUpdatedStamp})
        }
    let after = orderFacts.factsOf(orderId)
    const paidLater = ownPayments(after, to).some(row => changeablePayments.includes(row.statusId))
    if (waiting.length === 1 && !paidLater && unpaidOf(after, to).compare(0) > 0) {
        orderParts().payLike(waiting[0], to.orderPartSeqId, unpaidOf(after, to))
        after = orderFacts.factsOf(orderId)
    }
    return finish(
        edit,
        true,
        {
            orderPartSeqId: to.orderPartSeqId,
            cancelledPartSeqId: left.length ? null : from.orderPartSeqId,
            previousTotal: facts.order.grandTotal ?? 0,
            grandTotal: after.order.grandTotal ?? 0,
            parts: (left.length ? [from, to] : [to]).map(({orderPartSeqId}) => {
                const part = after.parts.find(row => row.orderPartSeqId === orderPartSeqId)
                return {orderPartSeqId, partTotal: part.partTotal ?? 0, unpaidAmount: unpaidOf(after, part)}
            })
        },
        true
    )
}
// Whether a part's tax is worked out: a store's unless the part turns that off, another order's by its seller's tax gateway.
const isTaxed = (facts, part) =>
    facts.order.productStoreId
        ? part.disableTaxCalc !== "Y"
        : !!call("mantle.other.TaxServices.check#OrderTaxGateway", {orderId: facts.orderId, orderPartSeqId: part.orderPartSeqId})
              .taxed
// The part lines move to: another one of the same seller and customer that takes a change, from where their reserved stock ships.
function requireSibling(facts, from, to, seqIds) {
    if (to.orderPartSeqId === from.orderPartSeqId)
        denied("PART_INVALID", "The lines are in part " + to.orderPartSeqId + " already")
    refuse(movePartRefusal(facts, to))
    if (["vendorPartyId", "customerPartyId"].some(name => from[name] !== to[name]))
        denied("PART_INVALID", "Part " + to.orderPartSeqId + " is of another seller or customer")
    if ((from.facilityId || "") === (to.facilityId || "")) return
    const moved = facts.items.filter(item => [item.orderItemSeqId, item.parentItemSeqId].some(id => seqIds.includes(id)))
    const kept = moved.find(item => facts.reservations.some(row => row.orderItemSeqId === item.orderItemSeqId))
    if (kept)
        denied(
            "FACILITY_LOCKED",
            "Stock is reserved for line " + kept.orderItemSeqId + " where it ships from now; Warehouse moves it to another place"
        )
}
// Whether a line that does not move keeps its part: a product or a charge, not what is worked out from the others or cancelled.
const keepsPart = (facts, part, item) =>
    !item.parentItemSeqId &&
    item.isPromo !== "Y" &&
    !taxTypes.includes(item.itemTypeEnumId) &&
    !orderFacts.cancelledWhole(item) &&
    !shippingRefusal(facts, part, item.itemTypeEnumId)
// The payments of a part alone, but the refunds and those that ended.
const ownPayments = (facts, part) =>
    facts.payments.filter(
        row =>
            row.orderPartSeqId === part.orderPartSeqId &&
            !row.refundForPaymentId &&
            !orderFacts.voidPaymentStatuses.includes(row.statusId)
    )
// A part all of whose lines go is cancelled, but not with a payment its gateway has, or may have, authorized or taken.
function emptyPartRefusal(facts, part) {
    const sent = ownPayments(facts, part).find(
        row => !changeablePayments.includes(row.statusId) || gatewaySends().unanswered(row)
    )
    return sent
        ? refusal(
              "PART_PAID",
              "Payment " +
                  sent.paymentId +
                  " of part " +
                  part.orderPartSeqId +
                  " was sent to its gateway; leave a line in the part"
          )
        : null
}
// What a part still needs beyond its payments, and no more than the order does.
function unpaidOf(facts, part) {
    const {partTotal} = facts.parts.find(row => row.orderPartSeqId === part.orderPartSeqId)
    const needed = toDecimal(partTotal ?? 0).subtract(orderFacts.paymentTotals(ownPayments(facts, part)).live)
    const remaining = remainingOf(facts)
    const unpaid = needed.compare(remaining) < 0 ? needed : remaining
    return unpaid.compare(0) > 0 ? unpaid : toDecimal(0)
}
// confirm#SalesOrderAddress: the carrier's correction of a part's ship-to, confirmed. It goes to each part that had the old address and
// takes an edit, and then to the unshipped shipments of those parts going there (ShipmentRecords.js followOrderAddress), which an
// edit of the delivery does not change: the correction is of an address, not a delivery to another place.
function confirmAddress(p) {
    const target = salesOrders.addressTarget(p)
    // what is confirmed is named by the correction, whatever else of the order changed since it was read
    const edit = open({orderId: target.order.orderId, orderRevision: salesOrders.revisionOf(target.order)})
    const {orderId, facts} = edit
    const part = partOf(edit, target.part.orderPartSeqId)
    refuse(partRefusal(facts, part))
    const from = part.postalContactMechId
    const correction = orderFacts.correctionOf(part)
    if (!correction || correction.contactMechId !== text(p.contactMechId))
        denied(
            "ADDRESS_UNAVAILABLE",
            "Address " + (p.contactMechId || "") + " is not the carrier's correction of order " + orderId + "'s ship-to"
        )
    const {contactMechId} = correction
    const orderPartSeqIds = facts.parts
        .filter(row => row.postalContactMechId === from && !partRefusal(facts, row))
        .map(row => row.orderPartSeqId)
    for (const orderPartSeqId of orderPartSeqIds)
        call("update#" + PART, {orderId, orderPartSeqId, postalContactMechId: contactMechId})
    const shipmentIds = shipmentRecords().followOrderAddress(orderId, from, contactMechId, orderPartSeqIds)
    return finish(edit, true, {contactMechId, orderPartSeqIds, shipmentIds})
}
// update#SalesOrderFacility of an order: where a part of an order of Sales' own (the first when none is named) ships from, a warehouse,
// store or plant of the seller (SalesApprovals.js facilityRefusal).
function changeFacility(p) {
    const {order} = salesAccess.requireOrder(salesAccess.scope(), text(p.orderId), true)
    if (!salesOrders.salesOwned(order))
        denied("ORDER_NOT_SALES", "Order " + order.orderId + " is a store's or another app's; it ships from where its owner set")
    const partIn = facts => partOf({facts}, blank(p.orderPartSeqId) ? firstPart(facts.parts).orderPartSeqId : p.orderPartSeqId)
    const edit = open(p, facts => facilityRefusal(facts, partIn(facts)))
    const part = partIn(edit.facts)
    const facilityId = text(p.facilityId)
    if (!facilityId) denied("FACILITY_REQUIRED", "Choose the facility to ship from")
    const refused = salesApprovals().facilityRefusal(part.vendorPartyId, facilityId)
    if (refused) denied("FACILITY_INVALID", refused)
    const changed = part.facilityId !== facilityId
    if (changed) call("update#" + PART, {orderId: edit.orderId, orderPartSeqId: part.orderPartSeqId, facilityId})
    return finish(edit, changed, {facilityId})
}
function requirePhone(part, contactMechId) {
    const isPhone = !!one("mantle.party.contact.TelecomNumber", {contactMechId})
    if (!isPhone || !orderFacts.contactIdsOf(part.customerPartyId).includes(contactMechId))
        denied("PHONE_INVALID", "The phone number is not one of the customer's")
}

// ===== payments =====
// Who may pay for a part: its customer and its bill-to party (add#OrderPartPayment).
const payersOf = part =>
    new Set(
        [part.customerPartyId].concat(
            rows("mantle.order.OrderPartParty", {
                orderId: part.orderId,
                orderPartSeqId: part.orderPartSeqId,
                roleTypeId: "CustomerBillTo"
            }).map(row => row.partyId)
        )
    )
function requireInstrument(paymentInstrumentEnumId) {
    if (one("moqui.basic.Enumeration", {enumId: paymentInstrumentEnumId})?.enumTypeId !== "PaymentInstrument")
        denied("INSTRUMENT_INVALID", "Choose how it is paid")
}
// The amount of a payment, within what the order still needs.
function paymentAmount(edit, value, remaining) {
    const {currencyUomId} = edit.facts.order
    const amount = lib.amount(value, currencyUomId)
    if (amount.compare(remaining) > 0)
        denied(
            "PAYMENT_EXCEEDS_ORDER",
            "Order " + edit.orderId + " needs " + moneyText(remaining, currencyUomId) + " more at most"
        )
    return amount
}
// The operation a caller's key names, for the values of the call given: null without a key.
const operationOf = (p, operationType, names) =>
    blank(p.operationKey)
        ? null
        : lib.operation(
              p,
              operationType,
              salesAccess.requireEditableOrder(salesAccess.scope(), text(p.orderId)).organizationPartyId,
              Object.fromEntries(names.map(name => [name, p[name] == null ? null : String(p[name])]))
          )
// add#SalesOrderPayment: a promised payment of the part by its customer, for what the order still needs unless an amount is given.
// The same operation key answers the first payment. With unpaidAmount, what the order still needed as the caller read it, a payment
// added or changed meanwhile refuses this one, as payments do not move the order's revision.
function addPayment(p) {
    const operation = operationOf(p, "SalesOrderPaymentAdd", paymentFields)
    if (operation?.old) return lib.previous(operation)
    const edit = open(p)
    const {facts} = edit
    const part = partOf(edit, p.orderPartSeqId)
    refuse(partRefusal(facts, part))
    const remaining = remainingOf(facts)
    if (!blank(p.unpaidAmount) && remaining.compare(toDecimal(p.unpaidAmount)) !== 0)
        denied(
            "PAYMENTS_CHANGED",
            "The payments of order " +
                edit.orderId +
                " changed; it needs " +
                moneyText(remaining, facts.order.currencyUomId) +
                " now"
        )
    refuse(addPaymentRefusal(facts))
    const values = {}
    for (const name of ["paymentMethodId", "finAccountId", "paymentInstrumentEnumId"]) values[name] = text(p[name])
    if (!values.paymentMethodId && !values.finAccountId && !values.paymentInstrumentEnumId)
        denied("INSTRUMENT_INVALID", "Choose how it is paid")
    if (values.paymentInstrumentEnumId) requireInstrument(values.paymentInstrumentEnumId)
    const payers = payersOf(part)
    paymentRuns().requireMethods({payment: null, payers, payee: part.vendorPartyId, outgoing: false}, values)
    cardEntries().requireFor(values.paymentMethodId, edit.orderId)
    const due = toDecimal(part.partTotal ?? 0).compare(remaining) < 0 ? toDecimal(part.partTotal ?? 0) : remaining
    const {paymentId} = call(
        ORDERS + "add#OrderPartPayment",
        Object.assign(values, {
            orderId: edit.orderId,
            orderPartSeqId: part.orderPartSeqId,
            amount: paymentAmount(edit, blank(p.amount) ? due : p.amount, remaining),
            comments: text(p.comments)
        })
    )
    const result = finish(edit, false, {paymentId, lastUpdated: stampOf(paymentId)})
    if (operation) lib.complete(operation, PAYMENT, paymentId, result)
    return result
}
// a payment's stamp, which its next change or authorization names
const stampOf = paymentId => ms(one(PAYMENT, {paymentId}).lastUpdatedStamp)
const paymentFields = ["orderId", "orderPartSeqId", "paymentMethodId", "finAccountId", "paymentInstrumentEnumId", "amount"]
// The order's own payment, as the caller read it (lastUpdated).
function paymentOf(edit, p) {
    const payment = blank(p.paymentId)
        ? null
        : find(PAYMENT, {paymentId: String(p.paymentId)})
              .forUpdate(true)
              .one()
    if (!payment || payment.orderId !== edit.orderId)
        denied("PAYMENT_UNAVAILABLE", "Payment " + (p.paymentId || "") + " is not on order " + edit.orderId)
    if (blank(p.lastUpdated)) denied("REVISION_REQUIRED", "Reload the order and try again")
    if (String(ms(payment.lastUpdatedStamp)) !== String(ms(p.lastUpdated)))
        denied("REVISION_CHANGED", "Payment " + payment.paymentId + " changed; reload the order and try again")
    return payment
}
// update#SalesOrderPayment: the amount, instrument and method of a payment not authorized yet.
function updatePayment(p) {
    const edit = open(p)
    const {facts} = edit
    const payment = paymentOf(edit, p)
    refuse(changePaymentRefusal(facts, payment))
    const values = {}
    for (const name of given(p, ["paymentMethodId", "finAccountId", "paymentInstrumentEnumId"]))
        values[name] = text(p[name]) || ""
    if (values.paymentInstrumentEnumId) requireInstrument(values.paymentInstrumentEnumId)
    const next = Object.assign({}, lib.map(payment), values)
    if (Object.keys(values).length && !next.paymentMethodId && !next.finAccountId && !next.paymentInstrumentEnumId)
        denied("INSTRUMENT_INVALID", "Choose how it is paid")
    if (given(p, ["amount"]).length && blank(p.amount)) denied("AMOUNT_REQUIRED", "Give the amount of the payment")
    const part = facts.parts.find(row => row.orderPartSeqId === payment.orderPartSeqId) || facts.parts[0]
    paymentRuns().requireMethods({payment, payers: payersOf(part), payee: payment.toPartyId, outgoing: false}, values)
    cardEntries().requireFor(values.paymentMethodId, edit.orderId)
    if (!blank(p.amount)) values.amount = paymentAmount(edit, p.amount, remainingOf(facts).add(payment.amount ?? 0))
    if (Object.keys(values).length)
        call("mantle.account.PaymentServices.update#Payment", Object.assign(values, {paymentId: payment.paymentId}))
    return finish(edit, false, {paymentId: payment.paymentId, lastUpdated: stampOf(payment.paymentId)})
}
// authorize#SalesOrderPayment: the payment sent to its gateway for authorization. The gateway's answer is the outcome, never an error,
// so what was sent stays recorded: authorized, declined, pending (its review or an answer not known yet) or failed. The same operation
// key answers the first outcome. When the change fails after the payment was sent, the answer goes with it and the refusal says so: what
// was sent stays on record (GatewaySends.js), which stops another authorization until the gateway is asked what it did.
function authorizePayment(p) {
    const operation = operationOf(p, "SalesOrderPaymentAuthorize", ["orderId", "paymentId"])
    if (operation?.old) return lib.previous(operation)
    const edit = open(p)
    const {facts} = edit
    const payment = paymentOf(edit, p)
    refuse(authorizeRefusal(facts, payment))
    try {
        return sendPayment(edit, payment, p, operation)
    } catch (error) {
        if (!gatewaySends().left(payment.paymentId)) throw error
        ec.logger.warn("Payment " + payment.paymentId + " was sent to its gateway and the change failed: " + error)
        ec.message.clearErrors()
        return denied(
            "GATEWAY_OUTCOME_UNKNOWN",
            "The change was not saved while payment " +
                payment.paymentId +
                " was with its gateway; look at the payment's gateway details before you try again"
        )
    }
}
function sendPayment(edit, payment, p, operation) {
    const out = call("mantle.account.PaymentServices.authorize#SinglePayment", {
        paymentId: payment.paymentId,
        paymentGatewayConfigId: gatewayOf(edit.facts, payment).paymentGatewayConfigId,
        operationKey: text(p.operationKey)
    })
    const answer = out.paymentGatewayResponse
    const {statusId} = one(PAYMENT, {paymentId: payment.paymentId})
    const outcome = ["PmntAuthorized", "PmntDelivered", "PmntConfirmed"].includes(statusId)
        ? "authorized"
        : statusId === "PmntDeclined"
          ? "declined"
          : answer && ["resultError", "resultNsf", "resultBadExpire", "resultBadCardNumber"].some(name => answer[name] === "Y")
            ? "failed"
            : "pending"
    const result = finish(edit, false, {
        paymentId: payment.paymentId,
        outcome,
        paymentStatusId: statusId,
        message: outcome === "authorized" ? "" : answer?.reasonMessage || outcomeTexts[outcome]
    })
    if (operation) lib.complete(operation, PAYMENT, payment.paymentId, result)
    return result
}
const outcomeTexts = {
    declined: "The payment was declined",
    failed: "The gateway did not authorize the payment",
    pending: "The gateway has not answered yet; look at the payment's gateway history"
}

// ===== promotion codes =====
const codesOf = orderId => rows(PROMO, {orderId}).map(row => row.promoCodeId)
// add#SalesOrderPromoCode: a code of the order's store, its promotions worked out again. One that does not apply is refused with the
// reason add#OrderPromoCode gives, which it says as a message.
function addPromoCode(p) {
    const promoCode = text(p.promoCode)
    if (!promoCode) denied("PROMO_CODE_REQUIRED", "Enter a promotion code")
    const edit = open(p)
    refuse(promoRefusal(edit.facts))
    const before = codesOf(edit.orderId)
    const said = Array.from(ec.message.messages || []).length
    call("mantle.product.PromotionServices.add#OrderPromoCode", {orderId: edit.orderId, promoCode})
    const promoCodeId = codesOf(edit.orderId).find(id => !before.includes(id))
    if (!promoCodeId)
        denied(
            "PROMO_CODE_REFUSED",
            Array.from(ec.message.messages || [])[said] || "Promotion code " + promoCode + " does not apply"
        )
    return finish(edit, true, {promoCodeId})
}
function removePromoCode(p) {
    const edit = open(p)
    refuse(promoRefusal(edit.facts))
    const promoCodeId = text(p.promoCodeId)
    if (!promoCodeId || !codesOf(edit.orderId).includes(promoCodeId))
        denied("PROMO_CODE_UNAVAILABLE", "The promotion code is not on order " + edit.orderId)
    call("mantle.product.PromotionServices.remove#OrderPromoCode", {orderId: edit.orderId, promoCodeId})
    return finish(edit, true)
}

// ===== cancel =====
// cancel#SalesOrder: the whole order cancelled with its reason, before anything of it is shipped, picked, billed or returned. The card
// authorizations it leaves are released right after (OrderReleases.js); money taken stays, for Accounting to refund.
function cancelOrder(p) {
    const changeReason = text(p.reason)
    if (!changeReason) denied("REASON_REQUIRED", "Give the reason for the cancel")
    const edit = open(p)
    refuse(cancelRefusal(edit.facts))
    call(ORDERS + "cancel#Order", {orderId: edit.orderId, changeReason})
    return finish(edit, false)
}

// ===== get#SalesOrderEditOptions =====
// What the dialogs of an editor choose from: the customer's current addresses and phone numbers, the store's delivery methods (with
// the carriers' rates when asked), the payers' payment methods with only their last digits, the instruments and the settlement terms.
function editOptions(p) {
    const {order, parts} = salesAccess.requireEditableOrder(salesAccess.scope(), text(p.orderId))
    const orderId = order.orderId
    const part = blank(p.orderPartSeqId) ? firstPart(parts) : parts.find(row => row.orderPartSeqId === String(p.orderPartSeqId))
    if (!part) denied("PART_REQUIRED", "Choose the part of order " + orderId)
    const mechIds = orderFacts.contactIdsOf(part.customerPartyId)
    const phones = rowsIn("mantle.party.contact.TelecomNumber", "contactMechId", mechIds)
    const shipping = call("mantle.product.StoreServices.get#StoreShippingOptions", {
        productStoreId: order.productStoreId || null,
        orderId,
        orderPartSeqId: part.orderPartSeqId,
        getRates: flag(p.getRates)
    })
    const option = (value, label) => ({value, label})
    const enums = enumTypeId =>
        Array.from(find("moqui.basic.Enumeration", {enumTypeId}).orderBy("sequenceNum,description").list()).map(row =>
            option(row.enumId, row.description)
        )
    return {
        orderPartSeqId: part.orderPartSeqId,
        addressOptions: rowsIn("mantle.party.contact.PostalAddress", "contactMechId", mechIds).map(row =>
            option(row.contactMechId, orderFacts.addressText(row.contactMechId))
        ),
        phoneOptions: phones.map(row =>
            option(row.contactMechId, [row.countryCode, row.areaCode, row.contactNumber].filter(Boolean).join(" "))
        ),
        deliveryOptions: Array.from(shipping.shippingOptions || []).map(row => ({
            value: row.carrierPartyId + ":" + row.shipmentMethodEnumId,
            label: [
                row.description ||
                    [row.carrierPartyId === "_NA_" ? "" : row.carrierName, row.shipmentMethodDescription]
                        .filter(Boolean)
                        .join(" - "),
                row.shippingTotal == null ? "" : moneyText(row.shippingTotal, order.currencyUomId)
            ]
                .filter(Boolean)
                .join(" · "),
            carrierPartyId: row.carrierPartyId,
            shipmentMethodEnumId: row.shipmentMethodEnumId,
            shippingTotal: row.shippingTotal ?? null
        })),
        paymentMethodOptions: orderFacts.methodOptions(Array.from(payersOf(part)), orderId),
        instrumentOptions: enums("PaymentInstrument"),
        signatureOptions: enums("SignatureRequired"),
        termOptions: Array.from(find("mantle.account.invoice.SettlementTerm").orderBy("description").list()).map(row =>
            option(row.settlementTermId, row.description)
        )
    }
}

const operations = {
    storeLine,
    addLines,
    deleteLine,
    closeLine,
    updateOrder,
    updatePart,
    moveLines,
    confirmAddress,
    changeFacility,
    addPayment,
    updatePayment,
    authorizePayment,
    addPromoCode,
    removePromoCode,
    cancelOrder,
    editOptions
}
;({
    remainingOf,
    // for the writes of a proposed change (SalesOrderChanges.js)
    asOneChange,
    payersOf,
    // for a person's change by an older service (ApprovedOrders.js)
    settled,
    // why an action is not open now, for the order record (OrderRecords.js)
    refusals: {
        order: orderRefusal,
        part: partRefusal,
        lines: linesRefusal,
        // of one line, after its part's (lines)
        line: changeLineRefusal,
        lineDetails: lineDetailsRefusal,
        deleteLine: (facts, part, line) => deleteRefusal(facts, line) || shippingRefusal(facts, part, line.item.itemTypeEnumId),
        closeLine: closeRefusal,
        shipping: shippingRefusal,
        workedOut: workedOutRefusal,
        delivery: deliveryRefusal,
        movePart: movePartRefusal,
        moveLine: moveLineRefusal,
        facility: facilityRefusal,
        promo: promoRefusal,
        cancel: cancelRefusal,
        remainder: remainderRefusal,
        addPayment: addPaymentRefusal,
        changePayment: changePaymentRefusal,
        authorizePayment: authorizeRefusal
    },
    execute: (op, parameters) => {
        if (!operations[op]) throw new Error("Unknown sales order edit " + op)
        return lib.refuseConflict(() => operations[op](parameters || {}))
    }
})
