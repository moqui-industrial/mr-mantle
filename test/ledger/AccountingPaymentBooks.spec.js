// A shared commercial payment has one amount. Its two bank and ledger histories are independent.
const helper = () => ec.resource.script("component://mr-mantle/test/account/AccountingSettlementFixtures.js")
const posting = () => ec.resource.script("component://mr-mantle/service/mantle/ledger/PaymentPosting.js")
const paymentBooks = () => ec.resource.script("component://mr-mantle/service/mantle/account/PaymentOrganizations.js")
const ledger = "mantle.ledger.LedgerServices."
const auto = "mantle.ledger.PaymentAutoPostServices."
const T = "mantle.ledger.transaction.AcctgTrans"
const A = "mantle.account.payment.PaymentApplication"
const P = "mantle.account.payment.Payment"
const invoice = "mantle.account.invoice.Invoice"
const rates = []
let buyer, seller, partner, clerk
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
        partner = h.fixtures("BOOK_PAY_PART")
        // a user of the seller alone
        clerk = h.user(seller, "BOOKS", ["RECEIVABLE_EDIT", "RECEIVABLE_VIEW", "PAYMENT_EDIT", "PAYMENT_VIEW", "ACCOUNTING_POSTED_EDIT"])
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
        for (const org of [seller?.org, buyer?.org, partner?.org]) if (org) helper().base.cleanupLocks(org)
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
        return {cash, preservedCash, legs, books, applied, preserved, remaining, applicationRefusal,
            history: h.lib.rows(T, {paymentApplicationId}),
            restored: h.lib.one(invoice, {invoiceId}).unpaidTotal, application: h.lib.one(A, {paymentApplicationId})}
    },
    then({cash, preservedCash, legs, books, applied, preserved, remaining, history, restored, application, applicationRefusal}) {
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
// The seller and its sister company in the same currency: an invoice between them, a call by the clerk, and whose books a key's live
// postings are in
const between = amount => helper().invoice(seller, amount, "receivable", {toPartyId: partner.org})
const held = (service, parameters) => ec.resource.script("component://mr-mantle/test/ServiceGrants.js").held(clerk, service, parameters).error
const live = key => active(key).filter(row => row.isPosted === "Y").map(row => row.organizationPartyId).sort().join()
// What the postings of a payment leave in the accounts of the two books, all of them and their reversals together
const balances = paymentId => {
    const {lib} = helper()
    const left = {}
    for (const {acctgTransId, organizationPartyId} of lib.rows(T, {paymentId}))
        for (const row of lib.rows(T + "Entry", {acctgTransId})) {
            const key = organizationPartyId + " " + row.glAccountId
            left[key] = (left[key] || toDecimal(0)).add(toDecimal(row.amount).multiply(row.debitCreditFlag === "D" ? 1 : -1))
        }
    return Object.keys(left).filter(key => !left[key].isZero())
}
feature("a payment between the two applied in part is voided by a user of one: each posting is reversed once in both books", {
    when() {
        const {lib, payment} = helper()
        const invoiceId = between("30"), paymentId = payment(seller, "40", "receivable", {fromPartyId: partner.org})
        const errors = [held("mantle.account.PaymentServices.apply#InvoicePayment", {paymentId, invoiceId, organizationPartyId: seller.org})]
        const before = live({paymentId})
        errors.push(held("mantle.account.PaymentServices.void#Payment", {paymentId}))
        const postings = lib.rows(T, {paymentId})
        const reversed = postings.filter(tx => tx.reversedByAcctgTransId).map(tx => tx.organizationPartyId + tx.acctgTransTypeEnumId)
        return {errors, before, reversed, count: postings.length, balances: balances(paymentId), statusId: lib.one(P, {paymentId}).statusId,
            unpaid: toDecimal(lib.one("mantle.account.invoice.Invoice", {invoiceId}).unpaidTotal).toNumber(), issued: live({invoiceId})}
    },
    then({errors, before, reversed, count, balances, statusId, unpaid, issued}) {
        errors.join("") === "" && statusId === "PmntVoid"
        before === [partner.org, partner.org, seller.org, seller.org].sort().join()
        new Set(reversed).size === 4 && count === 8 && balances == []
        unpaid === 30 && issued === [partner.org, seller.org].sort().join()
    }
})
feature("a payment posted straight to one of its two invoices keeps the other when a user of one company takes that one off, and none when it is undelivered", {
    when() {
        const {call, lib, payment} = helper()
        // its cash was posted to the first invoice, and it pays the second one with a part since
        const direct = () => {
            const paymentId = payment(seller, "30", "receivable", {fromPartyId: partner.org, statusId: "PmntPromised"})
            const applyTo = (invoiceId, amountApplied) =>
                call("create#" + P + "Application", {paymentId, invoiceId, amountApplied, appliedDate: seller.timestamp}).paymentApplicationId
            const first = applyTo(between("30"), "30")
            call("update#" + P, {paymentId, statusId: "PmntDelivered", lastUpdatedStamp: lib.one(P, {paymentId}).lastUpdatedStamp})
            ec.entity.find(P + "Application").condition({paymentApplicationId: first}).disableAuthz().updateAll({amountApplied: 20})
            const second = applyTo(between("10"), "10")
            return {paymentId, first, second, isDirect: lib.rows(T, {paymentId}).every(tx => tx.invoiceId), delivered: live({paymentId})}
        }
        const [kept, ended] = [direct(), direct()]
        const errors = [held("mantle.account.PaymentServices.unapply#PaymentApplication", {paymentApplicationId: kept.first})]
        errors.push(held("update#" + P, {paymentId: ended.paymentId, statusId: "PmntPromised",
            lastUpdatedStamp: lib.one(P, {paymentId: ended.paymentId}).lastUpdatedStamp}))
        return {errors, kept, ended,
            cash: live({paymentId: kept.paymentId, paymentApplicationId: null}), other: live({paymentApplicationId: kept.second}),
            applied: lib.rows(P + "Application", {paymentId: ended.paymentId}).filter(row => !toDecimal(row.amountApplied).isZero()).length,
            endedLive: live({paymentId: ended.paymentId}), endedOther: lib.rows(T, {paymentApplicationId: ended.second}).length,
            balances: balances(ended.paymentId)}
    },
    then({errors, kept, ended, cash, other, applied, endedLive, endedOther, balances}) {
        const both = [partner.org, seller.org].sort().join()
        errors.join("") === ""
        [kept, ended].every(row => row.isDirect && row.delivered === both)
        cash === both && other === both
        applied === 0 && endedLive === "" && endedOther === 0 && balances == []
    }
})
feature("a payment that stands in one of the two books is ended by a user of one company or of both, and nothing stands after (#action)", {
    where: [
        {action: "void", statusId: "PmntVoid"}, {action: "undeliver", statusId: "PmntPromised"}, {action: "return", statusId: "PmntDeclined"}
    ],
    when({statusId}) {
        const {call, lib, payment} = helper()
        const inOne = isClerk => {
            const paymentId = payment(seller, "40", "receivable", {fromPartyId: partner.org})
            const invoiceId = between("30")
            removePosting(active({paymentId, organizationPartyId: partner.org})[0])
            call("mantle.account.PaymentServices.apply#InvoicePayment", {paymentId, invoiceId, organizationPartyId: seller.org})
            const before = live({paymentId})
            const end = {paymentId, statusId, lastUpdatedStamp: lib.one(P, {paymentId}).lastUpdatedStamp}
            const error = isClerk ? held("update#" + P, end) : call("update#" + P, end) && null
            const postings = lib.rows(T, {paymentId})
            return {error, before, statusId: lib.one(P, {paymentId}).statusId, live: live({paymentId}), balances: balances(paymentId),
                reversed: postings.filter(tx => tx.reversedByAcctgTransId).length, count: postings.length,
                unpaid: toDecimal(lib.one(invoice, {invoiceId}).unpaidTotal).toNumber()}
        }
        return {statusId, ends: [inOne(true), inOne(false)]}
    },
    then({statusId, ends}) {
        ends.every(row => !row.error && row.statusId === statusId && row.before === [seller.org, seller.org].join())
        // the cash and its application, each reversed once
        ends.every(row => row.reversed === 2 && row.count === 4 && row.live === "" && row.balances.length === 0 && row.unpaid === 30)
    }
})
feature("cash that is not of the payment's sides, or stands twice in one, is not reversed", {
    when() {
        const {payment, rejected} = helper()
        // the other book's posting, as an import may have loaded it
        const loaded = fields => {
            const paymentId = payment(seller, "40", "receivable", {fromPartyId: partner.org})
            const [{acctgTransId}] = active({paymentId, organizationPartyId: partner.org})
            ec.entity.find(T).condition({acctgTransId}).disableAuthz().updateAll(fields)
            return {error: rejected("mantle.account.PaymentServices.void#Payment", {paymentId}), count: active({paymentId}).length}
        }
        return {foreign: loaded({organizationPartyId: buyer.org}),
            twice: loaded({organizationPartyId: seller.org, acctgTransTypeEnumId: "AttIncomingPayment"})}
    },
    then({foreign, twice}) {
        foreign.error.includes("POSTING_MISMATCH") && foreign.count === 2
        twice.error.includes("POSTING_MISMATCH") && twice.count === 2
    }
})
