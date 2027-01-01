// What two internal organizations owe each other, and the one net payment that settles it (R41). A payment applied to
// another seller's invoice leaves due to in the receiver's book and due from in the seller's, each naming the other (R26,
// ledger/GroupPosting.js). A settlement is a PtOrgSettlement payment from the one that owes to the other: each book clears
// its own due accounts against its cash, at what they were booked at, and takes the exchange difference itself.
// hemp: mr-mantle:process/MoveMoney
const {one, find, call, denied, reasonCode, pick, hash, ms, money, calendarDateText, bookDay, dayStartOf} = ec.resource.script(
    "component://mr-mantle/service/mantle/ledger/EntityLib.js"
)
const books = ec.resource.script("component://mr-mantle/service/mantle/account/PaymentOrganizations.js")
const currencies = ec.resource.script("component://mr-mantle/service/mantle/ledger/Currencies.js")
const policy = ec.resource.script("component://mr-mantle/service/mantle/ledger/AccountingPolicy.js")
const PAYMENT = "mantle.account.payment.Payment"
const TX = "mantle.ledger.transaction.AcctgTrans"
const DUE = "mantle.ledger.transaction.OrganizationDueSummary"
const pay = "mantle.account.PaymentServices."
const ledger = "mantle.ledger.LedgerServices."
const SETTLEMENT = "PtOrgSettlement"
const DUE_TYPES = ["GatDueToOrg", "GatDueFromOrg"]
// A settlement's own postings, which count at any date: what is paid is no longer owed, however far back the rest is read
const SETTLING = ["AttOutgoingPayment", "AttIncomingPayment"]
const zero = toDecimal(0)
const sum = (rows, value) => rows.reduce((total, row) => total.add(value(row)), zero)
const sign = value => value.compare(0)
const min = (a, b) => (a.compare(b) < 0 ? a : b)

// The entries of one book on its due accounts: an entry names its type, or its account does.
function dueQuery(organizationPartyId) {
    const cf = ec.entity.conditionFactory
    return find(DUE, {organizationPartyId, isPosted: "Y"}).condition(
        cf.makeCondition(
            [
                cf.makeCondition("glAccountTypeEnumId", "in", DUE_TYPES),
                cf.makeCondition(
                    [
                        cf.makeCondition("glAccountTypeEnumId", "is-null", null),
                        cf.makeCondition("accountTypeEnumId", "in", DUE_TYPES)
                    ],
                    "and"
                )
            ],
            "or"
        )
    )
}
// The end of a day in an organization's books, as the ledger's reports read it
function through(organizationPartyId, day) {
    const next = calendarDateText(Date.parse(day) + 86400000)
    return policy.accountingDateCondition({thruDate: dayStartOf(next, organizationPartyId), thruDay: next})
}
// Balances by other organization, currency and account, a debit positive: in the currency it was made in and in the book's
// base currency.
function balances(organizationPartyId, {otherPartyId, currencyUomId, condition} = {}) {
    let query = dueQuery(organizationPartyId)
    if (otherPartyId) query = query.condition("otherPartyId", otherPartyId)
    if (condition) query = query.condition(condition)
    for (const field of [
        "otherPartyId",
        "glAccountId",
        "glAccountTypeEnumId",
        "accountTypeEnumId",
        "debitCreditFlag",
        "amountUomId",
        "originalCurrencyUomId",
        "amount",
        "originalCurrencyAmount"
    ])
        query = query.selectField(field)
    const found = new Map()
    for (const row of query.list()) {
        const currency = row.originalCurrencyUomId || row.amountUomId
        if (currencyUomId && currency !== currencyUomId) continue
        const key = [row.otherPartyId || "", currency, row.glAccountId].join("|")
        if (!found.has(key))
            found.set(key, {
                otherPartyId: row.otherPartyId || null,
                currencyUomId: currency,
                glAccountId: row.glAccountId,
                glAccountTypeEnumId: row.glAccountTypeEnumId || row.accountTypeEnumId,
                original: zero,
                base: zero
            })
        const total = found.get(key),
            factor = row.debitCreditFlag === "D" ? 1 : -1
        const original = row.originalCurrencyUomId ? row.originalCurrencyAmount : row.amount
        total.original = total.original.add(toDecimal(original ?? 0).multiply(factor))
        total.base = total.base.add(toDecimal(row.amount ?? 0).multiply(factor))
    }
    return [...found.values()].sort((a, b) => a.glAccountId.localeCompare(b.glAccountId))
}
// What one book says the other organization owes it (negative: what it owes), now and, with a day, no more than through it
function book(organizationPartyId, otherPartyId, currencyUomId, thruDay = null) {
    const key = {otherPartyId, currencyUomId}
    const accounts = balances(organizationPartyId, key).filter(row => !row.original.isZero() || !row.base.isZero())
    const net = sum(accounts, row => row.original)
    let limit = net
    if (thruDay) {
        const cf = ec.entity.conditionFactory
        const before = through(organizationPartyId, thruDay)
        const settling = cf.makeCondition("acctgTransTypeEnumId", "in", SETTLING)
        const total = condition => sum(balances(organizationPartyId, {...key, condition}), row => row.original)
        limit = total(before)
            .add(total(settling))
            .subtract(total(cf.makeCondition([settling, before], "and")))
        limit = sign(limit) !== sign(net) ? zero : limit.abs().compare(net.abs()) < 0 ? limit : net
    }
    return {accounts, net, limit}
}
function authority(...organizationPartyIds) {
    for (const organizationPartyId of organizationPartyIds) call(pay + "check#InternalTransferAccess", {organizationPartyId})
}
// One organization at a time pays a pair's balance, whichever of the two asks
function lockOrganizations(...organizationPartyIds) {
    for (const partyId of [...organizationPartyIds].sort())
        find("mantle.party.Party", {partyId}).useCache(false).forNoKeyUpdate(true).one()
}
// Who owes whom, with both books agreeing on it
function standing({organizationPartyId, otherOrganizationPartyId, currencyUomId, thruDay}) {
    if (!otherOrganizationPartyId || organizationPartyId === otherOrganizationPartyId)
        denied("ORGANIZATIONS_DISTINCT", "Choose two different organizations")
    const mine = book(organizationPartyId, otherOrganizationPartyId, currencyUomId, thruDay)
    const theirs = book(otherOrganizationPartyId, organizationPartyId, currencyUomId, thruDay)
    if (!mine.net.add(theirs.net).isZero())
        denied(
            "DUE_BOOKS_DIFFER",
            "The two books disagree: " + String(mine.net.abs()) + " and " + String(theirs.net.abs()) + " " + currencyUomId
        )
    const due = min(mine.limit.abs(), theirs.limit.abs())
    if (due.isZero())
        denied("NOTHING_DUE", "Nothing is due between the two organizations in " + currencyUomId + " through that day")
    const owes = sign(mine.net) < 0
    return {
        due,
        fromPartyId: owes ? organizationPartyId : otherOrganizationPartyId,
        toPartyId: owes ? otherOrganizationPartyId : organizationPartyId,
        fromAccounts: (owes ? mine : theirs).accounts,
        toAccounts: (owes ? theirs : mine).accounts
    }
}
// The lines of one book: the balances against the net are cleared whole and the ones it consists of by the rest, each at its
// share of what it was booked at; then the cash at the day's rate, and the difference as this book's gain or loss.
function bookLines({
    organizationPartyId,
    accounts,
    amount,
    outgoing,
    currencyUomId,
    baseCurrencyUomId,
    rate,
    cashGlAccountId,
    asOfDate
}) {
    const side = outgoing ? -1 : 1
    const against = accounts.filter(row => sign(row.original) === -side),
        own = accounts.filter(row => sign(row.original) === side)
    let left = amount.add(sum(against, row => row.original.abs()))
    const lines = []
    const clear = (row, original) => {
        const whole = original.eq(row.original.abs())
        const base = whole
            ? row.base.abs()
            : money(row.base.abs().multiply(original).divide(row.original.abs(), 12, "HALF_UP"), baseCurrencyUomId)
        lines.push({
            ...pick(row, ["glAccountId", "glAccountTypeEnumId"]),
            debitCreditFlag: sign(row.original) > 0 ? "C" : "D",
            amount: base,
            original
        })
    }
    for (const row of against) clear(row, row.original.abs())
    for (const row of own) {
        const take = min(left, row.original.abs())
        if (sign(take) > 0) clear(row, take)
        left = left.subtract(take)
    }
    if (!left.isZero()) denied("DUE_CHANGED", "The balance between the two organizations changed; review the settlement again")
    lines.push({
        glAccountId: cashGlAccountId,
        glAccountTypeEnumId: one("mantle.ledger.account.GlAccount", {glAccountId: cashGlAccountId})?.glAccountTypeEnumId,
        debitCreditFlag: outgoing ? "C" : "D",
        amount: rate ? money(amount.multiply(rate), baseCurrencyUomId) : amount,
        original: amount,
        reconcileStatusId: "AterNot"
    })
    const difference = sum(lines, row => (row.debitCreditFlag === "D" ? row.amount : row.amount.negate()))
    if (!difference.isZero()) {
        const gain = sign(difference) > 0
        const glAccountTypeEnumId = gain ? "GatForExGain" : "GatForExLoss"
        const {glAccountId} = call(ledger + "get#DefaultGlAccountByType", {glAccountTypeEnumId, organizationPartyId, asOfDate})
        if (!glAccountId)
            denied("MAPPING_MISSING", "Map the exchange " + (gain ? "gain" : "loss") + " account of " + organizationPartyId)
        lines.push({
            glAccountId,
            glAccountTypeEnumId,
            debitCreditFlag: gain ? "C" : "D",
            amount: difference.abs(),
            original: zero,
            description: "Realized exchange " + (gain ? "gain" : "loss")
        })
    }
    return lines
}
const baseCurrency = organizationPartyId => {
    const {baseCurrencyUomId} = policy.preference(organizationPartyId)
    return baseCurrencyUomId || denied("ORGANIZATION_UNAVAILABLE", "Set up the accounting of " + organizationPartyId)
}
// The moment of a day chosen for both books, which each posts on the day it is in its own zone: the later of the day's two starts,
// so that it is the chosen day in both. A time stays as it is.
function momentOf(value, organizationPartyIds) {
    const {dateInput} = ec.resource.script("component://mr-mantle/service/mantle/account/PaymentSettlement.js")
    return new Date(Math.max(...organizationPartyIds.map(partyId => ms(dateInput(value, null, partyId).timestamp))))
}
// One side of the settlement as it posts: its book's day, rate and lines
function sidePlan(found, outgoing, {amount, currencyUomId, effectiveDate, cashGlAccountId}) {
    const organizationPartyId = outgoing ? found.fromPartyId : found.toPartyId
    const baseCurrencyUomId = baseCurrency(organizationPartyId)
    const day = bookDay(null, effectiveDate, organizationPartyId)
    const rate = baseCurrencyUomId === currencyUomId ? null : currencies.rateOn(currencyUomId, baseCurrencyUomId, day)
    if (baseCurrencyUomId !== currencyUomId && !rate)
        denied("RATE_MISSING", "No exchange rate from " + currencyUomId + " to " + baseCurrencyUomId + " on " + day)
    const lines = bookLines({
        organizationPartyId,
        accounts: outgoing ? found.fromAccounts : found.toAccounts,
        amount,
        outgoing,
        currencyUomId,
        baseCurrencyUomId,
        rate: rate?.rate,
        cashGlAccountId,
        asOfDate: effectiveDate
    })
    return {organizationPartyId, baseCurrencyUomId, accountingDateText: day, rate, lines}
}
// Checks a settlement and plans its postings; changes nothing. The caller has checked the authority in both organizations.
function plan(p) {
    const {organizationPartyId, otherOrganizationPartyId, currencyUomId, fromPaymentMethodId, toPaymentMethodId} = p
    authority(organizationPartyId, otherOrganizationPartyId)
    const effectiveDate = momentOf(p.effectiveDate || ec.user.nowTimestamp, [organizationPartyId, otherOrganizationPartyId])
    const thruDay = p.thruDate ? calendarDateText(p.thruDate) : null
    const found = standing({organizationPartyId, otherOrganizationPartyId, currencyUomId, thruDay})
    const amount = toDecimal(p.amount ?? found.due)
    if (sign(amount) <= 0) denied("AMOUNT_INVALID", "Enter a positive amount, or none to settle all that is due")
    if (!ec.l10n.roundCurrency(amount, currencyUomId).eq(amount))
        denied("CURRENCY_PRECISION", "The amount is finer than the currency")
    if (amount.compare(found.due) > 0)
        denied("AMOUNT_EXCEEDS_DUE", "Only " + String(found.due) + " " + currencyUomId + " is due between the two organizations")
    const referenceNumber = String(p.referenceNumber || "").trim(),
        reason = String(p.reason || "").trim()
    if (!referenceNumber || referenceNumber.length > 60 || !reason || reason.length > 255)
        denied("PAYMENT_EVIDENCE_REQUIRED", "Enter a reference of at most 60 characters and a reason")
    const methodOf = (owner, paymentMethodId, version) => {
        const {selectedRows} = call(pay + "find#InternalTransferMethods", {
            organizationPartyId: owner,
            currencyUomId,
            effectiveDate,
            selectedIdList: [paymentMethodId],
            pageSize: 1
        })
        const row = Array.from(selectedRows || []).find(found => found.paymentMethodId === paymentMethodId)
        if (!row) denied("PAYMENT_METHOD_UNAVAILABLE", "Choose a bank or cash method of " + owner + " active on the date")
        if (version && version !== row.version) denied("STALE_PAYMENT_METHOD", "A payment method changed; choose it again")
        const {glAccountId} = one("mantle.account.method.PaymentMethod", {paymentMethodId})
        if (!glAccountId) denied("TRANSFER_CASH_MAPPING_REQUIRED", "Both methods need a cash account")
        return {row, glAccountId}
    }
    const from = methodOf(found.fromPartyId, fromPaymentMethodId, p.fromMethodVersion),
        to = methodOf(found.toPartyId, toPaymentMethodId, p.toMethodVersion)
    const ledgerPreview = [
        [true, from],
        [false, to]
    ].map(([outgoing, method]) => {
        const side = sidePlan(found, outgoing, {amount, currencyUomId, effectiveDate, cashGlAccountId: method.glAccountId})
        return {
            leg: outgoing ? "outgoing" : "incoming",
            organizationPartyId: side.organizationPartyId,
            acctgTransTypeEnumId: outgoing ? "AttOutgoingPayment" : "AttIncomingPayment",
            accountingDateText: side.accountingDateText,
            currencyUomId: side.baseCurrencyUomId,
            lines: side.lines.map(row => ({...pick(row, ["glAccountId", "debitCreditFlag"]), amount: String(row.amount)}))
        }
    })
    const request = {
        organizationPartyId,
        otherOrganizationPartyId,
        currencyUomId,
        thruDate: thruDay,
        amount: String(amount),
        effectiveDate: ms(effectiveDate),
        fromPaymentMethodId,
        fromMethodVersion: from.row.version,
        toPaymentMethodId,
        toMethodVersion: to.row.version,
        referenceNumber,
        reason
    }
    const review = {
        ...request,
        fromOrganizationPartyId: found.fromPartyId,
        toOrganizationPartyId: found.toPartyId,
        dueAmount: String(found.due),
        remainingAmount: String(found.due.subtract(amount)),
        maskedMethods: {from: from.row, to: to.row},
        ledgerPreview
    }
    return {request, review, inputHash: hash({request, ledgerPreview, due: String(found.due)})}
}
function create(review) {
    const {fromOrganizationPartyId: fromPartyId, toOrganizationPartyId: toPartyId} = review
    const made = call(pay + "create#Payment", {
        paymentTypeEnumId: SETTLEMENT,
        statusId: "PmntDelivered",
        fromPartyId,
        toPartyId,
        paymentMethodId: review.fromPaymentMethodId,
        toPaymentMethodId: review.toPaymentMethodId,
        amount: review.amount,
        amountUomId: review.currencyUomId,
        effectiveDate: review.effectiveDate,
        paymentRefNum: review.referenceNumber,
        comments: review.reason
    })
    const legs = books.legs(made.paymentId)
    if (legs.length !== 2 || legs.some(leg => !leg.acctgTransId || one(TX, {acctgTransId: leg.acctgTransId}).isPosted !== "Y"))
        denied("SETTLEMENT_NOT_POSTED", "The settlement did not post in both books")
    for (const organizationPartyId of [fromPartyId, toPartyId])
        history(made.paymentId, organizationPartyId, "settle", null, "PmntDelivered", review.referenceNumber, review.reason)
    return {paymentId: made.paymentId, acctgTransIds: legs.map(leg => leg.acctgTransId)}
}
function history(paymentId, organizationPartyId, action, beforeStatusId, afterStatusId, referenceNumber, reason) {
    call("create#mantle.account.payment.PaymentLifecycleEvent", {
        organizationPartyId,
        paymentId,
        userId: ec.user.userId,
        action,
        beforeStatusId,
        afterStatusId,
        referenceNumber,
        reason,
        createdDate: ec.user.nowTimestamp
    })
}
// post#Payment's posting of a settlement: both books clear their balances as they stand now, or neither. Reversing the
// payment reverses these postings, which brings the balances back.
function post(payment) {
    const {paymentId, fromPartyId, toPartyId, amountUomId: currencyUomId, effectiveDate} = payment
    if (ec.user.userId) authority(fromPartyId, toPartyId)
    lockOrganizations(fromPartyId, toPartyId)
    const posting = ec.resource.script("component://mr-mantle/service/mantle/ledger/PaymentPosting.js")
    const existing = posting.cash(
        paymentId,
        Array.from(
            find(TX, {paymentId, reversedByAcctgTransId: null, reverseOfAcctgTransId: null})
                .condition("acctgTransTypeEnumId", "in", SETTLING)
                .useCache(false)
                .list()
        )
    )
    if (existing.from && existing.to) return posting.result(paymentId, existing, null, null)
    if (existing.from || existing.to) denied("POSTING_INCOMPLETE", "Reverse the settlement before posting it again")
    const found = standing({organizationPartyId: fromPartyId, otherOrganizationPartyId: toPartyId, currencyUomId})
    const amount = toDecimal(payment.amount)
    if (found.fromPartyId !== fromPartyId || amount.compare(found.due) > 0)
        denied("DUE_CHANGED", "The balance between the two organizations changed; review the settlement again")
    const made = [true, false].map(outgoing => {
        const role = outgoing ? "outgoing" : "incoming"
        const {legPaymentMethodId, organizationPartyId} = books.requireMovement(
            paymentId,
            outgoing ? fromPartyId : toPartyId,
            role
        )
        const method = legPaymentMethodId && one("mantle.account.method.PaymentMethod", {paymentMethodId: legPaymentMethodId})
        if (!method?.glAccountId) denied("TRANSFER_CASH_MAPPING_REQUIRED", "Both methods need a cash account")
        const side = sidePlan(found, outgoing, {amount, currencyUomId, effectiveDate, cashGlAccountId: method.glAccountId})
        // the rate is the payment's in this book, as any payment's
        const kept = side.rate && currencies.documentRate("payment", paymentId, organizationPartyId, null, true, role)
        const {acctgTransId} = call(ledger + "create#AcctgTrans", {
            acctgTransTypeEnumId: outgoing ? "AttOutgoingPayment" : "AttIncomingPayment",
            organizationPartyId,
            otherPartyId: outgoing ? toPartyId : fromPartyId,
            paymentId,
            transactionDate: effectiveDate,
            amountUomId: side.baseCurrencyUomId,
            ...(kept ? {...kept, originalCurrencyUomId: currencyUomId} : {})
        })
        for (const {original, ...line} of side.lines)
            call(ledger + "create#AcctgTransEntry", {acctgTransId, ...line, ...(kept ? {originalCurrencyAmount: original} : {})})
        call(ledger + "post#AcctgTrans", {acctgTransId})
        if (one(TX, {acctgTransId}).isPosted !== "Y") denied("SETTLEMENT_NOT_POSTED", "The settlement did not post in both books")
        return acctgTransId
    })
    posting.result(paymentId, existing, made[0], made[1])
}
// Voids a settlement: both books' postings are reversed and the balance is due again.
function reverse(p) {
    const named = one(PAYMENT, {paymentId: p.paymentId})
    if (!named || named.paymentTypeEnumId !== SETTLEMENT)
        denied("SETTLEMENT_UNAVAILABLE", "Choose a settlement between two organizations")
    const {paymentId, fromPartyId, toPartyId} = named
    authority(fromPartyId, toPartyId)
    const reason = String(p.reason || "").trim()
    if (!reason || reason.length > 4000) denied("PAYMENT_REASON_REQUIRED", "Enter a reason for the reversal")
    lockOrganizations(fromPartyId, toPartyId)
    const payment = find(PAYMENT, {paymentId}).useCache(false).forUpdate(true).one()
    if (payment.statusId === "PmntVoid") return {paymentId, alreadyReversed: true}
    if (!["PmntDelivered", "PmntConfirmed"].includes(payment.statusId))
        denied("PAYMENT_STATE_INVALID", "Only a delivered settlement can be reversed")
    if (books.hasMatch(paymentId)) denied("PAYMENT_RECONCILED", "A reconciled settlement needs a reconciliation correction first")
    const beforeStatusId = payment.statusId
    call("mantle.ledger.PaymentAutoPostServices.revert#PaymentPost", {
        paymentId,
        reversalDate: p.reversalDate ? momentOf(p.reversalDate, [fromPartyId, toPartyId]) : null
    })
    call("update#" + PAYMENT, {
        paymentId,
        statusId: "PmntVoid",
        lastUpdatedStamp: find(PAYMENT, {paymentId}).useCache(false).one().lastUpdatedStamp
    })
    for (const organizationPartyId of [fromPartyId, toPartyId])
        history(paymentId, organizationPartyId, "reverse", beforeStatusId, "PmntVoid", payment.paymentRefNum, reason)
    return {paymentId, alreadyReversed: false}
}
// Whether a settlement's own day refuses its reversal in either book, so the reversal needs another
function dayClosed({paymentId, effectiveDate}) {
    const guard = ec.resource.script("component://mr-mantle/service/mantle/ledger/PostingGuard.js")
    return guard.cashFindings(paymentId, {at: effectiveDate}).length > 0 || books.forPayment(paymentId).some(({organizationPartyId}) =>
        guard.fiscal(organizationPartyId, effectiveDate).findings.some(finding => finding.code === "PERIOD_CLOSED"))
}
// What a pair has due in a currency through a day, or why it cannot be settled, and its settlements, the latest first
function settlements({organizationPartyId, otherOrganizationPartyId, currencyUomId, thruDate}) {
    authority(organizationPartyId, otherOrganizationPartyId)
    const due = {}
    try {
        const found = standing({
            organizationPartyId,
            otherOrganizationPartyId,
            currencyUomId,
            thruDay: thruDate ? calendarDateText(thruDate) : null
        })
        Object.assign(due, {fromOrganizationPartyId: found.fromPartyId, toOrganizationPartyId: found.toPartyId, amount: found.due})
    } catch (error) {
        due.reasonCode = reasonCode(error)
        if (!["NOTHING_DUE", "DUE_BOOKS_DIFFER"].includes(due.reasonCode)) throw error
    }
    const pair = [organizationPartyId, otherOrganizationPartyId]
    const settlementRows = Array.from(
        find(PAYMENT, {paymentTypeEnumId: SETTLEMENT, amountUomId: currencyUomId})
            .condition("fromPartyId", "in", pair)
            .condition("toPartyId", "in", pair)
            .orderBy("-effectiveDate,-paymentId")
            .limit(100)
            .list()
    ).map(row => {
        const mayReverse = ["PmntDelivered", "PmntConfirmed"].includes(row.statusId) && !books.hasMatch(row.paymentId)
        return {
            mayReverse,
            dayClosed: mayReverse && dayClosed(row),
            ...pick(row, [
                "paymentId",
                "fromPartyId",
                "toPartyId",
                "amount",
                "amountUomId",
                "effectiveDate",
                "paymentRefNum",
                "statusId",
                "comments"
            ])
        }
    })
    return {due, settlementRows}
}
;({balances, through, plan, create, post, reverse, settlements, authority, lockOrganizations})
