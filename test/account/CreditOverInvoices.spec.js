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
function creditOver(amounts) {
    const {returnId} = call("create#mantle.order.return.ReturnHeader", {customerPartyId: f.customer, vendorPartyId: f.org,
        statusId: "ReturnCompleted", currencyUomId: "USD"})
    const {returnItemSeqId} = call("create#mantle.order.return.ReturnItem", {returnId, returnQuantity: 1, statusId: "ReturnCompleted"})
    const {invoiceId} = call(A + "create#Invoice", {invoiceTypeEnumId: "InvoiceReturn", fromPartyId: f.customer, toPartyId: f.org,
        invoiceDate: f.timestamp, currencyUomId: "USD", financeOrganizationPartyId: f.org, financeDirection: "receivable"})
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
