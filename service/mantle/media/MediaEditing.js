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
// Favorites of the user, of items that they see. changedIdList: those that were not as they are now, for who takes it back
function mark({mediaItemIdList, isFavorite}) {
    const ids = idsOf(mediaItemIdList)
    const ask = media.reader()
    if (!ask) missing()
    const grants = ask.itemsById(ids)
    if (ids.some(id => (grants.get(id) || media.NOTHING).level < VIEW)) missing()
    const userId = ec.user.userId
    const value = yes(isFavorite) ? "Y" : "N"
    const known = new Map(readIn(MARK, "mediaItemId", ids, {userId}).map(row => [row.mediaItemId, row]))
    const changed = ids.filter(id => (known.get(id)?.isFavorite === "Y" ? "Y" : "N") !== value)
    for (const mediaItemId of changed.sort())
        // two presses at once make one row
        uncheckedCall("store#" + MARK, {userId, mediaItemId, isFavorite: value})
    return {changedIdList: changed}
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
const lastDay = () => new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10)
function timeFrom(value) {
    const found = /^(\d{1,2}):(\d\d)(?::(\d\d))?$/.exec(text(value))
    const [hours, minutes, seconds] = found ? found.slice(1).map(part => Number(part || 0)) : []
    if (!found || hours > 23 || minutes > 59 || seconds > 59) denied("TIME_UNKNOWN", L("Give a time as 18:30"))
    return [hours, minutes, seconds].map(twoDigits).join(":")
}
// A time of the clock some minutes on; of an item with a day alone, whole days on
function shifted({takenDay, takenLocal, takenZone}, minutes) {
    const day = calendarDateText(takenDay)
    if (!takenLocal) {
        const on = new Date(day + "T00:00:00Z").getTime() + Math.round(minutes / 1440) * 86400000
        return takenAs(new Date(on).toISOString().slice(0, 10), null, takenZone)
    }
    const at = new Date(String(takenLocal).slice(0, 19) + "Z").getTime() + minutes * 60000
    const local = new Date(at).toISOString().slice(0, 19)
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
function update(parameters) {
    const backList = Array.from(parameters.backList || [])
    const chosen = backList.length ? backList.map(row => row.mediaItemId) : parameters.mediaItemIdList
    const ids = itemsFor(chosen, {withTracks: false}).map(row => row.mediaItemId)
    const ofFile = unique(Array.from(parameters.fileFieldList || [], text))
    if (ofFile.some(name => !FILE_FIELDS.includes(name))) denied("FIELD_UNKNOWN", L("That is not available"))
    if (given(parameters, "title") && ids.length > 1) denied("ONE_TITLE", L("Give one photo a title at a time"))
    const back = new Map(backList.map(row => [text(row.mediaItemId), row]))
    const out = asSystem(() => {
        const items = Array.from(find(ITEM).condition("mediaItemId", "in", ids).orderByKey().forUpdate(true).list())
        const undoList = []
        const again = new Set()
        const content = new Map()
        for (const {file, edition, item} of ofFile.length || backList.length ? filesOf(items) : [])
            if (
                edition.editionTypeEnumId === "MetOriginal" &&
                file.fileRoleEnumId === "MfrContent" &&
                !content.has(item.mediaItemId)
            )
                content.set(item.mediaItemId, file)
        const changedIds = new Set()
        for (const item of items) {
            const isDated = DATED.includes(item.itemTypeEnumId)
            const values = {}
            const held = new Set(heldOf(item))
            const file = content.get(item.mediaItemId)
            if (given(parameters, "title")) {
                const title = names.clip(parameters.title)
                if (!title) denied("TITLE_REQUIRED", L("Give it a title"))
                Object.assign(values, {title, sortTitle: names.sortable(title)})
                held.add("title")
            }
            if (given(parameters, "description")) {
                values.description = text(parameters.description).slice(0, 4000) || null
                held.add("description")
            }
            const before = back.get(item.mediaItemId)
            const taken = !isDated ? null : before ? takenBack(before, item) : takenOf(item, parameters)
            if (taken) {
                undoList.push(undoOf(item))
                Object.assign(values, taken)
                held.add("takenDay")
            }
            const free = before?.isOfFile === true || before?.isOfFile === "true" ? ofFile.concat("takenDay") : ofFile
            for (const name of file ? free : []) {
                held.delete(name)
                if (name === "takenDay") held.delete("takenDate")
                Object.assign(values, wordOf(name, file, taken))
                again.add(file.mediaFileId)
            }
            const heldFields = Array.from(held).join(",") || null
            const isOther = Object.keys(values).length > 0
            if (isOther) {
                catalog.write(item, {...values, heldFields})
                changedIds.add(item.mediaItemId)
            }
        }
        // the file says the rest as soon as it is read again
        for (const file of rowsOf(again))
            if (file.statusId === "MfilPresent") file.setAll(catalog.withWork("MwsDetails")).update()
        readSoon(Array.from(again))
        return {changedCount: changedIds.size, undoList}
    })
    return out
}
const rowsOf = ids => rowsIn(FILE, "mediaFileId", Array.from(ids).sort())
// What a day was before, for update#MediaItem's backList: isOfFile when nobody had said it
const undoOf = item => ({
    mediaItemId: item.mediaItemId,
    takenDay: item.takenDay == null ? null : calendarDateText(item.takenDay),
    takenLocal: item.takenLocal ?? null,
    isOfFile: !["takenDay", "takenDate"].some(name => heldOf(item).has(name))
})
function takenBack({takenDay, takenLocal}, item) {
    const day = text(takenDay) ? dayFrom(takenDay) : null
    const local = text(takenLocal)
    const isLocal = day && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?$/.test(local) && local.startsWith(day)
    return takenAs(day, isLocal ? local : null, day ? item.takenZone : null)
}
// What a file says by its name alone, until it is read again
function wordOf(name, file, taken) {
    if (name === "title") {
        const title = names.stemOf(names.nameOf(file.path))
        return {title, sortTitle: names.sortable(title)}
    }
    if (name === "description") return {description: null}
    return taken
        ? {...taken, takenSourceEnumId: "MtsFile"}
        : {takenDate: null, takenZone: null, takenLocal: null, ...times.dayOf(file)}
}
// A few are read before the answer, and the rest when the next minute begins
const READ_NOW = 10
function readSoon(mediaFileIdList) {
    if (mediaFileIdList.length && mediaFileIdList.length <= READ_NOW)
        ec.service.special().name("mantle.media.MediaWorkServices.read#MediaDetails").parameters({mediaFileIdList}).runOnCommit()
}

;({get, list, mark, update})
