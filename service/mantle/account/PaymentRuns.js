// Supplier payment runs (mantle.account.PaymentRunServices): a run selects an organization's due approved bills, is
// approved as a whole, then pays each supplier in its own transaction with one payment, and writes the bank file of its
// payments through Mantle's NACHA and Positive Pay services. Holds, balances, bank details and the approved selection
// are read again under lock when a supplier is paid.
// hemp: mr-mantle:process/RunPayments
const lib = ec.resource.script("component://mr-mantle/service/mantle/account/InvoiceWorkflowLib.js")
const {find, one, rows, call, probe, denied, has} = lib
const terms = ec.resource.script("component://mr-mantle/service/mantle/account/PaymentTerms.js")
const I = lib.invoiceEntity,
    R = "mantle.account.payment.PaymentRun",
    RI = "mantle.account.payment.PaymentRunItem",
    P = "mantle.account.payment.Payment",
    M = "mantle.account.method.PaymentMethod",
    services = "mantle.account.PaymentRunServices."
const instruments = ["PiAch", "PiCompanyCheck"]
const openRunStatuses = ["PrunDraft", "PrunApproved"]
const maxBills = 500
// generate#NachaFile's reason for a payment that a second person has not approved
const WAITS_APPROVAL = "it waits for another person's approval"
// People P15 (the user's call, impl-people §4, Nov 12, 2026): an employee's expense claim reserved for payroll is settled by its
// pay run (P27), never by a payment run; Expense.js names those of a list
const payrollReserved = ids =>
    ids.length ? ec.resource.script("component://mr-mantle/service/mantle/humanres/Expense.js").payrollReserved(ids) : []
// People P27 (F69, AC-23): a finalized pay run's obligations by invoice, and the payroll-origin projection
const obligationKinds = ids =>
    ids.length
        ? ec.resource.script("component://mr-mantle/service/mantle/humanres/PayrollObligations.js").obligationKinds(ids)
        : {}
const payrollOrigin = () => ec.resource.script("component://mr-mantle/service/mantle/account/PayrollOrigin.js")
const postingGuard = () => ec.resource.script("component://mr-mantle/service/mantle/ledger/PostingGuard.js")
// the run's approval on the one approval model (AakPaymentRun): its decision, its approved total and its void
const approvals = () => ec.resource.script("component://mr-mantle/service/mantle/account/InvoiceApprovals.js")
const waitingIds = payments =>
    ec.resource.script("component://mr-mantle/service/mantle/account/PaymentApprovals.js").waitingIds(payments)

// ---- Scope and values

const dayText = value => (value == null || value === "" ? null : lib.policy.calendarDateText(value))
// a day's start and today in the organization's zone
const startOf = (day, organizationPartyId) => lib.policy.dayStartOf(day, organizationPartyId)
const today = organizationPartyId => lib.policy.todayOf(organizationPartyId)
function readable() {
    if (!["PAYABLE_VIEW", "PAYMENT_VIEW", "ACCOUNTING_VIEW", "ACCOUNTING_ADMIN"].some(has))
        denied("PERMISSION_DENIED", "Payables or payment view authority is required")
}
// A run of an organization the user works in, with the permission given (none: a read); locked when asked. The
// organization itself is never locked here: the payments a run makes lock it in their own transactions.
function runScope(p, permission = null, lock = false) {
    let run = one(R, {paymentRunId: p.paymentRunId})
    if (!run) denied("RUN_UNAVAILABLE", "The payment run is not available")
    if (!permission) readable()
    lib.organization(run.organizationPartyId, permission)
    if (p.organizationPartyId && p.organizationPartyId !== run.organizationPartyId)
        denied("ORGANIZATION_DENIED", "The payment run belongs to another organization")
    if (lock) run = find(R, {paymentRunId: p.paymentRunId}).forUpdate(true).one()
    return run
}
// The organization's bank account a run pays from: its own, current and a bank account; for ACH with what a NACHA file
// needs (generate#NachaFile's file and batch header fields), so a run never pays into a file that cannot be written.
function bankMethod(organizationPartyId, paymentMethodId, ach = false) {
    const method = paymentMethodId && one(M, {paymentMethodId})
    if (!method || method.ownerPartyId !== organizationPartyId || !lib.policy.lib.active(method))
        denied("BANK_ACCOUNT_INVALID", "Choose a current bank account of the organization")
    const bank = one("mantle.account.method.BankAccount", {paymentMethodId})
    if (!bank) denied("BANK_ACCOUNT_INVALID", "Choose a current bank account of the organization")
    if (ach) {
        const missing = [
            ["nachaImmedDest", "immediate destination"],
            ["nachaImmedOrig", "immediate origin"],
            ["nachaCompanyId", "company ID"],
            ["nachaEntryDescription", "entry description"]
        ]
            .filter(([field]) => !bank[field])
            .map(([, label]) => label)
        if (!bank.nachaImmedDestName && !bank.bankName) missing.push("bank name")
        if (!bank.nachaCompanyName && !method.companyNameOnAccount) missing.push("company name")
        if (missing.length)
            denied("BANK_ACCOUNT_NACHA_MISSING", "The bank account is not set up for ACH files: " + missing.join(", "))
    }
    return method
}
// The last moment of a run's pay date in its organization's zone: an account it pays into has not ended by then.
function payDayEnd(run) {
    const nextDay = new Date(Date.parse(dayText(run.payDate) + "T00:00:00Z") + 86400000).toISOString().slice(0, 10)
    return new Date(lib.ms(startOf(nextDay, run.organizationPartyId)) - 1)
}
const activeUntil = (method, at) => lib.policy.lib.active(method) && (at == null || lib.policy.lib.active(method, at))
// A supplier's current bank account (the newest), or null; of a run, one that has not ended by its pay date (at). People P27
// (F69): a payroll payee's (a person paid net pay or a claim a pay run settled) payroll account first (purpose PmpPayroll), as
// payroll's own payments ask.
function supplierBank(supplierPartyId, payroll = false, at = null) {
    const methods = rows(M, {ownerPartyId: supplierPartyId, paymentMethodTypeEnumId: "PmtBankAccount"})
        .filter(row => activeUntil(row, at))
        .sort((a, b) => Number(b.fromDate || 0) - Number(a.fromDate || 0))
    if (payroll) methods.sort((a, b) => (b.purposeEnumId === "PmpPayroll" ? 1 : 0) - (a.purposeEnumId === "PmpPayroll" ? 1 : 0))
    return methods.find(row => one("mantle.account.method.BankAccount", {paymentMethodId: row.paymentMethodId})) || null
}
// Whether a run's items of a payee pay a payroll payee (supplierBank): one of their bills in the run is net pay or a claim.
const paysPayroll = (payeeRows, kinds) => payeeRows.some(row => ["PokNetPay", "PokClaim"].includes(kinds[row.invoiceId]))
function currentBank(run, item) {
    const method = item.toPaymentMethodId && one(M, {paymentMethodId: item.toPaymentMethodId})
    return !!method && method.ownerPartyId === item.supplierPartyId && activeUntil(method, payDayEnd(run))
}
// Whose account a payment may be debited from, or a refund paid back to: the payment's from party, and who may pay for its order part
// (OrderNotes.js payersOf), as a parent that pays a customer's order.
function payerIds(payment) {
    const {orderId, orderPartSeqId} = payment
    const parts = orderId ? rows("mantle.order.OrderPart", orderPartSeqId ? {orderId, orderPartSeqId} : {orderId}) : []
    return [payment.fromPartyId, ...parts.flatMap(part => Array.from(orderNotes().payersOf(part)))]
}
// Of the payments for a bank file of an account of the organization: those whose other party's account, paid into or debited, has ended
// by now or by the file's entry day, or is not that party's, as currentBank asks of a run's; a payer's and a refund's go by payerIds.
// Each with its reason, and a warning says what to do. One with no such account at all is for the file to name.
function endedAccounts(payments, organizationPartyId, entryDate) {
    const at = payDayEnd({payDate: entryDate, organizationPartyId})
    const day = lib.ms(at) > lib.ms(ec.user.nowTimestamp) ? at : null
    const ownerIds = (payment, isPaid) => {
        if (!isPaid) return payment.refundForPaymentId ? [payment.fromPartyId] : payerIds(payment)
        const original = payment.refundForPaymentId && one(P, {paymentId: payment.refundForPaymentId})
        return [payment.toPartyId, ...(original ? payerIds(original) : [])]
    }
    const left = new Map()
    for (const payment of Array.from(payments || [])) {
        const isPaid = payment.fromPartyId === organizationPartyId
        const method = one(M, {paymentMethodId: isPaid ? payment.toPaymentMethodId : payment.paymentMethodId})
        if (!method) continue
        const isCurrent = activeUntil(method, day)
        if (isCurrent && ownerIds(payment, isPaid).includes(method.ownerPartyId)) continue
        const party = isPaid ? "payee" : "payer"
        const hasNoOwner = isCurrent && !method.ownerPartyId
        const reason = "the " + party + "'s bank account " + (hasNoOwner ? "has no owner on record" : "has ended or is no longer theirs")
        const what = hasNoOwner ? "Record the owner of the account" : "Give each the " + party + "'s current account"
        left.set(reason, {what, ids: [...(left.get(reason)?.ids || []), payment.paymentId]})
    }
    for (const [reason, {what, ids}] of left)
        ec.message.addMessage(
            "Left out of the file, as " + reason + ": payments " + ids.join(", ") + ". " + what + " to send it in the next file",
            "warning"
        )
    return [...left].flatMap(([reason, {ids}]) => ids.map(paymentId => ({paymentId, reason})))
}
// The day a run's ACH file is entered: its pay date, or the next business day once that has come.
const entryDay = run =>
    dayText(run.payDate) > today(run.organizationPartyId)
        ? dayText(run.payDate)
        : call("mantle.work.EventServices.get#NextBusinessDay", {
              startDate: ec.user.nowTimestamp,
              workEffortCategoryIds: ["HolidayUsaBank"]
          }).nextDayDate
const items = (paymentRunId, conditions = {}) =>
    Array.from(find(RI, Object.assign({paymentRunId}, conditions)).orderBy("paymentRunItemSeqId").list())
const selectedItems = paymentRunId => items(paymentRunId, {isSelected: "Y"})
// What approval freezes: the bank, pay date and instrument, and each selected bill's amounts and supplier account.
function version(run) {
    return lib.hash({
        paymentMethodId: run.paymentMethodId,
        paymentInstrumentEnumId: run.paymentInstrumentEnumId,
        currencyUomId: run.currencyUomId,
        payDate: dayText(run.payDate),
        items: selectedItems(run.paymentRunId).map(row => [
            row.invoiceId,
            row.supplierPartyId,
            row.toPaymentMethodId || null,
            String(row.paymentAmount),
            String(row.discountAmount || 0)
        ])
    })
}
const total = list => list.reduce((sum, row) => sum.add(row.paymentAmount || 0), toDecimal(0))
// An approved run whose selection changes goes back to proposed, its approval voided with the reason (ApvVoided).
function voidApproval(run, reason) {
    if (run.statusId !== "PrunApproved") return false
    call("update#" + R, {paymentRunId: run.paymentRunId, statusId: "PrunDraft", statusId_changeReason: reason})
    approvals().runChanged(run, reason)
    return true
}
function editable(run) {
    if (!openRunStatuses.includes(run.statusId) || run.executeOperationKey)
        denied("RUN_CLOSED", "The payment run is executed or cancelled")
}

// ---- Create and select

function create(p) {
    const organizationPartyId = lib.organization(p.organizationPartyId, "PAYABLE_EDIT")
    if (!instruments.includes(p.paymentInstrumentEnumId)) denied("INSTRUMENT_INVALID", "Pay by ACH or by check")
    bankMethod(organizationPartyId, p.paymentMethodId, p.paymentInstrumentEnumId === "PiAch")
    const dueThroughDate = dayText(p.dueThroughDate),
        payDate = dayText(p.payDate)
    if (!dueThroughDate || !payDate) denied("RUN_DATES_REQUIRED", "Give the due-through date and the pay date")
    if (payDate < today(organizationPartyId)) denied("PAY_DATE_PAST", "The pay date is today or later")
    const baseCurrency = lib.policy.preference(organizationPartyId).baseCurrencyUomId
    if (p.currencyUomId && p.currencyUomId !== baseCurrency)
        denied("CURRENCY_MISMATCH", "A payment run pays in the organization's base currency")
    const made = call("create#" + R, {
        organizationPartyId,
        paymentMethodId: p.paymentMethodId,
        paymentInstrumentEnumId: p.paymentInstrumentEnumId,
        currencyUomId: baseCurrency,
        dueThroughDate,
        payDate,
        description: p.description || null,
        statusId: "PrunDraft",
        createdByUserId: ec.user.userId,
        createdDate: ec.user.nowTimestamp
    })
    approvals().contribute(R, made.paymentRunId, {creator: true})
    return Object.assign({paymentRunId: made.paymentRunId}, select({paymentRunId: made.paymentRunId}))
}
// The organization's approved bills open in the run's currency that are due through its date, or whose discount is open
// on the pay date; each is selected or left out with its reason. A bill the user left out stays left out.
// A user who changed the run's selection is its contributor (ApprovalContributor): none of them approves it (SEC-BOS-126).
function recordChange(run) {
    approvals().contribute(R, run.paymentRunId)
}
function select(p) {
    const run = runScope(p, "PAYABLE_EDIT", true)
    editable(run)
    voidApproval(run, "The selection changed")
    recordChange(run)
    const org = run.organizationPartyId,
        payDay = dayText(run.payDate),
        dueThrough = dayText(run.dueThroughDate),
        ach = run.paymentInstrumentEnumId === "PiAch"
    const bills = Array.from(
        find("mantle.account.invoice.InvoiceAndOrganization", {organizationPartyId: org, direction: "payable", statusId: "InvoiceApproved", currencyUomId: run.currencyUomId})
            .condition("invoiceTypeEnumId", "not-equals", "InvoiceCreditMemo")
            .condition("unpaidTotal", "greater", 0)
            .orderBy("dueDate,invoiceId")
            .limit(maxBills + 1)
            .list()
    )
    // an expense claim reserved for payroll is not a payment run's to pay until a finalized pay run settles it (P27); a
    // payroll-origin bill (a pay run's net pay or payee invoice) is paid only by a user who reads payroll (AC-23, PAYROLL_VIEW)
    const reserved = new Set(payrollReserved(bills.map(row => row.invoiceId)))
    if (reserved.size) bills.splice(0, bills.length, ...bills.filter(row => !reserved.has(row.invoiceId)))
    if (!payrollOrigin().canRead()) {
        const payroll = new Set(payrollOrigin().payrollInvoiceIds(bills.map(row => row.invoiceId)))
        if (payroll.size) bills.splice(0, bills.length, ...bills.filter(row => !payroll.has(row.invoiceId)))
    }
    const payrollKinds = obligationKinds(bills.map(row => row.invoiceId))
    // more than the cap: the first by due date are selected and the run says that more are due
    const truncated = bills.length > maxBills
    if (truncated) bills.length = maxBills
    const parties = Object.fromEntries(
        bills.length
            ? Array.from(
                  find("mantle.party.Party")
                      .condition("partyId", "in", [...new Set(bills.map(row => row.fromPartyId))])
                      .list()
              ).map(row => [row.partyId, row])
            : []
    )
    const visible = bills.filter(row => {
        const owner = parties[row.fromPartyId]?.privateOwnerUserId
        return row.fromPartyId !== org && (!owner || owner === ec.user.userId)
    })
    const payTime = startOf(payDay, org)
    const dueSchedules = terms.schedules(visible, payTime, org)
    const due = visible.filter(row => {
        const dueDay = dayText(row.dueDate)
        return !dueDay || dueDay <= dueThrough || dueSchedules[row.invoiceId].discountAvailable.compare(0) > 0
    })
    const ids = due.map(row => row.invoiceId)
    const holds = lib.openHolds(ids)
    const holdReasons = Object.fromEntries(
        rows("moqui.basic.Enumeration", {enumTypeId: "InvoiceHoldReason"}).map(row => [row.enumId, row.description])
    )
    const otherRuns = otherRunHolds(run.paymentRunId, ids)
    const userExcluded = Object.fromEntries(
        items(run.paymentRunId, {excludeReasonEnumId: "PrxUser"}).map(row => [row.invoiceId, row.excludeComment || ""])
    )
    for (const row of items(run.paymentRunId))
        call("delete#" + RI, {paymentRunId: row.paymentRunId, paymentRunItemSeqId: row.paymentRunItemSeqId})
    const banks = {}
    let selectedCount = 0,
        selectedTotal = toDecimal(0)
    due.forEach((bill, index) => {
        const schedule = dueSchedules[bill.invoiceId],
            unpaid = lib.totals(bill).unpaidTotal,
            discount = schedule.discountAvailable
        if (!(bill.fromPartyId in banks))
            banks[bill.fromPartyId] = supplierBank(
                bill.fromPartyId,
                paysPayroll(
                    due.filter(row => row.fromPartyId === bill.fromPartyId),
                    payrollKinds
                ),
                payDayEnd(run)
            )
        const bank = banks[bill.fromPartyId]
        let excludeReasonEnumId = null,
            excludeComment = null
        if (holds[bill.invoiceId]) {
            excludeReasonEnumId = "PrxHeld"
            excludeComment = holds[bill.invoiceId]
                .map(row => holdReasons[row.holdReasonEnumId] || row.holdReasonEnumId)
                .join(", ")
        } else if (otherRuns[bill.invoiceId]) {
            excludeReasonEnumId = "PrxInOtherRun"
            excludeComment = otherRuns[bill.invoiceId]
        } else if (ach && payrollKinds[bill.invoiceId] === "PokPayee") {
            // F69: an ACH file is PPD, a person's account; a payroll payee that is no person is paid by check or its own channel
            excludeReasonEnumId = "PrxPayeeChannel"
        } else if (ach && !bank) {
            excludeReasonEnumId = "PrxNoBankAccount"
        } else if (bill.invoiceId in userExcluded) {
            excludeReasonEnumId = "PrxUser"
            excludeComment = userExcluded[bill.invoiceId] || null
        }
        const paymentAmount = unpaid.subtract(discount)
        if (!excludeReasonEnumId) {
            selectedCount++
            selectedTotal = selectedTotal.add(paymentAmount)
        }
        call("create#" + RI, {
            paymentRunId: run.paymentRunId,
            paymentRunItemSeqId: String(index + 1).padStart(3, "0"),
            invoiceId: bill.invoiceId,
            supplierPartyId: bill.fromPartyId,
            toPaymentMethodId: ach && bank ? bank.paymentMethodId : null,
            dueDate: dayText(bill.dueDate),
            discountDate: discount.compare(0) > 0 ? schedule.discountDate : null,
            unpaidAmount: unpaid,
            discountAmount: discount,
            paymentAmount,
            isSelected: excludeReasonEnumId ? "N" : "Y",
            excludeReasonEnumId,
            excludeComment
        })
    })
    return {itemCount: due.length, selectedCount, excludedCount: due.length - selectedCount, selectedTotal, truncated}
}
// The bills another run holds, by invoice ID with the reason: selected in another open run and not paid there (a supplier
// that failed in an unfinished run releases its bills), or paid by another run's payment not yet applied and not
// declined, voided or cancelled. With paymentsOnly, the payments only.
function otherRunHolds(paymentRunId, ids, paymentsOnly = false) {
    const holds = {}
    if (!ids.length) return holds
    if (!paymentsOnly)
        for (const row of Array.from(
            find(RI, {isSelected: "Y"})
                .condition("invoiceId", "in", ids)
                .condition("paymentRunId", "not-equals", paymentRunId)
                .condition("paymentId", "is-null", null)
                .list()
        ))
            if (row.resultEnumId !== "PrrFailed" && openRunStatuses.includes(one(R, {paymentRunId: row.paymentRunId})?.statusId))
                holds[row.invoiceId] = "Run " + row.paymentRunId
    for (const row of Array.from(
        find(RI)
            .condition("invoiceId", "in", ids)
            .condition("paymentRunId", "not-equals", paymentRunId)
            .condition("paymentId", "is-not-null", null)
            .condition("resultEnumId", "not-in", ["PrrPaid", "PrrReturned"])
            .list()
    ))
        if (!["PmntDeclined", "PmntVoid", "PmntCancelled"].includes(one(P, {paymentId: row.paymentId})?.statusId))
            holds[row.invoiceId] = "Payment " + row.paymentId + " of run " + row.paymentRunId + " is not applied yet"
    return holds
}
// Put a bill in the run or leave it out. A held bill, one in another open run or one without the supplier's bank account
// for ACH is not put in.
function storeItem(p) {
    const run = runScope(p, "PAYABLE_EDIT", true)
    editable(run)
    const item = one(RI, {paymentRunId: run.paymentRunId, paymentRunItemSeqId: p.paymentRunItemSeqId})
    if (!item) denied("RUN_ITEM_UNAVAILABLE", "The bill is not in this run")
    const include = p.isSelected === "Y"
    if (include) {
        if (["PrxHeld", "PrxInOtherRun", "PrxNoBankAccount"].includes(item.excludeReasonEnumId))
            denied("RUN_ITEM_EXCLUDED", "This bill cannot be paid in the run: refresh the selection")
        lib.requireNotHeld(item.invoiceId)
        // another run took the bill since it was left out of this one
        const held = otherRunHolds(run.paymentRunId, [item.invoiceId])[item.invoiceId]
        if (held) denied("RUN_ITEM_IN_OTHER_RUN", "Bill " + item.invoiceId + " is held by another run: " + held)
    }
    if ((item.isSelected === "Y") === include) return {changed: false}
    voidApproval(run, "The selection changed")
    recordChange(one(R, {paymentRunId: run.paymentRunId}))
    call("update#" + RI, {
        paymentRunId: item.paymentRunId,
        paymentRunItemSeqId: item.paymentRunItemSeqId,
        isSelected: include ? "Y" : "N",
        excludeReasonEnumId: include ? null : "PrxUser",
        excludeComment: include ? null : p.excludeComment || null,
        isSelected_changeReason: p.excludeComment || null
    })
    return {changed: true}
}

// ---- Approval

function requestApproval(p) {
    const run = runScope(p, "PAYABLE_EDIT")
    if (run.statusId !== "PrunDraft") denied("STATE_TRANSITION_INVALID", "Only a proposed run is sent for approval")
    const selected = selectedItems(run.paymentRunId)
    if (!selected.length) denied("RUN_EMPTY", "Select at least one bill")
    return ec.resource.script("component://mr-mantle/service/mantle/account/Payables.js").execute("notify", {
        topic: "PaymentRunApproval",
        reason: "approval",
        permission: "PAYMENT_RUN_APPROVE",
        organizationPartyId: run.organizationPartyId,
        recordEntityName: R,
        recordId: run.paymentRunId,
        message: {
            paymentRunId: run.paymentRunId,
            organizationPartyId: run.organizationPartyId,
            amount: String(total(selected)),
            currencyUomId: run.currencyUomId
        }
    })
}
// Approve the run as it is: its total and the version of its selection, which execution checks. The run's creator
// approves it only when the organization allows self-approval, nor does a user who changed its selection (SEC-BOS-126).
function approve(p) {
    const run = runScope(p, "PAYMENT_RUN_APPROVE", true)
    lib.policy.revision(run, p.lastUpdatedStamp)
    if (run.statusId !== "PrunDraft") denied("STATE_TRANSITION_INVALID", "Only a proposed run is approved")
    const selected = selectedItems(run.paymentRunId)
    if (!selected.length) denied("RUN_EMPTY", "Select at least one bill")
    for (const item of selected) lib.requireNotHeld(item.invoiceId)
    const contribution = approvals().contributionOf(R, run.paymentRunId)
    const changed = contribution === "changer"
    const selfApproved = run.createdByUserId === ec.user.userId || !!contribution
    if (selfApproved && lib.policy.preference(run.organizationPartyId).allowAccountingSelfApproval !== "Y")
        denied(
            "SELF_APPROVAL_DENIED",
            changed && run.createdByUserId !== ec.user.userId
                ? "You changed this payment run's bills; another finance approver must approve it"
                : "Another finance approver must approve this payment run"
        )
    // approving a run, starting it, and each part of that called by itself, ask for a recent sign-in (mr-moqui
    // docs/security/Recent-Auth.md, "Money"): after who may not is told so
    UserSecurityChecks.assertRecentAuth()
    const approvedTotal = total(selected)
    // the user's decision of the run at its selection's version (the engine's revision of it), with its total; the run is
    // approved once every step its organization's rules ask is (a quorum, a second step), and waits for them till then
    const decided = approvals().approveRun(run, approvedTotal)
    if (!decided.complete) return {statusId: run.statusId, approvedTotal, isSelfApproved: selfApproved ? "Y" : "N", waiting: true}
    call("update#" + R, {paymentRunId: run.paymentRunId, statusId: "PrunApproved"})
    ec.resource.script("component://mr-mantle/service/mantle/account/Payables.js").execute("clearNotices", {
        topic: "PaymentRunApproval",
        recordEntityName: R,
        recordId: run.paymentRunId
    })
    return {statusId: "PrunApproved", approvedTotal, isSelfApproved: selfApproved ? "Y" : "N"}
}
// A payment method of a supplier changed (the update#BankAccount SECA and those beside it): each open ACH run that pays into an
// account that has ended by its pay date, or that is no longer the one the run would choose now (supplierBank), takes that one, and
// an approved run whose selected bills it changes goes back to proposed with the reason (D26). Another method's change, a card's, an
// account no bill of the run pays into, and a check run void nothing. Mantle moves a changed outside party's bank account to a
// new payment method, so the change is found by the supplier.
function voidRunApproval(p) {
    const method = p.paymentMethodId && one(M, {paymentMethodId: p.paymentMethodId})
    const supplierPartyId = p.supplierPartyId || method?.ownerPartyId
    if (!supplierPartyId || one("mantle.party.PartyRole", {partyId: supplierPartyId, roleTypeId: "OrgInternal"}))
        return {voidedRunIds: []}
    // the supplier's bills in open runs that are not executing
    const pending = Array.from(find(RI, {supplierPartyId}).condition("paymentId", "is-null", null).list()).filter(row => {
        const run = one(R, {paymentRunId: row.paymentRunId})
        return run?.paymentInstrumentEnumId === "PiAch" && openRunStatuses.includes(run.statusId) && !run.executeOperationKey
    })
    if (!pending.length) return {voidedRunIds: []}
    const payrollKinds = obligationKinds(pending.map(row => row.invoiceId))
    const runIds = [...new Set(pending.map(row => row.paymentRunId))].sort()
    const voidedRunIds = [],
        name = lib.partyNames([supplierPartyId])[supplierPartyId] || supplierPartyId
    for (const paymentRunId of runIds) {
        const run = find(R, {paymentRunId}).forUpdate(true).one()
        if (!run || !openRunStatuses.includes(run.statusId) || run.executeOperationKey) continue
        const mine = pending.filter(row => row.paymentRunId === paymentRunId)
        const toPaymentMethodId = supplierBank(supplierPartyId, paysPayroll(mine, payrollKinds), payDayEnd(run))?.paymentMethodId || null
        const changed = mine.filter(row => (row.toPaymentMethodId || null) !== toPaymentMethodId)
        if (changed.some(row => row.isSelected === "Y") && voidApproval(run, "Bank details of " + name + " changed"))
            voidedRunIds.push(paymentRunId)
        for (const item of changed)
            call("update#" + RI, {paymentRunId, paymentRunItemSeqId: item.paymentRunItemSeqId, toPaymentMethodId})
    }
    return {voidedRunIds}
}

// A payee merged into another (mantle.party.DuplicateServices merge#Parties; its preview with write false). An approved run pays whom
// and what account it was approved for, so it refuses the merge until it is done. In a run that is not approved yet the merged
// payee's bills are the kept one's, all into the account the run would choose for them now, as one payment pays them. A bill that
// failed counts too: a run that stopped pays it when it is resumed.
function mergePayee(toPartyId, fromPartyId, write = false) {
    const pending = rows(RI, {supplierPartyId: fromPartyId}).filter(
        row => !["PrrPaid", "PrrReturned"].includes(row.resultEnumId)
    )
    for (const paymentRunId of [...new Set(pending.map(row => row.paymentRunId))].sort()) {
        // locked for the write, so that nobody approves the run while its bills change
        const run = write ? find(R, {paymentRunId}).forUpdate(true).one() : one(R, {paymentRunId})
        const theirs = pending.filter(row => row.paymentRunId === paymentRunId)
        if (run?.statusId === "PrunApproved" && theirs.some(row => row.isSelected === "Y"))
            denied("PAYMENT_RUN_OPEN", "An approved payment run pays the contact to be merged. Finish that run before merging")
        if (!write || !openRunStatuses.includes(run?.statusId)) continue
        const mine = theirs.concat(items(paymentRunId, {supplierPartyId: toPartyId}))
        const kinds = obligationKinds(mine.map(row => row.invoiceId))
        const bank = run.paymentInstrumentEnumId === "PiAch" && supplierBank(toPartyId, paysPayroll(mine, kinds), payDayEnd(run))
        for (const {paymentRunItemSeqId} of run.statusId === "PrunApproved" ? theirs : mine)
            call("update#" + RI, {
                paymentRunId,
                paymentRunItemSeqId,
                supplierPartyId: toPartyId,
                toPaymentMethodId: (bank && bank.paymentMethodId) || null
            })
    }
}

// ---- Execution

function failMessage(error) {
    const code = lib.entityLib.reasonCode(error)
    const text = String(error?.message || error).split("\n")[0]
    return (code && !text.startsWith(code) ? code + ": " : "") + text.slice(0, 250)
}
// Execute an approved run under its operation key. A completed execution under the key is answered first from its
// operation record (PostingOperation, CX-POSTING); the run's claim (executeOperationKey) keeps one key on a run while it
// executes. Each supplier is paid in its own transaction (a failure is recorded on that supplier's bills and the others go
// on), the bank file is written and the ACH payments it delivered are applied. The run is executed only when every
// payment made is applied; otherwise it stays approved with the reason, and the same key resumes it where it stopped. A
// supplier already paid is never paid again. A pay date in the past is refused before anything is paid.
function execute(p) {
    const operationKey = String(p.operationKey || "")
    if (!operationKey || operationKey.length > 40)
        denied("OPERATION_KEY_REQUIRED", "An operation key of at most 40 characters is required")
    const run = runScope(p, "PAYMENT_EDIT")
    // EntityLib's operation: InvoiceWorkflowLib's locks the organization, which the payments lock in their own transactions
    const op = lib.entityLib.operation({operationKey}, "PaymentRunExecute", run.organizationPartyId, {
        paymentRunId: run.paymentRunId
    })
    if (lib.previous(op)) return Object.assign(result(run), {alreadyExecuted: true, complete: true})
    if (run.executeOperationKey && run.executeOperationKey !== operationKey)
        denied("RUN_EXECUTED", "The payment run is being or was executed")
    const stopped = needsNewFile(run)
    if (stopped) denied("BANK_FILE_CANCELLED", stopped)
    const late = dayText(run.payDate) < today(run.organizationPartyId)
    if (late && !run.executeOperationKey)
        denied("PAY_DATE_PAST", "The pay date has passed; refresh the selection with a new pay date")
    UserSecurityChecks.assertRecentAuth()
    // asked once: the last suppliers of a long run are paid as the first
    return UserSecurityChecks.recentAuthAnswered(() => executeConfirmed(run, op, operationKey, late, p))
}
function executeConfirmed(approved, op, operationKey, late, p) {
    let run = approved
    probe(services + "claim#RunExecution", {
        paymentRunId: run.paymentRunId,
        operationKey,
        lastUpdatedStamp: p.lastUpdatedStamp
    })
    const unpaid = () => selectedItems(run.paymentRunId).filter(row => !row.paymentId)
    const fail = (supplierPartyId, message) => {
        for (const item of unpaid().filter(row => row.supplierPartyId === supplierPartyId))
            probe("update#" + RI, {
                paymentRunId: item.paymentRunId,
                paymentRunItemSeqId: item.paymentRunItemSeqId,
                resultEnumId: "PrrFailed",
                resultMessage: message
            })
    }
    for (const supplierPartyId of [...new Set(unpaid().map(row => row.supplierPartyId))].sort()) {
        // resumed after its pay date: no new payment is made, so no discount is taken after its date
        if (late) {
            fail(supplierPartyId, "PAY_DATE_PAST: The pay date passed before this supplier was paid")
            continue
        }
        try {
            probe(services + "pay#RunSupplier", {paymentRunId: run.paymentRunId, supplierPartyId})
        } catch (error) {
            const message = failMessage(error)
            ec.logger.error("Payment run " + run.paymentRunId + " supplier " + supplierPartyId + ": " + message)
            fail(supplierPartyId, message)
        }
    }
    let fileError = null
    try {
        probe(services + "generate#RunFile", {paymentRunId: run.paymentRunId})
    } catch (error) {
        fileError = failMessage(error)
        ec.logger.error("Payment run " + run.paymentRunId + " bank file: " + fileError)
    }
    fileError = fileError || needsNewFile(run)
    releaseEnded(run, probe)
    run = find(R, {paymentRunId: run.paymentRunId}).forUpdate(true).one()
    if (run.statusId === "PrunExecuted") return Object.assign(result(run), {alreadyExecuted: true, complete: true})
    if (cancelledText(run)) leaveOutChanged(run)
    const waiting = selectedItems(run.paymentRunId).filter(row => row.paymentId && row.resultEnumId === "PrrSent")
    if (fileError || waiting.length) {
        const leftOut = leftOutPaymentIds(run)
        const unsent = waiting.filter(row => leftOut.includes(row.paymentId))
        const unapplied = waiting.filter(row => !leftOut.includes(row.paymentId))
        const executionMessage = [
            fileError && "The bank file was not written: " + fileError,
            !fileError &&
                unsent.length &&
                unsent.length +
                    " bills are of payments left out of the bank file: release the payments left out, resume this run and " +
                    "propose another for the bills",
            !fileError &&
                unapplied.length &&
                unapplied.length +
                    " bills are paid and not yet applied" +
                    (unapplied[0].resultMessage ? ": " + unapplied[0].resultMessage : "")
        ]
            .filter(Boolean)
            .join(". ")
        call("update#" + R, {paymentRunId: run.paymentRunId, executionMessage: executionMessage.slice(0, 255)})
        return Object.assign(result(one(R, {paymentRunId: run.paymentRunId})), {alreadyExecuted: false, complete: false})
    }
    call("update#" + R, {
        paymentRunId: run.paymentRunId,
        statusId: "PrunExecuted",
        executedByUserId: ec.user.userId,
        executedDate: ec.user.nowTimestamp,
        executionMessage: null
    })
    const out = result(one(R, {paymentRunId: run.paymentRunId}))
    lib.complete(op, R, run.paymentRunId, out)
    return Object.assign(out, {alreadyExecuted: false, complete: true})
}
// A payment the run made that ended before it was applied (cancelled, void or declined): its bills failed in this run and are free for
// another.
const endedStatuses = {PmntCancelled: "cancelled", PmntVoid: "voided", PmntDeclined: "declined"}
function releaseEnded(run, write) {
    for (const item of selectedItems(run.paymentRunId).filter(row => row.paymentId && row.resultEnumId === "PrrSent")) {
        const ended = endedStatuses[one(P, {paymentId: item.paymentId})?.statusId]
        if (ended)
            write("update#" + RI, {
                paymentRunId: item.paymentRunId,
                paymentRunItemSeqId: item.paymentRunItemSeqId,
                resultEnumId: "PrrFailed",
                resultMessage: "Payment " + item.paymentId + " was " + ended + "; propose another run for the bill"
            })
    }
}
// Whether a payment still pays into the account the run was approved with, which the supplier has not ended since and which does not
// end before the file is entered.
function paysApproved(run, item, payment) {
    if (payment.toPaymentMethodId !== item.toPaymentMethodId || !currentBank(run, item)) return false
    const method = one(M, {paymentMethodId: item.toPaymentMethodId})
    return method.thruDate == null || activeUntil(method, payDayEnd({...run, payDate: entryDay(run)}))
}
// Whether a payment is still one that a file of the run takes, as the file services ask: from the run's bank account, by its
// instrument, and dated by its pay date.
const isOfRunBank = (run, payment) =>
    payment.paymentMethodId === run.paymentMethodId && payment.paymentInstrumentEnumId === run.paymentInstrumentEnumId
const fitsRunFile = (run, payment) =>
    isOfRunBank(run, payment) &&
    payment.effectiveDate != null &&
    lib.ms(payment.effectiveDate) <= lib.ms(payDayEnd(run))
const FILE = "mantle.account.method.PaymentMethodFile"
const runFileOf = run => (run.paymentMethodFileId ? one(FILE, {paymentMethodFileId: run.paymentMethodFileId}) : null)
// The id of the bank file a run has: one that was cancelled is none.
function writtenFileId(run) {
    const found = runFileOf(run)
    return found && found.isCancelled !== "Y" ? found.paymentMethodFileId : null
}
// That the run's bank file was cancelled, by whom and when, or null. It may have been to stop its payments, so only writeNewFile
// writes another.
function cancelledText(run) {
    const found = runFileOf(run)
    if (found?.isCancelled !== "Y") return null
    const key = {changedEntityName: FILE, changedFieldName: "isCancelled", pkPrimaryValue: found.paymentMethodFileId}
    const change = Array.from(find("moqui.entity.EntityAuditLog", key).orderBy("-changedDate").limit(1).list())[0]
    const user = change?.changedByUserId && one("moqui.security.UserAccount", {userId: change.changedByUserId})
    return (
        "The bank file of this run was cancelled" +
        (user ? " by " + (user.userFullName || user.username) : "") +
        (change ? " on " + lib.policy.dateText(change.changedDate) : "")
    )
}
const legsOf = paymentId =>
    ec.resource.script("component://mr-mantle/service/mantle/account/PaymentOrganizations.js").legs(paymentId)
const inFile = paymentId => legsOf(paymentId).some(row => row.paymentMethodFileId)
const paidPayments = list =>
    [...new Set(list.map(row => row.paymentId).filter(Boolean))].sort().map(paymentId => one(P, {paymentId})).filter(Boolean)
// The payments that a new bank file would hold in place of the run's cancelled one: ACH open again and still to the approved account,
// or checks for Positive Pay, each in no file and as a file of the run takes it (fitsRunFile).
function newFilePayments(run) {
    if (!cancelledText(run)) return []
    const ach = run.paymentInstrumentEnumId === "PiAch"
    const paid = selectedItems(run.paymentRunId).filter(row => row.paymentId)
    const open = paidPayments(paid).filter(
        payment =>
            payment.statusId === (ach ? "PmntAuthorized" : "PmntDelivered") &&
            !inFile(payment.paymentId) &&
            fitsRunFile(run, payment) &&
            (!ach || paid.filter(row => row.paymentId === payment.paymentId).every(item => paysApproved(run, item, payment)))
    )
    const waiting = ach ? waitingIds(open) : []
    return open.filter(payment => !waiting.includes(payment.paymentId))
}
const paymentsTotal = payments => payments.reduce((sum, payment) => sum.add(payment.amount || 0), toDecimal(0))
// Why the run has no bank file for payments it made, where its file was cancelled, with the way on; or null.
const needsNewFile = run =>
    newFilePayments(run).length
        ? cancelledText(run) + ". Write a new bank file, by who may both execute and approve payment runs, then resume the run"
        : null
// Which of the payments of these bills, of a run executed or being executed, the bank was never told to pay: ACH authorized and in no
// bank file. Those to release (releaseLeftOut) are named as such. Null for none.
function unsentText(run, list) {
    if (run.paymentInstrumentEnumId !== "PiAch" || !run.executeOperationKey) return null
    const leftOut = leftOutPaymentIds(run)
    const ids = paidPayments(list)
        .filter(payment => payment.statusId === "PmntAuthorized" && !leftOut.includes(payment.paymentId) && !inFile(payment.paymentId))
        .map(payment => payment.paymentId)
    if (!ids.length) return null
    return ids.length + " payments are in no bank file: " + ids.slice(0, 10).join(", ") + (ids.length > 10 ? " and others" : "")
}
const lifecycle = () => ec.resource.script("component://mr-mantle/service/mantle/account/PaymentLifecycle.js")
// The payments of a run being executed that its bank file leaves out, or left out when it was written: authorized, in no bank file,
// never sent to a gateway, not posted and not applied. Nothing sends them any more, so they are released (releaseLeftOut). One of a
// cancelled file keeps its posting and what it pays, and goes in the run's next file.
function leftOutPaymentIds(run, lock = false) {
    if (run.paymentInstrumentEnumId !== "PiAch" || run.statusId !== "PrunApproved" || !run.executeOperationKey) return []
    const {notSentReason} = lifecycle()
    const isWritten = !!writtenFileId(run)
    const paid = selectedItems(run.paymentRunId).filter(row => row.paymentId)
    return [...new Set(paid.map(row => row.paymentId))].sort().filter(paymentId => {
        const payment = find(P, {paymentId}).forUpdate(lock).one()
        const mine = paid.filter(row => row.paymentId === paymentId)
        if (payment?.statusId !== "PmntAuthorized" || mine.some(row => row.resultEnumId !== "PrrSent")) return false
        if (inFile(paymentId) || notSentReason(paymentId)) return false
        if (isWritten || !fitsRunFile(run, payment)) return true
        return mine.some(item => !paysApproved(run, item, payment)) || waitingIds([payment]).length > 0
    })
}
// Cancel the payments left out of the run's bank file, which frees their bills for another run; the execution is then resumed to
// finish the run. Payroll's as the run's file asks (requireFileReader).
function releaseLeftOut(p) {
    const run = runScope(p, "PAYMENT_EDIT", true)
    requireFileReader(run)
    const paymentIds = leftOutPaymentIds(run, true)
    if (!paymentIds.length) denied("NOTHING_LEFT_OUT", "No payment of this run is left out of its bank file")
    const {cancelAuthorized} = lifecycle()
    for (const paymentId of paymentIds)
        cancelAuthorized({
            paymentId,
            organizationPartyId: run.organizationPartyId,
            reason: "Left out of the bank file of payment run " + run.paymentRunId
        })
    releaseEnded(run, call)
    call("update#" + R, {
        paymentRunId: run.paymentRunId,
        executionMessage: "The payments left out of the bank file were cancelled; resume the execution to finish the run"
    })
    return {releasedPaymentIds: paymentIds}
}
// Of the payments given, those of a run that is not finished, other than the one named: that run writes its own bank file. One of a
// cancelled file that was given the supplier's current account since, or that no file of the run takes any more (fitsRunFile), is not
// the run's to send.
function unfinishedRunPaymentIds(payments, paymentRunId = null) {
    const paymentIds = Array.from(payments || [], row => row.paymentId)
    if (!paymentIds.length) return []
    const given = Object.fromEntries(Array.from(payments, row => [row.paymentId, row]))
    const isGivenAnother = (run, item) => {
        const payment = given[item.paymentId], {toPaymentMethodId} = payment
        const isRedirected =
            toPaymentMethodId !== item.toPaymentMethodId && currentBank(run, {supplierPartyId: item.supplierPartyId, toPaymentMethodId})
        return (isRedirected || !fitsRunFile(run, payment)) && !!lifecycle().notSentReason(item.paymentId)
    }
    const held = Array.from(find(RI, {isSelected: "Y"}).condition("paymentId", "in", paymentIds).list()).filter(row => {
        const run = row.paymentRunId === paymentRunId ? null : one(R, {paymentRunId: row.paymentRunId})
        return !!run && openRunStatuses.includes(run.statusId) && !isGivenAnother(run, row)
    })
    return [...new Set(held.map(row => row.paymentId))].sort()
}
// The payments given, which are in no file, without those that the new file of a run's cancelled one would hold (newFilePayments), of any
// run but the one named: an approver ended that file, so only the run writes them another (writeNewFile). Those that no file of the run
// takes any more go in one that an approver makes, so a job (isJob) leaves out every payment of a run whose file was cancelled, also once
// the run has its new one: it was sent, so it stands in the books. A warning names each such run and its payments.
function withoutCancelledFiles(payments, paymentRunId = null, isJob = false) {
    const paymentIds = Array.from(payments || [], row => row.paymentId)
    if (!paymentIds.length) return payments
    const items = Array.from(find(RI, {isSelected: "Y"}).condition("paymentId", "in", paymentIds).list())
    const held = []
    for (const runId of [...new Set(items.map(row => row.paymentRunId))].sort()) {
        const run = runId === paymentRunId ? null : one(R, {paymentRunId: runId})
        if (!run) continue
        const ids = newFilePayments(run).map(payment => payment.paymentId).filter(paymentId => paymentIds.includes(paymentId))
        const wasStopped = paymentId => !!cancelledText(run) || !!lifecycle().notSentReason(paymentId)
        const others = isJob && run.paymentMethodFileId
            ? [...new Set(items.filter(row => row.paymentRunId === runId).map(row => row.paymentId))]
                  .filter(paymentId => !ids.includes(paymentId) && wasStopped(paymentId)).sort()
            : []
        const says = "Left out of the file, as the bank file of payment run " + runId + " was cancelled: payments "
        if (ids.length) ec.message.addMessage(says + ids.join(", ") + ". Write a new bank file on that run to send them", "warning")
        if (others.length)
            ec.message.addMessage(
                says + others.join(", ") + ". Someone who approves payment runs sends them in a file made on the bank account's page",
                "warning"
            )
        held.push(...ids, ...others)
    }
    return held.length ? Array.from(payments).filter(row => !held.includes(row.paymentId)) : payments
}
// Claim an approved run for execution, in its own transaction: the approved selection must be the run's now.
function claim(p) {
    const run = runScope(p, "PAYMENT_EDIT", true)
    if (run.executeOperationKey === p.operationKey && run.statusId === "PrunApproved") return {}
    if (run.statusId !== "PrunApproved" || run.executeOperationKey) denied("RUN_NOT_APPROVED", "Only an approved run is executed")
    if (p.lastUpdatedStamp != null && p.lastUpdatedStamp !== "") lib.policy.revision(run, p.lastUpdatedStamp)
    if (!approvals().runHolds(run)) denied("RUN_CHANGED", "The run changed after its approval; approve it again")
    UserSecurityChecks.assertRecentAuth()
    call("update#" + R, {paymentRunId: run.paymentRunId, executeOperationKey: p.operationKey})
    return {}
}
// How many of the run's bills are of payments left out of its bank file.
function leftOutCount(run, list) {
    const leftOut = leftOutPaymentIds(run)
    return list.filter(row => leftOut.includes(row.paymentId)).length
}
function result(run) {
    const list = items(run.paymentRunId, {isSelected: "Y"})
    const count = enumId => list.filter(row => row.resultEnumId === enumId).length
    return {
        statusId: run.statusId,
        paymentIdList: [...new Set(list.map(row => row.paymentId).filter(Boolean))],
        paidCount: count("PrrPaid"),
        sentCount: count("PrrSent"),
        failedCount: count("PrrFailed"),
        waitingCount: count("PrrSent"),
        leftOutCount: leftOutCount(run, list),
        unsentText: unsentText(run, readsFile(run) ? list : payrollOrigin().maskRows(list).rows),
        paymentMethodFileId: writtenFileId(run),
        executionMessage: run.executionMessage || null
    }
}
// Pay one supplier's selected bills of an executing run with one payment, in the caller's (new) transaction: the bills
// locked and their holds, status, balances, discounts and the supplier's bank account read again. A check is numbered,
// delivered and applied now; an ACH payment is authorized for the bank file and applied when the file delivers it.
function paySupplier(p) {
    // the run is locked first: a concurrent execution under the same key waits here, then finds the supplier paid
    const run = runScope(p, "PAYMENT_EDIT", true)
    if (run.statusId !== "PrunApproved" || !run.executeOperationKey)
        denied("RUN_NOT_EXECUTING", "The payment run is not being executed")
    const list = selectedItems(run.paymentRunId).filter(row => row.supplierPartyId === p.supplierPartyId && !row.paymentId)
    if (!list.length) return {}
    UserSecurityChecks.assertRecentAuth()
    const ach = run.paymentInstrumentEnumId === "PiAch",
        payTime = startOf(dayText(run.payDate), run.organizationPartyId)
    bankMethod(run.organizationPartyId, run.paymentMethodId, ach)
    const bills = Object.fromEntries(
        Array.from(
            find(I)
                .condition(
                    "invoiceId",
                    "in",
                    list.map(row => row.invoiceId)
                )
                .orderBy("invoiceId")
                .forUpdate(true)
                .list()
        ).map(row => [row.invoiceId, row])
    )
    const elsewhere = otherRunHolds(run.paymentRunId, Object.keys(bills), true)
    const reserved = payrollReserved(Object.keys(bills))
    for (const item of list) {
        const books = ec.resource.script("component://mr-mantle/service/mantle/account/InvoiceOrganizations.js")
        const side = books.side(item.invoiceId, run.organizationPartyId, "payable")
        const bill = side && bills[item.invoiceId] && books.project(bills[item.invoiceId], side)
        lib.requireNotHeld(item.invoiceId)
        if (elsewhere[item.invoiceId])
            denied("RUN_ITEM_IN_OTHER_RUN", "Bill " + item.invoiceId + ": " + elsewhere[item.invoiceId])
        if (!bill || bill.statusId !== "InvoiceApproved")
            denied("BILL_STATE_CHANGED", "Bill " + item.invoiceId + " is no longer approved")
        if (reserved.includes(item.invoiceId))
            denied("BILL_RESERVED", "Bill " + item.invoiceId + " is an expense claim reserved for payroll")
        if (!lib.totals(bill).unpaidTotal.eq(item.unpaidAmount))
            denied("BALANCE_CHANGED", "The open amount of bill " + item.invoiceId + " changed")
        if (
            toDecimal(item.discountAmount || 0).compare(0) > 0 &&
            terms.schedule(bill, payTime).discountAvailable.compare(item.discountAmount) < 0
        )
            denied("DISCOUNT_NOT_AVAILABLE", "The discount on bill " + item.invoiceId + " is no longer available")
        if (ach && !currentBank(run, item)) denied("BANK_DETAILS_CHANGED", "The supplier's bank details changed; refresh the run")
    }
    // People P27 (F69, AC-23): payroll bills are a reader of payroll's to pay; the payment's type comes from the bills' invoice
    // type, as create#InvoicePayment takes it (a payroll invoice's PtPayrollPayment, which the projection keeps to PAYROLL_VIEW)
    if (!payrollOrigin().canRead() && payrollOrigin().payrollInvoiceIds(Object.keys(bills)).length)
        denied("PAYROLL_VIEW_REQUIRED", "Paying payroll needs PAYROLL_VIEW")
    const paymentTypes = [
        ...new Set(
            Object.values(bills).map(
                bill => one("moqui.basic.Enumeration", {enumId: bill.invoiceTypeEnumId})?.relatedEnumId || "PtInvoicePayment"
            )
        )
    ]
    const paymentTypeEnumId = paymentTypes.includes("PtPayrollPayment")
        ? "PtPayrollPayment"
        : paymentTypes.length === 1
          ? paymentTypes[0]
          : "PtInvoicePayment"
    const amount = total(list)
    const payment = call("mantle.account.PaymentServices.create#Payment", {
        paymentTypeEnumId,
        fromPartyId: run.organizationPartyId,
        toPartyId: p.supplierPartyId,
        amount,
        amountUomId: run.currencyUomId,
        paymentMethodId: run.paymentMethodId,
        toPaymentMethodId: ach ? list[0].toPaymentMethodId : null,
        paymentInstrumentEnumId: run.paymentInstrumentEnumId,
        effectiveDate: payTime,
        statusId: ach ? "PmntAuthorized" : "PmntPromised",
        comments: "Payment run " + run.paymentRunId
    })
    if (ach) requireDeliverable(run, payment.paymentId)
    for (const item of list)
        call("update#" + RI, {
            paymentRunId: item.paymentRunId,
            paymentRunItemSeqId: item.paymentRunItemSeqId,
            paymentId: payment.paymentId,
            resultEnumId: "PrrSent",
            resultMessage: null
        })
    if (!ach) {
        call("mantle.account.PaymentServices.assign#BankAccountCheckNumber", {paymentId: payment.paymentId})
        call("update#" + P, {paymentId: payment.paymentId, statusId: "PmntDelivered"})
        applyItems(run, payment.paymentId)
    }
    return {paymentId: payment.paymentId}
}
// The bank file delivers its payments together, so what would refuse the posting of one, in the organization's books or in those of a
// supplier that is a company of ours, is asked as that supplier is paid: the others go on
function requireDeliverable(run, paymentId) {
    const {partyName} = lib.entityLib
    const {unmappedFindings} = ec.resource.script("component://mr-mantle/service/mantle/ledger/PaymentPosting.js")
    const findings = postingGuard().cashFindings(paymentId).concat(unmappedFindings(paymentId))
    const whose = ({organizationPartyId: id}) => (id === run.organizationPartyId ? "" : " (in the books of " + partyName(id) + ")")
    if (findings.length) denied(findings[0].code, findings.map(row => row.message + whose(row)).join("; "))
}
// Apply a delivered run payment to its bills: each bill's discount first, as a prompt-payment credit on the discount
// account, then the payment.
function applyItems(run, paymentId) {
    const payTime = startOf(dayText(run.payDate), run.organizationPartyId)
    for (const item of items(run.paymentRunId, {paymentId}).filter(row => row.resultEnumId !== "PrrPaid")) {
        let discountInvoiceId = item.discountInvoiceId || null
        if (!discountInvoiceId && toDecimal(item.discountAmount || 0).compare(0) > 0)
            discountInvoiceId = takeDiscount(run, item, payTime)
        const applied = call("mantle.account.PaymentServices.apply#InvoicePayment", {
            paymentId,
            invoiceId: item.invoiceId,
            organizationPartyId: run.organizationPartyId,
            direction: "payable",
            amount: item.paymentAmount,
            appliedDate: payTime
        })
        if (!toDecimal(applied.amountApplied ?? 0).eq(item.paymentAmount))
            denied("APPLICATION_AMOUNT_MISMATCH", "Bill " + item.invoiceId + " was not paid the run's amount")
        call("update#" + RI, {
            paymentRunId: item.paymentRunId,
            paymentRunItemSeqId: item.paymentRunItemSeqId,
            discountInvoiceId,
            resultEnumId: "PrrPaid",
            resultMessage: null
        })
    }
}
// The discount a run takes: the prompt-payment discount the bill's due schedule offers on the pay date, a credit memo the
// organization issues against the bill through create#InvoiceCreditMemo (linkToOriginal, promptDiscount: on the discount
// account, within the bill's credits, finalized with no approval step), applied to the bill.
function takeDiscount(run, item, payTime) {
    const credit = call("mantle.account.InvoiceServices.create#InvoiceCreditMemo", {
        originalInvoiceId: item.invoiceId,
        organizationPartyId: run.organizationPartyId,
        linkToOriginal: true,
        promptDiscount: true,
        invoiceDate: payTime,
        amount: item.discountAmount,
        description: "Prompt payment discount, payment run " + run.paymentRunId
    })
    call("mantle.account.PaymentServices.apply#InvoiceToInvoice", {
        invoiceId: credit.invoiceId,
        toInvoiceId: item.invoiceId,
        amount: item.discountAmount,
        appliedDate: payTime
    })
    return credit.invoiceId
}
// SEC-BOS-93: a run's bank file names each payee with their account and amount, so a run with a payroll item (a payroll-origin
// bill or payment, PayrollOrigin.js) has its file read, made and delivered only by a reader of payroll's (PAYROLL_VIEW), as
// paying it needs; getRun folds those items for anyone else.
function readsFile(run) {
    if (payrollOrigin().canRead()) return true
    const all = items(run.paymentRunId)
    return (
        !payrollOrigin().payrollInvoiceIds(all.map(row => row.invoiceId)).length &&
        !payrollOrigin().payrollPaymentIds(all.map(row => row.paymentId)).length
    )
}
function requireFileReader(run) {
    if (!readsFile(run)) denied("PAYROLL_VIEW_REQUIRED", "The bank file of a run that pays payroll needs PAYROLL_VIEW")
}
// The run's bank file: the one written before, else a new one of the run's payments (write#RunFile, in its own
// transaction, since delivering the payments posts them); then the ACH payments it delivered are applied, each supplier
// on its own. Asking again gives the same file.
function generateFile(p) {
    let run = runScope(p, "PAYMENT_EDIT")
    requireFileReader(run)
    if (!run.executeOperationKey) denied("RUN_NOT_EXECUTED", "Execute the run first")
    const paymentIdList = [
        ...new Set(
            selectedItems(run.paymentRunId)
                .map(row => row.paymentId)
                .filter(Boolean)
        )
    ]
    const ach = run.paymentInstrumentEnumId === "PiAch"
    // one that was cancelled is written again only as its own action (writeNewFile)
    if (paymentIdList.length && !run.paymentMethodFileId) {
        probe(services + "write#RunFile", {paymentRunId: run.paymentRunId})
        run = one(R, {paymentRunId: run.paymentRunId})
    }
    if (ach)
        for (const paymentId of paymentIdList) {
            const payment = one(P, {paymentId})
            if (!["PmntDelivered", "PmntConfirmed"].includes(payment.statusId)) continue
            try {
                probe(services + "apply#RunPayment", {paymentRunId: run.paymentRunId, paymentId})
            } catch (error) {
                const message = failMessage(error)
                ec.logger.error("Payment run " + run.paymentRunId + " payment " + paymentId + ": " + message)
                for (const item of items(run.paymentRunId, {paymentId}).filter(row => row.resultEnumId !== "PrrPaid"))
                    probe("update#" + RI, {
                        paymentRunId: item.paymentRunId,
                        paymentRunItemSeqId: item.paymentRunItemSeqId,
                        resultMessage: "Sent, not applied: " + message
                    })
            }
        }
    return file(run)
}
// Say on the bills of a payment why it is left out of the bank file, and what to do.
function leaveOut(run, paymentId, reason, next) {
    // one of a cancelled file is posted: it is not released, and goes in a file from the bank account, with the account it is given
    const put = {
        [DATED_LATER]: "Put payment " + paymentId + " in a file from the bank account once its date has come",
        [OTHER_METHOD]: "Put payment " + paymentId + " in a file from the bank account"
    }
    const then = lifecycle().notSentReason(paymentId)
        ? put[reason] || "Give payment " + paymentId + " the supplier's current account and put it in a file from the bank account"
        : next
    for (const item of selectedItems(run.paymentRunId).filter(row => row.paymentId === paymentId))
        call("update#" + RI, {
            paymentRunId: item.paymentRunId,
            paymentRunItemSeqId: item.paymentRunItemSeqId,
            resultMessage: ("Not in the bank file: " + reason.slice(0, 120) + ". " + then).slice(0, 255)
        })
}
const releaseThem = "Release the payments left out, resume this run and propose another for the bill"
const DATED_LATER = "its date is after the run's pay date"
const OTHER_METHOD = "its bank account or method is not the run's"
// Leave out the ACH payments that no longer pay into the account the run was approved with, or that no file of the run takes any more
// (fitsRunFile); answers their ids.
function leaveOutChanged(run) {
    if (run.paymentInstrumentEnumId !== "PiAch") return []
    const reasons = new Map()
    for (const item of selectedItems(run.paymentRunId).filter(row => row.paymentId)) {
        const payment = find(P, {paymentId: item.paymentId}).forUpdate(true).one()
        if (payment.statusId !== "PmntAuthorized" || inFile(item.paymentId)) continue
        if (!paysApproved(run, item, payment)) reasons.set(item.paymentId, "the supplier's bank account is not the one approved")
        else if (!fitsRunFile(run, payment) && !reasons.has(item.paymentId))
            reasons.set(item.paymentId, isOfRunBank(run, payment) ? DATED_LATER : OTHER_METHOD)
    }
    for (const [paymentId, reason] of reasons) leaveOut(run, paymentId, reason, releaseThem)
    return [...reasons.keys()]
}
// Write the bank file of an executed run's payments once: NACHA for ACH, which delivers them; Positive Pay for checks when the bank
// account has a format. An ACH payment goes in it when it still pays into the account the run was approved with, and the supplier has
// not ended that since; another is left out, its bills say so, and once it is released (releaseLeftOut) they go in another run. Where
// the run's file was cancelled nothing is written.
function writeFile(p) {
    const run = fileRun(p)
    if (writtenFileId(run)) return {}
    const stopped = cancelledText(run)
    if (stopped) denied("BANK_FILE_CANCELLED", stopped)
    writePayments(run)
    return {}
}
function fileRun(p) {
    const run = runScope(p, "PAYMENT_EDIT", true)
    requireFileReader(run)
    if (!run.executeOperationKey || !["PrunApproved", "PrunExecuted"].includes(run.statusId))
        denied("RUN_NOT_EXECUTED", "Execute the run first")
    return run
}
// Write another bank file in place of the run's cancelled one, with the payments that are open again: by who may execute the run and,
// as an approver ended the first, approve one too. paymentCount and paymentTotal are what the user was shown.
function writeNewFile(p) {
    const run = fileRun(p)
    lib.organization(run.organizationPartyId, "PAYMENT_RUN_APPROVE")
    if (!cancelledText(run)) denied("BANK_FILE_NOT_CANCELLED", "The run has no cancelled bank file to write again")
    const payments = newFilePayments(run)
    if (!payments.length) denied("NOTHING_TO_WRITE", "No payment of this run waits for a bank file")
    const isShown = (value, now) => value == null || value === "" || toDecimal(value).compare(now) === 0
    if (!isShown(p.paymentCount, payments.length) || !isShown(p.paymentTotal, paymentsTotal(payments)))
        denied("RUN_CHANGED", "The payments for the new bank file changed; look at them again")
    UserSecurityChecks.assertRecentAuth()
    const paymentMethodFileId = writePayments(run)
    if (!paymentMethodFileId) denied("NOTHING_TO_WRITE", "No bank file was written")
    const written = payments.filter(payment => legsOf(payment.paymentId).some(row => row.paymentMethodFileId === paymentMethodFileId))
    return {paymentMethodFileId, paymentCount: written.length, paymentTotal: paymentsTotal(written)}
}
// The file's id, or null where there is none to write.
function writePayments(run) {
    const paid = selectedItems(run.paymentRunId).filter(row => row.paymentId)
    const ach = run.paymentInstrumentEnumId === "PiAch"
    const leftOut = leaveOutChanged(run)
    const paymentIdList = [...new Set(paid.map(row => row.paymentId))].filter(paymentId => !leftOut.includes(paymentId))
    if (!paymentIdList.length) return null
    // the file tells the bank to pay; one written before is only read
    UserSecurityChecks.assertRecentAuth()
    const bank = one("mantle.account.method.BankAccount", {paymentMethodId: run.paymentMethodId})
    const thruDate = payDayEnd(run)
    // The run already has an independent approval. Only this locked run supplies the bank,
    // effective date and nonempty payment list. Direct file generation still requires run approval.
    const generate = (name, fields) => ec.service.sync().name(name).parameters({
        paymentMethodId: run.paymentMethodId, paymentIdList, thruDate, ...fields
    }).disableAuthz().throwOnError(true).call()
    let made = null
    if (ach)
        made = generate("mantle.ext.account.NachaServices.generate#NachaFile", {
            paymentRunId: run.paymentRunId,
            effectiveEntryDate: entryDay(run)
        })
    else if (bank?.posPayFormatEnumId)
        made = generate("mantle.ext.account.PositivePayServices.generate#PositivePayFile", {paymentRunId: run.paymentRunId})
    const fileId = made?.paymentMethodFileId || null
    if (fileId) call("update#" + R, {paymentRunId: run.paymentRunId, paymentMethodFileId: fileId})
    if (!ach) return fileId
    const waiting = fileId ? releaseThem : "Have it approved and resume this run, or release the payments left out"
    for (const {paymentId, reason} of made?.leftOutPayments || [])
        leaveOut(run, paymentId, reason, reason === WAITS_APPROVAL ? waiting : releaseThem)
    // a payment left out of an earlier file that this one holds
    for (const item of paid.filter(row => row.resultMessage))
        if (fileId && legsOf(item.paymentId).some(row => row.paymentMethodFileId === fileId))
            call("update#" + RI, {
                paymentRunId: item.paymentRunId,
                paymentRunItemSeqId: item.paymentRunItemSeqId,
                resultMessage: null
            })
    return fileId
}
function applyPayment(p) {
    const run = runScope(p, "PAYMENT_EDIT", true)
    if (!items(run.paymentRunId, {paymentId: p.paymentId}).length) denied("PAYMENT_UNAVAILABLE", "The payment is not the run's")
    applyItems(run, p.paymentId)
    return {}
}
function file(run) {
    const found = writtenFileId(run) && runFileOf(run)
    if (!found) return {paymentMethodFileId: null, fileText: null, fileName: null, cancelledText: cancelledText(run)}
    return {
        paymentMethodFileId: found.paymentMethodFileId,
        fileTypeEnumId: found.fileTypeEnumId,
        fileText: found.fileText,
        fileName: "PaymentRun-" + run.paymentRunId + "-" + found.paymentMethodFileId + ".txt"
    }
}
// The run's bank file as written, for a user who may execute runs.
function runFile(p) {
    const run = runScope(p, "PAYMENT_EDIT")
    requireFileReader(run)
    return file(run)
}
// A bank's NACHA return file for the run's bank account (import#NachaReturn, which skips a payment already returned): a
// returned payment is declined, which reverses its posting and unapplies it (the PaymentUnDeliverCleanup SECA). Its bills,
// in whichever run of the bank account paid them, show Returned with the bank's reason, and the discount credits those
// runs took on them are cancelled, so each bill is open again in full. SEC-BOS-81: only the payments of the organization's
// executed runs on the run's bank account, each at its entry's amount, are returned (one file may cover several runs); an
// entry naming any other payment is skipped. The import runs as the user, with check#BankAccess; it needs bank
// reconciliation or payment run approval authority (treasury's or payroll's).
const returnImporter = () => has("BANK_RECONCILE") || has("PAYMENT_RUN_APPROVE")
function importReturn(p) {
    const run = runScope(p, "PAYMENT_EDIT")
    if (run.paymentInstrumentEnumId !== "PiAch" || !run.executeOperationKey)
        denied("RUN_NOT_ACH", "Bank returns are imported for an executed ACH run")
    if (!returnImporter())
        denied("PERMISSION_DENIED", "Bank reconciliation or payment run approval authority is required to import a bank return")
    if (!String(p.nachaString || "").trim()) denied("RETURN_FILE_REQUIRED", "Choose the bank's return file")
    const runIds = Array.from(
        find(R, {organizationPartyId: run.organizationPartyId, paymentMethodId: run.paymentMethodId})
            .condition("executeOperationKey", "is-not-null", null)
            .list()
    ).map(row => row.paymentRunId)
    const paymentIdList = [
        ...new Set(
            Array.from(find(RI).condition("paymentRunId", "in", runIds).condition("paymentId", "is-not-null", null).list()).map(
                row => row.paymentId
            )
        )
    ]
    if (!paymentIdList.length) denied("RUN_NO_PAYMENTS", "The bank account's payment runs made no payments to return")
    const declined = () => new Set(paymentIdList.filter(paymentId => one(P, {paymentId})?.statusId === "PmntDeclined"))
    const before = declined()
    ec.message.pushErrors()
    let errors = ""
    try {
        ec.service
            .sync()
            .name("mantle.ext.account.NachaServices.import#NachaReturn")
            .parameters({paymentMethodId: run.paymentMethodId, nachaString: p.nachaString, paymentIdList})
            .call()
        errors = ec.message.getErrorsString() || ""
    } finally {
        ec.message.clearErrors()
        ec.message.popErrors()
    }
    if (errors) denied("RETURN_FILE_INVALID", errors.split("\n")[0])
    // the RunPaymentReturned SECA marked each declined payment's bills; this answers what the file declined
    const returnedPaymentIds = [...declined()].filter(paymentId => !before.has(paymentId))
    return {returnedPaymentIds}
}

// A run payment the bank declined after delivery (the RunPaymentReturned SECA, whatever imported the return): its bills
// show Returned with the bank's reason, and the discount credits the run took on them are cancelled. Once only.
function markReturned(p) {
    const payment = one(P, {paymentId: p.paymentId})
    if (payment?.statusId !== "PmntDeclined") return {returnedCount: 0}
    const response = Array.from(
        find("mantle.account.method.PaymentGatewayResponse", {paymentId: p.paymentId}).orderBy("-transactionDate").limit(1).list()
    )[0]
    let returnedCount = 0
    for (const item of Array.from(find(RI, {paymentId: p.paymentId}).list()).filter(row => row.resultEnumId !== "PrrReturned")) {
        if (item.discountInvoiceId && one(I, {invoiceId: item.discountInvoiceId})?.statusId !== "InvoiceCancelled")
            call("update#" + I, {
                invoiceId: item.discountInvoiceId,
                statusId: "InvoiceCancelled",
                statusId_changeReason: "Payment " + p.paymentId + " returned by the bank"
            })
        call("update#" + RI, {
            paymentRunId: item.paymentRunId,
            paymentRunItemSeqId: item.paymentRunItemSeqId,
            resultEnumId: "PrrReturned",
            resultMessage: [response?.reasonCode, response?.reasonMessage].filter(Boolean).join(" ") || "Returned"
        })
        returnedCount++
    }
    return {returnedCount}
}

// ---- Reads

// A run for its screen: header, totals, capabilities and its bills with names, masked bank accounts and results.
// The suppliers of an ACH run still to be executed whose account changed since they were last paid, for the approver's second
// look, each with the day of that payment: the last one that named an account went to another, or, when none did, the last payment
// was made another way before this account was added.
// Read past the user's filters: a payment they are not shown (payroll's) counts too.
function changedBanks(run, list) {
    const changed = {}
    if (run.paymentInstrumentEnumId !== "PiAch" || !openRunStatuses.includes(run.statusId) || run.executeOperationKey) return changed
    for (const {supplierPartyId, toPaymentMethodId} of list) {
        if (!toPaymentMethodId || supplierPartyId in changed) continue
        const lastPaid = named => {
            const query = find(P, {fromPartyId: run.organizationPartyId, toPartyId: supplierPartyId}).condition(
                "statusId",
                "in",
                ["PmntDelivered", "PmntConfirmed"]
            )
            if (named) query.condition("toPaymentMethodId", "is-not-null", null)
            return Array.from(query.orderBy("-effectiveDate,-paymentId").limit(1).disableAuthz().list())[0]
        }
        const last = lastPaid(true) || lastPaid(false)
        const since = last?.effectiveDate
        changed[supplierPartyId] =
            last &&
            (last.toPaymentMethodId
                ? last.toPaymentMethodId !== toPaymentMethodId
                : (lib.ms(one(M, {paymentMethodId: toPaymentMethodId})?.fromDate) ?? 0) > (lib.ms(since) ?? 0))
                ? {lastPaidDateText: dayText(since)}
                : null
    }
    return changed
}
function getRun(p) {
    const run = runScope(p)
    const all = items(run.paymentRunId)
    // People P27 (AC-23): a run's payroll items are a reader of payroll's; anyone else sees one masked "Payroll" amount in their place
    const folded = payrollOrigin().maskRows(all)
    const list = folded.rows
    const names = lib.partyNames([...new Set(list.map(row => row.supplierPartyId))])
    const workflow = ec.resource.script("component://mr-mantle/service/mantle/account/PaymentWorkflow.js")
    const methodIds = [...new Set([run.paymentMethodId, ...list.map(row => row.toPaymentMethodId)].filter(Boolean))]
    const methods = Object.fromEntries(
        workflow
            .methodRows(methodIds.length ? Array.from(find(M).condition("paymentMethodId", "in", methodIds).list()) : [])
            .map(row => [row.paymentMethodId, row.label])
    )
    const bills = Object.fromEntries(
        list.length
            ? Array.from(
                  find("mantle.account.invoice.InvoiceAndOrganization", {organizationPartyId: run.organizationPartyId, direction: "payable"})
                      .condition(
                          "invoiceId",
                          "in",
                          list.map(row => row.invoiceId)
                      )
                      .list()
              ).map(row => [row.invoiceId, row])
            : []
    )
    const paymentIds = [...new Set(list.map(row => row.paymentId).filter(Boolean))]
    const payments = Object.fromEntries(
        paymentIds.length
            ? Array.from(find(P).condition("paymentId", "in", paymentIds).list()).map(row => [row.paymentId, row])
            : []
    )
    const enumText = Object.fromEntries(
        Array.from(
            find("moqui.basic.Enumeration")
                .condition("enumTypeId", "in", ["PaymentRunExclusion", "PaymentRunResult", "PaymentInstrument"])
                .list()
        ).map(row => [row.enumId, row.description])
    )
    const {statusText} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
    const selected = all.filter(row => row.isSelected === "Y")
    const maskedSelected = folded.masked.filter(row => row.isSelected === "Y")
    const fileId = writtenFileId(run)
    const fileRow = fileId && runFileOf(run)
    const newFile = newFilePayments(run)
    const executing = !!run.executeOperationKey
    const capabilities = {
        canSelect: has("PAYABLE_EDIT") && openRunStatuses.includes(run.statusId) && !executing,
        canRequestApproval: has("PAYABLE_EDIT") && run.statusId === "PrunDraft" && selected.length > 0,
        canApprove: has("PAYMENT_RUN_APPROVE") && run.statusId === "PrunDraft" && selected.length > 0,
        canExecute: has("PAYMENT_EDIT") && run.statusId === "PrunApproved" && !executing,
        canResume: has("PAYMENT_EDIT") && run.statusId === "PrunApproved" && executing && !newFile.length,
        canReadFile: has("PAYMENT_EDIT") && executing,
        canImportReturn: has("PAYMENT_EDIT") && returnImporter() && executing && run.paymentInstrumentEnumId === "PiAch",
        canCancel: has("PAYABLE_EDIT") && openRunStatuses.includes(run.statusId) && !executing
    }
    const leftOutBills = leftOutCount(run, selected)
    capabilities.canWriteNewFile = newFile.length > 0 && has("PAYMENT_EDIT") && has("PAYMENT_RUN_APPROVE") && readsFile(run)
    capabilities.canReleaseLeftOut = has("PAYMENT_EDIT") && leftOutBills > 0 && readsFile(run)
    const approval = approvals().runApproval(run)
    const newBanks = changedBanks(
        run,
        list.filter(row => row.isSelected === "Y")
    )
    return {
        run: Object.assign(lib.display(Object.assign(lib.map(run), approval)), {
            paymentMethodFileId: fileId,
            fileCancelledText: cancelledText(run),
            unsentText: unsentText(run, list.filter(row => row.isSelected === "Y")),
            // what a new bank file would pay, for who may write it
            newFileCount: capabilities.canWriteNewFile ? newFile.length : null,
            newFileTotal: capabilities.canWriteNewFile ? paymentsTotal(newFile) : null,
            statusText: statusText(run.statusId),
            instrumentText: enumText[run.paymentInstrumentEnumId] || run.paymentInstrumentEnumId,
            bankText: methods[run.paymentMethodId] || run.paymentMethodId,
            organizationName: lib.partyNames([run.organizationPartyId])[run.organizationPartyId],
            dueThroughDateText: dayText(run.dueThroughDate),
            payDateText: dayText(run.payDate),
            selectedTotal: total(selected),
            selectedCount: selected.length,
            excludedCount: all.length - selected.length,
            changedBankCount: Object.values(newBanks).filter(Boolean).length,
            payrollMaskedCount: maskedSelected.length,
            payrollMaskedTotal: maskedSelected.length ? total(maskedSelected) : null,
            discountTotal: selected.reduce((sum, row) => sum.add(row.discountAmount || 0), toDecimal(0)),
            paidCount: selected.filter(row => row.resultEnumId === "PrrPaid").length,
            failedCount: selected.filter(row => row.resultEnumId === "PrrFailed").length,
            returnedCount: selected.filter(row => row.resultEnumId === "PrrReturned").length,
            waitingCount: selected.filter(row => row.resultEnumId === "PrrSent").length,
            leftOutCount: leftOutBills,
            // the claim's key only for a user who may resume the execution with it
            executeOperationKey: capabilities.canResume ? run.executeOperationKey : null,
            fileTypeText: fileRow ? one("moqui.basic.Enumeration", {enumId: fileRow.fileTypeEnumId})?.description : null,
            fileEntryCount: fileRow?.entryCount ?? null,
            approvedByName: approval.approvedByUserId
                ? one("moqui.security.UserAccount", {userId: approval.approvedByUserId})?.userFullName ||
                  approval.approvedByUserId
                : null,
            version: String(lib.ms(run.lastUpdatedStamp))
        }),
        runItems: list.map(row =>
            Object.assign(lib.display(row), {
                supplierName: names[row.supplierPartyId] || row.supplierPartyId,
                referenceNumber: bills[row.invoiceId]?.referenceNumber || null,
                bankText: row.toPaymentMethodId ? methods[row.toPaymentMethodId] || "" : "",
                bankChanged: !!newBanks[row.supplierPartyId],
                lastPaidDateText: newBanks[row.supplierPartyId]?.lastPaidDateText || null,
                dueDateText: dayText(row.dueDate),
                discountDateText: dayText(row.discountDate),
                excludeText: row.excludeReasonEnumId
                    ? [enumText[row.excludeReasonEnumId], row.excludeComment].filter(Boolean).join(": ")
                    : "",
                resultText: row.resultEnumId ? enumText[row.resultEnumId] : "",
                paymentStatusText: row.paymentId ? statusText(payments[row.paymentId]?.statusId) : "",
                checkNumber:
                    !run.paymentInstrumentEnumId || run.paymentInstrumentEnumId === "PiAch"
                        ? null
                        : payments[row.paymentId]?.paymentRefNum || null,
                currencyUomId: run.currencyUomId
            })
        ),
        capabilities
    }
}
function cancel(p) {
    const run = runScope(p, "PAYABLE_EDIT", true)
    editable(run)
    call("update#" + R, {
        paymentRunId: run.paymentRunId,
        statusId: "PrunCancelled",
        statusId_changeReason: p.changeReason || null
    })
    return {statusId: "PrunCancelled"}
}

const operations = {
    create,
    select,
    storeItem,
    requestApproval,
    approve,
    voidRunApproval,
    execute,
    claim,
    paySupplier,
    applyPayment,
    generateFile,
    writeFile,
    writeNewFile,
    releaseLeftOut,
    runFile,
    importReturn,
    markReturned,
    getRun,
    cancel
}
function run(op, parameters) {
    if (!operations[op]) throw new Error("Unknown payment run operation " + op)
    const out = operations[op](parameters) || {}
    ec.context.putAll(out)
    return out
}
// Whether a value is among those given, an empty one (null, as a form's empty field arrives) included.
const givenIn = (values, name) => values[name] != null || (values[name] === null && name in values)
// A person's change of a payment's methods (set#OrderBillingShippingInfo, update#Payment; mr-moqui plans/archive/Big-Reviews1.md
// 2.1): only while the payment is proposed, promised or authorized (PAYMENT_NOT_EDITABLE); the paying method and the
// financial account of a payer (payers), the receiving method the payee's, and an outgoing payment's the payee's current
// bank account (supplierBank), since a bank file credits it (NachaServices); else PAYMENT_METHOD_UNAVAILABLE. payment is the
// payment changed (null for one to be made); changes holds the methods given, one given empty taking the stored one off.
const methodStatuses = ["PmntProposed", "PmntPromised", "PmntAuthorized"]
function requireMethods({payment, payers, payee, outgoing}, changes) {
    const changed = name => givenIn(changes, name) && String(changes[name] ?? "") !== String(payment?.[name] ?? "")
    const names = ["paymentMethodId", "toPaymentMethodId", "finAccountId"].filter(changed)
    if (!names.length) return
    if (payment && !methodStatuses.includes(payment.statusId))
        denied("PAYMENT_NOT_EDITABLE", "Payment " + payment.paymentId + " is " + payment.statusId + "; its methods stay")
    const unavailable = (what, id) => denied("PAYMENT_METHOD_UNAVAILABLE", what + " " + id + " is not available for this payment")
    const owner = (entity, key) => one(entity, key)?.ownerPartyId
    const given = name => (changes[name] === "" || changes[name] == null ? null : String(changes[name]))
    if (
        changed("paymentMethodId") &&
        given("paymentMethodId") &&
        !payers.has(owner(M, {paymentMethodId: given("paymentMethodId")}))
    )
        unavailable("Payment method", given("paymentMethodId"))
    if (
        changed("finAccountId") &&
        given("finAccountId") &&
        !payers.has(owner("mantle.account.financial.FinancialAccount", {finAccountId: given("finAccountId")}))
    )
        unavailable("Financial account", given("finAccountId"))
    if (changed("toPaymentMethodId") && given("toPaymentMethodId")) {
        const id = given("toPaymentMethodId")
        if (!payee || owner(M, {paymentMethodId: id}) !== payee) unavailable("Payment method", id)
        if (outgoing && supplierBank(payee)?.paymentMethodId !== id) unavailable("Payment method", id)
    }
}
// update#Payment's check for a person's call (Order Detail's and Edit Payment's Update, REST): the payment keeps its from
// and to party (PAYMENT_PARTY_FIXED) and its status, which change#PaymentState changes (STATUS_FLOW); its amount changes
// only while it is proposed or promised, as PaymentLifecycle edits it (PAYMENT_NOT_EDITABLE); its methods are checked
// against its stored parties (requireMethods). A system administrator keeps the legacy update of its parties, status and
// amount.
// Who: PAYMENT_EDIT, for a payment of the user's organizations, or the edit permission of its order while it is not
// authorized (requirePersonEdit). The fields Mantle's services keep are not changed (PAYMENT_FIELD_FIXED); an order's editor
// changes its amount, type, due date, methods and notes; a gateway, invoice or order named is one the user has.
const keptFields = [
    "payrollOrigin",
    "feeForPaymentId",
    "refundForPaymentId",
    "isGroupPayment",
    "distGroupEnumId",
    "appliedTotal",
    "unappliedTotal",
    "finAccountAuthId",
    "finAccountTransId",
    "overrideOrgPartyId",
    "partyRelationshipId",
    "timePeriodId",
    "presentFlag",
    "swipedFlag",
    "processAttempt",
    "needsNsfRetry",
    "visitId"
]
// PAYMENT_EDIT's: the original amount is the bank's, which reconciliation matches by
const financeFields = [
    "originalCurrencyAmount",
    "originalCurrencyUomId",
    "paymentGatewayConfigId",
    "orderId",
    "orderPartSeqId",
    "orderItemSeqId",
    "forInvoiceId",
    "effectiveDate",
    "settlementDate",
    "paymentAuthCode",
    "paymentRefNum",
    "amountUomId"
]
// compared as numbers: a form sends 100 back as "100.00"
const numberFields = ["appliedTotal", "unappliedTotal", "originalCurrencyAmount", "processAttempt"]
const orderNotes = () => ec.resource.script("component://mr-mantle/service/mantle/order/OrderNotes.js")
function requireOrganization(payment) {
    const {ids} = lib.access.scope("ACCOUNTING")
    if (ids && ![payment.fromPartyId, payment.toPartyId, payment.overrideOrgPartyId].some(partyId => ids.includes(partyId)))
        denied("ORGANIZATION_DENIED", "The payment belongs to another organization")
}
function requirePersonEdit(payment) {
    if (has("PAYMENT_EDIT")) {
        requireOrganization(payment)
        return true
    }
    if (!payment.orderId) denied("PERMISSION_DENIED", "PAYMENT_EDIT is required")
    orderNotes().requirePersonEdit(payment.orderId, payment.orderPartSeqId)
    return false
}
const unsent = payment => ["PmntProposed", "PmntPromised"].includes(payment.statusId)
// The refunds that take of a payment: every one but a cancelled, void or declined one, a pending one too. One with no amount above zero
// returns nothing, so it takes nothing and makes no room for another.
const liveRefunds = paymentId =>
    Array.from(
        find(P, {refundForPaymentId: paymentId})
            .condition("statusId", "not-in", ["PmntCancelled", "PmntVoid", "PmntDeclined"])
            .condition("amount", "greater", toDecimal(0))
            .list()
    )
// What they take of it (except one of them). One its gateway may have made and that has no payment of its own yet counts too
// (GatewaySends.js).
function refundTotal(paymentId, exceptPaymentId = null) {
    return liveRefunds(paymentId)
        .filter(row => row.paymentId !== exceptPaymentId)
        .reduce(
            (total, row) => total.add(row.amount),
            ec.resource.script("component://mr-mantle/service/mantle/account/GatewaySends.js").lostRefundTotal(paymentId)
        )
}
// The amount a person gives a payment is not below zero: money the other way is a payment of its own. A refund's changed amount is
// above zero and within what its original has left.
function requireAmount(amount) {
    if (amount != null && String(amount) !== "" && toDecimal(amount).compare(0) < 0)
        denied("AMOUNT_INVALID", "The amount of a payment cannot be below zero")
}
function requireRefundAmount(refund, amount) {
    const original = one(P, {paymentId: refund.refundForPaymentId})
    const left = toDecimal(original?.amount ?? 0).subtract(refundTotal(refund.refundForPaymentId, refund.paymentId))
    const asked = toDecimal(amount == null || String(amount) === "" ? 0 : amount)
    if (asked.compare(0) <= 0 || asked.compare(left) > 0)
        denied(
            "REFUND_AMOUNT_INVALID",
            "Refund more than zero and at most what payment " + refund.refundForPaymentId + " has left to refund"
        )
}
const requireFinance = () => denied("PERMISSION_DENIED", "PAYMENT_EDIT is required to change an authorized payment")
function requirePersonUpdate(payment, p) {
    if (!payment) return
    // a value given empty takes the stored one away, which is a change as another value is
    const changed = name => {
        if (!givenIn(p, name)) return false
        const given = p[name],
            stored = payment[name]
        if (given === null) return String(stored ?? "") !== ""
        if (numberFields.includes(name) && stored != null && String(given) !== "") return !toDecimal(given).eq(toDecimal(stored))
        return String(given ?? "") !== String(stored ?? "")
    }
    const finance = requirePersonEdit(payment)
    payrollOrigin().requirePayment(payment)
    // a system administrator keeps Mantle's legacy update of a payment's parties, status and amount (the ported flows, REST);
    // its methods are checked for anyone
    const admin = ec.resource.script("component://mr-mantle/service/mantle/product/ProductAccess.js").systemAdmin()
    for (const name of admin ? [] : ["fromPartyId", "toPartyId"])
        if (changed(name))
            denied("PAYMENT_PARTY_FIXED", "Payment " + payment.paymentId + "'s " + name + " is not changed by an update")
    const fixed = (admin ? [] : finance ? keptFields : [...keptFields, ...financeFields]).find(changed)
    if (fixed) denied("PAYMENT_FIELD_FIXED", "Payment " + payment.paymentId + "'s " + fixed + " is not changed by an update")
    if (changed("paymentGatewayConfigId") && p.paymentGatewayConfigId) {
        const hidden = ec.resource
            .script("component://mr-mantle/service/mantle/account/GatewayConnections.js")
            .paymentGatewayHidden(p.paymentGatewayConfigId)
        if (hidden) denied("RECORD_UNAVAILABLE", "This payment gateway is not available")
    }
    if (changed("forInvoiceId")) {
        ec.resource.script("component://mr-mantle/service/mantle/account/InvoiceSettlement.js").requireReleasable(payment)
        if (p.forInvoiceId) lib.invoice({invoiceId: p.forInvoiceId})
    }
    if (changed("orderId") && p.orderId) orderNotes().inScope(p.orderId)
    if (!admin && changed("statusId"))
        denied("STATUS_FLOW", "Payment " + payment.paymentId + "'s status changes through change#PaymentState, not an update")
    if (
        !admin &&
        givenIn(p, "amount") &&
        (p.amount == null || String(p.amount) === "" || payment.amount == null
            ? String(p.amount ?? "") !== String(payment.amount ?? "")
            : !toDecimal(p.amount).eq(toDecimal(payment.amount))) &&
        !unsent(payment)
    )
        denied("PAYMENT_NOT_EDITABLE", "Payment " + payment.paymentId + " is " + payment.statusId + "; its amount stays")
    requireAmount(p.amount)
    if (payment.refundForPaymentId && changed("amount")) requireRefundAmount(payment, p.amount)
    if (!finance && !unsent(payment)) requireFinance()
    const internal = partyId => !!partyId && !!one("mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"})
    requireMethods(
        {
            payment,
            payers: new Set([payment.fromPartyId].filter(Boolean)),
            payee: payment.toPartyId,
            outgoing: internal(payment.fromPartyId) && !internal(payment.toPartyId)
        },
        p
    )
}
// The payment rule of a person's call that makes a payment (create#Payment, create#InvoicePayment, create#RefundPayment,
// add#OrderPartPayment, create#TransPayment's methods; Marble's createPayment, recordPayment and createRefundPayment, REST):
// - money that leaves one of the organizations (from an internal organization to another party, one of the organizations
//   included) starts proposed or promised (STATUS_FLOW), and the user works for the paying organization
//   (ORGANIZATION_DENIED); a payment received from a party that is not internal may be recorded at any status;
// - its amount is not below zero (AMOUNT_INVALID);
// - the methods are checked as an update's against the payers (p.payers, else the from party) and the payee
//   (requireMethods: the paying method and financial account of a payer, the receiving method of the payee, and a payment
//   to a party that is not internal the payee's current bank account, so a person's refund names no card;
//   PAYMENT_METHOD_UNAVAILABLE).
// Such a payment moves on by the reviewed services, not by an update: a payment draft by change#PaymentState, then applied by
// preview#Settlement and apply#Settlement or apply#InvoicePayment; one made for a bill (forInvoiceId) is taken off it first
// (update#Payment); bills together by a payment run; a refund by preview#PaymentRefund and refund#ReviewedPayment.
// A system administrator keeps the legacy status and any organization (accounting administrator access any organization);
// the amount and the methods are checked for anyone. p: fromPartyId, toPartyId, statusId (none for the methods alone), amount,
// the methods, and received: a payment recorded on the payee's side (a deposit's bank line, create#TransPayment), whose payer's
// staff the user need not be.
function requirePersonPayment(p) {
    requireAmount(p.amount)
    const internal = partyId => !!partyId && !!one("mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"})
    const fromInternal = internal(p.fromPartyId)
    const leaves = fromInternal && p.fromPartyId !== p.toPartyId
    const admin = ec.resource.script("component://mr-mantle/service/mantle/product/ProductAccess.js").systemAdmin()
    if (!admin && leaves && p.statusId && !["PmntProposed", "PmntPromised"].includes(p.statusId))
        denied("STATUS_FLOW", "A payment from the organization starts proposed or promised, not " + p.statusId)
    if (fromInternal && !p.received) {
        const {ids} = lib.policy.lib.access.scope("ACCOUNTING")
        if (ids && !ids.includes(p.fromPartyId))
            denied("ORGANIZATION_DENIED", "The payment is from an organization you do not work for")
    }
    requireMethods(
        {
            payment: null,
            payers: new Set((p.payers || [p.fromPartyId]).filter(Boolean)),
            payee: p.toPartyId,
            outgoing: fromInternal && !internal(p.toPartyId)
        },
        p
    )
}
// Whether a person calls the running payment service: not another Mantle service, nor a rule of a payment's or an invoice's own
// service (AccountingPayment.secas.xml, AccountingInvoice.secas.xml), whose change was asked.
function personal() {
    const {personCall, ruleBeneath} = lib.entityLib
    return personCall() && !ruleBeneath()
}
// What a person's call that applies, unapplies, links or numbers payments (apply#PaymentToPayment, apply#OrderPaymentsToInvoice,
// unapply#PaymentApplication, set#PaymentRefundFor, assign#BankAccountCheckNumber; Marble, REST) asks of each payment, found as the
// user: update#Payment's PAYMENT_EDIT in its organization, or its order's edit permission while it is not authorized. One the user
// is not shown (payroll's, PayrollOrigin.js) is not available.
function shownPayment(paymentId) {
    const payment = one(P, {paymentId})
    if (!payment) denied("PAYMENT_UNAVAILABLE", "Payment " + paymentId + " is not available")
    payrollOrigin().requirePayment(payment)
    return payment
}
function personPayments(...paymentIds) {
    if (!personal()) return
    for (const paymentId of paymentIds.filter(Boolean)) {
        const payment = shownPayment(paymentId)
        if (!requirePersonEdit(payment) && !unsent(payment)) requireFinance()
    }
}
// apply#InvoicePayment's check for a person's call: the edit permission of the invoice's side in its organization, as a reviewed
// settlement asks (PaymentSettlement.js apply), or what personPayments asks. The two have the same parties.
function personApply(paymentId, side) {
    if (!personal()) return
    shownPayment(paymentId)
    payrollOrigin().requireInvoice(side.invoiceId)
    if (!has("PAYMENT_EDIT") && has(lib.invoice(side).permission)) return
    personPayments(paymentId)
}
// void#Payment's check for a person's call (REST): the payment's, and ACCOUNTING_POSTED_EDIT when it is posted, as
// cancel#PaymentWithInvoices asks.
function personVoid(paymentId) {
    if (!personal()) return
    personPayments(paymentId)
    if (find("mantle.ledger.transaction.AcctgTrans", {paymentId, isPosted: "Y"}).count() > 0)
        postingGuard().requirePostedEdit("Voiding a posted payment")
}
// post#Payment's check for a person's call (Edit Payment's Post, REST), of a payment whose delivery did not post it: payment edit,
// which delivers it, or the ledger's authority over a document's posting (PostingGuard.js mayPostDocument), in its organization.
// Only a delivered or confirmed payment is posted by a person (PAYMENT_STATE_INVALID); a group payment, authorized while a part of it
// is captured, posts its captures alone (GroupPosting.js resolve).
// With postedEdit, what reverses the posting, the posted ledger's edit too. The rule that posts a delivered payment
// (AccountingLedger.secas.xml) goes on.
function personPost(payment, postedEdit = null) {
    if (!personal()) return
    payrollOrigin().requirePayment(payment)
    if (!has("PAYMENT_EDIT") && !postingGuard().mayPostDocument())
        denied("PERMISSION_DENIED", "PAYMENT_EDIT or ACCOUNTING_GL_POST is required to post a payment")
    requireOrganization(payment)
    if (postedEdit) return postingGuard().requirePostedEdit(postedEdit)
    if (payment.isGroupPayment !== "Y" && !["PmntDelivered", "PmntConfirmed"].includes(payment.statusId))
        denied("PAYMENT_STATE_INVALID", "Payment " + payment.paymentId + " is not delivered yet: deliver it, which posts it")
}
// send#PromisedPayment's check for a person's call (Edit Invoice's Send & Apply, REST), of the payment found as the user: what
// update#Payment asks of the values given, and the status as of a payment a person makes (requirePersonPayment): money that leaves
// the organization is sent by the reviewed services.
function personSend(payment, p) {
    if (!personal()) return
    if (!payment) denied("PAYMENT_UNAVAILABLE", "The payment is not available")
    // an empty amount and date are the payment's own
    const asked = ["amount", "effectiveDate"].filter(name => p[name] != null && p[name] !== "")
    for (const name of ["paymentRefNum", "comments"]) if (givenIn(p, name)) asked.push(name)
    requirePersonUpdate(payment, Object.fromEntries(asked.map(name => [name, p[name]])))
    requirePersonPayment({fromPartyId: payment.fromPartyId, toPartyId: payment.toPartyId, statusId: p.statusId})
}
// authorize#SinglePayment's check for a person's call (Order Detail, Edit Payment, REST), of the payment it found as the user:
// PAYMENT_EDIT, or for an order's payment who may edit the order. Answers whether the caller names the gateway themselves: an
// instance administrator only, for anyone else it is the payment's, its method's or its store's.
function personAuthorize(payment) {
    if (!ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js").personCall()) return true
    requirePersonEdit(payment)
    return ec.resource.script("component://mr-mantle/service/mantle/party/Identity.js").scope().all === true
}
// The check of capture# and release#SinglePayment and get#SinglePaymentGatewayDetails for a person's call, of the payment found as
// the user: as authorize#'s, PAYMENT_EDIT, or for an order's payment who may edit the order. The payments an invoice takes as a person
// issues it (GroupPayment.js invoiceChanged) are asked by its issue.
function personGateway(payment) {
    if (ec.resource.script("component://mr-mantle/service/mantle/account/InvoiceSettlement.js").isIssuing()) return
    if (ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js").personCall()) requirePersonEdit(payment)
}
// A refund a person makes by hand, recorded (create#RefundPayment) or through the gateway (refund#SinglePayment), of the payment it
// gives back: PAYMENT_EDIT in the payment's organization, an order's payment too, whoever edits the order. The refunds of a return,
// an order change or a ticket ask their own services' permissions.
function personRefund(payment) {
    if (!ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js").personCall()) return
    if (!has("PAYMENT_EDIT")) denied("PERMISSION_DENIED", "PAYMENT_EDIT is required to refund a payment")
    payrollOrigin().requirePayment(payment)
    requireOrganization(payment)
}
;({execute: run, version, supplierBank, unfinishedRunPaymentIds, withoutCancelledFiles, endedAccounts, requireMethods, liveRefunds, refundTotal,
    requirePersonUpdate, requirePersonPayment, personAuthorize, personGateway, personRefund, personal, personPayments, personApply,
    personPost, personVoid, personSend, mergePayee})
