// Guarded money actions of mr-marble's MR Upgrade, round 2 (plan/MR-Upgrade.md §11). cancel#PaymentWithInvoices, the
// guarded form of the legacy cancel#PaymentAndInvoices: a posted payment and the invoice it was made for are cancelled with a
// reason at the payment's revision by a holder of payment edit and posted ledger edit authority, its replay answers the first
// result, and a clerk without posted ledger edit, a user without payment edit and another organization's payment are refused.
// An intercompany bill (the payable side of an invoice between two of the organizations, issued by its seller) is sent for
// approval and approved by the buying organization's users; the selling organization's clerk is refused on the buyer's side.
// A settlement's effective date in a closed period is refused (preview#Settlement).
// Run: ./moq test mr-mantle --spec MoneyGuards
const settle = () => ec.resource.script("component://mr-mantle/test/account/AccountingSettlementFixtures.js")
const I = "mantle.account.InvoiceServices."
const row = invoiceId => settle().lib.one(settle().lib.invoiceEntity, {invoiceId})
const paymentRow = paymentId => settle().lib.one("mantle.account.payment.Payment", {paymentId})
let f, buyer, clerk, ledger, reader, buyClerk, buyApprover, buyReader
spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        f = settle().fixtures("SPEC_MGD")
        buyer = settle().fixtures("SPEC_MGD_B")
        const money = ["RECEIVABLE_EDIT", "RECEIVABLE_VIEW", "PAYMENT_VIEW", "PAYMENT_EDIT"]
        clerk = settle().user(f, "CLERK", money)
        ledger = settle().user(f, "LEDGER", money.concat(["ACCOUNTING_POSTED_EDIT"]))
        reader = settle().user(f, "READER", ["RECEIVABLE_EDIT", "RECEIVABLE_VIEW", "PAYMENT_VIEW"])
        buyClerk = settle().user(buyer, "AP", ["PAYABLE_EDIT", "PAYABLE_VIEW"])
        buyApprover = settle().user(buyer, "APPROVE", ["INVOICE_APPROVE", "ACCOUNTING_VIEW", "PAYABLE_VIEW"])
        buyReader = settle().user(buyer, "APREAD", ["PAYABLE_VIEW"])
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
        settle().base.cleanupLocks(buyer.org)
    }
})

feature("a posted payment is cancelled with the invoice it pays by a reason, its revision and posted ledger authority", {
    when() {
        const invoiceId = settle().invoice(f, "100")
        const paymentId = settle().payment(f, "40", "receivable", {forInvoiceId: invoiceId})
        // another organization's payment
        const otherPaymentId = settle().payment(buyer, "15")
        const cancel = (extra = {}) =>
            Object.assign(
                {paymentId, lastUpdatedStamp: paymentRow(paymentId).lastUpdatedStamp, changeReason: "Paid in error"},
                extra
            )
        const service = "mantle.account.PaymentServices.cancel#PaymentWithInvoices"
        login(reader)
        const readerRefused = settle().rejected(service, cancel())
        login(clerk)
        const clerkRefused = settle().rejected(service, cancel())
        login(ledger)
        const otherOrg = settle().rejected(service, {
            paymentId: otherPaymentId,
            organizationPartyId: buyer.org,
            lastUpdatedStamp: paymentRow(otherPaymentId).lastUpdatedStamp,
            changeReason: "Not ours"
        })
        const stale = settle().rejected(
            service,
            cancel({lastUpdatedStamp: Number(paymentRow(paymentId).lastUpdatedStamp) - 1000})
        )
        const noReason = settle().rejected(service, cancel({changeReason: " "}))
        const first = cancel({operationKey: "spec-mgd-cancel"})
        const cancelled = settle().call(service, first)
        const replay = settle().call(service, first)
        login("john.doe")
        return {
            readerRefused,
            clerkRefused,
            otherOrg,
            stale,
            noReason,
            cancelled,
            replay,
            payment: paymentRow(paymentId).statusId,
            invoice: row(invoiceId).statusId,
            other: paymentRow(otherPaymentId).statusId
        }
    },
    then({readerRefused, clerkRefused, otherOrg, stale, noReason, cancelled, replay, payment, invoice, other}) {
        readerRefused.includes("PERMISSION_DENIED")
        clerkRefused.includes("ACCOUNTING_POSTED_EDIT")
        otherOrg.includes("ORGANIZATION_DENIED") && other == "PmntDelivered"
        stale.includes("STALE_REVISION")
        noReason.includes("REASON_REQUIRED")
        cancelled.statusId == "PmntVoid" && cancelled.invoiceIds.length == 1
        payment == "PmntVoid" && invoice == "InvoiceCancelled"
        replay.alreadyApplied == true && replay.statusId == "PmntVoid"
    }
})

feature("an intercompany bill is sent for approval and approved by the buying organization, not by the seller's clerk", {
    when() {
        // the seller's invoice to the buying organization, issued: posted for both organizations
        const made = settle().call("create#mantle.account.invoice.Invoice", {
            invoiceTypeEnumId: "InvoiceSales",
            fromPartyId: f.org,
            toPartyId: buyer.org,
            statusId: "InvoiceInProcess",
            invoiceDate: f.timestamp,
            accountingDate: f.day,
            currencyUomId: "USD"
        })
        const invoiceId = made.invoiceId
        settle().call("mantle.account.InvoiceServices.create#InvoiceItem", {
            invoiceId,
            quantity: "1",
            amount: "70",
            itemTypeEnumId: "ItemTimeEntry",
            overrideGlAccountId: "412000000",
            description: "Intercompany service"
        })
        settle().call("update#mantle.account.invoice.Invoice", {invoiceId, statusId: "InvoiceFinalized"})
        const request = () => ({invoiceId, organizationPartyId: buyer.org, lastUpdatedStamp: row(invoiceId).lastUpdatedStamp})
        const capabilities = user => {
            login(user)
            try {
                return settle().call(I + "get#InvoiceCapabilities", {invoiceId, organizationPartyId: buyer.org}).capabilities
            } finally {
                login("john.doe")
                ec.artifactExecution.disableAuthz()
            }
        }
        login(clerk)
        const sellerClerk = settle().rejected(I + "request#PayableApproval", request())
        login(buyReader)
        const noEdit = settle().rejected(I + "request#PayableApproval", request())
        const before = capabilities(buyClerk)
        login(buyClerk)
        const received = settle().call(I + "request#PayableApproval", request())
        const approverCan = capabilities(buyApprover)
        login(buyApprover)
        const approved = settle().call(I + "approve#Payable", Object.assign(request(), {operationKey: "spec-mgd-ic"}))
        login("john.doe")
        return {sellerClerk, noEdit, before, received, approverCan, approved, status: row(invoiceId).statusId}
    },
    then({sellerClerk, noEdit, before, received, approverCan, approved, status}) {
        sellerClerk.includes("ORGANIZATION_DENIED")
        noEdit.includes("PERMISSION_DENIED")
        before.intercompanyBill == true && before.canReceive == true
        received.statusId == "InvoiceReceived"
        approverCan.canApprove == true
        approved.statusId == "InvoiceApproved" && status == "InvoiceApproved"
    }
})

feature("a settlement dated in a closed period is refused", {
    when() {
        const lib = settle().lib
        const invoiceId = settle().invoice(f, "20")
        const paymentId = settle().payment(f, "20")
        const k = settle().key
        const now = Number(ec.user.nowTimestamp)
        const year = lib
            .rows("mantle.party.time.TimePeriod", {partyId: f.org, timePeriodTypeId: "FiscalYear"})
            .find(row => lib.ms(row.fromDate) <= now && lib.ms(row.thruDate) >= now)
        lib.call("update#mantle.party.time.TimePeriod", {timePeriodId: year.timePeriodId, isClosed: "Y"})
        let refused = ""
        try {
            settle().review(f, [{sourceKey: k("payment", paymentId), targetKey: k("invoice", invoiceId), amount: "20"}])
        } catch (error) {
            refused = String(error.message || error)
        } finally {
            ec.message.clearErrors()
            lib.call("update#mantle.party.time.TimePeriod", {timePeriodId: year.timePeriodId, isClosed: "N"})
        }
        return {refused}
    },
    then({refused}) {
        refused.includes("PERIOD_CLOSED")
    }
})
