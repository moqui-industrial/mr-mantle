// A shared commercial payment has one amount. Its two bank and ledger histories are independent.
const helper = () => ec.resource.script("component://mr-mantle/test/account/AccountingSettlementFixtures.js")
const posting = () => ec.resource.script("component://mr-mantle/service/mantle/ledger/PaymentPosting.js")
const paymentBooks = () => ec.resource.script("component://mr-mantle/service/mantle/account/PaymentOrganizations.js")
const ledger = "mantle.ledger.LedgerServices."
const auto = "mantle.ledger.PaymentAutoPostServices."
const T = "mantle.ledger.transaction.AcctgTrans"
const A = "mantle.account.payment.PaymentApplication"
const invoice = "mantle.account.invoice.Invoice"
const rates = []
let buyer, seller
function active(key) {
    return helper().lib.rows(T, key).filter(row => !row.reverseOfAcctgTransId && !row.reversedByAcctgTransId)
}
function removePosting(tx) {
    // Simulate an interrupted import that loaded only the other book.
    const {call} = helper()
    if (!tx.paymentApplicationId)
        ec.transaction.runUseOrBegin(null, "Detach interrupted payment posting", () => posting().unlink(tx.paymentId, tx.acctgTransId))
    call(ledger + "unpost#AcctgTrans", {acctgTransId: tx.acctgTransId})
    call(ledger + "delete#AcctgTrans", {acctgTransId: tx.acctgTransId})
}
spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        const h = helper()
        buyer = h.fixtures("BOOK_PAY_BUY")
        seller = h.fixtures("BOOK_PAY_SELL")
        h.call("update#mantle.ledger.config.PartyAcctgPreference", {organizationPartyId: buyer.org, baseCurrencyUomId: "EUR"})
        for (const [toUomId, conversionFactor] of [["USD", "1.2"], ["EUR", "0.8"]])
            rates.push(h.call("create#moqui.basic.UomConversion", {
                uomId: "NZD", toUomId, conversionFactor, conversionOffset: 0,
                fromDate: new Date(Number(ec.user.nowTimestamp) - 86400000), rateSource: "Spec shared payment"
            }).uomConversionId)
    },
    setup() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
    },
    cleanupSpec() {
        for (const uomConversionId of rates) helper().call("delete#moqui.basic.UomConversion", {uomConversionId})
        for (const org of [seller?.org, buyer?.org]) if (org) helper().base.cleanupLocks(org)
    }
})
feature("a missing cash or application posting is completed once in its book and one undo reverses both application postings", {
    when() {
        const h = helper()
        const invoiceId = h.invoice(seller, "100", "receivable", {toPartyId: buyer.org, currencyUomId: "NZD"})
        ec.resource.script("component://mr-mantle/service/mantle/account/InvoiceOrganizations.js")
            .set({invoiceId, organizationPartyId: buyer.org, direction: "payable", statusId: "InvoiceApproved"})
        const paymentId = h.payment(seller, "40", "receivable", {fromPartyId: buyer.org, amountUomId: "NZD"})
        const originalCash = active({paymentId})
        const preservedCash = originalCash.find(row => row.organizationPartyId === seller.org).acctgTransId
        removePosting(originalCash.find(row => row.organizationPartyId === buyer.org))
        const cashRefusal = h.rejected(auto + "revert#PaymentPost", {paymentId})
        for (let n = 0; n < 2; n++) h.call(auto + "post#Payment", {paymentId})
        const cash = active({paymentId})
        const books = paymentBooks().forPayment(paymentId)
        const legs = paymentBooks().legs(paymentId)
        const {paymentApplicationId} = h.call("mantle.account.PaymentServices.apply#InvoicePayment", {paymentId, invoiceId, amount: "40"})
        const first = active({paymentApplicationId})
        const preserved = first.find(row => row.organizationPartyId === buyer.org).acctgTransId
        removePosting(first.find(row => row.organizationPartyId === seller.org))
        const applicationRefusal = h.rejected("mantle.account.PaymentServices.unapply#PaymentApplication", {paymentApplicationId})
        for (let n = 0; n < 2; n++) h.call(auto + "post#PaymentApplication", {paymentApplicationId})
        const applied = active({paymentApplicationId})
        const remaining = h.lib.one(invoice, {invoiceId}).unpaidTotal
        for (let n = 0; n < 2; n++) h.call("mantle.account.PaymentServices.unapply#PaymentApplication", {paymentApplicationId})
        h.call(auto + "revert#PaymentApplicationPost", {paymentApplicationId})
        return {cash, preservedCash, legs, books, applied, preserved, remaining, cashRefusal, applicationRefusal,
            history: h.lib.rows(T, {paymentApplicationId}),
            restored: h.lib.one(invoice, {invoiceId}).unpaidTotal, application: h.lib.one(A, {paymentApplicationId})}
    },
    then({cash, preservedCash, legs, books, applied, preserved, remaining, history, restored, application, cashRefusal, applicationRefusal}) {
        cashRefusal.includes("POSTING_INCOMPLETE")
        applicationRefusal.includes("POSTING_INCOMPLETE")
        cash.length == 2 && cash.some(row => row.acctgTransId === preservedCash)
        legs.length == 2 && legs.every(leg => cash.some(row => row.acctgTransId === leg.acctgTransId && row.organizationPartyId === leg.organizationPartyId))
        books.length == 2 && books.every(book => book.acctgTransResultEnumId === "AtrSuccess")
        books.some(book => book.organizationPartyId === buyer.org && book.exchangeRateToUomId === "EUR" && book.exchangeRate?.eq("0.8"))
        books.some(book => book.organizationPartyId === seller.org && book.exchangeRateToUomId === "USD" && book.exchangeRate?.eq("1.2"))
        applied.length == 2 && applied.some(row => row.acctgTransId === preserved)
        applied.some(row => row.organizationPartyId === buyer.org && row.amountUomId === "EUR")
        applied.some(row => row.organizationPartyId === seller.org && row.amountUomId === "USD")
        toDecimal(remaining).eq(60) && toDecimal(restored).eq(100)
        history.length == 4 && history.filter(row => row.reverseOfAcctgTransId).length == 2
        toDecimal(application.amountOriginallyApplied).eq(40) && toDecimal(application.amountApplied).isZero()
    }
})
