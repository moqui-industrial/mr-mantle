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
