// The seller is proved by invoice billing, never by a caller's order or organization parameters.
const {access, call, denied, rows, find, one} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const orders = ec.resource.script("component://mr-mantle/service/mantle/order/OrderGroups.js")
const PAY = "mantle.account.payment.Payment"
const service = "mantle.account.PaymentServices."
const unavailable = () => denied("GROUP_PAYMENT_UNAVAILABLE", "Choose a shared payment for this seller order")
const running = name =>
    Array.from(ec.artifactExecution.getStackArray() || []).some(frame => frame.typeEnumId === "AT_SERVICE" && frame.name === name)
const min = (a, b) => (toDecimal(a).compare(b) < 0 ? toDecimal(a) : toDecimal(b))

function shipment(billing) {
    if (
        !["create#SalesShipmentInvoices", "finalize#ShipmentInvoices"].some(action =>
            running("mantle.account.InvoiceServices." + action)
        )
    )
        return false
    return billing.some(
        b =>
            b.shipmentId &&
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
    if (tx.paymentApplicationId && running("mantle.ledger.PaymentAutoPostServices.post#PaymentApplication"))
        source = one(PAY + "Application", {paymentApplicationId: tx.paymentApplicationId})
    else if (tx.paymentGatewayResponseId && running("mantle.ledger.PaymentAutoPostServices.post#Payment"))
        source = one("mantle.account.method.PaymentGatewayResponse", {paymentGatewayResponseId: tx.paymentGatewayResponseId})
    if (
        !source ||
        source.paymentId !== payment.paymentId ||
        ![payment.fromPartyId, payment.toPartyId, source.sellerOrganizationPartyId].includes(tx.organizationPartyId)
    )
        return false
    const invoiceId = source.invoiceId || source.captureInvoiceId
    if (!invoiceId) return false
    const billing = rows("mantle.order.OrderItemBilling", {invoiceId})
    return billing.every(row => orders.sameGroup(payment, row.orderId)) && shipment(billing)
}
function authority(owner, seller, billing = []) {
    if (access.systemAdmin() || shipment(billing)) return
    if (!access.has("PAYMENT_EDIT")) unavailable()
    if (access.has("ACCOUNTING_ALL_ORGANIZATIONS")) return
    const orgs = Array.from(call("mantle.party.PartyServices.get#PartyOrganizationInfo").userOrgIds || [])
    if (!orgs.includes(owner) || !orgs.includes(seller)) unavailable()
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
    authority(payment.toPartyId, seller, billing)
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
            if (!running(service + "unapply#PaymentApplication") || !toDecimal(row.amountApplied ?? 0).isZero()) unavailable()
            undo(row)
        }
        return
    }
    if (!running(service + "apply#InvoicePayment") || !row.invoiceId || row.toPaymentId || row.toInvoiceId) unavailable()
    const keys = prove(payment, one("mantle.account.invoice.Invoice", {invoiceId: row.invoiceId}))
    if (row.sellerOrderId !== keys.sellerOrderId || row.sellerOrganizationPartyId !== keys.sellerOrganizationPartyId)
        unavailable()
}
// A payment detail page may display only the orders the reader can already open.
function billings(payment) {
    let ids = [payment.orderId]
    if (payment.isGroupPayment === "Y") {
        const scope = ec.resource.script("component://mr-mantle/service/mantle/facility/FacilityScope.js")
        const actor = scope.requestScope()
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
function applyOrder(orderId, orderPartSeqId, invoiceId) {
    const result = {}
    const settlement = ec.resource.script("component://mr-mantle/service/mantle/account/PaymentSettlement.js")
    const offers = orders.payments(orderId, orderPartSeqId)
    if (!offers.length) return result
    if (offers.some(p => p.isGroupPayment === "Y"))
        settlement.execute("lockApplication", {paymentIds: offers.map(p => p.paymentId), invoiceIds: [invoiceId]})
    let remaining = toDecimal(call("mantle.account.InvoiceServices.get#InvoiceTotal", {invoiceId}).unpaidTotal)
    const invoice = one("mantle.account.invoice.Invoice", {invoiceId})
    for (const offer of orders.payments(orderId, orderPartSeqId, {lock: true})) {
        if (remaining.compare(0) <= 0) break
        if (offer.paymentTypeEnumId !== "PtInvoicePayment") continue
        const paymentId = offer.paymentId
        let amount = remaining
        if (offer.isGroupPayment === "Y") {
            prove(offer, invoice, orderId, orderPartSeqId)
            if (!["InvoiceFinalized", "InvoiceSent", "InvoiceAcked"].includes(invoice.statusId)) continue
            amount = min(amount, offer.applicableAmount)
            if (amount.compare(0) <= 0) continue
            if (["PmntPromised", "PmntAuthorized"].includes(offer.statusId)) {
                settlement.execute("checkApplication", {paymentId, invoiceId, amount, appliedDate: ec.user.nowTimestamp})
                const capture = ec.resource
                    .script("component://mr-mantle/service/mantle/account/GroupCapture.js")
                    .captureGroup({orderId, orderPartSeqId, paymentId, invoiceId, amount})
                if (capture.held) break
                amount = min(amount, capture.availableAmount)
            }
        } else {
            amount = min(amount, call(service + "get#PaymentTotals", {paymentId}).unappliedTotal)
            if (amount.compare(0) <= 0) continue
            if (["PmntPromised", "PmntAuthorized"].includes(offer.statusId))
                call(service + "capture#SinglePayment", {paymentId, amount: offer.amount})
            if (!["PmntDelivered", "PmntConfirmed"].includes(one(PAY, {paymentId}).statusId)) continue
        }
        if (amount.compare(0) <= 0) continue
        const applied = call(service + "apply#InvoicePayment", {paymentId, invoiceId, amount})
        if (applied.paymentApplicationId) result[paymentId] = applied.paymentApplicationId
        remaining = remaining.subtract(applied.amountApplied ?? 0)
    }
    return result
}
;({application, applyOrder, guardApplication, shipmentPosting, checkRefund, undo, billings})
