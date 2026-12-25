// An invoice paid by card and its cancel by a person, alone and beside the capture of its payment: for GatewayMoneyTaken,
// GatewayCancelLocks and GatewayCaptureLocks.
const I = "mantle.account.InvoiceServices."
const TAKEN = "GATEWAY_MONEY_TAKEN"
/** By GatewayLedgerFixtures `lib`, its fixtures `fx`, and the user of `finance()` who cancels. */
function of(lib, fx, finance) {
    const {one, run, answering, atGateway, books, P} = lib
    const {f, invoice, pay} = fx
    const statusOf = invoiceId => one("mantle.account.invoice.Invoice", {invoiceId}).statusId.slice(7)
    const stampOf = (entity, key) => one(entity, key).lastUpdatedStamp
    // an invoice of 60 its customer paid by card, or whose payment only is authorized
    function paidInvoice(answers = {}) {
        const {invoiceId, token} = invoice()
        answering(answers)
        const {attemptId: paymentId} = pay(token)
        answering()
        return {invoiceId, paymentId}
    }
    const cancelInvoice = (invoiceId, user = finance()) =>
        run(user, I + "change#InvoiceState", {
            invoiceId,
            organizationPartyId: f.org,
            action: "cancelWithPayments",
            lastUpdatedStamp: stampOf("mantle.account.invoice.Invoice", {invoiceId}),
            changeReason: "Billed in error"
        })
    // Two transactions: the first has the payment for some time, as a capture has it, and then captures it; the work of the second starts
    // meanwhile. Each one's refusal and seconds.
    const besideCapture = (paymentId, second, wait = 3000) =>
        parallel(2, (threadNum, args) => {
            login(threadNum ? args.user : "john.doe")
            const started = Date.now()
            let refused = ""
            try {
                ec.transaction.runRequireNew(30, "Not done", () => {
                    if (!threadNum) {
                        ec.artifactExecution.disableAuthz()
                        ec.entity.find("mantle.account.payment.Payment").condition("paymentId", args.paymentId).forUpdate(true).one()
                        sleep(args.wait)
                        return call(args.capture, {paymentId: args.paymentId})
                    }
                    sleep(300)
                    if (args.held) {
                        // as a cancel has its invoice already when its payment is taken
                        ec.artifactExecution.disableAuthz()
                        ec.entity.find("mantle.account.invoice.Invoice").condition("invoiceId", args.held).forNoKeyUpdate(true).one()
                        return ec.resource.script("component://mr-mantle/service/mantle/account/GatewaySends.js").lockToEnd([args.paymentId])
                    }
                    if (args.unchecked) ec.artifactExecution.disableAuthz()
                    return call(args.service, args.parameters)
                })
            } catch (e) { refused = String(e.message); ec.message.clearErrors() }
            return [refused, (Date.now() - started) / 1000]
        }, {paymentId, wait, capture: P + "capture#SinglePayment", ...second}, {timeout: 40, transaction: false})
    const cancelOf = invoiceId => ({user: finance(), unchecked: true, service: I + "change#InvoiceState", parameters: {invoiceId,
        organizationPartyId: f.org, action: "cancelWithPayments", changeReason: "Billed in error",
        lastUpdatedStamp: stampOf("mantle.account.invoice.Invoice", {invoiceId})}})
    function cancelledBeside(second, wait) {
        const {invoiceId, paymentId} = paidInvoice({capture: "error"})
        const [captured, cancelled] = besideCapture(paymentId, second(invoiceId, paymentId), wait)
        return {
            captured: captured[0],
            refused: (/PAYMENT_BUSY(?=: .*Try again)|GATEWAY_[A-Z_]+/.exec(cancelled[0]) || [cancelled[0]])[0],
            fast: cancelled[1] < 8 && captured[1] < 10,
            end: [statusOf(invoiceId), books(paymentId), atGateway(paymentId).join()]
        }
    }
    const keepsCapture = ({captured, refused, fast, end}) =>
        captured === "" && refused === "PAYMENT_BUSY" && fast && end.join() === "Finalized,Delivered 60,captured 60"
    return {statusOf, stampOf, paidInvoice, cancelInvoice, cancelOf, cancelledBeside, keepsCapture}
}
({of, I, TAKEN})
