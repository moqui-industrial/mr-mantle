// The authorizations of an order, or a part, that ends completed (OrderSettlement.js leftOver, OrderReleases.js): released once it is
// paid another way, and none of one whose capture is still to come; and what the cancel says of them. Standalone:
// OrderSettlementFixtures.
// Run: ./moq test mr-mantle --spec OrderReleasesPaid
const ledger = ec.resource.script("component://mr-mantle/test/account/GatewayLedgerFixtures.js")
const lib = ec.resource.script("component://mr-mantle/test/order/SalesOrderEditFixtures.js")
const orders = ec.resource.script("component://mr-mantle/test/account/OrderSettlementFixtures.js")
const {O, one, rows, find, run, orderOf} = lib
const {PAYMENT, P} = orders
const at = orders.settlement("ORP")
const {fx, parted, promised, arrives, check, card, ship, unpaid, alerts} = at
const {productA, productB, state, salesOrder, edit} = fx
const SHIPMENTS = "mantle.shipment.ShipmentServices."
const settlement = ec.resource.script("component://mr-mantle/service/mantle/account/OrderSettlement.js")

const settled = () => ec.factory.waitWorkerPoolEmpty(2000)
const releases = paymentId =>
    ledger
        .gateway()
        .load()
        .log.filter(text => text.startsWith("release ") && text.split(" ")[2] === paymentId).length
// the payment here, at its gateway and how often a release was sent
const told = paymentId => [ledger.books(paymentId), ledger.atGateway(paymentId).join(), releases(paymentId)].join("/")
const job = (parameters = {}) => call(P + "settle#WaitingOrderPayments", parameters)
const cancelOrder = orderId => run("john.doe", O + "cancel#Order", {orderId}).error
const lines = [
    [productA, 4, 7],
    [productB, 2, 7]
]
// 28 and 14 on one part, approved, with a card for each
function onePart(options) {
    const orderId = salesOrder(lines, options)
    call(O + "approve#Order", {orderId})
    return {orderId, cards: [card(orderId, 28), card(orderId, 14)]}
}
// The first line of the first part packed, shipped and billed, as a warehouse sends what it has
function shipFirst(orderId) {
    const {shipmentId, shipmentPackageSeqId} = call(SHIPMENTS + "create#OrderPartShipment", {
        ...{orderId, orderPartSeqId: "01"},
        createPackage: true
    })
    call(SHIPMENTS + "pack#ShipmentProduct", {shipmentId, shipmentPackageSeqId, productId: productA, quantity: 4})
    call(SHIPMENTS + "pack#Shipment", {shipmentId})
    call(SHIPMENTS + "ship#Shipment", {shipmentId})
}
spec({
    setupSpec: at.setup,
    setup() {
        ec.artifactExecution.disableAuthz()
    },
    cleanup: at.cleanup
})

feature(
    "what is left of an order that ends completed is released once what shipped is billed and paid, by whatever way it was cancelled",
    {
        when() {
            const doors = {
                page: orderId => edit("cancel#SalesOrderRemainder", orderId, {}, state.sales).error,
                cancel: cancelOrder,
                reject: orderId => run("john.doe", O + "reject#Order", {orderId}).error
            }
            const paid = {}
            for (const [name, close] of Object.entries(doors)) {
                const {orderId, cards} = onePart()
                shipFirst(orderId)
                const error = close(orderId)
                settled()
                paid[name] = [
                    error,
                    orderOf(orderId).statusId.slice(5),
                    unpaid(orderId),
                    ...cards.map(told),
                    alerts(orderId)
                ].join("|")
            }
            // the capture failed: the first card is still needed and the second is left, until a check has paid the invoice
            const {orderId, cards} = onePart()
            ledger.answering({capture: "error"})
            shipFirst(orderId)
            ledger.answering({})
            cancelOrder(orderId)
            settled()
            job()
            const now = () => [unpaid(orderId), ...cards.map(told), alerts(orderId)].join("|")
            const before = now()
            const cheque = promised(orderId, 28)
            job()
            const promise = now()
            arrives(cheque)
            settled()
            const after = now()
            const {changeReason: reason} =
                one("moqui.entity.EntityAuditLog", {
                    ...{changedEntityName: PAYMENT, changedFieldName: "statusId", pkPrimaryValue: cards[1]},
                    oldValueText: "PmntAuthorized"
                }) || {}
            // an invoice counts as paid by what was taken alone, whatever is applied to it
            const up = [settlement.paidUp(orderId)]
            find(PAYMENT, {paymentId: cheque}).updateAll({statusId: "PmntPromised"})
            up.push(settlement.paidUp(orderId))
            return {paid, before, promise, after, reason, up: up.join(" ")}
        },
        then({paid, before, promise, after, reason, up}) {
            paid.page == "|Completed|0|Delivered 28/captured 28/0|Promised 14/voided 14/1|"
            paid.cancel == paid.page && paid.reject == paid.page
            before == "28|Authorized 28/authorized 28/0|Authorized 14/authorized 14/0|paymentLeft"
            promise == before
            after == "0|Promised 28/voided 28/1|Promised 14/voided 14/1|"
            reason.startsWith("Invoice ") && reason.endsWith(" was paid")
            up == "true false"
        }
    }
)

feature(
    "nothing is released or told of a completed order whose capture is still to come, nor while anything shipped is not billed",
    {
        when() {
            const now = (orderId, ...paymentIds) =>
                [orderOf(orderId).statusId.slice(5), unpaid(orderId), ...paymentIds.map(told), alerts(orderId)].join("|")
            // shipped whole, its capture in error
            const failing = parted()
            const whole = card(failing, 42)
            ledger.answering({capture: "error"})
            for (const seqId of ["01", "02"]) ship(failing, seqId)
            ledger.answering({})
            settled()
            // packed and not billed yet: a first shipment, and one more than was ordered after a shipment that is paid
            const packs = [onePart(), onePart()]
            const {assetId} = rows("mantle.product.asset.Asset", {productId: productA, ownerPartyId: fx.org})[0]
            shipFirst(packs[1].orderId)
            for (const [index, {orderId}] of packs.entries()) {
                call("create#mantle.product.issuance.AssetIssuance", {
                    ...{orderId, orderItemSeqId: "01", assetId, productId: productA, quantity: index ? 1 : 4}
                })
                cancelOrder(orderId)
            }
            settled()
            job()
            const waiting = [now(failing, whole), ...packs.map(({orderId, cards}) => now(orderId, ...cards))]
            // a check pays it
            check(failing, 42)
            settled()
            const checked = now(failing, whole)
            return {waiting, checked}
        },
        then({waiting, checked}) {
            waiting ==
                [
                    "Completed|28 14|Authorized 42/authorized 42/0|",
                    "Completed||Authorized 28/authorized 28/0|Authorized 14/authorized 14/0|paymentLeft",
                    "Completed|0|Delivered 28/captured 28/0|Authorized 14/authorized 14/0|paymentLeft"
                ]
            checked == "Completed|0 0|Promised 42/voided 42/1|"
        }
    }
)

feature(
    "the rest of a part cancelled or rejected releases what it leaves, when the part is paid and the other parts need nothing of it",
    {
        when() {
            const doors = {cancel: "cancel#OrderPart", reject: "reject#OrderPart"}
            const out = {}
            for (const [name, service] of Object.entries(doors))
                for (const covered of [true, false]) {
                    const {orderId, cards} = onePart({part2: [[productA, 1, 5]]})
                    if (covered) check(orderId, 5, "02")
                    shipFirst(orderId)
                    const {error} = run("john.doe", O + service, {orderId, orderPartSeqId: "01"})
                    if (error) call(O + service, {orderId, orderPartSeqId: "01"})
                    settled()
                    out[name + covered] = [orderOf(orderId).statusId.slice(5), unpaid(orderId), told(cards[1])].join("|")
                }
            return out
        },
        then(out) {
            out.canceltrue == "Approved|0|Promised 14/voided 14/1" && out.rejecttrue == out.canceltrue
            out.cancelfalse == "Approved|0|Authorized 14/authorized 14/0" && out.rejectfalse == out.cancelfalse
        }
    }
)

feature("the cancel says what becomes of the card", {
    when() {
        const said = (orderId, name) => {
            const {can} = run(state.sales, "mantle.order.OrderRecordServices.get#OrderRecord", {orderId})
            return can[name].releaseText
        }
        const {orderId, cards} = onePart()
        const texts = [said(orderId, "cancel"), said(orderId, "cancelRemainder")]
        find("mantle.account.method.PaymentGatewayResponse", {paymentId: cards[0]}).updateAll({paymentGatewayConfigId: fx.BARE})
        find("mantle.account.method.PaymentGatewayResponse", {paymentId: cards[1]}).updateAll({paymentGatewayConfigId: fx.BARE})
        return {texts, bare: said(orderId, "cancel")}
    },
    then({texts, bare}) {
        texts[0] == "The card's authorization of $28.00 is released. The card's authorization of $14.00 is released."
        texts[1].startsWith(
            "The card's authorization of $28.00 is released once what was shipped is billed and paid another way."
        )
        bare.startsWith(
            "The card's authorization of $28.00 stays: its gateway has no release here, so Accounting releases it there."
        )
    }
})
