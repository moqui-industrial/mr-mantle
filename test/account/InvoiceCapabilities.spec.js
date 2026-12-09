// get#InvoiceCapabilities: a record screen's read of what the user may do with an invoice and the revision a change posts
// back, the header of get#InvoiceFinanceDetail without its lists. A receivables editor may finalize a draft and not approve
// it, an approver may approve it, a reader who may not view the side is refused, and the revision is the one
// change#InvoiceState takes.
// Run: ./moq test mr-mantle --spec InvoiceCapabilities
const helper = () => ec.resource.script("component://mr-mantle/test/ledger/AccountingReceivablesFixtures.js")
const native = (name, p) => helper().call("mantle.account.InvoiceServices." + name, p)
let f, draft
spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        f = helper().fixtures("SPEC_INVCAP")
        login(f.users.ar)
        draft = helper().draft(f)
    },
    setup() {
        ec.artifactExecution.disableAuthz()
    },
    cleanup() {
        login("john.doe")
    },
    cleanupSpec() {
        login("john.doe")
        helper().cleanupLocks(f.org)
    }
})
feature("the side's editor may finalize a draft, an approver may approve it, and the revision is the one a change posts", {
    when() {
        login(f.users.ar)
        const ar = native("get#InvoiceCapabilities", {invoiceId: draft.invoiceId})
        const detail = native("get#InvoiceFinanceDetail", {invoiceId: draft.invoiceId})
        login(f.users.approve)
        const approver = native("get#InvoiceCapabilities", {invoiceId: draft.invoiceId})
        login(f.users.edit)
        const editOnly = helper().rejected("mantle.account.InvoiceServices.get#InvoiceCapabilities", {invoiceId: draft.invoiceId})
        login(f.users.ar)
        const finalized = native("change#InvoiceState", {
            invoiceId: draft.invoiceId,
            action: "finalize",
            lastUpdatedStamp: ar.lastUpdatedStamp,
            operationKey: "spec-invcap-finalize"
        })
        const after = native("get#InvoiceCapabilities", {invoiceId: draft.invoiceId})
        return {ar, detail, approver, editOnly, finalized, after}
    },
    then({ar, detail, approver, editOnly, finalized, after}) {
        ar.organizationPartyId == f.org
        ar.receivable == true
        ar.statusId == "InvoiceInProcess"
        ar.capabilities.canFinalize == true
        ar.capabilities.canApprove == false
        ar.capabilities.canCancel == true
        ar.capabilities.canResume == false
        ar.sourceVersion == detail.invoice.sourceVersion
        JSON.stringify(ar.capabilities) == JSON.stringify(detail.capabilities)
        approver.capabilities.canApprove == true
        approver.capabilities.canFinalize == false
        editOnly.includes("PERMISSION_DENIED")
        finalized.statusId == "InvoiceFinalized"
        after.statusId == "InvoiceFinalized"
        after.capabilities.canFinalize == false
        after.capabilities.canSend == true
        Number(after.lastUpdatedStamp) == Number(finalized.lastUpdatedStamp)
    }
})
