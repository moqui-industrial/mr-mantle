// The records of Media that a user finds: the filter maps of MediaLibrary, MediaItem, MediaCollection and MediaShare in the organization filter sets and in
// MANTLE_PRIVATE_CONTACT (data/10-seed/MediaFilters.xml), and the same as the condition of a service's own find, which reads past them. Who has what is
// MediaAccess.js's to say. The parts of a library and of an item are found as it is (relationship@filter-through), and what a person did with an item
// by its userId alone. A row that is found may still hold what its reader is not to have: where a photo was taken (mr-home plan/design-media.md §3, §8).
// CC0 plus patent grant.
const {find, unique} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const {reader, VIEW, CONTRIBUTE, MANAGE} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaAccess.js")
const COLLECTION_ITEM = "mantle.media.MediaCollectionItem"
const either = (...parts) => ({_join: "or", _list: parts})

// The items that a share of theirs gives, or the collection they are in, where who shared or added them may contribute to their library: a map for
// each of these people, of the items themselves and of the tracks of an album. listed: the items of a collection by id, for a find's own
// condition, which has no map with _exists
function besides(ask, listed) {
    const parts = []
    const give = (makerId, items) => {
        const mediaLibraryId = Array.from(ask.maker(makerId).libraries().values())
            .filter(({row, grant}) => grant.level >= CONTRIBUTE && !row.closedDate && ask.reaches(row.organizationPartyId))
            .map(({row}) => row.mediaLibraryId)
        if (mediaLibraryId.length)
            for (const field of ["mediaItemId", "parentItemId"]) parts.push({mediaLibraryId, ...items(field)})
    }
    const shared = Array.from(ask.shares().ofItem.values()).flat()
    for (const makerId of unique(shared.map(share => share.createdByUserId)))
        give(makerId, field => ({
            [field]: shared.filter(share => share.createdByUserId === makerId).map(share => share.mediaItemId)
        }))
    const mediaCollectionId = Array.from(ask.collections().keys())
    if (!mediaCollectionId.length) return parts
    const held = (field, where) =>
        unique(
            Array.from(
                find(COLLECTION_ITEM).condition(households.conditionOf(where)).selectField(field).distinct(true).list(),
                row => row[field]
            )
        )
    for (const addedByUserId of held("addedByUserId", {mediaCollectionId})) {
        const _where = {mediaCollectionId, addedByUserId}
        const ids = listed ? held("mediaItemId", _where) : null
        give(addedByUserId, field =>
            listed ? {[field]: ids} : {_exists: COLLECTION_ITEM, _on: {[field]: "mediaItemId"}, _where}
        )
    }
    return parts
}

const maps = {
    MediaLibrary: ask => ({mediaLibraryId: ask.libraryIds()}),
    // one that was removed from the library is there for who may put it back
    MediaItem: (ask, listed) =>
        either(
            {mediaLibraryId: ask.libraryIds(CONTRIBUTE)},
            {removedDate: null, _list: [either({mediaLibraryId: ask.libraryIds(VIEW, VIEW)}, ...besides(ask, listed))]}
        ),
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
            {_exists: "mantle.media.MediaItem", _on: {mediaItemId: "mediaItemId"}, _where: {mediaLibraryId: managed}}
        )
    }
}
const KEYS = {
    MediaLibrary: "mediaLibraryId",
    MediaItem: "mediaItemId",
    MediaCollection: "mediaCollectionId",
    MediaShare: "mediaShareId"
}

// name: the entity's, without its package
function filterMap(name) {
    const ask = reader()
    return ask ? maps[name](ask, false) : {[KEYS[name]]: []}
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
// The same for a service's find of libraries, items or collections with authorization off
function condition(name, ask = reader()) {
    return households.conditionOf(ask ? maps[name](ask, true) : {[KEYS[name]]: []})
}
// What a person did with an item is found by them alone
const ownRows = () => ({userId: ec.user.userId || []})

;({filterMap, writeMap, condition, ownRows})
