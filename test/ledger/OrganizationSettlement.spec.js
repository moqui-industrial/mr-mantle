// What two organizations owe each other is settled by one net payment that clears both books (R41), and is due again once it
// is reversed.
const helper = () => ec.resource.script("component://mr-mantle/test/account/AccountingSettlementFixtures.js")
const T = "mantle.ledger.transaction.AcctgTrans",
    P = "mantle.account.payment.Payment"
const S = "mantle.account.OrganizationSettlementServices.",
    ledger = "mantle.ledger.LedgerServices.",
    pay = "mantle.account.PaymentServices."
const DAY = 86400000
let a, b, euro, clerk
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
    const confirm = {previewId: review.previewId, inputHash: review.inputHash, operationKey: "org-settle-" + ++key}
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
        clerk = helper().user(b, "LEDGER", ["RECEIVABLE_EDIT", "RECEIVABLE_VIEW", "PAYMENT_EDIT", "PAYMENT_VIEW", "ACCOUNTING_POSTED_EDIT"])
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
// The books, in order, with a posting of the invoice or payment that stands, one name for each such posting
const live = key =>
    helper().lib.rows(T, key).filter(tx => tx.isPosted === "Y" && !tx.reverseOfAcctgTransId && !tx.reversedByAcctgTransId)
        .map(tx => tx.organizationPartyId).sort().join()
const held = (service, parameters) => {
    const kit = ec.resource.script("component://mr-mantle/test/ServiceGrants.js")
    return kit.held(clerk, service, parameters).error
}
// takes a posting out of a company's book, as one that was never made there
function takeOut(paymentId, acctgTransId) {
    const {call} = helper()
    const postings = ec.resource.script("component://mr-mantle/service/mantle/ledger/PaymentPosting.js")
    ec.transaction.runUseOrBegin(null, "Unlink", () => postings.unlink(paymentId, acctgTransId))
    call(ledger + "unpost#AcctgTrans", {acctgTransId})
    call(ledger + "delete#AcctgTrans", {acctgTransId})
}
const change = (invoiceId, action) =>
    held("mantle.account.InvoiceServices.change#InvoiceState", {
        invoiceId,
        organizationPartyId: b.org,
        action,
        lastUpdatedStamp: helper().lib.one("mantle.account.invoice.Invoice", {invoiceId}).lastUpdatedStamp,
        changeReason: "Billed in error"
    })
const between = amount => helper().invoice(b, amount, "receivable", {toPartyId: a.org})
feature("a user of the seller alone cancels, issues and posts again an invoice between the two and its payment, each in both books once", {
    when() {
        const {call, payment, lib: {rows}} = helper()
        const both = [a.org, b.org].sort().join()
        const invoiceId = between("30")
        const paymentId = payment(b, "30", "receivable", {fromPartyId: a.org})
        const before = [live({invoiceId}), live({paymentId})]
        const cancelled = change(invoiceId, "cancelWithPayments")
        const voided = held(pay + "cancel#PaymentAndInvoices", {paymentId})
        const after = [live({invoiceId}), live({paymentId})]
        // issued again, paid, and the payment with its application posted again
        const errors = [cancelled, voided, change(invoiceId, "reinstate"), change(invoiceId, "finalize")]
        const issued = live({invoiceId})
        // an adjustment that changes is posted again in both books
        const item = "mantle.account.invoice.InvoiceItem", adjustments = () => rows(T, {invoiceId, acctgTransTypeEnumId: "AttInvoiceAdjust"})
        const {invoiceItemSeqId} = call("mantle.account.InvoiceServices.adjust#Invoice", {invoiceId, amount: 2, overrideGlAccountId: "412000000"})
        const replaced = adjustments()
        errors.push(held("update#" + item, {invoiceId, invoiceItemSeqId, amount: 3}))
        const inOther = tx => tx.organizationPartyId === a.org
        const [{acctgTransId: adjustedId, changeReason: adjustReason}] = adjustments().filter(inOther)
        const logged = rows("moqui.entity.EntityAuditLog", {changedEntityName: T, changedFieldName: "changeReason",
            pkPrimaryValue: replaced.find(inOther).acctgTransId}).map(row => row.oldValueText)
        const {userId: postedFor} = rows("mantle.ledger.transaction.PostingOperation", {resultRecordId: adjustedId})[0]
        const adjusted = {count: adjustments().length, kept: adjustments().some(tx => replaced.some(old => old.acctgTransId === tx.acctgTransId)),
            reasons: [adjustReason, ...logged], postedFor}
        // of nothing it is in neither book, and of an amount again in both
        const amounts = [0, 3].map(amount => {
            errors.push(held("update#" + item, {invoiceId, invoiceItemSeqId, amount}))
            return adjustments().length
        })
        // an invoice of nothing issued by that user
        const freeId = between("0")
        errors.push(change(freeId, "cancelWithPayments"), change(freeId, "reinstate"), change(freeId, "finalize"))
        const free = live({invoiceId: freeId})
        const second = payment(b, "40", "receivable", {fromPartyId: a.org})
        call(pay + "apply#InvoicePayment", {paymentId: second, invoiceId, organizationPartyId: b.org})
        const ids = organizationPartyId => rows(T, {paymentId: second, organizationPartyId}).map(tx => tx.acctgTransId).sort().join()
        const [othersBefore, ownBefore] = [a, b].map(f => ids(f.org))
        errors.push(held("mantle.ledger.PaymentAutoPostServices.repost#PaymentAndApplications", {paymentId: second}))
        const reposted = {others: ids(a.org) === othersBefore, own: ids(b.org) !== ownBefore}
        // what a repost says where the book it kept agrees with the document, and once the document's day is another
        const reposts = ["PaymentAutoPostServices.repost#PaymentAndApplications", "InvoiceAutoPostServices.repost#Invoice"]
            .map(name => "mantle.ledger." + name)
        const kit = ec.resource.script("component://mr-mantle/test/ServiceGrants.js")
        kit.services(clerk, reposts)
        const said = (service, parameters) => kit.granted(clerk, () => {
            ec.message.clearAll()
            ec.service.sync().name(service).parameters(parameters).call()
            const text = [ec.message.messagesString, ec.message.errorsString].join("").split("\n").filter(line => line.includes("another amount"))
            ec.message.clearAll()
            return text.join()
        })
        const repostBoth = () => [{paymentId: second}, {invoiceId}].map((key, index) => said(reposts[index], key))
        const agreed = repostBoth()
        const earlier = Number(b.timestamp) - 3600000
        for (const [entity, key, field] of [[P, {paymentId: second}, "effectiveDate"], ["mantle.account.invoice.Invoice", {invoiceId}, "invoiceDate"]])
            ec.entity.find(entity).condition(key).disableAuthz().updateAll({[field]: earlier})
        const told = repostBoth()
        const [reversal] = rows(T, {invoiceId, organizationPartyId: a.org}).filter(tx => tx.reverseOfAcctgTransId)
        return {both, before, after, errors, issued, adjusted, amounts, free, reposted, agreed, told, paid: live({paymentId: second}), reason: reversal.changeReason}
    },
    then({both, before, after, errors, issued, adjusted, amounts, free, reposted, agreed, told, paid, reason}) {
        before == [both, both] && after == ["", ""]
        errors.join("") === ""
        amounts == [0, 2] && free === both
        adjusted.count === 2 && !adjusted.kept && adjusted.reasons == [reason, reason] && adjusted.postedFor === clerk
        reposted == {others: true, own: true}
        agreed == ["", ""]
        told.every(text => text.includes("has another amount, date or currency in the books of "))
        issued === both && paid === [a.org, a.org, b.org, b.org].sort().join()
        reason === "Changed by user " + clerk
    }
})
// The fiscal periods of an organization, all closed or all open
function setClosed(f, isClosed) {
    const {call, lib} = helper()
    for (const {timePeriodId} of lib.rows("mantle.party.time.TimePeriod", {partyId: f.org}))
        call("update#mantle.party.time.TimePeriod", {timePeriodId, isClosed})
}
feature("a document in one company's book is applied, unapplied and adjusted there, and its own post completes the other", {
    when() {
        const {call, lib, payment} = helper()
        const post = "mantle.ledger.PaymentAutoPostServices.post#Payment", post2 = "mantle.ledger.InvoiceAutoPostServices.post#Invoice"
        const invoiceId = between("30"), paymentId = payment(b, "40", "receivable", {fromPartyId: a.org})
        const errors = []
        const side = {invoiceId, organizationPartyId: b.org, direction: "receivable"}
        const state = () => [live({invoiceId}), live({paymentId}), lib.one("mantle.account.invoice.InvoiceOrganization", side).statusId]
        const apply = () => errors.push(held(pay + "apply#InvoicePayment", {paymentId, invoiceId, organizationPartyId: b.org}))
        // both were posted before the other company had its accounting settings, and its days are closed
        for (const {acctgTransId} of [{invoiceId}, {paymentId}].flatMap(key => lib.rows(T, {...key, organizationPartyId: a.org})))
            takeOut(paymentId, acctgTransId)
        setClosed(a, "Y")
        apply()
        const applied = state()
        const {paymentApplicationId} = lib.rows(P + "Application", {paymentId})[0]
        errors.push(held(pay + "unapply#PaymentApplication", {paymentApplicationId}))
        errors.push(held("mantle.account.InvoiceServices.adjust#Invoice", {invoiceId, amount: 2, overrideGlAccountId: "412000000"}))
        const unapplied = state()
        apply()
        setClosed(a, "N")
        errors.push(held(post, {paymentId}), held(post2, {invoiceId}))
        return {errors, applied, unapplied, completed: state()}
    },
    then({errors, applied, unapplied, completed}) {
        const twice = [b.org, b.org].join(), both = count => [a.org, b.org].sort().flatMap(org => Array(count).fill(org)).join()
        errors.join("; ") === "; ; ; ; ; "
        applied == [twice, twice, "InvoicePmtRecvd"]
        unapplied == [twice, b.org, "InvoiceFinalized"]
        completed == [both(3), both(2), "InvoicePmtRecvd"]
    }
})
feature("a payment one of the two companies delivers is in both books with its application, and unapplied is in both as cash", {
    when() {
        const {call, lib, payment} = helper()
        const errors = [], as = (service, parameters) => errors.push(held(service, parameters))
        const promised = amount => payment(b, amount, "receivable", {fromPartyId: a.org, statusId: "PmntPromised"})
        const applyTo = (paymentId, amount) =>
            call("create#" + P + "Application", {paymentId, invoiceId: between(amount), amountApplied: amount, appliedDate: b.timestamp})
                .paymentApplicationId
        const deliver = paymentId => {
            const {lastUpdatedStamp} = lib.one(P, {paymentId})
            as("update#" + P, {paymentId, statusId: "PmntDelivered", lastUpdatedStamp})
        }
        // of more than its invoice: the application has a posting of its own
        const part = promised("40")
        applyTo(part, "30")
        deliver(part)
        // of its invoice alone, posted straight to it
        const single = promised("30")
        applyTo(single, "30")
        deliver(single)
        // the same, and unapplied by a user of the receiver, and by one of both companies
        const [byClerk, byBoth, inOne] = ["31", "32", "33"].map(amount => {
            const paymentId = promised(amount), paymentApplicationId = applyTo(paymentId, amount)
            call("update#" + P, {paymentId, statusId: "PmntDelivered", lastUpdatedStamp: lib.one(P, {paymentId}).lastUpdatedStamp})
            return {paymentId, paymentApplicationId, delivered: live({paymentId})}
        })
        as(pay + "unapply#PaymentApplication", {paymentApplicationId: byClerk.paymentApplicationId})
        // in the receiver's book alone, it stays there alone
        takeOut(inOne.paymentId, lib.rows(T, {paymentId: inOne.paymentId, organizationPartyId: a.org})[0].acctgTransId)
        as(pay + "unapply#PaymentApplication", {paymentApplicationId: inOne.paymentApplicationId})
        call(pay + "unapply#PaymentApplication", {paymentApplicationId: byBoth.paymentApplicationId})
        const cash = [byClerk, byBoth, inOne].map(({paymentId}) => [live({paymentId}), lib.rows(T, {paymentId}).some(tx => tx.invoiceId)])
        return {errors, part: live({paymentId: part}), delivered: [live({paymentId: single}), byClerk.delivered], cash}
    },
    then({errors, part, delivered, cash}) {
        const both = [a.org, b.org].sort().join()
        errors.join("") === ""
        part === [a.org, a.org, b.org, b.org].sort().join()
        delivered == [both, both]
        cash == [[both, false], [both, false], [b.org, false]]
    }
})
feature("a cancel reverses what the other company's book still has, and says whose book refuses it", {
    when() {
        const {call, lib} = helper()
        const other = invoiceId => lib.rows(T, {invoiceId, organizationPartyId: a.org})
        const [closed, removed, reversed, adjusted] = ["31", "32", "33", "34"].map(between)
        const {invoiceItemSeqId} = call("mantle.account.InvoiceServices.adjust#Invoice", {invoiceId: adjusted, amount: 2,
            overrideGlAccountId: "412000000"})
        setClosed(a, "Y")
        const refusal = change(closed, "cancelWithPayments")
        // with its posting guard off the other company's ledger holds a posting for its error journal
        const guard = postingGuardEnabled => call(ledger + "store#OrganizationSwitches", {organizationPartyId: a.org,
            settings: {postingGuardEnabled}, changeReason: "Spec switch"})
        guard("N")
        const unposted = change(closed, "cancelWithPayments")
        const reversals = other(closed).length - 1
        const adjustment = held("update#mantle.account.invoice.InvoiceItem", {invoiceId: adjusted, invoiceItemSeqId, amount: 3})
        guard("Y")
        setClosed(a, "N")
        // a lock's exception is for people: not for what is done in the other company's name
        const lock = {accountingLockId: "DUE_LOCK", organizationPartyId: a.org, lockScope: "purchases", changeReason: "Spec lock"}
        const exception = {...lock, accountingLockExceptionId: "DUE_LOCK_ALL", userGroupId: "ALL_USERS", fromDate: 0}
        call("create#mantle.ledger.config.AccountingLock", {...lock, isHard: "N", lockThroughDate: ec.l10n.format(new Date(Number(b.timestamp) + DAY), "yyyy-MM-dd")})
        call("create#mantle.ledger.config.AccountingLockException", exception)
        const locked = change(closed, "cancelWithPayments")
        call("delete#mantle.ledger.config.AccountingLockException", exception)
        call("delete#mantle.ledger.config.AccountingLock", lock)
        const kept = live({invoiceId: closed})
        const [{acctgTransId}] = other(removed)
        call(ledger + "unpost#AcctgTrans", {acctgTransId})
        call(ledger + "delete#AcctgTrans", {acctgTransId})
        call(ledger + "post#ReverseAcctgTrans", {acctgTransId: other(reversed)[0].acctgTransId})
        const errors = [removed, reversed].map(invoiceId => change(invoiceId, "cancelWithPayments"))
        return {refusal, locked, unposted, adjustment, reversals, kept, errors, left: [removed, reversed].map(invoiceId => [live({invoiceId}), other(invoiceId).length])}
    },
    then({refusal, locked, unposted, adjustment, reversals, kept, errors, left}) {
        adjustment.includes("time period closed") && adjustment.includes("in the books of ")
        locked.includes("SOFT_LOCK") && locked.includes("in the books of ")
        unposted.includes("REVERSAL_NOT_POSTED") && unposted.includes("in the books of ") && reversals === 0
        refusal.includes("PERIOD_CLOSED") && refusal.includes("in the books of ") && kept === [a.org, b.org].sort().join()
        errors == ["", ""]
        left == [["", 0], ["", 2]]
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
            inputHash: review.inputHash,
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

// Two more organizations, each with what the first owes the second
function pair(prefix) {
    const made = ["_C", "_D"].map(suffix => helper().fixtures(prefix + suffix))
    for (const f of made) {
        f.bankId = bank(f, "USD")
        helper().lib.one("mantle.account.method.PaymentMethod", {paymentMethodId: f.bankId}).set("fromDate", new Date(0)).update()
    }
    return made
}
feature("a settlement is no customer's unapplied payment: no credit and no statement line", {
    when() {
        const {call, lib} = helper()
        const [c, d] = pair("CRD")
        const at = {organizationPartyId: d.org, customerPartyId: c.org}
        const exposure = () => ec.resource.script("component://mr-mantle/service/mantle/account/Credit.js").exposure(d.org, c.org, "USD")
        const before = exposure().exposure
        owe(c, d, "30")
        const {paymentId} = settle(request(c, d)).made
        const {unappliedTotal} = lib.one(P, {paymentId})
        const statement = call("mantle.account.InvoiceServices.get#ReceivableStatementInfo", {toPartyId: c.org, fromPartyId: d.org,
            currencyUomId: "USD"})
        return {unappliedTotal, totals: call(pay + "get#PaymentTotals", {paymentId}).unappliedTotal, before, exposure: exposure().exposure,
            credits: Array.from(statement.receivableInfoList || []).flatMap(row => Array.from(row.unappliedPaymentList || [])).length}
    },
    then({unappliedTotal, totals, before, exposure, credits}) {
        toDecimal(unappliedTotal).isZero() && toDecimal(totals).isZero()
        toDecimal(exposure).eq(before)
        credits === 0
    }
})
feature("a settlement is voided by a user of both organizations alone, and after its month closed on another day", {
    when() {
        const {call, lib, rejected} = helper()
        const [c, d] = pair("VOID")
        const at = new Date(Number(c.timestamp) - 40 * DAY)
        owe(c, d, "12", {at})
        const {paymentId} = settle(request(c, d, {effectiveDate: at})).made
        const status = () => lib.one(P, {paymentId}).statusId
        const month = Array.from(call(ledger + "get#OrganizationFiscalTimePeriods", {organizationPartyId: d.org, filterDate: at}).timePeriodList)
            .find(row => row.timePeriodTypeId === "FiscalMonth").timePeriodId
        const guard = on => {
            for (const f of [c, d])
                call("mantle.ledger.LedgerServices.store#OrganizationSwitches", {organizationPartyId: f.org, settings: {postingGuardEnabled: on}, changeReason: "Spec switch"})
        }
        guard("N")
        login(c.users.treasury)
        ec.artifactExecution.disableAuthz()
        const alone = rejected("update#" + P, {paymentId, statusId: "PmntVoid", lastUpdatedStamp: lib.one(P, {paymentId}).lastUpdatedStamp})
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        const kept = status()
        guard("Y")
        const row = () => call(S + "find#OrganizationSettlements", {organizationPartyId: c.org, otherOrganizationPartyId: d.org, currencyUomId: "USD"})
            .settlementRows[0]
        const open = row().dayClosed
        call("update#mantle.party.time.TimePeriod", {timePeriodId: month, isClosed: "Y"})
        const closed = row().dayClosed
        const refused = rejected(S + "reverse#OrganizationSettlement", {paymentId, reason: "Wrong bank"})
        call(S + "reverse#OrganizationSettlement", {paymentId, reason: "Wrong bank", reversalDate: ec.user.nowTimestamp})
        return {alone, kept, open, closed, refused, last: status()}
    },
    then({alone, kept, open, closed, refused, last}) {
        alone.includes("ORGANIZATION_DENIED") && kept === "PmntDelivered"
        !open && closed && refused.includes("PERIOD_CLOSED") && last === "PmntVoid"
    }
})
feature("a settlement and its reversal post on the day chosen in both books, whatever the zones of the organizations and the user", {
    when() {
        const {call, lib} = helper()
        const [c, d] = pair("DAYS")
        // the start of the user's day is the day before in Honolulu, and the start of Honolulu's is the same day in Tokyo
        for (const [f, settingValue] of [[c, "Pacific/Honolulu"], [d, "Asia/Tokyo"]])
            call("store#mantle.party.PartySetting", {partyId: f.org, partySettingTypeId: "OrganizationTimeZone", settingValue})
        const policy = ec.resource.script("component://mr-mantle/service/mantle/ledger/AccountingPolicy.js")
        const {addDays} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
        const day = addDays(c.day, -3), reversalDay = addDays(c.day, -2)
        owe(c, d, "12", {at: new Date(Number(c.timestamp) - 5 * DAY)})
        const {review, made} = settle(request(c, d, {effectiveDate: day}))
        call(S + "reverse#OrganizationSettlement", {paymentId: made.paymentId, reason: "Wrong bank", reversalDate: reversalDay})
        const days = reversal => lib.rows(T, {paymentId: made.paymentId}).filter(tx => !!tx.reverseOfAcctgTransId === reversal)
            .map(tx => policy.postingDay(tx)).join()
        return {day, reversalDay, previewed: review.ledgerPreview.map(side => side.accountingDateText).join(), posted: days(false), reversed: days(true)}
    },
    then({day, reversalDay, previewed, posted, reversed}) {
        previewed === [day, day].join()
        posted === [day, day].join()
        reversed === [reversalDay, reversalDay].join()
    }
})
feature("a delivered payment loaded without its movement is refused by its posting, and any later update completes its books", {
    when() {
        const {call, lib, rejected} = helper()
        const paymentId = "DUE_LOADED", book = {paymentId, organizationPartyId: a.org, direction: "receivable"}
        ec.entity.makeDataLoader().disableEntityEca(true).xmlText(`<entity-facade-xml type="test">
            <mantle.account.payment.Payment paymentId="${paymentId}" paymentTypeEnumId="PtInvoicePayment" statusId="PmntDelivered"
                    fromPartyId="${a.customer}" toPartyId="${a.org}" amount="9" amountUomId="USD" effectiveDate="${Number(a.timestamp)}"
                    paymentInstrumentEnumId="PiCash"/>
            <mantle.account.payment.PaymentOrganization paymentId="${paymentId}" organizationPartyId="${a.org}" direction="receivable"
                    statusId="PmntDelivered"/></entity-facade-xml>`).load()
        const post = "mantle.ledger.PaymentAutoPostServices.post#Payment"
        const refused = rejected(post, {paymentId})
        call("update#" + P, {paymentId, comments: "Checked", lastUpdatedStamp: lib.one(P, {paymentId}).lastUpdatedStamp})
        const {legRole} = lib.one(P + "Organization", book)
        call(post, {paymentId})
        return {refused, legRole, legs: lib.rows(P + "Leg", {paymentId}).map(leg => leg.legRole + String(leg.amount)),
            posted: lib.rows(T, {paymentId}).filter(tx => tx.isPosted === "Y").length}
    },
    then({refused, legRole, legs, posted}) {
        refused.includes("PAYMENT_BOOKS_INCOMPLETE")
        legRole === "incoming" && legs.join() === "incoming9" && posted === 1
    }
})
