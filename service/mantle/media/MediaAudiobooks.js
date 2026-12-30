// Audiobooks (mr-home plan/design-media.md §4, §6, §7; MediaAudiobookServices.xml): one with its parts, chapters and the user's place as a player takes them, all that the user has, and
// what in a library of music may be one. An audiobook is an edition (MetAudiobook) of a book: a file .m4b, or in a library of books any sound file with those of its folder and
// title (MediaGrouping.js addPart). In a library of music or of everything a folder of songs stays music, and is asked about where its genre or its length says a book
// (doubted): who manages the library says which it is (MediaAudiobookTurns.js).
//
// The place of a person is in a file, so all depends on the parts, in the order of partNum, and on their lengths. What the header of a file says of its length may be wrong (an MP3
// without a count of its frames), so the media helper measures the parts as the book is opened, once for each content (measure): MediaFile.streamsSaid has
// what it said, with the contentTag that it was of. Without a helper the header's lengths stand, and isMeasured is false.
//
// The structureTag of the edition is of the parts in their order and what is in them, not of their lengths, which may be measured later. It is kept here, as the book is opened: a place that was
// saved with another one is of a book that changed since. Whose book it is, is the condition of each find (MediaScope.js). CC0 plus patent grant.
const {find, json, rows, text, unique, yes} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {call, denied} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const media = ec.resource.script("component://mr-mantle/service/mantle/media/MediaAccess.js")
const scope = ec.resource.script("component://mr-mantle/service/mantle/media/MediaScope.js")
const catalog = ec.resource.script("component://mr-mantle/service/mantle/media/MediaCatalog.js")
const names = ec.resource.script("component://mr-mantle/service/mantle/media/MediaNames.js")
const {revisionOf, isPlayed} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaBytes.js")
const {conditionOf} = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const {M, ITEM, EDITION, FILE, LIBRARY, SOURCE, readIn, heldOf} = catalog
const [CHAPTER, CREATOR, LINK] = [M + "MediaChapter", M + "MediaCreator", M + "MediaItemCreator"]
const [BOOK, ALBUM, TRACK, SPOKEN] = ["MitBook", "MitMusicAlbum", "MitTrack", "MetAudiobook"]
const MOST_BOOKS = 500
// the helper is asked for so long as a book is opened; the parts that are left are measured the next time
const MEASURE_MS = 3000
const mine = () => ec.resource.script("component://mr-mantle/service/mantle/media/MediaProgress.js").mine()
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
        return {file, durationMs, isMeasured, isUncounted: isMeasured && !!said.isUncounted, chapters}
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
// The lengths of parts that no helper measured yet, for a while. No helper, or one that is busy: another time. theirs: the person's, whose part is first, and is measured again when that is past
// its length
const isPast = ({mediaFileId, offsetMs}, {file, durationMs}) => file.mediaFileId === mediaFileId && offsetMs > durationMs
function measure(parts, theirs) {
    const until = Date.now() + MEASURE_MS
    const formats = ec.resource.script("component://mr-mantle/service/mantle/media/MediaFormats.js")
    const times = ec.resource.script("component://mr-mantle/service/mantle/media/MediaTimes.js")
    const places = new Map()
    let isNew = false
    const isTheirs = part => Number(part.file.mediaFileId === theirs?.mediaFileId)
    for (const part of parts.toSorted((left, right) => isTheirs(right) - isTheirs(left))) {
        const {file, durationMs} = part
        if (Date.now() > until) break
        if ((part.isMeasured && !(theirs && isPast(theirs, part))) || file.statusId !== "MfilPresent") continue
        const {mediaSourceId, mediaFileId, contentTag} = file
        if (!places.has(mediaSourceId)) places.set(mediaSourceId, catalog.placeOf(rows(SOURCE, {mediaSourceId})[0]))
        const place = places.get(mediaSourceId)
        if (!catalog.isAsKnown(place, file)) continue
        const out = times.ask("probe#Media", place, file)
        if (["notAvailable", ...times.NOT_NOW].includes(out.reasonCode)) break
        const said = out.durationMs ? json(formats.saidOf(out)) : null
        if (!said || isGuess(out)) continue
        const length = number(out.durationMs)
        // the helper counted what the header does not say, or not right (an MP3 without a count of its frames, or two in one file), and browsers go by the header
        const isUncounted = durationMs > 0 && Math.abs(durationMs - length) > length * 0.02
        catalog.apart(() => {
            const [held] = Array.from(find(FILE, {mediaFileId}).forUpdate(true).list())
            if (held?.contentTag === contentTag)
                held.setAll({streamsSaid: JSON.stringify({...said, durationMs: length, isUncounted, contentTag})}).update()
        })
        isNew = true
    }
    return isNew
}
// Of an MP3 or ADTS whose frames were too many to count in time the sound has no length, and that of the file is a guess
const isGuess = ({info}) =>
    ["mp3", "aac"].includes(info?.container) &&
    !Array.from(info.streams || []).some(stream => stream.kind === "audio" && stream.durationMs > 0)
// What the edition says of its parts, once they are another. Of the same files that were added again it is the same
function structureOf(parts) {
    const durationMs = parts.reduce((sum, part) => sum + part.durationMs, 0)
    const contents = parts.map(({file}) => file.quickTag || file.contentTag)
    return {durationMs, structureTag: catalog.digest(["audiobook", ...contents].join("\n"))}
}
function settleEdition(edition, parts) {
    const {durationMs, structureTag} = structureOf(parts)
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
    // no agent is told what the person likes
    if (yes(isFavorite) && !mine()) wheres.push({mediaItemId: []})
    else if (yes(isFavorite))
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
    const marks =
        ids.length && mine() ? readIn(M + "MediaItemUser", "mediaItemId", ids, {userId: ec.user.userId, isFavorite: "Y"}) : []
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
    const {mediaEditionId} = known
    // first, as the place is told by it whether the book is another
    catalog.asSystem(() => settleEdition(known, parts))
    const {progress, revision} = call("mantle.media.MediaProgressServices.open#MediaProgress", {mediaEditionId})
    if (catalog.asSystem(() => measure(parts, progress?.hasPlace ? progress : null))) parts = partsOf(known)
    const {structureTag} = catalog.asSystem(() => settleEdition(known, parts))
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
            isUncounted: part.isUncounted,
            isCopy: part.isUncounted || !isPlayed(part.file),
            mayDownload: isTheirs(part) && !!grants.get(part.file.mediaFileId).mayDownload,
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
// Where the marks of an audiobook are in all of it, as a function of one: {wholeMs, chapterNum, chapterTitle}, or {} where its part is gone
function timesIn(mediaEditionId) {
    const parts = partsOf({mediaEditionId})
    const {chapterList} = chaptersOf(parts)
    return ({mediaFileId, offsetMs, chapterTitle}) => {
        const part = parts.find(({file}) => file.mediaFileId === mediaFileId)
        if (!part || offsetMs == null) return {}
        const wholeMs = part.offsetMs + Number(offsetMs)
        const chapter = chapterList.findLast(row => row.wholeMs <= wholeMs)
        return {wholeMs, chapterNum: chapter?.chapterNum ?? null, chapterTitle: chapter?.title ?? chapterTitle ?? null}
    }
}
// Where a place is in the book as it is now. In one that changed since the same part is looked for; of one that is gone only how far the person was is known (isFound: false). A place
// past the length of its part, as that is known, is told as it is, and that the book is another: nobody goes on elsewhere for it
function placeIn({mediaFileId, offsetMs, fraction, isChanged, chapterNum, chapterTitle}, parts) {
    const part = parts.find(({file}) => file.mediaFileId === mediaFileId)
    if (!part) return {isFound: false, isChanged: true, mediaFileId: null, offsetMs: null, wholeMs: null, fraction}
    const isOver = part.durationMs > 0 && isPast({mediaFileId, offsetMs}, part)
    const wholeMs = part.offsetMs + (isOver ? part.durationMs : offsetMs)
    return {isFound: true, isChanged: isChanged || isOver, mediaFileId, offsetMs, wholeMs, fraction, chapterNum, chapterTitle}
}

// ----- music that may be a book -----
// What the genre of an audiobook is in several languages, without accents
const GENRE = /audio ?(book|livre|libro|knih)|livres? audio|hor(buch|spiel)|luisterboek|ljudbok|lydbog|lydbok|spoken word|speech/
// Every song of it is this long on the average, and there are two at least: no album is, but a mix or a symphony may be
const LONG_MS = 20 * 60000
const MOST_DOUBTS = 500
// Songs on albums of which nobody said yet what they are, in a find of songs
const ofOpen = () =>
    conditionOf({
        _exists: ITEM,
        _on: {parentItemId: "mediaItemId"},
        _where: {
            itemTypeEnumId: ALBUM,
            removedDate: null,
            _list: [{_join: "or", heldFields: null, _list: [{heldFields: "%kind%", _comp: "not-like"}]}]
        }
    })
// The albums of a library that nobody spoke of yet and that may be audiobooks: a map of the id to "genre" or "long". Read anew each time, so that no question outlives its reason
function doubted({mediaLibraryId, mediaKindEnumId, closedDate}) {
    if (closedDate || !["MlkMusic", "MlkMixed"].includes(mediaKindEnumId)) return new Map()
    const tags = rows(M + "MediaTag", {mediaLibraryId, tagTypeEnumId: "MttGenre"}).filter(row =>
        GENRE.test(names.plain(row.tagName))
    )
    // all that decides is in the finds, so that what was answered takes no place of the most
    const songs = entityName =>
        find(entityName, {mediaLibraryId, itemTypeEnumId: TRACK, removedDate: null})
            .condition(ofOpen())
            .selectField("parentItemId")
            .orderBy("parentItemId")
            .limit(MOST_DOUBTS)
    const spoken = tags.length
        ? songs(ITEM)
              .condition(
                  conditionOf({
                      _exists: M + "MediaItemTag",
                      _on: {mediaItemId: "mediaItemId"},
                      _where: {mediaTagId: tags.map(row => row.mediaTagId)}
                  })
              )
              .distinct(true)
              .list()
        : []
    const {makeCondition} = ec.entity.conditionFactory
    const long = songs(M + "MediaTrackCount")
        .havingCondition(makeCondition("trackCount", "greater", 1))
        .havingCondition(makeCondition("averageMs", "greater-equals", LONG_MS))
        .list()
    const idsIn = found => Array.from(found, row => row.parentItemId)
    return new Map(
        idsIn(long)
            .map(id => [id, "long"])
            .concat(idsIn(spoken).map(id => [id, "genre"]))
    )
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
;({list, open, possible, doubted, timesIn, partsOf, structureOf, contentsOf, libraryOf})
