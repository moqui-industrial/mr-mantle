// Items of Media that move to another library or folder (mr-home plan/design-media.md §9; MediaItemServices.xml move#MediaItems): each on its own is copied and
// compared, and has the copies before the old files go. The ids stay, and with them its collections, shares, links and everybody's places. Who may, is asked
// by MediaItems.js. CC0 plus patent grant.
const {yes, text, rowsIn, toMillis, uncheckedCall} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {find, one, rows, denied} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const catalog = ec.resource.script("component://mr-mantle/service/mantle/media/MediaCatalog.js")
const names = ec.resource.script("component://mr-mantle/service/mantle/media/MediaNames.js")
const {CONTRIBUTE} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaAccess.js")
const {libraryFor} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaLibraries.js")
const {itemsFor, filesOf, placesOf, writable, groupBy, missing} = ec.resource.script(
    "component://mr-mantle/service/mantle/media/MediaItems.js"
)
const {noRoomText} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaDrives.js")
const {M, SOURCE, ITEM, EDITION, FILE, asSystem, apart, join, covers, readIn} = catalog
const FILES = "org.moqui.resource.FileServices."
const TRASH = "moqui.resource.ResourceTrash"
const L = words => ec.l10n.localize(words)

// The folder that the user may put items into
function targetFor(mediaSourceId) {
    const target = text(mediaSourceId) ? one(SOURCE, {mediaSourceId: text(mediaSourceId)}) : null
    if (!target) missing()
    const library = libraryFor(target.mediaLibraryId, CONTRIBUTE)
    if (library.closedDate || target.statusId === "MsoDisconnected")
        denied("SOURCE_DISCONNECTED", L("Connect the folder again first"))
    // As get#DriveAccess has it, which is not asked here: nothing new comes from an account from outside into the drive of one
    const isOutside = userId => ec.user.isOutsideAccount(userId)
    if (isOutside(ec.user.userId) && isOutside(one("moqui.resource.ResourceDrive", {driveId: target.driveId})?.ownerUserId))
        denied("SOURCE_READ_ONLY", L("The files of that folder are only read here"))
    return asSystem(() => writable(catalog.placeOf(target)))
}
// What move#MediaItems refuses at once; what it says of each item is in its answer
const checkMove = ({mediaItemIdList, mediaSourceId}) => ({place: targetFor(mediaSourceId), items: itemsFor(mediaItemIdList)})
// move#MediaItems: each item on its own, so that one that fails stops no other. Its files are copied and compared, then the item has the copies, and then the
// old ones go to the trash, or with keepOriginals stay where they are and out of their library. As many take long, who may is asked again before each: once the
// user may not, what is moved stays so and the rest is where it was
function move(parameters) {
    const {place, items} = checkMove(parameters)
    const keepOriginals = yes(parameters.keepOriginals)
    const userId = ec.user.userId
    const moved = new Set()
    const failures = []
    const isAlbum = item => item.itemTypeEnumId === "MitMusicAlbum"
    const albumIds = new Set(items.filter(isAlbum).map(item => item.mediaItemId))
    const attempt = item => {
        try {
            targetFor(parameters.mediaSourceId)
            itemsFor([item.mediaItemId], {withTracks: false})
            if (asSystem(() => moveItem(item, place, {keepOriginals, userId, albumIds}))) moved.add(item.mediaItemId)
        } catch (error) {
            const {reason, message, told} = error
            if (!reason) ec.logger.error(`Media item ${item.mediaItemId} was not moved: ${catalog.told(error)}`)
            failures.push({
                mediaItemId: item.mediaItemId,
                reasonCode: reason || "FAILED",
                // in the user's language, which the system has not
                message: told ? told() : L(reason ? message.replace(/^[A-Z_]+: /, "") : "It could not be moved")
            })
        }
    }
    for (const item of items) if (!isAlbum(item)) attempt(item)
    // an album goes once all of its songs have; else those that went find or make one where they are
    for (const album of items.filter(isAlbum)) {
        const songs = asSystem(() => rows(ITEM, {parentItemId: album.mediaItemId}))
        const isLeft = song => song.mediaLibraryId !== place.source.mediaLibraryId
        if (!songs.some(isLeft)) attempt(album)
        else asSystem(() => apart(() => songs.filter(song => !isLeft(song) && moved.has(song.mediaItemId)).forEach(withoutAlbum)))
    }
    return {movedCount: moved.size, failureList: failures}
}
// A song in a library where its album is not: its details find one again
function withoutAlbum({mediaItemId}) {
    one(ITEM, {mediaItemId}).setAll({parentItemId: null}).update()
    for (const {file} of filesOf([{mediaItemId}]))
        if (file.fileRoleEnumId === "MfrContent") file.setAll(catalog.withWork("MwsDetails")).update()
}
function moveItem(item, place, {keepOriginals, userId, albumIds}) {
    const places = placesOf()
    const target = place.source
    const all = filesOf([item])
        .map(({file}) => file)
        .filter(file => file.mediaSourceId !== target.mediaSourceId)
    // a cover or a subtitle that is gone is left behind
    const files = all.filter(file => file.statusId === "MfilPresent" || file.fileRoleEnumId === "MfrContent")
    if (!files.length && (item.itemTypeEnumId !== "MitMusicAlbum" || item.mediaSourceId === target.mediaSourceId)) return false
    if (files.some(file => file.statusId !== "MfilPresent")) denied("FILE_MISSING", L("A file of it is not there now"))
    for (const file of files) {
        const from = places.of(file.mediaSourceId)
        if (!catalog.isConnected(from.source)) denied("FILE_MISSING", L("A file of it is not there now"))
        if (!keepOriginals) writable(from)
        if (catalog.fileAt(places.locationOf(file))?.tag !== file.contentTag)
            denied("FILE_CHANGED", L("A file was changed since the library looked at it. Look for changes first"))
    }
    const bytes = files.reduce((sum, file) => sum + (Number(file.fileSize) || 0), 0)
    const used = {}
    const noRoom = () => noRoomText(target, bytes, files.length, used)
    if (noRoom()) throw Object.assign(new Error("QUOTA_EXCEEDED"), {reason: "QUOTA_EXCEEDED", moquiRefusal: true, told: noRoom})

    const paths = freePaths(files, places, place)
    // what follows is committed step by step, so the copies are too, whatever becomes of a transaction of the caller
    const kept = work =>
        ec.transaction.isTransactionInPlace() ? ec.transaction.runRequireNew(3600, "The copies were not kept", work) : work()
    const startedAt = Date.now()
    const copies = files.length ? kept(() => copyFiles(files, paths, places, place)) : []
    let leftIds = null
    const drop = () => {
        const undo = ec.resource.makeChangeSet(place.root)
        for (const {path} of copies) undo.delete(path)
        if (!copies.length) return
        const {failures} = undo.commit("Undo a move")
        if (failures.length)
            ec.logger.warn(`Copies of media item ${item.mediaItemId}, which was not moved, are left: ${failures.length}`)
    }
    try {
        leftIds = apart(() => {
            for (const file of all) if (!files.includes(file)) file.delete()
            return relink(item, copies, place, {albumIds, startedAt})
        })
    } catch (error) {
        kept(drop)
        throw error
    }
    if (copies.length)
        follow(
            target.driveId,
            copies.map(copy => copy.path)
        )
    if (!keepOriginals)
        for (const [driveId, some] of groupBy(files, file => file.driveId))
            try {
                apart(() => {
                    const {trashList} = uncheckedCall(FILES + "trash#Resource", {driveId, pathList: some.map(file => file.path)})
                    for (const {trashId, outcome} of Array.from(trashList))
                        if (outcome === "failed" || !trashId) throw new Error("not trashed")
                        else one(TRASH, {trashId})?.setAll({trashedByUserId: userId}).update()
                    // they are the item's no more
                    for (const {mediaFileId} of some) one(FILE, {mediaFileId: leftIds.get(mediaFileId)})?.delete()
                })
            } catch (error) {
                ec.logger.warn(
                    `Media item ${item.mediaItemId} was moved, and its files before that are left where they were: ${catalog.told(error)}`
                )
            }
    return true
}
// Files's own search has the copies, as of any file that is written
function follow(driveId, pathList) {
    try {
        uncheckedCall(FILES + "index#DriveFiles", {driveId, pathList})
    } catch (error) {
        ec.logger.warn(`Files of drive ${driveId} were not indexed: ${catalog.told(error)}`)
    }
}
// Where the files of an item go: as they lie in their source's folder, with a number behind the names when one of them is taken
function freePaths(files, places, place) {
    const within = file => {
        const {top} = places.of(file.mediaSourceId)
        return top && covers(top, file.path) ? file.path.slice(top.length + 1) : file.path
    }
    const numbered = (path, count) => {
        if (count < 2) return path
        const [folder, name] = [names.folderOf(path), names.nameOf(path)]
        const dot = name.indexOf(".", 1)
        return join(folder, dot < 0 ? `${name} ${count}` : `${name.slice(0, dot)} ${count}${name.slice(dot)}`)
    }
    for (let count = 1; count < 1000; count++) {
        const paths = files.map(file => join(place.top, numbered(within(file), count)))
        if (new Set(paths).size === paths.length && paths.every(path => catalog.isAbsent(join(place.root, path)))) return paths
    }
    return denied("NAME_TAKEN", L("Too many files there have its name"))
}
function copyFiles(files, paths, places, place) {
    const changeSet = ec.resource.makeChangeSet(place.root)
    const streams = []
    const sourceOf = file => {
        const location = places.locationOf(file)
        return places.of(file.mediaSourceId).isGit && file.versionName ? location + "#" + file.versionName : location
    }
    const written = []
    try {
        for (const [index, file] of files.entries()) {
            const stream = ec.resource.getLocationReference(sourceOf(file)).openStream()
            if (!stream) denied("FILE_MISSING", L("A file of it is not there now"))
            streams.push(stream)
            changeSet.write(paths[index], stream, {isNew: true})
        }
        const {failures} = changeSet.commit("Add files to a library")
        const isFailed = path => Array.from(failures).some(failure => failure.path === path)
        written.push(...paths.filter(path => !isFailed(path)))
        if (failures.length) denied("NOT_COPIED", L("It could not be copied"))
        return files.map((file, index) => {
            const location = join(place.root, paths[index])
            const hash = ec.resource.digest(sourceOf(file))
            if (hash !== ec.resource.digest(location))
                denied("NOT_COPIED", L("The copy is not like the file, so it was not moved"))
            return {file, hash, path: paths[index], ...catalog.fileAt(location)}
        })
    } catch (error) {
        const undo = ec.resource.makeChangeSet(place.root)
        for (const path of written) undo.delete(path)
        if (written.length) undo.commit("Undo a move")
        throw error
    } finally {
        for (const stream of streams) stream.close()
    }
}
// Whether a row is of the copy alone: part of nothing yet, or of its content and of no item that was there before it
function isOfCopy(row, tag, startedAt) {
    if (row.statusId === "MfilPresent" && !row.mediaEditionId && !row.fileRoleEnumId) return true
    if (row.statusId !== "MfilPresent" || row.contentTag !== tag) return false
    const [edition] = row.mediaEditionId ? rowsIn(EDITION, "mediaEditionId", [row.mediaEditionId]) : []
    const [item] = edition ? rowsIn(ITEM, "mediaItemId", [edition.mediaItemId]) : []
    return !item || toMillis(item.addedDate) >= startedAt
}
// The item has the copies: the same rows of its files, at their new place. Answers the rows that say of the originals that they are out of their library, by the
// file that was moved
function relink(item, copies, place, {albumIds, startedAt}) {
    const target = place.source
    const leftIds = new Map()
    const isOtherLibrary = item.mediaLibraryId !== target.mediaLibraryId
    for (const {file, hash, path, size, date, versionName, tag} of copies) {
        const row = find(FILE, {mediaFileId: file.mediaFileId}).forUpdate(true).one()
        if (row?.contentTag !== file.contentTag || row.path !== file.path || row.statusId !== "MfilPresent")
            denied("FILE_CHANGED", L("A file was changed since the library looked at it. Look for changes first"))
        const {
            mediaSourceId,
            driveId,
            contentTag,
            fileSize,
            modifiedDate,
            contentType,
            folderHash,
            nameHash,
            quickTag,
            pathHash
        } = file
        const values = catalog.placed(path)
        for (const other of rowsIn(FILE, "pathHash", [values.pathHash], {driveId: target.driveId}))
            // a scan may have seen the copy already, and have made an item of it. Any other file that the catalog has there was renamed since, with its item
            isOfCopy(other, tag, startedAt) ? catalog.dropFiles([other]) : catalog.replaced(other)
        row.setAll({
            ...values,
            mediaSourceId: target.mediaSourceId,
            driveId: target.driveId,
            contentTag: tag,
            versionName: versionName ?? null,
            fileSize: size,
            modifiedDate: date != null ? new Date(Number(date)) : null,
            contentHash: hash,
            quickTag: quickTag || catalog.quickTagOf(join(place.root, path), Number(size) || 0)
        }).update()
        const left = {
            mediaSourceId,
            driveId,
            path: file.path,
            pathHash,
            folderHash,
            nameHash,
            contentType,
            fileSize,
            modifiedDate,
            versionName: file.versionName,
            contentTag,
            quickTag,
            contentHash: hash,
            fileRoleEnumId: file.fileRoleEnumId,
            statusId: "MfilLeftOut"
        }
        leftIds.set(file.mediaFileId, catalog.make(FILE, left).mediaFileId)
    }
    const row = find(ITEM, {mediaItemId: item.mediaItemId}).forUpdate(true).one()
    if (isOtherLibrary) renamed([row.mediaItemId], target.mediaLibraryId)
    row.setAll({mediaSourceId: target.mediaSourceId, mediaLibraryId: target.mediaLibraryId}).update()
    // a song without its album; those of an album that was chosen wait for it (move)
    if (isOtherLibrary && item.parentItemId && !albumIds.has(item.parentItemId)) {
        withoutAlbum(item)
        catalog.settleAlbums([item.parentItemId])
    }
    return leftIds
}
// Creators, tags and series are a library's own: those of items as the other library has them
const NAMED = [
    ["MediaItemCreator", "MediaCreator", "mediaCreatorId", ["creatorName"]],
    ["MediaItemTag", "MediaTag", "mediaTagId", ["tagTypeEnumId", "tagName"]],
    ["MediaItemSeries", "MediaSeries", "mediaSeriesId", ["seriesName"]]
]
function renamed(itemIds, mediaLibraryId) {
    catalog.withoutUnused(itemIds, () => {
        for (const [link, entityName, key, fields] of NAMED)
            for (const row of readIn(M + link, "mediaItemId", itemIds)) {
                const [old] = rowsIn(M + entityName, key, [row[key]])
                const conditions = {mediaLibraryId, ...Object.fromEntries(fields.map(name => [name, old[name]]))}
                const [there] = rows(M + entityName, conditions)
                const id = (there ||
                    catalog.make(M + entityName, {...conditions, ...(old.sortName ? {sortName: old.sortName} : {})}))[key]
                const values = row.getMap()
                row.delete()
                ec.entity
                    .makeValue(M + link)
                    .setAll({...values, [key]: id})
                    .create()
            }
    })
}

;({checkMove, move})
