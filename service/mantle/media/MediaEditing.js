// One item of Media with all that is said of it, and what a person says of items: a title, words, a day, a favorite (mr-home plan/design-media.md §4, Dates, and
// §6; MediaItemServices.xml). What is said here is kept with the item and held against its files (heldFields), which nothing here writes to, until somebody
// takes the file's own word again. Who may change an item is who may take it away (MediaItems.js itemsFor). A favorite is its person's alone, of what they see.
// CC0 plus patent grant.
const {find, one, rowsIn, text, unique, uncheckedCall, yes} = ec.resource.script(
    "component://framework/service/org/moqui/ScriptLib.js"
)
const {calendarDateText, denied, given, partyName} = ec.resource.script(
    "component://mr-mantle/service/mantle/ledger/EntityLib.js"
)
const media = ec.resource.script("component://mr-mantle/service/mantle/media/MediaAccess.js")
const catalog = ec.resource.script("component://mr-mantle/service/mantle/media/MediaCatalog.js")
const names = ec.resource.script("component://mr-mantle/service/mantle/media/MediaNames.js")
const times = ec.resource.script("component://mr-mantle/service/mantle/media/MediaTimes.js")
const {itemsFor, filesOf, missing} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaItems.js")
const {shown} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaTimeline.js")
const {M, ITEM, EDITION, FILE, asSystem, heldOf, readIn} = catalog
const {VIEW, CONTRIBUTE, MANAGE} = media
const MARK = M + "MediaItemUser"
const MOST_ITEMS = 1000
const DATED = ["MitPhoto", "MitVideo"]
const L = words => ec.l10n.localize(words)
const twoDigits = value => String(value).padStart(2, "0")

// ----- get#MediaItem -----
// What there is to say of one photo or video that the user sees. Its files with their names and what went wrong are for who adds to the library, who can see it too
function get({mediaItemId}) {
    const ask = media.reader()
    const row = ask && text(mediaItemId) ? one(ITEM, {mediaItemId: text(mediaItemId)}) : null
    const {level, mayDownload, seesPlace} = row ? ask.items([row]).get(row.mediaItemId) : media.NOTHING
    if (level < VIEW || row.removedDate) missing()
    const [item] = shown([row], ask)
    const library = ask.libraries().get(row.mediaLibraryId)
    const adds = !!library && library.grant.level >= CONTRIBUTE
    const held = heldOf(row)
    const links = readIn(M + "MediaCollectionItem", "mediaItemId", [row.mediaItemId])
    return {
        item: {
            ...item,
            itemTypeEnumId: row.itemTypeEnumId,
            cameraName: row.cameraName ?? null,
            lensName: row.lensName ?? null,
            exposureText: row.exposureText ?? null,
            takenZone: row.takenZone ?? null,
            isZoneAssumed: times.isAssumed(row),
            addedDate: row.addedDate ?? null,
            addedByName: library ? nameOf(row.addedByUserId) : null,
            libraryName: library?.row.libraryName ?? null,
            heldFieldList: item.mayChange ? ["title", "description", "takenDay"].filter(name => held.has(name)) : []
        },
        mayDownload,
        seesPlace,
        mayShare: adds,
        manages: !!library && library.grant.level >= MANAGE,
        fileList: files(row, ask, adds),
        collectionList: links
            .map(link => ask.collections().get(link.mediaCollectionId)?.row)
            .filter(Boolean)
            .map(({mediaCollectionId, collectionName}) => ({mediaCollectionId, collectionName}))
    }
}
function nameOf(userId) {
    const account = userId ? one("moqui.security.UserAccount", {userId}) : null
    if (!account) return null
    const {partyId, userFullName, username} = account
    return (partyId && partyName(partyId, {stored: true})) || userFullName || username || null
}
function files(row, ask, adds) {
    const editions = readIn(EDITION, "mediaItemId", [row.mediaItemId])
    const all = readIn(
        FILE,
        "mediaEditionId",
        editions.map(edition => edition.mediaEditionId)
    )
    const grants = ask.files(all)
    const editionOf = new Map(editions.map(edition => [edition.mediaEditionId, edition]))
    const isListed = file => (adds ? file.statusId !== "MfilTrashed" : (grants.get(file.mediaFileId) || media.NOTHING).level > 0)
    return all
        .filter(isListed)
        .sort(
            (a, b) =>
                (Number(editionOf.get(a.mediaEditionId).sequenceNum) || 0) -
                (Number(editionOf.get(b.mediaEditionId).sequenceNum) || 0)
        )
        .map(file => ({
            editionTypeEnumId: editionOf.get(file.mediaEditionId).editionTypeEnumId,
            fileRoleEnumId: file.fileRoleEnumId,
            contentType: file.contentType ?? null,
            fileSize: file.fileSize == null ? null : Number(file.fileSize),
            isThere: file.statusId === "MfilPresent",
            ...(adds
                ? {
                      path: file.path,
                      fileName: names.nameOf(file.path),
                      missingDate: file.missingDate ?? null,
                      workMessage: file.workMessage ?? null
                  }
                : {})
        }))
}

// ----- get#MediaItemList -----
// Of many ids those that the user sees, as a page shows them, with what the user may do with each
function list({mediaItemIdList}) {
    const ids = idsOf(mediaItemIdList)
    const ask = media.reader()
    if (!ask) return {itemList: []}
    const rows = readIn(ITEM, "mediaItemId", ids).filter(row => !row.removedDate)
    const grants = ask.items(rows)
    return {
        itemList: shown(
            rows.filter(row => grants.get(row.mediaItemId).level >= VIEW),
            ask
        )
    }
}
function idsOf(mediaItemIdList) {
    const ids = unique(Array.from(mediaItemIdList || [], text).filter(Boolean))
    if (!ids.length) denied("ITEM_REQUIRED", L("Choose something first"))
    if (ids.length > MOST_ITEMS) denied("TOO_MANY", ec.resource.expand(L("Choose ${count} at the most"), "", {count: MOST_ITEMS}))
    return ids
}

// ----- set#MediaItemUser -----
// Favorites of the user, of items that they see. changedIdList: those that were not as they are now, for who takes it back; then isUndo leaves out what the user
// does not see any more, and says how many (leftCount). Nobody but the person is told what was a favorite before, as their agent: for that one all that were asked for are answered
function mark({mediaItemIdList, isFavorite, isUndo}) {
    const asked = idsOf(mediaItemIdList)
    const ask = media.reader()
    if (!ask) missing()
    const grants = ask.itemsById(asked)
    const ids = asked.filter(id => (grants.get(id) || media.NOTHING).level >= VIEW)
    if (ids.length < asked.length && !yes(isUndo)) missing()
    const userId = ec.user.userId
    const value = yes(isFavorite) ? "Y" : "N"
    const known = new Map(readIn(MARK, "mediaItemId", ids, {userId}).map(row => [row.mediaItemId, row]))
    const changed = ids.filter(id => (known.get(id)?.isFavorite === "Y" ? "Y" : "N") !== value)
    for (const mediaItemId of changed.sort())
        // two presses at once make one row
        uncheckedCall("store#" + MARK, {userId, mediaItemId, isFavorite: value})
    const {mine} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaProgress.js")
    return {changedIdList: mine() ? changed : asked, leftCount: asked.length - ids.length}
}

// ----- update#MediaItem -----
// What a day and a time of the clock there are as the fields of an item. The zone that is known stays, and the instant is as they say
function takenAs(takenDay, takenLocal, takenZone, takenSourceEnumId = "MtsPerson") {
    const instant = takenLocal && takenZone ? new Date(takenLocal.slice(0, 19) + takenZone) : null
    return {
        takenDay,
        takenLocal: takenLocal || null,
        takenZone: takenZone || null,
        takenDate: instant && Number.isFinite(instant.getTime()) ? instant : null,
        takenSourceEnumId
    }
}
function dayFrom(value) {
    const day = text(value)
    const found = /^(\d{4})-(\d\d)-(\d\d)$/.exec(day)
    if (!found || !isReal(day) || Number(found[1]) < 1800 || day > lastDay())
        denied("DAY_UNKNOWN", L("Give a day that there was"))
    return day
}
const isReal = day => {
    const date = new Date(day + "T00:00:00Z")
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === day
}
// it may be tomorrow where a photo was taken
const lastTime = () => Date.now() + 2 * 86400000
const lastDay = () => new Date(lastTime()).toISOString().slice(0, 10)
function timeFrom(value) {
    const found = /^(\d{1,2}):(\d\d)(?::(\d\d))?$/.exec(text(value))
    const [hours, minutes, seconds] = found ? found.slice(1).map(part => Number(part || 0)) : []
    if (!found || hours > 23 || minutes > 59 || seconds > 59) denied("TIME_UNKNOWN", L("Give a time as 18:30"))
    return [hours, minutes, seconds].map(twoDigits).join(":")
}
// A clock may have been ahead by years: a change towards the days there are is taken even where it does not reach them, and none away from them is
const FIRST_TIME = Date.UTC(1800, 0, 1)
function mustBeDays(time, minutes) {
    if (minutes < 0 ? time < FIRST_TIME : time > lastTime())
        denied("DAY_UNKNOWN", L("That would give a day that there has not been, or one long before there were photos"))
    return new Date(time).toISOString()
}
// A time of the clock some minutes on; of an item with a day alone, whole days on
function shifted({takenDay, takenLocal, takenZone}, minutes) {
    const day = calendarDateText(takenDay)
    if (!takenLocal) {
        const on = new Date(day + "T00:00:00Z").getTime() + Math.round(minutes / 1440) * 86400000
        return takenAs(mustBeDays(on, minutes).slice(0, 10), null, takenZone)
    }
    const at = new Date(String(takenLocal).slice(0, 19) + "Z").getTime() + minutes * 60000
    const local = mustBeDays(at, minutes).slice(0, 19)
    return takenAs(local.slice(0, 10), local, takenZone)
}
// For each what it is to be, or null for one that has no day to go by
function takenOf(row, parameters) {
    const local = row.takenLocal ? String(row.takenLocal) : null
    if (text(parameters.shiftMinutes)) {
        const minutes = Math.round(Number(parameters.shiftMinutes))
        if (!Number.isFinite(minutes) || Math.abs(minutes) > 200 * 366 * 1440)
            denied("SHIFT_UNKNOWN", L("Give a number of minutes"))
        return row.takenDay == null ? null : shifted(row, minutes)
    }
    if (!given(parameters, "takenDay") && !given(parameters, "takenTime")) return null
    const day = text(parameters.takenDay) ? dayFrom(parameters.takenDay) : calendarDateText(row.takenDay) || null
    if (!day) denied("DAY_UNKNOWN", L("Give a day that there was"))
    // of many that are of one day each keeps its time
    const time = text(parameters.takenTime)
        ? timeFrom(parameters.takenTime)
        : given(parameters, "takenTime")
          ? null
          : local?.slice(11, 19)
    return takenAs(day, time ? day + "T" + time : null, row.takenZone)
}
const FILE_FIELDS = ["title", "description", "takenDay"]
const MARKS = {title: ["title"], description: ["description"], takenDay: ["takenDay", "takenDate"]}
// The items, held, and of each the file that speaks for it
const lockedItems = ids => Array.from(find(ITEM).condition("mediaItemId", "in", ids).orderByKey().forUpdate(true).list())
function speakersOf(items) {
    const speakers = new Map()
    for (const {file, edition, item} of filesOf(items)) {
        const isMain = edition.editionTypeEnumId === "MetOriginal" && file.fileRoleEnumId === "MfrContent"
        if (isMain && !speakers.has(item.mediaItemId)) speakers.set(item.mediaItemId, file)
    }
    return speakers
}
// Values to an item, those of names held against its files, or given to them again
function writeTo(item, values, {holds = [], frees = []}) {
    const held = new Set(heldOf(item))
    for (const name of frees) for (const mark of MARKS[name]) held.delete(mark)
    for (const name of holds) held.add(name)
    catalog.write(item, {...values, heldFields: Array.from(held).join(",") || null})
}
// The file says the rest as soon as it is read again
function readAgain(mediaFileIds) {
    const ids = unique(mediaFileIds).sort()
    for (const file of rowsIn(FILE, "mediaFileId", ids))
        if (file.statusId === "MfilPresent") file.setAll(catalog.withWork("MwsDetails")).update()
    readSoon(ids)
}

function update(parameters) {
    const {backList} = parameters
    if (backList && Array.from(backList).length) return takeBack(Array.from(backList))
    const ids = itemsFor(parameters.mediaItemIdList, {withTracks: false}).map(row => row.mediaItemId)
    const ofFile = unique(Array.from(parameters.fileFieldList || [], text))
    if (ofFile.some(name => !FILE_FIELDS.includes(name))) denied("FIELD_UNKNOWN", L("That is not available"))
    if (given(parameters, "title") && ids.length > 1) denied("ONE_TITLE", L("Give one photo a title at a time"))
    return asSystem(() => {
        const items = lockedItems(ids)
        const undoList = []
        const again = []
        let changedCount = 0
        const speakers = ofFile.length ? speakersOf(items) : new Map()
        for (const item of items) {
            const was = statesOf(item)
            const values = {}
            const holds = []
            if (given(parameters, "title")) {
                const title = names.clip(parameters.title)
                if (!title) denied("TITLE_REQUIRED", L("Give it a title"))
                Object.assign(values, {title, sortTitle: names.sortable(title)})
                holds.push("title")
            }
            if (given(parameters, "description")) {
                values.description = text(parameters.description).slice(0, 4000) || null
                holds.push("description")
            }
            const taken = DATED.includes(item.itemTypeEnumId) ? takenOf(item, parameters) : null
            if (taken) {
                Object.assign(values, taken)
                holds.push("takenDay")
            }
            const file = speakers.get(item.mediaItemId)
            const frees = file ? ofFile.filter(name => name !== "takenDay" || DATED.includes(item.itemTypeEnumId)) : []
            for (const name of frees) Object.assign(values, wordOf(name, file, item))
            if (frees.length) again.push(file.mediaFileId)
            if (!Object.keys(values).length) continue
            writeTo(item, values, {holds: holds.filter(name => !frees.includes(name)), frees})
            changedCount++
            const now = statesOf(item)
            const others = FILE_FIELDS.filter(name => !isSameState(was[name], now[name]))
            const partOf = states => Object.fromEntries(others.map(name => [name, states[name]]))
            if (others.length) undoList.push({mediaItemId: item.mediaItemId, was: partOf(was), now: partOf(now)})
        }
        readAgain(again)
        return {changedCount, leftCount: 0, undoList}
    })
}

// ----- what is taken back -----
// What is said of an item, by field: {value, isOfFile}, of a day with the clock's time and the zone. isOfFile when nobody said it: then it may be another as
// soon as the file is read again, and is the same word still
function statesOf(item) {
    const held = heldOf(item)
    const isOfFile = name => !MARKS[name].some(mark => held.has(mark))
    return {
        title: {value: item.title ?? null, isOfFile: isOfFile("title")},
        description: {value: item.description ?? null, isOfFile: isOfFile("description")},
        takenDay: {
            value: item.takenDay == null ? null : calendarDateText(item.takenDay),
            local: item.takenLocal ?? null,
            zone: item.takenZone ?? null,
            isOfFile: isOfFile("takenDay")
        }
    }
}
const PARTS = ["value", "local", "zone"]
const isSameState = (one, other) =>
    yes(one.isOfFile) === yes(other.isOfFile) && (yes(one.isOfFile) || PARTS.every(part => text(one[part]) === text(other[part])))
// An undoList: each field as it was, where it is still as that change left it. What somebody corrected since stays, as does an item that is not there any more or
// not the user's to change, and is counted (leftCount)
function takeBack(backList) {
    const rowOf = new Map(backList.map(row => [text(row.mediaItemId), row]))
    const ids = itemsFor(Array.from(rowOf.keys()), {withTracks: false, isPart: true}).map(row => row.mediaItemId)
    return asSystem(() => {
        const items = ids.length ? lockedItems(ids) : []
        const speakers = speakersOf(items)
        const again = []
        let changedCount = 0
        let wholeCount = 0
        for (const item of items) {
            const {was, now} = rowOf.get(item.mediaItemId)
            const states = statesOf(item)
            const asked = FILE_FIELDS.filter(name => was?.[name] && now?.[name])
            const due = asked.filter(name => isSameState(states[name], now[name]))
            if (due.length === asked.length) wholeCount++
            if (!due.length) continue
            const file = speakers.get(item.mediaItemId)
            const frees = due.filter(name => file && yes(was[name].isOfFile))
            const holds = due.filter(name => !frees.includes(name))
            const values = Object.assign({}, ...due.map(name => valuesOf(name, was[name])))
            if (frees.includes("takenDay")) values.takenSourceEnumId = "MtsFile"
            writeTo(item, values, {holds, frees})
            if (frees.length) again.push(file.mediaFileId)
            changedCount++
        }
        readAgain(again)
        return {changedCount, leftCount: rowOf.size - wholeCount, undoList: []}
    })
}
function valuesOf(name, {value, local, zone}) {
    if (name === "title") {
        const title = names.clip(value)
        return title ? {title, sortTitle: names.sortable(title)} : {}
    }
    if (name === "description") return {description: text(value).slice(0, 4000) || null}
    // any day there is: a camera's clock may have been ahead, and its day is to be what it was
    const day = text(value)
    if (day && (!/^\d{4}-\d\d-\d\d$/.test(day) || day.startsWith("0000") || !isReal(day)))
        denied("DAY_UNKNOWN", L("Give a day that there was"))
    const isLocal = day && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?$/.test(text(local)) && text(local).startsWith(day)
    const isZone = isLocal && /^[+-]\d\d:\d\d$/.test(text(zone))
    return takenAs(day || null, isLocal ? text(local) : null, isZone ? text(zone) : null)
}
// What a file says by its name alone, until it is read again
function wordOf(name, file, item) {
    if (name === "title") {
        const title = names.stemOf(names.nameOf(file.path))
        return {title, sortTitle: names.sortable(title)}
    }
    if (name === "description") return {description: null}
    return {takenDate: null, takenZone: null, takenLocal: null, ...times.dayOf(file, {item, zone: zoneFor(file)})}
}
const zoneFor = ({mediaSourceId}) => times.zoneAt(catalog.placeOf(one(M + "MediaSource", {mediaSourceId})))
// A few are read before the answer, and the rest when the next minute begins
const READ_NOW = 10
function readSoon(mediaFileIdList) {
    if (mediaFileIdList.length && mediaFileIdList.length <= READ_NOW)
        ec.service.special().name("mantle.media.MediaWorkServices.read#MediaDetails").parameters({mediaFileIdList}).runOnCommit()
}

;({get, list, mark, update})
