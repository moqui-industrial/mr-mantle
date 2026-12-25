// Two services that take the records of one order at the same moment (service/mantle/order/OrderLocks.js, their one order): the
// second waits for the first and then does its own, or is refused in plain words; neither fails on the other's lock, nothing is
// billed, shipped or credited twice. InvoiceConcurrency has two that bill one line, OrderChangeLocks an order that is changed. Run: ./moq test mr-mantle --spec OrderLocks
const lib = ec.resource.script("component://mr-mantle/test/order/ReturnFixtures.js")
const {R, S, O, I, ITEM, INVOICE, num, sum, queued} = lib
const fx = lib.fixtures("OLCK")
const {svc, one, rows} = fx
const PARTY = "mantle.party.Party", SHIPMENT = "mantle.shipment.Shipment", PART = "mantle.order.OrderPart", HEADER = "mantle.order.OrderHeader"

spec({
    setupSpec() { fx.setup() },
    setup() { fx.signIn() },
    cleanup() { fx.signIn() }
})

// The first call [service, parameters] keeps its transaction open while the second starts.
const during = calls => parallel(2, (threadNum, args) => {
    login("john.doe")
    try {
        ec.transaction.runRequireNew(30, "Not done", () => {
            ec.artifactExecution.disableAuthz()
            sleep(threadNum * 150)
            call(...args.calls[threadNum])
            if (!threadNum) sleep(500)
            return 1
        })
    } catch (e) { ec.message.clearErrors(); return String(e.message) }
    return ""
}, {calls}, {timeout: 30, transaction: false})
const books = () => [PARTY, {partyId: fx.state.org}]
const sold = () => fx.order([[0, 2, 5]], [["ItemShipping", 1, 4]])
const whole = o => [I + "create#EntireOrderPartInvoice", fx.partOf(o)]
const invoiced = o => [I + "create#InvoiceFromSource", fx.partOf(o)]
const pack = shipmentId => [S + "pack#Shipment", {shipmentId}]
const billed = o => sum(fx.totals(o), total => total).toNumber()

feature("a person invoices an order while its shipment is packed, or while it is shipped: billed once", {
    when() {
        const [packed, shipped] = [sold(), sold()]
        return {
            errors: [queued(books(), [whole(packed), pack(fx.picked(packed, {"01": 2}))]),
                queued(books(), [invoiced(shipped), [S + "ship#OrderPart", fx.partOf(shipped)]])],
            billed: [billed(packed), billed(shipped)]
        }
    },
    then({errors, billed}) {
        errors == [["", ""], ["", ""]]
        billed == [14, 14]
    }
})
feature("a purchase is billed by its order while it is received", {
    when() {
        const o = fx.order([[0, 2, 5]], [], {buy: true})
        const {shipmentId} = svc(S + "create#OrderPartShipment", {...fx.partOf(o), destinationFacilityId: fx.facility})
        const receive = [S + "receive#ShipmentProduct", {shipmentId, productId: fx.product(1), quantityAccepted: 2, quantityRejected: 0, facilityId: fx.facility}]
        return {errors: queued(books(), [whole(o), receive]), billed: billed(o), received: rows(lib.RECEIPT, {shipmentId}).length}
    },
    then({errors, billed, received}) {
        errors == ["", ""]
        billed == 10
        received == 1
    }
})
feature("a part shipped by two at the same moment ships once, and the second is told", {
    when() {
        const o = sold(), ship = [S + "ship#OrderPart", fx.partOf(o)]
        return {errors: queued([PART, {orderId: o.orderId}], [ship, ship]), billed: billed(o),
            issued: num(sum(rows("mantle.product.issuance.AssetIssuance", {orderId: o.orderId}), row => row.quantity))}
    },
    then({errors, billed, issued}) {
        errors[0] == ""
        errors[1].includes("NOTHING_TO_SHIP")
        issued == 2
        billed == 14
    }
})
feature("an order is cancelled while it is invoiced: the invoice is refused", {
    when() {
        const o = sold()
        return {errors: queued([HEADER, {orderId: o.orderId}], [[O + "cancel#Order", {orderId: o.orderId}], invoiced(o)]), billed: billed(o)}
    },
    then({errors, billed}) {
        errors[0] == ""
        errors[1].includes("ORDER_STATE_INVALID")
        billed == 0
    }
})
// An approved order of a recurring base that invoices its orders, after the rule of its own approval, which leaves an order of no base
function occurrence() {
    const base = sold(), o = sold()
    ec.factory.waitWorkerPoolEmpty(100)
    svc("create#mantle.order.OrderRecurrence", {orderId: base.orderId, recurAutoInvoice: "Y", recurCronExpression: "0 0 0 1 * ?"})
    svc("update#" + HEADER, {orderId: o.orderId, parentOrderId: base.orderId, recurOccurrenceDate: ec.user.nowTimestamp})
    return o
}
feature("an order's approval invoices it while its shipment is packed", {
    when() {
        const o = occurrence()
        const shipmentId = fx.picked(o, {"01": 2})
        const recurring = ["mantle.order.SalesRecurrenceServices.invoice#RecurringOrder", {orderId: o.orderId}]
        return {errors: queued([SHIPMENT, {shipmentId}], [pack(shipmentId), recurring]), billed: billed(o)}
    },
    then({errors, billed}) {
        errors == ["", ""]
        billed == 14
    }
})
// The invoice has the order's part and waits for its lines, which another has, while the shipment is made and packed
feature("a shipment made and packed while the order's approval invoices it waits for the invoice", {
    when() {
        const o = occurrence()
        const errors = parallel(3, (threadNum, {o}) => {
            const {fixtures, S} = ec.resource.script("component://mr-mantle/test/order/ReturnFixtures.js")
            const fx = fixtures("OLCK")
            fx.signIn()
            sleep(threadNum * 200)
            try {
                if (threadNum === 0) ec.transaction.runRequireNew(30, "Not done", () => {
                    ec.entity.find("mantle.order.OrderItem").condition("orderId", o.orderId).forNoKeyUpdate(true).list()
                    sleep(1200)
                })
                if (threadNum === 1) fx.svc("mantle.order.SalesRecurrenceServices.invoice#RecurringOrder", {orderId: o.orderId})
                if (threadNum === 2) fx.svc(S + "pack#Shipment", {shipmentId: fx.picked(o, {"01": 2})})
            } catch (e) { ec.message.clearErrors(); return String(e.message) }
            return ""
        }, {o: {...fx.partOf(o), returns: []}}, {timeout: 40, transaction: false})
        return {errors, billed: billed(o)}
    },
    then({errors, billed}) {
        errors == ["", "", ""]
        billed == 14
    }
})
feature("a return is settled while its invoice, or an earlier credit of the line, is cancelled: the invoice of a settled one is not", {
    when() {
        const returned = () => {
            const o = fx.order([[0, 4, 10]])
            fx.ship(o, {"01": 4})
            const returnId = fx.drafted(o, {"01": 2})
            svc(R + "approve#Return", {returnId})
            fx.arrive(returnId, {"01": 2})
            const settle = () => fx.as("ar", () => [R + "settle#Return", fx.request(returnId), fx.state.users.ar])
            return {o, settle}
        }
        const [first, second] = [returned(), returned()]
        const earlier = fx.back(second.o, {"01": 1})
        const memoId = fx.credits(second.o).find(row => row.statusId !== "InvoiceCancelled").invoiceId
        const cancel = invoiceId => [I + "cancel#Invoice", {invoiceId}]
        return {
            earlier,
            errors: [queued(books(), [first.settle(), cancel(fx.invoiceIds(first.o)[0])]), queued(books(), [second.settle(), cancel(memoId)])],
            credited: [first.o, second.o].map(o => num(sum(fx.credits(o), row => row.invoiceTotal)))
        }
    },
    then({earlier, errors, credited}) {
        earlier == 10
        errors[0][0] == "" && errors[0][1].includes("INVOICE_CREDITED")
        errors[1] == ["", ""]
        credited == [20, 20]
    }
})
feature("two returns of a line raised at the same moment stay within what was billed", {
    when() {
        const o = fx.order([[0, 4, 10]])
        fx.ship(o, {"01": 4})
        const raise = [1, 1].map(quantity => fx.drafted(o, {"01": quantity})).map(returnId =>
            [R + "update#ReturnItem", {returnId, returnItemSeqId: fx.itemOf(returnId, "01"), returnQuantity: 3}])
        return {errors: during(raise),
            returned: num(sum(rows(ITEM, {orderId: o.orderId}), row => row.returnQuantity))}
    },
    then({errors, returned}) {
        errors[0] == ""
        errors[1].includes("more than is returnable")
        returned == 4
    }
})
feature("what is left of a purchase is closed while a part of it is received: both are done", {
    when() {
        const o = fx.order([[0, 4, 5]], [], {buy: true})
        const {shipmentId} = svc(S + "create#OrderPartShipment", {...fx.partOf(o), destinationFacilityId: fx.facility})
        const receive = [S + "receive#ShipmentProduct", {shipmentId, productId: fx.product(1), quantityAccepted: 1, quantityRejected: 0, facilityId: fx.facility}]
        const close = [O + "close#PurchaseRemainders", {orderId: o.orderId, reason: "Spec"}]
        return {errors: queued([SHIPMENT, {shipmentId}], [receive, close]), received: rows(lib.RECEIPT, {shipmentId}).length,
            left: num(one("mantle.order.OrderItem", {orderId: o.orderId, orderItemSeqId: "01"}).quantity)}
    },
    then({errors, received, left}) {
        errors == ["", ""]
        received == 1
        left == 1
    }
})
feature("a bill is matched to an order's line while a person bills the order", {
    when() {
        const o = fx.order([[0, 2, 5]], [], {buy: true})
        const shipmentId = fx.received(o, {"01": 2})
        const invoiceId = fx.as("ap", () => svc(I + "import#Bill", {organizationPartyId: fx.state.org, supplierPartyId: fx.supplier, referenceNumber: "OLCK-1"}).invoiceId)
        const {invoiceItemSeqId} = svc(I + "create#InvoiceItem", {invoiceId, itemTypeEnumId: "ItemInventory", productId: fx.product(1), quantity: 2, amount: 5})
        const match = ["mantle.account.InvoiceMatchServices.apply#InvoiceMatch", {invoiceId, allocationList: [{invoiceItemSeqId, orderId: o.orderId,
            orderItemSeqId: "01", assetReceiptId: rows(lib.RECEIPT, {shipmentId})[0].assetReceiptId, quantity: "2"}]}, fx.state.users.ap]
        return {errors: queued(books(), [match, [I + "create#PurchaseShipmentInvoices", {shipmentId}]]),
            billed: num(sum(fx.links(o), row => row.quantity))}
    },
    then({errors, billed}) {
        errors == ["", ""]
        billed == 2
    }
})
