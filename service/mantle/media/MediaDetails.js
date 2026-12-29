// The work on files of Media that a scan found new or changed (mr-home plan/design-media.md §4, step 6): what the file says of itself, and then its small picture.
// A server claims a few files at a time, the newest first, by moving their time ahead, so that one it does not finish comes again. Each file has a transaction of
// its own, and none while it is read. What a person corrected (MediaItem.heldFields) stays; then the file's own words count, then its name and folders. Without
// the media helper the names alone say something, and the file waits for it. Runs as the system; log lines have ids alone. CC0 plus patent grant.
const catalog = ec.resource.script("component://mr-mantle/service/mantle/media/MediaCatalog.js")
const names = ec.resource.script("component://mr-mantle/service/mantle/media/MediaNames.js")
const grouping = ec.resource.script("component://mr-mantle/service/mantle/media/MediaGrouping.js")
const scans = ec.resource.script("component://mr-mantle/service/mantle/media/MediaScan.js")
const {find, one, rows, rowsIn, toMillis, uncheckedProbe} = ec.resource.script(
    "component://framework/service/org/moqui/ScriptLib.js"
)
const {M, ITEM, EDITION, FILE, SOURCE, now, apart, join, heldOf, write} = catalog
const SERVICES = "org.moqui.media.MediaServices."
const CLAIM = 20
const MINUTE = 60000
const LEASE_MILLIS = 15 * MINUTE
const later = millis => new Date(Date.now() + millis)
// Reasons of the moment, which say nothing of the file
const NOT_NOW = ["busy", "timeout", "memory", "stuck", "crashed", "refused"]
const MOST_NOT_NOW = 6
const CANNOT = {
    photo: "This photo could not be read",
    raw: "This photo could not be read",
    cover: "This picture could not be read",
    video: "This video could not be read",
    audio: "This sound file could not be read",
    audiobook: "This audiobook could not be read",
    book: "This book could not be read"
}

// ----- the queue -----
const STEPS = ["MwsDetails", "MwsPictures", "MwsUnreadable"]
// Sources whose storage is not there for this server, whose files wait
function sourcesAway() {
    const list = Array.from(find(SOURCE).selectField("mediaSourceId,driveId,path,mediaLibraryId,statusId").orderByKey().list())
    const isAway = row => !["MsoActive", "MsoPaused"].includes(row.statusId) || scans.isElsewhere(catalog.placeOf(row))
    return list.filter(isAway).map(row => row.mediaSourceId)
}
function claim(step, away) {
    const query = find(FILE, {workStepEnumId: step, statusId: "MfilPresent"}).condition("nextWorkDate", "less-equals", now())
    if (away.length) query.condition("mediaSourceId", "not-in", away.slice(0, 1000))
    const ids = Array.from(query.selectField("mediaFileId").orderBy("-modifiedDate").limit(CLAIM).list(), row => row.mediaFileId)
    if (!ids.length) return []
    return apart(() => {
        const due = Array.from(
            find(FILE).condition("mediaFileId", "in", ids).orderBy("mediaFileId").forUpdate(true).list()
        ).filter(row => row.workStepEnumId === step && row.nextWorkDate && toMillis(row.nextWorkDate) <= Date.now())
        for (const row of due) row.setAll({nextWorkDate: later(LEASE_MILLIS)}).update()
        return due.sort((left, right) => (toMillis(right.modifiedDate) || 0) - (toMillis(left.modifiedDate) || 0))
    })
}
// drain_MediaWork_frequent: works until nothing is due or the time is over
function drain({mostSeconds = null} = {}) {
    const until = Date.now() + (mostSeconds || scans.setting("work-seconds", 1)) * 1000
    const out = {doneCount: 0, failedCount: 0, waitingCount: 0}
    const away = sourcesAway()
    while (Date.now() < until) {
        // the details of all before the pictures of any: they put the photos in their order
        const step = STEPS.find(step => (out.files = claim(step, away)).length)
        if (!step) break
        const places = new Map()
        let isBusy = false
        for (const row of out.files) {
            if (Date.now() > until + MINUTE) break
            const state = away.includes(row.mediaSourceId) ? "away" : workOn(row, places)
            // one disk that is not there stops no other source: its files wait, and the next claims are without them
            if (state === "away" && !away.includes(row.mediaSourceId)) away.push(row.mediaSourceId)
            out[(["away", "changed"].includes(state) ? "waiting" : state) + "Count"]++
            isBusy = isBusy || state === "waiting"
        }
        // the helper has enough to do
        if (isBusy) break
    }
    delete out.files
    return out
}
function workOn(row, places) {
    const {mediaFileId, mediaSourceId} = row
    try {
        if (!places.has(mediaSourceId)) places.set(mediaSourceId, catalog.placeOf(one(SOURCE, {mediaSourceId})))
        const place = places.get(mediaSourceId)
        if (!place.library || place.library.closedDate || !ec.resource.getStorageStatus(place.location).available)
            return keepWork(row, {nextWorkDate: later(60 * MINUTE)}, "away")
        if (!isAsKnown(place, row)) return keepWork(row, {nextWorkDate: later(60 * MINUTE)}, "changed")
        return row.workStepEnumId === "MwsPictures" ? pictures(place, row) : details(place, row)
    } catch (error) {
        ec.logger.warn(`Media file ${mediaFileId} could not be worked on: ${catalog.told(error)}`)
        return failed(row, names.typeOf(row.path)?.kind)
    }
}
// Whether the file has the content that the catalog knows it by. Else a scan says first what became of it, and nothing of what is there now is told of its item.
// Storage that keeps versions reads the one that is known
function isAsKnown({root}, {path, contentTag, versionName}) {
    if (versionName) return true
    try {
        return catalog.fileAt(join(root, path))?.tag === contentTag
    } catch {
        return false
    }
}
// Changes the row while it is of the content that was read; one that changed meanwhile is due again already
function keepWork(row, values, state) {
    apart(() => {
        const [held] = Array.from(find(FILE, {mediaFileId: row.mediaFileId}).forUpdate(true).list())
        if (held && held.contentTag === row.contentTag && held.workStepEnumId === row.workStepEnumId) held.setAll(values).update()
    })
    return state
}
// One that could not be read before, and that is tried again: its pictures too, when its details were read this time (workMessage stays until all is done)
const isRetry = row => row.workStepEnumId === "MwsUnreadable" || !!row.workMessage
// After a day, a week and a month, and then only when it changes
function failure(row, kind) {
    const isFirst = !isRetry(row)
    const count = isFirst ? 0 : (Number(row.workFailCount) || 0) + 1
    const days = [1, 7, 30][count]
    return {
        workStepEnumId: "MwsUnreadable",
        nextWorkDate: days ? later(days * 24 * 60 * MINUTE) : null,
        workFailCount: count,
        workMessage: CANNOT[kind] || "This file could not be read"
    }
}
const failed = (row, kind) => keepWork(row, failure(row, kind), "failed")
// Busy, or the helper stopped: soon again, and after a few times as one that cannot be read
function notNow(row, kind) {
    const count = (Number(row.workFailCount) || 0) + 1
    if (isRetry(row) || count > MOST_NOT_NOW) return failed(row, kind)
    return keepWork(row, {workFailCount: count, nextWorkDate: later(count * 2 * MINUTE)}, "waiting")
}
const asked = (service, place, row, values = {}) =>
    uncheckedProbe(SERVICES + service, {
        location: join(place.root, row.path),
        versionName: row.versionName || null,
        ...values
    }) || {
        reasonCode: "failed"
    }

// ----- pictures -----
function pictures(place, row) {
    const out = asked("make#DerivedPictures", place, row, {contentTag: row.contentTag, sizeList: [320]})
    const kind = names.typeOf(row.path)?.kind
    if (out.reasonCode === "busy") return keepWork(row, {nextWorkDate: later(2 * MINUTE)}, "waiting")
    if (NOT_NOW.includes(out.reasonCode)) return notNow(row, kind)
    if (out.reasonCode === "notAvailable") return keepWork(row, {nextWorkDate: null}, "waiting")
    // a photo that cannot be drawn cannot be read; of a film or a book it is only its picture that there is not
    if (out.reasonCode && ["photo", "cover"].includes(kind) && out.reasonCode !== "unsupported") return failed(row, kind)
    keepWork(row, {...catalog.withWork("MwsDone"), nextWorkDate: null}, "done")
    if (out.reasonCode) return "done"
    apart(() => {
        const [edition] = rowsIn(EDITION, "mediaEditionId", [row.mediaEditionId])
        const item = edition && lockItem(edition.mediaItemId)
        if (!item) return
        const isShown = item.coverFileId ? item.coverFileId === row.mediaFileId : edition.editionTypeEnumId === "MetOriginal"
        const values = isShown ? {placeholder: out.placeholder || null} : {}
        if (isShown && item.itemTypeEnumId === "MitPhoto" && !item.width)
            Object.assign(values, {width: out.sourceWidth ?? null, height: out.sourceHeight ?? null})
        write(item, values)
        const album = item.parentItemId && lockItem(item.parentItemId)
        if (album && album.coverFileId === row.mediaFileId) write(album, {placeholder: out.placeholder || null})
    })
    return "done"
}
const lockItem = mediaItemId => find(ITEM, {mediaItemId}).forUpdate(true).one()

// ----- details -----
const READERS = {photo: ofPhoto, raw: ofPhoto, video: ofVideo, audio: ofSound, audiobook: ofSound, book: () => ({})}
function details(place, row) {
    const type = names.typeOf(row.path)
    const kind = type?.kind
    const reader = READERS[kind]
    if (!reader || !row.mediaEditionId) return keepWork(row, {...catalog.withWork("MwsDone"), nextWorkDate: null}, "done")
    const isRead = kind !== "book"
    const out = isRead ? asked(["photo", "raw"].includes(kind) ? "read#ImageInfo" : "probe#Media", place, row) : {}
    if (NOT_NOW.includes(out.reasonCode)) return notNow(row, kind)
    // written while it was read
    if (isRead && !isAsKnown(place, row)) return keepWork(row, {nextWorkDate: later(60 * MINUTE)}, "changed")
    const isWaiting = out.reasonCode === "notAvailable"
    // a camera's raw file that nothing here reads is no fault of the file
    const isFailed = !!out.reasonCode && !isWaiting && !(kind === "raw" && out.reasonCode === "unsupported")
    const isPictured = kind === "photo" || kind === "video"
    // of storage with its own hash the quick tag is read now, to know the file by where it has none
    const quickTag = row.quickTag || catalog.quickTagOf(join(place.root, row.path), Number(row.fileSize) || 0)
    const toPictures = {
        ...catalog.withWork("MwsPictures"),
        ...(isRetry(row) ? {workFailCount: row.workFailCount ?? 0, workMessage: row.workMessage} : {})
    }
    const next = isFailed
        ? failure(row, kind)
        : isWaiting
          ? {nextWorkDate: null}
          : isPictured
            ? toPictures
            : {...catalog.withWork("MwsDone"), nextWorkDate: null}
    apart(() => {
        find(catalog.LIBRARY, {mediaLibraryId: place.library.mediaLibraryId}).forNoKeyUpdate(true).one()
        const file = find(FILE, {mediaFileId: row.mediaFileId}).forUpdate(true).one()
        if (!file || file.contentTag !== row.contentTag || file.workStepEnumId !== row.workStepEnumId) return
        const edition = one(EDITION, {mediaEditionId: file.mediaEditionId})
        const item = edition && lockItem(edition.mediaItemId)
        // of a file that says nothing now what is known stays, and a song that has no album yet has that of its folder
        const isSaid = !isFailed && !isWaiting
        if (item && (isSaid || (item.itemTypeEnumId === "MitTrack" && !item.parentItemId)))
            reader({place, file, edition, item, out: out.reasonCode ? {} : out})
        const kept = find(FILE, {mediaFileId: row.mediaFileId}).one()
        const hasPicture = isSaid && !!out.info?.coverArt && isCover(kept)
        kept.setAll({quickTag, ...next, ...(hasPicture ? toPictures : {})}).update()
    })
    return isFailed ? "failed" : "done"
}
// Whether the picture in a sound file is that of its book, or of its song's album
function isCover({mediaFileId, mediaEditionId}) {
    const [edition] = rowsIn(EDITION, "mediaEditionId", [mediaEditionId])
    const [item] = edition ? rowsIn(ITEM, "mediaItemId", [edition.mediaItemId]) : []
    return (
        !!item &&
        [item, ...rowsIn(ITEM, "mediaItemId", [item.parentItemId].filter(Boolean))].some(row => row.coverFileId === mediaFileId)
    )
}
// What a person has not corrected of it
function setDetails(item, values) {
    const held = heldOf(item)
    write(item, Object.fromEntries(Object.entries(values).filter(([name, value]) => value !== undefined && !held.has(name))))
}
const DATES = ["takenDay", "takenLocal", "takenDate", "takenZone", "takenSourceEnumId"]
// The day and the time are one detail: a person who corrected either has said all of it
function setTaken(item, day) {
    if (["takenDay", "takenDate"].some(name => heldOf(item).has(name)) || !day.takenDay) return
    write(item, Object.fromEntries(DATES.map(name => [name, day[name] ?? null])))
}
function setPlace({mediaItemId}, latitude, longitude) {
    const known = one(M + "MediaItemPlace", {mediaItemId})
    const isPlace =
        Number.isFinite(latitude) && Number.isFinite(longitude) && Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180
    if (!isPlace) known?.delete()
    else if (known) write(known, {latitude, longitude})
    else
        ec.entity
            .makeValue(M + "MediaItemPlace")
            .setAll({mediaItemId, latitude, longitude})
            .create()
}
const number = value => (value == null || value === "" ? NaN : Number(value))

function ofPhoto({file, edition, item, out}) {
    // of a raw file beside its photo the photo speaks for both
    if (edition.editionTypeEnumId !== "MetOriginal" || item.itemTypeEnumId !== "MitPhoto") return
    // so does one photo for others of its name
    const [first] = rows(FILE, {mediaEditionId: edition.mediaEditionId, fileRoleEnumId: "MfrContent", statusId: "MfilPresent"})
    if (first && first.mediaFileId !== file.mediaFileId) return
    const camera = out.takenDay && {
        takenDay: out.takenDay,
        takenLocal: out.takenLocal ? String(out.takenLocal).slice(0, 23) : null,
        takenZone: out.takenZone || null,
        takenDate: out.takenDate || null,
        takenSourceEnumId: "MtsCamera"
    }
    setTaken(item, camera || grouping.dayOf(file))
    setPlace(item, number(out.latitude), number(out.longitude))
    setDetails(item, {
        width: out.width ?? null,
        height: out.height ?? null,
        title: names.clip(out.title) || undefined,
        sortTitle: names.clip(out.title) ? names.sortable(out.title) : undefined,
        description: out.caption ? String(out.caption).slice(0, 4000) : undefined
    })
    grouping.setTags(item, "MttKeyword", Array.from(out.keywordList || []))
}

// The tags that the helper read, by their names in lower case and without the _ that some have (album_artist, creation_time)
const tagsOf = out =>
    Object.fromEntries(Object.entries(out.info?.tags || {}).map(([name, value]) => [name.replace(/_/g, "").toLowerCase(), value]))

// The time that a video says: 2026-07-04T18:30:05+0200 of a phone, with its zone, else the instant alone, which this server's zone has as a day
function videoDay(file, tags) {
    const said = /^(\d{4}-\d\d-\d\d)T(\d\d:\d\d:\d\d)(?:\.\d+)?([+-]\d\d):?(\d\d)$/.exec(
        tags["com.apple.quicktime.creationdate"] || ""
    )
    if (said) {
        const [, takenDay, time, hours, minutes] = said
        const [takenLocal, takenZone] = [takenDay + "T" + time, hours + ":" + minutes]
        return {takenDay, takenLocal, takenZone, takenDate: new Date(takenLocal + takenZone), takenSourceEnumId: "MtsCamera"}
    }
    const instant = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(tags.creationtime || "")
        ? new Date(tags.creationtime)
        : null
    const named = names.dateIn(file.path)
    // a camera with no clock says 1904 or 1970
    if (!instant || instant.getTime() < Date.UTC(1990, 0, 1)) return grouping.dayOf(file)
    if (named) return {...named, takenDate: instant, takenSourceEnumId: "MtsName"}
    const takenLocal = ec.l10n.format(instant, "yyyy-MM-dd'T'HH:mm:ss")
    return {takenDay: takenLocal.slice(0, 10), takenLocal, takenDate: instant, takenSourceEnumId: "MtsCamera"}
}
function ofVideo({place, file, edition, item, out}) {
    if (!["MetOriginal", "MetMotion"].includes(edition.editionTypeEnumId)) return
    const tags = tagsOf(out)
    const day = videoDay(file, tags)
    let own = item
    if (edition.editionTypeEnumId === "MetMotion") {
        own = grouping.partVideo(place, file, edition, item, {
            durationMs: out.durationMs,
            takenLocal: day.takenSourceEnumId === "MtsCamera" && day.takenZone ? day.takenLocal : null
        })
        if (!own) return
    }
    if (own.itemTypeEnumId !== "MitVideo") return
    setTaken(own, day)
    const position = /^([+-]\d+(?:\.\d+)?)([+-]\d+(?:\.\d+)?)/.exec(
        tags["com.apple.quicktime.location.iso6709"] || tags.location || ""
    )
    setPlace(own, number(position?.[1]), number(position?.[2]))
    const {library} = place
    const title = library.mediaKindEnumId === "MlkVideos" ? names.clip(tags.title) : null
    setDetails(own, {
        durationMs: out.durationMs ?? null,
        width: out.width ?? null,
        height: out.height ?? null,
        title: title || undefined,
        sortTitle: title ? names.sortable(title) : undefined
    })
    if (edition.editionTypeEnumId === "MetOriginal")
        grouping.joinFilm(place, file, edition, rowsIn(ITEM, "mediaItemId", [own.mediaItemId])[0])
}

const listed = value =>
    String(value || "")
        .split(/\s*[;\0]\s*/)
        .filter(Boolean)
const firstNumber = value => (/^\s*(\d{1,4})/.exec(String(value ?? "")) ? Number(/^\s*(\d{1,4})/.exec(String(value))[1]) : null)
const yearOf = value => (/(?:^|\D)((?:1[5-9]|20)\d\d)(?:\D|$)/.exec(String(value ?? "")) || [])[1] || null
function ofSound(work) {
    const {place, file, edition, item, out} = work
    const tags = tagsOf(out)
    if (item.itemTypeEnumId === "MitTrack") ofSong(work, tags)
    if (item.itemTypeEnumId !== "MitBook") return
    const book = grouping.placePart(place, file, edition, item, {
        title: tags.album || (names.extensionOf(file.path) === "m4b" ? tags.title : null),
        author: tags.albumartist || tags.artist
    })
    const [kept] = rowsIn(FILE, "mediaFileId", [file.mediaFileId])
    const {mediaEditionId} = kept
    const author = tags.albumartist || tags.artist
    if (author) grouping.setCreators(book, "McroAuthor", listed(author))
    // Audible and others name the reader as the composer
    if (tags.composer) grouping.setCreators(book, "McroNarrator", listed(tags.composer), mediaEditionId)
    const year = yearOf(tags.date)
    if (year && !book.releaseYear) setDetails(book, {releaseYear: Number(year)})
    if (out.durationMs) keepChapters(kept, out)
    if (out.info?.coverArt) grouping.coverIn(book, kept)
}
function ofSong({place, file, item, out}, tags) {
    const byName = names.songOf(file.path, place.top)
    const title = names.clip(tags.title) || byName.title
    const releaseYear = Number(yearOf(tags.date)) || null
    setDetails(item, {
        title,
        sortTitle: names.sortable(title),
        trackNum: firstNumber(tags.track) ?? byName.trackNum,
        discNum: firstNumber(tags.disc) ?? byName.discNum,
        durationMs: out.durationMs ?? null,
        releaseYear
    })
    const artists = listed(tags.artist)
    grouping.setCreators(item, "McroArtist", artists.length ? artists : [tags.albumartist || byName.albumArtist])
    grouping.setCreators(item, "McroComposer", listed(tags.composer))
    grouping.setTags(item, "MttGenre", listed(tags.genre))
    const isCompilation = String(tags.compilation || "") === "1"
    const albumArtist = tags.albumartist || (isCompilation ? ec.l10n.localize("Various artists") : null)
    grouping.placeTrack(place, file, item, {
        album: tags.album,
        albumArtist,
        artist: tags.artist,
        releaseYear,
        hasPicture: !!out.info?.coverArt
    })
}
// The chapters of a part of an audiobook, or the part as one, by which the length of the edition is known. Their order is that of the parts, then startMs
function keepChapters(file, out) {
    const {mediaEditionId, mediaFileId} = file
    const CHAPTER = M + "MediaChapter"
    find(CHAPTER, {mediaFileId}).deleteAll()
    const said = Array.from(out.info?.chapters || []).slice(0, 2000)
    const durationMs = Number(out.durationMs)
    const list = said.length
        ? said
        : [{startMs: 0, endMs: durationMs, title: tagsOf(out).title || names.stemOf(names.nameOf(file.path))}]
    for (const [index, chapter] of list.entries())
        ec.entity
            .makeValue(CHAPTER)
            .setAll({
                mediaEditionId,
                chapterSeqId: mediaFileId + "_" + String(index + 1).padStart(4, "0"),
                title: names.clip(chapter.title),
                depth: 1,
                mediaFileId,
                startMs: chapter.startMs,
                // the last one ends with its file, by which the edition's length is counted
                endMs: index === list.length - 1 ? Math.max(durationMs, Number(chapter.endMs) || 0) : chapter.endMs
            })
            .create()
    const ends = new Map()
    for (const row of rows(CHAPTER, {mediaEditionId}))
        ends.set(row.mediaFileId, Math.max(ends.get(row.mediaFileId) || 0, Number(row.endMs) || 0))
    const total = Array.from(ends.values()).reduce((sum, end) => sum + end, 0)
    const [edition] = rowsIn(EDITION, "mediaEditionId", [mediaEditionId])
    if (Number(edition.durationMs) !== total) edition.setAll({durationMs: total}).update()
}

// ----- by day -----
// Files that wait for the media helper, once this server has one
function requeueWaiting() {
    const status = uncheckedProbe(SERVICES + "get#MediaStatus", {})?.status
    if (status?.state !== "ready") return 0
    let count = 0
    for (;;) {
        const list = Array.from(
            find(FILE, {statusId: "MfilPresent", nextWorkDate: null})
                .condition("workStepEnumId", "in", ["MwsDetails", "MwsPictures"])
                .orderByKey()
                .limit(500)
                .list()
        )
        if (!list.length) return count
        apart(() => {
            for (const row of list) row.setAll({nextWorkDate: now(), workFailCount: 0}).update()
        })
        count += list.length
    }
}

;({drain, requeueWaiting, tagsOf, videoDay})
