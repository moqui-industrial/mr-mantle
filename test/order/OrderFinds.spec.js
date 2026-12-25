// The saved lists of orders (service/mantle/order/OrderFinds.js): which orders are to ship, part shipped, late and to invoice, by lines in
// their product's stock unit and in another; the late list and the order page's alert agree; a count is of the rows; an order of which a
// part is outside the scope is left out; and Sales' list (find#SalesOrders) uses them. Rows made as they stand, under the prefix ORF.
// Run: ./moq test mr-mantle --spec OrderFinds
const finds = ec.resource.script("component://mr-mantle/service/mantle/order/OrderFinds.js")
const facts = ec.resource.script("component://mr-mantle/service/mantle/order/OrderFacts.js")
const delays = ec.resource.script("component://mr-mantle/service/mantle/order/OrderDelays.js")
const cf = ec.entity.conditionFactory
const make = (entity, values) => call("create#" + entity, values)
// a row alone, with no rule run for it: nothing is reserved or invoiced
const row = (entity, values) =>
    ec.entity
        .makeValue(entity)
        .setAll({organizationPartyId: org, ...values})
        .create()
let nextId = 1
const id = () => "ORF" + nextId++
const [org, otherOrg, customer, otherCustomer] = ["ORF_ORG", "ORF_ORG2", "ORF_CUST", "ORF_CUST2"]
const day = 86400000
const orders = {}
const products = new Map()
const scope = () => [cf.makeCondition("vendorPartyId", "equals", org)]
const listed = (list, conditions = scope()) => {
    const search = finds.search(list, conditions)
    const ids = Array.from(search.query("orderId", "orderId").list()).map(row => row.orderId)
    return {names: Object.keys(orders).filter(name => ids.includes(orders[name])), rows: ids.length, count: search.count()}
}

// an order of parts [{lines, vendor, buyer, statusId, shipBeforeDate}], a line {productId, quantity, uom, moved, sent, billed}
function order(name, statusId, parts, placed = true) {
    const orderId = "ORF_" + name.toUpperCase()
    const nowDate = Number(ec.user.nowTimestamp)
    row("mantle.order.OrderHeader", {
        orderId,
        statusId,
        currencyUomId: "USD",
        entryDate: nowDate,
        placedDate: placed ? nowDate : null
    })
    let seq = 0
    parts.forEach(({lines = [], vendor = org, buyer = customer, ...part}, index) => {
        const orderPartSeqId = "0" + (index + 1)
        row("mantle.order.OrderPart", {
            orderId,
            orderPartSeqId,
            statusId,
            organizationPartyId: vendor,
            vendorPartyId: vendor,
            customerPartyId: buyer,
            ...part
        })
        for (const {moved, sent, billed, uom, ...line} of lines) {
            const orderItemSeqId = "0" + ++seq
            row("mantle.order.OrderItem", {
                orderId,
                orderPartSeqId,
                orderItemSeqId,
                itemTypeEnumId: "ItemProduct",
                productId: "ORF_A",
                quantity: 2,
                unitAmount: 5,
                quantityUomId: uom || null,
                ...line
            })
            for (const [quantity, shipmentStatus] of [
                [sent, "ShipShipped"],
                [moved, "ShipPacked"]
            ].filter(row => row[0])) {
                const shipmentId = id()
                row("mantle.shipment.Shipment", {shipmentId, statusId: shipmentStatus, shipmentTypeEnumId: "ShpTpSales"})
                row("mantle.product.issuance.AssetIssuance", {assetIssuanceId: id(), orderId, orderItemSeqId, shipmentId, productId: "ORF_A", quantity})
            }
            if (billed) row("mantle.order.OrderItemBilling", {orderItemBillingId: id(), orderId, orderItemSeqId, quantity: billed, amount: 5})
        }
    })
    orders[name] = orderId
}

spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        for (const [partyId, roleTypeId] of [
            [org, "OrgInternal"],
            [otherOrg, "OrgInternal"],
            [customer, "Customer"],
            [otherCustomer, "Customer"]
        ]) {
            make("mantle.party.Party", {partyId, partyTypeEnumId: "PtyOrganization"})
            make("mantle.party.Organization", {partyId, organizationName: partyId})
            make("mantle.party.PartyRole", {partyId, roleTypeId})
        }
        make("mantle.product.Product", {productId: "ORF_A", productTypeEnumId: "PtAsset", amountUomId: "OTH_ea", ownerPartyId: org})
        make("mantle.product.Product", {productId: "ORF_WORK", productTypeEnumId: "PtService", ownerPartyId: org})
        // a box of twelve
        make("moqui.basic.Uom", {uomId: "ORF_BOX", uomTypeEnumId: "UT_OTHER_MEASURE", description: "Box", abbreviation: "box"})
        make("moqui.basic.UomConversion", {uomConversionId: "ORF_BOX", uomId: "ORF_BOX", toUomId: "OTH_ea", conversionFactor: 12})
        for (const productId of ["ORF_A", "ORF_WORK"])
            products.set(productId, ec.entity.find("mantle.product.Product").condition({productId}).one())

        ec.artifactExecution.disableEntityEca()
        const now = Number(ec.user.nowTimestamp)
        const past = now - 2 * day
        order("placed", "OrderPlaced", [{lines: [{}], shipBeforeDate: past}])
        order("untouched", "OrderApproved", [{lines: [{}], shipBeforeDate: now + 2 * day}])
        order("packed", "OrderApproved", [{lines: [{moved: 2, requiredByDate: past}]}])
        order("half", "OrderApproved", [{lines: [{sent: 1}, {sent: 2, billed: 2}], shipBeforeDate: past}])
        order("shipped", "OrderApproved", [{lines: [{sent: 2, billed: 1}], shipBeforeDate: past}])
        order("invoiced", "OrderCompleted", [{lines: [{sent: 2, billed: 2}], shipBeforeDate: past}])
        order("work", "OrderApproved", [{lines: [{productId: "ORF_WORK"}], shipBeforeDate: past}])
        // two boxes are 24 pieces: 20 of them sent are not all of it, 24 are
        order("boxesOpen", "OrderApproved", [{lines: [{uom: "ORF_BOX", sent: 20, billed: 2}], shipBeforeDate: past}])
        order("boxesSent", "OrderApproved", [{lines: [{uom: "ORF_BOX", sent: 24, billed: 1}], shipBeforeDate: past}])
        order("held", "OrderHold", [{lines: [{}], shipBeforeDate: past}])
        order("draft", "OrderOpen", [{lines: [{}], shipBeforeDate: past}], false)
        order("cancelled", "OrderCancelled", [{lines: [{}], shipBeforeDate: past}])
        order("empty", "OrderPlaced", [{}])
        order("mixed", "OrderApproved", [{lines: [{}]}, {lines: [{}], vendor: otherOrg}])
        order("otherFirst", "OrderApproved", [{lines: [{}], vendor: otherOrg, otherPartyOrderId: "ORF-SECRET"}, {lines: [{}]}])
        order("mixedBuyer", "OrderApproved", [{lines: [{}]}, {lines: [{}], buyer: otherCustomer}])
        ec.artifactExecution.enableEntityEca()
        ec.artifactExecution.enableAuthz()
    },
    setup() {
        ec.artifactExecution.disableAuthz()
    },
    cleanup() {
        ec.artifactExecution.enableAuthz()
    }
})

feature("each list has its orders, whatever unit their lines are in, and its count is of its rows", {
    when() {
        return Object.fromEntries(finds.lists.map(list => [list, listed(list)]))
    },
    then(r) {
        r.open.names.join() ==
            "placed,untouched,packed,half,shipped,work,boxesOpen,boxesSent,held,empty,mixed,otherFirst,mixedBuyer"
        r.held.names.join() == "held"
        r.awaiting.names.join() == "placed,empty"
        r.toShip.names.join() == "untouched,packed,half,boxesOpen,mixed,otherFirst,mixedBuyer"
        r.partShipped.names.join() == "half,boxesOpen"
        r.late.names.join() == "placed,packed,half,boxesOpen,held"
        r.toInvoice.names.join() == "half,shipped,boxesSent"
        r.all.names.length == Object.keys(orders).length
        Object.values(r).every(list => list.rows == list.count)
    }
})

feature("the late list and the order page's alert name the same orders, with the day they were due", {
    when() {
        const ids = Object.values(orders)
        const byAlert = ids.filter(orderId => {
            const read = facts.factsOf(orderId)
            return read.parts.some(part => delays.lateOf(read, part, products))
        })
        return {byAlert, late: listed("late", [cf.makeCondition("orderId", "in", ids)]).names.map(name => orders[name]), due: finds.dueOf(ids)}
    },
    then(r) {
        r.late.sort().join() == r.byAlert.sort().join()
        Object.keys(r.due).sort().join() == r.late.sort().join()
        ec.l10n.format(new Date(r.due[orders.packed]), "yyyy-MM-dd") ==
            ec.l10n.format(new Date(Number(ec.user.nowTimestamp) - 2 * day), "yyyy-MM-dd")
    }
})

feature("an order of which any part is outside the scope is left out", {
    when() {
        const left = (...outside) => {
            const {names, rows, count} = listed("all", scope().concat(outside))
            return {out: Object.keys(orders).filter(name => !names.includes(name)), same: rows === count}
        }
        const is = (...parts) => cf.makeCondition(...parts)
        const sellers = is("eachVendorPartyId", "not-in", [org])
        return {
            sellers: left(finds.noneOutside(sellers)),
            buyers: left(finds.noneOutside(is(sellers, "or", is("eachCustomerPartyId", "not-equals", customer)))),
            oneSeller: left(finds.oneSeller())
        }
    },
    then(r) {
        r.sellers.out.join() == "mixed,otherFirst"
        r.buyers.out.join() == "mixed,otherFirst,mixedBuyer"
        r.oneSeller.out.join() == "mixed,otherFirst"
        Object.values(r).every(find => find.same)
    }
})

feature("Sales' lists are of the same orders, one shipped in part among those to ship", {
    when() {
        const find = list => {
            const out = call("mantle.sales.SalesWorkspaceServices.find#SalesOrders", {list, organizationPartyId: org, pageSize: 50})
            return {
                ids: Array.from(out.orderList).map(row => row.orderId),
                count: out.orderListCount,
                told: JSON.stringify(Array.from(out.orderList))
            }
        }
        return {toFulfill: find("toFulfill"), partFulfilled: find("partFulfilled"), toInvoice: find("toInvoice")}
    },
    then(r) {
        r.toFulfill.ids.includes(orders.half) && r.toFulfill.ids.includes(orders.untouched) && !r.toFulfill.ids.includes(orders.shipped)
        r.toFulfill.count == r.toFulfill.ids.length
        r.partFulfilled.ids.sort().join() == [orders.half, orders.boxesOpen].sort().join()
        r.toInvoice.ids.sort().join() == [orders.half, orders.shipped, orders.boxesSent].sort().join()
        // the order's page asks that one organization sells all of it, and so does the list, which tells nothing of another's part
        !r.toFulfill.ids.includes(orders.mixed) && !r.toFulfill.ids.includes(orders.otherFirst)
        !r.toFulfill.told.includes(otherOrg) && !r.toFulfill.told.includes("ORF-SECRET")
        r.toFulfill.ids.includes(orders.mixedBuyer)
    }
})
