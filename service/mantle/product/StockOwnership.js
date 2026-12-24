// Freeze the operating organization before a serialized issue changes the current owner.
// The parent locks keep a simultaneous transfer or facility change on one side of the event.
const {find, one, checkedOne, denied, call, uncheckedCall, personCall} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const locked = (entity, key) => find(entity, key).useCache(false).forNoKeyUpdate(true).one()
const internal = partyId => partyId && one("mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"})
const conflict = () => denied("OWNER_MISMATCH", "The stock record does not belong to that organization or source")
function checked(row, owner) {
    if (!owner || (row.organizationPartyId && row.organizationPartyId !== owner)) conflict()
    return owner
}
function facilityOwner(facilityId) {
    const seen = new Set()
    while (facilityId && !seen.has(facilityId)) {
        seen.add(facilityId)
        const facility = locked("mantle.facility.Facility", {facilityId})
        if (facility?.ownerPartyId) return internal(facility.ownerPartyId) ? facility.ownerPartyId : null
        facilityId = facility?.parentFacilityId
    }
    return null
}
// No stock exists for a wholly rejected delivery. Receiving uses the last destination on its route.
function receipt(row) {
    if (row.assetId) return movement(row)
    if (!row.shipmentId || !toDecimal(row.quantityAccepted ?? 0).isZero() || toDecimal(row.quantityRejected ?? 0).compare(0) <= 0)
        conflict()
    const destination = find("mantle.shipment.ShipmentRouteSegment", {shipmentId: row.shipmentId})
        .condition("destinationFacilityId", "is-not-null", null).orderBy("-shipmentRouteSegmentSeqId").limit(1).one()
    return checked(row, facilityOwner(destination?.destinationFacilityId))
}
function movement(row) {
    const asset = row.assetId && locked("mantle.product.asset.Asset", {assetId: row.assetId})
    if (!asset) conflict()
    return checked(row, internal(asset.ownerPartyId) ? asset.ownerPartyId : facilityOwner(asset.facilityId))
}
// A cancellation restores the original movement, even if the buyer is another internal organization.
function detail(row) {
    let owner
    for (const [key, entity] of [
        ["assetIssuanceId", "mantle.product.issuance.AssetIssuance"],
        ["assetReceiptId", "mantle.product.receipt.AssetReceipt"]
    ]) {
        if (!row[key]) continue
        const source = one(entity, {[key]: row[key]})
        if (!source || source.assetId !== row.assetId || (owner && source.organizationPartyId !== owner)) conflict()
        owner = source.organizationPartyId
    }
    const organization = owner ? checked(row, owner) : movement(row)
    if (row.physicalInventoryCountId || row.physicalInventoryId) {
        const line = row.physicalInventoryCountId && one("mantle.product.asset.PhysicalInventoryCount", {
            physicalInventoryCountId: row.physicalInventoryCountId
        })
        if (row.physicalInventoryCountId && (!line || line.organizationPartyId !== organization ||
            (row.physicalInventoryId && line.physicalInventoryId !== row.physicalInventoryId) ||
            (line.assetId && line.assetId !== row.assetId))) conflict()
        const physicalInventoryId = row.physicalInventoryId || line.physicalInventoryId
        const header = one("mantle.product.asset.PhysicalInventory", {physicalInventoryId})
        const asset = locked("mantle.product.asset.Asset", {assetId: row.assetId})
        if (!header || header.organizationPartyId !== organization || header.facilityId !== asset?.facilityId) conflict()
    }
    return organization
}
function inventory(row) {
    return checked(row, facilityOwner(row.facilityId))
}
function count(row) {
    const inventory = row.physicalInventoryId &&
        locked("mantle.product.asset.PhysicalInventory", {physicalInventoryId: row.physicalInventoryId})
    if (!inventory || (row.facilityId && row.facilityId !== inventory.facilityId)) conflict()
    return checked(row, inventory.organizationPartyId)
}
// Where an asset is, for a service that has checked what it is reserved or issued for: the asset, its location and its container
function place(assetId) {
    const asset = one("mantle.product.asset.Asset", {assetId}) || {}
    const {facilityId, locationSeqId, containerId} = asset
    const get = (entity, key) => (Object.values(key).every(Boolean) ? one(entity, key) : null)
    return {
        asset,
        location: get("mantle.facility.FacilityLocation", {facilityId, locationSeqId}),
        container: get("mantle.product.asset.Container", {containerId})
    }
}
// Whether a write of an organization's stock movement is the system's: of another company's stock in the user's facility
function forOther(organizationPartyId) {
    const facilityScope = ec.resource.script("component://mr-mantle/service/mantle/facility/FacilityScope.js")
    return !!ec.user.userId && !facilityScope.owns(facilityScope.scope(), organizationPartyId)
}
// The write (verb: create, update) of an issuance of stock an organization owns, for a service that has found the asset under the
// user's filters. Of another company's stock kept in the user's facility the issuance is posted in the owner's books, which the
// user has no part in: it is written with its posting as the system, with the user as its issuer (issuedByUserId), and a later
// change of its quantity names them as the reason in its audit log. The services of an order, a shipment and a kit count what
// was issued for it whoever owned the stock: they read its issuances with authorization off.
function issue(verb, organizationPartyId, fields) {
    const write = () => call(verb + "#mantle.product.issuance.AssetIssuance", fields)
    if (!forOther(organizationPartyId)) return write()
    if (verb === "update") fields = {...fields, quantity_changeReason: "Changed by user " + ec.user.userId}
    return ec.artifactExecution.runAsSystem(write)
}
// The same for a receipt, for a service that has checked the shipment and the facility: stock another company bought or sent here
// is its own, received in its books (receivedByUserId names the user).
function writeReceipt(verb, organizationPartyId, fields) {
    const write = () => call(verb + "#mantle.product.receipt.AssetReceipt", fields)
    return forOther(organizationPartyId) ? ec.artifactExecution.runAsSystem(write) : write()
}
// The order, line and part behind a movement of stock: beneath a Mantle service, which answers for the shipment, whatever
// organization's they are; for a call of one's own what the filters of the user's grant show.
function orderOf({orderId, orderItemSeqId}) {
    const get = (entity, key) => (Object.values(key).every(Boolean) ? (personCall() ? checkedOne : one)(entity, key) : null)
    const orderHeader = get("mantle.order.OrderHeader", {orderId})
    const orderItem = get("mantle.order.OrderItem", {orderId, orderItemSeqId})
    const orderPart = get("mantle.order.OrderPart", {orderId, orderPartSeqId: orderItem?.orderPartSeqId})
    return {orderHeader, orderItem, orderPart}
}
// The posting of stock issued with no reservation (issue#Asset, issue#AssetToWorkEffort): the issuance, a new one with the fields
// given or more on the existing one, and the asset's change of quantity, both of what base names. Beneath a Mantle service, which
// answers for whose stock it takes, the issuance is written for the stock's owner as a reservation's is (issue) and the detail
// follows it (change#AssetQuantity); by a call of one's own, within the filters of the user's grant. Returns the assetIssuanceId.
function issueUnreserved(existing, base, {quantity, issuedDate, ...fields}) {
    const own = personCall()
    const put = (verb, organizationPartyId, values) =>
        own ? call(verb + "#mantle.product.issuance.AssetIssuance", values) : issue(verb, organizationPartyId, values)
    let assetIssuanceId = existing?.assetIssuanceId
    if (existing) put("update", existing.organizationPartyId, {assetIssuanceId, quantity: toDecimal(existing.quantity).add(quantity)})
    else {
        const otherCompany = ec.resource.script("component://mr-mantle/service/mantle/party/OtherCompany.js")
        const created = {...fields, ...base, issuedDate, issuedByUserId: otherCompany.userId(), quantity}
        assetIssuanceId = put("create", movement(base), created).assetIssuanceId
    }
    const quantityDiff = toDecimal(quantity).negate()
    const change = own ? call : uncheckedCall
    change("mantle.product.AssetServices.change#AssetQuantity", {...base, effectiveDate: issuedDate, quantityDiff, assetIssuanceId})
    return assetIssuanceId
}
;({receipt, movement, detail, inventory, count, issue, issueUnreserved, writeReceipt, orderOf, place})
