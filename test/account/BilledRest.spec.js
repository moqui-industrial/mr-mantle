// What is left to bill of an order that has an invoice: what was added after it is billed once, by the next shipment or by another
// invoice from the order (ShipmentCharges.js, Payables.js), a line cut to what is billed has nothing left (LineUnits.js cutAmount), and
// a receipt matched to the supplier's bill is not billed again by its shipment. Run: ./moq test mr-mantle --spec BilledRest
const lib = ec.resource.script("component://mr-mantle/test/order/ReturnFixtures.js")
const {I, O, S, INVOICE, ORDER_ITEM, num, sum} = lib
const fx = lib.fixtures("BRST")
const {svc, one, rows} = fx
const PAY = "mantle.account.payment."

spec({
    setupSpec() { fx.setup() },
    setup() { fx.signIn() },
    cleanup() { fx.signIn() }
})

const add = (o, item) => svc("create#" + ORDER_ITEM, {...fx.partOf(o), quantity: 1, ...item}).orderItemSeqId
const freight = (o, unitAmount) => add(o, {itemTypeEnumId: "ItemShipping", unitAmount})
const fromOrder = o => svc(I + "create#InvoiceFromSource", fx.partOf(o)).invoiceId
// what an invoice bills of the order: [line, quantity] each
const lines = (o, invoiceId) => fx.links(o).filter(row => row.invoiceId === invoiceId).map(row => [row.orderItemSeqId, num(row.quantity)]).sort()

feature("charges added after the whole order was billed are billed by the next shipment, once, and its payment is applied", {
    when() {
        const o = fx.order([[0, 3, 10]])
        const first = fx.whole(o)
        const seqs = [freight(o, 9), add(o, {parentItemSeqId: "01", itemTypeEnumId: "ItemMiscCharge", unitAmount: 3})]
        const {paymentId} = svc("create#" + PAY + "Payment", {fromPartyId: fx.state.customer, toPartyId: fx.state.org, amount: 42, amountUomId: "USD",
            paymentTypeEnumId: "PtInvoicePayment", paymentInstrumentEnumId: "PiCompanyCheck", statusId: "PmntPromised", ...fx.partOf(o)})
        svc("update#" + PAY + "Payment", {paymentId, statusId: "PmntDelivered", effectiveDate: ec.user.nowTimestamp})
        fx.ship(o, {"01": 1})
        const [second] = fx.invoiceIds(o).filter(invoiceId => invoiceId !== first)
        fx.ship(o, {"01": 2})
        return {seqs, second: second && lines(o, second), totals: fx.totals(o), unpaid: second && num(one(INVOICE, {invoiceId: second}).unpaidTotal),
            applied: second && num(sum(rows(PAY + "PaymentApplication", {paymentId, invoiceId: second}), row => row.amountApplied))}
    },
    then({seqs, second, totals, unpaid, applied}) {
        totals == [30, 12]
        second == [[seqs[0], 1], [seqs[1], 1]]
        [applied, unpaid] == [12, 0]
    }
})
feature("a charge added under a line billed in full goes on the invoice of the part's other line; a late discount alone makes no invoice", {
    when() {
        const two = fx.order([[0, 1, 10], [0, 1, 20]])
        fx.ship(two, {"01": 1})
        add(two, {parentItemSeqId: "01", itemTypeEnumId: "ItemMiscCharge", unitAmount: 3})
        fx.ship(two, {"02": 1})
        const less = fx.order([[0, 2, 10]])
        fx.whole(less)
        add(less, {itemTypeEnumId: "ItemDiscount", unitAmount: -5})
        fx.ship(less, {"01": 1})
        const alone = fx.totals(less)
        freight(less, 9)
        fx.ship(less, {"01": 1})
        return {two: fx.totals(two), alone, less: fx.totals(less)}
    },
    then({two, alone, less}) {
        two == [10, 23]
        alone == [20]
        less == [20, 4]
    }
})
feature("a charge added under a charge of a line is billed by the next shipment, once, and no shipment makes an invoice of nothing", {
    when() {
        const o = fx.order([[0, 3, 10, [["ItemMiscCharge", 1, 3]]]])
        fx.whole(o)
        add(o, {parentItemSeqId: "02", itemTypeEnumId: "ItemMiscCharge", unitAmount: 2})
        // an invoice of nothing has no link to the order
        const invoices = () => rows(INVOICE, {toPartyId: fx.state.customer}).length
        const before = invoices()
        for (let i = 0; i < 2; i++) fx.ship(o, {"01": 1})
        return {made: invoices() - before, totals: fx.totals(o)}
    },
    then({made, totals}) {
        made == 1
        totals == [33, 2]
    }
})
feature("a line cut to what is billed of it leaves its discount at what was billed, so nothing is left to bill and all of it comes back", {
    when() {
        const cut = (o, cancelQuantity) => {
            logout()
            ec.artifactExecution.disableAuthz()
            try {
                svc(O + "cancel#OrderItem", {orderId: o.orderId, orderItemSeqId: "01", cancelQuantity})
            } finally {
                fx.signIn()
            }
        }
        const under = o => num(one(ORDER_ITEM, {orderId: o.orderId, orderItemSeqId: "02"}).unitAmount)
        // half of 0.97 is billed as 0.49
        const o = fx.order([[0, 2, 59.99, [["ItemDiscount", 1, -0.97]]]])
        fx.ship(o, {"01": 1})
        cut(o, 1)
        const rest = svc(I + "create#EntireOrderPartInvoice", fx.partOf(o)).invoiceId || null
        // cut twice, to the three billed
        const twice = fx.order([[0, 7, 10, [["ItemDiscount", 1, -1]]]])
        fx.ship(twice, {"01": 3})
        for (const quantity of [2, 2]) cut(twice, quantity)
        // the discount was raised after half of it was billed: the rest is left to bill
        const raised = fx.order([[0, 2, 59.99, [["ItemDiscount", 1, -1]]]])
        fx.ship(raised, {"01": 1})
        svc("update#" + ORDER_ITEM, {orderId: raised.orderId, orderItemSeqId: "02", unitAmount: -4})
        cut(raised, 1)
        return {under: [under(o), under(twice), under(raised)], totals: [fx.totals(o), fx.totals(twice)], rest, back: fx.back(o, {"01": 1})}
    },
    then({under, totals, rest, back}) {
        under == [-0.49, -0.43, -2]
        totals == [[59.5], [29.57]]
        rest == null
        back == 59.5
    }
})
feature("a line added after an order was invoiced is billed by another invoice from the order; with nothing left the last is named", {
    when() {
        const o = fx.order([[0, 1, 10]])
        const first = fromOrder(o)
        const none = fx.refusal(() => fromOrder(o))
        const seq = add(o, {productId: fx.product(2), itemTypeEnumId: "ItemProduct", unitAmount: 7})
        const second = fromOrder(o)
        return {first, none, second, seq, lines: lines(o, second), totals: fx.totals(o), again: fx.refusal(() => fromOrder(o))}
    },
    then({first, none, second, seq, lines, totals, again}) {
        none.includes("SOURCE_ALREADY_INVOICED") && none.includes(first)
        lines == [[seq, 1]]
        totals == [10, 7]
        again.includes("SOURCE_ALREADY_INVOICED") && again.includes(second)
    }
})
feature("a receipt matched to the supplier's bill is not billed again by its shipment, and the next delivery's bill matches", {
    when() {
        const o = fx.order([[0, 10, 5]], [], {buy: true})
        const match = (shipmentId, quantity, reference) => {
            const invoiceId = fx.as("ap", () => svc(I + "import#Bill", {organizationPartyId: fx.state.org, supplierPartyId: fx.supplier, referenceNumber: reference}).invoiceId)
            const {invoiceItemSeqId} = svc(I + "create#InvoiceItem", {invoiceId, itemTypeEnumId: "ItemInventory", productId: fx.product(1), quantity, amount: 5})
            const [{assetReceiptId}] = rows(lib.RECEIPT, {shipmentId})
            return fx.as("ap", () => svc("mantle.account.InvoiceMatchServices.apply#InvoiceMatch", {invoiceId,
                allocationList: [{invoiceItemSeqId, orderId: o.orderId, orderItemSeqId: "01", assetReceiptId, quantity: String(quantity)}]}).resultEnumId)
        }
        const [first, second] = [fx.received(o, {"01": 4}), fx.received(o, {"01": 4})]
        const matched = match(first, 4, "BRST-1")
        const billed = shipmentId => Array.from(svc(I + "create#PurchaseShipmentInvoices", {shipmentId}).invoiceIdList).length
        const again = billed(first)
        const next = fx.refusal(() => match(second, 3, "BRST-2"))
        // of a receipt matched in part, the rest
        const rest = billed(second)
        return {matched, again, next, rest, none: billed(second), links: fx.links(o).map(row => [row.shipmentId, num(row.quantity)]), first, second}
    },
    then({matched, again, next, rest, none, links, first, second}) {
        matched == "ImrMatched"
        again == 0
        next == ""
        [rest, none] == [1, 0]
        links == [[first, 4], [second, 3], [second, 1]]
    }
})
