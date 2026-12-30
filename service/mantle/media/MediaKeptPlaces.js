// A person's place in what was removed for good, for a year, so that it is there when the same is added again (mr-home plan/design-media.md §7;
// mantle.media.MediaProgressKept). An edition is told again by its identifier or, with none, by the content of the file that the place is in, and never by its title.
// The record has a digest of that for the one person, and nothing that says what it was: no words, no names and no ids. MediaCatalog.js keeps a place as the rows go, and
// the person's next opening takes it over (open#MediaProgress), which asks first whether they see the edition. CC0 plus patent grant.
const {find, text, toMillis, unique, json} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {M, FILE, readIn} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaCatalog.js")
const [PROGRESS, KEPT] = [M + "MediaProgress", M + "MediaProgressKept"]
const KEPT_DAYS = 365
// as they are in the place, and nothing else of it
const FIELDS =
    "locatorTypeEnumId,offsetMs,fraction,stateEnumId,playbackRate,savedDate,startedDate,finishedDate,finishedCount".split(",")

// A write of a row of what a person did, by a service that asked whose it is: its values. An error of the database names the row's keys, by which the log would say who read
// what, so it is told without them
function put(work, entityName, values) {
    const isDisabled = ec.artifactExecution.disableAuthz()
    try {
        const row = ec.entity.makeValue(entityName).setAll(values)
        if (!row.containsPrimaryKey()) row.setSequencedIdPrimary()
        row[work]()
        return row.getMap()
    } catch {
        throw new Error("What a person did in Media was not written: " + work + " " + entityName)
    } finally {
        if (!isDisabled) ec.artifactExecution.enableAuthz()
    }
}
const digestOf = (userId, kind, value) => (value ? ec.resource.digestText([userId, kind, value].join("\n")) : null)
// An ISBN, a UUID or the like, however it is written: a word or a short number is none
function identifierOf({identifier, editionTypeEnumId}) {
    const plain = text(identifier)
        .toLowerCase()
        .replace(/^(urn:)?(isbn|uuid|doi)?[\s:]*/, "")
        .replace(/[^\p{L}\p{N}]/gu, "")
    return plain.length >= 8 && /\d/.test(plain) ? editionTypeEnumId + " " + plain : null
}
const byContent = (userId, file) => digestOf(userId, "content", file?.quickTag || file?.contentHash)
const contentFiles = editions =>
    readIn(
        FILE,
        "mediaEditionId",
        editions.map(edition => edition.mediaEditionId),
        {fileRoleEnumId: "MfrContent"}
    ).sort((left, right) => (Number(left.partNum) || 0) - (Number(right.partNum) || 0))
// A CFI without what it says in brackets, which are names in the book, and a page as it is
function bareLocator(value) {
    const {cfi, page, top} = json(value) || {}
    if (cfi) return JSON.stringify({cfi: cfi.replace(/\[(\^.|[^\]^])*\]/g, "")})
    return page ? JSON.stringify({page, top}) : null
}

// Before the rows of these editions go; or of files alone that go while their editions stay, as of an audiobook that is deleted part by part: the places in those
function keep(editions, fileIds = null) {
    const byId = new Map(editions.map(edition => [edition.mediaEditionId, edition]))
    const places = readIn(PROGRESS, "mediaEditionId", Array.from(byId.keys())).filter(
        row => row.progressRevision && (!fileIds || fileIds.includes(row.mediaFileId))
    )
    if (!places.length) return
    const files = contentFiles(editions)
    for (const row of places) {
        const {userId, mediaEditionId, mediaFileId} = row
        const edition = byId.get(mediaEditionId)
        const file = files.find(one => (mediaFileId ? one.mediaFileId === mediaFileId : one.mediaEditionId === mediaEditionId))
        // the part went before, and the place was kept then
        if (mediaFileId && !file) continue
        const editionDigest = digestOf(userId, "identifier", identifierOf(edition)) || byContent(userId, file)
        if (!editionDigest) continue
        const key = {userId, editionDigest}
        const there = find(KEPT, key).one()
        if (there && toMillis(there.savedDate) > toMillis(row.savedDate)) continue
        put("store", KEPT, {
            ...key,
            ...Object.fromEntries(FIELDS.map(field => [field, row[field] ?? null])),
            locator: bareLocator(row.locator),
            partNum: file?.partNum ?? null,
            structureDigest: digestOf(userId, "structure", row.structureTag),
            fromDigest: digestOf(userId, "edition", mediaEditionId),
            keptDate: ec.user.nowTimestamp
        })
    }
}

// The user's kept places that tell this edition, the last first
function keptOf(edition, files) {
    const {userId} = ec.user
    const digests = [digestOf(userId, "identifier", identifierOf(edition)), ...files.map(file => byContent(userId, file))]
    return readIn(KEPT, "editionDigest", unique(digests), {userId}).sort(
        (left, right) => toMillis(right.savedDate) - toMillis(left.savedDate)
    )
}
const has = ({edition}) => keptOf(edition, contentFiles([edition])).length > 0
// The values for the user's place in an edition that they see and have none in (has), or null where it was forgotten just now. What was kept is gone with it
function take({edition, locators}) {
    const {userId} = ec.user
    const files = contentFiles([edition])
    const kept = keptOf(edition, files)
    if (!kept.length) return null
    const [row] = kept
    const values = Object.fromEntries(FIELDS.map(field => [field, row[field] ?? null]))
    const isTime = row.locatorTypeEnumId === "MlocTime"
    const file = isTime
        ? files.find(one => byContent(userId, one) === row.editionDigest) ||
          files.find(one => Number(one.partNum) === Number(row.partNum))
        : null
    const isThere = locators.includes(row.locatorTypeEnumId) && (!isTime || !!file)
    const isSame = row.structureDigest === digestOf(userId, "structure", edition.structureTag)
    for (const {editionDigest} of kept) find(KEPT, {userId, editionDigest}).deleteAll()
    return {
        ...values,
        ...(isThere ? {locator: row.locator, mediaFileId: file?.mediaFileId ?? null} : {locatorTypeEnumId: null, offsetMs: null}),
        // another than the edition's says that the content is not as it was
        structureTag: isSame ? edition.structureTag : row.structureDigest
    }
}
// forget#MediaProgress: also of its parts that went before
function forget(edition) {
    const {userId} = ec.user
    for (const {editionDigest} of keptOf(edition, contentFiles([edition]))) find(KEPT, {userId, editionDigest}).deleteAll()
    find(KEPT, {userId, fromDigest: digestOf(userId, "edition", edition.mediaEditionId)}).deleteAll()
}
// Nightly (clean#MediaCatalog)
const clean = () =>
    find(KEPT)
        .condition("keptDate", "less", new Date(Date.now() - KEPT_DAYS * 86400000))
        .deleteAll()

;({put, keep, has, take, forget, clean, KEPT})
