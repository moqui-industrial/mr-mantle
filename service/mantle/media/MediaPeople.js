// What becomes of Media as people leave a household, change there or come as guests (mr-home plan/design-media.md §5, §8; MediaPeopleServices.xml). Who leaves
// has nothing of the household's libraries any more, and the household nothing of theirs: the shares of their own libraries and albums with all of it end, and a
// folder that they connected from a drive of their own is out of its library. No file is touched. A folder that was offered to the household, one on the
// household's drive and one that Media made stay, and so does whatever is in them. A library that nobody there manages any more is an organizer's to manage, as
// the household's drive is an organizer's to own. An album of theirs is of no household any more, and what they put into an album of somebody else is that person's
// to have there, or is not. What two people shared by name stays between them as Files has it (party/HouseholdThings.js, which calls this
// as the system in the transaction of the change). What a person did with an item is theirs, and nobody is told of it. CC0 plus patent grant.
const {find, one, rows, rowsIn, unique, text, toMillis, nowMillis, uncheckedCall, enumText} = ec.resource.script(
    "component://framework/service/org/moqui/ScriptLib.js"
)
const {denied, partyName} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const Access = ec.resource.script("component://mr-mantle/service/mantle/Access.js")
const media = ec.resource.script("component://mr-mantle/service/mantle/media/MediaAccess.js")
const {KINDS, kindOf, currentShares, endRow, managersOf} = ec.resource.script(
    "component://mr-mantle/service/mantle/media/MediaShares.js"
)
const {lastDayOf} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaLastDay.js")
const {noRoomText} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaDrives.js")
const {isConnected, isOfMedia, CONTRIBUTE, MANAGE} = media
const libraries = () => ec.resource.script("component://mr-mantle/service/mantle/media/MediaLibraries.js")
const household = () => ec.resource.script("component://mr-mantle/service/mantle/party/Household.js")
const [LIBRARY, SOURCE, ITEM, FILE] = ["Library", "Source", "Item", "File"].map(name => "mantle.media.Media" + name)
const SHARE = "mantle.media.MediaShare"
const [COLLECTION, COLLECTION_ITEM] = ["mantle.media.MediaCollection", "mantle.media.MediaCollectionItem"]
const ACCOUNT = "moqui.security.UserAccount"
const L = words => ec.l10n.localize(words)
const says = (words, values) => ec.resource.expand(words, "", values)
const now = () => ec.user.nowTimestamp
// as long as the rows of a disconnected folder are kept (MediaUpkeep.js)
const KEPT_DAYS = 30
const partyOf = userId => one(ACCOUNT, {userId})?.partyId || null
const profileOf = organizationPartyId => one("mantle.party.HouseholdProfile", {organizationPartyId}) || {}
const librariesOf = organizationPartyId => rows(LIBRARY, {organizationPartyId})
const concerns = organizationPartyId =>
    find(LIBRARY, {organizationPartyId}).selectField("mediaLibraryId").limit(1).list().length > 0

// ----- shares -----
// What a share is of: {kind, row, organizationPartyId: whose library or album it is, or null; ownerUserId: of what is a person's own; isOfHome: of a household's
// library, and not somebody's album there}
function targetOf(share) {
    const kind = kindOf(share)
    const {entity, field} = KINDS[kind]
    const row = one(entity, {[field]: share[field]})
    if (!row) return null
    const held = kind === "item" ? one(LIBRARY, {mediaLibraryId: row.mediaLibraryId}) : row
    const organizationPartyId = held.organizationPartyId || null
    return {
        kind,
        row,
        library: kind === "collection" ? null : held,
        organizationPartyId,
        ownerUserId: held.ownerUserId || null,
        isOfHome: kind !== "collection" && !!organizationPartyId
    }
}
const endWhere = (shares, isOver) => {
    for (const share of shares) {
        const target = targetOf(share)
        if (target && isOver(target, share)) endRow(share)
    }
}
const sharesWith = userIds => userIds.flatMap(userId => currentShares({userId}))

// ----- who leaves -----
// These accounts are no member's or child's of the household any more, a guest's at most: what its libraries gave them ends, the items of these that they shared
// one by one, and the folders that they connected
function leave(organizationPartyId, userIds) {
    const isOfHere = target => target.isOfHome && target.organizationPartyId === organizationPartyId
    const addedTo = librariesAddedTo(organizationPartyId, userIds)
    endWhere(sharesWith(userIds), isOfHere)
    endWhere(
        userIds.flatMap(createdByUserId => currentShares({createdByUserId}).filter(share => share.mediaItemId)),
        isOfHere
    )
    const mediaLibraryIds = librariesOf(organizationPartyId).map(row => row.mediaLibraryId)
    const {driveId} = profileOf(organizationPartyId)
    const taken = []
    for (const source of connectedBy(mediaLibraryIds, userIds)) {
        // the household's own files are there still: who has its drive now stands for them
        const ownerUserId = source.driveId === driveId ? one("moqui.resource.ResourceDrive", {driveId})?.ownerUserId : null
        if (ownerUserId && !userIds.includes(ownerUserId))
            uncheckedCall("update#" + SOURCE, {mediaSourceId: source.mediaSourceId, connectedByUserId: ownerUserId})
        else if (!isConnected(source)) taken.push(source)
    }
    settle(organizationPartyId)
    for (const source of taken) takeOut(source, organizationPartyId)
    passItems(organizationPartyId, userIds, addedTo)
}
// Which of the household's libraries each of them could add to until now, by the shares, as their place is over already: "userId mediaLibraryId"
function librariesAddedTo(organizationPartyId, userIds) {
    const {audienceUserGroupId} = profileOf(organizationPartyId)
    const wasGuest = userId => {
        const places = rows("mantle.party.HouseholdMember", {organizationPartyId, partyId: partyOf(userId)})
        return (
            places.sort((left, right) => toMillis(right.fromDate) - toMillis(left.fromDate))[0]?.memberKindEnumId === "HmkGuest"
        )
    }
    const found = new Set()
    for (const {mediaLibraryId} of librariesOf(organizationPartyId)) {
        const shares = currentShares({mediaLibraryId}).filter(share => media.levelOf(share.permissionEnumId) >= CONTRIBUTE)
        for (const userId of userIds)
            if (
                shares.some(
                    share => share.userId === userId || (audienceUserGroupId && share.userGroupId === audienceUserGroupId)
                ) &&
                !wasGuest(userId)
            )
                found.add(userId + " " + mediaLibraryId)
    }
    return found
}
// The albums of who has no place there at all are of no household, so that their owner has them wherever they are at home, and so has who they were shared with by
// name. The household as a whole has them no more. Not as somebody becomes a guest, whose albums stay there with their shares
function takeAlbums(organizationPartyId, userIds) {
    const {audienceUserGroupId: userGroupId} = profileOf(organizationPartyId)
    for (const ownerUserId of userIds.filter(userId => !households.membershipOf(organizationPartyId, partyOf(userId))))
        for (const {mediaCollectionId} of rows(COLLECTION, {ownerUserId, organizationPartyId})) {
            if (userGroupId) currentShares({mediaCollectionId, userGroupId}).forEach(endRow)
            uncheckedCall("update#" + COLLECTION, {mediaCollectionId, organizationPartyId: null})
        }
}
// What they put into albums of others: an item of the household's libraries is in its owner's name there if both may add to its library, as nobody is to see
// more by it than before, a guest neither (givenByUserId), and else it is not in the album any more; nor is one of another library in an album of the household. One in an album that is somebody's own is as a share by name, which stays
function passItems(organizationPartyId, userIds, addedTo) {
    const links = userIds.length ? rowsIn(COLLECTION_ITEM, "addedByUserId", userIds) : []
    if (!links.length) return
    const byId = (entity, field, ids) => new Map(rowsIn(entity, field, unique(ids)).map(row => [row[field], row]))
    const albums = byId(
        COLLECTION,
        "mediaCollectionId",
        links.map(link => link.mediaCollectionId)
    )
    const items = byId(
        ITEM,
        "mediaItemId",
        links.map(link => link.mediaItemId)
    )
    const ofHome = new Map(librariesOf(organizationPartyId).map(row => [row.mediaLibraryId, row]))
    const adds = new Map()
    const mayAdd = (userId, library) => {
        const key = userId + " " + library.mediaLibraryId
        if (!adds.has(key)) adds.set(key, media.reader({userId, everywhere: true}).library(library).level >= CONTRIBUTE)
        return adds.get(key)
    }
    for (const link of links) {
        const {ownerUserId, organizationPartyId: albumOf} = albums.get(link.mediaCollectionId)
        const library = ofHome.get(items.get(link.mediaItemId).mediaLibraryId)
        if (userIds.includes(ownerUserId) || !(library || albumOf === organizationPartyId)) continue
        const values = link.getMap()
        link.delete()
        const gave = !!library && addedTo.has(link.addedByUserId + " " + library.mediaLibraryId)
        if (gave && mayAdd(ownerUserId, library))
            uncheckedCall("create#" + COLLECTION_ITEM, {
                ...values,
                addedByUserId: ownerUserId,
                givenByUserId: values.givenByUserId || values.addedByUserId
            })
    }
}
// The folders in use of these libraries that somebody connected by their own right to them
const connectedBy = (mediaLibraryIds, userIds) =>
    mediaLibraryIds.length && userIds.length
        ? rowsIn(SOURCE, "mediaLibraryId", mediaLibraryIds).filter(
              row => row.statusId !== "MsoDisconnected" && !row.mediaSourceOfferId && userIds.includes(row.connectedByUserId)
          )
        : []
// A folder that went with somebody. Its rows are kept as those of any that is disconnected, so copies of its files take their items back, and so does connecting it
// again. Who manages the library is told how long there is
function takeOut(source, organizationPartyId) {
    const {mediaSourceId, mediaLibraryId} = source
    const fileCount = filesOf(mediaSourceId).count()
    libraries().takeAway(source)
    // the words in full, with who and until when, are for the page of who manages the library (MediaViews.js)
    const {TEXTS} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaScan.js")
    uncheckedCall("update#" + SOURCE, {mediaSourceId, statusMessage: TEXTS.went})
    ec.resource.script("component://mr-mantle/service/mantle/media/MediaCatalog.js").rehome(mediaLibraryId)
    if (!fileCount) return
    const untilDay = ec.l10n.format(new Date(nowMillis() + KEPT_DAYS * 86400000), "yyyy-MM-dd")
    const message = {organizationPartyId, mediaLibraryId, mediaSourceId, fileCount, untilDay}
    tell("MediaSourceProblem", managersOf(mediaLibraryId, organizationPartyId), message)
}
const filesOf = mediaSourceId => find(FILE, {mediaSourceId, statusId: "MfilPresent", fileRoleEnumId: "MfrContent"})
// A notice has ids and no name: whoever reads the records of notices is not told of whom or of what library it is
function tell(topic, userIds, message) {
    if (userIds.length) ec.makeNotificationMessage().topic(topic).userIds(userIds).message(message).send()
}

// Who left the household itself shares nothing of their own with all of it any more
function endSharedBy(userGroupId, userIds) {
    if (userGroupId && userIds.length)
        endWhere(currentShares({userGroupId}), ({ownerUserId}) => !!ownerUserId && userIds.includes(ownerUserId))
}
// Nor do its people with them by name: what is of the household, and what is theirs where isOverFor(userId) says that the two have no other place together
function endSharedWith(organizationPartyId, userIds, isOverFor) {
    endWhere(sharesWith(userIds), target =>
        target.organizationPartyId ? target.organizationPartyId === organizationPartyId : isOverFor(target.ownerUserId)
    )
}

// ----- who manages -----
// Each library of the household has a member who manages it: else the first who organizes the household, while there is one, beside a child who may manage it. A
// library that was closed too, as who manages it alone may open it again. Asked as people change and each night (MediaUpkeep.js)
function settle(organizationPartyId) {
    const left = librariesOf(organizationPartyId).filter(row => !managersOf(row.mediaLibraryId, organizationPartyId).length)
    const [userId] = left.length ? household().organizers(organizationPartyId) : []
    if (!userId) return
    for (const {mediaLibraryId} of left) {
        for (const share of currentShares({mediaLibraryId, userId})) endRow(share)
        uncheckedCall("create#" + SHARE, {
            mediaLibraryId,
            userId,
            permissionEnumId: media.PERMISSIONS[MANAGE],
            mayDownload: "Y",
            fromDate: now()
        })
        tell("MediaLibraryManager", [userId], {organizationPartyId, mediaLibraryId})
    }
}

// ----- before somebody leaves -----
// As many files, and as much of them, as are copied while somebody waits for the page
const [MOST_FILES, MOST_BYTES] = [500, 2 * 1024 ** 3]
// The user's own folders in libraries of the household that go with them, as find#LeavingFolders and copy#LeavingFolder have them
function leavingSources(organizationPartyId) {
    const ask = media.reader()
    if (!ask?.reaches(organizationPartyId) || !organizationPartyId) return []
    const {driveId} = profileOf(organizationPartyId)
    const goes = source =>
        source.driveId !== driveId &&
        isConnected(source) &&
        !isOfMedia(one("moqui.resource.ResourceDrive", {driveId: source.driveId}))
    const open = new Map(
        librariesOf(organizationPartyId)
            .filter(row => !row.closedDate)
            .map(row => [row.mediaLibraryId, row])
    )
    return connectedBy(Array.from(open.keys()), [ec.user.userId])
        .filter(goes)
        .map(source => ({
            source,
            library: open.get(source.mediaLibraryId),
            manages: ask.library(open.get(source.mediaLibraryId)).level >= MANAGE
        }))
}
// A folder of the library that stays and takes files, the one for uploads first
function placeFor({mediaLibraryId, uploadSourceId}, goingIds) {
    const stays = rows(SOURCE, {mediaLibraryId, canWrite: "Y"}).filter(
        row => row.statusId !== "MsoDisconnected" && !goingIds.includes(row.mediaSourceId) && isConnected(row)
    )
    return stays.find(row => row.mediaSourceId === uploadSourceId) || stays[0] || null
}
// find#LeavingFolders
function leavingFolders({organizationPartyId}) {
    const found = leavingSources(organizationPartyId)
    const goingIds = found.map(({source}) => source.mediaSourceId)
    return {
        folderList: found.map(({source, library, manages}) => {
            const files = Array.from(
                filesOf(source.mediaSourceId)
                    .selectField("mediaFileId,fileSize")
                    .limit(MOST_FILES + 1)
                    .list()
            )
            const isMany =
                files.length > MOST_FILES || files.reduce((sum, row) => sum + Number(row.fileSize || 0), 0) > MOST_BYTES
            const place = manages ? placeFor(library, goingIds) : null
            const refusalText = place && !isMany ? refusalOf(place, files) : null
            return {
                mediaSourceId: source.mediaSourceId,
                libraryName: library.libraryName,
                folderName: folderNameOf(source),
                fileCount: filesOf(source.mediaSourceId).count(),
                canCopy: files.length > 0 && !!place && !isMany && !refusalText,
                isMany: !!place && isMany,
                refusalText
            }
        })
    }
}
// Why copies of the files do not go into a folder of the library, or null: its drive has a limit
const refusalOf = (source, files) =>
    noRoomText(
        source,
        files.reduce((sum, row) => sum + Number(row.fileSize || 0), 0),
        files.length
    )
const folderNameOf = ({driveId, path}) =>
    text(path).split("/").pop() || one("moqui.resource.ResourceDrive", {driveId})?.driveName || ""
// copy#LeavingFolder: the library's items of the folder have copies of its files, in a folder that stays, and are the same items with their albums and everybody's
// places. The files stay where they are, the user's own. Each item is committed as it is copied, for which no transaction may hold the drive: what fails says why, and
// asked again it goes on with the rest
function copyFolder({organizationPartyId, mediaSourceId}) {
    if (ec.transaction.isTransactionInPlace()) throw new Error("copy#LeavingFolder is called in no transaction")
    const found = leavingSources(organizationPartyId)
    const [folder] = found.filter(({source}) => source.mediaSourceId === mediaSourceId)
    if (!folder) denied("RECORD_UNAVAILABLE", L("That is not available"))
    const place = placeFor(
        folder.library,
        found.map(({source}) => source.mediaSourceId)
    )
    if (!folder.manages || !place) denied("STORAGE_UNAVAILABLE", L("The library has no folder of its own to keep a copy in"))
    const ids = itemsIn(mediaSourceId)
    if (!ids.length) return {copiedCount: 0}
    if (ids.length > 2 * MOST_FILES)
        denied("TOO_MANY", L("There are too many files to copy now. Copy them to another folder of the library first"))
    const {movedCount, failureList} = uncheckedCall("mantle.media.MediaItemServices.move#MediaItems", {
        mediaItemIdList: ids,
        mediaSourceId: place.mediaSourceId,
        keepOriginals: true
    })
    if (failureList.length) {
        const byReason = new Map(Array.from(failureList, failure => [failure.reasonCode, failure.message]))
        const reasons = unique(Array.from(byReason.values())).slice(0, 3).join(". ")
        const words = "Not everything could be copied, so you are still in the household. What was copied is kept: ${reasons}"
        denied("COPY_FAILED", says(words, {reasons}))
    }
    return {copiedCount: movedCount}
}
// The items with a file in a folder, and an album, for its cover, once all of its songs are among them
function itemsIn(mediaSourceId) {
    const editionIds = unique(Array.from(filesOf(mediaSourceId).selectField("mediaEditionId").list(), row => row.mediaEditionId))
    const editions = editionIds.length ? rowsIn("mantle.media.MediaEdition", "mediaEditionId", editionIds) : []
    const ids = unique(editions.map(row => row.mediaItemId))
    const items = ids.length ? rowsIn(ITEM, "mediaItemId", ids) : []
    const albumIds = unique(items.map(row => row.parentItemId))
    const songs = albumIds.length ? rowsIn(ITEM, "parentItemId", albumIds) : []
    const isWhole = albumId => songs.every(song => song.parentItemId !== albumId || ids.includes(song.mediaItemId))
    return ids.concat(albumIds.filter(isWhole))
}

// The albums of the user that the household as a whole is shown, and what a copy of each would have: the items of the household's libraries that it is shown there,
// by who may add to the library, or as the library is all of the household's to see. {row, links, heirUserId}: whose the copy is, an organizer who may add to all of
// these libraries; else the one who can show the household most of it, and links are these alone, as the others would be there for nobody
function leavingAlbumRows(organizationPartyId) {
    const ask = media.reader()
    const {audienceUserGroupId: userGroupId} = profileOf(organizationPartyId)
    if (!organizationPartyId || !ask?.reaches(organizationPartyId) || !userGroupId) return []
    const isShown = target => currentShares({...target, userGroupId}).length > 0
    const shown = rows(COLLECTION, {ownerUserId: ec.user.userId, deletedDate: null}).filter(({mediaCollectionId}) =>
        isShown({mediaCollectionId})
    )
    if (!shown.length) return []
    const open = librariesOf(organizationPartyId).filter(row => !row.closedDate)
    const ofHome = new Map(open.map(row => [row.mediaLibraryId, {row, isAll: isShown({mediaLibraryId: row.mediaLibraryId})}]))
    const heirIds = household()
        .organizers(organizationPartyId)
        .filter(userId => userId !== ec.user.userId)
    return shown.map(row => {
        const links = rows(COLLECTION_ITEM, {mediaCollectionId: row.mediaCollectionId})
        const ids = unique(links.map(link => link.mediaItemId))
        const items = new Map((ids.length ? rowsIn(ITEM, "mediaItemId", ids) : []).map(item => [item.mediaItemId, item]))
        const libraryOf = link => ofHome.get(items.get(link.mediaItemId)?.mediaLibraryId)
        const adds = (userId, link) => ask.contributes(userId, libraryOf(link).row)
        const showing = (userId, some) => some.filter(link => libraryOf(link).isAll || adds(userId || link.addedByUserId, link))
        const kept = showing(
            null,
            links.filter(link => libraryOf(link) && !items.get(link.mediaItemId).removedDate)
        )
        const copies = heirIds.map(heirUserId => ({row, heirUserId, links: showing(heirUserId, kept)}))
        return (
            copies.find(({heirUserId}) => kept.every(link => adds(heirUserId, link))) ||
            copies.reduce((most, copy) => (copy.links.length > most.links.length ? copy : most), {
                row,
                heirUserId: null,
                links: []
            })
        )
    })
}
// find#LeavingAlbums
function leavingAlbums({organizationPartyId}) {
    return {
        albumList: leavingAlbumRows(organizationPartyId).map(({row, links}) => ({
            mediaCollectionId: row.mediaCollectionId,
            collectionName: row.collectionName,
            itemCount: links.length,
            canCopy: links.length > 0
        }))
    }
}
// copy#LeavingAlbum: a new album of an organizer, shown to all of the household. The user's own is not any more, so that asked again there is no second copy
function copyAlbum({organizationPartyId, mediaCollectionId}) {
    // two that ask at once wait for each other, and the second finds that it is not shown any more
    if (one(COLLECTION, {mediaCollectionId})?.ownerUserId === ec.user.userId)
        find(COLLECTION, {mediaCollectionId}).forNoKeyUpdate(true).one()
    const found = leavingAlbumRows(organizationPartyId).find(({row}) => row.mediaCollectionId === mediaCollectionId)
    if (!found?.links.length) denied("RECORD_UNAVAILABLE", L("That is not available"))
    const {row, links, heirUserId: ownerUserId} = found
    const ask = media.reader()
    const {audienceUserGroupId: userGroupId} = profileOf(organizationPartyId)
    return ec.artifactExecution.runAsSystem(() => {
        const {collectionTypeEnumId, collectionName, description, sortEnumId, coverItemId} = row
        const made = uncheckedCall("create#" + COLLECTION, {
            collectionTypeEnumId,
            collectionName,
            description,
            sortEnumId,
            coverItemId: links.some(link => link.mediaItemId === coverItemId) ? coverItemId : null,
            ownerUserId,
            organizationPartyId,
            createdDate: now()
        })
        // the copy shows a guest no more than this one: what is there of somebody who may not share outside stays theirs
        const mayShare = userId => Access.heldIn([userId], "MEDIA_SHARE_OUTSIDE", organizationPartyId).length > 0
        const givenBy = new Map(unique(links.map(ask.giverOf)).map(userId => [userId, mayShare(userId) ? null : userId]))
        for (const link of links) {
            const {itemSeqId, mediaItemId, sequenceNum, addedDate} = link
            uncheckedCall("create#" + COLLECTION_ITEM, {
                mediaCollectionId: made.mediaCollectionId,
                itemSeqId,
                mediaItemId,
                sequenceNum,
                addedByUserId: ownerUserId,
                givenByUserId: givenBy.get(ask.giverOf(link)),
                addedDate
            })
        }
        uncheckedCall("create#" + SHARE, {
            mediaCollectionId: made.mediaCollectionId,
            userGroupId,
            permissionEnumId: media.PERMISSIONS[media.VIEW],
            mayDownload: "N",
            showLocation: "N",
            fromDate: now()
        })
        currentShares({mediaCollectionId, userGroupId}).forEach(endRow)
        return {mediaCollectionId: made.mediaCollectionId}
    })
}

// ----- what is shared with somebody from outside -----
const typeOf = ({kind, row}) =>
    kind === "library" ? L("Media library") : enumText(kind === "collection" ? row.collectionTypeEnumId : row.itemTypeEnumId)
const said = target => ({
    typeText: typeOf(target),
    name: KINDS[target.kind].name(target.row) || L("(no title)"),
    whereText: target.kind === "item" ? target.library.libraryName : null
})
// Whether the user made the share, or the library or the album is their own
const isMine = ({ownerUserId}, share) => [ownerUserId, share.createdByUserId].includes(ec.user.userId)
// For Shared outside (party/HouseholdOutside.js): the user's own libraries and albums, and items of these, that somebody has who isOutside of the household in
// use. What is of a household is never there for anybody from outside
function outside(isOutside) {
    const owned = ["library", "collection"].flatMap(kind =>
        rows(KINDS[kind].entity, {ownerUserId: ec.user.userId, organizationPartyId: null}).flatMap(row =>
            currentShares({[KINDS[kind].field]: row[KINDS[kind].field]})
        )
    )
    return listed(owned, isOutside, target => !target.organizationPartyId)
}
// For what the user shares by name (party/HouseholdOutside.js), whatever household is in use: the same, with their own albums of any household, and with what others
// who may add to a library of theirs shared of it
function named(isNamed) {
    const {userId: ownerUserId} = ec.user
    const mine = rows(LIBRARY, {ownerUserId, organizationPartyId: null}).map(row => row.mediaLibraryId)
    const albums = rows(COLLECTION, {ownerUserId}).map(row => row.mediaCollectionId)
    const items = rowsIn("mantle.media.MediaItemShare", "mediaLibraryId", mine).map(row => row.mediaShareId)
    const owned = [
        ...mine.flatMap(mediaLibraryId => currentShares({mediaLibraryId})),
        ...albums.flatMap(mediaCollectionId => currentShares({mediaCollectionId})),
        ...unique(items).flatMap(mediaShareId => currentShares({mediaShareId}))
    ]
    const isTheirs = target => !target.organizationPartyId || (target.kind === "collection" && target.ownerUserId === ownerUserId)
    return listed(owned, isNamed, isTheirs)
}
// These shares and those that the user made, of what isOf and is there, with whom it isWith
function listed(owned, isWith, isOf) {
    const byId = new Map(owned.concat(currentShares({createdByUserId: ec.user.userId})).map(share => [share.mediaShareId, share]))
    return Array.from(byId.values()).flatMap(share => {
        const target = targetOf(share)
        const isOpen = target && isOf(target) && !target.library?.closedDate && !target.row.removedDate && !target.row.deletedDate
        if (!isOpen || !isWith({userId: share.userId, userGroupId: share.userGroupId})) return []
        return [{share, untilDay: lastDayOf(share.thruDate, target), ...said(target)}]
    })
}
// For a guest's page (party/HouseholdGuests.js): what they were given that the user may know: what is the user's own or their gift, and of the household's
// libraries what the user manages, and for who organizes that there is something in them. Of what another person gave of their own there is no word
function given(organizationPartyId, userIds, organizes) {
    const ask = media.reader()
    return userIds.flatMap(userId => {
        // with no word of a child for whom Media is off at home
        const guest = media.reader({userId, everywhere: true, asShared: true})
        return currentShares({userId}).flatMap(share => {
            const target = targetOf(share)
            if (!target || (target.organizationPartyId && target.organizationPartyId !== organizationPartyId)) return []
            const mine = isMine(target, share)
            const manages = !!target.library && ask.library(target.library).level >= MANAGE
            if (!mine && !(target.isOfHome && (organizes || manages))) return []
            if (!opens(guest, target, share)) return []
            // who organizes and does not see it is told that there is something, and not what
            const sees =
                mine ||
                manages ||
                (target.kind === "item" ? ask.items([target.row]).get(target.row.mediaItemId) : ask.library(target.row)).level > 0
            const words = sees
                ? said(target)
                : {typeText: L("Media"), name: L("Something in a library of the household"), whereText: null}
            return [{share, ...words, canEnd: mine || manages}]
        })
    })
}
function opens(guest, {kind, row, library}, share) {
    if (kind === "library") return guest.library(row).level > 0
    if (kind === "collection") return guest.collection(row).level > 0
    return (
        !row.removedDate &&
        !library.closedDate &&
        guest.contributes(share.createdByUserId, library) &&
        guest.passes(share, library)
    )
}

;({
    concerns,
    leave,
    takeAlbums,
    endSharedBy,
    endSharedWith,
    settle,
    tell,
    leavingFolders,
    copyFolder,
    leavingAlbums,
    copyAlbum,
    outside,
    named,
    given
})
