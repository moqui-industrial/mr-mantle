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
// A shared payment is to its first seller, whose the captures of it are too: who ships for another seller has no part in it, so its
// gateway is asked in the system's name (OtherCompany.js), once captureGroup has checked the invoice and the order.
const ofPayment = ({fromPartyId, toPartyId}, work) =>
    ec.resource.script("component://mr-mantle/service/mantle/party/OtherCompany.js").run([[fromPartyId, toPartyId]], work)
const gatewaySends = () => ec.resource.script("component://mr-mantle/service/mantle/account/GatewaySends.js")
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
const reload = paymentId => find(PAYMENT, {paymentId}).forUpdate(true).useCache(false).one()
const takesOne = payment => !payment.paymentGatewayConfigId ||
    one(CONFIG, {paymentGatewayConfigId: payment.paymentGatewayConfigId})?.supportsMultipleCaptures !== "Y"
// Records the money of the captures that are done: posts each that has no posting yet, at its own amount, and delivers the
// payment once its gateway takes no more of the authorization. Money taken is recorded whatever refuses its posting, which then
// waits in the error journal.
function record(paymentId) {
    const receipts = books().captureRows(paymentId)
    if (!receipts.length) return
    const posted = new Set(books().legs(paymentId).filter(leg => leg.acctgTransId).map(leg => leg.paymentGatewayResponseId))
    const posting = ec.resource.script("component://mr-mantle/service/mantle/ledger/GroupPosting.js")
    ec.resource.script("component://mr-mantle/service/mantle/account/InvoiceSettlement.js").recording(paymentId, () => {
        for (const {paymentGatewayResponseId} of receipts)
            if (!posted.has(paymentGatewayResponseId)) posting.postCapture(paymentId, paymentGatewayResponseId)
        const payment = reload(paymentId)
        const gross = captured(paymentId)
        if (!["PmntAuthorized", "PmntPromised"].includes(payment.statusId) || !(takesOne(payment) || gross.eq(payment.amount))) return
        payment.set("amount", gross).set("effectiveDate", payment.effectiveDate || ec.user.nowTimestamp).set("statusId", "PmntDelivered").update()
    })
}
// What a lookup of a shared payment found of a capture whose answer was pending or lost, or of a renewal. The gateway names the
// capture (operationFound), or says the payment's money was taken when this is the only capture asked of it.
function found(paymentId, details) {
    const {paymentGatewayResponseId, operationFound, gatewayStatusId} = details
    if (operationFound && one(RESP, {paymentGatewayResponseId})?.paymentOperationEnumId === "PgoAuthorize")
        return foundRenewal(paymentId, details)
    const request = books().openCaptures(paymentId).find(row => row.paymentGatewayResponseId === paymentGatewayResponseId)
    if (!request) return
    const taken = ["PmntDelivered", "PmntConfirmed"].includes(gatewayStatusId) && !books().captureRows(paymentId).length
    if (operationFound === false) request.set("resultUnknown", "Y").set("outcomeFound", "N")
    else if (operationFound || taken) request.set("resultSuccess", "Y").set("outcomeFound", "Y")
    else return
    request.set("outcomeResolvedDate", request.outcomeResolvedDate || ec.user.nowTimestamp).update()
    record(paymentId)
}
// The renewal of an authorized payment's authorization: the next capture is taken from it, or its shipment held when it was refused.
function foundRenewal(paymentId, {paymentGatewayResponseId, gatewayStatusId, referenceNum, approvalCode}) {
    const payment = reload(paymentId)
    if (payment.statusId !== "PmntAuthorized" || !["PmntAuthorized", "PmntDeclined"].includes(gatewayStatusId)) return
    const done = gatewayStatusId === "PmntAuthorized" && !!referenceNum
    const answer = one(RESP, {paymentGatewayResponseId})
    if (!done) return void answer.set("resultDeclined", "Y").update()
    answer.set("resultSuccess", "Y").set("referenceNum", referenceNum).set("approvalCode", approvalCode || null).update()
    payment.set("paymentRefNum", referenceNum).set("paymentAuthCode", approvalCode || null).update()
}
// Whether the gateway may hold only a part of the authorization, so its status says nothing of the payment's own
const partly = payment => payment.isGroupPayment === "Y" && !["PmntDelivered", "PmntConfirmed"].includes(payment.statusId) &&
    (books().captureRows(payment.paymentId).length > 0 || books().openCaptures(payment.paymentId).length > 0)
// A capture whose posting waits in the error journal cannot be applied yet
const unposted = paymentId => books().legs(paymentId).some(({paymentGatewayResponseId, acctgTransId}) => paymentGatewayResponseId &&
    acctgTransId && one("mantle.ledger.transaction.AcctgTrans", {acctgTransId})?.isPosted !== "Y")
// Whether the money a delivered shared payment has can be applied: each capture posted, now if it was not
function applicable(paymentId) {
    record(paymentId)
    return !unposted(paymentId)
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
    const parameters = {paymentId, paymentGatewayConfigId, amount, operationKey, idempotencyKey}
    const captureInvoiceId = capture ? identity : null
    const {paymentGatewayResponseId} = begin.replay
        ? begin.paymentGatewayResponse
        : gatewaySends().send({operation, payment, config, parameters, captureInvoiceId}) || {}
    const row = paymentGatewayResponseId && one(RESP, {paymentGatewayResponseId})
    if (!row || row.paymentId !== paymentId || row.paymentGatewayConfigId !== paymentGatewayConfigId ||
        row.paymentOperationEnumId !== (capture ? "PgoCapture" : "PgoAuthorize") ||
        (row.operationKey && row.operationKey !== operationKey) || (row.idempotencyKey && row.idempotencyKey !== idempotencyKey) ||
        row.amountUomId !== payment.amountUomId || row.amount == null || !amount.eq(row.amount)) unavailable()
    if (capture && row.captureInvoiceId !== identity) unavailable()
    return row
}
function captureGroup({orderId, orderPartSeqId, paymentId, invoiceId, amount}) {
    let payment = reload(paymentId)
    const groups = ec.resource.script("component://mr-mantle/service/mantle/order/OrderGroups.js")
    const invoice = invoiceId && one("mantle.account.invoice.Invoice", {invoiceId})
    const order = one("mantle.order.OrderHeader", {orderId})
    const wanted = toDecimal(amount ?? 0)
    if (!payment || !groups.sameGroup(payment, orderId) || !invoice || !order ||
        invoice.fromPartyId !== order.organizationPartyId || invoice.toPartyId !== payment.fromPartyId ||
        payment.amountUomId !== invoice.currencyUomId || wanted.compare(0) <= 0 ||
        !ec.l10n.roundCurrency(wanted, payment.amountUomId).eq(wanted)) unavailable()
    // what the gateway did for a change that then failed counts first, for whichever invoice it was
    gatewaySends().recordLost(paymentId)
    record(paymentId)
    let gross = captured(paymentId)
    const result = held => ({held, capturedAmount: gross, availableAmount: available(paymentId, gross)})
    const hold = () => {
        call("mantle.order.OrderServices.hold#Order", {
            orderId, orderPartSeqId, holdTypeEnumId: "OhtPayment",
            recordEntityName: "mantle.account.invoice.Invoice", recordId: invoiceId,
            holdComment: "Payment for this shipment needs attention. Check its authorization and capture."
        })
        return result(true)
    }
    let free = available(paymentId, gross)
    // a capture with no answer yet is looked up, not asked again: this shipment may need another amount than it did
    if (free.compare(wanted) < 0 && books().openCaptures(paymentId).length) {
        ofPayment(payment, () => call(SVC + "get#SinglePaymentGatewayDetails", {paymentId}))
        if (books().openCaptures(paymentId).length) return hold()
        gross = captured(paymentId)
        free = available(paymentId, gross)
    }
    payment = reload(paymentId)
    if (unposted(paymentId)) return hold()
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
        const renewed = ofPayment(payment, () =>
            send(payment, config, "authorize", multi ? remaining : charge, auth?.paymentGatewayResponseId || "initial")
        )
        if (renewed?.resultSuccess !== "Y" || !renewed.referenceNum) return hold()
        payment = reload(paymentId)
        payment.set("paymentRefNum", renewed.referenceNum).set("paymentAuthCode", renewed.approvalCode || null)
            .set("statusId", "PmntAuthorized").update()
    }
    const receipt = ofPayment(payment, () => send(payment, config, "capture", charge, invoiceId))
    if (receipt?.resultSuccess !== "Y") return hold()
    gross = captured(paymentId)
    if (gross.compare(payment.amount) > 0) unavailable()
    record(paymentId)
    return result(unposted(paymentId))
}
;({captured, available, captureGroup, applicable, record, found, partly})
