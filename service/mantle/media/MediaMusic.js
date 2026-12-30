// The music that a person sees (mr-home plan/design-media.md §6, Music; MediaMusicServices.xml): albums, songs, artists and genres of all their libraries, one
// album with its songs, and what is played of a list. Whose they are is one condition of each find (MediaScope.js) for any number of songs, and a
// count is of what the find has; nothing is left out afterwards. A page is shown by some reads for all of it.
//
// An artist is a name: kept for each library, and shown once, as those with one name for the order (MediaCreator.sortName) are. artist in a
// parameter is the id of any of them. An album is told of with a song to who sees the album. Audiobooks are books, and not here. CC0 plus patent grant.
const {find, one, text, unique, yes} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {denied} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const media = ec.resource.script("component://mr-mantle/service/mantle/media/MediaAccess.js")
const scope = ec.resource.script("component://mr-mantle/service/mantle/media/MediaScope.js")
const catalog = ec.resource.script("component://mr-mantle/service/mantle/media/MediaCatalog.js")
const bytes = ec.resource.script("component://mr-mantle/service/mantle/media/MediaBytes.js")
const names = ec.resource.script("component://mr-mantle/service/mantle/media/MediaNames.js")
const progress = ec.resource.script("component://mr-mantle/service/mantle/media/MediaProgress.js")
const {conditionOf} = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const {mayTakeOf} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaItems.js")
const {M, ITEM, EDITION, FILE, LIBRARY, readIn, heldOf} = catalog
const MARK = M + "MediaItemUser"
const [ALBUM, TRACK] = ["MitMusicAlbum", "MitTrack"]
const MOST_ITEMS = 500
// what the queue of a page keeps
const MOST_PLAYED = 1000
const FIELDS =
    "mediaItemId,mediaLibraryId,mediaSourceId,itemTypeEnumId,parentItemId,title,sortTitle,discNum,trackNum,releaseYear,durationMs,coverFileId,placeholder," +
    "addedByUserId,addedDate,removedDate,missingDate,unreadableCount,heldFields"
const L = words => ec.l10n.localize(words)
const missing = () => denied("RECORD_UNAVAILABLE", L("That is not available"))
const number = value => (value == null ? null : Number(value))
const IN_ALBUM = "discNum,trackNum,sortTitle,mediaItemId"
// Titles that differ in what brackets say alone have one sortTitle
const ORDERS = {
    [ALBUM]: {
        title: "sortTitle,title,mediaItemId",
        artist: "artistSortName,releaseYear,sortTitle,title,mediaItemId",
        year: "-releaseYear,sortTitle,title,mediaItemId",
        added: "-addedDate,mediaItemId"
    },
    [TRACK]: {
        title: "sortTitle,title,mediaItemId",
        artist: "artistSortName,albumYear,albumSortTitle,albumFullTitle,parentItemId," + IN_ALBUM,
        album: "albumSortTitle,albumFullTitle,parentItemId," + IN_ALBUM,
        added: "-addedDate,albumSortTitle,albumFullTitle,parentItemId," + IN_ALBUM,
        mixed: "mixed"
    }
}

// ----- which -----
// All ids of the names that are one artist's, for who sees something of that one: which names there are else is not told, not even by what is found
function artistIds(artist, ask) {
    const row = text(artist) ? one(M + "MediaCreator", {mediaCreatorId: text(artist)}) : null
    const isSeen =
        row &&
        find(M + "MediaCreatorCount", {mediaCreatorId: row.mediaCreatorId})
            .condition(scope.condition("MediaItem", ask))
            .condition("removedDate", null)
            .selectField("mediaCreatorId")
            .limit(1)
            .list().length
    if (!isSeen) return []
    const same = row.sortName == null ? {mediaCreatorId: row.mediaCreatorId} : {sortName: row.sortName}
    return Array.from(
        find(M + "MediaCreator", same)
            .selectField("mediaCreatorId")
            .list(),
        other => other.mediaCreatorId
    )
}
const ofGenre = genre => ({
    _exists: M + "MediaItemTag",
    _on: {mediaItemId: "mediaItemId"},
    _where: {_exists: M + "MediaTag", _on: {mediaTagId: "mediaTagId"}, _where: {tagTypeEnumId: "MttGenre", tagName: genre}}
})
const byArtist = (ids, roles) => ({
    _exists: M + "MediaItemCreator",
    _on: {mediaItemId: "mediaItemId"},
    _where: {mediaCreatorId: ids, roleEnumId: roles}
})
// With a song of which something is so
const withSong = where => ({_exists: ITEM, _on: {mediaItemId: "parentItemId"}, _where: {removedDate: null, _list: [where]}})
// Albums or songs of a library, an artist, a genre, those with a mark of the user, and by words: {ask, narrow(query)}, or null for nobody
function listOf(itemTypeEnumId, {mediaLibraryId, artist, genre, isFavorite, search}) {
    const ask = media.reader()
    if (!ask) return null
    const closed = Array.from(ask.libraries().values())
        .filter(({row}) => row.closedDate)
        .map(({row}) => row.mediaLibraryId)
    const wheres = [{itemTypeEnumId, removedDate: null}]
    if (closed.length) wheres.push({mediaLibraryId: closed, _comp: "not-in"})
    if (text(mediaLibraryId)) wheres.push({mediaLibraryId: text(mediaLibraryId)})
    // which are the person's favorites no agent that works for them is told
    if (yes(isFavorite) && !progress.mine()) wheres.push({mediaItemId: []})
    else if (yes(isFavorite))
        wheres.push({_exists: MARK, _on: {mediaItemId: "mediaItemId"}, _where: {userId: ec.user.userId, isFavorite: "Y"}})
    const isAlbum = itemTypeEnumId === ALBUM
    if (text(artist)) {
        const ids = artistIds(artist, ask)
        const own = byArtist(ids, ["McroArtist", "McroAlbumArtist"])
        wheres.push(isAlbum ? {_join: "or", _list: [own, withSong(own)]} : own)
    }
    if (text(genre)) wheres.push(isAlbum ? withSong(ofGenre(text(genre))) : ofGenre(text(genre)))
    const conditions = [scope.condition("MediaItem", ask), conditionOf({_list: wheres})]
    const words = text(search) ? searched(text(search)) : null
    if (words) conditions.push(words)
    return {ask, narrow: query => conditions.reduce((found, condition) => found.condition(condition), query)}
}
// By every word in the title or the artist, as it is typed or without its accents
function searched(words) {
    const factory = ec.entity.conditionFactory
    const parts = [
        factory.makeContains(["title", "artistName"], words),
        factory.makeContains(["sortTitle", "artistSortName"], names.plain(words))
    ].filter(Boolean)
    return parts.length ? factory.makeCondition(parts, "or") : null
}
// A page of a find, and with the first how many there are
function page(query, {from, count}, most = MOST_ITEMS) {
    const offset = Math.max(0, Math.floor(Number(from) || 0))
    const limit = Math.min(most, Math.max(1, Math.floor(Number(count) || 100)))
    const itemCount = offset ? null : Number(query.count())
    return {rows: itemCount === 0 ? [] : Array.from(query.offset(offset).limit(limit).list()), itemCount}
}
const orderOf = (type, orderBy) => ORDERS[type][text(orderBy)] || ORDERS[type].title

// ----- find#MusicAlbums, find#MusicTracks -----
function albums(parameters) {
    const list = listOf(ALBUM, parameters)
    if (!list) return {albumList: [], itemCount: 0}
    const query = list
        .narrow(find(M + "MediaAlbumArtist"))
        .selectField(FIELDS)
        .orderBy(orderOf(ALBUM, parameters.orderBy))
    const {rows, itemCount} = page(query, parameters)
    return {albumList: shownAlbums(rows, list), itemCount}
}
function tracks(parameters) {
    const list = listOf(TRACK, parameters)
    if (!list) return {trackList: [], itemCount: 0}
    const query = list
        .narrow(find(M + "MediaTrackArtist"))
        .selectField(FIELDS)
        .orderBy(orderOf(TRACK, parameters.orderBy))
    const {rows, itemCount} = page(query, parameters)
    return {trackList: shownTracks(rows, list.ask), itemCount}
}

// ----- find#MusicArtists -----
// By the name for the order, once for all libraries: who an album is of, or a song. With words those whose name has them
function artists({mediaLibraryId, search, from, count}) {
    const list = listOf([ALBUM, TRACK], {mediaLibraryId})
    if (!list) return {artistList: [], itemCount: 0}
    const roles = ["McroArtist", "McroAlbumArtist"]
    const query = () => list.narrow(find(M + "MediaCreatorCount")).condition("roleEnumId", "in", roles)
    const factory = ec.entity.conditionFactory
    const words = text(search)
        ? [factory.makeContains("creatorName", text(search)), factory.makeContains("sortName", names.plain(text(search)))].filter(
              Boolean
          )
        : []
    const named = found => (words.length ? found.condition(factory.makeCondition(words, "or")) : found)
    const {rows, itemCount} = page(named(query()).selectField("sortName,firstCreatorId,firstName").orderBy("sortName"), {
        from,
        count
    })
    const sortNames = rows.map(row => row.sortName)
    const counts = new Map()
    if (sortNames.length)
        for (const row of query()
            .condition("sortName", "in", sortNames)
            .selectField("sortName,itemTypeEnumId,roleEnumId,itemCount")
            .list())
            counts.set([row.sortName, row.itemTypeEnumId, row.roleEnumId].join("\n"), Number(row.itemCount))
    const countOf = (row, ...more) => counts.get([row.sortName, ...more].join("\n")) || 0
    return {
        itemCount,
        artistList: rows.map(row => ({
            artist: row.firstCreatorId,
            artistName: row.firstName,
            albumCount: countOf(row, ALBUM, "McroAlbumArtist"),
            trackCount: countOf(row, TRACK, "McroArtist")
        }))
    }
}
// get#MusicArtist
function artistOf({artist}) {
    const list = listOf([ALBUM, TRACK], {})
    const ids = list ? artistIds(artist, list.ask) : []
    if (!ids.length) return {artistName: null}
    const query = list.narrow(find(M + "MediaCreatorCount")).condition("mediaCreatorId", "in", ids)
    return {artistName: Array.from(query.selectField("sortName,firstName").list())[0]?.firstName || null}
}

// ----- get#MusicChoices -----
function choices({mediaLibraryId}) {
    const all = listOf(TRACK, {})
    if (!all) return {libraryList: [], genreList: []}
    const ids = Array.from(
        all.narrow(find(ITEM)).selectField("mediaLibraryId").distinct(true).list(),
        row => row.mediaLibraryId
    ).filter(id => all.ask.libraries().has(id))
    const list = text(mediaLibraryId) ? listOf(TRACK, {mediaLibraryId}) : all
    const genres = list
        .narrow(find(M + "MediaTagCount"))
        .condition("tagTypeEnumId", "MttGenre")
        .selectField("tagName,itemCount")
        .orderBy("tagName")
        .limit(MOST_ITEMS)
        .list()
    return {
        libraryList: readIn(LIBRARY, "mediaLibraryId", ids)
            .map(row => ({mediaLibraryId: row.mediaLibraryId, libraryName: row.libraryName}))
            .sort((left, right) => left.libraryName.localeCompare(right.libraryName)),
        genreList: Array.from(genres, row => ({genre: row.tagName, trackCount: Number(row.itemCount)}))
    }
}

// ----- get#MusicAlbum -----
// The library of an item for who manages it, and may say that it is another kind of thing (settle#PossibleAudiobooks)
const managedOf = (ask, {mediaLibraryId}) =>
    ask.libraries().get(mediaLibraryId)?.grant.level >= media.MANAGE ? mediaLibraryId : null
function album({mediaItemId}) {
    const list = listOf(ALBUM, {})
    const row = list && text(mediaItemId) ? list.narrow(find(ITEM, {mediaItemId: text(mediaItemId)})).one() : null
    if (!row) missing()
    const rows = tracksOf([row.mediaItemId], list)
    const [shown] = shownAlbums([row], list)
    const genres = genresOf(rows.map(track => track.mediaItemId))
    return {
        album: {
            ...shown,
            genreList: unique(Array.from(genres.values()).flat()).slice(0, 20),
            libraryName: list.ask.libraries().get(row.mediaLibraryId)?.row.libraryName ?? null,
            managedLibraryId: managedOf(list.ask, row),
            heldFieldList: shown.mayChange ? Array.from(heldOf(row)) : []
        },
        trackList: shownTracks(rows, list.ask).map(track => ({...track, genreList: genres.get(track.mediaItemId) || []}))
    }
}
// get#MusicAlbumList: albums by their ids, with their genres, for a page that corrects them
function albumList({mediaItemIdList}) {
    const ids = unique(Array.from(mediaItemIdList || [], text).filter(Boolean)).slice(0, MOST_PLAYED)
    const list = listOf(ALBUM, {})
    if (!list || !ids.length) return {albumList: []}
    const rows = Array.from(list.narrow(find(ITEM)).condition("mediaItemId", "in", ids).selectField(FIELDS).list())
    const songs = rows.length
        ? Array.from(
              listOf(TRACK, {})
                  .narrow(find(ITEM))
                  .condition(
                      "parentItemId",
                      "in",
                      rows.map(row => row.mediaItemId)
                  )
                  .selectField("mediaItemId,parentItemId")
                  .list()
          )
        : []
    const genres = genresOf(songs.map(song => song.mediaItemId))
    const byAlbum = Map.groupBy(songs, song => song.parentItemId)
    const genresIn = id => unique((byAlbum.get(id) || []).flatMap(song => genres.get(song.mediaItemId) || [])).slice(0, 20)
    return {albumList: shownAlbums(rows, list).map(album => ({...album, genreList: genresIn(album.mediaItemId)}))}
}
// The songs of albums that the user sees, in their order
const tracksOf = (albumIds, list) =>
    Array.from(
        listOf(TRACK, {})
            .narrow(find(ITEM))
            .condition("parentItemId", "in", albumIds)
            .selectField(FIELDS)
            .orderBy(IN_ALBUM)
            .limit(5000)
            .list()
    )
function genresOf(ids) {
    const links = readIn(M + "MediaItemTag", "mediaItemId", ids)
    const tags = new Map(
        readIn(
            M + "MediaTag",
            "mediaTagId",
            links.map(link => link.mediaTagId),
            {tagTypeEnumId: "MttGenre"}
        ).map(tag => [tag.mediaTagId, tag.tagName])
    )
    const found = new Map()
    for (const link of links)
        if (tags.has(link.mediaTagId))
            found.set(link.mediaItemId, (found.get(link.mediaItemId) || []).concat(tags.get(link.mediaTagId)).sort())
    return found
}

// ----- get#MusicTrackList -----
// Songs by their ids, with their genres and what somebody corrected, for a page that corrects them
function trackList({mediaItemIdList}) {
    const ids = unique(Array.from(mediaItemIdList || [], text).filter(Boolean)).slice(0, MOST_PLAYED)
    const list = listOf(TRACK, {})
    if (!list || !ids.length) return {trackList: []}
    const rows = Array.from(list.narrow(find(ITEM)).condition("mediaItemId", "in", ids).selectField(FIELDS).list())
    const genres = genresOf(rows.map(row => row.mediaItemId))
    const held = new Map(rows.map(row => [row.mediaItemId, Array.from(heldOf(row))]))
    return {
        trackList: shownTracks(rows, list.ask).map(track => ({
            ...track,
            genreList: genres.get(track.mediaItemId) || [],
            heldFieldList: track.mayChange ? held.get(track.mediaItemId) : []
        }))
    }
}

// ----- as a page shows them -----
const addressed = file => ({mediaFileId: file.mediaFileId, revision: bytes.revisionOf(file)})
// The covers of items that the user may have, by the item: a picture beside the songs, or the one in a song's file
function coversOf(rows, ask) {
    const files = readIn(
        FILE,
        "mediaFileId",
        rows.map(row => row.coverFileId)
    )
    const grants = ask.files(files)
    const isShown = file =>
        (grants.get(file.mediaFileId) || media.NOTHING).level > 0 &&
        file.statusId === "MfilPresent" &&
        file.workStepEnumId !== "MwsUnreadable"
    const byId = new Map(files.filter(isShown).map(file => [file.mediaFileId, addressed(file)]))
    return row => (row && byId.get(row.coverFileId)) || null
}
// The names of who made items, by the item and the role
function creatorsOf(ids, roles) {
    const links = readIn(M + "MediaItemCreator", "mediaItemId", ids).filter(link => roles.includes(link.roleEnumId))
    const creators = new Map(
        readIn(
            M + "MediaCreator",
            "mediaCreatorId",
            links.map(link => link.mediaCreatorId)
        ).map(row => [row.mediaCreatorId, row.creatorName])
    )
    links.sort((left, right) => (Number(left.sequenceNum) || 0) - (Number(right.sequenceNum) || 0))
    const byItem = Map.groupBy(links, link => link.mediaItemId + " " + link.roleEnumId)
    return (mediaItemId, role) => {
        const own = byItem.get(mediaItemId + " " + role) || []
        return {
            artist: own[0]?.mediaCreatorId ?? null,
            artistName: own.map(link => creators.get(link.mediaCreatorId)).join(", ") || null
        }
    }
}
const marksOf = ids =>
    new Set(
        ids.length && progress.mine() ? readIn(MARK, "mediaItemId", ids, {userId: ec.user.userId, isFavorite: "Y"}).map(row => row.mediaItemId) : []
    )
const levelIn = (ask, row) => ask.libraries().get(row.mediaLibraryId)?.grant.level || 0
function shownAlbums(rows, {ask}) {
    const ids = rows.map(row => row.mediaItemId)
    const coverOf = coversOf(rows, ask)
    const creatorOf = creatorsOf(ids, ["McroAlbumArtist"])
    const marks = marksOf(ids)
    const sums = new Map(
        ids.length
            ? Array.from(
                  listOf(TRACK, {})
                      .narrow(find(M + "MediaTrackCount"))
                      .condition("parentItemId", "in", ids)
                      .selectField("parentItemId,trackCount,lengthMs")
                      .list(),
                  row => [row.parentItemId, row]
              )
            : []
    )
    // of those that name no artist the ones whose songs have some
    const unnamed = ids.filter(id => !creatorOf(id, "McroAlbumArtist").artist)
    const various = new Set(
        unnamed.length
            ? Array.from(
                  listOf(TRACK, {})
                      .narrow(find(M + "MediaTrackArtist"))
                      .condition("parentItemId", "in", unnamed)
                      .condition("artistName", "is-not-null", null)
                      .selectField("parentItemId")
                      .distinct(true)
                      .list(),
                  row => row.parentItemId
              )
            : []
    )
    return rows.map(row => ({
        mediaItemId: row.mediaItemId,
        title: row.title,
        ...creatorOf(row.mediaItemId, "McroAlbumArtist"),
        isVarious: various.has(row.mediaItemId),
        releaseYear: number(row.releaseYear),
        trackCount: Number(sums.get(row.mediaItemId)?.trackCount) || 0,
        durationMs: Number(String(sums.get(row.mediaItemId)?.lengthMs ?? "")) || null,
        coverFile: coverOf(row),
        placeholder: row.placeholder ?? null,
        isFavorite: marks.has(row.mediaItemId),
        isMissing: !!row.missingDate,
        addedDate: row.addedDate ?? null,
        mayChange: mayTakeOf(row, levelIn(ask, row))
    }))
}
function shownTracks(rows, ask) {
    const ids = rows.map(row => row.mediaItemId)
    const parents = readIn(
        ITEM,
        "mediaItemId",
        rows.map(row => row.parentItemId)
    )
    const grants = ask.items(parents)
    const albumsSeen = new Map(
        parents.filter(row => grants.get(row.mediaItemId).level >= media.VIEW).map(row => [row.mediaItemId, row])
    )
    const coverOf = coversOf([...rows, ...albumsSeen.values()], ask)
    const creatorOf = creatorsOf(ids, ["McroArtist"])
    const marks = marksOf(ids)
    return rows.map(row => {
        const of = albumsSeen.get(row.parentItemId)
        return {
            mediaItemId: row.mediaItemId,
            title: row.title,
            ...creatorOf(row.mediaItemId, "McroArtist"),
            albumId: of?.mediaItemId ?? null,
            albumTitle: of?.title ?? null,
            discNum: number(row.discNum),
            trackNum: number(row.trackNum),
            releaseYear: number(row.releaseYear),
            durationMs: number(row.durationMs),
            coverFile: coverOf(row) || coverOf(of),
            placeholder: row.placeholder ?? of?.placeholder ?? null,
            isFavorite: marks.has(row.mediaItemId),
            isMissing: !!row.missingDate,
            isUnreadable: Number(row.unreadableCount) > 0,
            mayChange: mayTakeOf(row, levelIn(ask, row))
        }
    })
}

// ----- get#MusicQueue -----
// What is played of an album, an artist, a genre, all or some songs and albums, in the order of a list, at most 1,000. With isMixed those are of the whole list by chance, else
// they begin with startItemId, or some before it. The page mixes what it has itself
function queue({mediaItemIdList, albumId, startItemId, isMixed, orderBy, ...parameters}) {
    const list = listOf(TRACK, parameters)
    if (!list) return {entryList: [], itemCount: 0}
    const given = unique(Array.from(mediaItemIdList || [], text).filter(Boolean)).slice(0, MOST_PLAYED)
    const query = () => {
        const found = list.narrow(find(M + "MediaTrackArtist")).condition("missingDate", null)
        if (given.length) found.condition(conditionOf({_join: "or", _list: [{mediaItemId: given}, {parentItemId: given}]}))
        return text(albumId) ? found.condition("parentItemId", text(albumId)) : found
    }
    const order = yes(isMixed) ? "mixed" : text(orderBy) || (text(albumId) || given.length ? "album" : "artist")
    const ordered = query()
        .selectField(yes(isMixed) ? "mediaItemId,mixed" : "mediaItemId,parentItemId")
        .orderBy(orderOf(TRACK, order))
    const itemCount = Number(query().count())
    // an id for each: some tens of thousands take a moment, and only where the place of the first song has to be known
    const start = text(startItemId)
    const isPart = itemCount > MOST_PLAYED && start && !yes(isMixed)
    const rows = Array.from((isPart ? ordered : ordered.limit(MOST_PLAYED)).list())
    let ids = rows.map(row => row.mediaItemId)
    if (isPart) {
        const at = Math.max(0, ids.indexOf(start))
        ids = ids.slice(Math.max(0, Math.min(at - 100, ids.length - MOST_PLAYED))).slice(0, MOST_PLAYED)
    }
    if (given.length && !yes(isMixed) && !text(orderBy)) {
        // as they were chosen, an album with its songs in their order
        const seen = new Set(ids)
        ids = given.flatMap(id => (seen.has(id) ? [id] : rows.filter(row => row.parentItemId === id).map(row => row.mediaItemId)))
    }
    return {entryList: entriesOf(ids, list.ask), itemCount}
}
// Songs as the player has them in its queue; the same song may be there twice
function entriesOf(ids, ask) {
    const rows = new Map(readIn(ITEM, "mediaItemId", ids).map(row => [row.mediaItemId, row]))
    const creatorOf = creatorNames(Array.from(rows.keys()))
    return ids
        .filter(id => rows.has(id))
        .map(id => {
            const row = rows.get(id)
            return {
                id,
                kind: "music",
                title: row.title,
                line: creatorOf.get(id) || "",
                length: row.durationMs == null ? null : Number(row.durationMs) / 1000
            }
        })
}
// of a thousand songs, with one look at each link
function creatorNames(ids) {
    const links = readIn(M + "MediaItemCreator", "mediaItemId", ids, {roleEnumId: "McroArtist"})
    const creators = new Map(
        readIn(
            M + "MediaCreator",
            "mediaCreatorId",
            links.map(link => link.mediaCreatorId)
        ).map(row => [row.mediaCreatorId, row.creatorName])
    )
    links.sort((left, right) => (Number(left.sequenceNum) || 0) - (Number(right.sequenceNum) || 0))
    const found = new Map()
    for (const {mediaItemId, mediaCreatorId} of links)
        found.set(mediaItemId, [found.get(mediaItemId), creators.get(mediaCreatorId)].filter(Boolean).join(", "))
    return found
}

// ----- get#MusicSource -----
// Where the file of a song is, asked just before it plays. isUnplayed: the browser did not play that one, so a copy that every browser does. reasonCode
// notFound for one that is not there and one that is not the user's alike, and missing for one whose file is not there now
function source({mediaItemId, isUnplayed}) {
    const list = listOf(TRACK, {})
    const row = list && text(mediaItemId) ? list.narrow(find(ITEM, {mediaItemId: text(mediaItemId)})).one() : null
    if (!row) return {reasonCode: "notFound"}
    const editions = readIn(EDITION, "mediaItemId", [row.mediaItemId])
    const all = readIn(
        FILE,
        "mediaEditionId",
        editions.map(edition => edition.mediaEditionId),
        {fileRoleEnumId: "MfrContent", statusId: "MfilPresent"}
    )
    const grants = list.ask.files(all)
    const files = all.filter(file => (grants.get(file.mediaFileId) || media.NOTHING).level > 0)
    const file = files.find(file => bytes.isPlayed(file)) || files[0]
    if (!file) return {reasonCode: "missing"}
    const [track] = shownTracks([row], list.ask)
    return {track, file: addressed(file), isCopy: yes(isUnplayed) || !bytes.isPlayed(file)}
}

;({
    albums,
    tracks,
    artists,
    artistOf,
    choices,
    album,
    albumList,
    trackList,
    queue,
    source,
    listOf,
    shownTracks,
    entriesOf,
    coversOf,
    MOST_PLAYED,
    FIELDS,
    TRACK,
    ALBUM
})
