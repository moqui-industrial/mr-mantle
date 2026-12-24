// A change of an order at the same moment as its invoice or its receipt: the change locks the order as they do
// (service/mantle/order/OrderLocks.js), so the second waits for the first. OrderLocks has the others.
// Run: ./moq test mr-mantle --spec OrderChangeLocks
const lib = ec.resource.script("component://mr-mantle/test/order/ReturnFixtures.js")
const {S, O, I, sum, queued} = lib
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
const billed = o => sum(fx.totals(o), total => total).toNumber()

feature("a line is changed, or priced again, while its order is invoiced: the invoice has the change", {
    when() {
        const line = (o, more) => ({orderId: o.orderId, orderItemSeqId: "01", ...more})
        const changed = o => [O + "update#OrderItem", line(o, {quantity: 3, unitAmount: 5, expectedOrderRevision: one(HEADER, {orderId: o.orderId}).orderRevision ?? 1}), null]
        const plain = o => [O + "update#OrderItem", line(o, {quantity: 3, unitAmount: 5}), null]
        const run = call => {
            const o = sold()
            return [queued([HEADER, {orderId: o.orderId}], [call(o), whole(o)]), billed(o)]
        }
        return {changed: run(changed), plain: run(plain)}
    },
    then({changed, plain}) {
        changed == [["", ""], 19]
        plain == [["", ""], 19]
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
