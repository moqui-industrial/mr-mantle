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
// - A payment is sent for authorization by authorize, which first stores a PaymentGatewaySend in a transaction of its own, and
//   the gateway's answer on it in another. The row is deleted in the transaction that records the answer, so a rollback, a
//   transaction out of time or a stopped server leaves it.
// - recordLost makes a row left a PaymentGatewayResponse, in the transaction that holds the payment next: that of
//   begin#PaymentGatewayOperation, before anything else of the payment is sent, or of get#SinglePaymentGatewayDetails. An answer
//   the row has does to the payment what it would have done then; without one the response has resultUnknown Y, and the gateway
//   is asked by the key it was sent with.
// - An authorization the gateway has not decided (held for its review, or its payer at a hosted page) is a response with no result
//   until a lookup or a person tells its outcome (outcomeResolvedDate).
// - unanswered is the check of everything that changes a payment's amount or method, cancels it or sends it again: the answer
//   is for the payment as it was sent.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {text} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {find, one, rows, call, probe, denied, ms} = lib
const SEND = "mantle.account.method.PaymentGatewaySend"
const R = "mantle.account.method.PaymentGatewayResponse"
const P = "mantle.account.payment.Payment"
const SVC = "mantle.account.PaymentServices."
const SENDING = "mantle.gatewaySend"
const authorizations = ["PgoAuthorize", "PgoAuthAndCapture"]
const refusals = ["resultDeclined", "resultError", "resultNsf", "resultBadExpire", "resultBadCardNumber"]
const results = ["resultSuccess", ...refusals]
const flagged = (row, names) => names.some(name => row[name] === "Y")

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
function store(payment, config, parameters) {
    return apart(
        "recording",
        () =>
            ec.entity
                .makeValue(SEND)
                .setAll({
                    paymentGatewayConfigId: config.paymentGatewayConfigId,
                    paymentOperationEnumId: takesAtOnce(config) ? "PgoAuthAndCapture" : "PgoAuthorize",
                    paymentId: payment.paymentId,
                    paymentMethodId: payment.paymentMethodId,
                    finAccountId: payment.finAccountId,
                    amount: parameters.amount ?? payment.amount,
                    amountUomId: payment.amountUomId,
                    operationKey: parameters.operationKey,
                    idempotencyKey: parameters.idempotencyKey,
                    sentDate: ec.user.nowTimestamp
                })
                .setSequencedIdPrimary()
                .create().paymentGatewaySendId
    )
}
const takesAtOnce = config => String(config.authorizeServiceName).includes("authorizeAndCapture#")
const remove = paymentGatewaySendId => find(SEND, {paymentGatewaySendId}).deleteAll()
// The gateway's answer, kept on its send whatever becomes of the caller's transaction; one that says the outcome is unknown is none.
function keep(paymentGatewaySendId, answer) {
    if (answer.resultUnknown === "Y") return
    const {referenceNum, approvalCode} = answer
    const values = {answeredDate: ec.user.nowTimestamp, referenceNum, approvalCode}
    for (const name of results) values[name] = answer[name] === "Y" ? "Y" : "N"
    try {
        apart("recording", () => find(SEND, {paymentGatewaySendId}).updateAll(values))
    } catch (failed) {
        // the caller still records the answer
        ec.logger.error("The answer to send " + paymentGatewaySendId + " is only on its response: " + failed.message)
    }
}
// The payment sent to its gateway's authorizeServiceName with parameters, its row locked by the caller: what the service answers.
// The local gateway is not recorded: its answer is in this database and a rollback undoes it with the rest.
function authorize({payment, config, parameters}) {
    const service = config.authorizeServiceName
    if (config.paymentGatewayTypeEnumId === "PgtFinancialAccount") return call(service, parameters)
    if (!ec.service.getServiceDefinition(service))
        denied("GATEWAY_UNAVAILABLE", "Payment gateway " + config.paymentGatewayConfigId + " names no service that authorizes")
    const shared = ec.context.sharedMap
    const paymentGatewaySendId = store(payment, config, parameters)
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
        if (discardUnsent()) return out
        const {paymentId} = payment
        const {idempotencyKey} = parameters
        const answer = out.paymentGatewayResponseId
            ? one(R, {paymentGatewayResponseId: out.paymentGatewayResponseId})
            : rows(R, {paymentId, idempotencyKey})[0]
        // an adapter that answers nothing leaves its send
        if (answer) {
            keep(paymentGatewaySendId, answer)
            remove(paymentGatewaySendId)
        }
        return out
    } catch (error) {
        try {
            discardUnsent()
        } catch (failed) {
            // it stays for its lookup; the caller is told why nothing was sent
            ec.logger.error(
                "Send " + paymentGatewaySendId + " of payment " + payment.paymentId + " is still open: " + failed.message
            )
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

// What the gateway's answer to an authorization does to its payment: authorized, delivered at once by a sale, declined, or with the
// reference of one it still decides, by which its lookup and the gateway's notices find it. p: {paymentId, paymentGatewayConfigId,
// answer, organizationPartyId, direction}.
function take({paymentId, paymentGatewayConfigId, answer, organizationPartyId, direction}) {
    const {referenceNum, approvalCode} = answer
    if (answer.resultSuccess === "Y") {
        const captured = answer.paymentOperationEnumId === "PgoAuthAndCapture"
        ec.resource
            .script("component://mr-mantle/service/mantle/account/InvoiceSettlement.js")
            .charged(SVC + "record#PaymentAuthorized", {
                paymentId,
                paymentGatewayConfigId,
                approvalCode,
                referenceNum,
                captured,
                organizationPartyId,
                direction
            })
    } else if (answer.resultDeclined === "Y") call("update#" + P, {paymentId, statusId: "PmntDeclined", paymentGatewayConfigId})
    else if (referenceNum && answer.resultUnknown !== "Y" && !flagged(answer, refusals))
        call("update#" + P, {paymentId, paymentRefNum: referenceNum, paymentGatewayConfigId})
}

// ===== what is not answered =====
const sendsOf = paymentId => Array.from(find(SEND, {paymentId}).orderBy("sentDate").list())
// The sends left that may hold money at the gateway: one it refused holds none.
const openSends = paymentId => sendsOf(paymentId).filter(row => !row.answeredDate || !flagged(row, refusals))
// The payment's gateway responses, the newest first.
const answersOf = paymentId =>
    Array.from(find(R, {paymentId}).useCache(false).orderBy("-transactionDate").orderBy("-paymentGatewayResponseId").list())
// The payment's responses, or those of the refund it is, whose outcome no one has told yet, the newest first.
function unknownAnswers(paymentId) {
    const {conditionFactory} = ec.entity
    return Array.from(
        find(R, {resultUnknown: "Y"})
            .condition("outcomeResolvedDate", "is-null", null)
            .condition(
                conditionFactory.makeCondition(
                    conditionFactory.makeCondition("paymentId", "equals", paymentId),
                    "or",
                    conditionFactory.makeCondition("refundPaymentId", "equals", paymentId)
                )
            )
            .useCache(false)
            .orderBy("-transactionDate")
            .orderBy("-paymentGatewayResponseId")
            .list()
    )
}
// Whether the answer of an operation of the payment, or of a refund of it, is not known.
const unknown = paymentId => openSends(paymentId).length > 0 || unknownAnswers(paymentId).length > 0
// The same with a send the gateway refused, which the next lookup records: for a caller that then asks for one.
const unrecorded = paymentId => sendsOf(paymentId).length > 0 || unknown(paymentId)
// Whether a send of the payment has the gateway's approval, which the next try to authorize it takes without sending anything.
const approved = paymentId => sendsOf(paymentId).some(row => row.resultSuccess === "Y") && !unknownAnswers(paymentId).length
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
// Whether the payment is open on its customer's payment page.
const onPage = paymentId => rows("mantle.account.payment.PortalPaymentAttempt", {paymentId}).some(row => !row.settledDate)
// Whether a payment is held for its gateway's review: not one whose customer still pays at the gateway.
const held = payment => !!undecided(payment) && !onPage(payment.paymentId)
const dayMillis = 86400000
// The payment's last operation whose outcome is not known, or, held Y, that its gateway still decides; or null. One of a refund is
// its refund payment's. With what a person may do about it: ask the gateway (hasLookup), which also records an approval its send
// has, and record by hand what the gateway did (canRecord): where it has no lookup, or where one made a day or more after the
// send could not tell.
function openOperation(payment) {
    const {paymentId} = payment
    const lost =
        openSends(paymentId).pop() ||
        unknownAnswers(paymentId).find(answer => (answer.refundPaymentId || paymentId) === paymentId)
    const row = lost || undecided(payment)
    if (!row) return null
    const {paymentGatewayConfigId, paymentOperationEnumId, amount, amountUomId, referenceNum, lookupDate} = row
    const config = paymentGatewayConfigId && one("mantle.account.method.PaymentGatewayConfig", {paymentGatewayConfigId})
    const hasLookup = !!config?.detailsServiceName || row.resultSuccess === "Y"
    const sentDate = row.sentDate || row.transactionDate
    return {
        paymentGatewayConfigId,
        paymentOperationEnumId,
        amount,
        amountUomId,
        referenceNum,
        sentDate,
        paymentGatewayResponseId: row.paymentGatewayResponseId || null,
        held: !lost,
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
// The new values of an update of the payment, refused while it is not answered when they change its amount or what it is paid
// with, or end it. A value not given (null) stays as it is.
function requireChangeable(payment, values) {
    const changed = ["paymentMethodId", "finAccountId"].some(
        name => values[name] != null && (values[name] || null) !== (payment[name] || null)
    )
    const amountChanged = values.amount != null && toDecimal(values.amount).compare(payment.amount ?? 0) !== 0
    const ends = values.statusId !== payment.statusId && ["PmntCancelled", "PmntVoid"].includes(values.statusId)
    if (changed || amountChanged || ends) requireAnswered(payment)
}
// Whether the payment was ever sent to a gateway. The response to a refund names the payment it gives back, and the refund itself
// as refundPaymentId.
const everSent = paymentId =>
    sendsOf(paymentId).length > 0 || find(R, {paymentId}).count() > 0 || find(R, {refundPaymentId: paymentId}).count() > 0

// Whether a send of the payment that may hold money is left, as another transaction sees it: for a caller whose own one has failed.
const left = paymentId => apart("reading", () => openSends(paymentId).length > 0)

// ===== the lost answers =====
// Each send of the payment that is left, the oldest first, as a response dated when it was sent: with the answer the send has, which
// is taken as if it had just come, else with an unknown outcome. The caller holds the payment's row, so no send of it is still on
// its way. The responses.
function recordLost(paymentId) {
    // a method or an account made in the transaction that ended is gone with it
    const kept = (entity, field, row) => (row[field] && one(entity, {[field]: row[field]}) ? row[field] : null)
    return sendsOf(paymentId).map(row => {
        const known = !!row.answeredDate
        const {paymentGatewayResponseId} = call("create#" + R, {
            paymentGatewayConfigId: row.paymentGatewayConfigId,
            paymentOperationEnumId: row.paymentOperationEnumId,
            paymentId,
            paymentMethodId: kept("mantle.account.method.PaymentMethod", "paymentMethodId", row),
            finAccountId: kept("mantle.account.financial.FinancialAccount", "finAccountId", row),
            amount: row.amount,
            amountUomId: row.amountUomId,
            operationKey: row.operationKey,
            idempotencyKey: row.idempotencyKey,
            transactionDate: row.sentDate,
            referenceNum: row.referenceNum,
            approvalCode: row.approvalCode,
            reasonCode: known ? "ANSWER_KEPT" : "ANSWER_LOST",
            reasonMessage: known
                ? "The change that sent the payment did not finish; this is what the gateway had answered"
                : "The change that sent the payment did not finish, so what the gateway answered is not recorded",
            resultUnknown: known ? "N" : "Y",
            ...Object.fromEntries(results.map(name => [name, row[name] || "N"]))
        })
        remove(row.paymentGatewaySendId)
        const answer = one(R, {paymentGatewayResponseId})
        if (known) takeLate(one(P, {paymentId}), answer)
        return answer
    })
}
// An answer taken after its transaction. A refusal to renew an authorization leaves the payment the one it has.
function takeLate(payment, answer) {
    const {paymentId, statusId} = payment
    const {paymentGatewayConfigId} = answer
    if (waitingStatuses.includes(statusId) || (statusId === "PmntAuthorized" && answer.resultSuccess === "Y"))
        take({paymentId, paymentGatewayConfigId, answer})
    else if (answer.resultSuccess === "Y")
        ec.logger.error(
            "Gateway " +
                paymentGatewayConfigId +
                " authorized payment " +
                paymentId +
                ", which is " +
                statusId +
                " now: release " +
                answer.referenceNum +
                " there"
        )
}
// recordLost for a lookup, which first waits for a send of the payment that is still on its way: whether the payment is answered with
// it, so that nothing is left to ask.
function recordLostOf(paymentId) {
    if (!sendsOf(paymentId).length) return false
    const payment = find(P, {paymentId}).forUpdate(true).one()
    return recordLost(paymentId).length > 0 && !!payment && !openOperation(one(P, {paymentId}))
}
// An authorization the gateway had to decide, ended by what a lookup or a person says of it: a status other than the payment's, or
// the payment's own when the gateway says so of that operation (operationFound) or the lookup's response declines it.
function settleUndecided(payment, {operationFound, gatewayStatusId, paymentGatewayResponseId}) {
    const answer = undecided(payment)
    if (!answer) return
    const refused = operationFound === false || ["PmntDeclined", "PmntCancelled", "PmntVoid"].includes(gatewayStatusId)
    const told =
        operationFound === false ||
        (!!gatewayStatusId &&
            (operationFound ||
                gatewayStatusId !== payment.statusId ||
                (paymentGatewayResponseId && one(R, {paymentGatewayResponseId})?.resultDeclined === "Y")))
    if (told)
        call("update#" + R, {
            paymentGatewayResponseId: answer.paymentGatewayResponseId,
            outcomeResolvedDate: ec.user.nowTimestamp,
            outcomeFound: refused ? "N" : "Y"
        })
}
// lookup#PaymentGatewayDetails. The gateway is asked in a transaction of its own, so a lookup that fails is noted as one that could
// not tell too.
function lookUp({paymentId, organizationPartyId}) {
    const {actionList} = call(SVC + "get#PaymentGatewayActions", {paymentId, organizationPartyId})
    if (!Array.from(actionList || []).includes("lookup"))
        denied("GATEWAY_ACTION_UNAVAILABLE", "Payment " + paymentId + " cannot be looked up now")
    const previousStatusId = one(P, {paymentId}).statusId
    let out = {}
    try {
        out = probe(SVC + "get#SinglePaymentGatewayDetails", {paymentId})
    } finally {
        noteLookup(paymentId)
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
            find(P, {paymentId}).forUpdate(true).one()
            recordLost(paymentId)
            const open = openOperation(one(P, {paymentId}))
            if (open)
                call("update#" + R, {
                    paymentGatewayResponseId: open.paymentGatewayResponseId,
                    lookupDate: ec.user.nowTimestamp
                })
        })
    } catch (failed) {
        ec.logger.error("The lookup of payment " + paymentId + " is not noted: " + failed.message)
    }
}
// The payments with a send left for some minutes, the oldest first, for the job that asks the gateways. One whose payment was
// never saved is logged each time: only the gateway's own records show what it holds.
function leftPayments(limit) {
    const since = new Date(ms(ec.user.nowTimestamp) - 5 * 60000)
    const left = Array.from(find(SEND).condition("sentDate", "less-than", since).orderBy("sentDate").limit(limit).list())
    return left
        .filter(row => {
            if (one(P, {paymentId: row.paymentId})) return true
            ec.logger.error(
                "Payment " +
                    row.paymentId +
                    " was sent to gateway " +
                    row.paymentGatewayConfigId +
                    " for " +
                    row.amount +
                    " " +
                    row.amountUomId +
                    " with key " +
                    row.idempotencyKey +
                    " and was never saved: look for it at the gateway"
            )
            return false
        })
        .map(row => row.paymentId)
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
function recordOutcome(p) {
    const {paymentId} = p
    const {actionList} = call(SVC + "get#PaymentGatewayActions", {paymentId, organizationPartyId: p.organizationPartyId})
    if (!Array.from(actionList || []).includes("record"))
        denied("GATEWAY_ACTION_UNAVAILABLE", "No outcome of payment " + paymentId + " can be recorded by hand now")
    find(P, {paymentId}).forUpdate(true).one()
    recordLost(paymentId)
    const payment = one(P, {paymentId})
    const lost = openOperation(payment)
    if (!lost || ms(lost.sentDate) !== ms(p.sentDate))
        denied("STALE_REVISION", "Another operation of payment " + paymentId + " is open; reload the page and look again")
    if (!["done", "notDone"].includes(p.outcome)) denied("GATEWAY_OUTCOME_INVALID", "Choose what the gateway did")
    const reason = text(p.reason)
    if (!reason || reason.length > reasonLimit)
        denied("PAYMENT_REASON_REQUIRED", "Enter a reason of at most " + reasonLimit + " characters")
    const done = p.outcome === "done"
    const referenceNum = text(p.referenceNum) || lost.referenceNum
    if (done && authorizations.includes(lost.paymentOperationEnumId) && !referenceNum)
        denied("GATEWAY_REFERENCE_REQUIRED", "Enter the gateway's reference of the authorization")
    const found = {
        operationFound: done,
        gatewayStatusId: done
            ? doneStatuses[lost.paymentOperationEnumId]
            : lost.held
              ? "PmntDeclined"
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
        paymentId,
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
        paymentId,
        paymentGatewayConfigId: lost.paymentGatewayConfigId,
        details: found,
        lookedUpResponseId: lost.paymentGatewayResponseId,
        organizationPartyId: p.organizationPartyId
    })
    return {paymentGatewayResponseId, previousStatusId: payment.statusId, statusId: one(P, {paymentId}).statusId}
}

;({
    authorize,
    say,
    take,
    unknown,
    unrecorded,
    approved,
    undecided,
    held,
    unanswered,
    requireAnswered,
    requireChangeable,
    everSent,
    left,
    openOperation,
    recordLost,
    recordLostOf,
    settleUndecided,
    lookUp,
    leftPayments,
    recordOutcome
})
