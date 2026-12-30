// Playlists (mr-home plan/design-media.md §6, Music; MediaPlaylistServices.xml): collections of songs in an order of a person's own, where one song may be twice.
// They are made, changed and shared as every collection is (MediaCollections.js). Here is what they alone need: they are read as songs, played, have the songs of albums put into
// them, and are exchanged with other programs as M3U8. Who has a playlist, and who sees a song of it, is MediaAccess.js's to say: who has it
// sees a song while who put it there may add to the song's library, and else who sees it anyway. What a person does not see is neither shown nor counted, and the
// order of a playlist is that of all its songs.
//
// A file that comes in names paths of another computer. They are never opened: what a line says of its song, the title and the artist, is compared with the songs that the
// person sees, and where it says nothing the end of its path with theirs. The name of a file is no proof ("01.mp3"), nor is it with the length: such a song is told as one
// that it may be. One that is not found is told as the file says it, whether there is a song of that name for others or not.
// CC0 plus patent grant.
const {find, text, unique} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {denied, one, partyName} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const media = ec.resource.script("component://mr-mantle/service/mantle/media/MediaAccess.js")
const names = ec.resource.script("component://mr-mantle/service/mantle/media/MediaNames.js")
const catalog = ec.resource.script("component://mr-mantle/service/mantle/media/MediaCatalog.js")
const collections = ec.resource.script("component://mr-mantle/service/mantle/media/MediaCollections.js")
const {readersOfAll} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaShares.js")
const music = ec.resource.script("component://mr-mantle/service/mantle/media/MediaMusic.js")
const {M, ITEM, EDITION, FILE, readIn, slices} = catalog
const {VIEW, CONTRIBUTE, MANAGE} = media
const [COLLECTION, LINK] = [M + "MediaCollection", M + "MediaCollectionItem"]
const TYPE = "MctPlaylist"
const MOST_ITEMS = 1000
const MOST_SONGS = 10000
const ORDER = "sequenceNum,itemSeqId"
const L = words => ec.l10n.localize(words)
const says = (words, values) => ec.resource.expand(L(words), "", values)
const missing = () => denied("RECORD_UNAVAILABLE", L("That is not available"))

// ----- one playlist -----
function held(mediaCollectionId, ask) {
    const id = ask ? text(mediaCollectionId) : ""
    const row = id ? find(COLLECTION, {mediaCollectionId: id}).one() : null
    const grant = row && row.collectionTypeEnumId === TYPE ? ask.collection(row) : media.NOTHING
    if (grant.level < VIEW) missing()
    return {row, grant}
}
const linksOf = mediaCollectionId => Array.from(find(LINK, {mediaCollectionId}).orderBy(ORDER).limit(MOST_SONGS).list())
// The songs of playlists that the user sees, by id: one find for all
function seenIn(mediaCollectionIds) {
    const list = mediaCollectionIds.length ? music.listOf(music.TRACK, {}) : null
    if (!list) return new Map()
    const inThese = households.conditionOf({
        _exists: LINK,
        _on: {mediaItemId: "mediaItemId"},
        _where: {mediaCollectionId: mediaCollectionIds}
    })
    const rows = list.narrow(find(ITEM)).condition(inThese).selectField(music.FIELDS).list()
    return new Map(Array.from(rows, row => [row.mediaItemId, row]))
}
const lengthOf = rows => rows.reduce((sum, row) => sum + (Number(row.durationMs) || 0), 0)
function headOf({row, grant}, songs, coverOf, albums, readers) {
    const covers = new Map()
    for (const song of songs) {
        const cover = coverOf(song) || coverOf(albums.get(song.parentItemId))
        if (cover) covers.set(cover.mediaFileId, cover)
        if (covers.size === 4) break
    }
    const isMine = row.ownerUserId === ec.user.userId
    return {
        mediaCollectionId: row.mediaCollectionId,
        collectionName: row.collectionName,
        description: row.description ?? null,
        trackCount: songs.length,
        durationMs: lengthOf(songs),
        coverFileList: Array.from(covers.values()),
        isMine,
        ownerName: isMine ? null : nameOf(row.ownerUserId),
        mayAdd: grant.level >= CONTRIBUTE,
        manages: grant.level >= MANAGE,
        readers: readers.get(row.mediaCollectionId) || null
    }
}
// Who hears each playlist, for who adds to it
const readersFor = (entries, ask) =>
    readersOfAll(
        entries.filter(({grant}) => grant.level >= CONTRIBUTE).map(({row}) => row),
        ask
    )
function nameOf(userId) {
    const account = one("moqui.security.UserAccount", {userId})
    return account ? (account.partyId && partyName(account.partyId, {stored: true})) || account.userFullName || null : null
}

// ----- get#MediaPlaylists, get#MediaPlaylist -----
function playlists({onlyToAdd}) {
    const ask = media.reader()
    const all = ask ? Array.from(ask.collections().values()).filter(({row}) => row.collectionTypeEnumId === TYPE) : []
    const list = all.filter(({grant}) => !onlyToAdd || grant.level >= CONTRIBUTE)
    const ids = list.map(({row}) => row.mediaCollectionId)
    const seen = seenIn(ids)
    const songsIn = new Map(ids.map(id => [id, []]))
    for (const link of readIn(LINK, "mediaCollectionId", ids).sort((a, b) => Number(a.sequenceNum) - Number(b.sequenceNum)))
        if (seen.has(link.mediaItemId)) songsIn.get(link.mediaCollectionId).push(seen.get(link.mediaItemId))
    const {coverOf, albums} = coversFor(Array.from(songsIn.values()).flat(), ask)
    const readers = readersFor(list, ask)
    return {
        playlistList: list
            .map(entry => headOf(entry, songsIn.get(entry.row.mediaCollectionId), coverOf, albums, readers))
            .sort((left, right) => left.collectionName.localeCompare(right.collectionName))
    }
}
function coversFor(songs, ask) {
    const parents = readIn(
        ITEM,
        "mediaItemId",
        songs.map(song => song.parentItemId)
    )
    const grants = ask.items(parents)
    const seen = parents.filter(row => grants.get(row.mediaItemId).level >= VIEW)
    return {coverOf: music.coversOf([...songs, ...seen], ask), albums: new Map(seen.map(row => [row.mediaItemId, row]))}
}
function playlist({mediaCollectionId}) {
    const ask = media.reader()
    const entry = held(mediaCollectionId, ask)
    const seen = seenIn([entry.row.mediaCollectionId])
    const links = linksOf(entry.row.mediaCollectionId).filter(link => seen.has(link.mediaItemId))
    const shown = new Map(music.shownTracks(Array.from(seen.values()), ask).map(track => [track.mediaItemId, track]))
    const {coverOf, albums} = coversFor(Array.from(seen.values()), ask)
    return {
        playlist: headOf(
            entry,
            links.map(link => seen.get(link.mediaItemId)),
            coverOf,
            albums,
            readersFor([entry], ask)
        ),
        trackList: links.map(link => ({
            ...shown.get(link.mediaItemId),
            itemSeqId: link.itemSeqId,
            mayTakeOut: entry.grant.level >= MANAGE || (entry.grant.level >= CONTRIBUTE && link.addedByUserId === ec.user.userId)
        }))
    }
}
// get#PlaylistQueue: its songs that are there, as the player has them
function queue({mediaCollectionId}) {
    const ask = media.reader()
    const {row} = held(mediaCollectionId, ask)
    const seen = seenIn([row.mediaCollectionId])
    const there = linksOf(row.mediaCollectionId).filter(
        link => seen.get(link.mediaItemId) && !seen.get(link.mediaItemId).missingDate
    )
    const list = there.slice(0, music.MOST_PLAYED)
    return {
        entryList: music.entriesOf(
            list.map(link => link.mediaItemId),
            ask
        ),
        itemSeqIdList: list.map(link => link.itemSeqId),
        itemCount: there.length
    }
}

// ----- add#PlaylistItems -----
// Songs, and albums as their songs, that the user sees
function songsOf(mediaItemIdList) {
    const asked = Array.from(mediaItemIdList || [], text).filter(Boolean)
    const ids = unique(asked)
    if (!ids.length) denied("ITEM_REQUIRED", L("Choose something first"))
    if (asked.length > MOST_ITEMS) denied("TOO_MANY", says("Choose ${count} at the most", {count: MOST_ITEMS}))
    const {conditionOf} = households
    const list = music.listOf(music.TRACK, {})
    if (!list) missing()
    const rows = Array.from(
        list
            .narrow(find(ITEM))
            .condition(conditionOf({_join: "or", _list: [{mediaItemId: ids}, {parentItemId: ids}]}))
            .selectField("mediaItemId,parentItemId,discNum,trackNum,sortTitle")
            .orderBy("parentItemId,discNum,trackNum,sortTitle,mediaItemId")
            .limit(MOST_SONGS)
            .list()
    )
    const songs = new Map(rows.map(row => [row.mediaItemId, [row]]))
    for (const row of rows) {
        const {parentItemId} = row
        if (!parentItemId) continue
        if (!songs.has(parentItemId)) songs.set(parentItemId, [])
        songs.get(parentItemId).push(row)
    }
    if (!ids.every(id => songs.has(id))) missing()
    // in the order in which they were chosen, where the same may be more than once
    const all = asked.flatMap(id => songs.get(id))
    if (all.length > MOST_SONGS) denied("TOO_MANY", says("Choose ${count} at the most", {count: MOST_SONGS}))
    return all
}
function add({mediaCollectionId, mediaItemIdList}) {
    held(mediaCollectionId, media.reader())
    return putThere(
        mediaCollectionId,
        songsOf(mediaItemIdList).map(song => song.mediaItemId)
    )
}
// As many at a time as a collection takes; all of them or none
function putThere(mediaCollectionId, ids) {
    const all = {addedCount: 0, unsharedCount: 0, undoList: []}
    for (const part of slices(ids)) {
        const out = collections.add({mediaCollectionId, mediaItemIdList: part})
        all.addedCount += out.addedCount
        all.unsharedCount += out.unsharedCount
        all.undoList.push(...out.undoList)
    }
    return all
}

// ----- M3U8 -----
const oneLine = value =>
    String(value ?? "")
        .replace(/[\r\n\u2028\u2029]+/g, " ")
        .trim()
// A path is told to who adds to the library of its song, as in Media's other lists. For anybody else it is made of what the catalog says, by which it is found again
const safe = value =>
    oneLine(value)
        .replace(/[\\/:*?"<>|]+/g, "_")
        .replace(/^\.+/, "_")
function exported({mediaCollectionId}) {
    const {playlist: head, trackList} = playlist({mediaCollectionId})
    const ask = media.reader()
    const ids = unique(trackList.map(track => track.mediaItemId))
    const items = new Map(readIn(ITEM, "mediaItemId", ids).map(row => [row.mediaItemId, row]))
    const files = new Map(filesOfSongs(ids).map(({mediaItemId, file}) => [mediaItemId, file]))
    const lines = ["#EXTM3U", "#PLAYLIST:" + oneLine(head.collectionName)]
    for (const track of trackList) {
        const {title, artistName, albumTitle, discNum, trackNum, durationMs, mediaItemId} = track
        const file = files.get(mediaItemId)
        const level = ask.libraries().get(items.get(mediaItemId).mediaLibraryId)?.grant.level || 0
        const extension = file ? "." + names.extensionOf(file.path) : ""
        const numbered = [discNum && trackNum ? `${discNum}-` : "", trackNum ? String(trackNum).padStart(2, "0") + " " : ""].join(
            ""
        )
        const made = [artistName, albumTitle]
            .filter(Boolean)
            .map(safe)
            .concat(safe(numbered + title) + extension)
            .join("/")
        const path = level >= CONTRIBUTE && file ? oneLine(file.path) : made
        lines.push(
            `#EXTINF:${durationMs == null ? -1 : Math.round(durationMs / 1000)},${[artistName, title].filter(Boolean).map(oneLine).join(" - ")}`
        )
        lines.push(path.startsWith("#") ? "./" + path : path)
    }
    return {m3uText: lines.join("\n") + "\n", fileName: safe(head.collectionName) + ".m3u8", trackCount: trackList.length}
}
// One file of each song
function filesOfSongs(ids) {
    const editions = new Map(readIn(EDITION, "mediaItemId", ids).map(row => [row.mediaEditionId, row.mediaItemId]))
    const files = readIn(FILE, "mediaEditionId", Array.from(editions.keys()), {fileRoleEnumId: "MfrContent"})
    return files
        .filter(file => file.statusId !== "MfilTrashed")
        .map(file => ({mediaItemId: editions.get(file.mediaEditionId), file}))
}

const MOST_TEXT = 2 * 1024 * 1024
const MOST_LINES = 5000
// The entries of a playlist's text: {path, title, artist, seconds, said (what the file says of it)}
function entriesIn(m3uText) {
    const entries = []
    let name = null
    let about = null
    for (const line of m3uText.replace(/^\ufeff/, "").split(/\r\n|\n|\r/)) {
        const said = line.trim()
        const info = /^#EXTINF:\s*(-?\d+(?:\.\d+)?)[^,]*,(.*)$/i.exec(said)
        if (info) about = {seconds: Number(info[1]), label: info[2].trim()}
        else if (/^#PLAYLIST:/i.test(said)) name = said.slice(10).trim() || name
        if (!said || said.startsWith("#")) continue
        entries.push({
            path: pathIn(said),
            seconds: about?.seconds ?? null,
            label: about?.label || null,
            said: names.clip(about?.label || said, 300)
        })
        about = null
        if (entries.length > MOST_LINES)
            denied("TOO_MANY", says("A playlist file has ${count} songs at the most", {count: MOST_LINES}))
    }
    return {name, entries}
}
// A path or an address of a file, as folders with / between them, without the disk it was on
function pathIn(value) {
    let path = value
    if (/^file:/i.test(path)) {
        path = path.replace(/^file:\/*/i, "/")
        try {
            path = decodeURIComponent(path)
        } catch (error) {
            // it has a % of its own
        }
    } else if (/^[a-z][a-z0-9+.-]+:\/\//i.test(path)) return ""
    return path
        .replace(/\\/g, "/")
        .split("/")
        .filter(part => part && part !== "." && part !== "..")
        .join("/")
        .normalize("NFC")
}
// How many names from the end two paths have in common
function sameEnd(left, right) {
    let count = 0
    while (count < left.length && count < right.length && left[left.length - 1 - count] === right[right.length - 1 - count])
        count++
    return count
}
const foldersOf = path => path.normalize("NFC").toLowerCase().split("/")
function imported({mediaCollectionId, collectionName, m3uText, fileName}) {
    const said = String(m3uText ?? "")
    if (said.length > MOST_TEXT) denied("TOO_LARGE", L("That is too large for a playlist file"))
    const {name, entries} = entriesIn(said)
    if (!entries.length) denied("NO_SONGS", L("There are no songs in that file"))
    const list = music.listOf(music.TRACK, {})
    if (!list) missing()
    const found = matched(entries, list)
    const ids = found.filter(Boolean).flatMap(({sure}) => sure || [])
    const about = {
        collectionName:
            names.clip(collectionName) || names.clip(name) || names.stemOf(names.nameOf(text(fileName))) || L("Playlist"),
        notFoundList: entries.filter((entry, index) => !found[index]).map(entry => entry.said),
        perhapsList: perhapsOf(entries, found, list)
    }
    if (text(mediaCollectionId)) held(mediaCollectionId, media.reader())
    if (!ids.length) return {mediaCollectionId: null, addedCount: 0, unsharedCount: 0, ...about}
    const target =
        text(mediaCollectionId) ||
        collections.create({collectionTypeEnumId: TYPE, collectionName: about.collectionName}).mediaCollectionId
    const {addedCount, unsharedCount} = putThere(target, ids)
    return {mediaCollectionId: target, addedCount, unsharedCount, ...about}
}
function perhapsOf(entries, found, list) {
    const some = entries.map((entry, index) => ({said: entry.said, id: found[index]?.perhaps})).filter(({id}) => id)
    const songs = new Map()
    for (const part of slices(unique(some.map(({id}) => id)))) {
        const rows = Array.from(list.narrow(find(ITEM)).condition("mediaItemId", "in", part).selectField(music.FIELDS).list())
        for (const track of music.shownTracks(rows, list.ask)) songs.set(track.mediaItemId, track)
    }
    return some
        .filter(({id}) => songs.has(id))
        .map(({said, id}) => {
            const {mediaItemId, title, artistName, albumTitle} = songs.get(id)
            return {said, mediaItemId, title, artistName, albumTitle}
        })
}
// The song of each entry: {sure} or {perhaps}, its id, or null. All songs that the user sees are looked through once. What a line says of its song goes first: one of that title and
// artist is it, of several the one whose path and length are the nearest. By a title alone its path or its length has to say so too, and so for another version of the title,
// "Rain (Live)" for "Rain". A line that finds none so may have the title before the artist, or other words than the tags: then it is the song of its whole path, when the title
// or the length says so too. Where a line says no more than a path it is the song of that path as a whole, or of three names of it. Anything else is one that it may be
const NEAR_SECONDS = 2
const MOST_ALIKE = 200
const endsOf = path => [3, 2, 1].filter(count => path.length >= count).map(count => path.slice(-count).join("/"))
const wordsIn = value =>
    String(value || "")
        .normalize("NFC")
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, " ")
        .trim()
function matched(entries, list) {
    const paths = entries.map(entry => (entry.path ? foldersOf(entry.path) : []))
    // by the last three names, the last two and the last
    const byEnd = new Map(paths.flatMap(path => endsOf(path).map(end => [end, []])))
    const labels = entries.map(labelOf)
    const byTitle = new Map(labels.flat().map(({title}) => [title, []]))
    const rows = list
        .narrow(find(M + "MediaTrackFile"))
        .condition("fileRoleEnumId", "MfrContent")
        .selectField("mediaItemId,path,title,sortTitle,durationMs")
        .list()
    for (const row of rows) {
        const path = foldersOf(row.path)
        const {mediaItemId, sortTitle, durationMs} = row
        const seconds = durationMs == null ? null : Number(durationMs) / 1000
        const known = {mediaItemId, path, words: wordsIn(row.title), seconds}
        for (const end of endsOf(path)) {
            const alike = byEnd.get(end)
            if (alike && alike.length < MOST_ALIKE) alike.push(known)
        }
        byTitle.get(sortTitle)?.push(known)
    }
    const artists = artistsOf(unique(Array.from(byTitle.values()).flatMap(some => some.map(({mediaItemId}) => mediaItemId))))
    // the songs of a title and an artist, once for all lines that say them
    const songsBy = new Map()
    const calledBy = ({title, artist, artistList}) => {
        const key = title + "\n" + artist
        if (!songsBy.has(key)) {
            const isBy = ({mediaItemId}) => artistList.some(name => artists.get(mediaItemId)?.has(name))
            songsBy.set(key, byTitle.get(title).filter(isBy))
        }
        return songsBy.get(key)
    }
    return entries.map((entry, index) => {
        const path = paths[index]
        const apart = known => (entry.seconds > 0 && known.seconds != null ? Math.abs(known.seconds - entry.seconds) : Infinity)
        const isNear = known => apart(known) <= NEAR_SECONDS
        const isWhole = known => {
            const same = sameEnd(known.path, path)
            return same >= 3 || (same > 1 && same === known.path.length)
        }
        const isLike = known => isNear(known) || sameEnd(known.path, path) > 0
        const rankOf = known => [Number(isWhole(known)), Number(isNear(known)), sameEnd(known.path, path), -apart(known)]
        const isBefore = (left, right) => {
            const at = left.findIndex((value, place) => value !== right[place])
            return at >= 0 && left[at] > right[at]
        }
        const best = some =>
            some.reduce((found, known) => {
                const rank = rankOf(known)
                return found && !isBefore(rank, found.rank) ? found : {known, rank}
            }, null)?.known
        const said = labels[index]
        for (const label of said) {
            const some = label.artist ? calledBy(label) : byTitle.get(label.title)
            const sameWords = some.filter(known => known.words === label.words)
            const sure = label.artist && sameWords.length ? sameWords : some.filter(isLike)
            if (sure.length) return {sure: best(sure).mediaItemId}
        }
        const alike = byEnd.get(endsOf(path).find(end => byEnd.get(end).length)) || []
        const titled = said.flatMap(({title}) => byTitle.get(title))
        const whole = best((said.length ? titled : alike).filter(isWhole))
        if (whole) return {sure: whole.mediaItemId}
        const turned = turnedTitles(entry)
        const there = alike.filter(isWhole)
        const other = best(there.filter(known => turned.includes(known.words))) || best(there.filter(isNear))
        if (other) return {sure: other.mediaItemId}
        const perhaps = said
            .map(calledBy)
            .concat([titled, alike])
            .find(some => some.length)
        return perhaps ? {perhaps: best(perhaps).mediaItemId} : null
    })
}
// "Artist - Title", or a title alone (then artist is null, and artistList empty). Several artists are named in one text, as "Cy, Di" or "Kay feat. Bo"
function labelOf({label}) {
    if (!label) return []
    const parts = label.split(" - ")
    const calledIn = title => ({title: names.sortable(title), words: wordsIn(title)})
    const all = parts.slice(1).map((none, index) => {
        const artist = parts.slice(0, index + 1).join(" - ")
        const each = artist.split(/\s*[,;&/]\s*|\s+(?:feat|ft|featuring)\b\.?\s*/i)
        return {
            ...calledIn(parts.slice(index + 1).join(" - ")),
            artist: names.plain(artist),
            artistList: unique([artist, ...each].map(names.plain).filter(Boolean))
        }
    })
    return all.concat({...calledIn(label), artist: null, artistList: []}).filter(({title}) => title)
}
// The titles of a label that is "Title - Artist"
const turnedTitles = ({label}) => {
    const parts = (label || "").split(" - ")
    return parts
        .slice(1)
        .map((none, index) => wordsIn(parts.slice(0, index + 1).join(" - ")))
        .filter(Boolean)
}
function artistsOf(ids) {
    const links = readIn(M + "MediaItemCreator", "mediaItemId", ids, {roleEnumId: "McroArtist"})
    const creators = new Map(
        readIn(
            M + "MediaCreator",
            "mediaCreatorId",
            links.map(link => link.mediaCreatorId)
        ).map(row => [row.mediaCreatorId, names.plain(row.creatorName)])
    )
    const found = new Map()
    for (const link of links)
        found.set(link.mediaItemId, (found.get(link.mediaItemId) || new Set()).add(creators.get(link.mediaCreatorId)))
    return found
}

;({playlists, playlist, queue, add, exported, imported})
