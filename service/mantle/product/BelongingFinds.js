// The belongings and boxes of a household as they are read (BelongingServices.xml; mr-home plan/design-home-auto.md §6.5, §10.3),
// for who sees them there (BelongingAccess.js). They are read past the filters, by the conditions here. What the rows of a page
// say besides themselves, the names of places, boxes and people, the photos, is read once for all of them.
//
// What a thing cost is in no answer for who may not see it, not as an empty field either: the list cannot be put in that order,
// and no error says more of it than of a field that is not there.
//
// Not inert: whose request it is counts at each call. CC0 plus patent grant.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {find, one, ms} = lib
const {text, textOrNull, unique, yes, rowsIn, likeText, enumText} = ec.resource.script(
    "component://framework/service/org/moqui/ScriptLib.js"
)
const access = ec.resource.script("component://mr-mantle/service/mantle/Access.js")
const zones = ec.resource.script("component://mr-mantle/service/mantle/party/TimeZones.js")
const belongings = ec.resource.script("component://mr-mantle/service/mantle/product/BelongingAccess.js")
const {nextNumber, personsOf, OWNER, OPERATOR, CODES, TAKEN_BACK} = ec.resource.script(
    "component://mr-mantle/service/mantle/product/Belongings.js"
)
const meters = ec.resource.script("component://mr-mantle/service/mantle/product/BelongingMeters.js")
const {ASSET, BOX, FACILITY, LEFT, home, isGone} = belongings
const takenAs = (...ids) => ec.resource.script("component://mr-mantle/service/mantle/work/HouseholdRepairs.js").takenAs(...ids)
const ASSIGNMENT = "mantle.product.asset.AssetPartyAssignment"
const IDENTIFICATION = "mantle.product.asset.AssetIdentification"
const AUDIT = "moqui.entity.EntityAuditLog"
const is = () => ec.entity.conditionFactory
const either = (...parts) => is().makeCondition(parts, "or")
const like = (field, words) => is().makeCondition(field, "like", likeText(words)).ignoreCase()
const dayText = value => lib.calendarDateText(value) || null
const number = value => (value == null ? null : Number(value))

// ===== the list of things =====
// The fields by which a list is put in order, and what comes after each
const ORDERS = {
    assetName: "",
    classEnumId: "assetName",
    modelYear: "assetName",
    warrantyThruDate: "assetName",
    acquiredDate: "assetName",
    receivedDate: "",
    actualEndOfLife: "assetName"
}
function orderOf(value, here) {
    const asked = text(value) || "assetName"
    const field = asked.replace(/^[-+^]+/, "")
    const orders = belongings.seesValue(here) ? {...ORDERS, acquireCost: "assetName"} : ORDERS
    if (!Object.hasOwn(orders, field)) belongings.refuse("CHOICE_UNAVAILABLE", "Choose one of those offered")
    const sign = asked.startsWith("-") ? "-" : ""
    // the id makes one order of it, as the pages of a list need one
    return [sign + field, orders[field], sign + "assetId"].filter(Boolean).join()
}
// Those that somebody has as theirs now (ids), by what is theirs, which is few
const ofPerson = partyId =>
    unique(
        Array.from(find(ASSIGNMENT, {partyId, roleTypeId: OWNER}).useCache(false).list())
            .filter(row => lib.active(row))
            .map(row => row.assetId)
    )
const among = ids => is().makeCondition("assetId", "in", ids.length ? ids : [null])
const atPlace = (facilityId, all) => {
    const ids = belongings.inside(facilityId, all)
    return ids.length ? ids : [null]
}
// Those with a shop barcode, a plate or a vehicle number that toMatch, a condition of idValue, finds
const coded = (toMatch, ...typeIds) =>
    is().makeConditionExists(
        IDENTIFICATION,
        {assetId: "assetId"},
        is().makeCondition([is().makeCondition("identificationTypeEnumId", "in", typeIds), toMatch], "and")
    )
const isCode = words => is().makeCondition("idValue", "equals", words).ignoreCase()
const withCode = words => coded(isCode(words), ...Object.values(CODES))
const ofVehicle = toMatch => coded(toMatch, CODES.licensePlate, CODES.vin)
// Those that the user added within a day (ids), which delete#Belonging takes back
function addedByMe(here) {
    const since = new Date(ms(ec.user.nowTimestamp) - TAKEN_BACK)
    const added = belongings.things(here).condition("receivedDate", "greater-equals", since).orderBy("-receivedDate").limit(200)
    const ids = Array.from(added.selectField("assetId,receivedDate").useCache(false).list(), row => row.assetId)
    const logged = find(AUDIT, {changedEntityName: ASSET, changedFieldName: "statusId", changeOperation: "create"})
        .condition({changedByUserId: ec.user.userId})
        .condition("pkPrimaryValue", "in", ids.length ? ids : [null])
        .condition("changedDate", "greater-equals", since)
    return Array.from(logged.list(), row => row.pkPrimaryValue)
}
// find#Belongings
function findThings(p) {
    const here = home(p.organizationPartyId)
    const all = belongings.places(here)
    const query = belongings.things(here).useCache(false).orderBy(orderOf(p.orderByField, here))
    const field = name => textOrNull(p[name])
    if (yes(p.isGone)) query.condition("statusId", "in", LEFT)
    else query.condition(is().makeCondition("statusId", "not-in", LEFT, true))
    if (p.assetIdList) query.condition(among(unique(Array.from(p.assetIdList, text))))
    if (yes(p.isAddedByMe)) query.condition(among(addedByMe(here)))
    const [words, code] = [text(p.text), text(p.code)]
    if (code) {
        const serial = is().makeCondition("serialNumber", "equals", code).ignoreCase()
        query.condition(either(serial, is().makeCondition("assetId", "equals", code), withCode(code)))
    }
    if (words)
        query.condition(
            either(
                ...["assetName", "serialNumber", "manufacturerName", "modelName", "comments"].map(name => like(name, words)),
                is().makeCondition("assetId", "equals", words),
                withCode(words),
                ofVehicle(like("idValue", words))
            )
        )
    if (yes(p.isVehicle)) query.condition("classEnumId", "in", Object.keys(meters.VEHICLES))
    for (const name of ["classEnumId", "containerId", "parentAssetId"]) if (field(name)) query.condition(name, field(name))
    for (const [name, other] of [
        ["assetId", "exceptAssetId"],
        ["containerId", "exceptContainerId"]
    ])
        if (field(other)) query.condition(is().makeCondition(name, "not-equals", field(other), true))
    if (field("facilityId")) query.condition("facilityId", "in", atPlace(field("facilityId"), all))
    if (field("whosePartyId")) query.condition(among(ofPerson(field("whosePartyId"))))
    for (const [name, operator] of [
        ["warrantyFromDate", "greater-equals"],
        ["warrantyBeforeDate", "less"]
    ])
        if (field(name)) query.condition("warrantyThruDate", operator, lib.calendarDateText(field(name)))
    const result = lib.page(query, p, "belongingList", query.count(), {noLimitCap: Infinity})
    result.belongingList = dressed(result.rows, here, all)
    delete result.rows
    return {...result, ...belongings.valueOf(here), mayEdit: belongings.mayEdit(here)}
}
function dressed(rows, here, all = belongings.places(here)) {
    if (!rows.length) return []
    const ids = rows.map(row => row.assetId)
    const boxes = belongings.boxesById(
        rows.map(row => row.containerId),
        all
    )
    const photos = belongings.photos(ASSET, ids)
    const owners = belongings.byKey(
        rowsIn(ASSIGNMENT, "assetId", ids, {roleTypeId: OWNER}).filter(row => lib.active(row)),
        "assetId"
    )
    const drivers = personsOf(ids, OPERATOR, here)
    const names = lib.partyNames([...Array.from(owners.values(), row => row.partyId), ...drivers.values()])
    const codes = new Map(
        Array.from(rowsIn(IDENTIFICATION, "assetId", ids), row => [row.assetId + "|" + row.identificationTypeEnumId, row.idValue])
    )
    const codeOf = (assetId, name) => codes.get(assetId + "|" + CODES[name]) || null
    const metersOf = meters.metersOf(rows)
    const lastIn = meters.lastsOf(ids)
    const zone = belongings.zoneOf(here)
    const seesValue = belongings.seesValue(here)
    const kinds = new Map(unique(rows.map(row => row.classEnumId)).map(id => [id, enumText(id)]))
    return rows.map(row => {
        const box = boxes.get(row.containerId)
        const whosePartyId = owners.get(row.assetId)?.partyId || null
        return {
            ...lib.pick(row, [
                "assetId",
                "assetName",
                "classEnumId",
                "parentAssetId",
                "facilityId",
                "locationSeqId",
                "containerId"
            ]),
            ...lib.pick(row, ["serialNumber", "manufacturerName", "modelName", "acquiredFromName"]),
            kindText: kinds.get(row.classEnumId) || null,
            placeName: belongings.placeName(all.get(row.facilityId)),
            boxName: box ? belongings.boxLabel(box) : null,
            boxNumber: box?.serialNumber || null,
            whosePartyId,
            whoseName: whosePartyId ? names[whosePartyId] || ec.l10n.localize("Somebody") : null,
            modelYear: number(row.modelYear),
            itemCount: number(row.itemCount),
            shopBarcode: codeOf(row.assetId, "shopBarcode"),
            isVehicle: meters.isVehicle(row.classEnumId),
            licensePlate: codeOf(row.assetId, "licensePlate"),
            vin: codeOf(row.assetId, "vin"),
            operatorPartyId: drivers.get(row.assetId) || null,
            operatorName: drivers.has(row.assetId) ? names[drivers.get(row.assetId)] || ec.l10n.localize("Somebody") : null,
            meterList: meters.dressedMeters(row.assetId, metersOf.get(row.assetId), zone, lastIn),
            acquiredDay: zones.dayIn(row.acquiredDate, zone) || null,
            warrantyThruDate: dayText(row.warrantyThruDate),
            isWarrantyForLife: row.warrantyForLife === "Y",
            addedDay: zones.dayIn(row.receivedDate, zone) || null,
            photoContentId: photos.get(row.assetId) || null,
            isGone: isGone(row),
            endedDay: dayText(row.actualEndOfLife),
            endReasonEnumId: row.endReasonEnumId || null,
            endReasonText: belongings.reasonText(row.endReasonEnumId),
            endedToName: row.endedToName || null,
            ...(seesValue ? {acquireCost: row.acquireCost, acquireCostUomId: row.acquireCostUomId} : {}),
            revision: belongings.revisionOf(row)
        }
    })
}

// ===== one thing =====
// get#Belonging
function getThing(p) {
    const here = home(p.organizationPartyId)
    const row = belongings.thing(p.assetId, here)
    const all = belongings.places(here)
    const {assetId} = row
    const parts = Array.from(belongings.things(here).condition("parentAssetId", assetId).orderBy("assetName,assetId").list())
    const around = [row, ...parts]
    const parent = row.parentAssetId ? one(ASSET, {assetId: row.parentAssetId}) : null
    if (belongings.isThing(parent, here)) around.push(parent)
    const [belonging, ...others] = dressed(around, here, all)
    const named = ({assetId: id, assetName, photoContentId, isGone: hasLeft}) => ({
        ...{assetId: id, assetName, photoContentId, isGone: hasLeft}
    })
    return {
        belonging: {...belonging, comments: row.comments || null},
        photoList: photoRows(ASSET, assetId).map(({recordContentId}) => ({recordContentId})),
        parent: around.length > parts.length + 1 ? named(others[parts.length]) : null,
        partList: others.slice(0, parts.length).map(named),
        openList: openOf(assetId, here),
        ...belongings.valueOf(here),
        mayEdit: belongings.mayEdit(here)
    }
}
// get#BelongingPhoto: one of a thing or a box, as a picture no side of which is over size. {photoLocation}, none where there is none or it is no picture that is read
const photoRows = (recordEntityName, recordId) =>
    Array.from(
        ec.resource
            .script("component://mr-mantle/service/mantle/record/RecordContent.js")
            .find(recordEntityName, recordId)
            .condition("contentTypeEnumId", "AcntPhoto")
            .orderBy("sequenceNum,contentDate,recordContentId")
            .list()
    )
function getPhoto(p) {
    const here = home(p.organizationPartyId)
    const [entity, recordId] = text(p.containerId)
        ? [BOX, belongings.box(p.containerId, here).containerId]
        : [ASSET, belongings.thing(p.assetId, here).assetId]
    const rows = photoRows(entity, recordId)
    const row = text(p.recordContentId) ? rows.find(({recordContentId}) => recordContentId === text(p.recordContentId)) : rows[0]
    if (!row) return {photoLocation: null}
    return {
        photoLocation: ec.resource.script("component://mr-mantle/service/mantle/record/RecordPicture.js").pictureOf(row, p.size)
    }
}
// What goes on about a thing, for who no longer has it: each kind for who sees it. {kind: chore, plan, repair or report,
// recordId, name}. Nothing ends by itself
const OPEN = [
    {
        permission: "CHORE_VIEW",
        read: (assetId, organizationPartyId) =>
            listed(
                find("mantle.work.chore.Chore", {assetId, organizationPartyId}).condition("statusId", "not-equals", "ChoreEnded"),
                ["chore", "choreId", "choreName"]
            )
    },
    {
        permission: "MAINTENANCE_VIEW",
        read: (assetId, organizationPartyId) =>
            listed(
                find("mantle.work.maintenance.MaintenanceSchedule", {assetId, organizationPartyId}).condition(
                    "statusId",
                    "not-equals",
                    "MschEnded"
                ),
                ["plan", "maintenanceScheduleId", "scheduleName"]
            )
    },
    {
        permission: "MAINTENANCE_VIEW",
        read: (assetId, organizationPartyId) =>
            listed(
                find("mantle.work.maintenance.MaintenanceWorkOrderDetail", {assetId, organizationPartyId}).condition(
                    "statusId",
                    "not-in",
                    ["WeComplete", "WeClosed", "WeCancelled"]
                ),
                ["repair", "workEffortId", "workEffortName"]
            )
    },
    {
        // a problem that nobody has taken yet: one that was is a repair, which is named above
        permission: "MAINTENANCE_VIEW",
        read: (assetId, organizationPartyId) =>
            listed(
                find("mantle.request.Request", {organizationPartyId, requestTypeEnumId: "RqtMaintenance"})
                    .condition("statusId", "in", ["ReqSubmitted", "ReqReviewed"])
                    .condition(
                        is().makeConditionExists(
                            "mantle.request.RequestRecord",
                            {requestId: "requestId"},
                            {recordEntityName: ASSET, recordId: assetId}
                        )
                    ),
                ["report", "requestId", "requestName"]
            ).filter(row => !takenAs(row.recordId, organizationPartyId))
    }
]
const listed = (query, [kind, key, name]) =>
    Array.from(query.orderBy(key).useCache(false).list(), row => ({kind, recordId: row[key], name: row[name] || row[key]}))
const openOf = (assetId, here) =>
    OPEN.filter(({permission}) => access.hasIn(permission, here)).flatMap(({read}) => read(assetId, here))

// ===== boxes =====
// find#Boxes
function findBoxes(p) {
    const here = home(p.organizationPartyId)
    const all = belongings.places(here)
    const query = belongings.boxes(here).useCache(false).orderBy("description,serialNumber,containerId")
    const words = text(p.text)
    if (words)
        query.condition(
            either(like("description", words), like("serialNumber", words), is().makeCondition("containerId", "equals", words))
        )
    const code = text(p.code)
    if (code) query.condition(either(...["serialNumber", "containerId"].map(name => is().makeCondition(name, "equals", code))))
    const [containerId, facilityId] = [textOrNull(p.containerId), textOrNull(p.facilityId)]
    if (containerId) query.condition("containerId", containerId)
    // one that is asked for by its id is found whether it is in use or not
    else query.condition("thruDate", yes(p.isEnded) ? "is-not-null" : "is-null", null)
    if (facilityId) query.condition("facilityId", "in", atPlace(facilityId, all))
    const result = lib.page(query, p, "boxList", query.count(), {noLimitCap: Infinity})
    const ids = result.rows.map(row => row.containerId)
    const photos = belongings.photos(BOX, ids)
    const counts = countsIn(ids, here)
    result.boxList = result.rows.map(row => ({
        ...lib.pick(row, ["containerId", "containerTypeEnumId", "facilityId", "locationSeqId"]),
        boxNumber: row.serialNumber,
        boxName: row.description || null,
        boxLabel: belongings.boxLabel(row),
        placeName: belongings.placeName(all.get(row.facilityId)),
        photoContentId: photos.get(row.containerId) || null,
        thingCount: counts.get(row.containerId) || 0,
        isEnded: !!row.thruDate,
        revision: belongings.revisionOf(row)
    }))
    delete result.rows
    const mayEdit = belongings.mayEdit(here)
    return {...result, mayEdit, nextBoxNumber: mayEdit ? nextNumber(here) : null}
}
function countsIn(containerIds, here) {
    const counts = new Map()
    if (!containerIds.length) return counts
    const rows = belongings.things(here).condition("containerId", "in", containerIds).selectField("assetId,containerId").list()
    for (const {containerId} of rows) counts.set(containerId, (counts.get(containerId) || 0) + 1)
    return counts
}

// ===== what is found by a few letters, anywhere =====
// search#Belongings: open places, boxes in use and things that have not left, as the lists of the pages have them unasked. What is called just that comes first, then what begins with the words, so that
// one letter more finds it, and of what matches alike first the places, then the boxes and then the things. A row has what it is called and where it is, and no more
const SOUGHT = {
    place: {of: FACILITY, id: "facilityId", names: ["facilityName"]},
    box: {of: BOX, id: "containerId", names: ["description", "serialNumber"]},
    // by the plate and the number of a vehicle too
    thing: {of: ASSET, id: "assetId", names: ["assetName", "serialNumber"], beside: ofVehicle}
}
const openPlaces = here =>
    find(FACILITY, {ownerPartyId: here}).condition(
        either(
            is().makeCondition("closedDate", "is-null", null),
            is().makeCondition("closedDate", "greater", ec.user.nowTimestamp)
        )
    )
const sought = {
    place: openPlaces,
    box: here => belongings.boxes(here).condition("thruDate", "is-null", null),
    thing: here => belongings.things(here).condition(is().makeCondition("statusId", "not-in", LEFT, true))
}
// "Box 12" is the label of a box with no name of its own, and how people ask for any: the number in it. Asked for as that label reads for who asks,
// or as the word Box, which the page and the row beside it say, with a number
const numberIn = words => {
    const asked = words.toLowerCase()
    for (const label of [belongings.boxLabel({serialNumber: "\u0000"}), ec.l10n.localize("Box##Home") + " \u0000"]) {
        const [before, after] = label.toLowerCase().split("\u0000")
        if (asked.startsWith(before) && asked.endsWith(after) && asked.length > before.length + after.length)
            return asked.slice(before.length, asked.length - after.length).trim()
    }
    return ""
}
function search(p) {
    const here = home(p.organizationPartyId)
    const words = text(p.text)
    const most = Math.min(50, Math.max(1, Number(p.limit) || 10))
    if (!words) return {foundList: [], hasMore: false}
    const found = []
    const boxNumber = numberIn(words)
    const named = (kind, {of, id, names}, toMatch) => {
        const query = sought[kind](here)
            .condition(toMatch)
            .orderBy(["^" + names[0], id].join())
        const had = found.filter(row => row.kind === kind).map(row => row.row[id])
        if (had.length) query.condition(id, "not-in", had)
        const fields = unique([
            id,
            "facilityId",
            ...names,
            ...(kind === "thing" ? ["containerId", "classEnumId"] : [null])
        ]).join()
        const rows = query
            .selectField(fields)
            .limit(most + 1 - found.length)
            .useCache(false)
            .list()
        found.push(...Array.from(rows, row => ({kind, row})))
    }
    const beside = (kind, toMatch) => (SOUGHT[kind].beside ? [SOUGHT[kind].beside(toMatch)] : [])
    const begins = name => is().makeCondition(name, "like", likeText(words).slice(1)).ignoreCase()
    const passes = [
        kind =>
            either(
                ...SOUGHT[kind].names.map(name => is().makeCondition(name, "equals", words).ignoreCase()),
                ...beside(kind, isCode(words))
            ),
        kind =>
            either(
                ...SOUGHT[kind].names.map(begins),
                ...(kind === "box" && boxNumber ? [is().makeCondition("serialNumber", "equals", boxNumber)] : []),
                ...beside(kind, begins("idValue"))
            ),
        kind => either(...SOUGHT[kind].names.map(name => like(name, words)), ...beside(kind, like("idValue", words)))
    ]
    for (const toMatch of passes)
        for (const [kind, asked] of Object.entries(SOUGHT)) if (found.length <= most) named(kind, asked, toMatch(kind))
    const shown = found.slice(0, most)
    const all = belongings.places(here)
    const boxes = belongings.boxesById(
        shown.map(({row}) => row.containerId),
        all
    )
    const nameOf = {
        place: row => belongings.placeName(row),
        box: belongings.boxLabel,
        thing: row => row.assetName || row.assetId
    }
    return {
        foundList: shown.map(({kind, row}) => ({
            ...{kind, recordId: row[SOUGHT[kind].id], name: nameOf[kind](row)},
            isVehicle: kind === "thing" && meters.isVehicle(row.classEnumId),
            boxName: kind === "thing" && boxes.has(row.containerId) ? belongings.boxLabel(boxes.get(row.containerId)) : null,
            placeName: belongings.placeName(
                all.get(kind === "place" ? all.get(row.facilityId)?.parentFacilityId : row.facilityId)
            )
        })),
        hasMore: found.length > most
    }
}

;({findThings, getThing, getPhoto, findBoxes, openOf, search})
