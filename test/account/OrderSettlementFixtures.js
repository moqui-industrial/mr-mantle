// Helpers of the specs of an order's payments over its invoices (OrderSettlement, OrderSettlementWaits): orders of 28 and 14 in two
// parts, their payments, and what their invoices owe. Under the prefix each spec gives.
const ledger = ec.resource.script("component://mr-mantle/test/account/GatewayLedgerFixtures.js")
const lib = ec.resource.script("component://mr-mantle/test/order/SalesOrderEditFixtures.js")
const {O, one, rows, find, n, run} = lib
const {PAYMENT, P} = ledger
const APPLICATION = PAYMENT + "Application",
    INVOICE = "mantle.account.invoice.Invoice",
    I = "mantle.account.InvoiceServices."
const day = 86400000

function settlement(prefix) {
    const fx = ledger.fixtures(prefix)
    const {org, productA, productB, state, salesOrder, edit} = fx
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
    const setup = () => {
        past(36, () => fx.setup())
        call("mantle.ledger.LedgerServices.get#OrganizationFiscalTimePeriods", {
            organizationPartyId: org,
            filterDate: ec.user.nowTimestamp
        })
        ec.artifactExecution.enableAuthz()
    }
    const cleanup = () => {
        ec.user.setEffectiveTime(null)
        ledger.answering({})
        ec.message.clearErrors()
        login("john.doe")
        ec.artifactExecution.enableAuthz()
    }
    return {fx, parted, add, promised, arrives, check, card, ship, cancel, invoicesOf, unpaid, free, alerts, past, locked, setup, cleanup}
}
;({settlement, PAYMENT, P, APPLICATION, INVOICE, I, day})
