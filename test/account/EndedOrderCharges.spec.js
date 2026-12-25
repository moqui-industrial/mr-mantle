// A person's charge of a payment of a cancelled or rejected order (OrderSettlement.js requireWanted, for authorize# and
// capture#SinglePayment): refused with nothing sent once nothing of the order, or of the part it is for, is to pay; not while an invoice
// is owed, and what the gateway took already is recorded.
// Run: ./moq test mr-mantle --spec EndedOrderCharges
const ledger = ec.resource.script("component://mr-mantle/test/account/GatewayLedgerFixtures.js")
const lib = ec.resource.script("component://mr-mantle/test/order/SalesOrderEditFixtures.js")
const orders = ec.resource.script("component://mr-mantle/test/account/OrderSettlementFixtures.js")
const {O, find, run} = lib
const at = orders.settlement("EOC")
const {fx, parted, card, ship, unpaid} = at
const {productA, salesOrder} = fx

const settled = () => ec.factory.waitWorkerPoolEmpty(2000)
const sent = () => ledger.gateway().load().log.length
const set = (orderId, statusId, orderPartSeqId) =>
    ["OrderHeader", "OrderPart"].slice(orderPartSeqId ? 1 : 0).forEach(entity =>
        find("mantle.order." + entity, {orderId, ...(orderPartSeqId ? {orderPartSeqId} : {})}).updateAll({statusId})
    )
// each door's refusal, what it sent and what the payment is after
function pressed(paymentId, doors = ["authorize", "capture"]) {
    const before = sent()
    const answers = doors.map(door => ledger[door](paymentId))
    return [...answers, sent() - before, ledger.books(paymentId), ledger.atGateway(paymentId).join()].join("|")
}

spec({
    setupSpec: at.setup,
    setup() {
        ec.artifactExecution.disableAuthz()
    },
    cleanup: at.cleanup
})

feature("a released or held card of an order that ended with nothing to pay is not charged, and nothing is sent", {
    when() {
        const [cancelled, rejected, held, live] = [1, 2, 3, 4].map(() => salesOrder([[productA, 6, 7]]))
        const released = card(cancelled, 42)
        run("john.doe", O + "cancel#Order", {orderId: cancelled})
        settled()
        const promised = card(rejected, 42)
        ledger.release(promised)
        set(rejected, "OrderRejected")
        const standing = card(held, 42)
        set(held, "OrderCancelled")
        const said = run("john.doe", ledger.P + "capture#SinglePayment", {paymentId: released}).error
        const open = card(live, 42)
        return {cancelled, released, said, cancel: pressed(released), reject: pressed(promised), held: pressed(standing, ["capture"]),
            live: pressed(open, ["capture"]).split("|").slice(-2).join("|")}
    },
    then(r) {
        r.said.includes("Order " + r.cancelled + " is cancelled and nothing of it is unpaid, so payment " + r.released + " is not charged")
        r.cancel == "ORDER_ENDED|ORDER_ENDED|0|Promised 42|voided 42"
        r.reject == "ORDER_ENDED|ORDER_ENDED|0|Promised 42|voided 42"
        r.held.startsWith("ORDER_ENDED|") && r.held.endsWith("|Authorized 42|authorized 42")
        r.live == "Delivered 42|captured 42"
    }
})

feature("a cancelled part's card is not charged, another part's is, nor is one refused that an owed invoice needs", {
    when() {
        const orderId = parted()
        const [first, second] = [card(orderId, 28, "01"), card(orderId, 14, "02")]
        ledger.release(second)
        set(orderId, "OrderCancelled", "02")
        const part = pressed(second)
        const other = ledger.capture(first) + ledger.books(first)
        // shipped and invoiced with no payment, then all of it called off: the invoice is still owed
        const owing = parted()
        ship(owing, "01")
        settled()
        const owed = unpaid(owing)
        const late = card(owing, 28, "01")
        set(owing, "OrderCancelled")
        return {part, other, owed, late: ledger.capture(late) + ledger.books(late)}
    },
    then({part, other, owed, late}) {
        part == "ORDER_ENDED|ORDER_ENDED|0|Promised 14|voided 14"
        other == "Delivered 28"
        owed == "28" && late == "Delivered 28"
    }
})

feature("money the gateway took for it before is recorded by a capture", {
    when() {
        const orderId = salesOrder([[productA, 6, 7]])
        const paymentId = card(orderId, 42)
        ledger.decide(paymentId, "authorized", "captured", 42)
        set(orderId, "OrderCancelled")
        return {recorded: [ledger.capture(paymentId), ledger.books(paymentId), ledger.atGateway(paymentId).join()].join("|")}
    },
    then({recorded}) {
        recorded == "|Delivered 42|captured 42"
    }
})
