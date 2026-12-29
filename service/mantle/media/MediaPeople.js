// What becomes of Media as people leave a household, change there or come as guests (mr-home plan/design-media.md §5, §8; MediaPeopleServices.xml). Who leaves
// has nothing of the household's libraries any more, and the household nothing of theirs: the shares of their own libraries and albums with all of it end, and a
// folder that they connected from a drive of their own is out of its library. No file is touched. A folder that was offered to the household, one on the
// household's drive and one that Media made stay, and so does whatever is in them. A library that nobody there manages any more is an organizer's to manage, as
// the household's drive is an organizer's to own. What two people shared by name stays between them as Files has it (party/HouseholdThings.js, which calls this
// as the system in the transaction of the change). What a person did with an item is theirs, and nobody is told of it. CC0 plus patent grant.
const {find, one, rows, rowsIn, unique, text, nowMillis, uncheckedCall, enumText} = ec.resource.script(
    "component://framework/service/org/moqui/ScriptLib.js"
)
const {denied, partyName} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {closed} = ec.resource.script("component://framework/service/org/moqui/impl/AccountMail.js")
const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const media = ec.resource.script("component://mr-mantle/service/mantle/media/MediaAccess.js")
const {KINDS, kindOf, currentShares, endRow} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaShares.js")
const {isConnected, isOfMedia, livesIn, MANAGE} = media
const libraries = () => ec.resource.script("component://mr-mantle/service/mantle/media/MediaLibraries.js")
const household = () => ec.resource.script("component://mr-mantle/service/mantle/party/Household.js")
const [LIBRARY, SOURCE, ITEM, FILE] = ["Library", "Source", "Item", "File"].map(name => "mantle.media.Media" + name)
const SHARE = "mantle.media.MediaShare"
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
// one by one, and the folders that they connected. told: the words for whoever manages a library, in the language of who asked (inWords)
function leave(organizationPartyId, userIds, told) {
    const isOfHere = target => target.isOfHome && target.organizationPartyId === organizationPartyId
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
    for (const source of taken) takeOut(source, organizationPartyId, told)
}
// The folders in use of these libraries that somebody connected by their own right to them
const connectedBy = (mediaLibraryIds, userIds) =>
    mediaLibraryIds.length && userIds.length
        ? rowsIn(SOURCE, "mediaLibraryId", mediaLibraryIds).filter(
              row => row.statusId !== "MsoDisconnected" && !row.mediaSourceOfferId && userIds.includes(row.connectedByUserId)
          )
        : []
const inWords = () =>
    L(
        "This folder went with ${memberName}. Its items are kept until ${untilDay}: with copies of the files in the library by then, each has its albums and places again"
    )
// A folder that went with somebody. Its rows are kept as those of any that is disconnected, so copies of its files take their items back, and so does connecting it
// again. Who manages the library is told how long there is
function takeOut(source, organizationPartyId, told) {
    const {mediaSourceId, mediaLibraryId, connectedByUserId} = source
    const fileCount = filesOf(mediaSourceId).count()
    // an account that is another person's now names nobody
    const partyId = partyOf(connectedByUserId)
    const wasHere = !!partyId && rows("mantle.party.HouseholdMember", {organizationPartyId, partyId}).length > 0
    const memberName = wasHere ? partyName(partyId, {stored: true}) : L("Somebody")
    const untilDay = ec.l10n.format(new Date(nowMillis() + KEPT_DAYS * 86400000), "yyyy-MM-dd")
    libraries().takeAway(source)
    const statusMessage = says(told, {memberName, untilDay}).slice(0, 250)
    uncheckedCall("update#" + SOURCE, {mediaSourceId, statusMessage})
    ec.resource.script("component://mr-mantle/service/mantle/media/MediaCatalog.js").rehome(mediaLibraryId)
    if (!fileCount) return
    const {libraryName} = one(LIBRARY, {mediaLibraryId})
    tell("MediaSourceProblem", managersOf(mediaLibraryId, organizationPartyId), {
        organizationPartyId,
        mediaLibraryId,
        libraryName,
        memberName,
        fileCount,
        untilDay
    })
}
const filesOf = mediaSourceId => find(FILE, {mediaSourceId, statusId: "MfilPresent", fileRoleEnumId: "MfrContent"})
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
// The accounts of people of the household who manage a library, by a share of their own or of all of it
function managersOf(mediaLibraryId, organizationPartyId) {
    const {audienceUserGroupId} = profileOf(organizationPartyId)
    const shares = currentShares({mediaLibraryId, permissionEnumId: media.PERMISSIONS[MANAGE]})
    const accountsOf = share =>
        share.userId
            ? rows(ACCOUNT, {userId: share.userId})
            : share.userGroupId === audienceUserGroupId
              ? households.peopleOf(organizationPartyId).flatMap(partyId => rows(ACCOUNT, {partyId}))
              : []
    return unique(
        shares
            .flatMap(accountsOf)
            .filter(account => !closed(account) && livesIn(organizationPartyId, account.partyId))
            .map(account => account.userId)
    )
}
// Each library of the household has somebody there who manages it: else the first who organizes the household, while there is one. A library that was closed
// too, as who manages it alone may open it again
function settle(organizationPartyId) {
    const left = librariesOf(organizationPartyId).filter(row => !managersOf(row.mediaLibraryId, organizationPartyId).length)
    const [userId] = left.length ? household().organizers(organizationPartyId) : []
    if (!userId) return
    for (const {mediaLibraryId, libraryName} of left) {
        for (const share of currentShares({mediaLibraryId, userId})) endRow(share)
        uncheckedCall("create#" + SHARE, {
            mediaLibraryId,
            userId,
            permissionEnumId: media.PERMISSIONS[MANAGE],
            mayDownload: "Y",
            fromDate: now()
        })
        const householdName = partyName(organizationPartyId, {stored: true})
        tell("MediaLibraryManager", [userId], {organizationPartyId, mediaLibraryId, libraryName, householdName})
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
            const hasPlace = manages && !!placeFor(library, goingIds)
            return {
                mediaSourceId: source.mediaSourceId,
                libraryName: library.libraryName,
                folderName: folderNameOf(source),
                fileCount: filesOf(source.mediaSourceId).count(),
                canCopy: files.length > 0 && hasPlace && !isMany,
                isMany: hasPlace && isMany
            }
        })
    }
}
const folderNameOf = ({driveId, path}) =>
    text(path).split("/").pop() || one("moqui.resource.ResourceDrive", {driveId})?.driveName || ""
// copy#LeavingFolder: the library's items of the folder have copies of its files, in a folder that stays, and are the same items with their albums and everybody's
// places. The files stay where they are, the user's own
function copyFolder({organizationPartyId, mediaSourceId}) {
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
    if (failureList.length) denied("COPY_FAILED", L("A file could not be copied, so you are still in the household"))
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
    const made = currentShares({createdByUserId: ec.user.userId})
    const byId = new Map(owned.concat(made).map(share => [share.mediaShareId, share]))
    return Array.from(byId.values()).flatMap(share => {
        const target = targetOf(share)
        const isOpen = target && !target.organizationPartyId && !target.library?.closedDate && !target.row.removedDate
        if (!isOpen || !isOutside({userId: share.userId, userGroupId: share.userGroupId})) return []
        return [{share, ...said(target)}]
    })
}
// For a guest's page (party/HouseholdGuests.js): what they were given that the user may know: what is the user's own or their gift, and of the household's
// libraries what the user manages, and all of it for who organizes. Of what another person gave of their own there is no word
function given(organizationPartyId, userIds, organizes) {
    const ask = media.reader()
    return userIds.flatMap(userId => {
        const guest = media.reader({userId, everywhere: true})
        return currentShares({userId}).flatMap(share => {
            const target = targetOf(share)
            if (!target || (target.organizationPartyId && target.organizationPartyId !== organizationPartyId)) return []
            const mine = isMine(target, share)
            const manages = !!target.library && ask.library(target.library).level >= MANAGE
            if (!mine && !(target.isOfHome && (organizes || manages))) return []
            return opens(guest, target, share) ? [{share, ...said(target), canEnd: mine || manages}] : []
        })
    })
}
function opens(guest, {kind, row, library}, share) {
    if (kind === "library") return guest.library(row).level > 0
    if (kind === "collection") return guest.collection(row).level > 0
    return !row.removedDate && !library.closedDate && guest.contributes(share.createdByUserId, library)
}

;({concerns, inWords, leave, endSharedBy, endSharedWith, settle, leavingFolders, copyFolder, outside, given})
