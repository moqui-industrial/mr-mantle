// What a person marked and noted in books and audiobooks, and all that Media keeps of what they read, heard and watched, to forget it or to take it along (mr-home
// plan/design-media.md §3, §7; MediaProgressServices.xml). A highlight is a bookmark with a color. The rows are the current user's alone, by the rules of MediaProgress.js, and are
// told while they see the book. CC0 plus patent grant.
const {find, text, rowsIn, unique, yes} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {denied, given} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const keptPlaces = ec.resource.script("component://mr-mantle/service/mantle/media/MediaKeptPlaces.js")
const {put} = keptPlaces
const {clip} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaNames.js")
const {
    mine,
    mineOnly,
    missing,
    nowForgotten,
    editionFor,
    editionsFor,
    placeFrom,
    shownPlace,
    shownProgress,
    PLACE_FIELDS,
    PROGRESS,
    DEVICE
} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaProgress.js")
const [BOOKMARK, MARK] = ["mantle.media.MediaBookmark", "mantle.media.MediaItemUser"]
const [MOST_QUOTE, MOST_NOTE, MOST_SHOWN, MOST_WAS] = [4000, 20000, 5000, 20]
const KEPT_DAYS = 1
const NO_PLACE = Object.fromEntries(PLACE_FIELDS.map(field => [field, null]))
const L = words => ec.l10n.localize(words)

const shown = (row, found) => ({
    mediaBookmarkId: row.mediaBookmarkId,
    ...shownPlace(row, found),
    noteText: row.noteText ?? null,
    color: row.color ?? null,
    createdDate: row.createdDate ?? null,
    changedDate: row.changedDate ?? null
})
// A note as it was written, with its lines
function noteFrom(value) {
    const note = text(value)
    if (note.length > MOST_NOTE) denied("NOTE_LONG", L("That note is too long"))
    return note || null
}
// Those in an audiobook with their time in all of it, and the chapter there
function inWhole(marks) {
    const timed = marks.filter(row => row.offsetMs != null)
    if (!timed.length) return marks
    const {timesIn} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaAudiobooks.js")
    const timeOf = new Map(unique(timed.map(row => row.mediaEditionId)).map(id => [id, timesIn(id)]))
    return marks.map(row => (row.offsetMs == null ? row : {...row, ...timeOf.get(row.mediaEditionId)(row)}))
}
const quoteFrom = value => clip(value, MOST_QUOTE)

// find#MediaBookmarks
function list(parameters) {
    if (!mine()) return {bookmarkList: []}
    const found = editionFor(parameters)
    const {mediaEditionId} = found.edition
    const rows = find(BOOKMARK, {userId: ec.user.userId, mediaEditionId, removedDate: null})
        .orderBy("fraction,createdDate,mediaBookmarkId")
        .limit(MOST_SHOWN)
        .list()
    return {bookmarkList: inWhole(Array.from(rows, row => shown(row, found)))}
}
// The user's own, by its id or by the device's own key of it
function own({mediaBookmarkId, clientRef}) {
    const by = text(mediaBookmarkId) ? {mediaBookmarkId: text(mediaBookmarkId)} : {clientRef: text(clientRef)}
    const row = Object.values(by)[0]
        ? find(BOOKMARK, {...by, userId: ec.user.userId})
              .forUpdate(true)
              .one()
        : null
    // of a find by its key what else is in the map is left out
    return row?.userId === ec.user.userId ? row : null
}
// What the device knew the note and the color of a mark as (wasList): the first is what the person saw, and those after it what the device sent since without an answer
function knownOf({wasList}) {
    const as = {noteText: value => text(value) || null, color: value => clip(value, 40)}
    return Array.from(wasList || [])
        .slice(0, MOST_WAS)
        .map(one => Object.fromEntries(Object.keys(as).flatMap(name => (one[name] === undefined ? [] : [[name, as[name](one[name])]]))))
}
// save#MediaBookmark: a new one by the device's clientRef, which sent again is the same one, or a change of its note, color or words. The row is locked: where its note or color is
// neither what the device knew nor what is sent, somebody changed it elsewhere, and nothing is replaced
function save(parameters) {
    mineOnly()
    const row = own(parameters)
    if (!row && text(parameters.mediaBookmarkId)) missing()
    const changedDate = ec.user.nowTimestamp
    if (row) {
        const {edition} = editionFor({mediaEditionId: row.mediaEditionId})
        const said = {noteText: noteFrom, color: value => clip(value, 40), quoteText: quoteFrom}
        const values = Object.fromEntries(
            Object.entries(said)
                .filter(([name]) => given(parameters, name))
                .map(([name, from]) => [name, from(parameters[name])])
        )
        const known = knownOf(parameters)
        const now = {noteText: row.noteText ?? null, color: row.color ?? null}
        const others = Object.keys(now).filter(name => name in values && values[name] !== now[name] && !known.some(was => was[name] === now[name]))
        const isRemoved = !!row.removedDate
        const isChangedElsewhere = !isRemoved && others.some(name => values[name] !== known[0]?.[name])
        // what the person left as it was stays as it is now
        for (const name of others) delete values[name]
        const isChanged = Object.entries(values).some(([name, value]) => (row[name] ?? null) !== value)
        const isSaved = !isRemoved && !isChangedElsewhere
        if (isSaved && isChanged) put("update", BOOKMARK, {mediaBookmarkId: row.mediaBookmarkId, ...values, changedDate})
        return {
            mediaBookmarkId: row.mediaBookmarkId,
            mediaEditionId: edition.mediaEditionId,
            isRemoved,
            isChangedElsewhere,
            ...now,
            ...(isSaved ? values : {})
        }
    }
    const clientRef = text(parameters.clientRef).slice(0, 100) || denied("REF_REQUIRED", L("Say which bookmark this is"))
    const found = editionFor(parameters)
    if (found.item.itemTypeEnumId !== "MitBook") missing()
    const {mediaBookmarkId, noteText, color} = put("create", BOOKMARK, {
        ...placeFrom(parameters, found),
        quoteText: quoteFrom(parameters.quoteText),
        userId: ec.user.userId,
        mediaEditionId: found.edition.mediaEditionId,
        noteText: noteFrom(parameters.noteText),
        color: clip(parameters.color, 40),
        clientRef,
        createdDate: changedDate,
        changedDate
    })
    const now = {noteText: noteText ?? null, color: color ?? null}
    return {mediaBookmarkId, mediaEditionId: found.edition.mediaEditionId, isRemoved: false, isChangedElsewhere: false, ...now}
}
// remove#MediaBookmark: gone for the person, and for a day there to have back (isBack), so that a send that comes late does not make it anew. With wasList not one whose note was changed elsewhere
function remove(parameters) {
    mineOnly()
    const row = own(parameters)
    // one that was never sent, or is long gone
    if (!row) return {isChangedElsewhere: false}
    const known = knownOf(parameters)
    const now = {noteText: row.noteText ?? null, color: row.color ?? null}
    if (known.length && !row.removedDate && now.noteText && !known.some(was => was.noteText === now.noteText)) return {isChangedElsewhere: true, ...now}
    const removedDate = yes(parameters.isBack) ? null : row.removedDate || ec.user.nowTimestamp
    put("update", BOOKMARK, {mediaBookmarkId: row.mediaBookmarkId, removedDate})
    return {isChangedElsewhere: false}
}
// Nightly (clean#MediaCatalog)
function clean() {
    const before = new Date(Date.now() - KEPT_DAYS * 86400000)
    find(BOOKMARK).condition("removedDate", "less", before).deleteAll()
    keptPlaces.clean()
}

// ----- all of it -----
// clear#MediaHistory: where the person is and was, what they finished, and how often and when they opened something. What they marked themselves stays, but
// for bookmarks and notes withBookmarks
function clear({withBookmarks}) {
    const userId = mineOnly()
    for (const entityName of [DEVICE, PROGRESS, keptPlaces.KEPT, ...(yes(withBookmarks) ? [BOOKMARK] : [])])
        find(entityName, {userId}).deleteAll()
    find(MARK, {userId}).updateAll({playCount: null, lastOpenedDate: null})
    nowForgotten()
}
// export#MediaRecord: all of it as data, for its person. What they see no more has no title, place or words of the book
function record() {
    const userId = mineOnly()
    const all = (entityName, where = {}) =>
        Array.from(
            find(entityName, {userId, ...where})
                .orderByKey()
                .list()
        )
    const [places, marked, kept] = [all(PROGRESS), all(BOOKMARK, {removedDate: null}), all(MARK)]
    const found = editionsFor(unique([...places, ...marked].map(row => row.mediaEditionId)))
    const titleOf = ({mediaEditionId}) => found.get(mediaEditionId)?.item.title ?? null
    const bare = row => ({edition: {mediaEditionId: row.mediaEditionId}})
    const told = (row, show) => {
        const values = show(row, found.get(row.mediaEditionId) || bare(row))
        const mediaItemId = found.get(row.mediaEditionId)?.item.mediaItemId ?? null
        return {title: titleOf(row), mediaItemId, ...values, ...(found.has(row.mediaEditionId) ? {} : NO_PLACE)}
    }
    const ask = ec.resource.script("component://mr-mantle/service/mantle/media/MediaAccess.js").reader()
    const items = rowsIn(
        "mantle.media.MediaItem",
        "mediaItemId",
        kept.map(row => row.mediaItemId)
    )
    const grants = ask.items(items)
    const names = new Map(items.filter(row => grants.get(row.mediaItemId).level).map(row => [row.mediaItemId, row.title]))
    return {
        progressList: places.map(row => told(row, shownProgress)),
        bookmarkList: inWhole(marked.map(row => told(row, shown))),
        // of what is gone, which nothing here names
        keptList: all(keptPlaces.KEPT).map(row => {
            const {hasPlace, stateEnumId, startedDate, finishedDate, finishedCount, offsetMs, fraction, savedDate} =
                shownProgress(row, {
                    edition: {}
                })
            const place = {hasPlace, offsetMs, fraction, savedDate}
            return {...place, stateEnumId, startedDate, finishedDate, finishedCount, keptDate: row.keptDate}
        }),
        markList: kept.map(({mediaItemId, isFavorite, rating, playCount, lastOpenedDate}) => ({
            title: names.get(mediaItemId) ?? null,
            mediaItemId,
            isFavorite: isFavorite === "Y",
            rating: rating ?? null,
            playCount: playCount ?? null,
            lastOpenedDate: lastOpenedDate ?? null
        }))
    }
}

;({list, save, remove, clean, clear, record})
