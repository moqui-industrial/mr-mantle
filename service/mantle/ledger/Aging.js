// The aging of an organization's receivables or payables as of a day (LedgerReportServices.run#Aging; design-accounting
// §13 Aging, F36): each invoice open on that day (issued by then, less what was applied by then), each portion of its due
// schedule in the bucket of its days past due on that day. Days are calendar days compared in JavaScript, so a past day
// buckets the same on every database. More open invoices than one report reads are named (complete false), never cut
// silently, and every open invoice is counted: a party the user may not name (another user's personal contact) under its
// ID (EntityLib.partyName).
const policy = ec.resource.script("component://mr-mantle/service/mantle/ledger/AccountingPolicy.js")
const zones = ec.resource.script("component://mr-mantle/service/mantle/party/TimeZones.js")
const invoiceLib = ec.resource.script("component://mr-mantle/service/mantle/account/InvoiceWorkflowLib.js")
const terms = () => ec.resource.script("component://mr-mantle/service/mantle/account/PaymentTerms.js")
const {find, denied} = policy
const I = "mantle.account.invoice.InvoiceAndOrganization"
const balances = ec.resource.script("component://mr-mantle/service/mantle/ledger/InvoiceBalances.js")
const INVOICE_LIMIT = 5000
// the statuses an invoice can be overdue in: issued, and a bill approved
const OVERDUE_STATUSES = ["InvoiceFinalized", "InvoiceSent", "InvoiceAcked", "InvoiceApproved"]
const BATCH = 500
// today in an organization's zone
const today = organizationPartyId => policy.todayOf(organizationPartyId)
const dayNumber = day => {
    const [year, month, date] = String(day).split("-").map(Number)
    return Date.UTC(year, month - 1, date) / 86400000
}
// the day of a value: a day text as it is, else the timestamp's day in its organization's zone
const dayOf = (value, organizationPartyId = null) =>
    value == null || value === ""
        ? null
        : /^\d{4}-\d{2}-\d{2}$/.test(String(value))
          ? String(value)
          : policy.lib.bookDay(null, value, organizationPartyId)
// an invoice's book day: its accounting day (a date field, the day it names whatever the zone), else its invoice
// timestamp's day in its organization's zone
const invoiceDayOf = (invoice, organizationPartyId) =>
    invoice.accountingDate != null && invoice.accountingDate !== ""
        ? policy.calendarDateText(invoice.accountingDate)
        : dayOf(invoice.invoiceDate, organizationPartyId)

function buckets(periodDays) {
    const labels = ["Current"]
    for (let index = 0; index < 4; index++) labels.push(index * periodDays + 1 + "–" + (index + 1) * periodDays + " days")
    labels.push("Over " + 4 * periodDays + " days")
    return labels
}
// The bucket of a portion due on a day, as of another: 0 not yet due (or due that day), 1–4 the periods, 5 beyond.
function bucketOf(dueDay, asOf, periodDays) {
    if (!dueDay) return 0
    const late = dayNumber(asOf) - dayNumber(dueDay)
    if (late <= 0) return 0
    return Math.min(5, Math.ceil(late / periodDays))
}
const empty = () => [0, 1, 2, 3, 4, 5].map(() => toDecimal(0))

// The open portions of invoices, as of the end of a day (now when none is given): what each invoice still owes, and each
// portion of its due schedule (PaymentTerms.schedules) with what is left of it, what was applied settling the earliest
// portions first; a portion past the schedule (rounding, or a total changed since it was written) is due on the invoice's
// due day. Invoices with nothing open are left out. Aging, dunning and the credit check age by these portions.
function openPortions(invoices, asOfEnd = null) {
    const list = Array.from(invoices || [])
    if (!list.length) return {}
    const totals = invoiceLib.totalsMany(list, asOfEnd)
    const schedules = terms().schedules(list, asOfEnd || ec.user.nowTimestamp)
    const out = {}
    for (const invoice of list) {
        const value = totals[invoice.invoiceId]
        if (!value || value.unpaidTotal.isZero()) continue
        const org = policy.internalOrganizationOf(invoice)
        const fallbackDay = policy.calendarDateText(invoice.dueDate) || invoiceDayOf(invoice, org)
        const portions = []
        const rows = schedules[invoice.invoiceId]?.rows || []
        if (!rows.length || value.unpaidTotal.compare(0) < 0) portions.push({dueDay: fallbackDay, amount: value.unpaidTotal})
        else {
            let paid = value.invoiceTotal.subtract(value.unpaidTotal)
            let aged = toDecimal(0)
            for (const portion of rows) {
                let left = toDecimal(portion.amount ?? 0)
                const settled = paid.compare(left) >= 0 ? left : paid.compare(0) > 0 ? paid : toDecimal(0)
                left = left.subtract(settled)
                paid = paid.subtract(settled)
                if (left.isZero()) continue
                portions.push({dueDay: portion.dueDateText || fallbackDay, amount: left})
                aged = aged.add(left)
            }
            const rest = value.unpaidTotal.subtract(aged)
            if (!rest.isZero()) portions.push({dueDay: fallbackDay, amount: rest})
        }
        out[invoice.invoiceId] = {invoiceTotal: value.invoiceTotal, unpaidTotal: value.unpaidTotal, portions}
    }
    return out
}
// What of each invoice is past due on a day (portions due before it) and its oldest such due day; with asOfEnd (a past
// day's end) what was open then.
function pastDue(invoices, day, asOfEnd = null) {
    const opens = openPortions(invoices, asOfEnd)
    const out = {}
    for (const [invoiceId, value] of Object.entries(opens)) {
        const due = value.portions.filter(portion => portion.dueDay && portion.dueDay < day)
        if (!due.length) continue
        const oldest = due.map(portion => portion.dueDay).sort()[0]
        out[invoiceId] = {
            amount: due.reduce((sum, portion) => sum.add(portion.amount), toDecimal(0)),
            oldestDueDay: oldest,
            daysOverdue: dayNumber(day) - dayNumber(oldest),
            unpaidTotal: value.unpaidTotal
        }
    }
    return out
}

// Overdue (Big-Reviews1 1.12): an invoice is overdue when a portion of its due schedule was due before its organization's
// today and is unpaid (pastDue on that day; with no schedule, its due day). So an invoice is not overdue on its due day,
// and one whose due date is later is overdue by an earlier instalment. overdueNow answers it for invoices read, by ID.
function overdueNow(invoices) {
    const byOrganization = new Map()
    for (const invoice of Array.from(invoices || [])) {
        const organizationPartyId = policy.internalOrganizationOf(invoice)
        if (!byOrganization.has(organizationPartyId)) byOrganization.set(organizationPartyId, [])
        byOrganization.get(organizationPartyId).push(invoice)
    }
    const out = {}
    for (const [organizationPartyId, list] of byOrganization)
        for (let start = 0; start < list.length; start += BATCH)
            Object.assign(out, pastDue(list.slice(start, start + BATCH), today(organizationPartyId)))
    return out
}
// Which invoices of a find are overdue (overdueNow), as a condition on its entity for a list and its count: due before
// their organization's today, or due later and overdue by an earlier portion of their due schedule, or with no
// due date and overdue by their invoice day. Credits are never overdue (as dunning has it). The invoices due later are
// only those with a portion before the day, read in SQL with the unpaid ones of the organizations (InvoiceDuePortionOpen),
// at most INVOICE_LIMIT, and those with no due date at most INVOICE_LIMIT; past either, incomplete is true. ids are those due
// later or with no due date that are overdue, for a list of what is not. openFind makes
// a new find of the open invoices to look at (unpaid, of the organizations given); with more than one organization its
// entity has organizationPartyId. options.direction (receivable or payable) and options.statuses (the issued ones by
// default) narrow both reads. options.partyId is the counterparty that openFind is of, when it is of one: without it the
// first read, and so its limit, is of every counterparty's instalments.
function overdue(openFind, organizationPartyIds, options = {}) {
    const cf = ec.entity.conditionFactory
    const organizations = [...new Set([].concat(organizationPartyIds ?? []).filter(Boolean))]
    const days = (organizations.length ? organizations : [null]).map(organizationPartyId => ({
        organizationPartyId,
        day: today(organizationPartyId)
    }))
    const each = condition =>
        cf.makeCondition(
            days.map(entry =>
                organizations.length > 1
                    ? cf.makeCondition(
                          [cf.makeCondition("organizationPartyId", "equals", entry.organizationPartyId), condition(entry)],
                          "and"
                      )
                    : condition(entry)
            ),
            "or"
        )
    const notCredit = balances.creditCondition(false)
    const byDueDate = cf.makeCondition([each(entry => cf.makeCondition("dueDate", "less", entry.day)), notCredit], "and")
    const later = each(entry => cf.makeCondition("dueDate", "greater-equals", entry.day))
    const lastDay = days.map(entry => entry.day).sort()[days.length - 1]
    const statuses = options.statuses?.length ? Array.from(options.statuses) : OVERDUE_STATUSES
    let portions = find("mantle.account.invoice.InvoiceDuePortionOpen")
        .condition("statusId", "in", statuses)
        .condition("portionDueDate", "less", lastDay)
        .condition("unpaidTotal", "greater", toDecimal(0))
        .condition(notCredit)
        .condition(later)
    if (organizations.length) portions = portions.condition("organizationPartyId", "in", organizations)
    if (options.direction) portions = portions.condition("direction", options.direction)
    if (options.partyId)
        portions = portions.condition(
            cf.makeCondition(
                ["fromPartyId", "toPartyId"].map(field => cf.makeCondition(field, "equals", options.partyId)),
                "or"
            )
        )
    const scheduledIds = Array.from(
        portions
            .selectField("invoiceId")
            .distinct(true)
            .orderBy("invoiceId")
            .limit(INVOICE_LIMIT + 1)
            .list()
    ).map(row => row.invoiceId)
    const undated = Array.from(
        openFind()
            .condition("dueDate", "is-null", null)
            .condition("statusId", "in", statuses)
            .condition(notCredit)
            .orderBy("invoiceId")
            .limit(INVOICE_LIMIT + 1)
            .list()
    )
    const incomplete = scheduledIds.length > INVOICE_LIMIT || undated.length > INVOICE_LIMIT
    if (incomplete)
        ec.logger.warn("Overdue: more than " + INVOICE_LIMIT + " invoices to check for an instalment or an invoice day")
    const ids = Object.keys(overdueNow(undated.slice(0, INVOICE_LIMIT)))
    const scheduled = scheduledIds.slice(0, INVOICE_LIMIT)
    for (let start = 0; start < scheduled.length; start += BATCH) {
        const batch = Array.from(
            openFind()
                .condition("invoiceId", "in", scheduled.slice(start, start + BATCH))
                .condition(later)
                .condition(notCredit)
                .list()
        )
        ids.push(...Object.keys(overdueNow(batch)))
    }
    return {
        // the invoices overdue though not by their due date
        ids,
        condition: ids.length ? cf.makeCondition([byDueDate, cf.makeCondition("invoiceId", "in", ids)], "or") : byDueDate,
        incomplete
    }
}
// overdue's condition alone.
const overdueCondition = (openFind, organizationPartyIds, options = {}) =>
    overdue(openFind, organizationPartyIds, options).condition

// The unapplied payments of the organization's side on a day, by party and currency: each delivered or confirmed payment
// with the party (from the party on receivables, to it on payables) made by the end of the day, less what was applied
// to it by then in the organization's book. Internal transfers and settlements between organizations are left out, and
// payroll's payments for a user who does not read payroll.
function unappliedPayments(organizationPartyId, payable, asOfEnd, p) {
    const direction = payable ? "payable" : "receivable"
    let query = find("mantle.account.payment.PaymentAndOrganization", {organizationPartyId, direction})
        .condition("paymentTypeEnumId", "not-in", ["PtInternalTransfer", "PtOrgSettlement"])
        .condition("statusId", "in", ["PmntDelivered", "PmntConfirmed"])
        .condition("amount", "greater", toDecimal(0))
        .condition("effectiveDate", "less-equals", asOfEnd)
        .condition(payable ? "fromPartyId" : "toPartyId", organizationPartyId)
    if (p.partyId) query = query.condition(payable ? "toPartyId" : "fromPartyId", p.partyId)
    if (p.currencyUomId) query = query.condition("amountUomId", p.currencyUomId)
    const origin = ec.resource.script("component://mr-mantle/service/mantle/account/PayrollOrigin.js")
    if (!origin.canRead() && origin.paymentCondition()) query = query.condition(origin.paymentCondition())
    const payments = Array.from(
        query
            .orderBy("paymentId")
            .limit(INVOICE_LIMIT + 1)
            .list()
    )
    const applied = {}
    for (let start = 0; start < Math.min(payments.length, INVOICE_LIMIT); start += BATCH)
        for (const row of find("mantle.account.payment.PaymentOrgApplicationSummary", {organizationPartyId, direction})
            .condition(
                "paymentId",
                "in",
                payments.slice(start, start + BATCH).map(row => row.paymentId)
            )
            .condition("appliedDate", "less-equals", asOfEnd)
            .selectField("paymentId,amountApplied")
            .list())
            applied[row.paymentId] = (applied[row.paymentId] || toDecimal(0)).add(row.amountApplied ?? 0)
    const out = new Map()
    for (const payment of payments.slice(0, INVOICE_LIMIT)) {
        const left = toDecimal(payment.amount ?? 0).subtract(applied[payment.paymentId] || toDecimal(0))
        if (left.compare(0) <= 0) continue
        const partyId = payable ? payment.toPartyId : payment.fromPartyId
        const key = (partyId || "") + "|" + payment.amountUomId
        out.set(key, (out.get(key) || toDecimal(0)).add(left))
    }
    return {byPartyCurrency: out, incomplete: payments.length > INVOICE_LIMIT}
}

function aging(p) {
    const payable = p.invoiceType === "payable"
    const s = policy.organization(p, "read")
    const c = s.capabilities
    if (!(c.reportRead || c.admin || c.systemAdmin || (payable ? c.apRead : c.arRead)))
        denied("PERMISSION_DENIED", (payable ? "Payables" : "Receivables") + " or report read authority is required")
    const organizationPartyId = s.organizationPartyId
    // a calendar day (a Date parameter), not a moment in the user's zone
    const asOf = p.asOfDate ? policy.calendarDateText(p.asOfDate) : today(organizationPartyId)
    if (asOf > today(organizationPartyId)) denied("AS_OF_FUTURE", "Age as of today or an earlier day")
    const periodDays = Math.max(1, Math.min(365, Number(p.periodDays) || 30))
    // the age of an open amount: by the due day of each portion of its due schedule (the default), or by its invoice day
    const byInvoiceDay = p.ageBy === "invoiceDate"
    const asOfEnd = ec.l10n.parseTimestamp(
        asOf + " 23:59:59.999",
        "yyyy-MM-dd HH:mm:ss.SSS",
        null,
        zones.organizationZone(organizationPartyId)
    )
    const scoped = query => {
        let q = balances.scope(query, organizationPartyId, payable, p.partyId).condition("invoiceDate", "less-equals", asOfEnd)
        if (p.currencyUomId) q = q.condition("currencyUomId", p.currencyUomId)
        return q
    }
    // open as of the day: unpaid now, or paid by an application after it
    const ids = new Set()
    for (const row of scoped(find(I))
        .condition("unpaidTotal", "not-equals", toDecimal(0))
        .selectField("invoiceId")
        .orderBy("invoiceId")
        .limit(INVOICE_LIMIT + 1)
        .list())
        ids.add(row.invoiceId)
    for (const view of [
        "mantle.account.payment.PaymentApplicationAndInvoice",
        "mantle.account.payment.PaymentApplicationToInvoice"
    ])
        for (const row of scoped(find(view))
            .condition("appliedDate", "greater", asOfEnd)
            .selectField("invoiceId")
            .distinct(true)
            .limit(INVOICE_LIMIT + 1)
            .list())
            ids.add(row.invoiceId)
    const incomplete = ids.size > INVOICE_LIMIT
    const candidateIds = Array.from(ids).sort().slice(0, INVOICE_LIMIT)
    const groups = new Map()
    const group = (partyId, currency) => {
        const key = (partyId || "") + "|" + currency
        if (!groups.has(key))
            groups.set(key, {partyId, currencyUomId: currency, amounts: empty(), invoiceCount: 0, unapplied: toDecimal(0)})
        return groups.get(key)
    }
    // with a party or detail Y, a row for each open invoice
    const withDetail = !!p.partyId || p.detail === "Y"
    const detailRows = []
    let invoiceCount = 0,
        read = 0
    const names = {}
    // a party partyNames leaves out (another user's personal contact) is counted, named by its ID (partyName); an invoice
    // with no party is counted under none
    const nameOf = partyId => {
        if (!partyId) return ec.l10n.localize("No party")
        if (!names[partyId]) names[partyId] = policy.lib.partyName(partyId)
        return names[partyId]
    }
    for (let start = 0; start < candidateIds.length; start += BATCH) {
        const batch = Array.from(
            scoped(find(I))
                .condition("invoiceId", "in", candidateIds.slice(start, start + BATCH))
                .list()
        )
        read += batch.length
        if (!batch.length) continue
        const opens = openPortions(batch, asOfEnd)
        const open = batch.filter(row => opens[row.invoiceId])
        if (!open.length) continue
        Object.assign(names, policy.lib.partyNames(open.map(row => balances.counterparty(row, payable))))
        // People P27 (AC-23): a payroll-origin invoice is a reader of payroll's; anyone else sees them as one "Payroll" row a
        // currency, so the totals still reconcile, and never its person or its detail
        const origin = ec.resource.script("component://mr-mantle/service/mantle/account/PayrollOrigin.js")
        const payroll = origin.canRead() ? new Set() : new Set(origin.payrollInvoiceIds(open.map(row => row.invoiceId)))
        for (const invoice of open) {
            const masked = payroll.has(invoice.invoiceId)
            const partyId = masked ? "_PAYROLL_" : balances.counterparty(invoice, payable) || null
            if (masked) names[partyId] = "Payroll"
            const value = opens[invoice.invoiceId]
            const currency = invoice.currencyUomId
            const invoiceDay = invoiceDayOf(invoice, organizationPartyId) || null
            const portions = byInvoiceDay ? [{dueDay: invoiceDay, amount: value.unpaidTotal}] : value.portions
            const amounts = empty()
            for (const portion of portions) {
                const index = bucketOf(portion.dueDay, asOf, periodDays)
                amounts[index] = amounts[index].add(balances.signed(invoice, portion.amount))
            }
            invoiceCount++
            const row = group(partyId, currency)
            row.invoiceCount++
            for (let index = 0; index < 6; index++) row.amounts[index] = row.amounts[index].add(amounts[index])
            if (withDetail && !masked) {
                // the row ages by its oldest open portion: its bucket and days past due are that portion's
                const oldest =
                    portions
                        .map(portion => portion.dueDay)
                        .filter(Boolean)
                        .sort()[0] || null
                detailRows.push(
                    Object.assign(
                        {
                            invoiceId: invoice.invoiceId,
                            partyId,
                            partyName: nameOf(partyId),
                            invoiceTypeEnumId: invoice.invoiceTypeEnumId,
                            statusId: invoice.statusId,
                            referenceNumber: invoice.referenceNumber || "",
                            invoiceDateText: invoiceDay || "",
                            dueDateText: policy.calendarDateText(invoice.dueDate),
                            currencyUomId: currency,
                            invoiceTotal: balances.signed(invoice, value.invoiceTotal),
                            appliedTotal: balances.signed(invoice, value.invoiceTotal.subtract(value.unpaidTotal)),
                            openAmount: balances.signed(invoice, value.unpaidTotal),
                            bucket: bucketOf(oldest, asOf, periodDays),
                            daysPastDue: oldest ? Math.max(0, dayNumber(asOf) - dayNumber(oldest)) : 0
                        },
                        shape(amounts, currency, false)
                    )
                )
            }
        }
    }
    const payments = unappliedPayments(organizationPartyId, payable, asOfEnd, p)
    for (const [key, amount] of payments.byPartyCurrency) {
        const [partyId, currency] = key.split("|")
        group(partyId || null, currency).unapplied = amount
    }
    const rows = Array.from(groups.values())
        .map(group =>
            Object.assign(
                {
                    partyId: group.partyId,
                    partyName: nameOf(group.partyId),
                    currencyUomId: group.currencyUomId,
                    invoiceCount: group.invoiceCount
                },
                shape(group.amounts, group.currencyUomId),
                net(group.amounts, group.unapplied, group.currencyUomId)
            )
        )
        .sort((a, b) => a.currencyUomId.localeCompare(b.currencyUomId) || b.total.compare(a.total))
    const byCurrency = new Map()
    for (const group of groups.values()) {
        if (!byCurrency.has(group.currencyUomId)) byCurrency.set(group.currencyUomId, {amounts: empty(), unapplied: toDecimal(0)})
        const sums = byCurrency.get(group.currencyUomId)
        for (let index = 0; index < 6; index++) sums.amounts[index] = sums.amounts[index].add(group.amounts[index])
        sums.unapplied = sums.unapplied.add(group.unapplied)
    }
    const totals = Array.from(byCurrency.entries())
        .map(([currency, sums]) =>
            Object.assign({currencyUomId: currency}, shape(sums.amounts, currency), net(sums.amounts, sums.unapplied, currency))
        )
        .sort((a, b) => a.currencyUomId.localeCompare(b.currencyUomId))
    // the invoice rows a page at a time, by party, currency and invoice day
    detailRows.sort(
        (a, b) =>
            String(a.partyName).localeCompare(String(b.partyName)) ||
            a.currencyUomId.localeCompare(b.currencyUomId) ||
            a.invoiceDateText.localeCompare(b.invoiceDateText) ||
            a.invoiceId.localeCompare(b.invoiceId)
    )
    const pageSize = Math.min(500, Math.max(1, Number(p.pageSize) || 500))
    const pageMaxIndex = Math.max(0, Math.ceil(detailRows.length / pageSize) - 1)
    const pageIndex = Math.min(pageMaxIndex, Math.max(0, Number(p.pageIndex) || 0))
    const complete = !incomplete && !payments.incomplete
    return {
        organizationPartyId,
        asOfDate: asOf,
        asOfDateText: asOf,
        invoiceType: payable ? "payable" : "receivable",
        ageBy: byInvoiceDay ? "invoiceDate" : "dueDate",
        periodDays,
        bucketLabels: buckets(periodDays),
        agingRows: rows,
        totals,
        detailRows: detailRows.slice(pageIndex * pageSize, (pageIndex + 1) * pageSize),
        detailRowsCount: detailRows.length,
        detailPageIndex: pageIndex,
        detailPageSize: pageSize,
        detailPageMaxIndex: pageMaxIndex,
        invoiceCount,
        complete,
        incompleteReason: complete
            ? null
            : incomplete
              ? "More than " +
                INVOICE_LIMIT +
                " invoices were open on the day; the report covers the first " +
                read +
                ". Choose a customer or currency to see the rest."
              : "More than " + INVOICE_LIMIT + " payments were read for what is unapplied. Choose a party or currency."
    }
}
// The bucket amounts of a row, each rounded to its currency, and their total; with total false, without the total.
function shape(amounts, currency, total = true) {
    const out = {
        current: ec.l10n.roundCurrency(amounts[0], currency),
        period1: ec.l10n.roundCurrency(amounts[1], currency),
        period2: ec.l10n.roundCurrency(amounts[2], currency),
        period3: ec.l10n.roundCurrency(amounts[3], currency),
        period4: ec.l10n.roundCurrency(amounts[4], currency),
        periodRemaining: ec.l10n.roundCurrency(amounts[5], currency)
    }
    if (total)
        out.total = ec.l10n.roundCurrency(
            amounts.reduce((sum, amount) => sum.add(amount), toDecimal(0)),
            currency
        )
    return out
}
// What is unapplied of a row's payments, and the balance due net of it.
function net(amounts, unapplied, currency) {
    const total = amounts.reduce((sum, amount) => sum.add(amount), toDecimal(0))
    return {
        unappliedTotal: ec.l10n.roundCurrency(unapplied, currency),
        balanceDue: ec.l10n.roundCurrency(total.subtract(unapplied), currency)
    }
}

;({
    bucketOf,
    openPortions,
    pastDue,
    overdueNow,
    overdue,
    overdueCondition,
    execute(op, parameters) {
        if (op !== "aging") throw new Error("Unknown aging operation " + op)
        return aging(parameters)
    }
})
