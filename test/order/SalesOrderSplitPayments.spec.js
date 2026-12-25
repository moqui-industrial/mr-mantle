// The payments of a sales order whose lines were split into parts (move#SalesOrderLines), once its parts ship and are invoiced: what a
// payment has left over of its own part pays the other parts' invoices, whichever ships first, or once a part is cancelled or lowered or
// a payment is taken late (GroupPayment.js applyOffers, OrderSettlement.js). None is charged that no invoice needs.
// Standalone: SalesOrderEditFixtures.
// Run: ./moq test mr-mantle --spec SalesOrderSplitPayments
const lib = ec.resource.script("component://mr-mantle/test/order/SalesOrderEditFixtures.js")
const {S, O, one, rows, n, orderOf} = lib
const fx = lib.fixtures("SOY")
const {productA, productB, state, salesOrder, edit} = fx
const PAYMENT = "mantle.account.payment.Payment"
const BILL = "mantle.account.InvoiceServices.create#EntireOrderPartInvoice"
const cents = value => Math.round(value * 100)

const pay = (orderId, amount, orderPartSeqId = "01") =>
    call(O + "add#OrderPartPayment", {orderId, orderPartSeqId, paymentMethodId: state.method, amount}).paymentId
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
const cancel = (orderId, orderPartSeqId) => lib.run("john.doe", O + "cancel#OrderPart", {orderId, orderPartSeqId}).error
const page = orderId => lib.run(state.sales, "mantle.order.OrderRecordServices.get#OrderRecord", {orderId})
// 28 of the first part and 14 of the second, the payments of each: [amount, part, authorized]
function split42(...payments) {
    const orderId = salesOrder([
        [productA, 4, 7],
        [productB, 2, 7]
    ])
    split(orderId, ["02"])
    const ids = payments.map(([amount, part = "01", authorized = true]) => {
        const paymentId = pay(orderId, amount, part)
        if (authorized) authorize(orderId, paymentId)
        return paymentId
    })
    call(O + "approve#Order", {orderId})
    return {orderId, ids}
}
// what became of the money of an order: its payments, its invoices and how often a gateway took money
function moneyOf(orderId) {
    // a promise that the others leave nothing to pay is of zero and is taken by nobody
    const payments = rows(PAYMENT, {orderId})
        .filter(row => n(row.amount) > 0)
        .sort((a, b) => a.paymentId.localeCompare(b.paymentId))
    const billings = rows("mantle.order.OrderItemBilling", {orderId})
    const invoices = [...new Set(billings.map(row => row.invoiceId))].map(invoiceId =>
        one("mantle.account.invoice.Invoice", {invoiceId})
    )
    const charges = payments.flatMap(({paymentId, amount}) =>
        rows("mantle.account.method.PaymentGatewayResponse", {paymentId, resultSuccess: "Y"})
            .filter(row => ["PgoCapture", "PgoAuthAndCapture"].includes(row.paymentOperationEnumId))
            .map(row => ({paymentId, amount: cents(n(amount)), at: Number(row.paymentGatewayResponseId)}))
    )
    const captures = payments.map(({paymentId}) => charges.filter(row => row.paymentId === paymentId).length)
    const sum = (list, field) => list.reduce((total, row) => total + cents(n(row[field])), 0)
    return {
        total: cents(n(orderOf(orderId).grandTotal)),
        paid: sum(payments, "amount"),
        statuses: payments.map(row => row.statusId.slice(4)).join(" "),
        invoiced: sum(invoices, "invoiceTotal"),
        unpaid: sum(invoices, "unpaidTotal"),
        invoices: invoices.map(row => row.statusId.slice(7)).join(" "),
        captures: captures.join(" "),
        unapplied: sum(
            payments.filter(row => row.statusId === "PmntDelivered" && !row.refundForPaymentId),
            "unappliedTotal"
        ),
        // what the last payment charged is of, and when
        last: charges.reduce((last, row) => (row.at > last.at ? row : last), {amount: 0, at: 0}),
        // without what was refunded
        taken: payments
            .filter(row => row.statusId === "PmntDelivered")
            .reduce((total, row) => total + (row.refundForPaymentId ? -1 : 1) * cents(n(row.amount)), 0)
    }
}

// work as it was done last month, and with that month closed since
function past(work) {
    ec.user.setEffectiveTime(Date.now() - 35 * 86400000)
    try {
        return work()
    } finally {
        ec.user.setEffectiveTime(null)
    }
}
function closed(lockScope, work) {
    const {accountingLockId} = call("create#mantle.ledger.config.AccountingLock", {
        ...{organizationPartyId: fx.org, lockScope, isHard: "Y", changeReason: "Month closed"},
        lockThroughDate: new Date(Date.now() - 20 * 86400000).toISOString().slice(0, 10)
    })
    try {
        return work()
    } finally {
        lib.find("mantle.ledger.config.AccountingLock", {accountingLockId}).deleteAll()
    }
}
// two parts shipped at once
function shipBoth(orderId, parts) {
    const errors = parallel(
        2,
        (index, {orderId, parts}) => {
            login("john.doe")
            ec.artifactExecution.disableAuthz()
            try {
                ec.service
                    .sync()
                    .name("mantle.shipment.ShipmentServices.ship#OrderPart")
                    .parameters({orderId, orderPartSeqId: parts[index]})
                    .requireNewTransaction(true)
                    .call()
                return ec.message.getErrorsString() || ""
            } catch (error) {
                return String(error.message || error)
            } finally {
                ec.message.clearErrors()
            }
        },
        {orderId, parts},
        {transaction: false}
    )
    ec.factory.waitWorkerPoolEmpty(50)
    return Array.from(errors).join("")
}
// a supplier's order of parts not billed yet, with a payment promised at a gateway
function supplierOrder(count) {
    const vendorPartyId = "SOY_SUPPLIER"
    call("create#mantle.party.Party", {partyId: vendorPartyId, partyTypeEnumId: "PtyOrganization"})
    call("create#mantle.party.Organization", {partyId: vendorPartyId, organizationName: "Split payments supplier"})
    call("create#mantle.party.PartyRole", {partyId: vendorPartyId, roleTypeId: "Supplier"})
    const parties = {vendorPartyId, customerPartyId: fx.org, facilityId: fx.org.replace("_ORG", "_FAC")}
    const {orderId} = call(O + "create#Order", {...parties, currencyUomId: "USD"})
    const parts = ["01"]
    while (parts.length < count) parts.push(call(O + "create#OrderPart", {...parties, orderId}).orderPartSeqId)
    for (const orderPartSeqId of parts)
        call(O + "add#OrderProductQuantity", {
            ...{orderId, orderPartSeqId, productId: productA, quantity: 1, unitAmount: 5},
            itemTypeEnumId: "ItemInventory"
        })
    call(O + "place#Order", {orderId})
    call(O + "approve#Order", {orderId})
    const payment = {orderId, orderPartSeqId: "01", paymentInstrumentEnumId: "PiCompanyCheck", amount: 5 * count}
    const {paymentId} = call(O + "add#OrderPartPayment", payment)
    lib.find(PAYMENT, {paymentId}).updateAll({paymentGatewayConfigId: "TEST_APPROVE"})
    return {paymentId, bill: () => parts.length && call(BILL, {orderId, orderPartSeqId: parts.pop()})}
}

spec({
    setupSpec() {
        past(() => fx.setup())
        ec.artifactExecution.disableAuthz()
        call("mantle.ledger.LedgerServices.get#OrganizationFiscalTimePeriods", {
            organizationPartyId: fx.org,
            filterDate: ec.user.nowTimestamp
        })
        // a change its writer may decide, so that one is applied at once
        call("create#mantle.request.support.ServicePolicy", {
            organizationPartyId: fx.org,
            orderChangeSelfApproval: "Y",
            fromDate: 0
        })
        ec.artifactExecution.enableAuthz()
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

feature("nothing is charged that no invoice needs: not another part's payment, a second one of the part, nor one for a draft", {
    when() {
        // the second part's own payment pays its invoice, and the first part's waits until it ships
        const own = split42([28], [14, "02"])
        ship(own.orderId, "02")
        const other = moneyOf(own.orderId).captures
        // all of one part: 42 authorized and 28 promised
        const orderId = salesOrder([
            [productA, 4, 7],
            [productB, 2, 7]
        ])
        authorize(orderId, pay(orderId, 42))
        pay(orderId, 28)
        call(O + "approve#Order", {orderId})
        ship(orderId, "01")
        const second = moneyOf(orderId)
        // a draft of a part charges nothing until it is issued
        const drafted = split42([42])
        const {invoiceId} = call("mantle.account.InvoiceServices.create#EntireOrderPartInvoice", {
            orderId: drafted.orderId,
            orderPartSeqId: "02",
            statusId: "InvoiceInProcess"
        })
        const draft = moneyOf(drafted.orderId).captures
        const {lastUpdatedStamp} = one("mantle.account.invoice.Invoice", {invoiceId})
        call("update#mantle.account.invoice.Invoice", {invoiceId, statusId: "InvoiceFinalized", lastUpdatedStamp})
        return {other, second, draft, issued: moneyOf(drafted.orderId)}
    },
    then({other, second, draft, issued}) {
        other == "0 1"
        second.captures == "1 0" && second.unpaid == 0
        draft == "0"
        issued.captures == "1" && issued.unpaid == 0
    }
})

feature("money left over pays the order's unpaid invoice once a part is cancelled or lowered, or a payment is taken late", {
    when() {
        const told = ({orderId}) => {
            const {order, alerts} = page(orderId)
            return Object.assign(moneyOf(orderId), {
                text: order.paymentText,
                alerts: Array.from(alerts, row => row.key).join(" ")
            })
        }
        // 30 of 42: the second part ships first and leaves 12 unpaid
        const cancelled = split42([30])
        ship(cancelled.orderId, "02")
        const before = told(cancelled)
        const error = cancel(cancelled.orderId, "01")
        // 42 on the first part once the second shipped with nothing paid
        const late = split42()
        ship(late.orderId, "02")
        const [latePayment] = [pay(late.orderId, 42)]
        authorize(late.orderId, latePayment)
        call("mantle.account.PaymentServices.capture#SinglePayment", {paymentId: latePayment, amount: 42})
        const taken = moneyOf(late.orderId)
        // an authorization alone is charged by no cancel
        const authorized = split42([28])
        ship(authorized.orderId, "02")
        cancel(authorized.orderId, "01")
        return {before, error, cancelled: told(cancelled), taken, authorized: told(authorized)}
    },
    then({before, error, cancelled, taken, authorized}) {
        error == ""
        before.unpaid == 1200 && before.text != "Paid"
        cancelled.unpaid == 0 && cancelled.unapplied == 1600 && cancelled.text == "Paid"
        cancelled.alerts.includes("paymentUnapplied")
        taken.unpaid == 0 && taken.unapplied == 2800
        authorized.captures == "0" && authorized.unpaid == 1400 && authorized.text != "Paid"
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

// The part's goods back, all of them, for a refund or a credit
function returned(orderId, orderPartSeqId, returnResponseEnumId) {
    const R = "mantle.order.ReturnServices.",
        SHIP = "mantle.shipment.ShipmentServices."
    const {returnId} = call(R + "create#ReturnFromOrder", {orderId, orderPartSeqId})
    for (const {orderItemSeqId, quantity} of rows("mantle.order.OrderItem", {orderId, orderPartSeqId}).filter(
        row => row.productId
    ))
        call(R + "add#OrderItemToReturn", {
            ...{returnId, orderId, orderItemSeqId, returnQuantity: quantity},
            ...{returnReasonEnumId: "RrsnDefective", returnResponseEnumId}
        })
    call(R + "request#Return", {returnId})
    call(R + "approve#Return", {returnId})
    const [{shipmentId}] = rows("mantle.shipment.ShipmentItemSource", {returnId})
    for (const {productId, quantity} of rows("mantle.shipment.ShipmentItem", {shipmentId}))
        call(SHIP + "receive#ShipmentProduct", {shipmentId, productId, statusId: "AstAvailable", quantityAccepted: quantity})
    call(SHIP + "deliver#Shipment", {shipmentId})
}

// Orders of two to four lines in up to three parts, paid in full, in part or too much by payments promised or authorized of one part or
// two; then in any order parts shipped, two at once too, cancelled and lowered, a payment added late, money refunded, goods returned.
// Half of them begin in a month that is closed for the rest. Beside them the bills of a supplier's order are drafted.
feature(
    "at random: no money taken of an order is left beside an unpaid invoice of it, and none is charged that nothing billed needs",
    {
        when() {
            let seed = 4711
            const random = limit => {
                seed = (seed * 1103515245 + 12345) % 2147483648
                return Math.floor(seed / 65536) % limit
            }
            const wrong = []
            const supplier = supplierOrder(4)
            const started = Date.now()
            let orders = 0
            while (orders < 3 || (orders < 10 && Date.now() - started < 4500)) {
                orders++
                const lines = [productA, productB, productA, productB]
                    .slice(0, 2 + random(3))
                    .map((productId, index) => [productId, 1 + random(3), [7, 5.13, 6.66, 3.33][(random(2) + index) % 4]])
                // begun last month, which is closed for what follows
                const old = orders % 2 === 0
                const log = [old ? "last month" : "today"]
                const then = work => (old ? past(work) : work())
                const orderId = then(() => salesOrder(lines))
                const note = (what, error = "") => log.push(what + (error ? " " + error : ""))
                const pays = (amount, part) => {
                    const paymentId = pay(orderId, amount, part)
                    note([part, amount, random(4) ? authorize(orderId, paymentId).outcome : "promised"].join(" "))
                }
                const total = cents(n(orderOf(orderId).grandTotal))
                const plan = [[total], [500, total - 500], [Math.floor(total / 2)], [total + 300]][random(4)]
                for (const amount of plan) pays(amount / 100, "01")
                const ids = rows("mantle.order.OrderItem", {orderId})
                    .map(row => row.orderItemSeqId)
                    .sort()
                note("split", split(orderId, [ids[1]]).error)
                if (ids.length > 2)
                    note(
                        "split",
                        edit("move#SalesOrderLines", orderId, {orderItemSeqIds: [ids[2]], postalContactMechId: state.address})
                            .error
                    )
                if (!random(3)) pays(5, "02")
                then(() => call(O + "approve#Order", {orderId}))
                const parts = rows("mantle.order.OrderPart", {orderId}).map(row => row.orderPartSeqId)
                const shipped = []
                let before = moneyOf(orderId)
                const step = () => {
                    const part = parts.splice(random(parts.length), 1)[0]
                    const act = random(8)
                    if (act === 0 && parts.length) {
                        // a line of another part lowered by a proposed change, applied at once
                        const {orderItemSeqId, unitAmount} = rows("mantle.order.OrderItem", {
                            orderId,
                            orderPartSeqId: parts[0]
                        })[0]
                        const change = lib.run(state.sales, "mantle.order.OrderChangeServices.propose#OrderChange", {
                            orderId,
                            orderChangeKindEnumId: "OckPrice",
                            reason: "Lowered",
                            applyNow: true,
                            expectedOrderRevision: orderOf(orderId).orderRevision,
                            lines: [{orderItemSeqId, changeActionEnumId: "OclPrice", proposedUnitAmount: n(unitAmount) - 1}]
                        })
                        note(
                            "lowered " + parts[0],
                            change.error || (change.outcome === "applied" ? "" : change.outcome + change.reason)
                        )
                    }
                    if (act === 1 && shipped.length) note("cancelled " + part, cancel(orderId, part))
                    else if (act > 5 && parts.length) {
                        const both = [part, parts.pop()]
                        note("shipped at once " + both.join(" "), shipBoth(orderId, both))
                        shipped.push(...both)
                    } else {
                        ship(orderId, part)
                        shipped.push(part)
                        note("shipped " + part)
                    }
                    if (act === 4) supplier.bill()
                    if (act === 2) {
                        const live = rows("mantle.order.OrderPart", {orderId}).find(row => row.statusId === "OrderApproved")
                        if (live) pays(4, live.orderPartSeqId)
                    }
                    if (act === 3) {
                        const payment = rows(PAYMENT, {orderId}).find(
                            row => row.statusId === "PmntDelivered" && !row.refundForPaymentId && n(row.unappliedTotal) >= 1
                        )
                        const refund = {paymentId: payment?.paymentId, amount: 1}
                        if (payment)
                            note(
                                "refund",
                                lib.run("john.doe", "mantle.account.PaymentServices.refund#SinglePayment", refund).error
                            )
                    }
                    const after = moneyOf(orderId)
                    // the last payment charged was needed: without it less is taken than is billed
                    if (after.last.at > before.last.at && after.taken - after.last.amount >= after.invoiced)
                        wrong.push(["charged for nothing", orderId, log, after])
                    before = after
                }
                then(step)
                const rest = () => {
                    while (parts.length) step()
                }
                if (old) closed(random(2) ? "all" : "sales", rest)
                else rest()
                if (!random(4) && shipped.length) {
                    returned(orderId, shipped[0], ["RrspRefund", "RrspCredit"][random(2)])
                    note("returned " + shipped[0])
                }
                const money = moneyOf(orderId)
                const text = page(orderId).order.paymentText
                if (money.unpaid > 0 && money.unapplied > 0)
                    wrong.push(["left over beside an unpaid invoice", orderId, log, money])
                if (money.unpaid > 0 && text === "Paid") wrong.push(["Paid", orderId, log, money])
                if (money.invoiced !== money.total) wrong.push(["billed", orderId, log, money])
                if (money.captures.split(" ").some(count => Number(count) > 1)) wrong.push(["charged twice", orderId, log, money])
                if (/[A-Z]{4,}_|rror/.test(log.join())) wrong.push(["refused", orderId, log])
            }
            if (one(PAYMENT, {paymentId: supplier.paymentId}).statusId !== "PmntPromised") wrong.push(["sent to the supplier"])
            if (wrong.length) ec.logger.warn("SPLIT " + wrong.map(row => JSON.stringify(row)).join("\nSPLIT "))
            return {orders, wrong}
        },
        then({orders, wrong}) {
            orders > 2
            wrong.length == 0
        }
    }
)
