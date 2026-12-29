// The drives that Media makes for the libraries of a household (mr-home plan/design-media.md §4; MediaLibraryServices.xml). CC0 plus patent grant.
const {one, denied, uncheckedCall} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const access = ec.resource.script("component://mr-mantle/service/mantle/Access.js")
const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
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

;({createLibraryDrive})
