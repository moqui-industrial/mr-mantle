// A shipment consumes only the gross cash actually received, less applications and refunds.
// The shared payment lock serializes all sellers. Gateway responses survive a declined renewal.
const {one, find, call, denied, ms} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const PAYMENT = "mantle.account.payment.Payment"
const CONFIG = "mantle.account.method.PaymentGatewayConfig"
const RESP = "mantle.account.method.PaymentGatewayResponse"
const SVC = "mantle.account.PaymentServices."
const zero = toDecimal(0)
const unavailable = () => denied("GROUP_CAPTURE_INVALID", "Check the shared payment, seller and invoice allocation")
const books = () => ec.resource.script("component://mr-mantle/service/mantle/account/PaymentOrganizations.js")
const responses = (paymentId, kinds) => Array.from(find(RESP, {paymentId}).condition("paymentOperationEnumId", "in", kinds)
    .useCache(false).orderBy("-transactionDate,-paymentGatewayResponseId").list())
function captured(paymentId) {
    const payment = one(PAYMENT, {paymentId})
    const receipts = books().captureRows(paymentId)
    if (!receipts.length && ["PmntDelivered", "PmntConfirmed"].includes(payment?.statusId))
        return toDecimal(payment.amount)
    return receipts.reduce((sum, r) => sum.add(r.amount), zero)
}
function available(paymentId, gross) {
    for (const key of ["paymentId", "toPaymentId"])
        for (const row of find(PAYMENT + "Application", {[key]: paymentId}).useCache(false).list())
            gross = gross.subtract(row.amountApplied ?? 0)
    return gross.compare(0) < 0 ? zero : gross
}
function send(payment, config, operation, amount, identity) {
    const {paymentId, paymentGatewayConfigId} = payment
    const capture = operation === "capture"
    const operationKey = "group_" + ec.user.singleUseCodeHash(JSON.stringify([paymentId, operation, identity])).slice(0, 32)
    const opts = {paymentId, operation, operationKey, amount}
    const begin = call(SVC + "begin#PaymentGatewayOperation", opts)
    if (begin.blocked) return null
    const service = capture ? config.captureServiceName : config.authorizeServiceName
    // A sale-only operation would charge the remaining amount while renewing the authorization.
    if (!service || (!capture && service.includes("authorizeAndCapture#"))) return null
    const refusal = ec.resource.script("component://mr-mantle/service/mantle/account/TestGateways.js").refusal(config)
    if (refusal) denied("GATEWAY_UNAVAILABLE", refusal)
    const {idempotencyKey} = call(SVC + "make#GatewayIdempotencyKey", {...opts, payment, paymentGatewayConfigId})
    const {paymentGatewayResponseId} = begin.replay ? begin.paymentGatewayResponse : call(service, {paymentId, paymentGatewayConfigId, amount, operationKey, idempotencyKey})
    const row = paymentGatewayResponseId && one(RESP, {paymentGatewayResponseId})
    if (!row || row.paymentId !== paymentId || row.paymentGatewayConfigId !== paymentGatewayConfigId ||
        row.paymentOperationEnumId !== (capture ? "PgoCapture" : "PgoAuthorize") ||
        (row.operationKey && row.operationKey !== operationKey) || (row.idempotencyKey && row.idempotencyKey !== idempotencyKey) ||
        row.amountUomId !== payment.amountUomId || row.amount == null || !amount.eq(row.amount)) unavailable()
    if (begin.replay) {
        if (capture && row.captureInvoiceId !== identity) unavailable()
        return row
    }
    row.set("operationKey", operationKey)
    if (capture) row.set("captureInvoiceId", identity)
    row.update()
    return row
}
function captureGroup({orderId, orderPartSeqId, paymentId, invoiceId, amount}) {
    const payment = find(PAYMENT, {paymentId}).forUpdate(true).useCache(false).one()
    const groups = ec.resource.script("component://mr-mantle/service/mantle/order/OrderGroups.js")
    const invoice = invoiceId && one("mantle.account.invoice.Invoice", {invoiceId})
    const order = one("mantle.order.OrderHeader", {orderId})
    const wanted = toDecimal(amount ?? 0)
    if (!payment || !groups.sameGroup(payment, orderId) || !invoice || !order ||
        invoice.fromPartyId !== order.organizationPartyId || invoice.toPartyId !== payment.fromPartyId ||
        payment.amountUomId !== invoice.currencyUomId || wanted.compare(0) <= 0 ||
        !ec.l10n.roundCurrency(wanted, payment.amountUomId).eq(wanted)) unavailable()
    let gross = captured(paymentId)
    const result = held => ({held, capturedAmount: gross, availableAmount: available(paymentId, gross)})
    const hold = () => {
        call("mantle.order.OrderServices.hold#Order", {
            orderId, orderPartSeqId, holdTypeEnumId: "OhtPayment", sourceId: invoiceId,
            holdComment: "Payment for this shipment needs attention. Check its authorization and capture."
        })
        return result(true)
    }
    const free = available(paymentId, gross)
    if (free.compare(wanted) >= 0) return result(false)
    if (!["PmntAuthorized", "PmntPromised"].includes(payment.statusId)) return hold()
    const config = payment.paymentGatewayConfigId && one(CONFIG, {paymentGatewayConfigId: payment.paymentGatewayConfigId})
    if (!config) return hold()
    const remaining = toDecimal(payment.amount).subtract(gross)
    const needed = wanted.subtract(free)
    if (needed.compare(remaining) > 0 || responses(paymentId, ["PgoCapture"])
        .some(r => r.captureInvoiceId === invoiceId && r.resultSuccess === "Y")) return hold()
    if (books().collectedElsewhere(paymentId)) return hold()
    // nor would a capture post on a closed or locked day: it posts at its own time
    const closed = ec.resource.script("component://mr-mantle/service/mantle/ledger/PostingGuard.js")
        .cashFindings(paymentId, {at: ec.user.nowTimestamp, invoiceId})
    if (closed.length) denied(closed[0].code, closed.map(row => row.message).join("; "))
    // A gateway that takes one capture is asked for all the group's orders need, so the next seller's shipment finds its
    // money, and not for what a discount has taken off them since the authorization.
    const multi = config.supportsMultipleCaptures === "Y"
    const unmet = groups.needed(paymentId).subtract(gross)
    const charge = multi ? needed : unmet.compare(needed) < 0 ? needed : unmet.compare(remaining) > 0 ? remaining : unmet
    const auth = responses(paymentId, ["PgoAuthorize"]).find(r => r.resultSuccess === "Y")
    const expired = auth?.authorizationExpiresDate && ms(auth.authorizationExpiresDate) <= ms(ec.user.nowTimestamp)
    if (expired || payment.statusId === "PmntPromised" || (!auth && !payment.paymentRefNum)) {
        const renewed = send(payment, config, "authorize", multi ? remaining : charge, auth?.paymentGatewayResponseId || "initial")
        if (renewed?.resultSuccess !== "Y" || !renewed.referenceNum) return hold()
        payment.set("paymentRefNum", renewed.referenceNum).set("paymentAuthCode", renewed.approvalCode || null)
            .set("statusId", "PmntAuthorized").update()
    }
    const receipt = send(payment, config, "capture", charge, invoiceId)
    if (receipt?.resultSuccess !== "Y") return hold()
    gross = captured(paymentId)
    if (gross.compare(payment.amount) > 0) unavailable()
    ec.resource.script("component://mr-mantle/service/mantle/ledger/GroupPosting.js")
        .postCapture(paymentId, receipt.paymentGatewayResponseId)
    // the one capture is the payment: its gateway takes no more of the authorization
    if (!multi || gross.eq(payment.amount)) {
        const current = find(PAYMENT, {paymentId}).useCache(false).one()
        current.set("amount", gross).set("effectiveDate", current.effectiveDate || ec.user.nowTimestamp).set("statusId", "PmntDelivered").update()
    }
    return result(false)
}
;({captured, available, captureGroup})
