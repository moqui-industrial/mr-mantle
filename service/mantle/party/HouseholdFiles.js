// The drives that a request of HOME knows (mr-home plan/design-core-apps.md §6.4): the household's own for its members and children, the user's
// personal one, a shared drive that has nobody but people of the household on it, and what one of them shared with the user. A drive of the user's
// own stays theirs there when somebody on it left the household, so that they can take them off it. Not there, whatever right the user has to
// it at work, an administrator's too: the drive of the records, a mirror, a drive kept in git, a business's and another household's. A new drive there is a plain folder. A business's request is as the framework answers it. FileHousehold.secas.xml asks here for every
// service of the files, which all ask get#DriveAccess. A file that Media shares is opened by the same rule, in a business's request too. CC0 plus patent grant.
const {find, one} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const shares = ec.resource.script("component://mr-mantle/service/mantle/party/HouseholdShares.js")
const PROFILE = "mantle.party.HouseholdProfile"
const asksForSelf = userId => !userId || userId === ec.user.userId
const hidden = () => ec.artifactExecution.authzDisabled()

// Whether an account is the user's, or that of somebody in the household in use, a guest too
function people() {
    const {householdPartyId} = households.mode()
    const parties = new Set(householdPartyId ? households.peopleOf(householdPartyId, true) : [])
    const known = new Map()
    return userId => {
        if (userId === ec.user.userId) return true
        if (!known.has(userId)) known.set(userId, parties.has(one("moqui.security.UserAccount", {userId})?.partyId))
        return known.get(userId)
    }
}
const householdOf = driveId => (driveId && find(PROFILE, {driveId}).disableAuthz().list()[0]?.organizationPartyId) || null
// The household's drive, null for a guest, with none and in a business's request
function shared() {
    const now = households.mode()
    return now && households.inside(now) ? one(PROFILE, {organizationPartyId: now.householdPartyId})?.driveId || null : null
}
const isPlain = drive => !["RdkRecords", "RdkMirror"].includes(drive.driveKindEnumId) && !drive.repositoryId
// A drive (its row or map) that the request knows by itself: without one that is known by a share of something in it
function knows(drive, isOurs = people()) {
    if (!isPlain(drive)) return false
    const {driveId, ownerUserId} = drive
    const ownerId = householdOf(driveId)
    if (ownerId) return driveId === shared()
    if (drive.driveKindEnumId === "RdkPersonal") return ownerUserId === ec.user.userId
    if (!ownerUserId || !isOurs(ownerUserId)) return false
    const mayBeOn = userId => isOurs(userId) || (ownerUserId === ec.user.userId && !shares.isFromElsewhere(userId))
    const now = households.mode()
    const group = now.householdPartyId ? one(PROFILE, {organizationPartyId: now.householdPartyId})?.audienceUserGroupId : null
    const members = find("moqui.resource.ResourceDriveMember", {driveId})
        .conditionDate("fromDate", "thruDate", null)
        .disableAuthz()
        .list()
    return Array.from(members).every(row => (row.userId ? mayBeOn(row.userId) : !!group && row.userGroupId === group))
}
// Something in a drive that a person of the household shared, in the household's drive, in their own, or in one the request knows
function knowsShared(drive, createdByUserId, isOurs) {
    if (!isPlain(drive) || !createdByUserId || !isOurs(createdByUserId)) return false
    const ownerId = householdOf(drive.driveId)
    if (ownerId) return ownerId === households.mode().householdPartyId
    return drive.driveKindEnumId === "RdkPersonal" ? isOurs(drive.ownerUserId) : knows(drive, isOurs)
}

// Whether somebody of the household shared something of a drive with the user, who then knows whose drive it is, and nothing else of it
function sharedIn(drive, isOurs) {
    const {person, sharesOf} = ec.resource.script("component://framework/service/org/moqui/resource/Shares.js")
    const {mine, counts} = sharesOf(drive)
    return mine(person(ec.user.userId)).some(share => knowsShared(drive, share.createdByUserId, isOurs) && counts(share))
}

// The answer of get#DriveAccess (results, changed in place): limited first to what the request may know, and then with what a share of Media gives
function settleAccess(results, parameters) {
    const {drive} = results
    limitAccess(results, parameters)
    openMedia(results, parameters, drive)
}
// A file of a library of Media (media/MediaAccess.js pathAccess), for who gets nothing else at its path: to view, in every request, and never the drive, the
// drive of the records, the trash, or a name that a folder of the server hides
function openMedia(results, {driveId, path, userId}, drive) {
    if (!drive || results.level > 0 || !path || drive.driveKindEnumId === "RdkRecords" || !(userId || ec.user.userId)) return
    const {inTrash, hidden: isHiddenName} = ec.resource.script("component://framework/service/org/moqui/resource/DrivePaths.js")
    if (inTrash(path) || (drive.storage === "disk" && isHiddenName(path))) return
    const {pathAccess} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaAccess.js")
    const {level, permissionEnumId} = pathAccess({driveId, path, userId})
    if (level > 0) Object.assign(results, {level, permissionEnumId, drive})
}
// The answer of get#DriveAccess as the request may know it
function limitAccess(results, {userId, internal}) {
    if (!households.mode() || !results.drive || !asksForSelf(userId) || (internal && hidden())) return
    const isOurs = people()
    if (knows(results.drive, isOurs)) return
    const share = results.viaShareId ? one("moqui.resource.ResourceShare", {resourceShareId: results.viaShareId}) : null
    if (share && knowsShared(results.drive, share.createdByUserId, isOurs)) return
    Object.assign(results, {
        level: 0,
        permissionEnumId: null,
        isOwner: false,
        canWrite: false,
        canUpload: false,
        canTrash: false,
        viaShareId: null,
        recordList: [],
        drive: sharedIn(results.drive, isOurs) ? results.drive : null
    })
}
// The answer of get#Shares: what people of the household shared with the user, and what the user shared of the drives that the request knows. In
// every request a share with a household has its name, as its group says none.
function limitShares(results) {
    const drives = new Map()
    const driveOf = driveId => {
        if (!drives.has(driveId)) drives.set(driveId, one("moqui.resource.ResourceDrive", {driveId}))
        return drives.get(driveId)
    }
    if (households.mode()) {
        const isOurs = people()
        // asked once for each drive: somebody may have hundreds of links on one
        const known = new Map()
        const isKnown = drive => {
            if (!known.has(drive.driveId)) known.set(drive.driveId, knows(drive, isOurs))
            return known.get(drive.driveId)
        }
        const keeps = row => {
            const drive = driveOf(row.driveId)
            return !!drive && (isKnown(drive) || knowsShared(drive, row.createdByUserId, isOurs))
        }
        for (const name of ["incomingList", "outgoingList", "linkList"])
            results[name] = Array.from(results[name] || []).filter(keeps)
        // what one shared with everyone in the household is not shared with oneself
        results.incomingList = results.incomingList.filter(row => row.createdByUserId !== ec.user.userId)
    }
    if (!households.ids().length) return
    results.outgoingList = Array.from(results.outgoingList || []).map(row =>
        row.sharedWithUserGroupId
            ? {...row, sharedWithName: shares.groupName(row.sharedWithUserGroupId) || row.sharedWithName}
            : row
    )
}

// ----- before a service does it, with an error that stops it -----
// create#Drive
function checkCreate({storage, driveKindEnumId, rootLocation, memberList}) {
    if (hidden()) return
    if (
        households.mode() &&
        ((storage && storage !== "folder") || (driveKindEnumId && driveKindEnumId !== "RdkShared") || rootLocation)
    )
        return void ec.message.addError(ec.l10n.localize("A drive at home is a plain folder"))
    for (const member of Array.from(memberList || [])) if (!shares.mayShareWith(member)) return
}
// Whether the user has the drive, or the path in it. Who has not gets the service's own answer, as for one that is not there
const reaches = (driveId, path) =>
    Number(
        ec.service
            .sync()
            .name("org.moqui.resource.FileServices.get#DriveAccess")
            .parameters({driveId, path: path ?? null})
            .call()?.level || 0
    ) > 0
// add#DriveMember and remove#DriveMember: the members of a household's drive follow the household (HouseholdThings.js)
function checkMember({driveId, userId, userGroupId}) {
    if (hidden() || !reaches(driveId)) return
    if (householdOf(driveId))
        return void ec.message.addError(
            ec.l10n.localize("Everyone in the household has its files, and nobody else is added here")
        )
    if (userId || userGroupId) shares.mayShareWith({userId, userGroupId})
}
// share#Resource: with people, or by a link
function checkShare({driveId, path, isLink, sharedWithUserId, sharedWithUserGroupId, sharedWithPartyId, sharedWithEmail}) {
    if (hidden() || !reaches(driveId, path)) return
    if (isLink === "Y" || isLink === true) return void shares.givesLink(householdOf(driveId))
    const whom = {
        userId: sharedWithUserId,
        userGroupId: sharedWithUserGroupId,
        partyId: sharedWithPartyId,
        emailAddress: sharedWithEmail
    }
    if (Object.values(whom).some(Boolean)) shares.mayShareWith(whom, householdOf(driveId))
}

// At work a search finds none of a household's drive, which its people open in Files: the places of the drives of the user's households, which
// FileServices.find#Resources leaves out before it counts (excludeLocationPrefixList), so that what is found at work is not cut short by them
function placesApart() {
    if (households.mode() || !households.ids().length) return []
    const homes = households.membershipsOf(ec.user.userAccount?.partyId).map(row => row.organizationPartyId)
    const driveIds = homes.map(organizationPartyId => one(PROFILE, {organizationPartyId})?.driveId).filter(Boolean)
    return driveIds.map(driveId => one("moqui.resource.ResourceDrive", {driveId})?.rootLocation).filter(Boolean)
}
// Of files that a search found (rows with a driveId) those that the request finds, whoever asks
function found(rows) {
    if (households.mode() || !households.ids().length) return rows
    const homes = new Set(Array.from(find(PROFILE).selectField("driveId").disableAuthz().list(), row => row.driveId))
    return rows.filter(row => !homes.has(row.driveId))
}

;({shared, householdOf, placesApart, found, settleAccess, limitAccess, limitShares, checkCreate, checkShare, checkMember})
