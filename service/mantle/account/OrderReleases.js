// The authorizations an order leaves at its gateways when it is cancelled or completed, released.
//
// - Which (OrderSettlement.js leftOver): of an order cancelled, rejected or completed, those that stand once all of it is paid another
//   way; of a live order, those of a cancelled part that nothing else on it needs. A price or a quantity lowered releases nothing.
// - When: after the commit of what ended the order or the part, and of the payment or cancel of an invoice of an order that has ended;
//   and by the daily settle#WaitingOrderPayments.
// - How: on a worker, as the system, each payment in a transaction of its own under its lock, through release#SinglePayment. So a
//   cancel never waits for a gateway or fails by one, and a payment is released once: whoever comes second finds no approval that
//   stands.
// - The gateway is asked before each release whether it holds the amount and has taken nothing, as a person may have captured it there
//   and a release would void that; money taken, or an approval ended there, is recorded and not released. Another amount taken, or one
//   the gateway does not tell, is not recorded either: that is Accounting's (GatewaySends.js takenOther). A gateway that has no look-up
//   is sent the release right after the cancel, but not by the daily job: what is left then is Accounting's. A hold on a financial
//   account of ours needs no look-up.
// - A payment without its gateway's answer is asked about first, right after the cancel; the daily job leaves it to the lookups that
//   wait for it (GatewaySends.js askAwaited). One open on the customer's payment page, or that an event registration still releases or
//   refunds itself, waits. A payment shared by several sellers' orders has its own rule (OrderGroups.js closed), and money taken is
//   refunded by a person, never released.
// - What is not released stays as it is, with the order's alert. The daily job tries again, up to three refusals of the gateway; then
//   it is Accounting's.
// hemp: mr-mantle:process/ReleaseCancelledPayments
const {find, one, rows, call} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {rowsIn, unique} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const gateways = () => ec.resource.script("component://mr-mantle/service/mantle/account/GatewaySends.js")
const settlement = () => ec.resource.script("component://mr-mantle/service/mantle/account/OrderSettlement.js")
const PAYMENT = "mantle.account.payment.Payment",
    SERVICE = "mantle.account.PaymentServices."
const heldStatuses = ["PmntProposed", "PmntPromised", "PmntAuthorized", "PmntDeclined"]
const endedStatuses = ["OrderCancelled", "OrderRejected"]
const closedStatuses = [...endedStatuses, "OrderCompleted"]
const refusalsLeft = 3
const BECAUSE = "OrderReleases.because"

const approvalOf = payment => gateways().approval(payment) || gateways().standing(payment)
// The gateway's refusals to release the approval that stands
const refusedSince = ({paymentId}, approval) =>
    rows("mantle.account.method.PaymentGatewayResponse", {paymentId, paymentOperationEnumId: "PgoRelease"}).filter(
        row => row.resultSuccess !== "Y" && Number(row.transactionDate) >= Number(approval.transactionDate)
    ).length
const configOf = ({paymentGatewayConfigId}) => one("mantle.account.method.PaymentGatewayConfig", {paymentGatewayConfigId})
const releasable = approval => !!configOf(approval)?.releaseServiceName
// The amount is held on a financial account of ours: the books are the look-up
const inOurBooks = approval => configOf(approval)?.paymentGatewayTypeEnumId === "PgtFinancialAccount"
// A cancelled place's refund that the registration's own service still has to do (EventRegistrationPayments.js)
const ofRegistration = paymentId =>
    find("mantle.work.registration.EventRegistration", {paymentId, refundStatusId: "ErfRequested"}).count() > 0

// The payment, after its organizations: the gateway is asked and may have taken the money, which is recorded (OrderLocks.js)
function locked(paymentId) {
    ec.resource.script("component://mr-mantle/service/mantle/order/OrderLocks.js").payment(paymentId)
    return find(PAYMENT, {paymentId}).useCache(false).forUpdate(true).one()
}
// daily: the job's, long after the order ended
function releaseOne({orderId, orderPartSeqId, paymentId, because, daily}) {
    if (!daily && gateways().unanswered(one(PAYMENT, {paymentId})))
        try {
            ec.transaction.runRequireNew(null, "Error asking about payment " + paymentId, () => {
                locked(paymentId)
                if (gateways().unanswered(one(PAYMENT, {paymentId})))
                    call(SERVICE + "get#SinglePaymentGatewayDetails", {paymentId})
            })
        } catch (error) {
            ec.message.clearErrors()
            ec.logger.warn("The gateway of payment " + paymentId + " could not be asked: " + String(error.message).split("\n")[0])
        }
    let asked = null
    try {
        return ec.transaction.runRequireNew(null, "Error releasing payment " + paymentId, () => {
            const payment = locked(paymentId)
            if (gateways().unanswered(payment) || ofRegistration(paymentId)) return false
            const approval = approvalOf(payment)
            if (!approval || !settlement().leftOver(orderId, orderPartSeqId).free.includes(paymentId)) return false
            if (!releasable(approval) || refusedSince(payment, approval) >= refusalsLeft) return false
            const hasLookup = !!gateways().lookupGateway(approval.paymentGatewayConfigId)
            if (daily && !inOurBooks(approval) && !(hasLookup && gateways().asksAgain(approval))) return false
            if (hasLookup) {
                asked = approval
                const answer = gateways().stillHeld(payment)
                if (answer) asked = null
                if (answer !== "held") return false
            }
            ec.context.sharedMap[BECAUSE] = because
            call(SERVICE + "release#SinglePayment", {paymentId})
            return !approvalOf(one(PAYMENT, {paymentId}))
        })
    } catch (error) {
        ec.message.clearErrors()
        ec.logger.warn(
            "Payment " + paymentId + " of order " + orderId + " is not released: " + String(error.message).split("\n")[0]
        )
        return false
    } finally {
        delete ec.context.sharedMap[BECAUSE]
        if (asked) untold(paymentId, asked)
    }
}
function untold(paymentId, approval) {
    try {
        gateways().noteUntold(approval)
        ec.logger.warn("Payment " + paymentId + " is not released: its gateway did not say that it holds the amount")
    } catch (error) {
        ec.message.clearErrors()
        ec.logger.error("The lookup of payment " + paymentId + " is not noted: " + error.message)
    }
}
const ended = row => !!row && endedStatuses.includes(row.statusId)
const closed = row => !!row && closedStatuses.includes(row.statusId)
// release#CancelledOrderPayments. later: the turn right after the commit, which only hands the work to a worker. orderPartSeqId: the
// part that ended; when its order ended with it, the order's own turn does all of it.
function release({orderId, orderPartSeqId, because, later, daily}) {
    if (later) {
        if (orderPartSeqId && closed(one("mantle.order.OrderHeader", {orderId}))) return {}
        ec.service
            .async()
            .name(SERVICE + "release#CancelledOrderPayments")
            .parameters({orderId, orderPartSeqId, because})
            .call()
        return {}
    }
    const paymentIds = ec.artifactExecution.runAsSystem(() =>
        settlement()
            .leftOver(orderId, orderPartSeqId)
            .free.filter(paymentId => releaseOne({orderId, orderPartSeqId, paymentId, because, daily}))
    )
    return {paymentIds}
}
// After an order or a part of it ended, once that is committed. change: what ended it, in words.
function releaseLater(orderId, change, orderPartSeqId = null) {
    const held = rows(PAYMENT, {orderId}).some(
        p => heldStatuses.includes(p.statusId) && p.isGroupPayment !== "Y" && (p.paymentGatewayConfigId || p.paymentMethodId)
    )
    if (!held) return
    const because = change + settlement().byUser()
    ec.service
        .special()
        .name(SERVICE + "release#CancelledOrderPayments")
        .parameters({orderId, orderPartSeqId, because, later: true})
        .runOnCommit()
}
// A payment authorized after its order or part ended, as when its gateway's answer came late
function authorized(paymentId) {
    const {orderId, orderPartSeqId} = one(PAYMENT, {paymentId})
    if (!orderId) return
    if (
        ended(one("mantle.order.OrderHeader", {orderId})) ||
        (orderPartSeqId && ended(one("mantle.order.OrderPart", {orderId, orderPartSeqId})))
    )
        releaseLater(orderId, "Payment " + paymentId + " was authorized after its order was cancelled")
}
// After an invoice was paid or cancelled: the orders it bills that ended may have an authorization left
function invoiceClosed(invoiceId, change) {
    const orderIds = unique(
        Array.from(
            find("mantle.order.OrderItemBilling", {invoiceId}).selectField("orderId").distinct(true).list(),
            row => row.orderId
        )
    )
    const waiting = unique(
        rowsIn(PAYMENT, "orderId", orderIds)
            .filter(p => heldStatuses.includes(p.statusId) && p.paymentRefNum)
            .map(p => p.orderId)
    )
    for (const row of rowsIn("mantle.order.OrderHeader", "orderId", waiting).filter(closed))
        releaseLater(row.orderId, "Invoice " + invoiceId + change)
}
// The daily job's: the authorizations still held of orders and parts that ended, at most limit orders with one released, for so many
// minutes, in another order each day (OrderSettlement.js inTurn). Those with one released.
function releaseWaiting({limit, minutes}) {
    const until = Date.now() + minutes * 60000
    const held = Array.from(
        find(PAYMENT)
            .condition("statusId", "in", heldStatuses)
            .condition("orderId", "is-not-null", null)
            .condition("paymentRefNum", "is-not-null", null)
            .selectFields(["orderId"])
            .distinct(true)
            .list(),
        row => row.orderId
    )
    const released = []
    const turns = settlement().inTurn(held)
    for (let i = 0; i < turns.length; i += 500) {
        const ids = turns.slice(i, i + 500)
        const endedIds = new Set(
            [
                ...rowsIn("mantle.order.OrderHeader", "orderId", ids).filter(closed),
                ...rowsIn("mantle.order.OrderPart", "orderId", ids).filter(ended)
            ].map(row => row.orderId)
        )
        for (const orderId of ids.filter(id => endedIds.has(id))) {
            if (released.length >= limit || Date.now() > until) {
                ec.logger.warn("The release of authorizations ended before all orders were looked at; the next run goes on")
                return released
            }
            try {
                if (release({orderId, because: "Released by the daily job", daily: true}).paymentIds.length)
                    released.push(orderId)
            } catch (error) {
                ec.message.clearErrors()
                ec.logger.error("The payments of order " + orderId + ", which has ended, are not released: " + error.message)
            }
        }
    }
    return released
}
// The authorizations a cancel of what is left of the order leaves: [{amount, amountUomId, releases: whether its gateway releases one}]
const wouldRelease = payments =>
    payments
        .filter(p => p.isGroupPayment !== "Y" && !p.refundForPaymentId && heldStatuses.includes(p.statusId))
        .filter(p => !gateways().unanswered(p) && approvalOf(p))
        .map(p => ({amount: p.amount, amountUomId: p.amountUomId, releases: releasable(approvalOf(p))}))
;({
    release,
    releaseLater,
    releaseWaiting,
    invoiceClosed,
    authorized,
    wouldRelease,
    because: () => ec.context.sharedMap[BECAUSE] || null
})
