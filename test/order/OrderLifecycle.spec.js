// Order edits, status changes, cloning, merging, recurring orders and content: the order services the flows do not
// reach. Uses ORG_ZIZI_RETAIL as vendor and the demo customer JoeDist with inventory not required. New spec, no Groovy
// original.
const vendorPartyId = "ORG_ZIZI_RETAIL", customerPartyId = "JoeDist", facilityId = "ZIRET_WH"
const effectiveTime = Date.now()
let orderId, partSeqId, itemSeqId, secondItemSeqId, otherOrderId, otherPartSeqId, cloneOrderId

spec({
    stepwise: true,
    tempSequences: { start: 57200, banks: { "mantle.order.OrderHeader": 20, "mantle.account.payment.Payment": 10 } },
    setupSpec() {
        login("john.doe")
        ec.user.setEffectiveTime(effectiveTime)
    },
    setup() { ec.artifactExecution.disableAuthz() },
    cleanup() { ec.artifactExecution.enableAuthz() },
})

const n = (value) => dec(value).toNumber()
const near = (a, b) => Math.abs(a - b) < 0.005
function errorOf(name, params) {
    try { call(name, params) } catch (e) { ec.message.clearErrors(); return String(e.message) }
    return null
}
const header = (id) => ec.entity.find("mantle.order.OrderHeader").condition("orderId", id).one()
const part = (id, seq) => ec.entity.find("mantle.order.OrderPart").condition("orderId", id).condition("orderPartSeqId", seq).one()
const items = (id) => Array.from(ec.entity.find("mantle.order.OrderItem").condition("orderId", id).orderBy("orderItemSeqId").list())
function newOrder() {
    const out = call("mantle.order.OrderServices.create#Order", { vendorPartyId, customerPartyId, facilityId })
    return { orderId: out.orderId, partSeqId: out.orderPartSeqId }
}

feature("create an order with items and an extra part", {
    when() {
        ({ orderId, partSeqId } = newOrder())
        itemSeqId = call("mantle.order.OrderServices.add#OrderProductQuantity", { orderId, orderPartSeqId: partSeqId, productId: "DEMO_1_1", quantity: 3, unitAmount: 10, requireInventory: false }).orderItemSeqId
        secondItemSeqId = call("mantle.order.OrderServices.create#OrderItem", { orderId, orderPartSeqId: partSeqId, itemTypeEnumId: "ItemShipping", itemDescription: "Shipping", quantity: 1, unitAmount: 5 }).orderItemSeqId
        const extraPartSeqId = call("mantle.order.OrderServices.create#OrderPart", { orderId, customerPartyId, vendorPartyId, facilityId }).orderPartSeqId
        call("mantle.order.OrderServices.update#OrderHeader", { orderId, orderName: "Lifecycle order" })
        return { extraPartSeqId, extraPart: part(orderId, extraPartSeqId), header: header(orderId) }
    },
    then({ extraPartSeqId, extraPart, header }) {
        itemSeqId != null
        extraPartSeqId != partSeqId
        extraPart.statusId == "OrderOpen"
        header.orderName == "Lifecycle order"
        n(header.grandTotal) == 35
    },
})

feature("change quantities and amounts and recalculate", {
    when() {
        call("mantle.order.OrderServices.update#OrderProductQuantity", { orderId, orderItemSeqId: itemSeqId, quantity: 4 })
        call("mantle.order.OrderServices.update#OrderItem", { orderId, orderItemSeqId: secondItemSeqId, unitAmount: 6 })
        call("mantle.order.OrderServices.recalc#OrderItemAmount", { orderId, orderItemSeqId: itemSeqId })
        call("mantle.order.OrderServices.recalc#OrderPartItemAmounts", { orderId, orderPartSeqId: partSeqId })
        call("mantle.order.OrderServices.update#OrderHeaderTotal", { orderId })
        const total = call("mantle.order.OrderServices.get#OrderItemTotal", { orderItem: items(orderId)[0] })
        return { header: header(orderId), total }
    },
    then({ header, total }) {
        // changing a quantity prices the item again, so the amounts are the item's own: the grand total is their sum
        n(items(orderId)[0].quantity) == 4
        n(items(orderId)[1].unitAmount) == 6
        near(n(header.grandTotal), items(orderId).reduce((sum, i) => sum + n(i.quantity) * n(i.unitAmount), 0))
        near(n(total.itemTotal), n(items(orderId)[0].quantity) * n(items(orderId)[0].unitAmount))
    },
})

feature("order info lookups", {
    when() {
        const display = call("mantle.order.OrderInfoServices.get#OrderDisplayInfo", { orderId })
        const count = call("mantle.order.OrderInfoServices.get#OrderItemsTotalCount", { orderId })
        const itemInfo = call("mantle.order.OrderInfoServices.get#OrderItemDisplayInfo", { orderId, orderItemSeqId: itemSeqId })
        const billing = call("mantle.order.OrderInfoServices.get#OrderPartBillingAddress", { orderId, orderPartSeqId: partSeqId })
        const manual = call("mantle.order.OrderInfoServices.validate#OrderRequireManual", { orderId })
        return { display, count, itemInfo, billing, manual }
    },
    then({ display, count, itemInfo, billing, manual }) {
        display.orderHeader.orderId == orderId
        count != null
        itemInfo != null
        billing != null
        manual != null
    },
})

feature("clone the order and merge another order's items", {
    when() {
        const cloned = call("mantle.order.OrderServices.clone#Order", { baseOrderId: orderId })
        cloneOrderId = cloned.orderId
        ;({ orderId: otherOrderId, partSeqId: otherPartSeqId } = newOrder())
        call("mantle.order.OrderServices.add#OrderProductQuantity", { orderId: otherOrderId, orderPartSeqId: otherPartSeqId, productId: "DEMO_3_1", quantity: 2, unitAmount: 5.5, requireInventory: false })
        call("mantle.order.OrderServices.merge#OrderItems", { orderId, fromOrderId: otherOrderId })
        return { cloneItems: items(cloneOrderId).length, baseItems: items(orderId).map(i => i.productId).filter(p => p), cloned }
    },
    then({ cloneItems, baseItems, cloned }) {
        cloned.orderId != orderId
        // productItemsOnly: the shipping item is not copied
        cloneItems == 1
        baseItems.includes("DEMO_3_1")
    },
})

feature("order content text and the 50/50 payment split", {
    when() {
        const contentId = call("mantle.order.OrderServices.create#OrderContent", { orderId, orderContentTypeEnumId: "OctOther", description: "po note" }).orderContentId
        call("mantle.order.OrderServices.update#OrderContent", { orderContentId: contentId, description: "po note edited" })
        const orderFileId = call("mantle.order.OrderServices.create#OrderContent", { orderId, orderContentTypeEnumId: "OctOther", contentFile: uploadedFile("po.txt", "purchase order") }).orderContentId
        call("mantle.order.OrderServices.update#OrderContent", { orderContentId: orderFileId, contentFile: uploadedFile("po2.txt", "purchase order 2") })
        call("mantle.order.OrderServices.create#OrderPayments50Split", { orderId, orderPartSeqId: partSeqId, fromPartyId: customerPartyId, toPartyId: vendorPartyId, amount: 100, paymentInstrumentEnumId: "PiCompanyCheck",
                dueDate: ec.l10n.format(new Date(effectiveTime + 30 * 86400000), "yyyy-MM-dd") })
        const payments = Array.from(ec.entity.find("mantle.account.payment.Payment").condition("orderId", orderId).list())
        return { contentId, payments }
    },
    then({ contentId, payments }) {
        contentId != null
        payments.length == 2
        payments.map(p => n(p.amount)).sort().join(",") == "50,50"
    },
})

feature("place, propose and approve, then complete the order", {
    when() {
        call("mantle.order.OrderServices.set#OrderBillingShippingInfo", { orderId, orderPartSeqId: partSeqId, shippingPostalContactMechId: "JoeDistAddr", carrierPartyId: "_NA_", shipmentMethodEnumId: "ShMthGround" })
        call("mantle.order.OrderServices.place#Order", { orderId, requireInventory: false })
        const placed = header(orderId).statusId
        call("mantle.order.OrderServices.approve#Order", { orderId })
        const approved = header(orderId).statusId
        call("mantle.order.OrderServices.autoApprove#OrdersDelayed", {})
        const stillCompleteCheck = call("mantle.order.OrderServices.checkCancelComplete#Order", { orderId })
        const rejectedCheck = call("mantle.order.OrderServices.checkRejectedComplete#Order", { orderId })
        call("mantle.order.OrderServices.complete#Order", { orderId })
        return { placed, approved, stillCompleteCheck, rejectedCheck, completed: header(orderId).statusId }
    },
    then({ placed, approved, completed }) {
        placed == "OrderPlaced"
        approved == "OrderApproved"
        completed == "OrderCompleted"
    },
})

feature("cancel an item and a part, reject an item, a part and an order", {
    when() {
        const a = newOrder()
        const aItem = call("mantle.order.OrderServices.add#OrderProductQuantity", { orderId: a.orderId, orderPartSeqId: a.partSeqId, productId: "DEMO_1_1", quantity: 2, unitAmount: 10, requireInventory: false }).orderItemSeqId
        call("mantle.order.OrderServices.place#Order", { orderId: a.orderId, requireInventory: false })
        const cancelItem = call("mantle.order.OrderServices.cancel#OrderItem", { orderId: a.orderId, orderItemSeqId: aItem, checkCancelPart: false })
        const itemAfter = items(a.orderId).find(i => i.orderItemSeqId == aItem)

        const b = newOrder()
        call("mantle.order.OrderServices.add#OrderProductQuantity", { orderId: b.orderId, orderPartSeqId: b.partSeqId, productId: "DEMO_1_1", quantity: 1, unitAmount: 10, requireInventory: false })
        call("mantle.order.OrderServices.place#Order", { orderId: b.orderId, requireInventory: false })
        call("mantle.order.OrderServices.cancel#OrderPart", { orderId: b.orderId, orderPartSeqId: b.partSeqId })

        const c = newOrder()
        const cItem = call("mantle.order.OrderServices.add#OrderProductQuantity", { orderId: c.orderId, orderPartSeqId: c.partSeqId, productId: "DEMO_1_1", quantity: 1, unitAmount: 10, requireInventory: false }).orderItemSeqId
        const cOther = call("mantle.order.OrderServices.add#OrderProductQuantity", { orderId: c.orderId, orderPartSeqId: c.partSeqId, productId: "DEMO_1_1", quantity: 1, unitAmount: 10, updateExisting: false, requireInventory: false }).orderItemSeqId
        call("mantle.order.OrderServices.place#Order", { orderId: c.orderId, requireInventory: false })
        // the part ends with its last open line, and the order with its last part
        const cStatuses = [cItem, cOther].map(orderItemSeqId => {
            call("mantle.order.OrderServices.reject#OrderItem", { orderId: c.orderId, orderItemSeqId })
            return [part(c.orderId, c.partSeqId), header(c.orderId)].map(row => row.statusId).join()
        })

        const d = newOrder()
        call("mantle.order.OrderServices.add#OrderProductQuantity", { orderId: d.orderId, orderPartSeqId: d.partSeqId, productId: "DEMO_1_1", quantity: 1, unitAmount: 10, requireInventory: false })
        call("mantle.order.OrderServices.place#Order", { orderId: d.orderId, requireInventory: false })
        call("mantle.order.OrderServices.reject#OrderPart", { orderId: d.orderId, orderPartSeqId: d.partSeqId })

        const e = newOrder()
        call("mantle.order.OrderServices.add#OrderProductQuantity", { orderId: e.orderId, orderPartSeqId: e.partSeqId, productId: "DEMO_1_1", quantity: 1, unitAmount: 10, requireInventory: false })
        call("mantle.order.OrderServices.place#Order", { orderId: e.orderId, requireInventory: false })
        call("mantle.order.OrderServices.reject#Order", { orderId: e.orderId })

        // a part cancelled before stays so when the rest of the order is cancelled or rejected
        const rest = ["cancel#Order", "reject#Order"].map(name => {
            const { orderId, partSeqId } = newOrder()
            const { orderPartSeqId } = call("mantle.order.OrderServices.create#OrderPart", { orderId, vendorPartyId: part(orderId, partSeqId).vendorPartyId,
                customerPartyId: part(orderId, partSeqId).customerPartyId })
            for (const seqId of [partSeqId, orderPartSeqId])
                call("mantle.order.OrderServices.add#OrderProductQuantity", { orderId, orderPartSeqId: seqId, productId: "DEMO_1_1", quantity: 1, unitAmount: 10, requireInventory: false })
            call("mantle.order.OrderServices.cancel#OrderPart", { orderId, orderPartSeqId })
            call("mantle.order.OrderServices.place#Order", { orderId, requireInventory: false })
            call("mantle.order.OrderServices." + name, { orderId })
            return [header(orderId), part(orderId, partSeqId), part(orderId, orderPartSeqId)].map(row => row.statusId).join()
        })
        return { rest, cStatuses, cancelItem, itemAfter, b: part(b.orderId, b.partSeqId), cRejected: n(items(c.orderId)[0].quantityCancelled), d: part(d.orderId, d.partSeqId), e: header(e.orderId) }
    },
    then({ rest, cStatuses, cancelItem, itemAfter, b, cRejected, d, e }) {
        rest[0] == "OrderCancelled,OrderCancelled,OrderCancelled"
        rest[1] == "OrderRejected,OrderRejected,OrderCancelled"
        n(cancelItem.quantityCancelled) == 2
        n(itemAfter.quantityCancelled) == 2
        b.statusId == "OrderCancelled"
        cRejected == 1
        cStatuses == ["OrderPlaced,OrderPlaced", "OrderRejected,OrderRejected"]
        d.statusId == "OrderRejected"
        e.statusId == "OrderRejected"
    },
})

feature("recurring orders", {
    when() {
        const r = newOrder()
        call("mantle.order.OrderServices.add#OrderProductQuantity", { orderId: r.orderId, orderPartSeqId: r.partSeqId, productId: "DEMO_1_1", quantity: 1, unitAmount: 10, requireInventory: false })
        call("mantle.order.OrderServices.set#OrderBillingShippingInfo", { orderId: r.orderId, orderPartSeqId: r.partSeqId, shippingPostalContactMechId: "JoeDistAddr", carrierPartyId: "_NA_", shipmentMethodEnumId: "ShMthGround" })
        call("mantle.order.OrderServices.place#Order", { orderId: r.orderId, requireInventory: false })
        call("mantle.order.OrderServices.approve#Order", { orderId: r.orderId })
        // run on the first of the month at 06:00; a base order never run has no last ordered date, so it is due
        call("mantle.order.OrderServices.update#OrderRecur", { orderId: r.orderId, recurCronExpression: "0 0 6 1 * ?", recurAutoInvoice: "Y" })
        const bad = errorOf("mantle.order.OrderServices.update#OrderRecur", { orderId: r.orderId, recurCronExpression: "not a cron" })
        // the cadence and the last order are the base's recurrence (OrderRecurrence, K5), not its header
        const recurrence = () => ec.entity.find("mantle.order.OrderRecurrence").condition("orderId", r.orderId).useCache(false).one()
        const recur = recurrence()
        const copy = call("mantle.order.OrderServices.create#RecurringOrder", { baseOrderId: r.orderId })
        call("mantle.order.OrderServices.create#RecurringOrders", {})
        const base = recurrence()
        const display = call("mantle.order.OrderInfoServices.get#OrderDisplayInfo", { orderId: r.orderId })
        return { bad, recur, copy, base, display }
    },
    then({ bad, recur, copy, base, display }) {
        display.recurCronDescription.length > 0
        display.orderRecurrence.recurAutoInvoice == "Y"
        bad.includes("Invalid Cron expression")
        recur.recurCronExpression == "0 0 6 1 * ?"
        copy.orderId != null
        base.lastOrderedDate != null
        header(copy.orderId).parentOrderId != null
        header(copy.orderId).recurOccurrenceDate != null
        ec.entity.find("mantle.order.OrderRecurrence").condition("orderId", copy.orderId).count() == 0
    },
})

feature("propose an order", {
    when() {
        const created = newOrder()
        call("mantle.order.OrderServices.add#OrderProductQuantity", { orderId: created.orderId, orderPartSeqId: created.partSeqId, productId: "DEMO_1_1", quantity: 1, unitAmount: 9, requireInventory: false })
        call("mantle.order.OrderServices.propose#Order", { orderId: created.orderId })
        return { status: header(created.orderId).statusId }
    },
    then({ status }) { status == "OrderProposed" },
})

// Big-Reviews1 3.6: a line rounds to its currency's digits, and the order's totals, its part and its invoice agree
function pricedOrder(currencyUomId, lines) {
    const created = call("mantle.order.OrderServices.create#Order", { vendorPartyId, customerPartyId, facilityId, currencyUomId })
    for (const [itemTypeEnumId, quantity, unitAmount] of lines)
        call("mantle.order.OrderServices.create#OrderItem", { orderId: created.orderId, orderPartSeqId: created.orderPartSeqId, itemTypeEnumId, itemDescription: itemTypeEnumId, quantity, unitAmount })
    const totals = call("mantle.order.OrderServices.get#OrderTotals", { orderId: created.orderId })
    const { invoiceId } = call("mantle.account.InvoiceServices.create#EntireOrderPartInvoice", { orderId: created.orderId, orderPartSeqId: created.orderPartSeqId })
    const invoice = ec.entity.find("mantle.account.invoice.Invoice").condition("invoiceId", invoiceId).one()
    return { header: header(created.orderId), part: part(created.orderId, created.orderPartSeqId), totals, invoice, lines: items(created.orderId) }
}

feature("a price of three decimals rounds each line to the cent; the totals, the part and the invoice agree", {
    when() {
        const out = pricedOrder("USD", [["ItemProduct", 3, "0.125"], ["ItemProduct", 3, "0.125"], ["ItemShipping", 1, "1.005"]])
        // the print adds the lines as the invoice total does
        return Object.assign(out, { print: call("mantle.account.InvoiceServices.get#InvoicePrintInfo", { invoiceId: out.invoice.invoiceId }) })
    },
    then({ header, part, totals, invoice, print }) {
        dec(part.partTotal).eq(dec("1.77"))
        dec(header.grandTotal).eq(dec("1.77"))
        dec(totals.grandTotal).eq(dec("1.77"))
        dec(totals.productTotal).eq(dec("0.76"))
        dec(totals.shippingTotal).eq(dec("1.01"))
        totals.taxTotal == null
        totals.currencyUomId == "USD"
        dec(invoice.invoiceTotal).eq(dec(header.grandTotal))
        dec(print.noAdjustmentTotal).eq(dec("1.77"))
        dec(print.invoiceTotal).eq(dec("1.77"))
        // the summary by item type too: two lines of 0.38, and 1.01
        print.itemTypeSummaryMapList.map(row => row.itemTypeEnumId + " " + n(row.total)).sort() == ["ItemProduct 0.76", "ItemShipping 1.01"]
    },
})

feature("a KWD order keeps three decimals in its lines, totals and invoice", {
    when() {
        const out = pricedOrder("KWD", [["ItemProduct", 3, "0.1255"], ["ItemProduct", 1, "1.2345"]])
        return Object.assign(out, { line: call("mantle.order.OrderServices.get#OrderItemTotal", { orderItem: out.lines[0] }) })
    },
    then({ header, part, totals, invoice, line }) {
        dec(line.itemTotal).eq(dec("0.377"))
        dec(part.partTotal).eq(dec("1.612"))
        dec(header.grandTotal).eq(dec("1.612"))
        dec(totals.grandTotal).eq(dec("1.612"))
        dec(invoice.invoiceTotal).eq(dec("1.612"))
    },
})

feature("a KWD order with a discount, shipped and invoiced: the order, its invoice and its payment agree to the fils", {
    when() {
        call("create#moqui.basic.UomConversion", { uomId: "KWD", toUomId: "USD", conversionFactor: 3.25, conversionOffset: 0, fromDate: effectiveTime - 86400000 })
        const { orderId, orderPartSeqId } = call("mantle.order.OrderServices.create#Order", { vendorPartyId, customerPartyId, facilityId, currencyUomId: "KWD" })
        const line = call("mantle.order.OrderServices.add#OrderProductQuantity", { orderId, orderPartSeqId, productId: "DEMO_1_1", quantity: 2, unitAmount: "5.000", requireInventory: false }).orderItemSeqId
        call("mantle.order.OrderServices.create#OrderItem", { orderId, orderPartSeqId, parentItemSeqId: line, itemTypeEnumId: "ItemDiscount", itemDescription: "Manual discount", quantity: 1, unitAmount: "-1.235" })
        call("mantle.order.OrderServices.set#OrderBillingShippingInfo", { orderId, orderPartSeqId, shippingPostalContactMechId: "JoeDistAddr", carrierPartyId: "_NA_", shipmentMethodEnumId: "ShMthGround" })
        const { paymentId } = call("mantle.order.OrderServices.add#OrderPartPayment", { orderId, orderPartSeqId, paymentInstrumentEnumId: "PiCompanyCheck" })
        call("mantle.order.OrderServices.place#Order", { orderId, requireInventory: false })
        call("mantle.order.OrderServices.approve#Order", { orderId })
        const promised = ec.entity.find("mantle.account.payment.Payment").condition("paymentId", paymentId).useCache(false).one()
        call("update#mantle.account.payment.Payment", { paymentId, statusId: "PmntDelivered", effectiveDate: ec.user.nowTimestamp, lastUpdatedStamp: promised.lastUpdatedStamp })
        call("mantle.shipment.ShipmentServices.ship#OrderPart", { orderId, orderPartSeqId })
        const billings = Array.from(ec.entity.find("mantle.order.OrderItemBilling").condition("orderId", orderId).list())
        const invoiceId = billings[0]?.invoiceId
        return {
            header: header(orderId),
            payment: ec.entity.find("mantle.account.payment.Payment").condition("paymentId", paymentId).one(),
            invoice: ec.entity.find("mantle.account.invoice.Invoice").condition("invoiceId", invoiceId).one(),
            child: billings.find(row => row.orderItemSeqId != line),
            invoiceCount: new Set(billings.map(row => row.invoiceId)).size,
        }
    },
    then({ header, payment, invoice, child, invoiceCount }) {
        dec(header.grandTotal).eq(dec("8.765"))
        dec(payment.amount).eq(dec("8.765"))
        invoiceCount == 1
        dec(child.amount).eq(dec("-1.235"))
        dec(invoice.invoiceTotal).eq(dec("8.765"))
        dec(invoice.unpaidTotal).eq(dec("0"))
    },
})

feature("invoices posted at two digits before lines rounded by currency keep their posted totals; the review lists them", {
    when() {
        // posted as an old posting was, with KWD at two digits for the moment: in the USD organization, so converted (AC-19);
        // 3 at 0.1255 and 1 at 1.2345 (0.38 + 1.23), and 1 at 1.2345 less a discount of 0.500 (1.23 - 0.50)
        const invoiceOf = (invoiceId) => ec.entity.find("mantle.account.invoice.Invoice").condition("invoiceId", invoiceId).useCache(false).one()
        const made = []
        call("update#moqui.basic.Uom", { uomId: "KWD", fractionDigits: 2 })
        try {
            for (const lines of [[["ItemProduct", 3, "0.1255"], ["ItemProduct", 1, "1.2345"]], [["ItemProduct", 1, "1.2345"], ["ItemDiscount", 1, "-0.500"]]]) {
                const { invoiceId } = call("create#mantle.account.invoice.Invoice", { invoiceTypeEnumId: "InvoiceSales", fromPartyId: vendorPartyId,
                        toPartyId: customerPartyId, statusId: "InvoiceInProcess", currencyUomId: "KWD", invoiceDate: effectiveTime })
                for (const [itemTypeEnumId, quantity, amount] of lines)
                    call("create#mantle.account.invoice.InvoiceItem", { invoiceId, itemTypeEnumId, quantity, amount })
                call("mantle.account.InvoiceServices.change#InvoiceState", { invoiceId, action: "finalize",
                        lastUpdatedStamp: invoiceOf(invoiceId).lastUpdatedStamp, operationKey: "ol-legacy-" + invoiceId })
                made.push(invoiceId)
            }
        } finally {
            call("update#moqui.basic.Uom", { uomId: "KWD", fractionDigits: null })
        }
        const rounding = ec.resource.script("component://mr-mantle/service/mantle/account/InvoiceRounding.js")
        const out = made.map(invoiceId => {
            call("mantle.account.InvoiceServices.update#InvoiceTotals", { invoiceId })
            const trans = ec.entity.find("mantle.ledger.transaction.AcctgTrans").condition({ invoiceId, acctgTransTypeEnumId: "AttSalesInvoice" }).one()
            return { invoiceId, invoice: invoiceOf(invoiceId), trans, posted: rounding.postedTotal(invoiceId),
                    threeDigits: rounding.sumOf(Array.from(ec.entity.find("mantle.account.invoice.InvoiceItem").condition("invoiceId", invoiceId).list()), 3) }
        })
        // an adjustment of such an invoice, 3 at 0.1255, is posted at its two digits too
        call("mantle.account.InvoiceServices.adjust#Invoice", { invoiceId: made[0], description: "Charge", quantity: 3, amount: "0.1255" })
        const charge = ec.entity.find("mantle.ledger.transaction.AcctgTrans").condition({ invoiceId: made[0], acctgTransTypeEnumId: "AttInvoiceAdjust" }).one()
        const charged = { total: invoiceOf(made[0]).invoiceTotal, amounts: Array.from(ec.entity.find("mantle.ledger.transaction.AcctgTransEntry")
                .condition("acctgTransId", charge.acctgTransId).list()).map(entry => entry.originalCurrencyAmount ?? entry.amount) }
        const review = call("mantle.ledger.CurrencyServices.find#PrecisionReviewRecords", { organizationPartyId: vendorPartyId })
        return { converted: out[0], discounted: out[1], charged, review }
    },
    then({ converted, discounted, charged, review }) {
        converted.trans.amountUomId == "USD"
        converted.trans.originalCurrencyUomId == "KWD"
        dec(converted.threeDigits).eq(dec("1.612"))
        dec(converted.posted).eq(dec("1.61"))
        dec(converted.invoice.invoiceTotal).eq(dec("1.61"))
        dec(discounted.threeDigits).eq(dec("0.735"))
        dec(discounted.posted).eq(dec("0.73"))
        dec(discounted.invoice.invoiceTotal).eq(dec("0.73"))
        dec(charged.total).eq(dec("1.99"))
        charged.amounts.length == 2 && charged.amounts.every(amount => dec(amount).eq(dec("0.38")))
        review.currencyUomIds.includes("KWD") && !review.currencyUomIds.includes("USD")
        review.invoiceRows.some(row => row.invoiceId == converted.invoiceId && row.lineDigits == 2 && row.differs == false)
        review.invoiceRows.some(row => row.invoiceId == discounted.invoiceId && row.lineDigits == 2 && row.differs == false)
    },
})

feature("the 50/50 split of an order's payment is halves in the order's currency, whatever decimals the amount is written with", {
    when() {
        const split = (currencyUomId, amount) => {
            const { orderId, orderPartSeqId } = call("mantle.order.OrderServices.create#Order", { vendorPartyId, customerPartyId, facilityId, currencyUomId })
            call("mantle.order.OrderServices.create#OrderPayments50Split", { orderId, orderPartSeqId, amount, fromPartyId: customerPartyId, toPartyId: vendorPartyId,
                    paymentInstrumentEnumId: "PiCompanyCheck" })
            return Array.from(ec.entity.find("mantle.account.payment.Payment").condition("orderId", orderId).orderBy("paymentId").list())
                .map(payment => payment.amountUomId + " " + Number(String(payment.amount)))
        }
        return { usd: split("USD", 101), cent: split("USD", "0.05"), jpy: split("JPY", "101.00"), kwd: split("KWD", "1.01") }
    },
    then({ usd, cent, jpy, kwd }) {
        usd == ["USD 50.5", "USD 50.5"]
        cent == ["USD 0.03", "USD 0.02"]
        jpy == ["JPY 51", "JPY 50"]
        kwd == ["KWD 0.505", "KWD 0.505"]
    },
})
