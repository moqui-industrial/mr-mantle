// Who bills time through create#ProjectInvoiceItems, create#WorkerInvoiceItems and create#TimeEntryInvoiceItems, asked by each
// for a person's call (EntityLib.personCall; Mantle's billing services beneath check their own, and a call with no user
// passes): a project the user sees, the permission to bill in the organization that bills it, and a draft invoice of its.
// hemp: mr-mantle:process/BillApprovedTime
const lib = ec.resource.script("component://mr-mantle/service/mantle/account/InvoiceWorkflowLib.js")
const {personCall} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {find, one, call, denied, access} = lib
const WORK = "mantle.work.effort.WorkEffort"
const VENDORS = ["Vendor", "VendorBillFrom"]
const CUSTOMERS = ["Customer", "CustomerBillTo"]
const partiesOf = (workEffortId, roles) =>
    Array.from(
        find("mantle.work.effort.WorkEffortParty", {workEffortId})
            .condition("roleTypeId", "in", roles)
            .conditionDate("fromDate", "thruDate", null)
            .list()
    ).map(row => row.partyId)
const projectIdOf = effort => (effort?.workEffortTypeEnumId === "WetProject" ? effort.workEffortId : effort?.rootWorkEffortId)
// The project of a work effort, one the user sees, or a work effort of no project the user sees (PROJECT_UNAVAILABLE)
function projectOf(workEffortId) {
    const projectId = projectIdOf(one(WORK, {workEffortId}))
    if (projectId) {
        const {canView, canManage} = call("mantle.work.ProjectServices.get#ProjectAccess", {workEffortId: projectId, need: "none"})
        if (canView) return {projectId, canManage: canManage === true}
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
// (My Account), and one who manages money and the project its workers' time, as create#ProjectInvoice has it.
function requireBilling(p) {
    if (!personCall()) return
    const {organizationPartyId, workerPartyId, invoiceId} = p
    const forWorker = p.ratePurposeEnumId !== "RaprClient"
    const project = p.workEffortId ? projectOf(p.workEffortId) : null
    if (!organizationPartyId) denied("PROJECT_SCOPE_INVALID", "The project has no organization that bills it")
    if (project) requireVendor(project.projectId, organizationPartyId)
    const own = !!workerPartyId && workerPartyId === ec.user.userAccount?.partyId
    const byProject = forWorker && !!project && (own || (project.canManage && access.managesMoney()))
    if (!byProject) lib.organization(organizationPartyId, forWorker ? "PAYABLE_EDIT" : "RECEIVABLE_EDIT")
    if (!invoiceId) return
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
    const {record, organizationPartyId} = lib.writeInvoice({
        invoiceId: p.invoiceId,
        organizationPartyId: p.vendorPartyId || null,
        direction: p.ratePurposeEnumId === "RaprVendor" ? "payable" : "receivable"
    })
    requireDraft(record, {fromPartyIds: [], toPartyIds: []})
    if (p.workEffortId) requireVendor(projectOf(p.workEffortId).projectId, organizationPartyId)
    return organizationPartyId
}
// The entries an organization bills among those found for no one project: an entry that names no vendor is its project's
function billedBy(entries, organizationPartyId) {
    const vendors = {}
    return Array.from(entries).filter(entry => {
        if (entry.vendorPartyId || !entry.workEffortId) return true
        const projectId = projectIdOf(one(WORK, {workEffortId: entry.workEffortId})) || entry.workEffortId
        const list = (vendors[projectId] = vendors[projectId] || partiesOf(projectId, VENDORS))
        return !list.length || list.includes(organizationPartyId)
    })
}
;({requireBilling, requireEntryBilling, billedBy})
