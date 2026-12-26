// The cancel of an invoice pressed while its card is being captured, and beside a finance operation. Run: ./moq test mr-mantle --spec GatewayCancelLocks
const lib = ec.resource.script("component://mr-mantle/test/account/GatewayLedgerFixtures.js")
const settlement = ec.resource.script("component://mr-mantle/test/account/AccountingSettlementFixtures.js")
const cancels = ec.resource.script("component://mr-mantle/test/account/GatewayCancelFixtures.js")
const {answering, atGateway, books, P} = lib
const {I, TAKEN} = cancels
const fx = lib.fixtures("GCL")
const {f} = fx
let finance
const {statusOf, paidInvoice, cancelOf, cancelledBeside, keepsCapture} = cancels.of(lib, fx, () => finance)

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

feature("a cancel pressed while its invoice's card is being captured is refused in a few seconds, and the capture is kept", {
    when() {
        // the second has its invoice already when the payment is taken
        return {pressed: cancelledBeside(cancelOf), locked: cancelledBeside(held => ({user: "john.doe", held})),
            taken: cancelledBeside(cancelOf, 1200)}
    },
    then({pressed, locked, taken}) {
        keepsCapture(pressed)
        keepsCapture(locked)
        // it waited until the capture was done
        [taken.captured, taken.refused] == ["", TAKEN]
    }
})
// each locks the organization before the invoice (OrderLocks.js finance)
feature("a plain cancel waits for a finance operation that has the organization and then wants the payment, not each for the other", {
    when() {
        const met = second => {
            const {invoiceId, paymentId} = paidInvoice({capture: "error"})
            // released before, so that only the cancel's own locks meet the other's
            lib.release(paymentId)
            const refused = lib.meets(paymentId, second(invoiceId, paymentId), f.org)
            return [...refused, statusOf(invoiceId), books(paymentId), atGateway(paymentId).join()]
        }
        return {
            invoice: met(invoiceId => [I + "cancel#InvoiceAndPayments", {invoiceId}]),
            payment: met((_, paymentId) => [P + "cancel#PaymentAndInvoices", {paymentId}])
        }
    },
    then({invoice, payment}) {
        invoice == ["", "", "Cancelled", "Cancelled 60", "voided 60"]
        payment == invoice
    }
})
