// What Files and git do with a drive that a source of Media is on, known at once and not at the next scan (mr-home plan/design-media.md §4; Media.secas.xml and
// Media.gitecas.xml): a file that is renamed or moved keeps its item, one that goes to the trash takes it out of the library and one that comes back brings it
// back, and one that is written is found. The rules on the drive's services only note what was done (noteFiles, noteMove, noteTrash, noteGone) and cost one look into the cache
// on a server with no library; the catalog is changed after the commit, in a transaction of its own (follow), so that nothing here stops a change of a drive.
// What is many files is left to a scan, which finds the same. Runs as the system. CC0 plus patent grant.
const catalog = ec.resource.script("component://mr-mantle/service/mantle/media/MediaCatalog.js")
const names = ec.resource.script("component://mr-mantle/service/mantle/media/MediaNames.js")
const moves = ec.resource.script("component://mr-mantle/service/mantle/media/MediaMoves.js")
const grouping = ec.resource.script("component://mr-mantle/service/mantle/media/MediaGrouping.js")
const scans = ec.resource.script("component://mr-mantle/service/mantle/media/MediaScan.js")
const {find, one, rows, rowsIn, unique, toMillis, uncheckedProbe} = ec.resource.script(
    "component://framework/service/org/moqui/ScriptLib.js"
)
const {pathWithin} = ec.resource.script("component://framework/service/org/moqui/resource/DrivePaths.js")
const {SOURCE, FILE, EDITION, LIBRARY, apart, join, covers, asSystem, readIn} = catalog
const TRASH = "moqui.resource.ResourceTrash"
const FOLLOW = "mantle.media.MediaWorkServices.follow#DriveChange"
// More files than this are for a scan
const MOST_FILES = 1000
const MOST_PATHS = 200

const anyLibrary = () => find(LIBRARY).selectField("mediaLibraryId").limit(1).useCache(true).list().length > 0
const sourcesOf = driveId => rows(SOURCE, {driveId}).filter(row => row.statusId !== "MsoDisconnected")
const touches = (source, path) => covers(source.path || "", path) || covers(path, source.path || "")
const cleaned = list => unique(Array.from(list || [], path => pathWithin(path)).filter(Boolean))

// ----- what the rules note -----
function note(driveId, change) {
    if (!driveId || !anyLibrary()) return
    const paths = [change.pathList, change.removePathList, change.fromPath, change.toPath, change.path].flat().filter(Boolean)
    const has = sourcesOf(driveId).some(source => paths.some(path => touches(source, path)))
    if (!has && !change.trashId) return
    ec.service
        .special()
        .name(FOLLOW)
        .parameters({driveId, change, userId: ec.user.userId || null})
        .runOnCommit()
}
// What goes wrong here is not a fault of the change of the drive, and a scan finds what it did
const quietly = work => parameters => {
    try {
        work(parameters)
    } catch (error) {
        ec.logger.error(
            `A change of drive ${parameters.driveId || parameters.repositoryId} is left to a scan of its media: ${catalog.told(error)}`
        )
    }
}
// index#DriveFiles: every write, upload, copy, trash and restore of Files, WebDAV and SFTP ends with it
const noteFiles = quietly(({driveId, pathList, removePathList, extractMissing}) => {
    // this one is about text alone
    if (extractMissing === false) return
    const change = {kind: "files", pathList: cleaned(pathList), removePathList: cleaned(removePathList)}
    if (change.pathList.length || change.removePathList.length) note(driveId, change)
})
const noteMove = quietly(({driveId, fromPath, toPath}) => {
    const [from, to] = [pathWithin(fromPath), pathWithin(toPath)]
    if (from && to) note(driveId, {kind: "move", fromPath: from, toPath: to})
})
// trash#Resource and trash#Location: what of it is in the trash, by the item of the trash that they made
const noteTrash = quietly(({driveId, trashIds}) => {
    const ids = unique(Array.from(trashIds || []).filter(Boolean))
    if (!driveId || !ids.length || !anyLibrary()) return
    const pathList = readIn(TRASH, "trashId", ids, {driveId}).map(row => row.path)
    if (pathList.length) note(driveId, {kind: "trash", pathList, trashIds: ids})
})
// remove#DriveMetadata: something of the trash was deleted for good
const noteGone = quietly(({driveId, path, trashId}) => {
    if (trashId) note(driveId, {kind: "gone", path: pathWithin(path), trashId})
})
// A push to a git drive, or a fetch of a mirror
const notePush = quietly(({repositoryId, refUpdates}) => {
    const isHead = Array.from(refUpdates || []).some(update => update.isDefaultBranch)
    if (!isHead || !anyLibrary()) return
    const ids = drivesOf(repositoryId)
        .flatMap(({driveId}) => sourcesOf(driveId))
        .map(row => row.mediaSourceId)
    if (ids.length)
        ec.service
            .special()
            .name(FOLLOW)
            .parameters({change: {kind: "ask", ids}})
            .runOnCommit()
})
const drivesOf = repositoryId =>
    repositoryId
        ? Array.from(
              find(catalog.DRIVE).condition("rootLocation", "begins", `git://${repositoryId}/`).selectField("driveId").list()
          )
        : []

// ----- after the commit -----
// follow#DriveChange
function follow({driveId, change, userId}) {
    asSystem(() => {
        if (change.kind === "ask") return scans.ask(Array.from(change.ids))
        const sources = sourcesOf(driveId)
        if (change.kind === "gone") return gone(change)
        if (change.kind === "move") return moved(driveId, change)
        if (change.kind === "trash") return inTrash(driveId, Array.from(change.trashIds))
        const [removed, written] = [change.removePathList, change.pathList].map(list => Array.from(list || []))
        for (const source of sources) {
            const own = removed.filter(path => touches(source, path))
            guarded(source, () => taken(source, own, own.length > MOST_PATHS))
            const added = written.filter(path => touches(source, path))
            guarded(source, () => arrived(source, added, userId, added.length > MOST_PATHS))
        }
    })
}
// What fails here is found by a scan
function guarded(source, work) {
    try {
        work()
    } catch (error) {
        ec.logger.warn(`Media source ${source.mediaSourceId}: a change of its drive is left to a scan: ${catalog.told(error)}`)
        scans.ask([source.mediaSourceId])
    }
}
// The files of the catalog at a path of a drive and under it, one more than MOST_FILES at the most
function filesAt(driveId, path, statusIds, {after = null} = {}) {
    const cf = ec.entity.conditionFactory
    const sources = rows(SOURCE, {driveId}).map(row => row.mediaSourceId)
    if (!sources.length) return []
    const itself = rowsIn(FILE, "pathHash", [catalog.digest(path)], {driveId}).filter(row => statusIds.includes(row.statusId))
    if (itself.length) return itself
    const query = find(FILE, {driveId})
    if (after) query.condition("mediaFileId", "greater", after)
    return Array.from(
        query
            .condition("mediaSourceId", "in", sources)
            .condition("statusId", "in", statusIds)
            .condition(cf.makeCondition("path", "begins", path + "/"))
            .orderByKey()
            .limit(MOST_FILES + 1)
            .list()
    )
}
const HERE = ["MfilPresent", "MfilLeftOut", "MfilMissing"]

// Renamed or moved within the drive: the same files, with their items, wherever their library still reaches. A source whose own folder moved goes along.
// Many files are for a worker, so that who moved them does not wait
function moved(driveId, change) {
    const {fromPath, toPath, isLater} = change
    const renamed = path => (covers(fromPath, path) ? toPath + path.slice(fromPath.length) : null)
    for (const source of sourcesOf(driveId)) {
        const path = source.path ? renamed(source.path) : null
        if (path == null) continue
        const isFree = !sourcesOf(driveId).some(
            other => other.mediaSourceId !== source.mediaSourceId && renamed(other.path || "") == null && touches(other, path)
        )
        if (isFree)
            apart(() =>
                one(SOURCE, {mediaSourceId: source.mediaSourceId}).setAll({path, scanCursor: null, scanClaimKey: null}).update()
            )
    }
    let last = null
    for (;;) {
        const some = filesAt(driveId, fromPath, HERE, {after: last})
        if (some.length > MOST_FILES && !isLater) {
            ec.service
                .async()
                .name(FOLLOW)
                .parameters({driveId, change: {...change, isLater: true}})
                .call()
            return
        }
        const sources = sourcesOf(driveId)
        // of a source that moved with its folder every name says what it did
        const isWhole = source => !!source.path && covers(toPath, source.path)
        for (const part of catalog.slices(some, 200)) apart(() => movedFiles(driveId, sources, part, renamed, isWhole))
        if (some.length <= MOST_FILES) return
        last = some.at(-1).mediaFileId
    }
}
function movedFiles(driveId, sources, files, renamed, isWhole) {
    const byId = new Map(sources.map(row => [row.mediaSourceId, row]))
    if (!sources.length) return
    const {root} = catalog.placeOf(sources[0])
    const libraryOf = file => byId.get(file.mediaSourceId)?.mediaLibraryId
    for (const mediaLibraryId of unique(files.map(libraryOf).filter(Boolean)).sort())
        moves.holdingLibrary(mediaLibraryId, () => null, true)
    const itemsMoved = new Map()
    for (const old of files) {
        const file = one(FILE, {mediaFileId: old.mediaFileId})
        const source = byId.get(file?.mediaSourceId)
        if (!source || file.path !== old.path) continue
        if (!catalog.hasPlace(file)) {
            // one whose new content is looked at still goes with the folder of that
            if (file.statusId === "MfilPresent") file.setAll({path: renamed(file.path)}).update()
            continue
        }
        const path = renamed(file.path)
        const target = sources.find(row => row.mediaLibraryId === source.mediaLibraryId && covers(row.path || "", path))
        // out of the library's reach: its files there are gone
        if (!target) continue
        // another one that the catalog has there is the storage's no more
        const values = catalog.placed(path)
        for (const other of rowsIn(FILE, "pathHash", [values.pathHash], {driveId}))
            if (other.mediaFileId !== file.mediaFileId) moves.isBare(other) ? other.delete() : catalog.replaced(other)
        file.setAll({...values, contentTag: tagAt(join(root, path), file), mediaSourceId: target.mediaSourceId}).update()
        if (file.mediaEditionId && !isWhole(target)) grouping.nameAgain(file, old)
        if (target === source || file.fileRoleEnumId !== "MfrContent") continue
        const ids = itemsMoved.get(target.mediaSourceId) || []
        itemsMoved.set(target.mediaSourceId, ids.concat(file.mediaEditionId))
    }
    for (const [mediaSourceId, editionIds] of itemsMoved) catalog.itemsFollow(editionIds, mediaSourceId)
}
// The tag of a file under its new name. A file on a disk has another one by the rename itself, and is told by its content, since what had its old name may have been another
// file that no scan has seen: that one is left as it is for the next scan, and is shown to nobody until then
function tagAt(location, {contentTag, quickTag, fileSize}) {
    if (!quickTag || !String(contentTag || "").startsWith("disk-")) return contentTag
    try {
        const there = catalog.fileAt(location)
        if (!there?.isFile || there.tag === contentTag || Number(there.size) !== Number(fileSize)) return contentTag
        return catalog.quickTagOf(location, Number(there.size)) === quickTag ? there.tag : contentTag
    } catch {
        return contentTag
    }
}

// Gone from their paths: Missing, until inTrash says that they are in the trash
function taken(source, paths, isMany) {
    if (!paths.length) return
    if (isMany) return scans.ask([source.mediaSourceId])
    const {driveId, mediaSourceId} = source
    const place = catalog.placeOf(source)
    for (const path of paths) {
        const found = filesAt(driveId, path, ["MfilPresent", "MfilLeftOut"]).filter(row => row.mediaSourceId === mediaSourceId)
        if (found.length > MOST_FILES) return scans.ask([mediaSourceId])
        const gone = found.filter(row => catalog.isAbsent(join(place.root, row.path)))
        if (!gone.length) continue
        if (
            catalog.isThere(
                place,
                gone.map(row => row.path)
            )
        )
            scans.markGone(gone)
        else scans.ask([mediaSourceId])
    }
}
// The files that went to the trash with items of it, by those very ones: an earlier item of the same path is not where a file is that somebody deleted or moved to another
// drive since. A restore undoes it. One that was left out stays so, wherever it comes back
function inTrash(driveId, trashIds) {
    for (const {trashId, path, trashedDate} of readIn(TRASH, "trashId", trashIds, {driveId})) {
        const gone = filesAt(driveId, path, ["MfilPresent", "MfilMissing"])
        // those are Missing until they are restored
        if (gone.length > MOST_FILES) continue
        // what was missing before went to no trash
        const isGone = row =>
            catalog.hasPlace(row) && (row.statusId === "MfilPresent" || toMillis(row.missingDate) >= toMillis(trashedDate))
        const places = new Map()
        const locationOf = ({mediaSourceId, path}) => {
            if (!places.has(mediaSourceId)) places.set(mediaSourceId, catalog.placeOf(one(SOURCE, {mediaSourceId})).root)
            return join(places.get(mediaSourceId), path)
        }
        const files = gone.filter(row => isGone(row) && catalog.isAbsent(locationOf(row)))
        if (files.length) apart(() => trashed(files, trashId, ["MfilPresent", "MfilMissing"]))
    }
}
function trashed(files, trashId, statusIds = ["MfilPresent"]) {
    const editionIds = []
    for (const {mediaFileId} of files) {
        const file = one(FILE, {mediaFileId})
        if (!file || !statusIds.includes(file.statusId)) continue
        if (moves.isBare(file)) {
            file.delete()
            continue
        }
        file.setAll({statusId: "MfilTrashed", trashId, missingDate: null, keptDate: null}).update()
        editionIds.push(file.mediaEditionId)
    }
    catalog.settleItems(readIn(EDITION, "mediaEditionId", editionIds).map(row => row.mediaItemId))
}

// Written, uploaded, copied or restored
function arrived(source, paths, userId, isMany) {
    if (!paths.length || source.statusId === "MsoPaused") return
    const {mediaSourceId} = source
    const place = catalog.placeOf(source)
    const files = isMany || !place.library || place.library.closedDate ? null : filesUnder(place, paths)
    if (!files) return scans.ask([mediaSourceId])
    if (!files.length) return
    // a scan that is under way writes the same rows: one waits for the other
    const hold = work =>
        apart(() => {
            find(SOURCE, {mediaSourceId}).forUpdate(true).one()
            work()
        })
    const all = catalog.slices(files, 500).map(part => catalog.takeFiles(place, part, {hold}))
    const [ids, changedIds] = [all.flatMap(out => out.newIds), all.flatMap(out => out.displacedIds)]
    if (!ids.length) return
    moves.settle(place, {ids})
    if (changedIds.length) moves.settleChanged(place, {ids: changedIds})
    grouping.group(place, {ids, addedByUserId: userId || null})
}
// The files at paths of the storage and under them that are in the source's folder, or null for more than are looked at here
function filesUnder(place, paths) {
    const {root, top, isGit} = place
    const found = new Map()
    for (const asked of paths) {
        const path = covers(asked, top) && asked !== top ? top : asked
        const location = join(root, path)
        const there = catalog.fileAt(location)
        if (!there) continue
        if (there.isFile) found.set(path, {...there, path})
        else {
            const page = ec.resource.walkChanges(location, {limit: MOST_FILES})
            if (page.after != null) return null
            for (const file of Array.from(page.fileList)) found.set(join(path, file.path), {...file, path: join(path, file.path)})
            place.versionName = page.versionName || null
        }
    }
    const files = Array.from(found.values()).filter(file => !file.path.split("/").some(part => part.startsWith(".")))
    // the storage does not know yet which commit it is of
    if (files.length > MOST_FILES || (isGit && files.some(file => !file.versionName && !place.versionName))) return null
    return files
}

// Deleted for good, with their pictures
function gone({trashId}) {
    const files = rows(FILE, {trashId, statusId: "MfilTrashed"})
    if (!files.length) return
    const roots = new Map()
    const rootOf = id => {
        if (!roots.has(id)) roots.set(id, catalog.placeOf(one(SOURCE, {mediaSourceId: id})).root)
        return roots.get(id)
    }
    // of storage whose tags say nothing of the content, the store lets them go in time
    for (const file of files)
        if (catalog.namesContent(file.contentTag)) removePictures(file, join(rootOf(file.mediaSourceId), file.path))
    for (const part of catalog.slices(files, 200))
        apart(() =>
            catalog.dropFiles(
                readIn(
                    FILE,
                    "mediaFileId",
                    part.map(row => row.mediaFileId),
                    {statusId: "MfilTrashed"}
                )
            )
        )
}
function removePictures({mediaFileId, contentTag, versionName}, location) {
    const parameters = {location, contentTag, versionName: location.startsWith("git:") ? versionName : null}
    try {
        uncheckedProbe("org.moqui.media.MediaServices.remove#DerivedPictures", parameters)
    } catch (error) {
        ec.logger.warn(`Small pictures of media file ${mediaFileId}, which was deleted, were not removed: ${catalog.told(error)}`)
    }
}

;({noteFiles, noteMove, noteTrash, noteGone, notePush, follow, trashed, arrived})
