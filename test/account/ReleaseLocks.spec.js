// The one order of locks (service/mantle/order/OrderLocks.js) where a release or a capture finds that the gateway took the money before
// (OrderReleases.js, GatewaySends.js settleTaken, useStanding): the payment's organization is had before its row, so the money found is
// recorded while an operation of the organization wants the payment. PaymentLocks has the others.
// Run: ./moq test mr-mantle --spec ReleaseLocks
const lib = ec.resource.script("component://mr-mantle/test/account/GatewayLedgerFixtures.js")
const {P, find, answering, atGateway, authorize, books, capture, decide, meets, paymentOf} = lib
const fx = lib.fixtures("RELLOCK")

spec({
    setupSpec() {
        fx.setup()
        ec.artifactExecution.disableAuthz()
        call("mantle.ledger.LedgerServices.store#OrganizationSwitches",
            {organizationPartyId: fx.org, settings: {postingGuardEnabled: "Y"}, changeReason: "Spec"})
    },
    setup() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        answering()
    },
    cleanup() {
        login("john.doe")
    }
})

const sent = () => {
    const {paymentId} = fx.orderPayment()
    authorize(paymentId)
    return paymentId
}
// the payment's order cancelled, its release not run yet
function ended(paymentId) {
    const {orderId} = paymentOf(paymentId)
    for (const entity of ["OrderHeader", "OrderPart"]) find("mantle.order." + entity, {orderId}).updateAll({statusId: "OrderCancelled"})
    return [P + "release#CancelledOrderPayments", {orderId, because: "Spec"}]
}
const after = (paymentId, wanted) => [...meets(paymentId, wanted, fx.org), books(paymentId), atGateway(paymentId).join()]

feature("a cancelled order's payment that was captured at the gateway is recorded while the organization is busy and then wants it", {
    when() {
        const byHand = sent(), lost = sent(), held = sent()
        decide(byHand, "authorized", "captured", 20)
        // a capture whose answer never came
        answering({capture: "lostDone"})
        capture(lost)
        answering()
        return {byHand: after(byHand, ended(byHand)), lost: after(lost, ended(lost)), held: after(held, ended(held))}
    },
    then({byHand, lost, held}) {
        byHand.slice(0, 3) == ["", "", "Delivered 20"]
        lost.slice(0, 3) == ["", "", "Delivered 20"]
        held.slice(0, 3) == ["", "", "Promised 20"]
    }
})
feature("the amount a gateway took before, or an approval taken there, is recorded while the organization is busy and then wants it", {
    when() {
        const other = sent(), looked = sent(), again = sent()
        decide(other, "authorized", "captured", 12)
        fx.lookup(other)
        decide(looked, "authorized", "captured", 20)
        // promised again beside the approval, which was captured there
        find("mantle.account.payment.Payment", {paymentId: again}).updateAll({statusId: "PmntPromised"})
        decide(again, "authorized", "captured", 20)
        return {
            other: after(other, [P + "capture#SinglePayment", {paymentId: other, amount: 12}]),
            looked: after(looked, [P + "get#SinglePaymentGatewayDetails", {paymentId: looked}]),
            again: after(again, [P + "authorize#SinglePayment", {paymentId: again}])
        }
    },
    then({other, looked, again}) {
        other.slice(0, 3) == ["", "", "Delivered 12"]
        looked.slice(0, 3) == ["", "", "Delivered 20"]
        again.slice(0, 3) == ["", "", "Delivered 20"]
    }
})
