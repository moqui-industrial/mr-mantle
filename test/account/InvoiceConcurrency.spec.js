// Two calls that bill an order line at the same moment: the second waits for the first and bills what it left
// (service/mantle/order/LineUnits.js lock). Each call has a transaction and a login of its own.
const seller = "ORG_ZIZI_RETAIL", customer = "JoeDist", facilityId = "ZIRET_WH", productId = "ICC_PIECE"
const shipping = "mantle.shipment.ShipmentServices.", order = "mantle.order.OrderServices.", invoicing = "mantle.account.InvoiceServices."
const rows = (entity, key) => Array.from(ec.entity.find(entity).condition(key).disableAuthz().list())
spec({
    stepwise: true,
    setupSpec() { login("john.doe") },
    setup() { ec.artifactExecution.disableAuthz() },
    cleanup() { ec.artifactExecution.enableAuthz() }
})
// Each [service, parameters] at the same moment; their errors. The login commits before the work: in one transaction with it
// the second would wait there for all of the first.
function atOnce(calls) {
    return parallel(calls.length, (threadNum, args) => {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        try { call(...args.calls[threadNum]) } catch (e) { ec.message.clearErrors(); return String(e.message) }
        return ""
    }, {calls}, {timeout: 30, transaction: false})
}
// The first [service, parameters] holds its transaction open while the second starts and waits for it; their errors. One with
// a third element runs as the system, as an applied change of an approved order does.
function during(first, second) {
    return parallel(2, (threadNum, args) => {
        login("john.doe")
        try {
            ec.transaction.runRequireNew(30, "Not done", () => {
                const [service, parameters, asSystem] = args.calls[threadNum]
                if (asSystem) logout()
                ec.artifactExecution.disableAuthz()
                if (threadNum) sleep(200)
                call(service, parameters)
                if (!threadNum) sleep(500)
                return 1
            })
        } catch (e) { ec.message.clearErrors(); return String(e.message) }
        return ""
    }, {calls: [first, second]}, {timeout: 30, transaction: false})
}
// The calls started one after the other while the order's row of the entity is locked, so that the first of them gets it first
function queued(entity, {orderId}, calls) {
    return parallel(calls.length + 1, (threadNum, args) => {
        login("john.doe")
        try {
            ec.transaction.runRequireNew(30, "Not done", () => {
                ec.artifactExecution.disableAuthz()
                sleep(threadNum * 250)
                if (threadNum) return call(...args.calls[threadNum - 1])
                ec.entity.find(args.entity).condition("orderId", args.orderId).forUpdate(true).list()
                sleep(900)
                return 1
            })
        } catch (e) { ec.message.clearErrors(); return String(e.message) }
        return ""
    }, {calls, entity, orderId}, {timeout: 30, transaction: false})
}
// an approved order with `lines` lines of two at 5.00, their stock received in `lots` lots, and a charge of 4.00
function sold({lines = 1, lots = 1} = {}) {
    for (let i = 0; i < lots; i++) call("mantle.product.AssetServices.receive#Asset", {productId, quantity: 2 * lines / lots, facilityId,
        ownerPartyId: seller, assetTypeEnumId: "AstTpInventory", receivedDate: ec.user.nowTimestamp})
    const {orderId, orderPartSeqId} = call(order + "create#Order", {vendorPartyId: seller, customerPartyId: customer, facilityId})
    const key = {orderId, orderPartSeqId}
    for (let i = 0; i < lines; i++) call(order + "create#OrderItem", {...key, productId, quantity: 2, unitAmount: 5})
    call(order + "create#OrderItem", {...key, itemTypeEnumId: "ItemShipping", itemDescription: "Shipping", quantity: 1, unitAmount: 4})
    call(order + "set#OrderBillingShippingInfo", {...key, shippingPostalContactMechId: "JoeDistAddr", carrierPartyId: "_NA_",
        shipmentMethodEnumId: "ShMthGround"})
    call(order + "place#Order", {orderId})
    call(order + "approve#Order", {orderId})
    return key
}
const sources = shipmentId => rows("mantle.shipment.ShipmentItemSource", {shipmentId})
// a shipment of the orders with its stock issued, not packed yet; only the lines `taken` answers for
function picked([first, ...others], taken = () => true) {
    const {shipmentId, shipmentPackageSeqId} = call(shipping + "create#OrderPartShipment", {...first, createPackage: true})
    for (const key of others) call(shipping + "add#OrderPartToShipment", {...key, shipmentId})
    for (const source of sources(shipmentId))
        if (taken(source)) call(shipping + "pack#ShipmentItemSource", {shipmentItemSourceId: source.shipmentItemSourceId, shipmentPackageSeqId, quantity: 2})
        else source.delete()
    return shipmentId
}
const pack = shipmentId => [shipping + "pack#Shipment", {shipmentId}]
const whole = key => [invoicing + "create#EntireOrderPartInvoice", key]
const billings = ({orderId}) => rows("mantle.order.OrderItemBilling", {orderId})
// what the order's invoices come to
const total = key => [...new Set(billings(key).map(row => row.invoiceId))]
    .reduce((all, invoiceId) => all.add(rows("mantle.account.invoice.Invoice", {invoiceId})[0].invoiceTotal), toDecimal(0)).toNumber()

feature("a line and its order's charge are billed once by a shipment and an invoice of the whole order", {
    when() {
        call("create#mantle.product.Product", {productId, productName: "Piece", productTypeEnumId: "PtAsset", assetTypeEnumId: "AstTpInventory", amountUomId: "OTH_ea"})
        const key = sold()
        return {errors: atOnce([pack(picked([key])), whole(key)]), key}
    },
    then({errors, key}) {
        errors.every(error => !error)
        total(key) == 14
    }
})
// the invoice comes first, and waits for an edit that has the order's header
feature("an order is invoiced from its page while its shipment is packed: the pack waits, and it is billed once", {
    when() {
        const key = sold()
        const errors = queued("mantle.order.OrderHeader", key, [[invoicing + "create#InvoiceFromSource", key], pack(picked([key]))])
        return {errors, total: total(key)}
    },
    then({errors, total}) {
        errors == ["", "", ""]
        total == 14
    }
})
feature("a part shipped at once while an invoice of it waits for the same part: the shipping waits, and it is billed once", {
    when() {
        const key = sold()
        return {errors: queued("mantle.order.OrderPart", key, [whole(key), [shipping + "ship#OrderPart", key]]), total: total(key)}
    },
    then({errors, total}) {
        errors == ["", "", ""]
        total == 14
    }
})
// Warehouse's Complete pack has the shipment locked, for its own checks, before it packs it
feature("a person invoices an order whole while Warehouse has its shipment and packs it: the invoice waits", {
    when() {
        const key = sold()
        const errors = parallel(2, (threadNum, args) => {
            login("john.doe")
            try {
                ec.transaction.runRequireNew(30, "Not done", () => {
                    ec.artifactExecution.disableAuthz()
                    if (threadNum) {
                        sleep(300)
                        return call(...args.whole)
                    }
                    ec.entity.find("mantle.shipment.Shipment").condition("shipmentId", args.pack[1].shipmentId).forUpdate(true).one()
                    sleep(800)
                    return call(...args.pack)
                })
            } catch (e) { ec.message.clearErrors(); return String(e.message) }
            return ""
        }, {pack: pack(picked([key])), whole: whole(key)}, {timeout: 30, transaction: false})
        return {errors, total: total(key)}
    },
    then({errors, total}) {
        errors == ["", ""]
        total == 14
    }
})
feature("a shipment of many orders and an invoice of one of them bill each order once", {
    when() {
        const keys = [sold(), sold(), sold(), sold()]
        return {errors: atOnce([pack(picked(keys)), whole(keys[2])]), keys}
    },
    then({errors, keys}) {
        errors.every(error => !error)
        keys.every(key => total(key) == 14)
    }
})
feature("two shipments of different lines of an order bill its charge once", {
    when() {
        const key = sold({lines: 2})
        const [first, second] = ["01", "02"].map(seq => picked([key], source => source.orderItemSeqId == seq))
        return {errors: atOnce([pack(first), pack(second)]), key}
    },
    then({errors, key}) {
        errors.every(error => !error)
        billings(key).length == 3
        total(key) == 24
    }
})
feature("two invoices applied to an order bill its line once", {
    when() {
        const key = sold()
        const made = [1, 2].map(() => {
            const {invoiceId} = call(invoicing + "create#Invoice", {fromPartyId: seller, toPartyId: customer, invoiceTypeEnumId: "InvoiceSales", currencyUomId: "USD"})
            call(invoicing + "create#InvoiceItem", {invoiceId, itemTypeEnumId: "ItemProduct", productId, quantity: 2, amount: 5})
            return invoiceId
        })
        return {errors: atOnce(made.map(invoiceId => [invoicing + "apply#InvoiceToOrder", {...key, invoiceId}])), key}
    },
    then({errors, key}) {
        errors.every(error => !error)
        billings(key).length == 1
    }
})
feature("an order invoiced while an invoice's line is taken off it bills that line again", {
    when() {
        const key = sold()
        const {invoiceId} = call(invoicing + "create#EntireOrderPartInvoice", key)
        const {orderItemBillingId} = billings(key).find(row => row.orderItemSeqId == "01")
        const errors = during([invoicing + "unapply#InvoiceItemFromOrder", {invoiceId, orderItemBillingId}], whole(key))
        return {errors, billed: billings(key).filter(row => row.orderItemSeqId == "01").map(row => toDecimal(row.quantity).toNumber()).sort()}
    },
    then({errors, billed}) {
        errors == ["", ""]
        billed == [0, 2]
    }
})
feature("a milestone's share of a line is billed by one of two invoices, and the other is told so", {
    when() {
        const key = sold()
        call("create#mantle.work.effort.WorkEffort", {workEffortId: "ICC", workEffortTypeEnumId: "WetProject", workEffortName: "Project", statusId: "WeInProgress"})
        for (const [partyId, roleTypeId] of [[customer, "Customer"], [seller, "Vendor"]])
            call("create#mantle.work.effort.WorkEffortParty", {workEffortId: "ICC", partyId, roleTypeId, fromDate: 0})
        call("create#mantle.work.effort.WorkEffort", {workEffortId: "ICC_M", rootWorkEffortId: "ICC", parentWorkEffortId: "ICC",
            workEffortTypeEnumId: "WetMilestone", workEffortName: "Half", statusId: "WeComplete"})
        call("create#mantle.order.OrderItemWorkEffort", {orderId: key.orderId, orderItemSeqId: "01", workEffortId: "ICC_M", invoicePercent: 50})
        const share = [invoicing + "create#MilestoneInvoiceItems", {workEffortId: "ICC_M"}]
        return {errors: atOnce([share, share]), key}
    },
    then({errors, key}) {
        errors.filter(error => !error).length == 1
        errors.some(error => error.includes("is billed on invoice"))
        total(key) == 5
    }
})
feature("two transactions that each issued stock of a line and then bill it do not wait for each other", {
    when() {
        const issued = rows("mantle.product.issuance.AssetReservation", {orderId: sold({lots: 2}).orderId})
            .map(({orderId, orderItemSeqId, assetId}) => ({orderId, orderItemSeqId, assetId, productId, organizationPartyId: seller, quantity: 1}))
        const done = parallel(2, (threadNum, args) => ec.transaction.runRequireNew(30, "The locks failed", () => {
            ec.artifactExecution.disableAuthz()
            const {lock} = ec.resource.script("component://mr-mantle/service/mantle/order/LineUnits.js")
            // but for Postgres an issuance keeps the other from locking its line, so there the line is locked before the stock is
            // issued, as the services lock it (OrderLocks.js sources)
            if (ec.entity.getDatabaseConfName("mantle.order.OrderItem") !== "postgres") lock(args.issued)
            ec.entity.makeValue("mantle.product.issuance.AssetIssuance").setAll(args.issued[threadNum]).setSequencedIdPrimary().create()
            sleep(300)
            lock(args.issued)
            return 1
        }), {issued}, {timeout: 30, transaction: false})
        return {issued, done}
    },
    then({issued, done}) {
        issued.length == 2
        done == [1, 1]
    }
})
// a finance operation (a match of a bill) locks the line and then the organization, as a billing comes to it (OrderLocks.js)
feature("a person bills a shipment, sold or bought, while a finance operation has its line and wants its organization", {
    when() {
        const sale = sold(),
            purchase = call(order + "create#Order", {vendorPartyId: "ZiddlemanInc", customerPartyId: seller, facilityId})
        call(order + "create#OrderItem", {...purchase, productId, quantity: 2, unitAmount: 5})
        for (const verb of ["place", "approve"]) call(order + verb + "#Order", {orderId: purchase.orderId})
        const {shipmentId} = call(shipping + "create#OrderPartShipment", {orderId: purchase.orderId, orderPartSeqId: purchase.orderPartSeqId})
        const billed = [[sale, "create#SalesShipmentInvoices", picked([sale])], [purchase, "create#PurchaseShipmentInvoices", shipmentId]]
        const errors = billed.map(([{orderId}, name, shipmentId]) => parallel(2, (threadNum, args) => {
            login("john.doe")
            try {
                ec.transaction.runRequireNew(30, "Not done", () => {
                    ec.artifactExecution.disableAuthz()
                    if (threadNum) {
                        sleep(100)
                        call(args.name, {shipmentId: args.shipmentId})
                        return 1
                    }
                    ec.resource.script("component://mr-mantle/service/mantle/order/LineUnits.js").lock([{orderId: args.orderId, orderItemSeqId: "01"}])
                    sleep(700)
                    ec.entity.find("mantle.party.Party").condition("partyId", args.seller).forNoKeyUpdate(true).one()
                    return 1
                })
            } catch (e) { ec.message.clearErrors(); return String(e.message) }
            return ""
        }, {orderId, name: invoicing + name, shipmentId, seller}, {timeout: 30, transaction: false}))
        return {errors, totals: [total(sale), total(purchase)]}
    },
    then({errors, totals}) {
        errors == [["", ""], ["", ""]]
        totals == [14, 10]
    }
})
// (last: the pieces cut stay free in stock)
feature("a line cut while an invoice waits for it is billed for what is left of it", {
    when() {
        const [invoiced, applied] = [sold(), sold()]
        const cut = ({orderId}) => [order + "cancel#OrderItem", {orderId, orderItemSeqId: "01", cancelQuantity: 1}, true]
        const {invoiceId} = call(invoicing + "create#Invoice", {fromPartyId: seller, toPartyId: customer, invoiceTypeEnumId: "InvoiceSales", currencyUomId: "USD"})
        const {invoiceItemSeqId} = call(invoicing + "create#InvoiceItem", {invoiceId, itemTypeEnumId: "ItemProduct", productId, quantity: 2, amount: 5})
        return {
            errors: [during(cut(invoiced), whole(invoiced)),
                during(cut(applied), [invoicing + "apply#InvoiceItemToOrder", {...applied, invoiceId, invoiceItemSeqId}])],
            total: total(invoiced),
            billed: billings(applied).map(row => toDecimal(row.quantity).toNumber())
        }
    },
    then({errors, total, billed}) {
        errors == [["", ""], ["", ""]]
        total == 9
        billed == [1]
    }
})
