// Who bills time through create#ProjectInvoiceItems, create#WorkerInvoiceItems and create#TimeEntryInvoiceItems, asked by each
// for a person's call (EntityLib.personCall; Mantle's billing services beneath check their own, and a call with no user
// passes): a project the user sees or whose organization they bill for, the permission to bill in that organization, and a draft
// invoice of its.
// hemp: mr-mantle:process/BillApprovedTime
const lib = ec.resource.script("component://mr-mantle/service/mantle/account/InvoiceWorkflowLib.js")
const {personCall} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {find, one, call, denied, access} = lib
const WORK = "mantle.work.effort.WorkEffort"
const TIME = "mantle.work.time.TimeEntry"
const VENDORS = ["Vendor", "VendorBillFrom"]
const CUSTOMERS = ["Customer", "CustomerBillTo"]
const partiesOf = (workEffortId, roles) =>
    Array.from(
        find("mantle.work.effort.WorkEffortParty", {workEffortId})
            .condition("roleTypeId", "in", roles)
            .conditionDate("fromDate", "thruDate", null)
            .list()
    ).map(row => row.partyId)
// The organizations the user bills for with one of the permissions: null for every one, none without it
function billingOrganizations(permissions) {
    return permissions.some(lib.has) ? access.scope("ACCOUNTING").ids : []
}
// The projects those organizations bill, as their vendor (create#InvoiceFromApprovedTime takes a project by it), for a picker
function billedProjectIds() {
    const ids = billingOrganizations(["RECEIVABLE_EDIT", "PAYABLE_EDIT"])
    if (ids && !ids.length) return []
    const projects = find("mantle.work.effort.WorkEffortAndParty", {workEffortTypeEnumId: "WetProject"})
        .condition("roleTypeId", "in", VENDORS)
        .conditionDate("fromDate", "thruDate", null)
        .selectField("workEffortId")
    if (ids) projects.condition("partyId", "in", ids)
    return Array.from(new Set(Array.from(projects.list(), row => row.workEffortId)))
}
const projectIdOf = effort => (effort?.workEffortTypeEnumId === "WetProject" ? effort.workEffortId : effort?.rootWorkEffortId)
// The project of a work effort, one the user sees or one this organization bills when the user bills for it (the permission),
// or a work effort of no project the user sees (PROJECT_UNAVAILABLE)
function projectOf(workEffortId, organizationPartyId, permission) {
    const projectId = projectIdOf(one(WORK, {workEffortId}))
    if (projectId) {
        const {canView, canManage} = call("mantle.work.ProjectServices.get#ProjectAccess", {workEffortId: projectId, need: "none"})
        if (canView) return {projectId, canManage: canManage === true}
        const billedFor = billingOrganizations([permission])
        if (
            partiesOf(projectId, VENDORS).includes(organizationPartyId) &&
            (!billedFor || billedFor.includes(organizationPartyId))
        )
            return {projectId, canManage: false}
    } else if (ec.resource.script("component://mr-mantle/service/mantle/search/SearchScope.js").recordSeen("MantleTask", workEffortId))
        return {projectId: workEffortId, canManage: false}
    denied("PROJECT_UNAVAILABLE", "Choose an available project")
}
function requireVendor(projectId, organizationPartyId) {
    const vendors = partiesOf(projectId, VENDORS)
    if (vendors.length && !vendors.includes(organizationPartyId))
        denied("PROJECT_SCOPE_INVALID", "The project is not billed by this organization")
}
// An open invoice between the parties that no posting has fixed, as create#InvoiceFromApprovedTime takes one
function requireDraft(record, {fromPartyIds, toPartyIds}) {
    if (!record) denied("INVOICE_UNAVAILABLE", "Invoice is not available")
    const {invoiceId} = record
    if (!["InvoiceInProcess", "InvoiceIncoming", "InvoiceReceived"].includes(record.statusId))
        denied("INVOICE_NOT_DRAFT", "Choose a draft invoice")
    if (
        record.invoiceTypeEnumId === "InvoiceCreditMemo" ||
        (fromPartyIds.length && !fromPartyIds.includes(record.fromPartyId)) ||
        (toPartyIds.length && !toPartyIds.includes(record.toPartyId))
    )
        denied("BILLING_TARGET_INVALID", "Choose a draft for this customer or worker")
    if (find("mantle.ledger.transaction.AcctgTrans", {invoiceId, isPosted: "Y"}).count())
        denied("INVOICE_POSTED", "A posted invoice cannot receive more source items")
}
// create#ProjectInvoiceItems and create#WorkerInvoiceItems: p.organizationPartyId is the project's vendor, or the worker's payer.
// A customer's invoice needs RECEIVABLE_EDIT there and a worker's PAYABLE_EDIT; without it one bills their own time on a project
// (My Account), and one who manages money and the project its workers' time, as create#ProjectInvoice has it. Who has the
// permission there bills by it, also on a project that they manage.
function requireBilling(p) {
    if (!personCall()) return
    const {organizationPartyId, workerPartyId, invoiceId} = p
    const forWorker = p.ratePurposeEnumId !== "RaprClient"
    const permission = forWorker ? "PAYABLE_EDIT" : "RECEIVABLE_EDIT"
    const project = p.workEffortId ? projectOf(p.workEffortId, organizationPartyId, permission) : null
    if (!organizationPartyId) denied("PROJECT_SCOPE_INVALID", "The project has no organization that bills it")
    if (project) requireVendor(project.projectId, organizationPartyId)
    const own = !!workerPartyId && workerPartyId === ec.user.userAccount?.partyId
    const billedFor = billingOrganizations([permission])
    const byProject =
        forWorker &&
        !!project &&
        !(billedFor === null || billedFor.includes(organizationPartyId)) &&
        (own || (project.canManage && access.managesMoney()))
    if (!byProject) lib.organization(organizationPartyId, permission)
    if (!invoiceId) return
    // by the project, a draft is a named worker's: with no worker named there is no telling whose it may be
    if (byProject && !workerPartyId) denied("BILLING_TARGET_INVALID", "Choose the worker whose draft this is")
    const target = byProject
        ? one(lib.invoiceEntity, {invoiceId})
        : lib.writeInvoice({invoiceId, organizationPartyId, direction: forWorker ? "payable" : "receivable"}).record
    requireDraft(
        target,
        forWorker
            ? {fromPartyIds: workerPartyId ? [workerPartyId] : [], toPartyIds: [organizationPartyId]}
            : {fromPartyIds: [organizationPartyId], toPartyIds: project ? partiesOf(project.projectId, CUSTOMERS) : []}
    )
}
// create#TimeEntryInvoiceItems: the invoice names the organization, which is answered, its time alone being billed.
function requireEntryBilling(p) {
    if (!personCall()) return p.vendorPartyId
    const forWorker = p.ratePurposeEnumId === "RaprVendor"
    const {record, organizationPartyId} = lib.writeInvoice({
        invoiceId: p.invoiceId,
        organizationPartyId: p.vendorPartyId || null,
        direction: forWorker ? "payable" : "receivable"
    })
    requireDraft(record, {fromPartyIds: [], toPartyIds: []})
    if (p.workEffortId) {
        const {projectId} = projectOf(p.workEffortId, organizationPartyId, forWorker ? "PAYABLE_EDIT" : "RECEIVABLE_EDIT")
        requireVendor(projectId, organizationPartyId)
    }
    return organizationPartyId
}
// The entries an organization bills among those found for no one project: its own, and one that names no vendor when its project's
// vendor is the organization. An entry that neither names nor has a vendor is billed only by one who finds it under their filters.
function billedBy(entries, organizationPartyId) {
    const projects = {}
    const vendors = {}
    const unnamed = []
    const billed = new Set()
    const work = organizationPartyId
        ? Array.from(new Set(Array.from(entries, entry => (entry.vendorPartyId ? null : entry.workEffortId)).filter(Boolean)))
        : []
    for (let index = 0; index < work.length; index += 1000)
        for (const effort of find(WORK)
            .condition("workEffortId", "in", work.slice(index, index + 1000))
            .selectField("workEffortId,rootWorkEffortId,workEffortTypeEnumId")
            .list())
            projects[effort.workEffortId] = projectIdOf(effort)
    for (const entry of Array.from(entries)) {
        if (organizationPartyId && entry.vendorPartyId) {
            billed.add(entry.timeEntryId)
            continue
        }
        const {workEffortId} = entry
        const projectId = organizationPartyId && workEffortId ? projects[workEffortId] || workEffortId : null
        const list = projectId ? (vendors[projectId] = vendors[projectId] || partiesOf(projectId, VENDORS)) : []
        if (!list.length) unnamed.push(entry.timeEntryId)
        else if (list.includes(organizationPartyId)) billed.add(entry.timeEntryId)
    }
    for (let index = 0; index < unnamed.length; index += 1000)
        for (const entry of ec.entity
            .find(TIME)
            .condition("timeEntryId", "in", unnamed.slice(index, index + 1000))
            .selectField("timeEntryId")
            .list())
            billed.add(entry.timeEntryId)
    return Array.from(entries).filter(entry => billed.has(entry.timeEntryId))
}
const refuseTime = (ids, reason) =>
    denied("TIME_NOT_BILLED", "Time entry " + ids.slice(0, 5).join(", ") + (ids.length > 5 ? " and others" : "") + " " + reason)
// Why an entry that was named is not among those to bill (the parameters of create#TimeEntryInvoiceItems). One outside what is
// billed is not told from one that is not there.
function whyLeftOut(entry, p) {
    const forWorker = p.ratePurposeEnumId === "RaprVendor"
    if (
        !entry ||
        (p.workEffortIdSet && !Array.from(p.workEffortIdSet).includes(entry.workEffortId)) ||
        (p.vendorPartyId && entry.vendorPartyId && entry.vendorPartyId !== p.vendorPartyId) ||
        (p.workerPartyId && entry.partyId !== p.workerPartyId) ||
        (p.timesheetId && entry.timesheetId !== p.timesheetId) ||
        !billedBy([entry], p.vendorPartyId).length
    )
        return "is not available to bill here"
    if (forWorker ? entry.vendorInvoiceId : entry.invoiceId) return "is on an invoice already"
    if (p.billableOnly && entry.rateTypeEnumId === "RatpNoCharge") return "is not charged"
    if (p.approvedOnly && one("mantle.work.time.Timesheet", {timesheetId: entry.timesheetId})?.statusId !== "TmshApproved")
        return "is not on an approved timesheet"
    return "ends after the billing date"
}
function requireNamed(timeEntryIds, entries, p) {
    const taken = new Set(Array.from(entries, entry => entry.timeEntryId))
    const reasons = {}
    for (const id of new Set(Array.from(timeEntryIds)))
        if (!taken.has(id)) (reasons[whyLeftOut(one(TIME, {timeEntryId: id}), p)] ||= []).push(id)
    for (const [reason, ids] of Object.entries(reasons)) refuseTime(ids, reason)
}
// One line of several named entries: each has hours or pieces and a rate, and they come to an amount
function requireAmount(entries, rated, amount) {
    const ids = new Set(Array.from(rated, entry => entry.timeEntryId))
    const without = Array.from(entries).filter(entry => !ids.has(entry.timeEntryId))
    const worked = entry => [entry.hours, entry.pieceCount].some(value => value != null && !toDecimal(value).isZero())
    const empty = without.filter(entry => !worked(entry))
    if (empty.length) refuseTime(empty.map(entry => entry.timeEntryId), "has no hours or pieces: take it off the list")
    if (without.length) refuseTime(without.map(entry => entry.timeEntryId), "has no rate")
    if (ids.size && amount.isZero()) refuseTime([...ids], "comes to no amount: bill it on a line of its own")
}
;({requireBilling, requireEntryBilling, billedBy, billedProjectIds, requireNamed, requireAmount})
