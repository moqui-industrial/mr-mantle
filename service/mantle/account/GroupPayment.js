// The seller is proved by invoice billing, never by a caller's order or organization parameters.
// hemp: mr-mantle:process/InvoiceShipment
const {access, call, denied, errorsError, rows, find, one} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const orders = ec.resource.script("component://mr-mantle/service/mantle/order/OrderGroups.js")
const {openStatuses} = ec.resource.script("component://mr-mantle/service/mantle/ledger/InvoiceBalances.js")
const PAY = "mantle.account.payment.Payment"
const service = "mantle.account.PaymentServices."
const unavailable = () => denied("GROUP_PAYMENT_UNAVAILABLE", "Choose a shared payment for this seller order")
const WORK = "GroupPaymentWork"
const works = () => JSON.parse(ec.context.sharedMap[WORK] || "[]")
const matches = wanted => work => Object.entries(wanted).every(([key, value]) => value && work[key] === value)
const working = wanted => works().some(matches(wanted))
// Runs one step of a shared payment's workflow, naming its records: "ship" the shipment and invoice, "settle" those and the
// payment, "apply" and "unapply" the payment and invoice, "post" the payment and its application or capture. The steps
// nest, and each ends with its action, so a later call for the same records has none.
function within(work, action) {
    const context = ec.context.sharedMap
    const before = context[WORK]
    context[WORK] = JSON.stringify([...works(), work])
    try {
        return action()
    } finally {
        context[WORK] = before
    }
}
const min = (a, b) => (toDecimal(a).compare(b) < 0 ? toDecimal(a) : toDecimal(b))

// Whether a shipment being invoiced settles this invoice from this payment, and bills it for that shipment's own lines.
function shipment(paymentId, invoiceId, billing) {
    const work = works().find(matches({step: "settle", paymentId, invoiceId}))
    if (!work?.shipmentId) return false
    return billing.some(
        b =>
            b.shipmentId === work.shipmentId &&
            find("mantle.shipment.ShipmentItemSource", {
                shipmentId: b.shipmentId,
                orderId: b.orderId,
                orderItemSeqId: b.orderItemSeqId
            }).count()
    )
}
// Only the posting generated from this shipment's own application or capture may
// cross the actor's organization boundary. Never treat a caller flag as a system grant.
function shipmentPosting(tx) {
    if (!tx.paymentId || tx.reverseOfAcctgTransId || (!tx.paymentGatewayResponseId && !tx.paymentApplicationId)) return false
    const payment = one(PAY, {paymentId: tx.paymentId})
    if (payment?.isGroupPayment !== "Y") return false
    let source
    const {paymentId, paymentApplicationId, paymentGatewayResponseId} = tx
    if (working({step: "post", paymentId, paymentApplicationId}))
        source = one(PAY + "Application", {paymentApplicationId})
    else if (working({step: "post", paymentId, paymentGatewayResponseId}))
        source = one("mantle.account.method.PaymentGatewayResponse", {paymentGatewayResponseId})
    if (
        !source ||
        source.paymentId !== payment.paymentId ||
        ![payment.fromPartyId, payment.toPartyId, source.sellerOrganizationPartyId].includes(tx.organizationPartyId)
    )
        return false
    const invoiceId = source.invoiceId || source.captureInvoiceId
    if (!invoiceId) return false
    const billing = rows("mantle.order.OrderItemBilling", {invoiceId})
    return billing.every(row => orders.sameGroup(payment, row.orderId)) && shipment(paymentId, invoiceId, billing)
}
function authority(owner, seller) {
    if (!access.has("PAYMENT_EDIT")) unavailable()
    const {ids} = access.scope("ACCOUNTING")
    if (ids && (!ids.includes(owner) || !ids.includes(seller))) unavailable()
}
function prove(payment, invoice, orderId, part) {
    const billing = rows("mantle.order.OrderItemBilling", {invoiceId: invoice.invoiceId})
    const id = billing[0]?.orderId
    if (
        !id ||
        (orderId && id !== orderId) ||
        billing.some(b => b.orderId !== id) ||
        !orders.sameGroup(payment, id) ||
        payment.fromPartyId !== invoice.toPartyId ||
        payment.amountUomId !== invoice.currencyUomId ||
        invoice.invoiceTypeEnumId !== "InvoiceSales"
    )
        unavailable()
    if (
        !billing.some(row => {
            if (!row.orderItemSeqId || !row.invoiceItemSeqId) return false
            const item = one("mantle.order.OrderItem", {orderId: id, orderItemSeqId: row.orderItemSeqId})
            return (
                item &&
                (!part || item.orderPartSeqId === part) &&
                !!one("mantle.account.invoice.InvoiceItem", {
                    invoiceId: invoice.invoiceId,
                    invoiceItemSeqId: row.invoiceItemSeqId
                })
            )
        })
    )
        unavailable()
    const seller = one("mantle.order.OrderHeader", {orderId: id})?.organizationPartyId
    if (!seller || seller !== invoice.fromPartyId || !one("mantle.party.PartyRole", {partyId: seller, roleTypeId: "OrgInternal"}))
        unavailable()
    if (!shipment(payment.paymentId, invoice.invoiceId, billing)) authority(payment.toPartyId, seller)
    return {sellerOrderId: id, sellerOrganizationPartyId: seller}
}
function application(payment, invoice, amount, overrideGlAccountId) {
    if (payment.isGroupPayment !== "Y") return {}
    const keys = prove(payment, invoice)
    const offer = orders.payments(keys.sellerOrderId).find(p => p.paymentId === payment.paymentId)
    if (
        !offer ||
        toDecimal(amount).compare(0) <= 0 ||
        toDecimal(amount).compare(offer.applicableAmount) > 0 ||
        overrideGlAccountId
    )
        unavailable()
    return keys
}
function checkRefund(payment) {
    if (payment.isGroupPayment !== "Y") return
    if (
        rows(PAY + "Application", {paymentId: payment.paymentId}).some(
            app =>
                app.sellerOrganizationPartyId &&
                app.sellerOrganizationPartyId !== payment.toPartyId &&
                toDecimal(app.amountApplied ?? 0).compare(0) > 0
        )
    )
        denied("GROUP_PAYMENT_APPLIED", "Undo the other seller's application before refunding the shared payment")
}
function undo(app) {
    if (!app.sellerOrderId) return
    const payment = one(PAY, {paymentId: app.paymentId})
    authority(payment.toPartyId, app.sellerOrganizationPartyId)
}
function guardApplication(row, original) {
    const payment = row.paymentId && one(PAY, {paymentId: row.paymentId})
    if (payment?.isGroupPayment !== "Y") {
        if (row.sellerOrderId || row.sellerOrganizationPartyId) unavailable()
        return
    }
    if (original) {
        if (["sellerOrderId", "sellerOrganizationPartyId", "invoiceId", "paymentId"].some(k => original[k] !== row[k]))
            unavailable()
        if (!toDecimal(row.amountApplied ?? 0).eq(original.amountApplied ?? 0)) {
            const {paymentId, invoiceId} = row
            if (!working({step: "unapply", paymentId, invoiceId}) || !toDecimal(row.amountApplied ?? 0).isZero()) unavailable()
            undo(row)
        }
        return
    }
    const {paymentId, invoiceId} = row
    if (!working({step: "apply", paymentId, invoiceId}) || row.toPaymentId || row.toInvoiceId) unavailable()
    const keys = prove(payment, one("mantle.account.invoice.Invoice", {invoiceId: row.invoiceId}))
    if (row.sellerOrderId !== keys.sellerOrderId || row.sellerOrganizationPartyId !== keys.sellerOrganizationPartyId)
        unavailable()
}
// The application writes of apply#InvoicePayment and unapply#PaymentApplication, as their caller: guardApplication takes a
// shared payment's only from here.
function write(step, name, row, parameters) {
    const {paymentId, invoiceId} = row
    const out = within({step, paymentId, invoiceId}, () => ec.service.sync().name(name).parameters(parameters).call())
    if (ec.message.hasError()) throw errorsError()
    return out
}
const apply = row => write("apply", "create#" + PAY + "Application", row, row).paymentApplicationId
const unapply = row =>
    write("unapply", "update#" + PAY + "Application", row, {
        paymentApplicationId: row.paymentApplicationId,
        amountApplied: toDecimal(0),
        amountOriginallyApplied: row.amountApplied
    })
// A payment detail page may display only the orders the reader can already open.
function billings(payment) {
    let ids = [payment.orderId]
    if (payment.isGroupPayment === "Y") {
        const scope = ec.resource.script("component://mr-mantle/service/mantle/facility/FacilityScope.js")
        const actor = scope.scope("ACCOUNTING")
        const header = "mantle.order.OrderHeader"
        const lead = one(header, {orderId: payment.orderId})
        ids = [lead, ...rows(header, {leadOrderId: payment.orderId})]
            .filter(order => order && scope.owns(actor, order.organizationPartyId) && orders.sameGroup(payment, order.orderId))
            .map(order => order.orderId)
    }
    if (!ids.length) return []
    return ec.entity
        .find("mantle.order.OrderItemBilling")
        .condition("orderId", "in", ids)
        .orderBy("invoiceId,invoiceItemSeqId")
        .list()
}
// The seller settles the invoice it issues for an order part from the order's payments, made or authorized before it.
// What the order's payments have left over then goes to its other unpaid invoices.
function applyIssue({orderId, orderPartSeqId, invoiceId}) {
    ec.resource
        .script("component://mr-mantle/service/mantle/account/InvoiceSettlement.js")
        .issuing(invoiceId, () => call(service + "apply#OrderPaymentsToInvoice", {orderId, orderPartSeqId, invoiceId}))
    settleOrder(orderId, {charge: true})
}
// The shipment's own invoice takes the order part's payments. A shared one then crosses the shipper's organization.
function applyShipment({shipmentId, orderId, orderPartSeqId, invoiceId}) {
    within({step: "ship", shipmentId, invoiceId}, () => applyIssue({orderId, orderPartSeqId, invoiceId}))
}
// Whether applying a payment would ask a gateway for its money (capture#SinglePayment's gateway).
const charges = p =>
    p.statusId === "PmntAuthorized" ||
    (p.statusId === "PmntPromised" &&
        !!(
            p.paymentGatewayConfigId ||
            p.paymentInstrumentEnumId === "PiFinancialAccount" ||
            (p.paymentMethodId &&
                one("mantle.account.method.PaymentMethod", {paymentMethodId: p.paymentMethodId})?.paymentGatewayConfigId)
        ))
// The payments an invoice of an order part takes: the part's own, then what those of the order's other parts have left over. A purchase
// order's parts settle their own.
function offersFor(orderId, orderPartSeqId, invoiceId, options) {
    const own = orders.payments(orderId, orderPartSeqId, options)
    const {invoiceTypeEnumId, fromPartyId, toPartyId} = one("mantle.account.invoice.Invoice", {invoiceId}) || {}
    if (invoiceTypeEnumId !== "InvoiceSales") return own
    return own.concat(orders.spare(orderId, orderPartSeqId, {fromPartyId: toPartyId, toPartyId: fromPartyId}, options))
}
// side names the side the payments are made in, for an invoice between two internal organizations. What its approval refuses is
// found before any gateway is asked and before the documents are locked (InvoiceSettlement.js).
function applyOrder(orderId, orderPartSeqId, invoiceId, side = {}) {
    // a person's call (REST): who may change each payment; a shared one asks payment edit for all of its sellers (authority)
    const runs = ec.resource.script("component://mr-mantle/service/mantle/account/PaymentRuns.js")
    if (runs.personal())
        runs.personPayments(
            ...offersFor(orderId, orderPartSeqId, invoiceId)
                .filter(p => p.isGroupPayment !== "Y")
                .map(p => p.paymentId)
        )
    const settlement = ec.resource.script("component://mr-mantle/service/mantle/account/InvoiceSettlement.js")
    if (settlement.incoming({invoiceId, ...side})) return {}
    const apply = () => within({step: "order", orderId}, () => applyOffers(orderId, orderPartSeqId, invoiceId, {side}))
    return offersFor(orderId, orderPartSeqId, invoiceId).some(charges) ? settlement.checked({invoiceId, ...side}, apply) : apply()
}
// allowed says of each payment whether it may be used, and freeOf how much of its unapplied money at most.
function applyOffers(
    orderId,
    orderPartSeqId,
    invoiceId,
    {side = {}, allowed = () => true, freeOf = p => unappliedOf(p.paymentId)}
) {
    const result = {}
    const settlement = ec.resource.script("component://mr-mantle/service/mantle/account/PaymentSettlement.js")
    // what is taken already goes first, so no more is charged than the invoice needs
    const offered = options =>
        offersFor(orderId, orderPartSeqId, invoiceId, options)
            .filter(allowed)
            .sort((a, b) => Number(taken(b)) - Number(taken(a)))
    const offers = offered()
    if (!offers.length) return result
    // a draft sale takes no payment yet, so nothing is charged for it: its issue settles it (invoiceChanged)
    const invoice = one("mantle.account.invoice.Invoice", {invoiceId})
    if (invoice.invoiceTypeEnumId === "InvoiceSales" && invoice.statusId === "InvoiceInProcess") return result
    if (offers.some(p => p.isGroupPayment === "Y"))
        settlement.execute("lockApplication", {paymentIds: offers.map(p => p.paymentId), invoiceIds: [invoiceId]})
    const captures = ec.resource.script("component://mr-mantle/service/mantle/account/GroupCapture.js")
    let remaining = unpaidOf(invoiceId)
    const shipmentId = works().find(matches({step: "ship", invoiceId}))?.shipmentId
    // all of them before the first is charged; a shared payment proves its sellers below
    if (remaining.compare(0) > 0) {
        const {requireApplicable} = ec.resource.script("component://mr-mantle/service/mantle/account/InvoiceSettlement.js")
        for (const p of offers)
            if (p.isGroupPayment !== "Y" && p.paymentTypeEnumId === "PtInvoicePayment" && charges(p)) requireApplicable(p.paymentId, invoiceId)
    }
    for (const offer of offered({lock: true})) {
        if (remaining.compare(0) <= 0) break
        if (offer.paymentTypeEnumId !== "PtInvoicePayment") continue
        const paymentId = offer.paymentId
        const settle = action => within({step: "settle", paymentId, invoiceId, shipmentId}, action)
        let amount = remaining
        if (offer.isGroupPayment === "Y") {
            settle(() => prove(offer, invoice, orderId, orderPartSeqId))
            if (!openStatuses.includes(invoice.statusId)) continue
            amount = min(amount, offer.applicableAmount)
            if (amount.compare(0) <= 0) continue
            if (["PmntPromised", "PmntAuthorized"].includes(offer.statusId)) {
                settlement.execute("checkApplication", {paymentId, invoiceId, amount, appliedDate: ec.user.nowTimestamp})
                const capture = settle(() =>
                    captures.captureGroup({orderId, orderPartSeqId, paymentId, invoiceId, amount})
                )
                if (capture.held) break
                amount = min(amount, capture.availableAmount)
            } else if (!captures.applicable(paymentId)) {
                const waiting = "PAYMENT_UNPOSTED: Payment " + paymentId + " waits: its posting is in the error journal. Post it, " +
                    "then apply it to invoice " + invoiceId
                ec.logger.warn(waiting)
                ec.message.addMessage(waiting, "warning")
                continue
            }
        } else {
            amount = min(amount, freeOf(offer))
            // another part's payment gives only what that part does not need
            if (offer.orderPartSeqId && offer.orderPartSeqId !== orderPartSeqId) amount = min(amount, offer.applicableAmount)
            if (amount.compare(0) <= 0) continue
            if (["PmntPromised", "PmntAuthorized"].includes(offer.statusId))
                call(service + "capture#SinglePayment", {paymentId, amount: offer.amount, ...side})
            if (!taken(one(PAY, {paymentId}))) continue
            // the delivery of a payment made for this invoice has applied it already
            const before = remaining
            remaining = unpaidOf(invoiceId)
            amount = min(remaining, amount.subtract(before.subtract(remaining)))
        }
        if (amount.compare(0) <= 0) {
            const [own, another] = rows(PAY + "Application", {paymentId, invoiceId})
            if (own && !another) result[paymentId] = own.paymentApplicationId
            continue
        }
        const applied = settle(() => call(service + "apply#InvoicePayment", {paymentId, invoiceId, amount, ...side}))
        if (applied.paymentApplicationId) result[paymentId] = applied.paymentApplicationId
        remaining = unpaidOf(invoiceId)
    }
    return result
}
const taken = p => ["PmntDelivered", "PmntConfirmed"].includes(p.statusId)
const unpaidOf = invoiceId => toDecimal(call("mantle.account.InvoiceServices.get#InvoiceTotal", {invoiceId}).unpaidTotal)
const unappliedOf = paymentId => toDecimal(call(service + "get#PaymentTotals", {paymentId}).unappliedTotal)

// ---- an order's own payments over its own invoices
// Money of a sales order that is applied to nothing goes to the order's unpaid invoices, whenever either changes: an invoice issued or
// cancelled (invoiceChanged), a payment taken or ended or a refund called off (paymentChanged), a part cancelled or lowered (the
// order's edits). A part's payments pay its own invoices and keep what it has still to bill (OrderGroups.js spare).
// - Only money already taken is used. charge asks for payments promised or authorized too, for what is unpaid then: as an invoice is
//   issued, never by an edit of the order.
// - Out of it stay a payment shared by a seller group, one made for an invoice that is not the order's, what waits to be refunded, an
//   invoice that bills another order too, one on hold and one between two internal organizations, which its seller settles.
function settleOrder(orderId, {charge = false} = {}) {
    if (!orderId || working({step: "order", orderId})) return
    const {invoiceIds, due} = invoicesOf(orderId)
    if (!due.length) return
    const settlement = ec.resource.script("component://mr-mantle/service/mantle/account/InvoiceSettlement.js")
    const allowed = p =>
        p.isGroupPayment !== "Y" &&
        !p.refundForPaymentId &&
        (!p.forInvoiceId || invoiceIds.includes(p.forInvoiceId)) &&
        (taken(p) ? !waitsToPost(p.paymentId) : charge)
    const freeOf = p => unappliedOf(p.paymentId).subtract(toRefund(p.paymentId))
    for (const {invoiceId, orderPartSeqId} of due) {
        const apply = () =>
            within({step: "order", orderId}, () => applyOffers(orderId, orderPartSeqId, invoiceId, {allowed, freeOf}))
        const asks = charge && offersFor(orderId, orderPartSeqId, invoiceId).some(p => allowed(p) && charges(p))
        if (asks) settlement.checked({invoiceId}, apply)
        else apply()
    }
}
// The sales invoices that bill the order, and of them those it settles: issued, unpaid and its alone, each with each part it bills.
function invoicesOf(orderId) {
    const INVOICE = "mantle.account.invoice.Invoice"
    const billed = rows("mantle.order.OrderItemBilling", {orderId})
    const invoiceIds = [...new Set(billed.map(row => row.invoiceId).filter(Boolean))].sort()
    const organizations = ec.resource.script("component://mr-mantle/service/mantle/account/InvoiceOrganizations.js")
    const due = invoiceIds
        .map(invoiceId => one(INVOICE, {invoiceId}))
        .filter(
            ({invoiceId, invoiceTypeEnumId, statusId}) =>
                invoiceTypeEnumId === "InvoiceSales" &&
                openStatuses.includes(statusId) &&
                unpaidOf(invoiceId).compare(0) > 0 &&
                organizations.forInvoice(invoiceId).length < 2 &&
                rows("mantle.order.OrderItemBilling", {invoiceId}).every(row => row.orderId === orderId) &&
                !rows(INVOICE + "Hold", {invoiceId}).some(row => !row.releasedDate)
        )
        .flatMap(({invoiceId}) => {
            const seqIds = billed.filter(row => row.invoiceId === invoiceId).map(row => row.orderItemSeqId)
            const parts = seqIds.map(orderItemSeqId => one("mantle.order.OrderItem", {orderId, orderItemSeqId})?.orderPartSeqId)
            return [...new Set(parts.filter(Boolean))].map(orderPartSeqId => ({invoiceId, orderPartSeqId}))
        })
    return {invoiceIds, due}
}
// Whether a payment's own posting is still in the error journal, or its book day would refuse one: finance posts and applies it
const waitsToPost = paymentId =>
    !!ec.resource.script("component://mr-mantle/service/mantle/account/InvoiceSettlement.js").leaves(paymentId) ||
    ec.resource.script("component://mr-mantle/service/mantle/ledger/PostingGuard.js").cashFindings(paymentId).length > 0
// What the refunds of a payment not paid out yet will take of it
const toRefund = paymentId =>
    rows(PAY, {refundForPaymentId: paymentId})
        .filter(p => ["PmntProposed", "PmntPromised", "PmntAuthorized"].includes(p.statusId))
        .reduce((sum, p) => sum.add(p.amount ?? 0), toDecimal(0))
// After a payment's status changed
function paymentChanged(paymentId) {
    const payment = one(PAY, {paymentId})
    if (!payment || payment.isGroupPayment === "Y") return
    if (!payment.refundForPaymentId) return settleOrder(payment.orderId)
    // a refund paid out leaves nothing; one called off gives the money back
    if (!taken(payment)) settleOrder(one(PAY, {paymentId: payment.refundForPaymentId})?.orderId)
}
// After an invoice was issued or cancelled. One issued by hand from a draft that names no shipment charges what was promised or
// authorized for it, as an invoice issued at once does; one of a shipment does as it ships.
function invoiceChanged(invoiceId) {
    const billed = rows("mantle.order.OrderItemBilling", {invoiceId})
    const [orderId, another] = [...new Set(billed.map(row => row.orderId).filter(Boolean))]
    if (!orderId || another) return
    const charge =
        openStatuses.includes(one("mantle.account.invoice.Invoice", {invoiceId}).statusId) && billed.every(row => !row.shipmentId)
    settleOrder(orderId, {charge})
}
;({
    within,
    application,
    apply,
    unapply,
    applyIssue,
    applyShipment,
    applyOrder,
    settleOrder,
    paymentChanged,
    invoiceChanged,
    guardApplication,
    shipmentPosting,
    checkRefund,
    undo,
    billings
})
