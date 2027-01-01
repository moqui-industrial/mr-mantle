// The belongings, boxes and places of a household, for the services of BelongingServices.xml (mr-home plan/design-home-auto.md
// §6, §10.3, §11): whose request it is, what the user may there, and the record, read past the filters once that is asked. All is
// of the household in use, whatever page asks: a record of another household, of a business or of nobody is not available, as one
// that is not there. Who sees belongings is told nothing of a price, not that there is one.
//
// Who writes holds the household's row first, then the boxes and then the things, each in order of their ids (hold, lockBoxes,
// lockThings), so that two at once wait for each other and none for both. What the user may is asked again once the household is
// held, as somebody may have left it meanwhile.
//
// Not inert: whose request it is counts at each call. CC0 plus patent grant.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {find, one, denied, ms} = lib
const {text, unique, rowsIn, enumText} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const access = ec.resource.script("component://mr-mantle/service/mantle/Access.js")
const zones = ec.resource.script("component://mr-mantle/service/mantle/party/TimeZones.js")
const {stockTypes} = ec.resource.script("component://mr-mantle/service/mantle/product/MaintenanceResources.js")
const ASSET = "mantle.product.asset.Asset"
const BOX = "mantle.product.asset.Container"
const FACILITY = "mantle.facility.Facility"
const VIEW = "MAINTENANCE_RESOURCE_VIEW"
const EDIT = "MAINTENANCE_RESOURCE_EDIT"
const VALUE = "HOUSEHOLD_VALUE_VIEW"
// what has left the household
const LEFT = ["AstDelivered", "AstDeactivated"]

const L = (words, values = null) => (values ? ec.resource.expand(ec.l10n.localize(words), "", values) : ec.l10n.localize(words))
const refuse = (reason, words, values = null) => denied(reason, L(words, values))
const missing = () => refuse("RECORD_UNAVAILABLE", "That is not available")

// ===== the household and the right =====
// The household in use, in which the user holds these permissions. organizationPartyId: the one that a form was opened in, which
// must be it. A guest has none of it
function home(organizationPartyId, permissions = [VIEW]) {
    const now = households.mode()
    const here = now && households.inside(now) ? now.householdPartyId : null
    if (!here || (text(organizationPartyId) && text(organizationPartyId) !== here)) missing()
    if (!permissions.every(permission => access.hasIn(permission, here)))
        refuse("PERMISSION_DENIED", "You may not do that with the household's belongings")
    return here
}
const mayEdit = here => access.hasIn(EDIT, here)
const seesValue = here => access.hasIn(VALUE, here)
// The currency of a new price where none is chosen: that of the household's books, or the user's; null where there is neither
const currencyOf = here =>
    ec.resource.script("component://mr-mantle/service/mantle/ledger/OrganizationPolicies.js").postingPreference(here)
        ?.baseCurrencyUomId ||
    ec.user.currencyUomId ||
    null
// What an answer says of prices: whether the user sees them, and to who does the currency of a new one
const valueOf = here => (seesValue(here) ? {seesValue: true, newPriceUomId: currencyOf(here)} : {seesValue: false})
// The household for a change, held until the transaction ends
function hold(organizationPartyId) {
    const permissions = [VIEW, EDIT]
    const here = home(organizationPartyId, permissions)
    ec.resource.script("component://mr-mantle/service/mantle/party/Household.js").holdHouseholds([here])
    home(here, permissions)
    if (one("mantle.party.HouseholdProfile", {organizationPartyId: here})?.closedDate)
        refuse("HOUSEHOLD_CLOSED", "This household is closed and can only be read")
    return here
}

// ===== a thing =====
const isGone = row => LEFT.includes(row.statusId)
// Whether an asset (its row) is a belonging of the household: its own, and no stock, which Kitchen keeps
const isThing = (row, here) =>
    !!row &&
    row.ownerPartyId === here &&
    !!row.assetTypeEnumId &&
    !stockTypes.includes(row.assetTypeEnumId) &&
    row.hasQuantity !== "Y"
function thing(assetId, here) {
    const row = text(assetId) ? one(ASSET, {assetId: text(assetId)}) : null
    return isThing(row, here) ? row : missing()
}
// The belongings of the household, as a find
function things(here) {
    const is = ec.entity.conditionFactory
    return find(ASSET, {ownerPartyId: here})
        .condition("assetTypeEnumId", "is-not-null", null)
        .condition("assetTypeEnumId", "not-in", stockTypes)
        .condition(is.makeCondition("hasQuantity", "not-equals", "Y", true))
}
// The revision of a thing or a box, which every change of it raises, and for a thing in a box a move of the box too
const revisionOf = row => String(ms(row?.lastUpdatedStamp) ?? 0)
const locked = (query, key) => Array.from(query.orderBy(key).useCache(false).forUpdate(true).list())
const lockRows = assetIds => (assetIds.length ? locked(find(ASSET).condition("assetId", "in", unique(assetIds)), "assetId") : [])
// Whose a record is is asked before it is locked, and again once it is: a wait for somebody else's would tell that it is there
function requireThings(assetIds, here, rows = null) {
    const found =
        rows || (assetIds.length ? Array.from(find(ASSET).condition("assetId", "in", assetIds).useCache(false).list()) : [])
    if (found.length !== assetIds.length || !found.every(row => isThing(row, here))) missing()
    return found
}
// The rows of these things, locked; refused when one of them is none of the household's
function lockThings(assetIds, here) {
    const ids = unique(assetIds)
    requireThings(ids, here)
    return requireThings(ids, here, lockRows(ids))
}
const lockThing = (assetId, here) => lockThings([text(assetId)], here)[0]

// ===== a place =====
const isOpen = place => ms(place.closedDate) == null || ms(place.closedDate) > ms(ec.user.nowTimestamp)
// The places of the household: a Map of its rows (facilityId, facilityName, parentFacilityId, closedDate)
const places = here =>
    new Map(
        Array.from(
            find(FACILITY, {ownerPartyId: here})
                .selectField("facilityId,facilityName,parentFacilityId,closedDate")
                .useCache(false)
                .list(),
            row => [row.facilityId, row]
        )
    )
const placeName = place => (place ? place.facilityName || place.facilityId : null)
// A place of these (places) and those inside it (ids); of one of elsewhere none
function inside(facilityId, all) {
    if (!all.has(facilityId)) return []
    const ids = new Set([facilityId])
    const children = new Map()
    for (const row of all.values())
        children.set(row.parentFacilityId, (children.get(row.parentFacilityId) || []).concat(row.facilityId))
    for (const id of ids) for (const child of children.get(id) || []) ids.add(child)
    return Array.from(ids)
}
// The place of the household that something is put at, still in use: {facilityId, locationSeqId}
function placeFor(facilityId, locationSeqId, here) {
    const place = one(FACILITY, {facilityId})
    if (!place || place.ownerPartyId !== here || !isOpen(place))
        refuse("RECORD_UNAVAILABLE", "Choose a place of the household that is in use")
    if (locationSeqId && !one("mantle.facility.FacilityLocation", {facilityId, locationSeqId}))
        refuse("RECORD_UNAVAILABLE", "Choose a shelf of that place")
    return {facilityId, locationSeqId: locationSeqId || null}
}

// ===== a box =====
const isBox = (row, here) => !!row?.facilityId && one(FACILITY, {facilityId: row.facilityId})?.ownerPartyId === here
function box(containerId, here) {
    const row = text(containerId) ? one(BOX, {containerId: text(containerId)}) : null
    return isBox(row, here) ? row : missing()
}
// The boxes of the household, as a find: a box names none, and is its place's
const boxes = here =>
    find(BOX).condition(
        ec.entity.conditionFactory.makeConditionExists(FACILITY, {facilityId: "facilityId"}, {ownerPartyId: here})
    )
function requireBoxes(containerIds, here, rows) {
    if (rows.length !== containerIds.length || !rows.every(row => isBox(row, here))) missing()
    return rows
}
function lockBoxes(containerIds, here) {
    const ids = unique(containerIds)
    if (!ids.length) return []
    const query = () => find(BOX).condition("containerId", "in", ids)
    requireBoxes(ids, here, Array.from(query().useCache(false).list()))
    return requireBoxes(ids, here, locked(query(), "containerId"))
}
const boxLabel = row => row.description || L("Box ${number}", {number: row.serialNumber || row.containerId})

// ===== what the answers share =====
// The photo of each record (its first), by one find: Map of its id to the file's
function photos(recordEntityName, recordIds) {
    const files = recordIds.length
        ? ec.resource.script("component://mr-mantle/service/mantle/record/RecordContent.js").findMany(recordEntityName, recordIds)
        : null
    const first = new Map()
    if (files)
        for (const row of files
            .condition("contentTypeEnumId", "AcntPhoto")
            .orderBy("sequenceNum,contentDate,recordContentId")
            .list())
            if (!first.has(row.recordId)) first.set(row.recordId, row.recordContentId)
    return first
}
const byKey = (rows, field) => new Map(Array.from(rows, row => [row[field], row]))
// Those of these boxes that stand at a place of the household (all, its places): one of elsewhere is not named
const boxesById = (containerIds, all) =>
    byKey(
        rowsIn(BOX, "containerId", unique(containerIds.filter(Boolean))).filter(row => all.has(row.facilityId)),
        "containerId"
    )
// What became of a thing, in words: those that are said of a sale or a stock count too have a key of their own here
const REASONS = {AerSold: "Sold##Belonging", AerLost: "Lost##Belonging", AerStolen: "Stolen##Belonging"}
const reasonText = enumId => (REASONS[enumId] ? L(REASONS[enumId]) : enumText(enumId) || null)
const zoneOf = here => zones.organizationZone(here)
const today = here => zones.dayIn(ec.user.nowTimestamp, zoneOf(here))

;({
    ASSET,
    BOX,
    FACILITY,
    VIEW,
    EDIT,
    LEFT,
    L,
    refuse,
    missing,
    home,
    hold,
    mayEdit,
    seesValue,
    currencyOf,
    valueOf,
    isGone,
    isThing,
    thing,
    things,
    revisionOf,
    lockRows,
    requireThings,
    lockThings,
    lockThing,
    isOpen,
    places,
    placeName,
    inside,
    placeFor,
    isBox,
    box,
    boxes,
    lockBoxes,
    boxLabel,
    photos,
    byKey,
    boxesById,
    reasonText,
    zoneOf,
    today
})
