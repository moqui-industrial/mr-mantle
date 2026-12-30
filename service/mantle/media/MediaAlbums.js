// Which album a song of a library is on (mr-home plan/design-media.md §4, Grouping, and §6): by what its tags say of the album's title and artist, and without tags by its folders.
// A song that comes new is placed as soon as it is read (placeTrack). When songs that have an album say another one, all of them are looked at together, after the last one was read
// (settleSongs), so that an album keeps its shares, its cover and what people did with it when its title changes. A scan never brings a song into an album that others are shown:
// that somebody says who manages the library (sayAlbum). An album that a person named or put a song on is not changed here (MediaItem.heldFields). Runs as the system.
// CC0 plus patent grant.
const catalog = ec.resource.script("component://mr-mantle/service/mantle/media/MediaCatalog.js")
const names = ec.resource.script("component://mr-mantle/service/mantle/media/MediaNames.js")
const moves = ec.resource.script("component://mr-mantle/service/mantle/media/MediaMoves.js")
const grouping = ec.resource.script("component://mr-mantle/service/mantle/media/MediaGrouping.js")
const {find, rows, rowsIn, unique} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {M, SOURCE, ITEM, EDITION, FILE, now, apart, told: errorText, digest, readIn, withWork, heldOf} = catalog
const {plain, clip} = names
const {setCreators, listed, notAllOf, isShared, albumFolder, coverOf, coverIn, addItem, added} = grouping

// The album that a song is on: of the title and the artist of the album that its tags name, whatever its folder. With no artist of the album it is by its folder,
// and so by who performs it: an album in two folders is one, and so is a folder of many performers. Without tags by the names of its folders
const albumKey = title => plain(title.replace(/[()[\]]/g, " ")) || title
// own: the album that the song is on, which goes before another one of the same title and artist; except: ids of albums that it is not. isUnshown: only one that nobody else is shown
function albumFor(
    place,
    fileRow,
    {mediaLibraryId},
    {title, by, performer, groupKey},
    {own = null, except = null, isUnshown = false} = {}
) {
    const open = albums => {
        const some = albums.filter(row => !row.emptiedDate && !except?.has(row.mediaItemId))
        const shown = isUnshown ? catalog.shownBeside(some.map(row => row.mediaItemId)) : new Set()
        const isOther = row => Number(row.mediaItemId !== own)
        return some
            .filter(row => !shown.has(row.mediaItemId))
            .sort((left, right) => isOther(left) - isOther(right) || (left.mediaItemId < right.mediaItemId ? -1 : 1))
    }
    const [keyed] = open(rows(ITEM, {mediaLibraryId, itemTypeEnumId: "MitMusicAlbum", groupKey}))
    if (keyed) return keyed
    const albums = open(albumsCalled(mediaLibraryId, title))
    return albumBy(albums, listed(performer)[0]) || (by ? null : besideIn(place, fileRow, albums))
}
const albumsCalled = (mediaLibraryId, title) =>
    rows(ITEM, {mediaLibraryId, itemTypeEnumId: "MitMusicAlbum", sortTitle: names.sortable(title)}).filter(
        row => albumKey(row.title) === albumKey(title)
    )
// Who a song is by first: "Kay feat. Bo" is on an album of Kay
const leadOf = name => String(name || "").replace(/\s+[([]?(?:feat|ft|featuring)\b\.?\s.*$/i, "")
function albumBy(albums, artistName) {
    const wanted = plain(leadOf(artistName))
    if (!albums.length || !wanted) return null
    const links = readIn(
        M + "MediaItemCreator",
        "mediaItemId",
        albums.map(row => row.mediaItemId),
        {roleEnumId: "McroAlbumArtist"}
    )
    const creators = new Map(
        readIn(
            M + "MediaCreator",
            "mediaCreatorId",
            links.map(link => link.mediaCreatorId)
        ).map(row => [row.mediaCreatorId, plain(leadOf(row.creatorName))])
    )
    const isBy = album =>
        links.some(link => link.mediaItemId === album.mediaItemId && creators.get(link.mediaCreatorId) === wanted)
    return albums.find(isBy) || null
}
// The album of a title and an artist, or with no artist named the one of that title that names none
function albumNamed(mediaLibraryId, title, artistName) {
    const albums = albumsCalled(mediaLibraryId, title).filter(album => !album.emptiedDate)
    if (plain(artistName)) return albumBy(albums, artistName)
    const links = readIn(
        M + "MediaItemCreator",
        "mediaItemId",
        albums.map(row => row.mediaItemId),
        {roleEnumId: "McroAlbumArtist"}
    )
    return albums.find(album => !links.some(link => link.mediaItemId === album.mediaItemId)) || null
}
// Of some albums the one that has a song in the folder of a file
function besideIn(place, {mediaFileId, folderHash}, albums) {
    const {driveId} = place.source
    const beside = rows(FILE, {driveId, folderHash, fileRoleEnumId: "MfrContent"}).filter(row => row.mediaFileId !== mediaFileId)
    const editions = readIn(
        EDITION,
        "mediaEditionId",
        beside.map(row => row.mediaEditionId)
    )
    const tracks = readIn(
        ITEM,
        "mediaItemId",
        editions.map(row => row.mediaItemId)
    )
    const parents = new Set(tracks.map(track => track.parentItemId))
    return albums.find(album => parents.has(album.mediaItemId)) || null
}
// The album whose songs have a title that no other album has: it is that album still, with its shares and all that people did with it, and has the songs that went before.
// made: the album of the new title that those made, or null when there is none
function renamedAlbum(old, made, {title, groupKey, releaseYear, artists}) {
    if (made) {
        artists = artistsOfAlbum(made)
        for (const song of rows(ITEM, {parentItemId: made.mediaItemId})) song.setAll({parentItemId: old.mediaItemId}).update()
        catalog.handCovers(made.mediaItemId, old.mediaItemId)
        for (const edition of rows(EDITION, {mediaItemId: made.mediaItemId})) edition.delete()
        for (const link of rows(M + "MediaItemCreator", {mediaItemId: made.mediaItemId})) link.delete()
        catalog.mergeItem(made.mediaItemId, old.mediaItemId)
    }
    const [album] = rowsIn(ITEM, "mediaItemId", [old.mediaItemId])
    const held = heldOf(album)
    const values = {groupKey}
    if (!held.has("title")) Object.assign(values, {title: clip(title), sortTitle: names.sortable(title)})
    if (releaseYear && !held.has("releaseYear")) values.releaseYear = releaseYear
    album.setAll(values).update()
    setCreators(album, "McroAlbumArtist", artists)
    return album
}
function artistsOfAlbum({mediaItemId}) {
    const links = rows(M + "MediaItemCreator", {mediaItemId, roleEnumId: "McroAlbumArtist"})
    links.sort((left, right) => Number(left.sequenceNum) - Number(right.sequenceNum))
    const ids = links.map(link => link.mediaCreatorId)
    const creators = new Map(rowsIn(M + "MediaCreator", "mediaCreatorId", ids).map(row => [row.mediaCreatorId, row.creatorName]))
    return ids.map(id => creators.get(id))
}
// What the tags of a song say of its album, and else the names of its folders
function toldOf(place, {path}, {album, albumArtist, artist, releaseYear, hasPicture}) {
    const byName = names.songOf(path, place.top)
    const title = clip(album) || byName.album
    const by = clip(albumArtist) || (album ? null : byName.albumArtist)
    const performer = by || clip(artist) || byName.albumArtist
    return {
        title,
        by,
        performer,
        artists: by ? listed(by) : listed(performer).map(leadOf),
        groupKey: title ? digest(["album", by ? plain(by) : digest(albumFolder(path)), albumKey(title)].join("\n")) : null,
        releaseYear: releaseYear ?? null,
        hasPicture: !!hasPicture
    }
}
const isShown = ({mediaItemId}) => catalog.shownBeside([mediaItemId]).size > 0
// The album of a song by what its tags say (said), when that is the one it is on or when it has none yet. What else a scan finds is not settled by one song: when an
// album was given another title, or two have changed theirs, only all of their songs together say so. Such a song stays where it is and waits (settleSongs), as does a new one while
// others are read again; and one that would come into an album that others are shown waits for somebody to say that it belongs there. Answers null, or what its file has
// while it waits
function placeTrack(place, fileRow, track, said) {
    if (heldOf(track).has("parentItemId")) {
        const [own] = track.parentItemId ? rowsIn(ITEM, "mediaItemId", [track.parentItemId]) : []
        if (own && said.hasPicture) coverIn(own, fileRow)
        return null
    }
    const told = toldOf(place, fileRow, said)
    const old = track.parentItemId || null
    if (!told.title) {
        if (told.hasPicture) coverIn(track, fileRow)
        if (old) {
            track.setAll({parentItemId: null}).update()
            catalog.settleAlbums([old])
        }
        return null
    }
    const found = albumFor(place, fileRow, track, told, {own: old})
    const isOwn = !!old && found?.mediaItemId === old
    if (!isOwn && (old || place.isReadAgain?.())) return waiting(said, null)
    if (!isOwn && found && isShown(found)) return waiting(said, found)
    const album = found || newAlbum(place, fileRow, track, told)
    putOn(place, fileRow, track, told, album)
    if (found) settleArtist(album, [told], isOwn)
    return null
}
// asked: the album that others are shown, of which somebody says whether the song belongs there
const waiting = (said, asked) => ({
    ...withWork("MwsAlbum"),
    ...(asked ? {nextWorkDate: null, keptDate: null} : {}),
    albumSaid: JSON.stringify({...said, albumId: asked?.mediaItemId ?? null})
})
function newAlbum(place, fileRow, track, told, fromItemId = null) {
    const work = {place, addedByUserId: track.addedByUserId, itemCount: 0}
    const {title, groupKey, releaseYear, artists} = told
    const album = added(work, addItem(work, fileRow, "MitMusicAlbum", title, {groupKey, releaseYear, fromItemId})).item
    setCreators(album, "McroAlbumArtist", artists)
    return album
}
function putOn(place, fileRow, track, {releaseYear, hasPicture}, {mediaItemId}) {
    const [album] = rowsIn(ITEM, "mediaItemId", [mediaItemId])
    const old = track.parentItemId || null
    if (old !== mediaItemId) {
        notAllOf(album, old)
        track.setAll({parentItemId: mediaItemId}).update()
    }
    if (releaseYear && !album.releaseYear && !heldOf(album).has("releaseYear")) album.setAll({releaseYear}).update()
    coverOf(place, album, fileRow.path)
    if (hasPicture) coverIn(album, fileRow)
}
// An album that only its songs' artists speak for is by whom all of them are by, and by nobody once they differ. isAll: one song that agrees does not say it for the others,
// as several came or were read again
function settleArtist({mediaItemId}, toldList, isAll) {
    const told = toldList.find(({performer}) => performer)
    if (!told || toldList.some(({by}) => by)) return
    const [album] = rowsIn(ITEM, "mediaItemId", [mediaItemId])
    const has = artistsOfAlbum(album)
    const isSaid = has.length > 0 && plain(leadOf(has[0])) === plain(told.artists[0])
    if (isSaid && toldList.length === 1) return
    if (!has.length && !isAll) return
    const leads = leadsOf(rows(ITEM, {parentItemId: mediaItemId}))
    if (leads.size !== 1) setCreators(album, "McroAlbumArtist", [])
    else if (!isSaid) setCreators(album, "McroAlbumArtist", Array.from(leads.values()))
}
// Who songs are by first, by the name as it is compared
function leadsOf(songs) {
    const ids = songs.map(song => song.mediaItemId)
    const links = readIn(M + "MediaItemCreator", "mediaItemId", ids, {roleEnumId: "McroArtist"})
    const first = new Map()
    for (const link of links) {
        const known = first.get(link.mediaItemId)
        if (!known || Number(link.sequenceNum) < Number(known.sequenceNum)) first.set(link.mediaItemId, link)
    }
    const creatorIds = Array.from(first.values(), link => link.mediaCreatorId)
    const found = readIn(M + "MediaCreator", "mediaCreatorId", creatorIds).map(({creatorName}) => leadOf(creatorName))
    return new Map(found.map(name => [plain(name), name]))
}

// ----- songs that wait for their album -----
// The songs of a library whose tags name another album than theirs, once all that changed was read: which album has which title is decided for all of them before one is
// moved, by the songs that were in them. The one that most songs of a title were in, and that keeps none of its own title, is that album still, with its shares, its cover
// and what people did with it: so an album that was renamed, and two whose titles were changed for each other. Other songs come to it, and into an album that has the title
// already, unless others are shown it: then somebody says whether they belong there (MediaProblems.js)
function settleSongs(mediaLibraryId) {
    const targets = moves.holdingLibrary(mediaLibraryId, () => targetsOf(mediaLibraryId))
    // one that fails is tried again after an hour, and stops no other
    for (const target of targets)
        try {
            moves.holdingLibrary(mediaLibraryId, () => settleTarget(target))
        } catch (error) {
            const ids = target.songs.map(({file}) => file.mediaFileId)
            const some = ids.slice(0, 5).join(", ")
            ec.logger.error(
                `The album of ${ids.length} files of media library ${mediaLibraryId} (${some}) was not settled: ${errorText(error)}`
            )
            askLater(ids, false, new Date(Date.now() + 3600000))
        }
}
// When files are due that wait for their album: those that somebody is asked of (isAsked), or the others
function askLater(ids, isAsked, nextWorkDate) {
    for (const part of catalog.slices(ids))
        apart(() => {
            const held = find(FILE, {workStepEnumId: "MwsAlbum"}).condition("mediaFileId", "in", part).orderByKey()
            for (const file of Array.from(held.forUpdate(true).list()))
                if (!file.nextWorkDate === isAsked) file.setAll({nextWorkDate}).update()
        })
}
// Songs that wait for somebody's word on an album that nobody else is shown any more, as its share ended or it is gone: they are placed as others are
function settleAsked() {
    const query = find(FILE, {workStepEnumId: "MwsAlbum", statusId: "MfilPresent", nextWorkDate: null})
    const files = Array.from(query.condition("albumSaid", "is-not-null", null).selectField("mediaFileId,albumSaid").list())
    if (!files.length) return
    const albumIdOf = new Map(files.map(file => [file.mediaFileId, saidOf(file)?.albumId]))
    const shown = catalog.shownBeside(Array.from(albumIdOf.values()).filter(Boolean))
    const free = Array.from(albumIdOf.keys()).filter(id => !shown.has(albumIdOf.get(id)))
    askLater(free, true, now())
}
function saidOf({mediaFileId, albumSaid}) {
    try {
        return JSON.parse(albumSaid || "null")
    } catch (error) {
        ec.logger.error(`What media file ${mediaFileId} says of its album could not be read: ${errorText(error)}`)
        return null
    }
}
// Files that wait for their album, each with its song and what it says: {place, file, track, said, told}
function waitingSongs(files) {
    const places = new Map()
    const editions = new Map(
        readIn(
            EDITION,
            "mediaEditionId",
            files.map(file => file.mediaEditionId)
        ).map(row => [row.mediaEditionId, row.mediaItemId])
    )
    const tracks = new Map(readIn(ITEM, "mediaItemId", Array.from(editions.values())).map(row => [row.mediaItemId, row]))
    return files.flatMap(file => {
        const track = tracks.get(editions.get(file.mediaEditionId))
        const said = track?.itemTypeEnumId === "MitTrack" ? saidOf(file) : null
        if (!said) return []
        const {mediaSourceId} = file
        if (!places.has(mediaSourceId)) places.set(mediaSourceId, catalog.placeOf(rows(SOURCE, {mediaSourceId})[0]))
        const place = places.get(mediaSourceId)
        return [{place, file, track, said, told: toldOf(place, file, said)}]
    })
}
function targetsOf(mediaLibraryId) {
    const files = readIn(
        FILE,
        "mediaSourceId",
        rows(SOURCE, {mediaLibraryId}).map(row => row.mediaSourceId),
        {workStepEnumId: "MwsAlbum", statusId: "MfilPresent"}
    ).filter(file => file.nextWorkDate)
    const all = waitingSongs(files)
    const known = new Set(all.map(({file}) => file.mediaFileId))
    const albumOf = ({place, file, track, told}, options) => albumFor(place, file, track, told, options)
    // one question for all songs that say the same
    const asked = new Map()
    const isOwn = song => {
        const {track, told} = song
        const own = track.parentItemId
        if (!own) return false
        const key = [told.groupKey, plain(leadOf(listed(told.performer)[0])), own].join("\n")
        if (!asked.has(key)) asked.set(key, albumOf(song, {own})?.mediaItemId === own)
        return asked.get(key)
    }
    const isSettled = song => heldOf(song.track).has("parentItemId") || !song.told.title || isOwn(song)
    const settled = all.filter(isSettled)
    const songs = all.filter(song => !settled.includes(song))
    // the songs of one title and artist, or of one title and folder
    const targets = []
    for (const song of songs) {
        const {title, groupKey, performer} = song.told
        const lead = plain(leadOf(listed(performer)[0]))
        const keys = [groupKey].concat(lead ? albumKey(title) + "\n" + lead : [])
        const same = targets.filter(target => keys.some(key => target.keys.has(key)))
        const [target] = same.length ? same : [{keys: new Set(), songs: []}]
        if (!same.length) targets.push(target)
        for (const other of same.slice(1)) {
            for (const key of other.keys) target.keys.add(key)
            target.songs.push(...other.songs)
            targets.splice(targets.indexOf(other), 1)
        }
        for (const key of keys) target.keys.add(key)
        target.songs.push(song)
    }
    // albums that keep none of their songs by what the songs say
    const leaving = Map.groupBy(
        songs.filter(({track}) => track.parentItemId),
        ({track}) => track.parentItemId
    )
    const staying = new Set(
        readIn(ITEM, "parentItemId", Array.from(leaving.keys()))
            .filter(row => !leaving.get(row.parentItemId).some(({track}) => track.mediaItemId === row.mediaItemId))
            .map(row => row.parentItemId)
    )
    const vacated = new Set(Array.from(leaving.keys()).filter(id => !staying.has(id)))
    const pairs = []
    for (const target of targets) {
        // what an album's artist says goes before what its songs say
        target.songs.sort((left, right) => Number(!!right.told.by) - Number(!!left.told.by))
        const asks = new Map(target.songs.map(song => [song.told.groupKey, song]))
        const found = Array.from(asks.values(), song => albumOf(song, {except: vacated})).find(Boolean) || null
        target.albumId = found?.mediaItemId || null
        // an album that songs of one that is read only now made before is that one
        const isPart = !!found?.fromItemId && !heldOf(found).size && !isShared(found)
        const counts = Map.groupBy(target.songs, ({track}) => track.parentItemId)
        for (const [mediaItemId, own] of counts)
            if (vacated.has(mediaItemId) && (!found || (isPart && found.fromItemId === mediaItemId)))
                pairs.push({target, mediaItemId, count: own.length})
    }
    pairs.sort((left, right) => right.count - left.count || (left.mediaItemId < right.mediaItemId ? -1 : 1))
    const given = new Set()
    for (const {target, mediaItemId} of pairs) {
        if (target.renamedId || given.has(mediaItemId)) continue
        target.renamedId = mediaItemId
        given.add(mediaItemId)
    }
    for (const {file} of settled) release(file, null)
    // one that is no song any more, or that says nothing
    for (const file of files) if (!known.has(file.mediaFileId)) release(file, null)
    return targets
}
// Its work is done, but for the small picture of its cover
function release(file, album) {
    const isCover = !!album && rowsIn(ITEM, "mediaItemId", [album.mediaItemId])[0]?.coverFileId === file.mediaFileId
    file.setAll({
        ...withWork(isCover ? "MwsPictures" : "MwsDone"),
        ...(isCover ? {} : {nextWorkDate: null}),
        albumSaid: null
    }).update()
}
// The songs as they are now, those left out that changed meanwhile
function asTheyWere(songs) {
    const now = (entityName, key, rows) => {
        const ids = rows.map(row => row[key])
        return new Map(readIn(entityName, key, ids).map(row => [row[key], row]))
    }
    const files = now(
        FILE,
        "mediaFileId",
        songs.map(song => song.file)
    )
    const tracks = now(
        ITEM,
        "mediaItemId",
        songs.map(song => song.track)
    )
    return songs
        .map(song => ({
            ...song,
            file: files.get(song.file.mediaFileId),
            track: tracks.get(song.track.mediaItemId),
            was: song
        }))
        .filter(
            ({file, track, was}) =>
                file?.workStepEnumId === "MwsAlbum" &&
                file.statusId === "MfilPresent" &&
                file.albumSaid === was.file.albumSaid &&
                !!track &&
                (track.parentItemId || null) === (was.track.parentItemId || null)
        )
}
function settleTarget({songs: were, albumId, renamedId}) {
    const songs = asTheyWere(were)
    const [first] = songs
    if (!first) return
    const rowOf = id => (id ? rowsIn(ITEM, "mediaItemId", [id])[0] : null)
    const found = rowOf(albumId)
    // it went meanwhile: they are looked at again
    if (albumId && !found) return
    const old = rowOf(renamedId)
    const olds = unique(songs.map(({track}) => track.parentItemId || ""))
    const album = old
        ? renamedAlbum(old, found, first.told)
        : found || newAlbum(first.place, first.file, first.track, first.told, olds.length === 1 ? olds[0] || null : null)
    const mayCome = !isShown(album)
    const isIn = ({track}) => track.parentItemId === album.mediaItemId
    const coming = songs.filter(song => mayCome || isIn(song))
    for (const {file, said} of songs) if (!coming.some(song => song.file === file)) file.setAll(waiting(said, album)).update()
    putAll(coming, album)
}
function putAll(songs, album) {
    const olds = unique(songs.map(({track}) => track.parentItemId).filter(Boolean))
    for (const {place, file, track, told} of songs) putOn(place, file, track, told, album)
    const {mediaItemId} = album
    const left = new Set(readIn(ITEM, "parentItemId", olds).map(row => row.parentItemId))
    for (const old of olds) if (!left.has(old)) catalog.handCovers(old, mediaItemId)
    if (songs.length)
        settleArtist(
            album,
            songs.map(({told}) => told),
            true
        )
    for (const {file} of songs) release(file, album)
    const settled = olds.concat(mediaItemId)
    catalog.settleAlbums(settled)
    // an album whose cover was the picture in a song that went has that of another song
    const bare = readIn(ITEM, "parentItemId", catalog.looseCovers(settled)).map(song => song.mediaItemId)
    const editions = readIn(EDITION, "mediaItemId", bare).map(edition => edition.mediaEditionId)
    for (const file of readIn(FILE, "mediaEditionId", editions, {fileRoleEnumId: "MfrContent", workStepEnumId: "MwsDone"}))
        if (file.statusId === "MfilPresent") file.setAll(withWork("MwsDetails")).update()
}
// What somebody says of files whose songs wait for an album that others are shown: they belong there, or are on one of that title that nobody else is shown.
// albumIds: those for which who says so may answer (MediaShares.js keptAlbums). In the caller's transaction. Answers how many were settled
function sayAlbum(files, isThere, albumIds = []) {
    const songs = waitingSongs(files.filter(isAskedSong)).filter(({said}) => !isThere || albumIds.includes(said.albumId))
    for (const mediaLibraryId of unique(songs.map(({track}) => track.mediaLibraryId)).sort())
        moves.holdingLibrary(mediaLibraryId, () => {}, true)
    for (const song of songs) {
        const {place, file, track, said, told} = song
        const [asked] = said.albumId ? rowsIn(ITEM, "mediaItemId", [said.albumId]) : []
        const known = isThere && asked && !asked.emptiedDate ? asked : null
        const own = track.parentItemId
        const album = known || albumFor(place, file, track, told, {own, isUnshown: true}) || newAlbum(place, file, track, told)
        putAll([song], album)
    }
    return songs.length
}
const isAskedSong = file =>
    file.statusId === "MfilPresent" && file.workStepEnumId === "MwsAlbum" && !file.nextWorkDate && !!file.albumSaid

;({placeTrack, settleSongs, settleAsked, sayAlbum, saidOf, isAskedSong, albumNamed})
