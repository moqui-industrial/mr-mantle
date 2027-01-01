// The places of a household: its homes, and the rooms, yard, garage or shed in them, which are facilities (PlaceServices.xml; mr-home
// plan/design-home-auto.md §5). Whoever holds MAINTENANCE_RESOURCE_VIEW there sees them, and changes them with FACILITY_EDIT beside it,
// in the household in use, whatever page asks. BelongingAccess.js has whose request it is and what is at a place.
//
// Every place names the household as its owner, a room too. A place that is in no other has an address and a time zone, and what is in
// it goes by those. A place that the household leaves is closed and not deleted: what is in it stays there, listed, until it is moved.
//
// Who writes holds the household's row first, as who writes its things does, and then the places, in order of their ids. So two at once
// never make two rooms of one name. CC0 plus patent grant.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {find, one, uncheckedCall, given, ms} = lib
const {text, textOrNull, yes, blank} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const access = ec.resource.script("component://mr-mantle/service/mantle/Access.js")
const zones = ec.resource.script("component://mr-mantle/service/mantle/party/TimeZones.js")
const belongings = ec.resource.script("component://mr-mantle/service/mantle/product/BelongingAccess.js")
const {FACILITY, L, refuse, missing, isOpen, inside} = belongings
const LINK = "mantle.facility.FacilityContactMech"
const ADDRESS = "mantle.party.contact.PostalAddress"
const PROFILE = "mantle.party.HouseholdProfile"
const EDIT = "FACILITY_EDIT"
// The kinds of places that a household has, in the order that a form offers them. Those that say something else elsewhere have a key of
// their own
const KINDS = {
    FcTpHome: "Home##Place",
    FcTpRoom: "Room##Place",
    FcTpYard: "Yard##Place",
    FcTpGarage: "Garage",
    FcTpShed: "Shed",
    FcTpStorageUnit: "Storage unit",
    FcTpFloor: "Floor##Place",
    FcTpLand: "Land##Place"
}
const ADDRESS_FIELDS = ["address1", "unitNumber", "city", "stateProvinceGeoId", "postalCode", "countryGeoId"]
const TEXTS = {placeName: 255, comments: 255, shutOffNotes: 4000}
// How many places are one in another at most: the time zone of a place is looked for so far up and no further (TimeZones.js)
const DEEPEST = 10
// How many rooms one form adds at most
const MOST = 50

// ===== the household and the right =====
const isClosed = here => !!one(PROFILE, {organizationPartyId: here})?.closedDate
const mayEdit = here => access.hasIn(EDIT, here) && !isClosed(here)
function permitted(organizationPartyId) {
    const here = belongings.home(organizationPartyId)
    if (!access.hasIn(EDIT, here)) refuse("PERMISSION_DENIED", "You may not change the household's places")
    return here
}
// The household for a change, held until the transaction ends. What the user may is asked again then
function hold(organizationPartyId) {
    const here = permitted(organizationPartyId)
    ec.resource.script("component://mr-mantle/service/mantle/party/Household.js").holdHouseholds([here])
    permitted(here)
    if (isClosed(here)) refuse("HOUSEHOLD_CLOSED", "This household is closed and can only be read")
    return here
}

// ===== the places =====
// All of the household's, the closed ones too: a Map of their rows
const placesOf = here =>
    new Map(Array.from(find(FACILITY, {ownerPartyId: here}).useCache(false).list(), row => [row.facilityId, row]))
// One of these, or refused as one that is not there
const placeIn = (all, facilityId) => all.get(text(facilityId)) || missing()
const nameOf = row => belongings.placeName(row)
// Those that one is in, the nearest first
function above(row, all) {
    const list = []
    for (let at = all.get(row.parentFacilityId); at && at !== row && !list.includes(at); at = all.get(at.parentFacilityId))
        list.push(at)
    return list
}
// The address of each of these places: a Map of a place's id to its link ({contactMechId, facilityContactMechId})
function addressLinks(facilityIds) {
    if (!facilityIds.length) return new Map()
    const links = find(LINK, {contactMechPurposeId: "PostalPrimary"})
        .condition("facilityId", "in", facilityIds)
        .conditionDate("fromDate", "thruDate", ec.user.nowTimestamp)
        .orderBy("-fromDate,facilityContactMechId")
        .useCache(false)
        .list()
    const first = new Map()
    for (const row of links) if (!first.has(row.facilityId)) first.set(row.facilityId, row)
    return first
}
const addressAt = link => (link ? lib.pick(one(ADDRESS, {contactMechId: link.contactMechId}) || {}, ADDRESS_FIELDS) : null)
// What a page reads and sends back with a change: another address is a change of the place, whose row it leaves as it is
const revisionOf = (row, link = addressLinks([row.facilityId]).get(row.facilityId)) =>
    belongings.revisionOf(row) + (link ? "." + link.contactMechId : "")
const kindText = row => (KINDS[row.facilityTypeEnumId] ? L(KINDS[row.facilityTypeEnumId]) : null)
// The things and boxes at each place: {things, boxes}, each a Map of its id to how many are there, in a box or not
function countsAt(here) {
    const count = rows => {
        const counts = new Map()
        for (const {facilityId} of rows) if (facilityId) counts.set(facilityId, (counts.get(facilityId) || 0) + 1)
        return counts
    }
    const things = belongings.things(here).condition("statusId", "not-in", belongings.LEFT).selectField("assetId,facilityId")
    const boxes = belongings.boxes(here).condition("thruDate", "is-null", null).selectField("containerId,facilityId")
    return {things: count(things.useCache(false).list()), boxes: count(boxes.useCache(false).list())}
}
const total = (counts, ids) => ids.reduce((sum, id) => sum + (counts.get(id) || 0), 0)
const answerOf = (row, all, {things, boxes}) => {
    const ids = inside(row.facilityId, all)
    return {
        facilityId: row.facilityId,
        placeName: nameOf(row),
        kindEnumId: row.facilityTypeEnumId || null,
        kindText: kindText(row),
        parentFacilityId: all.has(row.parentFacilityId) ? row.parentFacilityId : null,
        isClosed: !isOpen(row),
        thingCount: total(things, ids),
        boxCount: total(boxes, ids)
    }
}
// Homes before the rest, and then by name, as a person looks for one
const order = (a, b) =>
    (b.facilityTypeEnumId === "FcTpHome") - (a.facilityTypeEnumId === "FcTpHome") ||
    nameOf(a).localeCompare(nameOf(b)) ||
    (a.facilityId < b.facilityId ? -1 : 1)
// The places as a tree is read, each followed by what is in it: [{row, depth}]. One that is in a place not shown stands where that would
function inOrder(all, isShown) {
    const children = new Map()
    for (const row of Array.from(all.values()).sort(order)) {
        const parent = all.has(row.parentFacilityId) && row.parentFacilityId !== row.facilityId ? row.parentFacilityId : null
        children.set(parent, (children.get(parent) || []).concat(row))
    }
    const list = []
    const walk = (parentId, depth) => {
        for (const row of children.get(parentId) || []) {
            const shown = isShown(row)
            if (shown) list.push({row, depth})
            walk(row.facilityId, shown ? depth + 1 : depth)
        }
    }
    walk(null, 0)
    return list
}

// ===== reading =====
const kindList = () => Object.entries(KINDS).map(([kindEnumId, words]) => ({kindEnumId, kindText: L(words)}))
// find#Places
function findPlaces(p) {
    const here = belongings.home(p.organizationPartyId)
    const all = placesOf(here)
    const counts = countsAt(here)
    const withClosed = yes(p.withClosed)
    return {
        placeList: inOrder(all, row => withClosed || isOpen(row)).map(({row, depth}) => ({...answerOf(row, all, counts), depth})),
        closedCount: Array.from(all.values()).filter(row => !isOpen(row)).length,
        kindList: kindList(),
        mayEdit: mayEdit(here)
    }
}
// get#Place
function getPlace(p) {
    const here = belongings.home(p.organizationPartyId)
    const all = placesOf(here)
    const row = placeIn(all, p.facilityId)
    const counts = countsAt(here)
    const around = above(row, all)
    const links = addressLinks([row, ...around].map(place => place.facilityId))
    const addressed = [row, ...around].find(place => links.has(place.facilityId))
    const zoned = [row, ...around].find(place => place.timeZone)
    const ids = inside(row.facilityId, all)
    const openIds = ids.filter(id => isOpen(all.get(id)))
    const rooms = Array.from(all.values())
        .filter(place => place.parentFacilityId === row.facilityId && place !== row)
        .sort(order)
    return {
        place: {
            ...answerOf(row, all, counts),
            comments: row.description || null,
            shutOffNotes: row.shutOffNotes || null,
            timeZone: zoned?.timeZone || zones.knownOrganizationZone(here),
            hasOwnZone: !!row.timeZone,
            address: addressed ? addressAt(links.get(addressed.facilityId)) : null,
            addressOfName: addressed && addressed !== row ? nameOf(addressed) : null,
            closedDay: isOpen(row) ? null : zones.dayIn(row.closedDate, belongings.zoneOf(here)),
            revision: revisionOf(row, links.get(row.facilityId))
        },
        // the nearest first, with what somebody in a room has to know of the home
        aboveList: around.map(place => ({
            facilityId: place.facilityId,
            placeName: nameOf(place),
            isClosed: !isOpen(place),
            shutOffNotes: place.shutOffNotes || null
        })),
        roomList: rooms.map(place => answerOf(place, all, counts)),
        // the open places that close with it
        closingCount: openIds.filter(id => id !== row.facilityId).length,
        openList: openAt(ids, here),
        mayEdit: mayEdit(here)
    }
}
// What goes on at these places, for who closes one: each kind for who sees it. {kind, recordId, name}. Nothing of it ends by itself
const OPEN = [
    {
        permission: "CHORE_VIEW",
        read: (facilityIds, organizationPartyId) =>
            Array.from(
                find("mantle.work.chore.Chore", {organizationPartyId})
                    .condition("facilityId", "in", facilityIds)
                    .condition("statusId", "not-equals", "ChoreEnded")
                    .orderBy("choreName,choreId")
                    .useCache(false)
                    .list(),
                row => ({kind: "chore", recordId: row.choreId, name: row.choreName})
            )
    }
]
const openAt = (facilityIds, here) =>
    OPEN.filter(({permission}) => access.hasIn(permission, here)).flatMap(({read}) => read(facilityIds, here))

// ===== what a change may say =====
function textsOf(p) {
    const fields = {}
    for (const [name, most] of Object.entries(TEXTS)) {
        if (!given(p, name)) continue
        const words = textOrNull(p[name])
        if (words && words.length > most) refuse("TEXT_TOO_LONG", "That text is too long")
        fields[{placeName: "facilityName", comments: "description"}[name] || name] = words
    }
    return fields
}
function kindOf(value, row = null) {
    const kindEnumId = textOrNull(value)
    if (kindEnumId && kindEnumId !== row?.facilityTypeEnumId && !Object.hasOwn(KINDS, kindEnumId))
        refuse("CHOICE_UNAVAILABLE", "Choose one of those offered")
    return kindEnumId
}
// Two names that read the same are one
const plain = name => text(name).replace(/\s+/g, " ").toLowerCase()
// The open places beside one: in the same place, or in none as it is
const beside = (all, parentFacilityId) =>
    Array.from(all.values()).filter(
        row => isOpen(row) && (all.has(row.parentFacilityId) ? row.parentFacilityId : null) === parentFacilityId
    )
const taken = (name, all, parentFacilityId, facilityId = null) =>
    beside(all, parentFacilityId).find(row => row.facilityId !== facilityId && plain(nameOf(row)) === plain(name))
function requireFree(name, all, parentFacilityId, facilityId = null) {
    if (taken(name, all, parentFacilityId, facilityId))
        refuse("NAME_TAKEN", "There is a place named ${name} there already", {name})
}
// The place that another one is put in: of the household, in use, and not in that one itself
function parentOf(parentFacilityId, row, all) {
    if (!parentFacilityId) return null
    const parent = all.get(parentFacilityId)
    if (!parent || !isOpen(parent)) refuse("RECORD_UNAVAILABLE", "Choose a place of the household that is in use")
    const levels = above(parent, all).length + 1
    const within = row ? inside(row.facilityId, all) : []
    if (within.includes(parentFacilityId)) refuse("PARENT_CYCLE", "${place} is in this place itself", {place: nameOf(parent)})
    const height = Math.max(0, ...within.map(id => above(all.get(id), all).indexOf(row) + 1))
    if (levels + height >= DEEPEST) refuse("TOO_DEEP", "That is too many places one in another")
    return parentFacilityId
}
function zoneFor(asked, row, here) {
    if (asked && !zones.isZone(asked)) refuse("TIME_ZONE_REQUIRED", "Choose a time zone")
    const zone = asked || (row && zones.facilityChainZone(row.facilityId)?.timeZone) || zones.knownOrganizationZone(here)
    return zone || refuse("TIME_ZONE_REQUIRED", "Choose a time zone")
}

// ===== a place is made or changed =====
const keyOf = operationKey => text(operationKey).slice(0, 255) || null
// What a press with this key has made before: asked once the household is held
const madeBy = (all, operationKey) => {
    const key = keyOf(operationKey)
    return key ? Array.from(all.values()).filter(row => row.operationKey === key) : []
}
// by the record's own service, as a change is: text is taken as it is written, and no contacts come with it
const create = (fields, here) =>
    uncheckedCall("create#" + FACILITY, {
        ...fields,
        ownerPartyId: here,
        openedDate: ec.user.nowTimestamp
    }).facilityId
const placeAnswer = (facilityId, more = {}) => ({facilityId, revision: revisionOf(one(FACILITY, {facilityId})), ...more})
// The place for a change, locked, as the user read it
function changed(facilityId, expectedRevision, all) {
    const was = placeIn(all, facilityId)
    const row = lib.lockRevision(FACILITY, {facilityId: was.facilityId}, expectedRevision, nameOf(was), revisionOf)
    if (!isOpen(row)) refuse("PLACE_CLOSED", "It is closed. Open it again first")
    return row
}
// The points on a map that somebody chose (MapPlaces.js) say where these places, and the things at them, were: where the place that they are in is moved, they end, as the
// point of a thing does that is put elsewhere (Belongings.js pointAt). Answers how many
function endPoints(facilityIds, here) {
    const placed = find(FACILITY)
        .condition("facilityId", "in", facilityIds)
        .condition(ec.entity.conditionFactory.makeCondition("geoPointId", "is-not-null", null))
    const ended = Array.from(placed.orderBy("facilityId").useCache(false).forUpdate(true).list())
    for (const place of ended) uncheckedCall("update#" + FACILITY, {facilityId: place.facilityId, geoPointId: null})
    const things = ec.resource.script("component://mr-mantle/service/mantle/product/Belongings.js")
    return ended.length + things.endPoints(facilityIds, here)
}
// store#Place
function storePlace(p) {
    const here = hold(p.organizationPartyId)
    const all = placesOf(here)
    const isNew = blank(p.facilityId)
    const [earlier] = isNew ? madeBy(all, p.operationKey) : []
    if (earlier) return placeAnswer(earlier.facilityId, {isNew: true, alreadyApplied: true})
    const row = isNew ? null : changed(p.facilityId, p.expectedRevision, all)
    const fields = textsOf(p)
    if (isNew || given(p, "kindEnumId")) fields.facilityTypeEnumId = kindOf(p.kindEnumId, row) || "FcTpRoom"
    const name = given(p, "placeName") ? fields.facilityName : row?.facilityName
    if (!name) refuse("NAME_REQUIRED", "Give it a name")
    // what a form sends as it is stays
    const wasIn = row && all.has(row.parentFacilityId) ? row.parentFacilityId : null
    const isMoved = given(p, "parentFacilityId") && textOrNull(p.parentFacilityId) !== wasIn
    const parentFacilityId = isMoved ? parentOf(textOrNull(p.parentFacilityId), row, all) : wasIn
    if (isNew || isMoved || plain(name) !== plain(row.facilityName)) requireFree(name, all, parentFacilityId, row?.facilityId)
    // a place in another goes by the time of that one
    if (parentFacilityId) fields.timeZone = null
    else if (isNew || isMoved || given(p, "timeZone")) fields.timeZone = zoneFor(textOrNull(p.timeZone), row, here)
    if (isNew)
        return placeAnswer(create({...fields, parentFacilityId, operationKey: keyOf(p.operationKey)}, here), {
            isNew,
            alreadyApplied: false
        })
    const {facilityId} = row
    uncheckedCall("update#" + FACILITY, {facilityId, ...fields, ...(isMoved ? {parentFacilityId} : {})})
    const endedPointCount = isMoved ? endPoints(inside(facilityId, all), here) : 0
    zones.forget()
    return placeAnswer(facilityId, {isNew, alreadyApplied: false, endedPointCount})
}
// add#Places: several in one place, each once. A name that is there already makes no second and is answered as that
function addPlaces(p) {
    const here = hold(p.organizationPartyId)
    const all = placesOf(here)
    const earlier = madeBy(all, p.operationKey)
    const named = rows => rows.map(row => ({facilityId: row.facilityId, placeName: nameOf(row)}))
    if (earlier.length) return {addedList: named(earlier.sort(order)), thereList: [], alreadyApplied: true}
    const parentFacilityId = parentOf(textOrNull(p.parentFacilityId), null, all)
    if (!parentFacilityId) refuse("PLACE_REQUIRED", "Choose the place that they are in")
    const asked = new Map()
    for (const place of Array.from(p.placeList || [])) {
        const {facilityName} = textsOf({placeName: text(place.placeName)})
        if (facilityName && !asked.has(plain(facilityName)))
            asked.set(plain(facilityName), {facilityName, facilityTypeEnumId: kindOf(place.kindEnumId) || "FcTpRoom"})
    }
    if (!asked.size) refuse("NAME_REQUIRED", "Choose a room, or give one a name")
    if (asked.size > MOST) refuse("TOO_MANY", "That is more than can be added at once")
    const there = new Map(beside(all, parentFacilityId).map(row => [plain(nameOf(row)), row]))
    const isThere = key => there.has(key)
    const keys = Array.from(asked.keys())
    const addedList = keys
        .filter(key => !isThere(key))
        .map(key => asked.get(key))
        .map(fields => ({
            facilityId: create({...fields, parentFacilityId, operationKey: keyOf(p.operationKey)}, here),
            placeName: fields.facilityName
        }))
    return {addedList, thereList: named(keys.filter(isThere).map(key => there.get(key))), alreadyApplied: false}
}
// store#PlaceAddress: as given, whole; one with nothing in it ends the one there is
function storeAddress(p) {
    const here = hold(p.organizationPartyId)
    const row = changed(p.facilityId, p.expectedRevision, placesOf(here))
    const {facilityId} = row
    const link = addressLinks([facilityId]).get(facilityId)
    const ofHousehold = yes(p.ofHousehold) ? householdAddress(here) : null
    if (yes(p.ofHousehold) && !ofHousehold)
        refuse("ADDRESS_REQUIRED", "The household has no address. Household › Settings has it")
    const address = ofHousehold || Object.fromEntries(ADDRESS_FIELDS.map(name => [name, textOrNull(p[name])]))
    // the point that was chosen for the address it had (MapPlaces.js) is none of another, as at an address of a person
    const before = addressAt(link)
    const isEnded =
        !!row.geoPointId && !!before && ADDRESS_FIELDS.some(name => textOrNull(before[name]) !== textOrNull(address[name]))
    if (isEnded) uncheckedCall("update#" + FACILITY, {facilityId, geoPointId: null})
    const ended = {endedPointCount: isEnded ? 1 : 0}
    if (!Object.values(address).some(Boolean)) {
        if (link)
            uncheckedCall("update#" + LINK, {facilityContactMechId: link.facilityContactMechId, thruDate: ec.user.nowTimestamp})
        return placeAnswer(facilityId, ended)
    }
    if (!address.address1 && !address.city) refuse("ADDRESS_REQUIRED", "Give the street and the city")
    const values = {facilityId, contactMechPurposeId: "PostalPrimary", ...address}
    if (link)
        uncheckedCall("mantle.facility.ContactServices.update#FacilityPostalAddress", {
            ...values,
            facilityContactMechId: link.facilityContactMechId
        })
    else uncheckedCall("mantle.party.ContactServices.create#PostalAddress", values)
    return placeAnswer(facilityId, ended)
}
// The household's own address as a place takes it, or null
const householdAddress = here =>
    ec.resource.script("component://mr-mantle/service/mantle/party/HouseholdSettings.js").addressOf(here)

// ===== closed, and open again =====
// Each says what is so and changes nothing where somebody was first
const unchanged = (facilityId, words, more = {}) =>
    placeAnswer(facilityId, {isChanged: false, placeCount: 0, message: L(words), ...more})
function forAct(p, here) {
    const all = placesOf(here)
    const {facilityId} = placeIn(all, p.facilityId)
    const ids = inside(facilityId, all)
    const rows = Array.from(
        find(FACILITY).condition("facilityId", "in", ids).orderBy("facilityId").useCache(false).forUpdate(true).list()
    )
    const row = rows.find(place => place.facilityId === facilityId)
    const isStale = !blank(p.expectedRevision) && text(p.expectedRevision) !== revisionOf(row)
    return {all, rows, row, facilityId, isStale}
}
const OLDER = "This changed meanwhile. Look at it again"
// close#Place: with the open places in it, all at one moment. What is at them stays, and what is to do there goes on
function closePlace(p) {
    const here = hold(p.organizationPartyId)
    const {rows, row, facilityId, isStale} = forAct(p, here)
    if (!isOpen(row)) return unchanged(facilityId, "It is closed already")
    if (isStale) return unchanged(facilityId, OLDER, {isStale})
    const closedDate = ec.user.nowTimestamp
    const open = rows.filter(isOpen)
    for (const place of open) uncheckedCall("update#" + FACILITY, {facilityId: place.facilityId, closedDate})
    return placeAnswer(facilityId, {isChanged: true, placeCount: open.length})
}
// reopen#Place: with those that were closed with it, and no other
function reopenPlace(p) {
    const here = hold(p.organizationPartyId)
    const {all, rows, row, facilityId, isStale} = forAct(p, here)
    if (isOpen(row)) return unchanged(facilityId, "It is open already")
    if (isStale) return unchanged(facilityId, OLDER, {isStale})
    const closedAbove = above(row, all)
        .filter(place => !isOpen(place))
        .pop()
    if (closedAbove)
        refuse("PARENT_CLOSED", "It is in ${place}, which is closed. Open that again first", {place: nameOf(closedAbove)})
    const other = taken(nameOf(row), all, all.has(row.parentFacilityId) ? row.parentFacilityId : null, facilityId)
    if (other)
        refuse(
            "NAME_TAKEN",
            "There is another place named ${name} there now. Give that one another name first, and then open this one again",
            {name: nameOf(other)}
        )
    const together = rows.filter(place => ms(place.closedDate) === ms(row.closedDate))
    for (const place of together) uncheckedCall("update#" + FACILITY, {facilityId: place.facilityId, closedDate: null})
    return placeAnswer(facilityId, {isChanged: true, placeCount: together.length})
}

;({
    EDIT,
    KINDS,
    hold,
    mayEdit,
    isClosed,
    placesOf,
    placeIn,
    create,
    householdAddress,
    findPlaces,
    getPlace,
    storePlace,
    addPlaces,
    storeAddress,
    closePlace,
    reopenPlace
})
