// The payments of a sales order whose lines were split into parts (move#SalesOrderLines), once its parts ship and are invoiced: what a
// payment has left over of its own part pays the other parts' invoices, whichever ships first (GroupPayment.js, OrderGroups.js spare).
// Standalone: SalesOrderEditFixtures.
// Run: ./moq test mr-mantle --spec SalesOrderSplitPayments
const lib = ec.resource.script("component://mr-mantle/test/order/SalesOrderEditFixtures.js")
const {S, O, one, rows, n, orderOf} = lib
const fx = lib.fixtures("SOP")
const {productA, productB, state, salesOrder, edit} = fx
const PAYMENT = "mantle.account.payment.Payment"
const cents = value => Math.round(value * 100)

const pay = (orderId, amount) =>
    call(O + "add#OrderPartPayment", {orderId, orderPartSeqId: "01", paymentMethodId: state.method, amount}).paymentId
const authorize = (orderId, paymentId) =>
    edit(
        "authorize#SalesOrderPayment",
        orderId,
        {paymentId, lastUpdated: one(PAYMENT, {paymentId}).lastUpdatedStamp},
        state.sales
    )
const split = (orderId, orderItemSeqIds) =>
    edit("move#SalesOrderLines", orderId, {orderItemSeqIds, postalContactMechId: state.address2})
const ship = (orderId, orderPartSeqId) =>
    call("mantle.shipment.ShipmentServices.ship#OrderPart", {orderId, orderPartSeqId}).shipmentId
// what became of the money of an order: its payments, its invoices and how often a gateway took money
function moneyOf(orderId) {
    // a promise that the others leave nothing to pay is of zero and is taken by nobody
    const payments = rows(PAYMENT, {orderId}).filter(row => n(row.amount) > 0)
    const billings = rows("mantle.order.OrderItemBilling", {orderId})
    const invoices = [...new Set(billings.map(row => row.invoiceId))].map(invoiceId =>
        one("mantle.account.invoice.Invoice", {invoiceId})
    )
    const captures = payments.map(
        ({paymentId}) =>
            rows("mantle.account.method.PaymentGatewayResponse", {paymentId, resultSuccess: "Y"}).filter(row =>
                ["PgoCapture", "PgoAuthAndCapture"].includes(row.paymentOperationEnumId)
            ).length
    )
    const sum = (list, field) => list.reduce((total, row) => total + cents(n(row[field])), 0)
    return {
        total: cents(n(orderOf(orderId).grandTotal)),
        paid: sum(payments, "amount"),
        statuses: payments.map(row => row.statusId.slice(4)).join(" "),
        invoiced: sum(invoices, "invoiceTotal"),
        unpaid: sum(invoices, "unpaidTotal"),
        invoices: invoices.map(row => row.statusId.slice(7)).join(" "),
        captures: captures.join(" ")
    }
}

spec({
    setupSpec() {
        fx.setup()
    },
    setup() {
        ec.artifactExecution.disableAuthz()
    },
    cleanup() {
        ec.message.clearErrors()
        login("john.doe")
        ec.artifactExecution.enableAuthz()
    }
})

feature("an authorized payment is captured once and pays the invoices of both parts, whichever ships first", {
    when() {
        const run = order => {
            const orderId = salesOrder([
                [productA, 4, 7],
                [productB, 2, 7]
            ])
            const paymentId = pay(orderId)
            const authorized = authorize(orderId, paymentId).outcome
            const {error, parts} = split(orderId, ["02"])
            call(O + "approve#Order", {orderId})
            ship(orderId, order[0])
            const first = moneyOf(orderId)
            ship(orderId, order[1])
            return {
                authorized,
                error,
                needs: Array.from(parts, row => n(row.unpaidAmount)).join(" "),
                first,
                both: moneyOf(orderId)
            }
        }
        return {runs: [run(["01", "02"]), run(["02", "01"])]}
    },
    then({runs}) {
        runs.every(row => row.authorized === "authorized" && !row.error)
        runs.every(row => row.needs === "0 0")
        runs.every(row => row.first.unpaid === 0 && row.first.captures === "1")
        runs[0].first.invoiced == 2800 && runs[1].first.invoiced == 1400
        runs.every(row => row.both.invoiced === 4200 && row.both.unpaid === 0)
        runs.every(row => row.both.captures === "1" && row.both.statuses === "Delivered" && row.both.paid === 4200)
    }
})

feature("a part's payment gives another part only what its own part does not need", {
    when() {
        // 30 of 42 is authorized: the first part needs 28 of it
        const orderId = salesOrder([
            [productA, 4, 7],
            [productB, 2, 7]
        ])
        const paymentId = pay(orderId, 30)
        authorize(orderId, paymentId)
        const {parts} = split(orderId, ["02"])
        call(O + "approve#Order", {orderId})
        const page = () => lib.run(state.sales, "mantle.order.OrderRecordServices.get#OrderRecord", {orderId})
        ship(orderId, "02")
        const second = moneyOf(orderId)
        const alerts = Array.from(page().alerts, row => row.key).join(" ")
        ship(orderId, "01")
        return {
            needs: Array.from(parts, row => n(row.unpaidAmount)).join(" "),
            second,
            both: moneyOf(orderId),
            alerts,
            paymentText: page().order.paymentText
        }
    },
    then({needs, second, both, alerts, paymentText}) {
        needs == "0 12"
        second.invoiced == 1400 && second.unpaid == 1200
        both.invoiced == 4200 && both.unpaid == 1200
        both.captures == "1"
        // the page says so while the order is open and once it is completed
        alerts.includes("paymentDifference")
        paymentText == "Unpaid"
    }
})

feature(
    "orders split at random, paid by one or two payments promised or authorized, are invoiced and paid in full, each payment taken once",
    {
        when() {
            let seed = 4711
            const random = limit => {
                seed = (seed * 1103515245 + 12345) % 2147483648
                return Math.floor(seed / 65536) % limit
            }
            const wrong = []
            const started = Date.now()
            let orders = 0
            while (orders < 12 && Date.now() - started < 7000) {
                orders++
                const lines = [productA, productB, productA, productB]
                    .slice(0, 2 + random(3))
                    .map(productId => [productId, 1 + random(2), [7, 5.13, 6.66][random(3)]])
                const orderId = salesOrder(lines)
                const total = n(orderOf(orderId).grandTotal)
                const amounts = random(2) ? [total] : [5, cents(total - 5) / 100]
                const kinds = amounts.map(amount => {
                    const paymentId = pay(orderId, amount)
                    return random(3) ? authorize(orderId, paymentId).outcome : "promised"
                })
                // lines of one product at one price are one line
                const ids = rows("mantle.order.OrderItem", {orderId}).map(row => row.orderItemSeqId)
                const moved = ids.slice(1).filter(() => random(2))
                const out = [split(orderId, moved.length ? moved : [ids[1]])]
                if (moved.length > 1)
                    out.push(
                        edit("move#SalesOrderLines", orderId, {orderItemSeqIds: [moved[0]], postalContactMechId: state.address})
                    )
                call(O + "approve#Order", {orderId})
                const parts = rows("mantle.order.OrderPart", {orderId}).map(row => row.orderPartSeqId)
                while (parts.length) ship(orderId, parts.splice(random(parts.length), 1)[0])
                const money = moneyOf(orderId)
                const right =
                    out.every(row => !row.error) &&
                    money.invoiced === cents(total) &&
                    money.unpaid === 0 &&
                    money.paid === cents(total) &&
                    money.captures.split(" ").every(count => count === "1")
                if (!right) wrong.push({orderId, lines, amounts, kinds, moved, errors: out.map(row => row.error), money})
            }
            return {orders, wrong}
        },
        then({orders, wrong}) {
            orders > 2
            wrong.length == 0
        }
    }
)
