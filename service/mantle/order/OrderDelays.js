// When a part of a sales order is late, and what holds it back, for the order record's alerts (OrderRecords.js).
//
// - Late: the day of the part's ship-by date, or of a line's required-by date, is over and something due by then has not shipped. The
//   day is the reader's, as the order's dates are shown and entered in the user's time zone. On the day itself nothing is late, nor is
//   a part with neither date, a line that ships nothing (a service, a download), a draft, or a part that is completed, cancelled or
//   rejected.
// - What holds it back is what the record shows its reader: a hold, a missing approval, the address, a payment, a shipment not sent yet
//   and stock, first what the reader can do something about. Who may not see the payments is not told that nothing holds it back.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {ms, find} = lib
const {unique} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const L = value => ec.l10n.localize(value)

const shippingTypes = ["PtAsset", "PtDigitalAsset", "PtAssetUse", "PtPickAssembly"]
// Whether a line is one that ships, as create#OrderPartShipment takes it: a product's line, of a product of these types
const goodsItemTypes = () =>
    Array.from(find("moqui.basic.EnumGroupMember", {enumGroupEnumId: "EngItemsProduct"}).useCache(true).list()).map(
        row => row.enumId
    )
const shipsLine = (item, product) =>
    shippingTypes.includes(product?.productTypeEnumId) && goodsItemTypes().includes(item.itemTypeEnumId)
const finishedStatuses = ["OrderCompleted", "OrderCancelled", "OrderRejected"]
const sentStatuses = ["ShipShipped", "ShipDelivered"]
// the alerts of a payment that keeps an order from being paid or authorized (OrderRecords.js alertsOf)
const paymentKeys = ["paymentUnknown", "paymentHeld", "paymentDeclined", "paymentLapsed", "paymentChanged"]
const namedCap = 3

const dayOf = value => ec.l10n.format(new Date(value), "yyyy-MM-dd")
// The lines of a part that are late and when they were due, or null when none is: {dueMs, lines}.
function lateOf(facts, part, products) {
    if (!facts.order.placedDate || [facts.order.statusId, part.statusId].some(status => finishedStatuses.includes(status)))
        return null
    const today = dayOf(ms(ec.user.nowTimestamp))
    const over = date => !!date && dayOf(ms(date)) < today
    const partOver = over(part.shipBeforeDate)
    const lines = Array.from(facts.lines.values()).filter(
        ({item, quantity, shipped, inLineUnit}) =>
            item.orderPartSeqId === part.orderPartSeqId &&
            shipsLine(item, products.get(item.productId)) &&
            quantity - inLineUnit(shipped) > 0 &&
            (partOver || over(item.requiredByDate))
    )
    if (!lines.length) return null
    const due = lines
        .map(line => line.item.requiredByDate)
        .concat(part.shipBeforeDate)
        .filter(over)
        .map(ms)
    return {dueMs: Math.min(...due), lines}
}
// What keeps the late lines of a part from shipping, {key, text, action and what it is about}, as the record shows it.
function causesOf(record, part, lines) {
    const found = []
    const add = (key, text, extra) => found.push(Object.assign({key, text, action: null}, extra))
    const ofPart = row => !row.orderPartSeqId || row.orderPartSeqId === part.orderPartSeqId
    const alert = (key, text, row) => add(key, text, {action: row.action, paymentId: row.paymentId || null})
    const holds = record.holds.filter(ofPart)
    for (const hold of holds)
        add("hold", L("on hold") + (hold.holdTypeEnumId ? " (" + hold.typeText + ")" : ""), {
            action: hold.can.release.allowed ? "release" : null,
            orderHoldReasonId: hold.orderHoldReasonId
        })
    if (!holds.length && [record.order.statusId, part.statusId].includes("OrderHold")) add("hold", L("on hold"))
    if (part.statusId === "OrderPlaced")
        add("approval", L("waiting for approval"), {action: record.can.approve.allowed ? "approve" : null})
    const address = record.alerts.find(row => row.key === "address" && row.orderPartSeqIds.includes(part.orderPartSeqId))
    if (address) alert("address", part.shipTo ? L("the address is not confirmed") : L("no ship-to address"), address)
    const payment = record.alerts.find(row => paymentKeys.includes(row.key) || (row.key === "paymentDifference" && row.under))
    if (payment) alert("payment", L("the payment is not authorized"), payment)
    const unsent = record.shipments.filter(
        row =>
            !sentStatuses.includes(row.statusId) &&
            lines.some(line => line.sources.some(from => from.shipmentId === row.shipmentId))
    )
    for (const shipment of unsent.slice(0, namedCap))
        add("shipment", L("on shipment") + " " + shipment.shipmentId + ", " + shipment.statusText, {
            shipmentId: shipment.shipmentId
        })
    const stock = lines.flatMap(line => stockShort(record, line))
    if (stock.length)
        add(
            "stock",
            L("stock is short") +
                ": " +
                stock
                    .slice(0, namedCap)
                    .concat(stock.length > namedCap ? L("and more") : [])
                    .join(", ")
        )
    if (!found.length && record.paymentsShown)
        add("none", L("nothing holds it back"), {action: part.can.createShipment.allowed ? "createShipment" : null})
    return found.filter(row => row.action).concat(found.filter(row => !row.action))
}
// The stock a line waits for, as the record shows its reservations: how much of the product is not there and when it is promised.
function stockShort(record, line) {
    const shown = record.parts.flatMap(part => part.lines).find(row => row.orderItemSeqId === line.item.orderItemSeqId)
    return (shown?.reservations || [])
        .filter(row => row.notAvailableText)
        .map(row =>
            [row.notAvailableText, shown.productName, row.promisedText ? "(" + L("promised") + " " + row.promisedText + ")" : ""]
                .filter(Boolean)
                .join(" ")
        )
}
// The parts an alert is about, before what it says: "" for an order of one part.
function partsSaid(record, orderPartSeqIds) {
    if (record.parts.length === 1) return ""
    return L(orderPartSeqIds.length === 1 ? "Part" : "Parts") + " " + orderPartSeqIds.join(", ") + ": "
}
// The alert of each part that is late, {key, level, text, action, causes, orderPartSeqId, dueText and what the action is about}: the
// day it was due and what holds it back. record is the order's, with its other alerts.
function alertsOf(facts, record, products) {
    return facts.parts.flatMap(partOf => {
        const late = lateOf(facts, partOf, products)
        if (!late) return []
        const part = record.parts.find(row => row.orderPartSeqId === partOf.orderPartSeqId)
        const causes = causesOf(record, part, late.lines)
        const dueText = ec.l10n.format(new Date(late.dueMs), "d MMM yyyy")
        const said = [L("Late, due") + " " + dueText, unique(causes.map(row => row.text)).join("; ")].filter(Boolean).join(": ")
        const {key, text, ...first} = causes[0] || {}
        return [
            Object.assign({action: null}, first, {
                key: "late",
                level: "warning",
                text: partsSaid(record, [part.orderPartSeqId]) + said,
                causes,
                orderPartSeqId: part.orderPartSeqId,
                dueText
            })
        ]
    })
}

;({alertsOf, lateOf, partsSaid, shipsLine, shippingTypes, goodsItemTypes, finishedStatuses})
