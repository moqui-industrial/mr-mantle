// The belongings and boxes of a household as they are written (BelongingServices.xml; mr-home plan/design-home-auto.md §6): what
// a thing is, where it is, and that it is no longer ours. A belonging is an Asset and a box a Container, and nothing else is
// written of them: no receipt, no count, no reservation and no entry in any books (§6.2). Who may, and the order of the locks:
// BelongingAccess.js. BelongingFinds.js and BelongingHistory.js read them.
//
// A thing in a box is where its box is: the entity rules AssetLocationFromContainer and ContainerAssetLocation keep that, whoever
// writes.
//
// Not inert: whose request it is counts at each call. CC0 plus patent grant.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {find, one, uncheckedCall, given, ms} = lib
const {text, textOrNull, unique, yes, blank, rowsIn} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const zones = ec.resource.script("component://mr-mantle/service/mantle/party/TimeZones.js")
const belongings = ec.resource.script("component://mr-mantle/service/mantle/product/BelongingAccess.js")
const content = () => ec.resource.script("component://mr-mantle/service/mantle/record/RecordContent.js")
const meters = ec.resource.script("component://mr-mantle/service/mantle/product/BelongingMeters.js")
const finds = () => ec.resource.script("component://mr-mantle/service/mantle/product/BelongingFinds.js")
const {ASSET, BOX, FACILITY, L, refuse, hold, isGone} = belongings
const AUDIT = "moqui.entity.EntityAuditLog"
const ASSIGNMENT = "mantle.product.asset.AssetPartyAssignment"
const IDENTIFICATION = "mantle.product.asset.AssetIdentification"
const BARCODE = "AitShopBarcode"
const OWNER = "Owner"
// Who drives a vehicle, and so hears that a paper of it ends (BelongingPapers.js)
const OPERATOR = "Operator"
// What is written on a thing and is a record beside it, by the field of a form
const CODES = {shopBarcode: BARCODE, licensePlate: "AitLicensePlate", vin: "AitVin"}
// The reasons of the log by which the history tells a move from what comes with something else (BelongingHistory.js)
const WITH_BOX = "The box was moved"
const WITH_PLACE = "The place was moved"
const LEFT_BOX = "No longer ours"
const MOST = 200

// ===== the fields of a thing =====
const TEXTS = {assetName: 255, serialNumber: 255, manufacturerName: 255, modelName: 255, acquiredFromName: 255, comments: 4000}
const PRICE = ["acquireCost", "acquireCostUomId"]
// What a belonging never has: it is no stock, and no asset in any books
const NEVER = ["depreciationTypeEnumId", "taxDepreciationTypeEnumId", "depreciation", "salvageValue"]
function refuseStock(p) {
    const isStock = (!blank(p.assetTypeEnumId) && p.assetTypeEnumId !== "AstTpEquipment") || yes(p.hasQuantity)
    if (isStock) refuse("TYPE_INVALID", "A belonging is no stock. For several of one kind, say how many there are")
    if (NEVER.some(field => !blank(p[field]))) refuse("TYPE_INVALID", "A belonging is in no books and loses no value there")
}
function dayOf(value, words) {
    const day = lib.calendarDateText(textOrNull(value))
    if (day && (!/^\d{4}-\d{2}-\d{2}$/.test(day) || lib.addDays(day, 0) !== day)) refuse("DATE_INVALID", words)
    return day || null
}
function numberOf(value, [low, high], words) {
    if (blank(value)) return null
    const number = Number(text(value))
    if (!Number.isInteger(number) || number < low || number > high) refuse("VALUE_INVALID", words)
    return number
}
function choiceOf(value, enumTypeIds) {
    const enumId = textOrNull(value)
    if (enumId && !enumTypeIds.includes(find("moqui.basic.Enumeration", {enumId}).useCache(true).one()?.enumTypeId))
        refuse("CHOICE_UNAVAILABLE", "Choose one of those offered")
    return enumId
}
// The thing that this one is a part of: another belonging, and none that is a part of this one
function parentOf(value, assetId, here) {
    const parentAssetId = textOrNull(value)
    const seen = new Set()
    for (let at = parentAssetId; at && !seen.has(at); at = one(ASSET, {assetId: at})?.parentAssetId) {
        if (at === assetId) refuse("PARENT_CYCLE", "That is a part of this thing itself")
        seen.add(at)
    }
    if (parentAssetId && isGone(belongings.thing(parentAssetId, here)))
        refuse("NOT_OURS", "That thing is no longer the household's")
    return parentAssetId
}
// What a thing cost, by who may see it. From anybody else a price is refused, whether the thing has one or not, and an empty one
// is none
function priceOf(p, row, here) {
    if (!PRICE.some(field => given(p, field))) return {}
    if (!belongings.seesValue(here)) {
        if (PRICE.every(field => blank(p[field]))) return {}
        refuse("PERMISSION_DENIED", "You may not see what things cost, so you cannot say it either")
    }
    const cost = given(p, "acquireCost") ? p.acquireCost : row?.acquireCost
    if (blank(cost)) return {acquireCost: null, acquireCostUomId: null}
    const acquireCostUomId = textOrNull(p.acquireCostUomId) || row?.acquireCostUomId || belongings.currencyOf(here)
    if (!acquireCostUomId) refuse("CURRENCY_REQUIRED", "Choose the currency too")
    if (find("moqui.basic.Uom", {uomId: acquireCostUomId}).useCache(true).one()?.uomTypeEnumId !== "UT_CURRENCY_MEASURE")
        refuse("CHOICE_UNAVAILABLE", "Choose one of those offered")
    let amount = null
    try {
        amount = toDecimal(cost)
    } catch (_) {
        // told below
    }
    if (!amount || amount.compare(0) < 0 || !amount.eq(ec.l10n.roundCurrency(amount, acquireCostUomId)))
        refuse("AMOUNT_INVALID", "Give what it cost as an amount of money")
    return {acquireCost: amount, acquireCostUomId}
}
// The fields that p names, as they are written
function fieldsOf(p, row, here) {
    const fields = {}
    const take = (name, read) => {
        if (given(p, name)) fields[name] = read(p[name])
    }
    for (const [name, most] of Object.entries(TEXTS))
        take(name, value => {
            const words = textOrNull(value)
            if (words && words.length > most) refuse("TEXT_TOO_LONG", "That text is too long")
            return words
        })
    if (!(given(p, "assetName") ? fields.assetName : row?.assetName)) refuse("NAME_REQUIRED", "Give it a name")
    if (textOrNull(p.classEnumId) !== (row?.classEnumId || null))
        take("classEnumId", value => choiceOf(value, households.kindTypes("AssetClass", here)))
    take("modelYear", value => numberOf(value, [1000, 9999], "Give the year of the model as a year"))
    take("itemCount", value => numberOf(value, [1, 99999], "Say how many there are as a whole number"))
    take("warrantyThruDate", value => dayOf(value, "Give the last day of the warranty as a date"))
    take("warrantyForLife", value => (yes(value) ? "Y" : null))
    // one with a last day is none for life
    if (given(p, "warrantyThruDate") ? fields.warrantyThruDate : row?.warrantyThruDate) fields.warrantyForLife = null
    take("acquiredDate", value => {
        const day = dayOf(value, "Give the day it was bought as a date")
        return day ? zones.dayStart(day, belongings.zoneOf(here)) : null
    })
    // what a form sends as it is stays, though it could not be chosen now: a thing that it is a part of and that was sold
    if (textOrNull(p.parentAssetId) !== (row?.parentAssetId || null))
        take("parentAssetId", value => parentOf(value, row?.assetId, here))
    return {...fields, ...priceOf(p, row, here)}
}

// ===== where it is =====
// What p asks for: {containerId}, {facilityId, locationSeqId}, or null for no change. A box says the place, whatever place is
// named beside it. A place alone takes a thing out of its box. isMove: what is asked is a move, which a place alone is also where
// the thing is there already; a form that is saved names the place it has
function askedPlace(p, row, isMove = false) {
    const [containerId, facilityId, locationSeqId] = ["containerId", "facilityId", "locationSeqId"].map(name =>
        textOrNull(p[name])
    )
    const isSame = given(p, "facilityId") ? facilityId === (row?.facilityId || null) : true
    if (containerId && containerId === row?.containerId && isSame) return null
    // the box it is in, kept in a form where another place was chosen, holds nothing back
    if (containerId && !(containerId === row?.containerId && facilityId)) return {containerId}
    if (given(p, "containerId") || isMove || !isSame)
        return {
            facilityId: given(p, "facilityId") ? facilityId : row?.facilityId || null,
            locationSeqId: given(p, "locationSeqId") || !isSame ? locationSeqId : row?.locationSeqId || null
        }
    if (given(p, "locationSeqId") && !row?.containerId && locationSeqId !== (row?.locationSeqId || null))
        return {facilityId: row?.facilityId || null, locationSeqId}
    return null
}
// That as the fields of a thing: a box of the household that is in use (locked), or a place of it. Asked of what is new alone, as
// a thing may stay at a place that was closed
function target(asked, row, here) {
    const none = {facilityId: null, locationSeqId: null, containerId: null}
    if (asked.containerId) {
        const [box] = belongings.lockBoxes([asked.containerId], here)
        if (box.thruDate) refuse("BOX_ENDED", "That box is no longer in use")
        return {facilityId: box.facilityId, locationSeqId: box.locationSeqId || null, containerId: box.containerId}
    }
    if (!asked.facilityId) return none
    const {facilityId, locationSeqId} = asked
    const isThere = facilityId === row?.facilityId && (locationSeqId || null) === (row?.locationSeqId || null)
    return {...none, ...(isThere ? asked : belongings.placeFor(facilityId, locationSeqId, here))}
}
const isAt = (row, place) => Object.keys(place).every(field => (row[field] || null) === (place[field] || null))
// The point on a map that somebody chose for a thing (MapPlaces.js) says where it was: at another place it ends, and the thing is where that is.
// As fields of a change
const pointAt = (row, {facilityId}) =>
    row.geoPointId && (facilityId || null) !== (row.facilityId || null) ? {geoPointId: null} : {}
const endsPoint = (row, place) => pointAt(row, place).geoPointId === null
// Puts things (their rows, locked) at a place or in a box. Answers how many were not there, and how many points ended by it
function put(rows, place) {
    const moved = rows.filter(row => !isAt(row, place))
    for (const row of moved) uncheckedCall("update#" + ASSET, {assetId: row.assetId, ...place, ...pointAt(row, place)})
    if (place.containerId)
        noteBoxed(
            moved.filter(row => !row.containerId),
            place
        )
    return {movedCount: moved.length, endedPointCount: moved.filter(row => endsPoint(row, place)).length}
}
// The log has no row of a first value of containerId, which is logged on a change alone. So that a history says in which box a
// thing was put, this writes it, as a part of the change of its place where that changed too
function noteBoxed(rows, {containerId, facilityId}) {
    const changes = new Map()
    const elsewhere = rows.filter(row => row.facilityId !== facilityId).map(row => row.assetId)
    if (elsewhere.length) {
        const logged = find(AUDIT, {changedEntityName: ASSET, changedFieldName: "facilityId"})
            .condition("pkPrimaryValue", "in", elsewhere)
            .orderBy("-changedDate,-auditHistorySeqId")
            .list()
        for (const row of logged) if (!changes.has(row.pkPrimaryValue)) changes.set(row.pkPrimaryValue, row)
    }
    for (const {assetId} of rows) note(ASSET, assetId, {containerId}, {change: changes.get(assetId)})
}
// Writes the log of first values that it has no rows of, {field: value}, as one change. change: the row of one that they are a
// part of
function note(changedEntityName, pkPrimaryValue, values, {change = null, changeOperation = "update", changeReason = null} = {}) {
    // the rows of one change have one moment
    const changedDate = change?.changedDate || ec.user.nowTimestamp
    let changeId = change?.changeId
    for (const [changedFieldName, value] of Object.entries(values)) {
        const auditHistorySeqId = ec.entity.sequencedIdPrimary(AUDIT)
        changeId = changeId || auditHistorySeqId
        uncheckedCall("create#" + AUDIT, {
            ...{auditHistorySeqId, changeId, changeOperation, changedEntityName, changedFieldName, pkPrimaryValue},
            newValueText: String(value ?? ""),
            ...{changedDate, changeReason},
            changedByUserId: ec.user.userId,
            changedInVisitId: ec.user.visitId || null
        })
    }
}
// What is in these boxes (ids): things of the household alone, as stock is moved by who keeps it. Asked before any of it is
// locked
function contentsOf(containerIds, here, rows = null) {
    if (!containerIds.length) return []
    const found = rows || Array.from(find(ASSET).condition("containerId", "in", containerIds).useCache(false).list())
    if (!found.every(row => belongings.isThing(row, here)))
        refuse("BOX_HAS_STOCK", "Something in that box is no belonging of the household: take it out first")
    return found.map(row => row.assetId)
}
// Puts a box (its row, locked) at a place, with what is in it. Answers as put does
function moveBox(box, place, here) {
    if (isAt(box, place)) return {movedCount: 0, endedPointCount: 0}
    const {containerId} = box
    const contents = belongings.lockRows(contentsOf([containerId], here))
    contentsOf([containerId], here, contents)
    uncheckedCall("update#" + BOX, {containerId, ...place, facilityId_changeReason: WITH_BOX})
    const ended = contents.filter(row => endsPoint(row, place))
    for (const row of ended)
        uncheckedCall("update#" + ASSET, {assetId: row.assetId, geoPointId: null, geoPointId_changeReason: WITH_BOX})
    return {movedCount: 1, endedPointCount: ended.length}
}
// The points of the things at these places end, which were moved with what is at them (Places.js). Those that have left too, which may come back. Answers how many
function endPoints(facilityIds, here) {
    const ids = Array.from(
        belongings
            .things(here)
            .condition("facilityId", "in", facilityIds)
            .condition(ec.entity.conditionFactory.makeCondition("geoPointId", "is-not-null", null))
            .selectField("assetId")
            .useCache(false)
            .list(),
        row => row.assetId
    )
    const ended = belongings.lockRows(ids).filter(row => row.geoPointId)
    for (const row of ended)
        uncheckedCall("update#" + ASSET, {assetId: row.assetId, geoPointId: null, geoPointId_changeReason: WITH_PLACE})
    return ended.length
}

// ===== whose it is, and who drives it =====
// A note, which gives nobody anything: an assignment in the role Owner or Operator. The household owns the thing, so it is nothing that an
// employer reads (HouseholdResources.js atWork)
function setPerson(assetId, roleTypeId, value, here) {
    const partyId = textOrNull(value)
    const now = ec.user.nowTimestamp
    const rows = Array.from(find(ASSIGNMENT, {assetId, roleTypeId}).useCache(false).list()).filter(row => lib.active(row))
    if (rows.length ? rows.some(row => row.partyId === partyId) : !partyId) return false
    if (partyId && !households.peopleOf(here).includes(partyId)) refuse("PARTY_UNAVAILABLE", "Choose somebody of the household")
    for (const {assetPartyAssignmentId, fromDate} of rows) {
        // one of this same moment was never so
        if (ms(fromDate) >= ms(now)) uncheckedCall("delete#" + ASSIGNMENT, {assetPartyAssignmentId})
        else uncheckedCall("update#" + ASSIGNMENT, {assetPartyAssignmentId, thruDate: now})
    }
    if (partyId) uncheckedCall("create#" + ASSIGNMENT, {assetId, partyId, roleTypeId, fromDate: now})
    return true
}
// Who has these things in a role now, of those who live in the household: a Map of assetId to the party
function personsOf(assetIds, roleTypeId, here) {
    const people = households.peopleOf(here)
    const rows = Array.from(rowsIn(ASSIGNMENT, "assetId", assetIds, {roleTypeId}))
    return new Map(rows.filter(row => lib.active(row) && people.includes(row.partyId)).map(row => [row.assetId, row.partyId]))
}
function setCode(assetId, identificationTypeEnumId, value) {
    const idValue = textOrNull(value)
    if (idValue && idValue.length > 100) refuse("TEXT_TOO_LONG", "That text is too long")
    const key = {assetId, identificationTypeEnumId}
    const [row] = Array.from(find(IDENTIFICATION, key).useCache(false).list())
    const assetIdentificationId = row?.assetIdentificationId
    if ((row?.idValue || null) === idValue) return false
    if (!row) uncheckedCall("create#" + IDENTIFICATION, {...key, idValue})
    else if (!idValue) uncheckedCall("delete#" + IDENTIFICATION, {assetIdentificationId})
    else uncheckedCall("update#" + IDENTIFICATION, {assetIdentificationId, idValue})
    return true
}
const IMAGES = ["png", "jpg", "jpeg", "gif", "webp", "heic", "heif", "bmp", "tif", "tiff"]
function addPhoto(recordEntityName, recordId, contentFile) {
    if (!contentFile) return
    const extension = ec.resource
        .script("component://mr-mantle/service/mantle/record/FileKinds.js")
        .extensionOf(contentFile.getName())
    if (!IMAGES.includes(extension)) refuse("FILE_KIND_MISMATCH", "Choose a picture")
    content().create(recordEntityName, recordId, {contentTypeEnumId: "AcntPhoto", contentFile})
}

// ===== a thing: the services =====
const thingAnswer = (assetId, more = {}) => ({assetId, revision: belongings.revisionOf(one(ASSET, {assetId})), ...more})
// store#Belonging
function store(p) {
    const here = hold(p.organizationPartyId)
    refuseStock(p)
    const assetId = textOrNull(p.assetId)
    const earlier = assetId ? null : madeBy(belongings.things(here), p.operationKey)
    if (earlier) {
        // somebody may have given it away meanwhile
        const left = isGone(earlier) ? {isGone: true, message: L("It is no longer the household's already")} : {isGone: false}
        return thingAnswer(earlier.assetId, {
            ...{isNew: true, alreadyApplied: true, ...left},
            isChangedByOthers: isChangedByOthers(earlier.assetId)
        })
    }
    const was = assetId ? belongings.thing(assetId, here) : null
    const asked = askedPlace(p, was)
    // the box before the thing
    const place = asked && target(asked, was, here)
    const row = was && changed(was, p.expectedRevision, here)
    const fields = fieldsOf(p, row, here)
    const before = row && stateOf(assetId)
    const id = row ? assetId : create({...fields, ...place, operationKey: keyOf(p.operationKey)}, here)
    // what it cost at first, which the log has of a change alone; of a new thing as a part of that it was added
    if (fields.acquireCost != null && row?.acquireCost == null) {
        const {acquireCost, acquireCostUomId} = fields
        const logged = () => find(AUDIT, {changedEntityName: ASSET, pkPrimaryValue: id, changedFieldName: "statusId"})
        const change = row ? null : Array.from(logged().limit(1).list())[0]
        note(ASSET, id, {acquireCost, acquireCostUomId}, {change, changeOperation: row ? "update" : "create"})
    }
    if (row && Object.keys(fields).length) uncheckedCall("update#" + ASSET, {assetId, ...fields})
    const endedPointCount = row && place ? put([row], place).endedPointCount : 0
    const persons = [
        ["whosePartyId", OWNER],
        ["operatorPartyId", OPERATOR]
    ].filter(([name, roleTypeId]) => given(p, name) && setPerson(id, roleTypeId, p[name], here))
    // its codes and its meter are records beside it
    const beside = {}
    for (const [name, typeId] of Object.entries(CODES))
        if (given(p, name) && setCode(id, typeId, p[name])) beside[name] = textOrNull(p[name])
    const meterUomId = given(p, "meterUomId") ? textOrNull(p.meterUomId) : firstMeter(id, fields, here)
    if (meterUomId !== undefined && meters.setMeter(one(ASSET, {assetId: id}), meterUomId)) beside.meterUomId = meterUomId
    if (row && Object.keys(beside).length) note(ASSET, id, beside)
    if (row) noteRest(id, before, fields)
    // who has read the thing before finds it changed by that too
    if (row && (persons.length || Object.keys(beside).length))
        uncheckedCall("update#" + ASSET, {assetId, besideDate: ec.user.nowTimestamp})
    addPhoto(ASSET, id, p.photoFile)
    return thingAnswer(id, {isNew: !row, alreadyApplied: false, endedPointCount})
}
// The meter of what becomes a vehicle and has none, where nothing is said of it; undefined for no change
const firstMeter = (assetId, {classEnumId}, here) =>
    (classEnumId && !meters.settingsOf(assetId).length && meters.firstUnit(classEnumId, here)) || undefined
// A thing before a change of it: all of its fields, and the rows of the log that there are (ids)
const logOf = assetId => Array.from(find(AUDIT, {changedEntityName: ASSET, pkPrimaryValue: assetId}).useCache(false).list())
const stateOf = assetId => ({
    values: one(ASSET, {assetId}).getMap(),
    logged: new Set(logOf(assetId).map(row => row.auditHistorySeqId))
})
// What was changed since (before: stateOf) and the log took no row of, as of a field that it does not log, or only once it had a
// value: it is written here, so that the log says of each change whose it was (isChangedByOthers). By what the record is now, so
// that no field is missed that is not named anywhere. fields: the values as they were written, for the log
function noteRest(assetId, before, fields) {
    const after = one(ASSET, {assetId}).getMap()
    const logged = new Set(
        logOf(assetId)
            .filter(row => !before.logged.has(row.auditHistorySeqId))
            .map(row => row.changedFieldName)
    )
    const told = value => JSON.stringify(value ?? null)
    const names = unique([...Object.keys(before.values), ...Object.keys(after)]).filter(
        name => name !== "lastUpdatedStamp" && !logged.has(name) && told(before.values[name]) !== told(after[name])
    )
    note(ASSET, assetId, Object.fromEntries(names.map(name => [name, fields[name] ?? after[name]])))
}
// Whether somebody else has changed a thing, by the log of it and of whose it is. That its box was moved is no change of it
function isChangedByOthers(assetId) {
    const is = ec.entity.conditionFactory
    const assigned = Array.from(find(ASSIGNMENT, {assetId}).useCache(false).list(), row => row.assetPartyAssignmentId)
    return [
        [ASSET, [assetId]],
        [ASSIGNMENT, assigned]
    ].some(
        ([changedEntityName, ids]) =>
            ids.length > 0 &&
            Number(
                find(AUDIT, {changedEntityName})
                    .condition("pkPrimaryValue", "in", ids)
                    .condition("changedByUserId", "not-equals", ec.user.userId)
                    .condition(is.makeCondition("changeReason", "not-in", [WITH_BOX, WITH_PLACE], true))
                    .count()
            ) > 0
    )
}
// The record of the household that a create with this key has made, so that one sent again makes no second. Asked once the
// household is held, and of its own records (query) alone
const keyOf = operationKey => text(operationKey).slice(0, 255) || null
function madeBy(query, operationKey) {
    const key = keyOf(operationKey)
    return key ? Array.from(query.condition("operationKey", key).limit(1).useCache(false).list())[0] || null : null
}
// By the record's own service, as a change is: create#Equipment takes no text with a < in it
function create(fields, here) {
    return uncheckedCall("create#" + ASSET, {
        ...fields,
        assetTypeEnumId: "AstTpEquipment",
        statusId: "AstInUse",
        hasQuantity: "N",
        ownerPartyId: here,
        receivedDate: ec.user.nowTimestamp
    }).assetId
}
// The thing for a change of what it is, locked, as the user read it
function changed(was, expectedRevision, here) {
    const row = lib.lockRevision(ASSET, {assetId: was.assetId}, expectedRevision, was.assetName || was.assetId)
    if (!belongings.isThing(row, here)) belongings.missing()
    if (isGone(row)) refuse("NOT_OURS", "It is no longer the household's. Bring it back first")
    return row
}

// ===== acts, which say what is so and never undo what somebody did meanwhile =====
const OLDER = "This changed meanwhile. Look at it again"
const unchanged = (words, more = {}) => ({isChanged: false, message: L(words), ...more})
const isOlder = (row, expected) => !blank(expected) && text(expected) !== belongings.revisionOf(row)
// move#Belongings: all of them or none
function move(p) {
    const here = hold(p.organizationPartyId)
    const [assetIds, boxIds] = [p.assetIdList, p.containerIdList].map(list =>
        unique(Array.from(list || [], text).filter(Boolean))
    )
    if (!assetIds.length && !boxIds.length) refuse("RECORD_REQUIRED", "Choose what to move")
    if (assetIds.length + boxIds.length > MOST) refuse("TOO_MANY", "That is more than can be moved at once")
    const containerId = textOrNull(p.containerId)
    if (containerId && boxIds.length) refuse("BOX_IN_BOX", "A box is put in no other box. Put it at a place")
    if (!containerId && blank(p.facilityId)) refuse("PLACE_REQUIRED", "Choose a place or a box")
    const boxes = belongings.lockBoxes(boxIds, here)
    const place = target(askedPlace(p, null, true), null, here)
    // with what is in the boxes, all in the one order
    belongings.requireThings(assetIds, here)
    belongings.lockRows(assetIds.concat(contentsOf(boxIds, here)))
    const rows = belongings.lockThings(assetIds, here)
    const revisions = p.expectedRevisionMap || {}
    if (rows.some(row => isOlder(row, revisions[row.assetId])) || boxes.some(row => isOlder(row, revisions[row.containerId])))
        return unchanged(OLDER, {isStale: true, movedCount: 0})
    if (rows.some(isGone)) refuse("NOT_OURS", "Something of it is no longer the household's. Bring it back first")
    if (boxes.some(row => row.thruDate)) refuse("BOX_ENDED", "That box is no longer in use")
    const {facilityId, locationSeqId} = place
    const moves = boxes.map(row => moveBox(row, {facilityId, locationSeqId}, here))
    // one that is in a box that was moved along is where the box is now
    moves.push(put(boxes.length && rows.length ? belongings.lockThings(assetIds, here) : rows, place))
    const sum = name => moves.reduce((count, each) => count + each[name], 0)
    const movedCount = sum("movedCount")
    return movedCount
        ? {isChanged: true, movedCount, endedPointCount: sum("endedPointCount")}
        : unchanged("It is there already##Belonging", {movedCount})
}
// retire#Belonging
function retire(p) {
    const here = hold(p.organizationPartyId)
    const row = belongings.lockThing(belongings.thing(p.assetId, here).assetId, here)
    const {assetId} = row
    if (isGone(row)) return thingAnswer(assetId, unchanged("It is no longer the household's already", {openList: []}))
    if (isOlder(row, p.expectedRevision)) return thingAnswer(assetId, unchanged(OLDER, {isStale: true, openList: []}))
    if (!["AstInUse", "AstInStorage"].includes(row.statusId)) refuse("STATUS_INVALID", "Say first that it is in use")
    const endReasonEnumId = choiceOf(p.endReasonEnumId, ["AssetEndReason"])
    if (!endReasonEnumId) refuse("REASON_REQUIRED", "Say what became of it")
    const today = belongings.today(here)
    const actualEndOfLife = dayOf(p.endedDate, "Give the day as a date") || today
    if (actualEndOfLife > today) refuse("DATE_FUTURE", "Give today or an earlier day")
    const acquiredDay = row.acquiredDate ? zones.dayIn(row.acquiredDate, belongings.zoneOf(here)) : null
    if (acquiredDay && actualEndOfLife < acquiredDay) refuse("DATE_BEFORE_ACQUIRED", "That is before the day it was bought")
    const endedToName = textOrNull(p.endedToName)
    if (endedToName && endedToName.length > 255) refuse("TEXT_TOO_LONG", "That text is too long")
    // the way of the states leads through storage
    if (row.statusId === "AstInUse") setState(assetId, "AstInStorage")
    // out of its box, which may be moved or ended since; restore finds it in the log
    setState(assetId, "AstDelivered", {
        ...{actualEndOfLife, endReasonEnumId, endedToName},
        ...(row.containerId ? {containerId: null, containerId_changeReason: LEFT_BOX} : {})
    })
    return thingAnswer(assetId, {isChanged: true, openList: finds().openOf(assetId, here)})
}
const setState = (assetId, statusId, more = {}) => uncheckedCall("update#" + ASSET, {assetId, statusId, ...more})
// restore#Belonging: to where it was, or as near as there is
function restore(p) {
    const here = hold(p.organizationPartyId)
    const {assetId} = belongings.thing(p.assetId, here)
    const formerBoxId = boxBefore(assetId)
    const found = formerBoxId ? one(BOX, {containerId: formerBoxId}) : null
    const [box] = belongings.isBox(found, here) ? belongings.lockBoxes([formerBoxId], here) : []
    const row = belongings.lockThing(assetId, here)
    if (!isGone(row)) return thingAnswer(assetId, unchanged("It is the household's already"))
    if (isOlder(row, p.expectedRevision)) return thingAnswer(assetId, unchanged(OLDER, {isStale: true}))
    if (row.statusId !== "AstDelivered") refuse("STATUS_INVALID", "This cannot be brought back")
    const back = placeBack(row, {formerBoxId, box}, here)
    const point = pointAt(row, back.place)
    setState(assetId, "AstInStorage", {actualEndOfLife: null, endReasonEnumId: null, endedToName: null, ...back.place, ...point})
    setState(assetId, "AstInUse")
    return thingAnswer(assetId, {
        isChanged: true,
        ...back.place,
        isPlaceGone: back.isPlaceGone,
        isBoxGone: back.isBoxGone,
        endedPointCount: endsPoint(row, back.place) ? 1 : 0,
        message: back.message
    })
}
// {place, isPlaceGone, isBoxGone, message}: where a thing comes back to, and in words what is no longer as it was
function placeBack({facilityId, locationSeqId}, {formerBoxId, box}, here) {
    const nameOf = id => belongings.placeName(one(FACILITY, {facilityId: id}))
    if (box && !box.thruDate) {
        const isElsewhere = box.facilityId !== facilityId
        const [boxName, place] = [belongings.boxLabel(box), nameOf(box.facilityId)]
        return {
            place: {facilityId: box.facilityId, locationSeqId: box.locationSeqId || null, containerId: box.containerId},
            isPlaceGone: false,
            isBoxGone: false,
            message: isElsewhere ? L("It is in ${boxName} again, which is at ${place} now", {boxName, place}) : null
        }
    }
    const place = facilityId ? one(FACILITY, {facilityId}) : null
    const isPlaceGone = !!facilityId && !(place?.ownerPartyId === here && belongings.isOpen(place))
    const isBoxGone = !!formerBoxId
    const words = isPlaceGone
        ? L("The place where it was is no longer in use, so it has no place now")
        : isBoxGone
          ? facilityId
              ? L("The box it was in is no longer in use, so it is at ${place} without one", {place: nameOf(facilityId)})
              : L("The box it was in is no longer in use")
          : null
    return {
        place: {
            facilityId: isPlaceGone ? null : facilityId,
            locationSeqId: isPlaceGone ? null : locationSeqId,
            containerId: null
        },
        ...{isPlaceGone, isBoxGone, message: words}
    }
}
// The box that a thing was in as it stopped being ours, by the change of the log that says so; null for none
function boxBefore(assetId) {
    const logged = more =>
        find(AUDIT, {changedEntityName: ASSET, pkPrimaryValue: assetId, ...more}).orderBy("-changedDate,-auditHistorySeqId")
    const [left] = Array.from(logged({changedFieldName: "statusId", newValueText: "AstDelivered"}).limit(1).list())
    if (!left?.changeId) return null
    const [row] = Array.from(logged({changedFieldName: "containerId", changeId: left.changeId}).limit(1).list())
    return row?.oldValueText || null
}

// delete#Belonging: one that was added by mistake. Who added it takes it back within a day, while nothing else is about it and
// nobody else has done anything to it; any other is retired, and keeps its history
const TAKEN_BACK = 86400000
const ABOUT = [
    ["mantle.work.chore.Chore", "assetId"],
    ["mantle.work.maintenance.MaintenanceSchedule", "assetId"],
    ["mantle.work.maintenance.MaintenanceWorkOrder", "assetId"],
    ["mantle.product.maintenance.AssetMaintenance", "assetId"],
    ["mantle.product.maintenance.AssetMeter", "assetId"],
    ["mantle.product.maintenance.AssetRegistration", "assetId"],
    [meters.ENTRY, "assetId"],
    ["mantle.request.RequestRecord", "recordId", {recordEntityName: ASSET}],
    [ASSET, "parentAssetId"]
]
function remove(p) {
    const here = hold(p.organizationPartyId)
    const {assetId} = belongings.lockThing(belongings.thing(p.assetId, here).assetId, here)
    const logged = find(AUDIT, {changedEntityName: ASSET, pkPrimaryValue: assetId, changedFieldName: "statusId"})
    const [added] = Array.from(logged.condition("changeOperation", "create").limit(1).list())
    if (added?.changedByUserId !== ec.user.userId || ms(added.changedDate) < ms(ec.user.nowTimestamp) - TAKEN_BACK)
        refuse("NOT_TAKEN_BACK", 'Who added it takes it back, within a day. Use "No longer ours" instead')
    if (ABOUT.some(([entity, field, more = {}]) => Number(find(entity, {[field]: assetId, ...more}).count()) > 0))
        refuse("BELONGING_IN_USE", 'Something is about it already. Use "No longer ours" instead')
    const files = Array.from(content().find(ASSET, assetId, true).list())
    if (files.some(file => file.userId !== ec.user.userId) || isChangedByOthers(assetId))
        refuse("BELONGING_IN_USE", 'Somebody else has changed it or added a file since. Use "No longer ours" instead')
    files.forEach(removeFile)
    for (const entity of [ASSIGNMENT, IDENTIFICATION, meters.SETTING])
        for (const row of Array.from(find(entity, {assetId}).useCache(false).list())) row.delete()
    uncheckedCall("delete#" + ASSET, {assetId})
    return {assetId}
}

// A file of a record, with its bytes
function removeFile(file) {
    const {contentLocation} = file
    content().remove(file)
    if (contentLocation) ec.resource.getLocationReference(contentLocation).delete()
}

// ===== a box =====
// store#Box
function storeBox(p) {
    const here = hold(p.organizationPartyId)
    const containerId = textOrNull(p.containerId)
    const earlier = containerId ? null : madeBy(belongings.boxes(here), p.operationKey)
    if (earlier) {
        const ended = earlier.thruDate ? {isEnded: true, message: L("That box is no longer in use")} : {isEnded: false}
        return boxAnswer(earlier.containerId, {isNew: true, alreadyApplied: true, ...ended})
    }
    const was = containerId ? belongings.box(containerId, here) : null
    const row = was && lib.lockRevision(BOX, {containerId}, p.expectedRevision, belongings.boxLabel(was))
    if (row && !belongings.isBox(row, here)) belongings.missing()
    const isEnded = given(p, "isEnded") && !blank(p.isEnded) ? yes(p.isEnded) : !!row?.thruDate
    if (row?.thruDate && isEnded) refuse("BOX_ENDED", "That box is no longer in use")
    const fields = boxFields(p, row, here)
    const {place} = fields
    // one that is used again stands somewhere that is in use
    if (row?.thruDate && !place) belongings.placeFor(row.facilityId, null, here)
    if (row && isEnded) requireEmpty(containerId)
    if (!row) {
        const own = {...fields.own, operationKey: keyOf(p.operationKey), createdDate: ec.user.nowTimestamp}
        const created = uncheckedCall("create#" + BOX, {...own, ...place})
        // where it stood at first, which the log has of a change alone
        note(BOX, created.containerId, {facilityId: place.facilityId}, {changeOperation: "create"})
        addPhoto(BOX, created.containerId, p.photoFile)
        return boxAnswer(created.containerId, {isNew: true, alreadyApplied: false})
    }
    const thruDate = isEnded ? row.thruDate || ec.user.nowTimestamp : null
    uncheckedCall("update#" + BOX, {containerId, ...fields.own, thruDate})
    const endedPointCount = place ? moveBox(row, place, here).endedPointCount : 0
    addPhoto(BOX, containerId, p.photoFile)
    return boxAnswer(containerId, {isNew: false, alreadyApplied: false, endedPointCount})
}
function boxAnswer(containerId, more) {
    const row = one(BOX, {containerId})
    return {containerId, boxNumber: row.serialNumber, revision: belongings.revisionOf(row), ...more}
}
function boxFields(p, row, here) {
    const own = {}
    if (given(p, "boxName")) own.description = textOrNull(p.boxName)
    if ((own.description || "").length > 255) refuse("TEXT_TOO_LONG", "That text is too long")
    const asked = textOrNull(p.boxNumber)
    if (asked && asked.length > 20) refuse("TEXT_TOO_LONG", "That text is too long")
    if (asked || !row) own.serialNumber = asked || nextNumber(here)
    // also of one that is used again, as another may have got its number
    if (own.serialNumber || row.thruDate) requireFree(own.serialNumber || row.serialNumber, row?.containerId, here)
    if (!row) own.containerTypeEnumId = choiceOf(p.containerTypeEnumId, households.kindTypes("ContainerType", here)) || "CtBox"
    const facilityId = given(p, "facilityId") || !row ? textOrNull(p.facilityId) : row.facilityId
    if (!facilityId) refuse("PLACE_REQUIRED", "Say where the box is")
    const isSame = facilityId === row?.facilityId
    const locationSeqId = given(p, "locationSeqId") || !isSame ? textOrNull(p.locationSeqId) : row.locationSeqId || null
    const isThere = isSame && locationSeqId === (row.locationSeqId || null)
    return {own, place: isThere ? null : belongings.placeFor(facilityId, locationSeqId, here)}
}
// Numbers are the household's own, so that what is written on a box names one: of those in use. The next one is after all there
// were
const numbersOf = query => Array.from(query.selectField("containerId,serialNumber").useCache(false).list())
function requireFree(number, containerId, here) {
    const isSame = row => row.containerId !== containerId && text(row.serialNumber).toLowerCase() === text(number).toLowerCase()
    if (numbersOf(belongings.boxes(here).condition("thruDate", "is-null", null)).some(isSame))
        refuse("NUMBER_TAKEN", "Another box has that number")
}
function nextNumber(here) {
    const numbers = numbersOf(belongings.boxes(here))
        .map(row => text(row.serialNumber))
        .filter(number => /^\d{1,9}$/.test(number))
    return String(Math.max(0, ...numbers.map(Number)) + 1)
}
function requireEmpty(containerId) {
    if (Number(find(ASSET, {containerId}).count()) > 0)
        refuse("BOX_NOT_EMPTY", "There is something in this box. Take it out, or put it in another one first")
}

// A point chosen for a thing on a map (MapPlaces.js, which writes it): the log has no row of a first one either
const notePoint = (assetId, geoPointId) => note(ASSET, assetId, {geoPointId})

;({
    store,
    move,
    retire,
    restore,
    remove,
    storeBox,
    note,
    notePoint,
    endPoints,
    nextNumber,
    dayOf,
    keyOf,
    removeFile,
    personsOf,
    TAKEN_BACK,
    WITH_BOX,
    LEFT_BOX,
    OWNER,
    OPERATOR,
    BARCODE,
    CODES
})
