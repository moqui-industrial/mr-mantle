// What two books were before they were made one (MediaItems.js joinEditions), so that an Undo, or somebody who takes them apart later, has both as they were: kept as JSON with each edition that came from
// the other book (joinedText), and read by separateEdition alone. What people did with the other book themselves, their stars and favorites, is with the one that stays: nothing here says
// whose they were. Runs as the system. CC0 plus patent grant.
const {rows, rowsIn, unique} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const catalog = ec.resource.script("component://mr-mantle/service/mantle/media/MediaCatalog.js")
const grouping = ec.resource.script("component://mr-mantle/service/mantle/media/MediaGrouping.js")
const {setSeries} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaBookDetails.js")
const {M, EDITION, FILE, heldOf, readIn, write} = catalog
// each with its name in heldFields
const PLAIN = {
    title: ["title", "sortTitle"],
    description: ["description"],
    releaseYear: ["releaseYear"],
    coverFileId: ["coverFileId", "placeholder"]
}
const LINK = M + "MediaCollectionItem"

function stateOf(item) {
    const {mediaItemId} = item
    const namesOf = (entityName, key, field, links) => {
        const found = new Map(
            readIn(
                M + entityName,
                key,
                links.map(link => link[key])
            ).map(row => [row[key], row[field]])
        )
        return links.map(link => found.get(link[key]))
    }
    const creators = rows(M + "MediaItemCreator", {mediaItemId, mediaEditionId: null}).sort(
        (left, right) => (Number(left.sequenceNum) || 0) - (Number(right.sequenceNum) || 0)
    )
    const byRole = Array.from(Map.groupBy(creators, link => link.roleEnumId), ([role, links]) => [
        role,
        namesOf("MediaCreator", "mediaCreatorId", "creatorName", links)
    ])
    const tags = readIn(
        M + "MediaTag",
        "mediaTagId",
        rows(M + "MediaItemTag", {mediaItemId}).map(link => link.mediaTagId)
    )
    const [series] = rows(M + "MediaItemSeries", {mediaItemId})
    return {
        ...Object.fromEntries([...Object.values(PLAIN).flat(), "heldFields", "groupKey"].map(name => [name, item[name] ?? null])),
        creators: Object.fromEntries(byRole),
        tags: Array.from(Map.groupBy(tags, tag => tag.tagTypeEnumId), ([type, list]) => [type, list.map(tag => tag.tagName)]),
        series: series ? [namesOf("MediaSeries", "mediaSeriesId", "seriesName", [series])[0], series.sequenceText ?? null] : null
    }
}
// Before the join: with each edition of the one that goes
function keep(kept, from) {
    const {mediaItemId} = from
    const state = {
        key: from.mediaItemId,
        kept: stateOf(kept),
        from: stateOf(from),
        collections: rows(LINK, {mediaItemId}).map(row => ({
            ...row.getMap(),
            addedDate: row.addedDate == null ? null : new Date(row.addedDate).getTime(),
            isCover: rows(M + "MediaCollection", {mediaCollectionId: row.mediaCollectionId, coverItemId: mediaItemId}).length > 0
        }))
    }
    for (const edition of rows(EDITION, {mediaItemId}))
        edition.setAll({joinedText: JSON.stringify({...state, before: edition.joinedText ?? null})}).update()
}
const joinOf = edition => (edition.joinedText ? JSON.parse(edition.joinedText) : null)

// A book has again what it had; what somebody corrected since stays
function restore(item, state, was = item) {
    const [before, now] = [heldOf(state), heldOf(was)]
    const isLeft = name => now.has(name) && !before.has(name)
    const values = Object.entries(PLAIN).flatMap(([name, fields]) => (isLeft(name) ? [] : fields.map(field => [field, state[field]])))
    write(item, {...Object.fromEntries(values), groupKey: state.groupKey})
    // nothing of it is held for what puts it back
    const bare = {mediaItemId: item.mediaItemId, mediaLibraryId: item.mediaLibraryId}
    if (!isLeft("creators")) {
        const roles = rows(M + "MediaItemCreator", {mediaItemId: item.mediaItemId, mediaEditionId: null}).map(link => link.roleEnumId)
        for (const role of unique([...roles, ...Object.keys(state.creators)])) grouping.setCreators(bare, role, state.creators[role] || [])
    }
    if (!isLeft("tags")) {
        const said = new Map(state.tags)
        const types = readIn(
            M + "MediaTag",
            "mediaTagId",
            rows(M + "MediaItemTag", {mediaItemId: item.mediaItemId}).map(link => link.mediaTagId)
        ).map(tag => tag.tagTypeEnumId)
        for (const type of unique([...types, ...said.keys()])) grouping.setTags(bare, type, said.get(type) || [])
    }
    if (!isLeft("series")) setSeries(bare, ...(state.series || [null, null]))
}
// The cover of a book is one of its own files
function settleCover(item) {
    const [file] = readIn(FILE, "mediaFileId", [item.coverFileId])
    const [edition] = file?.mediaEditionId ? rowsIn(EDITION, "mediaEditionId", [file.mediaEditionId]) : []
    if (item.coverFileId && edition?.mediaItemId !== item.mediaItemId) write(item, {coverFileId: null, placeholder: null})
}
// The collections that the other book was in have it again, each where the one that stays is there for it, or nothing
function giveCollections({collections}, own, keptId) {
    for (const {isCover, ...link} of collections) {
        const {mediaCollectionId, itemSeqId} = link
        const [collection] = rows(M + "MediaCollection", {mediaCollectionId})
        const [there] = rows(LINK, {mediaCollectionId, itemSeqId})
        // one that somebody took out since stays out, unless it had gone for the other that was there
        const wasBoth = !there && rows(LINK, {mediaCollectionId, mediaItemId: keptId}).length > 0
        if (!collection || (there ? there.mediaItemId !== keptId : !wasBoth)) continue
        const values = there ? there.getMap() : {...link, addedDate: link.addedDate == null ? null : new Date(link.addedDate)}
        there?.delete()
        ec.entity
            .makeValue(LINK)
            .setAll({...values, mediaItemId: own.mediaItemId})
            .create()
        if (isCover && collection.coverItemId === keptId) collection.setAll({coverItemId: own.mediaItemId}).update()
    }
}

;({keep, joinOf, restore, settleCover, giveCollections})
