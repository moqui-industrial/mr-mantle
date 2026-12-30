// Albums, playlists and bookshelves (mr-home plan/design-media.md §3, §8, §9; MediaCollectionServices.xml): what a person makes of items that they see, in an order of
// their own, and shares as one. A collection is its owner's; who it was shared with sees it, adds to it or manages it as the share says. An item that somebody puts
// there is seen by all who have the collection while who put it there may add to the item's library, and is else there for who sees it anyway. So where a guest has the
// collection it takes MEDIA_SHARE_OUTSIDE to put one's own there, as it does to share it with them, and they see nothing there of somebody without it.
//
// What is taken out is kept for a day (MediaCollectionRemoval) and a deleted collection for 30, so that each is put back in the name of who had put it there and no page
// sends such a name. What a user may know of who has a collection is MediaShares.js's to say. CC0 plus patent grant.
const {find, text, toMillis, nowMillis, unique, yes} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {calendarDateText, denied, given, one, partyName, uncheckedCall} = ec.resource.script(
    "component://mr-mantle/service/mantle/ledger/EntityLib.js"
)
const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const media = ec.resource.script("component://mr-mantle/service/mantle/media/MediaAccess.js")
const scope = ec.resource.script("component://mr-mantle/service/mantle/media/MediaScope.js")
const names = ec.resource.script("component://mr-mantle/service/mantle/media/MediaNames.js")
const {readersOfAll, guestsOf, maySend} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaShares.js")
const {shown, FIELDS} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaTimeline.js")
const {M, ITEM, asSystem, make, readIn, slices} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaCatalog.js")
const {VIEW, CONTRIBUTE, MANAGE} = media
const [COLLECTION, LINK, ENTRY, COUNT, REMOVAL] = ["", "Item", "Entry", "Count", "Removal"].map(
    name => M + "MediaCollection" + name
)
const MOST_ITEMS = 1000
const KEPT_DAYS = 30
const STEP = 1000
const MOST_PLACE = 1e15
const L = words => ec.l10n.localize(words)
const says = (words, values) => ec.resource.expand(L(words), "", values)
const now = () => ec.user.nowTimestamp
const missing = () => denied("RECORD_UNAVAILABLE", L("That is not available"))
const where = (field, operator, value) => ec.entity.conditionFactory.makeCondition(field, operator, value)
// What a kind is of, whether the same item is there twice, and the orders that it has where those are not all
const KINDS = {
    MctAlbum: {types: ["MitPhoto", "MitVideo"], repeats: false, refusal: "An album is of photos and videos"},
    MctPlaylist: {types: ["MitTrack"], repeats: true, most: 10000, sorts: ["MctsOrder"], refusal: "A playlist is of songs"},
    MctBookshelf: {types: ["MitBook"], repeats: false, sorts: ["MctsOrder", "MctsAdded", "MctsTitle"], refusal: "A bookshelf is of books"}
}
const SORTS = {
    MctsOrder: "sequenceNum,itemSeqId",
    MctsTaken: "takenDay,takenLocal,itemSeqId",
    MctsAdded: "putDate,itemSeqId",
    MctsTitle: "sortTitle,title,itemSeqId"
}
const orderOf = ({sortEnumId}) => SORTS[sortEnumId] || SORTS.MctsOrder

// ----- one collection -----
// Its row, for who has it by the level that is asked for, and the grant; anybody else is told what they are told of one that is not there
function held(mediaCollectionId, least, ask, {isHeld = false} = {}) {
    const query = text(mediaCollectionId) ? find(COLLECTION, {mediaCollectionId: text(mediaCollectionId)}) : null
    const row = ask && query ? (isHeld ? query.forUpdate(true) : query).one() : null
    const grant = row ? ask.collection(row) : media.NOTHING
    if (grant.level < VIEW) missing()
    if (grant.level < least) denied("PERMISSION_DENIED", L("Whose it is, or who manages it, does that"))
    return {row, grant}
}
const isMine = ({ownerUserId}) => ownerUserId === ec.user.userId
// A guest of a household keeps nothing there, and an account from outside nothing anywhere
function mayKeep() {
    const mode = households.mode()
    const isInside = !!mode && households.inside(mode)
    if (!ec.user.userId || (!isInside && (mode?.householdPartyId || ec.user.isOutsideAccount())))
        denied("PERMISSION_DENIED", L("A guest sees what is shared with them, and keeps no albums here"))
}
function nameFrom(value) {
    const name = names.clip(value)
    if (!name) denied("NAME_REQUIRED", L("Give it a name"))
    return name
}
const wordsFrom = value => text(value).slice(0, 4000) || null
function sortFrom(value, collectionTypeEnumId) {
    const sorts = KINDS[collectionTypeEnumId]?.sorts || Object.keys(SORTS)
    if (!sorts.includes(value)) denied("SORT_UNKNOWN", L("Choose an order"))
    return value
}
const touch = (row, values = {}) => row.setAll({...values, changedDate: now()}).update()

// create#MediaCollection: one's own, in the household that is in use. Items may go into it at once
function create(parameters) {
    mayKeep()
    const collectionTypeEnumId = text(parameters.collectionTypeEnumId) || "MctAlbum"
    if (!KINDS[collectionTypeEnumId]) denied("KIND_UNKNOWN", L("Choose what it is"))
    // who asks is not known while this runs as the system, here and below
    const values = {
        collectionTypeEnumId,
        collectionName: nameFrom(parameters.collectionName),
        description: wordsFrom(parameters.description),
        ownerUserId: ec.user.userId,
        organizationPartyId: households.mode()?.householdPartyId || null,
        sortEnumId: text(parameters.sortEnumId) ? sortFrom(text(parameters.sortEnumId), collectionTypeEnumId) : "MctsOrder",
        createdDate: now(),
        changedDate: now()
    }
    const {mediaCollectionId} = asSystem(() => make(COLLECTION, values))
    const mediaItemIdList = Array.from(parameters.mediaItemIdList || [])
    return {mediaCollectionId, addedCount: mediaItemIdList.length ? add({mediaCollectionId, mediaItemIdList}).addedCount : 0}
}
// update#MediaCollection: its name, words, cover and order, by who manages it
function update(parameters) {
    const {row} = held(parameters.mediaCollectionId, MANAGE, media.reader(), {isHeld: true})
    const values = {}
    if (given(parameters, "collectionName")) values.collectionName = nameFrom(parameters.collectionName)
    if (given(parameters, "description")) values.description = wordsFrom(parameters.description)
    if (given(parameters, "sortEnumId")) values.sortEnumId = sortFrom(text(parameters.sortEnumId), row.collectionTypeEnumId)
    if (given(parameters, "coverItemId")) {
        const coverItemId = text(parameters.coverItemId) || null
        const isThere = coverItemId && one(LINK, {mediaCollectionId: row.mediaCollectionId, mediaItemId: coverItemId})
        if (coverItemId && !isThere) missing()
        values.coverItemId = coverItemId
    }
    if (Object.keys(values).length) asSystem(() => touch(row, values))
}
// delete#MediaCollection, by its owner: nobody has it from then on, and its items are where they were. restore#MediaCollection has it back with its shares
function remove({mediaCollectionId}) {
    const {row} = held(mediaCollectionId, VIEW, media.reader(), {isHeld: true})
    if (!isMine(row)) denied("PERMISSION_DENIED", L("Whose it is deletes it"))
    asSystem(() => row.setAll({deletedDate: now()}).update())
}
function restore({mediaCollectionId}) {
    // whose it is, is asked of the row: a find of one by its key leaves out what else is in its map
    const row = find(COLLECTION, {mediaCollectionId: text(mediaCollectionId) || "-"})
        .forUpdate(true)
        .one()
    if (!row || !isMine(row)) missing()
    asSystem(() => row.setAll({deletedDate: null}).update())
}

// get#DeletedCollections: those of the user that can be had back, in the household in use or their own
function deleted({collectionTypeEnumId}) {
    const mode = households.mode()
    const kinds = text(collectionTypeEnumId) ? {collectionTypeEnumId: text(collectionTypeEnumId)} : {}
    const rows = find(COLLECTION, {ownerUserId: ec.user.userId || "-", ...kinds})
        .condition(where("deletedDate", "is-not-null", null))
        .orderBy("-deletedDate")
        .limit(MOST_ITEMS)
        .list()
    return {
        collectionList: Array.from(rows)
            .filter(row => !row.organizationPartyId || row.organizationPartyId === mode?.householdPartyId)
            .map(({mediaCollectionId, collectionTypeEnumId: kind, collectionName, deletedDate}) => ({
                mediaCollectionId,
                collectionTypeEnumId: kind,
                collectionName,
                deletedDate,
                endDate: new Date(toMillis(deletedDate) + KEPT_DAYS * 86400000)
            }))
    }
}

// ----- what is in it -----
function idsOf(list) {
    const ids = Array.from(list || [], text).filter(Boolean)
    if (!ids.length) denied("ITEM_REQUIRED", L("Choose something first"))
    if (ids.length > MOST_ITEMS) denied("TOO_MANY", says("Choose ${count} at the most", {count: MOST_ITEMS}))
    return ids
}
const linksOf = mediaCollectionId => Array.from(find(LINK, {mediaCollectionId}).orderByKey().list())
const numberOf = value => Number(value) || 0
// The next numbers for rows of a collection
function counters(links) {
    let seq = Math.max(0, ...links.map(link => numberOf(link.itemSeqId)))
    let place = Math.max(0, ...links.map(link => numberOf(link.sequenceNum)))
    return () => {
        seq += 1
        place += STEP
        return {itemSeqId: String(seq).padStart(5, "0"), sequenceNum: place}
    }
}
// Entries as a page sends them back
function entriesOf(list) {
    const entries = Array.from(list || [])
    if (entries.some(entry => entry === null || typeof entry !== "object"))
        denied("LIST_UNKNOWN", L("That is no list of what is in it"))
    return entries
}
// add#CollectionItems. unsharedCount: those that are not the user's to show others, which who has the collection sees only where they see them anyway. nowSharedCount: those that
// were there already, by somebody who may not show them others, and are there from now on by the user, who may
function add({mediaCollectionId, mediaItemIdList}) {
    const chosen = idsOf(mediaItemIdList)
    const asked = unique(chosen)
    const ask = media.reader()
    const {row} = held(mediaCollectionId, CONTRIBUTE, ask, {isHeld: true})
    const kind = KINDS[row.collectionTypeEnumId]
    const items = new Map(
        readIn(ITEM, "mediaItemId", asked)
            .filter(item => !item.removedDate)
            .map(item => [item.mediaItemId, item])
    )
    const grants = ask.items(Array.from(items.values()))
    if (asked.some(id => !((grants.get(id)?.level || 0) >= VIEW))) missing()
    if (asked.some(id => !kind.types.includes(items.get(id).itemTypeEnumId))) denied("KIND_DIFFERS", L(kind.refusal))
    const links = linksOf(row.mediaCollectionId)
    const there = new Set(kind.repeats ? [] : links.map(link => link.mediaItemId))
    // of a kind that has one more than once, as often as it was chosen
    const going = kind.repeats ? chosen : asked
    const ids = going.filter(id => !there.has(id))
    if (kind.most && links.length + ids.length > kind.most)
        denied("TOO_MANY", says("A playlist has ${count} songs at the most", {count: kind.most}))
    const isMineToShow = id => grants.get(id)?.level >= CONTRIBUTE
    const unshared = ids.filter(id => !isMineToShow(id))
    const again = links.filter(
        link => there.has(link.mediaItemId) && asked.includes(link.mediaItemId) && isMineToShow(link.mediaItemId)
    )
    const libraries = new Map(
        readIn(
            M + "MediaLibrary",
            "mediaLibraryId",
            again.map(link => items.get(link.mediaItemId).mediaLibraryId)
        ).map(library => [library.mediaLibraryId, library])
    )
    const taken = again.filter(
        link => !ask.contributes(link.addedByUserId, libraries.get(items.get(link.mediaItemId).mediaLibraryId))
    )
    if (unshared.length < ids.length || taken.length) maySend(row, ask)
    const isTaken = new Set(taken.map(link => link.itemSeqId))
    const next = counters(links)
    const addedByUserId = ec.user.userId
    // Of what was asked for, how many some guest who has the collection does not see, as somebody whose they are may not share outside
    function hiddenFromGuests(now) {
        const guests = guestsOf(row, ask).map(userId => {
            const guest = ask.maker(userId)
            const among = guest.apart(row)
            return (link, library) => !!guest.hiddenBy(among, ask.giverOf(link), library)
        })
        if (!guests.length) return 0
        const libraryOf = new Map(
            readIn(
                M + "MediaLibrary",
                "mediaLibraryId",
                Array.from(items.values(), item => item.mediaLibraryId)
            ).map(library => [library.mediaLibraryId, library])
        )
        return now.filter(link => {
            const library = libraryOf.get(items.get(link.mediaItemId).mediaLibraryId)
            return ask.contributes(link.addedByUserId, library) && guests.some(isHidden => isHidden(link, library))
        }).length
    }
    const undoList = asSystem(() => {
        const made = ids.map(mediaItemId => {
            const values = {mediaCollectionId: row.mediaCollectionId, mediaItemId, ...next()}
            ec.entity
                .makeValue(LINK)
                .setAll({...values, addedByUserId, addedDate: now()})
                .create()
            return {itemSeqId: values.itemSeqId, mediaItemId}
        })
        // in whose name something is there is written once, so the row is another, at the same place
        for (const link of taken) {
            const {mediaCollectionId, itemSeqId, mediaItemId, sequenceNum, addedDate} = link
            link.delete()
            ec.entity
                .makeValue(LINK)
                .setAll({mediaCollectionId, itemSeqId, mediaItemId, sequenceNum, addedDate, addedByUserId})
                .create()
        }
        if (made.length) touch(row, row.coverItemId ? {} : {coverItemId: made[0].mediaItemId})
        else if (taken.length) touch(row, {})
        return made
    })
    return {
        addedCount: ids.length,
        alreadyCount: going.length - ids.length,
        nowSharedCount: taken.length,
        unsharedCount: unshared.length,
        hiddenCount: hiddenFromGuests(
            ids
                .filter(isMineToShow)
                .map(mediaItemId => ({mediaItemId, addedByUserId}))
                .concat(
                    links
                        .filter(link => there.has(link.mediaItemId) && asked.includes(link.mediaItemId))
                        .map(link => (isTaken.has(link.itemSeqId) ? {mediaItemId: link.mediaItemId, addedByUserId} : link))
                )
        ),
        undoList
    }
}
// remove#CollectionItems: by who manages the collection, and by who adds to it what they put there. entryList: {itemSeqId, mediaItemId} as a page shows them or as an undoList of
// add has them; one that is not there as it says, or is there by somebody else now, stays as it is, and is counted (leftCount)
function takeOut({mediaCollectionId, entryList}) {
    const list = entriesOf(entryList)
    idsOf(list.map(entry => entry.itemSeqId))
    const {row, grant} = held(mediaCollectionId, CONTRIBUTE, media.reader(), {isHeld: true})
    const links = new Map(linksOf(row.mediaCollectionId).map(link => [link.itemSeqId, link]))
    const found = unique(list.map(entry => text(entry.itemSeqId))).flatMap(itemSeqId => {
        const link = links.get(itemSeqId)
        const entry = list.find(one => text(one.itemSeqId) === itemSeqId)
        const isTheirs = grant.level >= MANAGE || link?.addedByUserId === ec.user.userId
        return link && isTheirs && link.mediaItemId === text(entry.mediaItemId) ? [link] : []
    })
    if (!found.length) return {removedCount: 0, leftCount: list.length, removalId: null}
    const removedByUserId = ec.user.userId
    return asSystem(() => {
        const removalId = ec.entity.sequencedIdPrimary(REMOVAL, null, null)
        const gone = new Set(found.map(link => link.itemSeqId))
        const isLeft = mediaItemId =>
            Array.from(links.values()).some(link => link.mediaItemId === mediaItemId && !gone.has(link.itemSeqId))
        const isCoverGone = !!row.coverItemId && !isLeft(row.coverItemId)
        for (const link of found) {
            const {itemSeqId, mediaItemId, sequenceNum, addedByUserId, givenByUserId, addedDate} = link
            ec.entity
                .makeValue(REMOVAL)
                .setAll({
                    removalId,
                    itemSeqId,
                    mediaCollectionId: row.mediaCollectionId,
                    mediaItemId,
                    sequenceNum,
                    addedByUserId,
                    givenByUserId,
                    addedDate,
                    isCover: isCoverGone && mediaItemId === row.coverItemId ? "Y" : "N",
                    removedByUserId,
                    removedDate: now()
                })
                .create()
            link.delete()
        }
        touch(row, isCoverGone ? {coverItemId: null} : {})
        return {removedCount: found.length, leftCount: list.length - found.length, removalId}
    })
}
// restore#CollectionItems, by who took them out: as they were, in the name of who had put them there, where that person still has a say in the collection. One that was put there again
// since, or that is gone, is left out
function putBack({mediaCollectionId, removalId}) {
    const ask = media.reader()
    const {row} = held(mediaCollectionId, CONTRIBUTE, ask, {isHeld: true})
    const kept = Array.from(
        find(REMOVAL, {
            removalId: text(removalId) || "-",
            mediaCollectionId: row.mediaCollectionId,
            removedByUserId: ec.user.userId
        })
            .orderByKey()
            .list()
    )
    if (!kept.length) missing()
    const links = linksOf(row.mediaCollectionId)
    const [taken, there] = ["itemSeqId", "mediaItemId"].map(field => new Set(links.map(link => link[field])))
    const items = new Map(
        readIn(
            ITEM,
            "mediaItemId",
            kept.map(entry => entry.mediaItemId)
        ).map(item => [item.mediaItemId, item])
    )
    const adds = new Map()
    const mayAdd = userId => {
        if (!userId) return false
        if (!adds.has(userId)) adds.set(userId, (ask.maker(userId)?.collection(row).level || 0) >= CONTRIBUTE)
        return adds.get(userId)
    }
    const isOnce = !KINDS[row.collectionTypeEnumId].repeats
    const back = kept.filter(
        ({mediaItemId, addedByUserId}) => items.has(mediaItemId) && !(isOnce && there.has(mediaItemId)) && mayAdd(addedByUserId)
    )
    if (back.length) maySend(row, ask)
    const next = counters(links.concat(kept))
    asSystem(() => {
        for (const {itemSeqId, mediaItemId, sequenceNum, addedByUserId, givenByUserId, addedDate} of back)
            ec.entity
                .makeValue(LINK)
                .setAll({
                    mediaCollectionId: row.mediaCollectionId,
                    itemSeqId: taken.has(itemSeqId) ? next().itemSeqId : itemSeqId,
                    mediaItemId,
                    sequenceNum,
                    addedByUserId,
                    givenByUserId,
                    addedDate
                })
                .create()
        const cover = back.find(entry => entry.isCover === "Y")
        if (back.length) touch(row, cover && !row.coverItemId ? {coverItemId: cover.mediaItemId} : {})
        for (const entry of kept) entry.delete()
    })
    return {restoredCount: back.length, leftCount: kept.length - back.length}
}

// ----- the order -----
// move#CollectionItems: some of them before another, or to the end, by who manages the collection, which is in the order of its people from then on. What its order was before is what
// the page showed. undoList: the numbers that changed, and sortEnumId the order before; both given back put it as it was, but for what was moved since (leftCount)
function move(parameters) {
    const {row} = held(parameters.mediaCollectionId, MANAGE, media.reader(), {isHeld: true})
    const {mediaCollectionId} = row
    // a move that changed no number has its order to go back to
    if (parameters.backList) return moveBack(row, entriesOf(parameters.backList), text(parameters.sortEnumId))
    const moved = unique(idsOf(parameters.itemSeqIdList))
    const order = Array.from(
        find(ENTRY, {mediaCollectionId}).selectField("itemSeqId,sequenceNum").orderBy(orderOf(row)).list(),
        ({itemSeqId, sequenceNum}) => ({itemSeqId, sequenceNum: sequenceNum == null ? null : Number(sequenceNum)})
    )
    const isMoved = new Set(moved)
    const before = text(parameters.beforeItemSeqId)
    const rest = order.filter(entry => !isMoved.has(entry.itemSeqId))
    const going = order.filter(entry => isMoved.has(entry.itemSeqId))
    const at = before ? rest.findIndex(entry => entry.itemSeqId === before) : rest.length
    if (going.length < moved.length || at < 0) missing()
    const wasSorted = row.sortEnumId || "MctsOrder"
    const wasOrdered = wasSorted === "MctsOrder"
    const [low, high] = [at > 0 ? rest[at - 1].sequenceNum : 0, at < rest.length ? rest[at].sequenceNum : null]
    // where there is room between the two, the others keep their numbers
    const room = low == null ? 0 : high == null && at < rest.length ? 0 : high == null ? STEP * (going.length + 1) : high - low
    const step = Math.floor(room / (going.length + 1))
    const numbers =
        wasOrdered && step >= 1
            ? going.map((entry, index) => [entry, low + step * (index + 1)])
            : [...rest.slice(0, at), ...going, ...rest.slice(at)].map((entry, index) => [entry, (index + 1) * STEP])
    const changes = numbers.filter(([entry, value]) => entry.sequenceNum !== value)
    asSystem(() => {
        writeOrder(
            mediaCollectionId,
            changes.map(([{itemSeqId}, value]) => [itemSeqId, value])
        )
        touch(row, {sortEnumId: "MctsOrder"})
    })
    return {
        movedCount: going.length,
        leftCount: 0,
        sortEnumId: wasSorted,
        undoList: changes.map(([{itemSeqId, sequenceNum}, value]) => ({itemSeqId, was: sequenceNum, now: value}))
    }
}
function writeOrder(mediaCollectionId, pairs) {
    const numbers = new Map(pairs)
    for (const part of slices(Array.from(numbers.keys())))
        for (const link of Array.from(find(LINK, {mediaCollectionId}).condition("itemSeqId", "in", part).list()))
            link.setAll({sequenceNum: numbers.get(link.itemSeqId)}).update()
}
// A number of the order as an undoList has it: whole, or null for none
function placeFrom(value) {
    if (value == null || value === "") return null
    const place = Number(value)
    if (!Number.isInteger(place) || Math.abs(place) > MOST_PLACE) denied("LIST_UNKNOWN", L("That is no list of what is in it"))
    return place
}
function moveBack(row, list, sortEnumId) {
    const {mediaCollectionId} = row
    const backList = list.map(entry => ({
        itemSeqId: text(entry.itemSeqId),
        was: placeFrom(entry.was),
        left: placeFrom(entry.now)
    }))
    const links = new Map(linksOf(mediaCollectionId).map(link => [link.itemSeqId, link]))
    const due = backList.filter(
        ({itemSeqId, left}) => links.has(itemSeqId) && placeFrom(links.get(itemSeqId).sequenceNum) === left
    )
    asSystem(() => {
        writeOrder(
            mediaCollectionId,
            due.map(({itemSeqId, was}) => [itemSeqId, was])
        )
        const isAsLeft = (row.sortEnumId || "MctsOrder") === "MctsOrder"
        touch(row, sortEnumId && isAsLeft ? {sortEnumId: sortFrom(sortEnumId, row.collectionTypeEnumId)} : {})
    })
    return {movedCount: due.length, leftCount: backList.length - due.length, sortEnumId: "MctsOrder", undoList: []}
}

// ----- what a page shows -----
// The items of collections that the user sees, as a find: not of a library that was closed, nor what was removed
function entries(ask, conditions, view = ENTRY) {
    const closed = Array.from(ask.libraries().values())
        .filter(({row}) => row.closedDate)
        .map(({row}) => row.mediaLibraryId)
    const query = find(view, conditions)
        .condition(scope.condition("MediaItem", ask))
        .condition(where("removedDate", "is-null", null))
    return closed.length ? query.condition(where("mediaLibraryId", "not-in", closed)) : query
}
const dayOf = value => (value == null ? null : calendarDateText(value))
// The covers of the books that stand for shelves, by the item: a book has its cover by its own file and not by a picture of it
function coversOfBooks(rows, coverOf, ask) {
    const shelves = rows.filter(({row}) => row.collectionTypeEnumId === "MctBookshelf")
    const ids = unique(shelves.map(({row}) => coverOf.get(row.mediaCollectionId)?.mediaItemId).filter(Boolean))
    if (!ids.length) return () => null
    const {coversOf} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaMusic.js")
    const books = readIn(ITEM, "mediaItemId", ids)
    const fileOf = coversOf(books, ask)
    const byId = new Map(books.map(book => [book.mediaItemId, fileOf(book)]))
    return mediaItemId => byId.get(mediaItemId) ?? null
}
// Collections as a page shows them, with the count and the cover that the user sees
function described(rows, ask) {
    const ids = rows.map(({row}) => row.mediaCollectionId)
    const counts = new Map()
    for (const part of slices(ids)) {
        const query = entries(ask, null, COUNT).condition("mediaCollectionId", "in", part)
        const fields = "mediaCollectionId,itemCount,lastStamp,stampParts,firstDay,lastDay,firstSeqId"
        for (const count of Array.from(query.selectField(fields).list())) counts.set(count.mediaCollectionId, count)
    }
    const chosen = rows.map(({row}) => row.coverItemId).filter(Boolean)
    const covers = new Map(readIn(ITEM, "mediaItemId", chosen).map(item => [item.mediaItemId, item]))
    const grants = ask.items(Array.from(covers.values()))
    // one of a library that was closed is in no list, for who manages the library neither
    const isSeen = item =>
        !!item &&
        !item.removedDate &&
        (grants.get(item.mediaItemId)?.level || 0) >= VIEW &&
        !ask.libraries().get(item.mediaLibraryId)?.row.closedDate
    const coverOf = new Map(
        rows
            .filter(({row}) => isSeen(covers.get(row.coverItemId)))
            .map(({row}) => [row.mediaCollectionId, covers.get(row.coverItemId)])
    )
    // else, of what they see, what was put there first
    const bare = ids.filter(id => !coverOf.has(id) && counts.has(id))
    for (const part of slices(bare)) {
        const bySeq = Map.groupBy(part, id => counts.get(id).firstSeqId)
        const isFirst = Array.from(bySeq, ([itemSeqId, some]) =>
            ec.entity.conditionFactory.makeCondition([
                where("itemSeqId", "equals", itemSeqId),
                where("mediaCollectionId", "in", some)
            ])
        )
        const firsts = entries(ask, null).condition(ec.entity.conditionFactory.makeCondition(isFirst, "or"))
        for (const entry of Array.from(firsts.selectField(FIELDS + ",mediaCollectionId").list()))
            coverOf.set(entry.mediaCollectionId, entry)
    }
    const readers = readersOfAll(
        rows.filter(({grant}) => grant.level >= CONTRIBUTE).map(({row}) => row),
        ask
    )
    const items = Array.from(coverOf.values()).filter(Boolean)
    const pictures = new Map(shown(uniqueItems(items), ask).map(item => [item.mediaItemId, item]))
    const bookCoverOf = coversOfBooks(rows, coverOf, ask)
    return rows.map(({row, grant}) => {
        const count = counts.get(row.mediaCollectionId)
        const cover = pictures.get(coverOf.get(row.mediaCollectionId)?.mediaItemId)
        return {
            mediaCollectionId: row.mediaCollectionId,
            collectionTypeEnumId: row.collectionTypeEnumId,
            collectionName: row.collectionName,
            description: row.description ?? null,
            sortEnumId: row.sortEnumId || "MctsOrder",
            coverItemId: row.coverItemId ?? null,
            coverFile: (row.collectionTypeEnumId === "MctBookshelf" ? bookCoverOf(cover?.mediaItemId) : cover?.pictureFile) ?? null,
            placeholder: cover?.placeholder ?? null,
            itemCount: Number(count?.itemCount || 0),
            firstDay: dayOf(count?.firstDay),
            lastDay: dayOf(count?.lastDay),
            isMine: isMine(row),
            ownerName: isMine(row) ? null : nameOf(row.ownerUserId),
            mayAdd: grant.level >= CONTRIBUTE,
            manages: grant.level >= MANAGE,
            readers: readers.get(row.mediaCollectionId) || null,
            changedDate: row.changedDate ?? row.createdDate ?? null,
            version: ec.resource
                .digestText(
                    [
                        count?.itemCount,
                        toMillis(count?.lastStamp),
                        count?.stampParts,
                        row.sortEnumId,
                        toMillis(row.lastUpdatedStamp)
                    ].join(" ")
                )
                .slice(0, 16)
        }
    })
}
const uniqueItems = rows => Array.from(new Map(rows.map(row => [row.mediaItemId, row])).values())
function nameOf(userId) {
    const {partyId, userFullName, username} = one("moqui.security.UserAccount", {userId}) || {}
    return (partyId && partyName(partyId, {stored: true})) || userFullName || username || null
}
// get#MediaCollections
function list({collectionTypeEnumId, onlyToAdd, limit}) {
    const ask = media.reader()
    if (!ask) return {collectionList: [], hasMore: false}
    const most = Math.min(500, Math.max(1, Math.floor(Number(limit) || 200)))
    const changed = ({row}) => toMillis(row.changedDate || row.createdDate) || 0
    const found = Array.from(ask.collections().values())
        .filter(({row}) => !text(collectionTypeEnumId) || row.collectionTypeEnumId === text(collectionTypeEnumId))
        .filter(({grant}) => !yes(onlyToAdd) || grant.level >= CONTRIBUTE)
        .sort((a, b) => changed(b) - changed(a) || (a.row.mediaCollectionId < b.row.mediaCollectionId ? 1 : -1))
    return {collectionList: described(found.slice(0, most), ask), hasMore: found.length > most}
}
// get#MediaCollection
function get({mediaCollectionId}) {
    const ask = media.reader()
    const [collection] = described([held(mediaCollectionId, VIEW, ask)], ask)
    return {collection}
}
// get#MediaCollectionItems: from a place in its order
function items({mediaCollectionId, from, count}) {
    const ask = media.reader()
    const {row, grant} = held(mediaCollectionId, VIEW, ask)
    const offset = Math.max(0, Math.floor(Number(from) || 0))
    const most = Math.min(500, Math.max(1, Math.floor(Number(count) || 100)))
    const found = Array.from(
        entries(ask, {mediaCollectionId: row.mediaCollectionId})
            .selectField(FIELDS + ",itemSeqId,putByUserId")
            .orderBy(orderOf(row))
            .offset(offset)
            .limit(most)
            .list()
    )
    const pictures = new Map(shown(uniqueItems(found), ask).map(item => [item.mediaItemId, item]))
    return {
        itemList: found.map(({mediaItemId, itemSeqId, putByUserId}) => ({
            ...pictures.get(mediaItemId),
            itemSeqId,
            mayTakeOut: grant.level >= MANAGE || (grant.level >= CONTRIBUTE && putByUserId === ec.user.userId)
        }))
    }
}

// ----- each night -----
// Collections that were deleted a month ago, and what was taken out of one a day ago
function clean() {
    const before = days => where("deletedDate", "less", new Date(nowMillis() - days * 86400000))
    for (const {mediaCollectionId} of Array.from(find(COLLECTION).condition(before(KEPT_DAYS)).limit(MOST_ITEMS).list())) {
        for (const entityName of [REMOVAL, LINK, M + "MediaShare"]) find(entityName, {mediaCollectionId}).deleteAll()
        find(COLLECTION, {mediaCollectionId}).one().delete()
    }
    find(REMOVAL)
        .condition(where("removedDate", "less", new Date(nowMillis() - 86400000)))
        .deleteAll()
}

;({create, update, remove, restore, deleted, add, takeOut, putBack, move, list, get, items, counters, clean})
