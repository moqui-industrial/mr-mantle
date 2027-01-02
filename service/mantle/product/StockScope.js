// The organization scope of stock records for the current user (impl-warehouse §2), on Mantle's one facility and stock
// scope rule (mantle/facility/FacilityScope.js: the user's organizations by party relationship, narrowed to the active one
// when it is theirs, every organization for a system administrator or warehouse administrator access). An asset is in scope
// when its owner or its facility's owner is one of them; a facility when its owner is. Whether they read cost
// (ACCOUNTING_VIEW). An app narrows this further (Warehouse's facility scope); nothing here widens what an app allows.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const facilityScope = ec.resource.script("component://mr-mantle/service/mantle/facility/FacilityScope.js")
const {one, denied} = lib
const {blank} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const access = lib.access

function scope() {
    if (!ec.user.userId) denied("PERMISSION_DENIED", "A signed-in user is required")
    const shared = facilityScope.scope()
    return {
        systemAdmin: shared.systemAdmin,
        organizationIds: shared.organizationPartyIds,
        financeRead: access.has("ACCOUNTING_VIEW")
    }
}
// Movement history belongs to the posting organization, independent of changes to the master.
function history(userScope, query) {
    const ids = userScope.organizationIds
    return ids == null ? query : query.condition("organizationPartyId", "in", ids.length ? ids : ["_NA_"])
}
function ownerAllowed(userScope, partyId) {
    return facilityScope.owns({organizationPartyIds: userScope.organizationIds}, partyId)
}
function facilityAllowed(userScope, facility) {
    return !!facility && ownerAllowed(userScope, facilityScope.facilityOrganization(facility))
}
function assetAllowed(userScope, asset) {
    if (!asset) return false
    if (userScope.organizationIds == null)
        return !ec.resource
            .script("component://mr-mantle/service/mantle/facility/HouseholdResources.js")
            .isForeign("mantle.product.asset.Asset", asset)
    if (ownerAllowed(userScope, asset.ownerPartyId)) return true
    const facility = asset.facilityId ? one("mantle.facility.Facility", {facilityId: asset.facilityId}) : null
    return facilityAllowed(userScope, facility)
}
// The ids of the facilities in scope, for a query condition; null for every facility.
function facilityIds(userScope) {
    return facilityScope.facilityIdsFor(userScope.organizationIds)
}
// A permission the user must hold, refused with PERMISSION_DENIED.
function requirePermission(permission) {
    if (!access.has(permission)) denied("PERMISSION_DENIED", permission + " is required")
}
const unavailable = (label, id) => denied("RECORD_UNAVAILABLE", label + " " + id + " is not available")
// The owner stock is received for: one of the organizations (null for every one), or a party outside the install (a
// supplier's consignment stock). Another internal organization's is not the user's to name.
function requireReceiptOwner(organizationIds, ownerPartyId) {
    if (blank(ownerPartyId) || facilityScope.owns({organizationPartyIds: organizationIds}, ownerPartyId)) return
    if (one("mantle.party.PartyRole", {partyId: ownerPartyId, roleTypeId: "OrgInternal"}))
        denied("RECORD_UNAVAILABLE", "Owner " + ownerPartyId + " is not available")
}
// A cost given by hand for a receipt needs financial read (ACCOUNTING_VIEW; COST_NOT_PERMITTED).
function requireCostRead(cost) {
    if (!blank(cost) && !access.has("ACCOUNTING_VIEW")) denied("COST_NOT_PERMITTED", "Setting a cost needs financial read")
}
function requireContainer(containerId, facilityOpen) {
    const container = one("mantle.product.asset.Container", {containerId})
    if (!container || (container.facilityId && !facilityOpen(container.facilityId))) unavailable("Container", containerId)
}
function requireWork(userScope, workEffortId) {
    const effort = one("mantle.work.effort.WorkEffort", {workEffortId})
    if (!effort || (effort.organizationPartyId && !ownerAllowed(userScope, effort.organizationPartyId)))
        unavailable("Work effort", workEffortId)
}
// A file of an asset is added by who sees the asset; who replaces one, their own too, needs what changing the asset itself asks.
// For stock, an asset with no type too, that is STOCK_ADJUST and an asset of the user's organizations (update#AssetMetadata);
// for equipment it is the maintenance resource edit and the user's maintenance scope (MaintenanceResources.js requirePersonAsset).
function fileRule(assetId) {
    const resources = ec.resource.script("component://mr-mantle/service/mantle/product/MaintenanceResources.js")
    const asset = one("mantle.product.asset.Asset", {assetId})
    const equipment = !!asset?.assetTypeEnumId && !resources.stockTypes.includes(asset.assetTypeEnumId)
    return {asset, equipment, resources}
}
function changesFiles(assetId) {
    const {asset, equipment, resources} = fileRule(assetId)
    return equipment ? resources.changesAsset(assetId) : access.has("STOCK_ADJUST") && assetAllowed(scope(), asset)
}
function requirePersonFileChange(assetId) {
    if (!lib.personCall()) return
    const {asset, equipment, resources} = fileRule(assetId)
    if (equipment) return resources.requirePersonAsset(assetId)
    requirePermission("STOCK_ADJUST")
    if (!assetAllowed(scope(), asset)) unavailable("Asset", assetId)
}
// receive#Asset's check for a person's call (a screen, REST, an app's service; EntityLib.personCall), asked when the owner is
// known and before anything is written: STOCK_RECEIVE; the facility, and the asset, the container and the work effort when
// named, of the user's organizations; the asset's own owner (correctableAsset), the owner (requireReceiptOwner) and a given cost (requireCostRead). Stock of a shipment,
// an order or a return is received through its own receipt (RECEIPT_PATH), which a system administrator may still name here
// (REST). Mantle's receipts beneath check their own, and a call with no user passes.
const RECEIPT_SOURCES = ["shipmentId", "shipmentItemSourceId", "orderId", "returnId"]
function requirePersonReceive(p) {
    if (!lib.personCall()) return
    requirePermission("STOCK_RECEIVE")
    if (!access.systemAdmin() && RECEIPT_SOURCES.some(field => !blank(p[field])))
        denied("RECEIPT_PATH", "Stock of a shipment, an order or a return is received through its own receipt")
    requireCostRead(p.acquireCost)
    const userScope = scope()
    if (userScope.organizationIds == null) return
    const facilityOpen = facilityId => facilityAllowed(userScope, one("mantle.facility.Facility", {facilityId}))
    if (!facilityOpen(p.facilityId)) unavailable("Facility", p.facilityId)
    if (!blank(p.assetId)) correctableAsset(userScope, p.assetId)
    if (!blank(p.containerId)) requireContainer(p.containerId, facilityOpen)
    if (!blank(p.workEffortId)) requireWork(userScope, p.workEffortId)
    requireReceiptOwner(userScope.organizationIds, p.ownerPartyId)
}
// The corrections of received stock below are asked for a person's call; Mantle's repairs beneath (a unit cost repair, an
// assembly broken down) check their own, and a call with no user passes. One that writes posted history again needs the
// posted-ledger permission, which PostingGuard asks only of a direct call.
const POSTED_EDIT = "ACCOUNTING_POSTED_EDIT"
// An asset whose books are the user's to correct: in scope, and not owned by another internal organization
function correctableAsset(userScope, assetId) {
    const asset = one("mantle.product.asset.Asset", {assetId})
    if (!assetAllowed(userScope, asset)) unavailable("Asset", assetId)
    requireReceiptOwner(userScope.organizationIds, asset.ownerPartyId)
    return asset
}
// The scope of stock a person issues to work: the stock scope, and for an administrator of the work's own area (a production run's
// or maintenance work's, StockPosting.js stockScope) the organization of the work too, whose stock it takes
const workAreas = {WepProductionRun: "MANUFACTURING", WepMaintenance: "MAINTENANCE"}
function issueScope(workEffortId) {
    const own = scope()
    const work = blank(workEffortId) ? null : one("mantle.work.effort.WorkEffort", {workEffortId})
    const area = workAreas[work?.purposeEnumId]
    if (own.organizationIds == null || !area || !work.organizationPartyId) return own
    const areaScope = ec.resource.script("component://mr-mantle/service/mantle/shipment/StockPosting.js").stockScope(area)
    if (!areaScope.allOrganizations || !facilityScope.owns(areaScope, work.organizationPartyId)) return own
    return Object.assign({}, own, {organizationIds: [...new Set([...own.organizationIds, work.organizationPartyId])]})
}
// issue#AssetToWorkEffort's and issue#AnyAssetToWorkEffort's check for a person's call (the run pages, REST): STOCK_ISSUE; the
// asset one whose books are the user's (correctableAsset), or the facility the stock is taken from one of theirs; and work of
// their organizations (issueScope). Mantle's production, maintenance and assembly services beneath check their own.
function requirePersonIssue(p) {
    if (!lib.personCall()) return
    requirePermission("STOCK_ISSUE")
    const userScope = issueScope(p.workEffortId)
    if (userScope.organizationIds == null) return
    if (!blank(p.assetId)) correctableAsset(userScope, p.assetId)
    if (!blank(p.facilityId) && !facilityAllowed(userScope, one("mantle.facility.Facility", {facilityId: p.facilityId})))
        unavailable("Facility", p.facilityId)
    requireWork(userScope, p.workEffortId)
}
// The assets found for a person to issue to work from, without another internal organization's kept in the same facility
function issuable(assets, workEffortId) {
    const userScope = lib.personCall() ? issueScope(workEffortId) : null
    if (!userScope?.organizationIds) return assets
    const another = partyId =>
        !blank(partyId) &&
        !ownerAllowed(userScope, partyId) &&
        !!one("mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"})
    return Array.from(assets).filter(asset => !another(asset.ownerPartyId))
}
const internal = partyId => !blank(partyId) && !!one("mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"})
// Whether an order of a selling organization may take an asset a person names for it (reserve#AssetForOrderItem, the packs,
// move#AssetReservation): stock of that organization and of its parents, unowned stock and an outside party's; another internal
// organization's only where the facility that keeps it allows other owners (assetAllowOtherOwner). An order of no organization
// takes any.
function orderMayTake(asset, organizationPartyId) {
    const {ownerPartyId, facilityId} = asset
    if (blank(organizationPartyId) || ownerPartyId === organizationPartyId || !internal(ownerPartyId)) return true
    if (!blank(facilityId) && one("mantle.facility.Facility", {facilityId})?.assetAllowOtherOwner === "Y") return true
    const rollup = {relationshipTypeEnumId: "PrtOrgRollup", fromPartyId: organizationPartyId, toPartyId: ownerPartyId}
    return lib.rows("mantle.party.PartyRelationship", rollup).some(row => lib.active(row))
}
// The facilities an order part ships from, as check#AssetReservationValid accepts them: its own, else its store's; empty for none
function shippingFacilityIds(orderPart, productStore) {
    if (!blank(orderPart?.facilityId)) return [orderPart.facilityId]
    if (!productStore) return []
    const more = lib.rows("mantle.product.store.ProductStoreFacility", {productStoreId: productStore.productStoreId})
    const ids = Array.from(more)
        .filter(row => lib.active(row))
        .map(row => row.facilityId)
    return [...new Set([productStore.inventoryFacilityId, ...ids])].filter(id => !blank(id))
}
// The organization of ours that a shipment's line or a reservation is for: its order's seller (the part's, else the store's), else
// the shipment's sender; null for none.
function sellerOf({orderId, orderItemSeqId, shipmentId}) {
    const item = blank(orderId) || blank(orderItemSeqId) ? null : one("mantle.order.OrderItem", {orderId, orderItemSeqId})
    const part = item?.orderPartSeqId ? one("mantle.order.OrderPart", {orderId, orderPartSeqId: item.orderPartSeqId}) : null
    if (internal(part?.vendorPartyId)) return part.vendorPartyId
    const storeId = part ? one("mantle.order.OrderHeader", {orderId})?.productStoreId : null
    const store = blank(storeId) ? null : one("mantle.product.store.ProductStore", {productStoreId: storeId})
    if (internal(store?.organizationPartyId)) return store.organizationPartyId
    const sender = blank(shipmentId) ? null : one("mantle.shipment.Shipment", {shipmentId})?.fromPartyId
    return internal(sender) ? sender : null
}
// Refuses (OTHER_OWNER) an asset a person names for shipment lines or a reservation when it is not stock each may take
// (orderMayTake) and is not reserved for it already.
function requireTakes(assetId, lines) {
    const asset = blank(assetId) ? null : one("mantle.product.asset.Asset", {assetId})
    const reserved = ({orderId, orderItemSeqId}) =>
        !blank(orderId) &&
        lib
            .rows("mantle.product.issuance.AssetReservation", {assetId, orderId, orderItemSeqId})
            .some(row => toDecimal(row.quantityNotIssued ?? 0).compare(0) > 0)
    if (asset && !Array.from(lines).every(line => orderMayTake(asset, sellerOf(line)) || reserved(line)))
        denied("OTHER_OWNER", "Asset " + assetId + " is stock of another organization that is not shared in its facility")
}
// Refuses (OTHER_OWNER) stock a user of a facility's organization makes into other stock (a repack) when it is another internal
// organization's that the facility does not share and the user does not work for.
function requireHandles(asset, facilityOrganizationId) {
    if (orderMayTake(asset, facilityOrganizationId) || ownerAllowed(scope(), asset.ownerPartyId)) return
    denied("OTHER_OWNER", "Asset " + asset.assetId + " is stock of another organization that is not shared in its facility")
}
// requireTakes for an asset named or scanned to pack: for the line given, else for each line of the shipment with something left to
// pack that takes the product, as its own or as a component of its kit.
function requirePackTakes({assetId, shipmentId, shipmentItemSourceId, productId}) {
    if (blank(assetId)) return
    const lines = Array.from(
        lib.rows("mantle.shipment.ShipmentItemSource", blank(shipmentItemSourceId) ? {shipmentId} : {shipmentItemSourceId})
    )
    if (!blank(shipmentItemSourceId)) return requireTakes(assetId, lines)
    const kits = Array.from(lib.rows("mantle.product.ProductAssoc", {toProductId: productId, productAssocTypeEnumId: "PatMfgBom"}))
        .filter(row => lib.active(row))
        .map(row => row.productId)
    const left = line => toDecimal(line.quantityNotHandled ?? 0).compare(0) > 0
    requireTakes(
        assetId,
        lines.filter(line => left(line) && (line.productId === productId || kits.includes(line.productId)))
    )
}
// A changed cost or owner of received stock: ACCOUNTING_POSTED_EDIT, the asset when one is named (correctableAsset), and a
// new owner that is one of the user's organizations (OWNER_UNAVAILABLE).
function requirePersonCorrection(p) {
    if (!lib.personCall()) return
    requirePermission(POSTED_EDIT)
    const userScope = scope()
    const asset = blank(p.assetId) ? null : correctableAsset(userScope, p.assetId)
    if (
        !blank(p.ownerPartyId) &&
        p.ownerPartyId !== asset?.ownerPartyId &&
        !ownerAllowed(userScope, p.ownerPartyId) &&
        !facilityScope.scope().memberPartyIds.includes(p.ownerPartyId)
    )
        denied("OWNER_UNAVAILABLE", "Organization " + p.ownerPartyId + " is not one of yours")
}
// The condition on Asset for a person's correction of many assets: those the user's organizations own, and unowned ones in
// their facilities; null (no condition) for every organization and for a call that is not a person's.
function personCorrectionCondition() {
    if (!lib.personCall()) return null
    const userScope = scope()
    if (userScope.organizationIds == null) return null
    const cf = ec.entity.conditionFactory
    const within = (field, ids) => cf.makeCondition(field, "in", ids.length ? ids : ["_NA_"])
    return cf.makeCondition(
        [
            within("ownerPartyId", userScope.organizationIds),
            cf.makeCondition(
                [cf.makeCondition("ownerPartyId", "is-null", null), within("facilityId", facilityIds(userScope))],
                "and"
            )
        ],
        "or"
    )
}
// Whether a receipt, an issue or a count of the asset is posted in the ledger
function assetPosted(assetId) {
    const cf = ec.entity.conditionFactory
    const receiptIds = Array.from(lib.rows("mantle.product.receipt.AssetReceipt", {assetId})).map(row => row.assetReceiptId)
    const ofAsset = [cf.makeCondition("assetId", "equals", assetId)]
    if (receiptIds.length) ofAsset.push(cf.makeCondition("assetReceiptId", "in", receiptIds))
    return lib.find("mantle.ledger.transaction.AcctgTrans", {isPosted: "Y"}).condition(cf.makeCondition(ofAsset, "or")).count() > 0
}
// Stock of another internal organization in a facility of the user's is corrected by who received it, once their part in its shipment
// is checked: what they counted, and no more. Whose stock it is the warehouse and the accounting area both say (OtherCompany.js), as
// for the receipt itself: who administers the warehouses of every company has no part in the books of each.
const receivedForOther = asset =>
    ec.resource.script("component://mr-mantle/service/mantle/party/OtherCompany.js").isOthersStock(asset.ownerPartyId)
function receivedAsset(userScope, assetId, receipt) {
    const asset = one("mantle.product.asset.Asset", {assetId})
    if (!asset || !receivedForOther(asset)) return correctableAsset(userScope, assetId)
    const own = receipt?.assetId === assetId && receipt.shipmentId && receipt.receivedByUserId === ec.user.userId
    if (!own || !assetAllowed(userScope, asset)) unavailable("Asset", assetId)
    ec.resource
        .script("component://mr-mantle/service/mantle/shipment/ShipmentRecords.js")
        .requirePersonWork(receipt.shipmentId, "STOCK_RECEIVE")
    return asset
}
// What a page asks of its rows of stock, read once for all of them: the user's facilities and organizations (null for every one), the
// organizations of the books they work in, the internal organizations, and whether they receive. A page of many lists reads it once
// and gives it to each of them; without one it is read for the list.
function pageScope() {
    const {organizationIds} = scope()
    return {
        facilityIds: facilityScope.facilityIdsFor(organizationIds),
        organizationIds,
        bookOrganizationIds: facilityScope.scope("ACCOUNTING").organizationPartyIds,
        internalIds: Array.from(lib.rows("mantle.party.PartyRole", {roleTypeId: "OrgInternal"})).map(row => row.partyId),
        receives: access.has("STOCK_RECEIVE"),
        userId: ec.user.userId
    }
}
const within = (ids, id) => ids == null || (!!id && ids.includes(id))
// Of rows of stock (assetId, ownerPartyId, facilityId) the assets in the user's scope, by id
function heldAssets(stock, page) {
    const {facilityIds, organizationIds} = page ?? pageScope()
    const held = row => within(facilityIds, row.facilityId) || within(organizationIds, row.ownerPartyId)
    return Object.fromEntries(Array.from(stock).filter(held).map(row => [row.assetId, true]))
}
// Of receipts (assetReceiptId, receivedByUserId, and their asset's ownerPartyId and facilityId) those the user may correct, as
// personReceiptChange answers it, by id
function correctableReceipts(receipts, givenPage) {
    const page = givenPage ?? pageScope()
    if (!page.receives) return {}
    const others = ({ownerPartyId}) =>
        page.internalIds.includes(ownerPartyId) &&
        !(within(page.organizationIds, ownerPartyId) && within(page.bookOrganizationIds, ownerPartyId))
    const correctable = row =>
        (blank(row.facilityId) ? within(page.organizationIds, row.ownerPartyId) : within(page.facilityIds, row.facilityId)) &&
        (!others(row) || row.receivedByUserId === page.userId)
    return Object.fromEntries(Array.from(receipts).filter(correctable).map(row => [row.assetReceiptId, true]))
}
// The lot given for another organization's stock: the one it has, one the user finds (a lot with stock of theirs, or with none
// anywhere) by its id or by its number and maker, or a new number
function receivedLot(p, asset) {
    const found = lotId => lib.checkedFind("mantle.product.asset.LotAndAsset", {lotId}).selectField("lotId").limit(1).list().length > 0
    if (!blank(p.lotId)) {
        if (p.lotId !== asset.lotId && !found(p.lotId)) unavailable("Lot", p.lotId)
        return p.lotId
    }
    if (blank(p.lotNumber)) return asset.lotId
    const stored = blank(asset.lotId) ? null : one("mantle.product.asset.Lot", {lotId: asset.lotId})
    if (stored?.lotNumber === p.lotNumber && (blank(p.mfgPartyId) || p.mfgPartyId === stored.mfgPartyId)) return asset.lotId
    const mfgPartyId = blank(p.mfgPartyId) ? null : p.mfgPartyId
    const [lot] = Array.from(lib.rows("mantle.product.asset.Lot", {lotNumber: p.lotNumber, mfgPartyId}))
    if (lot && !found(lot.lotId)) unavailable("Lot", p.lotNumber)
    return lot?.lotId || null
}
// update#AssetAndReceipt for a person's call: STOCK_RECEIVE, an asset whose owner and facility are the user's to correct, and
// its own receipt. The owner, facility, status and expiry are not changed by it (CHANGE_PATH; Asset Detail's correction, the
// stock status, move and lot services change them), but that incoming stock given its received date has arrived and is
// available. A changed cost, received date or accepted quantity posts the asset again: once it is posted that needs
// ACCOUNTING_POSTED_EDIT, asked here since the ledger's own guard passes what a Mantle service calls. The cost of stock already
// received needs it always, as update#AssetAcquireCost; that of incoming stock not posted is given as at a receipt. Answers
// the values the service goes on with, the stored ones for what is not taken; null for Mantle's own calls.
function personReceiptChange(p, receipt) {
    if (!lib.personCall()) return null
    requirePermission("STOCK_RECEIVE")
    const userScope = scope()
    const asset = receivedAsset(userScope, p.assetId, receipt)
    const facilityOpen = facilityId => facilityAllowed(userScope, one("mantle.facility.Facility", {facilityId}))
    if (userScope.organizationIds != null && !blank(asset.facilityId) && !facilityOpen(asset.facilityId)) unavailable("Asset", p.assetId)
    const other = (value, stored) => !blank(value) && value !== stored
    if (receipt?.assetId !== asset.assetId || other(p.shipmentId, receipt.shipmentId) || other(p.productId, asset.productId))
        unavailable("The receipt of asset", p.assetId)
    const incoming = asset.statusId === "AstIncoming"
    const arrives = incoming && !blank(p.receivedDate)
    const statusId = arrives ? "AstAvailable" : asset.statusId
    const otherDay = value => !blank(value) && lib.ms(value) !== lib.ms(asset.expectedEndOfLife)
    if (
        other(p.ownerPartyId, asset.ownerPartyId) ||
        other(p.facilityId, asset.facilityId) ||
        other(p.statusId, statusId) ||
        otherDay(p.expectedEndOfLife) ||
        otherDay(p.expirationDate)
    )
        denied("CHANGE_PATH", "The owner, facility, status and expiry of an asset are changed on the asset, not on its receipt")
    if (other(p.containerId, asset.containerId)) {
        requireContainer(p.containerId, facilityOpen)
        const {facilityId} = one("mantle.product.asset.Container", {containerId: p.containerId})
        if (facilityId && facilityId !== asset.facilityId) unavailable("Container", p.containerId)
    }
    const differs = (value, stored) => !blank(value) && (blank(stored) || !toDecimal(value).eq(stored))
    // a form gives the date to the minute
    const minute = value => Math.floor(lib.ms(value) / 60000)
    const redated = !blank(p.receivedDate) && (blank(asset.receivedDate) || minute(p.receivedDate) !== minute(asset.receivedDate))
    const costChanged = differs(p.acquireCost, asset.acquireCost) || other(p.acquireCostUomId, asset.acquireCostUomId)
    const forOther = receivedForOther(asset)
    if (
        forOther &&
        (costChanged ||
            (redated && !arrives) ||
            other(p.assetPoolId, asset.assetPoolId) ||
            (!blank(p.manufacturedDate) && lib.dateText(p.manufacturedDate) !== lib.dateText(asset.manufacturedDate)))
    )
        denied(
            "CHANGE_PATH",
            "Of another organization's stock you correct what you counted: the quantities, rejection reason, lot, serial number, location and comments"
        )
    const posted = assetPosted(asset.assetId)
    if ((costChanged && !incoming) || (posted && (costChanged || differs(p.quantityAccepted, receipt.quantityAccepted) || (redated && !arrives))))
        requirePermission(POSTED_EDIT)
    else if (costChanged) requireCostRead(p.acquireCost)
    return {
        // of another organization's stock what is not the user's to change stays as it is
        ...(forOther ? {lotId: receivedLot(p, asset), assetPoolId: asset.assetPoolId, manufacturedDate: asset.manufacturedDate} : {}),
        assetReceiptId: receipt.assetReceiptId,
        shipmentId: receipt.shipmentId,
        workEffortId: receipt.workEffortId,
        productId: asset.productId,
        statusId,
        receivedDate: redated ? p.receivedDate : asset.receivedDate,
        expectedEndOfLife: asset.expectedEndOfLife,
        expirationDate: null,
        acquireCost: blank(p.acquireCost) ? asset.acquireCost : p.acquireCost,
        acquireCostUomId: blank(p.acquireCostUomId) ? asset.acquireCostUomId : p.acquireCostUomId,
        quantityAccepted: blank(p.quantityAccepted) ? receipt.quantityAccepted : p.quantityAccepted,
        quantityRejected: blank(p.quantityRejected) ? receipt.quantityRejected : p.quantityRejected
    }
}
// The parameters of update#AssetAndReceipt a person's call writes: those personReceiptChange answers and a receipt's own
const RECEIPT_FIELDS = [
    ...["assetId", "assetReceiptId", "shipmentId", "workEffortId", "productId", "statusId", "receivedDate", "expectedEndOfLife"],
    ...["acquireCost", "acquireCostUomId", "quantityAccepted", "quantityRejected", "quantityDiff", "rejectionReasonEnumId"],
    ...["lotId", "manufacturedDate", "assetPoolId", "serialNumber", "locationSeqId", "containerId", "comments"]
]
const receiptFields = p => Object.fromEntries(Object.entries(p).filter(([name]) => RECEIPT_FIELDS.includes(name)))
// Whether a count's new date changes what it recorded: some change of stock of it is at another date
function countRedated(physicalInventoryId, date) {
    const changes = lib.rows("mantle.product.asset.AssetDetail", {physicalInventoryId})
    return changes.some(row => Number(row.effectiveDate) !== Number(date))
}
// update#PhysicalInventoryDate: a count of the user's organizations; a new date for the changes of stock it recorded, which
// posts them again, needs ACCOUNTING_POSTED_EDIT, and the date or comments of any other count STOCK_COUNT.
function requirePersonCountDate(physicalInventoryId, date) {
    if (!lib.personCall()) return
    requirePermission(countRedated(physicalInventoryId, date) ? POSTED_EDIT : "STOCK_COUNT")
    const count = one("mantle.product.asset.PhysicalInventory", {physicalInventoryId})
    if (!count || !ownerAllowed(scope(), count.organizationPartyId)) unavailable("Count", physicalInventoryId)
}

;({
    scope,
    history,
    ownerAllowed,
    facilityAllowed,
    assetAllowed,
    facilityIds,
    requirePermission,
    requireReceiptOwner,
    requireCostRead,
    requirePersonReceive,
    requirePersonIssue,
    issuable,
    orderMayTake,
    shippingFacilityIds,
    sellerOf,
    requireTakes,
    requireHandles,
    requirePackTakes,
    requirePersonCorrection,
    personCorrectionCondition,
    assetPosted,
    personReceiptChange,
    receiptFields,
    receivedForOther,
    pageScope,
    heldAssets,
    correctableReceipts,
    countRedated,
    requirePersonCountDate,
    changesFiles,
    requirePersonFileChange
})
