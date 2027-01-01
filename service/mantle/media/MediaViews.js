// The libraries that a person has, and one of them with its folders, for the pages of Media (mr-home plan/design-media.md §2, §6; MediaLibraryServices.xml). Who sees a
// library alone is told of it and how much is in it; who adds to it, of its folders; who manages it, also of what waits for an answer, of who sees it, and
// of what was taken away and can come back. The words for a person are the page's. CC0 plus patent grant.
const {toMillis, nowMillis, rowsIn, enumText} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {find, one, rows, partyName} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const media = ec.resource.script("component://mr-mantle/service/mantle/media/MediaAccess.js")
const {lastDayOf} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaLastDay.js")
const {audience} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaShares.js")
const {counts} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaProblems.js")
const {libraryFor, countingOffers, mayWrite, mayConnectAgain} = ec.resource.script(
    "component://mr-mantle/service/mantle/media/MediaLibraries.js"
)
const {TEXTS, isClaimed, waitingBefore} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaScan.js")
const {SOURCE, ITEM, FILE, DRIVE} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaCatalog.js")
const {VIEW, CONTRIBUTE, MANAGE, PERMISSIONS} = media
const {isLibraryDrive, isOnDisk: onDisk} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaDrives.js")
const COUNT = "mantle.media.MediaSourceFileCount"
const KEPT_MILLIS = 30 * 24 * 60 * 60000
const textOf = words => (words ? ec.l10n.localize(words) : null)
const isIn = row => row.statusId !== "MsoDisconnected"
const nameOf = userId => (userId ? one("moqui.security.UserAccount", {userId})?.userFullName || null : null)

// What every page says of a library
function told(row, grant, ask) {
    const isMine = !row.organizationPartyId && row.ownerUserId === ask.who.userId
    // the items of a folder that counts no more are for who manages the library
    const lost = grant.level >= MANAGE ? [] : ask.lost([row.mediaLibraryId])
    const items = find(ITEM, {mediaLibraryId: row.mediaLibraryId, removedDate: null, parentItemId: null})
    if (lost.length) items.condition("mediaSourceId", "not-in", lost)
    return {
        mediaLibraryId: row.mediaLibraryId,
        libraryName: row.libraryName,
        description: row.description,
        mediaKindEnumId: row.mediaKindEnumId,
        kindText: enumText(row.mediaKindEnumId),
        organizationPartyId: row.organizationPartyId,
        isMine,
        ownerName: isMine ? null : nameOf(row.ownerUserId),
        level: grant.level,
        permissionEnumId: PERMISSIONS[grant.level],
        mayDownload: grant.mayDownload,
        seesPlace: grant.seesPlace,
        showLocation: row.showLocation === "Y",
        closedDate: row.closedDate,
        itemCount: items.count()
    }
}
// Of the folders in use: how many there are, are away or paused, and are looked through now
function stateOf(sources, ask) {
    const count = test => sources.filter(test).length
    return {
        sourceCount: sources.length,
        awayCount: count(row => row.statusId === "MsoUnavailable" || !ask.connected(row)),
        pausedCount: count(row => row.statusId === "MsoPaused"),
        scanCount: count(isClaimed)
    }
}

// get#MediaLibraries
function libraries({withSizes}) {
    const ask = media.reader()
    if (!ask) return {libraryList: []}
    const all = Array.from(ask.libraries().values())
    const ids = all.map(({row}) => row.mediaLibraryId)
    const every = rowsIn(SOURCE, "mediaLibraryId", ids)
    const sources = every.filter(isIn)
    const sizes = withSizes ? sizesOf(sources) : null
    const libraryList = all.map(({row, grant}) => {
        const own = sources.filter(source => source.mediaLibraryId === row.mediaLibraryId)
        const size = sizes ? totalOf(own, sizes) : {}
        if (grant.level < CONTRIBUTE) return {...told(row, grant, ask), ...size}
        const state = row.closedDate ? {} : stateOf(own, ask)
        if (grant.level < MANAGE) return {...told(row, grant, ask), ...size, ...state}
        const waits = row.closedDate ? {} : counts(own, row)
        const {audienceEnumId, audienceText} = row.closedDate ? {} : audience({mediaLibraryId: row.mediaLibraryId})
        const kept = every.filter(source => source.mediaLibraryId === row.mediaLibraryId && isKept(source))
        const goneCount = row.closedDate ? 0 : latestOf(kept, own).filter(source => needsAnswer(source, row)).length
        return {...told(row, grant, ask), ...size, ...state, ...waits, goneCount, audienceEnumId, audienceText}
    })
    const order = row => (row.closedDate ? 3 : row.isMine ? 0 : row.organizationPartyId ? 1 : 2)
    const byName = (left, right) => String(left.libraryName).localeCompare(String(right.libraryName))
    return {libraryList: libraryList.sort((left, right) => order(left) - order(right) || byName(left, right))}
}
// The files of sources that are there, {fileCount, fileBytes} by source
function sizesOf(sources) {
    const found = rowsIn(
        COUNT,
        "mediaSourceId",
        sources.map(row => row.mediaSourceId)
    ).filter(row => row.statusId === "MfilPresent")
    return new Map(
        found.map(row => [row.mediaSourceId, {fileCount: Number(row.fileCount) || 0, fileBytes: toNumber(row.fileBytes) || 0}])
    )
}
const NONE = {fileCount: 0, fileBytes: 0}
const totalOf = (sources, sizes) =>
    sources
        .map(row => sizes.get(row.mediaSourceId) || NONE)
        .reduce((sum, row) => ({fileCount: sum.fileCount + row.fileCount, fileBytes: sum.fileBytes + row.fileBytes}), NONE)

// get#MediaLibrary
function library({mediaLibraryId, mediaSourceId}) {
    const ofSource = !mediaLibraryId && mediaSourceId ? one(SOURCE, {mediaSourceId})?.mediaLibraryId : null
    const row = libraryFor(mediaLibraryId || ofSource, VIEW)
    const ask = media.reader()
    const grant = ask.library(row)
    const {level} = grant
    const shown = {library: told(row, grant, ask), sourceList: [], problems: {}, waitingCount: 0, helperCount: 0}
    if (level < CONTRIBUTE) return shown
    const all = rows(SOURCE, {mediaLibraryId: row.mediaLibraryId})
    const used = all.filter(isIn)
    const kept = level >= MANAGE && !row.closedDate ? all.filter(isKept) : []
    const sizes = sizesOf(used)
    const listed = row.closedDate ? [] : used.concat(latestOf(kept, used))
    shown.sourceList = listed.map(source => sourceOf(source, row, sizes.get(source.mediaSourceId) || NONE, ask, level))
    if (row.closedDate) return shown
    const ids = used.map(source => source.mediaSourceId)
    const work = conditions =>
        ids.length
            ? find(FILE, {statusId: "MfilPresent", ...conditions})
                  .condition("mediaSourceId", "in", ids)
                  .condition("workStepEnumId", "in", ["MwsDetails", "MwsPictures"])
            : null
    shown.waitingCount = work()?.condition("nextWorkDate", "is-not-null", null).count() || 0
    shown.helperCount = work({nextWorkDate: null})?.count() || 0
    if (level >= MANAGE)
        shown.problems = {...counts(used, row), goneCount: latestOf(kept, used).filter(source => needsAnswer(source, row)).length}
    return shown
}
// Whether a folder that was taken away can come back with all that the library knew of it
const isKept = source => !isIn(source) && toMillis(source.disconnectedDate) > nowMillis() - KEPT_MILLIS
// One for each folder that was taken away, the last time it was, and none that is connected again
function latestOf(kept, used) {
    const placeOf = row => row.driveId + "\n" + (row.path || "")
    const there = new Set(used.map(placeOf))
    const latest = new Map()
    for (const row of kept.sort((left, right) => toMillis(left.disconnectedDate) - toMillis(right.disconnectedDate)))
        if (!there.has(placeOf(row))) latest.set(placeOf(row), row)
    return Array.from(latest.values())
}
// What the library lists of a folder that was taken away, and opens no more
const lostOf = ({mediaSourceId}) => find(ITEM, {mediaSourceId, removedDate: null, parentItemId: null}).count()
// Whether it waits for who manages the library: nobody of the library took it away, items of it are listed still, and the user can connect it again, or copies of its files
// bring them back, as of one that went with somebody
const needsAnswer = (source, library) =>
    !!source.statusMessage && lostOf(source) > 0 && (source.statusMessage === TEXTS.went || mayConnectAgain(library, source))
function sourceOf(source, library, size, ask, level) {
    const {uploadSourceId} = library
    const manages = level >= MANAGE
    const isOpen = isIn(source) && ask.connected(source)
    const running = isClaimed(source)
    return {
        mediaSourceId: source.mediaSourceId,
        ...whereOf(source, ask),
        statusId: source.statusId,
        isOpen,
        statusMessage: isOpen || !isIn(source) ? messageOf(source) : textOf(TEXTS.ended),
        // the whole folder is taken for away as it is empty, which confirm#EmptySource answers
        isEmpty: manages && source.statusId === "MsoUnavailable" && source.statusMessage === TEXTS.empty,
        isRunning: running,
        // one that was cut off, or whose time was over, goes on
        isUnderWay: running || !!source.scanCursor,
        seenCount: running || source.scanCursor ? source.scanSeenCount : null,
        lastSeenCount: source.lastSeenCount,
        ...size,
        lastScanDate: source.lastScanDate,
        nextScanDate: source.nextScanDate,
        waitingBefore: isOpen && !source.scanCursor ? waitingBefore(source) : null,
        scanEveryMinutes: source.scanEveryMinutes,
        excludePatterns: source.excludePatterns,
        canWrite: source.canWrite === "Y",
        mayWrite: manages && isOpen && (source.canWrite === "Y" || mayWrite(source)),
        isUpload: source.mediaSourceId === uploadSourceId,
        disconnectedDate: source.disconnectedDate,
        disconnectedByName: nameOf(source.disconnectedByUserId),
        lostCount: isIn(source) ? 0 : lostOf(source),
        mayConnect: !isIn(source) && mayConnectAgain(library, source),
        needsAnswer: !isIn(source) && needsAnswer(source, library),
        goneDate: isIn(source) ? null : goneAt(source)
    }
}
const goneAt = source => new Date(toMillis(source.disconnectedDate) + KEPT_MILLIS)
// What is said of a source, in the language of who reads it. An account that is another person's since, who never was in the household, is not named
function messageOf(source) {
    if (source.statusMessage !== TEXTS.went) return textOf(source.statusMessage)
    const {organizationPartyId} = one("mantle.media.MediaLibrary", {mediaLibraryId: source.mediaLibraryId})
    const {partyId} = one("moqui.security.UserAccount", {userId: source.connectedByUserId}) || {}
    const wasHere = !!partyId && rows("mantle.party.HouseholdMember", {organizationPartyId, partyId}).length > 0
    return ec.resource.expand(TEXTS.went, "", {
        memberName: wasHere ? partyName(partyId, {stored: true}) : textOf("somebody who left"),
        untilDay: ec.l10n.format(goneAt(source), "MMM d, yyyy")
    })
}
// Where a folder is, for who adds to the library. storageKind: home, homeHistory and diskHistory, a drive that Media made for the library; offer, what the operator
// offered, by its name alone; drive, a drive of Files, with its owner where it is their personal one
function whereOf({driveId, path, mediaSourceOfferId}, ask) {
    const drive = one(DRIVE, {driveId})
    const isOnDisk = onDisk(drive)
    const below = path || ""
    if (mediaSourceOfferId) {
        const offer = one("mantle.media.MediaSourceOffer", {mediaSourceOfferId})
        const top = offer?.path || ""
        const isNow = countingOffers({mediaSourceOfferId}).length > 0
        return {
            storageKind: "offer",
            placeName: offer?.label,
            path: below.slice(top ? top.length + 1 : 0),
            mediaSourceOfferId,
            offerUntilDay: isNow ? lastDayOf(offer.thruDate, offer) : null,
            isOnDisk
        }
    }
    if (isLibraryDrive(drive)) {
        const kind = drive.repositoryId
            ? one("moqui.resource.GitRepository", {repositoryId: drive.repositoryId})?.repositoryKind
            : null
        return {
            storageKind: kind === "db" ? "homeHistory" : kind ? "diskHistory" : "home",
            placeName: null,
            path: below,
            isOnDisk
        }
    }
    const isPersonal = drive?.driveKindEnumId === "RdkPersonal"
    const isMine = isPersonal && drive.ownerUserId === ask.who.userId
    return {
        storageKind: "drive",
        driveId,
        placeName: isPersonal ? null : drive?.driveName,
        isMine,
        ownerName: isPersonal && !isMine ? nameOf(drive.ownerUserId) : null,
        path: below,
        isOnDisk
    }
}

;({libraries, library, sizesOf, totalOf})
