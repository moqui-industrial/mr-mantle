// A return's credit over several invoices applied to them. It names no invoice (creditForInvoiceId); its billing links say what
// of it is for which; and how an open credit counts in what a customer owes (InvoiceBalances.js isCredit). How a return's
// settlement makes one: ReturnCredits.spec.js. Run: ./moq test mr-mantle --spec CreditOverInvoices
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
function creditOver(amounts, creditForInvoiceId = null, customerPartyId = f.customer) {
    const {returnId} = call("create#mantle.order.return.ReturnHeader", {customerPartyId, vendorPartyId: f.org,
        statusId: "ReturnCompleted", currencyUomId: "USD"})
    const {returnItemSeqId} = call("create#mantle.order.return.ReturnItem", {returnId, returnQuantity: 1, statusId: "ReturnCompleted"})
    const {invoiceId} = call(A + "create#Invoice", {invoiceTypeEnumId: "InvoiceReturn", fromPartyId: customerPartyId, toPartyId: f.org,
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
        const paymentId = settle().payment(f, "25", "receivable", {paymentGatewayConfigId: "TEST_APPROVE"})
        const late = helper().rejected("mantle.account.PaymentServices.refund#SinglePayment", {paymentId, refundPaymentId: refunds[0]})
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

feature("a credit is offered for the invoices it can be applied to, and a person's direct application keeps to what it credits of each", {
    when() {
        const [first, cancelled, foreign, other] = ["20", "20", "20", "60"].map(amount => settle().invoice(f, amount))
        const creditId = creditOver({[first]: "10", [cancelled]: "15", [foreign]: "5"})
        // no longer cancelled while its credit stands (INVOICE_CREDITED), as one cancelled before is
        ec.entity.find(I).condition({invoiceId: cancelled}).updateAll({statusId: "InvoiceCancelled"})
        ec.entity.find(I).condition({invoiceId: foreign}).updateAll({currencyUomId: "EUR"})
        const offered = Object.fromEntries(lib().creditTargets(invoiceOf(creditId)).map(row => [row.invoiceId, number(row.amount)]))
        ec.entity.find(I).condition({invoiceId: foreign}).updateAll({currencyUomId: "USD"})
        login(f.users.ar)
        const direct = "mantle.account.PaymentServices.apply#InvoiceToInvoice"
        const refused = [
            {invoiceId: creditId, toInvoiceId: other, amount: 10},
            {invoiceId: creditId, toInvoiceId: first},
            {invoiceId: first, toInvoiceId: creditId, amount: 11}
        ].map(fields => helper().rejected(direct, fields))
        const listOf = invoiceId => Array.from(call(A + "get#InvoiceDisplayInfo", {invoiceId}).unpaidInvoiceInfoList).map(row => row.invoice.invoiceId)
        const listed = [listOf(creditId).length, listOf(first).includes(creditId)]
        return {offered: [first, cancelled, foreign].map(id => offered[id]), refused, listed,
            applied: number(call(direct, {invoiceId: creditId, toInvoiceId: first, amount: 10}).amountApplied)}
    },
    then({offered, refused, listed, applied}) {
        offered == [10, 0, 0]
        refused[0].includes("CREDIT_SOURCE_INVALID")
        refused[1].includes("SETTLEMENT_AMOUNT_INVALID") && refused[2].includes("SETTLEMENT_AMOUNT_INVALID")
        listed == [0, false]
        applied == 10
    }
})

// Another customer (or supplier) of the organization, with the fixtures' fields
function another(partyId) {
    call("create#mantle.party.Party", {partyId, partyTypeEnumId: "PtyOrganization"})
    call("create#mantle.party.Organization", {partyId, organizationName: partyId})
    return {...f, customer: partyId}
}
const aging = invoiceType => {
    login(f.users.financeadmin)
    ec.artifactExecution.disableAuthz()
    const rows = Array.from(call("mantle.ledger.LedgerReportServices.run#Aging", {organizationPartyId: f.org, invoiceType}).agingRows)
    return rows.map(row => [row.partyId, number(row.total)])
}

feature("a return's open credit takes from what its customer owes: aging, statement, collections, reminders and queues", {
    when() {
        const c = another("CROI_OWES"), dueDate = lib().entityLib.addDays(f.day, -5)
        const invoiceIds = ["100", "50", "30"].map(amount => settle().invoice(c, amount, "receivable", {dueDate})).sort()
        const amounts = values => Object.fromEntries(invoiceIds.map((invoiceId, i) => [invoiceId, values[i]]))
        const creditId = creditOver(amounts(["70", "40", "10"]), null, c.customer)
        login(f.users.financeadmin)
        call("mantle.account.CollectionServices.store#Level", {organizationPartyId: f.org, emailTemplateId: f.emailTemplateId,
            description: "Reminder", daysOverdueFrom: 1})
        login(f.users.ar)
        const ids = result => Array.from(result.records).map(row => row.invoiceId).sort()
        const queue = (name, customerPartyId = c.customer) => ids(call(A + "find#Receivables", {organizationPartyId: f.org, customerPartyId, queue: name}))
        const remind = () => {
            const {dunningRunId} = call("mantle.account.CollectionServices.preview#Dunning", {organizationPartyId: f.org})
            return Array.from(call("mantle.account.CollectionServices.get#DunningRun", {dunningRunId}).notices)
                .filter(row => [c.customer, f.org].includes(row.customerPartyId))
                .map(row => [row.customerPartyId, row.excludedReason || "sent", number(row.overdueAmount)])
        }
        const statements = Array.from(call("mantle.account.CollectionServices.get#Statements", {organizationPartyId: f.org}).statementRows)
            .filter(row => [c.customer, f.org].includes(row.customerPartyId))
            .map(row => [row.customerPartyId, number(row.closingBalance), Array.from(row.invoiceRows).length])
        const work = Array.from(call("mantle.account.CollectionServices.find#CollectionWork", {organizationPartyId: f.org}).workRows)
            .filter(row => [c.customer, f.org].includes(row.customerPartyId))
            .map(row => [row.customerPartyId, number(row.overdueTotal), Number(row.invoiceCount)])
        const items = call("mantle.account.PaymentServices.find#OpenItems", {organizationPartyId: f.org, partyId: c.customer,
            direction: "receivable", currencyUomId: "USD"})
        const listed = [items.creditRows, items.invoiceRows].map(rows => Array.from(rows).map(row => row.sourceId).sort())
        const summary = Array.from(call(A + "get#ReceivableSummary", {organizationPartyId: f.org, customerPartyId: c.customer}).summaryRows)
            .reduce((sum, row) => sum.add(row.unpaidTotal), toDecimal(0))
        const queues = {credits: queue("credits"), overdue: queue("overdue")}
        const reminded = remind()
        // a second credit covers the rest of what is overdue
        creditOver(amounts(["30", "10", "20"]), null, c.customer)
        login(f.users.ar)
        const covered = remind()
        login(f.users.read)
        const {timePeriodId} = ec.entity.find("mantle.party.time.TimePeriod").condition({partyId: f.org, timePeriodTypeId: "FiscalMonth"})
            .condition("fromDate", "less-equals", f.day).condition("thruDate", "greater-equals", f.day).disableAuthz().list()[0]
        const {agingOpen} = call("mantle.ledger.LedgerReportServices.run#InvoiceReconciliation", {organizationPartyId: f.org, timePeriodId}).summary
        const all = aging("receivable")
        return {creditId, agingOpen: number(agingOpen), total: all.reduce((sum, [, amount]) => sum + amount, 0), invoiceIds, statements, work, listed, summary: number(summary), queues, reminded, covered,
            aged: all.filter(([partyId]) => [c.customer, f.org].includes(partyId))}
    },
    then({creditId, agingOpen, total, invoiceIds, statements, work, listed, summary, queues, reminded, covered, aged}) {
        statements == [["CROI_OWES", 60, 4]]
        work == [["CROI_OWES", 180, 3]]
        listed == [[creditId], invoiceIds]
        summary == 60
        queues == {credits: [creditId], overdue: invoiceIds}
        reminded == [["CROI_OWES", "sent", 180]]
        covered == [["CROI_OWES", "COVERED", 180]]
        aged == [["CROI_OWES", 0]]
        // the reconciliation's open total is the aging's
        agingOpen == total
    }
})

feature("on payables a supplier's credit takes from what we owe, and a customer's return is what we owe", {
    when() {
        const s = another("CROI_SELLS")
        const billId = settle().invoice(s, "40", "payable")
        const made = (invoiceTypeEnumId, fromPartyId, toPartyId, amount, extra = {}) =>
            settle().invoice(s, amount, "payable", {invoiceTypeEnumId, fromPartyId, toPartyId, ...extra})
        const memoId = made("InvoiceCreditMemo", f.org, s.customer, "15")
        const linkedId = made("InvoiceReturn", f.org, s.customer, "5", {creditForInvoiceId: billId})
        const returnId = made("InvoiceReturn", s.customer, f.org, "10")
        login(f.users.ap)
        const credits = Array.from(call(A + "find#Payables", {organizationPartyId: f.org, queue: "credits"}).records).map(row => row.invoiceId).sort()
        return {credits, expected: [memoId, linkedId].sort(), returnId, aged: aging("payable").filter(([partyId]) => [s.customer, f.org].includes(partyId))}
    },
    then({credits, expected, returnId, aged}) {
        credits == expected
        aged == [["CROI_SELLS", 30]]
    }
})
