// change#InvoiceState's cancelWithPayments and reinstate: the guarded forms of the legacy cancel#InvoiceAndPayments and of
// the InvoiceSpecial flow's Uncancel. Cancelling a posted invoice with its payments needs a reason, the current revision and
// posted ledger edit authority (its postings and its payments' are reversed); it cancels the invoice and voids its delivered
// payment. A cancelled invoice is reinstated to its draft status with a reason, by the side's editor.
// Run: ./moq test mr-mantle --spec InvoiceCancelReinstate
const settle = () => ec.resource.script("component://mr-mantle/test/account/AccountingSettlementFixtures.js")
const change = p => settle().call("mantle.account.InvoiceServices.change#InvoiceState", p)
const refused = p => settle().rejected("mantle.account.InvoiceServices.change#InvoiceState", p)
const row = invoiceId => settle().lib.one(settle().lib.invoiceEntity, {invoiceId})
let f, clerk, ledger
spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        f = settle().fixtures("SPEC_ICR")
        clerk = settle().user(f, "CLERK", ["RECEIVABLE_EDIT", "RECEIVABLE_VIEW"])
        ledger = settle().user(f, "LEDGER", ["RECEIVABLE_EDIT", "RECEIVABLE_VIEW", "ACCOUNTING_POSTED_EDIT"])
    },
    setup() {
        ec.artifactExecution.disableAuthz()
    },
    cleanup() {
        login("john.doe")
    },
    cleanupSpec() {
        login("john.doe")
        settle().base.cleanupLocks(f.org)
    }
})

feature(
    "a posted invoice with its payment is cancelled with a reason, the revision and posted ledger authority, then reinstated",
    {
        when() {
            const invoiceId = settle().invoice(f, "100")
            const paymentId = settle().payment(f, "40", "receivable", {forInvoiceId: invoiceId})
            const stamp = () => row(invoiceId).lastUpdatedStamp
            const cancel = (extra = {}) =>
                Object.assign(
                    {invoiceId, action: "cancelWithPayments", lastUpdatedStamp: stamp(), changeReason: "Billed in error"},
                    extra
                )
            login(clerk)
            const clerkCancel = refused(cancel())
            const clerkCapabilities = settle().call("mantle.account.InvoiceServices.get#InvoiceCapabilities", {
                invoiceId
            }).capabilities
            login(ledger)
            const noReason = refused(cancel({changeReason: ""}))
            const stale = refused(cancel({lastUpdatedStamp: Number(stamp()) - 1000}))
            const cancelled = change(cancel({operationKey: "spec-icr-cancel"}))
            const payment = settle().lib.one("mantle.account.payment.Payment", {paymentId})
            login(clerk)
            const noReasonBack = refused({invoiceId, action: "reinstate", lastUpdatedStamp: stamp()})
            const reinstated = change({
                invoiceId,
                action: "reinstate",
                lastUpdatedStamp: stamp(),
                changeReason: "Billed after all"
            })
            return {clerkCancel, clerkCapabilities, noReason, stale, cancelled, payment, noReasonBack, reinstated}
        },
        then({clerkCancel, clerkCapabilities, noReason, stale, cancelled, payment, noReasonBack, reinstated}) {
            clerkCancel.includes("ACCOUNTING_POSTED_EDIT")
            clerkCapabilities.canCancelWithPayments == false
            clerkCapabilities.canReinstate == false
            noReason.includes("REASON_REQUIRED")
            stale.includes("STALE_REVISION")
            cancelled.statusId == "InvoiceCancelled"
            payment.statusId == "PmntVoid"
            noReasonBack.includes("REASON_REQUIRED")
            reinstated.statusId == "InvoiceInProcess"
        }
    }
)
