// What a return's credits come to against the invoices of the line returned: a line sold in another unit comes back by the
// piece and is credited at its price, no cent more or less, and a line billed on several invoices is credited over them, each
// for no more than it billed. Standalone: a spec-local organization, customer and warehouse. Run: ./moq test mr-mantle --spec ReturnCredits
const helper = () => ec.resource.script("component://mr-mantle/test/ledger/AccountingReceivablesFixtures.js")
const svc = (name, p) => helper().call(name, p)
const one = (entity, key) => helper().lib.one(entity, key)
const rows = (entity, key) => helper().lib.rows(entity, key)
const R = "mantle.order.ReturnServices.",
    S = "mantle.shipment.ShipmentServices."
const prefix = "RCRD",
    facility = prefix + "_WH",
    whole = prefix + "_WHOLE",
    piece = prefix + "_PIECE"
let f = null,
    keySeq = 0
const number = value => toDecimal(value).toNumber()
const itemSeq = (orderId, productId) => rows("mantle.order.OrderItem", {orderId}).find(row => row.productId === productId).orderItemSeqId
const returnSeq = (returnId, productId) =>
    rows("mantle.order.return.ReturnItem", {returnId}).find(row => row.productId === productId).returnItemSeqId
const billings = returnId => rows("mantle.order.return.ReturnItemBilling", {returnId})
const invoiceOf = invoiceId => one("mantle.account.invoice.Invoice", {invoiceId})

// A sale of the lines [productId, quantity, unitAmount, quantityUomId], with a discount (or charge, below zero) under the
// first, approved.
function sale(lines, discount = 0) {
    const {orderId, orderPartSeqId} = svc("mantle.order.OrderServices.create#Order", {
        vendorPartyId: f.org,
        customerPartyId: f.customer,
        facilityId: facility
    })
    for (const [productId, quantity, unitAmount, quantityUomId] of lines) {
        const {orderItemSeqId} = svc("mantle.order.OrderServices.add#OrderProductQuantity", {
            orderId, orderPartSeqId, productId, quantity, unitAmount})
        if (quantityUomId) svc("update#mantle.order.OrderItem", {orderId, orderItemSeqId, quantityUomId})
    }
    if (discount)
        svc("mantle.order.OrderServices.create#OrderItem", {
            orderId,
            orderPartSeqId,
            parentItemSeqId: itemSeq(orderId, lines[0][0]),
            itemTypeEnumId: discount > 0 ? "ItemDiscount" : "ItemMiscCharge",
            quantity: 1,
            unitAmount: -discount
        })
    svc("mantle.order.OrderServices.place#Order", {orderId})
    svc("mantle.order.OrderServices.approve#Order", {orderId})
    return orderId
}
// A shipment with the pieces given by product picked, and one shipped, with the invoice made for it.
function picked(orderId, pieces) {
    const {shipmentId, shipmentPackageSeqId} = svc(S + "create#OrderPartShipment", {orderId, orderPartSeqId: "01", createPackage: true})
    for (const {shipmentItemSourceId, productId} of rows("mantle.shipment.ShipmentItemSource", {shipmentId})) {
        svc(S + "pack#ShipmentItemSource", {shipmentItemSourceId, shipmentPackageSeqId, quantity: pieces[productId]})
        svc("update#mantle.shipment.ShipmentItemSource", {shipmentItemSourceId, quantity: pieces[productId], quantityNotHandled: 0})
    }
    return shipmentId
}
function ship(orderId, pieces, shipmentId = picked(orderId, pieces)) {
    svc(S + "pack#Shipment", {shipmentId})
    svc(S + "ship#Shipment", {shipmentId})
    return rows("mantle.order.OrderItemBilling", {orderId, shipmentId})[0].invoiceId
}
// A return of the pieces given by product, for credit, approved.
function returned(orderId, pieces) {
    const {returnId} = svc(R + "create#ReturnFromOrder", {orderId, orderPartSeqId: "01"})
    for (const [productId, returnQuantity] of Object.entries(pieces))
        svc(R + "add#OrderItemToReturn", {
            returnId,
            orderId,
            orderItemSeqId: itemSeq(orderId, productId),
            returnQuantity,
            returnReasonEnumId: "RrsnDefective",
            returnResponseEnumId: "RrspCredit"
        })
    svc(R + "approve#Return", {returnId})
    return returnId
}
function receive(returnId, productId, quantityAccepted) {
    svc("mantle.shipment.WarehouseTaskServices.receive#ReturnItems", {
        shipmentId: rows("mantle.shipment.ShipmentItemSource", {returnId})[0].shipmentId,
        itemList: [{returnId, returnItemSeqId: returnSeq(returnId, productId), quantityAccepted}]
    })
}
// signed in without a password, as just now: login() checks its hash, twice a settlement
function signIn(username) {
    if (ec.user.username === username) return
    if (!ec.user.internalLoginUser(username)) throw new Error("No sign-in of " + username + ": " + ec.message.getErrorsString())
    signedInAgo(0)
}
// What the line may be settled for, and its settlement for the quantity given, or for all of that.
function settle(returnId, productId, quantity = null) {
    const lineList = [{returnItemSeqId: returnSeq(returnId, productId), quantity}]
    signIn(f.users.ar)
    try {
        const preview = svc(R + "preview#ReturnSettlement", {returnId, lineList})
        const settled = svc(R + "settle#Return", {returnId, lineList, previewVersion: preview.previewVersion,
            operationKey: prefix + "-" + ++keySeq})
        const memo = invoiceOf(settled.creditInvoiceIds[0])
        return {eligible: number(preview.itemRows.find(row => row.productId === productId).eligibleQuantity),
            total: number(memo.invoiceTotal), creditForInvoiceId: memo.creditForInvoiceId}
    } finally {
        signIn("john.doe")
    }
}

spec({
    stepwise: true,
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        f = helper().fixtures(prefix)
        svc("mantle.ledger.LedgerServices.store#OrganizationSwitches", {organizationPartyId: f.org,
            settings: {returnSettlementRequired: "Y"}, changeReason: "Spec switch"})
        svc("create#mantle.facility.Facility", {facilityId: facility, facilityTypeEnumId: "FcTpWarehouse", ownerPartyId: f.org})
        for (const productId of [whole, piece]) {
            svc("create#mantle.product.Product", {productId, productName: productId, productTypeEnumId: "PtAsset",
                assetTypeEnumId: "AstTpInventory", amountUomId: "OTH_ea"})
            svc("mantle.product.AssetServices.receive#Asset", {productId, facilityId: facility, ownerPartyId: f.org, quantity: 100})
        }
        for (const size of [2, 3, 4, 12, 2.2046226]) {
            svc("create#moqui.basic.Uom", {uomId: prefix + "_bx" + size, abbreviation: "bx" + size, uomTypeEnumId: "UT_OTHER_MEASURE"})
            svc("create#moqui.basic.UomConversion", {uomId: prefix + "_bx" + size, toUomId: "OTH_ea", conversionFactor: size})
        }
    },
    setup() {
        ec.artifactExecution.disableAuthz()
    },
    cleanup() {
        signIn("john.doe")
    }
})

feature("a box of three returned a piece at a time is credited at the price of the box, no cent more or less, also after a credit is cancelled", {
    when() {
        const orderId = sale([[piece, 2, 10, prefix + "_bx3"]])
        svc(S + "ship#OrderPart", {orderId, orderPartSeqId: "01"})
        const returnId = returned(orderId, {[piece]: 3})
        const key = {returnId, returnItemSeqId: returnSeq(returnId, piece)}
        const eligible = []
        let given = null
        for (let arrived = 0; arrived < 3; arrived++) {
            receive(returnId, piece, 1)
            // the first credit is cancelled: the last one is for two pieces, at what the second left
            if (arrived === 2) {
                given = one("mantle.order.return.ReturnItem", key).responseAmount
                svc("mantle.account.InvoiceServices.cancel#Invoice", {invoiceId: billings(returnId).map(row => row.invoiceId).sort()[0]})
            }
            eligible.push(settle(returnId, piece).eligible)
        }
        const credits = billings(returnId).filter(row => !toDecimal(row.quantity).isZero())
        return {
            eligible,
            given,
            credits,
            totals: credits.map(row => invoiceOf(row.invoiceId).invoiceTotal),
            item: one("mantle.order.return.ReturnItem", key)
        }
    },
    then({eligible, given, credits, totals, item}) {
        eligible == [1, 1, 2]
        credits.reduce((all, row) => all.add(row.quantity), toDecimal(0)).eq(1)
        totals.length == 2
        totals.reduce((all, total) => all.add(total), toDecimal(0)).eq(10)
        toDecimal(given).eq(6.67)
        item.statusId == "ReturnCompleted"
    }
})

// The credit goes over the invoices, each for what it billed of the line, of its discount and of a charge raised after the
// line was billed, however the pieces come back, and no other credit of one goes past its total.
feature("a line billed on several invoices is credited over them, never more on one than it billed", {
    when() {
        const orderId = sale([[whole, 3, 20], [piece, 1, 10.01, prefix + "_bx2"]], 10)
        const invoiceIds = [ship(orderId, {[whole]: 1, [piece]: 1}), ship(orderId, {[whole]: 2, [piece]: 1})]
        svc("create#mantle.order.OrderItem", {orderId, orderPartSeqId: "01", parentItemSeqId: itemSeq(orderId, whole),
            itemTypeEnumId: "ItemMiscCharge", quantity: 1, unitAmount: 3})
        const {invoiceId} = svc("mantle.account.InvoiceServices.create#EntireOrderPartInvoice", {orderId, orderPartSeqId: "01"})
        svc("update#mantle.account.invoice.Invoice", {invoiceId, statusId: "InvoiceFinalized"})
        invoiceIds.push(invoiceId)
        const returnId = returned(orderId, {[whole]: 3, [piece]: 2})
        receive(returnId, whole, 3)
        receive(returnId, piece, 2)
        const settled = [settle(returnId, whole, 2)]
        const more = helper().rejected("mantle.account.InvoiceServices.create#InvoiceCreditMemo", {originalInvoiceId: invoiceIds[0],
            linkToOriginal: true, organizationPartyId: f.org, amount: 6, itemTypeEnumId: "ItemDiscount"})
        settled.push(settle(returnId, whole), settle(returnId, piece, 1))
        // a credit that names no invoice, as one of respond#ReturnItems without a settlement, takes the first with some left
        const {returnItemSeqId, invoiceId: memoId, invoiceItemSeqId} = billings(returnId).find(row => row.returnItemSeqId === returnSeq(returnId, piece))
        svc("update#mantle.order.return.ReturnItemBilling", {returnId, returnItemSeqId, invoiceId: memoId, invoiceItemSeqId,
            originalInvoiceId: null, originalInvoiceItemSeqId: null})
        settled.push(settle(returnId, piece, 1))
        const credited = invoiceId => billings(returnId).filter(row => (row.originalInvoiceId || invoiceIds[0]) === invoiceId).reduce((sum, row) => {
            const item = one("mantle.account.invoice.InvoiceItem", {invoiceId: row.invoiceId, invoiceItemSeqId: row.invoiceItemSeqId})
            return sum.add(ec.l10n.roundCurrency(toDecimal(item.quantity).multiply(item.amount), "USD"))
        }, toDecimal(0))
        return {
            billed: invoiceIds.map(invoiceId => number(invoiceOf(invoiceId).invoiceTotal)),
            credited: invoiceIds.map(invoiceId => number(credited(invoiceId))),
            totals: settled.map(row => row.total),
            links: settled.map(row => invoiceIds.indexOf(row.creditForInvoiceId)),
            more,
            header: one("mantle.order.return.ReturnHeader", {returnId})
        }
    },
    then({billed, credited, totals, links, more, header}) {
        billed == [21.68, 38.33, 3]
        credited == billed
        totals == [35.34, 17.66, 5.01, 5]
        links == [-1, -1, 0, 1]
        more.includes("CREDIT_EXCEEDS_INVOICE")
        header.statusId == "ReturnCompleted"
    }
})

// The parts of a line and of its discount or charge are rounded apart, so a credit takes the cents its invoice billed.
feature("what an invoice billed of a line with a discount or a charge is credited to the cent, however it was billed", {
    when() {
        // each return received and settled on its own: its credit, and the amount of the discount or charge on it
        const credits = (orderId, productId, ...returns) => returns.map(quantity => {
            const returnId = returned(orderId, {[productId]: quantity})
            const under = rows("mantle.order.return.ReturnItem", {returnId}).find(row => row.parentItemSeqId)
            receive(returnId, productId, quantity)
            return [settle(returnId, productId).total, number(under.returnPrice)]
        })
        const result = (orderId, invoiceIds, ...back) =>
            [invoiceIds.map(invoiceId => number(invoiceOf(invoiceId).invoiceTotal)), credits(orderId, ...back)]
        // billed one by one, the first beside another line, so that its invoice has room for more
        const three = sale([[whole, 3, 10], [piece, 1, 100]], 0.5)
        const single = [{[whole]: 1, [piece]: 1}, {[whole]: 1}, {[whole]: 1}].map(pieces => ship(three, pieces))
        const box = sale([[piece, 1, 25, prefix + "_bx4"]], -2.063)
        const boxed = [3, 1].map(quantity => ship(box, {[piece]: quantity}))
        // all shipped before the first is billed, the largest part last
        const five = sale([[whole, 5, 59.99]], 0.97)
        const [large, ...small] = [3, 1, 1].map(quantity => picked(five, {[whole]: quantity}))
        const last = [...small, large].map(shipmentId => ship(five, null, shipmentId))
        return {three: result(three, single, whole, 2), box: result(box, boxed, piece, 4), five: result(five, last, whole, 1, 1)}
    },
    then({three, box, five}) {
        three == [[109.83, 9.84, 9.83], [[19.67, -0.33]]]
        box == [[20.3, 6.76], [[27.06, 2.06]]]
        five == [[59.8, 59.79, 179.39], [[59.8, -0.19], [59.79, -0.19]]]
    }
})

// two with 1.00 off beside another line: one credited, that credit cancelled and made again, then the other
feature("a cancelled credit is taken off what the return's items were responded with, so the next return has its own share", {
    when() {
        const orderId = sale([[whole, 2, 10], [piece, 1, 100]], 1)
        ship(orderId, {[whole]: 2, [piece]: 1})
        const first = returned(orderId, {[whole]: 1})
        receive(first, whole, 1)
        const totals = [settle(first, whole).total]
        const responded = () => rows("mantle.order.return.ReturnItem", {returnId: first}).sort((a, b) => (a.returnItemSeqId < b.returnItemSeqId ? -1 : 1))
            .map(row => row.responseAmount == null ? null : number(row.responseAmount))
        svc("mantle.account.InvoiceServices.cancel#Invoice", {invoiceId: billings(first)[0].invoiceId})
        const cancelled = responded()
        totals.push(settle(first, whole).total)
        const second = returned(orderId, {[whole]: 1})
        receive(second, whole, 1)
        totals.push(settle(second, whole).total)
        const again = responded()
        // of an item given 8.00 for its 10.00, the cancelled credit leaves nothing, not 2.00 less
        svc("update#mantle.order.return.ReturnItem", {returnId: first, returnItemSeqId: returnSeq(first, whole), responseAmount: 8})
        const {invoiceId} = billings(first).find(row => !toDecimal(row.quantity).isZero())
        svc("mantle.account.InvoiceServices.cancel#Invoice", {invoiceId})
        return {totals, cancelled, again, given: responded()}
    },
    then({totals, cancelled, again, given}) {
        totals == [9.5, 9.5, 9.5]
        cancelled == [null, null]
        again == [10, -0.5]
        given == [null, null]
    }
})

// The response of an item settled in part, or with one of its credits cancelled, is of a part of it.
feature("the last piece returned has its own share of a charge and a discount, while the rest is settled in part or a credit of it is cancelled", {
    when() {
        // four at 100.00 with a charge of 33.00 and a discount of 40.00: 98.25 each
        const last = cancelled => {
            const orderId = sale([[whole, 4, 100]], 40)
            svc("create#mantle.order.OrderItem", {orderId, orderPartSeqId: "01", parentItemSeqId: itemSeq(orderId, whole),
                itemTypeEnumId: "ItemMiscCharge", quantity: 1, unitAmount: 33})
            ship(orderId, {[whole]: 4})
            const first = returned(orderId, {[whole]: 3})
            receive(first, whole, 3)
            const totals = [settle(first, whole, 2).total],
                rest = () => totals.push(settle(first, whole).total)
            const [{invoiceId}] = billings(first)
            if (cancelled) {
                rest()
                svc("mantle.account.InvoiceServices.cancel#Invoice", {invoiceId})
            }
            const second = returned(orderId, {[whole]: 1})
            receive(second, whole, 1)
            totals.push(settle(second, whole).total)
            if (!cancelled) rest()
            return totals
        }
        return {inPart: last(false), cancelled: last(true)}
    },
    then({inPart, cancelled}) {
        inPart == [196.5, 98.25, 98.25]
        cancelled == [196.5, 98.25, 98.25]
    }
})
// two of three received, one of them credited, and the third closed: four at 100.00 with a charge of 33.00
feature("a return closed short is credited with the share of a charge that goes with what was received", {
    when() {
        const orderId = sale([[whole, 4, 100]], -33)
        ship(orderId, {[whole]: 4})
        const first = returned(orderId, {[whole]: 3})
        receive(first, whole, 2)
        const totals = [settle(first, whole, 1).total]
        svc("mantle.order.ReturnPolicyServices.close#ReturnRemainder", {returnId: first, reason: "Spec"})
        totals.push(settle(first, whole).total)
        const second = returned(orderId, {[whole]: 2})
        receive(second, whole, 2)
        totals.push(settle(second, whole).total)
        return {totals}
    },
    then({totals}) {
        totals == [108.25, 108.25, 216.5]
    }
})
feature("an item's quantity is not set to zero nor below what came back, and its discount follows it down and up", {
    when() {
        const orderId = sale([[whole, 4, 100]], 40)
        ship(orderId, {[whole]: 4})
        const {returnId} = svc(R + "create#ReturnFromOrder", {orderId, orderPartSeqId: "01"})
        svc(R + "add#OrderItemToReturn", {returnId, orderId, orderItemSeqId: itemSeq(orderId, whole), returnQuantity: 3,
            returnReasonEnumId: "RrsnDefective", returnResponseEnumId: "RrspCredit"})
        const change = returnQuantity => {
            try {
                svc(R + "update#ReturnItem", {returnId, returnItemSeqId: returnSeq(returnId, whole), returnQuantity})
                return "changed"
            } catch (error) {
                ec.message.clearAll()
                return String(error.message).match(/QUANTITY_[A-Z_]+/)?.[0] ?? String(error.message)
            }
        }
        const answers = [change(0), change(2), change(3)]
        svc(R + "approve#Return", {returnId})
        receive(returnId, whole, 3)
        answers.push(change(1))
        return {answers, total: settle(returnId, whole).total}
    },
    then({answers, total}) {
        answers == ["QUANTITY_INVALID", "changed", "changed", "QUANTITY_BELOW_RECEIVED"]
        total == 270
    }
})

feature("freight is returned by the amounts given for it, up to what was billed", {
    when() {
        const orderId = sale([[whole, 1, 10]])
        const {orderItemSeqId} = svc("create#mantle.order.OrderItem", {orderId, orderPartSeqId: "01",
            itemTypeEnumId: "ItemShipping", quantity: 1, unitAmount: 50})
        ship(orderId, {[whole]: 1})
        const {returnId} = svc(R + "create#ReturnFromOrder", {orderId, orderPartSeqId: "01"})
        const freight = responseAmount => ({returnId, orderId, orderItemSeqId, returnQuantity: 1, responseAmount,
            returnReasonEnumId: "RrsnDefective", returnResponseEnumId: "RrspCredit"})
        for (const amount of [20, 30]) svc(R + "add#OrderItemToReturn", freight(amount))
        return {more: helper().rejected(R + "add#OrderItemToReturn", freight(1))}
    },
    then({more}) {
        more.includes("already returned 50.00")
    }
})
// three boxes of twelve with 34 pieces shipped are 2.833333 boxes, and a kilogram of three 2.204622 pounds
feature("all that was shipped of a line in another unit comes back, also when the rest of the line is cancelled", {
    when() {
        const boxes = sale([[piece, 3, 60, prefix + "_bx12"]])
        ship(boxes, {[piece]: 34})
        svc("mantle.order.SalesOrderServices.cancel#SalesOrderRemainder", {orderId: boxes,
            orderRevision: one("mantle.order.OrderHeader", {orderId: boxes}).orderRevision})
        // all at once, and that return cancelled
        svc("mantle.order.ReturnPolicyServices.cancel#CustomerReturn", {returnId: returned(boxes, {[piece]: 34}), reason: "Spec"})
        const totals = [33, 1].map(quantity => {
            const returnId = returned(boxes, {[piece]: quantity})
            receive(returnId, piece, quantity)
            return settle(returnId, piece).total
        })
        const kilos = sale([[piece, 3, 10, prefix + "_bx2.2046226"]])
        ship(kilos, {[piece]: 2.204622})
        const {outcome} = svc("mantle.order.ReturnPolicyServices.evaluate#ReturnPolicy", {orderId: kilos,
            lineList: [{orderItemSeqId: itemSeq(kilos, piece), quantity: 2.204622}]})
        const kiloReturn = returned(kilos, {[piece]: 2.204622})
        const stockOf = quantity => ec.resource.script("component://mr-mantle/service/mantle/order/LineUnits.js")
            .of({productId: piece, quantityUomId: prefix + "_bx2.2046226", quantity}).stockQuantity
        return {totals, outcome, kilos: rows("mantle.order.return.ReturnItem", {returnId: kiloReturn}), kilo: number(stockOf(1))}
    },
    then({totals, outcome, kilos, kilo}) {
        totals == [165, 5]
        outcome == "ManualReview"
        kilos.length == 1
        kilo == 2.204623
    }
})
