// The card authorizations a cancelled order or part leaves, released at the gateway after the cancel (OrderReleases.js): of the whole
// order, of a part when nothing else needs it, by a customer's own cancel, with a gateway that has not answered or refuses, and once
// when two ask at the same moment; and what a declined, cancelled or promised payment does not cover. OrderReleasesPaid.spec.js: an order
// that ends completed; OrderReleasesDaily.spec.js: the look-up before a release. Standalone: OrderSettlementFixtures.
// Run: ./moq test mr-mantle --spec OrderReleases
const ledger = ec.resource.script("component://mr-mantle/test/account/GatewayLedgerFixtures.js")
const lib = ec.resource.script("component://mr-mantle/test/order/SalesOrderEditFixtures.js")
const orders = ec.resource.script("component://mr-mantle/test/account/OrderSettlementFixtures.js")
const {S, O, one, rows, find, n, run, orderOf} = lib
const {PAYMENT, P} = orders
const at = orders.settlement("ORL")
const {fx, parted, promised, check, card, ship, unpaid, alerts} = at
const {org, productA, productB, state, salesOrder, edit} = fx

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
const history = paymentId =>
    rows("moqui.entity.EntityAuditLog", {
        ...{changedEntityName: PAYMENT, changedFieldName: "statusId", pkPrimaryValue: paymentId},
        oldValueText: "PmntAuthorized"
    })
        .map(row => row.changeReason)
        .join()

spec({
    setupSpec: at.setup,
    setup() {
        ec.artifactExecution.disableAuthz()
    },
    cleanup: at.cleanup
})

feature("a cancelled order's authorization is released once and said, a lower quantity's or a needed one is not", {
    when() {
        const whole = salesOrder([[productA, 6, 7]])
        const first = card(whole, 42)
        const read = () => run(state.sales, "mantle.order.OrderRecordServices.get#OrderRecord", {orderId: whole})
        const said = read().can.cancel.releaseText
        edit("store#SalesOrderLine", whole, {orderItemSeqId: "01", quantity: 5})
        settled()
        const lowered = releases(first)
        const error = edit("cancel#SalesOrder", whole, {reason: "Spec"}, state.sales).error
        settled()
        const after = [error, told(first), alerts(whole)].join("|")
        const shown = read().history.find(row => row.fieldName === "paymentRelease")?.reason

        // the second part's card: the first has its own money, or needs it
        const [spare, needed] = [split(), split()]
        check(spare, 28, "01")
        const [two, both] = [card(spare, 14, "02"), card(needed, 42, "02")]
        cancelPart(spare, "02")
        cancelPart(needed, "02")
        const parts = [told(two), alerts(spare), told(both), alerts(needed)].join("|")
        // the rest of an order whose first part shipped and was paid
        const rest = parted()
        const [paid, left] = [card(rest, 28, "01"), card(rest, 14, "02")]
        ship(rest, "01")
        cancelOrder(rest)
        settled()
        return {said, lowered, after, shown, whole, parts, rest: [orderOf(rest).statusId, told(paid), told(left)].join("|"), reason: history(first)}
    },
    then({said, lowered, after, shown, whole, parts, rest, reason}) {
        said == "The card's authorization of $42.00 is released." && lowered == 0
        after == "|Promised 42/voided 42/1|"
        reason.startsWith("Order " + whole + " was cancelled, by user ORL_SALES") && shown == reason
        parts == "Promised 14/voided 14/1||Authorized 42/authorized 42/0|paymentOfCancelledPart paymentDifference"
        rest == "OrderCompleted|Delivered 28/captured 28/0|Promised 14/voided 14/1"
    }
})

feature("a gateway that has not answered is asked first, one that refuses is asked again a few days, and the cancel is never held up", {
    when() {
        const [lost, refusing, throwing] = [parted(), parted(), parted()]
        ledger.answering({authorize: "lostDone"})
        const unknown = card(lost, 42)
        ledger.answering({})
        const refused = card(refusing, 42)
        const thrown = card(throwing, 42)
        const before = ledger.books(unknown)
        const errors = [cancelOrder(lost)]
        settled()
        ledger.answering({release: "error"})
        errors.push(cancelOrder(refusing))
        settled()
        const first = [told(refused), alerts(refusing)].join("|")
        for (let i = 0; i < 4; i++) call(P + "settle#WaitingOrderPayments", {})
        const tries = releases(refused)
        ledger.answering({release: "throwBefore"})
        errors.push(cancelOrder(throwing))
        settled()
        ledger.answering({})
        const kept = [errors.join(""), orderOf(throwing).statusId, ledger.books(thrown)].join("|")
        // the lookups ask what became of the send, once it is some minutes old; the daily job then releases it
        ledger.later(10, () => ledger.jobs(thrown))
        call(P + "settle#WaitingOrderPayments", {})
        return {before, lost: errors[0] + told(unknown), first, tries, kept, later: told(thrown)}
    },
    then({before, lost, first, tries, kept, later}) {
        before == "Promised 42" && lost == "Promised 42/voided 42/1"
        first == "Authorized 42/authorized 42/1|paymentLeft" && tries == 3
        kept == "|OrderCancelled|Authorized 42"
        later == "Promised 42/voided 42/2"
    }
})

feature("two at once send one release, and a customer's own cancel releases as any other", {
    when() {
        const twice = []
        for (let i = 0; i < 3; i++) {
            const orderId = parted()
            const paymentId = card(orderId, 42)
            parallel(
                2,
                (index, {orderId, paymentId}) => {
                    login("john.doe")
                    ec.artifactExecution.disableAuthz()
                    const [service, parameters] = index
                        ? ["mantle.account.PaymentServices.release#SinglePayment", {paymentId}]
                        : ["mantle.order.OrderServices.cancel#Order", {orderId}]
                    try {
                        ec.service.sync().name(service).parameters(parameters).requireNewTransaction(true).call()
                    } catch (error) {
                        // the second finds it released
                    } finally {
                        ec.message.clearErrors()
                    }
                },
                {orderId, paymentId},
                {transaction: false}
            )
            settled()
            twice.push([orderOf(orderId).statusId, ledger.atGateway(paymentId).join(), releases(paymentId)].join("|"))
        }
        const own = salesOrder([[productA, 6, 7]])
        const paymentId = card(own, 42)
        find("mantle.product.issuance.AssetReservation", {orderId: own}).deleteAll()
        call("create#mantle.request.support.ServicePolicy", {
            ...{organizationPartyId: org, fromDate: 0},
            customerImmediateCancel: "Y"
        })
        const {customerPartyId} = one("mantle.order.OrderPart", {orderId: own, orderPartSeqId: "01"})
        lib.user("ORL_BUYER", [], org)
        find("moqui.security.UserAccount", {userId: "ORL_BUYER"}).updateAll({partyId: customerPartyId})
        const asked = run("orl_buyer", "mantle.order.OrderChangeServices.save#OrderChange", {
            ...{orderId: own, orderChangeKindEnumId: "OckCancel", customerConsentRef: "Account page"},
            lines: [{orderItemSeqId: "01", quantity: 6}]
        })
        settled()
        return {twice: [...new Set(twice)].join(", "), own: [asked.error, orderOf(own).statusId, told(paymentId)].join("|")}
    },
    then({twice, own}) {
        twice == "OrderCancelled|voided 42|1"
        own == "|OrderCancelled|Promised 42/voided 42/1"
    }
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
