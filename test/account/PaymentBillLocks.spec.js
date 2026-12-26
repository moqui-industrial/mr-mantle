// A bill captured while somebody else has its organization, or the bill itself, for some seconds (PaymentBillApproval.spec.js has the
// approval a bill's money waits for). Run: ./moq test mr-mantle --spec PaymentBillLocks
const helper = () => ec.resource.script("component://mr-mantle/test/account/AccountingSettlementFixtures.js")
const service = "mantle.account.PaymentServices.", tests = "mantle.account.PaymentTestServices."
const P = "mantle.account.payment.Payment", I = "mantle.account.invoice.Invoice"
const call = (name, p) => helper().call(name, p)
const one = (entity, key) => helper().lib.one(entity, key)
const rows = (entity, key) => helper().lib.rows(entity, key)
const books = () => ec.resource.script("component://mr-mantle/service/mantle/account/InvoiceOrganizations.js")
const applied = paymentId => rows(P + "Application", {paymentId}).filter(row => !toDecimal(row.amountApplied ?? 0).isZero()).length
let buyer
spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        buyer = helper().fixtures("BILL_LOCK")
        // NONE has no services, so asking it for money fails as a missing service
        for (const [kind, to] of [["NONE", "none"], ["OK", "alwaysApprove"]])
            call("create#mantle.account.method.PaymentGatewayConfig", {paymentGatewayConfigId: "BILLLOCK_" + kind, paymentGatewayTypeEnumId: "PgtTest",
                description: "Bill locks " + kind, authorizeServiceName: tests + to + "#PaymentAuthorization",
                captureServiceName: tests + to + "#PaymentCapture", refundServiceName: tests + to + "#PaymentRefund",
                detailsServiceName: kind === "OK" ? tests + "alwaysApprove#PaymentDetails" : null})
    },
    setup() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
    },
    cleanup() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
    },
    cleanupSpec() {
        if (buyer) helper().base.cleanupLocks(buyer.org)
    }
})
// A bill of the buyer's supplier, received and not approved.
function bill(amount = "40", lines = true) {
    const {invoiceId} = call("create#" + I, {invoiceTypeEnumId: "InvoiceSales", fromPartyId: buyer.customer, toPartyId: buyer.org,
        statusId: "InvoiceIncoming", invoiceDate: buyer.timestamp, accountingDate: buyer.day, currencyUomId: "USD"})
    if (lines) call("mantle.account.InvoiceServices.create#InvoiceItem", {invoiceId, quantity: "1", amount,
        itemTypeEnumId: "ItemTimeEntry", overrideGlAccountId: "550000000", description: "Supplier work"})
    books().set({invoiceId, organizationPartyId: buyer.org, direction: "payable", statusId: "InvoiceReceived"})
    return invoiceId
}
function payment(forInvoiceId, kind, extra = {}) {
    const invoice = one(I, {invoiceId: forInvoiceId})
    return call(service + "create#Payment", {forInvoiceId, fromPartyId: invoice.toPartyId, toPartyId: invoice.fromPartyId, amount: "40",
        amountUomId: "USD", paymentTypeEnumId: "PtInvoicePayment", paymentInstrumentEnumId: "PiAch", statusId: "PmntAuthorized",
        paymentRefNum: "REF", paymentGatewayConfigId: kind && "BILLLOCK_" + kind, effectiveDate: buyer.timestamp, ...extra}).paymentId
}

feature("a bill captured while somebody else has its organization for some seconds waits, and is paid", {
    when() {
        const paymentId = payment(bill(), "OK")
        const [, captured] = parallel(2, (threadNum, args) => {
            login("john.doe")
            try {
                return ec.transaction.runRequireNew(30, "Not done", () => {
                    ec.artifactExecution.disableAuthz()
                    if (!threadNum) {
                        ec.entity.find("mantle.party.Party").condition("partyId", args.org).forNoKeyUpdate(true).one()
                        sleep(3500)
                        return ""
                    }
                    sleep(200)
                    const {reasonCode} = ec.service.sync().name(args.capture).parameters({paymentId: args.paymentId}).call() || {}
                    return (reasonCode || "") + ec.message.getErrorsString()
                })
            } catch (e) { ec.message.clearErrors(); return String(e.message) }
        }, {org: buyer.org, paymentId, capture: service + "capture#SinglePayment"}, {timeout: 40, transaction: false})
        return {captured, statusId: one(P, {paymentId}).statusId, applied: applied(paymentId)}
    },
    then({captured, statusId, applied}) {
        captured == ""
        statusId == "PmntDelivered" && applied == 1
    }
})

feature("a bill captured while somebody else has the bill itself for some seconds is not sent, without an error that undoes an earlier charge", {
    when() {
        const invoiceId = bill(), paymentId = payment(invoiceId, "NONE")
        const [, captured] = parallel(2, (threadNum, args) => {
            login("john.doe")
            try {
                return ec.transaction.runRequireNew(30, "Not done", () => {
                    ec.artifactExecution.disableAuthz()
                    if (!threadNum) {
                        ec.entity.find("mantle.account.invoice.Invoice").condition("invoiceId", args.invoiceId).forNoKeyUpdate(true).one()
                        sleep(5000)
                        return ""
                    }
                    sleep(200)
                    const {reasonCode} = ec.service.sync().name(args.capture).parameters({paymentId: args.paymentId}).call() || {}
                    return (reasonCode || "") + ec.message.getErrorsString()
                })
            } catch (e) { ec.message.clearErrors(); return String(e.message) }
        }, {invoiceId, paymentId, capture: service + "capture#SinglePayment"}, {timeout: 40, transaction: false})
        return {captured, statusId: one(P, {paymentId}).statusId}
    },
    then({captured, statusId}) {
        captured == "BILL_BUSY"
        statusId != "PmntDelivered"
    }
})
