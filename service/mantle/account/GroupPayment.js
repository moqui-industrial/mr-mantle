// The seller is proved by invoice billing, never by a caller's order or organization parameters.
// hemp: mr-mantle:process/InvoiceShipment
const {access, call, denied, errorsError, rows, find, one, map} = ec.resource.script(
    "component://mr-mantle/service/mantle/ledger/EntityLib.js"
)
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
    if (working({step: "post", paymentId, paymentApplicationId})) source = one(PAY + "Application", {paymentApplicationId})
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
// Applied to the invoice a person took it off, a payment is the order's to settle as any other again (OrderSettlement.js); applied to
// another, what is left of it stays off.
function apply(row) {
    const {paymentApplicationId} = write("apply", "create#" + PAY + "Application", row, row)
    const {paymentId, invoiceId} = row
    const offs = paymentId && invoiceId ? rows(PAY + "Application", {paymentId, invoiceId}).filter(r => r.takenOffByUserId) : []
    for (const off of offs)
        call("update#" + PAY + "Application", {paymentApplicationId: off.paymentApplicationId, takenOffByUserId: null})
    return paymentApplicationId
}
// byHand: a person took it off
const unapply = (row, byHand = false) =>
    write("unapply", "update#" + PAY + "Application", row, {
        paymentApplicationId: row.paymentApplicationId,
        amountApplied: toDecimal(0),
        amountOriginallyApplied: row.amountApplied,
        ...(byHand ? {takenOffByUserId: ec.user.userId} : {})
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
// What the order's payments have left over then goes to its other unpaid invoices (OrderSettlement.js).
function applyIssue({orderId, orderPartSeqId, invoiceId}) {
    issuing(invoiceId, () => call(service + "apply#OrderPaymentsToInvoice", {orderId, orderPartSeqId, invoiceId}))
    settlement().settleLater(orderId, "Invoice " + invoiceId + " was issued")
}
const issuing = (invoiceId, action) =>
    ec.resource.script("component://mr-mantle/service/mantle/account/InvoiceSettlement.js").issuing(invoiceId, action)
const settlement = () => ec.resource.script("component://mr-mantle/service/mantle/account/OrderSettlement.js")
// After an invoice was issued, cancelled or no longer disputed. The services that issue one themselves settle it (issue); one a person
// issues from a draft is settled as theirs, but for a shared payment, which asks payment edit for all of its sellers.
function invoiceChanged(invoiceId, issued) {
    const orderId = settlement().orderOf(invoiceId)
    if (!orderId || working({step: "issue", invoiceId})) return
    if (issued)
        for (const orderPartSeqId of settlement().saleParts(orderId, invoiceId))
            issuing(invoiceId, () => applyOrder(orderId, orderPartSeqId, invoiceId, {}, true))
    const {statusId} = one("mantle.account.invoice.Invoice", {invoiceId})
    const change = issued ? " was issued" : statusId === "InvoiceCancelled" ? " was cancelled" : " is no longer disputed"
    settlement().settleLater(orderId, "Invoice " + invoiceId + change)
}
// The change of an invoice's status by a service that settles it next
const issue = (invoiceId, action) => within({step: "issue", invoiceId}, action)
// A shipment's invoice issued, for its applyShipment next
function finalize(invoiceId) {
    const {reason} = ec.resource.script("component://mr-mantle/service/mantle/party/OtherCompany.js")
    const values = {invoiceId, statusId: "InvoiceFinalized", statusId_changeReason: reason()}
    issue(invoiceId, () => call("update#mantle.account.invoice.Invoice", values))
}
// The shipment's own invoice takes the order part's payments. A shared one then crosses the shipper's organization.
function applyShipment({shipmentId, orderId, orderPartSeqId, invoiceId}) {
    within({step: "ship", shipmentId, invoiceId}, () => applyIssue({orderId, orderPartSeqId, invoiceId}))
}
// The payments an invoice of an order part takes, in the order they are asked: of a customer's invoice those OrderSettlement.js offers and
// the group's shared ones, else the part's own. most is what one may give at most; what waits is not used, nor charged elsewhere.
function offersFor(orderId, orderPartSeqId, invoiceId, {shared = true, lock = false} = {}) {
    const own = orders.payments(orderId, orderPartSeqId, {lock}).filter(p => shared || p.isGroupPayment !== "Y")
    const offers = settlement().offers(orderId, orderPartSeqId, invoiceId)
    if (!offers) return own.sort((a, b) => Number(taken(b)) - Number(taken(a)))
    const direct = offers.map(({payment, amount, ownPart, waits, asks}) =>
        Object.assign(map(payment), {most: amount, ownPart, waits, asks})
    )
    const first = p => p.ownPart || p.waits || taken(p)
    return [...direct.filter(first), ...own.filter(p => p.isGroupPayment === "Y"), ...direct.filter(p => !first(p))]
}
// side names the side the payments are made in, for an invoice between two internal organizations. What its approval refuses is
// found before any gateway is asked and before the documents are locked (InvoiceSettlement.js). ofIssue: as the invoice is issued by who
// may issue it, whose own work this is; a group's payments are not asked then.
function applyOrder(orderId, orderPartSeqId, invoiceId, side = {}, ofIssue = false) {
    const shared = !ofIssue
    // a person's call (REST): who may change each payment; a shared one asks payment edit for all of its sellers (authority)
    const runs = ec.resource.script("component://mr-mantle/service/mantle/account/PaymentRuns.js")
    if (!ofIssue && runs.personal())
        runs.personPayments(
            ...offersFor(orderId, orderPartSeqId, invoiceId)
                .filter(p => p.isGroupPayment !== "Y")
                .map(p => p.paymentId)
        )
    const invoices = ec.resource.script("component://mr-mantle/service/mantle/account/InvoiceSettlement.js")
    if (invoices.incoming({invoiceId, ...side})) return {}
    const apply = () => applyOffers(orderId, orderPartSeqId, invoiceId, side, shared)
    const asks = offersFor(orderId, orderPartSeqId, invoiceId, {shared}).some(isCharged)
    return asks ? invoices.checked({invoiceId, ...side}, apply) : apply()
}
function applyOffers(orderId, orderPartSeqId, invoiceId, side, shared) {
    const result = {}
    const applications = ec.resource.script("component://mr-mantle/service/mantle/account/PaymentSettlement.js")
    const {dateFor} = settlement()
    let offers = offersFor(orderId, orderPartSeqId, invoiceId, {shared})
    if (!offers.length) return result
    // a draft sale takes no payment yet, so nothing is charged for it: its issue settles it (invoiceChanged)
    const invoice = one("mantle.account.invoice.Invoice", {invoiceId})
    if (invoice.invoiceTypeEnumId === "InvoiceSales" && invoice.statusId === "InvoiceInProcess") return result
    if (offers.some(p => p.isGroupPayment === "Y")) {
        applications.execute("lockApplication", {paymentIds: offers.map(p => p.paymentId), invoiceIds: [invoiceId]})
        offers = offersFor(orderId, orderPartSeqId, invoiceId, {lock: true})
    }
    const captures = ec.resource.script("component://mr-mantle/service/mantle/account/GroupCapture.js")
    let remaining = unpaidOf(invoiceId)
    const shipmentId = works().find(matches({step: "ship", invoiceId}))?.shipmentId
    // all of them before the first is charged; a shared payment proves its sellers below
    if (remaining.compare(0) > 0) {
        const {requireApplicable} = ec.resource.script("component://mr-mantle/service/mantle/account/InvoiceSettlement.js")
        for (const p of offers)
            if (p.isGroupPayment !== "Y" && p.paymentTypeEnumId === "PtInvoicePayment" && isCharged(p))
                requireApplicable(p.paymentId, invoiceId)
    }
    // a gateway that answers with an error, or not at all, is asked for nothing more of this invoice
    let failed = false
    // what waits covers this much of it: that is charged to no other payment
    let covered = toDecimal(0)
    const uncovered = () => remaining.subtract(covered)
    const wait = (text, amount) => {
        covered = covered.add(amount)
        ec.logger.warn(text)
        ec.message.addMessage(text, "warning")
    }
    for (const offer of offers) {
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
                amount = min(amount, uncovered())
                if (amount.compare(0) <= 0) continue
                applications.execute("checkApplication", {paymentId, invoiceId, amount, appliedDate: ec.user.nowTimestamp})
                const capture = settle(() => captures.captureGroup({orderId, orderPartSeqId, paymentId, invoiceId, amount}))
                if (capture.held) break
                amount = min(amount, capture.availableAmount)
            } else if (!captures.applicable(paymentId)) {
                wait(
                    "PAYMENT_UNPOSTED: Payment " +
                        paymentId +
                        " waits: its posting is in the error journal. Post it, " +
                        "then apply it to invoice " +
                        invoiceId,
                    amount
                )
                continue
            }
        } else {
            amount = min(amount, offer.most ?? unappliedOf(paymentId))
            if (amount.compare(0) <= 0 || (failed && !taken(offer))) continue
            if (!offer.waits && !taken(offer) && uncovered().compare(0) <= 0) continue
            if (["PmntPromised", "PmntAuthorized"].includes(offer.statusId) && (!offer.waits || offer.asks)) {
                call(service + "capture#SinglePayment", {paymentId, amount: offer.amount, ...side})
                failed = !isTaken(paymentId) && inError(paymentId)
            }
            if (offer.waits && !(offer.asks && isTaken(paymentId))) {
                wait(offer.waits, amount)
                continue
            }
            if (!isTaken(paymentId)) continue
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
        const appliedDate = offer.most && dateFor(one(PAY, {paymentId}), invoice)
        const applied = settle(() =>
            call(service + "apply#InvoicePayment", {paymentId, invoiceId, amount, ...side, ...(appliedDate ? {appliedDate} : {})})
        )
        if (applied.paymentApplicationId) result[paymentId] = applied.paymentApplicationId
        remaining = unpaidOf(invoiceId)
    }
    return result
}
const taken = p => ["PmntDelivered", "PmntConfirmed"].includes(p.statusId)
const isTaken = paymentId => taken(one(PAY, {paymentId}))
const unpaidOf = invoiceId => toDecimal(call("mantle.account.InvoiceServices.get#InvoiceTotal", {invoiceId}).unpaidTotal)
const unappliedOf = paymentId => toDecimal(call(service + "get#PaymentTotals", {paymentId}).unappliedTotal)

// Whether a payment is charged as the invoice takes it
const isCharged = p => (!p.waits || p.asks) && settlement().charges(p)
// Whether a payment's gateway answered last with an error, or not at all, its answer lost with the record of it too
function inError(paymentId) {
    const {unknown} = ec.resource.script("component://mr-mantle/service/mantle/account/GatewaySends.js")
    if (unknown(paymentId)) return true
    const [last] = Array.from(
        find("mantle.account.method.PaymentGatewayResponse", {paymentId}).orderBy("-paymentGatewayResponseId").limit(1).list()
    )
    return last?.resultError === "Y" || last?.resultUnknown === "Y"
}
// What issuing a draft of a sales order charges, as invoiceChanged will: [{paymentId, paymentMethodId, amount}], each payment whole.
function issueCharges(invoiceId) {
    const orderId = settlement().orderOf(invoiceId)
    const found = []
    let remaining = orderId ? unpaidOf(invoiceId) : toDecimal(0)
    const asked = new Set()
    for (const orderPartSeqId of orderId ? settlement().saleParts(orderId, invoiceId) : [])
        for (const p of offersFor(orderId, orderPartSeqId, invoiceId, {shared: false})) {
            if (remaining.compare(0) <= 0) return found
            if (asked.has(p.paymentId) || p.paymentTypeEnumId !== "PtInvoicePayment") continue
            asked.add(p.paymentId)
            if (!p.waits && isCharged(p))
                found.push({
                    paymentId: p.paymentId,
                    paymentMethodId: p.paymentMethodId,
                    amount: p.amount,
                    amountUomId: p.amountUomId
                })
            remaining = remaining.subtract(min(remaining, p.most ?? unappliedOf(p.paymentId)))
        }
    return found
}
;({
    within,
    application,
    apply,
    unapply,
    applyIssue,
    applyShipment,
    applyOrder,
    issue,
    finalize,
    invoiceChanged,
    issueCharges,
    guardApplication,
    shipmentPosting,
    checkRefund,
    undo,
    billings
})
