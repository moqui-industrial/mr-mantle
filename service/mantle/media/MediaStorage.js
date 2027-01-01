// The storage of this server as who runs it has it for Media (mr-home plan/design-media.md §4, §8; MediaLibraryServices.xml): the folders of the server
// that the conf names, never with their paths; the drives that may be offered; and the offers, each with how much is there for the household. What it is used for
// is the household's: no name of a library, of an item or of a folder below an offered one. CC0 plus patent grant.
const {find, one, rows, rowsIn, text, unique, toMillis, nowMillis} = ec.resource.script(
    "component://framework/service/org/moqui/ScriptLib.js"
)
const {denied, partyName} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const Access = ec.resource.script("component://mr-mantle/service/mantle/Access.js")
const {person, memberLevel} = ec.resource.script("component://framework/service/org/moqui/resource/Shares.js")
const {pathWithin, hidden, inTrash, reachable} = ec.resource.script(
    "component://framework/service/org/moqui/resource/DrivePaths.js"
)
const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const media = ec.resource.script("component://mr-mantle/service/mantle/media/MediaAccess.js")
const {lastDayOf} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaLastDay.js")
const {isServerDrive} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaDrives.js")
const {mustOperate, currentOffers, countingOffers, locationOf} = ec.resource.script(
    "component://mr-mantle/service/mantle/media/MediaLibraries.js"
)
const {sizesOf, totalOf} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaViews.js")
const {SOURCE, DRIVE, join, covers} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaCatalog.js")
const L = words => ec.l10n.localize(words)
const roots = () => Array.from(ec.resource.getDiskRoots())

// get#MediaStorage
function storage() {
    mustOperate()
    const offers = currentOffers({})
    const connected = rowsIn(
        SOURCE,
        "mediaSourceOfferId",
        offers.map(row => row.mediaSourceOfferId)
    ).filter(row => row.statusId !== "MsoDisconnected")
    const sizes = sizesOf(connected)
    const managed = drives()
    const offerList = offers.map(row => {
        const own = connected.filter(source => source.mediaSourceOfferId === row.mediaSourceOfferId)
        const drive = one(DRIVE, {driveId: row.driveId})
        const status = drive ? ec.resource.getStorageStatus(locationOf(row)) : {available: false}
        const isServers = isServerDrive(drive)
        return {
            mediaSourceOfferId: row.mediaSourceOfferId,
            label: row.label,
            organizationPartyId: row.organizationPartyId,
            householdName: partyName(row.organizationPartyId, {stored: true}),
            isOfServer: isServers,
            // it counts for nobody then
            isSomebodys: !media.offerCounts(row, drive),
            placeName: isServers
                ? String(drive.rootLocation).slice("disk://".length)
                : join(drive?.driveName || "", row.path || ""),
            canWrite: row.canWrite === "Y",
            readOnly: !!status.readOnly,
            available: !!status.available,
            fromDate: row.fromDate,
            thruDate: row.thruDate,
            untilDay: lastDayOf(row.thruDate, row),
            isConnected: own.length > 0,
            awayCount: own.filter(source => source.statusId === "MsoUnavailable" || !media.isConnected(source)).length,
            ...totalOf(own, sizes),
            mayEnd: isServers || managed.some(({driveId}) => driveId === row.driveId)
        }
    })
    return {
        rootList: roots().map(({name, readOnly, available, totalBytes, availableBytes}) => ({
            diskRoot: name,
            readOnly,
            available,
            totalBytes,
            availableBytes
        })),
        driveList: managed.map(({driveId, driveName}) => ({driveId, driveName})),
        offerList,
        householdList: households
            .ids()
            .map(organizationPartyId => ({organizationPartyId, householdName: partyName(organizationPartyId, {stored: true})}))
            .sort((left, right) => String(left.householdName).localeCompare(String(right.householdName)))
    }
}
// The shared drives that the user manages, but for the one that a household has for its files, and those of Media
function drives() {
    const who = person(ec.user.userId)
    const now = ec.user.nowTimestamp
    const members = conditions =>
        Array.from(find("moqui.resource.ResourceDriveMember", conditions).conditionDate("fromDate", "thruDate", now).list())
    const groups = Array.from(who.groups || [])
    const ids = members({userId: who.userId}).concat(
        rowsIn("moqui.resource.ResourceDriveMember", "userGroupId", groups).filter(
            row => !row.thruDate || toMillis(row.thruDate) > nowMillis()
        )
    )
    const found = rows(DRIVE, {ownerUserId: who.userId}).concat(rowsIn(DRIVE, "driveId", unique(ids.map(row => row.driveId))))
    const ofHousehold = row => find("mantle.party.HouseholdProfile", {driveId: row.driveId}).list().length > 0
    return Array.from(new Map(found.map(row => [row.driveId, row])).values())
        .filter(
            row => row.driveKindEnumId === "RdkShared" && !row.archivedDate && memberLevel(row, who) >= 3 && !ofHousehold(row)
        )
        .sort((left, right) => String(left.driveName).localeCompare(String(right.driveName)))
}

// ----- folders to choose from -----
const MOST = 200
const gone = () => denied("FOLDER_UNAVAILABLE", L("That folder is not there"))
// The folders in the one at the path below a location, {name, path}
function foldersIn(top, asked) {
    const path = pathWithin(asked)
    if (!top || path == null || hidden(path) || inTrash(path)) gone()
    const location = join(top.replace(/\/+$/, ""), path)
    if (!ec.resource.getStorageStatus(location).available) denied("STORAGE_UNAVAILABLE", L("This storage is not available here"))
    const change = path ? ec.resource.getLastChange(location) : null
    if (path && (!change || change.isFile)) gone()
    const found = Array.from(ec.resource.getChildChanges(location))
        .filter(child => !child.isFile && !String(child.name).startsWith(".") && reachable(child))
        .sort((left, right) => String(left.name).localeCompare(String(right.name)))
    return {folderList: found.slice(0, MOST).map(({name}) => ({name, path: join(path, name)})), hasMore: found.length > MOST}
}
const isIn = (top, location) =>
    covers(top, location) ||
    ([top, location].every(place => place.startsWith("disk://")) && ec.resource.isDiskWithin(location, top))
// get#StorageFolders: below a root of the server, or in a drive that the user manages, to choose what is offered. One that is offered is named and not looked
// into: what is in it is the household's. Nor is one that somebody else has a drive at; one around such a drive is, and is not offered as a whole (isSomebodys)
function folders({diskRoot, driveId, path}) {
    mustOperate()
    const top = text(diskRoot)
        ? roots().find(({name}) => name === text(diskRoot))?.location
        : drives().find(row => row.driveId === text(driveId))?.rootLocation
    if (!top) gone()
    const locationAt = below => join(top.replace(/\/+$/, ""), below || "")
    const offered = currentOffers({}).map(locationOf)
    const own = text(diskRoot) ? null : text(driveId)
    const whose = below => media.somebodysDrive(locationAt(below), ec.user.userId, own)
    const here = whose(pathWithin(path))
    if (here === "in" || offered.some(other => isIn(other, locationAt(pathWithin(path)))))
        return {folderList: [], hasMore: false, isSomebodys: !!here}
    const {folderList, hasMore} = foldersIn(top, path)
    const told = row => ({
        ...row,
        isOffered: offered.some(other => isIn(other, locationAt(row.path))),
        isSomebodys: here === "around" && whose(row.path) === "in"
    })
    return {folderList: folderList.map(told), hasMore, isSomebodys: !!here}
}
// get#OfferedFolders: in what was offered to a household, for who may connect it there
function offeredFolders({mediaSourceOfferId, path}) {
    const [offer] = text(mediaSourceOfferId) ? countingOffers({mediaSourceOfferId: text(mediaSourceOfferId)}) : []
    if (!offer || !Access.hasIn("MEDIA_SOURCE_USE", offer.organizationPartyId))
        denied("OFFER_UNAVAILABLE", L("That storage is not offered to this household, or an organizer connects it"))
    return foldersIn(locationOf(offer), path)
}

;({storage, folders, offeredFolders})
