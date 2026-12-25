// A change of an order at the same moment as its invoice, its receipt or another change: the change locks the order as they do
// (service/mantle/order/OrderLocks.js), so the second waits for the first. OrderLocks has the others.
// Run: ./moq test mr-mantle --spec OrderChangeLocks
const lib = ec.resource.script("component://mr-mantle/test/order/ReturnFixtures.js")
const {S, O, I, ORDER_ITEM, sum, queued} = lib
const fx = lib.fixtures("OCLK")
const {svc, one, rows} = fx
const HEADER = "mantle.order.OrderHeader"

spec({
    setupSpec() { fx.setup() },
    setup() { fx.signIn() },
    cleanup() { fx.signIn() }
})

const sold = () => fx.order([[0, 2, 5]], [["ItemShipping", 1, 4]])
const whole = o => [I + "create#EntireOrderPartInvoice", fx.partOf(o)]
const changed = (o, more) => [O + "update#OrderItem", {orderId: o.orderId, orderItemSeqId: "01", quantity: 3, unitAmount: 5, ...more}, null]
const billed = o => sum(fx.totals(o), total => total).toNumber()

feature("a line is changed while its order is invoiced: the invoice has the change", {
    when() {
        const run = more => {
            const o = sold()
            return [queued([HEADER, {orderId: o.orderId}], [changed(o, more(o)), whole(o)]), billed(o)]
        }
        return {
            revised: run(o => ({expectedOrderRevision: one(HEADER, {orderId: o.orderId}).orderRevision ?? 1})),
            plain: run(() => ({}))
        }
    },
    then({revised, plain}) {
        revised == [["", ""], 19]
        plain == [["", ""], 19]
    }
})
feature("a line is added or taken off while another line of the order is changed: both are done and in its total", {
    when() {
        const run = call => {
            const o = sold()
            return [queued([HEADER, {orderId: o.orderId}], [call(o), changed(o)]), lib.num(one(HEADER, {orderId: o.orderId}).grandTotal)]
        }
        return {
            added: run(o => ["create#" + ORDER_ITEM, {...fx.partOf(o), itemTypeEnumId: "ItemMiscCharge", quantity: 1, unitAmount: 6}, null]),
            removed: run(o => [O + "delete#OrderItem", {orderId: o.orderId, orderItemSeqId: "02"}, null])
        }
    },
    then({added, removed}) {
        added == [["", ""], 25]
        removed == [["", ""], 15]
    }
})
feature("a purchase is cancelled while it is received: the first is done and the second refused in plain words", {
    when() {
        const run = receivedFirst => {
            const o = fx.order([[0, 2, 5]], [], {buy: true}), {orderId} = o
            const {shipmentId} = svc(S + "create#OrderPartShipment", {...fx.partOf(o), destinationFacilityId: fx.facility})
            const calls = [["mantle.order.PurchaseServices.cancel#PurchaseOrder", {orderId, reason: "Spec"}],
                [S + "receive#ShipmentProduct", {shipmentId, productId: fx.product(1), quantityAccepted: 2, quantityRejected: 0, facilityId: fx.facility}]]
            const errors = queued([HEADER, {orderId}], receivedFirst ? calls.reverse() : calls)
            return {errors, statusId: one(HEADER, {orderId}).statusId, received: rows(lib.RECEIPT, {shipmentId}).length}
        }
        return {cancelled: run(false), kept: run(true)}
    },
    then({cancelled, kept}) {
        cancelled.errors[0] == ""
        cancelled.errors[1].includes("SHIPMENT_CANCELLED")
        [cancelled.statusId, cancelled.received] == ["OrderCancelled", 0]
        kept.errors[0] == ""
        kept.errors[1].includes("ORDER_NOT_OPEN")
        [kept.statusId, kept.received] == ["OrderCompleted", 1]
    }
})
