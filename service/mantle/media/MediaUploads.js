// Photos and videos that a person adds to a library from a page, through moqui.uploads (mr-moqui docs/data/Uploads.md; mr-home plan/design-media.md §4, §6): the
// services that start#Upload names, target#MediaUpload and written#MediaUpload. Who may add to a library is asked here at the start and at the end, as its drive has no
// members, and the page names the library alone, never a folder. A file goes into the folder of its library that takes new ones, by the year and the month of
// its name, else of the file's own time: 2026/07. Nothing there is replaced.
//
// What the library has already is told, and stays until the person says so (settle#MediaCopies); one that was removed is offered back to who may put it
// back. Both are looked for in this library alone, whose items who adds to it sees. CC0 plus patent grant.
const {find, one, text, uncheckedCall} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {denied} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const media = ec.resource.script("component://mr-mantle/service/mantle/media/MediaAccess.js")
const catalog = ec.resource.script("component://mr-mantle/service/mantle/media/MediaCatalog.js")
const names = ec.resource.script("component://mr-mantle/service/mantle/media/MediaNames.js")
const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const changes = ec.resource.script("component://mr-mantle/service/mantle/media/MediaChanges.js")
const times = ec.resource.script("component://mr-mantle/service/mantle/media/MediaTimes.js")
const {hashFile} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaUpkeep.js")
const {itemsFor, mayTakeOf, missing} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaItems.js")
const {libraryFor} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaLibraries.js")
const {LIBRARY, SOURCE, ITEM, EDITION, FILE, asSystem, join, readIn} = catalog
const {CONTRIBUTE} = media
const KINDS = ["photo", "raw", "video"]
// the libraries that photos go to
const OF_PHOTOS = ["MlkPhotos", "MlkMixed"]
const L = words => ec.l10n.localize(words)

// The parts of a file come to an address of the shell, which names no household, and the file is put in its place there: the library is found then among all
// that the person adds to, as at the address of a picture. The page that begins an upload names those of its own household
const isWide = () => ({everywhere: !households.mode()})
const libraryOf = asked => libraryFor(asked?.mediaLibraryId, CONTRIBUTE, isWide().everywhere)

// The source that new files of a library go to, one that may be written to now, or null
function uploadSource({mediaLibraryId, uploadSourceId}) {
    const all = Array.from(find(SOURCE, {mediaLibraryId, statusId: "MsoActive", canWrite: "Y"}).orderByKey().list())
    const fits = row => row && catalog.isConnected(row)
    const chosen = all.find(row => row.mediaSourceId === uploadSourceId)
    return fits(chosen) ? chosen : all.find(fits) || null
}

// get#MediaUploadLibraries: where the user may add photos and videos, and the kinds of files that are taken
function libraries() {
    const ask = media.reader()
    const adds = ask
        ? Array.from(ask.libraries().values()).filter(({row, grant}) => grant.level >= CONTRIBUTE && !row.closedDate)
        : []
    const ofPhotos = adds.map(({row}) => row).filter(row => OF_PHOTOS.includes(row.mediaKindEnumId))
    return {
        libraryList: ofPhotos
            .filter(uploadSource)
            .map(({mediaLibraryId, libraryName, organizationPartyId}) => ({
                mediaLibraryId,
                libraryName,
                isOwn: !organizationPartyId
            }))
            .sort((left, right) => String(left.libraryName).localeCompare(String(right.libraryName))),
        // photos could go to these if one of their folders took files
        closedList: ofPhotos
            .filter(row => !uploadSource(row))
            .map(({mediaLibraryId, libraryName}) => ({mediaLibraryId, libraryName})),
        extensionList: names.extensionsOf(KINDS)
    }
}

// target#MediaUpload. A refusal says no name, as it is in the log; the page has the name beside it
function target({target: asked, fileName, modifiedDate}) {
    const library = libraryOf(asked)
    if (library.closedDate || !OF_PHOTOS.includes(library.mediaKindEnumId))
        denied("LIBRARY_TAKES_NONE", L("That library takes no photos"))
    // the name alone, with nothing that hides it
    const given = names.nameOf(text(fileName).replace(/\\/g, "/")).replace(/^[.\s]+/, "")
    if (!KINDS.includes(names.typeOf(given)?.kind))
        denied("NOT_A_PHOTO", L("This file is no photo or video that can be shown here"))
    // cover.jpg would be the picture of its folder
    const name = names.kindIn(library.mediaKindEnumId, given) === "cover" ? "photo_" + given : given
    const source = uploadSource(library)
    if (!source) denied("SOURCE_READ_ONLY", L("No folder of that library takes new files now"))
    const day = names.dateIn(name)?.takenDay || ec.l10n.format(modifiedDate ?? ec.user.nowTimestamp, "yyyy-MM-dd")
    const folder = day.slice(0, 7).replace("-", "/")
    if (names.leftOutBy(source.excludePatterns)(folder + "/" + name))
        denied("LEFT_OUT", L("That library leaves out files with a name like this one"))
    return {
        driveId: source.driveId,
        path: join(source.path || "", folder),
        relativePath: name,
        conflictPolicy: "keepBoth",
        versionNote: "Photos added",
        asInternal: true
    }
}

// written#MediaUpload: the file is in the catalog as soon as its drive has it (MediaChanges.js follow), or it is taken there now
function written({target: asked, driveId, path, contentHash, modifiedDate}) {
    const {mediaLibraryId} = libraryOf(asked)
    // the person's own zone, not that of the system
    const {userId, timeZone: zone} = ec.user
    const file = asSystem(() => {
        const known = () => find(FILE, {driveId, pathHash: catalog.digest(path)}).one()
        let row = known()
        if (!row?.mediaEditionId) {
            const source = Array.from(find(SOURCE, {mediaLibraryId, driveId}).list()).find(one =>
                catalog.covers(one.path || "", path)
            )
            if (source) changes.arrived(source, [path], userId, false)
            row = known()
        }
        if (!row) return null
        const values = {}
        if (contentHash && !row.contentHash) values.contentHash = contentHash
        // when the person's own file was changed last, which is nearer to when it was taken than the time it came here
        if (modifiedDate != null) values.modifiedDate = modifiedDate
        // times that say no zone are told by the person's, those that are read later too
        values.clockZone = zone || null
        row.setAll(values).update()
        return row
    })
    const item = file && itemOf(file)
    // a scan finds the file, when nothing else did
    if (!item) return {more: {mediaItemId: null}}
    asSystem(() => {
        if (catalog.heldOf(item).has("takenDay")) return
        if (item.takenSourceEnumId === "MtsFile") catalog.write(item, times.dayOf(file, {zone}))
        // its details were read before its person was known
        else if (times.isAssumed(item)) catalog.write(item, times.dayIn(item.takenDate, zone))
    })
    return {
        more: {
            mediaItemId: item.mediaItemId,
            isVideo: item.itemTypeEnumId === "MitVideo",
            same: sameOf(file, item, mediaLibraryId)
        }
    }
}
function itemOf({mediaEditionId}) {
    const [edition] = mediaEditionId ? readIn(EDITION, "mediaEditionId", [mediaEditionId]) : []
    return edition ? one(ITEM, {mediaItemId: edition.mediaItemId}) : null
}
// What the library has of the same content: {mediaItemId, title, isRemoved}, one that is in it before one that was removed
function sameOf(file, item, mediaLibraryId) {
    const sources = readIn(SOURCE, "mediaLibraryId", [mediaLibraryId]).map(row => row.mediaSourceId)
    const kept = (field, value) =>
        value
            ? readIn(FILE, field, [value], {fileRoleEnumId: "MfrContent"}).filter(row =>
                  ["MfilPresent", "MfilLeftOut"].includes(row.statusId)
              )
            : []
    const byHash = kept("contentHash", file.contentHash)
    // one of a disk that was never read whole
    const byTag = kept("quickTag", file.quickTag).filter(row => !row.contentHash)
    const isSame = row => {
        if (row.mediaFileId === file.mediaFileId || !row.mediaEditionId || !sources.includes(row.mediaSourceId)) return false
        if (row.contentHash) return true
        return asSystem(() => hashFile(row)) && one(FILE, {mediaFileId: row.mediaFileId}).contentHash === file.contentHash
    }
    const level = media.reader(isWide()).library(one(LIBRARY, {mediaLibraryId})).level
    const found = byHash
        .concat(byTag)
        .filter(isSame)
        .map(row => ({row, its: itemOf(row)}))
        .filter(({its}) => its && its.mediaItemId !== item.mediaItemId)
        .map(({row, its}) => ({
            mediaItemId: its.mediaItemId,
            title: its.title,
            isRemoved: !!its.removedDate,
            isOut: row.statusId === "MfilLeftOut",
            its
        }))
        .filter(({isRemoved, isOut, its}) => (isRemoved ? isOut && mayTakeOf(its, level) : !isOut))
        .sort((left, right) => Number(left.isRemoved) - Number(right.isRemoved))[0]
    return found ? {mediaItemId: found.mediaItemId, title: found.title, isRemoved: found.isRemoved} : null
}

// settle#MediaCopies: of photos that were added and that the library had, the new ones go to the trash, and those that had been removed are in the library again. Each
// by itself: what is not as it was then stays
function settle({copyList}) {
    let settledCount = 0
    const failedList = []
    for (const {mediaItemId, sameItemId} of Array.from(copyList || []).slice(0, 1000)) {
        try {
            catalog.apart(() => settleOne(text(mediaItemId), text(sameItemId)))
            settledCount++
        } catch (error) {
            failedList.push({
                mediaItemId: text(mediaItemId),
                message: ec.message.getErrorsString() || String(error?.message ?? error)
            })
            ec.message.clearErrors()
        }
    }
    return {settledCount, failedList}
}
const ITEMS = "mantle.media.MediaItemServices."
function settleOne(mediaItemId, sameItemId) {
    // what is not theirs is answered as what is not there, before anything is said of its files
    const seen = media.reader()?.itemsById([mediaItemId, sameItemId].filter(Boolean))
    if (mediaItemId === sameItemId || [mediaItemId, sameItemId].some(id => !(seen?.get(id)?.level >= media.VIEW))) missing()
    itemsFor([mediaItemId], {withTracks: false})
    const [same] = readIn(ITEM, "mediaItemId", [sameItemId])
    if (same.removedDate) uncheckedCall(ITEMS + "restore#MediaItem", {mediaItemIdList: [sameItemId]})
    const editions = readIn(EDITION, "mediaItemId", [sameItemId]).map(row => row.mediaEditionId)
    const going = readIn(EDITION, "mediaItemId", [mediaItemId]).map(row => row.mediaEditionId)
    const hashes = new Set(readIn(FILE, "mediaEditionId", going, {fileRoleEnumId: "MfrContent"}).map(row => row.contentHash))
    const kept = readIn(FILE, "mediaEditionId", editions, {statusId: "MfilPresent", fileRoleEnumId: "MfrContent"}).find(
        row => row.contentHash && hashes.has(row.contentHash)
    )
    if (!kept) denied("COPY_GONE", L("The copy that was to stay is not there as it was, so nothing went to the trash"))
    const {mediaFileId, contentTag} = kept
    uncheckedCall(ITEMS + "trash#MediaOriginal", {mediaItemIdList: [mediaItemId], keptFile: {mediaFileId, contentTag}})
}

;({libraries, target, written, settle})
