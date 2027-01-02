// Native finance authorization. No artifact authorization or request-supplied scope can replace these checks. A refusal
// is denied(reason, message): callers compare the reason code. The entity and value helpers are EntityLib's, exported
// here too for the ledger modules that read them through this module.
const domain = ec.resource.script("component://mr-mantle/service/mantle/product/ProductAccess.js")
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {find, one, rows, map, call, probe, ms, active, pick, hash, dateText, calendarDateText, display, denied, check} = lib
const payrollOrigin = () => ec.resource.script("component://mr-mantle/service/mantle/account/PayrollOrigin.js")
// A posting's book day: its accounting day, else the day of its transaction date in its organization's zone, the rule of a
// document's and an application's book day.
function postingDay(transaction) {
    const day = lib.bookDay(transaction.accountingDate, transaction.transactionDate, transaction.organizationPartyId)
    if (!day) denied("POSTING_DATE_INVALID", "A ledger posting needs its original accounting day or timestamp")
    return day
}
// New postings carry a fixed business day; older postings retain their existing timestamp range semantics. A bound given
// only as a time is a day the user picked: its day in the user's zone (a record's own time is a book day in its
// organization's zone, bookDay).
function accountingDateCondition({fromDate, thruDate, fromDay, thruDay, inclusive = false}) {
    if (!fromDate && !thruDate && !fromDay && !thruDay) return null
    if (!fromDay && fromDate) fromDay = ec.l10n.format(fromDate, "yyyy-MM-dd")
    if (!thruDay && thruDate) thruDay = ec.l10n.format(thruDate, "yyyy-MM-dd")
    const cf = ec.entity.conditionFactory
    const dated = [cf.makeCondition("accountingDate", "is-not-null", null)]
    const legacy = [cf.makeCondition("accountingDate", "is-null", null)]
    if (fromDay) dated.push(cf.makeCondition("accountingDate", "greater-equals", fromDay))
    if (thruDay) dated.push(cf.makeCondition("accountingDate", inclusive ? "less-equals" : "less", thruDay))
    if (fromDate) legacy.push(cf.makeCondition("transactionDate", "greater-equals", fromDate))
    if (thruDate) legacy.push(cf.makeCondition("transactionDate", inclusive ? "less-equals" : "less", thruDate))
    return cf.makeCondition([cf.makeCondition(dated, "and"), cf.makeCondition(legacy, "and")], "or")
}
function capabilities() {
    const has = domain.has
    const admin = has("ACCOUNTING_ADMIN")
    const out = {
        systemAdmin: domain.systemAdmin(),
        admin,
        // every internal organization (accounting administrator access, ADMIN's): reads nothing by itself (SEC-BOS-02)
        allOrganizations: domain.areaAdmin("ACCOUNTING"),
        glPost: has("ACCOUNTING_GL_POST"),
        reportRead: has("ACCOUNTING_VIEW"),
        arRead: has("RECEIVABLE_VIEW"),
        apRead: has("PAYABLE_VIEW"),
        paymentRead: has("PAYMENT_VIEW"),
        arEdit: has("RECEIVABLE_EDIT"),
        apEdit: has("PAYABLE_EDIT"),
        paymentEdit: has("PAYMENT_EDIT"),
        runApprove: has("PAYMENT_RUN_APPROVE"),
        bankReconcile: has("BANK_RECONCILE"),
        match: has("INVOICE_MATCH"),
        taxEdit: has("TAX_STATEMENT_EDIT"),
        approve: has("INVOICE_APPROVE"),
        holdPlace: has("INVOICE_HOLD"),
        holdRelease: has("INVOICE_HOLD_RELEASE"),
        payableImport: has("PAYABLE_IMPORT"),
        supplierTermsEdit: has("SUPPLIER_TERMS_EDIT"),
        budgetEdit: has("BUDGET_EDIT"),
        budgetApprove: has("BUDGET_APPROVE"),
        budgetOverride: has("BUDGET_OVERRIDE"),
        returnCreditApprove: has("RETURN_CREDIT_APPROVE"),
        fiscalClose: has("FISCAL_CLOSE"),
        fiscalReopen: has("FISCAL_REOPEN"),
        creditView: has("CUSTOMER_CREDIT_VIEW"),
        creditRelease: has("CREDIT_HOLD_RELEASE")
    }
    // An edit permission alone opens no reads: other apps' groups hold some (Projects' RECEIVABLE_EDIT for billing).
    out.read = [
        out.systemAdmin,
        out.admin,
        out.glPost,
        out.reportRead,
        out.arRead,
        out.apRead,
        out.paymentRead,
        out.match,
        out.taxEdit,
        out.approve,
        out.fiscalClose,
        out.fiscalReopen
    ].some(Boolean)
    return out
}
// A household keeps its own books apart: no accounting user of a business selects one, and it is not one of "every organization".
const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
// Accounting administrators can select any internal organization. A narrow capability opens only its named scope.
function access(need = "read") {
    const c = capabilities()
    if (!c.read && !(need === "bankReconcile" && c.bankReconcile)) denied("ACCESS_DENIED", "Accounting access is required")
    const org = domain.organizations()
    let ids, activeId
    if (c.allOrganizations) {
        ids = households.businessIds()
        activeId = org.activeOrgId || null
    } else {
        ids = Array.from(org.userOrgIds || [])
        activeId = org.activeOrgId || null
    }
    if (!ids.includes(activeId)) activeId = null
    return {
        capabilities: c,
        organizationPartyIds: ids,
        activeOrganizationPartyId: activeId,
        allowedOrganizationPartyIds: activeId ? [activeId] : ids
    }
}
// Whether the user reads the accounting of an organization, for a page that names one it was given.
function reads(organizationPartyId) {
    const c = capabilities()
    return c.read && access().organizationPartyIds.includes(organizationPartyId)
}
function scope(p = {}, need = "read") {
    const a = access(need)
    if (!Object.prototype.hasOwnProperty.call(a.capabilities, need) || !a.capabilities[need])
        denied("PERMISSION_DENIED", "Accounting " + need + " authority is required")
    const org =
        p.organizationPartyId ||
        a.activeOrganizationPartyId ||
        (a.allowedOrganizationPartyIds.length === 1 ? a.allowedOrganizationPartyIds[0] : null)
    if (org && !a.allowedOrganizationPartyIds.includes(org))
        denied("ORGANIZATION_DENIED", "Accounting organization is not available")
    return Object.assign(a, {organizationPartyId: org})
}
// The organizations a scope covers: the chosen one, else every one the user may work in.
function organizationIds(scope) {
    return scope.organizationPartyId ? [scope.organizationPartyId] : scope.allowedOrganizationPartyIds
}
function organization(p, need = "read") {
    const s = scope(p, need)
    if (!s.organizationPartyId) denied("ORGANIZATION_REQUIRED", "Choose an internal organization")
    return s
}
// A person's own setup of an organization's accounting (init#PartyAccountingConfiguration) is its finance administration's, from a
// chart template or another organization whose accounting they administer; store#SetupRun checks its own.
function requireSetup(organizationPartyId, sourcePartyId) {
    if (!lib.personCall() || capabilities().systemAdmin) return
    const s = organization({organizationPartyId}, "admin")
    if (
        !s.organizationPartyIds.includes(sourcePartyId) &&
        !one("mantle.party.PartyRole", {partyId: sourcePartyId, roleTypeId: "OrgAccountingTemplate"})
    )
        denied("TEMPLATE_INVALID", "Choose one of the chart templates or one of your organizations")
}
// The sources a person's setup may name, for the screen that asks for one: the chart templates and the organizations whose
// accounting they administer (a system administrator, every one), each with preferences to copy. None for anyone else.
function setupSources() {
    const c = capabilities()
    const ids = rows("mantle.ledger.config.PartyAcctgPreference", {}).map(row => row.organizationPartyId)
    if (c.systemAdmin) return ids
    if (!c.admin) return []
    const templates = rows("mantle.party.PartyRole", {roleTypeId: "OrgAccountingTemplate"}).map(row => row.partyId)
    const allowed = new Set(templates.concat(access("admin").organizationPartyIds))
    return ids.filter(id => allowed.has(id))
}
// A person's own call on a fiscal period (a screen, REST) needs this authority in the period's organization, and is refused for a
// period of none; a Mantle service's call and one with no user are their caller's to check (EntityLib.js personCall). Ask it
// before the period is locked.
function requirePeriod(timePeriodId, need) {
    if (!lib.personCall()) return
    const period = timePeriodId ? one("mantle.party.time.TimePeriod", {timePeriodId}) : null
    if (!period?.partyId) denied("RECORD_UNAVAILABLE", "Accounting record is not available")
    organization({organizationPartyId: period.partyId}, need)
}
// A person's own movement or hold on a stored-value account (Marble's Add Adjustment, REST) needs payment edit in the account's
// organization (check#FinancialAccountAccess), as record#FinancialAccountMovement asks; an order's, a payment's and a gift card's
// are their Mantle service's to check.
function requirePersonFinancialAccount(finAccountId) {
    if (lib.personCall()) call("mantle.account.FinancialAccountServices.check#FinancialAccountAccess", {finAccountId, need: "edit"})
}
// The organizations whose books a person's own call works on: the one given or active, else every one the user may work in.
// Null, every organization's, for a Mantle service and a job, one a person runs by hand too.
function personBooks(organizationPartyId, need) {
    if (!lib.personCall() || ec.artifactExecution.authzDisabled()) return null
    return organizationIds(scope({organizationPartyId}, need))
}
function preference(org) {
    return (
        call("mantle.ledger.LedgerServices.find#PartyAcctgPreference", {
            organizationPartyId: org
        }).partyAcctgPreference || {}
    )
}
// The organization's accounting switches in effect now (AccountingPolicy of the organization whose preference governs it:
// OrganizationPolicies.js), every flag N with none; and its document settings (DocumentPolicy).
const organizationPolicies = () => ec.resource.script("component://mr-mantle/service/mantle/ledger/OrganizationPolicies.js")
const accountingPolicy = (org, date) => organizationPolicies().accounting(org, date)
const documentPolicy = (org, date) => organizationPolicies().document(org, date)
function reason(p) {
    const value = String(p.changeReason || "").trim()
    if (!value || value.length > 255) denied("CHANGE_REASON_REQUIRED", "Give a change reason of 1–255 characters")
    return value
}
function audit(fields, why) {
    ec.context.putAll(Object.fromEntries(fields.map(f => [f + "_changeReason", why])))
}
function revision(row, expected) {
    if (row && (expected == null || ms(row.lastUpdatedStamp) !== ms(expected)))
        denied("STALE_REVISION", "Record changed; reload before saving")
}
function organizationChain(org, date = ec.user.nowTimestamp, visited = []) {
    if (visited.includes(org)) denied("ORGANIZATION_CYCLE", "Organization configuration hierarchy contains a cycle")
    const parents = rows("mantle.party.PartyRelationship", {
        fromPartyId: org,
        relationshipTypeEnumId: "PrtOrgRollup"
    }).filter(r => active(r, date))
    return [org].concat(parents.flatMap(r => organizationChain(r.toPartyId, date, [...visited, org])))
}
// SEC-BOS-94: a chart account (GlAccount), its categories and groups and a currency unit are rows of the whole instance; only
// their assignments are an organization's. Whether the scope's user is finance administration of every internal organization:
// a system administrator, accounting administrator access, or ACCOUNTING_ADMIN in each one (the rule of the exchange rates).
function everyOrganizationAdmin(s) {
    const c = s.capabilities
    if (c.systemAdmin || c.allOrganizations) return true
    if (!c.admin) return false
    const mine = s.organizationPartyIds || []
    return households.everyBusiness(mine)
}
// Why the scope's user may not change a chart account (its fields, categories and groups), or null when they may: an account
// assigned to the scope's organization alone takes GL posting; one assigned to other organizations too (the standard chart's
// DefaultSettings among them) finance administration of each of them (of every one for DefaultSettings or an organization
// that is not internal); one the organization is not assigned (a parent's, reached through the rollup) is not its own to change.
function chartAccountRefusal(s, glAccountId) {
    const c = s.capabilities
    if (c.systemAdmin || c.allOrganizations) return null
    const assigned = [
        ...new Set(rows("mantle.ledger.account.GlAccountOrganization", {glAccountId}).map(row => row.organizationPartyId))
    ]
    if (!assigned.includes(s.organizationPartyId))
        return "This chart account is another organization's: it is changed where it is assigned"
    const others = assigned.filter(id => id !== s.organizationPartyId)
    if (!others.length) return null
    if (!c.admin) return "Changing a shared chart account requires finance administration"
    const mine = s.organizationPartyIds || []
    const internal = id => !!one("mantle.party.PartyRole", {partyId: id, roleTypeId: "OrgInternal"})
    if (others.every(id => (internal(id) ? mine.includes(id) : everyOrganizationAdmin(s)))) return null
    return "This chart account is shared with other organizations: changing it needs finance administration of each of them"
}
function requireChartAccount(s, glAccountId) {
    const refusal = chartAccountRefusal(s, glAccountId)
    if (refusal) denied("ACCOUNT_SHARED", refusal)
}
// An account the organization may assign itself: one of its own chain's (assigned to it or a parent) or of the standard chart
// (DefaultSettings), any for every-organization finance administration; another organization's own account is not offered.
function requireAssignableAccount(s, glAccountId) {
    const c = s.capabilities
    if (c.systemAdmin || c.allOrganizations) return
    const allowed = organizationChain(s.organizationPartyId).concat(["DefaultSettings"])
    if (
        !rows("mantle.ledger.account.GlAccountOrganization", {glAccountId}).some(row => allowed.includes(row.organizationPartyId))
    )
        denied("ACCOUNT_UNAVAILABLE", "Account " + glAccountId + " is not available")
}
function accountAssignment(org, id, date = ec.user.nowTimestamp) {
    for (const organizationPartyId of organizationChain(org, date)) {
        const row = one("mantle.ledger.account.GlAccountOrganization", {
            glAccountId: id,
            organizationPartyId
        })
        if (row) return row
    }
    return null
}
function account(org, id, date = ec.user.nowTimestamp) {
    const row = one("mantle.ledger.account.GlAccount", {glAccountId: id})
    const assignment = accountAssignment(org, id, date)
    if (!row || row.disallowPosting === "Y" || !assignment || !active(assignment, date))
        denied("ACCOUNT_UNAVAILABLE", "Choose an active posting account assigned to this organization")
    return {row, assignment}
}
function dimensions(org, values, date = ec.user.nowTimestamp) {
    if (values.facilityId && one("mantle.facility.Facility", {facilityId: values.facilityId})?.ownerPartyId !== org)
        denied("DIMENSION_SCOPE", "Facility is outside the posting organization")
    if (
        values.costCenterId &&
        (!one("mantle.party.PartyRole", {
            partyId: values.costCenterId,
            roleTypeId: "OrgInternal"
        }) ||
            !organizationChain(values.costCenterId, date).includes(org))
    )
        denied("DIMENSION_SCOPE", "Cost centre is outside the posting organization")
}
function counterparty(id) {
    if (!id) return
    const party = one("mantle.party.Party", {partyId: id})
    if (!party || (party.privateOwnerUserId && party.privateOwnerUserId !== ec.user.userId))
        denied("PARTY_UNAVAILABLE", "Counterparty is not available")
}
function currency(id) {
    const r = one("moqui.basic.Uom", {uomId: id})
    if (!r || r.uomTypeEnumId !== "UT_CURRENCY_MEASURE") denied("CURRENCY_REQUIRED", "Choose a currency")
    return r
}
const kinds = {
    invoices: ["mantle.account.invoice.InvoiceFinance", "invoiceId", "fromPartyId", "arRead"],
    bills: ["mantle.account.invoice.InvoiceFinance", "invoiceId", "toPartyId", "apRead"],
    payments: ["mantle.account.payment.PaymentAndOrganization", "paymentId", "organizationPartyId", "paymentRead"],
    accounts: ["mantle.ledger.account.GlAccountAndOrganization", "glAccountId", "organizationPartyId", "glPost"],
    journals: ["mantle.ledger.transaction.AcctgTrans", "acctgTransId", "organizationPartyId", "glPost"],
    entries: ["mantle.ledger.transaction.AcctgTransAndEntry", "acctgTransId", "organizationPartyId", "glPost"],
    periods: ["mantle.party.time.TimePeriod", "timePeriodId", "partyId", "glPost"],
    batches: ["mantle.ledger.transaction.GlJournal", "glJournalId", "organizationPartyId", "glPost"],
    templates: ["mantle.ledger.transaction.AcctgTransTemplate", "acctgTransTemplateId", "organizationPartyId", "glPost"],
    locks: ["mantle.ledger.config.AccountingLock", "accountingLockId", "organizationPartyId", "admin"],
    exceptions: ["mantle.ledger.config.AccountingLockException", "accountingLockExceptionId", "organizationPartyId", "admin"]
}
// The fields a search text matches, ignoring case: the record's id and its names.
const searchFields = {
    invoices: ["invoiceId", "description", "referenceNumber"],
    bills: ["invoiceId", "description", "referenceNumber"],
    payments: ["paymentId", "paymentRefNum", "comments"],
    accounts: ["glAccountId", "accountCode", "accountName"],
    journals: ["acctgTransId", "description"],
    entries: ["acctgTransId", "txDescription", "description"],
    periods: ["timePeriodId", "periodName"],
    batches: ["glJournalId", "glJournalName"],
    templates: ["acctgTransTemplateId", "templateName", "description"],
    locks: ["accountingLockId", "lockScope", "changeReason"],
    exceptions: ["accountingLockExceptionId", "lockScope", "changeReason"]
}
// A linked credit belongs to its source's financial side even though Mantle reverses its parties.
function invoiceDirectionCondition(kind, ids) {
    const cf = ec.entity.conditionFactory
    const partyIds = ids.length ? ids : ["_DENIED_"]
    return cf.makeCondition([
        cf.makeCondition("direction", "equals", kind === "invoices" ? "receivable" : "payable"),
        cf.makeCondition("organizationPartyId", "in", partyIds)
    ], "and")
}
// start: how it is read. A list gives a find with its reader's own rights; one record is read without, for a change too.
function query(p, start = find) {
    const kind = kinds[p.kind]
    if (!kind) denied("RECORD_KIND_INVALID", "Unknown accounting record kind")
    const s = scope(p)
    if (
        !s.capabilities.reportRead &&
        !s.capabilities.admin &&
        !s.capabilities[kind[3]] &&
        !(p.kind === "payments" && (s.capabilities.arRead || s.capabilities.apRead))
    )
        denied("RECORD_UNAVAILABLE", "Accounting record is not available")
    let ids = organizationIds(s)
    if (["accounts", "periods"].includes(p.kind)) ids = [...new Set(ids.flatMap(id => organizationChain(id)))]
    let q = start(kind[0])
    if (["invoices", "bills"].includes(p.kind)) {
        q = q.condition(invoiceDirectionCondition(p.kind, ids))
        if (!s.capabilities.systemAdmin) {
            const cf = ec.entity.conditionFactory
            for (const field of ["fromPrivateOwnerUserId", "toPrivateOwnerUserId"])
                q = q.condition(
                    cf.makeCondition(
                        [cf.makeCondition(field, "is-null", null), cf.makeCondition(field, "equals", ec.user.userId)],
                        "or"
                    )
                )
        }
    } else if (p.kind === "payments") {
        q = q.condition("organizationPartyId", "in", ids.length ? ids : ["_DENIED_"])
        if (p.direction) q = q.condition("direction", p.direction)
    } else q = q.condition(kind[2], "in", ids.length ? ids : ["_DENIED_"])
    // People P27 (AC-23, the payroll-origin projection): payroll-origin invoices, payments and ledger lines are a holder of
    // PAYROLL_VIEW's; for anyone else a list leaves them out and a record read (a locked one too) finds none, by the payrollOrigin
    // mark of the Invoice, Payment or AcctgTrans each kind reads
    const origin = payrollOrigin()
    const originCondition = ["invoices", "bills"].includes(p.kind)
        ? origin.invoiceCondition()
        : p.kind === "payments"
          ? origin.paymentCondition()
          : ["journals", "entries"].includes(p.kind)
            ? origin.transactionCondition()
            : null
    if (originCondition) q = q.condition(originCondition)
    if (p.recordId) q = q.condition(kind[1], p.recordId)
    if (p.acctgTransId && p.kind === "entries") q = q.condition("acctgTransId", p.acctgTransId)
    if (p.parentGlAccountId && p.kind === "accounts") q = q.condition("parentGlAccountId", p.parentGlAccountId)
    if (p.glAccountId && ["accounts", "entries"].includes(p.kind)) q = q.condition("glAccountId", p.glAccountId)
    if (p.isPosted && ["journals", "entries"].includes(p.kind)) q = q.condition("isPosted", p.isPosted)
    if (p.glJournalId && p.kind === "journals") q = q.condition("glJournalId", p.glJournalId)
    const text = String(p.text || "").trim()
    if (text) {
        const cf = ec.entity.conditionFactory
        q = q.condition(
            cf.makeCondition(
                (searchFields[p.kind] || [kind[1]]).map(field => cf.makeCondition(field, "contains", text).ignoreCase()),
                "or"
            )
        )
    }
    return {q, s, kind}
}
function record(p, need = "read", lock = false) {
    if (!p.recordId) denied("RECORD_REQUIRED", "An accounting record ID is required")
    const {q, s} = query(p)
    if (need !== "read" && !s.capabilities[need]) denied("PERMISSION_DENIED", "Accounting " + need + " authority is required")
    // The payment's version is its header's. Lock it and recheck the book.
    if (lock && p.kind === "payments" && q.count())
        find("mantle.account.payment.Payment", {paymentId: p.recordId}).forUpdate(true).one()
    const row = (lock && p.kind !== "payments" ? q.forUpdate(true) : q).one()
    if (!row) denied("RECORD_UNAVAILABLE", "Accounting record is not available")
    return row
}
;({
    lib,
    denied,
    check,
    find,
    one,
    rows,
    map,
    display,
    dateText,
    calendarDateText,
    bookDay: lib.bookDay,
    dayStartOf: lib.dayStartOf,
    momentOf: lib.momentOf,
    todayOf: lib.todayOf,
    internalOrganizationOf: lib.internalOrganizationOf,
    postingDay,
    accountingDateCondition,
    call,
    probe,
    ms,
    active,
    pick,
    hash,
    capabilities,
    access,
    reads,
    scope,
    organizationIds,
    organization,
    requirePeriod,
    requirePersonFinancialAccount,
    personBooks,
    preference,
    accountingPolicy,
    documentPolicy,
    reason,
    audit,
    revision,
    account,
    accountAssignment,
    everyOrganizationAdmin,
    chartAccountRefusal,
    requireChartAccount,
    requireAssignableAccount,
    requireSetup,
    setupSources,
    organizationChain,
    currency,
    dimensions,
    counterparty,
    invoiceDirectionCondition,
    kinds,
    query,
    record
})
