// A scan of a source: its folder in the storage compared with its files in the catalog (mr-home plan/design-media.md §4). It goes through the folder a page at a time
// (ec.resource.walkChanges; mr-moqui docs/data/Revision-Management.md, "Walking a tree"), a transaction for each page with the place that it is at, so that one that
// was cut off goes on there. Only when it has been through all of it are files that moved given their place (MediaMoves.js), those that are gone marked
// Missing, and the new ones made items (MediaGrouping.js). It never writes to the storage, and with any doubt that the storage was there it marks nothing: an empty
// folder on a disk, the source's own or one in it, may be where another disk is mounted, so somebody confirms that it is empty first.
// One server has a source at a time, by a claim that it renews. Log lines and messages have ids and counts, no path or title. CC0 plus patent grant.
const catalog = ec.resource.script("component://mr-mantle/service/mantle/media/MediaCatalog.js")
const names = ec.resource.script("component://mr-mantle/service/mantle/media/MediaNames.js")
const moves = ec.resource.script("component://mr-mantle/service/mantle/media/MediaMoves.js")
const grouping = ec.resource.script("component://mr-mantle/service/mantle/media/MediaGrouping.js")
const {find, one, unique, toMillis, call} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {M, SOURCE, FILE, EDITION, now, digest, apart, join, covers, readIn} = catalog
const PAGE = 500
// A run that has not been heard of for so long has ended
const CLAIM_MILLIS = 10 * 60000
// With more that could not be read nothing is marked as missing
const MOST_PROBLEMS = 200
const MINUTE = 60000
const setting = (name, least) => Math.max(least, Number(ec.factory.getConfValue("mantle/media-library@" + name)) || 0)
const LOST = "SCAN_CLAIM_LOST"
const NOT_KEPT = "It could not be kept"
const TEXTS = {
    away: "This storage is not available here",
    empty: "The folder is empty, or its disk is not connected",
    emptyFolder: "This folder is empty. Is a disk not connected?",
    ended: "This folder is no longer offered to the library, or who connected it may not use it any more",
    // of a source that was disconnected as its person left the household; who shows it says who and until when (MediaViews.js)
    went: "This folder went with ${memberName}. Its items are kept until ${untilDay}: if the library has copies of the files by then, their albums, shares and places are as before",
    anew: "This folder, or a part of it, was connected anew by somebody. The rest of it can be connected again"
}

// ----- the claim -----
const isClaimed = row => !!row.scanClaimKey && toMillis(row.scanClaimDate) > Date.now() - CLAIM_MILLIS
// Whether one goes on, or is to go on where it was
const isScanning = row => isClaimed(row) || (row.statusId === "MsoActive" && !!row.scanCursor)
const lockSource = mediaSourceId => find(SOURCE, {mediaSourceId}).forUpdate(true).one()
function begin(mediaSourceId) {
    return apart(() => {
        const row = lockSource(mediaSourceId)
        if (!row) return {reasonCode: "notFound"}
        if (!["MsoActive", "MsoUnavailable"].includes(row.statusId)) return {reasonCode: "paused"}
        if (isClaimed(row)) return {reasonCode: "running"}
        const claimKey =
            ec.factory.getInstanceId() + ":" + ec.resource.digestText(mediaSourceId + Date.now() + Math.random()).slice(0, 16)
        const values = {scanClaimKey: claimKey, scanClaimDate: now(), nextScanDate: null}
        if (!row.scanCursor)
            Object.assign(values, {
                scanStartedDate: now(),
                scanSeenCount: 0,
                scanNewCount: 0,
                scanChangedCount: 0,
                scanMovedCount: 0,
                scanMissingCount: 0,
                scanProblemCount: 0,
                scanProblems: null
            })
        row.setAll(values).update()
        return {claimKey, source: row}
    })
}
// The source's row, locked, while the run still has it
function claimed(run) {
    const row = lockSource(run.source.mediaSourceId)
    if (row?.scanClaimKey !== run.claimKey) throw Object.assign(new Error("Another scan has this source"), {code: LOST})
    return row
}
const keep = (run, values) =>
    apart(() =>
        claimed(run)
            .setAll({scanClaimDate: now(), ...values})
            .update()
    )
function beat(run) {
    if (Date.now() - run.beatAt < MINUTE) return
    run.beatAt = Date.now()
    keep(run, {})
}
const countsOf = run => ({
    scanSeenCount: run.seen,
    scanNewCount: run.added,
    scanChangedCount: run.changed,
    scanProblemCount: problemsOf(run).length
})
const problemsOf = run => run.empty.concat(run.problems)
const problemsText = run => (problemsOf(run).length ? JSON.stringify(problemsOf(run).slice(0, MOST_PROBLEMS + 1)) : null)

// ----- the walk -----
// What a run has seen of each folder, by the hash of its path: how many files of it the catalog has
function noted(run, paths) {
    for (const path of paths) {
        const folder = names.folderOf(path)
        if (run.folder !== folder) {
            closeFolder(run)
            run.folder = folder
        }
        run.inFolder.add(names.nameOf(path))
    }
}
function closeFolder(run) {
    if (run.folder != null) run.visited.set(digest(run.folder), run.inFolder.size)
    run.folder = null
    run.inFolder = new Set()
}
const fresh = () => ({
    seen: 0,
    added: 0,
    changed: 0,
    problems: [],
    empty: [],
    visited: new Map(),
    folder: null,
    inFolder: new Set(),
    gone: [],
    last: null
})

// Answers "done", or "later" when its time was over
function walk(run, until) {
    const {place, source} = run
    let after = source.scanCursor || null
    let sinceVersion = place.isGit ? source.scannedVersionName || null : null
    run.isResumed = !!after
    let again = 0
    const beginAgain = () => {
        Object.assign(run, fresh(), {isResumed: false})
        place.isFresh = false
        after = null
        again++
    }
    for (;;) {
        let page
        try {
            page = ec.resource.walkChanges(place.location, {after, limit: PAGE, sinceVersion})
        } catch (error) {
            // the place is one of the disk as it was mounted before
            if (!after || again > 1 || !ec.resource.getStorageStatus(place.location).available) throw error
            beginAgain()
            continue
        }
        if (page.wholeTreeNeeded) {
            if (again > 3) throw new Error("The branch changes faster than it is read")
            // the next run goes on with the whole tree too
            if (sinceVersion) keep(run, {scannedVersionName: null, scanCursor: null})
            sinceVersion = null
            beginAgain()
            if (Date.now() >= until) return "later"
            continue
        }
        run.isWholeTree = page.isWholeTree !== false
        place.versionName = page.versionName || null
        take(run, page)
        after = page.after ?? null
        if (after == null) {
            closeFolder(run)
            return "done"
        }
        if (Date.now() >= until) return "later"
    }
}
function take(run, page) {
    const {place} = run
    const files = []
    for (const file of Array.from(page.fileList || [])) {
        const path = join(place.top, file.path)
        if (file.isDeleted) run.gone.push(path)
        else files.push({path, size: file.size, date: file.date, versionName: file.versionName, tag: file.tag})
    }
    for (const problem of Array.from(page.problemList || []).slice(0, Math.max(0, 5000 - run.problems.length)))
        run.problems.push({
            path: join(place.top, problem.path),
            isFolder: !!problem.isFolder,
            reason: String(problem.reason || "").slice(0, 200)
        })
    run.seen += files.length
    if (files.length) run.last = files.at(-1).path
    const cursor = {scanCursor: page.after ?? null, scanClaimDate: now()}
    const counted = out => {
        run.added += out.newIds.length
        run.changed += out.changed
        noted(run, out.present)
    }
    const hold = (some, isLast) => (work, out) =>
        apart(() => {
            const row = claimed(run)
            work()
            if (!isLast) return
            const [added, changed] = [run.added + out.newIds.length, run.changed + out.changed]
            row.setAll({...cursor, ...countsOf({...run, added, changed}), scanProblems: problemsText(run)}).update()
        })
    try {
        counted(catalog.takeFiles(place, files, {hold: hold(files, true)}))
    } catch (error) {
        if (error.code === LOST) throw error
        // one that cannot be kept stops no other
        for (const file of files)
            try {
                counted(catalog.takeFiles(place, [file], {hold: hold([file], false)}))
            } catch (error) {
                if (error.code === LOST) throw error
                run.problems.push({path: file.path, isFolder: false, reason: NOT_KEPT})
                ec.logger.error(`Media source ${place.source.mediaSourceId}: a file could not be kept: ${catalog.told(error)}`)
            }
        keep(run, {...cursor, ...countsOf(run), scanProblems: problemsText(run)})
    }
    run.beatAt = Date.now()
}

// ----- what is gone -----
const HERE = ["MfilPresent", "MfilLeftOut"]
const presentCount = mediaSourceId => find(FILE, {mediaSourceId, statusId: "MfilPresent"}).count()
// The files of the catalog that the walk did not give and whose place answers that nothing is there
function goneFiles(run) {
    const {place} = run
    const {mediaSourceId, driveId} = place.source
    if (run.problems.length > MOST_PROBLEMS) return []
    const isCovered = path => run.problems.some(problem => covers(problem.path, path))
    // one that gave up its place is not looked for there
    const isGone = row =>
        HERE.includes(row.statusId) &&
        catalog.hasPlace(row) &&
        !isCovered(row.path) &&
        catalog.isAbsent(join(place.root, row.path))
    const gone = readIn(FILE, "pathHash", run.gone.map(digest), {mediaSourceId, driveId}).filter(isGone)
    if (!run.isWholeTree && !run.isResumed) return gone
    const folders = new Map()
    const counts = find(M + "MediaFolderCount", {mediaSourceId})
        .condition("statusId", "in", HERE)
        .list()
    for (const {folderHash, fileCount, onePath} of Array.from(counts).filter(row => row.folderHash))
        folders.set(folderHash, {count: Number(fileCount) + (folders.get(folderHash)?.count || 0), onePath})
    for (const [folderHash, {count, onePath}] of folders) {
        if (run.visited.get(folderHash) === count) continue
        beat(run)
        const folder = names.folderOf(onePath)
        if (isCovered(folder)) continue
        const there = namesIn(join(place.root, folder))
        if (!there) continue
        const files = Array.from(find(FILE, {mediaSourceId, folderHash}).selectField(catalog.FIELDS).list())
        gone.push(...files.filter(row => !there.has(names.nameOf(row.path)) && isGone(row)))
    }
    return Array.from(new Map(gone.map(row => [row.mediaFileId, row])).values())
}
// The names in a folder; none when it is gone, null when the storage cannot tell
function namesIn(location) {
    try {
        if (ec.resource.getLastChange(location) == null) return new Set()
        return new Set(Array.from(ec.resource.getChildChanges(location), entry => entry.name))
    } catch {
        return null
    }
}
// Without those of a folder on a disk that is there and empty, which may be where another disk is mounted: a deletion takes somebody's word (confirm#EmptySource), as
// of the whole source. A folder that is gone too is one that was deleted, and what the walk found elsewhere has moved already
function withoutEmpty(run, gone) {
    const {place, source} = run
    if (!place.isDisk || !gone.length) return gone
    const confirmed = new Set(source.emptyPaths ? JSON.parse(source.emptyPaths) : [])
    const states = new Map()
    const stateOf = folder => {
        if (!states.has(folder)) {
            const [location, there] = [join(place.root, folder), namesIn(join(place.root, folder))]
            states.set(folder, !there ? "unknown" : there.size ? "used" : catalog.isAbsent(location) ? "gone" : "empty")
        }
        return states.get(folder)
    }
    // the nearest folder that is there
    const holder = path => {
        for (let folder = names.folderOf(path); folder && folder !== place.top; folder = names.folderOf(folder))
            if (stateOf(folder) !== "gone") return folder
        return null
    }
    const isHere = new Map(
        readIn(
            FILE,
            "mediaFileId",
            gone.map(row => row.mediaFileId)
        ).map(row => [row.mediaFileId, row.path])
    )
    const waiting = new Set()
    const left = gone.filter(row => {
        const folder = holder(row.path)
        if (!folder || stateOf(folder) === "used" || confirmed.has(folder)) return true
        if (stateOf(folder) === "empty" && isHere.get(row.mediaFileId) === row.path) waiting.add(folder)
        return false
    })
    run.empty = Array.from(waiting, path => ({path, isFolder: true, isEmpty: true, reason: TEXTS.emptyFolder}))
    return left
}
// Files that are gone are Missing, with their items when nothing else of those is there; one that is part of no item yet is no more. Answers how many
function markGone(fileRows) {
    let count = 0
    for (const part of catalog.slices(fileRows, PAGE))
        apart(() => {
            const pathOf = new Map(part.map(row => [row.mediaFileId, row.path]))
            const editionIds = []
            for (const row of readIn(FILE, "mediaFileId", Array.from(pathOf.keys()))) {
                // it moved meanwhile
                if (row.path !== pathOf.get(row.mediaFileId) || !HERE.includes(row.statusId)) continue
                if (row.statusId === "MfilLeftOut") {
                    // another file that comes to its place is not the one that was left out
                    if (catalog.hasPlace(row)) catalog.vacate(row)
                    continue
                }
                count++
                if (moves.isBare(row)) {
                    row.delete()
                    continue
                }
                row.setAll({statusId: "MfilMissing", missingDate: now(), keptDate: null}).update()
                editionIds.push(row.mediaEditionId)
            }
            const editions = readIn(EDITION, "mediaEditionId", editionIds)
            if (editions.length) catalog.settleItems(editions.map(row => row.mediaItemId))
        })
    return count
}

// ----- a scan -----
const nextAfter = row =>
    new Date(Date.now() + Math.max(5, Number(row.scanEveryMinutes) || setting("scan-every-minutes", 5)) * MINUTE)
// What somebody confirmed goes for one scan, whatever becomes of that; what they confirmed while it ran is for the next
const usedUp = (run, row) =>
    Object.fromEntries(
        ["emptyConfirmedDate", "emptyPaths"]
            .filter(name => String(row[name] ?? "") === String(run.source[name] ?? ""))
            .map(name => [name, null])
    )
// The storage is not there, or it is not certain that it is: nothing is marked, and the scan begins anew at the next time
function unavailable(run, text) {
    apart(() => {
        const row = claimed(run)
        const values = {
            scanClaimKey: null,
            scanCursor: null,
            statusMessage: text,
            ...usedUp(run, row),
            nextScanDate: row.nextScanDate || nextAfter(row)
        }
        if (row.statusId === "MsoActive") values.statusId = "MsoUnavailable"
        row.setAll(values).update()
    })
    return {reasonCode: "unavailable"}
}
// A server of a cluster that has not this disk leaves the source to one that has
function isElsewhere(place) {
    if (!place.isDisk) return false
    const name = place.root.slice("disk://".length).split("/")[0]
    if (Array.from(ec.resource.getDiskRoots()).some(root => root.name === name)) return false
    const members = Array.from(call("org.moqui.edge.EdgeServices.get#LocalCluster").memberList || [])
    return members.filter(member => member.live).length > 1
}

// scan#MediaSource, as the system: {reasonCode} when there was nothing to do or the storage is away, isDone false when its time was over and the next goes on
function scan(mediaSourceId) {
    const found = one(SOURCE, {mediaSourceId})
    if (!found) return {reasonCode: "notFound"}
    if (isElsewhere(catalog.placeOf(found))) return {reasonCode: "elsewhere"}
    const begun = begin(mediaSourceId)
    if (begun.reasonCode) return begun
    const run = {...fresh(), claimKey: begun.claimKey, source: begun.source, beatAt: Date.now()}
    run.place = catalog.placeOf(begun.source)
    try {
        return runScan(run)
    } catch (error) {
        if (error.code === LOST) return {reasonCode: "running"}
        // begun again at the next time, from the start
        ec.logger.error(`Scan of media source ${mediaSourceId} failed: ${catalog.told(error)}`)
        apart(() => {
            const row = lockSource(mediaSourceId)
            if (row?.scanClaimKey === run.claimKey)
                row.setAll({
                    scanClaimKey: null,
                    scanCursor: null,
                    ...usedUp(run, row),
                    nextScanDate: row.nextScanDate || nextAfter(row)
                }).update()
        })
        // the error itself may name a file, and its run is read by who may see the library no more
        throw new Error(ec.l10n.localize("The folder could not be looked through"))
    }
}
function runScan(run) {
    const {place, source} = run
    const {mediaSourceId} = source
    if (!place.library || place.library.closedDate || !catalog.isConnected(source)) return unavailable(run, TEXTS.ended)
    if (!ec.resource.getStorageStatus(place.location).available) return unavailable(run, TEXTS.away)
    // what a run before this one counted
    if (source.scanCursor)
        Object.assign(run, {
            seen: Number(source.scanSeenCount) || 0,
            added: Number(source.scanNewCount) || 0,
            changed: Number(source.scanChangedCount) || 0,
            problems: source.scanProblems ? JSON.parse(source.scanProblems) : []
        })
    // a folder that is not there, which only a disk that was taken away hides
    const hasFolder = !catalog.isAbsent(place.location)
    // of a scan that goes on after a break, the files that it saw before would hide that nothing is there now
    const isSure = !!source.emptyConfirmedDate
    if (!hasFolder && !isSure && (place.isDisk || source.scanCursor)) return unavailable(run, TEXTS.empty)
    let state = "done"
    place.isFresh =
        !source.scanCursor && !find(FILE, {driveId: place.source.driveId}).selectField("mediaFileId").limit(1).list().length
    run.isWholeTree = true
    if (hasFolder)
        try {
            state = walk(run, Date.now() + setting("scan-seconds", 0) * 1000)
        } catch (error) {
            if (error.code === LOST) throw error
            ec.logger.warn(`Media source ${mediaSourceId} could not be read: ${catalog.told(error)}`)
            return unavailable(run, TEXTS.away)
        }
    if (state === "later") {
        keep(run, {scanClaimKey: null, nextScanDate: now()})
        return {isDone: false, ...answered(run)}
    }
    const isEmpty = run.isWholeTree && !run.seen
    if (isEmpty && !isSure && presentCount(mediaSourceId)) return unavailable(run, TEXTS.empty)

    const gone = goneFiles(run)
    // after those questions: a disk that went away leaves an empty folder, or a repository without files, where everything is gone
    const witness = run.last ? {mediaSourceId, location: join(place.root, run.last)} : null
    if (gone.length && !isEmpty) {
        // the folder is read anew in each run, whatever a run before this one saw
        const has = catalog.rootHas(place)
        if (has == null || (!has && !isSure)) return unavailable(run, has == null ? TEXTS.away : TEXTS.empty)
        // of a repository a push may have taken the witness out, and its folder was read just now
        const isStill = !place.isDisk || (witness ? catalog.fileThere(witness.location) : catalog.isThere(place))
        if (!isStill) return unavailable(run, TEXTS.away)
    }
    const goOn = {beat: () => beat(run)}
    run.moved = 0
    run.unclear = 0
    run.replaced = 0
    if (hasBare(mediaSourceId)) {
        const {movedCount, unclearCount, replacedCount} = moves.settle(place, {problems: run.problems, witness, ...goOn})
        Object.assign(run, {moved: movedCount, unclear: unclearCount, replaced: replacedCount})
    }
    // of what has another content now, all that did not move
    const {changedCount, missingCount, replacedCount} = moves.settleChanged(place, {...goOn, isScan: true})
    run.edited = changedCount
    run.asked = replacedCount
    run.replaced += replacedCount
    run.missing = missingCount + markGone(withoutEmpty(run, gone))
    // what somebody uploaded meanwhile may belong to what the scan found
    place.isFresh = place.isFresh && Number(find(FILE, {driveId: source.driveId}).count()) === run.added
    grouping.group(place, goOn)
    catalog.rehome(source.mediaLibraryId)
    apart(() => finish(run, claimed(run)))
    return {isDone: true, ...answered(run)}
}
const hasBare = mediaSourceId => moves.bareFiles({mediaSourceId}).selectField("mediaFileId").limit(1).list().length > 0
const answered = run => ({
    seenCount: run.seen,
    newCount: Math.max(0, run.added - (run.moved || 0) - (run.edited || 0) - (run.asked || 0)),
    changedCount: run.changed + (run.edited || 0),
    movedCount: run.moved || 0,
    unclearCount: run.unclear || 0,
    replacedCount: run.replaced || 0,
    missingCount: run.missing || 0,
    problemCount: run.problems.length,
    emptyCount: run.empty.length
})
function finish(run, row) {
    const {newCount, changedCount, movedCount, missingCount} = answered(run)
    const values = {
        ...countsOf(run),
        scanNewCount: newCount,
        scanChangedCount: changedCount,
        scanMovedCount: movedCount,
        scanMissingCount: missingCount,
        scanProblems: problemsText(run),
        scanClaimKey: null,
        scanCursor: null,
        lastScanDate: now(),
        // asked for again while it ran
        nextScanDate: row.nextScanDate || nextAfter(row),
        ...usedUp(run, row),
        statusMessage: null
    }
    // the next scan goes by the commits since, and would not see again what this one could not keep, or did not mark as missing for so many problems. A name that no
    // storage of ours can read stays so, and holds nothing up
    const isBehind = run.problems.length > MOST_PROBLEMS || run.problems.some(problem => problem.reason === NOT_KEPT)
    if (run.place.isGit && !isBehind) values.scannedVersionName = run.place.versionName || row.scannedVersionName
    if (run.isWholeTree) values.lastSeenCount = run.seen
    if (row.statusId === "MsoUnavailable") values.statusId = "MsoActive"
    row.setAll(values).update()
}

// scan_MediaSources_frequent: starts the scans that are due, or whose server is gone, as many at once as this server may have
function startDue() {
    const cf = ec.entity.conditionFactory
    const instance = ec.factory.getInstanceId() + ":"
    const live = cf.makeCondition("scanClaimDate", "greater", new Date(Date.now() - CLAIM_MILLIS))
    const running = find(SOURCE).condition("scanClaimKey", "begins", instance).condition(live).count()
    const free = setting("scans-at-once", 1) - Number(running)
    if (free <= 0) return {startedCount: 0}
    const due = cf.makeCondition("nextScanDate", "less-equals", now())
    const lost = cf.makeCondition(
        cf.makeCondition("scanClaimKey", "is-not-null", null),
        "and",
        cf.makeCondition("scanClaimDate", "less-equals", new Date(Date.now() - CLAIM_MILLIS))
    )
    const list = Array.from(
        find(SOURCE)
            .condition("statusId", "in", ["MsoActive", "MsoUnavailable"])
            .condition(cf.makeCondition(due, "or", lost))
            .orderBy("nextScanDate,mediaSourceId")
            .limit(free + 20)
            .list()
    )
    const ids = list
        .filter(row => !isClaimed(row) && !isElsewhere(catalog.placeOf(row)))
        .slice(0, free)
        .map(row => row.mediaSourceId)
    for (const mediaSourceId of ids)
        ec.service.async().name("mantle.media.MediaWorkServices.run#MediaScan").parameters({mediaSourceId}).call()
    return {startedCount: ids.length}
}
// run#MediaScan. The next that is due starts as this one ends, so many folders are not looked through at the pace of the job
function run(mediaSourceId) {
    const out = scan(mediaSourceId)
    if (!["notFound", "elsewhere", "running", "paused"].includes(out.reasonCode)) startDue()
    return out
}
// How many folders are due before this one, which waits for its turn; null for one that does not
function waitingBefore(source) {
    const {statusId, nextScanDate} = source
    if (!["MsoActive", "MsoUnavailable"].includes(statusId) || isClaimed(source) || !(toMillis(nextScanDate) <= Date.now()))
        return null
    return Number(
        find(SOURCE)
            .condition("statusId", "in", ["MsoActive", "MsoUnavailable"])
            .condition("nextScanDate", "less-than", nextScanDate)
            .count()
    )
}
// Sources that a change of their drive asks a scan of
function ask(mediaSourceIds) {
    for (const mediaSourceId of unique(mediaSourceIds))
        apart(() => {
            const row = lockSource(mediaSourceId)
            if (["MsoActive", "MsoUnavailable"].includes(row?.statusId)) row.setAll({nextScanDate: now()}).update()
        })
}
// Folders on a disk of the server are looked through again after its start: who changed them meanwhile told nobody, and an upgrade may give their files other tags
function askDisks() {
    const list = Array.from(find(SOURCE).condition("statusId", "in", ["MsoActive", "MsoUnavailable"]).list())
    ask(list.filter(row => catalog.placeOf(row).isDisk).map(row => row.mediaSourceId))
}

;({scan, startDue, run, waitingBefore, ask, askDisks, isElsewhere, isClaimed, isScanning, markGone, setting, TEXTS})
