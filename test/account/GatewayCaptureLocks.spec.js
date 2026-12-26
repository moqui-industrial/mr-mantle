// The plain cancels of an invoice with its payments, and of a payment with its invoices, beside the capture of the payment. Run: ./moq test mr-mantle --spec GatewayCaptureLocks
const lib = ec.resource.script("component://mr-mantle/test/account/GatewayLedgerFixtures.js")
const settlement = ec.resource.script("component://mr-mantle/test/account/AccountingSettlementFixtures.js")
const cancels = ec.resource.script("component://mr-mantle/test/account/GatewayCancelFixtures.js")
const {answering, P} = lib
const {I} = cancels
const fx = lib.fixtures("GCP")
const {f} = fx
let finance
const {cancelledBeside, keepsCapture} = cancels.of(lib, fx, () => finance)

spec({
    setupSpec() {
        fx.setup()
        fx.setupPortal()
        finance = settlement.user(f, "MONEY", ["PAYMENT_VIEW", "PAYMENT_EDIT", "RECEIVABLE_VIEW", "RECEIVABLE_EDIT", "ACCOUNTING_POSTED_EDIT"])
    },
    setup() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        answering()
    },
    cleanup() {
        ec.message.clearErrors()
        login("john.doe")
    }
})

feature("the plain cancels of an invoice with its payments and of a payment with its invoices are refused beside a capture too", {
    when() {
        const plain = (service, parameters) => ({user: "john.doe", unchecked: true, service, parameters})
        return {
            invoice: cancelledBeside(invoiceId => plain(I + "cancel#InvoiceAndPayments", {invoiceId})),
            payment: cancelledBeside((_, paymentId) => plain(P + "cancel#PaymentAndInvoices", {paymentId}))
        }
    },
    then({invoice, payment}) {
        keepsCapture(invoice)
        keepsCapture(payment)
    }
})
