// What a person does with the items of a library and their files (mr-home plan/design-media.md §4, "Taking away" and Problems; MediaItemServices.xml): out of the
// library, to the trash and back, for good, to another library or folder, two made one and one made two, and what a scan could not settle. Who manages the
// library does all of it, and who adds to it takes away, moves and joins what they added themselves. Each service asks that itself, whatever the
// authorization, and an item that somebody may not see is not there for them. What Files does is done as the system then, as the drives of libraries have no
// member. CC0 plus patent grant.
const {text, toMillis, unique, rowsIn, uncheckedCall, yes} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {find, one, rows, denied} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const media = ec.resource.script("component://mr-mantle/service/mantle/media/MediaAccess.js")
const catalog = ec.resource.script("component://mr-mantle/service/mantle/media/MediaCatalog.js")
const {revisionOf} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaBytes.js")
const names = ec.resource.script("component://mr-mantle/service/mantle/media/MediaNames.js")
const grouping = ec.resource.script("component://mr-mantle/service/mantle/media/MediaGrouping.js")
const changes = ec.resource.script("component://mr-mantle/service/mantle/media/MediaChanges.js")
const {libraryFor} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaLibraries.js")
const {M, LIBRARY, SOURCE, ITEM, EDITION, FILE, now, asSystem, join, readIn, slices} = catalog
const {VIEW, CONTRIBUTE, MANAGE} = media
const FILES = "org.moqui.resource.FileServices."
const TRASH = "moqui.resource.ResourceTrash"
const MOST_ITEMS = 1000
const CHANGED = "That changed since the page was shown, so nothing was done. Look at it again"
const L = words => ec.l10n.localize(words)
const says = (words, values) => ec.resource.expand(words, "", values)
const missing = () => denied("RECORD_UNAVAILABLE", L("That is not available"))

// ----- who may -----
// Whether who has a level in its library may change, move and take away an item: who manages it, and who added it and may add to it still
const mayTakeOf = (row, level) => level >= MANAGE || (level >= CONTRIBUTE && row.addedByUserId === ec.user.userId)
// The items of a list, each of which the user manages, or added and may still add to its library. An album brings its tracks along. isPart: those alone of which
// that is so, instead of an error for the others, as for what is taken back
function itemsFor(mediaItemIdList, {withTracks = true, isPart = false} = {}) {
    const ids = unique(Array.from(mediaItemIdList || [], text).filter(Boolean))
    if (!ids.length) denied("ITEM_REQUIRED", L("Choose something first"))
    if (ids.length > MOST_ITEMS) denied("TOO_MANY", says("Choose ${count} at the most", {count: MOST_ITEMS}))
    const ask = media.reader()
    if (!ask) missing()
    const items = readIn(ITEM, "mediaItemId", ids)
    const all = withTracks ? items.concat(readIn(ITEM, "parentItemId", ids).filter(row => !ids.includes(row.mediaItemId))) : items
    const grants = ask.items(all)
    const libraries = new Map(
        readIn(
            LIBRARY,
            "mediaLibraryId",
            all.map(row => row.mediaLibraryId)
        ).map(row => [row.mediaLibraryId, ask.library(row)])
    )
    const isSeen = row => grants.get(row.mediaItemId).level >= VIEW
    const mayTake = row => mayTakeOf(row, (libraries.get(row.mediaLibraryId) || media.NOTHING).level)
    if (isPart) return all.filter(row => isSeen(row) && mayTake(row))
    if (items.length < ids.length || !items.every(isSeen)) missing()
    if (!all.every(mayTake)) denied("PERMISSION_DENIED", L("Who manages the library does that, or who added it"))
    return all
}
// The files of items, with their edition and item: [{file, edition, item}]
function filesOf(items) {
    const byId = new Map(items.map(item => [item.mediaItemId, item]))
    const editions = new Map(readIn(EDITION, "mediaItemId", Array.from(byId.keys())).map(row => [row.mediaEditionId, row]))
    return readIn(FILE, "mediaEditionId", Array.from(editions.keys())).map(file => {
        const edition = editions.get(file.mediaEditionId)
        return {file, edition, item: byId.get(edition.mediaItemId)}
    })
}
// A file that the user manages, or added with its item
function fileFor(mediaFileId) {
    const file = text(mediaFileId) ? one(FILE, {mediaFileId: text(mediaFileId)}) : null
    if (!file) missing()
    const [edition] = file.mediaEditionId ? rowsIn(EDITION, "mediaEditionId", [file.mediaEditionId]) : []
    if (edition) return {file, edition, item: itemsFor([edition.mediaItemId], {withTracks: false})[0]}
    libraryFor(one(SOURCE, {mediaSourceId: file.mediaSourceId}).mediaLibraryId)
    return {file, edition: null, item: null}
}

// ----- what a page showed -----
// Files read for this change alone, whom nobody else changes until it is done
function held(mediaFileIds) {
    const ids = unique(mediaFileIds).sort()
    return slices(ids, 500).flatMap(some =>
        Array.from(find(FILE).condition("mediaFileId", "in", some).orderByKey().forUpdate(true).list())
    )
}
// Of what a page showed, {mediaFileId, statusId} of each with its contentTag, or its revision as an address has it (MediaBytes.js), the files that are now as they were then: {files, changedCount}. A file may have another one in its
// place since, and one that was not found may be there again
function asShown(shownList) {
    const shown = new Map(Array.from(shownList || [], row => [text(row.mediaFileId), row]).filter(([id]) => id))
    const places = placesOf()
    const isAs = file => {
        const {contentTag, revision, statusId} = shown.get(file.mediaFileId)
        const isSame =
            revision === undefined ? (file.contentTag || "") === text(contentTag) : text(revisionOf(file)) === text(revision)
        if (!isSame || (statusId && file.statusId !== statusId)) return false
        return file.statusId !== "MfilMissing" || !isBack(file, places)
    }
    const files = held(Array.from(shown.keys())).filter(isAs)
    return {files, changedCount: shown.size - files.length}
}
const isBack = (file, places) => catalog.hasPlace(file) && catalog.fileThere(places.locationOf(file))
// A press about one thing is refused when that is another now
function mustBeAsShown(shownList) {
    if (!shownList) return []
    const {files, changedCount} = asShown(shownList)
    if (!changedCount) return files
    const places = placesOf()
    const missingIds = Array.from(shownList)
        .filter(row => row.statusId === "MfilMissing")
        .map(row => text(row.mediaFileId))
    const isThere = file => file.statusId === "MfilPresent" || isBack(file, places)
    if (readIn(FILE, "mediaFileId", missingIds).some(isThere))
        denied(
            "FILE_THERE",
            L("The file is there again, so nothing was done. Look for changes in its folder, and it is in the library as before")
        )
    return denied("FILE_CHANGED", L(CHANGED))
}

// ----- out of the library, and back -----
// remove#MediaItem: the files stay where they are, and a scan does not add them again. undoList: when each was removed, by which it is told from one that was put
// back and removed again meanwhile
function remove({mediaItemIdList, shownList}) {
    const items = itemsFor(mediaItemIdList)
    const asked = new Set(Array.from(mediaItemIdList, text))
    const going = items.filter(item => !item.removedDate && asked.has(item.mediaItemId)).map(item => item.mediaItemId)
    const undoList = asSystem(() => {
        mustBeOf(items, mustBeAsShown(shownList))
        for (const item of items) catalog.write(item, {removedDate: item.removedDate || now()})
        for (const {file} of filesOf(items))
            if (["MfilPresent", "MfilMissing"].includes(file.statusId))
                file.setAll({statusId: "MfilLeftOut", missingDate: null, keptDate: null, nextWorkDate: null}).update()
        catalog.settleAlbums(items.map(item => item.parentItemId))
        return readIn(ITEM, "mediaItemId", going).map(item => ({
            mediaItemId: item.mediaItemId,
            removedTime: toMillis(item.removedDate)
        }))
    })
    return {removedCount: items.length, undoList}
}
// What was shown is of the items that are acted on
function mustBeOf(items, shown) {
    if (!shown.length) return
    const ids = new Set(filesOf(items).map(({file}) => file.mediaFileId))
    if (!shown.every(file => ids.has(file.mediaFileId))) denied("FILE_CHANGED", L(CHANGED))
}
// Of an undoList the ids of the items that are still as that change left them, and that the user may change: by nowOf, a map of what each item is now, and isLeft of
// that and its row of the list
function leftAs(backList, nowOf, isLeft) {
    const rowOf = new Map(Array.from(backList, row => [text(row.mediaItemId), row]))
    const items = itemsFor(Array.from(rowOf.keys()), {withTracks: false, isPart: true})
    const states = nowOf(items)
    return items.map(item => item.mediaItemId).filter(id => isLeft(states.get(id), rowOf.get(id)))
}
// restore#MediaItem. trashedCount: of its files, those that are in the trash meanwhile, which restore#MediaOriginal brings back
function restore({mediaItemIdList, backList}) {
    if (!backList) return putBack(itemsFor(mediaItemIdList))
    const removedTimes = items => new Map(items.map(item => [item.mediaItemId, toMillis(item.removedDate)]))
    const ids = leftAs(backList, removedTimes, (time, row) => !!time && time === Number(row.removedTime))
    const out = ids.length ? putBack(itemsFor(ids)) : {restoredCount: 0, trashedCount: 0}
    const back = readIn(ITEM, "mediaItemId", ids).filter(item => !item.removedDate)
    return {...out, leftCount: Array.from(backList).length - back.length}
}
function putBack(items) {
    return asSystem(() => {
        const places = placesOf()
        for (const {file} of filesOf(items)) {
            if (file.statusId !== "MfilLeftOut") continue
            const step = file.workStepEnumId
            file.setAll({statusId: "MfilPresent", nextWorkDate: step && step !== "MwsDone" ? now() : null}).update()
            // what is at its path may be another file since
            if (!catalog.hasPlace(file) || catalog.isAbsent(places.locationOf(file)))
                file.setAll({statusId: "MfilMissing", missingDate: now()}).update()
        }
        const all = filesOf(items)
        const kept = all.filter(({file}) => file.statusId !== "MfilTrashed")
        const withFiles = new Set(kept.map(({item}) => item.mediaItemId))
        for (const item of items)
            if (withFiles.has(item.mediaItemId) || (item.itemTypeEnumId === "MitMusicAlbum" && !item.emptiedDate))
                item.setAll({removedDate: null}).update()
        catalog.settleItems(items.map(item => item.mediaItemId))
        catalog.settleAlbums(items.map(item => item.mediaItemId).concat(items.map(item => item.parentItemId)))
        return {restoredCount: kept.length, trashedCount: all.length - kept.length}
    })
}
function placesOf() {
    const places = new Map()
    const of = mediaSourceId => {
        if (!places.has(mediaSourceId)) places.set(mediaSourceId, catalog.placeOf(one(SOURCE, {mediaSourceId})))
        return places.get(mediaSourceId)
    }
    return {of, locationOf: file => join(of(file.mediaSourceId).root, file.path)}
}

// ----- the trash -----
// The place of a file that may be written to now, or a refusal
function writable(place) {
    const {source, location} = place
    if (source.canWrite !== "Y" || !catalog.isConnected(source))
        denied("SOURCE_READ_ONLY", L("The files of that folder are only read here"))
    const status = ec.resource.getStorageStatus(location)
    if (!status.available) denied("STORAGE_UNAVAILABLE", L("This storage is not available here"))
    if (status.readOnly) denied("SOURCE_READ_ONLY", L("The files of that folder are only read here"))
    return place
}
// trash#MediaOriginal: the files go to the trash of their drive, all of an item's, and it leaves the library. keptFile: the copy that a page named as the one that stays
function trash({mediaItemIdList, shownList, keptFile}) {
    const items = itemsFor(mediaItemIdList)
    const userId = ec.user.userId
    return asSystem(() => {
        const places = placesOf()
        const all = filesOf(items).map(({file}) => file)
        const files = all.filter(file => ["MfilPresent", "MfilLeftOut"].includes(file.statusId))
        // the press of a page that was shown before
        if (shownList && !files.length && all.some(file => file.statusId === "MfilTrashed"))
            denied("IN_TRASH", L("It is in the trash already"))
        if (keptFile) mustStay(keptFile, files, items, places)
        mustBeOf(items, mustBeAsShown(shownList))
        for (const file of files) {
            writable(places.of(file.mediaSourceId))
            // the catalog's file, and not another one that has its place since
            const there = catalog.fileAt(places.locationOf(file))
            if (there && there.tag !== file.contentTag)
                denied("FILE_CHANGED", L("A file was changed since the library looked at it. Look for changes first"))
        }
        const trashed = []
        for (const [driveId, some] of groupBy(files, file => file.driveId)) {
            const there = some.filter(file => catalog.fileThere(places.locationOf(file)))
            if (there.length) trashed.push(...trashPaths(driveId, there, userId))
        }
        return {trashedCount: trashed.length, undoList: undoOf(items, trashed)}
    })
}
// What a change put in the trash, {mediaFileId, trashId}, by item: {mediaItemId, trashIdList}. What was there before is not of it
function undoOf(items, trashed) {
    const trashIds = new Map(trashed.map(row => [row.mediaFileId, row.trashId]))
    const ofItem = groupBy(
        filesOf(items).filter(({file}) => trashIds.has(file.mediaFileId)),
        ({item}) => item.mediaItemId
    )
    return Array.from(ofItem, ([mediaItemId, some]) => ({
        mediaItemId,
        trashIdList: some.map(({file}) => trashIds.get(file.mediaFileId))
    }))
}
// The copy that stays: a file of the same library that is there now with the content that was shown, which is that of every file that goes. All are held, so that of two
// presses that each keep the other's file the second is refused
function mustStay(keptFile, files, items, places) {
    const id = text(keptFile.mediaFileId)
    const all = held(files.map(file => file.mediaFileId).concat(id))
    const kept = all.find(file => file.mediaFileId === id)
    const place = kept ? places.of(kept.mediaSourceId) : null
    const isHere =
        !!place &&
        items.every(item => item.mediaLibraryId === place.source.mediaLibraryId) &&
        !files.some(file => file.mediaFileId === id) &&
        kept.statusId === "MfilPresent" &&
        kept.contentTag === text(keptFile.contentTag) &&
        catalog.isConnected(place.source) &&
        catalog.isThereAsKnown(place, kept)
    if (!isHere) denied("COPY_GONE", L("The copy that was to stay is not there as it was, so nothing went to the trash"))
    const going = all.filter(file => file !== kept && file.fileRoleEnumId === "MfrContent")
    if (!kept.contentHash || !going.length || going.some(file => file.contentHash !== kept.contentHash))
        denied("OTHER_CONTENT", L("It has more than the copy that stays, so nothing went to the trash"))
}
function groupBy(list, keyOf) {
    const groups = new Map()
    for (const row of list) groups.set(keyOf(row), (groups.get(keyOf(row)) || []).concat([row]))
    return groups
}
function trashPaths(driveId, files, userId) {
    const {trashList} = uncheckedCall(FILES + "trash#Resource", {driveId, pathList: files.map(file => file.path)})
    const outcomes = new Map(Array.from(trashList, row => [row.path, row]))
    const failed = files.filter(file => outcomes.get(file.path)?.outcome === "failed" || !outcomes.get(file.path)?.trashId)
    if (failed.length) denied("NOT_TRASHED", says("${count} files could not be put in the trash", {count: failed.length}))
    return files.map(({mediaFileId, path}, index) => {
        const {trashId} = outcomes.get(path)
        // done as the system, for a person
        one(TRASH, {trashId})?.setAll({trashedByUserId: userId}).update()
        changes.trashed([files[index]], trashId, ["MfilPresent", "MfilLeftOut"])
        return {mediaFileId, trashId}
    })
}
// The files of items in the trash, each with its own item of the trash. trashIdList: those that a page showed, which they have to be still, as a file that was put back may
// have been changed and be in the trash anew. isPart: of what is in the trash those alone
function inTrash(items, trashIdList, isPart = false) {
    const shown = trashIdList ? new Set(Array.from(trashIdList, text)) : null
    const files = held(filesOf(items).map(({file}) => file.mediaFileId)).filter(
        file => file.statusId === "MfilTrashed" && file.trashId && (!isPart || shown.has(file.trashId))
    )
    if (shown && (shown.size !== files.length || files.some(file => !shown.has(file.trashId))))
        denied("TRASH_CHANGED", L(CHANGED))
    const rowsOf = new Map(
        readIn(
            TRASH,
            "trashId",
            files.map(file => file.trashId)
        ).map(row => [row.trashId, row])
    )
    if (!files.length || files.some(file => !rowsOf.has(file.trashId))) denied("NOT_IN_TRASH", L("That is not in the trash"))
    if (files.some(file => rowsOf.get(file.trashId).path !== file.path))
        denied("TRASHED_WITH_FOLDER", L("It is in the trash with its whole folder. Put that back or delete it in Files"))
    return files
}
// restore#MediaOriginal: back to where they were, and into the library as soon as that is committed (MediaChanges.js)
function restoreOriginal({mediaItemIdList, trashIdList, backList}) {
    if (!backList) return outOfTrash(itemsFor(mediaItemIdList), trashIdList)
    const listOf = row => Array.from(row.trashIdList || [], text)
    const inTrashNow = items => {
        const ofItem = groupBy(filesOf(items), ({item}) => item.mediaItemId)
        const idsOf = some => some.filter(({file}) => file.statusId === "MfilTrashed").map(({file}) => file.trashId)
        return new Map(Array.from(ofItem, ([id, some]) => [id, new Set(idsOf(some))]))
    }
    const isLeft = (trashIds, row) => !!trashIds && listOf(row).length > 0 && listOf(row).every(id => trashIds.has(id))
    const ids = leftAs(backList, inTrashNow, isLeft)
    const trashIds = Array.from(backList)
        .filter(row => ids.includes(text(row.mediaItemId)))
        .flatMap(listOf)
    const out = ids.length ? outOfTrash(itemsFor(ids, {withTracks: false}), trashIds, true) : {restoredCount: 0}
    return {...out, leftCount: Array.from(backList).length - ids.length}
}
function outOfTrash(items, trashIdList, isPart) {
    return asSystem(() => {
        const files = inTrash(items, trashIdList, isPart)
        const places = placesOf()
        for (const file of files) writable(places.of(file.mediaSourceId))
        for (const {trashId} of files) uncheckedCall(FILES + "restore#Resource", {trashId})
        return {restoredCount: files.length}
    })
}
// delete#MediaOriginal, for who manages the library: for good, with the item, its small pictures and what everybody did with it. hasHistory: whether the
// storage keeps the content in earlier versions
function deleteOriginal({mediaItemIdList, trashIdList}) {
    const items = itemsFor(mediaItemIdList)
    for (const mediaLibraryId of unique(items.map(item => item.mediaLibraryId))) libraryFor(mediaLibraryId, MANAGE)
    return asSystem(() => {
        const files = inTrash(items, trashIdList)
        const places = placesOf()
        for (const file of files) writable(places.of(file.mediaSourceId))
        // the rows and the pictures go with remove#DriveMetadata, which the drive calls for every item of its trash (MediaChanges.js)
        for (const {trashId} of files) uncheckedCall(FILES + "delete#TrashForever", {trashId})
        return {deletedCount: files.length, hasHistory: files.some(file => places.of(file.mediaSourceId).isGit)}
    })
}

// ----- editions -----
const JOINED = ["MitBook", "MitVideo", "MitPhoto"]
const bookJoins = () => ec.resource.script("component://mr-mantle/service/mantle/media/MediaBookJoins.js")
// What a book says of itself that this one does not, and nobody held empty
function lacking(item, other) {
    const held = catalog.heldOf(item)
    const names = ["description", "releaseYear", "coverFileId"].filter(name => item[name] == null && other[name] != null && !held.has(name))
    const values = Object.fromEntries(names.map(name => [name, other[name]]))
    return names.includes("coverFileId") ? {...values, placeholder: other.placeholder ?? null} : values
}
// The files of these editions are read again for what they say
function readAgain(editions) {
    const files = readIn(
        FILE,
        "mediaEditionId",
        editions.map(edition => edition.mediaEditionId),
        {fileRoleEnumId: "MfrContent", statusId: "MfilPresent"}
    )
    for (const file of files) file.setAll(catalog.withWork("MwsDetails")).update()
}
// Which of the two stays: a book that was music until today, as what takes that back gives the album its songs, its shares and its marks by it; but not where others are shown the other one alone
function staying(kept, from) {
    const {isTurned} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaAudiobookTurns.js")
    const isOther = catalog.asSystem(() => {
        if (kept.itemTypeEnumId !== "MitBook" || isTurned(kept) || !isTurned(from)) return false
        const shown = catalog.shownBeside([kept.mediaItemId, from.mediaItemId])
        return !shown.has(kept.mediaItemId) || shown.has(from.mediaItemId)
    })
    return isOther ? [from, kept] : [kept, from]
}
// join#MediaEditions: the other item's editions, with everybody's place in them, are editions of this one. holds false: for who takes back a separate#MediaEdition, where nothing
// was held before it
function joinEditions({mediaItemId, fromMediaItemId, holds}) {
    const [kept, from] = staying(...[mediaItemId, fromMediaItemId].map(id => itemsFor([id], {withTracks: false})[0]))
    if (kept.mediaItemId === from.mediaItemId) denied("SAME_ITEM", L("Choose two"))
    if (kept.mediaLibraryId !== from.mediaLibraryId) denied("OTHER_LIBRARY", L("Only what is in one library can be joined"))
    if (kept.itemTypeEnumId !== from.itemTypeEnumId || !JOINED.includes(kept.itemTypeEnumId))
        denied("OTHER_KIND", L("Only two books, two videos or two photos can be joined"))
    // a guest who has the one that stays would have the files of the other too
    const {keptAlbums} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaShares.js")
    if (keptAlbums([kept.mediaItemId], media.reader()).size)
        denied("PERMISSION_DENIED", L("A guest has one of the two, so who may share with guests says that they are one"))
    return asSystem(() => {
        const sequenceNum = rows(EDITION, {mediaItemId: kept.mediaItemId}).length + 1
        for (const edition of rows(EDITION, {mediaItemId: from.mediaItemId, editionTypeEnumId: "MetOriginal"}))
            edition
                .setAll({editionTypeEnumId: "MetAlternate", sequenceNum, editionName: edition.editionName || from.title})
                .update()
        // which film or episode it is, the first says
        if (from.itemTypeEnumId === "MitVideo") {
            const {mediaItemId, mediaLibraryId} = from
            grouping.setSeries({mediaItemId, mediaLibraryId, heldFields: null}, {seriesName: null})
        }
        const isBook = kept.itemTypeEnumId === "MitBook"
        const [first] = isBook ? rows(EDITION, {mediaItemId: from.mediaItemId}) : []
        const joinedEditionId = first?.mediaEditionId ?? null
        bookJoins().keep(kept, from)
        const endedShareCount = catalog.mergeItem(from.mediaItemId, kept.mediaItemId)
        const row = one(ITEM, {mediaItemId: kept.mediaItemId})
        if (isBook) catalog.write(row, lacking(row, from))
        const others = Array.from(catalog.heldOf(row)).filter(name => name !== "editions")
        row.setAll({heldFields: holds === false ? others.join() || null : catalog.holding(row, "editions")}).update()
        if (isBook) bookJoins().keepAfter(kept, from)
        return {endedShareCount, joinedEditionId, mediaItemId: kept.mediaItemId}
    })
}
const TYPES = {photo: "MitPhoto", raw: "MitPhoto", video: "MitVideo", audio: "MitBook", audiobook: "MitBook", book: "MitBook"}
// separate#MediaEdition: an edition is an item of its own. One that came by a join#MediaEditions of books is what its book was. isUndo: the join is taken back, with all editions that it brought
function separateEdition({mediaEditionId, isUndo}) {
    const edition = text(mediaEditionId) ? one(EDITION, {mediaEditionId: text(mediaEditionId)}) : null
    if (!edition) missing()
    const [item] = itemsFor([edition.mediaItemId], {withTracks: false})
    return asSystem(() => {
        const editions = rows(EDITION, {mediaItemId: item.mediaItemId}).sort(
            (a, b) => (Number(a.sequenceNum) || 0) - (Number(b.sequenceNum) || 0)
        )
        const {joinOf, broughtBy, giverOf, restore, settleCover, giveCollections} = bookJoins()
        const joined = item.itemTypeEnumId === "MitBook" ? joinOf(edition) : null
        if (yes(isUndo) && !joined) denied("NOT_JOINED", L(CHANGED))
        const came = joined ? editions.filter(row => joinOf(row)?.key === joined.key) : []
        const going = yes(isUndo) ? came : editions.filter(row => row.mediaEditionId === edition.mediaEditionId)
        const left = editions.filter(row => !going.includes(row))
        const files = rows(FILE, {mediaEditionId: edition.mediaEditionId, fileRoleEnumId: "MfrContent"})
        const type = files.length ? TYPES[names.typeOf(files[0].path)?.kind] : null
        if (!left.length || !type) denied("ONE_EDITION", L("There is only this one"))
        const place = catalog.placeOf(one(SOURCE, {mediaSourceId: files[0].mediaSourceId}))
        const said = type === "MitVideo" ? grouping.wordOf(files[0], files[0].path) : null
        const stem = names.stemOf(names.nameOf(files[0].path))
        const title = type === "MitBook" ? (joined?.from.title ?? item.title) : said ? titleBeside(said, item, edition) : stem
        // each is of who added it, and so is the one that stays when all that is left of it came by a join
        const giver = joined ? giverOf(joined.from) : broughtBy(edition)
        const leftBy = left.every(joinOf) ? broughtBy(left[0]) : null
        const work = {place, addedByUserId: (giver || item).addedByUserId}
        const day = type === "MitBook" ? {} : grouping.dayAt(place, files[0])
        const own = grouping.addItem(work, files[0], type, title, {
            ...day,
            ...(said ? {releaseYear: said.releaseYear} : {}),
            ...giver,
            heldFields: "editions"
        })
        if (said?.seriesName) grouping.setSeries(own, said)
        if (type === "MitBook")
            for (const link of rows(M + "MediaItemCreator", {mediaItemId: item.mediaItemId})) {
                const {mediaCreatorId, roleEnumId, sequenceNum} = link
                if (going.some(row => row.mediaEditionId === link.mediaEditionId)) link.setAll({mediaItemId: own.mediaItemId}).update()
                else if (!link.mediaEditionId && !joined)
                    catalog.make(M + "MediaItemCreator", {mediaItemId: own.mediaItemId, mediaCreatorId, roleEnumId, sequenceNum})
            }
        const isPlain = ["MetAlternate", "MetEdited", "MetMotion", "MetOriginal"].includes(edition.editionTypeEnumId)
        for (const [index, row] of going.entries())
            row.setAll({
                mediaItemId: own.mediaItemId,
                sequenceNum: index + 1,
                joinedText: joinOf(row)?.before ?? null,
                ...(isPlain ? {editionTypeEnumId: "MetOriginal"} : {})
            }).update()
        if (edition.editionTypeEnumId && isPlain && !left.some(row => row.editionTypeEnumId === "MetOriginal"))
            left[0].setAll({editionTypeEnumId: "MetOriginal", sequenceNum: 1}).update()
        const cover = item.coverFileId && one(FILE, {mediaFileId: item.coverFileId})
        const isCover = cover && going.some(row => row.mediaEditionId === cover.mediaEditionId)
        const wasHeld = catalog.heldOf(item).has("editions")
        const isWhole = !!joined && came.every(row => going.includes(row))
        const held = catalog.holding(item, "editions")
        item.setAll({heldFields: held, ...(isCover ? {coverFileId: null} : {}), ...leftBy}).update()
        if (joined) {
            restore(own, joined.from)
            if (isWhole) {
                restore(item, joined.kept, joined.after)
                giveCollections(joined, own, item.mediaItemId)
            }
            const isAlone = isWhole && !left.some(joinOf) && !catalog.heldOf(joined.kept).has("editions")
            const heldNow = Array.from(catalog.heldOf(item)).filter(name => name !== "editions" || !yes(isUndo) || !isAlone)
            item.setAll({heldFields: heldNow.join() || null}).update()
            own.setAll({heldFields: yes(isUndo) ? joined.from.heldFields : catalog.holding(joined.from, "editions")}).update()
            for (const book of [item, own]) settleCover(book)
        }
        if (!yes(isUndo)) readAgain(joined ? [...going, ...left] : going)
        catalog.settleItems([item.mediaItemId, own.mediaItemId])
        return {mediaItemId: own.mediaItemId, wasHeld}
    })
}
// A film that is called as the one that it was a version of has the version's name with it
const titleBeside = ({title}, item, {editionName}) => (title === item.title && editionName ? `${title} (${editionName})` : title)

;({
    remove,
    restore,
    trash,
    restoreOriginal,
    deleteOriginal,
    joinEditions,
    separateEdition,
    itemsFor,
    mayTakeOf,
    filesOf,
    fileFor,
    placesOf,
    writable,
    asShown,
    mustBeAsShown,
    groupBy,
    missing
})
