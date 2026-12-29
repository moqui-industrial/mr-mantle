// What a person may do with a library, a collection, an item or a file of Media (mr-home plan/design-media.md §8): the one rule, which the entity
// filters (MediaScope.js), the services (MediaAccessServices.xml, MediaShares.js), the route for bytes (MediaBytes.js) and the rule on
// get#DriveAccess (party/HouseholdFiles.js) ask. The level is the highest of: the ownership of the library or a share of it; a share of the item; and,
// to see it alone, a collection that holds it, one's own or shared. A share of an item, and an item in a collection, count while who made the
// share, or put the item there, may contribute to the item's library. A track is seen as its album is.
//
// A household's library or collection is for who has a place in that household now, a guest to see what was shared with them. In a request of HOME that is the
// household in use alone, and in a business's none; reader({everywhere: true}) counts each household of the person, for what names none (an address of a
// picture, WebDAV). What is of no household is found in every request.
//
// An answer (a grant) is {level, mayDownload, seesPlace, givesOriginal}: givesOriginal when one share alone lets the person have the original and see where
// it was taken. Who contributes or manages may do both. One reader answers for any number of items with the same few reads, so ask it for a whole
// page at once. It reads with authorization off, as the filters ask it. CC0 plus patent grant.
const {find, one, rowsIn, unique} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {person} = ec.resource.script("component://framework/service/org/moqui/resource/Shares.js")
const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const [LIBRARY, SHARE, COLLECTION, COLLECTION_ITEM, ITEM, EDITION, FILE, SOURCE] = [
    "MediaLibrary",
    "MediaShare",
    "MediaCollection",
    "MediaCollectionItem",
    "MediaItem",
    "MediaEdition",
    "MediaFile",
    "MediaSource"
].map(name => "mantle.media." + name)
const [VIEW, CONTRIBUTE, MANAGE] = [1, 2, 3]
const PERMISSIONS = [null, "MshView", "MshContribute", "MshManage"]
const levelOf = permissionEnumId => Math.max(0, PERMISSIONS.indexOf(permissionEnumId ?? null))
// the most values of an "in" in one find
const MOST = 1000

const NOTHING = {level: 0, mayDownload: false, seesPlace: false, givesOriginal: false}
function grant(level, download, place) {
    if (level <= 0) return NOTHING
    const [mayDownload, seesPlace] = [level >= CONTRIBUTE || download, level >= CONTRIBUTE || place]
    return {level, mayDownload, seesPlace, givesOriginal: mayDownload && seesPlace}
}
const both = (left, right) => ({
    level: Math.max(left.level, right.level),
    mayDownload: left.mayDownload || right.mayDownload,
    seesPlace: left.seesPlace || right.seesPlace,
    givesOriginal: left.givesOriginal || right.givesOriginal
})
const highest = grants => grants.reduce(both, NOTHING)
function readIn(entityName, field, values) {
    const wanted = unique(values)
    const found = []
    for (let at = 0; at < wanted.length; at += MOST) found.push(...rowsIn(entityName, field, wanted.slice(at, at + MOST)))
    return found
}
const groupBy = (rows, field) => {
    const groups = new Map()
    for (const row of rows) if (row[field]) groups.set(row[field], (groups.get(row[field]) || []).concat(row))
    return groups
}

// The answers for a person: the user in this request, or with userId any other, whose request is not known, so everywhere. Null for nobody.
// What it read it keeps, so make one for a piece of work and none across a change of a share.
function reader({userId = null, everywhere = false} = {}) {
    const askedId = userId || ec.user.userId
    if (!askedId) return null
    const who = person(askedId)
    const isWide = everywhere || askedId !== ec.user.userId
    const mode = isWide ? null : households.mode()
    const once = read => {
        let kept
        return () => (kept === undefined ? (kept = read()) : kept)
    }
    const places = once(
        () => new Map(households.membershipsOf(who.partyId).map(row => [row.organizationPartyId, row.memberKindEnumId]))
    )
    // Whether what is of an organization, or of none, is there for the person in the request
    const reaches = organizationPartyId => {
        if (!organizationPartyId) return true
        return isWide ? places().has(organizationPartyId) : !!mode && mode.householdPartyId === organizationPartyId
    }
    // A share as what it gives in the person's place there: a guest of the household sees, and changes nothing
    const shareGrant = (share, organizationPartyId, showLocation = share.showLocation) => {
        const isGuest = !!organizationPartyId && (isWide ? places().get(organizationPartyId) : mode?.memberKind) === "HmkGuest"
        const level = levelOf(share.permissionEnumId)
        return grant(isGuest ? Math.min(level, VIEW) : level, share.mayDownload === "Y", showLocation === "Y")
    }
    // The shares that name the person or a group of theirs and are in effect, by what they are of
    const shares = once(() => {
        const naming = households.conditionOf({_join: "or", _list: [{userId: who.userId}, {userGroupId: who.groups}]})
        const found = Array.from(
            find(SHARE).condition(naming).conditionDate("fromDate", "thruDate", ec.user.nowTimestamp).orderByKey().list()
        )
        return {
            ofLibrary: groupBy(found, "mediaLibraryId"),
            ofCollection: groupBy(found, "mediaCollectionId"),
            ofItem: groupBy(found, "mediaItemId")
        }
    })

    // ----- libraries, by their rows -----
    function library(row) {
        if (!row || !reaches(row.organizationPartyId)) return NOTHING
        if (row.ownerUserId === who.userId && !row.organizationPartyId) return grant(MANAGE)
        const found = highest(
            (shares().ofLibrary.get(row.mediaLibraryId) || []).map(share =>
                shareGrant(share, row.organizationPartyId, share.showLocation || row.showLocation)
            )
        )
        return row.closedDate && found.level < MANAGE ? NOTHING : found
    }
    // All that the person has, {row, grant} by id
    const libraries = once(() => {
        const rows = Array.from(find(LIBRARY, {ownerUserId: who.userId, organizationPartyId: null}).orderByKey().list())
        rows.push(...readIn(LIBRARY, "mediaLibraryId", Array.from(shares().ofLibrary.keys())))
        const all = rows.map(row => [row.mediaLibraryId, {row, grant: library(row)}])
        return new Map(all.filter(([, {grant}]) => grant.level))
    })
    const libraryIds = (least = VIEW, most = MANAGE) =>
        Array.from(libraries().entries())
            .filter(([, {grant}]) => grant.level >= least && grant.level <= most)
            .map(([mediaLibraryId]) => mediaLibraryId)

    // Whether somebody else (or the person) may contribute to a library, so that what they shared of it counts
    const makers = new Map()
    function maker(makerId) {
        if (!makers.has(makerId)) makers.set(makerId, reader({userId: makerId, everywhere: true}))
        return makers.get(makerId)
    }
    const contributes = (makerId, libraryRow) => !!makerId && maker(makerId).library(libraryRow).level >= CONTRIBUTE

    // ----- collections -----
    // One's own is there where its organization is, and once one is no longer in that household, wherever one is at home
    const isOwnHere = organizationPartyId =>
        isWide || reaches(organizationPartyId) || (!!mode && !places().has(organizationPartyId))
    function collection(row) {
        if (!row) return NOTHING
        if (row.ownerUserId === who.userId) return isOwnHere(row.organizationPartyId) ? grant(MANAGE) : NOTHING
        if (!reaches(row.organizationPartyId)) return NOTHING
        return highest(
            (shares().ofCollection.get(row.mediaCollectionId) || []).map(share => shareGrant(share, row.organizationPartyId))
        )
    }
    const collections = once(() => {
        const rows = Array.from(find(COLLECTION, {ownerUserId: who.userId}).orderByKey().list())
        rows.push(...readIn(COLLECTION, "mediaCollectionId", Array.from(shares().ofCollection.keys())))
        const all = rows.map(row => [row.mediaCollectionId, {row, grant: collection(row)}])
        return new Map(all.filter(([, {grant}]) => grant.level))
    })

    // ----- items, by their rows (mediaItemId, mediaLibraryId, parentItemId, removedDate) -----
    // A map of the grant of each by id
    function items(itemRows) {
        const rows = Array.from(itemRows || [])
        const libraryRows = new Map(
            readIn(
                LIBRARY,
                "mediaLibraryId",
                rows.map(row => row.mediaLibraryId)
            ).map(row => [row.mediaLibraryId, row])
        )
        const ofLibrary = new Map(Array.from(libraryRows, ([id, row]) => [id, library(row)]))
        // a guest of the library, by whom an item is seen beside it
        const besides = rows.filter(row => {
            const libraryRow = libraryRows.get(row.mediaLibraryId)
            const found = ofLibrary.get(row.mediaLibraryId) || NOTHING
            return (
                libraryRow &&
                !libraryRow.closedDate &&
                reaches(libraryRow.organizationPartyId) &&
                !found.givesOriginal &&
                !row.removedDate
            )
        })
        const links = linksOf(besides.flatMap(row => [row.mediaItemId, row.parentItemId]))
        const beside = new Map(
            besides.map(row => {
                const libraryRow = libraryRows.get(row.mediaLibraryId)
                const ids = [row.mediaItemId, row.parentItemId].filter(Boolean)
                return [row.mediaItemId, highest(ids.flatMap(id => grantsBeside(id, links, libraryRow)))]
            })
        )
        return new Map(
            rows.map(row => {
                const found = ofLibrary.get(row.mediaLibraryId) || NOTHING
                const seen = row.removedDate && found.level < CONTRIBUTE ? NOTHING : found
                return [row.mediaItemId, both(seen, beside.get(row.mediaItemId) || NOTHING)]
            })
        )
    }
    // The places of items in the person's collections, by item
    function linksOf(itemIds) {
        const mine = collections()
        if (!mine.size || !itemIds.some(Boolean)) return new Map()
        const links = readIn(COLLECTION_ITEM, "mediaItemId", itemIds)
        return groupBy(
            links.filter(link => mine.has(link.mediaCollectionId)),
            "mediaItemId"
        )
    }
    // What the shares of an item and the collections it is in give, without its library. What a collection's share says of downloads and places is said by
    // who made it, who has no say of an item whose library they do not contribute to.
    function grantsBeside(mediaItemId, links, libraryRow) {
        const own = (shares().ofItem.get(mediaItemId) || [])
            .filter(share => contributes(share.createdByUserId, libraryRow))
            .map(share => grant(VIEW, share.mayDownload === "Y", share.showLocation === "Y"))
        const held = (links.get(mediaItemId) || [])
            .filter(link => contributes(link.addedByUserId, libraryRow))
            .flatMap(({mediaCollectionId}) => [
                grant(VIEW, false, false),
                ...(shares().ofCollection.get(mediaCollectionId) || [])
                    .filter(share => contributes(share.createdByUserId, libraryRow))
                    .map(share => grant(VIEW, share.mayDownload === "Y", share.showLocation === "Y"))
            ])
        return own.concat(held)
    }
    const itemsById = itemIds => items(readIn(ITEM, "mediaItemId", itemIds))

    // ----- files, by their rows -----
    // A map of the grant of each by id: as its item, or with no edition yet as its library. A file that is not there, or whose source is
    // disconnected, is there for nobody
    function files(fileRows) {
        const rows = Array.from(fileRows || []).filter(row => row.statusId === "MfilPresent")
        const sources = new Map(
            readIn(
                SOURCE,
                "mediaSourceId",
                rows.map(row => row.mediaSourceId)
            )
                .filter(row => row.statusId !== "MsoDisconnected")
                .map(row => [row.mediaSourceId, row])
        )
        const editions = new Map(
            readIn(
                EDITION,
                "mediaEditionId",
                rows.map(row => row.mediaEditionId)
            ).map(row => [row.mediaEditionId, row])
        )
        const ofItems = itemsById(Array.from(editions.values(), row => row.mediaItemId))
        const bare = rows.filter(row => !row.mediaEditionId && sources.has(row.mediaSourceId))
        const ofLibraries = new Map(
            readIn(
                LIBRARY,
                "mediaLibraryId",
                bare.map(row => sources.get(row.mediaSourceId).mediaLibraryId)
            ).map(row => [row.mediaLibraryId, library(row)])
        )
        const grantOf = row => {
            const source = sources.get(row.mediaSourceId)
            if (!source) return NOTHING
            const found = row.mediaEditionId
                ? ofItems.get(editions.get(row.mediaEditionId)?.mediaItemId)
                : ofLibraries.get(source.mediaLibraryId)
            return found || NOTHING
        }
        return new Map(Array.from(fileRows || [], row => [row.mediaFileId, grantOf(row)]))
    }
    return {
        who,
        mode,
        reaches,
        shares,
        library,
        libraries,
        libraryIds,
        maker,
        contributes,
        collection,
        collections,
        items,
        itemsById,
        files
    }
}

// ----- the services' answers -----
// A reader for who a service names, with the error of get#DriveAccess where somebody asks for another; null for nobody
function readerFor({userId, everywhere}) {
    if (userId && userId !== ec.user.userId && !ec.artifactExecution.authzDisabled()) {
        ec.message.addError(ec.l10n.localize("What another person may see is not yours to ask"))
        return null
    }
    return reader({userId, everywhere: everywhere === true})
}
const answerOf = found => ({
    level: found.level,
    permissionEnumId: PERMISSIONS[found.level],
    mayDownload: found.mayDownload,
    maySeeLocation: found.seesPlace
})
// get#MediaAccess
function access(parameters) {
    const {mediaLibraryId, mediaCollectionId, mediaItemId, mediaFileId} = parameters
    const asked = Array.from(parameters.mediaItemIdList || [])
    const ask = readerFor(parameters)
    const found = () => {
        if (!ask) return NOTHING
        if (mediaFileId) return ask.files([one(FILE, {mediaFileId})].filter(Boolean)).get(mediaFileId) || NOTHING
        if (mediaItemId) return ask.itemsById([mediaItemId]).get(mediaItemId) || NOTHING
        if (mediaCollectionId) return ask.collection(one(COLLECTION, {mediaCollectionId}))
        return mediaLibraryId ? ask.library(one(LIBRARY, {mediaLibraryId})) : NOTHING
    }
    const ofItems = ask && asked.length ? ask.itemsById(asked) : new Map()
    return {
        ...answerOf(found()),
        accessList: asked.map(id => ({mediaItemId: id, ...answerOf(ofItems.get(id) || NOTHING)}))
    }
}

// ----- a path of a drive -----
// Whether there is any library on the server: with none a check of a drive costs this look into the cache
const anyLibrary = () => find(LIBRARY).selectField("mediaLibraryId").limit(1).useCache(true).list().length > 0
// What was answered in this run of a script (a request, a call), by who, where and what; none is kept past it
const answered = {}
const forget = () => Object.keys(answered).forEach(key => delete answered[key])
// get#PathAccess: view for a file of the catalog that a share lets the person have as it is, else none
function pathAccess({driveId, path, userId}) {
    const none = {level: 0, permissionEnumId: null, mediaFileId: null}
    const clean = ec.resource.script("component://framework/service/org/moqui/resource/DrivePaths.js").pathWithin(path)
    if (!driveId || !clean || !anyLibrary()) return none
    const isOther = !!userId && userId !== ec.user.userId
    const pathHash = ec.resource.digestText(clean)
    const key = [userId || ec.user.userId, isOther ? "" : JSON.stringify(households.mode()), driveId, pathHash].join("\n")
    if (answered[key]) return answered[key]
    const file = find(FILE, {driveId, pathHash}).one()
    const ask = file && readerFor({userId, everywhere: !households.mode()})
    const isOpen = !!ask && (ask.files([file]).get(file.mediaFileId) || NOTHING).givesOriginal
    answered[key] = isOpen ? {level: VIEW, permissionEnumId: PERMISSIONS[VIEW], mediaFileId: file.mediaFileId} : none
    return answered[key]
}

;({reader, access, pathAccess, forget, levelOf, PERMISSIONS, VIEW, CONTRIBUTE, MANAGE, NOTHING})
