// The records of Media that a user finds: the filter maps of the organization filter sets and of MANTLE_PRIVATE_CONTACT (data/10-seed/MediaFilters.xml), and
// for libraries, items and collections the same as the condition of a service's own find, which reads past them. Who has what is MediaAccess.js's to say.
// The parts of an item are found as it is (relationship@filter-through), and what a person did with an item by its userId alone. A creator, a series
// or a tag is found with an item that the user sees. Sources and files, with their paths and messages, are for who contributes to the library, and where a
// photo was taken is in no find: services answer the rest (mr-home plan/design-media.md §3, §8). CC0 plus patent grant.
const {find, unique} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const {reader, VIEW, CONTRIBUTE, MANAGE} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaAccess.js")
const COLLECTION_ITEM = "mantle.media.MediaCollectionItem"
const ITEM = "mantle.media.MediaItem"
const either = (...parts) => ({_join: "or", _list: parts})

// The items that a share of theirs gives, or the collection they are in, where who shared or added them may contribute to their library: a map for
// each of these people, of the items themselves and of the tracks of an album that was not removed. The items of a collection are named by its rows and not
// by their ids, of which there may be many thousands. withPlace: those alone whose place it shows, which who shared a collection says as who may contribute too.
// Of a collection whose guest the person is, those alone that the rule of a guest leaves them (MediaAccess.js hiddenBy)
function besides(ask, withPlace = false) {
    const parts = []
    const ids = (entityName, field, where) =>
        unique(
            Array.from(
                find(entityName).condition(households.conditionOf(where)).selectField(field).distinct(true).list(),
                row => row[field]
            )
        )
    const byId = (field, mediaItemId) => ({
        [field]: field === "mediaItemId" ? mediaItemId : ids(ITEM, "mediaItemId", {mediaItemId, removedDate: null})
    })
    const librariesOf = makerId =>
        Array.from(ask.maker(makerId).libraries().values())
            .filter(({row, grant}) => grant.level >= CONTRIBUTE && !row.closedDate && ask.reaches(row.organizationPartyId))
            .map(({row}) => row)
    const give = (makerIds, items, isShown = () => true) => {
        const [mine, ...others] = makerIds.map(librariesOf)
        const isTheirs = ({mediaLibraryId: id}) => others.every(list => list.some(row => row.mediaLibraryId === id))
        const mediaLibraryId = mine.filter(row => isTheirs(row) && isShown(row)).map(row => row.mediaLibraryId)
        if (mediaLibraryId.length)
            for (const field of ["mediaItemId", "parentItemId"]) parts.push({mediaLibraryId, ...items(field)})
    }
    const shows = share => !withPlace || share.showLocation === "Y"
    const shared = Array.from(ask.shares().ofItem.values()).flat().filter(shows)
    for (const makerId of unique(shared.map(share => share.createdByUserId)))
        give(
            [makerId],
            field =>
                byId(
                    field,
                    shared.filter(share => share.createdByUserId === makerId).map(share => share.mediaItemId)
                ),
            libraryRow => ask.passes({createdByUserId: makerId}, libraryRow)
        )
    const named = (field, _exists, _where) => ({_exists, _on: {[field]: "mediaItemId"}, _where})
    const giversOf = (mediaCollectionId, isGuest) => {
        const fields = isGuest ? ["addedByUserId", "givenByUserId"] : ["addedByUserId"]
        const query = find(COLLECTION_ITEM).condition(households.conditionOf({mediaCollectionId}))
        const rows = Array.from(query.selectField(fields.join()).distinct(true).list())
        return rows
            .filter(row => row.addedByUserId)
            .map(row => Object.fromEntries(fields.map(field => [field, row[field] || null])))
    }
    const giveOf = (mediaCollectionId, sharerIds) => {
        const byHomes = Map.groupBy(mediaCollectionId, id => JSON.stringify(ask.apart(ask.collections().get(id).row)))
        for (const [key, some] of byHomes) {
            const among = JSON.parse(key)
            // who gave something is asked only for a guest
            const isGuest = !among || among.length > 0
            for (const giver of giversOf(some, isGuest))
                give(
                    unique([giver.addedByUserId, ...sharerIds]),
                    field => ({
                        ...named(field, COLLECTION_ITEM, {mediaCollectionId: some, ...giver}),
                        _list: field === "parentItemId" ? [named(field, ITEM, {removedDate: null})] : []
                    }),
                    libraryRow => !isGuest || !ask.hiddenBy(among, ask.giverOf(giver), libraryRow)
                )
        }
    }
    const there = Array.from(ask.collections().keys())
    if (!withPlace) {
        giveOf(there, [])
        return parts
    }
    const showing = there.flatMap(id =>
        (ask.shares().ofCollection.get(id) || []).filter(share => shows(share) && ask.takes(share, ask.collections().get(id).row))
    )
    for (const sharerId of unique(showing.map(share => share.createdByUserId)))
        giveOf(unique(showing.filter(share => share.createdByUserId === sharerId).map(share => share.mediaCollectionId)), [
            sharerId
        ])
    return parts
}

// What names items of its library, by the entity of the links: for who contributes there, and with an item that the user sees
const nameOf = (link, key) => ask =>
    either(
        {mediaLibraryId: ask.libraryIds(CONTRIBUTE)},
        {
            _exists: "mantle.media." + link,
            _on: {[key]: key},
            _where: {_exists: ITEM, _on: {mediaItemId: "mediaItemId"}, _where: maps.MediaItem(ask)}
        }
    )
// Items by their source and whether they were removed. withPlace: those alone of which the user sees where they were taken
function itemsFor(ask, withPlace = false) {
    const beside = besides(ask, withPlace)
    const lost = ask.lost(ask.libraryIds(VIEW, CONTRIBUTE).concat(beside.flatMap(part => part.mediaLibraryId)))
    const there = lost.length ? [either({mediaSourceId: null}, {mediaSourceId: lost, _comp: "not-in"})] : []
    const seen = ask.libraryIds(VIEW, VIEW).filter(id => !withPlace || ask.libraries().get(id).grant.seesPlace)
    return either(
        {mediaLibraryId: ask.libraryIds(MANAGE)},
        {mediaLibraryId: ask.libraryIds(CONTRIBUTE, CONTRIBUTE), _list: there},
        {removedDate: null, _list: [either({mediaLibraryId: seen}, ...beside), ...there]}
    )
}
const maps = {
    MediaLibrary: ask => ({mediaLibraryId: ask.libraryIds()}),
    // one that was removed from the library is there for who may put it back, and one of a source that does not count for who manages the library
    MediaItem: ask => itemsFor(ask),
    // and through it its files
    MediaSource: ask => ({mediaLibraryId: ask.libraryIds(CONTRIBUTE)}),
    MediaCreator: nameOf("MediaItemCreator", "mediaCreatorId"),
    MediaSeries: nameOf("MediaItemSeries", "mediaSeriesId"),
    MediaTag: nameOf("MediaItemTag", "mediaTagId"),
    MediaCollection: ask => ({mediaCollectionId: Array.from(ask.collections().keys())}),
    // to the person it names, or whose group, where its target is there for them, and to those who manage its target
    MediaShare: ask => {
        const {ofLibrary, ofCollection, ofItem} = ask.shares()
        const itemIds = Array.from(ask.itemsById(Array.from(ofItem.keys())).entries())
            .filter(([, grant]) => grant.level)
            .map(([mediaItemId]) => mediaItemId)
        const managed = ask.libraryIds(MANAGE)
        const mine = either({userId: ask.who.userId}, {userGroupId: ask.who.groups})
        const here = either(
            {mediaLibraryId: Array.from(ofLibrary.keys()).filter(id => ask.libraries().has(id))},
            {mediaCollectionId: Array.from(ofCollection.keys()).filter(id => ask.collections().has(id))},
            {mediaItemId: itemIds}
        )
        const collections = Array.from(ask.collections().entries()).filter(([, {grant}]) => grant.level >= MANAGE)
        return either(
            {_list: [mine, here]},
            {mediaLibraryId: managed},
            {mediaCollectionId: collections.map(([mediaCollectionId]) => mediaCollectionId)},
            {_exists: ITEM, _on: {mediaItemId: "mediaItemId"}, _where: {mediaLibraryId: managed}}
        )
    }
}
const KEYS = {
    MediaLibrary: "mediaLibraryId",
    MediaItem: "mediaItemId",
    MediaSource: "mediaSourceId",
    MediaCreator: "mediaCreatorId",
    MediaSeries: "mediaSeriesId",
    MediaTag: "mediaTagId",
    MediaCollection: "mediaCollectionId",
    MediaShare: "mediaShareId"
}

// name: the entity's, without its package
function filterMap(name) {
    const ask = reader()
    return ask ? maps[name](ask) : {[KEYS[name]]: []}
}
// What a user may create, which no list of ids has yet: a library and a collection of their own, and an item where they contribute. A household's
// library, and a share, are the services' alone to make
function writeMap(name) {
    const ask = reader()
    const nothing = {[KEYS[name]]: []}
    if (!ask) return nothing
    const own = {ownerUserId: ask.who.userId}
    if (name === "MediaLibrary") return {...own, organizationPartyId: null}
    if (name === "MediaItem") return {mediaLibraryId: ask.libraryIds(CONTRIBUTE)}
    if (name !== "MediaCollection") return nothing
    const inUse = ask.mode?.householdPartyId
    return {...own, _list: [either({organizationPartyId: null}, ...(inUse ? [{organizationPartyId: inUse}] : []))]}
}
// The same for a service's find of libraries, items or collections with authorization off, and of what is joined to items by the fields of the item
function condition(name, ask = reader()) {
    return households.conditionOf(ask ? maps[name](ask) : {[KEYS[name]]: []})
}
// Of what the user finds, the items of which they see where they were taken too, as the condition of a service's find
const placed = (ask = reader()) => households.conditionOf(ask ? itemsFor(ask, true) : {mediaItemId: []})
// What a person did with an item is found by them alone
const ownRows = () => ({userId: ec.user.userId || []})

;({filterMap, writeMap, condition, placed, ownRows})
