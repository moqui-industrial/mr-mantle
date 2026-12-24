// The look-up before a release of what an ended order left (OrderReleases.js): right after the cancel and by the daily job, what each
// answer of the gateway leads to, how often one that cannot tell is asked, and where the daily job starts. Standalone:
// OrderSettlementFixtures.
// Run: ./moq test mr-mantle --spec OrderReleasesDaily
const ledger = ec.resource.script("component://mr-mantle/test/account/GatewayLedgerFixtures.js")
const lib = ec.resource.script("component://mr-mantle/test/order/SalesOrderEditFixtures.js")
const orders = ec.resource.script("component://mr-mantle/test/account/OrderSettlementFixtures.js")
const {O, find, run} = lib
const {P} = orders
const at = orders.settlement("ORD")
const {parted, card, alerts} = at
const CONFIG = "mantle.account.method.PaymentGatewayConfig"
const settlement = ec.resource.script("component://mr-mantle/service/mantle/account/OrderSettlement.js")

const settled = () => ec.factory.waitWorkerPoolEmpty(2000)
const count = (operation, paymentId) =>
    ledger
        .gateway()
        .load()
        .log.filter(text => text.startsWith(operation + " ") && text.split(" ")[2] === paymentId).length
// the payment here, at its gateway and how often a release was sent
const told = paymentId => [ledger.books(paymentId), ledger.atGateway(paymentId).join(), count("release", paymentId)].join("/")
const job = (parameters = {}) => call(P + "settle#WaitingOrderPayments", parameters)
const cancelOrder = orderId => run("john.doe", O + "cancel#Order", {orderId}).error
// An order cancelled whose release never ran
function cancelledBefore(orderId) {
    for (const entity of ["OrderHeader", "OrderPart"])
        find("mantle.order." + entity, {orderId}).updateAll({statusId: "OrderCancelled"})
    return orderId
}

spec({
    setupSpec: at.setup,
    setup() {
        ec.artifactExecution.disableAuthz()
    },
    cleanup: at.cleanup
})

feature("the gateway is asked before a release: only what it still holds is released, and what it says else is recorded", {
    when() {
        const before = work => {
            const orderId = parted()
            const paymentId = card(orderId, 42)
            work?.(orderId, paymentId)
            return {orderId, paymentId}
        }
        const say = ({orderId, paymentId}) => [told(paymentId), alerts(orderId)].join("|")
        const there = state => (_, paymentId) => ledger.decide(paymentId, "authorized", state)
        // right after the cancel, one captured by hand there
        const byHand = before(there("captured"))
        cancelOrder(byHand.orderId)
        settled()
        // the daily job, of orders cancelled before
        const cases = {held: before(), taken: before(there("captured")), ended: before(there("expired")), bare: before()}
        // one that releases and has no look-up
        call("create#" + CONFIG, {
            ...{paymentGatewayConfigId: "ORD_NO_LOOKUP", paymentGatewayTypeEnumId: "PgtTest", description: "No look-up"},
            releaseServiceName: "mantle.account.PaymentTestServices.ledger#PaymentRelease"
        })
        find("mantle.account.method.PaymentGatewayResponse", {paymentId: cases.bare.paymentId}).updateAll({
            paymentGatewayConfigId: "ORD_NO_LOOKUP"
        })
        for (const {orderId} of Object.values(cases)) cancelledBefore(orderId)
        const {releasedOrderIds} = job({minutes: 0})
        const daily = Object.fromEntries(Object.entries(cases).map(([name, row]) => [name, say(row)]))
        // one that cannot tell is asked again for some weeks, and one whose answer is lost is the lookups' to ask about
        const silent = before()
        const lost = before()
        ledger.answering({release: "lostNot"})
        run("john.doe", P + "release#SinglePayment", {paymentId: lost.paymentId})
        ledger.answering({details: "nothing"})
        for (const {orderId} of [silent, lost]) cancelledBefore(orderId)
        const asked = () => [silent, lost].map(({paymentId}) => count("details", paymentId)).join()
        const times = [asked()]
        for (const days of [0, 1, 40, 41]) {
            ledger.later(days * 1440, () => job())
            times.push(asked())
        }
        ledger.answering({})
        return {
            ...{byHand: say(byHand), daily, times: times.join(" ")},
            only: Array.from(releasedOrderIds).join() === cases.held.orderId,
            silent: say(silent)
        }
    },
    then({byHand, daily, only, times, silent}) {
        byHand == "Delivered 42/captured 42/0|paymentLeft"
        daily.held == "Promised 42/voided 42/1|" && only
        daily.taken == "Delivered 42/captured 42/0|paymentLeft"
        daily.ended == "Promised 42/expired 42/0|"
        daily.bare == "Authorized 42/authorized 42/0|paymentLeft"
        times == "0,0 1,0 2,0 2,0 2,0"
        silent == "Authorized 42/authorized 42/0|paymentLeft"
    }
})

feature("the daily job starts at another place each day", {
    when() {
        const ids = ["g", "a", "c", "b", "e", "d", "f"]
        return {turns: [0, 1, 6].map(days => settlement.inTurn(ids, days * 86400000).join(""))}
    },
    then({turns}) {
        turns == ["abcdefg", "bcdefga", "gabcdef"]
    }
})
