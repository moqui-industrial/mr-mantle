// A return's credit over several invoices applied to them. It names no invoice (creditForInvoiceId); its billing links say what
// of it is for which. How a return's settlement makes one: ReturnCredits.spec.js. Run: ./moq test mr-mantle --spec CreditOverInvoices
const settle = () => ec.resource.script("component://mr-mantle/test/account/AccountingSettlementFixtures.js")
const helper = () => ec.resource.script("component://mr-mantle/test/ledger/AccountingReceivablesFixtures.js")
const lib = () => ec.resource.script("component://mr-mantle/service/mantle/account/InvoiceWorkflowLib.js")
const I = "mantle.account.invoice.Invoice", A = "mantle.account.InvoiceServices."
const number = value => toDecimal(value).toNumber()
const invoiceOf = invoiceId => ec.entity.find(I).condition({invoiceId}).disableAuthz().one()
let f = null, keySeq = 0

spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        f = settle().fixtures("CROI")
    },
    setup() { ec.artifactExecution.disableAuthz() },
    cleanup() { login("john.doe") }
})

// The finalized credit of a return, of the amount given for each invoice.
function creditOver(amounts, creditForInvoiceId = null) {
    const {returnId} = call("create#mantle.order.return.ReturnHeader", {customerPartyId: f.customer, vendorPartyId: f.org,
        statusId: "ReturnCompleted", currencyUomId: "USD"})
    const {returnItemSeqId} = call("create#mantle.order.return.ReturnItem", {returnId, returnQuantity: 1, statusId: "ReturnCompleted"})
    const {invoiceId} = call(A + "create#Invoice", {invoiceTypeEnumId: "InvoiceReturn", fromPartyId: f.customer, toPartyId: f.org,
        invoiceDate: f.timestamp, currencyUomId: "USD", creditForInvoiceId, financeOrganizationPartyId: f.org, financeDirection: "receivable"})
    helper().call("update#" + I, {invoiceId, statusId: "InvoiceInProcess"})
    for (const [originalInvoiceId, amount] of Object.entries(amounts)) {
        const {invoiceItemSeqId} = call(A + "create#InvoiceItem", {invoiceId, quantity: 1, amount, itemTypeEnumId: "ItemTimeEntry",
            overrideGlAccountId: "412000000", description: "Returned"})
        call("create#mantle.order.return.ReturnItemBilling", {returnId, returnItemSeqId, invoiceId, invoiceItemSeqId, quantity: 1, amount,
            originalInvoiceId, originalInvoiceItemSeqId: "01"})
    }
    helper().call("update#" + I, {invoiceId, statusId: "InvoiceFinalized"})
    return invoiceId
}

feature("a credit over a paid invoice and two open ones is listed on each and applied to each in parts, for its own lines and no more", {
    when() {
        const invoiceIds = ["20", "20", "60"].map(amount => settle().invoice(f, amount))
        const [paid, small, large] = invoiceIds
        call("mantle.account.PaymentServices.apply#InvoicePayment", {invoiceId: paid, paymentId: settle().payment(f, "20")})
        const creditId = creditOver({[paid]: "20", [small]: "20", [large]: "40"})
        login(f.users.ar)
        const listed = () => invoiceIds.map(invoiceId => Array.from(call(A + "get#InvoiceFinanceDetail",
            {invoiceId, organizationPartyId: f.org}).creditRows).some(row => row.invoiceId === creditId))
        const targets = () => {
            const amounts = Object.fromEntries(lib().creditTargets(invoiceOf(creditId)).map(row => [row.invoiceId, number(row.amount)]))
            return invoiceIds.map(invoiceId => amounts[invoiceId])
        }
        const fields = (toInvoiceId, amount = null, invoiceId = creditId) => ({invoiceId, toInvoiceId, organizationPartyId: f.org, amount,
            operationKey: "CROI-apply-" + ++keySeq})
        const apply = (...p) => number(call(A + "apply#InvoiceCredit", fields(...p)).amountApplied)
        const refused = (...p) => helper().rejected(A + "apply#InvoiceCredit", fields(...p))
        const before = {listed: listed(), targets: targets(), credited: invoiceIds.map(invoiceId => number(lib().creditedTotal(invoiceId)))}
        const other = refused(large, 5, small)
        const applied = [apply(small, 5), apply(small)]
        const overLines = refused(large, 40.01)
        // two at once of 30, each in a transaction of its own that it holds a moment
        const atOnce = parallel(2, (threadNum, args) => {
            login(args.username)
            ec.artifactExecution.disableAuthz()
            try {
                return ec.transaction.runRequireNew(30, "Not applied", () => {
                    const {amountApplied} = call(args.service, args.calls[threadNum])
                    sleep(300)
                    return String(amountApplied)
                })
            } catch (error) {
                ec.message.clearErrors()
                return String(error.message)
            }
        }, {username: f.users.ar, service: A + "apply#InvoiceCredit", calls: [fields(large, 30), fields(large, 30)]}, {timeout: 30, transaction: false})
        applied.push(apply(large))
        login(f.users.read)
        const reader = refused(small, 1)
        login(f.users.ar)
        const done = invoiceIds.map(invoiceId => refused(invoiceId))
        return {before, other, applied, overLines, atOnce: Array.from(atOnce), reader, done, after: {listed: listed(), targets: targets()},
            unpaid: [...invoiceIds, creditId].map(invoiceId => number(invoiceOf(invoiceId).unpaidTotal))}
    },
    then({before, other, applied, overLines, atOnce, reader, done, after, unpaid}) {
        before == {listed: [true, true, true], targets: [0, 20, 40], credited: [20, 20, 40]}
        other.includes("CREDIT_SOURCE_INVALID")
        overLines.includes("SETTLEMENT_AMOUNT_INVALID")
        atOnce.filter(text => text.includes("SETTLEMENT_AMOUNT_INVALID")).length == 1
        applied == [5, 15, 10]
        reader.includes("PERMISSION_DENIED")
        done.every(error => error.includes("SETTLEMENT_AMOUNT_INVALID"))
        after == {listed: [true, false, false], targets: [0, 0, 0]}
        // what the credit has for the paid invoice stays the customer's
        unpaid == [0, 0, 20, 20]
    }
})

feature("a credit whose refund is on its way is applied for the rest only, linked to one invoice or over several", {
    when() {
        const [first, second] = ["60", "60"].map(amount => settle().invoice(f, amount))
        const over = creditOver({[first]: "20", [second]: "20"}), linked = creditOver({[first]: "30"}, first)
        // 25 of each goes back through a gateway that has not answered
        const refunds = [over, linked].map(forInvoiceId => call("create#mantle.account.payment.Payment", {paymentTypeEnumId: "PtRefund",
            statusId: "PmntPromised", fromPartyId: f.org, toPartyId: f.customer, amount: "25", amountUomId: "USD", forInvoiceId}).paymentId)
        login(f.users.ar)
        const fields = (invoiceId, toInvoiceId, amount) => ({invoiceId, toInvoiceId, organizationPartyId: f.org, amount,
            operationKey: "CROI-refund-" + ++keySeq})
        const offered = [over, linked].map(id => lib().creditTargets(invoiceOf(id)).map(row => number(row.amount)))
        const refused = [
            helper().rejected(A + "apply#InvoiceCredit", fields(over, first, 16)),
            helper().rejected(A + "apply#InvoiceCredit", fields(linked, first, 6)),
            helper().rejected("mantle.account.PaymentServices.apply#InvoiceToInvoice", {invoiceId: linked, toInvoiceId: first, amount: 6})
        ]
        const rest = number(call(A + "apply#InvoiceCredit", fields(linked, first)).amountApplied)
        // declined: the whole credit is there again
        ec.entity.find("mantle.account.payment.Payment").condition({paymentId: refunds[0]}).updateAll({statusId: "PmntDeclined"})
        const after = number(call(A + "apply#InvoiceCredit", fields(over, first)).amountApplied)
        // and the other way: no more goes back than the applied credit has left
        ec.entity.find("mantle.account.payment.Payment").condition({paymentId: refunds[0]}).updateAll({statusId: "PmntPromised"})
        login("john.doe")
        const late = helper().rejected("mantle.account.PaymentServices.refund#SinglePayment",
            {paymentId: settle().payment(f, "25"), refundPaymentId: refunds[0]})
        return {offered, refused, rest, after, late}
    },
    then({offered, refused, rest, after, late}) {
        offered == [[15, 15], [5]]
        refused[0].includes("SETTLEMENT_AMOUNT_INVALID") && refused[1].includes("SETTLEMENT_AMOUNT_INVALID")
        refused[2].includes("REFUND_PENDING")
        rest == 5
        after == 20
        late.includes("CREDIT_USED")
    }
})
