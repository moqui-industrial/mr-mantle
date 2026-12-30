// Where a person is in a video, a book or an audiobook (mr-home plan/design-media.md §7; MediaProgressServices.xml). A photo, a song and an album have no place. It is the
// person's alone: every service here answers and changes the rows of the current user, whoever manages the library or the household, and tells nothing
// to an agent that works for them, or to one that reads a page as them. Nothing of it goes in a log.
//
// Two devices do not overwrite each other. A device says which revision of the place it last read or wrote, and a save of another device since then is not
// taken: it is kept as that device's place and offered once (offer). No clock and no "further on" decides it, as people go back. savedAt is the clock of the
// one device alone, whose posts may come twice or out of order.
//
// While the person sees the item no more its place stays, and is told in no answer. What is removed for good leaves it for a year (MediaKeptPlaces.js). CC0 plus patent grant.
const {find, text, toMillis, unique, yes, json} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {denied, given} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const media = ec.resource.script("component://mr-mantle/service/mantle/media/MediaAccess.js")
const scope = ec.resource.script("component://mr-mantle/service/mantle/media/MediaScope.js")
const {M, ITEM, EDITION, FILE, readIn} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaCatalog.js")
const {revisionOf} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaBytes.js")
const keptPlaces = ec.resource.script("component://mr-mantle/service/mantle/media/MediaKeptPlaces.js")
const {put} = keptPlaces
const {clip} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaNames.js")
const [PROGRESS, DEVICE] = [M + "MediaProgress", M + "MediaProgressDevice"]
// when the user last forgot a place, by the server's clock and of nothing by name
const FORGOTTEN = "mantle.media.forgottenAt"
const [GOING, FINISHED] = ["MpsInProgress", "MpsFinished"]
const [CFI, PAGE, TIME] = ["MlocCfi", "MlocPage", "MlocTime"]
const LOCATORS = {MetEpub: [CFI, PAGE], MetPdf: [PAGE], MetAudiobook: [TIME]}
// a video is watched when this much of it was
const WATCHED = 0.95
// two places this near are one, for who is asked where to go on
const NEAR_MS = 10000
const MOST_ITEMS = 1000
const PLACE_FIELDS = [
    "locatorTypeEnumId",
    "locator",
    "mediaFileId",
    "offsetMs",
    "fraction",
    "quoteText",
    "chapterTitle",
    "structureTag"
]
const L = words => ec.l10n.localize(words)
const missing = () => denied("RECORD_UNAVAILABLE", L("That is not available"))
const number = value => (value == null || value === "" || !Number.isFinite(Number(value)) ? null : Number(value))

// ----- whose, and of what -----
// The user when it is they who ask, and no agent for them: null else
const mine = () => (ec.user.agentAtWork || ec.screen.isAgentRender() ? null : ec.user.userId || null)
const mineOnly = () => mine() || missing()
const locatorsOf = (edition, item) =>
    item.itemTypeEnumId === "MitVideo"
        ? [TIME]
        : item.itemTypeEnumId === "MitBook"
          ? LOCATORS[edition.editionTypeEnumId] || []
          : []
// The editions of these ids that the user sees and that a place can be in: a map of {edition, item, locators}
function editionsFor(mediaEditionIds) {
    const ask = media.reader()
    const editions = ask ? readIn(EDITION, "mediaEditionId", unique(mediaEditionIds)) : []
    const items = readIn(
        ITEM,
        "mediaItemId",
        editions.map(edition => edition.mediaItemId)
    )
    const grants = items.length ? ask.items(items) : new Map()
    const seen = new Map(
        items
            .filter(item => !item.removedDate && grants.get(item.mediaItemId).level >= media.VIEW)
            .map(item => [item.mediaItemId, item])
    )
    const found = editions
        .filter(edition => seen.has(edition.mediaItemId))
        .map(edition => ({edition, item: seen.get(edition.mediaItemId)}))
        .map(row => ({...row, locators: locatorsOf(row.edition, row.item)}))
        .filter(row => row.locators.length)
    return new Map(found.map(row => [row.edition.mediaEditionId, row]))
}
// Of a video the main version, whichever plays: they are as long as each other, and have one place
function placedIn(mediaItemId) {
    const editions = readIn(EDITION, "mediaItemId", [mediaItemId])
    const bySequence = (left, right) => (number(left.sequenceNum) || 0) - (number(right.sequenceNum) || 0)
    const isMain = edition => edition.editionTypeEnumId === "MetOriginal"
    const edition = editions.find(isMain) || editions.sort(bySequence)[0] || missing()
    const {mediaEditionId} = edition
    const [file] = readIn(FILE, "mediaEditionId", [mediaEditionId], {fileRoleEnumId: "MfrContent"})
    return {mediaEditionId, mediaFileId: file?.mediaFileId ?? null}
}
// One of them, by its id or by one of its files, and of a video by its item
function editionFor({mediaItemId, ...ids}) {
    const {mediaEditionId, mediaFileId} = text(mediaItemId) ? placedIn(text(mediaItemId)) : ids
    const [file] = text(mediaFileId) ? readIn(FILE, "mediaFileId", [text(mediaFileId)], {fileRoleEnumId: "MfrContent"}) : []
    const id = text(mediaEditionId) || file?.mediaEditionId
    const found = id ? editionsFor([id]).get(id) : null
    if (!found || (text(mediaFileId) && file?.mediaEditionId !== id)) missing()
    return {...found, file}
}

// ----- a place -----
const unknown = () => denied("PLACE_UNKNOWN", L("That is no place in it"))
// The fields of a place as they are kept, from what a device says of it
function placeFrom(parameters, {edition, item, locators, file}) {
    const offsetMs = number(parameters.offsetMs)
    const locator = parameters.locator || {}
    const page = number(locator.page)
    const cfi = text(locator.cfi)
    const values = {locator: null, mediaFileId: null, offsetMs: null}
    if (locators.includes(TIME)) {
        if (!file || offsetMs == null || offsetMs < 0) unknown()
        Object.assign(values, {locatorTypeEnumId: TIME, mediaFileId: file.mediaFileId, offsetMs: Math.round(offsetMs)})
    } else if (cfi && locators.includes(CFI)) {
        if (!/^epubcfi\(.+\)$/.test(cfi) || cfi.length > 4000) unknown()
        const memberPath = text(locator.memberPath).slice(0, 1000) || null
        Object.assign(values, {locatorTypeEnumId: CFI, locator: JSON.stringify({cfi, memberPath})})
    } else {
        if (!Number.isInteger(page) || page < 1) unknown()
        const top = Math.min(1, Math.max(0, number(locator.top) || 0))
        Object.assign(values, {locatorTypeEnumId: PAGE, locator: JSON.stringify({page, top})})
    }
    const length = number(edition.durationMs ?? (edition.editionTypeEnumId === "MetAudiobook" ? null : item?.durationMs))
    // of a video the server knows itself, and of an audiobook in parts the device
    const isWhole = values.offsetMs != null && length > 0 && edition.editionTypeEnumId !== "MetAudiobook"
    const share = isWhole ? values.offsetMs / length : number(parameters.fraction)
    return {
        ...values,
        fraction: share == null ? null : Math.min(1, Math.max(0, share)),
        quoteText: clip(parameters.quoteText, 80),
        chapterTitle: clip(parameters.chapterTitle),
        structureTag: clip(parameters.structureTag) || edition.structureTag || null
    }
}
// A row of a place as it is told to its person
const shownPlace = (row, {edition}) => ({
    mediaEditionId: edition.mediaEditionId,
    locatorTypeEnumId: row.locatorTypeEnumId ?? null,
    locator: json(row.locator),
    mediaFileId: row.mediaFileId ?? null,
    offsetMs: number(row.offsetMs),
    fraction: number(row.fraction),
    quoteText: row.quoteText ?? null,
    chapterTitle: row.chapterTitle ?? null,
    structureTag: row.structureTag ?? null,
    // the content is another now: the text there, or the same part, is to be looked for
    isChanged: !!row.structureTag && !!edition.structureTag && row.structureTag !== edition.structureTag,
    deviceName: row.deviceName ?? null,
    savedDate: row.savedDate ?? null
})
const shownProgress = (row, found) => ({
    ...shownPlace(row, found),
    hasPlace: !!row.locatorTypeEnumId,
    stateEnumId: row.stateEnumId ?? null,
    playbackRate: number(row.playbackRate),
    subtitleChoice: row.subtitleChoice ?? null,
    revision: number(row.progressRevision) || 0,
    startedDate: row.startedDate ?? null,
    finishedDate: row.finishedDate ?? null,
    finishedCount: number(row.finishedCount) || 0
})
// The chapter that a time in a part is in: {chapterNum, chapterTitle}, by the order of the parts
function withChapter(place, {edition}) {
    if (place?.locatorTypeEnumId !== TIME) return place
    const chapters = readIn(M + "MediaChapter", "mediaEditionId", [edition.mediaEditionId])
    const files = readIn(FILE, "mediaEditionId", [edition.mediaEditionId], {fileRoleEnumId: "MfrContent"})
    const partOf = new Map(files.map(file => [file.mediaFileId, number(file.partNum) || 0]))
    const keyOf = (mediaFileId, millis) => [partOf.get(mediaFileId) || 0, Number(millis) || 0]
    const compare = ([part, start], [otherPart, otherStart]) => part - otherPart || start - otherStart
    const starts = chapters.map(row => ({title: row.title, key: keyOf(row.mediaFileId, row.startMs)}))
    starts.sort((left, right) => compare(left.key, right.key))
    const here = keyOf(place.mediaFileId, place.offsetMs)
    const index = starts.findLastIndex(({key}) => compare(key, here) <= 0)
    return index < 0 ? place : {...place, chapterNum: index + 1, chapterTitle: starts[index].title ?? null}
}

// ----- save#MediaProgress -----
const keyOf = mediaEditionId => ({userId: ec.user.userId, mediaEditionId})
const rowOf = mediaEditionId => find(PROGRESS, keyOf(mediaEditionId)).one()
// The row, which is this save's until it ends. Two devices that begin at once make one: there is no row yet to wait for, so the second waits for the account
function locked(mediaEditionId) {
    const read = () => find(PROGRESS, keyOf(mediaEditionId)).forUpdate(true).one()
    const row = read()
    if (row) return row
    find("moqui.security.UserAccount", {userId: ec.user.userId}).selectField("userId").forNoKeyUpdate(true).one()
    const made = read()
    if (made) return made
    put("create", PROGRESS, keyOf(mediaEditionId))
    return read()
}
const write = values => put("update", PROGRESS, values)
// The next revision of a row. The first is the server's time in milliseconds, which is above all that a forgotten place of the edition had
const nextOf = row => {
    const revision = number(row.progressRevision)
    if (revision) return {progressRevision: revision + 1}
    const first = Date.now()
    return {progressRevision: first, firstRevision: first}
}
// Whether what waited on a device is of before the user forgot: it went on from a place that is no more, or there was none as its page was opened (revision, below), and the
// user forgot something since. When it was made is known by the device's clock alone, which may be wrong, so one of after that from a page of before it is not taken either
function isForgotten(row, base) {
    if (base > 0) return !row?.progressRevision || base < number(row.firstRevision)
    const forgottenAt = number(ec.user.getPreference(FORGOTTEN))
    return forgottenAt != null && -base <= forgottenAt
}
const nowForgotten = () => ec.user.setPreference(FORGOTTEN, String(Date.now()))
const deviceOf = ({deviceKey}) => text(deviceKey).slice(0, 100) || denied("DEVICE_REQUIRED", L("Say which device this is"))
// The name that a device has among those that sign in by themselves, else what the app calls itself; a browser has none
function deviceNameOf({deviceName}) {
    const {loginKeyKind, loginKeyId: loginKey} = ec.user
    const row = loginKeyKind === "device" && loginKey ? find("moqui.security.UserLoginKey", {loginKey}).one() : null
    return clip(row?.deviceName || deviceName, 100)
}
// What a save makes of the state: {stateEnumId, startedDate, finishedDate, finishedCount}. Finished stays until restart#MediaProgress
function stateAfter(row, isEnd) {
    const savedDate = ec.user.nowTimestamp
    const values = {startedDate: row.startedDate || savedDate, stateEnumId: row.stateEnumId === FINISHED ? FINISHED : GOING}
    if (!isEnd || values.stateEnumId === FINISHED) return values
    return {...values, stateEnumId: FINISHED, finishedDate: savedDate, finishedCount: (number(row.finishedCount) || 0) + 1}
}
// Of a book in several parts the end of the last one alone
function isLastPart({file}) {
    if (!file || file.partNum == null) return true
    const later = ec.entity.conditionFactory.makeCondition("partNum", "greater", file.partNum)
    const {mediaEditionId} = file
    return !find(FILE, {mediaEditionId, fileRoleEnumId: "MfrContent"}).condition(later).limit(1).list().length
}
function save(parameters) {
    mineOnly()
    const found = editionFor(parameters)
    const {mediaEditionId} = found.edition
    const place = placeFrom(parameters, found)
    const deviceKey = deviceOf(parameters)
    const base = number(parameters.baseRevision)
    const savedAt = number(parameters.savedAt) ?? Date.now()
    const isLate = yes(parameters.isLate)
    if (isLate && isForgotten(rowOf(mediaEditionId), base)) return {isTaken: false}
    const row = locked(mediaEditionId)
    const revision = number(row.progressRevision) || 0
    const isCurrent = revision === 0 || base === revision
    const isSame = row.savedByDevice === deviceKey
    if (!isCurrent) {
        const lastAt = isSame ? number(row.savedMillis) : row.priorDevice === deviceKey ? number(row.priorMillis) : null
        // sent twice, or after a later one of the same device. One that is made just now and says an earlier time is of a clock that was set right
        if (lastAt != null && (savedAt === lastAt || (isLate && savedAt < lastAt)))
            return isSame ? {isTaken: false, revision} : {isTaken: false}
        if (!isSame || savedAt < lastAt)
            return keepApart({row, found, place, deviceKey, isAsked: yes(parameters.isMoved) && !isLate, parameters})
    }
    const isEnd =
        (yes(parameters.isEnd) && isLastPart(found)) || (found.item.itemTypeEnumId === "MitVideo" && place.fraction >= WATCHED)
    const next = nextOf(row)
    const values = {
        ...keyOf(mediaEditionId),
        ...place,
        ...stateAfter(row, isEnd),
        ...next,
        savedByDevice: deviceKey,
        deviceName: deviceNameOf(parameters),
        savedMillis: savedAt,
        savedDate: ec.user.nowTimestamp
    }
    const rate = number(parameters.playbackRate)
    if (rate > 0) values.playbackRate = Math.min(3, Math.max(0.5, rate))
    if (given(parameters, "subtitleChoice")) values.subtitleChoice = clip(parameters.subtitleChoice, 60)
    if (!isSame && row.savedByDevice) Object.assign(values, {priorDevice: row.savedByDevice, priorMillis: row.savedMillis})
    write(values)
    // where this device was has no use any more, as it goes on from here
    if (row.hasDevicePlace === "Y") find(DEVICE, {...keyOf(mediaEditionId), deviceKey}).deleteAll()
    return {isTaken: true, revision: next.progressRevision}
}
// Another device was elsewhere since: what this one says is its own place, and the answer has the other. isAsked: the person went there just now, so they say which it is
function keepApart({row, found, place, deviceKey, isAsked, parameters}) {
    const key = keyOf(found.edition.mediaEditionId)
    put("store", DEVICE, {
        ...key,
        deviceKey,
        deviceName: deviceNameOf(parameters),
        ...place,
        savedDate: ec.user.nowTimestamp
    })
    if (row.hasDevicePlace !== "Y") write({...key, hasDevicePlace: "Y"})
    return {isTaken: false, isAsked, revision: number(row.progressRevision), place: withChapter(shownPlace(row, found), found)}
}

// ----- get#MediaProgress, get#MediaProgressList -----
// Of an edition with no place the revision is the server's time below zero, which a device sends back: so a save says since when it knew of none
function get(parameters) {
    if (!mine()) return {progress: null, revision: 0}
    const found = editionFor(parameters)
    const row = rowOf(found.edition.mediaEditionId)
    const progress = row?.progressRevision ? withChapter(shownProgress(row, found), found) : null
    return {progress, revision: progress?.revision || -Date.now()}
}
// open#MediaProgress: the same as something is opened, with the place of before it was removed for good and added again
function open(parameters) {
    if (!mine()) return get(parameters)
    const found = editionFor(parameters)
    const {mediaEditionId} = found.edition
    const isNew = !rowOf(mediaEditionId)?.progressRevision && keptPlaces.has(found)
    // of two pages that open it at once the second finds the place there
    const kept = isNew && !locked(mediaEditionId).progressRevision ? keptPlaces.take(found) : null
    if (kept) write({...keyOf(mediaEditionId), ...kept, ...nextOf({})})
    return get(parameters)
}
function list({mediaEditionIdList}) {
    const ids = unique(Array.from(mediaEditionIdList || [], text))
    if (ids.length > MOST_ITEMS) denied("TOO_MANY", ec.resource.expand(L("Choose ${count} at the most"), "", {count: MOST_ITEMS}))
    const userId = mine()
    const rows = userId ? readIn(PROGRESS, "mediaEditionId", ids, {userId}).filter(row => row.progressRevision) : []
    const found = editionsFor(rows.map(row => row.mediaEditionId))
    return {
        progressList: rows
            .filter(row => found.has(row.mediaEditionId))
            .map(row => shownProgress(row, found.get(row.mediaEditionId)))
    }
}

// ----- find#MediaToContinue -----
// What the user began and did not finish, the last first, of what they see now: the rule is in the find, so nothing says that there was more
function going({itemTypeEnumIdList, editionTypeEnumIdList, count}) {
    const userId = mine()
    const ask = userId ? media.reader() : null
    if (!ask) return {goingList: []}
    const factory = ec.entity.conditionFactory
    const closed = Array.from(ask.libraries().values(), ({row}) => row)
        .filter(row => row.closedDate)
        .map(row => row.mediaLibraryId)
    const some = (field, ids) => (ids ? [factory.makeCondition(field, "in", Array.from(ids))] : [])
    const ofItem = [
        scope.condition("MediaItem", ask),
        factory.makeCondition("removedDate", "is-null", null),
        // a book that is music now keeps its places for the undo (MediaAudiobookTurns.js)
        factory.makeCondition("itemTypeEnumId", "not-in", ["MitMusicAlbum", "MitTrack"]),
        ...some("itemTypeEnumId", itemTypeEnumIdList),
        ...(closed.length ? [factory.makeCondition("mediaLibraryId", "not-in", closed)] : [])
    ]
    const ofEdition = [
        factory.makeConditionExists(ITEM, {mediaItemId: "mediaItemId"}, factory.makeCondition(ofItem, "and")),
        ...some("editionTypeEnumId", editionTypeEnumIdList)
    ]
    const query = find(PROGRESS, {userId, stateEnumId: GOING}).condition(
        factory.makeConditionExists(EDITION, {mediaEditionId: "mediaEditionId"}, factory.makeCondition(ofEdition, "and"))
    )
    const rows = Array.from(
        query
            .orderBy("-savedDate,mediaEditionId")
            .limit(Math.min(100, Math.max(1, Math.floor(number(count) || 12))))
            .list()
    )
    const found = editionsFor(rows.map(row => row.mediaEditionId))
    const shown = rows.filter(row => found.has(row.mediaEditionId))
    const covers = new Map(
        readIn(
            FILE,
            "mediaFileId",
            shown.map(row => found.get(row.mediaEditionId).item.coverFileId)
        ).map(file => [file.mediaFileId, {mediaFileId: file.mediaFileId, revision: revisionOf(file)}])
    )
    return {
        goingList: shown.map(row => {
            const {edition, item} = found.get(row.mediaEditionId)
            return {
                ...shownProgress(row, found.get(row.mediaEditionId)),
                mediaItemId: item.mediaItemId,
                title: item.title ?? null,
                itemTypeEnumId: item.itemTypeEnumId,
                editionTypeEnumId: edition.editionTypeEnumId,
                durationMs: number(edition.durationMs ?? item.durationMs),
                placeholder: item.placeholder ?? null,
                coverFile: covers.get(item.coverFileId) || null
            }
        })
    }
}

// ----- offer#DevicePlace -----
const isNear = (left, right) =>
    left.locatorTypeEnumId === right.locatorTypeEnumId &&
    left.mediaFileId === right.mediaFileId &&
    (left.locatorTypeEnumId === TIME
        ? Math.abs(Number(left.offsetMs) - Number(right.offsetMs)) < NEAR_MS
        : left.locator === right.locator)
// The last place of a device that was not taken, once: it is forgotten with this answer, and older ones with it
function offer(parameters) {
    mineOnly()
    const found = editionFor(parameters)
    const {mediaEditionId} = found.edition
    const progress = rowOf(mediaEditionId)
    if (progress?.hasDevicePlace !== "Y") return {place: null}
    const rows = Array.from(find(DEVICE, keyOf(mediaEditionId)).orderBy("-savedDate,deviceKey").list())
    find(DEVICE, keyOf(mediaEditionId)).deleteAll()
    write({...keyOf(mediaEditionId), hasDevicePlace: "N"})
    const row = rows.find(row => !isNear(row, progress))
    if (!row) return {place: null}
    const isThisDevice = row.deviceKey === text(parameters.deviceKey)
    return {place: {...withChapter(shownPlace(row, found), found), isThisDevice}}
}

// ----- finish, read again, forget -----
// By hand: finished, or begun anew with no place. The device that does it goes on with the new revision
function settle(parameters, changesOf) {
    mineOnly()
    const {mediaEditionId} = editionFor(parameters).edition
    const row = locked(mediaEditionId)
    const next = nextOf(row)
    write({
        ...keyOf(mediaEditionId),
        ...changesOf(row),
        ...next,
        savedByDevice: text(parameters.deviceKey).slice(0, 100) || null,
        deviceName: deviceNameOf(parameters),
        savedMillis: number(parameters.savedAt) ?? Date.now(),
        savedDate: ec.user.nowTimestamp
    })
    return {revision: next.progressRevision}
}
const finish = parameters => settle(parameters, row => stateAfter(row, true))
const restart = parameters =>
    settle(parameters, () => ({
        ...Object.fromEntries(PLACE_FIELDS.map(field => [field, null])),
        fraction: 0,
        stateEnumId: GOING,
        startedDate: ec.user.nowTimestamp
    }))
function forget(parameters) {
    mineOnly()
    const {edition} = editionFor(parameters)
    for (const entityName of [DEVICE, PROGRESS]) find(entityName, keyOf(edition.mediaEditionId)).deleteAll()
    keptPlaces.forget(edition)
    nowForgotten()
}

;({
    save,
    get,
    open,
    list,
    going,
    offer,
    finish,
    restart,
    forget,
    nowForgotten,
    mine,
    mineOnly,
    missing,
    editionFor,
    editionsFor,
    placeFrom,
    shownPlace,
    shownProgress,
    PLACE_FIELDS,
    PROGRESS,
    DEVICE
})
