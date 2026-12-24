// The invoice a shipment makes of an order part it sells, and the charges it bills beside the goods on it
// (create#SalesShipmentInvoices). The part's own charges, discounts and taxes go on the part's first invoice, and those under a line
// go with the line; one that was added after they were billed goes on the invoice of the next shipment, also where that ships
// nothing else that is left to bill.
// hemp: mr-mantle:process/InvoiceShipment
const {call, one, rows} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {dec} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const lineUnits = ec.resource.script("component://mr-mantle/service/mantle/order/LineUnits.js")
const LINE = "mantle.order.OrderItem"

// The invoice for what a shipment bills of a part: {invoiceId, orderPart, toPartyId}
function open(orderPart, shipmentId, invoiceDate) {
    const {orderId, orderPartSeqId} = orderPart
    const header = one("mantle.order.OrderHeader", {orderId})
    const [billTo] = rows("mantle.order.OrderPartParty", {orderId, orderPartSeqId, roleTypeId: "CustomerBillTo"})
    const toPartyId = billTo ? billTo.partyId : orderPart.customerPartyId
    const {invoiceId} = call("mantle.account.InvoiceServices.create#Invoice", {
        invoiceTypeEnumId: "InvoiceSales",
        fromPartyId: orderPart.vendorPartyId,
        toPartyId,
        invoiceDate,
        currencyUomId: header.currencyUomId,
        description: "For Order " + orderId + " part " + orderPartSeqId + " and Shipment " + shipmentId,
        otherPartyOrderId: orderPart.otherPartyOrderId,
        settlementTermId: orderPart.settlementTermId,
        productStoreId: header.productStoreId,
        systemMessageRemoteId: header.systemMessageRemoteId
    })
    return {invoiceId, orderPart, toPartyId}
}
// The parts on a shipment with charges that no invoice has and no goods left to bill them with: {key, orderPart, items}, items
// the ones under lines billed in full, as the part's own go on any invoice of it. A part with no invoice here (invoiceIds, by
// orderId:orderPartSeqId) is among them only where its charges come to more than nothing; one with an invoice only where a
// late discount leaves that at nothing or more. The rest waits for the next invoice.
function late(shipmentId, invoiceIds) {
    const productTypes = rows("moqui.basic.EnumGroupMember", {enumGroupEnumId: "EngItemsProduct"}).map(row => row.enumId)
    const sources = rows("mantle.shipment.ShipmentItemSource", {shipmentId}).filter(row => row.orderId && row.orderItemSeqId)
    const found = []
    for (const orderId of [...new Set(sources.map(row => row.orderId))].sort()) {
        const {currencyUomId} = one("mantle.order.OrderHeader", {orderId})
        const lines = rows(LINE, {orderId}),
            links = rows("mantle.order.OrderItemBilling", {orderId}).filter(row => !dec(row.quantity).isZero())
        const linksOf = item => links.filter(row => row.orderItemSeqId === item.orderItemSeqId)
        const money = (quantity, amount) => ec.l10n.roundCurrency(dec(quantity ?? 1).multiply(dec(amount)), currencyUomId || null)
        const sum = (items, value) => items.reduce((total, item) => total.add(value(item)), toDecimal(0))
        const isCharge = item => item.itemTypeEnumId && !productTypes.includes(item.itemTypeEnumId)
        const worth = item => money(lineUnits.of(item).quantity, item.unitAmount)
        const open = lines.filter(item => isCharge(item) && !worth(item).isZero() && !linksOf(item).length)
        if (!open.length) continue
        const shipped = new Set(sources.filter(row => row.orderId === orderId).map(row => row.orderItemSeqId))
        const parts = new Set(lines.filter(line => shipped.has(line.orderItemSeqId)).map(line => line.orderPartSeqId))
        for (const orderPartSeqId of [...parts].sort()) {
            const ofPart = open.filter(item => item.orderPartSeqId === orderPartSeqId)
            const lineOf = item => lines.find(line => line.orderItemSeqId === item.parentItemSeqId)
            const own = ofPart.filter(item => !item.parentItemSeqId || (isCharge(lineOf(item)) && !lineOf(item).parentItemSeqId))
            const billedInFull = line => linksOf(line).length > 0 && !lineUnits.leftOf(line, linksOf(line), currencyUomId)
            const items = ofPart.filter(item => !own.includes(item) && billedInFull(lineOf(item)))
            const key = orderId + ":" + orderPartSeqId,
                invoiceId = invoiceIds[key]
            const here = invoiceId ? rows("mantle.account.invoice.InvoiceItem", {invoiceId}) : []
            const total = sum(here, row => money(row.quantity, row.amount)).add(sum([...own, ...items], worth))
            if (invoiceId ? items.length && total.compare(0) >= 0 : total.compare(0) > 0)
                found.push({key, orderPart: one("mantle.order.OrderPart", {orderId, orderPartSeqId}), items})
        }
    }
    return found
}
;({open, late})
