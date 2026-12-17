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
        const fallbackDay = dayOf(invoice.dueDate, org) || dayOf(invoice.accountingDate, org) || dayOf(invoice.invoiceDate, org)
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
// The condition, on the entity of a find, that its invoices are overdue (overdueNow), for a list and its count: due before
// the start of their organization's today, or due later (or with no due date) and overdue by an earlier portion of their
// due schedule, read for at most INVOICE_LIMIT such invoices, credits left out. openFind makes a new find of the open
// invoices to look at (unpaid, of the organizations given); with more than one organization its entity has
// organizationPartyId.
function overdueCondition(openFind, organizationPartyIds) {
    const cf = ec.entity.conditionFactory
    const organizations = [...new Set([].concat(organizationPartyIds ?? []).filter(Boolean))]
    const days = (organizations.length ? organizations : [null]).map(organizationPartyId => {
        const day = today(organizationPartyId)
        return {organizationPartyId, day, start: policy.dayStartOf(day, organizationPartyId)}
    })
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
    const byDueDate = each(entry => cf.makeCondition("dueDate", "less", entry.start))
    const later = each(entry =>
        cf.makeCondition(
            [cf.makeCondition("dueDate", "greater-equals", entry.start), cf.makeCondition("dueDate", "is-null", null)],
            "or"
        )
    )
    const lastDay = days.map(entry => entry.day).sort()[days.length - 1]
    // a credit is never overdue by its schedule or its invoice day (as dunning has it)
    const notCredit = cf.makeCondition(
        [
            cf.makeCondition("invoiceTypeEnumId", "not-equals", "InvoiceCreditMemo"),
            cf.makeCondition("invoiceTypeEnumId", "is-null", null)
        ],
        "or"
    )
    const candidates = Array.from(
        openFind().condition(later).condition(notCredit).orderBy("invoiceId").limit(INVOICE_LIMIT).list()
    )
    if (candidates.length >= INVOICE_LIMIT)
        ec.logger.warn("Overdue: more than " + INVOICE_LIMIT + " open invoices not yet due were read for instalments")
    const ids = []
    for (let start = 0; start < candidates.length; start += BATCH) {
        const batch = candidates.slice(start, start + BATCH)
        const batchIds = batch.map(row => row.invoiceId)
        const scheduled = new Set(
            Array.from(
                find("mantle.account.invoice.InvoiceDueSchedule")
                    .condition("invoiceId", "in", batchIds)
                    .condition("dueDate", "less", lastDay)
                    .selectField("invoiceId")
                    .distinct(true)
                    .list()
            ).map(row => row.invoiceId)
        )
        ids.push(...Object.keys(overdueNow(batch.filter(row => row.dueDate == null || scheduled.has(row.invoiceId)))))
    }
    return ids.length ? cf.makeCondition([byDueDate, cf.makeCondition("invoiceId", "in", ids)], "or") : byDueDate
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
    const asOfEnd = ec.l10n.parseTimestamp(
        asOf + " 23:59:59.999",
        "yyyy-MM-dd HH:mm:ss.SSS",
        null,
        zones.organizationZone(organizationPartyId)
    )
    const scoped = query => {
        let q = balances.scope(query, organizationPartyId, payable, p.partyId)
            .condition("invoiceDate", "less-equals", asOfEnd)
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
    const detailRows = []
    let invoiceCount = 0,
        read = 0
    const names = {}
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
            const partyId = masked ? "_PAYROLL_" : balances.counterparty(invoice, payable)
            if (masked) names[partyId] = "Payroll"
            // a party partyNames leaves out (another user's personal contact) is counted, named by its ID (partyName)
            if (partyId && !names[partyId]) names[partyId] = policy.lib.partyName(partyId)
            if (!names[partyId]) continue
            const value = opens[invoice.invoiceId]
            const currency = invoice.currencyUomId
            const amounts = empty()
            for (const portion of value.portions) {
                const index = bucketOf(portion.dueDay, asOf, periodDays)
                amounts[index] = amounts[index].add(balances.signed(invoice, portion.amount))
            }
            invoiceCount++
            const key = partyId + "|" + currency
            if (!groups.has(key))
                groups.set(key, {partyId, partyName: names[partyId], currencyUomId: currency, amounts: empty(), invoiceCount: 0})
            const group = groups.get(key)
            group.invoiceCount++
            for (let index = 0; index < 6; index++) group.amounts[index] = group.amounts[index].add(amounts[index])
            if (p.partyId && !masked && detailRows.length < 500) {
                // the row ages by its oldest open portion: its bucket and days past due are that portion's
                const oldest =
                    value.portions
                        .map(portion => portion.dueDay)
                        .filter(Boolean)
                        .sort()[0] || null
                detailRows.push({
                    invoiceId: invoice.invoiceId,
                    referenceNumber: invoice.referenceNumber || "",
                    invoiceDateText:
                        dayOf(invoice.accountingDate, organizationPartyId) || dayOf(invoice.invoiceDate, organizationPartyId) || "",
                    dueDateText: dayOf(invoice.dueDate, organizationPartyId) || "",
                    currencyUomId: currency,
                    invoiceTotal: balances.signed(invoice, value.invoiceTotal),
                    openAmount: balances.signed(invoice, value.unpaidTotal),
                    bucket: bucketOf(oldest, asOf, periodDays),
                    daysPastDue: oldest ? Math.max(0, dayNumber(asOf) - dayNumber(oldest)) : 0
                })
            }
        }
    }
    const shape = (amounts, currency) => ({
        current: ec.l10n.roundCurrency(amounts[0], currency),
        period1: ec.l10n.roundCurrency(amounts[1], currency),
        period2: ec.l10n.roundCurrency(amounts[2], currency),
        period3: ec.l10n.roundCurrency(amounts[3], currency),
        period4: ec.l10n.roundCurrency(amounts[4], currency),
        periodRemaining: ec.l10n.roundCurrency(amounts[5], currency),
        total: ec.l10n.roundCurrency(
            amounts.reduce((sum, amount) => sum.add(amount), toDecimal(0)),
            currency
        )
    })
    const rows = Array.from(groups.values())
        .map(group =>
            Object.assign(
                {
                    partyId: group.partyId,
                    partyName: group.partyName,
                    currencyUomId: group.currencyUomId,
                    invoiceCount: group.invoiceCount
                },
                shape(group.amounts, group.currencyUomId)
            )
        )
        .sort((a, b) => a.currencyUomId.localeCompare(b.currencyUomId) || b.total.compare(a.total))
    const byCurrency = new Map()
    for (const group of groups.values()) {
        if (!byCurrency.has(group.currencyUomId)) byCurrency.set(group.currencyUomId, empty())
        const sums = byCurrency.get(group.currencyUomId)
        for (let index = 0; index < 6; index++) sums[index] = sums[index].add(group.amounts[index])
    }
    const totals = Array.from(byCurrency.entries())
        .map(([currency, amounts]) => Object.assign({currencyUomId: currency}, shape(amounts, currency)))
        .sort((a, b) => a.currencyUomId.localeCompare(b.currencyUomId))
    const complete = !incomplete
    return {
        organizationPartyId,
        asOfDate: asOf,
        asOfDateText: asOf,
        invoiceType: payable ? "payable" : "receivable",
        periodDays,
        bucketLabels: buckets(periodDays),
        agingRows: rows,
        totals,
        detailRows,
        invoiceCount,
        complete,
        incompleteReason: complete
            ? null
            : "More than " +
              INVOICE_LIMIT +
              " invoices were open on the day; the report covers the first " +
              read +
              ". Choose a customer or currency to see the rest."
    }
}

;({
    bucketOf,
    openPortions,
    pastDue,
    overdueNow,
    overdueCondition,
    execute(op, parameters) {
        if (op !== "aging") throw new Error("Unknown aging operation " + op)
        return aging(parameters)
    }
})
