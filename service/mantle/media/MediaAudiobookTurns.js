// "It is a book" of an album of music, "It is music" of a book, and what takes either back (mr-home plan/design-media.md §4, §6; MediaAudiobookServices.xml). For who manages the library.
//
// The item is the same one before and after, so its shares, its favorites and its cover stay, and who had the songs by the album has the parts. Its songs are kept for a day as an album without songs is
// (emptiedDate, removed): with their places in playlists, their shares, tags and marks, all of which show nothing meanwhile. What else was another before is in MediaItemFormer for that
// day (remember), also once that was taken back (isUndone): by the edition that is the audiobook, so it holds when the book is joined with one to read, whichever of the two items stays, and when they are
// parted. To take it back the joins since are taken back first (alone). Turning it the other way within the day takes all of that again (turn), whether by the undo or by the other answer; after it songs are made anew from the
// parts, and the song that a playlist had is in it no more.
//
// What somebody did meanwhile stays: the title, fields that were corrected, and in a playlist that is another since the songs are at its end. People's places and bookmarks in a book stay
// with the edition while it is music for that day; the places are kept for a year besides (MediaKeptPlaces.js), and the bookmarks and notes go, which counts says before. CC0 plus patent grant.
const {find, json, rows, text, toMillis, unique, yes} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {denied} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const catalog = ec.resource.script("component://mr-mantle/service/mantle/media/MediaCatalog.js")
const grouping = ec.resource.script("component://mr-mantle/service/mantle/media/MediaGrouping.js")
const names = ec.resource.script("component://mr-mantle/service/mantle/media/MediaNames.js")
const keptPlaces = ec.resource.script("component://mr-mantle/service/mantle/media/MediaKeptPlaces.js")
const {partsOf, structureOf, contentsOf, libraryOf} = ec.resource.script(
    "component://mr-mantle/service/mantle/media/MediaAudiobooks.js"
)
const {counters} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaCollections.js")
const {M, ITEM, EDITION, FILE, LIBRARY, SOURCE, readIn, heldOf} = catalog
const [CHAPTER, CREATOR, MAKER, FORMER] = ["MediaChapter", "MediaCreator", "MediaItemCreator", "MediaItemFormer"].map(
    name => M + name
)
const [COLLECTION, LINK] = [M + "MediaCollection", M + "MediaCollectionItem"]
const [BOOK, ALBUM, TRACK, SPOKEN] = ["MitBook", "MitMusicAlbum", "MitTrack", "MetAudiobook"]
const [AUTHOR, ALBUM_ARTIST, ARTIST] = ["McroAuthor", "McroAlbumArtist", "McroArtist"]
const DAY = 86400000
const L = words => ec.l10n.localize(words)
const says = (words, values) => ec.resource.expand(L(words), "", values)
const number = value => (value == null ? null : Number(String(value)))
const idsOf = list => list.map(row => row.mediaItemId)
const itemNow = ({mediaItemId}) => rows(ITEM, {mediaItemId})[0]
// The item as one of which nothing is held, for what follows from what a person says
const free = ({mediaItemId, mediaLibraryId}) => ({mediaItemId, mediaLibraryId, heldFields: null})

// ----- who made it, and its genres -----
// Of an item by role, and by edition where it is of one: [{roleEnumId, mediaEditionId, creatorNames}]
function creatorsOf({mediaItemId}) {
    const links = rows(MAKER, {mediaItemId}).sort((left, right) => number(left.sequenceNum) - number(right.sequenceNum))
    const ids = links.map(link => link.mediaCreatorId)
    const nameOf = new Map(readIn(CREATOR, "mediaCreatorId", ids).map(row => [row.mediaCreatorId, row.creatorName]))
    const byRole = Map.groupBy(links, link => link.roleEnumId + " " + (link.mediaEditionId || ""))
    return Array.from(byRole.values(), some => ({
        roleEnumId: some[0].roleEnumId,
        mediaEditionId: some[0].mediaEditionId || null,
        creatorNames: some.map(link => nameOf.get(link.mediaCreatorId))
    }))
}
const namesIn = (creators, roleEnumId) => creators.find(row => row.roleEnumId === roleEnumId)?.creatorNames || []
// These, and no others
function setAllCreators(item, creators) {
    const keyOf = row => row.roleEnumId + " " + (row.mediaEditionId || "")
    const keys = new Set(creators.map(keyOf))
    const others = creatorsOf(item).filter(row => !keys.has(keyOf(row)))
    for (const {roleEnumId, mediaEditionId, creatorNames} of creators.concat(others.map(row => ({...row, creatorNames: []}))))
        grouping.setCreators(free(item), roleEnumId, creatorNames, mediaEditionId)
}
const genresOf = ids =>
    unique(
        readIn(
            M + "MediaTag",
            "mediaTagId",
            unique(readIn(M + "MediaItemTag", "mediaItemId", ids).map(link => link.mediaTagId)),
            {tagTypeEnumId: "MttGenre"}
        ).map(row => row.tagName)
    )

// ----- places in playlists and on bookshelves -----
const linksOf = mediaCollectionId => rows(LINK, {mediaCollectionId})
// What a collection has in which order, to know later whether it is another since
const orderTag = links =>
    catalog.digest(
        links
            .map(link => link.itemSeqId + ":" + link.sequenceNum)
            .sort()
            .join()
    )
// Of the collections that have any of these items: {mediaCollectionId: orderTag}
const orderTags = ids =>
    Object.fromEntries(
        unique(readIn(LINK, "mediaItemId", ids).map(link => link.mediaCollectionId)).map(id => [id, orderTag(linksOf(id))])
    )
const byPlace = (left, right) =>
    number(left.sequenceNum) - number(right.sequenceNum) || (left.itemSeqId < right.itemSeqId ? -1 : 1)
// The songs are in their playlists again: those of one that is another since at its end. Answers how many are there, by playlist
function playlistsAgain(ids, tags) {
    const atEnd = new Map()
    for (const [mediaCollectionId, some] of Map.groupBy(readIn(LINK, "mediaItemId", ids), link => link.mediaCollectionId)) {
        const links = linksOf(mediaCollectionId)
        if (orderTag(links) === tags[mediaCollectionId]) continue
        const next = counters(links)
        for (const link of some.sort(byPlace)) link.setAll({sequenceNum: next().sequenceNum}).update()
        const [row] = rows(COLLECTION, {mediaCollectionId})
        if (row && !row.deletedDate) atEnd.set(mediaCollectionId, some.length)
    }
    return atEnd
}
// An album is on no bookshelf. Answers the rows that were there, for the undo
function leaveShelves({mediaItemId}) {
    const links = rows(LINK, {mediaItemId})
    const covers = rows(COLLECTION, {coverItemId: mediaItemId})
    const isCover = link => covers.some(row => row.mediaCollectionId === link.mediaCollectionId)
    const shelfList = links.map(link => ({
        ...Object.fromEntries(
            ["mediaCollectionId", "itemSeqId", "sequenceNum", "addedByUserId", "givenByUserId"].map(name => [
                name,
                link[name] ?? null
            ])
        ),
        addedTime: toMillis(link.addedDate),
        isCover: isCover(link)
    }))
    for (const link of links) link.delete()
    for (const row of covers) row.setAll({coverItemId: null}).update()
    // as they are without it
    const tags = Object.fromEntries(shelfList.map(row => [row.mediaCollectionId, orderTag(linksOf(row.mediaCollectionId))]))
    return shelfList.map(row => ({...row, orderTag: tags[row.mediaCollectionId]}))
}
function shelvesAgain({mediaItemId}, shelfList) {
    for (const {mediaCollectionId, isCover, orderTag: was, addedTime, ...place} of shelfList) {
        const [row] = rows(COLLECTION, {mediaCollectionId})
        if (!row) continue
        const links = linksOf(mediaCollectionId)
        const values = orderTag(links) === was ? place : {...place, ...counters(links)()}
        ec.entity
            .makeValue(LINK)
            .setAll({...values, mediaCollectionId, mediaItemId, addedDate: addedTime ? new Date(addedTime) : null})
            .create()
        if (isCover && !row.coverItemId) row.setAll({coverItemId: mediaItemId}).update()
    }
}

// ----- one kind made the other -----
// What an item is now that turning it changes, for a day: MediaItemFormer. more: of its songs or its bookshelves
function remember(item, more) {
    const {mediaItemId, itemTypeEnumId, groupKey, coverFileId, placeholder} = item
    const former = {
        heldFields: Array.from(heldOf(item)),
        groupKey: groupKey ?? null,
        coverFileId: coverFileId ?? null,
        placeholder: placeholder ?? null,
        creators: creatorsOf(item),
        genres: genresOf([mediaItemId]),
        ...more
    }
    return ({mediaEditionId}) => {
        const nowHeld = Array.from(heldOf(itemNow(item)))
        find(FORMER, {mediaEditionId}).deleteAll()
        const formerText = JSON.stringify({...former, nowHeld})
        ec.entity
            .makeValue(FORMER)
            .setAll({mediaEditionId, mediaItemId, itemTypeEnumId, formerText, turnedDate: catalog.now()})
            .create()
    }
}
// The row of what one of its editions was before somebody said what the item is now, or null
function turnedOf({mediaItemId, itemTypeEnumId}) {
    const ids = rows(EDITION, {mediaItemId}).map(edition => edition.mediaEditionId)
    return readIn(FORMER, "mediaEditionId", ids).find(row => row.itemTypeEnumId !== itemTypeEnumId) || null
}
const formerOf = item => {
    const row = turnedOf(item)
    return row ? {...json(row.formerText), saidOfId: row.mediaItemId} : null
}
// Whether what was said of it may be taken back
const isTurned = item => {
    const row = turnedOf(item)
    return !!row && row.isUndone !== "Y"
}
// The item as it was, but for what a person said of it since
function asBefore(item, former) {
    // that its book was joined or parted meanwhile says nothing of an album
    const isOfBook = name => name === "editions" && item.itemTypeEnumId === BOOK
    const since = Array.from(heldOf(item)).filter(name => !former.nowHeld.includes(name) && !isOfBook(name))
    const isSaid = name => since.includes(name)
    const values = {groupKey: former.groupKey, heldFields: former.heldFields.concat(since).join(",") || null}
    if (!isSaid("coverFileId") && (!former.coverFileId || rows(FILE, {mediaFileId: former.coverFileId}).length))
        Object.assign(values, {coverFileId: former.coverFileId, placeholder: former.placeholder})
    catalog.write(itemNow(item), values)
    if (!isSaid("creators")) setAllCreators(item, former.creators)
    if (!isSaid("tags")) grouping.setTags(free(item), "MttGenre", former.genres)
}
const isGone = row => !!row.removedDate

// False for an album without a file
function toBook(album, former) {
    const {mediaItemId} = album
    // one that was removed stays so, and is no part
    const [songs, removed] = [false, true].map(isIt =>
        rows(ITEM, {parentItemId: mediaItemId}).filter(row => isGone(row) === isIt)
    )
    const songIds = idsOf(songs)
    const files = contentsOf(songIds)
    if (!files.length) return null
    const songOf = new Map(songs.map(song => [song.mediaItemId, song]))
    const ofEdition = new Map(
        readIn(EDITION, "mediaItemId", songIds).map(row => [row.mediaEditionId, songOf.get(row.mediaItemId)])
    )
    const made = creatorsOf(album)
    const done = remember(album, {
        files: Object.fromEntries(files.map(file => [file.mediaFileId, [file.mediaEditionId, number(file.partNum)]])),
        removedIds: idsOf(removed),
        orderTags: orderTags(songIds)
    })
    const authors = namesIn(made, ALBUM_ARTIST).length ? namesIn(made, ALBUM_ARTIST) : namesIn(creatorsOf(songs[0]), ARTIST)
    const genres = genresOf(songIds)

    const [own] = rows(EDITION, {mediaItemId})
    const edition = own || catalog.make(EDITION, {mediaItemId, sequenceNum: 1, editionTypeEnumId: SPOKEN})
    const {mediaEditionId} = edition
    // the songs' order, that of the names where not all say one. What a person said of it stays, whatever the tags say as the files are read again
    const isSaid = song => ["trackNum", "discNum"].some(name => heldOf(song).has(name))
    const isOrdered = songs.some(isSaid)
    const hasChapters = new Set(rows(CHAPTER, {mediaEditionId}).map(row => row.mediaFileId))
    for (const file of files) {
        const song = ofEdition.get(file.mediaEditionId)
        const {title, durationMs} = song
        const {mediaFileId} = file
        // that of a book that was music for a while is there still
        const trackOrder = former && !isOrdered ? file.trackOrder : grouping.trackOrder(song)
        // its file is read again, for the chapters in it; until then the part is one
        file.setAll({mediaEditionId, partNum: null, trackOrder, ...catalog.withWork("MwsDetails")}).update()
        if (hasChapters.has(mediaFileId)) continue
        const values = {mediaEditionId, chapterSeqId: mediaFileId + "_0001", title, depth: 1, mediaFileId}
        ec.entity
            .makeValue(CHAPTER)
            .setAll({...values, startMs: 0, endMs: number(durationMs) || 0})
            .create()
    }
    grouping.orderParts(mediaEditionId)
    for (const song of removed) song.setAll({parentItemId: null}).update()
    const emptiedDate = catalog.now()
    for (const song of songs) song.setAll({emptiedDate, removedDate: emptiedDate}).update()
    catalog.write(album, {itemTypeEnumId: BOOK})
    if (former) {
        asBefore(album, former)
        shelvesAgain(album, former.shelfList || [])
    } else {
        // a scan finds it by the folder and the title. One of several folders is not theirs to say
        const isOneFolder = unique(files.map(file => grouping.albumFolder(file.path))).length === 1
        const values = isOneFolder
            ? {groupKey: grouping.bookKey(files[0].path, album.title)}
            : {groupKey: null, heldFields: catalog.holding(album, "editions")}
        catalog.write(itemNow(album), values)
        setAllCreators(album, [{roleEnumId: AUTHOR, mediaEditionId: null, creatorNames: authors}])
        grouping.setTags(free(album), "MttGenre", genres)
    }
    if (isOrdered) catalog.write(itemNow(album), {heldFields: catalog.holding(itemNow(album), "partOrder")})
    catalog.write(rows(EDITION, {mediaEditionId})[0], {editionTypeEnumId: SPOKEN, ...structureOf(partsOf({mediaEditionId}))})
    catalog.settleItems([mediaItemId])
    done(edition)
    return new Map()
}
// Answers how many songs are at the end of which playlist, or null for a book without a file. isSaid: somebody says that it is music, and nobody is asked of it again
function toMusic(book, former, isSaid) {
    const {mediaItemId, mediaLibraryId} = book
    const editions = rows(EDITION, {mediaItemId})
    const edition = editions.find(row => row.editionTypeEnumId === SPOKEN)
    if (editions.length > 1)
        denied(
            "OTHER_EDITIONS",
            says("“${title}” is there to be read too. Separate the audiobook from it first", {title: book.title})
        )
    const parts = edition ? partsOf(edition) : []
    if (!parts.length) return null
    const {mediaEditionId} = edition
    keptPlaces.keep([edition])
    const done = remember(book, {shelfList: leaveShelves(book)})
    const made = creatorsOf(book)
    const authors = namesIn(made, AUTHOR)
    const genres = genresOf([mediaItemId])

    const was = parts.map(({file}) => former?.files?.[file.mediaFileId] || [])
    const own = new Map(
        readIn(EDITION, "mediaEditionId", was.map(([id]) => id).filter(Boolean)).map(row => [row.mediaEditionId, row.mediaItemId])
    )
    // of the item that was the album, which may be another by a join
    const parents = [mediaItemId, former?.saidOfId]
    const kept = new Map(
        readIn(ITEM, "mediaItemId", Array.from(own.values()), {itemTypeEnumId: TRACK})
            .filter(song => song.emptiedDate && (!song.parentItemId || parents.includes(song.parentItemId)))
            .map(song => [song.mediaItemId, song])
    )
    catalog.write(edition, {editionTypeEnumId: "MetOriginal", durationMs: null, structureTag: null})
    const songIds = parts.map(({file, chapters, durationMs}, index) => {
        const [editionId, partNum] = was[index]
        const song = kept.get(own.get(editionId))
        if (song) {
            song.setAll({parentItemId: mediaItemId, emptiedDate: null, removedDate: null}).update()
            file.setAll({mediaEditionId: editionId, partNum, ...catalog.withWork("MwsDetails")}).update()
            return song.mediaItemId
        }
        const {top} = catalog.placeOf(rows(SOURCE, {mediaSourceId: file.mediaSourceId})[0])
        const byName = names.songOf(file.path, top)
        const title = (chapters.length === 1 && chapters[0].title) || byName.title
        // its file says the rest as it is read again
        const fresh = catalog.make(ITEM, {
            mediaLibraryId,
            mediaSourceId: file.mediaSourceId,
            itemTypeEnumId: TRACK,
            parentItemId: mediaItemId,
            title,
            sortTitle: names.sortable(title),
            trackNum: byName.trackNum ?? null,
            discNum: byName.discNum ?? null,
            durationMs,
            addedDate: book.addedDate,
            addedByUserId: book.addedByUserId
        })
        const {mediaEditionId: ownId} = catalog.make(EDITION, {
            mediaItemId: fresh.mediaItemId,
            editionTypeEnumId: "MetOriginal",
            sequenceNum: 1
        })
        grouping.setCreators(free(fresh), ARTIST, authors)
        grouping.setTags(free(fresh), "MttGenre", genres)
        file.setAll({mediaEditionId: ownId, partNum: null, ...catalog.withWork("MwsDetails")}).update()
        return fresh.mediaItemId
    })
    catalog.write(book, {itemTypeEnumId: ALBUM})
    if (former) {
        asBefore(book, former)
        for (const song of readIn(ITEM, "mediaItemId", former.removedIds || []))
            if (isGone(song) && !song.parentItemId) song.setAll({parentItemId: mediaItemId}).update()
    } else {
        const held = Array.from(heldOf(book)).filter(name => !["editions", "partOrder"].includes(name))
        catalog.write(itemNow(book), {groupKey: null, heldFields: held.join(",") || null})
        setAllCreators(book, [{roleEnumId: ALBUM_ARTIST, mediaEditionId: null, creatorNames: authors}])
        grouping.setTags(free(book), "MttGenre", [])
    }
    if (isSaid) catalog.write(itemNow(book), {heldFields: catalog.holding(itemNow(book), "kind")})
    catalog.settleItems(songIds)
    catalog.settleAlbums([mediaItemId])
    const atEnd = playlistsAgain(
        songIds.filter(id => kept.has(id)),
        former?.orderTags || {}
    )
    done(edition)
    return atEnd
}
const turn = (item, isSaid) => (item.itemTypeEnumId === ALBUM ? toBook : toMusic)(item, formerOf(item), isSaid)

// ----- the services -----
// Those of the ids that are albums or books of a library that somebody manages, and are in it: held until the end, as whoever else changes them waits
function itemsOf(library, mediaItemIdList) {
    const ids = unique(Array.from(mediaItemIdList || [], text).filter(Boolean))
    if (!ids.length) denied("ITEM_REQUIRED", L("Choose something first"))
    const {mediaLibraryId} = library
    find(LIBRARY, {mediaLibraryId}).forNoKeyUpdate(true).one()
    const items = library.closedDate ? [] : readIn(ITEM, "mediaItemId", ids, {mediaLibraryId})
    return {ids, items: items.filter(row => !isGone(row) && [ALBUM, BOOK].includes(row.itemTypeEnumId))}
}
function answerRequired(isBook) {
    if (isBook == null) denied("ANSWER_REQUIRED", L("Say whether they are audiobooks"))
    return yes(isBook)
}
// settle#PossibleAudiobooks: each of these is a book, or is music, and nobody is asked of it again
function settle({mediaLibraryId, mediaItemIdList, isBook}) {
    const library = libraryOf(mediaLibraryId)
    const toBe = answerRequired(isBook) ? BOOK : ALBUM
    return catalog.asSystem(() => {
        const {ids, items} = itemsOf(library, mediaItemIdList)
        const atEnd = []
        const settled = items.filter(item => {
            if (item.itemTypeEnumId !== toBe) {
                const out = turn(item, true)
                if (out) atEnd.push(out)
                return !!out
            }
            if (toBe === BOOK || heldOf(item).has("kind")) return false
            catalog.write(item, {heldFields: catalog.holding(item, "kind")})
            return true
        })
        return {
            settledCount: settled.length,
            changedCount: ids.length - settled.length,
            settledIdList: idsOf(settled),
            ...endOf(atEnd)
        }
    })
}
// By the ids of those that something was said of, the items that have their audiobooks by now
const nowIn = mediaItemIdList =>
    Array.from(mediaItemIdList || [], text).map(mediaItemId => {
        const said = mediaItemId ? rows(FORMER, {mediaItemId}).filter(row => row.isUndone !== "Y") : []
        const [edition] = readIn(
            EDITION,
            "mediaEditionId",
            said.map(row => row.mediaEditionId)
        )
        return edition?.mediaItemId || mediaItemId
    })
const joinOf = edition => ec.resource.script("component://mr-mantle/service/mantle/media/MediaBookJoins.js").joinOf(edition)
// The audiobook of a book is alone in it again, as it was: the joins since are taken back, by who takes back the rest. Answers whether there was one, or null where another edition came by itself
function alone(mediaEditionId) {
    const {separateEdition} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaItems.js")
    for (let isParted = false; ; isParted = true) {
        const editions = catalog.asSystem(() => {
            const [own] = rows(EDITION, {mediaEditionId})
            return [own, ...rows(EDITION, {mediaItemId: own.mediaItemId}).filter(row => row.mediaEditionId !== mediaEditionId)]
        })
        if (editions.length === 1) return isParted
        const joined = editions.find(joinOf)
        if (!joined) return null
        separateEdition({mediaEditionId: joined.mediaEditionId, isUndo: true})
    }
}
// restore#PossibleAudiobooks: what settle did a day ago at the most. isBook: what they are to be again, where that is known: one that cannot be is left then, and not only asked about again
function restore({mediaLibraryId, mediaItemIdList, isBook}) {
    const library = libraryOf(mediaLibraryId)
    const joined = catalog.asSystem(() =>
        itemsOf(library, nowIn(mediaItemIdList))
            .items.filter(item => item.itemTypeEnumId === BOOK && isTurned(item))
            .map(item => turnedOf(item).mediaEditionId)
    )
    const partedCount = joined.filter(alone).length
    return catalog.asSystem(() => {
        const {ids, items} = itemsOf(library, nowIn(mediaItemIdList))
        const atEnd = []
        const back = items.filter(item => {
            if (isTurned(item)) {
                const {mediaEditionId} = turnedOf(item)
                if (rows(EDITION, {mediaItemId: item.mediaItemId}).length > 1 && item.itemTypeEnumId === BOOK) return false
                const out = turn(item, false)
                if (!out) return false
                atEnd.push(out)
                // it is kept for the day, as whoever says the same again takes what was there
                find(FORMER, {mediaEditionId}).updateAll({isUndone: "Y"})
                return true
            }
            if (isBook != null) return false
            const held = heldOf(item)
            if (item.itemTypeEnumId !== ALBUM || !held.delete("kind")) return false
            catalog.write(item, {heldFields: Array.from(held).join(",") || null})
            return true
        })
        return {restoredCount: back.length, leftCount: ids.length - back.length, partedCount, ...endOf(atEnd)}
    })
}
function endOf(atEnd) {
    const counts = atEnd.flatMap(all => Array.from(all))
    return {
        atEndCount: counts.reduce((sum, [, count]) => sum + count, 0),
        changedPlaylistCount: new Set(counts.map(([id]) => id)).size
    }
}
// Whether restore gives one back: an audiobook that is there to be read too only where that came by a join
function isBackable(item) {
    if (!isTurned(item)) return false
    const editions = item.itemTypeEnumId === BOOK ? rows(EDITION, {mediaItemId: item.mediaItemId}) : []
    const {mediaEditionId} = turnedOf(item)
    const [own] = editions.filter(row => row.mediaEditionId === mediaEditionId)
    return editions.every(row => row === own || joinOf(row) || joinOf(own))
}
// Who has a bookmark or a note in an audiobook that is music, or would be
function markedIn(items) {
    const editions = readIn(EDITION, "mediaItemId", idsOf(items))
    const ids = editions.map(edition => edition.mediaEditionId)
    return unique(readIn(M + "MediaBookmark", "mediaEditionId", ids, {removedDate: null}).map(row => row.userId))
}
// count#AudiobookChanges: before it is done. The playlists, bookshelves, shares, bookmarks and notes of all people count, and none of them is named
function counts({mediaLibraryId, mediaItemIdList, isBook, isUndo}) {
    const library = libraryOf(mediaLibraryId)
    const toBe = answerRequired(isBook) ? BOOK : ALBUM
    const {people, ...counted} = catalog.asSystem(() => {
        const {items: all} = itemsOf(library, yes(isUndo) ? nowIn(mediaItemIdList) : mediaItemIdList)
        const ids = idsOf(all.filter(item => item.itemTypeEnumId !== toBe))
        const leaving = toBe === BOOK ? idsOf(readIn(ITEM, "parentItemId", ids, {removedDate: null})) : ids
        const links = readIn(LINK, "mediaItemId", leaving)
        const collections = readIn(COLLECTION, "mediaCollectionId", unique(links.map(link => link.mediaCollectionId)), {
            deletedDate: null
        })
        const count = type => collections.filter(row => row.collectionTypeEnumId === type).length
        // of one song, whose album they may not have
        const isLive = share => !share.thruDate || toMillis(share.thruDate) > Date.now()
        const shares = toBe === BOOK ? readIn(M + "MediaShare", "mediaItemId", leaving).filter(isLive) : []
        return {
            itemCount: ids.length,
            playlistCount: count("MctPlaylist"),
            bookshelfCount: count("MctBookshelf"),
            songShareCount: shares.length,
            people: toBe === ALBUM ? markedIn(all) : [],
            backCount: all.filter(isBackable).length,
            nowIdList: idsOf(all)
        }
    })
    // how many others, and whether the person who asks has some, which no agent is told of them
    const {mine} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaProgress.js")
    const others = people.filter(userId => userId !== ec.user.userId)
    return {...counted, markedPeopleCount: others.length, hasOwnMarks: people.includes(mine())}
}

// ----- the end of it -----
// An item is what it is from now on: of music what people did in the book goes, but for the places that are kept for a year
function forget({mediaItemId, mediaEditionId}) {
    const [held] = Array.from(find(ITEM, {mediaItemId}).forUpdate(true).list())
    find(FORMER, {mediaEditionId}).deleteAll()
    if (held?.itemTypeEnumId !== ALBUM) return
    for (const edition of rows(EDITION, {mediaItemId}))
        for (const entityName of ["MediaProgress", "MediaProgressDevice", "MediaBookmark", "MediaChapter"])
            find(M + entityName, {mediaEditionId: edition.mediaEditionId}).deleteAll()
}
// Nightly (clean#MediaCatalog). The songs that were kept go there with the albums that have none
function clean() {
    const old = find(FORMER).condition("turnedDate", "less", new Date(Date.now() - DAY))
    for (const {mediaEditionId} of Array.from(old.selectField("mediaEditionId").list()))
        try {
            catalog.apart(() => forget({mediaItemId: rows(EDITION, {mediaEditionId})[0]?.mediaItemId ?? null, mediaEditionId}))
        } catch (error) {
            ec.logger.error(`What media edition ${mediaEditionId} was before is still in the catalog: ${catalog.told(error)}`)
        }
}

;({settle, restore, counts, clean, isTurned})
