// Sharing a library, a collection or one item of Media, and who sees it (mr-home plan/design-media.md §8; MediaAccessServices.xml). A library is shared by who
// manages it, a collection by its owner and who manages it, and an item, to be seen alone, by who contributes to its library. With whom is as anywhere in a
// household (party/HouseholdShares.js): its people, a guest too, or all of it. To share with a guest, or as a guest, takes MEDIA_SHARE_OUTSIDE in the
// household. A share that changes ends and another starts, so that the rows say what was. Nobody makes one for themselves. CC0 plus patent grant.
const {yes, unique, text, rowsIn, toMillis, nowMillis, enumText} = ec.resource.script(
    "component://framework/service/org/moqui/ScriptLib.js"
)
const {find, one, rows, denied, uncheckedCall, partyName} = ec.resource.script(
    "component://mr-mantle/service/mantle/ledger/EntityLib.js"
)
const Access = ec.resource.script("component://mr-mantle/service/mantle/Access.js")
const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const householdShares = ec.resource.script("component://mr-mantle/service/mantle/party/HouseholdShares.js")
const media = ec.resource.script("component://mr-mantle/service/mantle/media/MediaAccess.js")
const {VIEW, CONTRIBUTE, MANAGE, PERMISSIONS, levelOf} = media
const SHARE = "mantle.media.MediaShare"
const ACCOUNT = "moqui.security.UserAccount"
const L = words => ec.l10n.localize(words)
const says = (words, values) => ec.resource.expand(words, "", values)
const now = () => ec.user.nowTimestamp
const missing = () => denied("RECORD_UNAVAILABLE", L("That is not available"))

// What may be shared: its entity and key, the level that shares it, the grant of a row, and whose it is
const KINDS = {
    library: {
        entity: "mantle.media.MediaLibrary",
        field: "mediaLibraryId",
        least: MANAGE,
        grant: (ask, row) => ask.library(row),
        name: row => row.libraryName,
        organizationOf: row => row.organizationPartyId
    },
    collection: {
        entity: "mantle.media.MediaCollection",
        field: "mediaCollectionId",
        least: MANAGE,
        grant: (ask, row) => ask.collection(row),
        name: row => row.collectionName,
        organizationOf: row => row.organizationPartyId
    },
    item: {
        entity: "mantle.media.MediaItem",
        field: "mediaItemId",
        least: CONTRIBUTE,
        grant: (ask, row) => ask.items([row]).get(row.mediaItemId),
        name: row => row.title,
        organizationOf: row => one("mantle.media.MediaLibrary", {mediaLibraryId: row.mediaLibraryId})?.organizationPartyId
    }
}
const kindOf = values => Object.keys(KINDS).find(kind => values[KINDS[kind].field]) || null
// The one thing that parameters or a share name, for who may share it; anybody else is told what they are told of one that is not there
function shareable(values, ask) {
    const kind = kindOf(values)
    const {entity, field, least, grant} = KINDS[kind] || {}
    const row = kind && ask ? find(entity, {[field]: values[field]}).one() : null
    if (!row || (grant(ask, row)?.level || 0) < least) missing()
    return {kind, row, id: row[field], field}
}

// ----- sharing -----
const kindIn = (organizationPartyId, userId) =>
    households.membershipOf(organizationPartyId, one(ACCOUNT, {userId})?.partyId)?.memberKindEnumId || null
const LIVES_THERE = ["HmkMember", "HmkChild"]
// share#Media
function share(parameters) {
    const ask = media.reader()
    const {kind, row, id, field} = shareable(parameters, ask)
    const permissionEnumId = text(parameters.permissionEnumId) || PERMISSIONS[VIEW]
    const level = levelOf(permissionEnumId)
    if (!level) denied("PERMISSION_UNKNOWN", L("Say what they may do with it"))
    if (kind === "item" && level > VIEW) denied("ITEM_IS_SEEN", L("One item is shared to be seen; share its library for more"))
    const thruDate = toMillis(parameters.thruDate)
    if (thruDate != null && thruDate <= nowMillis()) denied("DATE_PAST", L("Choose a later end"))

    const mode = households.mode()
    const home = KINDS[kind].organizationOf(row) || mode?.householdPartyId || null
    if (!home) denied("NO_HOUSEHOLD", L("Share it in a household"))
    const whom = personOrGroup(parameters, home)
    if (whom.userId === ec.user.userId) denied("OWN_SHARE", L("Choose somebody else"))
    if (!householdShares.mayShareWith(whom, home)) return {mediaShareId: null}
    const isGuest = !!whom.userId && !LIVES_THERE.includes(kindIn(home, whom.userId))
    if (isGuest && level > VIEW) denied("GUEST_SEES", L("A guest sees what is shared with them, and changes nothing"))
    if ((isGuest || !LIVES_THERE.includes(kindIn(home, ec.user.userId))) && !Access.hasIn("MEDIA_SHARE_OUTSIDE", home))
        denied("PERMISSION_DENIED", L("An organizer of the household says who may share with a guest"))

    // two that share it at once wait for each other, so that one share is left
    find(KINDS[kind].entity, {[field]: id})
        .forNoKeyUpdate(true)
        .one()
    const isFlag = value => value != null && value !== ""
    const values = {
        permissionEnumId,
        mayDownload: yes(parameters.mayDownload) ? "Y" : "N",
        // that of a library may be left to the library to say
        showLocation: isFlag(parameters.showLocation)
            ? yes(parameters.showLocation)
                ? "Y"
                : "N"
            : kind === "library"
              ? null
              : "N"
    }
    const held = currentShares({[field]: id, userId: whom.userId, userGroupId: whom.userGroupId})
    const same = held.find(
        row =>
            Object.entries(values).every(([name, value]) => (row[name] || null) === value) &&
            toMillis(row.thruDate) === thruDate &&
            (kind !== "item" || row.createdByUserId === ec.user.userId)
    )
    for (const old of held) if (old !== same) endRow(old)
    if (same) return {mediaShareId: same.mediaShareId}
    // its createdByUserId, by whom it goes on counting, is the engine's to write
    const made = uncheckedCall("create#" + SHARE, {
        [field]: id,
        ...whom,
        ...values,
        fromDate: now(),
        thruDate
    })
    media.forget()
    return {mediaShareId: made.mediaShareId}
}
// The account or the group that parameters name; the household as a whole is its audience group
function personOrGroup({userId, partyId, userGroupId, withHousehold}, home) {
    const group = yes(withHousehold)
        ? one("mantle.party.HouseholdProfile", {organizationPartyId: home})?.audienceUserGroupId
        : text(userGroupId)
    if (group) return {userId: null, userGroupId: group}
    const account = text(userId) || (text(partyId) && rows(ACCOUNT, {partyId: text(partyId)})[0]?.userId)
    if (!account) denied("PERSON_UNAVAILABLE", L("Choose somebody who can sign in"))
    return {userId: account, userGroupId: null}
}
const currentShares = conditions =>
    Array.from(find(SHARE, conditions).conditionDate("fromDate", "thruDate", now()).orderByKey().list())
function endRow({mediaShareId}) {
    uncheckedCall("update#" + SHARE, {mediaShareId, thruDate: now()})
    media.forget()
}
// end#MediaShare: by who may share the thing, who made the share, and the person it names
function end({mediaShareId}) {
    const row = currentShares({mediaShareId})[0]
    if (!row || !ec.user.userId) missing()
    if (![row.userId, row.createdByUserId].includes(ec.user.userId)) shareable(row, media.reader())
    endRow(row)
}

// ----- lists of shares -----
// The names of accounts as others are told them, by id
function namesOf(userIds) {
    const accounts = rowsIn(ACCOUNT, "userId", unique(userIds))
    return new Map(
        accounts.map(({userId, partyId, userFullName, username}) => [
            userId,
            (partyId && partyName(partyId, {stored: true})) || userFullName || username || userId
        ])
    )
}
const groupName = userGroupId =>
    householdShares.groupName(userGroupId) || one("moqui.security.UserGroup", {userGroupId})?.description || userGroupId
// Shares with what a page says of each
function described(shareRows, {withTarget = false} = {}) {
    const names = namesOf(shareRows.flatMap(row => [row.userId, row.createdByUserId]))
    return shareRows.map(row => {
        const kind = kindOf(row)
        const {entity, field, name} = KINDS[kind]
        const target = withTarget ? one(entity, {[field]: row[field]}) : null
        const isHousehold = !!row.userGroupId && !!householdShares.householdOf(row.userGroupId)
        return {
            mediaShareId: row.mediaShareId,
            targetKind: kind,
            [field]: row[field],
            ...(target ? {targetName: name(target) || null} : {}),
            withKind: row.userId ? "person" : isHousehold ? "household" : "group",
            withName: row.userId ? names.get(row.userId) || row.userId : groupName(row.userGroupId),
            userId: row.userId || null,
            userGroupId: row.userGroupId || null,
            permissionEnumId: row.permissionEnumId,
            permissionText: enumText(row.permissionEnumId),
            mayDownload: row.mayDownload === "Y",
            showLocation: row.showLocation ? row.showLocation === "Y" : null,
            fromDate: toMillis(row.fromDate),
            thruDate: toMillis(row.thruDate),
            createdByUserId: row.createdByUserId || null,
            byName: names.get(row.createdByUserId) || null
        }
    })
}
// get#MediaShares: those of one thing, for who may share it; with none named those that the user was given, and those they made
function list(parameters) {
    const ask = media.reader()
    if (!ask) return {shareList: [], incomingList: [], outgoingList: []}
    if (kindOf(parameters)) {
        const {id, field} = shareable(parameters, ask)
        return {shareList: described(currentShares({[field]: id})), incomingList: [], outgoingList: []}
    }
    const {ofLibrary, ofCollection, ofItem} = ask.shares()
    const items = ask.itemsById(Array.from(ofItem.keys()))
    const given = [
        ...Array.from(ofLibrary, ([id, found]) => (ask.libraries().has(id) ? found : [])),
        ...Array.from(ofCollection, ([id, found]) => (ask.collections().has(id) ? found : [])),
        ...Array.from(ofItem, ([id, found]) => (items.get(id)?.level ? found : []))
    ].flat()
    const newest = (a, b) => toMillis(b.fromDate) - toMillis(a.fromDate) || (a.mediaShareId < b.mediaShareId ? 1 : -1)
    const isHere = row => {
        const {entity, field, organizationOf} = KINDS[kindOf(row)]
        const target = one(entity, {[field]: row[field]})
        return !!target && ask.reaches(organizationOf(target))
    }
    return {
        shareList: [],
        incomingList: described(given.filter(row => row.createdByUserId !== ec.user.userId).sort(newest), {withTarget: true}),
        outgoingList: described(currentShares({createdByUserId: ec.user.userId}).filter(isHere).sort(newest), {withTarget: true})
    }
}

// ----- who sees it -----
// get#MediaAudience: everybody who sees a thing, for who may share it: its shares and those of its library and of the collections it is in, the people of
// the drives its files are in, who open them there whatever the library says, and the shares made of them in Files
function audience(parameters) {
    const ask = media.reader()
    const {kind, row, id, field} = shareable(parameters, ask)
    const libraryRow =
        kind === "library" ? row : kind === "item" ? one(KINDS.library.entity, {mediaLibraryId: row.mediaLibraryId}) : null
    const own = currentShares({[field]: id}).map(row => ({row, via: kind}))
    if (kind === "item") {
        own.push(...currentShares({mediaLibraryId: row.mediaLibraryId}).map(row => ({row, via: "library"})))
        own.push(...collectionShares(row, libraryRow, ask))
    }
    const shareList = described(own.map(({row}) => row)).map((share, index) => ({...share, via: own[index].via}))
    const places = libraryRow ? placesOf(kind, row) : []
    const ownerUserId = (libraryRow || row).ownerUserId || null
    const driveList = drivesOf(places, ownerUserId)
    const fileShareList = fileSharesOf(places)
    const home = shareList.find(share => share.withKind === "household")
    const isChosen = shareList.length > 0 || driveList.length > 0 || fileShareList.length > 0
    return {
        audienceEnumId: home ? "HhaHousehold" : isChosen ? "HhaChosen" : "HhaPrivate",
        audienceText: home
            ? says("Everyone in ${householdName}", {householdName: home.withName})
            : isChosen
              ? L("People who were chosen")
              : ownerUserId === ec.user.userId
                ? L("Only you")
                : L("Nobody yet"),
        ownerUserId,
        ownerName: ownerUserId ? namesOf([ownerUserId]).get(ownerUserId) || null : null,
        shareList,
        driveList,
        fileShareList
    }
}
// The shares of the collections that an item is in, by who put it there while they may, and the owner of one that is somebody else's than the item
function collectionShares(item, libraryRow, ask) {
    const links = rows("mantle.media.MediaCollectionItem", {mediaItemId: item.mediaItemId}).filter(link =>
        ask.contributes(link.addedByUserId, libraryRow)
    )
    const ids = unique(links.map(link => link.mediaCollectionId))
    if (!ids.length) return []
    const owners = rowsIn(KINDS.collection.entity, "mediaCollectionId", ids)
        .filter(({ownerUserId}) => ownerUserId !== libraryRow.ownerUserId && ownerUserId !== ec.user.userId)
        .map(({mediaCollectionId, ownerUserId}) => ({
            mediaCollectionId,
            userId: ownerUserId,
            permissionEnumId: PERMISSIONS[VIEW]
        }))
    const given = ids.flatMap(mediaCollectionId => currentShares({mediaCollectionId}))
    return owners.concat(given).map(row => ({row, via: "collection"}))
}
// Where the files are: of a library the folders of its sources, of an item its files; {driveId, path, isFolder}
function placesOf(kind, row) {
    const place =
        isFolder =>
        ({driveId, path}) => ({driveId, path: path || "", isFolder})
    if (kind === "library")
        return rows("mantle.media.MediaSource", {mediaLibraryId: row.mediaLibraryId})
            .filter(source => source.statusId !== "MsoDisconnected")
            .map(place(true))
    const editions = rows("mantle.media.MediaEdition", {mediaItemId: row.mediaItemId})
    return rowsIn(
        "mantle.media.MediaFile",
        "mediaEditionId",
        editions.map(edition => edition.mediaEditionId)
    )
        .filter(file => file.statusId === "MfilPresent")
        .map(place(false))
}
// The drives with people beside the library's owner: {driveId, driveName, text, nameList}
function drivesOf(places, libraryOwnerId) {
    return unique(places.map(place => place.driveId)).flatMap(driveId => {
        const drive = one("moqui.resource.ResourceDrive", {driveId})
        if (!drive) return []
        const members = Array.from(
            find("moqui.resource.ResourceDriveMember", {driveId}).conditionDate("fromDate", "thruDate", now()).orderByKey().list()
        )
        const userIds = unique([drive.ownerUserId, ...members.map(member => member.userId)]).filter(id => id !== libraryOwnerId)
        const groups = unique(members.map(member => member.userGroupId))
        if (!userIds.length && !groups.length) return []
        const names = namesOf(userIds)
        return [
            {
                driveId,
                driveName: drive.driveName,
                text: says("Also open to people of the drive ${driveName}", {driveName: drive.driveName}),
                nameList: [...groups.map(groupName), ...userIds.map(id => names.get(id) || id)]
            }
        ]
    })
}
// The shares and links made in Files that open one of the files, {resourceShareId, path, isLink, withName}
function fileSharesOf(places) {
    const {covers, sharesOf} = ec.resource.script("component://framework/service/org/moqui/resource/Shares.js")
    return unique(places.map(place => place.driveId)).flatMap(driveId => {
        const drive = one("moqui.resource.ResourceDrive", {driveId})
        const shares = drive ? rows("moqui.resource.ResourceShare", {driveId, revokedDate: null}) : []
        if (!shares.length) return []
        const here = places.filter(place => place.driveId === driveId)
        const opens = share =>
            here.some(
                ({path, isFolder}) => covers(share, path) || (isFolder && (!path || String(share.path).startsWith(path + "/")))
            )
        const {state} = sharesOf(drive)
        const open = shares.filter(share => share.permissionEnumId !== "RspUpload" && opens(share) && state(share) === "works")
        const names = namesOf(open.map(share => share.userId))
        return open.map(share => ({
            resourceShareId: share.resourceShareId,
            path: share.path,
            isLink: share.isLink === "Y",
            withName:
                share.isLink === "Y"
                    ? L("Anyone who has the link")
                    : names.get(share.userId) ||
                      (share.userGroupId && groupName(share.userGroupId)) ||
                      (share.partyId && partyName(share.partyId, {stored: true})) ||
                      share.emailAddress ||
                      null
        }))
    })
}

;({share, end, list, audience})
