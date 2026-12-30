// What the scans of a library could not settle, and what who manages it says of that (mr-home plan/design-media.md §4, "Missing files, duplicates and failures";
// MediaItemServices.xml get#MediaProblems, settle#MediaFile, keep#MediaProblems). Files are compared within the one library alone, so nobody learns here that
// somebody else has the same. CC0 plus patent grant.
const {text, unique, rowsIn} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {find, one, rows, denied} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const catalog = ec.resource.script("component://mr-mantle/service/mantle/media/MediaCatalog.js")
const names = ec.resource.script("component://mr-mantle/service/mantle/media/MediaNames.js")
const moves = ec.resource.script("component://mr-mantle/service/mantle/media/MediaMoves.js")
const grouping = ec.resource.script("component://mr-mantle/service/mantle/media/MediaGrouping.js")
const books = ec.resource.script("component://mr-mantle/service/mantle/media/MediaBookDetails.js")
const audiobooks = ec.resource.script("component://mr-mantle/service/mantle/media/MediaAudiobooks.js")
const albums = ec.resource.script("component://mr-mantle/service/mantle/media/MediaAlbums.js")
const {revisionOf} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaBytes.js")
const {MANAGE, reader} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaAccess.js")
const {keptAlbums} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaShares.js")
const {libraryFor} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaLibraries.js")
const {filesOf, fileFor, placesOf, groupBy, missing, asShown, mustBeAsShown} = ec.resource.script(
    "component://mr-mantle/service/mantle/media/MediaItems.js"
)
const {M, SOURCE, ITEM, EDITION, FILE, now, asSystem, readIn} = catalog
const L = words => ec.l10n.localize(words)

const PROBLEMS = {missing: missingFiles, unclear: unclearFiles, unreadable: unreadableFiles, duplicate: sameFiles}
// get#MediaProblems: of one library, for who manages it
function problems({mediaLibraryId, problemKind, limit}) {
    const library = libraryFor(mediaLibraryId, MANAGE)
    const kinds = text(problemKind) ? [text(problemKind)] : Object.keys(PROBLEMS)
    if (!kinds.every(kind => Object.hasOwn(PROBLEMS, kind))) denied("KIND_UNKNOWN", L("There is no such list"))
    const most = Math.min(Math.max(1, Math.floor(Number(limit) || 100)), 500)
    const found = asSystem(() => {
        const sources = rows(SOURCE, {mediaLibraryId: library.mediaLibraryId}).filter(row => row.statusId !== "MsoDisconnected")
        const ids = sources.map(row => row.mediaSourceId)
        const problemList = ids.length ? kinds.flatMap(kind => PROBLEMS[kind](ids, most, library)) : []
        const unreadList = sources.flatMap(({mediaSourceId, scanProblems}) =>
            (scanProblems ? JSON.parse(scanProblems) : []).map(({path, isFolder, isEmpty, reason}) => ({
                mediaSourceId,
                path,
                isFolder,
                isEmpty: !!isEmpty,
                reason: isEmpty ? L(reason) : reason
            }))
        )
        const bookList = kinds.includes("unclear") ? books.asked(library).slice(0, most) : []
        return {problemList, unreadList: unreadList.slice(0, most), bookList}
    })
    // asked as the user, whose right it is
    const forAlbum = found.problemList.filter(row => row.isForAlbum)
    const kept = forAlbum.length
        ? keptAlbums(
              forAlbum.map(row => row.albumId),
              reader()
          )
        : new Map()
    for (const row of forAlbum) row.keptText = kept.get(row.albumId) || null
    return found
}
const ofSources = (ids, conditions) => find(FILE, conditions).condition("mediaSourceId", "in", ids)
// What a problem says of files: with their item, for who manages the library, who sees every path in it
function told(problemKind, files, more = () => ({})) {
    const editions = new Map(
        readIn(
            EDITION,
            "mediaEditionId",
            files.map(file => file.mediaEditionId)
        ).map(row => [row.mediaEditionId, row])
    )
    const items = new Map(
        readIn(
            ITEM,
            "mediaItemId",
            Array.from(editions.values(), row => row.mediaItemId)
        ).map(row => [row.mediaItemId, row])
    )
    return files.map(file => {
        const item = items.get(editions.get(file.mediaEditionId)?.mediaItemId)
        return {
            problemKind,
            mediaFileId: file.mediaFileId,
            mediaSourceId: file.mediaSourceId,
            mediaItemId: item?.mediaItemId || null,
            title: item?.title || names.nameOf(file.path),
            path: file.path,
            fileSize: file.fileSize,
            // for its picture (/apps/mediaFile), and the tag with statusId for what is done with it (shownList)
            revision: revisionOf(file),
            contentTag: file.contentTag,
            statusId: file.statusId,
            itemTypeEnumId: item?.itemTypeEnumId || null,
            isWholeMissing: !!item?.missingDate,
            ...more(file)
        }
    })
}
const listOf = (query, most) => Array.from(query.limit(most).list())
function missingFiles(ids, most) {
    const files = listOf(missingQuery(ids).orderBy("-missingDate,mediaFileId"), most)
    return told("missing", files, ({missingDate}) => ({missingDate}))
}
function missingQuery(ids) {
    const query = ofSources(ids, {statusId: "MfilMissing", fileRoleEnumId: "MfrContent", keptDate: null})
    // one whose place another has is asked of with that one (unclearFiles)
    const asked = listOf(
        ofSources(ids, {workStepEnumId: "MwsUnclear"})
            .condition("insteadOfFileId", "is-not-null", null)
            .selectField("insteadOfFileId"),
        1000
    )
    if (asked.length)
        query.condition(
            "mediaFileId",
            "not-in",
            asked.map(row => row.insteadOfFileId)
        )
    return query
}
const unreadableQuery = ids => ofSources(ids, {statusId: "MfilPresent", workStepEnumId: "MwsUnreadable", keptDate: null})
function unreadableFiles(ids, most) {
    return told(
        "unreadable",
        listOf(unreadableQuery(ids).orderBy("-modifiedDate,mediaFileId"), most),
        ({workMessage, nextWorkDate}) => ({
            message: workMessage ? L(workMessage) : null,
            nextWorkDate
        })
    )
}
// A new file with each that it may have been. A file is known by its content, so those have the same one; or it is in the place of a photo that others are shown, and
// may be that one, edited (isReplaced); or it is a song that its tags put into an album that others are shown (isForAlbum)
const unclearQuery = ids =>
    ofSources(ids, {statusId: "MfilPresent", keptDate: null, nextWorkDate: null}).condition("workStepEnumId", "in", [
        "MwsUnclear",
        "MwsAlbum"
    ])
function unclearFiles(ids, most) {
    const files = listOf(unclearQuery(ids).orderByKey(), most)
    const asked = new Map(files.filter(albums.isAskedSong).map(file => [file.mediaFileId, albums.saidOf(file) || {}]))
    const titles = new Map(
        readIn(
            ITEM,
            "mediaItemId",
            Array.from(asked.values(), ({albumId}) => albumId)
        ).map(row => [row.mediaItemId, row.title])
    )
    return told("unclear", files, file => {
        const said = asked.get(file.mediaFileId)
        if (said) {
            const message = ec.resource.expand("By its tags it is on ${title}, which others are shown", "", {
                title: titles.get(said.albumId) || said.album
            })
            return {isReplaced: false, isForAlbum: true, albumId: said.albumId ?? null, message, candidateList: []}
        }
        const candidateList = told("missing", candidatesOf(file, ids), ({missingDate}) => ({missingDate}))
        if (!moves.insteadOf(file)) return {isReplaced: false, message: null, candidateList}
        const words =
            names.typeOf(file.path)?.kind === "video"
                ? "Another video is in the place of ${title}"
                : "Another picture is in the place of ${title}"
        return {isReplaced: true, message: ec.resource.expand(words, "", {title: candidateList[0].title}), candidateList}
    })
}
function candidatesOf(file, ids) {
    const replaced = moves.insteadOf(file)
    const alike = alikeFiles(file, ids).filter(row => row.mediaFileId !== replaced?.mediaFileId)
    return replaced ? [replaced, ...alike] : alike
}
function alikeFiles(file, ids) {
    const places = placesOf()
    const quickTag = file.quickTag || catalog.quickTagOf(places.locationOf(file), Number(file.fileSize) || 0)
    const isSame = row =>
        file.contentHash && row.contentHash
            ? file.contentHash === row.contentHash
            : (catalog.namesContent(row.contentTag) && row.contentTag === file.contentTag) ||
              (!!quickTag && row.quickTag === quickTag)
    return listOf(
        ofSources(ids, {fileSize: file.fileSize}).condition("mediaEditionId", "is-not-null", null).orderByKey(),
        1000
    ).filter(row => isSame(row) && !(row.statusId === "MfilPresent" && catalog.fileThere(places.locationOf(row))))
}
// Files of one content in the library that are there now, as their whole hash says. isAlone: its item has no other file of that kind, so taking one away takes no more than
// it. One group stays in no list once all of it is to be kept
function sameFiles(ids, most, {mediaLibraryId}) {
    const groups = Array.from(
        find(M + "MediaFileSame", {mediaLibraryId, statusId: "MfilPresent", fileRoleEnumId: "MfrContent"})
            .condition("sourceStatusId", "not-equals", "MsoDisconnected")
            .condition("contentHash", "is-not-null", null)
            .havingCondition(ec.entity.conditionFactory.makeCondition("fileCount", "greater", 1))
            .selectField("contentHash,fileCount")
            .orderBy("contentHash")
            .limit(1000)
            .list()
    )
    const files = readIn(
        FILE,
        "contentHash",
        groups.map(row => row.contentHash),
        {statusId: "MfilPresent", fileRoleEnumId: "MfrContent"}
    )
    const own = files.filter(file => ids.includes(file.mediaSourceId))
    const places = placesOf()
    const isThere = file => {
        const place = places.of(file.mediaSourceId)
        return catalog.isConnected(place.source) && catalog.isThereAsKnown(place, file)
    }
    const found = []
    for (const same of groupBy(own, file => file.contentHash).values()) {
        if (found.length >= most) break
        const there = same.length > 1 && same.some(file => !file.keptDate) ? same.filter(isThere) : []
        if (there.length > 1) found.push(there)
    }
    const editions = editionsBeside(found.flat())
    const itemIds = new Map(editions.map(row => [row.mediaEditionId, row.mediaItemId]))
    const contents = groupBy(readIn(FILE, "mediaEditionId", Array.from(itemIds.keys()), {fileRoleEnumId: "MfrContent"}), file =>
        itemIds.get(file.mediaEditionId)
    )
    const isAlone = file => (contents.get(itemIds.get(file.mediaEditionId)) || []).length === 1
    return found.map(same => ({
        problemKind: "duplicate",
        fileSize: same[0].fileSize,
        fileList: told("duplicate", same, file => ({isAlone: isAlone(file)}))
    }))
}
// Every edition of the items of some files
const editionsBeside = files =>
    readIn(
        EDITION,
        "mediaItemId",
        readIn(
            EDITION,
            "mediaEditionId",
            files.map(file => file.mediaEditionId)
        ).map(row => row.mediaItemId)
    )
// find#LibraryFiles: files that are there, by a part of their path, to say which of them is one that was not found; with no term those of its name
function libraryFiles({mediaLibraryId, term, mediaFileId}) {
    const library = libraryFor(mediaLibraryId, MANAGE)
    return asSystem(() => {
        const ids = rows(SOURCE, {mediaLibraryId: library.mediaLibraryId})
            .filter(row => row.statusId !== "MsoDisconnected")
            .map(row => row.mediaSourceId)
        const known = text(mediaFileId) ? one(FILE, {mediaFileId: text(mediaFileId)}) : null
        const isOwn = known && ids.includes(known.mediaSourceId)
        const wanted = text(term).trim() || (isOwn ? names.nameOf(known.path) : "")
        if (!ids.length || !wanted) return {fileList: []}
        const query = ofSources(ids, {statusId: "MfilPresent", fileRoleEnumId: "MfrContent"})
            .condition(ec.entity.conditionFactory.makeCondition("path", "contains", wanted).ignoreCase())
            .orderBy("path,mediaFileId")
        return {
            fileList: listOf(query, 30).map(({mediaFileId, path, contentTag, statusId}) => ({
                mediaFileId,
                path,
                contentTag,
                statusId
            }))
        }
    })
}
// How many files of these sources wait for an answer, for a page of many libraries: without the ones that are the same, which harm nothing
function counts(sources, library) {
    const ids = sources.map(row => row.mediaSourceId)
    const count = query => (ids.length ? query(ids).count() : 0)
    return {
        missingCount: count(missingQuery),
        unclearCount: count(unclearQuery) + (ids.length ? books.doubted(library).length : 0),
        // albums that may be audiobooks (find#PossibleAudiobooks)
        audiobookCount: ids.length ? audiobooks.doubted(library).size : 0,
        unreadableCount:
            count(unreadableQuery) +
            sources.reduce((sum, {scanProblems}) => sum + (scanProblems ? JSON.parse(scanProblems).length : 0), 0)
    }
}
const MOST_FILES = 1000
// The places of the files that a page showed, whose libraries the user manages
function shownPlaces(shownList) {
    const ids = unique(Array.from(shownList || [], row => text(row.mediaFileId)).filter(Boolean))
    if (ids.length > MOST_FILES) denied("TOO_MANY", ec.resource.expand("Choose ${count} at the most", "", {count: MOST_FILES}))
    const sourceIds = readIn(FILE, "mediaFileId", ids).map(file => file.mediaSourceId)
    if (!sourceIds.length) missing()
    const places = readIn(SOURCE, "mediaSourceId", sourceIds).map(source => catalog.placeOf(source))
    for (const mediaLibraryId of unique(places.map(place => place.source.mediaLibraryId))) libraryFor(mediaLibraryId, MANAGE)
    return places
}
// keep#MediaProblems: files whose problem is left as it is, until their state changes. One that nobody says what it was is a new one
function keep({shownList}) {
    shownPlaces(shownList)
    const isUnclear = file =>
        file.statusId === "MfilPresent" && (file.workStepEnumId === "MwsUnclear" || albums.isAskedSong(file))
    return asSystem(() => {
        const {files, changedCount} = asShown(shownList)
        for (const file of files.filter(file => !isUnclear(file))) file.setAll({keptDate: now()}).update()
        for (const [mediaSourceId, some] of groupBy(files.filter(isUnclear), file => file.mediaSourceId))
            asNew(catalog.placeOf(one(SOURCE, {mediaSourceId})), some)
        return {keptCount: files.length, changedCount}
    })
}
function asNew(place, all) {
    // a song is on an album of its own then, or on one that nobody else is shown
    albums.sayAlbum(all, false)
    const files = all.filter(file => !file.mediaEditionId)
    if (!files.length) return
    for (const file of files) file.setAll(moves.ANSWERED).update()
    // in this transaction, whose change of the files no other sees yet
    const ids = files.map(file => file.mediaFileId)
    grouping.group(place, {ids, isInside: true})
}
// settle#MediaFile: a file is one that the library had and that is gone (knownMediaFileId), whose item it is from now on with all that people did with it; or
// it is a new one. With no mediaFileId one answer for all of shownList: of those in the place of a photo each is that one, edited (isSame), or a new one, and of songs each
// is on the album that others are shown (isSame), or on one that they are not
function settle({mediaFileId, knownMediaFileId, shownList, isSame}) {
    if (!text(mediaFileId)) return settleReplaced(shownList, isSame)
    const {file, edition, item} = fileFor(mediaFileId)
    const source = one(SOURCE, {mediaSourceId: file.mediaSourceId})
    const library = libraryFor(source.mediaLibraryId, MANAGE)
    if (file.statusId !== "MfilPresent") denied("FILE_MISSING", L("That file is not there now"))
    const known = text(knownMediaFileId) ? fileFor(knownMediaFileId) : null
    return asSystem(() => {
        const place = catalog.placeOf(source)
        mustBeAsShown(shownList)
        if (known) {
            const isOfLibrary = one(SOURCE, {mediaSourceId: known.file.mediaSourceId}).mediaLibraryId === library.mediaLibraryId
            if (!isOfLibrary || !known.edition || known.file.mediaFileId === file.mediaFileId) missing()
            const isThere = catalog.hasPlace(known.file) && catalog.fileThere(placesOf().locationOf(known.file))
            if (isThere) denied("FILE_THERE", L("That file is where it was, so this is another one"))
            const isOther = !!item && item.mediaItemId !== known.item.mediaItemId
            if (isOther && filesOf([item]).length > 1) denied("ITEM_HAS_MORE", L("It has other files too. Join the two instead"))
            // what people did with it since goes along
            if (isOther) catalog.mergeItem(item.mediaItemId, known.item.mediaItemId)
            const itsOwn = rowsIn(FILE, "mediaFileId", [file.mediaFileId])[0]
            moves.take(rowsIn(FILE, "mediaFileId", [known.file.mediaFileId])[0], itsOwn, {isEdit: !isAlike(known.file, itsOwn)})
            if (edition && edition.mediaEditionId !== known.edition.mediaEditionId) {
                if (!rows(FILE, {mediaEditionId: edition.mediaEditionId}).length)
                    catalog.movePlaces(edition.mediaEditionId, known.edition.mediaEditionId)
                grouping.dropEmpty(rowsIn(EDITION, "mediaEditionId", [edition.mediaEditionId])[0])
            }
            const kept = one(FILE, {mediaFileId: known.file.mediaFileId})
            if (kept.statusId === "MfilLeftOut") kept.setAll({statusId: "MfilPresent"}).update()
            catalog.settleItems([known.item.mediaItemId], {isBack: true})
            return {mediaItemId: known.item.mediaItemId}
        }
        if (file.workStepEnumId !== "MwsUnclear" && !albums.isAskedSong(file)) return {mediaItemId: item?.mediaItemId || null}
        asNew(place, [file])
        const made = one(FILE, {mediaFileId: file.mediaFileId})
        return {mediaItemId: made.mediaEditionId ? one(EDITION, {mediaEditionId: made.mediaEditionId}).mediaItemId : null}
    })
}
// What a page showed, and nothing that came in its place since: that stays asked (changedCount)
function settleReplaced(shownList, isSame) {
    if (isSame == null) denied("ANSWER_REQUIRED", L("Say whether they are the same, or new ones"))
    const places = shownPlaces(shownList)
    const albumIds = isSame ? albumsFor(shownList) : []
    return asSystem(() => {
        const {files, changedCount} = asShown(shownList)
        const bySource = groupBy(files, file => file.mediaSourceId)
        let settledCount = 0
        for (const place of places) {
            // those that nobody answered meanwhile
            const its = bySource.get(place.source.mediaSourceId) || []
            settledCount += albums.sayAlbum(its, !!isSame, albumIds)
            const open = its.filter(file => moves.isBare(file) && file.workStepEnumId === "MwsUnclear" && moves.insteadOf(file))
            if (isSame) settledCount += moves.edited(place, open, true)
            else if (open.length) {
                asNew(place, open)
                settledCount += open.length
            }
        }
        return {settledCount, changedCount}
    })
}
// The albums that songs of these files may come into, once the user may add to each of them: by the rule of a guest, as with a playlist
function albumsFor(shownList) {
    const ids = Array.from(shownList || [], row => text(row.mediaFileId)).filter(Boolean)
    const asked = readIn(FILE, "mediaFileId", ids).filter(albums.isAskedSong)
    const albumIds = unique(asked.map(file => albums.saidOf(file)?.albumId).filter(Boolean))
    if (!albumIds.length) return []
    const [why] = keptAlbums(albumIds, reader()).values()
    if (why) denied("PERMISSION_DENIED", why)
    return albumIds
}
// Whether two rows are known to have one content
const isAlike = (left, right) =>
    (left.contentTag === right.contentTag && catalog.namesContent(left.contentTag)) ||
    (!!left.quickTag && left.quickTag === right.quickTag)

;({problems, libraryFiles, counts, keep, settle})
