// This software is in the public domain under CC0 1.0 Universal plus a
// Grant of Patent License.
//
// To the extent possible under law, the author(s) have dedicated all
// copyright and related and neighboring rights to this software to the
// public domain worldwide. This software is distributed without any
// warranty.
//
// You should have received a copy of the CC0 Public Domain Dedication
// along with this software (see the LICENSE.md file). If not, see
// <http://creativecommons.org/publicdomain/zero/1.0/>.

// What a payment's gateway has and has not answered.
//
// - Every operation goes to a payment's gateway through send, which first stores a PaymentGatewaySend in a transaction of its own,
//   and the gateway's answer on it in another. The row is deleted in the transaction that records the answer, so a rollback, a
//   transaction out of time or a stopped server leaves it. take is what an answer does to the payment, prompt or late.
// - recordLost makes a row left a PaymentGatewayResponse, in the transaction that holds the payment next: that of
//   begin#PaymentGatewayOperation, before anything else of the payment is sent, or of get#SinglePaymentGatewayDetails. An answer
//   the row has does to the payment what it would have done then; without one the response has resultUnknown Y, and the gateway
//   is asked by the key it was sent with.
// - An approval is for what was sent, so a payment that differs by then becomes as it was sent: its amount, its method and, as with
//   every answer, its gateway. One in another currency is not taken, and neither is one kept for longer than an approval holds
//   (mantle@payment-approval-days): its outcome is unknown, and the gateway is asked.
// - An authorization the gateway has not decided (held for its review, or its payer at a hosted page) is a response with no result
//   until a lookup or a person tells its outcome (outcomeResolvedDate).
// - A person may record what the gateway did (recordOutcome). It may have done otherwise, so an authorization or a refund
//   recorded as not done, and an approval recorded as released, is asked about for some time after (notDone, askNotDone).
// - An approval stands until it is captured, released or ended there, also when the payment waits again (its capture was
//   declined): it is used or released before the payment is sent again (useStanding), wherever that is asked for.
// - Money a gateway took is refunded, not cancelled: requireMoneyBack refuses to end or set back such a payment at every door,
//   until all of it is given back.
// - unanswered is the check of everything that changes a payment's amount or method, cancels it or sends it again: the answer
//   is for the payment as it was sent.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {text} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {find, one, rows, call, probe, denied, ms} = lib
const SEND = "mantle.account.method.PaymentGatewaySend"
const R = "mantle.account.method.PaymentGatewayResponse"
const P = "mantle.account.payment.Payment"
const ATTEMPT = "mantle.account.payment.PortalPaymentAttempt"
const SVC = "mantle.account.PaymentServices."
const SENDING = "mantle.gatewaySend"
const authorizations = ["PgoAuthorize", "PgoAuthAndCapture"]
// An adapter refuses a release with this when the gateway has taken the money already.
const CAPTURED = "ALREADY_CAPTURED"
const TAKEN_OTHER = "GATEWAY_TAKEN_OTHER"
const approvedStatuses = ["PmntAuthorized", "PmntDelivered", "PmntConfirmed"]
const takesAtOnce = config => String(config.authorizeServiceName).includes("authorizeAndCapture#")
// The operations: the gateway's service, what each is recorded as, and what a gateway without the service does not do.
const operations = {
    authorize: {
        service: "authorizeServiceName",
        enumId: config => (takesAtOnce(config) ? "PgoAuthAndCapture" : "PgoAuthorize"),
        does: "authorizes"
    },
    capture: {service: "captureServiceName", enumId: () => "PgoCapture", does: "captures"},
    release: {service: "releaseServiceName", enumId: () => "PgoRelease", does: "releases"},
    refund: {service: "refundServiceName", enumId: () => "PgoRefund", does: "refunds"}
}
const refusals = ["resultDeclined", "resultError", "resultNsf", "resultBadExpire", "resultBadCardNumber"]
const results = ["resultSuccess", ...refusals]
// What a send keeps of its answer beside the results.
const told = ["referenceNum", "altReference", "approvalCode", "reasonCode", "authorizationExpiresDate"]
const flagged = (row, names) => names.some(name => row[name] === "Y")
const dayMillis = 86400000
// The days of a setting of the mantle element, as a time.
const daysOf = name => ec.resource.script("component://mr-mantle/service/mantle/other/Limits.js").limit(name) * dayMillis

// ===== the send =====
// Work on a send in a transaction of its own, whatever has become of the caller's. It waits for nothing the caller holds: a send
// has no foreign key.
function apart(label, work) {
    const was = ec.artifactExecution.disableAuthz()
    try {
        return ec.transaction.runRequireNew(null, "Error " + label + " what a payment's gateway was sent", work)
    } finally {
        if (!was) ec.artifactExecution.enableAuthz()
    }
}
function store({operation, payment, config, parameters, organizationPartyId, captureInvoiceId}) {
    return apart(
        "recording",
        () =>
            ec.entity
                .makeValue(SEND)
                .setAll({
                    paymentGatewayConfigId: config.paymentGatewayConfigId,
                    paymentOperationEnumId: operations[operation].enumId(config),
                    paymentId: payment.paymentId,
                    refundPaymentId: parameters.refundPaymentId,
                    paymentMethodId: payment.paymentMethodId,
                    finAccountId: payment.finAccountId,
                    amount: parameters.amount ?? payment.amount,
                    amountUomId: payment.amountUomId,
                    fromPartyId: payment.fromPartyId,
                    toPartyId: payment.toPartyId,
                    organizationPartyId,
                    captureInvoiceId,
                    operationKey: parameters.operationKey,
                    idempotencyKey: parameters.idempotencyKey,
                    sentDate: ec.user.nowTimestamp
                })
                .setSequencedIdPrimary()
                .create().paymentGatewaySendId
    )
}
const remove = paymentGatewaySendId => find(SEND, {paymentGatewaySendId}).deleteAll()
// The gateway's answer, kept on its send whatever becomes of the caller's transaction; one that says the outcome is unknown is none.
function keep(paymentGatewaySendId, answer) {
    if (answer.resultUnknown === "Y") return
    const values = {answeredDate: ec.user.nowTimestamp}
    for (const name of told) values[name] = answer[name]
    for (const name of results) values[name] = answer[name] === "Y" ? "Y" : "N"
    try {
        apart("recording", () => find(SEND, {paymentGatewaySendId}).updateAll(values))
    } catch (failed) {
        // the caller still records the answer
        ec.logger.error("The answer to send " + paymentGatewaySendId + " is only on its response: " + failed.message)
    }
}
// The response an adapter recorded: the one it names, else the one of the operation's idempotency key, which no lookup has told the
// outcome of (a retry of an operation the gateway had not done has the key of the first).
function answerOf(out, {paymentId, idempotencyKey}) {
    if (out.paymentGatewayResponseId) return one(R, {paymentGatewayResponseId: out.paymentGatewayResponseId})
    return (idempotencyKey && answersOf(paymentId).find(row => row.idempotencyKey === idempotencyKey && !row.outcomeResolvedDate)) || null
}
// One operation (a key of operations) of the payment sent to its gateway with the service's parameters, the payment's row locked by the
// caller: the response the adapter recorded; one that says nothing of what it sent leaves a response whose outcome is unknown, and one
// that failed before it sent anything none (null). organizationPartyId is the side the payment is made in, as the caller names it, and
// captureInvoiceId the invoice a shared payment's capture is for. The local gateway's send is not recorded: its answer is in this
// database and a rollback undoes it with the rest.
function send({operation, payment, config, parameters, organizationPartyId, captureInvoiceId}) {
    const {paymentId} = payment
    const {service: name, does} = operations[operation]
    const service = config[name]
    if (!ec.service.getServiceDefinition(service))
        denied("GATEWAY_UNAVAILABLE", "Payment gateway " + config.paymentGatewayConfigId + " names no service that " + does)
    const finish = out => {
        const answer = answerOf(out, parameters)
        if (!answer) ec.logger.error("Service " + service + " answered nothing for payment " + paymentId)
        else if (parameters.operationKey) {
            const {paymentGatewayResponseId} = answer
            call("update#" + R, {paymentGatewayResponseId, operationKey: parameters.operationKey, captureInvoiceId})
        }
        return answer
    }
    if (config.paymentGatewayTypeEnumId === "PgtFinancialAccount") return finish(call(service, parameters))
    const shared = ec.context.sharedMap
    const paymentGatewaySendId = store({operation, payment, config, parameters, organizationPartyId, captureInvoiceId})
    // an adapter that does not say counts as one that sent
    shared[SENDING] = "sent"
    const discardUnsent = () => {
        if (shared[SENDING] !== "preparing") return false
        apart("removing", () => remove(paymentGatewaySendId))
        return true
    }
    try {
        const out = call(service, parameters)
        // refused before it was sent: whatever becomes of this transaction, the gateway has nothing
        const unsent = discardUnsent()
        const answer = finish(out)
        if (unsent) {
            if (answer && answer.resultSuccess !== "Y")
                call("update#" + R, {paymentGatewayResponseId: answer.paymentGatewayResponseId, notSent: "Y"})
            return answer
        }
        if (!answer)
            return respond(one(SEND, {paymentGatewaySendId}), "The gateway's service did not say what the gateway answered")
        keep(paymentGatewaySendId, answer)
        remove(paymentGatewaySendId)
        return answer
    } catch (error) {
        try {
            discardUnsent()
        } catch (failed) {
            // it stays for its lookup; the caller is told why nothing was sent
            ec.logger.error("Send " + paymentGatewaySendId + " of payment " + paymentId + " is still open: " + failed.message)
        }
        throw error
    } finally {
        delete shared[SENDING]
    }
}
// An adapter says where it is (ext/account/gateway/GatewayLib.js): preparing a request, then sending it.
function say(state) {
    if (ec.context.sharedMap[SENDING]) ec.context.sharedMap[SENDING] = state
}

// What a gateway's answer does to its payment. p: {paymentId, paymentGatewayConfigId, answer, organizationPartyId, direction}, and for
// a refund the refundPaymentId and amount it was sent with; it answers its refund payment's id, or null.
function take(p) {
    const {paymentOperationEnumId} = p.answer
    if (paymentOperationEnumId === "PgoRefund") return takeRefund(p)
    if (paymentOperationEnumId === "PgoCapture") takeCapture(p)
    else if (paymentOperationEnumId === "PgoRelease") takeRelease(p)
    else takeAuthorization(p)
    return null
}
const settlement = () => ec.resource.script("component://mr-mantle/service/mantle/account/InvoiceSettlement.js")
// Authorized, delivered at once by a sale, declined, or with the reference of one the gateway still decides, by which its lookup and the
// gateway's notices find it.
function takeAuthorization({paymentId, paymentGatewayConfigId, answer, organizationPartyId, direction}) {
    const {referenceNum, approvalCode} = answer
    if (answer.resultSuccess === "Y") {
        const captured = answer.paymentOperationEnumId === "PgoAuthAndCapture"
        settlement().charged(SVC + "record#PaymentAuthorized", {
            paymentId,
            paymentGatewayConfigId,
            approvalCode,
            referenceNum,
            captured,
            effectiveDate: answer.transactionDate,
            organizationPartyId,
            direction
        })
    } else if (answer.resultDeclined === "Y") call("update#" + P, {paymentId, statusId: "PmntDeclined", paymentGatewayConfigId})
    else if (referenceNum && answer.resultUnknown !== "Y" && !flagged(answer, refusals))
        call("update#" + P, {paymentId, paymentRefNum: referenceNum, paymentGatewayConfigId})
}
// Delivered on the day of the capture, or declined. A shared payment's captures are each recorded at their own amount, and one refused
// leaves it as it is.
function takeCapture({paymentId, answer, organizationPartyId, direction}) {
    if (one(P, {paymentId}).isGroupPayment === "Y")
        ec.resource.script("component://mr-mantle/service/mantle/account/GroupCapture.js").record(paymentId)
    else if (answer.resultSuccess === "Y") {
        const effectiveDate = one(P, {paymentId}).effectiveDate || answer.transactionDate || ec.user.nowTimestamp
        const statusId = "PmntDelivered"
        tookPart(one(P, {paymentId}), answer)
        settlement().charged("update#" + P, {paymentId, statusId, effectiveDate, organizationPartyId, direction})
    } else if (answer.resultDeclined === "Y") call("update#" + P, {paymentId, statusId: "PmntDeclined"})
}
// The capture that a lookup which finds the money taken is of: the last one, lost or recorded as not done by mistake, unless the
// payment was authorized again after it. Or null.
function lostCapture(paymentId) {
    const last = answersOf(paymentId).find(row => [...authorizations, "PgoCapture"].includes(row.paymentOperationEnumId))
    const lost = last && (last.outcomeByHand === "Y" || (last.resultUnknown === "Y" && last.outcomeFound !== "N"))
    return lost && last.paymentOperationEnumId === "PgoCapture" ? last : null
}
// A capture of a part makes the payment that amount: a gateway that captures once gives the rest back to the card. With no
// answer, that of lostCapture, or what a lookup says it took.
function tookPart({paymentId, amount, isGroupPayment}, taken = null, capturedAmount = null) {
    const answer = taken || lostCapture(paymentId)
    const part = capturedAmount ?? answer?.amount
    if (answer?.paymentOperationEnumId !== "PgoCapture" || part == null || isGroupPayment === "Y") return
    if (toDecimal(part).compare(amount ?? 0) < 0) call("update#" + P, {paymentId, amount: part})
}
// Promised again, without the authorization's references. One whose capture was declined stays declined.
const released = ({paymentId, statusId}) => ({
    paymentId,
    statusId: statusId === "PmntDeclined" ? statusId : "PmntPromised",
    paymentAuthCode: null,
    paymentRefNum: null
})
// A release refused because the money was taken (CAPTURED) is told as a lookup's that does not say how much; one that is done leaves
// nothing of that to settle.
function takeRelease({paymentId, answer}) {
    const done = answer.resultSuccess === "Y"
    if (done || answer.reasonCode === CAPTURED)
        takenOther(paymentId, {gatewayStatusId: done ? "PmntPromised" : "PmntDelivered"}, {strict: true})
    if (!done) return
    // what a cancel released says which one, in the payment's history
    const because = ec.resource.script("component://mr-mantle/service/mantle/account/OrderReleases.js").because()
    call("update#" + P, {...released(one(P, {paymentId})), ...(because ? {statusId_changeReason: because} : {})})
}
// The refund payment delivered, and applied to the payment it gives back (one made for a return's credit is applied to it by its
// delivery), or declined. A refund with no payment of its own yet gets one when the gateway did it, still decides it or may have done
// it: promised, it counts against the original, and its lookup completes it.
function takeRefund({paymentId, paymentGatewayConfigId, answer, refundPaymentId, amount}) {
    const {paymentGatewayResponseId} = answer
    const referenceNum = knownReference(answer)
    const original = one(P, {paymentId})
    const done = answer.resultSuccess === "Y"
    const open = answer.resultUnknown === "Y" || (!!referenceNum && !flagged(answer, refusals))
    const values = {
        amount: amount ?? answer.amount,
        paymentMethodId: original.toPaymentMethodId,
        toPaymentMethodId: original.paymentMethodId,
        paymentInstrumentEnumId: original.paymentInstrumentEnumId,
        paymentGatewayConfigId
    }
    const refund = refundPaymentId ? one(P, {paymentId: refundPaymentId}) : null
    if (!refund && (done || open))
        refundPaymentId = call(SVC + "create#RefundPayment", {
            paymentId,
            statusId: "PmntPromised",
            paymentRefNum: referenceNum,
            ...values
        }).paymentId
    if (!refundPaymentId) return null
    if (done) {
        const made = refund || one(P, {paymentId: refundPaymentId})
        settlement().charged("update#" + P, {
            ...values,
            paymentId: refundPaymentId,
            statusId: "PmntDelivered",
            paymentRefNum: referenceNum || made.paymentRefNum,
            effectiveDate: made.effectiveDate || answer.transactionDate || ec.user.nowTimestamp,
            refundForPaymentId: paymentId,
            organizationPartyId: made.fromPartyId
        })
        if (!made.forInvoiceId) settlement().taken(SVC + "apply#RefundPayment", {paymentId: refundPaymentId})
    } else if (refund && answer.resultDeclined === "Y")
        call("update#" + P, {paymentId: refundPaymentId, statusId: "PmntDeclined"})
    else if (refund && referenceNum)
        call("update#" + P, {paymentId: refundPaymentId, paymentRefNum: referenceNum, paymentGatewayConfigId})
    call("update#" + R, {paymentGatewayResponseId, refundPaymentId})
    return refundPaymentId
}

// ===== what is not answered =====
// The rows of the payment, or of the refund it is.
function ofPayment(query, paymentId) {
    const {conditionFactory} = ec.entity
    return query.condition(
        conditionFactory.makeCondition(
            conditionFactory.makeCondition("paymentId", "equals", paymentId),
            "or",
            conditionFactory.makeCondition("refundPaymentId", "equals", paymentId)
        )
    )
}
const sendsOf = paymentId =>
    Array.from(ofPayment(find(SEND), paymentId).orderBy("sentDate").orderBy("paymentGatewaySendId").list())
// The sends left that may hold money at the gateway: one it refused holds none.
const openSends = paymentId => sendsOf(paymentId).filter(row => !row.answeredDate || !flagged(row, refusals))
// The payment's gateway responses, the newest first.
const answersOf = paymentId =>
    Array.from(find(R, {paymentId}).useCache(false).orderBy("-transactionDate").orderBy("-paymentGatewayResponseId").list())
// The payment's responses, or those of the refund it is, whose outcome no one has told yet, the newest first.
function unknownAnswers(paymentId) {
    return Array.from(
        ofPayment(find(R, {resultUnknown: "Y"}), paymentId)
            .condition("outcomeResolvedDate", "is-null", null)
            .useCache(false)
            .orderBy("-transactionDate")
            .orderBy("-paymentGatewayResponseId")
            .list()
    )
}
// The refund payment of a send, while it is there: one made in the transaction that ended is gone with it.
const refundOf = row => (row.refundPaymentId && one(P, {paymentId: row.refundPaymentId})?.paymentId) || null
// What the open sends of refunds that have no refund payment take of the payment: the gateway may have given it back.
const lostRefundTotal = paymentId =>
    openSends(paymentId)
        .filter(row => row.paymentOperationEnumId === "PgoRefund" && row.paymentId === paymentId && !refundOf(row))
        .reduce((total, row) => total.add(row.amount ?? 0), toDecimal(0))
// Whether the answer of an operation of the payment, or of a refund of it, is not known.
const unknown = paymentId => openSends(paymentId).length > 0 || unknownAnswers(paymentId).length > 0
// The same with a send the gateway refused, which the next lookup records: for a caller that then asks for one.
const unrecorded = paymentId => sendsOf(paymentId).length > 0 || unknown(paymentId)
// Whether a send of the payment has the gateway's approval of its authorization, which the next try to authorize it takes without sending anything.
const approved = paymentId =>
    sendsOf(paymentId).some(row => authorizations.includes(row.paymentOperationEnumId) && row.resultSuccess === "Y") &&
    !unknownAnswers(paymentId).length
// Whether the gateway did what the response is of: what a lookup or a person told since goes before its answer.
const did = row => (row.outcomeFound ? row.outcomeFound === "Y" : row.resultSuccess === "Y")
// What became of a refund that its gateway answered: done; notDone, only where that is certain; else unknown. The first that holds, each
// surer than those after it:
// 1. its refund payment is delivered or confirmed: the money went back, whoever told it;
// 2. a person recorded that it was not made: unknown while the gateway may still tell otherwise, then not done;
// 3. a lookup found that the gateway has none of it: not done;
// 4. its refund payment is declined, which its gateway said at once, later or to a lookup, which then finds the refund (outcomeFound Y)
//    and no money moved: not done;
// 5. the answer is a refusal, an error too, or it was never sent (authorize#Payment: not done, may be sent again): not done;
// 6. it has a refund payment still: that is promised (pending, under review, or its settlement failed), or a person ended it, which says
//    nothing of the gateway: unknown;
// 7. with no refund payment only the answer tells: done, or its outcome is not known.
function refundOutcome(row, refund) {
    if (paidStatuses.includes(refund?.statusId)) return "done"
    if (row.outcomeByHand === "Y" && row.outcomeFound !== "Y") return mayStillTell(row) ? "unknown" : "notDone"
    if (row.outcomeFound === "N" || refund?.statusId === "PmntDeclined") return "notDone"
    if (row.resultUnknown !== "Y" && (row.notSent === "Y" || flagged(row, refusals))) return "notDone"
    return !refund && did(row) ? "done" : "unknown"
}
// Each refund of the payment asked of its gateway, the newest first: {operationKey, amount, askedDate, refundPaymentId, counted (what it
// takes of the payment in PaymentRuns.js refundTotal), outcome (refundOutcome), notSent, message}.
function refundsAsked(paymentId) {
    const seen = (row, refund, outcome) => ({
        operationKey: row.operationKey,
        amount: row.amount,
        askedDate: row.sentDate || row.transactionDate,
        refundPaymentId: refund?.paymentId || null,
        counted: refund && !["PmntCancelled", "PmntVoid", "PmntDeclined"].includes(refund.statusId) ? refund.amount : 0,
        outcome,
        notSent: row.notSent === "Y",
        message: row.reasonMessage
    })
    const isRefund = row => row.paymentOperationEnumId === "PgoRefund" && row.paymentId === paymentId
    const paymentOf = row => (row.refundPaymentId ? one(P, {paymentId: row.refundPaymentId}) : null)
    const sent = sendsOf(paymentId)
        .filter(isRefund)
        .reverse()
        .map(row => {
            const refund = paymentOf(row)
            const asked = seen(row, refund, "unknown")
            // one its gateway refused takes nothing, though its answer is still to be recorded (openSends)
            return refund || (row.answeredDate && flagged(row, refusals)) ? asked : {...asked, counted: row.amount ?? 0}
        })
    const answered = answersOf(paymentId)
        .filter(isRefund)
        .map(row => {
            const refund = paymentOf(row)
            return seen(row, refund, refundOutcome(row, refund))
        })
    return [...sent, ...answered]
}
// The response of the payment's last approved authorization, while the payment has a reference to capture it by. Or null.
const lastApproved = ({paymentId, paymentRefNum}) =>
    (paymentRefNum && answersOf(paymentId).find(row => authorizations.includes(row.paymentOperationEnumId) && did(row))) || null
const expired = ({authorizationExpiresDate}) =>
    !!authorizationExpiresDate && ms(authorizationExpiresDate) <= ms(ec.user.nowTimestamp)
// The approval an authorized payment has, unless it has expired; or null.
function approval(payment) {
    const row = payment.statusId === "PmntAuthorized" ? lastApproved(payment) : null
    return row && !expired(row) ? row : null
}
// A proposed payment that goes to its gateway, or went there, is promised: only from there can the gateway's answer be recorded.
function promise({paymentId, statusId}) {
    if (statusId === "PmntProposed") call("update#" + P, {paymentId, statusId: "PmntPromised"})
}
const waitingStatuses = ["PmntProposed", "PmntPromised", "PmntDeclined"]
// The payment's last authorization while its gateway still decides it (held for its review, or its payer at a hosted page), or null.
// Its outcome told since, or a release, ends it.
function undecided(payment) {
    if (!waitingStatuses.includes(payment.statusId)) return null
    const answers = answersOf(payment.paymentId)
    const at = answers.findIndex(row => authorizations.includes(row.paymentOperationEnumId))
    const last = answers[at]
    if (!last || last.outcomeResolvedDate || last.resultUnknown === "Y" || flagged(last, results)) return null
    const released = answers.slice(0, at).some(row => row.paymentOperationEnumId === "PgoRelease" && row.resultSuccess === "Y")
    return released ? null : last
}
// Whether the payment is open on its customer's payment page: not one whose approval was released, which has nothing to finish.
function onPage(paymentId) {
    if (!rows(ATTEMPT, {paymentId}).some(row => !row.settledDate)) return false
    const [last] = answersOf(paymentId)
    return !(last?.paymentOperationEnumId === "PgoRelease" && did(last))
}
// Whether a payment is held for its gateway's review: not one whose customer still pays at the gateway.
const held = payment => !!undecided(payment) && !onPage(payment.paymentId)
// The approval of a payment that waits again, as after a declined capture, while it may still hold the amount at the gateway;
// or null. It ends with the payment's reference: by a release, or when a lookup finds it ended. A shared payment has its own
// renewals.
function standing(payment) {
    if (!waitingStatuses.includes(payment.statusId) || payment.isGroupPayment === "Y") return null
    const row = lastApproved(payment)
    if (row?.paymentOperationEnumId !== "PgoAuthorize" || expired(row)) return null
    const captured = answersOf(payment.paymentId).some(
        later =>
            later.paymentOperationEnumId === "PgoCapture" &&
            did(later) &&
            ms(later.transactionDate) >= ms(row.transactionDate)
    )
    return captured ? null : row
}
// Whether the gateway of a response has a service here: the name of its configuration's field.
function gatewayDoes({paymentGatewayConfigId}, name) {
    const config = paymentGatewayConfigId && one("mantle.account.method.PaymentGatewayConfig", {paymentGatewayConfigId})
    return !!config?.[name] && !!ec.service.getServiceDefinition(config[name])
}
// The authorization of an authorized payment, or one that still stands, that its gateway can do nothing more with here, or
// null: it has no lookup and no release, and no capture or one whose last was refused. A shared payment is settled by its
// invoices.
function stranded(payment) {
    const authorized = payment.statusId === "PmntAuthorized" && payment.isGroupPayment !== "Y"
    if (!authorized && !standing(payment)) return null
    const answers = answersOf(payment.paymentId)
    const last = answers.find(row => authorizations.includes(row.paymentOperationEnumId))
    if (!last) return null
    const can = name => gatewayDoes(last, name)
    if (can("detailsServiceName") || can("releaseServiceName")) return null
    const captured = answers.find(row => row.paymentOperationEnumId === "PgoCapture")
    return can("captureServiceName") && !(captured && flagged(captured, refusals)) ? null : last
}
// The gateway's reference of an operation, or null: an unknown answer (a refused duplicate) may carry the one of another
// transaction, unless it is an approval not taken for its age or its currency.
const knownReference = row => (row && (row.resultUnknown !== "Y" || row.reasonCode === "ANSWER_OLD") ? row.referenceNum : null)
// The payment's last operation whose outcome is not known, or, held Y, that its gateway still decides; or null. An approval
// that nothing can be asked about any more (authorized Y) counts as waiting for its capture. One of a refund is
// its refund payment's. With what a person may do about it: ask the gateway (hasLookup), which also records an approval its send
// has, and record by hand what the gateway did (canRecord): where it has no lookup, or where one made a day or more after the
// send could not tell.
function openOperation(payment) {
    const {paymentId} = payment
    const lost =
        openSends(paymentId)
            .filter(row => (refundOf(row) || row.paymentId) === paymentId)
            .pop() ||
        unknownAnswers(paymentId).find(answer => (answer.refundPaymentId || paymentId) === paymentId)
    const waiting = lost || undecided(payment)
    const row = waiting || stranded(payment)
    if (!row) return null
    const authorized = !waiting
    const paymentOperationEnumId = authorized ? "PgoCapture" : row.paymentOperationEnumId
    const {paymentGatewayConfigId, amount, amountUomId, lookupDate} = row
    const config = paymentGatewayConfigId && one("mantle.account.method.PaymentGatewayConfig", {paymentGatewayConfigId})
    const hasLookup = !authorized && (!!config?.detailsServiceName || row.resultSuccess === "Y")
    const sentDate = row.sentDate || row.transactionDate
    return {
        paymentGatewayConfigId,
        paymentOperationEnumId,
        amount,
        amountUomId,
        referenceNum: knownReference(row),
        sentDate,
        paymentGatewayResponseId: row.paymentGatewayResponseId || null,
        held: !lost && !authorized,
        authorized,
        hasLookup,
        // no lookup yet is a time of 0
        canRecord: !hasLookup || ms(lookupDate) - ms(sentDate) >= dayMillis
    }
}
// Why the gateway's answer is still to come, {reasonCode, message}, or null: its answer was lost, it still decides, or the
// customer's payment page is open.
function unanswered(payment) {
    const why = (reasonCode, text) => ({reasonCode, message: "Payment " + payment.paymentId + " " + text})
    if (unknown(payment.paymentId))
        return why(
            "GATEWAY_OUTCOME_UNKNOWN",
            "was sent to its gateway and the answer is not known; it stays as it was sent until the gateway is asked"
        )
    if (undecided(payment))
        return why(
            "GATEWAY_OUTCOME_PENDING",
            "is with its gateway, which has not decided yet; it stays as it was sent until then"
        )
    if (waitingStatuses.includes(payment.statusId) && onPage(payment.paymentId))
        return why(
            "PAYMENT_ATTEMPT",
            "is open on the customer's payment page; it stays as it is until the customer has paid or left"
        )
    return null
}
function requireAnswered(payment) {
    const why = payment && unanswered(payment)
    if (why) denied(why.reasonCode, why.message)
}
// What names the payment at its gateway: its operations there, and the lookups of them, go by these.
const gatewayFields = ["paymentGatewayConfigId", "paymentRefNum", "paymentAuthCode"]
// ===== money a gateway took =====
const paidStatuses = ["PmntDelivered", "PmntConfirmed"]
// The gateway's answer by which it took the payment's money, or made the refund it is; or null: one recorded by hand, or whose
// approval was released before it was paid another way. The local gateway's money is in this database, and a void gives it back.
function movedBy(payment) {
    const {paymentId, statusId, paymentRefNum, isGroupPayment, refundForPaymentId} = payment
    if (!paidStatuses.includes(statusId) && isGroupPayment !== "Y") return null
    const captures = ["PgoCapture", "PgoAuthAndCapture"]
    const last = (list, enumIds) => list.find(row => enumIds.includes(row.paymentOperationEnumId) && did(row)) || null
    let row
    if (refundForPaymentId) row = last(rows(R, {refundPaymentId: paymentId}), ["PgoRefund"])
    else if (isGroupPayment === "Y") row = last(answersOf(paymentId), captures)
    else {
        row = last(answersOf(paymentId), [...captures, "PgoAuthorize", "PgoRelease"])
        // an approval was taken at the gateway itself when the payment has its reference
        const approvalTaken = !!paymentRefNum && (!row?.referenceNum || row.referenceNum === paymentRefNum)
        if (row?.paymentOperationEnumId === "PgoRelease") row = null
        if (row?.paymentOperationEnumId === "PgoAuthorize" && !approvalTaken) row = null
    }
    if (!row) return null
    const config = one("mantle.account.method.PaymentGatewayConfig", {paymentGatewayConfigId: row.paymentGatewayConfigId})
    return config?.paymentGatewayTypeEnumId === "PgtFinancialAccount" ? null : row
}
// What of the payment is given back, by the refunds that were made.
const refunded = paymentId =>
    rows(P, {refundForPaymentId: paymentId})
        .filter(row => paidStatuses.includes(row.statusId))
        .reduce((sum, row) => sum.add(row.amount ?? 0), toDecimal(0))
const isRefunded = paymentId => refunded(paymentId).compare(0) > 0
// Whether all of the payment is given back.
const givenBack = ({paymentId, amount}) => isRefunded(paymentId) && refunded(paymentId).compare(amount ?? 0) >= 0
// Whether a gateway took the payment's money and has not given all of it back, or made the refund it is.
function moneyTaken(paymentId) {
    const payment = one(P, {paymentId})
    return !!payment && !!movedBy(payment) && (!!payment.refundForPaymentId || !givenBack(payment))
}
// Whether the payment stays as it is paid: for that, or for a refund of it that was made, which would be left without it.
const staysPaid = paymentId => moneyTaken(paymentId) || isRefunded(paymentId)
// Refuses to cancel, void or set back such a payment, whoever asks. The gateway's own answers do not pass here.
function requireMoneyBack({paymentId, refundForPaymentId}) {
    if (!staysPaid(paymentId)) return
    if (!moneyTaken(paymentId))
        denied("REFUND_FUNDING_IMMUTABLE", "Payment " + paymentId + " was refunded; it stays with its refund and is not voided")
    denied(
        "GATEWAY_MONEY_TAKEN",
        refundForPaymentId
            ? "The gateway made refund " + paymentId + "; it is not cancelled"
            : "The gateway took the money of payment " +
                  paymentId +
                  "; refund it, do not cancel it. Take it off its invoice, then refund it through the gateway, or, when the " +
                  "money was given back there, record a refund with its reference"
    )
}
const lockWaits = ec.resource.script("component://mr-mantle/service/mantle/ledger/LockWaits.js")
// Refuses to end a payment its gateway has not answered, or whose money it took.
function requireEndable(payment) {
    requireAnswered(payment)
    requireMoneyBack(payment)
    if (takenThere(payment))
        denied(
            TAKEN_OTHER,
            "The gateway took money for payment " + payment.paymentId + " that is not recorded here; record it first"
        )
}
// Before payments end with what they were made for: each may end, which is checked before anything is sent, then what the
// gateways hold for them is released. One that is not released stops it, with why. Each is released in a transaction of its
// own, so that those released stay so here too when the caller's is undone; the caller has locked and changed none of them. A capture
// under way has the payment, and may want what the caller has locked, so the release waits for it a few seconds only.
function releaseToEnd(payments) {
    const done = []
    const stop = (reasonCode, message) =>
        denied(reasonCode, message + (done.length ? ". The gateway did release payment " + done.join(", ") + " before that" : ""))
    payments.forEach(requireEndable)
    // as it is for another transaction: this one keeps a payment as it first read it
    const look = (paymentId, check = () => null) =>
        apart("reading", () => {
            const now = one(P, {paymentId})
            return {why: check(now), held: !!(standing(now) || approval(now))}
        })
    for (const {paymentId} of payments.filter(row => (standing(row) || approval(row)) && look(row.paymentId).held)) {
        let answer = null
        let failure = null
        let inUse = false
        try {
            const {paymentGatewayResponseId} = lockWaits.apart(P, paymentId, "Error releasing payment " + paymentId, () =>
                call(SVC + "release#SinglePayment", {paymentId})
            )
            if (paymentGatewayResponseId) answer = one(R, {paymentGatewayResponseId})
        } catch (error) {
            inUse = lockWaits.timedOut(error)
            ec.message.clearErrors()
            failure = String(error.message).split("\n")[0]
        }
        const {why, held} = look(paymentId, now => {
            const open = unknown(paymentId) && unanswered(now)
            if (!open && !inUse) requireMoneyBack(now)
            return open
        })
        if (why) stop(why.reasonCode, why.message)
        if (inUse) stop(PAYMENT_BUSY, inUseText(paymentId))
        if (!held) {
            done.push(paymentId)
            continue
        }
        stop(
            "GATEWAY_APPROVAL_STANDS",
            "The gateway holds the amount of payment " +
                paymentId +
                " and did not release it, so nothing is cancelled: " +
                (failure ||
                    answer?.reasonMessage ||
                    answer?.reasonCode ||
                    (answer ? "it gave no reason" : "it has no release here"))
        )
    }
}
const PAYMENT_BUSY = "PAYMENT_BUSY"
const inUseText = paymentId => "Payment " + paymentId + " is being changed or captured now, so nothing is cancelled. Try again in a moment"
// The payments, released before, locked to end in this transaction, after its organizations and its invoice (OrderLocks.js), and read
// again: one captured or approved again meanwhile does not end. A capture that has one wants the invoice, so it is not waited for
// here but refused.
function lockToEnd(paymentIds) {
    for (const paymentId of [...paymentIds].sort()) {
        const payment = lockWaits.lockSoon(P, paymentId)
        if (!payment) denied(PAYMENT_BUSY, inUseText(paymentId))
        requireEndable(payment)
        if (standing(payment) || approval(payment))
            denied(
                "GATEWAY_APPROVAL_STANDS",
                "The gateway approved payment " + paymentId + " again just now, so nothing is cancelled. Try again"
            )
    }
}
// The new values of an update of the payment, refused while it is not answered when they change its amount, what it is paid
// with or what names it at its gateway, or end it. What a gateway that approved it gave stays, and one whose money it took does
// not go back from delivered. A name not among the values stays as it is; one given empty takes the stored value away.
function requireChangeable(payment, values) {
    const changes = names => names.filter(name => values[name] !== undefined && (values[name] || null) !== (payment[name] || null))
    const renamed = changes(gatewayFields)
    const changed = changes(["paymentMethodId", "finAccountId"]).length > 0 || renamed.length > 0
    const amountGiven = values.amount != null && String(values.amount) !== ""
    const amountChanged = amountGiven
        ? toDecimal(values.amount).compare(payment.amount ?? 0) !== 0
        : values.amount !== undefined && payment.amount != null
    const moves = values.statusId && values.statusId !== payment.statusId
    const ends = moves && ["PmntCancelled", "PmntVoid"].includes(values.statusId)
    if (changed || amountChanged || ends) requireAnswered(payment)
    if (moves && !paidStatuses.includes(values.statusId)) requireMoneyBack(payment)
    if (ends && (standing(payment) || approval(payment)))
        denied(
            "GATEWAY_APPROVAL_STANDS",
            "The gateway may still hold the amount of payment " + payment.paymentId + "; release it before the payment ends"
        )
    if (renamed.some(name => payment[name]) && lastApproved(payment))
        denied(
            "GATEWAY_REFERENCE_FIXED",
            "Payment " + payment.paymentId + " was approved by its gateway; its gateway, reference and approval code stay"
        )
}
// Whether the payment was ever sent to a gateway. The response to a refund names the payment it gives back, and the refund itself
// as refundPaymentId.
const everSent = paymentId =>
    sendsOf(paymentId).length > 0 || find(R, {paymentId}).count() > 0 || find(R, {refundPaymentId: paymentId}).count() > 0
// Whether a gateway was asked for an operation of the payment, or of the refund it is: a response without an operation is a bank's
// return (NachaServices.xml import#NachaReturn).
const wasAsked = paymentId =>
    sendsOf(paymentId).length > 0 || ofPayment(find(R), paymentId).condition("paymentOperationEnumId", "is-not-null", null).count() > 0

// Whether a send of the payment that may hold money is left, as another transaction sees it: for a caller whose own one has failed.
const left = paymentId => apart("reading", () => openSends(paymentId).length > 0)

// ===== the lost answers =====
// Whether what the gateway approved can be the payment's: in its currency.
const fits = (payment, sent) => !sent.amountUomId || sent.amountUomId === payment.amountUomId
// Why the approval a send has is not taken from it any more, or null.
function outdated(row) {
    if (!authorizations.includes(row.paymentOperationEnumId) || row.resultSuccess !== "Y") return null
    const payment = one(P, {paymentId: row.paymentId})
    if (payment && !fits(payment, row)) return "The gateway approved the payment in another currency than it has now"
    // a sale took its money, whatever its age
    if (row.paymentOperationEnumId !== "PgoAuthorize") return null
    const now = ms(ec.user.nowTimestamp)
    const expired = row.authorizationExpiresDate && ms(row.authorizationExpiresDate) <= now
    return expired || now - ms(row.sentDate) > daysOf("payment-approval-days")
        ? "The gateway approved the payment too long ago to count on; ask it whether the approval still stands"
        : null
}
// A payment the gateway approved becomes as it was sent, so that it says what is held; its order shows the difference. A method made
// in the change that failed is gone, and the payment keeps its own. A shared payment's renewal is for the part not captured.
function asSent(payment, sent) {
    if (payment.isGroupPayment === "Y" || ![...waitingStatuses, "PmntAuthorized"].includes(payment.statusId)) return
    const values = {}
    if (sent.amount != null && toDecimal(sent.amount).compare(payment.amount ?? 0) !== 0) values.amount = sent.amount
    const {paymentMethodId = null, finAccountId = null} = lib.map(sent)
    const method = paymentMethodId && one("mantle.account.method.PaymentMethod", {paymentMethodId})
    if ((method && paymentMethodId !== payment.paymentMethodId) || (finAccountId && finAccountId !== payment.finAccountId)) {
        const [instrument] = method
            ? Array.from(find("moqui.basic.Enumeration", {relatedEnumId: method.paymentMethodTypeEnumId}).orderBy("description").list())
            : [{enumId: "PiFinancialAccount"}]
        Object.assign(values, {paymentMethodId, finAccountId})
        if (instrument) values.paymentInstrumentEnumId = instrument.enumId
    }
    if (Object.keys(values).length) call("update#" + P, {paymentId: payment.paymentId, ...values})
}
// Whether the payment is for no more than the gateway approved: a capture may be for less.
const covers = (sent, amount) => sent.amount == null || toDecimal(amount ?? 0).compare(sent.amount) <= 0
// For apply#PaymentGatewayDetails: what a lookup or a person approves of the payment's open authorization, or of one that still
// stands, is taken as it was sent, and an authorized payment is for no more than its approval. Whether it can be: false leaves
// its outcome open.
function approve(payment, unknownAnswer, {operationFound, gatewayStatusId}) {
    if (operationFound === false || !approvedStatuses.includes(gatewayStatusId)) return true
    const sent = unknownAnswer || undecided(payment) || standing(payment)
    if (sent) {
        if (!authorizations.includes(sent.paymentOperationEnumId)) return true
        if (!fits(payment, sent)) return false
        asSent(payment, sent)
        return true
    }
    const row = gatewayStatusId === "PmntAuthorized" && payment.isGroupPayment !== "Y" ? approval(payment) : null
    if (!row) return true
    if (!fits(payment, row)) return false
    if (!covers(row, payment.amount)) call("update#" + P, {paymentId: payment.paymentId, amount: row.amount})
    return true
}
const endedStatuses = ["PmntPromised", "PmntDeclined", "PmntCancelled", "PmntVoid"]
// Whether a lookup says that the gateway took money which may not be recorded for the payment, as the books never say that more was
// taken than the gateway did: another amount (capturedAmount) than the payment would be recorded with, or, with strict, where nobody
// asked for the money, one the gateway does not tell. Then nothing of the lookup is recorded: that is kept on the authorization or the
// lost capture (takenThere) and told once, for a person to settle (settleTaken), until a lookup says otherwise. lost: the answer looked
// up. amount: what a capture was asked for. It posts nothing, so it locks the payment alone. A shared payment's captures are each recorded at their own amount (GroupCapture.js).
function takenOther(
    paymentId,
    {gatewayStatusId, capturedAmount, referenceNum},
    {lost = null, amount = null, strict = false} = {}
) {
    if (!gatewayStatusId) return false
    const payment = find(P, {paymentId}).forUpdate(true).one()
    if (paidStatuses.includes(payment.statusId) || payment.isGroupPayment === "Y" || payment.refundForPaymentId) return false
    // as approve and tookPart record it: an authorization as it was sent, and a part captured as that
    const sent = lost || undecided(payment) || standing(payment)
    const own = toDecimal((authorizations.includes(sent?.paymentOperationEnumId) ? sent.amount : null) ?? payment.amount ?? 0)
    const part = lostCapture(paymentId)?.amount
    const due = amount ?? (part != null && own.compare(part) > 0 ? part : own)
    // a gateway takes no less than a cent
    const is = value => [value, ec.l10n.roundCurrency(value, payment.amountUomId)].some(v => toDecimal(capturedAmount).compare(v) === 0)
    // all of the payment is never another amount, whatever part was asked for before
    const other =
        paidStatuses.includes(gatewayStatusId) &&
        (capturedAmount == null ? strict : !is(due) && !(amount == null && is(own)))
    // not what was found of another transaction, of an authorization recorded as not done (askNotDone)
    const reference = referenceNum || payment.paymentRefNum
    const before = answersOf(paymentId).find(row => row.takenThereDate && !(isNotDone(row) && row.referenceNum !== reference))
    // a lookup that says authorized does not undo what a release was told
    if (before && gatewayStatusId === "PmntAuthorized" && toldAtRelease(paymentId)) return true
    const row = before || lost || lastApproved(payment) || undecided(payment)
    if (!other && !before) return false
    const took = other ? (capturedAmount ?? null) : null
    const mark = {
        takenThereDate: other ? before?.takenThereDate || ec.user.nowTimestamp : null,
        takenThereAmount: took,
        ...(other && referenceNum && !(row && did(row)) ? {referenceNum} : {})
    }
    if (row) find(R, {paymentGatewayResponseId: row.paymentGatewayResponseId}).updateAll(mark)
    // a payment entered with its reference has no answer to keep it on
    else
        call("create#" + R, {
            paymentGatewayConfigId: payment.paymentGatewayConfigId,
            paymentOperationEnumId: "PgoTxDetails",
            paymentId,
            amount: payment.amount,
            amountUomId: payment.amountUomId,
            transactionDate: ec.user.nowTimestamp,
            ...mark
        })
    if (other && !before)
        tellFinance(took == null ? "takenUntold" : "takenOther", payment, {
            ...{amount: took, amountUomId: payment.amountUomId},
            referenceNum: reference
        })
    return other
}
// Whether the last release of the payment's authorization was refused because its gateway took the money.
function toldAtRelease(paymentId) {
    const last = answersOf(paymentId).find(row => [...authorizations, "PgoRelease"].includes(row.paymentOperationEnumId))
    return last?.paymentOperationEnumId === "PgoRelease" && last.reasonCode === CAPTURED
}
const isNotDone = row =>
    row.outcomeByHand === "Y" && row.outcomeFound === "N" && authorizations.includes(row.paymentOperationEnumId)
const noMark = {takenThereDate: null, takenThereAmount: null}
// The answer on which that is kept of a payment not recorded as taken, or null. While there is one, nothing is authorized or captured
// for the payment (begin#PaymentGatewayOperation).
const takenThere = ({paymentId, statusId}) =>
    paidStatuses.includes(statusId) ? null : answersOf(paymentId).find(row => row.takenThereDate) || null
// For capture#SinglePayment of a payment that has that: nothing is sent. Its gateway is asked again first. A capture of the amount it
// took records it, also when it is more than the payment's, whose amount it then is; where the gateway does not say how much, the amount
// a person enters (typed) does. A payment given up, or shared, stays as it is, and what was taken is a payment of its own. Null to go
// on, when there is nothing of the kind any more and all of the payment is asked for; else {message}, with a reasonCode when nothing is
// recorded.
function settleTaken({paymentId}, {amount, typed, organizationPartyId, direction}) {
    const asked = takenThere(one(P, {paymentId}))
    if (!asked) return null
    askTaken(paymentId, asked)
    const payment = locked(paymentId)
    const name = "Payment " + paymentId
    const same = value => toDecimal(amount ?? 0).compare(value ?? 0) === 0
    if (paidStatuses.includes(payment.statusId)) return {message: name + " is recorded as the gateway took it"}
    const row = takenThere(payment)
    if (!row)
        return same(payment.amount)
            ? null
            : {reasonCode: TAKEN_OTHER, message: "The gateway says otherwise of " + name + " now, so nothing is recorded; look at it again"}
    const took = row.takenThereAmount
    const entered = typed && toDecimal(amount).compare(0) > 0 && same(ec.l10n.roundCurrency(amount, payment.amountUomId))
    if (took == null ? !(entered && covers(row, amount)) : !same(took))
        return {
            reasonCode: TAKEN_OTHER,
            message:
                "Nothing is sent for " +
                name +
                ": the gateway took " +
                (took == null
                    ? "money already and did not say how much; a capture of the amount it took, entered by hand, records it"
                    : ec.l10n.formatCurrency(took, payment.amountUomId) + " already; a capture of that amount records it")
        }
    if (toDecimal(call(SVC + "get#PaymentTotals", {paymentId}).appliedTotal ?? 0).compare(amount) > 0)
        denied("AMOUNT_INVALID", "More of " + name + " is applied than the gateway took; take it off its invoice first")
    // of what has no answer yet, all but a release is what took it
    const answers = [row, ...unknownAnswers(paymentId).filter(lost => lost.paymentOperationEnumId !== "PgoRefund")]
    for (const answer of answers)
        find(R, {paymentGatewayResponseId: answer.paymentGatewayResponseId}).updateAll({
            ...noMark,
            ...(did(answer)
                ? {}
                : {
                      outcomeFound: answer.paymentOperationEnumId === "PgoRelease" ? "N" : "Y",
                      outcomeByHand: "N",
                      outcomeResolvedDate: ec.user.nowTimestamp
                  })
        })
    const {paymentGatewayConfigId, approvalCode} = row
    const referenceNum = row.referenceNum || payment.paymentRefNum
    if (payment.isGroupPayment === "Y" || givenUp(payment)) {
        const own = takeApart(payment, {...lib.map(row), amount}, {referenceNum, approvalCode})
        return {message: "What the gateway took for " + name + " is recorded as payment " + own.paymentId}
    }
    promise(payment)
    if (!same(payment.amount)) call("update#" + P, {paymentId, amount})
    call(SVC + "record#PaymentAuthorized", {
        ...{paymentId, paymentGatewayConfigId, approvalCode, referenceNum},
        ...{captured: true, organizationPartyId, direction}
    })
    return {message: name + " is recorded as the gateway took it"}
}
// The gateway asked again about what takenThere has, which that then says.
function askTaken(paymentId, row) {
    recordLost(paymentId)
    const {paymentGatewayConfigId, paymentGatewayResponseId} = row
    const config = lookupGateway(paymentGatewayConfigId)
    if (!config) return
    if (isNotDone(row)) return void askNotDone({paymentGatewayResponseId})
    const lost = unknownAnswers(paymentId).find(answer => answer.paymentOperationEnumId !== "PgoRefund") || null
    const {operationKey, idempotencyKey, paymentOperationEnumId} = lost || {}
    const details = call(config.detailsServiceName, {
        ...{paymentId, paymentGatewayConfigId, operationKey, idempotencyKey, paymentOperationEnumId},
        referenceNum: knownReference(lost)
    })
    takenOther(paymentId, lib.map(details), {lost, strict: true})
}
// For apply#PaymentGatewayDetails: whether the open authorization of a payment that waits, or one that still stands, has ended
// there.
function endedThere(payment, unknownAnswer, {operationFound, gatewayStatusId}) {
    if (!waitingStatuses.includes(payment.statusId) || !endedStatuses.includes(gatewayStatusId)) return false
    const open = unknownAnswer || undecided(payment)
    if (!open) return !!standing(payment)
    return operationFound !== false && authorizations.includes(open.paymentOperationEnumId)
}
// For authorize#SinglePayment, the one door to a gateway's authorization: an approval that still stands is used or released
// before the payment is sent again. Null when none is left; {answer} when the payment has it again, or was captured by it;
// {reasonCode} when the gateway cannot tell or did not release it, and nothing may be sent. With release true it is not used
// again. The caller holds the payment's row, and no answer of it is unknown.
function useStanding(payment, {organizationPartyId, direction, release = false} = {}) {
    const row = standing(payment)
    if (!row) return null
    const {paymentId} = payment
    const {paymentGatewayConfigId} = row
    const config = one("mantle.account.method.PaymentGatewayConfig", {paymentGatewayConfigId})
    const stands = {reasonCode: "GATEWAY_APPROVAL_STANDS"}
    if (lookupGateway(paymentGatewayConfigId)) {
        const details = lib.map(call(config.detailsServiceName, {paymentId, paymentGatewayConfigId}))
        const {gatewayStatusId} = details
        if (endedStatuses.includes(gatewayStatusId)) {
            call("update#" + P, released(payment))
            return null
        }
        if (!approvedStatuses.includes(gatewayStatusId)) return stands
        const same =
            !release &&
            fits(payment, row) &&
            (row.amount == null || toDecimal(row.amount).compare(payment.amount ?? 0) === 0) &&
            ["paymentMethodId", "finAccountId"].every(name => !row[name] || row[name] === payment[name])
        if (takenOther(paymentId, details, {strict: release})) return stands
        if (same || gatewayStatusId !== "PmntAuthorized") {
            call(SVC + "apply#PaymentGatewayDetails", {
                paymentId,
                paymentGatewayConfigId,
                details,
                organizationPartyId,
                direction
            })
            return {answer: row}
        }
    }
    if (!gatewayDoes(row, "releaseServiceName")) return stands
    const {idempotencyKey} = call(SVC + "make#GatewayIdempotencyKey", {payment, paymentGatewayConfigId, operation: "release"})
    const answer = send({
        operation: "release",
        payment,
        config,
        organizationPartyId,
        parameters: {paymentId, paymentGatewayConfigId, idempotencyKey}
    })
    if (answer) take({paymentId, paymentGatewayConfigId, answer})
    return standing(one(P, {paymentId})) ? stands : null
}
// Asks the gateway of an approval that stands before it is released, as useStanding: "held" when it says that it holds the amount and
// has taken nothing, which changes nothing here. What was taken or has ended there is recorded ("recorded"); null when the gateway
// could not tell, told of another transaction than the payment's, or took what may not be recorded (takenOther). The caller holds the
// payment's row, and no answer of it is unknown.
function stillHeld(payment) {
    const {paymentId, lastUpdatedStamp, paymentRefNum} = payment
    const {paymentGatewayConfigId} = approval(payment) || standing(payment)
    const config = lookupGateway(paymentGatewayConfigId)
    const details = lib.map(call(config.detailsServiceName, {paymentId, paymentGatewayConfigId}))
    const {gatewayStatusId, referenceNum} = details
    if (referenceNum && referenceNum !== paymentRefNum) return null
    if (takenOther(paymentId, details, {strict: true})) return null
    if (gatewayStatusId === "PmntAuthorized") return "held"
    if (endedStatuses.includes(gatewayStatusId)) call("update#" + P, {...released(payment), lastUpdatedStamp})
    else if (approvedStatuses.includes(gatewayStatusId))
        call(SVC + "apply#PaymentGatewayDetails", {paymentId, paymentGatewayConfigId, details})
    else return null
    return "recorded"
}
// Notes that the gateway could not tell of an approval, in a transaction of its own, and whether a job asks about it again: each time
// for mantle@payment-not-done-days after it was sent, and once after that.
function noteUntold({paymentGatewayResponseId}) {
    apart("noting the lookup of", () => find(R, {paymentGatewayResponseId}).updateAll({lookupDate: ec.user.nowTimestamp}))
}
const asksAgain = ({transactionDate, lookupDate, outcomeResolvedDate}) =>
    !lookupDate ||
    ms(lookupDate) <= (ms(outcomeResolvedDate) || 0) ||
    ms(ec.user.nowTimestamp) - ms(transactionDate) <= daysOf("payment-not-done-days")
// A send as a response dated when it was sent, in its place: with the answer it has, else with an unknown outcome and why.
function respond(row, lost) {
    // a method, an account or an invoice made in the transaction that ended is gone with it
    const kept = (entity, field, key = field) => (row[field] && one(entity, {[key]: row[field]}) ? row[field] : null)
    const old = outdated(row)
    const known = !!row.answeredDate && !old
    const {paymentGatewayResponseId} = call("create#" + R, {
        paymentGatewayConfigId: row.paymentGatewayConfigId,
        paymentOperationEnumId: row.paymentOperationEnumId,
        paymentId: row.paymentId,
        refundPaymentId: refundOf(row),
        paymentMethodId: kept("mantle.account.method.PaymentMethod", "paymentMethodId"),
        finAccountId: kept("mantle.account.financial.FinancialAccount", "finAccountId"),
        captureInvoiceId: kept("mantle.account.invoice.Invoice", "captureInvoiceId", "invoiceId"),
        amount: row.amount,
        amountUomId: row.amountUomId,
        operationKey: row.operationKey,
        idempotencyKey: row.idempotencyKey,
        transactionDate: row.sentDate,
        ...Object.fromEntries(told.map(name => [name, row[name]])),
        reasonCode: known ? row.reasonCode || "ANSWER_KEPT" : old ? "ANSWER_OLD" : "ANSWER_LOST",
        reasonMessage: known
            ? "The change that sent the payment did not finish; this is what the gateway had answered"
            : old || lost,
        resultUnknown: known ? "N" : "Y",
        ...Object.fromEntries(results.map(name => [name, (known && row[name]) || "N"]))
    })
    remove(row.paymentGatewaySendId)
    return one(R, {paymentGatewayResponseId})
}
// Each send of the payment that is left, the oldest first, as a response; an answer it has is taken as if it had just come, and a
// refund gets the refund payment it lost: that of the refund asked for now ({amount, refundPaymentId}) when it is for the same
// amount, as that is the lost one tried again. The caller holds the payment's row, so no send of it is still on its way. The
// responses.
function recordLost(paymentId, asked = {}) {
    let again = asked.refundPaymentId ? one(P, {paymentId: asked.refundPaymentId}) : null
    if (again?.statusId !== "PmntPromised" || everSent(again.paymentId)) again = null
    return sendsOf(paymentId).map(row => {
        const refund = row.paymentOperationEnumId === "PgoRefund"
        // one the gateway refused is not the refund asked for now, which is still to be sent
        const refused = row.answeredDate && flagged(row, refusals)
        const same = again && toDecimal(row.amount ?? 0).compare(asked.amount ?? again.amount) === 0
        if (refund && !refused && same && !refundOf(row)) {
            row.refundPaymentId = again.paymentId
            again = null
        }
        const answer = respond(
            row,
            "The change that sent the payment did not finish, so what the gateway answered is not recorded"
        )
        const payment = one(P, {paymentId: row.paymentId})
        if (payment && authorizations.includes(row.paymentOperationEnumId)) promise(payment)
        if (row.answeredDate || refund) takeLate(one(P, {paymentId: row.paymentId}), answer, row.organizationPartyId)
        return refund ? one(R, {paymentGatewayResponseId: answer.paymentGatewayResponseId}) : answer
    })
}
// The statuses in which each operation the gateway did late still changes the payment.
const awaiting = {
    PgoCapture: ["PmntPromised", "PmntDeclined", "PmntAuthorized"],
    PgoRelease: ["PmntAuthorized", "PmntPromised", "PmntDeclined"],
    PgoRefund: ["PmntDelivered", "PmntConfirmed"]
}
// The refund payment a late answer of a refund is for, promised again when it was declined meanwhile: the gateway's answer is what
// happened. None (null) when it is cancelled or gone, so the refund gets another.
function awaitingRefund(refundPaymentId) {
    const refund = refundPaymentId ? one(P, {paymentId: refundPaymentId}) : null
    if (!refund || ["PmntCancelled", "PmntVoid"].includes(refund.statusId)) return null
    if (refund.statusId === "PmntDeclined") call("update#" + P, {paymentId: refundPaymentId, statusId: "PmntPromised"})
    return refundPaymentId
}
// An answer taken after its transaction. A refusal to renew an authorization leaves the payment the one it has.
function takeLate(payment, answer, organizationPartyId) {
    const {paymentId, statusId} = payment
    const {paymentGatewayConfigId, paymentOperationEnumId, referenceNum} = answer
    const done = answer.resultSuccess === "Y"
    const statusIds = awaiting[paymentOperationEnumId] || (done ? [...waitingStatuses, "PmntAuthorized"] : waitingStatuses)
    if (statusIds.includes(statusId)) {
        if (done && authorizations.includes(paymentOperationEnumId)) asSent(payment, answer)
        const refundPaymentId = done ? awaitingRefund(answer.refundPaymentId) : answer.refundPaymentId
        take({paymentId, paymentGatewayConfigId, answer, organizationPartyId, refundPaymentId})
    } else if (done)
        ec.logger.error(
            "Gateway " +
                paymentGatewayConfigId +
                " did " +
                paymentOperationEnumId +
                " of payment " +
                paymentId +
                ", which is " +
                statusId +
                " now: look at " +
                (referenceNum || "it") +
                " there"
        )
}
// The organizations of the payment, before its row is locked, where the operation may record money (OrderLocks.js): a capture, a refund,
// a sale, an answer left to record but a refusal, or an authorization of a payment with an approval that stands, whose gateway is
// asked first and may have taken it (useStanding). Another authorization or a release moves none, so no one waits for its gateway.
// The release of what an ended order left asks first too (OrderReleases.js). refundPaymentId: a refund's, whose credit may need its
// approval.
function organizationsFirst(paymentId, operation, paymentGatewayConfigId, refundPaymentId) {
    const payment = operation === "authorize" ? one(P, {paymentId}) : null
    const authorizes = payment && (sold(payment, paymentGatewayConfigId) || standing(payment))
    if (!["capture", "refund"].includes(operation) && !openSends(paymentId).length && !authorizes) return
    const locks = ec.resource.script("component://mr-mantle/service/mantle/order/OrderLocks.js")
    const {fromPartyId, toPartyId} = one(P, {paymentId}) || {}
    settlement().organizationsFree(refundPaymentId || paymentId, locks.guarded([fromPartyId, toPartyId]))
    locks.payment(paymentId)
}
// Whether authorizing the payment takes its money at once.
function sold(payment, asked) {
    if (toDecimal(payment.amount ?? 0).isZero()) return true
    const method = payment.paymentMethodId && one("mantle.account.method.PaymentMethod", {paymentMethodId: payment.paymentMethodId})
    const paymentGatewayConfigId = method?.paymentGatewayConfigId || asked || payment.paymentGatewayConfigId
    const config = paymentGatewayConfigId && one("mantle.account.method.PaymentGatewayConfig", {paymentGatewayConfigId})
    return !!config && takesAtOnce(config)
}
// The payment with its row locked, a refund after the payment it gives back, as a refund that is sent locks them, and both after their
// organizations where money may be recorded: taken says that it was taken.
function locked(paymentId, taken = false) {
    organizationsFirst(paymentId, taken ? "capture" : null)
    const {refundForPaymentId} = one(P, {paymentId}) || {}
    if (refundForPaymentId) find(P, {paymentId: refundForPaymentId}).forUpdate(true).one()
    return find(P, {paymentId}).forUpdate(true).one()
}
// Which of the answers recordLost has just taken is the answer to the operation asked for now, or null: the last the gateway did, of the
// same amount and refund payment where one is asked. What a payment has only once is the answer whatever its key (an approval, of any
// amount too, a release, the capture, a refund of all of it), as a person asks again with a new key. Else it has the key asked for, so two
// refunds of the same amount (two places of one payment), or two captures of a shared payment, do not both take one answer; a refund that
// names its refund payment is that one, and one asked for with no key goes by its amount.
function repeated(answers, {operation, operationKey, amount, refundPaymentId}, payment = null) {
    const authorizes = operation === "authorize"
    const enumIds = authorizes ? authorizations : [operations[operation]?.enumId()]
    const equal = (a, b) => toDecimal(a).compare(b) === 0
    const once = row =>
        operation === "release" ||
        (operation === "capture" && payment?.isGroupPayment !== "Y") ||
        (operation === "refund" && row.amount != null && equal(row.amount, payment?.amount ?? 0))
    const same = row =>
        authorizes ||
        ((amount == null || row.amount == null || equal(amount, row.amount)) &&
            (refundPaymentId
                ? refundPaymentId === row.refundPaymentId
                : !operationKey || operationKey === row.operationKey || once(row)))
    return (
        answers.filter(row => row.resultSuccess === "Y" && enumIds.includes(row.paymentOperationEnumId) && same(row)).pop() || null
    )
}
// recordLost for a lookup, which first waits for a send of the payment that is still on its way: whether the payment is answered with
// it, so that nothing is left to ask.
function recordLostOf(paymentId) {
    if (!sendsOf(paymentId).length) return false
    const payment = locked(paymentId)
    const answers = recordLost(paymentId)
    if (!answers.length || !payment || answers.some(row => row.resultUnknown === "Y")) return false
    const open = openOperation(one(P, {paymentId}))
    return !open || open.authorized
}
// An authorization the gateway had to decide, ended by what a lookup or a person says of it: a status other than the payment's, or
// the payment's own when the gateway says so of that operation (operationFound) or the lookup's response declines it.
function settleUndecided(payment, {operationFound, gatewayStatusId, paymentGatewayResponseId}) {
    const answer = undecided(payment)
    if (!answer) return
    // promised again: it expired there
    const refused =
        operationFound === false || ["PmntPromised", "PmntDeclined", "PmntCancelled", "PmntVoid"].includes(gatewayStatusId)
    const decided =
        operationFound === false ||
        (!!gatewayStatusId &&
            (operationFound ||
                gatewayStatusId !== payment.statusId ||
                (paymentGatewayResponseId && one(R, {paymentGatewayResponseId})?.resultDeclined === "Y")))
    if (decided)
        call("update#" + R, {
            paymentGatewayResponseId: answer.paymentGatewayResponseId,
            outcomeResolvedDate: ec.user.nowTimestamp,
            outcomeFound: refused ? "N" : "Y"
        })
}
// lookup#PaymentGatewayDetails, of the payment and of its refunds whose answer is not known. The gateway is asked in a transaction of
// its own, so a lookup that fails is noted as one that could not tell too.
function lookUp({paymentId, organizationPartyId}) {
    const {actionList} = call(SVC + "get#PaymentGatewayActions", {paymentId, organizationPartyId})
    if (!Array.from(actionList || []).includes("lookup"))
        denied("GATEWAY_ACTION_UNAVAILABLE", "Payment " + paymentId + " cannot be looked up now")
    const previousStatusId = one(P, {paymentId}).statusId
    let out = {}
    try {
        if (openThere(one(P, {paymentId}))) out = probe(SVC + "get#SinglePaymentGatewayDetails", {paymentId})
    } finally {
        noteLookup(paymentId)
    }
    askEachNotDone(paymentId)
    const refundIds = unknownAnswers(paymentId).map(row => row.refundPaymentId)
    for (const refundId of new Set(refundIds.filter(id => id && id !== paymentId)))
        try {
            probe(SVC + "get#SinglePaymentGatewayDetails", {paymentId: refundId})
        } finally {
            noteLookup(refundId)
        }
    return {
        paymentGatewayResponseId: out.paymentGatewayResponseId,
        previousStatusId,
        statusId: one(P, {paymentId}).statusId
    }
}
function noteLookup(paymentId) {
    try {
        apart("noting the lookup of", () => {
            locked(paymentId)
            recordLost(paymentId)
            const payment = one(P, {paymentId})
            const {paymentGatewayResponseId} = openOperation(payment) || {}
            if (paymentGatewayResponseId) call("update#" + R, {paymentGatewayResponseId, lookupDate: ec.user.nowTimestamp})
        })
    } catch (failed) {
        ec.logger.error("The lookup of payment " + paymentId + " is not noted: " + failed.message)
    }
}
// ===== found after a person recorded otherwise =====
// Whether what a person recorded is still in the time in which its gateway is asked about it.
const inTime = ({outcomeResolvedDate}) =>
    ms(outcomeResolvedDate) > ms(ec.user.nowTimestamp) - daysOf("payment-not-done-days")
// What a person recorded of the payment, or of the refund it is, that its gateway may still tell otherwise for a time
// (mantle@payment-not-done-days), the newest first: the authorizations and refunds recorded as not done, and the approvals
// whose release was recorded as done.
function notDone({paymentId}) {
    return Array.from(
        ofPayment(find(R, {outcomeByHand: "Y", outcomeFound: "N"}), paymentId)
            .condition("paymentOperationEnumId", "in", [...authorizations, "PgoRefund"])
            .useCache(false)
            .orderBy("-transactionDate")
            .orderBy("-paymentGatewayResponseId")
            .list()
    ).filter(inTime)
}
// Whether the gateway of something recorded as not done may still tell otherwise: while it is asked, or once it said that it did it.
const mayStillTell = row => !!row.approvedLaterDate || (inTime(row) && !!lookupGateway(row.paymentGatewayConfigId))
// Those the gateway was found to have done when nothing here could take it: an approval to be released there, or a refund.
const approvedLater = payment => notDone(payment).filter(row => row.approvedLaterDate)
// The gateway a lookup can ask, or null.
function lookupGateway(paymentGatewayConfigId) {
    const config = paymentGatewayConfigId && one("mantle.account.method.PaymentGatewayConfig", {paymentGatewayConfigId})
    const testGateways = ec.resource.script("component://mr-mantle/service/mantle/account/TestGateways.js")
    return config?.detailsServiceName && !testGateways.refusal(config) ? config : null
}
// Whether the payment has or may have an authorization newer than the answer, or is no longer waiting for one.
function sentAgain(payment, answer) {
    if (!waitingStatuses.includes(payment.statusId)) return true
    const answers = answersOf(payment.paymentId)
    const newer = answers.slice(0, answers.findIndex(row => row.paymentGatewayResponseId === answer.paymentGatewayResponseId))
    return [...openSends(payment.paymentId), ...newer].some(
        row => authorizations.includes(row.paymentOperationEnumId) && !flagged(row, refusals) && row.outcomeFound !== "N"
    )
}
// Whether the payment was given up: ended, or one of a checkout, a renewal or a registration that went on without it.
const givenUp = ({paymentId, statusId}) =>
    ["PmntCancelled", "PmntVoid"].includes(statusId) ||
    rows(ATTEMPT, {paymentId}).some(row => row.phase === "failed" && !!row.settledDate && !isInvoice(row))
const isInvoice = attempt => !attempt.purposeEnumId || attempt.purposeEnumId === "PapInvoice"
// The payment that has what a lookup found of an answer, approved with that reference at that gateway, or null. Of a refund, the
// payment's refund with the reference, also one recorded by hand; one made before settlement has the reference of the payment it
// gives back.
const holderOf = ({paymentGatewayConfigId, paymentOperationEnumId, paymentId}, referenceNum) =>
    rows(P, {paymentRefNum: referenceNum}).find(
        row =>
            approvedStatuses.includes(row.statusId) &&
            (paymentOperationEnumId === "PgoRefund"
                ? row.refundForPaymentId === paymentId
                : !row.refundForPaymentId && row.paymentGatewayConfigId === paymentGatewayConfigId)
    ) || null
// Whether another answer has it.
const answeredElsewhere = ({paymentGatewayConfigId, paymentOperationEnumId, paymentGatewayResponseId}, referenceNum) =>
    rows(R, {paymentGatewayConfigId, paymentOperationEnumId, referenceNum, resultSuccess: "Y"}).some(
        row => row.paymentGatewayResponseId !== paymentGatewayResponseId
    )
// ask#PaymentNotDone: the gateway asked about one of notDone. What it did after all is recorded as it is: an approval is the
// payment's when that was not sent again or given up, and its invoice's page or job captures or releases it; money taken is a
// payment of its own when this one cannot have it, an open credit of the customer; a refund is made. An approval nothing here
// can have is told as one to release at the gateway, until that says it has ended. Whether something was recorded.
function askNotDone({paymentGatewayResponseId}) {
    const asked = one(R, {paymentGatewayResponseId})
    const config = asked && lookupGateway(asked.paymentGatewayConfigId)
    if (!config) return false
    const {paymentGatewayConfigId, operationKey, idempotencyKey, paymentOperationEnumId} = asked
    const refund = paymentOperationEnumId === "PgoRefund"
    const out = call(config.detailsServiceName, {
        paymentId: (refund && asked.refundPaymentId) || asked.paymentId,
        paymentGatewayConfigId,
        operationKey,
        idempotencyKey,
        paymentOperationEnumId,
        referenceNum: knownReference(asked)
    })
    const {paymentId} = asked
    organizationsFirst(paymentId, "capture")
    const payment = find(P, {paymentId}).forUpdate(true).one()
    const answer = find(R, {paymentGatewayResponseId}).useCache(false).forUpdate(true).one()
    // another lookup was first
    if (answer.outcomeByHand !== "Y" || answer.outcomeFound !== "N") return false
    const note = values =>
        call("update#" + R, {paymentGatewayResponseId, lookupDate: ec.user.nowTimestamp, ...values})
    const isTrue = value => value != null && String(value) === "true"
    if (isTrue(out.operationEnded)) {
        note({approvedLaterDate: null, outcomeByHand: "N", ...noMark})
        return false
    }
    const found = out.operationFound == null || isTrue(out.operationFound)
    if (!found || !approvedStatuses.includes(out.gatewayStatusId)) {
        // the gateway has it no more
        note(!found || out.gatewayStatusId ? {approvedLaterDate: null, ...noMark} : {})
        return false
    }
    const referenceNum = out.referenceNum || answer.referenceNum
    const taken = {outcomeFound: "Y", outcomeByHand: "N", outcomeResolvedDate: ec.user.nowTimestamp, referenceNum, ...noMark}
    const holder = referenceNum && holderOf(answer, referenceNum)
    if (holder || (referenceNum && answeredElsewhere(answer, referenceNum))) {
        // the payment's own, by the reference it kept: the gateway did what was recorded as not done
        const own = holder && [paymentId, answer.refundPaymentId].includes(holder.paymentId)
        note({...(own ? taken : {}), ...(holder ? {approvedLaterDate: null} : {})})
        if (own && paidStatuses.includes(holder.statusId))
            tellFinance(refund ? "refunded" : "taken", payment, {...lib.map(answer), referenceNum})
        return false
    }
    const later = kind => {
        if (!answer.approvedLaterDate) tellFinance(kind, payment, {...lib.map(answer), referenceNum})
        note({approvedLaterDate: answer.approvedLaterDate || ec.user.nowTimestamp, referenceNum, ...noMark})
        return false
    }
    if (refund) {
        // more than is left of the payment cannot be its refund
        const {refundTotal} = ec.resource.script("component://mr-mantle/service/mantle/account/PaymentRuns.js")
        const left = toDecimal(payment.amount ?? 0).subtract(refundTotal(paymentId))
        if (!awaiting.PgoRefund.includes(payment.statusId) || toDecimal(answer.amount ?? 0).compare(left) > 0) return later("refunded")
        note(taken)
        takeRefund({
            paymentId,
            paymentGatewayConfigId,
            answer: {...lib.map(answer), referenceNum, resultSuccess: "Y", resultUnknown: "N"},
            refundPaymentId: awaitingRefund(answer.refundPaymentId),
            amount: answer.amount
        })
        tellFinance("refunded", payment, {...lib.map(answer), referenceNum})
        return true
    }
    const captured = out.gatewayStatusId !== "PmntAuthorized"
    const {capturedAmount} = out
    const other = captured && capturedAmount != null && toDecimal(capturedAmount).compare(answer.amount ?? 0) !== 0
    const own = !sentAgain(payment, answer) && !givenUp(payment) && fits(payment, answer)
    // another amount than was sent is not what the payment is for (takenOther); one of its own is for what was taken
    if (own && other) {
        if (!answer.takenThereDate)
            tellFinance("takenOther", payment, {...lib.map(answer), amount: out.capturedAmount, referenceNum})
        note({takenThereDate: answer.takenThereDate || ec.user.nowTimestamp, takenThereAmount: out.capturedAmount, referenceNum})
        return false
    }
    const effectiveDate = out.effectiveDate || answer.transactionDate
    if (!own) {
        if (!captured) return later("held")
        const took = {...lib.map(answer), ...(other ? {amount: capturedAmount} : {})}
        const apart = takeApart(payment, took, {referenceNum, approvalCode: out.approvalCode, effectiveDate})
        // of this payment it stays not done
        note({outcomeByHand: "N", approvedLaterDate: null, referenceNum, ...noMark})
        tellFinance("taken", apart, {...took, referenceNum})
        return true
    }
    promise(payment)
    asSent(payment, answer)
    note(taken)
    call(SVC + "record#PaymentAuthorized", {
        paymentId,
        paymentGatewayConfigId,
        approvalCode: out.approvalCode,
        referenceNum,
        captured,
        effectiveDate
    })
    if (captured) tellFinance("taken", payment, {...lib.map(answer), referenceNum})
    else reopen(paymentId)
    return true
}
// Money the gateway took for a payment that has another charge or was given up, as a delivered payment of its own between the
// same parties, for no invoice or order: what the customer has with the organization until it is applied or given back.
function takeApart(payment, answer, {referenceNum, approvalCode, effectiveDate}) {
    const {paymentGatewayConfigId, amount, amountUomId} = answer
    const {paymentId} = call(SVC + "create#Payment", {
        ...Object.fromEntries(
            ["paymentTypeEnumId", "paymentInstrumentEnumId", "paymentMethodId", "fromPartyId", "toPartyId"].map(name => [name, payment[name]])
        ),
        amount,
        amountUomId: amountUomId || payment.amountUomId,
        paymentGatewayConfigId,
        paymentRefNum: referenceNum,
        paymentAuthCode: approvalCode,
        statusId: "PmntPromised",
        comments: ec.l10n.localize("Taken by the gateway for payment") + " " + payment.paymentId
    })
    call("create#" + R, {
        paymentGatewayConfigId,
        paymentOperationEnumId: "PgoAuthAndCapture",
        paymentId,
        paymentMethodId: payment.paymentMethodId,
        amount,
        amountUomId,
        transactionDate: answer.transactionDate,
        referenceNum,
        approvalCode,
        ...Object.fromEntries(["resultUnknown", ...results].map(name => [name, name === "resultSuccess" ? "Y" : "N"]))
    })
    settlement().taken("update#" + P, {paymentId, statusId: "PmntDelivered", effectiveDate: effectiveDate || ec.user.nowTimestamp})
    return one(P, {paymentId})
}
// An invoice's attempt that ended is open again: its page or resolve#PortalPayments captures the approval, or releases it when
// the invoice does not owe it any more.
function reopen(paymentId) {
    const attempt = one(ATTEMPT, {paymentId})
    if (attempt?.settledDate && isInvoice(attempt))
        call("update#" + ATTEMPT, {paymentId, settledDate: null, nextCheckDate: null, outcome: null})
}
// A notice to those who handle the payments of the payment's organizations (PAYMENT_VIEW and PAYMENT_EDIT) of what a gateway was
// found to hold, have taken or given back: whose, how much and its reference there.
const foundLate = {
    held: "The gateway holds an amount it approved after the payment was given up or sent again; release it there",
    taken: "The gateway took an amount that was recorded as not done; what no invoice needs is the customer's credit",
    refunded: "The gateway gave back an amount that was recorded as not done",
    voided: "The gateway voided an amount it had taken; the payment is void, and what it paid is due again",
    voidedKept: "The gateway voided an amount recorded as taken here, and no refund says so; record a refund with its reference",
    takenOther: "The gateway took another amount than it was asked for; it is not recorded here, and Accounting settles it",
    takenUntold: "The gateway took money and did not say how much; it is not recorded here, and Accounting settles it",
    unsaved: "The gateway was sent an amount for a payment that was not saved; look for it there"
}
function tellFinance(kind, {paymentId, fromPartyId, toPartyId}, {amount, amountUomId, referenceNum}) {
    const internal = partyId => !!partyId && !!one("mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"})
    for (const [organizationPartyId, partyId] of [[toPartyId, fromPartyId], [fromPartyId, toPartyId]].filter(([id]) => internal(id)))
        ec.resource.script("component://mr-mantle/service/mantle/account/Payables.js").execute("notify", {
            topic: "PaymentFoundLate",
            // both, as the pages the notice opens need
            permission: ["PAYMENT_VIEW", "PAYMENT_EDIT"],
            organizationPartyId,
            recordEntityName: P,
            recordId: paymentId,
            message: {
                paymentId,
                organizationPartyId,
                unsaved: kind === "unsaved",
                text:
                    ec.l10n.localize(foundLate[kind]) +
                    ": " +
                    [
                        kind === "takenUntold" ? "" : ec.l10n.formatCurrency(amount ?? 0, amountUomId),
                        lib.partyName(partyId),
                        referenceNum
                    ]
                        .filter(Boolean)
                        .join(" · ")
            }
        })
    ec.logger.warn("Payment " + paymentId + ": " + foundLate[kind] + " " + [amount, amountUomId, referenceNum].filter(Boolean).join(" "))
}

// The gateway that has the payment's authorization, for its lookup: that of its response, or the payment's own (null).
const gatewayOf = payment => (undecided(payment) || standing(payment) || approval(payment))?.paymentGatewayConfigId || null
// Whether the gateway of the payment has an operation of it to tell of, beside those of notDone.
const openThere = payment =>
    !!payment.paymentRefNum || unrecorded(payment.paymentId) || !!undecided(payment) || payment.isGroupPayment === "Y"
// For get#SinglePaymentGatewayDetails: a payment with nothing open at its gateway is asked about by what a person recorded of it.
// Whether that is all there was to ask.
function askInstead(payment) {
    if (openThere(payment)) return false
    const list = notDone(payment).filter(row => lookupGateway(row.paymentGatewayConfigId))
    for (const {paymentGatewayResponseId} of list) askNotDone({paymentGatewayResponseId})
    return list.length > 0
}
// One of notDone asked about in a transaction of its own. One that fails is logged and noted, and holds up nothing else. Whether
// the gateway answered.
function askApart({paymentGatewayResponseId, paymentId}) {
    try {
        probe(SVC + "ask#PaymentNotDone", {paymentGatewayResponseId})
        return true
    } catch (error) {
        ec.message.clearErrors()
        ec.logger.error("The gateway of payment " + paymentId + " could not be asked: " + String(error.message).split("\n")[0])
        apart("noting the lookup of", () => find(R, {paymentGatewayResponseId}).updateAll({lookupDate: ec.user.nowTimestamp}))
        return false
    }
}
const askEachNotDone = paymentId =>
    notDone({paymentId})
        .filter(row => lookupGateway(row.paymentGatewayConfigId))
        .forEach(askApart)

// ===== taken here and voided there =====
// Whether the gateway has the payment's money as far as is known here: it took it, and no refund of here gave any of it back or may
// have. A refund before settlement is a void of the payment there.
function notGivenBack(payment) {
    const {paymentId} = payment
    if (!paidStatuses.includes(payment.statusId) || !movedBy(payment)) return false
    // one the gateway still decides may be what gave it back
    const refundWaits = rows(P, {refundForPaymentId: paymentId, statusId: "PmntPromised"}).some(refund =>
        rows(R, {refundPaymentId: refund.paymentId}).some(row => !row.outcomeFound && !flagged(row, results))
    )
    if (isRefunded(paymentId) || refundWaits || unknown(paymentId)) return false
    return !notDone(payment).some(row => row.paymentOperationEnumId === "PgoRefund")
}
// For apply#PaymentGatewayDetails: what a lookup of the payment itself says of the money its gateway took. Whether the payment is void
// by it: a delivered one that the gateway has voided is. One that a person has to correct, as the bank confirmed it or as it is shared
// by orders, stays as it is: that is kept on its approval and told once, until a lookup finds the money there again.
function foundVoided(payment, {operationEnded, referenceNum}, lookedUp) {
    if (operationEnded == null || lookedUp) return false
    const voided = String(operationEnded) === "true" && notGivenBack(payment)
    const tell = kind => tellFinance(kind, payment, {...lib.map(payment), referenceNum: referenceNum || payment.paymentRefNum})
    if (voided && payment.statusId === "PmntDelivered" && payment.isGroupPayment !== "Y") {
        tell("voided")
        return true
    }
    const approvedBy = lastApproved(payment)
    if (!approvedBy || voided === !!approvedBy.voidedThereDate) return false
    const {paymentGatewayResponseId} = approvedBy
    call("update#" + R, {paymentGatewayResponseId, voidedThereDate: voided ? ec.user.nowTimestamp : null})
    if (voided) tell("voidedKept")
    return false
}
// The approval of a payment whose money was voided at the gateway though it is recorded as taken, or null.
function voidedThere(payment) {
    const row = paidStatuses.includes(payment.statusId) ? lastApproved(payment) : null
    return row?.voidedThereDate && notGivenBack(payment) ? row : null
}

// ===== the jobs =====
const minuteMillis = 60000
const pageRows = 200
// At most limit of the query's rows that keep takes, those never asked about first, then the longest not asked.
function firstOf(query, keep, limit) {
    const kept = []
    const ordered = query.useCache(false).orderBy("lookupDate NULLS FIRST").orderBy("transactionDate").orderBy("paymentGatewayResponseId")
    for (let offset = 0; kept.length < limit; offset += pageRows) {
        const page = Array.from(ordered.offset(offset).limit(pageRows).list())
        for (const row of page) if (kept.length < limit && keep(row)) kept.push(row)
        if (page.length < pageRows) break
    }
    return kept
}
// What the gateways owe an answer about, at most limit of each kind: {paymentId, paymentGatewayResponseId, lookupDate}. The
// payments, or refunds, with a lost answer, held for the gateway's review (one open on its customer's payment page has a job of
// its own) or with a send left for some minutes; and each of notDone, by its paymentGatewayResponseId. Those due, or all; none
// at a gateway that cannot be asked.
function awaited({limit, all = false}) {
    const {conditionFactory} = ec.entity
    const not = name =>
        conditionFactory.makeCondition(
            conditionFactory.makeCondition(name, "not-equals", "Y"),
            "or",
            conditionFactory.makeCondition(name, "is-null", null)
        )
    const gateways = new Map()
    const askable = ({paymentGatewayConfigId: id}) => {
        if (!gateways.has(id)) gateways.set(id, !!lookupGateway(id))
        return gateways.get(id)
    }
    const now = row => all || due({sentDate: row.transactionDate, lookupDate: row.lookupDate})
    // the answer about storing a card has no payment: its entry is asked about (CardEntries.js)
    const lost = firstOf(
        find(R, {resultUnknown: "Y"})
            .condition("outcomeResolvedDate", "is-null", null)
            .condition("paymentId", "is-not-null", null),
        row => askable(row) && now(row),
        limit
    )
    const undecidedRows = [...results, "resultUnknown"].reduce(
        (query, name) => query.condition(not(name)),
        find("mantle.account.method.PaymentGatewayResponseFinance")
            .condition("paymentStatusId", "in", waitingStatuses)
            .condition("paymentOperationEnumId", "in", authorizations)
            .condition("outcomeResolvedDate", "is-null", null)
    )
    const review = firstOf(
        undecidedRows,
        row => askable(row) && now(row) && held(one(P, {paymentId: row.paymentId})),
        limit
    )
    const byHand = firstOf(
        find(R, {outcomeByHand: "Y", outcomeFound: "N"})
            .condition("paymentOperationEnumId", "in", [...authorizations, "PgoRefund"])
            .condition(
                "outcomeResolvedDate",
                "greater-than",
                new Date(ms(ec.user.nowTimestamp) - daysOf("payment-not-done-days"))
            ),
        row => askable(row) && now(row),
        limit
    )
    const found = new Map()
    for (const row of [...lost, ...review, ...leftSends(limit)]) {
        const paymentId = (row.resultUnknown === "Y" && row.refundPaymentId) || row.paymentId
        if ((row.answeredDate || askable(row)) && !found.has(paymentId))
            found.set(paymentId, {paymentId, lookupDate: row.lookupDate})
    }
    return [
        ...found.values(),
        ...byHand.map(({paymentId, paymentGatewayResponseId, lookupDate}) => ({paymentId, paymentGatewayResponseId, lookupDate}))
    ]
}
// Whether it is time to ask again: after a quarter of the time since it was sent, five minutes at the least and a day at the most.
function due({sentDate, lookupDate}) {
    const now = ms(ec.user.nowTimestamp)
    return now - (ms(lookupDate) || 0) >= Math.min(dayMillis, Math.max(5 * minuteMillis, (now - ms(sentDate)) / 4))
}
// The sends left for some minutes whose payment is there; the others are told.
function leftSends(limit) {
    const since = new Date(ms(ec.user.nowTimestamp) - 5 * minuteMillis)
    const list = Array.from(find(SEND).condition("sentDate", "less-than", since).orderBy("sentDate").limit(limit).list())
    return list.filter(row => {
        if (one(P, {paymentId: row.paymentId})) return true
        unsaved(row)
        return false
    })
}
// A send whose payment was never saved: no payment here can take what the gateway did, so it is told once to those who handle
// the organization's payments, who look for it there. One the gateway refused holds nothing.
function unsaved(row) {
    const {paymentGatewaySendId, paymentId} = row
    const over = ms(ec.user.nowTimestamp) - ms(row.sentDate) > daysOf("payment-not-done-days")
    try {
        apart("telling", () => {
            if (flagged(row, refusals) || (over && row.lookupDate)) return remove(paymentGatewaySendId)
            if (row.lookupDate) return
            tellFinance("unsaved", row, {...lib.map(row), referenceNum: row.referenceNum || row.idempotencyKey})
            find(SEND, {paymentGatewaySendId}).updateAll({lookupDate: ec.user.nowTimestamp})
        })
    } catch (failed) {
        ec.logger.error("The send of payment " + paymentId + ", which was not saved, is not told: " + failed.message)
    }
}
// find#OpenPaymentGatewaySends: what the organization sent to its gateways and has no response of, the oldest first, at most limit:
// each send left, also one whose payment was never saved, and each new card whose answer was lost (CardEntries.js). One sent just
// now is still on its way.
function openOf({organizationPartyId, paymentId, limit}) {
    const {conditionFactory: conditions} = ec.entity
    const anyOf = values =>
        Object.entries(values)
            .map(([name, value]) => conditions.makeCondition(name, "equals", value))
            .reduce((all, next) => conditions.makeCondition(all, "or", next))
    const before = new Date(ms(ec.user.nowTimestamp) - 2 * minuteMillis)
    const query = find(SEND)
        .condition("sentDate", "less-than", before)
        .condition(anyOf({organizationPartyId, fromPartyId: organizationPartyId, toPartyId: organizationPartyId}))
    if (paymentId) query.condition(anyOf({paymentId, refundPaymentId: paymentId}))
    const systemAdmin = ec.resource.script("component://mr-mantle/service/mantle/product/ProductAccess.js").systemAdmin()
    const shown = ({fromPartyId, toPartyId}) =>
        systemAdmin ||
        [fromPartyId, toPartyId].every(partyId => {
            const owner = partyId && one("mantle.party.Party", {partyId})?.privateOwnerUserId
            return !owner || owner === ec.user.userId
        })
    const sends = Array.from(query.orderBy("sentDate").limit(limit).list()).map(row => ({
        paymentId: one(P, {paymentId: row.paymentId}) ? row.paymentId : null,
        paymentGatewayConfigId: row.paymentGatewayConfigId,
        paymentOperationEnumId: row.paymentOperationEnumId,
        fromPartyId: row.fromPartyId,
        toPartyId: row.toPartyId,
        amount: row.amount,
        amountUomId: row.amountUomId,
        sentDate: row.sentDate,
        referenceNum: row.referenceNum || row.idempotencyKey,
        outcome: !row.answeredDate
            ? "unknown"
            : row.resultSuccess === "Y"
              ? "accepted"
              : flagged(row, refusals)
                ? "declined"
                : "pending"
    }))
    const cards = paymentId
        ? []
        : ec.resource
              .script("component://mr-mantle/service/mantle/account/CardEntries.js")
              .unanswered({organizationPartyId, before, limit})
              .map(row => ({...row, toPartyId: organizationPartyId, paymentOperationEnumId: "PgoStoreCim", outcome: "unknown"}))
    return [...sends, ...cards]
        .filter(shown)
        .sort((a, b) => ms(a.sentDate) - ms(b.sentDate))
        .slice(0, limit)
}
// run#PaymentGatewayLookups, and poll#PaymentGatewayDetails with all: what is awaited, each in a transaction of its own, the
// longest not asked first. One that fails is logged and the rest go on.
function askAwaited({limit, all}) {
    const asked = awaited({limit, all})
        .sort((a, b) => (ms(a.lookupDate) || 0) - (ms(b.lookupDate) || 0))
        .slice(0, limit)
    let failed = 0
    for (const row of asked) {
        const {paymentId} = row
        if (row.paymentGatewayResponseId) {
            if (!askApart(row)) failed++
            continue
        }
        try {
            probe(SVC + "get#SinglePaymentGatewayDetails", {paymentId})
        } catch (error) {
            ec.message.clearErrors()
            ec.logger.error("The gateway of payment " + paymentId + " could not be asked: " + String(error.message).split("\n")[0])
            failed++
        } finally {
            noteLookup(paymentId)
        }
    }
    const paymentIds = [...new Set(asked.map(row => row.paymentId))]
    if (paymentIds.length) ec.logger.info("Asked the gateways what became of payments " + paymentIds.join(", "))
    return {paymentIds, failed}
}

// record#PaymentGatewayOutcome: what a person found at a gateway that cannot be asked, or that could not tell for a day.
const doneStatuses = {
    PgoAuthorize: "PmntAuthorized",
    PgoAuthAndCapture: "PmntDelivered",
    PgoCapture: "PmntDelivered",
    PgoRelease: "PmntPromised",
    PgoRefund: "PmntDelivered"
}
const reasonLimit = 200
// A reference a person typed is of this payment's own transaction: not one another payment has at the gateway. A refund before
// settlement is a void of the payment it gives back, and has its reference.
function requireOwnReference({paymentId, refundForPaymentId}, paymentGatewayConfigId, referenceNum) {
    const other = [
        ...rows(P, {paymentGatewayConfigId, paymentRefNum: referenceNum}),
        ...rows(R, {paymentGatewayConfigId, referenceNum, resultSuccess: "Y"})
    ].find(row => ![paymentId, refundForPaymentId].includes(row.paymentId))
    if (other)
        denied("GATEWAY_REFERENCE_USED", "Reference " + referenceNum + " is another payment's at this gateway; look it up again")
}
function recordOutcome(p) {
    const {paymentId} = p
    const {actionList} = call(SVC + "get#PaymentGatewayActions", {paymentId, organizationPartyId: p.organizationPartyId})
    if (!Array.from(actionList || []).includes("record"))
        denied("GATEWAY_ACTION_UNAVAILABLE", "No outcome of payment " + paymentId + " can be recorded by hand now")
    const before = locked(paymentId, p.outcome === "done")
    const recorded = recordLost(paymentId)
    // a refund that lost its refund payment has one now, whose outcome it is
    const refund = recorded.find(row => row.refundPaymentId && ms(row.transactionDate) === ms(p.sentDate))
    const payment = one(P, {paymentId: refund?.refundPaymentId || paymentId})
    const lost = openOperation(payment)
    if (!lost || ms(lost.sentDate) !== ms(p.sentDate))
        denied("STALE_REVISION", "Another operation of payment " + paymentId + " is open; reload the page and look again")
    if (!["done", "notDone"].includes(p.outcome)) denied("GATEWAY_OUTCOME_INVALID", "Choose what the gateway did")
    const reason = text(p.reason)
    if (!reason || reason.length > reasonLimit)
        denied("PAYMENT_REASON_REQUIRED", "Enter a reason of at most " + reasonLimit + " characters")
    const done = p.outcome === "done"
    const marked = takenThere(payment)
    if (done && marked?.takenThereAmount != null)
        denied(
            TAKEN_OTHER,
            "The gateway took " +
                ec.l10n.formatCurrency(marked.takenThereAmount, payment.amountUomId) +
                " for payment " +
                payment.paymentId +
                ", not what was sent; capture that amount, which records it and sends nothing"
        )
    const referenceNum = text(p.referenceNum) || lost.referenceNum
    if (done && authorizations.includes(lost.paymentOperationEnumId) && !referenceNum)
        denied("GATEWAY_REFERENCE_REQUIRED", "Enter the gateway's reference of the authorization")
    if (done && lost.paymentOperationEnumId === "PgoRefund" && !referenceNum)
        denied("GATEWAY_REFERENCE_REQUIRED", "Enter the gateway's reference of the refund")
    if (done && referenceNum && referenceNum !== lost.referenceNum)
        requireOwnReference(payment, lost.paymentGatewayConfigId, referenceNum)
    if (done && authorizations.includes(lost.paymentOperationEnumId) && !fits(payment, lost))
        denied(
            "GATEWAY_CURRENCY_CHANGED",
            "The payment was sent in " + lost.amountUomId + "; release it at the gateway, then record it as not done"
        )
    const kept = done && lost.paymentOperationEnumId === "PgoRelease" ? lastApproved(payment) : null
    const found = {
        operationFound: done,
        gatewayStatusId: done
            ? doneStatuses[lost.paymentOperationEnumId]
            : lost.held
              ? "PmntDeclined"
              : lost.authorized
                ? "PmntPromised"
                : payment.refundForPaymentId
                  ? "PmntCancelled"
                  : payment.statusId,
        referenceNum: (done && referenceNum) || null,
        approvalCode: (done && text(p.approvalCode)) || null,
        effectiveDate: done ? lost.sentDate : null
    }
    const {paymentGatewayResponseId} = call("create#" + R, {
        paymentGatewayConfigId: lost.paymentGatewayConfigId,
        paymentOperationEnumId: "PgoTxDetails",
        paymentId: payment.paymentId,
        amount: lost.amount,
        amountUomId: lost.amountUomId,
        referenceNum: found.referenceNum,
        approvalCode: found.approvalCode,
        transactionDate: ec.user.nowTimestamp,
        transactionStatus: done ? "Recorded as done" : "Recorded as not done",
        reasonCode: "RECORDED_BY_HAND",
        reasonMessage: ec.user.username + ": " + reason,
        ...Object.fromEntries(["resultUnknown", ...results].map(name => [name, "N"])),
        resultSuccess: done ? "Y" : "N",
        resultDeclined: !done && lost.held ? "Y" : "N"
    })
    call(SVC + "apply#PaymentGatewayDetails", {
        paymentId: payment.paymentId,
        paymentGatewayConfigId: lost.paymentGatewayConfigId,
        details: found,
        lookedUpResponseId: lost.paymentGatewayResponseId,
        organizationPartyId: p.organizationPartyId
    })
    if (done && marked) find(R, {paymentGatewayResponseId: marked.paymentGatewayResponseId}).updateAll(noMark)
    if (!lost.authorized && lost.paymentOperationEnumId !== "PgoRelease")
        call("update#" + R, {paymentGatewayResponseId: lost.paymentGatewayResponseId, outcomeByHand: "Y"})
    // an approval recorded as released is asked about as one recorded as not done
    if (kept)
        call("update#" + R, {
            paymentGatewayResponseId: kept.paymentGatewayResponseId,
            referenceNum: kept.referenceNum || payment.paymentRefNum,
            outcomeFound: "N",
            outcomeByHand: "Y",
            outcomeResolvedDate: ec.user.nowTimestamp
        })
    return {paymentGatewayResponseId, previousStatusId: before.statusId, statusId: one(P, {paymentId}).statusId}
}

;({
    send,
    say,
    take,
    unknown,
    unrecorded,
    lostRefundTotal,
    refundsAsked,
    approved,
    did,
    approval,
    covers,
    fits,
    standing,
    useStanding,
    stillHeld,
    takenOther,
    takenThere,
    settleTaken,
    noteUntold,
    asksAgain,
    released,
    tookPart,
    endedThere,
    promise,
    undecided,
    held,
    unanswered,
    requireAnswered,
    moneyTaken,
    staysPaid,
    givenBack,
    requireMoneyBack,
    releaseToEnd,
    lockToEnd,
    requireChangeable,
    everSent,
    wasAsked,
    left,
    openOperation,
    recordLost,
    organizationsFirst,
    locked,
    repeated,
    recordLostOf,
    approve,
    settleUndecided,
    lookUp,
    notDone,
    approvedLater,
    foundVoided,
    voidedThere,
    openOf,
    lookupGateway,
    knownReference,
    gatewayOf,
    askInstead,
    askNotDone,
    askEachNotDone,
    askAwaited,
    recordOutcome
})
