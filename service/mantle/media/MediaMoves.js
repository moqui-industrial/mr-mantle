// Which new files of a library are files of it that moved (mr-home plan/design-media.md §4, "Match moves before adding"): one with the content of a file that
// is gone takes that one's row, so that its item, its collections and everybody's place in it stay. Content is compared by the storage's own hash, else by the
// quick tag, within the library alone. Where several files are gone, or several are new, with one content, those with the same name are the same, then the
// one that is left of each; of any other nobody guesses, and each new one waits as MwsUnclear for somebody to say (MediaProblems.js). It waits too while the
// storage that has the known file is not there, since a copy of it cannot be told from a move then. A file of an item with another content at its path is one of
// those that are gone (MediaCatalog.js takeFiles), so that files that were renamed in a row, or in a circle, each keep their item; what no move explains was
// edited in place (settleChanged). Runs as the system. CC0 plus patent grant.
const catalog = ec.resource.script("component://mr-mantle/service/mantle/media/MediaCatalog.js")
const names = ec.resource.script("component://mr-mantle/service/mantle/media/MediaNames.js")
const times = ec.resource.script("component://mr-mantle/service/mantle/media/MediaTimes.js")
const {revisionOf} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaBytes.js")
const {find, rows, rowsIn} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {FILE, SOURCE, LIBRARY, EDITION, FIELDS, apart, digest, join, covers, readIn} = catalog
// that one asks this one for its new files
const grouping = () => ec.resource.script("component://mr-mantle/service/mantle/media/MediaGrouping.js")
const PAGE = 500
// Files that a scan reads itself, to tell an edited photo from another one: for so many, and so long. The rest is for the work on files (MediaDetails.js)
const [MOST_READ, READ_MILLIS] = [50, 60000]
// A file that a scan found and that is part of no item yet
const isBare = row => row.statusId === "MfilPresent" && !row.mediaEditionId && !row.fileRoleEnumId
const bareFiles = (conditions = {}) =>
    find(FILE, {...conditions, statusId: "MfilPresent", mediaEditionId: null, fileRoleEnumId: null})

// Holds the library, so that no two servers settle its new files at once
// isInside: in the caller's transaction, whose own changes it goes by
function holdingLibrary(mediaLibraryId, work, isInside = false) {
    const held = () => {
        find(LIBRARY, {mediaLibraryId}).forNoKeyUpdate(true).one()
        return work()
    }
    return isInside ? held() : apart(held)
}

// The state of a file's place: "gone", "there" or, when the storage cannot tell now, "unknown"
function placesOf(sources, problems, witness) {
    const places = new Map()
    const placeOf = id => {
        if (!places.has(id)) {
            const row = sources.find(source => source.mediaSourceId === id)
            // a file that the scan just saw says that its storage is there
            const there = witness?.mediaSourceId === id ? catalog.fileThere(witness.location) : null
            places.set(id, {...catalog.placeOf(row), there})
        }
        return places.get(id)
    }
    const isThere = place => {
        if (place.there == null)
            place.there = place.isDisk ? hasSome(place) : isAvailable(place) && (!place.isGit || catalog.rootHas(place) === true)
        return place.there
    }
    return row => {
        // another file has its place
        if (!catalog.hasPlace(row)) return "gone"
        const place = placeOf(row.mediaSourceId)
        if (place.source.statusId === "MsoDisconnected") return "gone"
        if (problems.some(problem => covers(problem.path, row.path))) return "unknown"
        const location = join(place.root, row.path)
        if (catalog.fileThere(location)) return "there"
        if (!catalog.isAbsent(location)) return "unknown"
        if (["MfilMissing", "MfilTrashed"].includes(row.statusId)) return "gone"
        return isThere(place) ? "gone" : "unknown"
    }
}
const isAvailable = place => ec.resource.getStorageStatus(place.location).available
// Whether any file that the catalog has in a folder on a disk is there: an empty folder may be a disk that was taken away
function hasSome(place) {
    if (!isAvailable(place)) return false
    const {mediaSourceId, driveId} = place.source
    const some = find(FILE, {mediaSourceId, driveId, statusId: "MfilPresent"}).orderBy("-mediaFileId")
    return Array.from(some.selectField("path").limit(1000).list()).some(row => catalog.fileThere(join(place.root, row.path)))
}

// New files of a source (or those of ids) that are known ones. problems: what the scan could not read, by its path from the drive's top;
// witness: {mediaSourceId, location} of a file that it saw; beat is called now and then, so that a long one is known to go on.
// Answers {movedCount, unclearCount, replacedCount: those that wait in the place of a photo (settleChanged), editionIds: of the files that moved}
function settle(place, {ids = null, problems = [], witness = null, beat = () => {}} = {}) {
    const {mediaSourceId, mediaLibraryId} = place.source
    const out = {movedCount: 0, unclearCount: 0, replacedCount: 0, editionIds: []}
    const sources = rows(SOURCE, {mediaLibraryId})
    const sourceIds = sources.map(row => row.mediaSourceId)
    // with nothing else in the library, nothing moved
    const others = find(FILE).condition("mediaSourceId", "in", sourceIds)
    others.condition(
        ec.entity.conditionFactory.makeCondition(
            ec.entity.conditionFactory.makeCondition("mediaEditionId", "is-not-null", null),
            "or",
            ec.entity.conditionFactory.makeCondition("statusId", "not-equals", "MfilPresent")
        )
    )
    if (!others.selectField("mediaFileId").limit(1).list().length) return out
    const stateOf = placesOf(sources, problems, witness)
    const done = new Set()
    let last = null
    for (;;) {
        const query = bareFiles({mediaSourceId}).orderBy("mediaFileId").limit(PAGE).selectField(FIELDS)
        if (last) query.condition("mediaFileId", "greater", last)
        if (ids) query.condition("mediaFileId", "in", ids)
        const slice = Array.from(query.list())
        if (!slice.length) return out
        last = slice.at(-1).mediaFileId
        beat()
        const asked = slice.filter(row => !done.has(row.mediaFileId) && Number(row.fileSize) > 0)
        const classes = asked.length ? classesOf(place, asked, sourceIds, stateOf) : []
        // nothing is taken for gone when the storage went away while it was asked
        if (classes.length && witness && !catalog.fileThere(witness.location)) throw new Error("The storage went away")
        // what waited, and has nothing left to be, is new
        const settled = new Set(classes.flatMap(({fresh}) => fresh.map(row => row.mediaFileId)))
        const waited = slice.filter(
            row =>
                row.workStepEnumId === "MwsUnclear" &&
                !settled.has(row.mediaFileId) &&
                !done.has(row.mediaFileId) &&
                !isAsked(row, out)
        )
        if (classes.length || waited.length)
            holdingLibrary(mediaLibraryId, () => {
                for (const row of waited) again(row)?.setAll(ANSWERED).update()
                for (const found of classes) settleClass(found, out, done)
            })
        if (slice.length < PAGE) return out
    }
}
const ANSWERED = {workStepEnumId: null, insteadOfFileId: null, nextWorkDate: null, keptDate: null}
// The missing file whose place a new one has, while it is to be said whether that is the same photo (settleChanged), or null
function insteadOf(row) {
    const [known] = row.insteadOfFileId ? rowsIn(FILE, "mediaFileId", [row.insteadOfFileId]) : []
    return known?.statusId === "MfilMissing" && !catalog.hasPlace(known) ? known : null
}
function isAsked(row, out) {
    const isOpen = !!insteadOf(row)
    if (isOpen) out.replacedCount++
    return isOpen
}
// The row as it is now, or null when somebody else had it meanwhile
function again(row) {
    const [now] = rowsIn(FILE, "mediaFileId", [row.mediaFileId])
    return now && isBare(now) ? now : null
}

// The new files of the slice with the known ones that have the same content and are gone, a class for each content: {fresh, gone, unknown}, with the
// new files of that content that are not of the slice too
function classesOf(place, asked, sourceIds, stateOf) {
    const {bySize, isSame} = comparing(place, asked, sourceIds)
    const classes = []
    const taken = new Set()
    for (const row of asked) {
        if (taken.has(row.mediaFileId)) continue
        const {bare = [], known = []} = bySize.get(Number(row.fileSize)) || {}
        if (!known.length) continue
        const alike = known.filter(other => isSame(row, other)).map(other => ({row: other, state: stateOf(other)}))
        const away = alike.filter(({state}) => state !== "there")
        if (!away.length) continue
        const fresh = bare.filter(other => other.mediaFileId === row.mediaFileId || isSame(row, other))
        for (const other of fresh) taken.add(other.mediaFileId)
        classes.push({
            fresh,
            gone: away.filter(({state}) => state === "gone").map(({row}) => row),
            unknown: away.filter(({state}) => state === "unknown").map(({row}) => row)
        })
    }
    return classes
}
// The files of the library that may have the content of these new ones, by their size, and whether two have one content
function comparing(place, asked, sourceIds) {
    const bySize = new Map()
    for (const row of alikeRows(place, asked, sourceIds)) {
        const size = Number(row.fileSize)
        if (!bySize.has(size)) bySize.set(size, {bare: [], known: []})
        bySize.get(size)[isBare(row) ? "bare" : "known"].push(row)
    }
    const quick = new Map()
    // of a storage with its own hashes the quick tag is read once it is needed, to compare with a file of another storage
    const quickTag = row => {
        if (row.quickTag) return row.quickTag
        if (!quick.has(row.mediaFileId)) {
            const location = place.source.mediaSourceId === row.mediaSourceId ? join(place.root, row.path) : null
            quick.set(row.mediaFileId, location ? catalog.quickTagOf(location, Number(row.fileSize)) : null)
        }
        return quick.get(row.mediaFileId)
    }
    const isSame = (left, right) => {
        if (left.contentHash && right.contentHash) return left.contentHash === right.contentHash
        const isGit = row => String(row.contentTag || "").startsWith("git-")
        if (isGit(left) && isGit(right)) return left.contentTag === right.contentTag
        const knownTag = right.quickTag || (isBare(right) ? quickTag(right) : null)
        return !!knownTag && quickTag(left) === knownTag
    }
    return {bySize, isSame}
}

// The files of the library that may have the content of these: by the hashes and tags that they have, and by the size alone of one that has no quick tag yet
function alikeRows(place, asked, sourceIds) {
    const found = new Map()
    const add = (field, values) => {
        const wanted = Array.from(new Set(values.filter(value => value != null && value !== "")))
        for (const part of catalog.slices(wanted))
            for (const row of find(FILE).condition(field, "in", part).selectField(FIELDS).orderByKey().list())
                if (sourceIds.includes(row.mediaSourceId)) found.set(row.mediaFileId, row)
    }
    for (const field of ["quickTag", "contentHash"])
        add(
            field,
            asked.map(row => row[field])
        )
    add("contentTag", asked.map(row => row.contentTag).filter(catalog.namesContent))
    add(
        "fileSize",
        asked.filter(row => !row.quickTag).map(row => Number(row.fileSize))
    )
    return Array.from(found.values())
}

const nameOf = row => names.nameOf(row.path).toLowerCase()
function settleClass({fresh, gone, unknown}, out, done) {
    for (const row of fresh) done.add(row.mediaFileId)
    // as they are now, since they were compared before the library was held
    const stillThere = new Map(
        readIn(
            FILE,
            "mediaFileId",
            gone.map(row => row.mediaFileId)
        ).map(row => [row.mediaFileId, row])
    )
    const isAsRead = row => {
        const now = stillThere.get(row.mediaFileId)
        return !!now && now.path === row.path && now.pathHash === row.pathHash && now.statusId === row.statusId
    }
    let [left, away] = [fresh.map(again).filter(Boolean), gone.filter(isAsRead)]
    const pairs = []
    // the one new file and the one that is gone of a name
    const [mine, theirs] = [left, away].map(list => {
        const byName = new Map()
        for (const row of list) byName.set(nameOf(row), byName.has(nameOf(row)) ? null : row)
        return byName
    })
    for (const [name, row] of mine) if (row && theirs.get(name)) pairs.push([row, theirs.get(name)])
    const paired = new Set(pairs.flat())
    left = left.filter(row => !paired.has(row))
    away = away.filter(row => !paired.has(row))
    if (left.length === 1 && away.length === 1 && !unknown.length) pairs.push([left.pop(), away.pop()])
    for (const [row, known] of pairs) {
        take(known, row)
        out.movedCount++
        if (known.mediaEditionId) out.editionIds.push(known.mediaEditionId)
    }
    // a cover or a subtitle has nothing of a person's to lose
    const isOpen = unknown.length > 0 || away.some(row => !row.fileRoleEnumId || row.fileRoleEnumId === "MfrContent")
    for (const row of left) {
        if (isAsked(row, out)) continue
        const step = isOpen && (away.length || unknown.length) ? "MwsUnclear" : null
        if (step) out.unclearCount++
        if ((row.workStepEnumId || null) !== step) row.setAll({workStepEnumId: step}).update()
    }
}
// Files of items whose place has another content since (MediaCatalog.js takeFiles), once settle has given those that moved theirs. The new content at the path is
// the file's own when it is nobody else's: it was edited in place, and is read again. When it is that of another file that the library knows, there or not, it is
// not this item's to show, and the file is Missing. ids: only these. Answers {changedCount, missingCount, replacedCount}.
//
// isScan: nobody told of the change, so a photo may have been deleted and another one have its name. Where others than who has the library are shown the item, that
// is not guessed: a file of another time than the camera said, or of none, waits as MwsUnclear in no item (insteadOfFileId), and the known one is Missing until
// somebody says which it is (MediaProblems.js). Files and WebDAV tell of a deletion themselves
function settleChanged(place, {ids = null, beat = () => {}, isScan = false} = {}) {
    const {mediaSourceId, mediaLibraryId, driveId} = place.source
    const out = {changedCount: 0, missingCount: 0, replacedCount: 0}
    const reading = {left: MOST_READ, until: Date.now() + READ_MILLIS}
    const isWanted = catalog.wanting(place)
    let sourceIds = null
    let last = null
    for (;;) {
        const query = find(FILE, {driveId, folderHash: null, mediaSourceId, statusId: "MfilPresent"})
        query.condition("mediaEditionId", "is-not-null", null)
        if (last) query.condition("mediaFileId", "greater", last)
        if (ids) query.condition("mediaFileId", "in", ids)
        const slice = Array.from(query.orderBy("mediaFileId").limit(PAGE).selectField(FIELDS).list())
        if (!slice.length) return out
        last = slice.at(-1).mediaFileId
        beat()
        const pathHashes = slice.map(row => digest(row.path))
        const theirs = readIn(FILE, "pathHash", pathHashes, {driveId, mediaSourceId}).filter(isBare)
        sourceIds = sourceIds || rows(SOURCE, {mediaLibraryId}).map(row => row.mediaSourceId)
        const asked = theirs.filter(row => Number(row.fileSize) > 0)
        const {bySize, isSame} = comparing(place, asked, sourceIds)
        const isKnown = row =>
            (bySize.get(Number(row.fileSize))?.known || []).some(
                other => other.fileRoleEnumId === "MfrContent" && isSame(row, other)
            )
        const others = new Set(asked.filter(isKnown).map(row => row.mediaFileId))
        // read before the library is held
        const pairs = isScan
            ? slice
                  .map(known => ({known, row: theirs.find(row => row.path === known.path)}))
                  .filter(({known, row}) => row && known.fileRoleEnumId === "MfrContent" && !others.has(row.mediaFileId))
            : []
        const doubts = doubtsOf(place, pairs, reading, beat)
        holdingLibrary(mediaLibraryId, () => {
            const newAt = new Map(
                readIn(
                    FILE,
                    "mediaFileId",
                    theirs.map(row => row.mediaFileId)
                )
                    .filter(isBare)
                    .map(row => [row.pathHash, row])
            )
            const editionIds = []
            for (const known of readIn(
                FILE,
                "mediaFileId",
                slice.map(row => row.mediaFileId)
            )) {
                if (known.statusId !== "MfilPresent" || catalog.hasPlace(known)) continue
                const row = newAt.get(digest(known.path))
                const isOwn =
                    row && (known.fileRoleEnumId !== "MfrContent" || !(row.workStepEnumId || others.has(row.mediaFileId)))
                const doubt = isOwn ? doubts.get(known.mediaFileId) : null
                if (doubt) {
                    known.setAll({statusId: "MfilMissing", missingDate: catalog.now(), keptDate: null}).update()
                    editionIds.push(known.mediaEditionId)
                    row.setAll({
                        workStepEnumId: "MwsUnclear",
                        insteadOfFileId: known.mediaFileId,
                        nextWorkDate: doubt.isLater || row.contentTag !== doubt.contentTag ? catalog.now() : null,
                        workFailCount: 0
                    }).update()
                    out.replacedCount++
                    continue
                }
                if (isOwn) {
                    newAt.delete(row.pathHash)
                    take(known, row, {isEdit: true})
                    out.changedCount++
                    continue
                }
                known.setAll({statusId: "MfilMissing", missingDate: catalog.now(), keptDate: null}).update()
                editionIds.push(known.mediaEditionId)
                out.missingCount++
                // it was in the library before its folder was left out
                if (row && !isWanted(row.path)) row.delete()
            }
            catalog.settleItems(readIn(EDITION, "mediaEditionId", editionIds).map(edition => edition.mediaItemId))
        })
        if (slice.length < PAGE) return out
    }
}
// Which of the pairs of a known file and the new one in its place are not known to be one photo, by the known file: {isLater: its time is still to be read, contentTag}
function doubtsOf(place, pairs, reading, beat) {
    const found = new Map()
    if (!pairs.length || !["MlkPhotos", "MlkMixed"].includes(place.library.mediaKindEnumId)) return found
    const editions = new Map(
        readIn(
            EDITION,
            "mediaEditionId",
            pairs.map(({known}) => known.mediaEditionId)
        ).map(row => [row.mediaEditionId, row.mediaItemId])
    )
    const shown = catalog.shownBeside(Array.from(editions.values()))
    const items = new Map(readIn(catalog.ITEM, "mediaItemId", Array.from(shown)).map(row => [row.mediaItemId, row]))
    for (const {known, row} of pairs) {
        const item = items.get(editions.get(known.mediaEditionId))
        if (!item || !["MitPhoto", "MitVideo"].includes(item.itemTypeEnumId)) continue
        beat()
        const isSame = times.isSameTaken(place, item, row, () => reading.left-- > 0 && Date.now() < reading.until)
        if (!isSame) found.set(known.mediaFileId, {isLater: isSame == null, contentTag: row.contentTag})
    }
    return found
}
// New files that wait in the place of a photo are that photo, edited: its item has them, with its shares and albums. Answers how many were
function edited(place, files, isInside = false) {
    let count = 0
    holdingLibrary(
        place.source.mediaLibraryId,
        () => {
            for (const file of files) {
                const [row] = rowsIn(FILE, "mediaFileId", [file.mediaFileId])
                const known = row && isBare(row) && row.contentTag === file.contentTag ? insteadOf(row) : null
                if (!known) continue
                take(known, row, {isEdit: true})
                count++
            }
        },
        isInside
    )
    return count
}
// A known file is at the place of a new one: the new row goes, and the known one has its place and content. isEdit: another content than it had, which is read
function take(known, row, {isEdit = false} = {}) {
    const values = {}
    for (const name of [
        "mediaSourceId",
        "driveId",
        "path",
        "contentTag",
        "versionName",
        "fileSize",
        "modifiedDate",
        "contentHash"
    ])
        values[name] = row[name] ?? null
    const same = isEdit ? {} : known
    values.contentHash = values.contentHash || same.contentHash || null
    values.quickTag = row.quickTag || same.quickTag || null
    const wasTrashed = known.statusId === "MfilTrashed"
    row.delete()
    const [kept] = rowsIn(FILE, "mediaFileId", [known.mediaFileId])
    kept.setAll({
        ...values,
        ...catalog.placed(values.path),
        statusId: kept.statusId === "MfilLeftOut" ? "MfilLeftOut" : "MfilPresent",
        missingDate: null,
        trashId: null,
        keptDate: null,
        ...workOf(kept, isEdit)
    }).update()
    const [edition] = kept.mediaEditionId ? rowsIn(EDITION, "mediaEditionId", [kept.mediaEditionId]) : []
    if (!edition) return
    const [item] = readIn(catalog.ITEM, "mediaItemId", [edition.mediaItemId])
    if (item && kept.fileRoleEnumId === "MfrContent") {
        catalog.write(item, {mediaSourceId: kept.mediaSourceId})
        if (revisionOf(known) !== revisionOf(kept)) catalog.forgetPicture([kept.mediaEditionId])
        if (kept.path !== known.path) grouping().nameAgain(kept, known)
    }
    catalog.settleItems([edition.mediaItemId], {isBack: wasTrashed})
}
// Work that waited while the file was not in its place is due
function workOf({fileRoleEnumId, workStepEnumId}, isEdit) {
    if (isEdit) return catalog.withWork(catalog.firstStep(fileRoleEnumId))
    return ["MwsDetails", "MwsPictures"].includes(workStepEnumId) ? {nextWorkDate: catalog.now()} : {}
}

;({settle, settleChanged, insteadOf, edited, ANSWERED, take, bareFiles, isBare, holdingLibrary, placesOf})
