// What of an ended order's authorizations is still needed (OrderSettlement.js leftOver): what covers a need, and what of a part is still
// to bill; asked again when an invoice is cancelled. Standalone: OrderSettlementFixtures.
// Run: ./moq test mr-mantle --spec OrderReleasesNeeds
const ledger = ec.resource.script("component://mr-mantle/test/account/GatewayLedgerFixtures.js")
const lib = ec.resource.script("component://mr-mantle/test/order/SalesOrderEditFixtures.js")
const orders = ec.resource.script("component://mr-mantle/test/account/OrderSettlementFixtures.js")
const {O, one, run, orderOf} = lib
const {PAYMENT} = orders
const at = orders.settlement("ORN")
const {fx, parted, promised, card, ship, unpaid, alerts} = at
const {productA, productB, state, salesOrder, edit} = fx

const settled = () => ec.factory.waitWorkerPoolEmpty(2000)
const releases = paymentId =>
    ledger
        .gateway()
        .load()
        .log.filter(text => text.startsWith("release ") && text.split(" ")[2] === paymentId).length
// the payment here, at its gateway and how often a release was sent
const told = paymentId => [ledger.books(paymentId), ledger.atGateway(paymentId).join(), releases(paymentId)].join("/")
const cancelOrder = orderId => run("john.doe", O + "cancel#Order", {orderId}).error
// 28 and 14 in two parts, placed and not approved, so that a person may cancel a part
function split() {
    const orderId = salesOrder([
        [productA, 4, 7],
        [productB, 2, 7]
    ])
    edit("move#SalesOrderLines", orderId, {orderItemSeqIds: ["02"], postalContactMechId: state.address2})
    return orderId
}
const cancelPart = (orderId, orderPartSeqId) => {
    call(O + "cancel#OrderPart", {orderId, orderPartSeqId})
    settled()
}

spec({
    setupSpec: at.setup,
    setup() {
        ec.artifactExecution.disableAuthz()
    },
    cleanup: at.cleanup
})

feature("a declined card, a cancelled payment or a promised check covers nothing: the card that does is kept", {
    when() {
        const dead = {
            declined(orderId, seqId) {
                ledger.answering({authorize: "decline"})
                card(orderId, 42, seqId)
                ledger.answering({})
            },
            cancelled(orderId, seqId) {
                const paymentId = promised(orderId, 42, seqId)
                const {lastUpdatedStamp} = one(PAYMENT, {paymentId})
                call("update#" + PAYMENT, {paymentId, statusId: "PmntCancelled", lastUpdatedStamp})
            },
            promised: (orderId, seqId) => promised(orderId, 42, seqId)
        }
        const kept = {}
        for (const [name, add] of Object.entries(dead)) {
            // the first part shipped and unpaid, then the order cancelled
            const whole = parted()
            ship(whole, "01")
            add(whole, "01")
            const good = card(whole, 28)
            cancelOrder(whole)
            // the second part cancelled, whose card is the only one for the first too
            const part = split()
            add(part, "02")
            const both = card(part, 42, "02")
            call(O + "cancel#OrderPart", {orderId: part, orderPartSeqId: "02"})
            settled()
            kept[name] = [orderOf(whole).statusId.slice(5), unpaid(whole), told(good), told(both)].join("|")
        }
        // the first part's own check, only promised
        const own = split()
        promised(own, 28, "01")
        const spare = card(own, 14, "02")
        call(O + "cancel#OrderPart", {orderId: own, orderPartSeqId: "02"})
        settled()
        return {kept, own: told(spare)}
    },
    then({kept, own}) {
        kept.declined == "Completed|28|Authorized 28/authorized 28/0|Authorized 42/authorized 42/0"
        kept.cancelled == kept.declined
        kept.promised == kept.declined
        own == "Authorized 14/authorized 14/0"
    }
})

feature("an authorization covers no more than was approved, and nothing once another amount was taken of it", {
    when() {
        const orderId = split()
        const [first, second] = [card(orderId, 14, "01"), card(orderId, 14, "02")]
        ledger.update(first, {amount: 28})
        cancelPart(orderId, "02")
        // nor does one the gateway took another amount of cover anything: the other card for the first part's 28 is kept
        const partly = split()
        const [part, other] = [card(partly, 42, "02"), card(partly, 28, "02")]
        ledger.decide(part, "authorized", "captured", 10)
        call(ledger.P + "get#SinglePaymentGatewayDetails", {paymentId: part})
        ec.message.clearAll()
        cancelPart(partly, "02")
        return {approved: [told(first), told(second)], taken: [told(part), told(other)]}
    },
    then({approved, taken}) {
        approved == ["Authorized 28/authorized 14/0", "Authorized 14/authorized 14/0"]
        taken == ["Authorized 42/captured 10/0", "Authorized 28/authorized 28/0"]
    }
})

feature("the freight, tax or discount of a part that nothing was sent of is not to bill; that of a part that was sent is", {
    when() {
        const charge = (orderId, orderPartSeqId, itemTypeEnumId, unitAmount, more = {}) =>
            call("create#mantle.order.OrderItem", {
                ...{orderId, orderPartSeqId, itemTypeEnumId, unitAmount, quantity: 1, itemDescription: "Spec"},
                ...more
            })
        // the first part shipped and paid, then the rest cancelled by a service that leaves the second part its charges
        const story = prepare => {
            const orderId = parted()
            prepare(orderId)
            const cards = [card(orderId, 28, "01"), card(orderId, 20, "02")]
            ship(orderId, "01")
            cancelOrder(orderId)
            settled()
            return [orderOf(orderId).statusId.slice(5), told(cards[1]), alerts(orderId)].join("|")
        }
        const unsent = ["ItemShipping", "ItemSalesTax", "ItemDiscount"].map(type =>
            story(orderId => charge(orderId, "02", type, type === "ItemDiscount" ? -3 : 6))
        )
        // freight of the part that shipped, whose invoice did not take it
        const sent = parted()
        const cards = [card(sent, 28, "01"), card(sent, 20, "02")]
        ship(sent, "01")
        charge(sent, "01", "ItemShipping", 6)
        cancelOrder(sent)
        settled()
        return {unsent, sent: told(cards[1])}
    },
    then({unsent, sent}) {
        unsent.every(text => text === "Completed|Promised 20/voided 20/1|")
        sent == "Authorized 20/authorized 20/0"
    }
})

feature("cancelling the last unpaid invoice of an order that ended asks for the release, as paying it does", {
    when() {
        const orderId = parted()
        const paymentId = card(orderId, 42)
        // a draft of what never shipped
        const {invoiceId} = call("mantle.account.InvoiceServices.create#EntireOrderPartInvoice", {orderId, orderPartSeqId: "01"})
        cancelOrder(orderId)
        settled()
        const before = told(paymentId)
        call("mantle.account.InvoiceServices.cancel#Invoice", {invoiceId})
        settled()
        return {told: [before, told(paymentId)]}
    },
    then({told}) {
        told == ["Authorized 42/authorized 42/0", "Promised 42/voided 42/1"]
    }
})
