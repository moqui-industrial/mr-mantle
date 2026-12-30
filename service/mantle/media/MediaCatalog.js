// The rows of Media's catalog as its services change them together (mr-home plan/design-media.md §3, §4): the files of a source as the storage has
// them now, the state of an item by its files, and an item that goes or becomes part of another. Who asks for a change is asked by the services
// (MediaLibraries.js, MediaItems.js); what is here runs as the system (asSystem) and checks nobody. CC0 plus patent grant.
const {find, one, rows, rowsIn, unique, textOrNull, toMillis} = ec.resource.script(
    "component://framework/service/org/moqui/ScriptLib.js"
)
const {calendarDateText} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const names = ec.resource.script("component://mr-mantle/service/mantle/media/MediaNames.js")
const {isConnected} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaAccess.js")
const M = "mantle.media."
const [LIBRARY, SOURCE, ITEM, EDITION, FILE] = ["Library", "Source", "Item", "Edition", "File"].map(name => M + "Media" + name)
const DRIVE = "moqui.resource.ResourceDrive"
// the most values of an "in" in one find
const MOST = 1000
const now = () => ec.user.nowTimestamp
const digest = text => ec.resource.digestText(text)
const asSystem = work => ec.artifactExecution.runAsSystem(work)
// A piece of the work, kept whatever becomes of the rest
const apart = work => ec.transaction.runRequireNew(null, "The catalog of Media was not changed", work)
// What an error says, for the log: not the name of a file, by which who reads the log would learn what is in a library
const told = error => {
    const message = String(error?.message ?? error)
    return /[/\\]/.test(message) ? "an error that names a file" : message.slice(0, 300)
}
const slices = (list, size = MOST) =>
    Array.from({length: Math.ceil(list.length / size)}, (_, index) => list.slice(index * size, (index + 1) * size))
const readIn = (entityName, field, values, conditions) =>
    slices(unique(values)).flatMap(part => rowsIn(entityName, field, part, conditions))
const make = (entityName, values) => ec.entity.makeValue(entityName).setAll(values).setSequencedIdPrimary().create()

// ----- where a source is -----
const join = (folder, path) => (folder && path ? folder + "/" + path : folder || path || "")
const covers = (top, path) => !top || path === top || path.startsWith(top + "/")
// Whether one of two locations is the other or in it. Two names of a disk may lead to one folder
const meets = (left, right) =>
    covers(left, right) ||
    covers(right, left) ||
    ([left, right].every(location => location.startsWith("disk://")) &&
        (ec.resource.isDiskWithin(left, right) || ec.resource.isDiskWithin(right, left)))
// What the work on a source needs of it: its rows, the location of its drive and of its folder, and the kind of the storage
function placeOf(sourceRow) {
    const drive = one(DRIVE, {driveId: sourceRow.driveId})
    const root = String(drive?.rootLocation || "").replace(/\/+$/, "")
    const top = sourceRow.path || ""
    return {
        source: sourceRow,
        library: one(LIBRARY, {mediaLibraryId: sourceRow.mediaLibraryId}),
        drive,
        root,
        top,
        location: join(root, top),
        isDisk: root.startsWith("disk:"),
        isGit: root.startsWith("git:")
    }
}
// What is at a location, {isFile, size, date, versionName, tag}, or null for nothing. It throws when the storage cannot tell
function fileAt(location) {
    const change = ec.resource.getLastChange(location)
    if (!change) return null
    const {isFile, size, date, versionName} = change
    const tag = isFile ? (ec.resource.getContentAddress(location)?.tag ?? null) : null
    return {isFile, size, date, versionName, tag}
}
// Whether the storage answers, for certain, that nothing is there
function isAbsent(location) {
    try {
        return ec.resource.getLastChange(location) == null
    } catch {
        return false
    }
}
// Whether a source's storage is there with files of the catalog in it: a disk that was taken away leaves an empty folder, where everything seems gone.
// besides: paths that are not asked for
function isThere(place, besides = []) {
    const {source, root, location, isDisk, isGit} = place
    if (!ec.resource.getStorageStatus(location).available) return false
    // a repository whose disk is away may read as one without files
    if (!isDisk) return !isGit || rootHas(place) === true
    const {mediaSourceId, driveId} = source
    const some = find(FILE, {mediaSourceId, driveId, statusId: "MfilPresent"})
        .selectField("path")
        .limit(besides.length + 5)
        .list()
    return Array.from(some, row => row.path)
        .filter(path => !besides.includes(path))
        .slice(0, 5)
        .some(path => fileThere(join(root, path)))
}
// Whether anything is in a source's folder, read anew; null when the storage does not tell
function rootHas({location, source}) {
    try {
        // a page may be empty before the end
        for (let after = null; ;) {
            const page = ec.resource.walkChanges(location, {after, limit: 100})
            if (page.fileList.length) return true
            after = page.after ?? null
            if (after == null) return false
        }
    } catch (error) {
        ec.logger.warn(`Media source ${source.mediaSourceId} could not be read: ${told(error)}`)
        return null
    }
}
function fileThere(location) {
    try {
        return ec.resource.getLastChange(location) != null
    } catch {
        return false
    }
}

// Whether the file has the content that the catalog knows it by. Else a scan says first what became of it, and nothing of what is there now is told of its item.
// Storage that keeps versions reads the one that is known
function isAsKnown({root}, {path, contentTag, versionName}) {
    if (versionName) return true
    try {
        return fileAt(join(root, path))?.tag === contentTag
    } catch {
        return false
    }
}
// Whether that very content is at its path now, of storage that keeps versions too
function isThereAsKnown({root}, {path, contentTag}) {
    try {
        return !!contentTag && fileAt(join(root, path))?.tag === contentTag
    } catch {
        return false
    }
}

// ----- what a content is known by -----
const WINDOW = 65536
// The SHA-256 of the size, the first 64 KiB and the last; null for a file that cannot be read
function quickTagOf(location, size) {
    let stream = null
    try {
        stream = ec.resource.getLocationReference(location).openStream()
        if (!stream) return null
        const from = Math.max(WINDOW, size - WINDOW)
        const parts = [Uint8Array.from(size + "\n", character => character.charCodeAt(0)), stream.read(0, WINDOW)]
        if (size > WINDOW) parts.push(stream.read(from, size - from))
        const all = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
        let at = 0
        for (const part of parts) {
            all.set(part, at)
            at += part.length
        }
        return ec.resource.digestBytes(all)
    } catch {
        return null
    } finally {
        stream?.close()
    }
}
const hashOf = tag => (/^sha256-[0-9a-f]{64}$/.test(tag || "") ? tag.slice(7) : null)
// Whether a tag names the content wherever it is. That of a file on a disk is its size and the times it was changed, also by a rename or a change of its rights
const namesContent = tag => /^(sha256|git)-/.test(tag || "")
// Whether it says no more than a size and a time: a disk whose file system has no mark of a file (FAT, and FUSE and SMB on Linux), where files that swap their names
// keep their tags
const isUnmarked = tag => /^disk-\d+--?\d+$/.test(tag || "")
// Those of these tags that more than one file of a source has
function sharedTags(mediaSourceId, tags) {
    const seen = new Set()
    const shared = new Set()
    for (const {contentTag} of readIn(FILE, "contentTag", unique(tags.filter(isUnmarked)), {mediaSourceId}))
        (seen.has(contentTag) ? shared : seen).add(contentTag)
    return shared
}

// ----- the files of a source -----
const FIELDS =
    "mediaFileId,mediaSourceId,driveId,mediaEditionId,fileRoleEnumId,path,pathHash,contentTag,versionName,fileSize,modifiedDate,quickTag," +
    "contentHash,statusId,workStepEnumId,trashId,insteadOfFileId"
const withWork = step => ({workStepEnumId: step, nextWorkDate: step ? now() : null, workFailCount: 0, workMessage: null})
// The first step of the work on a file by its role; one with no item yet has none
const firstStep = role => (role === "MfrContent" ? "MwsDetails" : role === "MfrCover" ? "MwsPictures" : null)
const placed = path => ({
    path,
    pathHash: digest(path),
    folderHash: digest(names.folderOf(path)),
    nameHash: digest(names.partsKey(path)),
    contentType: names.typeOf(path)?.contentType || ec.resource.getContentType(names.nameOf(path)) || null
})
// Another file is at the path of this one, which is gone: it keeps its path to be read, and gives up the place
const vacate = row => row.setAll({pathHash: digest("gone\n" + row.mediaFileId), folderHash: null}).update()
const hasPlace = row => row.pathHash === digest(row.path)
// A file whose place another one has now is Missing with all that its item has, and the next scan finds it by its content wherever it went
function replaced(row) {
    vacate(row)
    if (row.statusId !== "MfilPresent") return
    row.setAll({statusId: "MfilMissing", missingDate: now(), keptDate: null}).update()
    if (row.mediaEditionId)
        settleItems(readIn(EDITION, "mediaEditionId", [row.mediaEditionId]).map(edition => edition.mediaItemId))
}
// Whether a source takes a file at a path of its drive
function wanting({source, library, top}) {
    const isLeftOut = names.leftOutBy(source.excludePatterns)
    return path => !!names.kindIn(library.mediaKindEnumId, path) && !isLeftOut(top ? path.slice(top.length + 1) : path)
}

// Files of a source as the storage has them, {path from the drive's top, size, date, versionName, tag}, written into its catalog: new ones as rows with no
// item yet, where they are of the library's kinds. Answers {newIds, present: the paths of those that are in the catalog and there, changed, displacedIds}.
// What has to be read of a file is read first, and then all is written in one transaction, which hold (given the work, and what it answers) may lock
// something for.
// A file with the name of one that is missing, in the trash or left out is another file, as cameras use their names again, unless its content is the same.
// Where a file of an item has another content now, nobody knows yet whether it was edited or files were renamed: the new content is a row of its own there, and
// the known one gives up the place and keeps what it is known by, still Present (displacedIds), so that nothing shows the new content as the old item.
// MediaMoves.js says which it was, when all is seen (settle, settleChanged)
//
// A tag that says no more than a size and a time, and that another file of the source has too, does not say which of them is at a path: their quick tags do
function takeFiles(place, files, {hold = work => apart(work)} = {}) {
    const {source, root, isDisk, isGit} = place
    const {mediaSourceId, driveId} = source
    const isWanted = wanting(place)
    const asked = files.map(file => ({...file, pathHash: digest(file.path)}))
    const quick = new Map()
    const quickTag = file => {
        if (!quick.has(file.pathHash)) quick.set(file.pathHash, quickTagOf(join(root, file.path), Number(file.size) || 0))
        return quick.get(file.pathHash)
    }
    // On a drive that the catalog has nothing of yet there is nothing to find (place.isFresh, of a first scan). A database that has no statistics of the table
    // yet reads all of it for every page, which was most of the time of a first scan. A single file is looked for in any case: a page that failed is
    // tried again by its files, as when somebody else wrote one meanwhile
    const read = () => {
        if (place.isFresh && files.length > 1) return new Map()
        const found = slices(asked.map(file => file.pathHash)).flatMap(part =>
            Array.from(find(FILE, {driveId}).condition("pathHash", "in", part).selectField(FIELDS).list())
        )
        return new Map(found.map(row => [row.pathHash, row]))
    }
    // read before anything is locked: a disk may be slow
    const before = read()
    const tags = isDisk && before.size ? asked.map(file => file.tag) : []
    const doubted = sharedTags(mediaSourceId, tags)
    if (isDisk)
        for (const file of asked) {
            const row = before.get(file.pathHash)
            const isAsBefore = row?.contentTag === file.tag && row.quickTag && !doubted.has(file.tag)
            if (row ? !isAsBefore : isWanted(file.path)) quickTag(file)
        }
    // one that cannot be read now is taken for what it was
    const isTagged = (row, file) =>
        row.contentTag === file.tag &&
        !(doubted.has(file.tag) && row.quickTag && quickTag(file) && quickTag(file) !== row.quickTag)
    const contentOf = file => ({
        contentTag: file.tag,
        // where the storage does not know yet which commit changed it last, the commit that was walked
        versionName: file.versionName ?? (isGit ? place.versionName : null) ?? null,
        fileSize: file.size ?? null,
        modifiedDate: file.date != null ? new Date(Number(file.date)) : null,
        quickTag: isDisk ? quickTag(file) : null,
        contentHash: hashOf(file.tag)
    })
    const none = () => ({newIds: [], present: [], changed: 0, back: [], displacedIds: []})
    const out = none()
    hold(() => {
        Object.assign(out, none())
        const follow = []
        const known = read()
        const owners = new Map()
        const ownerOf = id => {
            if (!owners.has(id)) owners.set(id, one(SOURCE, {mediaSourceId: id}))
            return owners.get(id)
        }
        for (const file of asked) {
            let row = known.get(file.pathHash)
            if (row && row.mediaSourceId !== mediaSourceId) {
                const owner = ownerOf(row.mediaSourceId)
                const isTheirs = owner && owner.statusId !== "MsoDisconnected" && covers(owner.path || "", file.path)
                if (isTheirs) continue
                if (owner?.mediaLibraryId === source.mediaLibraryId) {
                    row.setAll({mediaSourceId}).update()
                    if (row.fileRoleEnumId === "MfrContent") follow.push(row.mediaEditionId)
                } else {
                    vacate(row)
                    row = null
                }
            }
            const isKept = !!row && (!!row.mediaEditionId || row.statusId !== "MfilPresent")
            const isDisplaced = isKept && !hasContent(row, file, quickTag, isTagged(row, file))
            // what was in the library stays in it, also where files are left out since
            const wasPresent = isDisplaced && row.statusId === "MfilPresent"
            if (isDisplaced) {
                vacate(row)
                if (wasPresent) out.displacedIds.push(row.mediaFileId)
                row = null
            }
            if (row) {
                refresh(row, file, contentOf, out, !isTagged(row, file))
                out.present.push(file.path)
            } else if (wasPresent || isWanted(file.path)) {
                const values = {mediaSourceId, driveId, ...placed(file.path), ...contentOf(file), statusId: "MfilPresent"}
                out.newIds.push(make(FILE, values).mediaFileId)
                out.present.push(file.path)
            }
        }
        itemsFollow(follow, mediaSourceId)
        const editions = readIn(
            EDITION,
            "mediaEditionId",
            out.back.map(row => row.mediaEditionId)
        )
        const itemIds = editions.map(edition => edition.mediaItemId)
        if (itemIds.length) settleItems(itemIds, {isBack: true})
    }, out)
    return out
}
const hasContent = (row, file, quickTag, isTagged = row.contentTag === file.tag) =>
    isTagged || (!namesContent(file.tag) && !!row.quickTag && row.quickTag === quickTag(file))
// One that the catalog has and the storage too: the same content, whose tag may be another, or one that is part of nothing yet
function refresh(row, file, contentOf, out, isRetagged) {
    const isBack = ["MfilMissing", "MfilTrashed"].includes(row.statusId)
    const isKnown = row.quickTag && (row.versionName || !file.versionName)
    const values = isRetagged || !isKnown ? contentOf(file) : {}
    // a rename, a backup, a restore or a change of rights gives a file on a disk another tag: with the content that it had nothing is read or made again
    const isSame =
        isRetagged &&
        !!values.quickTag &&
        values.quickTag === row.quickTag &&
        Number(row.fileSize) === Number(file.size) &&
        toMillis(row.modifiedDate) === toMillis(values.modifiedDate)
    const isChanged = isRetagged && !isSame
    if (isSame) delete values.contentHash
    if (!isRetagged) {
        // what was not known of the same content before
        for (const name of Object.keys(values)) if (row[name] != null || values[name] == null) delete values[name]
        if (file.versionName && row.versionName !== file.versionName) values.versionName = file.versionName
    }
    if (isBack) {
        Object.assign(values, {statusId: "MfilPresent", missingDate: null, trashId: null, keptDate: null})
        if (row.mediaEditionId) out.back.push({mediaEditionId: row.mediaEditionId})
    }
    if (isChanged && row.mediaEditionId) Object.assign(values, withWork(firstStep(row.fileRoleEnumId)), {keptDate: null})
    // whose place it has is looked at again
    if (isChanged && row.insteadOfFileId) Object.assign(values, {nextWorkDate: now(), workFailCount: 0})
    if (isChanged && !isBack) out.changed++
    if (isChanged && row.mediaEditionId && row.fileRoleEnumId === "MfrContent") forgetPicture([row.mediaEditionId])
    if (Object.keys(values).length) row.setAll(values).update()
}

// The colors of items whose file has another content now are not theirs any more. By this change of the item a timeline has its month anew (MediaTimeline.js),
// with the address of the content that is there
function forgetPicture(editionIds) {
    const itemIds = readIn(EDITION, "mediaEditionId", editionIds).map(edition => edition.mediaItemId)
    for (const item of readIn(ITEM, "mediaItemId", itemIds)) write(item, {placeholder: null, unreadableCount: null})
}

// ----- who sees an item beside its library -----
// Those of items that a share of their own opens, or a collection that is shared or somebody else's than of who put them there
function shownBeside(itemIds) {
    const SHARE = M + "MediaShare"
    const isLive = row => !row.thruDate || toMillis(row.thruDate) > Date.now()
    const links = readIn(M + "MediaCollectionItem", "mediaItemId", itemIds)
    const collectionIds = links.map(link => link.mediaCollectionId)
    const shared = new Set(
        readIn(SHARE, "mediaCollectionId", collectionIds)
            .filter(isLive)
            .map(row => row.mediaCollectionId)
    )
    const owners = new Map(
        readIn(M + "MediaCollection", "mediaCollectionId", collectionIds).map(row => [row.mediaCollectionId, row.ownerUserId])
    )
    const isOpen = link => shared.has(link.mediaCollectionId) || owners.get(link.mediaCollectionId) !== link.addedByUserId
    return new Set(
        readIn(SHARE, "mediaItemId", itemIds)
            .filter(isLive)
            .concat(links.filter(isOpen))
            .map(row => row.mediaItemId)
    )
}

// ----- the state of items, by their files -----
// Items whose files changed their state: missing since when no file of theirs is there any more, and out of the library when all of them went to the trash. With
// isBack those with a file that is there again are in the library again, which a person who removed them had left out (MfilLeftOut)
function settleItems(itemIds, {isBack = false} = {}) {
    const items = readIn(ITEM, "mediaItemId", itemIds)
    const editions = new Map(readIn(EDITION, "mediaItemId", itemIds).map(row => [row.mediaEditionId, row.mediaItemId]))
    const states = new Map()
    for (const file of readIn(FILE, "mediaEditionId", Array.from(editions.keys()), {fileRoleEnumId: "MfrContent"})) {
        const mediaItemId = editions.get(file.mediaEditionId)
        states.set(mediaItemId, (states.get(mediaItemId) || new Set()).add(file.statusId))
    }
    for (const item of items) {
        const found = states.get(item.mediaItemId)
        if (!found) continue
        const isMissing = found.has("MfilMissing") && !found.has("MfilPresent")
        const isTrashed = Array.from(found).every(state => state === "MfilTrashed")
        write(item, {
            missingDate: isMissing ? item.missingDate || now() : null,
            removedDate: isTrashed ? item.removedDate || now() : isBack && found.has("MfilPresent") ? null : item.removedDate
        })
    }
    settleAlbums(items.map(item => item.parentItemId))
}
// Items whose files another source has now are of that source, by which they are there for people (MediaAccess.js)
function itemsFollow(editionIds, mediaSourceId) {
    const itemIds = readIn(EDITION, "mediaEditionId", editionIds).map(edition => edition.mediaItemId)
    for (const item of readIn(ITEM, "mediaItemId", itemIds)) write(item, {mediaSourceId})
}
// Items of a library whose source counts no more, while one that does has a file of theirs or, of an album, a song: they are that one's, or they would be
// there for nobody but who manages the library
function rehome(mediaLibraryId) {
    const sources = rows(SOURCE, {mediaLibraryId})
    const counting = sources.filter(isConnected).map(row => row.mediaSourceId)
    const lost = sources.map(row => row.mediaSourceId).filter(id => !counting.includes(id))
    if (!lost.length || !counting.length) return
    for (;;) {
        const found = Array.from(
            find(M + "MediaItemFile", {statusId: "MfilPresent", fileRoleEnumId: "MfrContent"})
                .condition("itemSourceId", "in", lost)
                .condition("fileSourceId", "in", counting)
                .selectField("mediaItemId,fileSourceId")
                .orderBy("mediaItemId,fileSourceId")
                .limit(500)
                .list()
        )
        if (!found.length) break
        const sourceOf = new Map(found.map(row => [row.mediaItemId, row.fileSourceId]))
        apart(() => {
            for (const item of readIn(ITEM, "mediaItemId", Array.from(sourceOf.keys())))
                write(item, {mediaSourceId: sourceOf.get(item.mediaItemId)})
        })
    }
    let last = null
    for (;;) {
        const query = find(ITEM, {mediaLibraryId, itemTypeEnumId: "MitMusicAlbum"}).condition("mediaSourceId", "in", lost)
        if (last) query.condition("mediaItemId", "greater", last)
        const albums = Array.from(query.orderBy("mediaItemId").limit(500).list())
        if (!albums.length) return
        last = albums.at(-1).mediaItemId
        const songs = readIn(
            ITEM,
            "parentItemId",
            albums.map(album => album.mediaItemId)
        ).filter(song => counting.includes(song.mediaSourceId))
        const sourceOf = new Map(songs.map(song => [song.parentItemId, song.mediaSourceId]))
        if (sourceOf.size)
            apart(() => {
                for (const album of readIn(ITEM, "mediaItemId", Array.from(sourceOf.keys())))
                    write(album, {mediaSourceId: sourceOf.get(album.mediaItemId)})
            })
    }
}
// Only what differs, so that nothing is written for nothing
function write(row, values) {
    const textOf = value => (value instanceof Date ? value.getTime() : (value ?? ""))
    const isSame = (name, value) =>
        name === "takenDay"
            ? calendarDateText(row[name]) === String(value ?? "")
            : typeof row[name] === "number" || typeof value === "number"
              ? row[name] != null && value != null && Number(row[name]) === Number(value)
              : String(textOf(row[name])) === String(textOf(value))
    const changes = Object.entries(values).filter(([name, value]) => !isSame(name, value))
    if (changes.length) row.setAll(Object.fromEntries(changes)).update()
}
// Albums as their tracks are: out of the library with the last of them, and gone when they have none. isKept: a person took them, who may take that back
// (emptiedDate), so that an album without songs is kept for a day with its shares
function settleAlbums(albumIds, {isKept = false} = {}) {
    const ids = unique(albumIds)
    if (!ids.length) return
    const tracks = readIn(ITEM, "parentItemId", ids)
    const empty = []
    for (const album of readIn(ITEM, "mediaItemId", ids, {itemTypeEnumId: "MitMusicAlbum"})) {
        const own = tracks.filter(track => track.parentItemId === album.mediaItemId)
        if (!own.length) {
            const emptiedDate = album.emptiedDate || (isKept ? now() : null)
            if (emptiedDate) write(album, {emptiedDate, removedDate: emptiedDate})
            else empty.push(album.mediaItemId)
            continue
        }
        const left = own.filter(track => !track.removedDate)
        write(album, {
            emptiedDate: null,
            removedDate: left.length ? null : album.removedDate || now(),
            missingDate: left.length && left.every(track => track.missingDate) ? album.missingDate || now() : null
        })
    }
    if (empty.length) dropItems(empty)
}

// The covers of an album that goes, or that is another's from now on, are that one's: a picture beside its songs is before one in a song's file
function handCovers(fromId, toId) {
    const [edition] = rows(EDITION, {mediaItemId: toId})
    const from = rows(EDITION, {mediaItemId: fromId}).map(row => row.mediaEditionId)
    const covers = readIn(FILE, "mediaEditionId", from, {fileRoleEnumId: "MfrCover"})
    if (!edition || !covers.length) return
    for (const cover of covers) cover.setAll({mediaEditionId: edition.mediaEditionId}).update()
    const [old, album] = [fromId, toId].map(mediaItemId => readIn(ITEM, "mediaItemId", [mediaItemId])[0])
    const [now] = readIn(FILE, "mediaFileId", [album.coverFileId])
    if (now?.fileRoleEnumId === "MfrCover" || heldOf(album).has("coverFileId")) return
    const chosen = covers.find(cover => cover.mediaFileId === old.coverFileId) || covers[0]
    write(album, {coverFileId: chosen.mediaFileId, placeholder: old.placeholder ?? null})
}

// The cover of an album that has songs again is its own again, from the album that had it meanwhile (handCovers), but where a person chose it there. Answers the id of
// that one when it has none now
function takeCovers(album) {
    const [cover] = readIn(FILE, "mediaFileId", [album.coverFileId], {fileRoleEnumId: "MfrCover"})
    const [edition] = rows(EDITION, {mediaItemId: album.mediaItemId})
    const [from] = readIn(EDITION, "mediaEditionId", [cover?.mediaEditionId])
    if (!edition || !from || from.mediaItemId === album.mediaItemId) return null
    const [other] = readIn(ITEM, "mediaItemId", [from.mediaItemId])
    const isItsOwn = other.coverFileId === cover.mediaFileId
    if (isItsOwn && heldOf(other).has("coverFileId")) return null
    if (isItsOwn) write(other, {coverFileId: null, placeholder: null})
    cover.setAll({mediaEditionId: edition.mediaEditionId}).update()
    return isItsOwn ? other.mediaItemId : null
}
// Albums whose cover is the picture in a song that is not one of theirs any more have none, until one of their own songs is read. Answers their ids
function looseCovers(albumIds) {
    const albums = readIn(ITEM, "mediaItemId", albumIds, {itemTypeEnumId: "MitMusicAlbum"}).filter(album => !album.emptiedDate)
    const files = readIn(
        FILE,
        "mediaFileId",
        albums.map(album => album.coverFileId),
        {fileRoleEnumId: "MfrContent"}
    )
    const editions = readIn(
        EDITION,
        "mediaEditionId",
        files.map(file => file.mediaEditionId)
    )
    const songs = readIn(
        ITEM,
        "mediaItemId",
        editions.map(edition => edition.mediaItemId)
    )
    const parentOf = ({mediaEditionId}) => {
        const edition = editions.find(row => row.mediaEditionId === mediaEditionId)
        return songs.find(song => song.mediaItemId === edition?.mediaItemId)?.parentItemId
    }
    const isLoose = album => {
        const file = files.find(row => row.mediaFileId === album.coverFileId)
        return !!file && parentOf(file) !== album.mediaItemId && !heldOf(album).has("coverFileId")
    }
    const loose = albums.filter(isLoose)
    for (const album of loose) write(album, {coverFileId: null, placeholder: null})
    return loose.map(album => album.mediaItemId)
}

// ----- items that go -----
const deleteIn = (entityName, field, values) => {
    for (const part of slices(unique(values)))
        find(M + entityName)
            .condition(field, "in", part)
            .deleteAll()
}
const NAMED = [
    ["MediaCreator", "MediaItemCreator", "mediaCreatorId"],
    ["MediaTag", "MediaItemTag", "mediaTagId"],
    ["MediaSeries", "MediaItemSeries", "mediaSeriesId"]
]
// Run work that takes links to creators, tags and series away from items, and then the names that nothing has any more
function withoutUnused(itemIds, work) {
    const linked = NAMED.map(([, link, key]) => readIn(M + link, "mediaItemId", itemIds).map(row => row[key]))
    work()
    for (const [index, [entityName, link, key]] of NAMED.entries()) {
        const ids = unique(linked[index])
        const used = new Set(readIn(M + link, key, ids).map(row => row[key]))
        deleteIn(
            entityName,
            key,
            ids.filter(id => !used.has(id))
        )
    }
}
const EDITION_ROWS = ["MediaProgress", "MediaProgressDevice", "MediaBookmark", "MediaChapter", "MediaItemCreator"]
function dropEditions(editionIds) {
    for (const entityName of EDITION_ROWS) deleteIn(entityName, "mediaEditionId", editionIds)
    deleteIn("MediaFile", "mediaEditionId", editionIds)
    deleteIn("MediaEdition", "mediaEditionId", editionIds)
}
// Everybody's place in what goes for good stays for a year, for the same when it is added again
const keptPlaces = () => ec.resource.script("component://mr-mantle/service/mantle/media/MediaKeptPlaces.js")
// For good, with what people did with them: of files that were deleted for good, and of storage that was disconnected for a month
function dropItems(itemIds) {
    const ids = unique(itemIds)
    if (!ids.length) return
    withoutUnused(ids, () => {
        for (const entityName of [
            "CollectionItem",
            "CollectionRemoval",
            "Share",
            "ItemCreator",
            "ItemTag",
            "ItemSeries",
            "ItemUser",
            "ItemPlace",
            "ItemFormer"
        ])
            deleteIn("Media" + entityName, "mediaItemId", ids)
        const editions = readIn(EDITION, "mediaItemId", ids)
        keptPlaces().keep(editions)
        dropEditions(editions.map(edition => edition.mediaEditionId))
        for (const part of slices(ids)) find(ITEM).condition("parentItemId", "in", part).updateAll({parentItemId: null})
        for (const part of slices(ids))
            find(M + "MediaCollection")
                .condition("coverItemId", "in", part)
                .updateAll({coverItemId: null})
        deleteIn("MediaItem", "mediaItemId", ids)
    })
}
// The main version of a film goes for good: another one that is there still has its place in the item, everybody's place in the film, and the files beside it, as its subtitles, but
// for those that go too (dropped)
function nextVersion({mediaEditionId, mediaItemId}, gone, dropped) {
    const others = rows(EDITION, {mediaItemId, editionTypeEnumId: "MetAlternate"})
        .filter(edition => !gone.some(row => row.mediaEditionId === edition.mediaEditionId))
        .sort((left, right) => (Number(left.sequenceNum) || 0) - (Number(right.sequenceNum) || 0))
    const [item] = others.length ? rows(ITEM, {mediaItemId, itemTypeEnumId: "MitVideo"}) : []
    const files = item
        ? readIn(
              FILE,
              "mediaEditionId",
              others.map(row => row.mediaEditionId),
              {fileRoleEnumId: "MfrContent"}
          )
        : []
    const file = files.find(row => row.statusId === "MfilPresent") || files[0]
    if (!file) return
    const next = others.find(edition => edition.mediaEditionId === file.mediaEditionId)
    movePlaces(mediaEditionId, next.mediaEditionId)
    for (const entityName of ["MediaProgress", "MediaProgressDevice", "MediaBookmark"])
        find(M + entityName, {mediaEditionId: next.mediaEditionId}).updateAll({mediaFileId: file.mediaFileId})
    for (const row of rows(FILE, {mediaEditionId}))
        if (row.fileRoleEnumId !== "MfrContent" && !dropped.has(row.mediaFileId))
            row.setAll({mediaEditionId: next.mediaEditionId}).update()
    next.setAll({editionTypeEnumId: "MetOriginal", sequenceNum: 1}).update()
}
// Rows of files that are there no more, with the editions and the items that had nothing else
function dropFiles(fileRows) {
    const list = Array.from(fileRows)
    if (!list.length) return
    const editionIds = unique(list.map(file => file.mediaEditionId))
    const editions = readIn(EDITION, "mediaEditionId", editionIds)
    const fileIds = list.map(file => file.mediaFileId)
    for (const part of slices(fileIds)) find(ITEM).condition("coverFileId", "in", part).updateAll({coverFileId: null})
    const dropped = new Set(fileIds)
    const left = new Set(
        readIn(FILE, "mediaEditionId", editionIds, {fileRoleEnumId: "MfrContent"})
            .filter(file => !dropped.has(file.mediaFileId))
            .map(file => file.mediaEditionId)
    )
    // an album has an edition with its cover, and none of its own content
    const albums = new Set(
        readIn(
            ITEM,
            "mediaItemId",
            editions.map(edition => edition.mediaItemId),
            {itemTypeEnumId: "MitMusicAlbum"}
        ).map(item => item.mediaItemId)
    )
    const gone = editions.filter(edition => !left.has(edition.mediaEditionId) && !albums.has(edition.mediaItemId))
    for (const edition of gone) if (edition.editionTypeEnumId === "MetOriginal") nextVersion(edition, gone, dropped)
    keptPlaces().keep(gone)
    keptPlaces().keep(
        editions.filter(edition => left.has(edition.mediaEditionId)),
        fileIds
    )
    deleteIn("MediaChapter", "mediaFileId", fileIds)
    deleteIn("MediaFile", "mediaFileId", fileIds)
    dropEditions(gone.map(edition => edition.mediaEditionId))
    const itemIds = unique(gone.map(edition => edition.mediaItemId))
    const kept = new Set(readIn(EDITION, "mediaItemId", itemIds).map(edition => edition.mediaItemId))
    const lost = itemIds.filter(id => !kept.has(id))
    const parents = readIn(ITEM, "mediaItemId", lost).map(item => item.parentItemId)
    dropItems(lost)
    settleItems(itemIds.filter(id => kept.has(id)))
    settleAlbums(parents)
}

// ----- one item made of two -----
// Everything of an item goes to another of its library, and the item is no more: its editions with everybody's place in them, its places in collections, its
// tags and creators, and what people marked. Its shares end, as they gave less than the other item now is. Answers how many did
function mergeItem(fromId, toId) {
    const move = (entityName, keyOf, both = () => {}, isMoved = () => true) => {
        const there = new Map(rows(M + entityName, {mediaItemId: toId}).map(row => [keyOf(row), row]))
        for (const row of rows(M + entityName, {mediaItemId: fromId}).filter(isMoved)) {
            const same = there.get(keyOf(row))
            const values = row.getMap()
            row.delete()
            if (same) both(same, values)
            else
                ec.entity
                    .makeValue(M + entityName)
                    .setAll({...values, mediaItemId: toId})
                    .create()
        }
    }
    for (const edition of rows(EDITION, {mediaItemId: fromId})) edition.setAll({mediaItemId: toId}).update()
    move("MediaCollectionItem", row => row.mediaCollectionId)
    move("MediaItemTag", row => row.mediaTagId)
    // an item has one series, and in each part the people that its own files or somebody named: those of the other only where it has none. What is left goes with the other
    if (!rows(M + "MediaItemSeries", {mediaItemId: toId}).length) move("MediaItemSeries", row => row.mediaSeriesId)
    const roles = new Set(rows(M + "MediaItemCreator", {mediaItemId: toId, mediaEditionId: null}).map(row => row.roleEnumId))
    move(
        "MediaItemCreator",
        row => [row.mediaCreatorId, row.roleEnumId, row.mediaEditionId].join(),
        () => {},
        row => !!row.mediaEditionId || !roles.has(row.roleEnumId)
    )
    move("MediaItemPlace", () => "")
    move(
        "MediaItemUser",
        row => row.userId,
        (same, values) =>
            same
                .setAll({
                    isFavorite: [same.isFavorite, values.isFavorite].includes("Y") ? "Y" : same.isFavorite,
                    rating: same.rating ?? values.rating,
                    playCount: (Number(same.playCount) || 0) + (Number(values.playCount) || 0)
                })
                .update()
    )
    for (const row of rows(M + "MediaCollection", {coverItemId: fromId})) row.setAll({coverItemId: toId}).update()
    const endedCount = Array.from(
        find(M + "MediaShare", {mediaItemId: fromId})
            .conditionDate("fromDate", "thruDate", now())
            .list()
    ).length
    dropItems([fromId])
    settleItems([toId])
    return endedCount
}

// Everybody's places and bookmarks in an edition go to another that has its files now; who has a place there keeps that one
function movePlaces(fromEditionId, toEditionId) {
    for (const [entityName, key] of [
        ["MediaProgress", "userId"],
        ["MediaProgressDevice", "deviceKey"]
    ]) {
        const keyOf = row => row.userId + " " + row[key]
        const there = new Set(rows(M + entityName, {mediaEditionId: toEditionId}).map(keyOf))
        for (const row of rows(M + entityName, {mediaEditionId: fromEditionId})) {
            const values = row.getMap()
            row.delete()
            if (!there.has(keyOf(values)))
                ec.entity
                    .makeValue(M + entityName)
                    .setAll({...values, mediaEditionId: toEditionId})
                    .create()
        }
    }
    for (const row of rows(M + "MediaBookmark", {mediaEditionId: fromEditionId}))
        row.setAll({mediaEditionId: toEditionId}).update()
}

const heldOf = item =>
    new Set(
        String(item?.heldFields || "")
            .split(",")
            .filter(Boolean)
    )
const holding = (item, ...fields) => Array.from(new Set([...heldOf(item), ...fields])).join(",")

;({
    M,
    LIBRARY,
    SOURCE,
    ITEM,
    EDITION,
    FILE,
    DRIVE,
    FIELDS,
    now,
    digest,
    asSystem,
    apart,
    told,
    slices,
    readIn,
    make,
    write,
    join,
    covers,
    meets,
    placeOf,
    fileAt,
    isAbsent,
    isThere,
    fileThere,
    rootHas,
    isAsKnown,
    isThereAsKnown,
    isConnected,
    shownBeside,
    quickTagOf,
    hashOf,
    namesContent,
    placed,
    vacate,
    hasPlace,
    replaced,
    wanting,
    hasContent,
    withWork,
    forgetPicture,
    firstStep,
    takeFiles,
    settleItems,
    settleAlbums,
    handCovers,
    takeCovers,
    looseCovers,
    itemsFollow,
    rehome,
    withoutUnused,
    dropItems,
    dropFiles,
    mergeItem,
    movePlaces,
    heldOf,
    holding,
    textOrNull
})
