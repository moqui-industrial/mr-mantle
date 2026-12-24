// The authorizations a cancelled order leaves at its gateways, released.
//
// - When: an order cancelled or rejected, by whatever way, and a part cancelled whose authorization nothing else on the order needs
//   (OrderSettlement.js unneeded). A price or a quantity lowered releases nothing.
// - How: after the commit, on a worker, as the system, each payment in a transaction of its own under its lock, through
//   release#SinglePayment. So a cancel never waits for a gateway or fails by one, and a payment is released once: whoever comes second
//   finds no approval that stands.
// - A payment without its gateway's answer is asked about first; one open on the customer's payment page, or that an event
//   registration still releases or refunds itself, waits. A payment shared by several sellers' orders has its own rule
//   (OrderGroups.js closed), and money taken is refunded by a person, never released.
// - What is not released stays as it is, with the order's alert. The daily settle#WaitingOrderPayments tries again, up to three
//   refusals of the gateway; then it is Accounting's.
// hemp: mr-mantle:process/ReleaseCancelledPayments
const {find, one, rows, call} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {rowsIn, unique} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const gateways = () => ec.resource.script("component://mr-mantle/service/mantle/account/GatewaySends.js")
const settlement = () => ec.resource.script("component://mr-mantle/service/mantle/account/OrderSettlement.js")
const PAYMENT = "mantle.account.payment.Payment",
    SERVICE = "mantle.account.PaymentServices."
const heldStatuses = ["PmntProposed", "PmntPromised", "PmntAuthorized", "PmntDeclined"]
const endedStatuses = ["OrderCancelled", "OrderRejected"]
const refusalsLeft = 3
const BECAUSE = "OrderReleases.because"

const approvalOf = payment => gateways().approval(payment) || gateways().standing(payment)
// The gateway's refusals to release the approval that stands
const refusedSince = ({paymentId}, approval) =>
    rows("mantle.account.method.PaymentGatewayResponse", {paymentId, paymentOperationEnumId: "PgoRelease"}).filter(
        row => row.resultSuccess !== "Y" && Number(row.transactionDate) >= Number(approval.transactionDate)
    ).length
const releasable = config => !!config?.releaseServiceName
// A cancelled place's refund that the registration's own service still has to do (EventRegistrationPayments.js)
const ofRegistration = paymentId =>
    find("mantle.work.registration.EventRegistration", {paymentId, refundStatusId: "ErfRequested"}).count() > 0

function releaseOne({orderId, whole, paymentId, because}) {
    if (gateways().unanswered(one(PAYMENT, {paymentId})))
        try {
            ec.transaction.runRequireNew(null, "Error asking about payment " + paymentId, () => {
                find(PAYMENT, {paymentId}).forUpdate(true).one()
                if (gateways().unanswered(one(PAYMENT, {paymentId}))) call(SERVICE + "get#SinglePaymentGatewayDetails", {paymentId})
            })
        } catch (error) {
            ec.message.clearErrors()
            ec.logger.warn("The gateway of payment " + paymentId + " could not be asked: " + String(error.message).split("\n")[0])
        }
    try {
        return ec.transaction.runRequireNew(null, "Error releasing payment " + paymentId, () => {
            const payment = find(PAYMENT, {paymentId}).useCache(false).forUpdate(true).one()
            if (gateways().unanswered(payment) || ofRegistration(paymentId)) return false
            const approval = approvalOf(payment)
            if (!approval || !settlement().unneeded(orderId, whole).includes(paymentId)) return false
            const {paymentGatewayConfigId} = approval
            if (!releasable(one("mantle.account.method.PaymentGatewayConfig", {paymentGatewayConfigId}))) return false
            if (refusedSince(payment, approval) >= refusalsLeft) return false
            ec.context.sharedMap[BECAUSE] = because
            call(SERVICE + "release#SinglePayment", {paymentId})
            return !approvalOf(one(PAYMENT, {paymentId}))
        })
    } catch (error) {
        ec.message.clearErrors()
        ec.logger.warn("Payment " + paymentId + " of order " + orderId + " is not released: " + String(error.message).split("\n")[0])
        return false
    } finally {
        delete ec.context.sharedMap[BECAUSE]
    }
}
const ended = row => !!row && endedStatuses.includes(row.statusId)
// release#CancelledOrderPayments. later: the turn right after the commit, which only hands the work to a worker. orderPartSeqId: the
// part that ended; when its order ended with it, the order's own turn does all of it.
function release({orderId, orderPartSeqId, whole, because, later}) {
    if (later) {
        if (orderPartSeqId && ended(one("mantle.order.OrderHeader", {orderId}))) return {}
        ec.service
            .async()
            .name(SERVICE + "release#CancelledOrderPayments")
            .parameters({orderId, whole, because})
            .call()
        return {}
    }
    const paymentIds = ec.artifactExecution.runAsSystem(() =>
        settlement()
            .unneeded(orderId, whole)
            .filter(paymentId => releaseOne({orderId, whole, paymentId, because}))
    )
    return {paymentIds}
}
// After an order or a part of it ended, once that is committed. whole: the order's cancel, which leaves it completed when some of it
// had shipped. change: what ended it, in words.
function releaseLater(orderId, change, {whole = false, orderPartSeqId = null} = {}) {
    const held = rows(PAYMENT, {orderId}).some(
        p => heldStatuses.includes(p.statusId) && p.isGroupPayment !== "Y" && (p.paymentGatewayConfigId || p.paymentMethodId)
    )
    if (!held) return
    const because = change + settlement().byUser()
    ec.service
        .special()
        .name(SERVICE + "release#CancelledOrderPayments")
        .parameters({orderId, orderPartSeqId, whole, because, later: true})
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
// The daily job's: the authorizations still held of orders and parts that ended. {orderIds: those with one released}
function releaseWaiting({limit, until}) {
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
    for (let i = 0; i < held.length; i += 500) {
        const ids = held.slice(i, i + 500)
        const endedIds = unique(
            [...rowsIn("mantle.order.OrderHeader", "orderId", ids), ...rowsIn("mantle.order.OrderPart", "orderId", ids)]
                .filter(ended)
                .map(row => row.orderId)
        )
        for (const orderId of endedIds) {
            if (released.length >= limit || Date.now() > until) return released
            try {
                if (release({orderId, because: "Released by the daily job after a cancel"}).paymentIds.length) released.push(orderId)
            } catch (error) {
                ec.message.clearErrors()
                ec.logger.error("The payments of cancelled order " + orderId + " are not released: " + error.message)
            }
        }
    }
    return released
}
// What cancelling the whole order now releases: [{amount, amountUomId}]
const wouldRelease = payments =>
    payments
        .filter(p => p.isGroupPayment !== "Y" && !p.refundForPaymentId && heldStatuses.includes(p.statusId))
        .filter(p => !gateways().unanswered(p) && approvalOf(p))
        .map(({amount, amountUomId}) => ({amount, amountUomId}))
;({release, releaseLater, releaseWaiting, authorized, wouldRelease, because: () => ec.context.sharedMap[BECAUSE] || null})
