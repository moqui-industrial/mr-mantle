// The refunds of cancelled registrations: how much is still to be refunded, and the ones that failed, sent again
// (mantle.work.EventRegistrationServices find#FailedRefunds and send#RefundsAgain). CC0 1.0 Universal plus Grant of Patent License.
//
// - A refund has tries (EventRegistration.refundTry), each with an operation key of its own: the payment services answer a key they
//   know with its first answer, so a try asked for twice, or finished after the server stopped, is one refund.
// - Sent again is only one that did not happen for certain: its provider refused it, it was never sent, or a lookup found that the
//   provider has none of it or declined it (GatewaySends.js refundOutcome). One whose outcome is not known, and every one of a payment
//   with an open operation, stays with Accounting, whose lookup tells. So does one that failed before tries were counted and left no
//   answer, and the release of a payment that was only authorized. Accounting ends each by a refund of its own: with nothing due any more
//   it is recorded as refunded.
// - What is refunded is the part decided at the cancellation, and never more than is left of the payment. Of a full refund, and of one
//   sent again, what was refunded of the payment besides is taken off, unless it was for another place of the payment (refundsOf).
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
const {find, one, rows, call, ms} = lib

const OFFER = "mantle.work.registration.EventRegistrationOffer"
const REGISTRATION = "mantle.work.registration.EventRegistration"
const ACTION = "mantle.work.registration.EventRegistrationAction"
const P = "mantle.account.payment.Payment"
const AUDIT = "moqui.entity.EntityAuditLog"
const takenStatuses = ["PmntDelivered", "PmntConfirmed"]
const approvedStatuses = ["PmntAuthorized", ...takenStatuses]
const decidedStatuses = ["ErfRequested", "ErfPending", "ErfRefunded", "ErfFailed"]
// how many failed refunds are read, and sent again, at once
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
// When a payment was made here: when its status was first set, by its history.
function madeMsOf(payment) {
    const [first] = Array.from(
        find(AUDIT, {changedEntityName: P, changedFieldName: "statusId", pkPrimaryValue: payment.paymentId})
            .orderBy("changedDate")
            .orderBy("auditHistorySeqId")
            .limit(1)
            .list()
    )
    return ms(first?.changedDate ?? payment.lastUpdatedStamp)
}
// When the results of a place's refund were recorded, by its own history (EventRegistrationPayments.js refundPayment), the first one first.
const resultsOf = eventRegistrationId =>
    Array.from(find(ACTION, {eventRegistrationId, actionEnumId: "EraRefunded"}).orderBy("actionDate").list()).map(action =>
        ms(action.actionDate)
    )
// The refunds of a payment that no try of these places asked for (Accounting's own), the oldest first: [{left (what is not counted for
// a place yet), madeMs, made (the money went back: not one that is promised, or waits for its provider or its approval)}]. Together
// they are what is refunded of the payment (PaymentRuns.js refundTotal) less what the tries took.
function refundsBesides(paymentId, asked, places) {
    const tries = places.flatMap(place => place.tries)
    const refundPaymentIds = tries.map(attempt => attempt.refundPaymentId)
    return [
        ...paymentRuns()
            .liveRefunds(paymentId)
            .filter(refund => !refundPaymentIds.includes(refund.paymentId))
            .map(refund => ({
                left: dec(refund.amount),
                made: takenStatuses.includes(refund.statusId),
                madeMs: madeMsOf(refund)
            })),
        // sent, and lost with its refund payment; one that was declined takes nothing, so nothing waits for it
        ...asked
            .filter(attempt => !attempt.refundPaymentId && !tries.includes(attempt) && dec(attempt.counted).compare(zero) > 0)
            .map(attempt => ({left: dec(attempt.counted), made: false, madeMs: ms(attempt.askedDate)}))
    ].sort((a, b) => a.madeMs - b.madeMs)
}
// The refunds of a payment's cancelled places, by registration: Map(id -> {row, decided, due (still to be refunded), before (what the
// refunds besides gave of it), waits (what is due hangs on a refund that is not made yet), short (the payment has less left than is due),
// tries (the newest first), last (the try it is at, or null when nothing is kept of it)}).
// A refund that no try asked for counts once, for the place whose amount was decided with it. Nothing keeps which one that was, so it is
// worked out each time, in this order:
// 1. for the places whose amount was decided before: those recorded as refunded, and those with a try that went through or may yet. What
//    such a one did not get by its tries was taken off for these refunds. Those that are made come before those that wait, as no place is
//    recorded as refunded by one that waits, and first of all those made after its first failure and before its amount was decided: 2 gave
//    it those, so what the others get stays the same whichever is sent first;
// 2. for a place whose refund had failed before this one was made: Accounting made it for that place, and a second would pay it twice;
// 3. for what the places did not get of their price by their terms, one that got nothing too: it was given on top of them, and is not
//    taken off what another place is still to get;
// 4. for the places still to be refunded, in their order.
// In 1 and 4 a part leaves out what was refunded before it was cancelled: it was decided with that in view, and each try of it is for
// all of it.
// Then each place still to be refunded gets what is left of the payment, in their order, and no more. One with a try that went through
// takes nothing more. One that gets less waits while something that takes of the payment may still fail.
function refundsOf(payment) {
    const {paymentId, amountUomId} = payment
    const asked = gatewaySends().refundsAsked(paymentId)
    const isDecided = row => decidedStatuses.includes(row.refundStatusId)
    const found = rows(REGISTRATION, {paymentId})
        .filter(row => isDecided(row) || (row.refundStatusId === "ErfNone" && row.statusId === "EvrCancelled"))
        .sort((a, b) => (a.eventRegistrationId < b.eventRegistrationId ? -1 : 1))
        .map(row => {
            const keys = Array.from({length: tryOf(row)}, (_, index) => keyOf({...row, refundTry: index + 1}))
            const tries = asked.filter(attempt => keys.includes(attempt.operationKey))
            const counted = new Map(tries.map(attempt => [attempt.refundPaymentId || attempt.operationKey, dec(attempt.counted)]))
            const got = [...counted.values()].reduce((sum, amount) => sum.add(amount), zero)
            const decided = isDecided(row) ? decidedOf(row, amountUomId) : zero
            return {
                row,
                decided,
                due: above(decided.subtract(got)),
                before: zero,
                waits: false,
                short: false,
                tries,
                last: tries.find(attempt => attempt.operationKey === keyOf(row)) || null
            }
        })
    const isPart = ({row}) => row.refundPercent != null && dec(row.refundPercent).compare(dec(100)) < 0
    const isDone = ({row}) => row.refundStatusId === "ErfRefunded"
    const wentThrough = ({tries}) => tries.some(attempt => attempt.outcome === "done")
    const mayYet = ({tries}) => tries.some(attempt => attempt.outcome !== "done" && dec(attempt.counted).compare(zero) > 0)
    const open = found.filter(place => !isDone(place))
    const besides = refundsBesides(paymentId, asked, found)
    const take = (refund, amount) => {
        const less = least(refund.left, amount)
        refund.left = refund.left.subtract(less)
        return less
    }
    const give = (refund, place) => {
        const less = take(refund, place.due)
        if (less.isZero()) return
        place.due = place.due.subtract(less)
        place.before = place.before.add(less)
        if (!refund.made) place.waits = true
    }
    const giveInView = (refunds, place) => {
        for (const refund of refunds) if (!isPart(place) || refund.madeMs >= ms(place.row.cancelledDate)) give(refund, place)
    }
    if (besides.length) {
        const madeFirst = [...besides.filter(({made}) => made), ...besides.filter(({made}) => !made)]
        for (const place of found.filter(place => isDone(place) || wentThrough(place) || mayYet(place))) {
            const results = resultsOf(place.row.eventRegistrationId)
            const last = place.tries.find(attempt => attempt.outcome === "done" || dec(attempt.counted).compare(zero) > 0)
            const decidedMs = last ? ms(last.askedDate) : results.at(-1)
            const isIts = ({madeMs}) => madeMs > results[0] && madeMs < decidedMs
            giveInView([...madeFirst.filter(isIts), ...madeFirst.filter(refund => !isIts(refund))], place)
        }
        for (const place of found.filter(({due}) => due.compare(zero) > 0)) {
            const [failedMs] = resultsOf(place.row.eventRegistrationId)
            if (failedMs != null) for (const refund of besides) if (refund.madeMs > failedMs) give(refund, place)
        }
        for (const {row, decided} of found) {
            let notGot = above(payments().shareOf(row).subtract(decided))
            for (const refund of besides) notGot = notGot.subtract(take(refund, notGot))
        }
        for (const place of open) giveInView(besides, place)
    }
    const mayFail = besides.some(({made}) => !made) || found.some(mayYet)
    let left = above(dec(payment.amount).subtract(paymentRuns().refundTotal(paymentId)))
    for (const place of open.filter(place => !wentThrough(place))) {
        const due = least(place.due, left)
        place.short = due.compare(place.due) < 0
        if (place.short && mayFail) place.waits = true
        place.due = due
        left = left.subtract(due)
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
    if (last && !last.notSent) return "The payment provider declined the " + refund + (last.message ? ": " + last.message : "")
    const why = last?.message || error
    return "The " + refund + " was not sent" + (why ? ": " + why : "")
}

// ===== the ones that failed =====
// What may become of a failed refund: {state, amount}. again: it may be sent again, with the amount; done: nothing is to be sent, as it
// was refunded, by a try or by Accounting, or (because) its payment was released or has nothing left; unknown: nobody can tell yet, of
// its own tries or (because: waits) of another refund of the payment that it hangs on; accounting: a payment that was only authorized.
// open: an operation of the payment is open. In this order: what a try did; then the payment, as one that was never taken is released,
// not refunded; then what is not certain, but only while something of it is due or may be on its way (open, a try that did not go
// through and still takes of the payment, or a refund that is not made yet), so that a refund by Accounting ends it whatever became of
// the tries; then what is due.
function stateOf(payment, open, place) {
    const done = place.tries.find(attempt => attempt.outcome === "done")
    if (done) return {state: "done", because: "refunded", amount: dec(done.amount), refundPaymentId: done.refundPaymentId}
    if (!takenStatuses.includes(payment.statusId)) {
        // an authorization that is released holds nothing any more
        return payments().isHeld(payment)
            ? {state: "accounting", amount: place.due}
            : {state: "done", because: "released", amount: place.decided}
    }
    const isDue = place.due.compare(zero) > 0
    const onItsWay = open || place.waits || place.tries.some(attempt => dec(attempt.counted).compare(zero) > 0)
    const uncertain = place.tries.some(attempt => attempt.outcome === "unknown") || (!place.last && place.row.refundTry == null)
    if (onItsWay || (isDue && uncertain))
        return {state: "unknown", because: place.waits && !uncertain ? "waits" : null, amount: place.due}
    return isDue
        ? {state: "again", amount: place.due}
        : {state: "done", because: place.short ? "empty" : "refunded", amount: place.decided}
}
// The failed refunds of some registrations: [{row, currencyUomId, decided, before, short, state, because, amount, refundPaymentId}].
function statesOf(failed) {
    const byPayment = new Map()
    return failed.map(row => {
        if (!byPayment.has(row.paymentId)) {
            const payment = one(P, {paymentId: row.paymentId})
            byPayment.set(row.paymentId, {payment, open: gatewaySends().unknown(row.paymentId), refunds: refundsOf(payment)})
        }
        const {payment, open, refunds} = byPayment.get(row.paymentId)
        const place = refunds.get(row.eventRegistrationId)
        const {decided, before, short} = place
        return {row, currencyUomId: payment.amountUomId, decided, before, short, ...stateOf(payment, open, place)}
    })
}
// One registration's, for its page: null when its refund did not fail.
function failedRefund(row) {
    if (row.refundStatusId !== "ErfFailed") return null
    const {state, because = null, amount, decided, before, short, currencyUomId} = statesOf([row])[0]
    return {
        state,
        because,
        amountText: moneyText(amount, currencyUomId),
        decidedText: moneyText(decided, currencyUomId),
        refundedBeforeText: state === "again" && !short && before.compare(zero) > 0 ? moneyText(before, currencyUomId) : "",
        short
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
const isReady = ({state}) => ["again", "done"].includes(state)
// Their failed refunds, the oldest registrations first, looked at until a batch of them can be sent or recorded: {refunds (statesOf),
// leftCount (those not looked at)}. Those left to Accounting stay failed, so they do not count for the batch.
function failedOf(offerIds, batchSize) {
    const batch = Math.min(Number(batchSize) || limits.batch, limits.batch)
    const refunds = []
    let lastId = null
    const query = () => {
        const failed = find(REGISTRATION, {refundStatusId: "ErfFailed"}).condition("eventRegistrationOfferId", "in", offerIds)
        return lastId ? failed.condition("eventRegistrationId", "greater", lastId) : failed
    }
    let ready = 0
    let more = offerIds.length > 0
    while (more) {
        const page = Array.from(query().orderBy("eventRegistrationId").limit(batch).list())
        for (const refund of statesOf(page)) {
            refunds.push(refund)
            lastId = refund.row.eventRegistrationId
            if (isReady(refund) && ++ready === batch) return {refunds, leftCount: query().count()}
        }
        more = page.length === batch
    }
    return {refunds, leftCount: 0}
}
function amountsText(refunds) {
    const totals = new Map()
    for (const {amount, currencyUomId} of refunds) totals.set(currencyUomId, (totals.get(currencyUomId) || zero).add(amount))
    return [...totals].map(([currencyUomId, sum]) => moneyText(sum, currencyUomId)).join(" + ")
}

// ===== find#FailedRefunds =====
function findFailedRefunds(p) {
    const {refunds, leftCount} = failedOf(offersOf(manageScope(), p), p.batchSize)
    const count = state => refunds.filter(refund => refund.state === state).length
    return {
        failedCount: refunds.length + leftCount,
        againCount: count("again"),
        againText: amountsText(refunds.filter(refund => refund.state === "again")),
        doneCount: count("done"),
        unknownCount: count("unknown"),
        accountingCount: count("accounting"),
        leftCount
    }
}

// ===== send#RefundsAgain =====
// Why nothing is sent for a refund that is recorded as done, for the registration's history.
const doneNotes = {
    refunded: amountText => amountText + " was refunded before; nothing is sent",
    released: () => "The payment's authorization was released",
    empty: () => "Nothing is left of the payment to refund; nothing is sent"
}
// One failed refund as it is now, under its offer's lock: its next try asked for, or recorded as refunded when it went through. What
// became of it: {state, amount, currencyUomId}; state is what stateOf says, underWay when somebody asked for it before, or refunded.
// The payment is locked first, as its sending does (EventRegistrationPayments.js refundPayment): the refund of another place of it that is
// being sent is waited for, or this one would be recorded as refunded by what is only half told. The offer is not held meanwhile.
function sendAgain({eventRegistrationId, eventRegistrationOfferId, paymentId}, expectedRevision = null) {
    gatewaySends().locked(paymentId)
    places().lockOffer(eventRegistrationOfferId)
    const row = find(REGISTRATION, {eventRegistrationId}).forUpdate(true).one()
    if (row.refundStatusId !== "ErfFailed") return {state: row.refundStatusId === "ErfRefunded" ? "refunded" : "underWay"}
    if (expectedRevision != null) places().requireRevision(row, expectedRevision)
    const refund = statesOf([row])[0]
    const {state, because, amount, currencyUomId, refundPaymentId = null} = refund
    if (state === "done") {
        call("update#" + REGISTRATION, {eventRegistrationId, refundStatusId: "ErfRefunded", refundPaymentId})
        places().record(row, "EraRefunded", {reason: doneNotes[because](moneyText(amount, currencyUomId))})
    } else if (state === "again") {
        call("update#" + REGISTRATION, {eventRegistrationId, refundStatusId: "ErfRequested", refundTry: tryOf(row) + 1})
        places().record(row, "EraRefundAgain", {reason: moneyText(amount, currencyUomId)})
        payments().refundAfterCommit(eventRegistrationId)
    }
    return refund
}
// The failed refund of one registration, or those of an event or an offer, by payment: one that cannot be sent again now is left as it
// is, one that fails is logged and the others go on.
function sendRefundsAgain(p) {
    const userScope = manageScope()
    const registrationId = text(p.registrationId)
    const looked = registrationId ? null : failedOf(offersOf(userScope, p), p.batchSize)
    const asked = looked
        ? looked.refunds.filter(isReady).map(refund => refund.row)
        : [places().registrationOf(userScope, registrationId).row]
    // those left to Accounting
    const refunds = looked ? looked.refunds.filter(refund => !isReady(refund)) : []
    // those of one payment in one transaction: once the first is sent it holds the payment until its gateway answers, and the next would
    // wait for that (sendAgain)
    const work = [...Map.groupBy(asked, row => row.paymentId).values()]
    let errorCount = 0
    while (work.length) {
        const group = work.shift()
        try {
            let results = []
            ec.transaction.runRequireNew(null, "Refunds of payment " + group[0].paymentId, () => {
                results = group.map(row => sendAgain(row, registrationId ? (p.expectedRevision ?? "") : null))
                if (ec.message.hasError()) throw new Error(ec.message.getErrorsString())
            })
            // counted once its transaction has ended
            refunds.push(...results)
        } catch (error) {
            if (registrationId) throw error
            ec.message.clearErrors()
            // one that fails does not hold the others of its payment: each by itself
            if (group.length > 1) work.unshift(...group.map(row => [row]))
            else {
                ec.logger.error(
                    "The refund of registration " +
                        group[0].eventRegistrationId +
                        " was not sent again: " +
                        String(error?.message || error).split("\n")[0]
                )
                errorCount++
            }
        }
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
        leftCount: looked?.leftCount || 0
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
