// Return receipt and settlement (design-accounting §14 ReturnDetail, D11; design-warehouse WH-RETURN): Warehouse's
// receive#ReturnItems records what arrived without responding, and settle#Return credits, refunds or replaces what was
// received, within cumulative caps, after a preview whose version it must be given. A customer return responds through
// Mantle's process#ReturnItemResponses; a supplier return makes supplier credit memos linked to the bills (F35).
const lib = ec.resource.script("component://mr-mantle/service/mantle/account/InvoiceWorkflowLib.js")
const guard = ec.resource.script("component://mr-mantle/service/mantle/ledger/PostingGuard.js")
const {find, one, rows, call, denied, has, hash} = lib
const lineUnits = ec.resource.script("component://mr-mantle/service/mantle/order/LineUnits.js")
const adjustmentItems = ec.resource.script("component://mr-mantle/service/mantle/order/ReturnAdjustments.js")
const entityLib = lib.entityLib
const RH = "mantle.order.return.ReturnHeader"
const RI = "mantle.order.return.ReturnItem"
const RIB = "mantle.order.return.ReturnItemBilling"
const OIB = "mantle.order.OrderItemBilling"
const AR = "mantle.product.receipt.AssetReceipt"
const INV = "mantle.account.invoice.Invoice"
const PAY = "mantle.account.payment.Payment"
const settledStatuses = ["ReturnCreated", "ReturnRequested", "ReturnCancelled"]
const supplierEligibleStatuses = ["ReturnShipped", "ReturnReceived", "ReturnManResp", "ReturnCompleted"]
const receivableStatuses = ["ReturnApproved", "ReturnShipped", "ReturnReceived"]
const customerResponseIds = ["RrspCredit", "RrspRefund", "RrspReplace"]
const responseNames = {RrspCredit: "Credit", RrspRefund: "Refund", RrspReplace: "Replace", RrspManual: "Manual response"}
const doneRefundStatuses = ["PmntDelivered", "PmntConfirmed", "PmntCancelled", "PmntVoid", "PmntDeclined"]
const {dec} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const zero = () => toDecimal(0)
const min = (a, b) => (a.compare(b) <= 0 ? a : b)
const positive = value => (value.compare(0) > 0 ? value : zero())
const sum = (list, field) => list.reduce((total, row) => total.add(row[field] ?? 0), zero())
const quantityText = value => ec.l10n.format(dec(value), "#,##0.###")

// A refusal under the design's result codes: missing authority or organization is FORBIDDEN.
function forbidden(test) {
    try {
        return test()
    } catch (error) {
        const code = entityLib.reasonCode(error)
        if (["PERMISSION_DENIED", "ORGANIZATION_DENIED", "ORGANIZATION_REQUIRED"].includes(code))
            denied("FORBIDDEN", String(error.message).replace(/^[A-Z_]+: /, ""))
        throw error
    }
}
// Billing links whose invoice still stands (a cancelled credit frees its quantity).
function standing(billings) {
    const invoiceIds = [...new Set(billings.map(row => row.invoiceId))]
    if (!invoiceIds.length) return []
    const cancelled = new Set(
        Array.from(find(INV).condition("invoiceId", "in", invoiceIds).condition("statusId", "InvoiceCancelled").list()).map(
            row => row.invoiceId
        )
    )
    return billings.filter(row => !cancelled.has(row.invoiceId))
}

// ---- receipt (WarehouseTaskServices.receive#ReturnItems, and Mantle's own receipt under the flag)

// An item's received quantity, and its status once all it authorizes arrived (ReturnManResp for a manual response); its
// non-product children (adjustments) follow it, prorated.
function recordReceived(item, received) {
    const full = received.compare(dec(item.returnQuantity)) >= 0
    const manual = item.returnResponseEnumId === "RrspManual" && !item.responseDate
    const statusId = full && receivableStatuses.includes(item.statusId) ? "ReturnReceived" : item.statusId
    call("update#" + RI, {
        returnId: item.returnId,
        returnItemSeqId: item.returnItemSeqId,
        receivedQuantity: received,
        statusId
    })
    if (full && manual && statusId === "ReturnReceived")
        call("update#" + RI, {returnId: item.returnId, returnItemSeqId: item.returnItemSeqId, statusId: "ReturnManResp"})
    const ratio = dec(item.returnQuantity).isZero()
        ? toDecimal(1)
        : min(toDecimal(1), received.divide(dec(item.returnQuantity)).setScale(6, "HALF_UP"))
    for (const child of rows(RI, {returnId: item.returnId, parentItemSeqId: item.returnItemSeqId})) {
        if (!receivableStatuses.includes(child.statusId)) continue
        call("update#" + RI, {
            returnId: child.returnId,
            returnItemSeqId: child.returnItemSeqId,
            receivedQuantity: dec(child.returnQuantity ?? 1).multiply(ratio),
            statusId: full ? "ReturnReceived" : child.statusId
        })
    }
    return {
        returnId: item.returnId,
        returnItemSeqId: item.returnItemSeqId,
        receivedQuantity: received,
        statusId: full && statusId === "ReturnReceived" ? (manual ? "ReturnManResp" : "ReturnReceived") : statusId
    }
}
function headerReceived(returnId) {
    call("mantle.order.ReturnServices.checkUpdate#ReturnHeaderStatus", {
        returnId,
        statusId: "ReturnReceived",
        itemStatusIds: ["ReturnReceived", "ReturnManResp", "ReturnCompleted", "ReturnCancelled"]
    })
    call("mantle.order.ReturnServices.checkUpdate#ReturnHeaderStatus", {
        returnId,
        statusId: "ReturnManResp",
        itemStatusIds: ["ReturnReceived", "ReturnManResp", "ReturnCancelled"]
    })
}
// Under returnSettlementRequired, a return shipment received through Mantle's own services (receive#ShipmentProduct and
// deliver#Shipment, as a SimpleScreens receipt does) sets each item's received quantity to what its receipts hold,
// accepted and rejected, and processes no response. What receive#ReturnItems already recorded is not counted again. A return of
// an organization without it, on the same shipment, is receive#ReturnShipmentItems' to record. A return of another organization,
// which the receiver does not find, is recorded as the system once they may deliver the shipment, as it does there.
function syncReceived(p) {
    const shipment = one("mantle.shipment.Shipment", {shipmentId: p.shipmentId})
    if (!["ShpTpSalesReturn", "ShpTpPurchaseReturn"].includes(shipment?.shipmentTypeEnumId)) return {syncedItems: []}
    const settles = {}
    const owned = {}
    function forOwner(returnId, record) {
        owned[returnId] ??= !ec.user.userId || !!ec.entity.find(RH).condition({returnId}).one()
        if (owned[returnId]) return record()
        ec.resource.script("component://mr-mantle/service/mantle/shipment/ShipmentRecords.js").requirePersonShip(p.shipmentId)
        return ec.artifactExecution.runAsSystem(record)
    }
    const keys = [
        ...new Set(
            rows("mantle.shipment.ShipmentItemSource", {shipmentId: p.shipmentId})
                .filter(row => row.returnId && row.returnItemSeqId)
                .map(row => row.returnId + ":" + row.returnItemSeqId)
        )
    ].sort()
    const touched = new Set()
    const syncedItems = []
    for (const key of keys) {
        const [returnId, returnItemSeqId] = key.split(":")
        settles[returnId] ??= !!call("mantle.order.ReturnServices.get#ReturnSettlementMode", {returnId}).settlementRequired
        if (!settles[returnId]) continue
        const item = find(RI, {returnId, returnItemSeqId}).forUpdate(true).one()
        if (!item || !receivableStatuses.includes(item.statusId)) continue
        const receipts = rows(AR, {returnId, returnItemSeqId})
        const received = min(sum(receipts, "quantityAccepted").add(sum(receipts, "quantityRejected")), dec(item.returnQuantity))
        if (received.compare(dec(item.receivedQuantity)) <= 0) continue
        syncedItems.push(forOwner(returnId, () => recordReceived(item, received)))
        touched.add(returnId)
    }
    for (const returnId of touched) forOwner(returnId, () => headerReceived(returnId))
    return {syncedItems}
}

function receive(p) {
    if (!has("STOCK_RECEIVE")) denied("PERMISSION_DENIED", "Stock receive authority is required")
    const shipment = find("mantle.shipment.Shipment", {shipmentId: p.shipmentId}).forUpdate(true).one()
    if (!shipment) denied("SHIPMENT_UNAVAILABLE", "Shipment is not available")
    if (shipment.shipmentTypeEnumId !== "ShpTpSalesReturn")
        denied("RETURN_SHIPMENT_REQUIRED", "Shipment " + p.shipmentId + " is not a customer return")
    if (shipment.statusId === "ShipCancelled") denied("SHIPMENT_CANCELLED", "Shipment " + p.shipmentId + " is cancelled")
    lib.organization(shipment.toPartyId, null)
    const lines = Array.from(p.itemList || [])
    if (!lines.length) denied("RETURN_LINES_REQUIRED", "Enter what was received")
    const sources = rows("mantle.shipment.ShipmentItemSource", {shipmentId: p.shipmentId})
    let facilityId = p.facilityId
    if (!facilityId) {
        const segment = find("mantle.shipment.ShipmentRouteSegment", {shipmentId: p.shipmentId})
            .orderBy("-shipmentRouteSegmentSeqId")
            .one()
        facilityId = segment?.destinationFacilityId
    }
    if (!facilityId) denied("FACILITY_REQUIRED", "Choose the receiving facility")
    const touched = new Set()
    const receivedItems = []
    // lock order: return, then item
    lines.sort((a, b) => (a.returnId + ":" + a.returnItemSeqId).localeCompare(b.returnId + ":" + b.returnItemSeqId))
    for (const line of lines) {
        const source = sources.find(row => row.returnId === line.returnId && row.returnItemSeqId === line.returnItemSeqId)
        if (!source)
            denied("RETURN_ITEM_NOT_ON_SHIPMENT", "Return item " + line.returnId + ":" + line.returnItemSeqId + " is not on it")
        if (!touched.has(line.returnId)) {
            const mode = call("mantle.order.ReturnServices.get#ReturnSettlementMode", {returnId: line.returnId})
            if (!mode.settlementRequired)
                denied("RETURN_SETTLEMENT_OFF", "This organization receives returns when the return shipment is delivered")
        }
        find(RH, {returnId: line.returnId}).forUpdate(true).one()
        const item = find(RI, {returnId: line.returnId, returnItemSeqId: line.returnItemSeqId}).forUpdate(true).one()
        if (!receivableStatuses.includes(item.statusId))
            denied("RETURN_ITEM_CLOSED", "Return item " + line.returnItemSeqId + " is not open for receipt")
        const accepted = dec(line.quantityAccepted)
        const rejected = dec(line.quantityRejected)
        if (accepted.compare(0) < 0 || rejected.compare(0) < 0 || accepted.add(rejected).compare(0) <= 0)
            denied("QUANTITY_INVALID", "Enter the quantity accepted or rejected")
        const received = dec(item.receivedQuantity).add(accepted).add(rejected)
        if (received.compare(dec(item.returnQuantity)) > 0)
            denied(
                "RECEIPT_EXCEEDS_RETURN",
                "Return item " +
                    line.returnItemSeqId +
                    " authorizes " +
                    quantityText(item.returnQuantity) +
                    ", " +
                    quantityText(item.receivedQuantity) +
                    " already received"
            )
        const assetReceiptIds = []
        if (accepted.compare(0) > 0) {
            const out = call("mantle.product.AssetServices.receive#Asset", {
                productId: item.productId,
                facilityId,
                quantity: accepted,
                quantityRejected: rejected,
                rejectionReasonEnumId: line.rejectionReasonEnumId,
                statusId: line.statusId || item.inventoryStatusId || "AstOnHold",
                lotNumber: line.lotNumber,
                // the Warehouse return receipt's quarantine location and identity (impl-warehouse P14, ReturnStock.js)
                locationSeqId: line.locationSeqId || null,
                lotId: line.lotId || null,
                serialNumber: line.serialNumber || null,
                expirationDate: line.expirationDate || null,
                shipmentId: p.shipmentId,
                shipmentItemSourceId: source.shipmentItemSourceId,
                orderId: source.orderId,
                orderItemSeqId: source.orderItemSeqId,
                returnId: item.returnId,
                returnItemSeqId: item.returnItemSeqId
            })
            if (out.assetReceiptId) assetReceiptIds.push(out.assetReceiptId)
        } else {
            // units rejected at the dock are received without stock, so post#AssetReceipt posts nothing
            const out = call("create#" + AR, {
                productId: item.productId,
                shipmentId: p.shipmentId,
                shipmentItemSourceId: source.shipmentItemSourceId,
                returnId: item.returnId,
                returnItemSeqId: item.returnItemSeqId,
                receivedByUserId: ec.user.userId,
                receivedDate: ec.user.nowTimestamp,
                quantityAccepted: zero(),
                quantityRejected: rejected,
                rejectionReasonEnumId: line.rejectionReasonEnumId
            })
            assetReceiptIds.push(out.assetReceiptId)
        }
        // the source's quantity still to handle
        const handled = sum(rows(AR, {shipmentItemSourceId: source.shipmentItemSourceId}), "quantityAccepted").add(
            sum(rows(AR, {shipmentItemSourceId: source.shipmentItemSourceId}), "quantityRejected")
        )
        const notHandled = positive(dec(source.quantity).subtract(handled))
        call("update#mantle.shipment.ShipmentItemSource", {
            shipmentItemSourceId: source.shipmentItemSourceId,
            quantityNotHandled: notHandled,
            statusId: notHandled.isZero() ? "SisReceived" : source.statusId
        })

        touched.add(item.returnId)
        receivedItems.push(Object.assign(recordReceived(item, received), {assetReceiptIds}))
    }
    for (const returnId of touched) headerReceived(returnId)
    const open = rows("mantle.shipment.ShipmentItemSource", {shipmentId: p.shipmentId}).filter(
        row => row.statusId !== "SisReceived" && dec(row.quantityNotHandled ?? row.quantity).compare(0) > 0
    )
    const shipmentDelivered = !open.length && shipment.statusId !== "ShipDelivered"
    if (shipmentDelivered) call("mantle.shipment.ShipmentServices.deliver#Shipment", {shipmentId: p.shipmentId})
    return {receivedItems, shipmentDelivered}
}

// ---- settlement plan

// The return, its organization and side, with the reader's or writer's authority checked.
function returnScope(p, lock) {
    const header = lock ? find(RH, {returnId: p.returnId}).forUpdate(true).one() : one(RH, {returnId: p.returnId})
    if (!header) denied("RETURN_UNAVAILABLE", "Return is not available")
    const mode = call("mantle.order.ReturnServices.get#ReturnSettlementMode", {returnId: p.returnId})
    const supplierReturn = !!mode.supplierReturn
    const organizationPartyId = mode.organizationPartyId
    forbidden(() => lib.organization(organizationPartyId, null, lock))
    const reads = supplierReturn
        ? ["PAYABLE_VIEW", "PAYABLE_EDIT", "ACCOUNTING_VIEW", "ACCOUNTING_ADMIN"]
        : ["RECEIVABLE_VIEW", "RECEIVABLE_EDIT", "ACCOUNTING_VIEW", "ACCOUNTING_ADMIN"]
    if (!reads.some(permission => has(permission)) && !lib.access.systemAdmin())
        denied("FORBIDDEN", "Return settlement authority is required")
    const counterpartyId = supplierReturn ? header.vendorPartyId : header.customerPartyId
    return {header, supplierReturn, organizationPartyId, counterpartyId, settlementRequired: !!mode.settlementRequired}
}
// The order line's billing on the side's invoices (sales invoices from the organization to the return's customer, bills to it
// from the return's supplier), not cancelled, in the order they billed it.
function billingsOf(orderId, orderItemSeqId, scope) {
    if (!orderId) return []
    const billings = rows(OIB, {orderId, orderItemSeqId})
    const invoiceIds = [...new Set(billings.map(row => row.invoiceId))]
    if (!invoiceIds.length) return []
    const invoices = Object.fromEntries(
        Array.from(find(INV).condition("invoiceId", "in", invoiceIds).list()).map(row => [row.invoiceId, row])
    )
    const side = scope.supplierReturn ? "toPartyId" : "fromPartyId",
        otherSide = scope.supplierReturn ? "fromPartyId" : "toPartyId"
    // only billings to the return's own counterparty, or to the order part's bill-to (CustomerBillTo, a drop-ship or
    // marketplace store's) or from its bill-from (VendorBillFrom): a line billed to another party earns this return no
    // credit and no refund (SEC-BAP-93)
    const counterparties = new Set([scope.counterpartyId])
    const orderPartSeqId = one("mantle.order.OrderItem", {orderId, orderItemSeqId})?.orderPartSeqId
    if (orderPartSeqId)
        for (const row of rows("mantle.order.OrderPartParty", {
            orderId,
            orderPartSeqId,
            roleTypeId: scope.supplierReturn ? "VendorBillFrom" : "CustomerBillTo"
        }))
            counterparties.add(row.partyId)
    const order = row => String(row.orderItemBillingId).padStart(40, "0")
    return billings.sort((a, b) => (order(a) < order(b) ? -1 : 1)).filter(row => {
        const invoice = invoices[row.invoiceId]
        return (
            invoice &&
            invoice.statusId !== "InvoiceCancelled" &&
            invoice[side] === scope.organizationPartyId &&
            counterparties.has(invoice[otherSide]) &&
            !invoice.creditForInvoiceId &&
            !["InvoiceReturn", "InvoiceCreditMemo"].includes(invoice.invoiceTypeEnumId)
        )
    })
}
// What every return of the side credited of an order line, in the line's unit: its items' standing billing links.
function creditsOf(orderId, orderItemSeqId, scope) {
    if (!orderId) return []
    const items = rows(RI, {orderId, orderItemSeqId})
    if (!items.length) return []
    const headers = Object.fromEntries(
        Array.from(
            find(RH)
                .condition("returnId", "in", [...new Set(items.map(row => row.returnId))])
                .list()
        ).map(row => [row.returnId, row])
    )
    const keys = new Set(
        items
            .filter(row => {
                const header = headers[row.returnId]
                return (
                    header &&
                    header.statusId !== "ReturnCancelled" &&
                    (scope.supplierReturn ? header.customerPartyId : header.vendorPartyId) === scope.organizationPartyId
                )
            })
            .map(row => row.returnId + ":" + row.returnItemSeqId)
    )
    const billings = Array.from(
        find(RIB)
            .condition("returnId", "in", [...new Set(items.map(row => row.returnId))])
            .list()
    ).filter(row => keys.has(row.returnId + ":" + row.returnItemSeqId))
    return standing(billings)
}
// How what came back (in stock units) is credited: {share, quantity, amount} in the order line's unit at its price, counted
// from what stands credited of the line's returns, so its parts come to the credit of the whole (LineUnits.js); stands is
// what stands with it.
function creditOf(units, credited, quantity, price, currencyUomId) {
    if (!units.converted) return {share: quantity, quantity, amount: price}
    return units.bill(credited, units.after(credited.quantity, quantity), price, currencyUomId)
}
// The invoice lines that billed an order line (billingsOf), each with what it billed and what stands credited of it. A
// credit counts with the invoice line it names; one that names none, or more than its line billed, with the others.
function originalsOf(units, billings, credits, currencyUomId) {
    const originals = []
    for (const row of billings.filter(link => !dec(link.quantity).isZero())) {
        const known = originals.find(line => line.invoiceId === row.invoiceId && line.invoiceItemSeqId === row.invoiceItemSeqId)
        if (known) known.links.push(row)
        else originals.push({invoiceId: row.invoiceId, invoiceItemSeqId: row.invoiceItemSeqId, links: [row], credits: []})
    }
    const names = (row, line) => row.originalInvoiceId === line.invoiceId &&
        (!row.originalInvoiceItemSeqId || row.originalInvoiceItemSeqId === line.invoiceItemSeqId)
    for (const line of originals) {
        const billed = units.standing(line.links, currencyUomId, true)
        line.quantity = billed.quantity
        line.price = averagePrice(line.links.map(row => ({share: dec(row.quantity), price: row.amount})))
        // what the invoice line came to beside its quantity at its price, which a credit of all of it gives back
        line.rounding = billed.money.subtract(billed.value)
    }
    const named = row => originals.some(line => names(row, line))
    for (const row of [...credits.filter(named), ...credits.filter(row => !named(row))]) {
        let left = dec(row.quantity),
            money = row.partAmount
        for (const line of [...originals.filter(own => names(row, own)), ...originals.filter(other => !names(row, other))]) {
            const taken = min(left, line.quantity.subtract(sum(line.credits, "quantity")))
            if (taken.compare(0) <= 0) continue
            // the last of it is what is left of its money
            const partAmount = money == null || taken.eq(left)
                ? money
                : ec.l10n.roundCurrency(taken.multiply(dec(row.amount)), currencyUomId)
            line.credits.push({quantity: taken, amount: row.amount, partAmount})
            left = left.subtract(taken)
            money = money == null ? null : dec(money).subtract(partAmount)
        }
    }
    return originals.map(({invoiceId, invoiceItemSeqId, quantity, price, rounding, credits: own}) =>
        ({invoiceId, invoiceItemSeqId, quantity, price, rounding, credited: units.standing(own, currencyUomId, true)}))
}
// The one price of the parts of a line, or their average.
function averagePrice(parts) {
    if (parts.every(part => dec(part.price).eq(dec(parts[0].price)))) return dec(parts[0].price)
    return parts.reduce((total, part) => total.add(part.share.multiply(dec(part.price))), zero())
        .divide(sum(parts, "share")).setScale(6, "HALF_UP")
}
// The credit of what came back (in stock units) over the invoice lines that billed its order line, each for no more than what
// is left of it and at no more than its price: a list of {share, quantity, amount} as creditOf() answers, with the price, the
// stock units and the invoice line of each, and the invoice lines as they stand after it. Null where they have less left.
function creditParts(units, originals, quantity, asked, currencyUomId) {
    const parts = []
    let left = quantity
    const after = originals.map(line => {
        const before = units.stock(line.credited.quantity),
            all = units.stock(line.quantity)
        if (units.covers(zero(), left) || units.covers(before, all)) return line
        const moved = min(left, all.subtract(before))
        const to = units.covers(before.add(moved), all) ? line.quantity : units.after(line.credited.quantity, moved)
        const price = min(line.price, asked)
        const shift = price.eq(line.price) ? line.rounding : zero()
        const from = Object.assign({}, line.credited, {value: line.credited.value.add(shift)})
        const {stands, ...credit} = units.bill(from, to, price, currencyUomId)
        stands.value = stands.value.subtract(shift)
        parts.push(Object.assign(credit, {
            price,
            stock: moved,
            originalInvoiceId: line.invoiceId,
            originalInvoiceItemSeqId: line.invoiceItemSeqId
        }))
        left = left.subtract(moved)
        return Object.assign({}, line, {credited: stands})
    })
    return units.covers(zero(), left) ? {parts, after} : null
}
const partMoney = (part, currencyUomId) =>
    ec.l10n.roundCurrency(dec(part.quantity).multiply(dec(part.amount)), currencyUomId)
const partsMoney = (parts, currencyUomId) =>
    parts.reduce((total, part) => total.add(partMoney(part, currencyUomId)), zero())
// An amount over the parts of a line, in proportion to their quantities.
function spread(amount, parts, currencyUomId) {
    const all = sum(parts, "share")
    let share = zero(),
        given = zero()
    return parts.map(part => {
        share = share.add(part.share)
        const own = ec.l10n.roundCurrency(amount.multiply(share).divide(all, 12, "HALF_UP"), currencyUomId).subtract(given)
        given = given.add(own)
        return own
    })
}
// What a billing link came to.
const linkMoney = (row, currencyUomId) => row.partAmount != null ? dec(row.partAmount) : partMoney(row, currencyUomId)
// The cents by which what so many invoices billed of an adjustment may differ from a credit's share of it: they are rounded apart.
const centsApart = (count, currencyUomId) => lineUnits.smallest(currencyUomId).multiply(Math.max(2, count))
// The credit of a line's adjustment (discount, charge, tax) over the invoices that billed the adjustment: with each part of
// the line's credit its share, as far as that part's invoice billed as much of it, and the rest where some of it is left.
// An invoice's share and a credit's may differ by a cent or two (centsApart). So the part that credits the last of an
// invoice's line (whole(invoiceId)) takes the last the invoice has of the adjustment, and what no invoice billed is left off:
// the credits of an invoice's line come to what it billed. A larger difference is no rounding and stays the return's, as does
// any of an adjustment that a person gave an amount for, on this return or another.
function adjustmentParts(child, amount, parts, scope, currencyUomId, given, whole) {
    const money = row => linkMoney(row, currencyUomId)
    const billed = []
    const lineOf = (invoiceId, invoiceItemSeqId = null) => {
        const known = billed.find(line => line.invoiceId === invoiceId)
        if (known) return known
        billed.push({invoiceId, invoiceItemSeqId, left: zero(), given: zero()})
        return billed[billed.length - 1]
    }
    for (const row of billingsOf(child.orderId, child.orderItemSeqId, scope)) {
        const line = lineOf(row.invoiceId, row.invoiceItemSeqId)
        line.left = line.left.add(money(row))
    }
    const known = billed.length > 0
    // of an amount, what a line has left
    const take = (line, wanted) => {
        const most = line && line.left.compare(0) === wanted.compare(0) ? line.left : zero()
        const taken = most.abs().compare(wanted.abs()) < 0 ? most : wanted
        if (line) line.left = line.left.subtract(taken)
        return taken
    }
    const key = child.orderId + ":" + child.orderItemSeqId
    for (const row of [...creditsOf(child.orderId, child.orderItemSeqId, scope), ...given.filter(own => own.key === key)]) {
        let left = money(row)
        if (row.originalInvoiceId) {
            const line = lineOf(row.originalInvoiceId)
            line.left = line.left.subtract(left)
        } else for (const line of billed) left = left.subtract(take(line, left))
    }
    const give = (line, wanted) => {
        const taken = take(line, wanted)
        if (line) line.given = line.given.add(taken)
        return wanted.subtract(taken)
    }
    const cents = adjustmentItems.everGiven(child) ? zero() : centsApart(billed.length, currencyUomId)
    const rounding = value => value.abs().compare(cents) <= 0
    let rest = zero()
    // all that is left: each invoice's own, also where a later one billed some of it back
    if (known && sum(billed, "left").eq(amount)) for (const line of billed) line.given = line.left
    else {
        spread(amount, parts, currencyUomId).forEach((wanted, index) => {
            const line = known ? billed.find(own => own.invoiceId === parts[index].originalInvoiceId) : lineOf(parts[index].originalInvoiceId)
            if (!known) line.given = line.given.add(wanted)
            else if (line && whole(line.invoiceId) && rounding(line.left.subtract(wanted))) give(line, line.left)
            else rest = rest.add(give(line, wanted))
        })
        for (const line of billed) rest = give(line, rest)
        if (billed.length && rounding(rest)) rest = zero()
    }
    // more than any invoice billed of it goes with the line, where the invoice's own total limits it
    if (!rest.isZero()) {
        const line = lineOf(parts[0].originalInvoiceId)
        line.given = line.given.add(rest)
    }
    const one = toDecimal(1)
    return billed.filter(line => !line.given.isZero()).map(line => ({
        share: one,
        quantity: one,
        amount: line.given,
        price: line.given,
        originalInvoiceId: line.invoiceId,
        originalInvoiceItemSeqId: line.invoiceItemSeqId
    }))
}
// The invoices that billed an order, of the return's sides.
function invoicesOf(orderIds, scope) {
    const ids = orderIds.flatMap(orderId =>
        rows("mantle.order.OrderItem", {orderId}).flatMap(line =>
            billingsOf(orderId, line.orderItemSeqId, scope).map(row => row.invoiceId)
        )
    )
    return [...new Set(ids)].sort()
}
// What keeps an invoice's total below its goods and charges: the discounts it billed that no credit has taken yet, less what
// credits, or this settlement's lines so far, have moved off it (fit).
function heldDown(invoiceId, orderIds, scope, given, lines) {
    const here = row => row.originalInvoiceId === invoiceId
    const money = list => list.reduce((total, row) => total.add(linkMoney(row, scope.header.currencyUomId)), zero())
    let held = zero()
    for (const orderId of orderIds)
        for (const line of rows("mantle.order.OrderItem", {orderId}).filter(row => !adjustmentItems.isProduct(row))) {
            const billed = money(billingsOf(orderId, line.orderItemSeqId, scope).filter(row => row.invoiceId === invoiceId))
            if (billed.compare(0) >= 0) continue
            const key = orderId + ":" + line.orderItemSeqId
            const left = billed.subtract(money([
                ...creditsOf(orderId, line.orderItemSeqId, scope).filter(here),
                ...given.filter(row => row.key === key && here(row))
            ]))
            if (left.compare(0) < 0) held = held.subtract(left)
        }
    const credited = standing(rows(RIB, {originalInvoiceId: invoiceId})).filter(row => dec(row.quantity).isZero())
    return held.add(sum([...credited, ...lines.flatMap(line => line.parts).filter(part => part.moved && here(part))], "amount"))
}
// The credits of an invoice come to no more than its total (CREDIT_EXCEEDS_INVOICE). An invoice may have billed more of a
// discount than goes with its goods: the order's own discount is billed whole on its first invoice. What a credit would take
// over such an invoice's total is moved to another invoice of the order that has as much left, as far as those discounts hold the
// first one down: an amount off the one and on the other, linked with a quantity of none. So the credit is what goes with what
// came back, and each invoice's credits come to its total once all of it is back.
// lines: {orderId, parts, adjustments} of each line of the settlement. A supplier's credits are one for each line and bill, so of
// each no more is moved than it comes to.
function fit(lines, given, scope) {
    const {currencyUomId} = scope.header
    const room = {}
    const roomOf = invoiceId => (room[invoiceId] = room[invoiceId] ||
        dec(one(INV, {invoiceId})?.invoiceTotal).subtract(lib.creditedTotal(invoiceId)))
    for (const line of lines)
        for (const [invoiceId, amount] of Object.entries(creditedBy(line, currencyUomId))) room[invoiceId] = roomOf(invoiceId).subtract(amount)
    const short = Object.keys(room).filter(invoiceId => room[invoiceId].compare(0) < 0)
    if (!short.length) return
    const orderIds = [...new Set(lines.map(line => line.orderId).filter(Boolean))]
    const others = invoicesOf(orderIds, scope)
    for (const from of short) {
        // the cents that several adjustments are rounded apart by are no more than that
        let most = heldDown(from, orderIds, scope, given, lines).add(centsApart(others.length, currencyUomId))
        // a charge added late may be on an invoice that its line is not on
        for (const line of lines.filter(row => dec(creditedBy(row, currencyUomId)[from]).compare(0) > 0))
            for (const to of others) {
                let amount = min(room[from].negate(), min(roomOf(to), most))
                if (scope.supplierReturn) amount = min(amount, dec(creditedBy(line, currencyUomId)[from]))
                if (to === from || amount.compare(0) <= 0) continue
                move(line.parts, from, to, amount)
                room[from] = room[from].add(amount)
                room[to] = room[to].subtract(amount)
                most = most.subtract(amount)
            }
    }
}
// The draft that a credit would take a discount back from, with what to do, or null: a discount added late, billed with no goods to
// take it off, is not given yet, and the draft is not cancelled any more once it is credited.
function draftInTheWay(lines, currencyUomId) {
    const taken = {}
    for (const line of lines)
        for (const [invoiceId, amount] of Object.entries(creditedBy(line, currencyUomId))) taken[invoiceId] = dec(taken[invoiceId]).add(amount)
    const draft = Object.keys(taken).filter(invoiceId => taken[invoiceId].compare(0) < 0).sort()
        .map(invoiceId => one(INV, {invoiceId})).find(row => lib.draftStatuses.includes(row?.statusId))
    return draft
        ? "Invoice " + draft.invoiceId + " is a draft of " + ec.l10n.formatCurrency(draft.invoiceTotal ?? 0, draft.currencyUomId) +
            " with a discount of what comes back. Cancel it, or issue it with more to bill, then settle the return"
        : null
}
// What a line's credit comes to on each invoice, its adjustments and what is moved in.
function creditedBy({parts, adjustments}, currencyUomId) {
    const all = {}
    for (const part of [...parts, ...adjustments.flatMap(row => row.parts)])
        all[part.originalInvoiceId] = dec(all[part.originalInvoiceId]).add(partMoney(part, currencyUomId))
    return all
}
// Some of a credit moved from one invoice to another.
function move(parts, from, to, amount) {
    const none = zero(),
        one = toDecimal(1)
    for (const [originalInvoiceId, change] of [[from, amount.negate()], [to, amount]])
        parts.push({
            moved: true,
            share: none,
            stock: none,
            quantity: one,
            amount: change,
            price: change,
            originalInvoiceId,
            originalInvoiceItemSeqId: null
        })
}
// The credit of an amount of an order line that is no product, as freight, over the invoices that billed the line, or null where
// they have less left of it. Its parts share the quantity, which the amount is not counted by.
function amountParts(item, quantity, amount, scope, currencyUomId, given) {
    const parts = adjustmentParts(item, amount, [{share: toDecimal(1), originalInvoiceId: null}], scope, currencyUomId, given, () => false)
    if (parts.some(part => !part.originalInvoiceId) || !partsMoney(parts, currencyUomId).eq(amount)) return null
    let share = quantity
    return parts.map((part, index) => {
        const own = index === parts.length - 1
            ? share
            : quantity.multiply(part.amount).divide(amount, 6, "HALF_UP")
        share = share.subtract(own)
        return Object.assign({}, part, {share: own, partAmount: part.amount, stock: own})
    })
}
// The adjustments of a return's items that this settlement answers with a response, by item: the return's own rows, or for the items
// of workedOut() as they are worked out now, one item after the other.
function adjustmentsOf(items, itemRows, responses, allItems) {
    const found = {},
        before = []
    const working = items.filter(item =>
        workedOut(item, itemRows.find(row => row.returnItemSeqId === item.returnItemSeqId), responses[item.returnItemSeqId]))
    for (const item of items) {
        const {returnItemSeqId} = item
        const at = working.indexOf(item)
        found[returnItemSeqId] = at < 0
            ? allItems.filter(own => own.parentItemSeqId === returnItemSeqId && own.statusId !== "ReturnCancelled" &&
                !adjustmentItems.unbilled(own))
            : adjustmentItems.currentOf(asked(item, responses[returnItemSeqId]), {before: [...before], after: working.slice(at + 1), settling: true}).rows
        if (at >= 0 && responses[returnItemSeqId] !== "RrspReplace") before.push({item, rows: found[returnItemSeqId]})
    }
    return found
}
const asked = (item, returnResponseEnumId) => Object.assign(entityLib.map(item), {returnResponseEnumId})
// Before its first credit the adjustments of an item are worked out by what is billed and credited now: a bill may have come after the
// goods were sent back, a draft with a late discount may have been cancelled since the return was raised, and an item that was to be
// replaced and is credited after all has none. Those of an item credited in part stay, as its credits were made by them, but for one
// whose bill is gone (unbilled).
const workedOut = (item, {creditedQuantity}, response) =>
    !!response && creditedQuantity.isZero() && item.statusId !== "ReturnCancelled"
// What a line's credit would be below nothing on a bill, as a discount that a bill of other goods billed, is moved to the bill with
// the most of it: a supplier credit is above nothing.
function aboveNothing(line, currencyUomId) {
    for (const invoiceId of Object.keys(creditedBy(line, currencyUomId)).sort()) {
        const all = creditedBy(line, currencyUomId)
        const most = Object.keys(all).sort().reduce((a, b) => (all[b].compare(all[a]) > 0 ? b : a))
        if (all[invoiceId].compare(0) < 0 && all[most].compare(0) > 0)
            move(line.parts, most, invoiceId, min(all[invoiceId].negate(), all[most]))
    }
}
// A supplier credit is one for each bill, a line's adjustments and what is moved between bills netted into it: the bills of a
// line's credit, [{originalInvoiceId, total, parts, stock, adjustments}], each with what comes to it.
function billsOf(line, currencyUomId) {
    return Object.entries(creditedBy(line, currencyUomId)).map(([originalInvoiceId, total]) => {
        const here = part => part.originalInvoiceId === originalInvoiceId
        const parts = line.parts.filter(here)
        return {
            originalInvoiceId,
            total,
            parts,
            stock: sum(parts, "stock"),
            adjustments: line.adjustments.flatMap(({child, parts: own}) => own.filter(here).map(part => ({child, part})))
        }
    })
}
// The same for a customer return's item responded to with no settlement (respond#ReturnItems), in one part; but in one for each
// invoice line at a price finer than the currency, where several billed it, as each of them was rounded apart.
function creditFor(header, item, orderItem, quantity, price) {
    const units = lineUnits.of(item.parentItemSeqId ? null : orderItem)
    const scope = {supplierReturn: false, organizationPartyId: header.vendorPartyId}
    if (item.parentItemSeqId || !orderItem || !adjustmentItems.isProduct(orderItem)) return [creditOf(units, null, quantity, price)]
    const {currencyUomId} = header,
        credits = creditsOf(item.orderId, item.orderItemSeqId, scope)
    if (!units.converted && !ec.l10n.roundCurrency(dec(price), currencyUomId).eq(dec(price))) {
        const billings = billingsOf(item.orderId, item.orderItemSeqId, Object.assign({counterpartyId: header.customerPartyId}, scope))
        const originals = originalsOf(units, billings, credits, currencyUomId)
        const credit = originals.length > 1 && originals.every(line => line.price.eq(dec(price))) &&
            creditParts(units, originals, quantity, dec(price), currencyUomId)
        if (credit) return credit.parts
    }
    const credited = units.standing(credits, currencyUomId, true)
    const {stands, ...credit} = units.bill(credited, units.after(credited.quantity, quantity), price, currencyUomId)
    return [units.converted ? Object.assign(credit, {quantityUomId: orderItem.quantityUomId}) : credit]
}
// The receipt a settled line links: the customer's latest receipt of the item, or the supplier receipt of the order line.
function receiptOf(item, scope) {
    const query = scope.supplierReturn
        ? item.orderId
            ? find(AR, {orderId: item.orderId, orderItemSeqId: item.orderItemSeqId})
            : null
        : find(AR, {returnId: item.returnId, returnItemSeqId: item.returnItemSeqId})
    return query ? query.orderBy("-receivedDate").orderBy("-assetReceiptId").one() : null
}
// The original payments a customer refund can go back to: the orders' captured payments from the customer, with what is
// left to refund of each (its amount less its refunds, pending ones included).
function refundSources(orderIds, scope) {
    if (!orderIds.length) return []
    const payments = Array.from(
        find(PAY)
            .condition("orderId", "in", orderIds)
            .condition("fromPartyId", scope.counterpartyId)
            .condition("toPartyId", scope.organizationPartyId)
            .condition("statusId", "in", ["PmntDelivered", "PmntConfirmed"])
            .orderBy("paymentId")
            .list()
    ).filter(row => !row.refundForPaymentId && row.paymentTypeEnumId !== "PtRefund")
    return payments.map(payment => {
        const refunded = ec.resource
            .script("component://mr-mantle/service/mantle/account/PaymentRuns.js")
            .refundTotal(payment.paymentId)
        return {
            paymentId: payment.paymentId,
            gateway: !!payment.paymentGatewayConfigId,
            refundable: positive(dec(payment.amount).subtract(refunded))
        }
    })
}
// Whether today's book day is open for the side's documents (the period and the accounting locks).
function periodFinding(scope) {
    const day = ec.l10n.format(ec.user.nowTimestamp, "yyyy-MM-dd")
    const fiscal = guard.fiscal(scope.organizationPartyId, ec.user.nowTimestamp, false, [], day)
    const closed = fiscal.findings.filter(row => row.code !== "PERIOD_MISSING")
    if (closed.length) return closed[0].message || "The period is closed"
    const transaction = {
        organizationPartyId: scope.organizationPartyId,
        transactionDate: ec.user.nowTimestamp,
        acctgTransId: null
    }
    const locks = guard.postingLocks(transaction, ["all", scope.supplierReturn ? "purchases" : "sales"], false, day)
    return locks.findings.length ? "Today is protected by an accounting lock" : null
}

function plan(p, lock) {
    const scope = returnScope(p, lock)
    const header = scope.header
    const currencyUomId = header.currencyUomId
    if (settledStatuses.includes(header.statusId))
        denied("RETURN_NOT_APPROVED", "Return " + header.returnId + " is not approved for settlement")
    const receiptless = p.receiptless === true || p.receiptless === "true" || p.receiptless === "Y"
    if (receiptless && scope.supplierReturn)
        denied("RECEIPTLESS_CUSTOMER_ONLY", "Only a customer return is credited without receipt")
    const itemQuery = find(RI, {returnId: header.returnId}).orderBy("returnItemSeqId")
    const allItems = Array.from((lock ? itemQuery.forUpdate(true) : itemQuery).list())
    const items = allItems.filter(row => !row.parentItemSeqId)
    const ownBillings = standing(rows(RIB, {returnId: header.returnId}))
    const productIds = [...new Set(items.map(row => row.productId).filter(Boolean))]
    const productNames = productIds.length
        ? Object.fromEntries(
              Array.from(find("mantle.product.Product").condition("productId", "in", productIds).list()).map(row => [
                  row.productId,
                  row.productName || row.productId
              ])
          )
        : {}
    // the rows' quantities are in stock units, as the return's are, their unit amounts for one of the order line's unit
    const lines = {},
        askedUnits = {}
    const itemRows = items.map(item => {
        const orderItem = item.orderId
            ? one("mantle.order.OrderItem", {orderId: item.orderId, orderItemSeqId: item.orderItemSeqId})
            : null
        const askedUnit = dec([item.returnPrice, orderItem?.unitAmount].find(value => value != null && !dec(value).isZero()) ?? 0)
        // settled: what billing links credited or refunded, and what was replaced, which credits nothing
        const byAmount = !!orderItem && !adjustmentItems.isProduct(orderItem)
        const units = lineUnits.of(byAmount ? null : orderItem)
        const credited = units.stock(
            sum(
                ownBillings.filter(row => row.returnItemSeqId === item.returnItemSeqId),
                "quantity"
            )
        )
        const settled = credited.add(dec(item.replacedQuantity))
        const orderLine = item.orderId + ":" + item.orderItemSeqId
        if (!lines[orderLine]) {
            const billings = billingsOf(item.orderId, item.orderItemSeqId, scope),
                credits = creditsOf(item.orderId, item.orderItemSeqId, scope)
            const billed = units.stock(sum(billings, "quantity"))
            lines[orderLine] = {
                units,
                orderItem,
                byAmount,
                billed,
                open: positive(billed.subtract(units.stock(sum(credits, "quantity")))),
                originals: originalsOf(units, billings, credits, currencyUomId)
            }
        }
        const {billed: billedStock, open: orderCap, originals} = lines[orderLine]
        let basis
        if (item.statusId === "ReturnCancelled") basis = zero()
        else if (scope.supplierReturn)
            basis = supplierEligibleStatuses.includes(item.statusId) ? dec(item.returnQuantity) : zero()
        else basis = receiptless ? dec(item.returnQuantity) : dec(item.receivedQuantity)
        const open = positive(basis.subtract(settled))
        const receipt = receiptOf(item, scope)
        // a line that is no product, as freight, is credited by its amount while its invoices have as much left of it
        const amountOf = quantity => ec.l10n.roundCurrency(quantity.multiply(askedUnit), currencyUomId)
        const amounts = !byAmount || amountOf(open).isZero()
            ? null
            : amountParts(item, open, amountOf(open), scope, currencyUomId, [])
        const eligible = byAmount ? (amounts ? open : zero()) : min(open, orderCap)
        const parts = (byAmount ? amounts : creditParts(units, originals, eligible, askedUnit, currencyUomId)?.parts) || []
        const original = parts[0] ||
            (originals[0] && {originalInvoiceId: originals[0].invoiceId, originalInvoiceItemSeqId: originals[0].invoiceItemSeqId})
        askedUnits[item.returnItemSeqId] = askedUnit
        return {
            returnItemSeqId: item.returnItemSeqId,
            productId: item.productId,
            productName: productNames[item.productId] || item.description || item.productId,
            orderId: item.orderId,
            orderItemSeqId: item.orderItemSeqId,
            statusId: item.statusId,
            returnResponseEnumId: item.returnResponseEnumId,
            responseName: responseNames[item.returnResponseEnumId] || item.returnResponseEnumId || "",
            returnQuantity: dec(item.returnQuantity),
            receivedQuantity: dec(item.receivedQuantity),
            settledQuantity: settled,
            creditedQuantity: credited,
            replacedQuantity: dec(item.replacedQuantity),
            billedQuantity: billedStock,
            unbilledQuantity: scope.supplierReturn ? positive(open.subtract(eligible)) : zero(),
            eligibleQuantity: eligible,
            // a credit is never above the unit price its invoice billed, whatever the return item says
            unitAmount: parts.length
                ? averagePrice(parts)
                : originals.length
                  ? min(averagePrice(originals.map(line => ({share: line.quantity, price: line.price}))), askedUnit)
                  : askedUnit,
            eligibleAmount: partsMoney(parts, currencyUomId),
            originalInvoiceId: original?.originalInvoiceId || null,
            originalInvoiceItemSeqId: original?.originalInvoiceItemSeqId || null,
            assetReceiptId: receipt?.assetReceiptId || null,
            itemStatusId: item.statusId,
            lastUpdatedStamp: entityLib.ms(item.lastUpdatedStamp)
        }
    })
    const requested = Array.from(p.lineList || []).filter(line => line && line.returnItemSeqId)
    const seen = new Set()
    for (const line of requested) {
        if (seen.has(line.returnItemSeqId))
            denied("DUPLICATE_LINE", "Return item " + line.returnItemSeqId + " is asked for more than once; give it once")
        seen.add(line.returnItemSeqId)
    }
    const asked = requested.length
        ? requested
        : itemRows.filter(row => row.eligibleQuantity.compare(0) > 0).map(row => ({returnItemSeqId: row.returnItemSeqId}))
    const lineRows = []
    // the credit of each line over the invoices that billed it, in its order line's unit, after what this settlement credits
    // of the same order line before it
    const billings = {}
    // what this settlement credits by amounts, before another line's or adjustment's of the same order line
    const given = []
    const give = (item, parts) =>
        given.push(...parts.map(part => Object.assign({key: item.orderId + ":" + item.orderItemSeqId}, part)))
    for (const line of asked) {
        const row = itemRows.find(item => item.returnItemSeqId === line.returnItemSeqId)
        if (!row)
            denied("RETURN_ITEM_UNAVAILABLE", "Return item " + line.returnItemSeqId + " is not on return " + header.returnId)
        const quantity = line.quantity == null || line.quantity === "" ? row.eligibleQuantity : dec(line.quantity)
        if (quantity.compare(0) <= 0) continue
        const orderLine = lines[row.orderId + ":" + row.orderItemSeqId]
        // three thirds of a box, billed apart, are all of its pieces
        if (!orderLine.units.covers(row.eligibleQuantity, quantity))
            denied(
                "CREDIT_CAP_EXCEEDED",
                "Return item " + row.returnItemSeqId + " may be settled for " + quantityText(row.eligibleQuantity) + " more"
            )
        const response = scope.supplierReturn ? "RrspCredit" : line.returnResponseEnumId || row.returnResponseEnumId
        if (!scope.supplierReturn && !customerResponseIds.includes(response))
            denied("RESPONSE_REQUIRED", "Choose credit, refund or replacement for return item " + row.returnItemSeqId)
        if (receiptless && response === "RrspReplace")
            denied("RECEIPTLESS_REPLACE", "A replacement waits for the return; credit or refund without receipt")
        if (scope.supplierReturn && !row.originalInvoiceId)
            denied("CREDIT_CAP_EXCEEDED", "Return item " + row.returnItemSeqId + " was not billed; it needs no credit")
        const {units, orderItem} = orderLine
        let total, unitAmount, original
        if (response === "RrspReplace") {
            // a replacement credits nothing: what it replaces reads at the item's price
            const none = {quantity: zero(), value: zero(), money: zero()}
            total = partMoney(creditOf(units, none, quantity, row.unitAmount, currencyUomId), currencyUomId)
            unitAmount = row.unitAmount
            original = row
        } else {
            const amount = ec.l10n.roundCurrency(quantity.multiply(askedUnits[row.returnItemSeqId]), currencyUomId)
            const byAmount = orderLine.byAmount ? amountParts(row, quantity, amount, scope, currencyUomId, given) : null
            if (byAmount) give(row, byAmount)
            const credit = orderLine.byAmount
                ? byAmount && {parts: byAmount, after: orderLine.originals}
                : creditParts(units, orderLine.originals, quantity, askedUnits[row.returnItemSeqId], currencyUomId)
            if (!credit)
                denied(
                    "CREDIT_CAP_EXCEEDED",
                    "The invoices of return item " + row.returnItemSeqId + " billed less than " + quantityText(quantity) + " more"
                )
            orderLine.originals = credit.after
            if (units.converted) for (const part of credit.parts) part.quantityUomId = orderItem.quantityUomId
            billings[row.returnItemSeqId] = credit.parts
            total = partsMoney(credit.parts, currencyUomId)
            unitAmount = orderLine.byAmount ? askedUnits[row.returnItemSeqId] : averagePrice(credit.parts)
            original = credit.parts[0]
        }
        lineRows.push({
            returnItemSeqId: row.returnItemSeqId,
            productName: row.productName,
            quantity,
            returnResponseEnumId: response,
            responseName: responseNames[response],
            unitAmount,
            amount: total,
            originalInvoiceId: original.originalInvoiceId,
            originalInvoiceItemSeqId: original.originalInvoiceItemSeqId,
            assetReceiptId: row.assetReceiptId
        })
    }
    // whether an invoice's billing of a line is credited in full with this settlement
    const whole = (row, invoiceId) => {
        const {units, originals} = lines[row.orderId + ":" + row.orderItemSeqId]
        return originals.filter(own => own.invoiceId === invoiceId)
            .every(own => units.covers(units.stock(own.credited.quantity), units.stock(own.quantity)))
    }
    // An item's adjustments (discount, tax) follow its credit or refund: each settlement credits the adjustment's total
    // times the share of the item credited so far, rounded, less what it credited before, so settling one unit at a
    // time never credits more than the whole. A supplier credit nets them into the line's credit of each bill, which is
    // linked to the bill line; a replacement carries none, as it credits nothing.
    const adjustments = []
    const childrenOf = adjustmentsOf(items, itemRows, responsesOf(items, lineRows, scope), allItems)
    for (const line of [...lineRows]) {
        if (line.returnResponseEnumId === "RrspReplace") continue
        const parent = items.find(item => item.returnItemSeqId === line.returnItemSeqId)
        const parentRow = itemRows.find(row => row.returnItemSeqId === line.returnItemSeqId)
        if (dec(parent.returnQuantity).isZero()) continue
        const share = min(
            toDecimal(1),
            parentRow.creditedQuantity.add(line.quantity).divide(dec(parent.returnQuantity)).setScale(9, "HALF_UP")
        )
        for (const child of childrenOf[line.returnItemSeqId]) {
            const childTotal = dec(child.returnQuantity ?? 1).multiply(dec(child.returnPrice))
            const before = ownBillings
                .filter(row => child.returnItemSeqId && row.returnItemSeqId === child.returnItemSeqId)
                .reduce((sum, row) => sum.add(dec(row.quantity).multiply(dec(row.amount))), zero())
            const due = ec.l10n.roundCurrency(childTotal.multiply(share), currencyUomId).subtract(before)
            const parts = adjustmentParts(child, due, billings[line.returnItemSeqId], scope, currencyUomId, given,
                invoiceId => whole(parentRow, invoiceId))
            give(child, parts)
            adjustments.push({child, line, parts})
        }
    }
    const credited = lineRows.filter(line => billings[line.returnItemSeqId]).map(line => ({
        line,
        orderId: itemRows.find(row => row.returnItemSeqId === line.returnItemSeqId).orderId,
        parts: billings[line.returnItemSeqId],
        adjustments: adjustments.filter(row => row.line === line)
    }))
    if (scope.supplierReturn) for (const own of credited) aboveNothing(own, currencyUomId)
    fit(credited, given, scope)
    const draftText = draftInTheWay(credited, currencyUomId)
    if (scope.supplierReturn)
        for (const own of credited) {
            const bills = billsOf(own, currencyUomId)
            own.line.amount = sum(bills, "total")
            // a bill may have billed its part at nothing
            if (own.line.amount.compare(0) <= 0 || bills.some(bill => bill.total.compare(0) < 0))
                denied("CREDIT_CAP_EXCEEDED", "Return item " + own.line.returnItemSeqId + " has no billed amount left to credit")
            billings[own.line.returnItemSeqId] = bills
        }
    else
        for (const {child, line, parts} of adjustments.filter(row => row.parts.length)) {
            const amount = partsMoney(parts, currencyUomId)
            billings[child.returnItemSeqId || line.returnItemSeqId + ":" + child.orderItemSeqId] = parts
            lineRows.push({
                returnItemSeqId: child.returnItemSeqId,
                parentItemSeqId: line.returnItemSeqId,
                orderItemSeqId: child.orderItemSeqId,
                productName: child.description || line.productName,
                quantity: toDecimal(1),
                returnResponseEnumId: line.returnResponseEnumId,
                responseName: line.responseName,
                unitAmount: amount,
                amount,
                originalInvoiceId: parts[0].originalInvoiceId,
                originalInvoiceItemSeqId: parts[0].originalInvoiceItemSeqId,
                assetReceiptId: line.assetReceiptId
            })
        }
    const total = response =>
        lineRows.filter(row => row.returnResponseEnumId === response).reduce((t, row) => t.add(row.amount), zero())
    const creditTotal = total("RrspCredit")
    const refundTotal = total("RrspRefund")
    const replaceQuantity = sum(
        lineRows.filter(row => row.returnResponseEnumId === "RrspReplace"),
        "quantity"
    )
    const reason = String(p.reason || "").trim()

    // what would refuse the settlement, first finding first
    let reasonCode = null
    let reasonText = null
    const refuse = (code, text) => {
        if (!reasonCode) {
            reasonCode = code
            reasonText = text
        }
    }
    const refundSourceRows = []
    if (refundTotal.compare(0) > 0) {
        // the refunds of the return's credit memos the gateway has not decided
        const memoIds = [...new Set(ownBillings.map(row => row.invoiceId))]
        const pending = memoIds.length
            ? Array.from(
                  find(PAY)
                      .condition("forInvoiceId", "in", memoIds)
                      .condition("paymentTypeEnumId", "PtRefund")
                      .condition("statusId", "not-in", doneRefundStatuses)
                      .list()
              )
            : []
        if (pending.length) refuse("REFUND_PENDING", "A refund of this return is waiting for its gateway result")
        // within what the orders' payments hold: the largest first (the latest of equal ones), each to what is left of it
        const orderIds = [...new Set(items.map(row => row.orderId).filter(Boolean))]
        const sources = refundSources(orderIds, scope).sort(
            (a, b) => b.refundable.compare(a.refundable) || String(b.paymentId).localeCompare(String(a.paymentId))
        )
        let remaining = refundTotal
        for (const source of sources) {
            if (remaining.compare(0) <= 0) break
            const amount = min(source.refundable, remaining)
            if (amount.compare(0) <= 0) continue
            refundSourceRows.push({paymentId: source.paymentId, amount, gateway: source.gateway})
            remaining = remaining.subtract(amount)
        }
        if (remaining.compare(0) > 0)
            refuse("CREDIT_CAP_EXCEEDED", "A refund stays within what the customer paid on the order and was not refunded")
    }
    if (draftText) refuse("CREDIT_EXCEEDS_INVOICE", draftText)
    if (!lineRows.length) refuse("NOTHING_TO_SETTLE", "Nothing on this return may be settled now")
    if (receiptless && !reason) refuse("REASON_REQUIRED", "A credit without receipt needs a reason")
    if (!scope.settlementRequired && !scope.supplierReturn)
        refuse("RETURN_SETTLEMENT_OFF", "This organization responds to returns when they are received")
    const missing = []
    if (scope.supplierReturn) {
        if (!has("PAYABLE_EDIT")) missing.push("PAYABLE_EDIT")
    } else {
        if (!has("RECEIVABLE_EDIT")) missing.push("RECEIVABLE_EDIT")
        if (refundTotal.compare(0) > 0 && !has("PAYMENT_EDIT")) missing.push("PAYMENT_EDIT")
        if (receiptless && !has("RETURN_CREDIT_APPROVE")) missing.push("RETURN_CREDIT_APPROVE")
        if (receiptless && !has("INVOICE_APPROVE")) missing.push("INVOICE_APPROVE")
    }
    if (missing.length) refuse("FORBIDDEN", missing.join(" and ") + " authority is required")
    // a customer credit memo is issued as the organization issues its invoices: with approval required, by an approver
    // allowed to approve what they drafted; a credit without receipt carries its approver's approval
    const creditMemo = !scope.supplierReturn && creditTotal.add(refundTotal).compare(0) !== 0
    const preference = lib.policy.preference(scope.organizationPartyId)
    // the settler approves a credit without receipt, which they drafted: only where self-approval is allowed
    if (creditMemo && receiptless && preference.allowAccountingSelfApproval !== "Y")
        refuse("SELF_APPROVAL_DENIED", "A credit without receipt is approved by its settler, who drafted it")
    if (
        creditMemo &&
        !receiptless &&
        preference.invoiceApprovalRequired === "Y" &&
        (!has("INVOICE_APPROVE") || preference.allowAccountingSelfApproval !== "Y")
    )
        refuse("APPROVAL_REQUIRED", "This organization approves credits; settling needs an approver allowed to self-approve")
    const closed = periodFinding(scope)
    if (closed) refuse("CLOSED_PERIOD", closed)

    const previewVersion = hash({
        returnId: header.returnId,
        statusId: header.statusId,
        items: itemRows.map(row => [
            row.returnItemSeqId,
            row.itemStatusId,
            String(row.returnQuantity),
            String(row.receivedQuantity),
            String(row.settledQuantity),
            String(row.eligibleQuantity),
            String(row.unitAmount)
        ]),
        lines: lineRows.map(row => [row.parentItemSeqId ? row.parentItemSeqId + ":" + row.orderItemSeqId : row.returnItemSeqId, String(row.quantity), row.returnResponseEnumId, String(row.amount)]),
        receiptless,
        refunds: refundSourceRows.map(row => [row.paymentId, String(row.amount)])
    })
    return {
        scope,
        header,
        billings,
        receiptless,
        reason,
        approvalRequired: preference.invoiceApprovalRequired === "Y",
        result: {
            returnId: header.returnId,
            organizationPartyId: scope.organizationPartyId,
            supplierReturn: scope.supplierReturn,
            currencyUomId,
            itemRows: itemRows.map(row => Object.assign({}, row, {lastUpdatedStamp: undefined})),
            lineRows,
            creditTotal,
            refundTotal,
            replaceQuantity,
            refundSourceRows,
            refundForPaymentId: refundSourceRows[0]?.paymentId || null,
            previewVersion,
            canSettle: !reasonCode,
            reasonCode,
            reasonText
        }
    }
}

function preview(p) {
    return plan(p, false).result
}

// ---- settlement

// The settlement, then each gateway refund: the credit, the promised refunds and the operation record commit first
// (record#ReturnSettlement); each gateway call then runs in its own transaction, its attempt recorded before it, so a
// retry with the same key answers from the record and calls no gateway twice. A decline marks that refund declined, its
// amount refundable again on the original, and leaves the credit and the other refunds; a call that fails or times out
// leaves its refund promised for the gateway's lookup (REFUND_PENDING).
function settle(p) {
    const result = entityLib.probe("mantle.order.ReturnServices.record#ReturnSettlement", p).result
    for (const gateway of Array.from(result.gatewayRefunds || [])) gatewayRefund(gateway)
    result.refundStatusIds = Array.from(result.refundPaymentIds || []).map(paymentId => one(PAY, {paymentId}).statusId)
    result.refundStatusId = result.refundStatusIds[0] || null
    result.resultCode = result.refundStatusIds.includes("PmntDeclined")
        ? "REFUND_DECLINED"
        : result.refundStatusIds.some(statusId => !["PmntDelivered", "PmntConfirmed"].includes(statusId))
          ? "REFUND_PENDING"
          : "SETTLED"
    return result
}
function gatewayRefund(gateway) {
    const E = "mantle.account.payment.PaymentLifecycleEvent"
    if (find(E, {paymentId: gateway.refundPaymentId, operationKey: gateway.operationKey}).count() > 0) return
    entityLib.probe("create#" + E, {
        paymentId: gateway.refundPaymentId,
        organizationPartyId: gateway.organizationPartyId,
        userId: ec.user.userId,
        action: "Gateway refund",
        operationKey: gateway.operationKey,
        createdDate: ec.user.nowTimestamp
    })
    try {
        entityLib.probe("mantle.account.PaymentServices.refund#SinglePayment", {
            paymentId: gateway.paymentId,
            refundPaymentId: gateway.refundPaymentId,
            operationKey: gateway.operationKey
        })
    } catch (error) {
        ec.logger.error("Gateway refund " + gateway.refundPaymentId + " did not finish: " + error.message)
        return
    }
    // a gateway that gave no answer to look up (no refund service, no response) refunded nothing; one whose answer is not
    // known may have refunded, so its refund stays pending for the details lookup
    const refund = one(PAY, {paymentId: gateway.refundPaymentId})
    const answered =
        ec.resource
            .script("component://mr-mantle/service/mantle/account/GatewaySends.js")
            .unknown(gateway.refundPaymentId) ||
        rows("mantle.account.method.PaymentGatewayResponse", {refundPaymentId: gateway.refundPaymentId}).some(
            row => row.referenceNum
        )
    if (["PmntPromised", "PmntAuthorized"].includes(refund.statusId) && !answered)
        entityLib.probe("update#" + PAY, {paymentId: gateway.refundPaymentId, statusId: "PmntDeclined"})
}

function record(p) {
    const peek = returnScope(p, false)
    const writer = peek.supplierReturn ? "PAYABLE_EDIT" : "RECEIVABLE_EDIT"
    if (!has(writer)) denied("FORBIDDEN", writer + " authority is required")
    const request = {
        returnId: p.returnId,
        lineList: Array.from(p.lineList || []).map(line => ({
            returnItemSeqId: line.returnItemSeqId,
            quantity: line.quantity == null || line.quantity === "" ? null : String(line.quantity),
            returnResponseEnumId: line.returnResponseEnumId || null
        })),
        receiptless: !!p.receiptless && p.receiptless !== "false" && p.receiptless !== "N",
        reason: p.reason || null,
        previewVersion: p.previewVersion
    }
    const op = entityLib.operation(p, "ReturnSettlement", peek.organizationPartyId, request)
    const earlier = lib.previous(op)
    if (earlier) return earlier

    // its shipments, the lines returned, the return and its items, before the organization (OrderLocks.js)
    ec.resource.script("component://mr-mantle/service/mantle/order/OrderLocks.js").wholeReturn(p.returnId)
    storeAdjustments(p, peek)
    const planned = plan(p, true)
    const out = planned.result
    if (out.previewVersion !== p.previewVersion)
        denied("RECEIPT_CHANGED", "The return changed since it was previewed; preview it again")
    if (out.reasonCode) denied(out.reasonCode, out.reasonText)
    const scope = planned.scope
    const billingFields = {
        receiptless: planned.receiptless ? "Y" : "N",
        settlementReason: planned.reason || null,
        approvedByUserId: planned.receiptless ? ec.user.userId : null,
        settledByUserId: ec.user.userId,
        settledDate: ec.user.nowTimestamp,
        operationKey: op.operationKey
    }
    const result = {
        returnId: out.returnId,
        resultCode: "SETTLED",
        creditInvoiceIds: [],
        creditPaymentId: null,
        refundPaymentId: null,
        refundPaymentIds: [],
        refundStatusId: null,
        replacementOrderIds: [],
        settledLines: out.lineRows.map(row => ({
            returnItemSeqId: row.returnItemSeqId,
            quantity: String(row.quantity),
            amount: String(row.amount),
            returnResponseEnumId: row.returnResponseEnumId
        })),
        alreadyApplied: false
    }
    if (scope.supplierReturn) supplierCredits(out, planned, billingFields, result)
    else customerResponses(out, planned, billingFields, result)
    completeSettled(out, planned)
    // refunds without a gateway are paid now; a gateway refund stays promised for its own transaction (settle)
    deliverRefunds(out, op, result)
    entityLib.complete(op, RH, out.returnId, result)
    return result
}

// The adjustments plan() works out are written on the return first, as items of it that its billing links name.
function storeAdjustments(p, scope) {
    const query = find(RI, {returnId: p.returnId}).orderBy("returnItemSeqId")
    const items = Array.from(query.list()).filter(row => !row.parentItemSeqId)
    const billings = standing(rows(RIB, {returnId: p.returnId}))
    const lines = Array.from(p.lineList || []).filter(line => line && line.returnItemSeqId)
    const responses = responsesOf(items, lines.length ? lines : items, scope)
    const working = items.filter(item =>
        workedOut(item, {creditedQuantity: sum(billings.filter(row => row.returnItemSeqId === item.returnItemSeqId), "quantity")},
            responses[item.returnItemSeqId]))
    const before = []
    working.forEach((item, at) => {
        const response = responses[item.returnItemSeqId]
        const own = adjustmentItems.store(asked(item, response), {before: [...before], after: working.slice(at + 1), settling: true})
        if (response !== "RrspReplace") before.push({item, rows: own})
    })
}
// What each item is answered with: a supplier return's items with a credit, all of them, a customer's by the lines settled.
const responsesOf = (items, lines, scope) => Object.fromEntries(items.map(item => {
    const line = lines.find(row => row.returnItemSeqId === item.returnItemSeqId)
    return [item.returnItemSeqId, scope.supplierReturn ? "RrspCredit" : line && (line.returnResponseEnumId || item.returnResponseEnumId)]
}))
function customerResponses(out, planned, billingFields, result) {
    const quantities = {}
    const receipts = {}
    for (const line of out.lineRows) {
        const item = one(RI, {returnId: out.returnId, returnItemSeqId: line.returnItemSeqId})
        if (item.returnResponseEnumId !== line.returnResponseEnumId)
            call("update#" + RI, {
                returnId: out.returnId,
                returnItemSeqId: line.returnItemSeqId,
                returnResponseEnumId: line.returnResponseEnumId
            })
        quantities[line.returnItemSeqId] = line.quantity
        if (!planned.receiptless && line.assetReceiptId) receipts[line.returnItemSeqId] = line.assetReceiptId
    }
    const responded = call("mantle.order.ReturnServices.respond#ReturnItems", {
        returnId: out.returnId,
        settlement: {
            quantities,
            billings: planned.billings,
            receipts,
            refundSources: out.refundSourceRows.map(row => ({paymentId: row.paymentId, amount: row.amount})),
            billingFields
        }
    })
    if (responded.returnInvoiceId) {
        result.creditInvoiceIds.push(responded.returnInvoiceId)
        issueCredit(responded.returnInvoiceId, out, planned)
    }
    result.creditPaymentId = responded.creditPaymentId || null
    result.replacementOrderIds = Array.from(responded.replacementOrderIds || [])
    result.refundPaymentIds = Array.from(responded.refundPaymentIds || [])
    result.refundPaymentId = result.refundPaymentIds[0] || null
}

// The credit memo is issued through the invoice workflow (change#InvoiceState): its period, posting and the credit cap of
// each sales invoice it credits, to which it is linked when that is one; with approval required, approved by the settler
// (who may self-approve); a credit without receipt carries the approval of its approver, the settler, stamped self-approved.
function issueCredit(invoiceId, out, planned) {
    const originals = [...new Set(Object.values(planned.billings).flat().map(part => part.originalInvoiceId))]
    const fields = {invoiceId}
    if (originals.length === 1) fields.creditForInvoiceId = originals[0]
    call("update#" + INV, fields)
    const memo = one(INV, {invoiceId})
    call("mantle.account.InvoiceServices.change#InvoiceState", {
        invoiceId,
        organizationPartyId: out.organizationPartyId,
        action: planned.approvalRequired || planned.receiptless ? "approve" : "finalize",
        lastUpdatedStamp: memo.lastUpdatedStamp,
        changeReason: "Return " + out.returnId + " settled"
    })
}

// A refund without a gateway is paid now, which applies it to the credit memo, or stays promised with its approval asked for when it
// is above the organization's amount for a second person (REFUND_PENDING); one through a gateway is left for settle.
function deliverRefunds(out, op, result) {
    result.gatewayRefunds = []
    result.refundPaymentIds.forEach((refundPaymentId, index) => {
        const source = out.refundSourceRows[index]
        if (source.gateway)
            result.gatewayRefunds.push({
                refundPaymentId,
                paymentId: source.paymentId,
                organizationPartyId: out.organizationPartyId,
                operationKey: op.operationKey + "-" + (index + 1)
            })
        else if (!ec.resource.script("component://mr-mantle/service/mantle/account/PaymentApprovals.js").asksFirst(refundPaymentId))
            call("update#" + PAY, {paymentId: refundPaymentId, statusId: "PmntDelivered", effectiveDate: ec.user.nowTimestamp})
    })
}

function supplierCredits(out, planned, billingFields, result) {
    const scope = planned.scope
    for (const line of out.lineRows) {
        const item = one(RI, {returnId: out.returnId, returnItemSeqId: line.returnItemSeqId})
        // a bill that comes to nothing has no credit of its own: it is a line of no amount on the first credit of the others
        const bills = planned.billings[line.returnItemSeqId]
        const free = bills.filter(bill => bill.total.isZero())
        let first = null
        for (const bill of [...bills.filter(bill => !free.includes(bill)), ...free]) {
            const what = bill.stock.isZero() ? "" : quantityText(bill.stock) + " "
            const description = "Return " + out.returnId + " item " + line.returnItemSeqId + ": " + what + line.productName
            const note = (invoiceId, text) =>
                call("create#mantle.account.invoice.InvoiceItem",
                    {invoiceId, itemTypeEnumId: first.itemTypeEnumId, description: text, quantity: 1, amount: 0}).invoiceItemSeqId
            let creditItem
            if (free.includes(bill)) creditItem = {invoiceId: first.invoiceId, invoiceItemSeqId: note(first.invoiceId, description)}
            else {
                const credit = call("mantle.account.InvoiceServices.create#InvoiceCreditMemo", {
                    originalInvoiceId: bill.originalInvoiceId,
                    linkToOriginal: true,
                    organizationPartyId: scope.organizationPartyId,
                    amount: bill.total,
                    description
                })
                creditItem = find("mantle.account.invoice.InvoiceItem", {invoiceId: credit.invoiceId}).orderBy("invoiceItemSeqId").one()
                if (!first) first = creditItem
                result.creditInvoiceIds.push(credit.invoiceId)
            }
            // the links of the goods, of each adjustment by its own return item, and of what is moved between the bills
            const linked = new Set()
            const link = (returnItemSeqId, part, assetReceiptId = null) => {
                const {invoiceId} = creditItem
                const again = linked.has(returnItemSeqId)
                linked.add(returnItemSeqId)
                call("create#" + RIB, Object.assign({
                    returnId: out.returnId,
                    returnItemSeqId,
                    invoiceId,
                    // one of a return item for an invoice line: the next has a line of no amount
                    invoiceItemSeqId: again
                        ? note(invoiceId, part.moved ? "Moved between the bills of the order" : description)
                        : creditItem.invoiceItemSeqId,
                    assetReceiptId,
                    quantity: part.share,
                    amount: part.price,
                    partAmount: part.partAmount,
                    originalInvoiceId: part.originalInvoiceId,
                    originalInvoiceItemSeqId: part.originalInvoiceItemSeqId
                }, billingFields))
            }
            for (const part of bill.parts) link(line.returnItemSeqId, part, line.assetReceiptId)
            for (const {child, part} of bill.adjustments) link(child.returnItemSeqId, part)
            // the bill's match reads the credited quantity
            call(
                "mantle.account.InvoiceMatchServices.queue#MatchReevaluation",
                Object.assign(
                    {invoiceId: bill.originalInvoiceId, staleReason: "Supplier return " + out.returnId},
                    item.orderId ? {orderId: item.orderId, orderItemSeqId: item.orderItemSeqId} : {}
                )
            )
        }
        call("update#" + RI, {
            returnId: out.returnId,
            returnItemSeqId: line.returnItemSeqId,
            responseAmount: dec(item.responseAmount).add(line.amount),
            responseDate: ec.user.nowTimestamp
        })
    }
}

// An item settled for all it authorizes (credited, refunded or replaced) is complete, with its adjustments; one credited
// without receipt has its remainder closed first (Received), as a return authorizer closes it, and when that completes the
// return its open shipment is closed: cancelled with nothing received on it, else delivered.
function completeSettled(out, planned) {
    const creditedStock = lineUnits.creditedOf(out.itemRows, standing(rows(RIB, {returnId: out.returnId})))
    const unitsOf = lineUnits.ofReturnItems(out.itemRows)
    const closing = []
    for (const line of out.lineRows.filter(row => !row.parentItemSeqId)) {
        const item = one(RI, {returnId: out.returnId, returnItemSeqId: line.returnItemSeqId})
        const settled = creditedStock(item).add(dec(item.replacedQuantity))
        if (!unitsOf(item).covers(settled, item.returnQuantity)) continue
        if (item.statusId === "ReturnApproved" && !planned.receiptless) continue
        closing.push(...rows(RI, {returnId: out.returnId, parentItemSeqId: item.returnItemSeqId}), item)
    }
    const open = closing.filter(item =>
        ["ReturnApproved", "ReturnShipped", "ReturnReceived", "ReturnManResp"].includes(item.statusId)
    )
    if (planned.receiptless) {
        for (const item of open.filter(row => row.statusId === "ReturnApproved"))
            call("update#" + RI, {returnId: item.returnId, returnItemSeqId: item.returnItemSeqId, statusId: "ReturnReceived"})
        call("mantle.order.ReturnServices.checkUpdate#ReturnHeaderStatus", {
            returnId: out.returnId,
            statusId: "ReturnReceived",
            itemStatusIds: ["ReturnReceived", "ReturnManResp", "ReturnCompleted", "ReturnCancelled"]
        })
    }
    for (const item of open)
        call("mantle.order.ReturnServices.complete#ReturnItem", {returnId: item.returnId, returnItemSeqId: item.returnItemSeqId})
    if (!planned.receiptless || one(RH, {returnId: out.returnId}).statusId !== "ReturnCompleted") return
    const shipmentIds = [
        ...new Set(rows("mantle.shipment.ShipmentItemSource", {returnId: out.returnId}).map(row => row.shipmentId))
    ]
    for (const shipmentId of shipmentIds) {
        const shipment = one("mantle.shipment.Shipment", {shipmentId})
        if (!shipment || ["ShipDelivered", "ShipCancelled"].includes(shipment.statusId)) continue
        if (rows(AR, {shipmentId}).length) call("mantle.shipment.ShipmentServices.deliver#Shipment", {shipmentId})
        else call("mantle.shipment.ShipmentServices.cancel#Shipment", {shipmentId, undoIssueReceive: false})
    }
}

const operations = {receive, syncReceived, preview, settle, record}
;({
    creditFor,
    execute: (operation, parameters) => {
        if (!operations[operation]) throw new Error("Unknown return operation " + operation)
        return operations[operation](parameters)
    }
})
