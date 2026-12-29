// The drives that Media makes: for the libraries of a household, and for a folder of this server that its operator offers to one (mr-home plan/design-media.md §4;
// MediaLibraryServices.xml). None has an owner or members, so nobody finds them in Files. CC0 plus patent grant.
const {one, rows, denied, uncheckedCall} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const access = ec.resource.script("component://mr-mantle/service/mantle/Access.js")
const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const quota = ec.resource.script("component://framework/service/org/moqui/resource/DriveQuota.js")
const STORAGES = ["folder", "gitDb", "gitLocal"]

// create#LibraryDrive. Made as the system, as a drive that a user makes is theirs
function createLibraryDrive({organizationPartyId, driveName, storage}) {
    if (!households.isHousehold(organizationPartyId) || !access.hasIn("MEDIA_LIBRARY_ADD", organizationPartyId))
        denied("PERMISSION_DENIED", ec.l10n.localize("An organizer of the household says who may make a library"))
    if (!STORAGES.includes(storage)) denied("STORAGE_UNKNOWN", ec.l10n.localize("Choose where the files are kept"))
    const driveId = ec.artifactExecution.runAsSystem(() => {
        const made = uncheckedCall("org.moqui.resource.FileServices.create#Drive", {driveName, storage})
        if (made.repositoryId) uncheckedCall("org.moqui.git.GitServices.setup#GitLfs", {repositoryId: made.repositoryId})
        return made.driveId
    })
    // the shares of the library alone open it
    if (one("moqui.resource.ResourceDrive", {driveId})?.ownerUserId) throw new Error(`Drive ${driveId} of a library has an owner`)
    return {driveId}
}

// A library's drive says nothing of the library in its name, which who runs the server reads
const nameFor = mediaLibraryId => "Media library " + mediaLibraryId
// Those that were made with the name of their library have a neutral one (clean_MediaCatalog_daily)
function renameLibraryDrives() {
    for (const {driveId, mediaLibraryId} of rows("mantle.media.MediaSource", {mediaSourceOfferId: null})) {
        const drive = one("moqui.resource.ResourceDrive", {driveId})
        const driveName = nameFor(mediaLibraryId)
        if (!drive || drive.driveName === driveName || !isLibraryDrive(drive)) continue
        uncheckedCall("update#moqui.resource.ResourceDrive", {driveId, driveName})
        const {repositoryId} = drive
        if (repositoryId) uncheckedCall("update#moqui.resource.GitRepository", {repositoryId, description: driveName})
    }
}

// Why so much more does not go into a folder of a library, or null: its drive has a limit. The drive is said as the storage of the library, which who may put
// something there knows, and a drive's own name is not for them. used is as quota.refusal has it
function noRoomText({driveId, mediaLibraryId}, bytes, fileCount, used = {}) {
    const drive = one("moqui.resource.ResourceDrive", {driveId})
    const driveName = one("mantle.media.MediaLibrary", {mediaLibraryId})?.libraryName || ""
    const words = "There is no room for it in the storage of the library"
    return quota.refusal({...drive.getMap(), ...quota.limits(drive), driveName}, bytes, fileCount, words, used)
}

// Who runs this server
const isOperator = () => !!ec.user.userId && (ec.user.isInGroup("ADMIN") || ec.user.hasPermission("ADMIN_OVERVIEW_VIEW"))
// Whether a drive is one that was made for a folder of this server alone
const isServerDrive = drive => isOnDisk(drive) && isNobodys(drive)
// Whether a drive was made for a library
const isLibraryDrive = drive => !isOnDisk(drive) && isNobodys(drive)
const isOnDisk = drive => String(drive?.rootLocation).startsWith("disk://")
const isNobodys = drive =>
    drive?.driveKindEnumId === "RdkShared" &&
    !drive.ownerUserId &&
    !rows("moqui.resource.ResourceDriveMember", {driveId: drive.driveId}).length
// The drive for a folder below a root of the conf (resource-facade/disk-root), made with its first offer: null for a root that is not there. The caller has
// checked the folder and holds the lock of the folders, so there is one for each
function serverDrive(diskRoot, path) {
    const root = Array.from(ec.resource.getDiskRoots()).find(({name}) => name === diskRoot)
    if (!root) return null
    const rootLocation = root.location + (path ? "/" + path : "")
    const found = rows("moqui.resource.ResourceDrive", {rootLocation}).find(isServerDrive)
    if (found) return found
    const driveName = [diskRoot, path].filter(Boolean).join("/").slice(-200)
    const {driveId} = ec.artifactExecution.runAsSystem(() =>
        uncheckedCall("org.moqui.resource.FileServices.create#Drive", {driveName, storage: "disk", rootLocation})
    )
    return one("moqui.resource.ResourceDrive", {driveId})
}

;({
    createLibraryDrive,
    nameFor,
    noRoomText,
    renameLibraryDrives,
    isOperator,
    isServerDrive,
    isLibraryDrive,
    isOnDisk,
    serverDrive
})
