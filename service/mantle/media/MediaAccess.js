// What a person may do with a library, a collection, an item or a file of Media (mr-home plan/design-media.md §8): the one rule, which the entity
// filters (MediaScope.js), the services (MediaAccessServices.xml, MediaShares.js), the route for bytes (MediaBytes.js) and the rule on
// get#DriveAccess (party/HouseholdFiles.js) ask. The level is the highest of: the ownership of the library or a share of it; a share of the item; and,
// to see it alone, a collection that holds it, one's own or shared. A share of an item, and an item in a collection, count while who made the
// share, or put the item there, may contribute to the item's library. A track is seen as its album is, while that was not removed.
//
// A guest of the household that a collection is of sees by it what is there of somebody who may share outside that household (hiddenBy), so that a child's photos
// stay hidden from the guests of others. So does the personal library of somebody, and an item of it, that another shares (keptBy). That is asked as something is read,
// of who may do so now.
//
// A child for whom Media is turned off at home, in each household that they live in, has nothing that another household shares with them as its guest (isHeldOff):
// it is for their own to share it with them. What is shared where they live is there for them either way. Who shares is not told of it.
//
// A household that the child's trusts (Households.js trust) is no stranger in both: what its people share, of their own or of its things, opens for such a child
// (takes), and a guest who lives there is shown what is the child's own (isTrustedBy): their personal library and its items, and an album of theirs. The child's word
// opens nothing else to a guest, and nothing at all from when the trust ends (childGives).
//
// A source counts while who connected it could share its folder in Files, or while the offer that it came by is in effect (isConnected). The files of one
// that does not are there for nobody, and an item of it (MediaItem.mediaSourceId) for who manages the library alone.
//
// A household's library or collection is for who has a place in that household now, a guest to see what was shared with them. In a request of HOME that is the
// household in use alone, and in a business's none; reader({everywhere: true}) counts each household of the person, for what names none (an address of a
// picture, WebDAV). What is of no household is found in every request.
//
// An answer (a grant) is {level, mayDownload, seesPlace, givesOriginal}: givesOriginal when one share alone lets the person have the original and see where
// it was taken. Who contributes or manages may do both. One reader answers for any number of items with the same few reads, so ask it for a whole
// page at once. It reads with authorization off, as the filters ask it. CC0 plus patent grant.
const {find, one, rowsIn, unique} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {person, memberLevel, sharesOf, covers} = ec.resource.script("component://framework/service/org/moqui/resource/Shares.js")
const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const Access = ec.resource.script("component://mr-mantle/service/mantle/Access.js")
const [LIBRARY, SHARE, COLLECTION, COLLECTION_ITEM, ITEM, PLACE, EDITION, FILE, SOURCE, OFFER] = [
    "MediaLibrary",
    "MediaShare",
    "MediaCollection",
    "MediaCollectionItem",
    "MediaItem",
    "MediaItemPlace",
    "MediaEdition",
    "MediaFile",
    "MediaSource",
    "MediaSourceOffer"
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

// Whether a folder on a disk of this server is in the drive of somebody ("in") or has one in it ("around"): a drive with an owner or members that this user, the operator
// who offers the folder, does not manage. Else null. By where they are on the disk, as two names of the conf may lead to one folder
function somebodysDrive(location, userId, ownDriveId = null) {
    if (!location.startsWith("disk://")) return null
    const isWithin = (inner, outer) => ec.resource.isDiskWithin(inner, outer)
    const drives = find("moqui.resource.ResourceDrive").condition("rootLocation", "begins", "disk://").useCache(true).list()
    let found = null
    for (const drive of Array.from(drives)) {
        const isIn = isWithin(location, drive.rootLocation)
        if (drive.driveId === ownDriveId || !(isIn || isWithin(drive.rootLocation, location))) continue
        const {driveId, ownerUserId} = drive
        if (!ownerUserId && !find("moqui.resource.ResourceDriveMember", {driveId}).limit(1).list().length) continue
        if (userId && memberLevel(drive, person(userId)) >= 3) continue
        if (isIn) return "in"
        found = "around"
    }
    return found
}
// Whether an offer counts, one that is in effect: not from when somebody has a drive in its folder or around it
function offerCounts({driveId, path, offeredByUserId}, drive = one("moqui.resource.ResourceDrive", {driveId})) {
    const root = String(drive?.rootLocation || "").replace(/\/+$/, "")
    return !!root && !somebodysDrive(path ? root + "/" + path : root, offeredByUserId, driveId)
}
// Whether a source opens its files now. That of an offer does while the offer is in effect and counts, for its household and its folder. A drive that Media made, which has
// no owner and never a member, is always there. Any other is as Files has it: who connected it owns the drive, or may edit in it or in the folder, which is
// what a share of theirs there would take; and of a household's library they live in that household. It asks Files' own rows, as get#DriveAccess asks this.
const isOfMedia = drive =>
    !drive.ownerUserId &&
    drive.driveKindEnumId === "RdkShared" &&
    !find("moqui.resource.ResourceDriveMember", {driveId: drive.driveId}).limit(1).list().length
const LIVES_THERE = ["HmkMember", "HmkChild"]
const livesIn = (organizationPartyId, partyId) =>
    LIVES_THERE.includes(households.membershipOf(organizationPartyId, partyId)?.memberKindEnumId)
function isConnected(source) {
    const {driveId, mediaLibraryId, mediaSourceOfferId, connectedByUserId, statusId} = source
    const drive = statusId === "MsoDisconnected" ? null : one("moqui.resource.ResourceDrive", {driveId})
    if (!drive || drive.driveKindEnumId === "RdkRecords") return false
    const top = source.path || ""
    const organizationPartyId = one(LIBRARY, {mediaLibraryId})?.organizationPartyId
    if (mediaSourceOfferId) {
        const offers = find(OFFER, {mediaSourceOfferId, driveId})
            .conditionDate("fromDate", "thruDate", ec.user.nowTimestamp)
            .list()
        return Array.from(offers).some(
            offer =>
                !!organizationPartyId &&
                offer.organizationPartyId === organizationPartyId &&
                covers({path: offer.path || ""}, top) &&
                offerCounts(offer, drive)
        )
    }
    if (isOfMedia(drive)) return true
    if (!connectedByUserId) return false
    const who = person(connectedByUserId)
    if (organizationPartyId && !livesIn(organizationPartyId, who.partyId)) return false
    const EDIT = 2
    if (memberLevel(drive, who) >= EDIT) return true
    const {mine, counts} = sharesOf(drive)
    return mine(who).some(share => share.permissionEnumId === "RspEdit" && covers(share, top) && counts(share))
}

// Whether a library or a collection, by its row, is somebody's own: their personal library, or an album of theirs, in whatever household
const isOwnOf = (userId, {ownerUserId, organizationPartyId, mediaCollectionId}) =>
    !!userId && ownerUserId === userId && (!!mediaCollectionId || !organizationPartyId)

// The app of an application with households that a child has or has not, by the key of its root screen
const APP_KEY = "Media"
// The answers for a person: the user in this request, or with userId any other, whose request is not known, so everywhere. Null for nobody.
// What it read it keeps, so make one for a piece of work and none across a change of a share. asShared: as if Media were on for a child at home, for what is told to
// who shares with them
function reader({userId = null, everywhere = false, asShared = false, trust = households.trust()} = {}) {
    const askedId = userId || ec.user.userId
    if (!askedId) return null
    const who = person(askedId)
    const isWide = everywhere || askedId !== ec.user.userId
    const mode = isWide ? null : households.mode()
    const once = read => {
        let kept
        return () => (kept === undefined ? (kept = read()) : kept)
    }
    const memberships = once(() => households.membershipsOf(who.partyId))
    const places = once(() => new Map(memberships().map(row => [row.organizationPartyId, row.memberKindEnumId])))
    // Whether what is of an organization, or of none, is there for the person in the request
    const isOfPlace = organizationPartyId => {
        if (!organizationPartyId) return true
        return isWide ? places().has(organizationPartyId) : !!mode && mode.householdPartyId === organizationPartyId
    }
    // The households that the person lives in, and whether they are a child with Media off in all of them
    const homeRows = once(() => memberships().filter(row => LIVES_THERE.includes(row.memberKindEnumId)))
    const homes = () => homeRows().map(row => row.organizationPartyId)
    const isChild = () => homeRows().some(row => row.memberKindEnumId === "HmkChild")
    const isHeldOff = once(() => {
        if (asShared || !isChild()) return false
        const householdMemberId = homeRows().map(row => row.householdMemberId)
        const isOn = find("mantle.party.HouseholdMemberApp", {appKey: APP_KEY})
            .condition("householdMemberId", "in", householdMemberId)
            .conditionDate("fromDate", "thruDate", ec.user.nowTimestamp)
            .limit(1)
        return isOn.list().length === 0
    })
    const livesHere = organizationPartyId => (!isWide && mode?.memberKind !== "HmkGuest") || homes().includes(organizationPartyId)
    const trusts = organizationPartyId => trust.forChild(who.partyId, organizationPartyId)
    const reaches = organizationPartyId =>
        isOfPlace(organizationPartyId) &&
        (!organizationPartyId || livesHere(organizationPartyId) || !isHeldOff() || trusts(organizationPartyId))
    // Whether a share gives the person something of what it is of. For a child with Media off at home, of what is another household's by who lives there, and it is
    // one that theirs trusts; and of what is of no household by who lives with them, or in one that theirs trusts, whichever of the two they are in now. So what any
    // other guest of the child's household shares with them there of their own stays closed: that is decided here alone
    const takes = ({createdByUserId}, row) => {
        const {organizationPartyId} = row
        if (!childGives(createdByUserId, row)) return false
        if (!isHeldOff() || (organizationPartyId && livesHere(organizationPartyId))) return true
        const theirs = createdByUserId ? maker(createdByUserId).homes() : []
        if (organizationPartyId) return theirs.includes(organizationPartyId) && trusts(organizationPartyId)
        return theirs.some(home => homes().includes(home) || trusts(home))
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
            (shares().ofLibrary.get(row.mediaLibraryId) || [])
                .filter(share => passes(share, row))
                .map(share => shareGrant(share, row.organizationPartyId, share.showLocation || row.showLocation))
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
        if (!makers.has(makerId)) makers.set(makerId, reader({userId: makerId, everywhere: true, trust}))
        return makers.get(makerId)
    }
    const contributes = (makerId, libraryRow) => !!makerId && maker(makerId).library(libraryRow).level >= CONTRIBUTE

    // ----- a guest, and what others put into a collection -----
    // The households whose word a collection's guests are held to: its own, or of one that is of none those that its owner lives in
    const homesOf = ({ownerUserId, organizationPartyId}) =>
        organizationPartyId ? [organizationPartyId] : ownerUserId ? maker(ownerUserId).homes() : []
    // The same for the person: none for who is no guest, as they live in one of them (or in one of lived). Null where it is of no household and its owner lives in none
    function apart(row, lived = homes()) {
        if (!row.organizationPartyId && row.ownerUserId === who.userId) return []
        const asked = homesOf(row)
        if (!asked.length) return null
        return asked.some(home => lived.includes(home)) ? [] : asked
    }
    const senders = new Map()
    function mayShareOutside(home, userId) {
        const key = home + " " + userId
        if (!senders.has(key)) senders.set(key, Access.heldIn([userId], "MEDIA_SHARE_OUTSIDE", home).length > 0)
        return senders.get(key)
    }
    // Whether the person comes from a household that the other's trusts, who is a child there
    const isTrustedBy = userId => !!userId && trust.comesTo(maker(userId).who.partyId, who.partyId)
    // Whether a share that a child made opens for the person: not for one who lives in no household with the child, or not in the household whose the thing is, but where
    // the child may share outside, or by trust while it lasts and of the child's own alone. A share of anybody else's making stands
    function childGives(makerId, row) {
        const {organizationPartyId} = row
        if (!makerId || makerId === who.userId || homes().includes(organizationPartyId)) return true
        const theirs = maker(makerId)
        if (!theirs.isChild() || (!organizationPartyId && theirs.homes().some(home => homes().includes(home)))) return true
        const met = organizationPartyId
            ? [organizationPartyId]
            : Array.from(places().keys()).filter(id => theirs.places().has(id))
        return met.some(home => mayShareOutside(home, makerId)) || (isOwnOf(makerId, row) && isTrustedBy(makerId))
    }
    // The rule of a guest: what somebody gave to a collection is there for the person, who does not live in these households (apart), if the giver may share outside
    // each of them, and whose own the library is. A child whose household trusts the person's shows what is of their own library, and of no other.
    // Answers who keeps it from them, or null
    function hiddenBy(among, giverId, libraryRow) {
        const {ownerUserId, organizationPartyId} = libraryRow
        const shows = userId =>
            (!!among && among.every(home => mayShareOutside(home, userId))) ||
            (isOwnOf(userId, libraryRow) && isTrustedBy(userId))
        const asked = organizationPartyId || !ownerUserId ? [giverId] : [giverId, ownerUserId]
        return asked.find(userId => !shows(userId)) || null
    }
    // The same of the personal library of somebody, or one item of it, that another shares: whose it is, if they keep it from the person, or null. What is of the
    // household's library is for who shares it to show
    const keptBy = ({createdByUserId}, libraryRow, lived = homes()) =>
        libraryRow.organizationPartyId || createdByUserId === libraryRow.ownerUserId
            ? null
            : hiddenBy(apart(libraryRow, lived), libraryRow.ownerUserId, libraryRow)
    // Whether a share of a library, or of an item of it by who may add to it (contributes), gives it to the person
    const passes = (share, libraryRow) => takes(share, libraryRow) && !keptBy(share, libraryRow)
    const giverOf = link => link.givenByUserId || link.addedByUserId
    // Whether an item in a collection is there for the person by it
    const opens = (collectionRow, link, libraryRow) =>
        contributes(link.addedByUserId, libraryRow) && !hiddenBy(apart(collectionRow), giverOf(link), libraryRow)

    // ----- sources, each asked once -----
    const asked = new Map()
    function connected(row) {
        if (!asked.has(row.mediaSourceId)) asked.set(row.mediaSourceId, isConnected(row))
        return asked.get(row.mediaSourceId)
    }
    // Those of libraries that do not count
    const lostOf = new Map()
    function lost(mediaLibraryIds) {
        const ids = unique(mediaLibraryIds)
        const unknown = ids.filter(id => !lostOf.has(id))
        const rows = groupBy(readIn(SOURCE, "mediaLibraryId", unknown), "mediaLibraryId")
        const lostIn = id => (rows.get(id) || []).filter(row => !connected(row)).map(row => row.mediaSourceId)
        for (const id of unknown) lostOf.set(id, lostIn(id))
        return ids.flatMap(id => lostOf.get(id))
    }

    // ----- collections -----
    // One's own is there where its organization is, and once one is no longer in that household, wherever one is at home
    const isOwnHere = organizationPartyId =>
        isWide || isOfPlace(organizationPartyId) || (!!mode && !places().has(organizationPartyId))
    function collection(row) {
        if (!row || row.deletedDate) return NOTHING
        if (row.ownerUserId === who.userId) return isOwnHere(row.organizationPartyId) ? grant(MANAGE) : NOTHING
        if (!reaches(row.organizationPartyId)) return NOTHING
        return highest(
            (shares().ofCollection.get(row.mediaCollectionId) || [])
                .filter(share => takes(share, row))
                .map(share => shareGrant(share, row.organizationPartyId))
        )
    }
    const collections = once(() => {
        const rows = Array.from(find(COLLECTION, {ownerUserId: who.userId}).orderByKey().list())
        rows.push(...readIn(COLLECTION, "mediaCollectionId", Array.from(shares().ofCollection.keys())))
        const all = rows.map(row => [row.mediaCollectionId, {row, grant: collection(row)}])
        return new Map(all.filter(([, {grant}]) => grant.level))
    })

    // ----- items, by their rows (mediaItemId, mediaLibraryId, mediaSourceId, parentItemId, removedDate) -----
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
        const manages = row => (ofLibrary.get(row.mediaLibraryId) || NOTHING).level >= MANAGE
        const lostSources = new Set(lost(rows.filter(row => row.mediaSourceId && !manages(row)).map(row => row.mediaLibraryId)))
        const isLost = row => lostSources.has(row.mediaSourceId) && !manages(row)
        // a guest of the library, by whom an item is seen beside it
        const besides = rows.filter(row => {
            const libraryRow = libraryRows.get(row.mediaLibraryId)
            const found = ofLibrary.get(row.mediaLibraryId) || NOTHING
            return (
                libraryRow &&
                !libraryRow.closedDate &&
                reaches(libraryRow.organizationPartyId) &&
                !found.givesOriginal &&
                !row.removedDate &&
                !isLost(row)
            )
        })
        // an album that was removed gives nothing of its tracks
        const parents = readIn(
            ITEM,
            "mediaItemId",
            besides.map(row => row.parentItemId)
        )
        const standing = new Set(parents.filter(row => !row.removedDate).map(row => row.mediaItemId))
        const givers = row => [row.mediaItemId].concat(standing.has(row.parentItemId) ? [row.parentItemId] : [])
        const links = linksOf(besides.flatMap(givers))
        const beside = new Map(
            besides.map(row => {
                const libraryRow = libraryRows.get(row.mediaLibraryId)
                return [row.mediaItemId, highest(givers(row).flatMap(id => grantsBeside(id, links, libraryRow)))]
            })
        )
        return new Map(
            rows.map(row => {
                const found = ofLibrary.get(row.mediaLibraryId) || NOTHING
                const seen = isLost(row) || (row.removedDate && found.level < CONTRIBUTE) ? NOTHING : found
                return [row.mediaItemId, both(seen, beside.get(row.mediaItemId) || NOTHING)]
            })
        )
    }
    // The places of items in the person's collections, by item
    function linksOf(itemIds) {
        const mine = collections()
        if (!mine.size || !itemIds.length) return new Map()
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
            .filter(share => contributes(share.createdByUserId, libraryRow) && passes(share, libraryRow))
            .map(share => grant(VIEW, share.mayDownload === "Y", share.showLocation === "Y"))
        const held = (links.get(mediaItemId) || [])
            .filter(link => opens(collections().get(link.mediaCollectionId).row, link, libraryRow))
            .flatMap(({mediaCollectionId}) => [
                grant(VIEW, false, false),
                ...(shares().ofCollection.get(mediaCollectionId) || [])
                    .filter(
                        share =>
                            contributes(share.createdByUserId, libraryRow) &&
                            takes(share, collections().get(mediaCollectionId).row)
                    )
                    .map(share => grant(VIEW, share.mayDownload === "Y", share.showLocation === "Y"))
            ])
        return own.concat(held)
    }
    const itemsById = itemIds => items(readIn(ITEM, "mediaItemId", itemIds))

    // ----- files, by their rows -----
    // A map of the grant of each by id: as its item, or with no edition yet as its library. A file that is not there, or whose source does
    // not count, is there for nobody
    function files(fileRows) {
        const rows = Array.from(fileRows || []).filter(row => row.statusId === "MfilPresent")
        const sources = new Map(
            readIn(
                SOURCE,
                "mediaSourceId",
                rows.map(row => row.mediaSourceId)
            )
                .filter(connected)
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
            // one that is no longer in the source's folder is not the source's to open
            if (!source || row.driveId !== source.driveId || !covers({path: source.path || ""}, row.path)) return NOTHING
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
        places,
        isChild,
        isHeldOff,
        reaches,
        takes,
        shares,
        library,
        libraries,
        libraryIds,
        maker,
        contributes,
        homes,
        homesOf,
        apart,
        hiddenBy,
        isTrustedBy,
        childGives,
        mayShareOutside,
        keptBy,
        passes,
        giverOf,
        opens,
        connected,
        lost,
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

// get#MediaPlaces: where photos were taken, of those whose place the user may see
function places({mediaItemIdList}) {
    const ask = reader()
    const ids = ask ? Array.from(ask.itemsById(Array.from(mediaItemIdList || [])).entries()) : []
    const shown = ids.filter(([, {seesPlace}]) => seesPlace).map(([mediaItemId]) => mediaItemId)
    return {
        placeList: readIn(PLACE, "mediaItemId", shown).map(({mediaItemId, latitude, longitude}) => ({
            mediaItemId,
            latitude,
            longitude
        }))
    }
}

// ----- a path of a drive -----
// Whether there is any library on the server: with none a check of a drive costs this look into the cache
const anyLibrary = () => find(LIBRARY).selectField("mediaLibraryId").limit(1).useCache(true).list().length > 0
// get#PathAccess: view for a file of the catalog that a share lets the person have as it is, else none. While the storage has another content at the path than
// the catalog knows, nobody has said yet whose that is, so the share opens it when a scan has
function pathAccess({driveId, path, userId}) {
    const none = {level: 0, permissionEnumId: null, mediaFileId: null}
    const clean = ec.resource.script("component://framework/service/org/moqui/resource/DrivePaths.js").pathWithin(path)
    if (!driveId || !clean || !anyLibrary()) return none
    const file = find(FILE, {driveId, pathHash: ec.resource.digestText(clean)}).one()
    const ask = file && readerFor({userId, everywhere: !households.mode()})
    const isOpen = !!ask && (ask.files([file]).get(file.mediaFileId) || NOTHING).givesOriginal && !isOther(file, clean)
    return isOpen ? {level: VIEW, permissionEnumId: PERMISSIONS[VIEW], mediaFileId: file.mediaFileId} : none
}

function isOther({driveId, contentTag}, path) {
    const root = String(one("moqui.resource.ResourceDrive", {driveId})?.rootLocation || "").replace(/\/+$/, "")
    try {
        const there = ec.resource.getContentAddress(root + "/" + path)
        return !!there && there.tag !== contentTag
    } catch {
        return true
    }
}

;({
    isConnected,
    isOfMedia,
    somebodysDrive,
    offerCounts,
    reader,
    access,
    places,
    pathAccess,
    levelOf,
    PERMISSIONS,
    VIEW,
    CONTRIBUTE,
    MANAGE,
    NOTHING,
    isOwnOf
})
