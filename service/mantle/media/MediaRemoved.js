// What was taken out of a library and what of it is in the trash of its drives, to put back or to delete for good (mr-home plan/design-media.md §4, "Taking away";
// MediaItemServices.xml get#MediaRemoved). The drives of libraries and offered folders have no member, so Files shows their trash to nobody: this is where it
// is seen. Who manages the library has all of it, and who adds to it what they added. What is done with a row is MediaItems.js, which asks again. CC0 plus
// patent grant.
const {toMillis, unique} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {find, one, rows} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const catalog = ec.resource.script("component://mr-mantle/service/mantle/media/MediaCatalog.js")
const names = ec.resource.script("component://mr-mantle/service/mantle/media/MediaNames.js")
const {reader, CONTRIBUTE, MANAGE} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaAccess.js")
const {libraryFor} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaLibraries.js")
const {filesOf, placesOf, writable, groupBy} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaItems.js")
const {SOURCE, ITEM, EDITION, FILE, asSystem, readIn} = catalog
const DAY = 24 * 60 * 60000
// the rows that are looked at for one page of each list
const MOST_ROWS = 2000
const L = words => ec.l10n.localize(words)
const nameOf = userId => (userId ? one("moqui.security.UserAccount", {userId})?.userFullName || null : null)
// The latest first
const byDate = field => (left, right) => (toMillis(right[field]) || 0) - (toMillis(left[field]) || 0)

function removed({mediaLibraryId, limit}) {
    const library = libraryFor(mediaLibraryId, CONTRIBUTE)
    const manages = reader().library(library).level >= MANAGE
    const mine = ec.user.userId
    const most = Math.min(Math.max(1, Math.floor(Number(limit) || 100)), 500)
    return asSystem(() => {
        const work = {library, places: placesOf(), whose: manages ? {} : {addedByUserId: mine}, manages}
        const [out, inTrash] = [takenOut(work), trashed(work)]
        return {
            library: {mediaLibraryId: library.mediaLibraryId, libraryName: library.libraryName, manages},
            removedList: out.sort(byDate("removedDate")).slice(0, most),
            trashedList: inTrash.sort(byDate("trashedDate")).slice(0, most),
            hasMore: out.length > most || inTrash.length > most
        }
    })
}
function takenOut({library, places, whose, manages}) {
    const items = Array.from(
        find(ITEM, {mediaLibraryId: library.mediaLibraryId, ...whose})
            .condition("removedDate", "is-not-null", null)
            .orderBy("-removedDate,mediaItemId")
            .limit(MOST_ROWS)
            .list()
    )
    const left = filesOf(items).filter(({file}) => file.statusId === "MfilLeftOut")
    return grouped(left, manages).map(({item, files}) => ({
        ...told(item, files),
        removedDate: item.removedDate,
        isThere: catalog.fileThere(places.locationOf(files[0]))
    }))
}
function trashed({library, places, whose, manages}) {
    const sourceIds = rows(SOURCE, {mediaLibraryId: library.mediaLibraryId}).map(row => row.mediaSourceId)
    if (!sourceIds.length) return []
    const found = Array.from(
        find(FILE, {statusId: "MfilTrashed"})
            .condition("mediaSourceId", "in", sourceIds)
            .condition("trashId", "is-not-null", null)
            .orderBy("-trashId,mediaFileId")
            .limit(MOST_ROWS)
            .list()
    )
    const idsOf = field => found.map(file => file[field])
    const trash = new Map(readIn("moqui.resource.ResourceTrash", "trashId", idsOf("trashId")).map(row => [row.trashId, row]))
    const editions = new Map(
        readIn(EDITION, "mediaEditionId", idsOf("mediaEditionId")).map(row => [row.mediaEditionId, row.mediaItemId])
    )
    const items = new Map(readIn(ITEM, "mediaItemId", Array.from(editions.values()), whose).map(row => [row.mediaItemId, row]))
    const own = found
        .map(file => ({file, item: items.get(editions.get(file.mediaEditionId))}))
        .filter(({file, item}) => item && trash.has(file.trashId))
    const days = Math.floor(Number(ec.factory.getConfValue("resource-facade@trash-days") ?? 30))
    return grouped(own, manages).map(({item, files}) => {
        const {trashedDate, trashedByUserId} = trash.get(files[0].trashId)
        const reasonText = whyNot(files, trash, places, manages)
        return {
            ...told(item, files),
            trashedDate,
            trashedByName: nameOf(trashedByUserId),
            trashIdList: files.map(file => file.trashId),
            goneDate: days > 0 ? new Date(toMillis(trashedDate) + days * DAY) : null,
            hasHistory: files.some(file => places.of(file.mediaSourceId).isGit),
            isOpen: !reasonText,
            reasonText,
            isPlaceTaken: files.some(file => catalog.fileThere(places.locationOf(file)))
        }
    })
}
// Why files of the trash can neither be put back nor deleted here, or null
function whyNot(files, trash, places, manages) {
    if (files.some(file => trash.get(file.trashId).path !== file.path))
        return L("It is in the trash with its whole folder. Put that back or delete it in Files")
    if (files.some(file => places.of(file.mediaSourceId).source.statusId === "MsoDisconnected"))
        return L(
            manages
                ? "Connect the folder again to put it back"
                : "It can be put back once who manages the library connects the folder again"
        )
    try {
        for (const mediaSourceId of unique(files.map(file => file.mediaSourceId))) writable(places.of(mediaSourceId))
        return null
    } catch (error) {
        if (!error.reason) throw error
        return error.message.replace(/^[A-Z_]+: /, "")
    }
}
// By item. The songs of an album that is out of the library too are one row, that of the album, where the person may act on all of it
function grouped(list, manages) {
    const parentIds = list.map(({item}) => item.parentItemId).filter(Boolean)
    const albums = new Map(
        readIn(ITEM, "mediaItemId", manages ? parentIds : [])
            .filter(row => row.removedDate)
            .map(row => [row.mediaItemId, row])
    )
    const top = ({item}) => albums.get(item.parentItemId) || item
    return Array.from(groupBy(list, row => top(row).mediaItemId).values()).map(some => {
        const content = some.filter(({file}) => file.fileRoleEnumId === "MfrContent")
        return {item: top(some[0]), files: content.concat(some.filter(row => !content.includes(row))).map(({file}) => file)}
    })
}
const told = (item, files) => ({
    mediaItemId: item.mediaItemId,
    title: item.title || names.nameOf(files[0].path),
    itemTypeEnumId: item.itemTypeEnumId,
    mediaSourceId: files[0].mediaSourceId,
    path: files[0].path,
    fileCount: files.length,
    addedByName: nameOf(item.addedByUserId)
})

;({removed})
