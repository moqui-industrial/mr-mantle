// What two organizations owe each other is settled by one net payment that clears both books (R41), and is due again once it
// is reversed.
const helper = () => ec.resource.script("component://mr-mantle/test/account/AccountingSettlementFixtures.js")
const T = "mantle.ledger.transaction.AcctgTrans",
    P = "mantle.account.payment.Payment"
const S = "mantle.account.OrganizationSettlementServices.",
    ledger = "mantle.ledger.LedgerServices.",
    pay = "mantle.account.PaymentServices."
const DAY = 86400000
let a, b, euro
const due = (f, currencyUomId = "USD", extra = {}) =>
    helper().call("mantle.ledger.LedgerReportServices.run#OrganizationBalances", {
        organizationPartyId: f.org,
        amountUomId: currencyUomId,
        ...extra
    }).reportRows
const bank = (f, currencyUomId, suffix = "") => {
    const {call, lib} = helper()
    const {paymentMethodId} = call("mantle.account.PaymentMethodServices.create#BankAccount", {
        ownerPartyId: f.org,
        bankName: f.org + suffix,
        routingNumber: "021000021",
        accountNumber: "777000" + f.org.length + suffix.length + "234",
        typeEnumId: "BatChecking",
        currencyUomId
    })
    lib.one("mantle.account.method.PaymentMethod", {paymentMethodId}).set("glAccountId", "111100000").update()
    return paymentMethodId
}
// Both books of what one owes the other, as a shared payment's application leaves them
function owe(debtor, creditor, amount, {at = ec.user.nowTimestamp, amountUomId = "USD", only = null} = {}) {
    const {call} = helper()
    for (const [f, other, type, flag, against] of [
        [debtor, creditor, "GatDueToOrg", "C", "550000000"],
        [creditor, debtor, "GatDueFromOrg", "D", "412000000"]
    ]) {
        if (only && only !== f) continue
        const {acctgTransId} = call(ledger + "create#AcctgTrans", {
            acctgTransTypeEnumId: "AttInternal",
            organizationPartyId: f.org,
            otherPartyId: other.org,
            transactionDate: at,
            amountUomId,
            description: "Due between organizations"
        })
        const glAccountId = type === "GatDueToOrg" ? "217000000" : "127000000"
        call(ledger + "create#AcctgTransEntry", {
            acctgTransId,
            amount,
            glAccountId,
            glAccountTypeEnumId: type,
            debitCreditFlag: flag
        })
        call(ledger + "create#AcctgTransEntry", {
            acctgTransId,
            amount,
            glAccountId: against,
            debitCreditFlag: flag === "C" ? "D" : "C"
        })
        call(ledger + "post#AcctgTrans", {acctgTransId, reviewed: true})
    }
}
const request = (from, to, extra = {}) => ({
    organizationPartyId: from.org,
    otherOrganizationPartyId: to.org,
    currencyUomId: "USD",
    fromPaymentMethodId: from.bankId,
    toPaymentMethodId: to.bankId,
    referenceNumber: "NET-1",
    reason: "Monthly settlement",
    ...extra
})
let key = 0
function settle(input) {
    const {call} = helper()
    const review = call(S + "preview#OrganizationSettlement", input)
    const confirm = {previewId: review.previewId, inputFingerprint: review.inputFingerprint, operationKey: "org-settle-" + ++key}
    return {review, confirm, made: call(S + "create#OrganizationSettlement", confirm)}
}
// Each book's posted lines of a payment, as account, side and base amount
const lines = paymentId =>
    helper()
        .lib.rows(T, {paymentId})
        .filter(tx => tx.isPosted === "Y" && !tx.reverseOfAcctgTransId)
        .map(tx =>
            [
                tx.organizationPartyId,
                ...helper()
                    .lib.rows(T + "Entry", {acctgTransId: tx.acctgTransId})
                    .map(row => row.glAccountId + row.debitCreditFlag + toDecimal(row.amount).toNumber())
                    .sort()
            ].join(" ")
        )
        .sort()
spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        a = helper().fixtures("DUE_A")
        b = helper().fixtures("DUE_B")
        euro = helper().fixtures("DUE_E")
        helper().call("update#mantle.ledger.config.PartyAcctgPreference", {
            organizationPartyId: euro.org,
            baseCurrencyUomId: "EUR"
        })
        for (const f of [a, b, euro]) f.bankId = bank(f, "USD")
    },
    setup() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
    },
    cleanupSpec() {
        for (const f of [a, b, euro]) if (f) helper().base.cleanupLocks(f.org)
    }
})
feature("one net payment clears what each owes the other in both books, and its reversal makes it due again", {
    when() {
        const {call, lib, rejected} = helper()
        owe(a, b, "20")
        owe(b, a, "5")
        const before = [due(a), due(b)]
        // asked from either side, the one that owes pays
        const first = settle(request(b, a, {fromPaymentMethodId: a.bankId, toPaymentMethodId: b.bankId}))
        const {paymentId} = first.made
        const again = call(S + "create#OrganizationSettlement", first.confirm)
        const payment = lib.one(P, {paymentId}),
            posted = lines(paymentId),
            after = [due(a), due(b)]
        const nothing = rejected(S + "preview#OrganizationSettlement", request(a, b))
        const refund = rejected(pay + "create#RefundPayment", {paymentId, amount: "5"})
        const applied = rejected(pay + "apply#InvoicePayment", {
            paymentId,
            invoiceId: helper().invoice(b, "15", "receivable", {toPartyId: a.org}),
            organizationPartyId: b.org,
            direction: "receivable"
        })
        const books = ec.resource.script("component://mr-mantle/service/mantle/account/PaymentOrganizations.js")
        const leg = books.legs(paymentId)[0]
        books.setLeg({paymentLegId: leg.paymentLegId, reconcileStatusId: "PmtrRec"})
        const matched = rejected(S + "reverse#OrganizationSettlement", {paymentId, reason: "Wrong day"})
        books.setLeg({paymentLegId: leg.paymentLegId, reconcileStatusId: "PmtrNot"})
        const reversed = call(S + "reverse#OrganizationSettlement", {paymentId, reason: "Wrong day"})
        const twice = call(S + "reverse#OrganizationSettlement", {paymentId, reason: "Wrong day"})
        return {
            before,
            first,
            again,
            payment,
            posted,
            after,
            nothing,
            refund,
            applied,
            matched,
            reversed,
            twice,
            restored: [due(a), due(b)],
            status: lib.one(P, {paymentId}).statusId
        }
    },
    then({before, first, again, payment, posted, after, nothing, refund, applied, matched, reversed, twice, restored, status}) {
        before[0].length === 1 && before[0][0].dueTo.eq(20) && before[0][0].dueFrom.eq(5) && before[0][0].net.eq(-15)
        before[1][0].net.eq(15) && before[1][0].otherNet.eq(-15) && !before[1][0].booksDiffer && before[1][0].maySettle
        payment.fromPartyId === a.org && payment.toPartyId === b.org && toDecimal(payment.amount).eq(15)
        first.review.fromOrganizationPartyId === a.org && toDecimal(first.review.remainingAmount).isZero()
        posted.join("; ") ===
            [a.org + " 111100000C15 127000000C5 217000000D20", b.org + " 111100000D15 127000000C20 217000000D5"].join("; ")
        again.paymentId === payment.paymentId && again.alreadyApplied
        after[0].length === 0 && after[1].length === 0 && nothing.includes("NOTHING_DUE")
        refund.includes("REFUND_UNAVAILABLE") && applied.includes("TRANSFER_APPLICATION_REFUSED")
        matched.includes("PAYMENT_RECONCILED")
        !reversed.alreadyReversed && twice.alreadyReversed && status === "PmntVoid"
        restored[0][0].net.eq(-15) && restored[1][0].net.eq(15)
    }
})
feature("a chosen amount and a day limit what is settled, and the same days are not settled twice", {
    when() {
        const {call, rejected} = helper()
        // the first feature's 15 from a to b is still due
        const old = new Date(Number(ec.user.nowTimestamp) - 3 * DAY)
        owe(a, b, "10", {at: old})
        const thruDate = ec.l10n.format(new Date(Number(ec.user.nowTimestamp) - 2 * DAY), "yyyy-MM-dd")
        const more = rejected(S + "preview#OrganizationSettlement", request(a, b, {thruDate, amount: "10.01"}))
        const fine = rejected(S + "preview#OrganizationSettlement", request(a, b, {amount: "1.001"}))
        const part = settle(request(a, b, {thruDate, amount: "4"}))
        const rest = settle(request(a, b, {thruDate}))
        const done = rejected(S + "preview#OrganizationSettlement", request(a, b, {thruDate}))
        const review = call(S + "preview#OrganizationSettlement", request(a, b))
        owe(a, b, "1")
        const stale = rejected(S + "create#OrganizationSettlement", {
            previewId: review.previewId,
            inputFingerprint: review.inputFingerprint,
            operationKey: "org-settle-stale"
        })
        return {more, fine, part, rest, done, stale, left: due(a)[0]}
    },
    then({more, fine, part, rest, done, stale, left}) {
        more.includes("AMOUNT_EXCEEDS_DUE") && fine.includes("CURRENCY_PRECISION")
        toDecimal(part.made.remainingAmount).eq(6) && toDecimal(rest.made.amount).eq(6)
        done.includes("NOTHING_DUE") && stale.includes("STALE_PREVIEW")
        left.net.eq(-16)
    }
})
feature("each book takes its own exchange difference where the two keep different currencies", {
    when() {
        const {call} = helper()
        const rates = []
        const rate = (conversionFactor, at) =>
            rates.push(
                call("create#moqui.basic.UomConversion", {
                    uomId: "USD",
                    toUomId: "EUR",
                    conversionFactor,
                    conversionOffset: 0,
                    fromDate: at,
                    rateSource: "Spec settlement"
                }).uomConversionId
            )
        const now = Number(ec.user.nowTimestamp)
        try {
            rate("0.90", new Date(now - 10 * DAY))
            rate("0.80", new Date(now - 2 * DAY))
            owe(a, euro, "100", {at: new Date(now - 5 * DAY)})
            const half = settle(request(a, euro, {amount: "50"}))
            const left = due(euro)[0]
            const posted = lines(half.made.paymentId)
            call(S + "reverse#OrganizationSettlement", {paymentId: half.made.paymentId, reason: "Paid twice"})
            return {posted, left, restored: due(euro)[0]}
        } finally {
            for (const uomConversionId of rates) call("delete#moqui.basic.UomConversion", {uomConversionId})
        }
    },
    then({posted, left, restored}) {
        // booked at 0.90, paid at 0.80: the creditor's book loses 5 EUR, the debtor's book in US dollars nothing
        posted.join("; ") ===
            [a.org + " 111100000C50 217000000D50", euro.org + " 111100000D40 127000000C45 797000000D5"].join("; ")
        left.net.eq(50) && left.baseNet.eq(45) && left.baseCurrencyUomId === "EUR"
        restored.net.eq(100) && restored.baseNet.eq(90)
    }
})
feature("a settlement needs payment authority in both organizations and two books that agree", {
    when() {
        const {call, rejected} = helper()
        const f = {org: b.org}
        login(a.users.treasury)
        const refused = rejected(S + "preview#OrganizationSettlement", request(a, b))
        const own = due(a).find(row => row.otherPartyId === f.org)
        login("john.doe")
        const raw = rejected(pay + "create#Payment", {
            paymentTypeEnumId: "PtOrgSettlement",
            statusId: "PmntDelivered",
            fromPartyId: b.org,
            toPartyId: a.org,
            paymentMethodId: b.bankId,
            toPaymentMethodId: a.bankId,
            amount: "3",
            amountUomId: "USD",
            effectiveDate: ec.user.nowTimestamp
        })
        owe(a, b, "7", {only: a})
        const differ = rejected(S + "preview#OrganizationSettlement", request(a, b))
        return {refused, own, raw, differ, row: due(a).find(row => row.otherPartyId === f.org)}
    },
    then({refused, own, raw, differ, row}) {
        refused.includes("ORGANIZATION_DENIED")
        own.otherNet == null && !own.maySettle && own.net.compare(0) < 0
        raw.includes("DUE_CHANGED")
        differ.includes("DUE_BOOKS_DIFFER") && row.booksDiffer && !row.maySettle
    }
})
