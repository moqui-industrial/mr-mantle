// Returns in the warehouse (impl-warehouse P14; design-warehouse §11 and WH-RETURN, crosscut §3.18, design-purchasing
// PUR-RETURN): the guarded customer return receipt (receive#ReturnItems with an operation key: Accounting's receipt in
// ReturnSettlement.js, into quarantine with an inspection of each accepted receipt), Purchasing's receipt-based supplier
// return eligibility (mantle.order.ReturnServices.find#ReturnableReceipts, add#ReceiptToReturn), the supplier return's
// issue of the stock it names and its ship (WarehouseTaskServices.issue#SupplierReturnStock, ship#SupplierReturn), and the
// return label request (request#ReturnLabel). The entry points take StockPosting.js's steps in its order; the locks are in
// the order of OrderLocks.js, the return's header before its items and the receipt before the lot, the asset and the location. Each refusal is
// denied(reason, message).
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const posting = ec.resource.script("component://mr-mantle/service/mantle/shipment/StockPosting.js")
const facilityScope = ec.resource.script("component://mr-mantle/service/mantle/facility/FacilityScope.js")
const {find, one, rows, call, uncheckedCall, denied, access, dateText} = lib

const SHIPMENT = "mantle.shipment.Shipment",
    SOURCE = "mantle.shipment.ShipmentItemSource",
    HEADER = "mantle.order.return.ReturnHeader",
    ITEM = "mantle.order.return.ReturnItem",
    RECEIPT = "mantle.product.receipt.AssetReceipt",
    ASSET = "mantle.product.asset.Asset",
    ISSUANCE = "mantle.product.issuance.AssetIssuance",
    INSPECTION = "mantle.product.quality.QualityInspection",
    DISPOSITION = "mantle.product.quality.QualityInspectionDisposition"
// a return item still counting against its receipt: not cancelled
const closedItemStatuses = ["ReturnCancelled"]
// the statuses a supplier return's stock is issued from (held stock only with QUALITY_DISPOSE)
const issuableStatuses = ["AstAvailable", "AstOnHold", "AstQuarantine"]
const shippedStatuses = ["ShipPacked", "ShipShipped", "ShipDelivered", "ShipRejected", "ShipCancelled"]
const zero = () => toDecimal(0)
const dec = value => toDecimal(value ?? 0)
const {blank} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const text = value => (dec(value).compare(0) === 0 ? "0" : String(dec(value).toNumber()))
const sum = (list, field) => list.reduce((total, row) => total.add(dec(row[field])), zero())
const min = (a, b) => (a.compare(b) <= 0 ? a : b)
const unique = values => [...new Set(values.filter(value => value != null && value !== ""))]

// ===== the customer return receipt =====
// The return shipment, locked: a customer return still being received, at a facility of the user's organizations (its last
// route segment's destination unless given).
function returnShipment(userScope, shipmentId, facilityId) {
    const shipment = blank(shipmentId) ? null : find(SHIPMENT, {shipmentId}).forUpdate(true).one()
    if (!shipment) denied("RECORD_UNAVAILABLE", "Shipment " + (shipmentId || "") + " is not available")
    if (shipment.shipmentTypeEnumId !== "ShpTpSalesReturn")
        denied("RETURN_SHIPMENT_REQUIRED", "Shipment " + shipmentId + " is not a customer return")
    if (["ShipDelivered", "ShipCancelled"].includes(shipment.statusId))
        denied("RECEIPT_CLOSED", "Return shipment " + shipmentId + " is " + shipment.statusId + " and takes no more receipts")
    let homeId = facilityId
    if (blank(homeId))
        homeId = rows("mantle.shipment.ShipmentRouteSegment", {shipmentId})
            .sort((a, b) => String(b.shipmentRouteSegmentSeqId).localeCompare(String(a.shipmentRouteSegmentSeqId)))
            .find(segment => segment.destinationFacilityId)?.destinationFacilityId
    if (blank(homeId)) denied("FACILITY_REQUIRED", "Choose the receiving facility")
    // a return is received where its shipment goes (P14 review C)
    const destinations = rows("mantle.shipment.ShipmentRouteSegment", {shipmentId}).map(row => row.destinationFacilityId)
    if (!blank(facilityId) && destinations.some(Boolean) && !destinations.includes(facilityId))
        denied("OTHER_FACILITY", "Return shipment " + shipmentId + " goes to " + destinations.filter(Boolean).join(", "))
    const facility = posting.facility(userScope, homeId)
    return {shipment, facility}
}
// The quarantine location a return is received into: the receiver's, if it is a quarantine location; else the operation
// policy's; else the facility's first open quarantine location in pick sequence (LOCATION_REQUIRED when it has none).
function quarantineLocation(facility, requested, operation) {
    if (!blank(requested)) {
        const chosen = one("mantle.facility.FacilityLocation", {facilityId: facility.facilityId, locationSeqId: requested})
        if (chosen?.locationTypeEnumId !== "FltQuarantine")
            denied("LOCATION_NOT_QUARANTINE", "Location " + requested + " is not a quarantine location")
        return requested
    }
    if (!blank(operation.quarantineLocationSeqId)) return operation.quarantineLocationSeqId
    const found = Array.from(
        find("mantle.facility.FacilityLocation", {facilityId: facility.facilityId, locationTypeEnumId: "FltQuarantine"})
            .orderBy("sequenceNum,locationSeqId")
            .list()
    ).find(row => !row.thruDate || lib.ms(row.thruDate) > lib.ms(ec.user.nowTimestamp))
    if (!found) denied("LOCATION_REQUIRED", "A return is received into quarantine: facility " + facility.facilityId + " has none")
    return found.locationSeqId
}
// The lot a returned unit comes back in: the one given (a lot the product's stock has been in, LOT_INVALID otherwise); else,
// of the lots of that number, the one the return item's order line was issued from (AssetIssuance by order line), then one
// the product's stock has been in, then one with no manufacturer; else a new lot of that number (P14 review C). Mantle's
// receive#Asset would make the customer the manufacturer of a lot it creates for a return shipment and then not find it
// again for a second box (its lot is looked up by number and the given manufacturer), so the receipt always names the lot.
function returnLot(product, line, expirationDate) {
    const ofProduct = lotIds =>
        Array.from(
            find(ASSET, {productId: product.productId})
                .condition("lotId", "in", lotIds)
                .selectField("lotId")
                .distinct(true)
                .orderBy("lotId")
                .list()
        ).map(row => row.lotId)
    if (!blank(line.lotId)) {
        if (!one("mantle.product.asset.Lot", {lotId: line.lotId}) || !ofProduct([line.lotId]).length)
            denied("LOT_INVALID", "Lot " + line.lotId + " holds no stock of " + product.productId)
        return line.lotId
    }
    if (blank(line.lotNumber)) return null
    const lotNumber = String(line.lotNumber).trim()
    const lots = rows("mantle.product.asset.Lot", {lotNumber})
    if (lots.length) {
        const lotIds = lots.map(row => row.lotId)
        const item = line.item
        if (item?.orderId) {
            const issuedAssetIds = unique(
                rows(ISSUANCE, {orderId: item.orderId, orderItemSeqId: item.orderItemSeqId}).map(row => row.assetId)
            )
            const issuedLots = issuedAssetIds.length
                ? unique(
                      Array.from(find(ASSET).condition("assetId", "in", issuedAssetIds).list())
                          .map(row => row.lotId)
                          .filter(lotId => lotIds.includes(lotId))
                  )
                : []
            if (issuedLots.length) return issuedLots.sort()[0]
        }
        const sold = ofProduct(lotIds)[0]
        if (sold) return sold
        const unnamed = lots.find(row => !row.mfgPartyId)
        if (unnamed) return unnamed.lotId
    }
    return call("create#mantle.product.asset.Lot", {lotNumber, expirationDate: expirationDate || null}).lotId
}
// The guarded receipt (receive#ReturnItems with an operation key): the shipment, then each item locked, the tracking rules of
// the product's policy, the quarantine location locked last, the open period of today (not locking the periods, as every
// receipt); Accounting's receipt (ReturnSettlement.js receive) of the accepted stock as AstQuarantine there, one call per
// serial; then an inspection of each accepted receipt (Quality.js receiptInspections, source QisReturn), in this operation.
// What the return's hold is released by: that inspection's disposition (impl-warehouse §4, the P9 open question).
function receive(p) {
    const receiving = ec.resource.script("component://mr-mantle/service/mantle/shipment/Receiving.js")
    const quality = ec.resource.script("component://mr-mantle/service/mantle/product/Quality.js")
    const settlement = ec.resource.script("component://mr-mantle/service/mantle/order/ReturnSettlement.js")
    const begun = posting.begin(p, "ReturnReceive", "STOCK_RECEIVE", ["shipmentId", "facilityId", "locationSeqId", "itemList"])
    if (begun.previous) return {result: begun.previous}
    const userScope = posting.scope()
    const {shipment, facility} = returnShipment(userScope, p.shipmentId, p.facilityId)
    const lines = Array.from(p.itemList || []).map(line => Object.assign({}, line))
    if (!lines.length) denied("RETURN_LINES_REQUIRED", "Enter what was received")
    lines.sort((a, b) => (a.returnId + ":" + a.returnItemSeqId).localeCompare(b.returnId + ":" + b.returnItemSeqId))
    const sources = rows(SOURCE, {shipmentId: shipment.shipmentId})
    for (const line of lines) {
        const source = sources.find(row => row.returnId === line.returnId && row.returnItemSeqId === line.returnItemSeqId)
        if (!source)
            denied("RETURN_ITEM_NOT_ON_SHIPMENT", "Return item " + line.returnId + ":" + line.returnItemSeqId + " is not on it")
        find(HEADER, {returnId: line.returnId}).forUpdate(true).one()
        line.item = find(ITEM, {returnId: line.returnId, returnItemSeqId: line.returnItemSeqId}).forUpdate(true).one()
    }
    const settledAnswer = posting.settled(begun.op)
    if (settledAnswer) return {result: settledAnswer}
    // the tracking rules, then the destination: everything checked before anything posts
    const received = []
    let target = null
    for (const line of lines) {
        const product = one("mantle.product.Product", {productId: line.item.productId})
        const accepted = dec(line.quantityAccepted)
        const rejected = dec(line.quantityRejected)
        if (rejected.compare(0) > 0 && blank(line.rejectionReasonEnumId))
            denied("REASON_REQUIRED", "Give the reason units are rejected")
        const policy = receiving.policyOf(facility.facilityId, product.productId)
        const track = receiving.tracking(policy.tracking, product, accepted, line)
        if (accepted.compare(0) > 0 && !target)
            target = posting.destination(userScope, facility.facilityId, {
                toLocationSeqId: quarantineLocation(facility, line.locationSeqId || p.locationSeqId, policy.operation)
            })
        line.product = product
        received.push({line, accepted, rejected, track})
    }
    posting.period([facility.ownerPartyId], ec.user.nowTimestamp, {lock: false})
    // Accounting's receipt of each line: a serialized line one unit at a time, the dock rejection with the first
    const calls = []
    for (const {line, accepted, rejected, track} of received) {
        const lotId = accepted.compare(0) > 0 ? returnLot(line.product, line, track.expirationDate) : null
        const base = {
            returnId: line.returnId,
            returnItemSeqId: line.returnItemSeqId,
            rejectionReasonEnumId: line.rejectionReasonEnumId || null,
            statusId: "AstQuarantine",
            locationSeqId: target?.locationSeqId || null,
            lotId,
            expirationDate: track.expirationDate || null
        }
        if (track.serials.length)
            track.serials.forEach((serialNumber, index) =>
                calls.push(
                    Object.assign({}, base, {
                        quantityAccepted: toDecimal(1),
                        quantityRejected: index === 0 ? rejected : zero(),
                        serialNumber
                    })
                )
            )
        else calls.push(Object.assign({}, base, {quantityAccepted: accepted, quantityRejected: rejected}))
    }
    const out = settlement.execute("receive", {shipmentId: shipment.shipmentId, facilityId: facility.facilityId, itemList: calls})
    const assetReceiptIds = unique(Array.from(out.receivedItems || []).flatMap(row => Array.from(row.assetReceiptIds || [])))
    const qualityInspectionIds = quality.receiptInspections(userScope, assetReceiptIds)
    const itemRows = new Map()
    for (const row of Array.from(out.receivedItems || [])) {
        const key = row.returnId + ":" + row.returnItemSeqId
        itemRows.set(key, {
            returnId: row.returnId,
            returnItemSeqId: row.returnItemSeqId,
            receivedQuantity: text(row.receivedQuantity),
            statusId: row.statusId
        })
    }
    const answer = {
        resultCode: "RECEIVED",
        shipmentId: shipment.shipmentId,
        facilityId: facility.facilityId,
        locationSeqId: target?.locationSeqId || null,
        statusId: target ? "AstQuarantine" : null,
        quantityAccepted: text(received.reduce((total, row) => total.add(row.accepted), zero())),
        quantityRejected: text(received.reduce((total, row) => total.add(row.rejected), zero())),
        receivedItems: [...itemRows.values()],
        assetReceiptIds,
        qualityInspectionIds,
        shipmentDelivered: !!out.shipmentDelivered,
        warnings: received.flatMap(row => row.track.warnings)
    }
    return {
        result: posting.complete(begun.op, facility.ownerPartyId, SHIPMENT, shipment.shipmentId, answer),
        receivedItems: out.receivedItems,
        shipmentDelivered: !!out.shipmentDelivered
    }
}

// ===== Purchasing's receipt-based eligibility (PUR-RETURN, F32) =====
// The assets that hold a receipt's stock now: its own asset, and those its inspections' dispositions left it in (a part
// split off or moved within quarantine), with what is on hand and what a Return to supplier disposition still holds.
function holdingAssets(receipt) {
    const inspections = receipt.assetReceiptId ? rows(INSPECTION, {assetReceiptId: receipt.assetReceiptId}) : []
    const dispositions = inspections.length
        ? Array.from(
              find(DISPOSITION)
                  .condition(
                      "qualityInspectionId",
                      "in",
                      inspections.map(row => row.qualityInspectionId)
                  )
                  .list()
          )
        : []
    const assetIds = unique(
        [receipt.assetId].concat(
            inspections.map(row => row.assetId),
            dispositions.map(r => r.resultAssetId)
        )
    )
    if (!assetIds.length) return []
    return Array.from(find(ASSET).condition("assetId", "in", assetIds).orderBy("assetId").list()).map(asset => {
        const forSupplier = dispositions
            .filter(row => row.dispositionEnumId === "QdReturnSupplier" && (row.resultAssetId || row.assetId) === asset.assetId)
            .reduce((total, row) => total.add(dec(row.quantity).subtract(dec(row.returnedQuantity))), zero())
        return {
            assetId: asset.assetId,
            statusId: asset.statusId,
            locationSeqId: asset.locationSeqId || null,
            lotId: asset.lotId || null,
            serialNumber: asset.serialNumber || null,
            quantityOnHand: dec(asset.quantityOnHandTotal),
            returnSupplierQuantity: forSupplier.compare(0) > 0 ? forSupplier : zero()
        }
    })
}
// What earlier supplier returns took of a receipt: their items linked to it, not cancelled, on a return not cancelled.
function returnedOf(assetReceiptId, exceptReturnId) {
    const items = rows(ITEM, {assetReceiptId}).filter(row => !closedItemStatuses.includes(row.statusId))
    const headerIds = unique(items.map(row => row.returnId))
    const cancelled = new Set(
        headerIds.length
            ? Array.from(find(HEADER).condition("returnId", "in", headerIds).condition("statusId", "ReturnCancelled").list()).map(
                  row => row.returnId
              )
            : []
    )
    return items
        .filter(row => !cancelled.has(row.returnId) && row.returnId !== exceptReturnId)
        .reduce((total, row) => total.add(dec(row.returnQuantity)), zero())
}
// The purchase line a receipt is of, with its order part (the buying organization and the supplier).
function receiptOrder(receipt) {
    const item = receipt.orderId
        ? one("mantle.order.OrderItem", {orderId: receipt.orderId, orderItemSeqId: receipt.orderItemSeqId})
        : null
    const part = item ? one("mantle.order.OrderPart", {orderId: item.orderId, orderPartSeqId: item.orderPartSeqId}) : null
    return {item, part}
}
// One receipt as an eligibility row: accepted (available and quarantined stock alike; a dock rejection is no stock) less
// earlier supplier returns, and the assets that hold it.
function receiptRow(receipt, order, assets) {
    const accepted = dec(receipt.quantityAccepted)
    const returned = returnedOf(receipt.assetReceiptId)
    const eligible = accepted.subtract(returned)
    const quarantined = assets
        .filter(row => row.statusId === "AstQuarantine")
        .reduce((t, row) => t.add(row.quantityOnHand), zero())
    const onHand = assets.reduce((total, row) => total.add(row.quantityOnHand), zero())
    const lotIds = unique(assets.map(row => row.lotId))
    return {
        assetReceiptId: receipt.assetReceiptId,
        shipmentId: receipt.shipmentId,
        orderId: receipt.orderId,
        orderItemSeqId: receipt.orderItemSeqId,
        productId: receipt.productId,
        vendorPartyId: order.part?.vendorPartyId || null,
        organizationPartyId: order.part?.customerPartyId || null,
        receivedDate: receipt.receivedDate,
        receivedText: dateText(receipt.receivedDate),
        lotId: lotIds[0] || null,
        acceptedQuantity: accepted,
        quarantinedQuantity: quarantined,
        onHandQuantity: onHand,
        returnedQuantity: returned,
        // what the receipt still allows, and what may be returned now: no more than its stock on hand (P14 review C)
        receiptEligibleQuantity: eligible.compare(0) > 0 ? eligible : zero(),
        eligibleQuantity: min(eligible.compare(0) > 0 ? eligible : zero(), onHand),
        issuableQuantity: min(eligible.compare(0) > 0 ? eligible : zero(), onHand),
        assets: assets.map(row => Object.assign({}, row, {quantityOnHand: row.quantityOnHand}))
    }
}
// find#ReturnableReceipts: the purchase receipts of the user's organizations (the buying organization of the order part)
// by supplier, order, product or receipt, narrowed by lot and facility (of the receipt's stock), with what each may still be
// returned. The shipment type, organization, supplier, lot and facility are conditions of the query
// (ReturnableReceiptView); the receipts are read newest first a page at a time until 200 eligible ones are found (eligible
// only unless includeIneligible), at most 5000 read (receiptRowsTruncated) (P14 review B3).
const eligibleLimit = 200,
    scanLimit = 5000
function returnableReceipts(p) {
    posting.requirePermission(["PURCHASE_ORDER_EDIT", "QUALITY_DISPOSE", "STOCK_ISSUE"])
    const userScope = posting.scope()
    if (blank(p.assetReceiptId) && blank(p.orderId) && blank(p.vendorPartyId) && blank(p.productId))
        denied("FILTER_REQUIRED", "Give a supplier, an order, a product or a receipt")
    const query = () => {
        let q = find("mantle.order.return.ReturnableReceiptView")
            .condition("shipmentTypeEnumId", "ShpTpPurchase")
            .condition("quantityAccepted", "greater", 0)
        if (userScope.organizationPartyIds)
            q = q.condition(
                "customerPartyId",
                "in",
                userScope.organizationPartyIds.length ? userScope.organizationPartyIds : ["_none_"]
            )
        for (const field of ["assetReceiptId", "orderId", "vendorPartyId", "productId", "lotId", "facilityId"])
            if (!blank(p[field])) q = q.condition(field, p[field])
        return q.orderBy("-receivedDate,-assetReceiptId")
    }
    const includeIneligible = p.includeIneligible === true || p.includeIneligible === "true"
    const receiptRows = []
    let offset = 0,
        truncated = false
    while (receiptRows.length < eligibleLimit) {
        const page = Array.from(query().offset(offset).limit(eligibleLimit).list())
        if (!page.length) break
        offset += page.length
        for (const view of page) {
            const receipt = one(RECEIPT, {assetReceiptId: view.assetReceiptId})
            const row = receiptRow(receipt, receiptOrder(receipt), holdingAssets(receipt))
            if (!includeIneligible && row.issuableQuantity.compare(0) <= 0) continue
            receiptRows.push(row)
            if (receiptRows.length >= eligibleLimit) break
        }
        if (page.length < eligibleLimit) break
        if (offset >= scanLimit) {
            truncated = true
            break
        }
    }
    return {receiptRows, receiptRowsTruncated: truncated}
}
// The supplier return, locked: its customer an internal organization of the user's scope (a purchase return), still open
// for items (created or requested).
function supplierReturn(userScope, returnId, statuses) {
    const header = blank(returnId) ? null : find(HEADER, {returnId}).forUpdate(true).one()
    if (!header) denied("RECORD_UNAVAILABLE", "Return " + (returnId || "") + " is not available")
    if (header.intercompany !== "Y" && (!header.organizationPartyId || header.organizationPartyId !== header.customerPartyId))
        denied("NOT_SUPPLIER_RETURN", "Return " + returnId + " is a customer return")
    if (!facilityScope.owns(userScope, header.customerPartyId))
        denied("RECORD_UNAVAILABLE", "Return " + returnId + " is not available")
    if (statuses && !statuses.includes(header.statusId))
        denied("RETURN_NOT_OPEN", "Return " + returnId + " is " + header.statusId)
    return header
}
// add#ReceiptToReturn: a supplier return's item for part of a receipt's accepted stock: the return, then the receipt, then its
// lot locked, the eligibility counted again (QUANTITY_EXCEEDS_ELIGIBLE), the supplier and organization the receipt's
// (SUPPLIER_MISMATCH), the asset one that holds the receipt's stock (the receipt's own, or a Return to supplier
// disposition's, by default).
function addReceiptToReturn(p) {
    posting.requirePermission(["PURCHASE_ORDER_EDIT", "QUALITY_DISPOSE"])
    const userScope = posting.scope()
    // the receipt's order line, for the share of its discounts, before the return (OrderLocks.js)
    const named = blank(p.assetReceiptId) ? null : one(RECEIPT, {assetReceiptId: p.assetReceiptId})
    if (named) ec.resource.script("component://mr-mantle/service/mantle/order/OrderLocks.js").returnedLines([named])
    const header = supplierReturn(userScope, p.returnId, ["ReturnCreated", "ReturnRequested"])
    const receipt = blank(p.assetReceiptId) ? null : find(RECEIPT, {assetReceiptId: p.assetReceiptId}).forUpdate(true).one()
    if (!receipt) denied("RECORD_UNAVAILABLE", "Receipt " + (p.assetReceiptId || "") + " is not available")
    const order = receiptOrder(receipt)
    if (!order.part || !facilityScope.owns(userScope, order.part.customerPartyId))
        denied("RECORD_UNAVAILABLE", "Receipt " + p.assetReceiptId + " is not available")
    if (order.part.vendorPartyId !== header.vendorPartyId || order.part.customerPartyId !== header.customerPartyId)
        denied("SUPPLIER_MISMATCH", "Receipt " + p.assetReceiptId + " is not from this return's supplier to its organization")
    const assets = holdingAssets(receipt)
    const lotId = unique(assets.map(row => row.lotId))[0]
    if (lotId) find("mantle.product.asset.Lot", {lotId}).forUpdate(true).one()
    const quantity = dec(p.returnQuantity)
    if (quantity.compare(0) <= 0) denied("QUANTITY_INVALID", "Give a quantity above zero")
    const row = receiptRow(receipt, order, assets)
    if (quantity.compare(row.eligibleQuantity) > 0)
        denied(
            "QUANTITY_EXCEEDS_ELIGIBLE",
            "Receipt " +
                receipt.assetReceiptId +
                " accepted " +
                text(row.acceptedQuantity) +
                ", " +
                text(row.returnedQuantity) +
                " already returned, " +
                text(row.onHandQuantity) +
                " on hand"
        )
    const preferred =
        assets.find(asset => asset.returnSupplierQuantity.compare(0) > 0 && asset.quantityOnHand.compare(0) > 0) ||
        assets.find(asset => asset.assetId === receipt.assetId && asset.quantityOnHand.compare(0) > 0) ||
        assets.find(asset => asset.quantityOnHand.compare(0) > 0)
    const assetId = blank(p.assetId) ? preferred?.assetId || receipt.assetId : p.assetId
    if (!assets.some(asset => asset.assetId === assetId))
        denied("VALUE_INVALID", "Asset " + assetId + " does not hold the stock of receipt " + receipt.assetReceiptId)
    const reason = blank(p.returnReasonEnumId) ? "RrsnDefective" : p.returnReasonEnumId
    const created = call("create#" + ITEM, {
        returnId: header.returnId,
        statusId: header.statusId,
        returnReasonEnumId: reason,
        returnResponseEnumId: blank(p.returnResponseEnumId) ? "RrspCredit" : p.returnResponseEnumId,
        responseImmediate: "N",
        itemTypeEnumId: order.item?.itemTypeEnumId || "ItemInventory",
        productId: receipt.productId,
        description: blank(p.description) ? order.item?.itemDescription || null : p.description,
        orderId: receipt.orderId,
        orderItemSeqId: receipt.orderItemSeqId,
        returnQuantity: quantity,
        returnPrice: dec(order.item?.unitAmount),
        assetReceiptId: receipt.assetReceiptId,
        assetId
    })
    // the discounts and charges of what is billed by now; settle#Return works them out again (ReturnSettlement.js)
    const {returnItemSeqId} = created
    ec.resource.script("component://mr-mantle/service/mantle/order/ReturnAdjustments.js").store(one(ITEM, {returnId: header.returnId, returnItemSeqId}))
    return {returnItemSeqId, assetId, eligibleQuantity: row.eligibleQuantity.subtract(quantity)}
}

// ===== the supplier return's shipment =====
// The supplier return shipment, locked: a purchase return from a facility of the user's organizations (its first route
// segment's origin, as issue#Asset reads it) that has not been packed or shipped.
function supplierShipment(userScope, shipmentId, statuses = null) {
    const shipment = blank(shipmentId) ? null : find(SHIPMENT, {shipmentId}).forUpdate(true).one()
    if (!shipment) denied("RECORD_UNAVAILABLE", "Shipment " + (shipmentId || "") + " is not available")
    if (shipment.shipmentTypeEnumId !== "ShpTpPurchaseReturn")
        denied("RETURN_SHIPMENT_REQUIRED", "Shipment " + shipmentId + " is not a supplier return")
    const origin = rows("mantle.shipment.ShipmentRouteSegment", {shipmentId})
        .sort((a, b) => String(a.shipmentRouteSegmentSeqId).localeCompare(String(b.shipmentRouteSegmentSeqId)))
        .find(segment => segment.originFacilityId)?.originFacilityId
    if (!origin) denied("FACILITY_REQUIRED", "Supplier return " + shipmentId + " has no origin facility")
    const facility = posting.facility(userScope, origin)
    if ((statuses || []).length ? !statuses.includes(shipment.statusId) : shippedStatuses.includes(shipment.statusId))
        denied("SHIPMENT_CLOSED", "Supplier return " + shipmentId + " is " + shipment.statusId)
    return {shipment, facility}
}
const issuedOn = shipmentItemSourceId => sum(rows(ISSUANCE, {shipmentItemSourceId}), "quantity")
// The Return to supplier dispositions that hold an asset and have not shipped all they hold, oldest first.
function returnDispositions(assetId) {
    return Array.from(
        find(DISPOSITION, {dispositionEnumId: "QdReturnSupplier"})
            .condition(
                ec.entity.conditionFactory.makeCondition(
                    [
                        ec.entity.conditionFactory.makeCondition("resultAssetId", "equals", assetId),
                        ec.entity.conditionFactory.makeCondition("assetId", "equals", assetId)
                    ],
                    "or"
                )
            )
            .orderBy("qualityInspectionId,dispositionSeqId")
            .list()
    ).filter(row => (row.resultAssetId || row.assetId) === assetId && dec(row.quantity).compare(dec(row.returnedQuantity)) > 0)
}
// issue#SupplierReturnStock: a quantity of the stock a supplier return item names (its asset, or another that holds its
// receipt's stock) issued to the item's source on the shipment through issue#AnyAssetForShipmentItemSource with that asset,
// packed into the shipment's package. Held (quarantined) stock needs QUALITY_DISPOSE and, when an inspection holds it, a
// Return to supplier disposition that covers the quantity (RETURN_NOT_DISPOSED); the disposition's returnedQuantity rises and
// its inspection's heldQuantity falls by it. The expiry gate is off on a purchase return (F424).
function issueSupplierReturn(p) {
    const begun = posting.begin(
        p,
        "SupplierReturnIssue",
        ["QUALITY_DISPOSE", "STOCK_ISSUE"],
        ["shipmentId", "returnId", "returnItemSeqId", "assetId", "quantity"]
    )
    if (begun.previous) return begun.previous
    const userScope = posting.scope()
    const {shipment, facility} = supplierShipment(userScope, p.shipmentId)
    const source = Array.from(
        find(SOURCE, {shipmentId: shipment.shipmentId, returnId: p.returnId, returnItemSeqId: p.returnItemSeqId})
            .forUpdate(true)
            .list()
    ).find(row => row.statusId !== "SisCancelled")
    if (!source) denied("RETURN_ITEM_NOT_ON_SHIPMENT", "Return item " + p.returnId + ":" + p.returnItemSeqId + " is not on it")
    const header = find(HEADER, {returnId: p.returnId}).forUpdate(true).one()
    const item = find(ITEM, {returnId: p.returnId, returnItemSeqId: p.returnItemSeqId}).forUpdate(true).one()
    if (item.statusId !== "ReturnApproved")
        denied("RETURN_NOT_APPROVED", "Return item " + p.returnItemSeqId + " is " + item.statusId + ", not approved")
    const receipt = item.assetReceiptId ? one(RECEIPT, {assetReceiptId: item.assetReceiptId}) : null
    const assetId = blank(p.assetId) ? item.assetId : p.assetId
    if (blank(assetId)) denied("ASSET_REQUIRED", "Choose the stock to send back")
    if (receipt && assetId !== item.assetId && !holdingAssets(receipt).some(row => row.assetId === assetId))
        denied("VALUE_INVALID", "Asset " + assetId + " does not hold the stock of receipt " + receipt.assetReceiptId)
    const asset = posting.stock(userScope, assetId, p.quantity)
    const settledAnswer = posting.settled(begun.op)
    if (settledAnswer) return settledAnswer
    if (asset.productId !== item.productId)
        denied("PRODUCT_MISMATCH", "Asset " + assetId + " is not the product of return item " + p.returnItemSeqId)
    if (asset.facilityId !== facility.facilityId)
        denied("OTHER_FACILITY", "Asset " + assetId + " is not at " + facility.facilityId + ", where the return ships from")
    if (!issuableStatuses.includes(asset.statusId))
        denied("NOT_ISSUABLE", "Asset " + assetId + " is " + asset.statusId + " and is not sent back from here")
    // the return's organization sends back its own stock (P14 review C)
    if (asset.ownerPartyId && asset.ownerPartyId !== header.customerPartyId)
        denied("OWNER_MISMATCH", "Asset " + assetId + " is owned by " + asset.ownerPartyId + ", not the returning organization")
    // held stock, quarantined or on hold, goes back only with disposition authority (P14 review B5)
    const held = ["AstQuarantine", "AstOnHold"].includes(asset.statusId)
    if (held && !access.has("QUALITY_DISPOSE")) denied("PERMISSION_DENIED", "QUALITY_DISPOSE is required to send held stock back")
    const quantity = dec(p.quantity)
    const remaining = dec(source.quantity).subtract(issuedOn(source.shipmentItemSourceId))
    if (quantity.compare(remaining) > 0)
        denied("QUANTITY_EXCEEDS_REMAINING", "Return item " + p.returnItemSeqId + " has " + text(remaining) + " left to send")
    // held stock an inspection holds goes back only as far as its Return to supplier dispositions cover it
    const dispositions = held ? returnDispositions(assetId) : []
    const inspected =
        held &&
        (find(INSPECTION, {assetId}).condition("statusId", "not-equals", "QiCancelled").count() > 0 ||
            find(DISPOSITION, {resultAssetId: assetId}).count() > 0)
    const covered = dispositions.reduce((total, row) => total.add(dec(row.quantity).subtract(dec(row.returnedQuantity))), zero())
    if (inspected && quantity.compare(covered) > 0)
        denied(
            "RETURN_NOT_DISPOSED",
            "Asset " + assetId + " is held by an inspection; " + text(covered) + " is disposed of as Return to supplier"
        )
    const issued = call("mantle.product.AssetServices.issue#AnyAssetForShipmentItemSource", {
        shipmentItemSourceId: source.shipmentItemSourceId,
        quantity,
        assetId
    })
    if (dec(issued.quantityRemaining).compare(0) > 0)
        denied("ISSUE_FAILED", "Asset " + assetId + " could issue only " + text(quantity.subtract(dec(issued.quantityRemaining))))
    call("mantle.shipment.ShipmentServices.add#ItemToPackage", {
        shipmentId: shipment.shipmentId,
        productId: item.productId,
        quantity
    })
    const notHandled = remaining.subtract(quantity)
    call("update#" + SOURCE, {
        shipmentItemSourceId: source.shipmentItemSourceId,
        quantityNotHandled: notHandled.compare(0) > 0 ? notHandled : zero(),
        statusId: notHandled.compare(0) > 0 ? source.statusId : "SisPacked"
    })
    if (["ShipInput", "ShipScheduled"].includes(shipment.statusId))
        call("update#" + SHIPMENT, {shipmentId: shipment.shipmentId, statusId: "ShipPicked"})
    // the dispositions it consumed: returned quantity up, the inspection's held quantity down
    let left = quantity
    const consumed = []
    for (const row of dispositions) {
        if (left.compare(0) <= 0) break
        const take = min(dec(row.quantity).subtract(dec(row.returnedQuantity)), left)
        call("update#" + DISPOSITION, {
            qualityInspectionId: row.qualityInspectionId,
            dispositionSeqId: row.dispositionSeqId,
            returnedQuantity: dec(row.returnedQuantity).add(take)
        })
        const inspection = find(INSPECTION, {qualityInspectionId: row.qualityInspectionId}).forUpdate(true).one()
        const heldAfter = dec(inspection.heldQuantity).subtract(take)
        call("update#" + INSPECTION, {
            qualityInspectionId: row.qualityInspectionId,
            heldQuantity: heldAfter.compare(0) > 0 ? heldAfter : zero()
        })
        if (inspection.assetReceiptId)
            call("mantle.account.InvoiceMatchServices.queue#MatchReevaluation", {
                assetReceiptId: inspection.assetReceiptId,
                orderId: inspection.orderId || null,
                orderItemSeqId: inspection.orderItemSeqId || null,
                staleReason: "Supplier return " + p.returnId + " shipped stock of inspection " + row.qualityInspectionId
            })
        consumed.push({
            qualityInspectionId: row.qualityInspectionId,
            dispositionSeqId: row.dispositionSeqId,
            quantity: text(take)
        })
        left = left.subtract(take)
    }
    // released stock sent back leaves the receipt's bill match base too (impl-purchasing F-P8-4): its bills are evaluated
    // again; a failure to queue them is logged and the issue stands
    if (left.compare(0) > 0 && receipt)
        try {
            call("mantle.account.InvoiceMatchServices.queue#MatchReevaluation", {
                assetReceiptId: receipt.assetReceiptId,
                orderId: receipt.orderId || null,
                orderItemSeqId: receipt.orderItemSeqId || null,
                staleReason:
                    "Supplier return " + p.returnId + " sent back " + text(left) + " of receipt " + receipt.assetReceiptId
            })
        } catch (error) {
            ec.message.clearErrors()
            ec.logger.error("Bill matches of receipt " + receipt.assetReceiptId + " were not queued: " + error.message)
        }
    return posting.complete(begun.op, facility.ownerPartyId, SOURCE, source.shipmentItemSourceId, {
        resultCode: "ISSUED",
        shipmentId: shipment.shipmentId,
        returnId: item.returnId,
        returnItemSeqId: item.returnItemSeqId,
        assetId,
        statusId: asset.statusId,
        locationSeqId: asset.locationSeqId || null,
        quantity: text(quantity),
        remainingQuantity: text(notHandled.compare(0) > 0 ? notHandled : zero()),
        dispositions: consumed
    })
}
// ship#SupplierReturn: the supplier return shipment, every source issued (OUTSTANDING names what is not), packed and shipped
// through Mantle's pack#Shipment and ship#Shipment, a tracking code kept on its route segment's packages; each return item
// whose authorized quantity was issued goes to ReturnShipped, and the return when every item has
// (checkUpdate#ReturnHeaderStatus). Settlement stays Accounting's settle#Return.
function shipSupplierReturn(p) {
    // Keep the original request fingerprint for callers that leave the ship date unspecified.
    const requestFields = ["shipmentId", "trackingCode"]
    if (p.actualStartDate) requestFields.push("actualStartDate")
    const begun = posting.begin(p, "SupplierReturnShip", "SHIPMENT_SHIP", requestFields)
    if (begun.previous) return begun.previous
    const userScope = posting.scope()
    const {shipment, facility} = supplierShipment(userScope, p.shipmentId, [
        "ShipInput",
        "ShipScheduled",
        "ShipPicked",
        "ShipPacked"
    ])
    const sources = Array.from(
        find(SOURCE, {shipmentId: shipment.shipmentId}).orderBy("shipmentItemSourceId").forUpdate(true).list()
    ).filter(row => row.statusId !== "SisCancelled")
    const settledAnswer = posting.settled(begun.op)
    if (settledAnswer) return settledAnswer
    const outstanding = sources
        .map(row => ({row, left: dec(row.quantity).subtract(issuedOn(row.shipmentItemSourceId))}))
        .filter(entry => entry.left.compare(0) > 0)
    if (!sources.length) denied("NOTHING_TO_SHIP", "Supplier return " + shipment.shipmentId + " has no items")
    if (outstanding.length)
        denied(
            "OUTSTANDING",
            "Not yet sent: " +
                outstanding.map(entry => entry.row.returnId + ":" + entry.row.returnItemSeqId + " " + text(entry.left)).join(", ")
        )
    if (shipment.statusId !== "ShipPacked")
        call("mantle.shipment.ShipmentServices.pack#Shipment", {shipmentId: shipment.shipmentId})
    call("mantle.shipment.ShipmentServices.ship#Shipment", {shipmentId: shipment.shipmentId, actualStartDate: p.actualStartDate})
    if (!blank(p.trackingCode))
        for (const row of rows("mantle.shipment.ShipmentPackageRouteSeg", {shipmentId: shipment.shipmentId}))
            uncheckedCall("update#mantle.shipment.ShipmentPackageRouteSeg", {
                shipmentId: row.shipmentId,
                shipmentPackageSeqId: row.shipmentPackageSeqId,
                shipmentRouteSegmentSeqId: row.shipmentRouteSegmentSeqId,
                trackingCode: String(p.trackingCode).trim()
            })
    const shippedItems = []
    const returnIds = unique(sources.map(row => row.returnId)).sort()
    for (const returnId of returnIds) {
        find(HEADER, {returnId}).forUpdate(true).one()
        const keys = unique(sources.filter(row => row.returnId === returnId).map(row => row.returnItemSeqId)).sort()
        for (const returnItemSeqId of keys) {
            const item = find(ITEM, {returnId, returnItemSeqId}).forUpdate(true).one()
            if (item.statusId !== "ReturnApproved") continue
            const issued = Array.from(find(SOURCE, {returnId, returnItemSeqId}).list())
                .filter(row => row.statusId !== "SisCancelled")
                .reduce((total, row) => total.add(issuedOn(row.shipmentItemSourceId)), zero())
            if (issued.compare(dec(item.returnQuantity)) < 0) continue
            // with the discounts and charges that come back with it
            for (const adjustment of rows(ITEM, {returnId, parentItemSeqId: returnItemSeqId}).filter(row => row.statusId === "ReturnApproved"))
                call("update#" + ITEM, {returnId, returnItemSeqId: adjustment.returnItemSeqId, statusId: "ReturnShipped"})
            call("update#" + ITEM, {returnId, returnItemSeqId, statusId: "ReturnShipped"})
            shippedItems.push({returnId, returnItemSeqId, quantity: text(issued)})
        }
        call("mantle.order.ReturnServices.checkUpdate#ReturnHeaderStatus", {
            returnId,
            statusId: "ReturnShipped",
            itemStatusIds: ["ReturnShipped", "ReturnCancelled"]
        })
    }
    return posting.complete(begun.op, facility.ownerPartyId, SHIPMENT, shipment.shipmentId, {
        resultCode: "SHIPPED",
        shipmentId: shipment.shipmentId,
        facilityId: facility.facilityId,
        returnIds,
        shippedItems,
        trackingCode: blank(p.trackingCode) ? null : String(p.trackingCode).trim()
    })
}

// ===== the return label =====
// Customer Service's return label (request#ReturnLabel) on the shipping gateway path (P13, F331): the request is recorded
// and committed first (recordReturnLabel, record#ReturnLabelRequest: the return, its open return shipment's package and
// route segment, and a ShippingGatewayRequest), then the carrier is called outside any transaction that could roll back,
// and an earlier request that got no answer is asked about before any retry (Shipping.js sendOne).
function requestReturnLabel(p) {
    const shipping = ec.resource.script("component://mr-mantle/service/mantle/shipment/Shipping.js")
    const begun = posting.preflight(p, "ReturnLabelRequest", ["SHIPMENT_SHIP", "RETURN_AUTHORIZE"], ["returnId"])
    if (begun.previous) return begun.previous
    const recorded = lib.probe("mantle.shipment.WarehouseTaskServices.record#ReturnLabelRequest", p).recorded
    const plan = recorded.plan
    if (recorded.answer) return shipping.finish(begun.op, plan, Object.assign({unknownCount: 0}, recorded.answer))
    const item = plan.packages[0]
    const sent = shipping.sendOne(plan, item)
    const routeSeg = one("mantle.shipment.ShipmentPackageRouteSeg", {
        shipmentId: plan.shipmentId,
        shipmentPackageSeqId: item.shipmentPackageSeqId,
        shipmentRouteSegmentSeqId: plan.shipmentRouteSegmentSeqId
    })
    const states = {done: "LABEL_REQUESTED", unknown: "LABEL_PENDING", pending: "LABEL_PENDING", failed: "LABEL_FAILED"}
    const answer = Object.assign({}, recorded.base, {
        resultCode: states[sent.state] || "LABEL_FAILED",
        trackingCode: routeSeg?.trackingCode || null,
        labelUrl: routeSeg?.labelUrl || null,
        shippingGatewayRequestId: item.requestId,
        reasonCode: sent.reasonCode || null,
        message: sent.message || null,
        unknownCount: sent.state === "unknown" || sent.state === "pending" ? 1 : 0
    })
    return shipping.finish(begun.op, plan, answer)
}
// record#ReturnLabelRequest, in its own transaction: the return and its open return shipment locked, the package and route
// segment made when missing, and the label's request row (or an answer at once: a label there, no gateway, a call under way).
function recordReturnLabel(p) {
    const shipping = ec.resource.script("component://mr-mantle/service/mantle/shipment/Shipping.js")
    posting.requirePermission(["SHIPMENT_SHIP", "RETURN_AUTHORIZE"])
    const userScope = posting.scope()
    const header = blank(p.returnId) ? null : one(HEADER, {returnId: p.returnId})
    if (!header?.organizationPartyId || header.organizationPartyId !== header.vendorPartyId || !facilityScope.owns(userScope, header.organizationPartyId))
        denied("RECORD_UNAVAILABLE", "Return " + (p.returnId || "") + " is not available")
    if (!["ReturnApproved", "ReturnShipped"].includes(header.statusId))
        denied(
            "RETURN_NOT_APPROVED",
            "Return " + p.returnId + " is " + header.statusId + ": a label is issued once it is approved"
        )
    const shipmentIds = unique(rows(SOURCE, {returnId: header.returnId}).map(row => row.shipmentId)).sort()
    const shipmentId = shipmentIds.find(id => {
        const row = one(SHIPMENT, {shipmentId: id})
        return row?.shipmentTypeEnumId === "ShpTpSalesReturn" && !["ShipCancelled", "ShipDelivered"].includes(row.statusId)
    })
    if (!shipmentId) denied("RETURN_NO_SHIPMENT", "Return " + p.returnId + " has no open return shipment")
    find(SHIPMENT, {shipmentId}).forUpdate(true).one()
    find(HEADER, {returnId: header.returnId}).forUpdate(true).one()
    let segment = rows("mantle.shipment.ShipmentRouteSegment", {shipmentId}).sort((a, b) =>
        String(a.shipmentRouteSegmentSeqId).localeCompare(String(b.shipmentRouteSegmentSeqId))
    )[0]
    if (!segment) {
        const made = call("create#mantle.shipment.ShipmentRouteSegment", {shipmentId, destinationFacilityId: header.facilityId})
        segment = one("mantle.shipment.ShipmentRouteSegment", {
            shipmentId,
            shipmentRouteSegmentSeqId: made.shipmentRouteSegmentSeqId
        })
    }
    let packageSeqId = rows("mantle.shipment.ShipmentPackage", {shipmentId})[0]?.shipmentPackageSeqId
    if (!packageSeqId) packageSeqId = call("create#mantle.shipment.ShipmentPackage", {shipmentId}).shipmentPackageSeqId
    if (!blank(p.weight)) {
        if (!(Number(String(p.weight)) > 0)) denied("WEIGHT_INVALID", "The package's weight must be above zero")
        if (blank(p.weightUomId)) denied("WEIGHT_UNIT_REQUIRED", "Give the weight's unit")
        call("update#mantle.shipment.ShipmentPackage", {
            shipmentId,
            shipmentPackageSeqId: packageSeqId,
            weight: p.weight,
            weightUomId: p.weightUomId
        })
    }
    const routeSeg = shipping.routeSegOf(shipmentId, packageSeqId, segment.shipmentRouteSegmentSeqId)
    const base = {
        shipmentId,
        returnId: header.returnId,
        shipmentPackageSeqId: packageSeqId,
        shipmentRouteSegmentSeqId: segment.shipmentRouteSegmentSeqId
    }
    const plan = {
        kind: "label",
        shipmentId,
        shipmentRouteSegmentSeqId: segment.shipmentRouteSegmentSeqId,
        organizationPartyId: header.vendorPartyId,
        shippingGatewayConfigId: null,
        packages: []
    }
    if (shipping.activeLabel(routeSeg))
        return {
            recorded: {
                plan,
                base,
                answer: Object.assign({}, base, {
                    resultCode: "LABEL_EXISTS",
                    trackingCode: routeSeg.trackingCode || null,
                    labelUrl: routeSeg.labelUrl || null
                })
            }
        }
    // the gateway worked out in this transaction from the segment as it is now, so a segment made here counts (P13 review A1)
    const gateway = shipping.gatewayFor(one(SHIPMENT, {shipmentId}), segment)
    if (
        gateway?.requestLabelsServiceName &&
        !shipping.servesCarrier(gateway, one(SHIPMENT, {shipmentId}), segment.carrierPartyId)
    )
        denied("GATEWAY_NOT_FOR_CARRIER", "Gateway " + gateway.shippingGatewayConfigId + " does not serve the segment's carrier")
    if (gateway?.requestLabelsServiceName && gateway.testMode === "Y" && !shipping.testGatewayAllowed(header.vendorPartyId))
        denied(
            "TEST_GATEWAY",
            "Gateway " + gateway.shippingGatewayConfigId + " is a test gateway, not allowed for " + header.vendorPartyId
        )
    if (!gateway?.requestLabelsServiceName)
        return {
            recorded: {
                plan,
                base,
                answer: Object.assign({}, base, {
                    resultCode: "LABEL_NOT_CONFIGURED",
                    trackingCode: null,
                    labelUrl: null,
                    message:
                        "No shipping gateway applies to return shipment " + shipmentId + "; its package is ready for the carrier"
                })
            }
        }
    plan.shippingGatewayConfigId = gateway.shippingGatewayConfigId
    plan.shipmentMethodEnumId = segment.shipmentMethodEnumId || null
    const packageRow = one("mantle.shipment.ShipmentPackage", {shipmentId, shipmentPackageSeqId: packageSeqId})
    plan.packages.push(shipping.planPackage("label", shipmentId, segment, gateway, packageRow, p.operationKey))
    return {recorded: {plan, base, answer: null}}
}

const operations = {
    receive,
    returnableReceipts,
    addReceiptToReturn,
    issueSupplierReturn,
    shipSupplierReturn,
    requestReturnLabel,
    recordReturnLabel
}
;({
    holdingAssets,
    returnedOf,
    execute(op, parameters) {
        if (!operations[op]) throw new Error("Unknown return stock operation " + op)
        return operations[op](parameters)
    }
})
