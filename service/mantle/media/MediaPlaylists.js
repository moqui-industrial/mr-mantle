// Playlists (mr-home plan/design-media.md §6, Music; MediaPlaylistServices.xml): collections of songs in an order of a person's own, where one song may be twice.
// They are read here, written, and exchanged with other programs as M3U8. Who has a playlist, and who sees a song of it, is MediaAccess.js's to say: who has it
// sees a song while who put it there may add to the song's library, and else who sees it anyway. What a person does not see is neither shown nor counted, and the
// order of a playlist is that of all its songs.
//
// A file that comes in names paths of another computer. They are never opened: each is compared with the ends of the paths of songs that the person sees,
// and then its title and artist with theirs, and one that is not found is told as the file says it, whether there is a song of that name for others or not.
// CC0 plus patent grant.
const {find, text, unique} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {denied, given, one, partyName} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const Access = ec.resource.script("component://mr-mantle/service/mantle/Access.js")
const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const media = ec.resource.script("component://mr-mantle/service/mantle/media/MediaAccess.js")
const names = ec.resource.script("component://mr-mantle/service/mantle/media/MediaNames.js")
const catalog = ec.resource.script("component://mr-mantle/service/mantle/media/MediaCatalog.js")
const music = ec.resource.script("component://mr-mantle/service/mantle/media/MediaMusic.js")
const {M, ITEM, EDITION, FILE, asSystem, make, readIn} = catalog
const {VIEW, CONTRIBUTE, MANAGE} = media
const [COLLECTION, LINK] = [M + "MediaCollection", M + "MediaCollectionItem"]
const TYPE = "MctPlaylist"
const MOST_ITEMS = 1000
const MOST_SONGS = 10000
const STEP = 1000
const ORDER = "sequenceNum,itemSeqId"
const L = words => ec.l10n.localize(words)
const says = (words, values) => ec.resource.expand(L(words), "", values)
const missing = () => denied("RECORD_UNAVAILABLE", L("That is not available"))

// ----- one playlist -----
function held(mediaCollectionId, least, ask, isLocked = false) {
    const query = text(mediaCollectionId) ? find(COLLECTION, {mediaCollectionId: text(mediaCollectionId)}) : null
    const row = ask && query ? (isLocked ? query.forUpdate(true) : query).one() : null
    const grant = row && row.collectionTypeEnumId === TYPE ? ask.collection(row) : media.NOTHING
    if (grant.level < VIEW) missing()
    if (grant.level < least) denied("PERMISSION_DENIED", L("Whose it is, or who manages it, does that"))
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
function headOf({row, grant}, songs, coverOf, albums) {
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
        manages: grant.level >= MANAGE
    }
}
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
    return {
        playlistList: list
            .map(entry => headOf(entry, songsIn.get(entry.row.mediaCollectionId), coverOf, albums))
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
    const entry = held(mediaCollectionId, VIEW, ask)
    const seen = seenIn([entry.row.mediaCollectionId])
    const links = linksOf(entry.row.mediaCollectionId).filter(link => seen.has(link.mediaItemId))
    const shown = new Map(music.shownTracks(Array.from(seen.values()), ask).map(track => [track.mediaItemId, track]))
    const {coverOf, albums} = coversFor(Array.from(seen.values()), ask)
    return {
        playlist: headOf(
            entry,
            links.map(link => seen.get(link.mediaItemId)),
            coverOf,
            albums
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
    const {row} = held(mediaCollectionId, VIEW, ask)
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

// ----- writing -----
// A guest of a household keeps nothing there, and an account from outside nothing anywhere
function mayKeep() {
    const mode = households.mode()
    const isInside = !!mode && households.inside(mode)
    if (!ec.user.userId || (!isInside && (mode?.householdPartyId || ec.user.isOutsideAccount())))
        denied("PERMISSION_DENIED", L("A guest sees what is shared with them, and keeps no playlists here"))
    return mode?.householdPartyId || null
}
function nameFrom(value) {
    const name = names.clip(value)
    if (!name) denied("NAME_REQUIRED", L("Give it a name"))
    return name
}
function create(parameters) {
    const organizationPartyId = mayKeep()
    const collectionName = nameFrom(parameters.collectionName)
    const mediaItemIdList = Array.from(parameters.mediaItemIdList || [])
    const description = text(parameters.description).slice(0, 4000) || null
    const {userId: ownerUserId} = ec.user
    const {mediaCollectionId} = asSystem(() =>
        make(COLLECTION, {
            collectionTypeEnumId: TYPE,
            collectionName,
            description,
            ownerUserId,
            organizationPartyId,
            sortEnumId: "MctsOrder",
            createdDate: ec.user.nowTimestamp
        })
    )
    const {addedCount} = mediaItemIdList.length ? add({mediaCollectionId, mediaItemIdList}) : {addedCount: 0}
    return {mediaCollectionId, addedCount}
}
function update(parameters) {
    const {row} = held(parameters.mediaCollectionId, MANAGE, media.reader(), true)
    const values = {}
    if (given(parameters, "collectionName")) values.collectionName = nameFrom(parameters.collectionName)
    if (given(parameters, "description")) values.description = text(parameters.description).slice(0, 4000) || null
    asSystem(() => catalog.write(row, values))
}
function remove({mediaCollectionId}) {
    const {row} = held(mediaCollectionId, MANAGE, media.reader(), true)
    if (row.ownerUserId !== ec.user.userId) denied("PERMISSION_DENIED", L("Whose playlist it is deletes it"))
    asSystem(() => {
        for (const entityName of [LINK, M + "MediaShare"])
            find(entityName, {mediaCollectionId: row.mediaCollectionId}).deleteAll()
        row.delete()
    })
}
// Where a guest has the playlist, putting one's own songs into it is sharing them outside the household
function mustMayShare(row) {
    const shares = Array.from(
        find(M + "MediaShare", {mediaCollectionId: row.mediaCollectionId})
            .conditionDate("fromDate", "thruDate", ec.user.nowTimestamp)
            .list()
    ).filter(share => share.userId && share.userId !== ec.user.userId)
    const livesThere = ({userId}) => {
        const partyId = one("moqui.security.UserAccount", {userId})?.partyId
        const kind = row.organizationPartyId && households.membershipOf(row.organizationPartyId, partyId)?.memberKindEnumId
        return ["HmkMember", "HmkChild"].includes(kind)
    }
    if (shares.every(livesThere) || Access.hasIn("MEDIA_SHARE_OUTSIDE", row.organizationPartyId)) return
    denied("PERMISSION_DENIED", L("A guest has this playlist. An organizer of the household says who may share with a guest"))
}
// Songs, and albums as their songs, that the user sees
function songsOf(mediaItemIdList) {
    const ids = unique(Array.from(mediaItemIdList || [], text).filter(Boolean))
    if (!ids.length) denied("ITEM_REQUIRED", L("Choose something first"))
    if (ids.length > MOST_ITEMS) denied("TOO_MANY", says("Choose ${count} at the most", {count: MOST_ITEMS}))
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
    const byId = new Map(rows.map(row => [row.mediaItemId, row]))
    const songs = ids.flatMap(id => (byId.has(id) ? [byId.get(id)] : rows.filter(row => row.parentItemId === id)))
    if (ids.some(id => !byId.has(id) && !rows.some(row => row.parentItemId === id))) missing()
    // in the list as it was chosen, where the same song may be more than once
    const asked = Array.from(mediaItemIdList, text)
    return asked.length === ids.length ? songs : asked.map(id => byId.get(id)).filter(Boolean)
}
function add({mediaCollectionId, mediaItemIdList}) {
    const {row} = held(mediaCollectionId, CONTRIBUTE, media.reader(), true)
    mustMayShare(row)
    const songs = songsOf(mediaItemIdList)
    const has = Number(find(LINK, {mediaCollectionId: row.mediaCollectionId}).count())
    if (has + songs.length > MOST_SONGS)
        denied("TOO_MANY", says("A playlist has ${count} songs at the most", {count: MOST_SONGS}))
    const undoList = putAtEnd(row, songs)
    return {addedCount: undoList.length, undoList}
}
// In the name of the user
function putAtEnd({mediaCollectionId}, songs) {
    const {userId: addedByUserId} = ec.user
    const last = (field, order) =>
        Number(Array.from(find(LINK, {mediaCollectionId}).selectField(field).orderBy(order).limit(1).list())[0]?.[field]) || 0
    const from = last("sequenceNum", "-sequenceNum")
    const seqFrom = last("itemSeqId", "-itemSeqId")
    const addedDate = ec.user.nowTimestamp
    return asSystem(() =>
        songs.map(({mediaItemId}, index) => {
            const itemSeqId = String(seqFrom + index + 1).padStart(6, "0")
            const sequenceNum = from + (index + 1) * STEP
            ec.entity
                .makeValue(LINK)
                .setAll({mediaCollectionId, itemSeqId, mediaItemId, sequenceNum, addedByUserId, addedDate})
                .create()
            return {itemSeqId, mediaItemId}
        })
    )
}

// What was taken out just now, for who takes that back. No page sends whose songs they were
const removals = () => ec.cache.getCache("mantle.media.playlist-removals")
function takeOut({mediaCollectionId, entryList}) {
    const {row, grant} = held(mediaCollectionId, CONTRIBUTE, media.reader(), true)
    const wanted = new Map(Array.from(entryList || [], entry => [text(entry.itemSeqId), text(entry.mediaItemId)]))
    if (!wanted.size) denied("ITEM_REQUIRED", L("Choose something first"))
    if (wanted.size > MOST_ITEMS) denied("TOO_MANY", says("Choose ${count} at the most", {count: MOST_ITEMS}))
    const links = readIn(LINK, "itemSeqId", Array.from(wanted.keys()), {mediaCollectionId: row.mediaCollectionId}).filter(
        link => wanted.get(link.itemSeqId) === link.mediaItemId
    )
    if (grant.level < MANAGE && links.some(link => link.addedByUserId !== ec.user.userId))
        denied("PERMISSION_DENIED", L("Whose playlist it is takes out what others put there"))
    const removalId = ec.user.randomString(20)
    const rows = links.map(link => ({...link.getMap()}))
    asSystem(() => links.forEach(link => link.delete()))
    removals().put(removalId, {userId: ec.user.userId, mediaCollectionId: row.mediaCollectionId, rows})
    return {removedCount: rows.length, leftCount: wanted.size - rows.length, removalId}
}
function putBack({mediaCollectionId, removalId}) {
    const {row} = held(mediaCollectionId, CONTRIBUTE, media.reader(), true)
    const removal = text(removalId) ? removals().get(text(removalId)) : null
    if (!removal || removal.userId !== ec.user.userId || removal.mediaCollectionId !== row.mediaCollectionId) missing()
    const rows = Array.from(removal.rows)
    const there = new Set(
        readIn(
            LINK,
            "itemSeqId",
            rows.map(link => link.itemSeqId),
            {mediaCollectionId: row.mediaCollectionId}
        ).map(link => link.itemSeqId)
    )
    const items = new Set(
        readIn(
            ITEM,
            "mediaItemId",
            rows.map(link => link.mediaItemId)
        ).map(item => item.mediaItemId)
    )
    const back = rows.filter(link => !there.has(link.itemSeqId) && items.has(link.mediaItemId))
    asSystem(() => {
        for (const {mediaItemId, itemSeqId, sequenceNum, addedByUserId, addedDate} of back)
            ec.entity
                .makeValue(LINK)
                .setAll({mediaCollectionId: row.mediaCollectionId, itemSeqId, mediaItemId, sequenceNum, addedByUserId, addedDate})
                .create()
    })
    removals().remove(text(removalId))
    return {restoredCount: back.length, leftCount: rows.length - back.length}
}

// Before another, or to the end. The rows between are numbered anew only where no number is left between two
function move({mediaCollectionId, itemSeqIdList, beforeItemSeqId, backList}) {
    const {row} = held(mediaCollectionId, MANAGE, media.reader(), true)
    const links = linksOf(row.mediaCollectionId)
    const byId = new Map(links.map(link => [link.itemSeqId, link]))
    const back = Array.from(backList || [])
    if (back.length) {
        const due = back.filter(({itemSeqId, now}) => Number(byId.get(text(itemSeqId))?.sequenceNum) === Number(now))
        asSystem(() => due.forEach(({itemSeqId, was}) => number(byId.get(text(itemSeqId)), Math.round(Number(was)) || 0)))
        return {movedCount: due.length, leftCount: back.length - due.length, undoList: []}
    }
    const ids = unique(Array.from(itemSeqIdList || [], text)).filter(id => byId.has(id))
    if (!ids.length) missing()
    const moving = new Set(ids)
    const others = links.filter(link => !moving.has(link.itemSeqId))
    const before = text(beforeItemSeqId)
    const at = before ? others.findIndex(link => link.itemSeqId === before) : others.length
    if (at < 0) missing()
    const was = new Map(links.map(link => [link.itemSeqId, Number(link.sequenceNum)]))
    const moved = links.filter(link => moving.has(link.itemSeqId))
    const from = at ? Number(others[at - 1].sequenceNum) : 0
    const to = at < others.length ? Number(others[at].sequenceNum) : from + (moved.length + 1) * STEP
    const step = Math.floor((to - from) / (moved.length + 1))
    asSystem(() => {
        if (step >= 1) moved.forEach((link, index) => number(link, from + (index + 1) * step))
        else [...others.slice(0, at), ...moved, ...others.slice(at)].forEach((link, index) => number(link, (index + 1) * STEP))
    })
    const undoList = links
        .filter(link => Number(link.sequenceNum) !== was.get(link.itemSeqId))
        .map(link => ({itemSeqId: link.itemSeqId, was: was.get(link.itemSeqId), now: Number(link.sequenceNum)}))
    return {movedCount: moved.length, leftCount: 0, undoList}
}
const number = (link, sequenceNum) => {
    if (Number(link.sequenceNum) !== sequenceNum) link.setAll({sequenceNum}).update()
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
    const ids = found.filter(Boolean)
    const notFoundList = entries.filter((entry, index) => !found[index]).map(entry => entry.said)
    if (!ids.length) return {mediaCollectionId: null, addedCount: 0, notFoundList}
    const target =
        text(mediaCollectionId) ||
        create({collectionName: text(collectionName) || name || names.stemOf(names.nameOf(text(fileName))) || L("Playlist")})
            .mediaCollectionId
    const {row} = held(target, CONTRIBUTE, media.reader(), true)
    mustMayShare(row)
    const has = Number(find(LINK, {mediaCollectionId: target}).count())
    if (has + ids.length > MOST_SONGS) denied("TOO_MANY", says("A playlist has ${count} songs at the most", {count: MOST_SONGS}))
    const songs = ids.map(mediaItemId => ({mediaItemId}))
    putAtEnd(row, songs)
    return {mediaCollectionId: target, addedCount: ids.length, notFoundList}
}
// The song of each entry, or null: all songs that the user sees, of which one is by its path, or by its title and artist
function matched(entries, list) {
    const paths = entries.map(entry => (entry.path ? foldersOf(entry.path) : []))
    const byName = new Map()
    const wanted = new Set(paths.map(path => path.at(-1)).filter(Boolean))
    const titles = new Set()
    const labels = entries.map(entry => labelOf(entry, titles))
    const rows = Array.from(
        list
            .narrow(find(M + "MediaTrackFile"))
            .condition("fileRoleEnumId", "MfrContent")
            .selectField("mediaItemId,path,sortTitle,durationMs")
            .list()
    )
    const byTitle = new Map()
    for (const row of rows) {
        const path = foldersOf(row.path)
        const known = {mediaItemId: row.mediaItemId, path, seconds: row.durationMs == null ? null : Number(row.durationMs) / 1000}
        if (wanted.has(path.at(-1))) byName.set(path.at(-1), (byName.get(path.at(-1)) || []).concat(known))
        if (titles.has(row.sortTitle)) byTitle.set(row.sortTitle, (byTitle.get(row.sortTitle) || []).concat(known))
    }
    const artists = artistsOf(Array.from(byTitle.values()).flatMap(some => some.map(one => one.mediaItemId)))
    const near = (known, {seconds}) => (seconds > 0 && known.seconds != null ? Math.abs(known.seconds - seconds) : 1000)
    return entries.map((entry, index) => {
        const ofPath = (byName.get(paths[index].at(-1)) || []).map(known => ({known, same: sameEnd(known.path, paths[index])}))
        ofPath.sort((left, right) => right.same - left.same || near(left.known, entry) - near(right.known, entry))
        // of several files with one name in other folders the names of the folders or the length has to tell which
        const [first, second] = ofPath
        const isClear =
            first &&
            (!second || first.same > second.same || near(first.known, entry) + 2 < near(second.known, entry) || first.same > 1)
        if (isClear) return first.known.mediaItemId
        for (const {artist, title} of labels[index]) {
            const some = (byTitle.get(title) || []).filter(known => !artist || artists.get(known.mediaItemId)?.has(artist))
            some.sort((left, right) => near(left, entry) - near(right, entry))
            if (some.length && (artist || near(some[0], entry) <= 3)) return some[0].mediaItemId
        }
        return first ? first.known.mediaItemId : null
    })
}
// "Artist - Title", or a title alone
function labelOf({label}, titles) {
    if (!label) return []
    const parts = label.split(" - ")
    const all = parts.slice(1).map((none, index) => ({
        artist: names.plain(parts.slice(0, index + 1).join(" - ")),
        title: names.sortable(parts.slice(index + 1).join(" - "))
    }))
    const found = all.concat({artist: null, title: names.sortable(label)}).filter(({title}) => title)
    for (const {title} of found) titles.add(title)
    return found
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

;({playlists, playlist, queue, create, update, remove, add, takeOut, putBack, move, exported, imported})
