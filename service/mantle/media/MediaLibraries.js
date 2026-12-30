// Libraries of Media and the folders that they are kept in, their sources (mr-home plan/design-media.md §4; MediaLibraryServices.xml). A personal library is its
// maker's; one of a household takes MEDIA_LIBRARY_ADD there, and its maker manages it by a share. A folder of a drive opens to everybody the library is shared
// with, so who connects one manages the folder, or uses, with MEDIA_SOURCE_USE, one that the operator offered to the household. No two sources have a file in
// common, on whatever drive. What is closed or taken away keeps its rows for 30 days, and connecting it again undoes that. Each service asks its caller's
// right itself, whatever the authorization; a library that somebody may not see is not there for them. CC0 plus patent grant.
const {yes, text, rowsIn, toMillis, nowMillis, uncheckedCall} = ec.resource.script(
    "component://framework/service/org/moqui/ScriptLib.js"
)
const {find, one, rows, denied} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const Access = ec.resource.script("component://mr-mantle/service/mantle/Access.js")
const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const media = ec.resource.script("component://mr-mantle/service/mantle/media/MediaAccess.js")
const catalog = ec.resource.script("component://mr-mantle/service/mantle/media/MediaCatalog.js")
const scans = ec.resource.script("component://mr-mantle/service/mantle/media/MediaScan.js")
const {createLibraryDrive, nameFor, isOperator, isServerDrive, isLibraryDrive, serverDrive} = ec.resource.script(
    "component://mr-mantle/service/mantle/media/MediaDrives.js"
)
const {pathWithin, hidden} = ec.resource.script("component://framework/service/org/moqui/resource/DrivePaths.js")
const {person, memberLevel} = ec.resource.script("component://framework/service/org/moqui/resource/Shares.js")
const {LIBRARY, SOURCE, DRIVE, join, meets, asSystem} = catalog
const {VIEW, CONTRIBUTE, MANAGE} = media
const OFFER = "mantle.media.MediaSourceOffer"
const FILES = "org.moqui.resource.FileServices."
const KINDS = ["MlkPhotos", "MlkMusic", "MlkVideos", "MlkBooks", "MlkMixed"]
const DAY = 24 * 60
const L = words => ec.l10n.localize(words)
const now = () => ec.user.nowTimestamp
const missing = () => denied("RECORD_UNAVAILABLE", L("That is not available"))
const update = (entityName, values) => uncheckedCall("update#" + entityName, values)
const isGiven = (parameters, name) => parameters[name] !== undefined && parameters[name] !== null && parameters[name] !== ""

// ----- who may -----
// The library of an id for who may do at least this with it; for who sees it alone a refusal, and for anybody else it is not there
function libraryFor(mediaLibraryId, least = MANAGE, everywhere = false) {
    const ask = media.reader({everywhere})
    const row = ask && text(mediaLibraryId) ? one(LIBRARY, {mediaLibraryId: text(mediaLibraryId)}) : null
    const {level} = row ? ask.library(row) : media.NOTHING
    if (level < VIEW) missing()
    if (level < least)
        denied(
            "PERMISSION_DENIED",
            L(least >= MANAGE ? "Who manages the library does that" : "Who adds to the library does that")
        )
    return row
}
function sourceFor(mediaSourceId, least = MANAGE) {
    const row = text(mediaSourceId) ? one(SOURCE, {mediaSourceId: text(mediaSourceId)}) : null
    if (!row) missing()
    return {source: row, library: libraryFor(row.mediaLibraryId, least)}
}
function kindOf(mediaKindEnumId) {
    const kind = text(mediaKindEnumId) || "MlkMixed"
    if (!KINDS.includes(kind)) denied("KIND_UNKNOWN", L("Choose what the library is of"))
    return kind
}
function nameOf(libraryName) {
    const name = text(libraryName).trim()
    if (!name) denied("NAME_REQUIRED", L("Give the library a name"))
    return name.slice(0, 200)
}

// ----- libraries -----
// create#MediaLibrary
function createLibrary(parameters) {
    if (!ec.user.userId) denied("AUTHENTICATION_REQUIRED", L("Sign in first"))
    const organizationPartyId = text(parameters.organizationPartyId) || null
    if (
        organizationPartyId &&
        (!households.isHousehold(organizationPartyId) || !Access.hasIn("MEDIA_LIBRARY_ADD", organizationPartyId))
    )
        denied("PERMISSION_DENIED", L("An organizer of the household says who may make a library"))
    const libraryName = nameOf(parameters.libraryName)
    const {mediaLibraryId} = uncheckedCall("create#" + LIBRARY, {
        libraryName,
        description: text(parameters.description) || null,
        mediaKindEnumId: kindOf(parameters.mediaKindEnumId),
        ownerUserId: organizationPartyId ? null : ec.user.userId,
        organizationPartyId,
        showLocation: yes(parameters.showLocation) ? "Y" : "N",
        createdDate: now()
    })
    if (organizationPartyId)
        uncheckedCall("create#mantle.media.MediaShare", {
            mediaLibraryId,
            userId: ec.user.userId,
            permissionEnumId: "MshManage",
            mayDownload: "Y",
            fromDate: now()
        })
    const storage = text(parameters.storage)
    if (!storage) return {mediaLibraryId, mediaSourceId: null}
    const library = one(LIBRARY, {mediaLibraryId})
    if (organizationPartyId) {
        const {driveId} = createLibraryDrive({organizationPartyId, driveName: nameFor(mediaLibraryId), storage})
        return {mediaLibraryId, mediaSourceId: connect(library, {driveId, path: "", canWrite: true})}
    }
    if (storage !== "folder") denied("STORAGE_UNKNOWN", L("Your own library is kept in My files, or in a folder of yours"))
    const {driveId} = uncheckedCall(FILES + "ensure#PersonalDrive", {})
    return {mediaLibraryId, mediaSourceId: connect(library, {driveId, path: freeFolder(driveId, libraryName), canWrite: true})}
}
// Media/<the library's name> of one's own drive, or with a number behind it when that is another library's
function freeFolder(driveId, libraryName) {
    const name = libraryName
        .replace(/[/\\#:*?"<>|\u0000-\u001f]+/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .replace(/^\.+|\.+$/g, "")
        .slice(0, 80)
    const root = String(one(DRIVE, {driveId}).rootLocation).replace(/\/+$/, "")
    for (let count = 1; count < 1000; count++) {
        const path = "Media/" + (name || "Library") + (count > 1 ? " " + count : "")
        if (!overlapping(join(root, path)).length) return path
    }
    return denied("SOURCE_OVERLAPS", L("Choose another name for the library"))
}

// update#MediaLibrary
function updateLibrary(parameters) {
    const {mediaLibraryId, mediaKindEnumId: kindBefore} = libraryFor(parameters.mediaLibraryId)
    const values = {mediaLibraryId}
    if (parameters.libraryName !== undefined && parameters.libraryName !== null)
        values.libraryName = nameOf(parameters.libraryName)
    if (parameters.description !== undefined && parameters.description !== null)
        values.description = text(parameters.description) || null
    if (isGiven(parameters, "showLocation")) values.showLocation = yes(parameters.showLocation) ? "Y" : "N"
    if (isGiven(parameters, "mediaKindEnumId")) values.mediaKindEnumId = kindOf(parameters.mediaKindEnumId)
    if (isGiven(parameters, "uploadSourceId")) {
        const source = one(SOURCE, {mediaSourceId: text(parameters.uploadSourceId)})
        if (source?.mediaLibraryId !== mediaLibraryId || source.canWrite !== "Y" || source.statusId === "MsoDisconnected")
            denied("SOURCE_UNAVAILABLE", L("Choose a folder of the library that files may be added to"))
        values.uploadSourceId = source.mediaSourceId
    }
    update(LIBRARY, values)
    // other kinds of file count now, which no change of the storage would show
    if (values.mediaKindEnumId && values.mediaKindEnumId !== kindBefore)
        for (const {mediaSourceId, statusId} of rows(SOURCE, {mediaLibraryId}))
            if (statusId !== "MsoDisconnected") update(SOURCE, {mediaSourceId, scannedVersionName: null, nextScanDate: now()})
    return {}
}
// close#MediaLibrary. Its sources are disconnected with it, at the same moment, by which reopen#MediaLibrary knows them
function closeLibrary({mediaLibraryId}) {
    const library = libraryFor(mediaLibraryId)
    if (library.closedDate) return {}
    const closedDate = now()
    for (const source of rows(SOURCE, {mediaLibraryId: library.mediaLibraryId}))
        if (source.statusId !== "MsoDisconnected") disconnect(source, {disconnectedDate: closedDate, by: ec.user.userId})
    update(LIBRARY, {mediaLibraryId: library.mediaLibraryId, closedDate})
    return {}
}
// reopen#MediaLibrary: with the sources that were connected when it was closed, where nothing else has their folders now
function reopenLibrary({mediaLibraryId}) {
    const library = libraryFor(mediaLibraryId)
    if (!library.closedDate) return {reconnectedCount: 0, leftCount: 0}
    if (toMillis(library.closedDate) < nowMillis() - 30 * DAY * 60000)
        denied("LIBRARY_CLOSED", L("The library was closed more than 30 days ago, and what it knew of its files is gone"))
    update(LIBRARY, {mediaLibraryId: library.mediaLibraryId, closedDate: null})
    lockFolders()
    const own = rows(SOURCE, {mediaLibraryId: library.mediaLibraryId, statusId: "MsoDisconnected"}).filter(
        source => toMillis(source.disconnectedDate) === toMillis(library.closedDate)
    )
    const back = own.filter(source => !overlapping(locationOf(source)).length)
    for (const source of back) {
        giveUp(locationOf(source))
        reconnect(source, {})
    }
    return {reconnectedCount: back.length, leftCount: own.length - back.length}
}

// ----- where sources are -----
const locationOf = ({driveId, path}) => join(String(one(DRIVE, {driveId})?.rootLocation || "").replace(/\/+$/, ""), path || "")
// Two that connect folders at once wait for each other: one row that both lock, as their folders may be of two drives
const lockFolders = () => find("moqui.basic.StatusItem", {statusId: "MsoActive"}).forNoKeyUpdate(true).one()
// The sources whose folder is this one, in it or around it, whatever drive they are by, that nobody disconnected
function around(location) {
    const roots = new Map()
    const rootOf = driveId => {
        if (!roots.has(driveId)) roots.set(driveId, locationOf({driveId}))
        return roots.get(driveId)
    }
    return Array.from(find(SOURCE).condition("statusId", "not-equals", "MsoDisconnected").orderByKey().list()).filter(source =>
        meets(join(rootOf(source.driveId), source.path || ""), location)
    )
}
// Those that count. One whose offer ended, or whose connector has the folder no more, keeps it from nobody
const overlapping = location => around(location).filter(catalog.isConnected)
// whose it is, is not said
function mustBeFree(location) {
    if (overlapping(location).length)
        denied("SOURCE_OVERLAPS", L("That folder, one in it or one around it is in a library already"))
}
// Somebody else has the folder now: sources there that count no more are disconnected, so that none of them comes back beside the new one by itself
function giveUp(location) {
    for (const source of around(location))
        if (!catalog.isConnected(source)) {
            takeAway(source)
            // which may be of more than the folder that somebody has now. The library is not told who
            update(SOURCE, {mediaSourceId: source.mediaSourceId, statusMessage: scans.TEXTS.anew})
        }
}
// A folder of a drive as a source has it, or a refusal; the storage has to be there
function folderAt(driveRow, asked, isTopFree = true) {
    const path = pathWithin(asked)
    if (path == null || hidden(path) || /(^|\/)\.trash(\/|$)/i.test(path))
        denied("FOLDER_UNAVAILABLE", L("That folder is not there"))
    const location = join(String(driveRow.rootLocation).replace(/\/+$/, ""), path)
    const status = ec.resource.getStorageStatus(location)
    if (!status.available) denied("STORAGE_UNAVAILABLE", L("This storage is not available here"))
    if (isTopFree && !path) return {path, location, status}
    const change = ec.resource.getLastChange(location)
    if (!change || change.isFile) denied("FOLDER_UNAVAILABLE", L("That folder is not there"))
    return {path, location, status}
}

// ----- offers of the operator -----
// Who runs this server, and manages the drive: an offer gives a household what its files are. A folder of the server itself is every operator's
const mustOperate = () => isOperator() || denied("PERMISSION_DENIED", L("Who runs this server offers its storage"))
function operatedDrive(driveId) {
    mustOperate()
    const row = text(driveId) ? one(DRIVE, {driveId: text(driveId)}) : null
    if (!row || !(isServerDrive(row) || memberLevel(row, person(ec.user.userId)) >= 3))
        denied("DRIVE_UNAVAILABLE", L("Choose a drive that you manage"))
    return row
}
// Its files are not the operator's to give
function mustBeNobodys(location, driveId = null) {
    if (media.somebodysDrive(location, ec.user.userId, driveId))
        denied("FOLDER_OF_SOMEBODY", L("Somebody has a drive in that folder, or around it. Choose another folder"))
}
// A drive with the folder in it that is asked for, by its id or as a folder below a root of the server
function toOffer({driveId, diskRoot, path: asked}) {
    if (!text(diskRoot)) {
        const drive = operatedDrive(driveId)
        if (["RdkPersonal", "RdkRecords"].includes(drive.driveKindEnumId))
            denied("DRIVE_UNAVAILABLE", L("Offer a shared drive, not somebody's own files or the records of an application"))
        const folder = folderAt(drive, asked)
        mustBeNobodys(folder.location, drive.driveId)
        return {drive, ...folder}
    }
    mustOperate()
    const root = Array.from(ec.resource.getDiskRoots()).find(({name}) => name === text(diskRoot))
    if (!root) denied("STORAGE_UNAVAILABLE", L("This storage is not available here"))
    const {path, location, status} = folderAt({rootLocation: root.location}, asked)
    mustBeNobodys(location)
    return {drive: serverDrive(root.name, path), path: "", location, status}
}
const currentOffers = conditions =>
    Array.from(find(OFFER, conditions).conditionDate("fromDate", "thruDate", now()).orderByKey().list())
// Those of them that a household may connect by: not one where somebody has a drive since
const countingOffers = conditions => currentOffers(conditions).filter(row => media.offerCounts(row))
// offer#MediaSource
function offer(parameters) {
    mustOperate()
    const {organizationPartyId} = parameters
    if (!households.isHousehold(organizationPartyId)) denied("HOUSEHOLD_REQUIRED", L("Choose the household that it is for"))
    const label = text(parameters.label).trim().slice(0, 200)
    if (!label) denied("NAME_REQUIRED", L("Give it a name that people understand"))
    const thruDate = toMillis(parameters.thruDate)
    if (thruDate != null && thruDate <= nowMillis()) denied("DATE_PAST", L("Choose a later end"))
    lockFolders()
    const {drive, path, location, status} = toOffer(parameters)
    const canWrite = yes(parameters.canWrite)
    if (canWrite && status.readOnly) denied("STORAGE_READ_ONLY", L("This server may not write to that folder"))
    const others = currentOffers({}).filter(
        row => row.organizationPartyId !== organizationPartyId && meets(locationOf(row), location)
    )
    if (others.length) denied("FOLDER_OFFERED", L("That folder, or a part of it, is offered to another household"))
    const made = uncheckedCall("create#" + OFFER, {
        driveId: drive.driveId,
        path,
        label,
        organizationPartyId,
        canWrite: canWrite ? "Y" : "N",
        offeredByUserId: ec.user.userId,
        fromDate: now(),
        thruDate
    })
    return {mediaSourceOfferId: made.mediaSourceOfferId}
}
// end#MediaSourceOffer. What is connected by it opens no file from now on, and connecting its folder by another offer brings that back
function endOffer({mediaSourceOfferId}) {
    const row = one(OFFER, {mediaSourceOfferId})
    operatedDrive(row?.driveId)
    if (!row.thruDate || toMillis(row.thruDate) > nowMillis()) update(OFFER, {mediaSourceOfferId, thruDate: now()})
    return {}
}
// get#MediaSourceOffers: what an organizer of the household may connect, by name alone
function offers({organizationPartyId}) {
    if (!households.isHousehold(organizationPartyId) || !Access.hasIn("MEDIA_SOURCE_USE", organizationPartyId))
        denied("PERMISSION_DENIED", L("An organizer of the household connects storage"))
    return {
        offerList: countingOffers({organizationPartyId}).map(row => ({
            mediaSourceOfferId: row.mediaSourceOfferId,
            label: row.label,
            canWrite: row.canWrite === "Y",
            thruDate: row.thruDate,
            isConnected: overlapping(locationOf(row)).length > 0
        }))
    }
}

// ----- sources -----
// check#MediaFolder: before there is a library, the refusals that add#MediaSource would have
function checkFolder({organizationPartyId, mediaSourceOfferId, driveId, path}) {
    const offerId = text(mediaSourceOfferId)
    const found = offerId ? offered({organizationPartyId}, offerId, {path}) : ownFolder({driveId, path})
    mustBeFree(locationOf(found))
    return {canWrite: found.canWrite}
}
// add#MediaSource
function addSource(parameters) {
    const library = libraryFor(parameters.mediaLibraryId)
    if (library.closedDate) denied("LIBRARY_CLOSED", L("The library is closed"))
    const offerId = text(parameters.mediaSourceOfferId)
    lockFolders()
    const againId = text(parameters.mediaSourceId)
    const found = againId ? again(library, againId) : offerId ? offered(library, offerId, parameters) : ownFolder(parameters)
    if (yes(parameters.canWrite) && !found.canWrite) denied("STORAGE_READ_ONLY", L("Files cannot be added to that folder"))
    const canWrite = found.canWrite && !(isGiven(parameters, "canWrite") && !yes(parameters.canWrite))
    return {mediaSourceId: connect(library, {...found, canWrite, ...choices(parameters)})}
}
// A folder that was taken away from this library, by the right that it takes now. That of a drive which Media made for the library is nobody's in Files, so who
// manages the library has it back
function again(library, mediaSourceId) {
    const row = one(SOURCE, {mediaSourceId})
    if (row?.mediaLibraryId !== library.mediaLibraryId || row.statusId !== "MsoDisconnected") missing()
    const path = row.path || ""
    const drive = one(DRIVE, {driveId: row.driveId})
    const folder = () => {
        if (row.mediaSourceOfferId) {
            const top = one(OFFER, {mediaSourceOfferId: row.mediaSourceOfferId})?.path || ""
            return offered(library, row.mediaSourceOfferId, {path: path.slice(top ? top.length + 1 : 0)})
        }
        return isLibraryDrive(drive) ? {driveId: row.driveId, path: folderAt(drive, path).path, canWrite: true} : ownFolder(row)
    }
    const found = folder()
    return {...found, canWrite: found.canWrite && row.canWrite === "Y"}
}
// Whether the user could have it back now by again, but for a storage that is away
function mayConnectAgain({organizationPartyId}, source) {
    const {driveId, path, mediaSourceOfferId} = source
    const isTheirs = () => {
        if (mediaSourceOfferId)
            return (
                !!organizationPartyId &&
                countingOffers({mediaSourceOfferId, organizationPartyId}).length > 0 &&
                Access.hasIn("MEDIA_SOURCE_USE", organizationPartyId)
            )
        if (isLibraryDrive(one(DRIVE, {driveId}))) return true
        const access = uncheckedAccess(driveId, path || "")
        return !!access?.drive && access.level >= 3 && access.drive.driveKindEnumId !== "RdkRecords"
    }
    return isTheirs() && !overlapping(locationOf(source)).length
}
function offered({organizationPartyId}, mediaSourceOfferId, {path}) {
    const row = organizationPartyId ? countingOffers({mediaSourceOfferId, organizationPartyId})[0] : null
    if (!row || !Access.hasIn("MEDIA_SOURCE_USE", organizationPartyId))
        denied("OFFER_UNAVAILABLE", L("That storage is not offered to this household, or an organizer connects it"))
    const below = pathWithin(path)
    if (below == null) denied("FOLDER_UNAVAILABLE", L("That folder is not there"))
    const folder = folderAt(one(DRIVE, {driveId: row.driveId}), join(row.path || "", below))
    return {
        driveId: row.driveId,
        path: folder.path,
        mediaSourceOfferId,
        canWrite: row.canWrite === "Y" && !folder.status.readOnly
    }
}
// A folder that the user manages in Files
function ownFolder({driveId, path}) {
    if (!text(driveId)) denied("FOLDER_REQUIRED", L("Choose a folder"))
    const clean = pathWithin(path)
    const access = clean == null ? null : uncheckedAccess(text(driveId), clean)
    if (!access?.drive || !(access.level >= 1)) denied("FOLDER_UNAVAILABLE", L("That folder is not there"))
    if (access.level < 3 || access.drive.driveKindEnumId === "RdkRecords")
        denied("PERMISSION_DENIED", L("Who manages a folder connects it, as the library opens its files to others"))
    const folder = folderAt(one(DRIVE, {driveId: text(driveId)}), clean)
    return {driveId: text(driveId), path: folder.path, canWrite: !!access.canWrite && !folder.status.readOnly}
}
// As the user, also where a service calls with authorization disabled
const uncheckedAccess = (driveId, path) => uncheckedCall(FILES + "get#DriveAccess", {driveId, path, userId: ec.user.userId})
function choices(parameters) {
    const values = {}
    if (isGiven(parameters, "scanEveryMinutes")) {
        const minutes = Math.floor(Number(parameters.scanEveryMinutes))
        if (!(minutes >= 5 && minutes <= 30 * DAY))
            denied("INTERVAL_UNKNOWN", L("Look for changes every 5 minutes at the most, and every 30 days at least"))
        values.scanEveryMinutes = minutes
    }
    if (parameters.excludePatterns !== undefined && parameters.excludePatterns !== null) {
        const lines = text(parameters.excludePatterns)
            .split(/\r?\n/)
            .map(line => line.trim())
            .filter(Boolean)
        if (lines.length > 50 || lines.some(line => line.length > 500))
            denied("PATTERNS_TOO_MANY", L("Leave out 50 paths at the most, a line for each"))
        values.excludePatterns = lines.join("\n") || null
    }
    return values
}
function connect(library, {driveId, path, canWrite, mediaSourceOfferId = null, ...chosen}) {
    lockFolders()
    const {mediaLibraryId} = library
    const location = locationOf({driveId, path})
    mustBeFree(location)
    giveUp(location)
    const latest = row => toMillis(row.disconnectedDate) || 0
    const [before] = rows(SOURCE, {mediaLibraryId, driveId, statusId: "MsoDisconnected"})
        .filter(row => (row.path || "") === path)
        .sort((left, right) => latest(right) - latest(left))
    const values = {connectedByUserId: ec.user.userId, mediaSourceOfferId, canWrite: canWrite ? "Y" : "N", ...chosen}
    const isDisk = location.startsWith("disk:")
    const mediaSourceId = before
        ? reconnect(before, values)
        : uncheckedCall("create#" + SOURCE, {
              mediaLibraryId,
              driveId,
              path,
              statusId: "MsoActive",
              // a drive's own changes are told at once
              scanEveryMinutes: isDisk ? scans.setting("scan-every-minutes", 5) : DAY,
              nextScanDate: now(),
              ...values
          }).mediaSourceId
    if (canWrite && !one(LIBRARY, {mediaLibraryId}).uploadSourceId)
        update(LIBRARY, {mediaLibraryId, uploadSourceId: mediaSourceId})
    return mediaSourceId
}
function reconnect({mediaSourceId}, values) {
    update(SOURCE, {
        mediaSourceId,
        ...values,
        statusId: "MsoActive",
        disconnectedDate: null,
        disconnectedByUserId: null,
        statusMessage: null,
        scannedVersionName: null,
        scanCursor: null,
        emptyConfirmedDate: null,
        emptyPaths: null,
        nextScanDate: now()
    })
    return mediaSourceId
}
// by: who did it, where who manages the library may know
function disconnect({mediaSourceId}, {disconnectedDate = now(), by = null} = {}) {
    update(SOURCE, {
        mediaSourceId,
        statusId: "MsoDisconnected",
        disconnectedDate,
        disconnectedByUserId: by,
        statusMessage: null,
        nextScanDate: null,
        scanCursor: null,
        scanClaimKey: null
    })
}
// update#MediaSource
function updateSource(parameters) {
    const {source} = sourceFor(parameters.mediaSourceId)
    const {mediaSourceId, statusId} = source
    if (statusId === "MsoDisconnected") denied("SOURCE_DISCONNECTED", L("Connect the folder again first"))
    const values = {mediaSourceId, ...choices(parameters)}
    if (isGiven(parameters, "canWrite")) {
        if (yes(parameters.canWrite) && source.canWrite !== "Y" && !mayWrite(source))
            denied("STORAGE_READ_ONLY", L("Files cannot be added to that folder"))
        values.canWrite = yes(parameters.canWrite) ? "Y" : "N"
    }
    if (isGiven(parameters, "isPaused")) {
        const isPaused = yes(parameters.isPaused)
        if (isPaused && statusId !== "MsoPaused") Object.assign(values, {statusId: "MsoPaused", nextScanDate: null})
        if (!isPaused && statusId === "MsoPaused") Object.assign(values, {statusId: "MsoActive", nextScanDate: now()})
    }
    // what was left out may be wanted now, which no change of the storage would show
    if (values.excludePatterns !== undefined && values.excludePatterns !== (source.excludePatterns || null)) {
        values.scannedVersionName = null
        if ((values.statusId || statusId) !== "MsoPaused") values.nextScanDate = now()
    }
    update(SOURCE, values)
    return {}
}
// Whether what the source came by lets files be added now
function mayWrite(source) {
    if (ec.resource.getStorageStatus(locationOf(source)).readOnly) return false
    if (source.mediaSourceOfferId)
        return countingOffers({mediaSourceOfferId: source.mediaSourceOfferId}).some(row => row.canWrite === "Y")
    const drive = one(DRIVE, {driveId: source.driveId})
    const isOwn = !drive.ownerUserId && !rowsIn("moqui.resource.ResourceDriveMember", "driveId", [source.driveId]).length
    return isOwn || !!uncheckedAccess(source.driveId, source.path || "").canWrite
}
// remove#MediaSource
function removeSource({mediaSourceId}) {
    const {source} = sourceFor(mediaSourceId)
    if (source.statusId === "MsoDisconnected") return {}
    takeAway(source, {by: ec.user.userId})
    // what has files in another folder of the library too is there still
    asSystem(() => catalog.rehome(source.mediaLibraryId))
    return {}
}
function takeAway(source, who) {
    const {mediaLibraryId, mediaSourceId} = source
    disconnect(source, who)
    if (one(LIBRARY, {mediaLibraryId})?.uploadSourceId !== mediaSourceId) return
    const other = rows(SOURCE, {mediaLibraryId, canWrite: "Y"}).find(row => row.statusId !== "MsoDisconnected")
    update(LIBRARY, {mediaLibraryId, uploadSourceId: other?.mediaSourceId || null})
}

// ----- scans that a person asks for -----
// What scan#MediaSource refuses at once
function checkScan({mediaSourceId}) {
    const {source, library} = sourceFor(mediaSourceId, CONTRIBUTE)
    if (library.closedDate || source.statusId === "MsoDisconnected")
        denied("SOURCE_DISCONNECTED", L("Connect the folder again first"))
    if (source.statusId === "MsoPaused") denied("SOURCE_PAUSED", L("The folder is paused"))
    return source
}
// scan#MediaSource
function scanSource(parameters) {
    const {mediaSourceId} = checkScan(parameters)
    return asSystem(() => scans.scan(mediaSourceId))
}
// confirm#EmptySource: goes for the next scan alone. With a path it is of a folder in the source, as get#MediaProblems lists it
function confirmEmpty({mediaSourceId, path}) {
    const {source} = sourceFor(mediaSourceId)
    if (text(path)) {
        const folder = pathWithin(path)
        const waits = (source.scanProblems ? JSON.parse(source.scanProblems) : []).some(row => row.isEmpty && row.path === folder)
        if (!waits) denied("SOURCE_AVAILABLE", L("The folder is not taken for empty"))
        const paths = (source.emptyPaths ? JSON.parse(source.emptyPaths) : []).filter(other => other !== folder)
        const emptyPaths = JSON.stringify(paths.concat(folder))
        update(SOURCE, {mediaSourceId: source.mediaSourceId, emptyPaths, nextScanDate: now()})
        return {}
    }
    // not one whose storage is away, or whose offer ended
    if (source.statusId !== "MsoUnavailable" || source.statusMessage !== scans.TEXTS.empty)
        denied("SOURCE_AVAILABLE", L("The folder is not taken for empty"))
    update(SOURCE, {mediaSourceId: source.mediaSourceId, emptyConfirmedDate: now(), nextScanDate: now()})
    return {}
}

;({
    createLibrary,
    updateLibrary,
    closeLibrary,
    reopenLibrary,
    offer,
    endOffer,
    offers,
    addSource,
    checkFolder,
    updateSource,
    removeSource,
    checkScan,
    scanSource,
    confirmEmpty,
    libraryFor,
    takeAway,
    currentOffers,
    countingOffers,
    mayConnectAgain,
    locationOf,
    mustOperate,
    mayWrite
})
