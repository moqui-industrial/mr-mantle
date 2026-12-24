// Money paid on a sales order over that order's invoices (OrderSettlement.js, GroupPayment.js applyOffers), where it could reach too
// far: a supplier's order, a closed month, two changes at once, a payment made for one invoice or taken off one by hand, a disputed
// invoice, a cancelled part's card and a gateway in error. SalesOrderSplitPayments has the parts of an order and the random orders.
// Standalone: GatewayLedgerFixtures.
// Run: ./moq test mr-mantle --spec OrderSettlement
const ledger = ec.resource.script("component://mr-mantle/test/account/GatewayLedgerFixtures.js")
const lib = ec.resource.script("component://mr-mantle/test/order/SalesOrderEditFixtures.js")
const {S, O, one, rows, find, n, user, run, orderOf} = lib
const fx = ledger.fixtures("OSE")
const {org, productA, productB, state, salesOrder, edit} = fx
const {PAYMENT, P} = ledger
const APPLICATION = PAYMENT + "Application",
    INVOICE = "mantle.account.invoice.Invoice",
    I = "mantle.account.InvoiceServices."
const day = 86400000

// 28 of the first part and 14 of the second, approved
function parted(third) {
    const orderId = salesOrder(
        [
            [productA, 4, 7],
            [productB, 2, 7]
        ],
        third ? {part2: [[productA, 1, 5]]} : {}
    )
    edit("move#SalesOrderLines", orderId, {orderItemSeqIds: ["02"], postalContactMechId: state.address2})
    call(O + "approve#Order", {orderId})
    return orderId
}
const add = (orderId, amount, orderPartSeqId, values) =>
    call(O + "add#OrderPartPayment", {orderId, orderPartSeqId, amount, ...values}).paymentId
const promised = (orderId, amount, orderPartSeqId = "01") =>
    add(orderId, amount, orderPartSeqId, {paymentInstrumentEnumId: "PiCompanyCheck"})
const arrives = (paymentId, more = {}) => {
    const {lastUpdatedStamp} = one(PAYMENT, {paymentId})
    call("update#" + PAYMENT, {
        paymentId,
        statusId: "PmntDelivered",
        effectiveDate: ec.user.nowTimestamp,
        lastUpdatedStamp,
        ...more
    })
    return paymentId
}
const check = (orderId, amount, orderPartSeqId) => arrives(promised(orderId, amount, orderPartSeqId))
function card(orderId, amount, orderPartSeqId = "01") {
    const paymentId = add(orderId, amount, orderPartSeqId, {paymentMethodId: state.method})
    find(PAYMENT, {paymentId}).updateAll({paymentGatewayConfigId: fx.LEDGER})
    ledger.authorize(paymentId)
    return paymentId
}
const ship = (orderId, orderPartSeqId) =>
    run("john.doe", "mantle.shipment.ShipmentServices.ship#OrderPart", {orderId, orderPartSeqId}).error
const cancel = (orderId, orderPartSeqId) => run("john.doe", O + "cancel#OrderPart", {orderId, orderPartSeqId}).error
const invoicesOf = orderId =>
    [...new Set(rows("mantle.order.OrderItemBilling", {orderId}).map(row => row.invoiceId))]
        .sort()
        .map(invoiceId => one(INVOICE, {invoiceId}))
// what is unpaid of each invoice of the order, the oldest first
const unpaid = orderId =>
    invoicesOf(orderId)
        .map(row => n(row.unpaidTotal))
        .join(" ")
const free = paymentId => n(one(PAYMENT, {paymentId}).unappliedTotal)
const alerts = orderId =>
    Array.from(run(state.sales, "mantle.order.OrderRecordServices.get#OrderRecord", {orderId}).alerts, row => row.key).join(" ")
function past(days, work) {
    ec.user.setEffectiveTime(Date.now() - days * day)
    try {
        return work()
    } finally {
        ec.user.setEffectiveTime(null)
    }
}
// work while the organization's books are locked through a day so many days ago
function locked(lockScope, days, work) {
    const {accountingLockId} = call("create#mantle.ledger.config.AccountingLock", {
        ...{organizationPartyId: org, lockScope, isHard: "Y", changeReason: "Month closed"},
        lockThroughDate: new Date(Date.now() - days * day).toISOString().slice(0, 10)
    })
    try {
        return work()
    } finally {
        find("mantle.ledger.config.AccountingLock", {accountingLockId}).deleteAll()
    }
}

spec({
    setupSpec() {
        past(36, () => fx.setup())
        call("mantle.ledger.LedgerServices.get#OrganizationFiscalTimePeriods", {
            organizationPartyId: org,
            filterDate: ec.user.nowTimestamp
        })
        ec.artifactExecution.enableAuthz()
    },
    setup() {
        ec.artifactExecution.disableAuthz()
    },
    cleanup() {
        ec.user.setEffectiveTime(null)
        ledger.answering({})
        ec.message.clearErrors()
        login("john.doe")
        ec.artifactExecution.enableAuthz()
    }
})

feature("money of a closed month is applied today, and where the books take nothing the cancel goes on and the money stays", {
    when() {
        // 30 of 42 taken last month, and the second part shipped then: 12 is owed
        const start = () =>
            past(35, () => {
                const orderId = parted()
                const paymentId = check(orderId, 30, "01")
                ship(orderId, "02")
                return {orderId, paymentId}
            })
        const cancelled = (scope, days) => {
            const {orderId, paymentId} = start()
            const error = locked(scope, days, () => cancel(orderId, "01"))
            const [application] = rows(APPLICATION, {paymentId}).filter(row => n(row.amountApplied) === 12)
            const today = !!application && Date.now() - Number(application.appliedDate) < day
            return {orderId, told: [error, unpaid(orderId), free(paymentId), today].join("/")}
        }
        const closed = cancelled("sales", -1)
        return {
            ...{sales: cancelled("sales", 20), all: cancelled("all", 20), closed},
            status: orderOf(closed.orderId).statusId,
            alerts: alerts(closed.orderId)
        }
    },
    then({sales, all, closed, status, alerts}) {
        sales.told == "/0/16/true" && all.told == "/0/16/true"
        closed.told == "/12/28/false"
        status == "OrderCompleted" && alerts.includes("paymentUnapplied")
    }
})

feature("two changes of one order at once: none fails, what the gateway took is recorded and nothing is left over", {
    when() {
        const UPDATE = "update#" + PAYMENT
        const deliver = paymentId => [
            UPDATE,
            {
                ...{paymentId, statusId: "PmntDelivered", effectiveDate: Number(ec.user.nowTimestamp)},
                lastUpdatedStamp: Number(one(PAYMENT, {paymentId}).lastUpdatedStamp)
            }
        ]
        const shipped = paid => {
            const orderId = parted()
            ship(orderId, "02")
            if (paid) ship(orderId, "01")
            return orderId
        }
        const cases = {
            checks() {
                const orderId = shipped(true)
                return {orderId, acts: [promised(orderId, 30), promised(orderId, 12, "02")].map(deliver)}
            },
            captures() {
                const orderId = shipped(true)
                const cards = [promised(orderId, 30), promised(orderId, 12, "02")]
                for (const paymentId of cards) find(PAYMENT, {paymentId}).updateAll({paymentGatewayConfigId: "TEST_APPROVE"})
                return {orderId, acts: cards.map(paymentId => [P + "capture#SinglePayment", {paymentId}])}
            },
            cancel() {
                const orderId = shipped(false)
                return {
                    orderId,
                    acts: [[O + "cancel#OrderPart", {orderId, orderPartSeqId: "01"}], deliver(promised(orderId, 30))]
                }
            }
        }
        const told = []
        for (const [name, prepare] of Object.entries(cases))
            for (let i = 0; i < 4; i++) {
                const {orderId, acts} = prepare()
                const errors = parallel(
                    2,
                    (index, {acts}) => {
                        login("john.doe")
                        ec.artifactExecution.disableAuthz()
                        const [service, parameters] = acts[index]
                        try {
                            ec.service.sync().name(service).parameters(parameters).requireNewTransaction(true).call()
                            return ec.message.getErrorsString() || ""
                        } catch (error) {
                            return String(error.message || error)
                        } finally {
                            ec.message.clearErrors()
                        }
                    },
                    {acts: i % 2 ? acts.slice().reverse() : acts},
                    {transaction: false}
                )
                ec.factory.waitWorkerPoolEmpty(50)
                const statuses = rows(PAYMENT, {orderId})
                    .filter(row => n(row.amount) > 0)
                    .map(row => row.statusId.slice(4))
                told.push([name, Array.from(errors).join(""), unpaid(orderId), [...new Set(statuses)].join(" ")].join("/"))
            }
        return {told: [...new Set(told)].join(", ")}
    },
    then({told}) {
        told == "checks//0 0/Delivered, captures//0 0/Delivered, cancel//0/Delivered"
    }
})

feature(
    "a payment made for an invoice pays that one alone, and one a person took off an invoice stays off until a person applies it",
    {
        when() {
            // the first part's invoice is a draft, the second's issued
            const orderId = parted()
            ship(orderId, "02")
            const {invoiceId} = call(I + "create#EntireOrderPartInvoice", {
                orderId,
                orderPartSeqId: "01",
                statusId: "InvoiceInProcess"
            })
            const named = promised(orderId, 42)
            find(PAYMENT, {paymentId: named}).updateAll({forInvoiceId: invoiceId})
            arrives(named)
            const waiting = unpaid(orderId)
            const {lastUpdatedStamp} = one(INVOICE, {invoiceId})
            call("update#" + INVOICE, {invoiceId, statusId: "InvoiceFinalized", lastUpdatedStamp})
            // taken off by hand, and the next shipment's
            const other = parted()
            const taken = check(other, 28, "01")
            ship(other, "01")
            const [{paymentApplicationId, invoiceId: first}] = rows(APPLICATION, {paymentId: taken})
            run("john.doe", P + "unapply#PaymentApplication", {paymentApplicationId})
            ship(other, "02")
            const off = [unpaid(other), free(taken)].join("/")
            run("john.doe", P + "apply#InvoicePayment", {paymentId: taken, invoiceId: first, amount: 20})
            check(other, 1, "02")
            return {waiting, issued: unpaid(orderId), off, again: [unpaid(other), free(taken)].join("/")}
        },
        then({waiting, issued, off, again}) {
            waiting == "14 28" && issued == "0 0"
            off == "28 14/28"
            // applied again it is the order's to settle: what is left of it goes on
            again == "0 13/0"
        }
    }
)

feature("a shipment charges neither for a disputed invoice nor a cancelled part's card, and a gateway in error is asked once", {
    when() {
        const disputed = parted()
        ship(disputed, "01")
        const [{invoiceId, lastUpdatedStamp}] = invoicesOf(disputed)
        call("update#" + INVOICE, {invoiceId, disputedDate: ec.user.nowTimestamp, lastUpdatedStamp})
        const cards = [card(disputed, 14, "02"), card(disputed, 28, "02")]
        check(disputed, 5, "02")
        ship(disputed, "02")
        const first = [unpaid(disputed), cards.map(id => ledger.books(id)).join(" "), free(cards[0])].join("/")
        // no longer disputed, it takes the money there is
        call("update#" + INVOICE, {invoiceId, disputedDate: null, lastUpdatedStamp: one(INVOICE, {invoiceId}).lastUpdatedStamp})
        const resolved = unpaid(disputed)

        const three = parted(true)
        const parts = rows("mantle.order.OrderPart", {orderId: three}).map(row => row.orderPartSeqId + ":" + n(row.partTotal))
        const seqOf = total => parts.find(text => text.endsWith(":" + total)).slice(0, 2)
        const unused = card(three, 14, seqOf(14))
        ship(three, seqOf(28))
        cancel(three, seqOf(14))
        ship(three, seqOf(5))

        const failing = parted()
        const [one1, two] = [card(failing, 20), card(failing, 22)]
        ledger.changeState(at => (at.log = []))
        ledger.answering({capture: "error"})
        ship(failing, "01")
        const asked = ledger
            .gateway()
            .load()
            .log.filter(text => text.startsWith("capture")).length
        ledger.answering({})
        return {
            ...{first, resolved, asked},
            cancelledPart: [unpaid(three), ledger.books(unused), alerts(three)].join("/"),
            left: [ledger.books(one1), ledger.books(two)].join(" ")
        }
    },
    then({first, resolved, cancelledPart, asked, left}) {
        first == "28 0/Delivered 14 Authorized 28/5"
        resolved == "23 0"
        cancelledPart.startsWith("28 5/Authorized 14/") && cancelledPart.includes("paymentOfCancelledPart")
        asked == 1 && left == "Authorized 20 Authorized 22"
    }
})

feature("nothing of a supplier's order is sent or applied by it", {
    when() {
        const supplier = "OSE_SUPPLIER"
        call("create#mantle.party.Party", {partyId: supplier, partyTypeEnumId: "PtyOrganization"})
        call("create#mantle.party.Organization", {partyId: supplier, organizationName: "Settlement supplier"})
        call("create#mantle.party.PartyRole", {partyId: supplier, roleTypeId: "Supplier"})
        const parties = {vendorPartyId: supplier, customerPartyId: org, facilityId: "OSE_FAC"}
        const {orderId} = call(O + "create#Order", {...parties, currencyUomId: "USD"})
        call(O + "create#OrderPart", {...parties, orderId})
        for (const orderPartSeqId of ["01", "02"])
            call(O + "add#OrderProductQuantity", {
                ...{orderId, orderPartSeqId, productId: productA, quantity: 10, unitAmount: 5},
                itemTypeEnumId: "ItemInventory"
            })
        call(O + "place#Order", {orderId})
        call(O + "approve#Order", {orderId})
        const {invoiceId} = call(I + "create#EntireOrderPartInvoice", {orderId, orderPartSeqId: "01"})
        const approver = user("OSE_BILLS", ["PAYABLE_EDIT", "PAYABLE_VIEW", "INVOICE_APPROVE", "ACCOUNTING_VIEW"], org)
        const clerk = user("OSE_CLERK", ["PAYABLE_EDIT", "PAYABLE_VIEW", "PAYABLE_IMPORT"], org)
        const act = (username, action) =>
            run(username, I + "change#InvoiceState", {
                ...{invoiceId, action, operationKey: "ose-" + action},
                lastUpdatedStamp: one(INVOICE, {invoiceId}).lastUpdatedStamp
            }).error
        const errors = [act(clerk, "receive"), act(approver, "approve")].join("")
        // promised at a gateway
        const sent = add(orderId, 50, "01", {paymentInstrumentEnumId: "PiCompanyCheck"})
        find(PAYMENT, {paymentId: sent}).updateAll({paymentGatewayConfigId: fx.LEDGER, forInvoiceId: null})
        const drafted = run(clerk, I + "create#EntireOrderPartInvoice", {orderId, orderPartSeqId: "02"}).error
        const planned = ec.resource.script("component://mr-mantle/service/mantle/account/OrderSettlement.js").plan(orderId).length
        return {errors, drafted, books: ledger.books(sent), asked: ledger.transactions(sent).length, planned}
    },
    then({errors, drafted, books, asked, planned}) {
        errors == "" && drafted == ""
        books == "Promised 50" && asked == 0 && planned == 0
    }
})
