// What a person says of songs and albums (mr-home plan/design-media.md §4 and §6; MediaMusicServices.xml update#MusicItems): titles, artists, the album that a song is on
// and its place there, a year and genres. As in MediaEditing.js it is kept with the item and held against its files (heldFields), which nothing here writes to, until
// somebody takes the file's own word again, and an undo puts back what is still as that change left it. Who may change an item is who may take it away
// (MediaItems.js itemsFor). An album is there as long as it has songs: songs that are given another album's title go there. One that is left without any is kept for a
// day, removed, so that an undo has it back with its shares, its cover and what people marked. Into an album that others are shown a song comes as one into a playlist:
// where a guest has it, from who may share with guests (MediaShares.js keptAlbums). CC0 plus patent grant.
const {find, text, toMillis, unique, yes} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {denied, given} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const catalog = ec.resource.script("component://mr-mantle/service/mantle/media/MediaCatalog.js")
const grouping = ec.resource.script("component://mr-mantle/service/mantle/media/MediaGrouping.js")
const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const {reader} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaAccess.js")
const {keptAlbums} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaShares.js")
const albums = ec.resource.script("component://mr-mantle/service/mantle/media/MediaAlbums.js")
const names = ec.resource.script("component://mr-mantle/service/mantle/media/MediaNames.js")
const {itemsFor, filesOf} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaItems.js")
const {M, ITEM, EDITION, LIBRARY, asSystem, heldOf, make, readIn} = catalog
const [ALBUM, TRACK] = ["MitMusicAlbum", "MitTrack"]
const L = words => ec.l10n.localize(words)
const says = (words, values) => ec.resource.expand(L(words), "", values)

// The name of each field in heldFields. A number has the most that it may be
const MARKS = {
    title: "title",
    artistName: "creators",
    albumTitle: "parentItemId",
    trackNum: "trackNum",
    discNum: "discNum",
    releaseYear: "releaseYear",
    genre: "tags"
}
const MOST = {trackNum: 9999, discNum: 999, releaseYear: 2200}
// As many as one change has: 1000 albums with their songs
const MOST_BACK = 20000
const FIELDS = {
    [TRACK]: Object.keys(MARKS),
    [ALBUM]: ["title", "artistName", "releaseYear"]
}
const artistRole = item => (item.itemTypeEnumId === ALBUM ? "McroAlbumArtist" : "McroArtist")

// ----- as it is -----
function namesOf(items) {
    const ids = items.map(item => item.mediaItemId)
    const links = readIn(M + "MediaItemCreator", "mediaItemId", ids)
    links.sort((left, right) => (Number(left.sequenceNum) || 0) - (Number(right.sequenceNum) || 0))
    const creators = new Map(
        readIn(
            M + "MediaCreator",
            "mediaCreatorId",
            links.map(link => link.mediaCreatorId)
        ).map(row => [row.mediaCreatorId, row.creatorName])
    )
    const tagLinks = readIn(M + "MediaItemTag", "mediaItemId", ids)
    const tags = new Map(
        readIn(
            M + "MediaTag",
            "mediaTagId",
            tagLinks.map(link => link.mediaTagId),
            {tagTypeEnumId: "MttGenre"}
        ).map(row => [row.mediaTagId, row.tagName])
    )
    return {
        artistOf: item =>
            links
                .filter(link => link.mediaItemId === item.mediaItemId && link.roleEnumId === artistRole(item))
                .map(link => creators.get(link.mediaCreatorId))
                .join("; ") || null,
        genreOf: ({mediaItemId}) =>
            tagLinks
                .filter(link => link.mediaItemId === mediaItemId && tags.has(link.mediaTagId))
                .map(link => tags.get(link.mediaTagId))
                .sort()
                .join("; ") || null
    }
}
// What is said of each item, by field: {value, isOfFile}, of an album its artist too
function statesOf(items) {
    const albums = new Map(
        readIn(
            ITEM,
            "mediaItemId",
            items.map(item => item.parentItemId)
        ).map(row => [row.mediaItemId, row])
    )
    const {artistOf, genreOf} = namesOf([...items, ...albums.values()])
    const valueOf = {
        title: item => item.title ?? null,
        artistName: artistOf,
        albumTitle: item => albums.get(item.parentItemId)?.title ?? null,
        genre: genreOf
    }
    return new Map(
        items.map(item => {
            const held = heldOf(item)
            const stateOf = name => ({
                value: valueOf[name] ? valueOf[name](item) : item[name] == null ? null : Number(item[name]),
                isOfFile: !held.has(MARKS[name]),
                ...(name === "albumTitle"
                    ? {
                          albumId: item.parentItemId ?? null,
                          artistName: albums.has(item.parentItemId) ? artistOf(albums.get(item.parentItemId)) : null
                      }
                    : {})
            })
            return [item.mediaItemId, Object.fromEntries(FIELDS[item.itemTypeEnumId].map(name => [name, stateOf(name)]))]
        })
    )
}
const isSameState = (left, right) =>
    yes(left.isOfFile) === yes(right.isOfFile) &&
    text(left.value) === text(right.value) &&
    text(left.albumId) === text(right.albumId)

// ----- writing -----
const locked = ids => Array.from(find(ITEM).condition("mediaItemId", "in", ids).orderByKey().forUpdate(true).list())
// Who changes the names and the albums of a library waits for who does so already
function holdLibraries(items) {
    for (const mediaLibraryId of unique(items.map(item => item.mediaLibraryId)).sort())
        find(LIBRARY, {mediaLibraryId}).forNoKeyUpdate(true).one()
}
// The item as one of which nothing is held, for what a person says
const free = item => ({mediaItemId: item.mediaItemId, mediaLibraryId: item.mediaLibraryId, heldFields: null})
function albumOf(item, title, artistName) {
    const {mediaLibraryId} = item
    const artists = grouping.listed(artistName)
    const found = albums.albumNamed(mediaLibraryId, title, artists[0])
    if (found) return found.mediaItemId
    const album = make(ITEM, {
        mediaLibraryId,
        mediaSourceId: item.mediaSourceId,
        itemTypeEnumId: ALBUM,
        title,
        sortTitle: names.sortable(title),
        releaseYear: item.releaseYear ?? null,
        addedDate: ec.user.nowTimestamp,
        addedByUserId: item.addedByUserId
    })
    make(EDITION, {mediaItemId: album.mediaItemId, editionTypeEnumId: "MetOriginal", sequenceNum: 1})
    grouping.setCreators(album, "McroAlbumArtist", artists)
    return album.mediaItemId
}
// The album of an undo, when it is one of the item's own library that is there still, or that was left without songs. What it is, is asked of the row: a find of one by its key leaves out what else is
// in its map
function albumThere({mediaLibraryId}, albumId) {
    const row = text(albumId) ? find(ITEM, {mediaItemId: text(albumId)}).one() : null
    const isAlbum =
        row?.itemTypeEnumId === ALBUM && row.mediaLibraryId === mediaLibraryId && (!row.removedDate || !!row.emptiedDate)
    return isAlbum ? row.mediaItemId : null
}
// One field of an item as a person says it, held against its files, or with isOfFile given back to them
function writeField(item, name, {value, albumId, artistName, isOfFile = false}) {
    const held = heldOf(item)
    if (isOfFile) held.delete(MARKS[name])
    else held.add(MARKS[name])
    const values = {heldFields: Array.from(held).join(",") || null}
    if (name === "title") Object.assign(values, {title: value, sortTitle: names.sortable(value)})
    else if (name === "artistName") grouping.setCreators(free(item), artistRole(item), grouping.listed(value))
    else if (name === "genre") grouping.setTags(free(item), "MttGenre", grouping.listed(value))
    else if (name === "albumTitle") {
        values.parentItemId = albumThere(item, albumId) || (value ? albumOf(item, value, artistName) : null)
        // it has a song that a person put there
        const [album] = values.parentItemId ? readIn(ITEM, "mediaItemId", [values.parentItemId]) : []
        if (album) grouping.notAllOf(album, null)
    } else values[name] = value
    catalog.write(item, values)
}
function wordFrom(name, value) {
    const said = names.clip(value)
    if (name === "title" && !said) denied("TITLE_REQUIRED", L("Give it a title"))
    if (!MOST[name] || !said) return said
    const number = Number(said)
    if (!Number.isInteger(number) || number < 0 || number > MOST[name])
        denied("NUMBER_UNKNOWN", says("Give a whole number, ${most} at the most", {most: MOST[name]}))
    return number
}
// Those whose albums are others now, settled, and read again for the picture of a new one
function finish(before, items, again) {
    const now = readIn(
        ITEM,
        "mediaItemId",
        items.map(item => item.mediaItemId)
    )
    const moved = now.filter(row => (row.parentItemId || null) !== (before.get(row.mediaItemId) || null))
    const left = new Set(
        readIn(
            ITEM,
            "parentItemId",
            moved.map(row => before.get(row.mediaItemId))
        ).map(row => row.parentItemId)
    )
    const leftDate = ec.user.nowTimestamp
    for (const row of moved) {
        const old = before.get(row.mediaItemId)
        catalog.write(row, {leftAlbumId: old || null, leftDate: old ? leftDate : null})
        if (old && row.parentItemId && !left.has(old)) catalog.handCovers(old, row.parentItemId)
    }
    const albumIds = unique(moved.flatMap(row => [before.get(row.mediaItemId), row.parentItemId]).filter(Boolean))
    // those that have songs again
    const backAgain = readIn(
        ITEM,
        "mediaItemId",
        moved.map(row => row.parentItemId)
    ).filter(album => album.emptiedDate)
    const without = backAgain.map(catalog.takeCovers).filter(Boolean)
    catalog.settleAlbums(albumIds, {isKept: true})
    const bare = readIn(ITEM, "parentItemId", without.concat(catalog.looseCovers(albumIds)))
    const isAgain = row => moved.includes(row) || again.has(row.mediaItemId)
    const files = filesOf(now.filter(isAgain).concat(bare.filter(song => !now.some(row => row.mediaItemId === song.mediaItemId))))
        .map(({file}) => file)
        .filter(file => file.statusId === "MfilPresent" && file.fileRoleEnumId === "MfrContent")
    for (const file of files) file.setAll(catalog.withWork("MwsDetails")).update()
    const mediaFileIdList = files.map(file => file.mediaFileId).sort()
    // a few are read before the answer, and the rest when the next minute begins
    if (mediaFileIdList.length && mediaFileIdList.length <= 20)
        ec.service.special().name("mantle.media.MediaWorkServices.read#MediaDetails").parameters({mediaFileIdList}).runOnCommit()
}
// Whether a song was on an album until a correction took it from there, by what is kept with the song, and nobody has the album by a share who had it not then
function wasThere({leftAlbumId, leftDate}, albumId) {
    if (!leftDate || leftAlbumId !== albumId) return false
    const left = toMillis(leftDate)
    const isIn = time => share => !(toMillis(share.fromDate) > time) && !(share.thruDate && toMillis(share.thruDate) <= time)
    const whom = share => [share.userId, share.userGroupId].join(" ")
    const shares = readIn(M + "MediaShare", "mediaItemId", [albumId])
    const then = new Set(shares.filter(isIn(left)).map(whom))
    return shares.filter(isIn(Date.now())).every(share => then.has(whom(share)))
}
// Changes the items by work(item, set), set(name, state) being each change of a field; answers {changedCount, undoList}. All of it, or none where a song would come into an album
// into which the user puts none. isUndo: but for those that go back where they were
function change(ids, work, {isUndo = false} = {}) {
    const {comingIds, ...out} = changeAll(ids, work, isUndo)
    // asked as the user, whose right it is, of the albums that the songs are on now
    const [why] = comingIds.length ? keptAlbums(comingIds, reader()).values() : []
    if (why) denied("PERMISSION_DENIED", why)
    return out
}
function changeAll(ids, work, isUndo) {
    return asSystem(() => {
        holdLibraries(readIn(ITEM, "mediaItemId", ids))
        const items = locked(ids)
        const was = statesOf(items)
        const parents = new Map(items.map(item => [item.mediaItemId, item.parentItemId || null]))
        const lefts = new Map(items.map(({mediaItemId, leftAlbumId, leftDate}) => [mediaItemId, {leftAlbumId, leftDate}]))
        const again = new Set()
        const changed = new Set()
        for (const item of items)
            work(item, was.get(item.mediaItemId), (name, state) => {
                writeField(item, name, state)
                changed.add(item.mediaItemId)
                if (state.isOfFile) again.add(item.mediaItemId)
            })
        const some = readIn(ITEM, "mediaItemId", Array.from(changed))
        const states = statesOf(some)
        const isComing = ({mediaItemId, parentItemId}) =>
            !!parentItemId &&
            parentItemId !== parents.get(mediaItemId) &&
            !(isUndo && wasThere(lefts.get(mediaItemId), parentItemId))
        const comingIds = unique(some.filter(isComing).map(row => row.parentItemId))
        finish(parents, some, again)
        const undoList = some
            .map(({mediaItemId, itemTypeEnumId}) => {
                const [before, now] = [was.get(mediaItemId), states.get(mediaItemId)]
                const others = FIELDS[itemTypeEnumId].filter(name => !isSameState(before[name], now[name]))
                const partOf = all => Object.fromEntries(others.map(name => [name, all[name]]))
                return others.length ? {mediaItemId, was: partOf(before), now: partOf(now)} : null
            })
            .filter(Boolean)
        return {changedCount: changed.size, undoList, comingIds}
    })
}

// ----- update#MusicItems -----
function update(parameters) {
    const back = Array.from(parameters.backList || [])
    if (back.length) return takeBack(back)
    const items = itemsFor(parameters.mediaItemIdList, {withTracks: false})
    const type = items[0].itemTypeEnumId
    if (!FIELDS[type] || items.some(item => item.itemTypeEnumId !== type))
        denied("KIND_DIFFERS", L("Choose songs or albums, not both"))
    const ids = items.map(item => item.mediaItemId)
    const ofFile = unique(Array.from(parameters.fileFieldList || [], text))
    if (ofFile.some(name => !FIELDS[TRACK].includes(name)) || (ofFile.length && type === ALBUM))
        denied("FIELD_UNKNOWN", L("That is not available"))
    if (ids.length > 1 && (given(parameters, "title") || given(parameters, "trackNum")))
        denied("ONE_TITLE", L("Give one song or album a title or a number at a time"))
    const said = FIELDS[type].filter(name => given(parameters, name) && !ofFile.includes(name))
    const words = Object.fromEntries(said.map(name => [name, wordFrom(name, parameters[name])]))
    const albumArtist = names.clip(parameters.albumArtistName)
    const own = change(ids, (item, was, set) => {
        for (const name of said) {
            if (name !== "albumTitle") set(name, {value: words[name]})
            // of who the album is that the song is on now, or who performs it
            else
                set(name, {
                    value: words[name],
                    artistName: albumArtist || was[name].artistName || words.artistName || was.artistName.value
                })
        }
        for (const name of ofFile) set(name, {...was[name], isOfFile: true})
    })
    // a genre is said of songs
    if (type !== ALBUM || !given(parameters, "genre")) return {...own, leftCount: 0}
    const songs = itemsFor(ids).filter(item => item.itemTypeEnumId === TRACK)
    const genre = wordFrom("genre", parameters.genre)
    const others = change(
        songs.map(item => item.mediaItemId),
        (item, was, set) => set("genre", {value: genre})
    )
    return {changedCount: ids.length, leftCount: 0, undoList: own.undoList.concat(others.undoList)}
}
// An undoList: each field as it was, where it is still as that change left it. What somebody corrected since stays, as does an item that is not there any more or
// not the user's to change, and is counted (leftCount)
function takeBack(backList) {
    const isMap = value => !!value && typeof value === "object"
    if (backList.length > MOST_BACK || !backList.every(row => isMap(row) && isMap(row.was) && isMap(row.now)))
        denied("LIST_UNKNOWN", L("That is no list of what was changed"))
    const rowOf = new Map(backList.map(row => [text(row.mediaItemId), row]))
    const ids = catalog
        .slices(Array.from(rowOf.keys()))
        .flatMap(part => itemsFor(part, {withTracks: false, isPart: true}))
        .filter(item => FIELDS[item.itemTypeEnumId])
        .map(item => item.mediaItemId)
    let wholeCount = 0
    const {changedCount} = ids.length
        ? change(
              ids,
              (item, states, set) => {
                  const {was, now} = rowOf.get(item.mediaItemId)
                  const asked = FIELDS[item.itemTypeEnumId].filter(name => was?.[name] && now?.[name])
                  const due = asked.filter(name => isSameState(states[name], now[name]))
                  if (due.length === asked.length) wholeCount++
                  for (const name of due) {
                      const {value, albumId, artistName, isOfFile} = was[name]
                      // an album that went with its last song is made again as it was called, which its files may not say
                      const isGone = name === "albumTitle" && !!text(value) && !albumThere(item, albumId)
                      const state = {value: wordFrom(name, value), albumId, artistName: names.clip(artistName)}
                      set(name, {...state, isOfFile: yes(isOfFile) && !isGone})
                  }
              },
              {isUndo: true}
          )
        : {changedCount: 0}
    return {changedCount, leftCount: rowOf.size - wholeCount, undoList: []}
}

// get#SharedAlbums: of the libraries of these songs the albums into which the user puts no song, as a guest has them, each with why: {mediaItemId, title, artistName, keptText},
// and artistList, by whom an album is that is given to these songs with no artist (update)
function sharedAlbums({mediaItemIdList}) {
    const items = itemsFor(mediaItemIdList, {withTracks: false})
    const libraryIds = unique(items.map(item => item.mediaLibraryId))
    // keptAlbums asks which of the shares are of now
    const isShared = households.conditionOf({
        _exists: M + "MediaShare",
        _on: {mediaItemId: "mediaItemId"},
        _where: {fromDate: null, _comp: "is-not-null"}
    })
    const rows = Array.from(
        find(ITEM, {itemTypeEnumId: ALBUM, removedDate: null})
            .condition("mediaLibraryId", "in", libraryIds)
            .condition(isShared)
            .orderByKey()
            .list()
    )
    const kept = rows.length
        ? keptAlbums(
              rows.map(row => row.mediaItemId),
              reader()
          )
        : new Map()
    const found = rows.filter(row => kept.has(row.mediaItemId))
    const {artistOf} = namesOf(found)
    const artists = Array.from(
        found.length ? statesOf(items).values() : [],
        was => was.albumTitle?.artistName || was.artistName.value
    )
    return {
        artistList: unique(artists.filter(Boolean)),
        albumList: found.map(row => ({
            mediaItemId: row.mediaItemId,
            title: row.title,
            artistName: artistOf(row),
            keptText: kept.get(row.mediaItemId)
        }))
    }
}

;({update, sharedAlbums})
