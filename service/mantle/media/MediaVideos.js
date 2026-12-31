// The films, series and home videos that a person sees (mr-home plan/design-media.md §6, Video player; MediaVideoServices.xml): lists of them, one with its versions, sounds,
// subtitles and chapters, and what a player needs to play it. Whose they are is one condition of each find (MediaScope.js), and a count is of what the find has.
//
// An episode is an item with a series, a film any other of a library of videos whose name is no day, and all else is a home video. The versions of a film are
// editions of one item, with one place for all of them: the place of the main one (MetOriginal), whichever plays. What plays the browser says itself: it has
// what is in each file, and an address of the copy that would play instead (MediaBytes.js). CC0 plus patent grant.
const {find, one, text, toMillis, unique, yes} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {calendarDateText, denied} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const media = ec.resource.script("component://mr-mantle/service/mantle/media/MediaAccess.js")
const scope = ec.resource.script("component://mr-mantle/service/mantle/media/MediaScope.js")
const catalog = ec.resource.script("component://mr-mantle/service/mantle/media/MediaCatalog.js")
const bytes = ec.resource.script("component://mr-mantle/service/mantle/media/MediaBytes.js")
const formats = ec.resource.script("component://mr-mantle/service/mantle/media/MediaFormats.js")
const names = ec.resource.script("component://mr-mantle/service/mantle/media/MediaNames.js")
const languages = ec.resource.script("component://mr-mantle/service/mantle/media/MediaLanguages.js")
const progress = ec.resource.script("component://mr-mantle/service/mantle/media/MediaProgress.js")
const {conditionOf} = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const {mayTakeOf} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaItems.js")
const {M, ITEM, EDITION, FILE, LIBRARY, readIn, heldOf} = catalog
const [VIDEO, SERIES, MARK] = [M + "MediaVideoPlace", M + "MediaSeriesCount", M + "MediaItemUser"]
const MOST_ITEMS = 500
// of one series
const MOST_EPISODES = 2000
const L = words => ec.l10n.localize(words)
const missing = () => denied("RECORD_UNAVAILABLE", L("That is not available"))
const number = value => (value == null ? null : Number(value))
const either = (...parts) => ({_join: "or", _list: parts})
const FIELDS =
    "mediaItemId,mediaLibraryId,mediaSourceId,title,sortTitle,description,releaseYear,durationMs,height,takenDay,takenSourceEnumId,coverFileId,placeholder,addedByUserId," +
    "addedDate,missingDate,unreadableCount,heldFields,mediaKindEnumId,mediaSeriesId,groupText,sequenceText,sequenceNum,seriesName"

// ----- which -----
const isDated = {takenSourceEnumId: "MtsName"}
const isUndated = either({takenSourceEnumId: null}, {takenSourceEnumId: ["MtsName"], _comp: "not-in"})
const KINDS = {
    film: {mediaSeriesId: null, mediaKindEnumId: "MlkVideos", _list: [isUndated]},
    home: {mediaSeriesId: null, _list: [either({mediaKindEnumId: ["MlkVideos"], _comp: "not-in"}, isDated)]},
    episode: {mediaSeriesId: null, _comp: "is-not-null"}
}
const kindOf = row =>
    row.mediaSeriesId ? "episode" : row.mediaKindEnumId === "MlkVideos" && row.takenSourceEnumId !== "MtsName" ? "film" : "home"
const ORDERS = {
    title: "sortTitle,title,mediaItemId",
    year: "-releaseYear,sortTitle,title,mediaItemId",
    taken: "-takenDay,-takenLocal,mediaItemId",
    added: "-addedDate,mediaItemId"
}
// Videos of a library, with a mark of the user, and by words: {ask, narrow(query)}, or null for nobody
function listOf({mediaLibraryId, isFavorite, search, mediaItemIdList}, wordFields = ["title", "sortTitle"]) {
    const ask = media.reader()
    if (!ask) return null
    const closed = Array.from(ask.libraries().values())
        .filter(({row}) => row.closedDate)
        .map(({row}) => row.mediaLibraryId)
    const wheres = [{itemTypeEnumId: "MitVideo", removedDate: null}]
    if (closed.length) wheres.push({mediaLibraryId: closed, _comp: "not-in"})
    if (text(mediaLibraryId)) wheres.push({mediaLibraryId: text(mediaLibraryId)})
    if (mediaItemIdList) wheres.push({mediaItemId: Array.from(mediaItemIdList, text)})
    // which are the person's favorites no agent that works for them is told
    if (yes(isFavorite) && !progress.mine()) wheres.push({mediaItemId: []})
    else if (yes(isFavorite))
        wheres.push({_exists: MARK, _on: {mediaItemId: "mediaItemId"}, _where: {userId: ec.user.userId, isFavorite: "Y"}})
    const conditions = [scope.condition("MediaItem", ask), conditionOf({_list: wheres})]
    if (text(search)) {
        const factory = ec.entity.conditionFactory
        const [asTyped, asSorted] = wordFields
        const parts = [
            factory.makeContains(asTyped, text(search)),
            asSorted && factory.makeContains(asSorted, names.plain(text(search)))
        ].filter(Boolean)
        if (parts.length) conditions.push(factory.makeCondition(parts, "or"))
    }
    return {ask, narrow: query => conditions.reduce((found, condition) => found.condition(condition), query)}
}
function page(query, {from, count}) {
    const offset = Math.max(0, Math.floor(Number(from) || 0))
    const limit = Math.min(MOST_ITEMS, Math.max(1, Math.floor(Number(count) || 100)))
    const itemCount = offset ? null : Number(query.count())
    return {rows: itemCount === 0 ? [] : Array.from(query.offset(offset).limit(limit).list()), itemCount}
}

// ----- find#Videos, find#VideoSeries -----
function videos(parameters) {
    const list = listOf(parameters)
    if (!list) return {videoList: [], itemCount: 0}
    const kind = KINDS[text(parameters.kind)]
    const query = list.narrow(find(VIDEO)).selectField(FIELDS)
    if (kind) query.condition(conditionOf(kind))
    const {rows, itemCount} = page(query.orderBy(ORDERS[text(parameters.orderBy)] || ORDERS.title), parameters)
    return {videoList: shown(rows, list.ask), itemCount}
}
function series(parameters) {
    const list = listOf(parameters, ["seriesName"])
    if (!list) return {seriesList: [], itemCount: 0}
    const query = list.narrow(find(SERIES)).selectField("mediaSeriesId,seriesName,mediaLibraryId,itemCount,lastAddedDate")
    const isByAdded = text(parameters.orderBy) === "added"
    const {rows, itemCount} = page(
        query.orderBy(isByAdded ? "-lastAddedDate,mediaSeriesId" : "seriesName,mediaSeriesId"),
        parameters
    )
    const episodes = Map.groupBy(
        episodesOf(
            rows.map(row => row.mediaSeriesId),
            list.ask
        ),
        row => row.mediaSeriesId
    )
    // the first one there stands for its series, with its poster or a picture of it
    const firsts = rows.map(row => (episodes.get(row.mediaSeriesId) || [])[0]).filter(Boolean)
    const pictures = new Map(shown(firsts, list.ask).map(one => [one.mediaSeriesId, one]))
    const libraries = list.ask.libraries()
    return {
        itemCount,
        seriesList: rows.map(row => {
            const its = episodes.get(row.mediaSeriesId) || []
            const {pictureFile = null, isPoster = false, placeholder = null} = pictures.get(row.mediaSeriesId) || {}
            return {
                mediaSeriesId: row.mediaSeriesId,
                seriesName: row.seriesName,
                libraryName: libraries.get(row.mediaLibraryId)?.row.libraryName ?? null,
                episodeCount: Number(row.itemCount),
                seasonCount: new Set(its.filter(one => one.groupText !== "0").map(one => one.groupText)).size,
                pictureFile,
                isPoster,
                placeholder
            }
        })
    }
}
// The episodes of series that the user sees, in their order: the specials, which are season 0, after the others
const orderOf = row => [row.groupText === "0" ? Infinity : Number(row.groupText) || 0, Number(String(row.sequenceNum ?? "")) || 0]
function inOrder(left, right) {
    const [[season, episode], [otherSeason, otherEpisode]] = [orderOf(left), orderOf(right)]
    if (season !== otherSeason) return season < otherSeason ? -1 : 1
    return episode - otherEpisode || (left.mediaItemId < right.mediaItemId ? -1 : 1)
}
function episodesOf(seriesIds, ask) {
    if (!seriesIds.length) return []
    const query = listOf({}).narrow(find(VIDEO)).condition("mediaSeriesId", "in", seriesIds)
    const rows = Array.from(
        query
            .selectField(FIELDS)
            .limit(MOST_EPISODES * Math.min(5, seriesIds.length))
            .list()
    )
    return rows.sort(inOrder)
}

// ----- get#VideoChoices, get#VideoSeries -----
function choices() {
    const list = listOf({})
    if (!list) return {libraryList: [], kindList: []}
    const libraries = list.ask.libraries()
    const has = kind =>
        list.narrow(find(VIDEO)).condition(conditionOf(KINDS[kind])).selectField("mediaItemId").limit(1).list().length > 0
    const ids = Array.from(
        list.narrow(find(ITEM)).selectField("mediaLibraryId").distinct(true).list(),
        row => row.mediaLibraryId
    ).filter(id => libraries.has(id))
    return {
        kindList: Object.keys(KINDS).filter(has),
        libraryList: readIn(LIBRARY, "mediaLibraryId", ids)
            .map(row => ({mediaLibraryId: row.mediaLibraryId, libraryName: row.libraryName}))
            .sort((left, right) => left.libraryName.localeCompare(right.libraryName))
    }
}
// With the episode that the user goes on with: the one that they began last, or the one after the last that they finished, else the first
function oneSeries({mediaSeriesId}) {
    const list = listOf({})
    const rows = list && text(mediaSeriesId) ? episodesOf([text(mediaSeriesId)], list.ask) : []
    if (!rows.length) missing()
    const all = shown(rows, list.ask)
    const [{seriesName, mediaLibraryId}] = rows
    const seen = all.filter(one => one.savedTime).sort((left, right) => right.savedTime - left.savedTime)[0]
    const next = seen && (seen.isFinished ? after(all, seen.mediaItemId) : seen)
    return {
        series: {
            mediaSeriesId: text(mediaSeriesId),
            seriesName,
            libraryName: list.ask.libraries().get(mediaLibraryId)?.row.libraryName ?? null,
            nextItemId: (next || all.find(one => !one.isMissing) || all[0]).mediaItemId
        },
        seasonList: Array.from(
            Map.groupBy(all, one => one.season ?? ""),
            ([season, episodeList]) => ({
                season: season === "" ? null : season,
                episodeList
            })
        )
    }
}
// The one after an episode, of those whose file is there. After the last of all there is none, nor do the specials follow
function after(all, mediaItemId) {
    const at = all.findIndex(one => one.mediaItemId === mediaItemId)
    const next = at < 0 ? null : all.slice(at + 1).find(one => !one.isMissing && !one.isUnreadable)
    return next && (next.season !== "0" || all[at].season === "0") ? next : null
}

// ----- as a page shows them -----
const addressed = file => ({mediaFileId: file.mediaFileId, revision: bytes.revisionOf(file)})
const bySequence = (left, right) => (Number(left.sequenceNum) || 0) - (Number(right.sequenceNum) || 0)
// The editions of videos with their files that the user may have: {editions, main, files: [{file, edition, grant}]} by the item. Main is the one that the place of a person is in
function partsOf(ids, ask) {
    const editions = readIn(EDITION, "mediaItemId", ids).sort(bySequence)
    const files = readIn(
        FILE,
        "mediaEditionId",
        editions.map(edition => edition.mediaEditionId)
    )
    const grants = ask.files(files)
    const byEdition = Map.groupBy(files, file => file.mediaEditionId)
    const byItem = Map.groupBy(editions, edition => edition.mediaItemId)
    return new Map(
        ids.map(id => {
            const its = byItem.get(id) || []
            const main = its.find(edition => edition.editionTypeEnumId === "MetOriginal") || its[0] || null
            const all = its.flatMap(edition =>
                (byEdition.get(edition.mediaEditionId) || []).map(file => ({
                    file,
                    edition,
                    grant: grants.get(file.mediaFileId) || media.NOTHING
                }))
            )
            return [id, {editions: its, main, files: all}]
        })
    )
}
const isOpen = ({file, grant}) => grant.level > 0 && file.statusId === "MfilPresent"
const isContent = ({file}) => file.fileRoleEnumId === "MfrContent"
const isReadable = ({file}) => file.workStepEnumId !== "MwsUnreadable"
// Those that can be played, the main version first
const playable = parts =>
    parts.files
        .filter(part => isContent(part) && isOpen(part) && isReadable(part))
        .sort((left, right) => Number(right.edition === parts.main) - Number(left.edition === parts.main))
const libraryLevel = (ask, row) => ask.libraries().get(row.mediaLibraryId)?.grant.level || 0
function shown(
    rows,
    ask,
    parts = partsOf(
        rows.map(row => row.mediaItemId),
        ask
    )
) {
    const ids = rows.map(row => row.mediaItemId)
    const marks = new Set(
        ids.length && progress.mine() ? readIn(MARK, "mediaItemId", ids, {userId: ec.user.userId, isFavorite: "Y"}).map(row => row.mediaItemId) : []
    )
    const covers = readIn(
        FILE,
        "mediaFileId",
        rows.map(row => row.coverFileId)
    )
    const coverGrants = ask.files(covers)
    const coverOf = new Map(
        covers
            .map(file => ({file, grant: coverGrants.get(file.mediaFileId) || media.NOTHING}))
            .filter(part => isOpen(part) && isReadable(part))
            .map(({file}) => [file.mediaFileId, file])
    )
    const mainIds = ids.map(id => parts.get(id).main?.mediaEditionId).filter(Boolean)
    const placeOf = new Map(
        catalog
            .slices(mainIds)
            .flatMap(part => progress.list({mediaEditionIdList: part}).progressList.map(row => [row.mediaEditionId, row]))
    )
    return rows.map(row => {
        const its = parts.get(row.mediaItemId)
        const [first] = playable(its)
        const cover = coverOf.get(row.coverFileId)
        const place = placeOf.get(its.main?.mediaEditionId)
        const picture = cover || first?.file
        return {
            mediaItemId: row.mediaItemId,
            kind: kindOf(row),
            title: row.title,
            releaseYear: number(row.releaseYear),
            takenDay: row.takenDay == null ? null : calendarDateText(row.takenDay),
            durationMs: number(row.durationMs),
            height: number(row.height),
            mediaSeriesId: row.mediaSeriesId ?? null,
            seriesName: row.seriesName ?? null,
            season: row.groupText ?? null,
            episodeText: row.sequenceText ?? null,
            pictureFile: picture ? addressed(picture) : null,
            isPoster: !!cover,
            placeholder: row.placeholder ?? null,
            isFavorite: marks.has(row.mediaItemId),
            isMissing: !its.files.some(part => isContent(part) && isOpen(part)),
            isUnreadable: !first && its.files.some(part => isContent(part) && isOpen(part)),
            addedDate: row.addedDate ?? null,
            // of the user: how much they saw, and whether they saw it all
            fraction: place?.hasPlace ? place.fraction : null,
            isFinished: place?.stateEnumId === "MpsFinished",
            savedTime: place ? toMillis(place.savedDate) : null,
            mayChange: mayTakeOf(row, libraryLevel(ask, row))
        }
    })
}

// ----- get#Video, get#VideoSource -----
function rowFor(mediaItemId) {
    const list = listOf({})
    const row =
        list && text(mediaItemId)
            ? list
                  .narrow(find(VIDEO, {mediaItemId: text(mediaItemId)}))
                  .selectField(FIELDS)
                  .one()
            : null
    return row ? {row, ask: list.ask} : null
}
// A version of a film with what is in it, by which a browser says whether it plays: {mediaFileId, revision, editionName, ..., video, sound}
function versionOf({file, edition, grant}) {
    const said = formats.of(file)
    const [picture, sound] = [formats.pictureIn(said), formats.soundIn(said)]
    return {
        ...addressed(file),
        mediaEditionId: edition.mediaEditionId,
        editionName: edition.editionName ?? null,
        contentType: file.contentType ?? null,
        fileSize: number(file.fileSize),
        durationMs: number(edition.durationMs ?? said?.durationMs),
        bitRate: number(said?.bitRate),
        pictureCodec: picture?.codec ?? null,
        video: picture && {
            codec: picture.codecString ?? picture.codec ?? null,
            width: picture.width ?? null,
            height: picture.height ?? null,
            frameRate: picture.frameRate ?? null,
            bitRate: picture.bitRate ?? null
        },
        sound: sound && {
            codec: sound.codecString ?? sound.codec ?? null,
            channels: sound.channels ?? null,
            sampleRate: sound.sampleRate ?? null,
            bitRate: sound.bitRate ?? null
        },
        soundList: formats.streamsOf(said, "audio").map(stream => ({
            name: formats.nameOf(stream),
            languageTag: languages.tagOf(stream.language),
            codec: stream.codec ?? null,
            channels: stream.channels ?? null
        })),
        mayDownload: grant.mayDownload
    }
}
// The subtitles of a film: the files of them, those of the version that plays first, and the streams of text in that version. The text of one whose place the user is not to see
// is refused as it is asked for (MediaBytes.js), and here it is not told of. key: by which a person's choice of them is kept
function subtitlesOf(parts, playing) {
    const isShown = ({file, grant}) => grant.seesPlace || bytes.isPublished(file)
    const isOf = part => Number(part.edition === playing?.edition)
    const beside = parts.files
        .filter(part => part.file.fileRoleEnumId === "MfrSubtitle" && isOpen(part) && isShown(part))
        .sort((left, right) => isOf(right) - isOf(left) || (left.file.path < right.file.path ? -1 : 1))
        .map(({file}) => {
            const {isForced, isHearing} = names.subtitleOf(file.path)
            return {...addressed(file), track: null, languageTag: file.languageTag ?? null, title: null, isForced, isHearing}
        })
    // those inside every version, as they are of one length: of another than the first only what is not there yet
    const inside = playable(parts)
        .filter(isShown)
        .flatMap(({file}) => formats.textsIn(formats.of(file)).map(stream => ({file, stream})))
    const all = beside.concat(
        inside.map(({file, stream}) => ({
            ...addressed(file),
            track: Number(stream.index),
            languageTag: languages.tagOf(stream.language),
            title: stream.title ?? null,
            isForced: stream.isForced === true,
            isHearing: stream.isHearingImpaired === true
        }))
    )
    const count = new Map()
    return all.flatMap(one => {
        const kind = [one.languageTag || "und", one.isForced ? "forced" : "", one.isHearing ? "sdh" : ""]
            .filter(Boolean)
            .join("-")
        if (one.track != null && one.mediaFileId !== playing.file.mediaFileId && count.has(kind)) return []
        count.set(kind, (count.get(kind) || 0) + 1)
        const number = count.get(kind)
        return {...one, key: number > 1 ? kind + "-" + number : kind, languageName: languages.nameOf(one.languageTag)}
    })
}
const chaptersIn = file =>
    Array.from(
        find(M + "MediaChapter", {mediaFileId: file.mediaFileId})
            .orderBy("startMs,chapterSeqId")
            .limit(500)
            .list(),
        (row, index) => ({
            ...addressed(file),
            number: index + 1,
            title: row.title ?? null,
            startMs: Number(row.startMs) || 0,
            endMs: number(row.endMs)
        })
    )
// Of the first version that has them
function chaptersOf(files) {
    for (const {file} of files) {
        const found = chaptersIn(file)
        if (found.length) return found
    }
    return []
}
// Those beside an episode: {previous, next}, each as the page needs it to go there
function besideOf(row, ask) {
    if (!row.mediaSeriesId) return {previousVideo: null, nextVideo: null}
    const all = shown(episodesOf([row.mediaSeriesId], ask), ask)
    const at = all.findIndex(one => one.mediaItemId === row.mediaItemId)
    return {previousVideo: all.slice(0, at).findLast(one => !one.isMissing) || null, nextVideo: after(all, row.mediaItemId)}
}
// Everything there is to say of one. The files with their names and what went wrong are for who adds to the library
function video({mediaItemId}) {
    const {row, ask} = rowFor(mediaItemId) || missing()
    const parts = partsOf([row.mediaItemId], ask)
    const its = parts.get(row.mediaItemId)
    const [one] = shown([row], ask, parts)
    const library = ask.libraries().get(row.mediaLibraryId)
    const adds = !!library && library.grant.level >= media.CONTRIBUTE
    const [first] = playable(its)
    const links = readIn(M + "MediaCollectionItem", "mediaItemId", [row.mediaItemId])
    const isListed = part => isContent(part) && (adds ? part.file.statusId !== "MfilTrashed" : isOpen(part))
    return {
        video: {
            ...one,
            description: row.description ?? null,
            libraryName: library?.row.libraryName ?? null,
            heldFieldList: one.mayChange ? Array.from(heldOf(row)) : [],
            mediaEditionId: its.main?.mediaEditionId ?? null,
            mayShare: adds,
            manages: !!library && library.grant.level >= media.MANAGE,
            mayAssist: !!first && !!library && maySend(ask, library.row),
            isOfFilms: library?.row.mediaKindEnumId === "MlkVideos"
        },
        versionList: its.files.filter(isListed).map(part => ({
            ...versionOf(part),
            isMain: part.edition === its.main,
            isThere: part.file.statusId === "MfilPresent",
            ...(adds ? {path: part.file.path, workMessage: part.file.workMessage ?? null} : {})
        })),
        subtitleList: subtitlesOf(its, first),
        chapterList: chaptersOf(playable(its)),
        collectionList: links
            .map(link => ask.collections().get(link.mediaCollectionId)?.row)
            .filter(Boolean)
            .map(({mediaCollectionId, collectionName}) => ({mediaCollectionId, collectionName})),
        ...besideOf(row, ask)
    }
}
// What is asked just before it plays
function source({mediaItemId}) {
    const found = rowFor(mediaItemId)
    if (!found) return {reasonCode: "notFound"}
    const {row, ask} = found
    const parts = partsOf([row.mediaItemId], ask)
    const its = parts.get(row.mediaItemId)
    const all = playable(its)
    const [one] = shown([row], ask, parts)
    if (!all.length) return {reasonCode: "missing", video: one}
    const [mainFile] = its.files.filter(part => isContent(part) && part.edition === its.main)
    return {
        video: one,
        // the place of the film, whichever version of it plays
        placeFile: mainFile ? {mediaFileId: mainFile.file.mediaFileId, mediaEditionId: its.main.mediaEditionId} : null,
        versionList: all.map(versionOf),
        subtitleList: subtitlesOf(its, all[0]),
        chapterList: chaptersOf(all),
        ...besideOf(row, ask)
    }
}

// ----- get#VideoForAssist -----
// Whether a library is the person's to show to a model: their own, or one of a household whose member they are. Never what somebody shares with them (mr-home
// plan/design-media.md §8, "Assist")
const isTheirs = (ask, {ownerUserId, organizationPartyId}) =>
    organizationPartyId ? ask.places().get(organizationPartyId) === "HmkMember" : ownerUserId === ec.user.userId
const maySend = (ask, library) => !library.closedDate && isTheirs(ask, library) && ask.library(library).givesOriginal
// The first version of a film for the documents of Assist, and a file of what is said in it. By the right to the library alone, and where that gives the original
function forAssist({mediaItemId}) {
    const none = {reasonCode: "notFound"}
    const ask = media.reader({everywhere: true})
    const item = ask && text(mediaItemId) ? one(ITEM, {mediaItemId: text(mediaItemId)}) : null
    if (!item || item.itemTypeEnumId !== "MitVideo" || item.removedDate) return none
    const library = one(LIBRARY, {mediaLibraryId: item.mediaLibraryId})
    if (!library || !maySend(ask, library)) return none
    const its = partsOf([item.mediaItemId], ask).get(item.mediaItemId)
    const [first] = playable(its)
    if (!first) return none
    const {location, fileName, reasonCode} = bytes.open({...addressed(first.file), download: true})
    if (!location) return {reasonCode}
    const beside = subtitlesOf(its, first).find(one => one.track == null && !one.isForced)
    const said = beside ? bytes.open({mediaFileId: beside.mediaFileId, revision: beside.revision, download: true}) : {}
    return {location, fileName, contentType: first.file.contentType ?? null, title: item.title, subtitleLocation: said.location ?? null}
}

;({videos, series, choices, oneSeries, video, source, forAssist, shown, rowFor, partsOf, playable, FIELDS, VIDEO})
