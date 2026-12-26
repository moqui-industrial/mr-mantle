// The refunds of cancelled registrations: how much is still to be refunded, and the ones that failed, sent again
// (mantle.work.EventRegistrationServices find#FailedRefunds and send#RefundsAgain). CC0 1.0 Universal plus Grant of Patent License.
//
// - A refund has tries (EventRegistration.refundTry), each with an operation key of its own: the payment services answer a key they
//   know with its first answer, so a try asked for twice, or finished after the server stopped, is one refund.
// - Sent again is only one that did not happen for certain: its provider declined it, it was never sent, or a lookup found that the
//   provider has none of it (GatewaySends.js refundsAsked). One whose outcome is not known, and every one of a payment with an open
//   operation, stays with Accounting, whose lookup tells. So does one that failed before tries were counted and left no answer, and the
//   release of a payment that was only authorized.
// - What is refunded is the part decided at the cancellation. Of a full refund, and of one sent again, what was refunded of the payment
//   before is taken off: a refund that no registration asked for (Accounting's own) counts for the registrations of the payment that
//   were refunded less, then for the others in their order, so together they never get back more than was decided for them.
// - One that went through after all, or that Accounting refunded by hand, is recorded as refunded, and nothing is sent.
// - The next try is asked for under the offer's lock, with who did it in the registration's history, and handed to the payment services
//   after that commit (EventRegistrationPayments.js refundPayment); a second person finds it under way.
// hemp: mr-mantle:process/RegisterForEvent
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const marketingAccess = ec.resource.script("component://mr-mantle/service/mantle/marketing/MarketingAccess.js")
const setup = () => ec.resource.script("component://mr-mantle/service/mantle/work/EventRegistrations.js")
const places = () => ec.resource.script("component://mr-mantle/service/mantle/work/EventRegistrationPlaces.js")
const payments = () => ec.resource.script("component://mr-mantle/service/mantle/work/EventRegistrationPayments.js")
const gatewaySends = () => ec.resource.script("component://mr-mantle/service/mantle/account/GatewaySends.js")
const paymentRuns = () => ec.resource.script("component://mr-mantle/service/mantle/account/PaymentRuns.js")
const {find, one, rows, call} = lib

const OFFER = "mantle.work.registration.EventRegistrationOffer"
const REGISTRATION = "mantle.work.registration.EventRegistration"
const P = "mantle.account.payment.Payment"
const takenStatuses = ["PmntDelivered", "PmntConfirmed"]
const approvedStatuses = ["PmntAuthorized", ...takenStatuses]
const decidedStatuses = ["ErfRequested", "ErfPending", "ErfRefunded", "ErfFailed"]
// how many failed refunds are looked at, and sent again, at once
const limits = {batch: 200}

const {textOrNull: text, dec} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const moneyText = (amount, currencyUomId) => ec.l10n.formatCurrency(dec(amount), currencyUomId)
const zero = dec(0)
const least = (a, b) => (a.compare(b) <= 0 ? a : b)
const above = amount => (amount.compare(zero) > 0 ? amount : zero)

// ===== how much =====
const tryOf = row => Number(row.refundTry || 1)
const firstKeyOf = row => "evreg-refund-" + row.eventRegistrationId
// The operation key of the try a registration's refund is at.
const keyOf = row => firstKeyOf(row) + (tryOf(row) > 1 ? "-" + tryOf(row) : "")
// The part of a place's price and tax that its cancellation decided (none kept: a cancellation before follow-up 1, in full).
function decidedOf(row, currencyUomId) {
    const share = payments().shareOf(row)
    const percent = row.refundPercent == null ? dec(100) : dec(row.refundPercent)
    return percent.compare(dec(100)) >= 0 ? share : payments().roundMoney(share.multiply(percent).divide(dec(100)), currencyUomId)
}
// The refunds of a payment's registrations, by registration: Map(id -> {row, decided, due (still to be refunded), tries (the newest
// first), last (the try it is at, or null when nothing is kept of it)}).
function refundsOf(payment) {
    const asked = gatewaySends().refundsAsked(payment.paymentId)
    const found = rows(REGISTRATION, {paymentId: payment.paymentId})
        .filter(row => decidedStatuses.includes(row.refundStatusId))
        .sort((a, b) => (a.eventRegistrationId < b.eventRegistrationId ? -1 : 1))
        .map(row => {
            const keys = Array.from({length: tryOf(row)}, (_, index) => keyOf({...row, refundTry: index + 1}))
            const tries = asked.filter(attempt => keys.includes(attempt.operationKey))
            const counted = new Map(tries.map(attempt => [attempt.refundPaymentId || attempt.operationKey, dec(attempt.counted)]))
            const got = [...counted.values()].reduce((sum, amount) => sum.add(amount), zero)
            const decided = decidedOf(row, payment.amountUomId)
            return {
                row,
                decided,
                due: above(decided.subtract(got)),
                got,
                tries,
                last: tries.find(attempt => attempt.operationKey === keyOf(row)) || null
            }
        })
    // what was refunded of the payment and no registration asked for
    let apart = found.reduce((left, place) => left.subtract(place.got), paymentRuns().refundTotal(payment.paymentId))
    const isFirstPart = ({row}) =>
        row.refundStatusId === "ErfRequested" &&
        tryOf(row) === 1 &&
        row.refundPercent != null &&
        dec(row.refundPercent).compare(dec(100)) < 0
    const isDone = ({row}) => row.refundStatusId === "ErfRefunded"
    for (const place of [...found.filter(isDone), ...found.filter(place => !isDone(place) && !isFirstPart(place))]) {
        const less = least(above(apart), place.due)
        apart = apart.subtract(less)
        place.due = place.due.subtract(less)
    }
    return new Map(found.map(place => [place.row.eventRegistrationId, place]))
}

// Why a try failed, for the registration's history.
function failureText(row, amountText, error) {
    const refund = "refund" + (amountText ? " of " + amountText : "")
    const last = gatewaySends()
        .refundsAsked(row.paymentId)
        .find(attempt => attempt.operationKey === keyOf(row))
    if (last ? last.outcome === "unknown" : gatewaySends().unknown(row.paymentId))
        return "What became of the " + refund + " is not known; Accounting looks it up"
    if (last && !last.notSent) return "The payment provider declined the " + refund
    const why = last?.message || error
    return "The " + refund + " was not sent" + (why ? ": " + why : "")
}

// ===== the ones that failed =====
// What may become of a failed refund: {state, amount}. again: it may be sent again, with the amount; done: it went through, or Accounting
// refunded it; unknown: nobody can tell yet; accounting: a payment that was only authorized. open: an operation of the payment is open.
function stateOf(payment, open, place) {
    const done = place.tries.find(attempt => attempt.outcome === "done")
    if (done) return {state: "done", amount: dec(done.amount), refundPaymentId: done.refundPaymentId}
    // an authorization that is released holds nothing any more
    if (!approvedStatuses.includes(payment.statusId)) return {state: "done", amount: place.decided}
    if (!takenStatuses.includes(payment.statusId)) return {state: "accounting", amount: place.due}
    const untold = !place.last && place.row.refundTry == null
    if (open || untold || place.tries.some(attempt => attempt.outcome === "unknown")) return {state: "unknown", amount: place.due}
    return place.due.compare(zero) > 0 ? {state: "again", amount: place.due} : {state: "done", amount: place.decided}
}
// The failed refunds of some registrations: [{row, currencyUomId, decided, state, amount, refundPaymentId}].
function statesOf(failed) {
    const byPayment = new Map()
    return failed.map(row => {
        if (!byPayment.has(row.paymentId)) {
            const payment = one(P, {paymentId: row.paymentId})
            byPayment.set(row.paymentId, {payment, open: gatewaySends().unknown(row.paymentId), refunds: refundsOf(payment)})
        }
        const {payment, open, refunds} = byPayment.get(row.paymentId)
        const place = refunds.get(row.eventRegistrationId)
        return {row, currencyUomId: payment.amountUomId, decided: place.decided, ...stateOf(payment, open, place)}
    })
}
// One registration's, for its page: null when its refund did not fail.
function failedRefund(row) {
    if (row.refundStatusId !== "ErfFailed") return null
    const {state, amount, decided, currencyUomId} = statesOf([row])[0]
    const less = above(decided.subtract(amount))
    return {
        state,
        amountText: moneyText(amount, currencyUomId),
        decidedText: moneyText(decided, currencyUomId),
        refundedBeforeText: state === "again" && less.compare(zero) > 0 ? moneyText(less, currencyUomId) : ""
    }
}
function manageScope() {
    const userScope = marketingAccess.scope()
    marketingAccess.requireCapability(userScope, "eventManage")
    return userScope
}
// The offers of the event, or the one of them that is named, in the caller's organizations.
function offersOf(userScope, p) {
    const eventRegistrationOfferId = text(p.eventRegistrationOfferId)
    const workEffortId =
        text(p.workEffortId) || (eventRegistrationOfferId ? one(OFFER, {eventRegistrationOfferId})?.workEffortId : null)
    return rows(OFFER, {workEffortId: setup().eventOf(userScope, workEffortId).event.workEffortId})
        .filter(offer => marketingAccess.covers(userScope, offer.organizationPartyId))
        .map(offer => offer.eventRegistrationOfferId)
        .filter(id => !eventRegistrationOfferId || id === eventRegistrationOfferId)
}
// Their failed refunds, the oldest registrations first: {failed (at most a batch of them), leftCount (the rest)}.
function failedOf(offerIds) {
    if (!offerIds.length) return {failed: [], leftCount: 0}
    const query = () => find(REGISTRATION, {refundStatusId: "ErfFailed"}).condition("eventRegistrationOfferId", "in", offerIds)
    const failed = Array.from(query().orderBy("eventRegistrationId").limit(limits.batch).list())
    return {failed, leftCount: failed.length < limits.batch ? 0 : query().count() - failed.length}
}
function amountsText(refunds) {
    const totals = new Map()
    for (const {amount, currencyUomId} of refunds) totals.set(currencyUomId, (totals.get(currencyUomId) || zero).add(amount))
    return [...totals].map(([currencyUomId, sum]) => moneyText(sum, currencyUomId)).join(" + ")
}

// ===== find#FailedRefunds =====
function findFailedRefunds(p) {
    const {failed, leftCount} = failedOf(offersOf(manageScope(), p))
    const refunds = statesOf(failed)
    const count = state => refunds.filter(refund => refund.state === state).length
    return {
        failedCount: failed.length + leftCount,
        againCount: count("again"),
        againText: amountsText(refunds.filter(refund => refund.state === "again")),
        doneCount: count("done"),
        unknownCount: count("unknown"),
        accountingCount: count("accounting"),
        leftCount
    }
}

// ===== send#RefundsAgain =====
// One failed refund as it is now, under its offer's lock: its next try asked for, or recorded as refunded when it went through. What
// became of it: {state, amount, currencyUomId}; state is what stateOf says, underWay when somebody asked for it before, or refunded.
function sendAgain({eventRegistrationId, eventRegistrationOfferId}, expectedRevision = null) {
    places().lockOffer(eventRegistrationOfferId)
    const row = find(REGISTRATION, {eventRegistrationId}).forUpdate(true).one()
    if (row.refundStatusId !== "ErfFailed") return {state: row.refundStatusId === "ErfRefunded" ? "refunded" : "underWay"}
    if (expectedRevision != null) places().requireRevision(row, expectedRevision)
    const refund = statesOf([row])[0]
    const {state, amount, currencyUomId, refundPaymentId = null} = refund
    if (state === "done") {
        call("update#" + REGISTRATION, {eventRegistrationId, refundStatusId: "ErfRefunded", refundPaymentId})
        places().record(row, "EraRefunded", {
            reason: moneyText(amount, currencyUomId) + " was refunded before; nothing is sent"
        })
    } else if (state === "again") {
        call("update#" + REGISTRATION, {eventRegistrationId, refundStatusId: "ErfRequested", refundTry: tryOf(row) + 1})
        places().record(row, "EraRefundAgain", {reason: moneyText(amount, currencyUomId)})
        payments().refundAfterCommit(eventRegistrationId)
    }
    return refund
}
// The failed refund of one registration, or those of an event or an offer, each in a transaction of its own: one that cannot be sent
// again now is left as it is, one that fails is logged and the others go on.
function sendRefundsAgain(p) {
    const userScope = manageScope()
    const registrationId = text(p.registrationId)
    const {failed, leftCount} = registrationId
        ? {failed: [places().registrationOf(userScope, registrationId).row], leftCount: 0}
        : failedOf(offersOf(userScope, p))
    const refunds = []
    let errorCount = 0
    for (const row of failed)
        try {
            let refund = null
            ec.transaction.runRequireNew(null, "Refund of registration " + row.eventRegistrationId, () => {
                refund = sendAgain(row, registrationId ? (p.expectedRevision ?? "") : null)
                if (ec.message.hasError()) throw new Error(ec.message.getErrorsString())
            })
            // counted once its transaction has ended
            refunds.push(refund)
        } catch (error) {
            if (registrationId) throw error
            ec.message.clearErrors()
            ec.logger.error(
                "The refund of registration " +
                    row.eventRegistrationId +
                    " was not sent again: " +
                    String(error?.message || error).split("\n")[0]
            )
            errorCount++
        }
    const sent = refunds.filter(refund => refund.state === "again")
    const count = states => refunds.filter(refund => states.includes(refund.state)).length
    return {
        sentCount: sent.length,
        sentText: amountsText(sent),
        doneCount: count(["done", "refunded"]),
        underWayCount: count(["underWay"]),
        keptCount: count(["unknown", "accounting"]),
        errorCount,
        leftCount
    }
}

const operations = {findFailedRefunds, sendRefundsAgain}
;({
    keyOf,
    refundsOf,
    failureText,
    failedRefund,
    // each operation checks the caller's permission and the event's organization, and reads and writes with artifact authorization off
    execute(op, parameters) {
        if (!Object.hasOwn(operations, op)) throw new Error("Unknown operation on registration refunds " + op)
        const wasDisabled = ec.artifactExecution.disableAuthz()
        try {
            return operations[op](parameters || {})
        } finally {
            if (!wasDisabled) ec.artifactExecution.enableAuthz()
        }
    }
})
