// A shipment is a physical movement. Commercial responsibility stays with the source, even when several sellers
// dispatch from the same facility. The origin and destination operators may differ from the owners of the goods.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const facilities = ec.resource.script("component://mr-mantle/service/mantle/facility/FacilityScope.js")
const {find, one, rows, denied} = lib
const SHIPMENT = "mantle.shipment.Shipment"
const SOURCE = SHIPMENT + "ItemSource"
const OUTGOING = ["ShpTpSales", "ShpTpOutgoing", "ShpTpTransfer", "ShpTpPurchaseReturn"]
const INCOMING = ["ShpTpIncoming", "ShpTpSalesReturn"]
const SEGMENT = SHIPMENT + "RouteSegment"
const PACKAGE = SHIPMENT + "PackageRouteSeg"
const REQUEST = "mantle.shipment.carrier.ShippingGatewayRequest"
const LABEL = SHIPMENT + "PackageLabel"
const PART = "mantle.order.OrderPart"
const internal = partyId => partyId && one("mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"}) ? partyId : null
const {unique} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const single = list => {
    const ids = unique(list)
    return ids.length === 1 ? ids[0] : null
}
const unavailable = () => denied("RECORD_UNAVAILABLE", "The shipment or its source is not available")
const conflict = () => denied("SHIPMENT_SOURCE_CONFLICT", "The shipment line does not match its source")
const lock = shipmentId => find(SHIPMENT, {shipmentId}).useCache(false).forNoKeyUpdate(true).one() || unavailable()
const active = shipmentId => rows(SOURCE, {shipmentId}).filter(line => line.statusId !== "SisCancelled")
function route(shipmentId) {
    const segments = Array.from(find(SEGMENT, {shipmentId}).orderBy("shipmentRouteSegmentSeqId").list())
    return {first: segments[0], last: segments[segments.length - 1]}
}
function operators(shipment, path) {
    const origin = path.first?.originFacilityId
    const dest = path.last?.destinationFacilityId
    return {
        dispatchOrganizationPartyId: internal(origin ? facilities.facilityOrganization(origin) : shipment.fromPartyId),
        receiptOrganizationPartyId: internal(dest ? facilities.facilityOrganization(dest) : shipment.toPartyId)
    }
}
// Check every added part, including a part added through the generic line service. A consolidated shipment cannot
// change the address, departure facility or carrier of its earlier orders.
function compatible(shipment, part, path, others) {
    const mismatch = (a, b) => a && b && a !== b
    if (mismatch(shipment.toPartyId, part.customerPartyId))
        denied("CONSIGNEE_MISMATCH", "The shipment is for another customer")
    const previous = new Set()
    for (const line of others) {
        if (!line.orderId || !line.orderPartSeqId) continue
        const key = line.orderId + ":" + line.orderPartSeqId
        if (previous.has(key) || (line.orderId === part.orderId && line.orderPartSeqId === part.orderPartSeqId)) continue
        previous.add(key)
        const old = one(PART, {orderId: line.orderId, orderPartSeqId: line.orderPartSeqId})
        if (!old || old.customerPartyId !== part.customerPartyId)
            denied("CONSIGNEE_MISMATCH", "The order parts are for different customers")
        if (["postalContactMechId", "facilityId", "carrierPartyId", "shipmentMethodEnumId"].some(key =>
            (old[key] || null) !== (part[key] || null)))
            denied("ROUTE_MISMATCH", "The order parts need different routes")
    }
    if (previous.size && (mismatch(path.first?.carrierPartyId, part.carrierPartyId) ||
        mismatch(path.first?.shipmentMethodEnumId, part.shipmentMethodEnumId) ||
        mismatch(path.last?.destPostalContactMechId, part.postalContactMechId) ||
        mismatch(internal(part.customerPartyId) ? path.last?.destinationFacilityId : path.first?.originFacilityId, part.facilityId)))
        denied("ROUTE_MISMATCH", "The order part does not match the shipment route")
}
// An order part ships once it, or its whole order, is approved, and never of an order not placed, held or closed.
const placed = ["OrderPlaced", "OrderProcessing", "OrderApproved", "OrderSent", "OrderCompleted"]
const approved = ["OrderApproved", "OrderSent"]
const shippable = (header, part) =>
    placed.includes(header?.statusId) && (approved.includes(part?.statusId) || approved.includes(header.statusId))
// A purchase order, whose buyer is one of our organizations and its seller is not, is received: no outgoing shipment, picklist or load
// takes a part of it. One between two of our organizations ships.
const isReceived = part => lib.isInternalParty(part?.customerPartyId) && !lib.isInternalParty(part.vendorPartyId)
const receivedText = part => "Order " + part.orderId + " is a purchase order: it is received, not shipped"
function requireOutgoing(part) {
    if (isReceived(part)) denied("IS_PURCHASE", receivedText(part))
}
// A shipment put on a picklist: not one that comes in. Its type alone does not say so for one of type Purchase, which an order between
// two of our organizations has too.
function requireOutgoingShipment(shipment) {
    const received = () =>
        active(shipment.shipmentId).some(
            line =>
                line.orderId &&
                line.orderPartSeqId &&
                isReceived(one(PART, {orderId: line.orderId, orderPartSeqId: line.orderPartSeqId}))
        )
    if (shipment && (INCOMING.includes(shipment.shipmentTypeEnumId) || received()))
        denied("SHIPMENT_INCOMING", "Shipment " + shipment.shipmentId + " is received, not shipped")
}
function checkPart(shipmentId, part) {
    const shipment = lock(shipmentId)
    if (OUTGOING.includes(shipment.shipmentTypeEnumId)) requireOutgoing(part)
    if (!["ShipInput", "ShipScheduled", "ShipPicked"].includes(shipment.statusId))
        denied("SHIPMENT_CLOSED", "The shipment is no longer open")
    const path = route(shipmentId)
    const lines = active(shipmentId)
    compatible(shipment, part, path, lines)
    if (lib.personCall()) {
        const scope = facilities.scope()
        const org = part.organizationPartyId || internal(part.vendorPartyId) || internal(part.customerPartyId)
        const ops = operators(shipment, path)
        if (!facilities.owns(scope, org) || !facilities.owns(scope, ops.dispatchOrganizationPartyId || ops.receiptOrganizationPartyId))
            unavailable()
    }
}
function stock(row, part, ops) {
    if (row.orderId && row.orderItemSeqId) {
        const ids = unique(rows("mantle.product.issuance.AssetReservation", {
            orderId: row.orderId, orderItemSeqId: row.orderItemSeqId
        }).filter(item => toDecimal(item.quantityNotIssued ?? 0).compare(0) > 0).map(item => item.assetId))
        if (ids.length) return single(Array.from(find("mantle.product.asset.Asset")
            .condition("assetId", "in", ids).selectField("ownerPartyId").list(), item => item.ownerPartyId))
    }
    return internal(part?.vendorPartyId) || ops.dispatchOrganizationPartyId || ops.receiptOrganizationPartyId
}
function source(row, original) {
    if (original) {
        for (const key of ["shipmentId", "productId", "orderId", "orderItemSeqId", "returnId", "returnItemSeqId",
            "orderPartSeqId", "vendorPartyId"])
            if ((row[key] || null) !== (original[key] || null)) conflict()
        const changed = key => (row[key] || null) !== (original[key] || null)
        if (changed("dispatchOrganizationPartyId") || changed("receiptOrganizationPartyId")) {
            const ops = operators(lock(row.shipmentId), route(row.shipmentId))
            if (Object.keys(ops).some(key => (row[key] || null) !== ops[key])) conflict()
        }
        if (changed("stockOwnerPartyId")) {
            const ids = movements(row.shipmentItemSourceId)
            if (!ids.length || single(ids) !== (row.stockOwnerPartyId || null)) conflict()
        }
        return
    }
    const shipment = lock(row.shipmentId)
    const path = route(row.shipmentId)
    const ops = operators(shipment, path)
    const orderId = row.orderId
    let part
    if (orderId) {
        const item = row.orderItemSeqId && one("mantle.order.OrderItem", {orderId, orderItemSeqId: row.orderItemSeqId})
        if (row.orderItemSeqId && (!item || (item.productId && item.productId !== row.productId))) conflict()
        const partId = item?.orderPartSeqId || row.orderPartSeqId || single(rows(PART, {orderId}).map(r => r.orderPartSeqId))
        part = partId && one(PART, {orderId, orderPartSeqId: partId})
        if (!part || (row.orderPartSeqId && part.orderPartSeqId !== row.orderPartSeqId)) conflict()
        compatible(shipment, part, path, active(row.shipmentId))
    }
    if (row.returnItemSeqId) {
        const {returnId, returnItemSeqId} = row
        const item = returnId && one("mantle.order.return.ReturnItem", {returnId, returnItemSeqId})
        if (!item || (item.productId && item.productId !== row.productId)) conflict()
    }
    const returned = row.returnId && one("mantle.order.return.ReturnHeader", {returnId: row.returnId})
    if (row.returnId && !returned) conflict()
    row.orderPartSeqId = part?.orderPartSeqId || null
    row.vendorPartyId = part?.vendorPartyId || returned?.vendorPartyId || null
    row.stockOwnerPartyId = stock(row, part, ops)
    row.dispatchOrganizationPartyId = ops.dispatchOrganizationPartyId
    row.receiptOrganizationPartyId = ops.receiptOrganizationPartyId
}
const owners = line => [internal(line.vendorPartyId), internal(line.stockOwnerPartyId),
    line.dispatchOrganizationPartyId, line.receiptOrganizationPartyId]
// Physical pick sheets and full shipment detail include package contents. A seller with only some of
// the lines may use its own order's source rows and customer tracking, never another seller's quantities.
function requireAll(shipmentId) {
    if (!lib.personCall()) return
    const scope = facilities.scope()
    if (!scope.organizationPartyIds) return
    const lines = rows(SOURCE, {shipmentId})
    if (lines.some(line => !owners(line).some(id => facilities.owns(scope, id)))) unavailable()
    if (!lines.length) {
        const shipment = one(SHIPMENT, {shipmentId})
        if (!shipment || !Object.values(operators(shipment, route(shipmentId))).some(id => facilities.owns(scope, id)))
            unavailable()
    }
}
function common(shipmentId) {
    const lines = active(shipmentId)
    if (lines.length) return single(lines.flatMap(owners))
    const shipment = one(SHIPMENT, {shipmentId})
    return shipment ? single(Object.values(operators(shipment, route(shipmentId)))) : null
}
function evidence(row) {
    row.organizationPartyId = row.shipmentId ? common(row.shipmentId) : null
}
function exception(row) {
    const line = one(SOURCE, {shipmentItemSourceId: row.shipmentItemSourceId})
    if (!line || line.shipmentId !== row.shipmentId) conflict()
    row.organizationPartyId = line.dispatchOrganizationPartyId
}
function refreshEvidence(row) {
    const shipmentId = row.shipmentId
    if (!shipmentId) return
    const organizationPartyId = common(shipmentId)
    for (const entity of [PACKAGE, REQUEST, LABEL]) {
        const list = rows(entity, {shipmentId})
        if (list.some(r => (r.organizationPartyId || null) !== organizationPartyId))
            find(entity, {shipmentId}).updateAll({organizationPartyId})
        // a label's kept file is read by who reads the label
        const ids = entity === LABEL ? list.map(r => r.shipmentPackageLabelId) : []
        if (ids.length)
            find("mantle.record.RecordContent", {recordEntityName: LABEL}).condition("recordId", "in", ids).updateAll({organizationPartyId})
    }
}
function refreshRoute(row, original) {
    const shipmentId = row.shipmentId || original?.shipmentId
    const lines = rows(SOURCE, {shipmentId})
    if (!lines.length) return
    if (original && ["originFacilityId", "destinationFacilityId"].every(k => row[k] === original[k]) &&
        one(SEGMENT, {shipmentId, shipmentRouteSegmentSeqId: row.shipmentRouteSegmentSeqId})) return
    const shipment = lock(shipmentId)
    const ops = operators(shipment, route(shipmentId))
    if (lines.some(line => Object.keys(ops).some(key => (line[key] || null) !== ops[key]))) {
        find(SOURCE, {shipmentId}).updateAll(ops)
        refreshEvidence(row)
    }
}
function movements(shipmentItemSourceId) {
    const issued = rows("mantle.product.issuance.AssetIssuance", {shipmentItemSourceId})
    const items = issued.length ? issued : rows("mantle.product.receipt.AssetReceipt", {shipmentItemSourceId})
    return items.map(item => item.organizationPartyId)
}
function movement(row, original) {
    if (original && original.shipmentItemSourceId === row.shipmentItemSourceId) return
    const shipmentItemSourceId = row.shipmentItemSourceId
    if (!shipmentItemSourceId || !row.organizationPartyId) return
    const line = find(SOURCE, {shipmentItemSourceId}).forNoKeyUpdate(true).one()
    if (!line || (row.shipmentId && line.shipmentId !== row.shipmentId)) conflict()
    if (row.orderId && line.orderId && (row.orderId !== line.orderId || row.orderItemSeqId !== line.orderItemSeqId)) conflict()
    const stockOwnerPartyId = single(movements(shipmentItemSourceId))
    if ((line.stockOwnerPartyId || null) !== stockOwnerPartyId) {
        find(SOURCE, {shipmentItemSourceId}).updateAll({stockOwnerPartyId})
        refreshEvidence(line)
    }
}
// A shipment's file stays on its shipment, which says who reads it
function content(row, original) {
    if (original && (row.shipmentId || null) !== (original.shipmentId || null)) unavailable()
}
;({
    content,
    source,
    evidence,
    exception,
    refreshEvidence,
    refreshRoute,
    movement,
    checkPart,
    requireAll,
    shippable,
    isReceived,
    receivedText,
    requireOutgoing,
    requireOutgoingShipment
})
