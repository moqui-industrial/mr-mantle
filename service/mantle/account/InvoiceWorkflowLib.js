// Invoice scope for the account modules: the invoice and its organization for a read or a write, the side's
// permission, stored totals and fingerprints. The entity, value, paging and operation-key helpers are EntityLib's.
const policy = ec.resource.script("component://mr-mantle/service/mantle/ledger/AccountingPolicy.js")
const entityLib = policy.lib
const access = entityLib.access
const books = ec.resource.script("component://mr-mantle/service/mantle/account/InvoiceOrganizations.js")
const draftStatuses = ["InvoiceInProcess", "InvoiceIncoming", "InvoiceReceived"]
const invoiceEntity = "mantle.account.invoice.Invoice",
    returnBilling = "mantle.order.return.ReturnItemBilling"
const {checkedFind, find, one, rows, call, uncheckedCall, probe, ms, map, display, hash, denied, partyNames, page, operationEntity, complete, previous} =
    entityLib
const has = access.has
// An invoice without a book day shows its date's day in its organization's zone (the one given, else its internal one).
function invoiceDisplay(record, organizationPartyId = null) {
    const out = display(record)
    if (record.accountingDate) {
        out.accountingDateText = policy.calendarDateText(record.accountingDate)
        out.invoiceDateText = out.accountingDateText
        out.invoiceDateValue = out.accountingDateText
    } else
        out.invoiceDateValue = record.invoiceDate
            ? entityLib.bookDay(null, record.invoiceDate, organizationPartyId || entityLib.internalOrganizationOf(record))
            : null
    return out
}
// Calendar labels for invoices the caller already authorized. Keep their book days and a single issued portion's
// immutable due day independent of the viewer's zone. Legacy stamps and multiple portions retain their existing
// presentation; their calendar meaning cannot be reconstructed from one timestamp. Read schedules in batches.
function invoiceCalendarDays(invoiceIds) {
    // one stored day that does not convert leaves that day empty and is logged; the other rows still get theirs
    const dayText = (value, invoiceId, field) => {
        if (!value) return null
        try {
            return policy.calendarDateText(value)
        } catch (error) {
            ec.logger.error(`Invoice ${invoiceId} ${field} ${value} is not a calendar day: ${error?.message || error}`)
            return null
        }
    }
    const ids = Array.from(new Set(Array.from(invoiceIds || []).filter(Boolean)))
    const out = {}
    for (let offset = 0; offset < ids.length; offset += 1000) {
        const part = ids.slice(offset, offset + 1000)
        for (const invoice of find(invoiceEntity)
            .condition("invoiceId", "in", part)
            .selectField("invoiceId")
            .selectField("accountingDate")
            .list())
            out[invoice.invoiceId] = {
                invoiceDay: dayText(invoice.accountingDate, invoice.invoiceId, "accountingDate"),
                dueDay: null
            }
        const portions = {}
        for (const row of find("mantle.account.invoice.InvoiceDueSchedule")
            .condition("invoiceId", "in", part)
            .selectField("invoiceId")
            .selectField("dueDate")
            .list()) {
            const entry = portions[row.invoiceId] || (portions[row.invoiceId] = {count: 0, day: null})
            entry.count++
            entry.day = dayText(row.dueDate, row.invoiceId, "dueDate")
        }
        for (const [id, entry] of Object.entries(portions)) if (out[id] && entry.count === 1) out[id].dueDay = entry.day
    }
    return out
}
function requirePermission(permission) {
    if (!has(permission)) denied("PERMISSION_DENIED", permission + " authority is required")
}
function organization(organizationPartyId, permission, lock = false) {
    if (permission) requirePermission(permission)
    if (!organizationPartyId || !one("mantle.party.PartyRole", {partyId: organizationPartyId, roleTypeId: "OrgInternal"}))
        denied("ORGANIZATION_REQUIRED", "Choose an internal organization")
    const {ids} = access.scope("ACCOUNTING")
    if (ids && !ids.includes(organizationPartyId))
        denied("ORGANIZATION_DENIED", "The organization is not available")
    if (lock) entityLib.lockOrganization(organizationPartyId)
    return organizationPartyId
}
function invoice(p, permission = null, lock = false) {
    const active = access.scope("ACCOUNTING").active
    let record = entityLib.checkedOne(invoiceEntity, {invoiceId: p.invoiceId})
    if (!record) denied("INVOICE_UNAVAILABLE", "Invoice is not available")
    // People P27 (AC-23, the payroll-origin projection): an invoice a pay run's finalization made is missing to a user without
    // PAYROLL_VIEW, for every read and operation through here
    ec.resource.script("component://mr-mantle/service/mantle/account/PayrollOrigin.js").requireInvoice(record.invoiceId)
    const candidates = books.forInvoice(record.invoiceId)
    const direction = ["receivable","payable"].includes(p.direction) ? p.direction : null
    const requested = p.organizationPartyId || (candidates.some(row => row.organizationPartyId===active) ? active : null)
    const eligible = candidates.filter(row => (!requested || row.organizationPartyId === requested) &&
        (!direction || row.direction === direction))
    let selected = eligible[0]
    if (!requested && eligible.length>1 && !access.systemAdmin() && !access.areaAdmin("ACCOUNTING")) {
        const orgs = Array.from(access.organizations().userOrgIds || [])
        selected = eligible.find(row=>orgs.includes(row.organizationPartyId))
    }
    if (!selected) denied("ORGANIZATION_DENIED", "The invoice belongs to another organization")
    const organizationPartyId = selected.organizationPartyId
    organization(organizationPartyId, permission, lock)
    if (lock) {
        // a payment made for it may be changed in a transaction of its own meanwhile, as a cancel releases it: that one names the invoice
        record = find(invoiceEntity, {invoiceId: p.invoiceId}).useCache(false).forNoKeyUpdate(true).one()
        if (!record) denied("INVOICE_UNAVAILABLE", "Invoice is not available")
        selected = books.requireSide(record.invoiceId,organizationPartyId,selected.direction)
        ec.resource.script("component://mr-mantle/service/mantle/account/PayrollOrigin.js").requireInvoice(record.invoiceId)
    }
    record = books.project(record,selected)
    const receivable = selected.direction === "receivable"
    const from = record.fromPartyId===organizationPartyId || (record.overrideOrgPartyId === organizationPartyId &&
        (ec.resource.script("component://mr-mantle/service/mantle/ledger/InvoiceBalances.js").isCredit(record) ? !receivable : receivable))
    const partyId = from ? record.toPartyId : record.fromPartyId
    const party = one("mantle.party.Party", {partyId})
    if (party?.privateOwnerUserId && party.privateOwnerUserId !== ec.user.userId && !access.systemAdmin())
        denied("INVOICE_UNAVAILABLE", "Invoice is not available")
    return {record, organizationPartyId, receivable, partyId, permission: receivable ? "RECEIVABLE_EDIT" : "PAYABLE_EDIT"}
}
function readInvoice(p) {
    const out = invoice(p)
    if (!has("ACCOUNTING_VIEW") && !has("ACCOUNTING_ADMIN") && !has(out.receivable ? "RECEIVABLE_VIEW" : "PAYABLE_VIEW"))
        denied("PERMISSION_DENIED", "Invoice view authority is required")
    return out
}
// The projects an invoice bills (WorkEffortInvoice, or time billed on it: TimeEntry.invoiceId or vendorInvoiceId), each
// work effort read once in batches rather than one read per row.
function invoiceProjectIds(invoiceId) {
    const workEffortIds = new Set(rows("mantle.work.effort.WorkEffortInvoice", {invoiceId}).map(row => row.workEffortId))
    for (const field of ["invoiceId", "vendorInvoiceId"])
        for (const row of Array.from(
            find("mantle.work.time.TimeEntry", {[field]: invoiceId})
                .selectField("workEffortId")
                .distinct(true)
                .list()
        ))
            workEffortIds.add(row.workEffortId)
    workEffortIds.delete(null)
    const ids = Array.from(workEffortIds)
    const projectIds = new Set()
    for (let offset = 0; offset < ids.length; offset += 1000)
        for (const row of Array.from(
            find("mantle.work.effort.WorkEffort")
                .condition("workEffortId", "in", ids.slice(offset, offset + 1000))
                .selectField("workEffortId,workEffortTypeEnumId,rootWorkEffortId")
                .list()
        )) {
            const projectId = row.workEffortTypeEnumId === "WetProject" ? row.workEffortId : row.rootWorkEffortId
            if (projectId) projectIds.add(projectId)
        }
    return projectIds
}
// Projects' billing: the editor of an invoice's side (RECEIVABLE_EDIT or PAYABLE_EDIT, never a client) who sees one of the
// projects it bills, as Projects' get#InvoiceProjects scopes them (IronStone Accounting P21, F438). found: an invoice()
// result the caller already has, so the invoice is not read again.
// memo: an object kept over several calls (a search's hits), which holds the user's visible projects once found.
function projectEditorOf(found, memo = {}) {
    if (!has(found.permission)) return false
    const projectIds = invoiceProjectIds(found.record.invoiceId)
    if (!projectIds.size) return false
    if (!memo.projects) {
        const visible = call("mantle.work.ProjectServices.get#VisibleProjectInfo")
        memo.projects = {all: !!visible.allProjects, ids: Array.from(visible.visibleProjectIds || [])}
    }
    return memo.projects.all || [...projectIds].some(id => memo.projects.ids.includes(id))
}
function projectEditor(p, memo = {}) {
    return projectEditorOf(invoice(p), memo)
}
// Whether the user issues a project invoice, whose print and email name all of its time: the billing editor (projectEditor) of the
// side that makes it, of a client's invoice its seller (receivable), of a worker's its payer (payable), at an organization they
// reach. Answers false, never an error, as readable.
function projectIssuer(invoiceId) {
    const billsTime = field => find("mantle.work.time.TimeEntry", {[field]: invoiceId}).count() > 0
    const direction = !billsTime("invoiceId") && billsTime("vendorInvoiceId") ? "payable" : "receivable"
    const side = books.forInvoice(invoiceId).find(row => row.direction === direction)
    return !!side && quietly(() => projectEditor({invoiceId, organizationPartyId: side.organizationPartyId, direction}))
}
// Refuses unless the user is the invoice's project billing editor; found as for projectEditorOf.
function requireProjectEditor(found, memo = {}) {
    if (!projectEditorOf(found, memo)) denied("PERMISSION_DENIED", "Project invoice view authority is required")
    return found
}
// Whether the user reads an invoice outside the finance screens (record mounts, search): its reader (readInvoice) or a
// project's billing editor (projectEditor). Answers false, never an error: a lookup that fails leaves no message behind.
function readable(invoiceId, memo = {}) {
    return quietly(() => {
        try {
            readInvoice({invoiceId})
            return true
        } catch (error) {
            ec.message.clearErrors()
            return projectEditor({invoiceId}, memo)
        }
    })
}
// The answer of check, false when it refuses or fails, with no message left behind.
function quietly(check) {
    ec.message.pushErrors()
    try {
        return check() && !ec.message.hasError()
    } catch (other) {
        return false
    } finally {
        ec.message.clearErrors()
        ec.message.popErrors()
    }
}
function writeInvoice(p, lock = true) {
    const initial = invoice(p)
    requirePermission(initial.permission)
    return lock
        ? invoice(Object.assign({}, p, {organizationPartyId: initial.organizationPartyId}), initial.permission, true)
        : initial
}
function revision(record, expected) {
    if (expected == null || ms(record.lastUpdatedStamp) !== ms(expected))
        denied("STALE_REVISION", "Invoice changed; reload before saving")
}
function fingerprint(record) {
    const fields = [
        "invoiceId",
        "invoiceTypeEnumId",
        "fromPartyId",
        "toPartyId",
        "invoiceDate",
        "accountingDate",
        "dueDate",
        "settlementTermId",
        "referenceNumber",
        "description",
        "invoiceMessage",
        "currencyUomId"
    ]
    return hash({
        invoice: Object.fromEntries(
            fields.map(field => [
                field,
                record[field] == null
                    ? null
                    : ["accountingDate", "dueDate"].includes(field)
                      ? policy.calendarDateText(record[field])
                      : String(record[field])
            ])
        ),
        lines: rows("mantle.account.invoice.InvoiceItem", {invoiceId: record.invoiceId})
            .map(row => map(row))
            .sort((a, b) => String(a.invoiceItemSeqId).localeCompare(String(b.invoiceItemSeqId)))
    })
}
// An operation key for an invoice operation, with the organization locked first. With reserve false a new operation is
// not claimed here: the caller claims it with its result (EntityLib.complete).
function operation(p, type, organizationPartyId, request, lock = true, reserve = true) {
    if (lock && p.operationKey) organization(organizationPartyId, null, true)
    return entityLib.operation(p, type, organizationPartyId, request, reserve)
}
// One invoice line's amount, rounded to its currency.
function lineTotal(line, currencyUomId) {
    return ec.l10n.roundCurrency(toDecimal(line.quantity ?? 1).multiply(line.amount ?? 0), currencyUomId)
}
// The credits of an invoice, cancelled ones aside, as {record, amount} with what each credits of it: those linked to it
// (creditForInvoiceId), and a return's credit that is linked to none, as it credits several invoices, by its lines for this
// one (ReturnItemBilling).
function creditsOf(invoiceId) {
    const credits = new Map()
    for (const record of rows(invoiceEntity, {creditForInvoiceId: invoiceId}))
        credits.set(record.invoiceId, {record, amount: toDecimal(record.invoiceTotal ?? 0)})
    for (const link of rows(returnBilling, {originalInvoiceId: invoiceId})) {
        const credit = credits.get(link.invoiceId) || {record: one(invoiceEntity, {invoiceId: link.invoiceId}), amount: toDecimal(0)}
        if (!credit.record || credit.record.creditForInvoiceId) continue
        const line = one("mantle.account.invoice.InvoiceItem", {invoiceId: link.invoiceId, invoiceItemSeqId: link.invoiceItemSeqId})
        if (line) credit.amount = credit.amount.add(lineTotal(line, credit.record.currencyUomId))
        credits.set(link.invoiceId, credit)
    }
    return [...credits.values()].filter(({record}) => record.statusId !== "InvoiceCancelled")
}
const creditedTotal = invoiceId => creditsOf(invoiceId).reduce((sum, {amount}) => sum.add(amount), toDecimal(0))
// Before an invoice is cancelled: a credit of it that stands would be left as the customer's for nothing billed (a supplier's, ours for
// no bill), so it is cancelled first. One paid out as a refund has given the money back, and the invoice stays with it.
function requireNoCredit(invoiceId) {
    const credits = creditsOf(invoiceId).map(({record}) => record.invoiceId).sort()
    if (!credits.length) return
    const paid = Array.from(
        find("mantle.account.payment.Payment", {paymentTypeEnumId: "PtRefund"})
            .condition("forInvoiceId", "in", credits)
            .condition("statusId", "in", ["PmntDelivered", "PmntConfirmed"])
            .orderBy("paymentId")
            .list()
    )[0]
    denied(
        "INVOICE_CREDITED",
        paid
            ? `Credit ${paid.forInvoiceId} of invoice ${invoiceId} was paid out as refund ${paid.paymentId}, so the invoice is not cancelled`
            : `Invoice ${invoiceId} has a credit that stands; cancel credit ${credits.join(", ")} first`
    )
}
// What the refunds that pay a credit out and are not done yet, except one of them, take of it: their gateway may have paid them.
const refunding = (invoiceId, exceptPaymentId = null) =>
    Array.from(
        find("mantle.account.payment.Payment", {forInvoiceId: invoiceId, paymentTypeEnumId: "PtRefund"})
            .condition("statusId", "in", ["PmntProposed", "PmntPromised", "PmntAuthorized"])
            .list()
    )
        .filter(row => row.paymentId !== exceptPaymentId)
        .reduce((sum, row) => sum.add(row.amount ?? 0), toDecimal(0))
// Before a refund that pays a credit out is sent or delivered: no more than is left of the credit, the refunds on their way aside.
function requireRefundLeft({paymentId, forInvoiceId}, amount) {
    if (!forInvoiceId) return
    const credit = find(invoiceEntity, {invoiceId: forInvoiceId}).useCache(false).forNoKeyUpdate(true).one()
    const left = toDecimal(credit.unpaidTotal ?? 0).subtract(refunding(forInvoiceId, paymentId))
    if (toDecimal(amount).compare(left) > 0)
        denied(
            "CREDIT_USED",
            "Credit " + forInvoiceId + " has " + ec.l10n.formatCurrency(left, credit.currencyUomId) + " left to refund; the rest is used"
        )
}
// What one of an invoice's creditsOf credits of it, less what is applied between the two.
function creditUnapplied({record, amount}, toInvoiceId) {
    const {invoiceId} = record
    const applied = [
        ...rows("mantle.account.payment.PaymentApplication", {invoiceId, toInvoiceId}),
        ...rows("mantle.account.payment.PaymentApplication", {invoiceId: toInvoiceId, toInvoiceId: invoiceId})
    ]
    return applied.reduce((rest, row) => rest.subtract(row.amountApplied ?? 0), amount)
}
// What of it may still be applied to the invoice: within the credit's balance less what is on its way back to the customer.
function creditLeft(credit, toInvoiceId) {
    const left = creditUnapplied(credit, toInvoiceId)
    const balance = totals(credit.record).unpaidTotal.subtract(refunding(credit.record.invoiceId))
    return left.compare(balance) < 0 ? left : balance
}
// The ids of an invoice's credits with something left for it.
const openCreditIds = invoiceId =>
    creditsOf(invoiceId)
        .filter(credit => creditLeft(credit, invoiceId).compare(0) > 0)
        .map(({record}) => record.invoiceId)
// The ids of the invoices a credit is of.
function creditedIds(record) {
    if (record.creditForInvoiceId) return [record.creditForInvoiceId]
    const ids = rows(returnBilling, {invoiceId: record.invoiceId}).map(row => row.originalInvoiceId)
    return [...new Set(ids.filter(Boolean))].sort()
}
// Whether a credit and an invoice can be applied to each other: both issued, in one currency, the parties of one the other's
// the other way round.
const opposite = (credit, invoice) =>
    ![credit, invoice].some(row => draftStatuses.includes(row.statusId) || row.statusId === "InvoiceCancelled") &&
    credit.currencyUomId === invoice.currencyUomId &&
    credit.fromPartyId === invoice.toPartyId &&
    credit.toPartyId === invoice.fromPartyId
// The invoices a credit is of, each with the most that may be applied to it now: what is left of the credit for it within its
// own balance, nothing where the two cannot be applied to each other.
const creditTargets = record =>
    creditedIds(record).map(invoiceId => {
        const invoice = one(invoiceEntity, {invoiceId})
        const credit = opposite(record, invoice) && creditsOf(invoiceId).find(row => row.record.invoiceId === record.invoiceId)
        const left = credit ? creditLeft(credit, invoiceId) : toDecimal(0)
        const {unpaidTotal} = storedTotals(invoice)
        const amount = left.compare(unpaidTotal) < 0 ? left : unpaidTotal
        return {invoiceId, amount: amount.compare(0) > 0 ? amount : toDecimal(0)}
    })
// The totals Mantle stores on the Invoice (update#InvoiceTotals, run by the InvoiceItem and PaymentApplication EECAs).
function storedTotals(row) {
    const appliedPayments = toDecimal(row.appliedPaymentsTotal ?? 0)
    return {
        invoiceTotal: toDecimal(row.invoiceTotal ?? 0),
        appliedPayments,
        appliedPaymentsTotal: appliedPayments,
        unpaidTotal: toDecimal(row.unpaidTotal ?? 0),
        currencyUomId: row.currencyUomId
    }
}
// The stored totals of an invoice, read again so a change earlier in the transaction is included.
function totals(record) {
    return storedTotals(one(invoiceEntity, {invoiceId: record.invoiceId}) || record)
}
// The stored totals of several invoices by invoice ID; with asOfDate also the applications on or before it, and the
// applied and unpaid amounts as of that date.
function totalsMany(records, asOfDate = null) {
    if (!records.length) return {}
    const ids = records.map(row => row.invoiceId)
    const stored = Object.fromEntries(
        Array.from(find(invoiceEntity).condition("invoiceId", "in", ids).list()).map(row => [row.invoiceId, row])
    )
    const values = Object.fromEntries(records.map(row => [row.invoiceId, storedTotals(stored[row.invoiceId] || row)]))
    if (asOfDate == null) return values
    for (const value of Object.values(values)) {
        value.applications = []
        value.appliedPayments = toDecimal(0)
    }
    const cf = ec.entity.conditionFactory
    const applications = find("mantle.account.payment.PaymentApplication")
        .condition(cf.makeCondition([cf.makeCondition("invoiceId", "in", ids), cf.makeCondition("toInvoiceId", "in", ids)], "or"))
        .condition("appliedDate", "less-equals", asOfDate)
    for (const item of applications.list())
        for (const id of new Set([item.invoiceId, item.toInvoiceId].filter(id => values[id]))) {
            values[id].appliedPayments = values[id].appliedPayments.add(item.amountApplied || 0)
            values[id].applications.push(map(item))
        }
    for (const value of Object.values(values)) {
        value.appliedPaymentsTotal = value.appliedPayments
        value.unpaidTotal = value.invoiceTotal.subtract(value.appliedPayments)
    }
    return values
}
// The open holds of the invoices given (InvoiceHold with no releasedDate), by invoice ID.
function openHolds(invoiceIds) {
    const ids = [...new Set(Array.from(invoiceIds || []).filter(Boolean))]
    if (!ids.length) return {}
    const holds = {}
    const found = find("mantle.account.invoice.InvoiceHold")
        .condition("invoiceId", "in", ids)
        .condition("releasedDate", "is-null", null)
        .orderBy("placedDate")
        .list()
    for (const row of Array.from(found)) (holds[row.invoiceId] = holds[row.invoiceId] || []).push(map(row))
    return holds
}
// The hold guard: a payable with an open hold is not approved and no payment or credit is applied to it.
function requireNotHeld(invoiceId) {
    const held = openHolds([invoiceId])[invoiceId]
    if (!held) return
    const reason = one("moqui.basic.Enumeration", {enumId: held[0].holdReasonEnumId})
    denied("INVOICE_HELD", "Bill " + invoiceId + " is on hold (" + (reason?.description || held[0].holdReasonEnumId) + ")")
}
// Place a hold on a bill whose scope the caller has checked: refuses a receivable, a cancelled or paid bill, a reason that
// is not an InvoiceHoldReason and, unless existingOk, a second open hold for the same reason (an existing one is then
// answered). hold#Invoice calls it after its INVOICE_HOLD check, the bill match after its INVOICE_MATCH check, and the
// match re-evaluation job, which has no user, for the match exception.
function placeHold(scope, holdReasonEnumId, holdComment, options = {}) {
    if (scope.receivable) denied("PAYABLE_ONLY", "Only a bill is held")
    if (["InvoiceCancelled", "InvoicePmtSent"].includes(scope.record.statusId))
        denied("HOLD_STATE_INVALID", "A cancelled or paid bill is not held")
    const reason = one("moqui.basic.Enumeration", {enumId: holdReasonEnumId})
    if (reason?.enumTypeId !== "InvoiceHoldReason") denied("HOLD_REASON_INVALID", "Choose a hold reason")
    const invoiceId = scope.record.invoiceId
    const open = find("mantle.account.invoice.InvoiceHold", {invoiceId, holdReasonEnumId})
        .condition("releasedDate", "is-null", null)
        .one()
    if (open) {
        if (options.existingOk) return {invoiceHoldId: open.invoiceHoldId, placed: false}
        denied("HOLD_EXISTS", "Bill " + invoiceId + " is already on hold for " + reason.description)
    }
    const created = call("create#mantle.account.invoice.InvoiceHold", {
        invoiceId,
        organizationPartyId: scope.organizationPartyId || null,
        direction: "payable",
        holdReasonEnumId,
        holdComment: holdComment == null ? null : String(holdComment).slice(0, 4000),
        reviewDate: options.reviewDate ?? null,
        placedByUserId: ec.user.userId || null,
        placedDate: ec.user.nowTimestamp
    })
    return {invoiceHoldId: created.invoiceHoldId, placed: true}
}
function escapeHtml(value) {
    const entities = {"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"}
    return String(value ?? "").replace(/[&<>"']/g, character => entities[character])
}
// The source key of a prompt-payment discount credit, which create#InvoiceCreditMemo sets once PaymentTerms confirmed the
// discount the original's terms offer (SEC-BOS-127: the one credit kind issued with no approver whatever its amount).
const promptDiscountKey = originalInvoiceId => "prompt-discount:" + originalInvoiceId
// The linked credits of an original issued with no approver (no approval of its book) that are neither a return's credit
// (ReturnItemBilling) nor a prompt-payment discount: what the write-off tolerance has let through for it already.
function toleratedCreditTotal(organizationPartyId, originalInvoiceId, exceptInvoiceId) {
    if (!originalInvoiceId) return toDecimal(0)
    const unissued = ["InvoiceInProcess", "InvoiceIncoming", "InvoiceReceived", "InvoiceCancelled"]
    const credits = rows("mantle.account.invoice.InvoiceAndOrganization", {creditForInvoiceId: originalInvoiceId, organizationPartyId}).filter(
        row =>
            row.invoiceId !== exceptInvoiceId &&
            !unissued.includes(row.statusId) &&
            !ec.resource.script("component://mr-mantle/service/mantle/account/InvoiceApprovals.js").everApproved(row) &&
            row.workflowSourceKey !== promptDiscountKey(originalInvoiceId) &&
            !find("mantle.order.return.ReturnItemBilling", {invoiceId: row.invoiceId}).count()
    )
    if (!credits.length) return toDecimal(0)
    return Object.values(totalsMany(credits)).reduce((sum, row) => sum.add(row.invoiceTotal ?? 0), toDecimal(0))
}
// SEC-BOS-127: whether a write-off or a linked customer credit of the amount is within the organization's write-off tolerance
// (AccountingPolicy.writeOffToleranceAmount, in its base currency; none or 0 tolerates nothing), so a user without
// INVOICE_APPROVE makes it with no approver. The tolerance is the original invoice's in all: the credits it let through for
// the invoice before (toleratedCreditTotal) and earlier rows of the same request (alreadyAmount) count against it, so
// splitting a write-off clears no more.
function writeOffTolerated(organizationPartyId, amount, currencyUomId, originalInvoiceId, exceptInvoiceId, alreadyAmount) {
    const preference = policy.preference(organizationPartyId)
    const tolerance = policy.accountingPolicy(organizationPartyId).writeOffToleranceAmount
    if (tolerance == null || toDecimal(tolerance).compare(0) <= 0) return false
    if (!currencyUomId || currencyUomId !== preference.baseCurrencyUomId) return false
    const total = toDecimal(amount ?? 0)
        .add(toleratedCreditTotal(organizationPartyId, originalInvoiceId, exceptInvoiceId || null))
        .add(toDecimal(alreadyAmount ?? 0))
    return total.compare(toDecimal(tolerance)) <= 0
}
;({
    entityLib,
    amount: entityLib.amount,
    json: entityLib.json,
    check: entityLib.check,
    policy,
    access,
    invoiceEntity,
    operationEntity,
    checkedFind,
    find,
    one,
    rows,
    call,
    uncheckedCall,
    ms,
    map,
    display,
    invoiceDisplay,
    invoiceCalendarDays,
    hash,
    has,
    denied,
    requirePermission,
    organization,
    invoice,
    readInvoice,
    projectEditor,
    projectEditorOf,
    projectIssuer,
    requireProjectEditor,
    invoiceProjectIds,
    readable,
    writeInvoice,
    revision,
    fingerprint,
    operation,
    complete,
    previous,
    lineTotal,
    creditsOf,
    creditedTotal,
    requireNoCredit,
    refunding,
    requireRefundLeft,
    creditUnapplied,
    creditLeft,
    openCreditIds,
    creditedIds,
    creditTargets,
    creditedIds,
    draftStatuses,
    storedTotals,
    totals,
    totalsMany,
    partyNames,
    page,
    probe,
    openHolds,
    requireNotHeld,
    placeHold,
    escapeHtml,
    writeOffTolerated,
    promptDiscountKey
})
