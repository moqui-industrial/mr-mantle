// Audiobooks (mr-home plan/design-media.md §4, §6, §7; MediaAudiobookServices.xml): one with its parts, chapters and the user's place as a player takes them, all that the user has, and
// what in a library of music may be one. An audiobook is an edition (MetAudiobook) of a book: a file .m4b, or in a library of books any sound file with those of its folder and
// title (MediaGrouping.js addPart). In a library of music or of everything a folder of songs stays music, and is asked about where its genre or its length says a book
// (doubted): who manages the library says which it is.
//
// The place of a person is in a file, so all depends on the parts, in the order of partNum, and on their lengths. What the header of a file says of its length may be wrong (an MP3
// without a count of its frames), so the media helper measures the parts as the book is opened, once for each content (measure): MediaFile.streamsSaid has
// what it said, with the contentTag that it was of. Without a helper the header's lengths stand, and isMeasured is false.
//
// The structureTag of the edition is of the parts and their lengths. It is kept here, as the book is opened: a place that was saved with another one is of
// a book that changed since. Whose book it is, is the condition of each find (MediaScope.js). CC0 plus patent grant.
const {find, json, rows, text, unique, yes} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {call, denied} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const media = ec.resource.script("component://mr-mantle/service/mantle/media/MediaAccess.js")
const scope = ec.resource.script("component://mr-mantle/service/mantle/media/MediaScope.js")
const catalog = ec.resource.script("component://mr-mantle/service/mantle/media/MediaCatalog.js")
const names = ec.resource.script("component://mr-mantle/service/mantle/media/MediaNames.js")
const {revisionOf} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaBytes.js")
const {conditionOf} = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const {M, ITEM, EDITION, FILE, LIBRARY, SOURCE, readIn, heldOf} = catalog
const [CHAPTER, CREATOR, LINK] = [M + "MediaChapter", M + "MediaCreator", M + "MediaItemCreator"]
const [BOOK, ALBUM, TRACK, SPOKEN] = ["MitBook", "MitMusicAlbum", "MitTrack", "MetAudiobook"]
const MOST_BOOKS = 500
// the helper is asked for so long as a book is opened; the parts that are left are measured the next time
const MEASURE_MS = 3000
const L = words => ec.l10n.localize(words)
const missing = () => denied("RECORD_UNAVAILABLE", L("That is not available"))
const number = value => (value == null ? null : Number(String(value)))

// ----- parts and chapters -----
// The parts of an edition in their order: {file, durationMs, offsetMs (where it begins in the whole), isMeasured, chapters}
function partsOf({mediaEditionId}) {
    const byFile = Map.groupBy(rows(CHAPTER, {mediaEditionId}), row => row.mediaFileId)
    const files = rows(FILE, {mediaEditionId, fileRoleEnumId: "MfrContent"})
    files.sort((left, right) => (number(left.partNum) || 0) - (number(right.partNum) || 0) || (left.path < right.path ? -1 : 1))
    const parts = files.map(file => {
        const chapters = (byFile.get(file.mediaFileId) || []).sort((left, right) => number(left.startMs) - number(right.startMs))
        const said = json(file.streamsSaid)
        const isMeasured = !!said && said.contentTag === file.contentTag && said.durationMs > 0
        const durationMs = isMeasured ? said.durationMs : Math.max(0, ...chapters.map(row => number(row.endMs) || 0))
        return {file, durationMs, isMeasured, chapters}
    })
    let offsetMs = 0
    return parts.map(part => ({...part, offsetMs: (offsetMs += part.durationMs) - part.durationMs}))
}
// A part without chapters of its own has one, which is all of it (MediaDetails.js keepChapters)
const hasOwn = ({chapters}) => chapters.length > 1 || number(chapters[0]?.startMs) > 0
// {chapterSourceCode, chapterList}: of the files, else the parts as chapters, else none. Parts that all have one title have none as chapters
function chaptersOf(parts) {
    const chapterSourceCode = parts.some(hasOwn) ? "file" : parts.length > 1 ? "parts" : "none"
    const all =
        chapterSourceCode === "none"
            ? []
            : parts.flatMap(({file, chapters, offsetMs}) => {
                  const own = chapters.length ? chapters : [{title: null, startMs: 0}]
                  return own.map(({title, startMs}) => ({
                      title,
                      mediaFileId: file.mediaFileId,
                      startMs: number(startMs),
                      offsetMs
                  }))
              })
    const isNamed = chapterSourceCode === "file" || unique(all.map(({title}) => title)).length > 1
    const end = parts.reduce((sum, part) => sum + part.durationMs, 0)
    const wholeMs = chapter => (chapter ? chapter.offsetMs + chapter.startMs : end)
    const chapterList = all.map((chapter, index) => ({
        chapterNum: index + 1,
        title: (isNamed && chapter.title) || null,
        mediaFileId: chapter.mediaFileId,
        startMs: chapter.startMs,
        wholeMs: wholeMs(chapter),
        durationMs: Math.max(0, wholeMs(all[index + 1]) - wholeMs(chapter))
    }))
    return {chapterSourceCode, chapterList}
}
// The lengths of parts that no helper measured yet, for a while. No helper, or one that is busy: another time
function measure(parts) {
    const until = Date.now() + MEASURE_MS
    const formats = ec.resource.script("component://mr-mantle/service/mantle/media/MediaFormats.js")
    const times = ec.resource.script("component://mr-mantle/service/mantle/media/MediaTimes.js")
    const places = new Map()
    let isNew = false
    for (const {file, isMeasured} of parts) {
        if (Date.now() > until) break
        if (isMeasured || file.statusId !== "MfilPresent") continue
        const {mediaSourceId, mediaFileId, contentTag} = file
        if (!places.has(mediaSourceId)) places.set(mediaSourceId, catalog.placeOf(rows(SOURCE, {mediaSourceId})[0]))
        const place = places.get(mediaSourceId)
        if (!catalog.isAsKnown(place, file)) continue
        const out = times.ask("probe#Media", place, file)
        if (["notAvailable", ...times.NOT_NOW].includes(out.reasonCode)) break
        const said = out.durationMs ? json(formats.saidOf(out)) : null
        if (!said) continue
        catalog.apart(() => {
            const [held] = Array.from(find(FILE, {mediaFileId}).forUpdate(true).list())
            if (held?.contentTag === contentTag)
                held.setAll({streamsSaid: JSON.stringify({...said, durationMs: number(out.durationMs), contentTag})}).update()
        })
        isNew = true
    }
    return isNew
}
// What the edition says of its parts, once they are another
function settleEdition(edition, parts) {
    const durationMs = parts.reduce((sum, part) => sum + part.durationMs, 0)
    // to the second: two that measure one file may differ by less
    const lengths = parts.map(part => Math.round(part.durationMs / 1000))
    const structureTag = catalog.digest(["audiobook", ...lengths].join("\n"))
    if (edition.structureTag === structureTag && number(edition.durationMs) === durationMs) return edition
    const {mediaEditionId} = edition
    catalog.apart(() => {
        const [held] = Array.from(find(EDITION, {mediaEditionId}).forUpdate(true).list())
        if (held) catalog.write(held, {durationMs, structureTag})
    })
    return rows(EDITION, {mediaEditionId})[0] || missing()
}

// ----- which -----
// The audiobooks that the user sees, of a library, those with a mark of theirs, and by words in the title or in the name of who wrote or reads it: {ask, narrow(query)}, or null for nobody
function listOf({mediaLibraryId, isFavorite, search} = {}) {
    const ask = media.reader()
    if (!ask) return null
    const closed = Array.from(ask.libraries().values(), ({row}) => row).filter(row => row.closedDate)
    const wheres = [
        {itemTypeEnumId: BOOK, removedDate: null},
        {_exists: EDITION, _on: {mediaItemId: "mediaItemId"}, _where: {editionTypeEnumId: SPOKEN}}
    ]
    if (closed.length) wheres.push({mediaLibraryId: closed.map(row => row.mediaLibraryId), _comp: "not-in"})
    if (text(mediaLibraryId)) wheres.push({mediaLibraryId: text(mediaLibraryId)})
    if (yes(isFavorite))
        wheres.push({
            _exists: M + "MediaItemUser",
            _on: {mediaItemId: "mediaItemId"},
            _where: {userId: ec.user.userId, isFavorite: "Y"}
        })
    const conditions = [scope.condition("MediaItem", ask), conditionOf({_list: wheres})]
    if (text(search)) conditions.push(searched(text(search)))
    return {ask, narrow: query => conditions.reduce((found, condition) => found.condition(condition), query)}
}
function searched(words) {
    const factory = ec.entity.conditionFactory
    const either = (...fields) => {
        const parts = [factory.makeContains(fields[0], words), factory.makeContains(fields[1], names.plain(words))].filter(
            Boolean
        )
        return factory.makeCondition(parts, "or")
    }
    const named = factory.makeConditionExists(CREATOR, {mediaCreatorId: "mediaCreatorId"}, either("creatorName", "sortName"))
    return factory.makeCondition(
        [either("title", "sortTitle"), factory.makeConditionExists(LINK, {mediaItemId: "mediaItemId"}, named)],
        "or"
    )
}
// {authorList, narratorList} of books, by their names
function makersOf(ids) {
    const links = readIn(LINK, "mediaItemId", ids)
    const nameOf = new Map(
        readIn(
            CREATOR,
            "mediaCreatorId",
            links.map(link => link.mediaCreatorId)
        ).map(row => [row.mediaCreatorId, row.creatorName])
    )
    links.sort((left, right) => (number(left.sequenceNum) || 0) - (number(right.sequenceNum) || 0))
    const of = (mediaItemId, role) =>
        links
            .filter(link => link.mediaItemId === mediaItemId && link.roleEnumId === role)
            .map(link => nameOf.get(link.mediaCreatorId))
            .filter(Boolean)
    return id => ({authorList: unique(of(id, "McroAuthor")), narratorList: unique(of(id, "McroNarrator"))})
}
// Books as a page shows them, each with its audiobook
function shown(items, ask) {
    const {coversOf} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaMusic.js")
    const ids = items.map(item => item.mediaItemId)
    const coverOf = coversOf(items, ask)
    const makersIn = makersOf(ids)
    const marks = readIn(M + "MediaItemUser", "mediaItemId", ids, {userId: ec.user.userId, isFavorite: "Y"})
    const editions = readIn(EDITION, "mediaItemId", ids, {editionTypeEnumId: SPOKEN})
    return items.map(item => {
        const {mediaItemId} = item
        const edition = editions.find(row => row.mediaItemId === mediaItemId)
        return {
            mediaItemId,
            mediaEditionId: edition.mediaEditionId,
            title: item.title,
            ...makersIn(mediaItemId),
            releaseYear: number(item.releaseYear),
            durationMs: number(edition.durationMs) || null,
            coverFile: coverOf(item),
            placeholder: item.placeholder ?? null,
            isFavorite: marks.some(row => row.mediaItemId === mediaItemId),
            isMissing: !!item.missingDate,
            addedDate: item.addedDate ?? null
        }
    })
}
// find#MediaAudiobooks
function list({orderBy, from, count, ...parameters}) {
    const found = listOf(parameters)
    if (!found) return {audiobookList: [], itemCount: 0}
    const query = found
        .narrow(find(ITEM))
        .orderBy(text(orderBy) === "added" ? "-addedDate,mediaItemId" : "sortTitle,title,mediaItemId")
    const offset = Math.max(0, Math.floor(Number(from) || 0))
    const limit = Math.min(MOST_BOOKS, Math.max(1, Math.floor(Number(count) || 100)))
    const itemCount = offset ? null : Number(query.count())
    const items = itemCount === 0 ? [] : Array.from(query.offset(offset).limit(limit).list())
    return {audiobookList: shown(items, found.ask), itemCount}
}

// ----- one -----
// By its item, its edition or a file of it: {item, edition, ask}, for who sees it
function audiobookFor({mediaItemId, mediaEditionId, mediaFileId}) {
    const [file] = text(mediaFileId) ? readIn(FILE, "mediaFileId", [text(mediaFileId)], {fileRoleEnumId: "MfrContent"}) : []
    const editionId = text(mediaFileId) ? file?.mediaEditionId : text(mediaEditionId)
    const by = editionId ? ["mediaEditionId", editionId] : ["mediaItemId", text(mediaItemId)]
    const editions = by[1] ? readIn(EDITION, by[0], [by[1]], {editionTypeEnumId: SPOKEN}) : []
    editions.sort((left, right) => (number(left.sequenceNum) || 0) - (number(right.sequenceNum) || 0))
    const [edition] = editions
    const found = edition ? listOf() : null
    const item = found ? found.narrow(find(ITEM, {mediaItemId: edition.mediaItemId})).one() : null
    return item ? {item, edition, ask: found.ask} : missing()
}
// open#MediaAudiobook: all that a player and a page of one need, before anything of it is loaded
function open(parameters) {
    const {item, edition: known, ask} = audiobookFor(parameters)
    let parts = partsOf(known)
    if (catalog.asSystem(() => measure(parts))) parts = partsOf(known)
    const edition = catalog.asSystem(() => settleEdition(known, parts))
    const {mediaEditionId, structureTag} = edition
    const {progress, revision} = call("mantle.media.MediaProgressServices.open#MediaProgress", {mediaEditionId})
    const grants = ask.files(parts.map(part => part.file))
    const isTheirs = ({file}) => (grants.get(file.mediaFileId) || media.NOTHING).level > 0
    const {chapterSourceCode, chapterList} = chaptersOf(parts)
    const [row] = shown([item], ask)
    return {
        audiobook: {...row, mediaEditionId, structureTag, chapterSourceCode, isMeasured: parts.every(part => part.isMeasured)},
        partList: parts.map((part, index) => ({
            mediaFileId: part.file.mediaFileId,
            partNum: index + 1,
            title: (!hasOwn(part) && chapterList.find(chapter => chapter.mediaFileId === part.file.mediaFileId)?.title) || null,
            offsetMs: part.offsetMs,
            durationMs: part.durationMs,
            isMeasured: part.isMeasured,
            contentType: part.file.contentType ?? null,
            revision: revisionOf(part.file),
            isThere: isTheirs(part) && part.file.statusId === "MfilPresent" && part.file.workStepEnumId !== "MwsUnreadable"
        })),
        chapterList,
        progress: progress ?? null,
        revision,
        place: progress?.hasPlace ? placeIn(progress, parts) : null
    }
}
// Where a place is in the book as it is now. In one that changed since the same part is looked for; of one that is gone only how far the person was is known (isFound: false)
function placeIn({mediaFileId, offsetMs, fraction, isChanged, chapterNum, chapterTitle}, parts) {
    const part = parts.find(({file}) => file.mediaFileId === mediaFileId)
    if (!part) return {isFound: false, isChanged: true, mediaFileId: null, offsetMs: null, wholeMs: null, fraction}
    const at = part.durationMs ? Math.min(offsetMs, part.durationMs) : offsetMs
    return {isFound: true, isChanged, mediaFileId, offsetMs: at, wholeMs: part.offsetMs + at, fraction, chapterNum, chapterTitle}
}

// ----- music that may be a book -----
// What the genre of an audiobook is in several languages, without accents
const GENRE = /audio ?(book|livre|libro|knih)|livres? audio|hor(buch|spiel)|luisterboek|ljudbok|lydbog|lydbok|spoken word|speech/
// Every song of it is this long on the average, and there are two at least: no album is, but a mix or a symphony may be
const LONG_MS = 20 * 60000
const MOST_DOUBTS = 500
const isOpen = album => album.itemTypeEnumId === ALBUM && !album.removedDate && !heldOf(album).has("kind")
// The albums of a library that nobody spoke of yet and that may be audiobooks: a map of the id to "genre" or "long". Read anew each time, so that no question outlives its reason
function doubted({mediaLibraryId, mediaKindEnumId, closedDate}) {
    if (closedDate || !["MlkMusic", "MlkMixed"].includes(mediaKindEnumId)) return new Map()
    const tags = rows(M + "MediaTag", {mediaLibraryId, tagTypeEnumId: "MttGenre"}).filter(row =>
        GENRE.test(names.plain(row.tagName))
    )
    const songs = () =>
        find(ITEM, {mediaLibraryId, itemTypeEnumId: TRACK, removedDate: null}).condition("parentItemId", "is-not-null", null)
    const albumsOf = query =>
        Array.from(query.selectField("parentItemId").distinct(true).limit(MOST_DOUBTS).list(), row => row.parentItemId)
    const spoken = tags.length
        ? albumsOf(
              songs().condition(
                  conditionOf({
                      _exists: M + "MediaItemTag",
                      _on: {mediaItemId: "mediaItemId"},
                      _where: {mediaTagId: tags.map(row => row.mediaTagId)}
                  })
              )
          )
        : []
    const long = albumsOf(songs().condition("durationMs", "greater-equals", LONG_MS)).filter(id => !spoken.includes(id))
    const counts = long.length
        ? find(M + "MediaTrackCount", {itemTypeEnumId: TRACK, removedDate: null})
              .condition("parentItemId", "in", long)
              .selectField("parentItemId,trackCount,lengthMs")
              .list()
        : []
    const isLong = row => Number(row.trackCount) > 1 && number(row.lengthMs) >= LONG_MS * Number(row.trackCount)
    const reasons = new Map(spoken.map(id => [id, "genre"]))
    for (const row of counts) if (isLong(row)) reasons.set(row.parentItemId, "long")
    const open = new Set(
        readIn(ITEM, "mediaItemId", Array.from(reasons.keys()))
            .filter(isOpen)
            .map(row => row.mediaItemId)
    )
    return new Map(Array.from(reasons).filter(([id]) => open.has(id)))
}
const contentsOf = mediaItemIds =>
    readIn(
        FILE,
        "mediaEditionId",
        readIn(EDITION, "mediaItemId", mediaItemIds).map(row => row.mediaEditionId),
        {fileRoleEnumId: "MfrContent"}
    )
const libraryOf = mediaLibraryId =>
    ec.resource.script("component://mr-mantle/service/mantle/media/MediaLibraries.js").libraryFor(mediaLibraryId, media.MANAGE)
// find#PossibleAudiobooks: for who manages the library
function possible({mediaLibraryId, limit}) {
    const library = libraryOf(mediaLibraryId)
    const most = Math.min(Math.max(1, Math.floor(Number(limit) || 100)), MOST_DOUBTS)
    return catalog.asSystem(() => {
        const reasons = doubted(library)
        const albums = readIn(ITEM, "mediaItemId", Array.from(reasons.keys()))
            .sort((left, right) => (left.sortTitle || "").localeCompare(right.sortTitle || ""))
            .slice(0, most)
        const songs = readIn(
            ITEM,
            "parentItemId",
            albums.map(album => album.mediaItemId),
            {itemTypeEnumId: TRACK}
        ).filter(song => !song.removedDate)
        const albumList = albums.map(({mediaItemId, title}) => {
            const own = songs.filter(song => song.parentItemId === mediaItemId)
            const [first] = own.length ? contentsOf([own[0].mediaItemId]) : []
            return {
                mediaItemId,
                title,
                trackCount: own.length,
                durationMs: own.reduce((sum, song) => sum + (number(song.durationMs) || 0), 0),
                path: first ? names.folderOf(first.path) : null,
                reasonCode: reasons.get(mediaItemId)
            }
        })
        return {albumList, itemCount: reasons.size}
    })
}
// settle#PossibleAudiobooks: each of these albums of the library is a book, or is music, and nobody is asked of it again
function settle({mediaLibraryId, mediaItemIdList, isBook}) {
    const library = libraryOf(mediaLibraryId)
    if (isBook == null) denied("ANSWER_REQUIRED", L("Say whether they are audiobooks"))
    const ids = unique(Array.from(mediaItemIdList || [], text).filter(Boolean))
    if (!ids.length) denied("ITEM_REQUIRED", L("Choose something first"))
    return catalog.asSystem(() => {
        find(LIBRARY, {mediaLibraryId: library.mediaLibraryId}).forNoKeyUpdate(true).one()
        const albums = library.closedDate
            ? []
            : readIn(ITEM, "mediaItemId", ids, {mediaLibraryId: library.mediaLibraryId}).filter(isOpen)
        const settled = albums.filter(album => {
            if (yes(isBook)) return makeBook(album)
            catalog.write(album, {heldFields: catalog.holding(album, "kind")})
            return true
        })
        return {settledCount: settled.length, changedCount: ids.length - settled.length}
    })
}
// An album is the book from now on, with its shares, its favorites and its places in collections: who had the songs by it has the parts. The songs are no items any more, and so in no
// playlist. False for one without a file
function makeBook(album) {
    const grouping = ec.resource.script("component://mr-mantle/service/mantle/media/MediaGrouping.js")
    const {mediaItemId} = album
    // one that was removed stays so, and is no part
    const [songs, removed] = [false, true].map(isGone =>
        rows(ITEM, {parentItemId: mediaItemId}).filter(row => !!row.removedDate === isGone)
    )
    const songIds = songs.map(song => song.mediaItemId)
    const files = contentsOf(songIds)
    if (!files.length) return false
    const nameOfAll = (entityName, key, field, ids) => unique(readIn(M + entityName, key, unique(ids)).map(row => row[field]))
    const linksIn = (ids, roleEnumId) => readIn(LINK, "mediaItemId", ids, {roleEnumId}).map(link => link.mediaCreatorId)
    const ofAlbum = linksIn([mediaItemId], "McroAlbumArtist")
    const authors = nameOfAll(
        "MediaCreator",
        "mediaCreatorId",
        "creatorName",
        ofAlbum.length ? ofAlbum : linksIn(songIds.slice(0, 1), "McroArtist")
    )
    const tagIds = readIn(M + "MediaItemTag", "mediaItemId", songIds).map(link => link.mediaTagId)
    const genres = nameOfAll("MediaTag", "mediaTagId", "tagName", tagIds)
    const titles = new Map(
        readIn(EDITION, "mediaItemId", songIds).map(row => [
            row.mediaEditionId,
            songs.find(song => song.mediaItemId === row.mediaItemId)
        ])
    )

    const [own] = rows(EDITION, {mediaItemId})
    const edition = own || catalog.make(EDITION, {mediaItemId, sequenceNum: 1, editionTypeEnumId: SPOKEN})
    const {mediaEditionId} = edition
    catalog.write(edition, {editionTypeEnumId: SPOKEN})
    for (const file of files) {
        const {title, durationMs} = titles.get(file.mediaEditionId)
        const {mediaFileId} = file
        // its file is read again, for the chapters in it; until then the part is one
        file.setAll({mediaEditionId, ...catalog.withWork("MwsDetails")}).update()
        ec.entity
            .makeValue(CHAPTER)
            .setAll({
                mediaEditionId,
                chapterSeqId: mediaFileId + "_0001",
                title,
                depth: 1,
                mediaFileId,
                startMs: 0,
                endMs: number(durationMs) || 0
            })
            .create()
    }
    grouping.orderParts(mediaEditionId)
    // a scan finds it by the folder and the title. One of several folders is not theirs to say
    const isOneFolder = unique(files.map(file => grouping.albumFolder(file.path))).length === 1
    const values = isOneFolder
        ? {groupKey: grouping.bookKey(files[0].path, album.title)}
        : {groupKey: null, heldFields: catalog.holding(album, "editions")}
    catalog.write(album, {itemTypeEnumId: BOOK, ...values})
    const [book] = rows(ITEM, {mediaItemId})
    grouping.setCreators(book, "McroAuthor", authors)
    grouping.setCreators(book, "McroAlbumArtist", [])
    grouping.setTags(book, "MttGenre", genres)
    for (const song of removed) song.setAll({parentItemId: null}).update()
    catalog.dropItems(songIds)
    catalog.settleItems([mediaItemId])
    settleEdition(rows(EDITION, {mediaEditionId})[0], partsOf({mediaEditionId}))
    return true
}

;({list, open, possible, settle, doubted})
