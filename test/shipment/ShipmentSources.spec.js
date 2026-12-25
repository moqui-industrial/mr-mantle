// A consolidation has one physical package. It keeps separate order sources, billing contacts and invoice lines.
const seller = "ORG_ZIZI_RETAIL", other = "ORG_ZIZI_SERVICES", facilityId = "ZIRET_WH", productId = "DEMO_3_1"
const service = "mantle.shipment.ShipmentServices.", order = "mantle.order.OrderServices."
const rows = (entity, key) => Array.from(ec.entity.find(entity).condition(key).disableAuthz().list())
const lines = shipmentId => rows("mantle.shipment.ShipmentItemSource", {shipmentId})
const packages = shipmentId => rows("mantle.shipment.ShipmentPackageRouteSeg", {shipmentId})
// shipTo: a ship-to party of the part (CustomerShipTo) whose address it ships to (a ship-to is an address of the part's
// customer or ship-to party, set#OrderBillingShippingInfo)
function approved(vendorPartyId, customerPartyId = "JoeDist", address = "JoeDistAddr", quantity = 1, shipTo = null) {
    const {orderId, orderPartSeqId} = call(order + "create#Order", {vendorPartyId, customerPartyId, facilityId})
    const key = {orderId, orderPartSeqId}
    if (shipTo) call("create#mantle.order.OrderPartParty", {...key, partyId: shipTo, roleTypeId: "CustomerShipTo"})
    call(order + "add#OrderProductQuantity", {...key, productId, quantity, unitAmount: 5})
    call(order + "set#OrderBillingShippingInfo", {...key, shippingPostalContactMechId: address,
        carrierPartyId: "_NA_", shipmentMethodEnumId: "ShMthGround"})
    call(order + "place#Order", {orderId})
    call(order + "approve#Order", {orderId})
    return key
}
let shipmentId
spec({
    stepwise: true,
    setupSpec() { login("john.doe") },
    setup() { ec.artifactExecution.disableAuthz() },
    cleanup() { ec.artifactExecution.enableAuthz() }
})
feature("adding the second seller twice keeps one package, both sources and their own billing addresses", {
    when() {
        const a = approved(seller)
        const b = approved(other)
        call("create#mantle.order.OrderPartParty", {...b, partyId: "ORG_ACME", roleTypeId: "CustomerBillTo"})
        for (const [key, contactMechId] of [[a, "JoeDistAddr"], [b, "ORG_ACME_BA"]])
            call("create#mantle.order.OrderPartContactMech", {...key, contactMechId, contactMechPurposeId: "PostalBilling"})
        shipmentId = call(service + "create#OrderPartShipment", {...a, createPackage: true}).shipmentId
        const initial = packages(shipmentId)[0].organizationPartyId
        call(service + "add#OrderPartToShipment", {...b, shipmentId})
        call(service + "add#OrderPartToShipment", {...b, shipmentId})
        const sources = lines(shipmentId)
        const display = call("mantle.shipment.ShipmentInfoServices.get#ShipmentPickPackInfo", {shipmentId})
        return {sources, initial, labels: packages(shipmentId), display}
    },
    then({sources, initial, labels, display}) {
        initial == seller
        labels.length == 1 && labels[0].organizationPartyId == null
        sources.length == 2
        sources.every(line => line.orderPartSeqId && line.orderItemSeqId && toDecimal(line.quantity).eq(1))
        sources.every(line => line.dispatchOrganizationPartyId == seller && line.stockOwnerPartyId)
        sources.some(line => line.vendorPartyId == seller)
        sources.some(line => line.vendorPartyId == other)
        display.toBillingContactInfo == null
        Object.keys(display.billingContactBySource).length == 2
        sources.every(line => display.billingContactBySource[line.shipmentItemSourceId].postalContactMechId ==
            (line.vendorPartyId == seller ? "JoeDistAddr" : "ORG_ACME_BA"))
    }
})
feature("parts for a different consignee or route cannot join this shipment", {
    when() {
        function rejected(key) {
            try { call(service + "add#OrderPartToShipment", {...key, shipmentId}) }
            catch (e) { ec.message.clearErrors(); return String(e.message) }
            return ""
        }
        return {customer: rejected(approved(other, "CustJqp", "CustJqpAddr")),
            address: rejected(approved(other, "JoeDist", "CustJqpAddr", 1, "CustJqp"))}
    },
    then({customer, address}) {
        customer.includes("CONSIGNEE_MISMATCH")
        address.includes("ROUTE_MISMATCH")
        lines(shipmentId).length == 2
    }
})
feature("the shipment invoices each seller and its own bill-to once", {
    when() {
        const invoice = () => call("mantle.account.InvoiceServices.create#SalesShipmentInvoices", {
            shipmentId, handleIssuances: false, applyPayments: false
        })
        const created = invoice().invoiceIdByOrderPartIdMap
        invoice()
        const sources = lines(shipmentId)
        const invoices = Object.values(created).map(invoiceId => rows("mantle.account.invoice.Invoice", {invoiceId})[0])
        return {sources, invoices, billings: rows("mantle.order.OrderItemBilling", {shipmentId})}
    },
    then({sources, invoices, billings}) {
        invoices.length == 2
        billings.length == 2
        sources.every(source => invoices.some(record =>
            record.invoiceId == source.invoiceId && record.fromPartyId == source.vendorPartyId &&
            record.toPartyId == (source.vendorPartyId == seller ? "JoeDist" : "ORG_ACME")))
    }
})
feature("two issuances of one order line split the sources once and retain their own invoice keys", {
    when() {
        const assets = [1, 2].map(() => call("mantle.product.AssetServices.receive#Asset", {
            productId, quantity: 1, facilityId, ownerPartyId: seller, assetTypeEnumId: "AstTpInventory",
            receivedDate: ec.user.nowTimestamp
        }).assetId)
        const key = approved(seller, "JoeDist", "JoeDistAddr", 2)
        const made = call(service + "create#OrderPartShipment", {...key, createPackage: true})
        const {shipmentId, shipmentPackageSeqId} = made
        const shipmentItemSourceId = lines(shipmentId)[0].shipmentItemSourceId
        for (const assetId of assets)
            call(service + "pack#ShipmentItemSource", {shipmentItemSourceId, shipmentPackageSeqId, quantity: 1, assetId})
        for (let i = 0; i < 2; i++)
            call("mantle.account.InvoiceServices.create#SalesShipmentInvoices", {shipmentId, applyPayments: false})
        return {sources: lines(shipmentId), issued: rows("mantle.product.issuance.AssetIssuance", {shipmentId})}
    },
    then({sources, issued}) {
        issued.length == 2 && sources.length == 2
        sources.every(source => issued.some(item => item.shipmentItemSourceId == source.shipmentItemSourceId &&
            item.invoiceId && item.invoiceId == source.invoiceId && item.invoiceItemSeqId == source.invoiceItemSeqId &&
            item.organizationPartyId == source.stockOwnerPartyId && toDecimal(item.quantity).eq(source.quantity)))
    }
})
// An order of a product stocked by the piece and sold in another unit, with its stock received.
function soldIn(quantityUomId, quantity, unitAmount, pieces, {productId = "SHS_PIECE", selectedAmount = null, approve = true} = {}) {
    call("mantle.product.AssetServices.receive#Asset", {productId, quantity: pieces, facilityId,
        ownerPartyId: seller, assetTypeEnumId: "AstTpInventory", receivedDate: ec.user.nowTimestamp})
    const {orderId, orderPartSeqId} = call(order + "create#Order", {vendorPartyId: seller, customerPartyId: "JoeDist", facilityId})
    const key = {orderId, orderPartSeqId}
    call(order + "create#OrderItem", {...key, productId, quantity, quantityUomId, unitAmount, selectedAmount})
    call(order + "set#OrderBillingShippingInfo", {...key, shippingPostalContactMechId: "JoeDistAddr",
        carrierPartyId: "_NA_", shipmentMethodEnumId: "ShMthGround"})
    call(order + "place#Order", {orderId})
    if (approve) call(order + "approve#Order", {orderId})
    return key
}
const invoices = "mantle.account.InvoiceServices."
const bill = shipmentId => call(invoices + "create#SalesShipmentInvoices", {shipmentId, applyPayments: false})
// `quantity` pieces of the order's first line packed in a shipment of its own
function ship(key, quantity) {
    const {shipmentId, shipmentPackageSeqId} = call(service + "create#OrderPartShipment", {...key, createPackage: true})
    call(service + "pack#ShipmentItemSource", {
        shipmentItemSourceId: lines(shipmentId)[0].shipmentItemSourceId, shipmentPackageSeqId, quantity})
    if (toDecimal(lines(shipmentId)[0].quantity).compare(quantity) > 0)
        call("update#mantle.shipment.ShipmentItemSource", {shipmentItemSourceId: lines(shipmentId)[0].shipmentItemSourceId, quantity, quantityNotHandled: 0})
    return shipmentId
}
// the first line of the approved order changed by the system, as an applied change of it does
function changeFirst({orderId}, quantity, itemTypeEnumId = null) {
    logout()
    ec.artifactExecution.disableAuthz()
    call(order + "update#OrderItem", {orderId, orderItemSeqId: "01", quantity, unitAmount: 5, ...(itemTypeEnumId && {itemTypeEnumId})})
    login("john.doe")
    ec.artifactExecution.disableAuthz()
}
const billed = orderId => rows("mantle.order.OrderItemBilling", {orderId})
const totals = orderId => [...new Set(billed(orderId).map(row => row.invoiceId))]
    .map(invoiceId => rows("mantle.account.invoice.Invoice", {invoiceId})[0])
    .filter(invoice => invoice.statusId != "InvoiceCancelled").map(invoice => String(invoice.invoiceTotal))
const total = orderId => totals(orderId).reduce((all, value) => all.add(value), toDecimal(0)).toNumber()
// what the standing invoices bill of each line of the order
const byLine = (orderId, count = 3) => ["01", "02", "03", "04"].slice(0, count).map(seq => billed(orderId)
    .filter(row => row.orderItemSeqId == seq && !toDecimal(row.quantity).isZero())
    .map(({invoiceId, invoiceItemSeqId}) => rows("mantle.account.invoice.InvoiceItem", {invoiceId, invoiceItemSeqId})[0])
    .reduce((all, item) => all.add(toDecimal(item.quantity).multiply(item.amount).setScale(2, "HALF_UP")), toDecimal(0)).toNumber())
feature("two boxes of four shipped and returned by the piece are billed and credited as two boxes at the price of a box", {
    when() {
        call("create#mantle.product.Product", {productId: "SHS_PIECE", productName: "Piece", productTypeEnumId: "PtAsset",
            assetTypeEnumId: "AstTpInventory", amountUomId: "OTH_ea"})
        call("create#moqui.basic.Uom", {uomId: "SHS_bx4", description: "Box of 4", abbreviation: "bx4", uomTypeEnumId: "UT_OTHER_MEASURE"})
        call("create#moqui.basic.UomConversion", {uomId: "SHS_bx4", toUomId: "OTH_ea", conversionFactor: 4})
        // a month for a piece
        call("create#mantle.product.subscription.SubscriptionResource", {subscriptionResourceId: "SHS_RES", description: "Service"})
        call("create#mantle.product.subscription.ProductSubscriptionResource", {productId: "SHS_PIECE", subscriptionResourceId: "SHS_RES",
            fromDate: Number(ec.user.nowTimestamp) - 86400000, availableTime: 1, availableTimeUomId: "TF_mon"})
        const key = soldIn("SHS_bx4", 2, 5, 11)
        const {subscriptionId} = call("mantle.product.SubscriptionServices.fulfill#ProductSubscriptionResource", {
            orderId: key.orderId, orderItemSeqId: "01", productId: "SHS_PIECE", subscriptionResourceId: "SHS_RES"})
        const term = rows("mantle.product.subscription.Subscription", {subscriptionId})[0]
        const reserved = rows("mantle.product.issuance.AssetReservation", {orderId: key.orderId})
        // three pieces are left: a box needs four, so it is refused when it is added, changed or placed
        const next = call(order + "create#Order", {vendorPartyId: seller, customerPartyId: "JoeDist", facilityId})
        const one = {...next, productId: "SHS_PIECE", quantity: 1, quantityUomId: "SHS_bx4", unitAmount: 5}
        const tried = (name, parameters) => {
            try { call(name, {requireInventory: true, ...parameters}) } catch (e) { ec.message.clearErrors(); return String(e.message) }
            return "ok"
        }
        const short = [tried(order + "create#OrderItem", one)]
        call(order + "create#OrderItem", {...one, requireInventory: false})
        short.push(
            tried(order + "update#OrderItem", {orderId: next.orderId, orderItemSeqId: "01", quantity: 1, unitAmount: 5}),
            tried(order + "place#Order", {orderId: next.orderId}))
        // three of four pieces' worth of a tenth of a box can be added, as three tenths need 1.2
        const tenths = tried(order + "create#OrderItem", {...one, quantity: 0.3})
        const warnings = call("mantle.order.OrderInfoServices.check#OrderPreApprove", {orderId: key.orderId}).approveWarnings
        // the last pieces of a discontinued product
        call("update#mantle.product.Product", {productId: "SHS_PIECE", statusId: "PrdDiscontinued"})
        const last = ["SHS_bx4", null].map(quantityUomId => call("mantle.product.ProductServices.check#ProductUsable", {
            productId: "SHS_PIECE", usage: "Sell", quantity: 1, quantityUomId, facilityId}).usable)
        call("update#mantle.product.Product", {productId: "SHS_PIECE", statusId: "PrdActive"})
        const {shipmentId, shipmentPackageSeqId} = call(service + "create#OrderPartShipment", {...key, createPackage: true})
        // the line changed to one box and back changes the open shipment by the piece
        const changed = [1, 2].map(quantity => {
            changeFirst(key, quantity)
            return String(lines(shipmentId)[0].quantity)
        })
        const shipped = lines(shipmentId)[0]
        call(service + "pack#ShipmentItemSource", {shipmentItemSourceId: shipped.shipmentItemSourceId, shipmentPackageSeqId, quantity: 8})
        // no less than the two boxes that are packed
        changeFirst(key, 1)
        const kept = rows("mantle.order.OrderItem", {orderId: key.orderId})[0].quantity
        call("mantle.account.InvoiceServices.create#SalesShipmentInvoices", {shipmentId, applyPayments: false})
        const billings = rows("mantle.order.OrderItemBilling", {orderId: key.orderId})
        const items = rows("mantle.account.invoice.InvoiceItem", {invoiceId: billings[0]?.invoiceId})
        // all eight pieces come back, credited at once
        const returns = "mantle.order.ReturnServices."
        const {returnId} = call(returns + "create#ReturnFromOrder", key)
        const asked = {returnId, orderId: key.orderId, orderItemSeqId: "01", returnReasonEnumId: "RrsnDefective",
            returnResponseEnumId: "RrspCredit", responseImmediate: "Y"}
        let tooMany = ""
        try { call(returns + "add#OrderItemToReturn", {...asked, returnQuantity: 9}) }
        catch (e) { ec.message.clearErrors(); tooMany = String(e.message) }
        call(returns + "add#OrderItemToReturn", {...asked, returnQuantity: 8})
        call(returns + "approve#Return", {returnId})
        const credits = rows("mantle.order.return.ReturnItemBilling", {returnId})
        const memo = rows("mantle.account.invoice.InvoiceItem", {invoiceId: credits[0]?.invoiceId})
        return {term, short, tenths, warnings, last, kept, changed, reserved, tooMany, credits, memo, shipped, billings, items, invoice: rows("mantle.account.invoice.Invoice", {invoiceId: billings[0]?.invoiceId})[0]}
    },
    then({term, short, tenths, warnings, last, kept, changed, reserved, tooMany, credits, memo, shipped, billings, items, invoice}) {
        Math.round((Number(term.thruDate) - Number(term.fromDate)) / 86400000 / 30.4) == 8
        short.map(error => /Inventory (insufficient|required)/.test(error)) == [true, true, true]
        tenths == "ok"
        warnings.some(warning => warning.includes("Item 01 has 8 which is greater than 20.0% of available inventory (3)"))
        last == [false, true]
        toDecimal(kept).eq(2)
        changed.map(Number) == [4, 8]
        reserved.reduce((all, row) => all.add(row.quantity), toDecimal(0)).eq(8)
        toDecimal(shipped.quantity).eq(8)
        billings.length == 1 && toDecimal(billings[0].quantity).eq(2)
        items.length == 1 && toDecimal(items[0].quantity).eq(2) && toDecimal(items[0].amount).eq(5) && items[0].quantityUomId == "SHS_bx4"
        toDecimal(invoice.invoiceTotal).eq(10)
        tooMany.includes("quantity billed 8")
        credits.length == 1 && toDecimal(credits[0].quantity).eq(2)
        memo.length == 1 && toDecimal(memo[0].quantity).eq(2) && toDecimal(memo[0].amount).eq(5)
    }
})
feature("a box of three shipped a piece at a time is billed at the price of one box, no more after an invoice of the order", {
    when() {
        call("create#moqui.basic.Uom", {uomId: "SHS_bx3", description: "Box of 3", abbreviation: "bx3", uomTypeEnumId: "UT_OTHER_MEASURE"})
        call("create#moqui.basic.UomConversion", {uomId: "SHS_bx3", toUomId: "OTH_ea", conversionFactor: 3})
        const box = soldIn("SHS_bx3", 1, 10, 3)
        call("create#mantle.order.OrderItem", {...box, parentItemSeqId: "01", itemTypeEnumId: "ItemDiscount", quantity: 1, unitAmount: -1})
        call("create#mantle.order.OrderItem", {...box, parentItemSeqId: "01", itemTypeEnumId: "ItemSalesTax", quantity: 2, unitAmount: 0.5})
        // a shipping charge and its discount are billed whole, with the first part
        call("create#mantle.order.OrderItem", {...box, itemTypeEnumId: "ItemShipping", quantity: 1, unitAmount: 6})
        call("create#mantle.order.OrderItem", {...box, parentItemSeqId: "04", itemTypeEnumId: "ItemDiscount", quantity: 1, unitAmount: -1.5})
        // two cents for three parts
        call("create#mantle.order.OrderItem", {...box, parentItemSeqId: "01", itemTypeEnumId: "ItemMiscCharge", quantity: 1, unitAmount: 0.02})
        const unbilled = []
        const left = [0, 1, 2].map(() => {
            bill(ship(box, 1))
            const show = "mantle.order.OrderInfoServices."
            const order = call(show + "get#OrderDisplayInfo", {orderId: box.orderId}),
                line = call(show + "get#OrderItemDisplayInfo", {orderId: box.orderId, orderItemSeqId: "01"})
            unbilled.push([order.totalNotBilledByItem["01"], line.itemAmountNotBilled].map(amount => toDecimal(amount).toNumber()).join(" "))
            return [order.quantityNotShippedByPart["01"], line.itemQuantityNotShipped].map(String).join(" ")
        })
        const prepaid = soldIn("SHS_bx3", 2, 10, 6)
        call(invoices + "create#EntireOrderPartInvoice", prepaid)
        bill(ship(prepaid, 6))
        // the second part's invoice is cancelled and made again: it takes the cent that the others left
        const freight = billed(box.orderId).filter(row => ["04", "05"].includes(row.orderItemSeqId))
        const second = billed(box.orderId).filter(row => row.orderItemSeqId == "01")
            .sort((a, b) => String(a.orderItemBillingId).localeCompare(String(b.orderItemBillingId)))[1]
        const parts = {box: billed(box.orderId), boxTotals: totals(box.orderId)}
        call(invoices + "cancel#Invoice", {invoiceId: second.invoiceId})
        bill(second.shipmentId)
        const again = byLine(box.orderId)
        // cancelled once more, it is billed on another shipment, whose source is split between the two invoices
        const [first, ...others] = [...new Set(billed(box.orderId).filter(row => !toDecimal(row.quantity).isZero()).map(row => row.invoiceId))].sort()
        call(invoices + "cancel#Invoice", {invoiceId: others.pop()})
        const [{shipmentId}] = billed(box.orderId).filter(row => row.invoiceId == first)
        const made = Object.values(bill(shipmentId).invoiceIdByOrderPartIdMap)
        const names = lines(shipmentId).map(row => row.invoiceId)
        return {left, unbilled, ...parts, freight, names, made, again, last: byLine(box.orderId), prepaid: billed(prepaid.orderId), prepaidTotals: totals(prepaid.orderId)}
    },
    then({left, unbilled, box, boxTotals, freight, names, made, again, last, prepaid, prepaidTotals}) {
        made.length == 1 && names.includes(made[0])
        last == again
        left.slice(0, 2) == ["0.666667 0.666667", "0.333333 0.333333"]
        left[2].split(" ").every(quantity => Number(quantity) == 0)
        unbilled == ["6.67 6.67", "3.33 3.33", "0 0"]
        const sum = seq => box.filter(row => row.orderItemSeqId == seq).reduce((all, row) => all.add(row.quantity), toDecimal(0))
        sum("01").eq(1)
        sum("02").eq(1)
        boxTotals.length == 3
        boxTotals.reduce((all, row) => all.add(row), toDecimal(0)).eq(14.52)
        freight.map(row => toDecimal(row.quantity).multiply(row.amount).toNumber()).sort() == [-1.5, 6]
        again == [10, -1, 1]
        prepaid.length == 1 && toDecimal(prepaid[0].quantity).eq(2)
        toDecimal(prepaidTotals[0]).eq(20)
    }
})
feature("what a person takes off an invoice, or puts on it, is not billed or taken back by the next one", {
    when() {
        // of its own, so that a box is of one lot, on one invoice line
        call("create#mantle.product.Product", {productId: "SHS_LOT", productTypeEnumId: "PtAsset", assetTypeEnumId: "AstTpInventory", amountUomId: "OTH_ea"})
        const boxOf = key => Object.values(bill(ship(key, 4)).invoiceIdByOrderPartIdMap)[0]
        return {changed: [[2, 4.5], [2, 5.75], [3, 3], [3, 7]].map(([boxes, amount]) => {
            const key = soldIn("SHS_bx4", boxes, 5, boxes * 4, {productId: "SHS_LOT"})
            const made = [boxOf(key)]
            const {invoiceId, invoiceItemSeqId} = billed(key.orderId)[0]
            call("update#mantle.account.invoice.InvoiceItem", {invoiceId, invoiceItemSeqId, amount})
            while (made.length < boxes) made.push(boxOf(key))
            return made.map(id => toDecimal(rows("mantle.account.invoice.Invoice", {invoiceId: id})[0].invoiceTotal).toNumber())
        })}
    },
    then({changed}) {
        changed == [[4.5, 5], [5.75, 5], [3, 5, 5], [7, 5, 5]]
    }
})
feature("a line of a part of a box ships whole pieces, fewer once a piece is cancelled, and is then complete", {
    when() {
        const key = soldIn("SHS_bx3", 1.666667, 6, 5)
        const {shipmentId, shipmentPackageSeqId} = call(service + "create#OrderPartShipment", {...key, createPackage: true})
        const pieces = () => String(toDecimal(lines(shipmentId)[0].quantity).toNumber())
        const all = pieces()
        logout()
        ec.artifactExecution.disableAuthz()
        call(order + "cancel#OrderItem", {orderId: key.orderId, orderItemSeqId: "01", cancelQuantity: 0.333333})
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        const left = pieces()
        call(service + "pack#ShipmentItemSource", {shipmentItemSourceId: lines(shipmentId)[0].shipmentItemSourceId, shipmentPackageSeqId, quantity: 4})
        call(service + "pack#Shipment", {shipmentId})
        call(service + "ship#Shipment", {shipmentId})
        // cancelled before there is a shipment
        const early = soldIn("SHS_bx3", 1.666667, 6, 5)
        logout()
        ec.artifactExecution.disableAuthz()
        call(order + "cancel#OrderItem", {orderId: early.orderId, orderItemSeqId: "01", cancelQuantity: 0.333333})
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        const item = rows("mantle.order.OrderItem", {orderId: early.orderId})[0]
        const earlyId = ship(early, 4)
        const kept = {
            pieces: toDecimal(lines(earlyId)[0].quantity).toNumber(),
            ordered: [item.quantity, item.quantityCancelled].map(value => toDecimal(value).toNumber()),
            reserved: rows("mantle.product.issuance.AssetReservation", {orderId: early.orderId}).length
        }
        // all three pieces of a box, given as what is said of them in boxes
        const ended = ["cancel#OrderItem", "reject#OrderItem"].map(name => {
            const {orderId} = soldIn("SHS_bx3", 1, 6, 3, {approve: name === "cancel#OrderItem"})
            logout()
            ec.artifactExecution.disableAuthz()
            call(order + name, {orderId, orderItemSeqId: "01", cancelQuantity: 0.999999})
            login("john.doe")
            ec.artifactExecution.disableAuthz()
            return [
                rows("mantle.order.OrderPart", {orderId})[0].statusId,
                toDecimal(rows("mantle.order.OrderItem", {orderId})[0].quantity).toNumber(),
                rows("mantle.product.issuance.AssetReservation", {orderId}).length
            ].join()
        })
        return {all, left, statusId: rows("mantle.order.OrderPart", {orderId: key.orderId})[0].statusId, kept, ended}
    },
    then({all, left, statusId, kept, ended}) {
        all == "5" && left == "4"
        statusId == "OrderCompleted"
        kept.pieces == 4 && kept.reserved == 0
        kept.ordered == [1.333333, 0.333334]
        ended == ["OrderCancelled,0,0", "OrderRejected,0,0"]
    }
})
feature("a line of boxes with an amount for each is cancelled or rejected by its lots, with their pieces on the shipment", {
    when() {
        const done = ["cancel#OrderItem", "reject#OrderItem"].map(name => {
            // three lots of two and a half boxes of four, one of them packed
            const key = soldIn("SHS_bx4", 3, 5, 30, {selectedAmount: 2.5})
            const {shipmentId, shipmentPackageSeqId} = call(service + "create#OrderPartShipment", {...key, createPackage: true})
            const [{shipmentItemSourceId}] = lines(shipmentId)
            call(service + "pack#ShipmentItemSource", {shipmentItemSourceId, shipmentPackageSeqId, quantity: 10})
            const left = []
            for (const cancelQuantity of [1, null]) {
                logout()
                ec.artifactExecution.disableAuthz()
                call(order + name, {orderId: key.orderId, orderItemSeqId: "01", cancelQuantity})
                login("john.doe")
                ec.artifactExecution.disableAuthz()
                const ordered = rows("mantle.order.OrderItem", {orderId: key.orderId})[0].quantity
                left.push([ordered, lines(shipmentId)[0].quantity].map(value => toDecimal(value).toNumber()).join())
            }
            return left.join(" ")
        })
        return {done}
    },
    then({done}) {
        done == ["2,20 1,10", "2,20 1,10"]
    }
})
feature("a line of boxes with an amount for each keeps the quantity that is packed of it, and no more, also as a charge", {
    when() {
        // two lots of two and a half boxes of four
        const key = soldIn("SHS_bx4", 2, 5, 20, {selectedAmount: 2.5})
        ship(key, 20)
        const kept = [[2], [1], [1, "ItemMiscCharge"]].map(([quantity, itemTypeEnumId]) => {
            changeFirst(key, quantity, itemTypeEnumId)
            return toDecimal(rows("mantle.order.OrderItem", {orderId: key.orderId})[0].quantity).toNumber()
        })
        // nothing packed yet: the shipment has what is left on the line
        const open = soldIn("SHS_bx4", 2, 5, 20, {selectedAmount: 2.5})
        const {shipmentId} = call(service + "create#OrderPartShipment", open)
        changeFirst(open, 1, "ItemMiscCharge")
        return {kept, onShipment: toDecimal(lines(shipmentId)[0].quantity).toNumber()}
    },
    then({kept, onShipment}) {
        kept == [2, 2, 2] && onShipment == 10
    }
})
feature("a line of ten partly shipped and then invoiced whole is billed with all of its discount and charges, and only once", {
    when() {
        call("mantle.product.AssetServices.receive#Asset", {productId, quantity: 10, facilityId, ownerPartyId: seller,
            assetTypeEnumId: "AstTpInventory", receivedDate: ec.user.nowTimestamp})
        const key = approved(seller, "JoeDist", "JoeDistAddr", 10)
        // a discount and a charge for the line, billed as a share of their total, and one for each piece
        for (const [itemTypeEnumId, quantity, unitAmount] of [["ItemDiscount", 1, -10], ["ItemMiscCharge", 1, 7], ["ItemDiscount", 10, -0.1]])
            call("create#mantle.order.OrderItem", {...key, parentItemSeqId: "01", itemTypeEnumId, quantity, unitAmount})
        bill(ship(key, 3))
        call(invoices + "create#EntireOrderPartInvoice", key)
        let again = ""
        try { call(invoices + "create#FulfillmentInvoice", key) } catch (e) { ec.message.clearErrors(); again = String(e.message) }
        const all = byLine(key.orderId, 4)
        // the charge raised after its line is billed: what is left of it is billed alone
        call("update#mantle.order.OrderItem", {...key, orderItemSeqId: "03", unitAmount: 9})
        const {invoiceId} = call(invoices + "create#FulfillmentInvoice", key)
        return {parts: totals(key.orderId).map(Number).sort((a, b) => a - b), all, again,
            alone: rows("mantle.account.invoice.InvoiceItem", {invoiceId}).map(item => item.parentItemSeqId)}
    },
    then({parts, all, again, alone}) {
        alone == [null]
        parts == [2, 13.8, 32.2]
        all == [50, -10, 7, -1]
        again.includes("NOTHING_TO_BILL")
    }
})
feature("an order shipped and billed in part and then invoiced whole comes to its total, and neither the call again nor a later shipment makes an empty invoice", {
    when() {
        call("mantle.product.AssetServices.receive#Asset", {productId, quantity: 6, facilityId, ownerPartyId: seller,
            assetTypeEnumId: "AstTpInventory", receivedDate: ec.user.nowTimestamp})
        const invoiced = (...charges) => {
            const key = approved(seller, "JoeDist", "JoeDistAddr", 3)
            call("update#mantle.order.OrderItem", {...key, orderItemSeqId: "01", unitAmount: 10})
            for (const [itemTypeEnumId, unitAmount, parentItemSeqId] of charges)
                call("create#mantle.order.OrderItem", {...key, parentItemSeqId, itemTypeEnumId, quantity: 1, unitAmount})
            bill(ship(key, 1))
            call(invoices + "create#EntireOrderPartInvoice", key)
            const again = call(invoices + "create#EntireOrderPartInvoice", key).invoiceId
            const later = [1, 1].map(quantity => bill(ship(key, quantity)).invoiceIdByOrderPartIdMap)
            return {totals: totals(key.orderId).map(Number).sort((a, b) => a - b), none: !again && later.every(map => !Object.keys(map).length)}
        }
        return {discounted: invoiced(["ItemDiscount", -6, "01"]),
            taxed: invoiced(["ItemSalesTax", 3, "01"], ["ItemShipping", 9, null])}
    },
    then({discounted, taxed}) {
        discounted == {totals: [8, 16], none: true}
        taxed == {totals: [20, 22], none: true}
    }
})
feature("two parts of a box invoiced at the same moment come to the price of the box with the part before them", {
    when() {
        const box = soldIn("SHS_bx3", 1, 10, 3)
        const [first, ...others] = [ship(box, 1), ship(box, 1), ship(box, 1)]
        bill(first)
        // the login commits before the work: in one transaction with it, the second would wait there for all of the first
        const made = parallel(2, (threadNum, args) => {
            login("john.doe")
            ec.artifactExecution.disableAuthz()
            call(args.service, {shipmentId: args.others[threadNum], applyPayments: false})
            return ec.message.getErrorsString() || ""
        }, {service: invoices + "create#SalesShipmentInvoices", others}, {timeout: 30, transaction: false})
        // an invoice of the whole order has the line and goes on to its sources, while a shipment of it is invoiced
        const whole = soldIn("SHS_bx3", 1, 10, 3)
        const crossed = parallel(2, (threadNum, args) => {
            login("john.doe")
            ec.artifactExecution.disableAuthz()
            const locked = entity => ec.entity.find(entity).condition("orderId", args.orderId).forUpdate(true).list().length
            if (threadNum === 0)
                return ec.transaction.runRequireNew(30, "The locks failed", () => {
                    locked("mantle.order.OrderItem")
                    sleep(600)
                    return locked("mantle.shipment.ShipmentItemSource")
                })
            sleep(150)
            call(args.service, {shipmentId: args.shipmentId, applyPayments: false})
            return 1
        }, {service: invoices + "create#SalesShipmentInvoices", orderId: whole.orderId, shipmentId: ship(whole, 3)}, {timeout: 30, transaction: false})
        return {made, crossed, total: total(box.orderId), count: totals(box.orderId).length}
    },
    then({made, crossed, total, count}) {
        crossed == [1, 1]
        made.every(error => !error)
        count == 3
        total == 10
    }
})
feature("the parts of a line sold by weight, by an amount for each or by a thirteenth add up to the line and its price", {
    when() {
        const lineUnits = ec.resource.script("component://mr-mantle/service/mantle/order/LineUnits.js")
        call("create#mantle.product.Product", {productId: "SHS_POUND", productTypeEnumId: "PtAsset", amountUomId: "WT_lb"})
        call("create#moqui.basic.Uom", {uomId: "SHS_13", abbreviation: "bx13", uomTypeEnumId: "UT_OTHER_MEASURE"})
        call("create#moqui.basic.UomConversion", {uomId: "SHS_13", toUomId: "OTH_ea", conversionFactor: 13})
        // the line moved `part` stock units at a time, each billed on its own: what is billed of it in all
        const billed = [
            [{productId: "SHS_POUND", quantityUomId: "WT_kg", quantity: 2.5}, 7.99, 1.7],
            [{productId: "SHS_POUND", quantityUomId: "WT_kg", quantity: 1, selectedAmount: 2.5}, 7.99, 0.9],
            [{productId: "SHS_POUND", quantityUomId: "WT_lb", quantity: 3, selectedAmount: 2.5}, 7.99, 2.5],
            [{productId: "SHS_PIECE", quantityUomId: "SHS_13", quantity: 1}, 10, 1]
        ].map(([line, price, part]) => {
            const units = lineUnits.of(line)
            const less = (a, b) => (a.compare(b) < 0 ? a : b)
            let moved = toDecimal(0), stands = units.standing([], "USD"), money = toDecimal(0)
            while (moved.compare(units.stockQuantity) < 0) {
                const source = less(toDecimal(part), units.stockQuantity.subtract(moved))
                moved = moved.add(source)
                const due = units.due(moved, stands, source)
                const bill = due.take(due.stock, price, "USD")
                stands = bill.stands
                money = money.add(bill.quantity.multiply(bill.amount).setScale(2, "HALF_UP"))
            }
            const none = units.due(moved, stands, toDecimal(part)).stock
            return [stands.quantity, money, none].map(value => value.toNumber()).join(" ")
        })
        // a bill of 0.334 of a box at 10.00 for a third of it, and one of a box for its three pieces
        const part = (quantity, before, share) => lineUnits.amountOf({quantity, amount: 10}, before, share, "USD").toNumber()
        return {billed, parts: [part(0.334, 0, 0.333333), part(1, 0, 0.333333), part(1, 0.333333, 0.333334), part(1, 0.666667, 0.333333)]}
    },
    then({billed, parts}) {
        parts == [3.34, 3.33, 3.34, 3.33]
        // the third is in the stock unit: each part is rounded on its own
        billed == ["2.5 19.98 0", "2.5 19.98 0", "7.5 59.94 0", "1 10 0"]
    }
})
