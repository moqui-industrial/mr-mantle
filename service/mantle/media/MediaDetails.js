// The work on files of Media that a scan found new or changed (mr-home plan/design-media.md §4, step 6): what the file says of itself, and then its small picture.
// A server claims a few files at a time, the newest first, by moving their time ahead, so that one it does not finish comes again. Each file has a transaction of
// its own, and none while it is read. What a person corrected (MediaItem.heldFields) stays; then the file's own words count, then its name and folders. The
// usual kinds of sound are read without the media helper; of a video, and of any other sound, without it the names alone say something, and the file waits for
// it. Runs as the system; log lines have ids alone. CC0 plus patent grant.
const catalog = ec.resource.script("component://mr-mantle/service/mantle/media/MediaCatalog.js")
const names = ec.resource.script("component://mr-mantle/service/mantle/media/MediaNames.js")
const grouping = ec.resource.script("component://mr-mantle/service/mantle/media/MediaGrouping.js")
const books = ec.resource.script("component://mr-mantle/service/mantle/media/MediaBookDetails.js")
const formats = ec.resource.script("component://mr-mantle/service/mantle/media/MediaFormats.js")
const albums = ec.resource.script("component://mr-mantle/service/mantle/media/MediaAlbums.js")
const times = ec.resource.script("component://mr-mantle/service/mantle/media/MediaTimes.js")
const moves = ec.resource.script("component://mr-mantle/service/mantle/media/MediaMoves.js")
const scans = ec.resource.script("component://mr-mantle/service/mantle/media/MediaScan.js")
const {find, one, rows, rowsIn, toMillis, uncheckedProbe} = ec.resource.script(
    "component://framework/service/org/moqui/ScriptLib.js"
)
const {M, ITEM, EDITION, FILE, SOURCE, now, apart, join, heldOf, write} = catalog
const CLAIM = 20
const MINUTE = 60000
const LEASE_MILLIS = 15 * MINUTE
const later = millis => new Date(Date.now() + millis)
const MOST_NOT_NOW = 6
const CANNOT = {
    photo: "This photo could not be read",
    raw: "This photo could not be read",
    cover: "This picture could not be read",
    video: "This video could not be read",
    audio: "This sound file could not be read",
    audiobook: "This audiobook could not be read",
    book: "This book could not be read",
    lockedBook: "This book is locked with a password or a copy protection"
}

// ----- the queue -----
const STEPS = ["MwsUnclear", "MwsDetails", "MwsPictures", "MwsUnreadable"]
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
    const library = {readAgain: new Map(), failed: new Set()}
    try {
        albums.settleAsked()
    } catch (error) {
        ec.logger.error(`Songs whose album nobody else is shown any more still wait: ${catalog.told(error)}`)
    }
    while (Date.now() < until) {
        // the details of all before the pictures of any: they put the photos in their order, and say which album is which
        const claimed = step => (out.files = claim(step, away)).length
        let step = ["MwsUnclear", "MwsDetails"].find(claimed)
        if (!step) {
            settleAlbums(library, away)
            step = STEPS.find(claimed)
        }
        if (!step) break
        const places = new Map()
        let isBusy = false
        for (const row of out.files) {
            if (Date.now() > until + MINUTE) break
            const state = away.includes(row.mediaSourceId) ? "away" : workOn(row, places, library.readAgain)
            // one disk that is not there stops no other source: its files wait, and the next claims are without them
            if (state === "away" && !away.includes(row.mediaSourceId)) away.push(row.mediaSourceId)
            out[(["away", "changed"].includes(state) ? "waiting" : state) + "Count"]++
            isBusy = isBusy || state === "waiting"
        }
        // the helper has enough to do
        if (isBusy) break
    }
    delete out.files
    // where others go on for long
    settleAlbums(library, away)
    return out
}
// Songs that wait for their album (MediaAlbums.js settleSongs), in each library of which every file that changed is read
function settleAlbums({failed}, away) {
    const query = find(FILE, {workStepEnumId: "MwsAlbum", statusId: "MfilPresent"}).condition(
        "nextWorkDate",
        "less-equals",
        now()
    )
    const waiting = Array.from(query.selectField("mediaSourceId").distinct(true).list(), row => row.mediaSourceId)
    const libraryIds = new Set(rowsIn(SOURCE, "mediaSourceId", waiting).map(source => source.mediaLibraryId))
    for (const mediaLibraryId of libraryIds) {
        if (failed.has(mediaLibraryId)) continue
        try {
            if (!isBeingRead(mediaLibraryId, away)) albums.settleSongs(mediaLibraryId)
        } catch (error) {
            failed.add(mediaLibraryId)
            ec.logger.error(`The songs of media library ${mediaLibraryId} still wait for their albums: ${catalog.told(error)}`)
        }
    }
}
// Whether a scan goes on in it, or files are to be read soon
function isBeingRead(mediaLibraryId, away) {
    const sources = rows(SOURCE, {mediaLibraryId}).filter(source => !away.includes(source.mediaSourceId))
    if (sources.some(scans.isScanning)) return true
    const ids = sources.map(source => source.mediaSourceId)
    const due = find(FILE, {workStepEnumId: "MwsDetails", statusId: "MfilPresent"}).condition(
        "nextWorkDate",
        "less-equals",
        later(LEASE_MILLIS)
    )
    return ids.length > 0 && due.condition("mediaSourceId", "in", ids).selectField("mediaFileId").limit(1).list().length > 0
}
// Whether songs of a library that have an album are read again, by which albums may change: asked once a minute
function isReadAgain(mediaLibraryId, known) {
    const last = known.get(mediaLibraryId)
    if (last && last.at > Date.now() - MINUTE) return last.isSo
    const query = find(M + "MediaTrackFile", {mediaLibraryId, itemTypeEnumId: "MitTrack", fileStatusId: "MfilPresent"})
        .condition("workStepEnumId", "in", ["MwsDetails", "MwsAlbum"])
        .condition("nextWorkDate", "is-not-null", null)
        .condition("parentItemId", "is-not-null", null)
    const isSo = query.selectField("mediaItemId").limit(1).list().length > 0
    known.set(mediaLibraryId, {isSo, at: Date.now()})
    return isSo
}
// read#MediaDetails
function readNow(mediaFileIdList) {
    const places = new Map()
    const readAgain = new Map()
    for (const row of rowsIn(FILE, "mediaFileId", Array.from(mediaFileIdList)))
        if (row.workStepEnumId === "MwsDetails" && row.statusId === "MfilPresent") workOn(row, places, readAgain)
    settleAlbums({failed: new Set()}, sourcesAway())
}
function workOn(row, places, readAgain) {
    const {mediaFileId, mediaSourceId} = row
    try {
        if (!places.has(mediaSourceId)) {
            const its = catalog.placeOf(one(SOURCE, {mediaSourceId}))
            places.set(mediaSourceId, {...its, isReadAgain: () => isReadAgain(its.source.mediaLibraryId, readAgain)})
        }
        const place = places.get(mediaSourceId)
        if (!place.library || place.library.closedDate || !ec.resource.getStorageStatus(place.location).available)
            return keepWork(row, {nextWorkDate: later(60 * MINUTE)}, "away")
        if (!catalog.isAsKnown(place, row)) return keepWork(row, {nextWorkDate: later(60 * MINUTE)}, "changed")
        if (row.workStepEnumId === "MwsUnclear") return whose(place, row)
        return row.workStepEnumId === "MwsPictures" ? pictures(place, row) : details(place, row)
    } catch (error) {
        ec.logger.warn(`Media file ${mediaFileId} could not be worked on: ${catalog.told(error)}`)
        if (row.workStepEnumId === "MwsUnclear") return keepWork(row, {nextWorkDate: null}, "failed")
        return failed(row, names.typeOf(row.path)?.kind)
    }
}
// Another content in the place of a photo that is shared, whose time the scan had no time to read (MediaMoves.js settleChanged). It is that photo, edited, or
// a person is asked now (nextWorkDate is empty)
function whose(place, row) {
    const known = moves.insteadOf(row)
    const [edition] = known ? rowsIn(EDITION, "mediaEditionId", [known.mediaEditionId]) : []
    const item = edition && one(ITEM, {mediaItemId: edition.mediaItemId})
    const isSame = item ? times.isSameTaken(place, item, row) : false
    const count = (Number(row.workFailCount) || 0) + 1
    if (isSame == null && count <= MOST_NOT_NOW)
        return keepWork(row, {workFailCount: count, nextWorkDate: later(count * 2 * MINUTE)}, "waiting")
    if (isSame) moves.edited(place, [row])
    else keepWork(row, {nextWorkDate: null, workFailCount: 0}, "done")
    return "done"
}
// Changes the row while it is of the content that was read; one that changed meanwhile is due again already
function keepWork(row, values, state) {
    apart(() => {
        // an item is held before its files, as by who changes it
        if (isNowOther(row, values)) itemOf(row)
        const [held] = Array.from(find(FILE, {mediaFileId: row.mediaFileId}).forUpdate(true).list())
        if (!held || held.contentTag !== row.contentTag || held.workStepEnumId !== row.workStepEnumId) return
        held.setAll(values).update()
        tellReadable(row, held)
    })
    return state
}
// The item says how many of its files cannot be read, and is changed by it: a page of photos has its month anew (MediaTimeline.js)
const cannotRead = row => row.workStepEnumId === "MwsUnreadable"
const isNowOther = (row, {workStepEnumId}) =>
    !!workStepEnumId && row.fileRoleEnumId === "MfrContent" && cannotRead(row) !== cannotRead({workStepEnumId})
function itemOf({mediaEditionId}) {
    const [edition] = rowsIn(EDITION, "mediaEditionId", [mediaEditionId].filter(Boolean))
    return edition ? lockItem(edition.mediaItemId) : null
}
function tellReadable(before, after) {
    const item = isNowOther(before, after) ? itemOf(after) : null
    if (!item) return
    const editionIds = rows(EDITION, {mediaItemId: item.mediaItemId}).map(row => row.mediaEditionId)
    const conditions = {fileRoleEnumId: "MfrContent", workStepEnumId: "MwsUnreadable"}
    write(item, {unreadableCount: rowsIn(FILE, "mediaEditionId", editionIds, conditions).length || null})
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
// ----- pictures -----
function pictures(place, row) {
    const out = times.ask("make#DerivedPictures", place, row, {contentTag: row.contentTag, sizeList: [320]})
    const kind = names.typeOf(row.path)?.kind
    if (out.reasonCode === "busy") return keepWork(row, {nextWorkDate: later(2 * MINUTE)}, "waiting")
    if (times.NOT_NOW.includes(out.reasonCode)) return notNow(row, kind)
    if (out.reasonCode === "notAvailable") return keepWork(row, {nextWorkDate: null}, "waiting")
    if (out.reasonCode && kind === "book") books.noCover(row)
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
const ofBook = work => books.ofBook(work, setDetails)
const READERS = {photo: ofPhoto, raw: ofPhoto, video: ofVideo, audio: ofSound, audiobook: ofSound, book: ofBook}
function details(place, row) {
    const type = names.typeOf(row.path)
    const kind = type?.kind
    const reader = READERS[kind]
    if (!reader || !row.mediaEditionId) return keepWork(row, {...catalog.withWork("MwsDone"), nextWorkDate: null}, "done")
    const out = said(kind, place, row)
    if (times.NOT_NOW.includes(out.reasonCode)) return notNow(row, kind)
    // written while it was read
    if (!catalog.isAsKnown(place, row)) return keepWork(row, {nextWorkDate: later(60 * MINUTE)}, "changed")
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
        ? failure(row, books.isLocked(out) ? "lockedBook" : kind)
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
        const isRead = item && (isSaid || (item.itemTypeEnumId === "MitTrack" && !item.parentItemId))
        // of a song that waits for its album, what its file has meanwhile
        const waiting = isRead ? reader({place, file, edition, item, out: out.reasonCode ? {} : out}) : null
        const kept = find(FILE, {mediaFileId: row.mediaFileId}).one()
        const hasPicture = isSaid && !!out.info?.coverArt && isCover(kept)
        const toAlbum = isSaid && item?.itemTypeEnumId === "MitTrack" ? waiting : null
        kept.setAll({quickTag, albumSaid: null, ...next, ...(hasPicture ? toPictures : {}), ...toAlbum}).update()
        tellReadable(row, kept)
    })
    return isFailed ? "failed" : "done"
}
function said(kind, place, row) {
    if (["photo", "raw"].includes(kind)) return times.ask("read#ImageInfo", place, row)
    if (kind === "video") return times.ask("probe#Media", place, row)
    if (kind === "book") return books.said(place, row)
    const own = times.ask("read#SoundInfo", place, row)
    if (times.NOT_NOW.includes(own.reasonCode)) return own
    const known = own.reasonCode ? null : {durationMs: own.durationMs ?? null, info: own}
    if (known?.durationMs) return known
    // a kind that is not read there, or a length that its header does not say
    const probed = times.ask("probe#Media", place, row)
    if (known && probed.reasonCode === "notAvailable") return known
    return known && !probed.reasonCode ? {...known, durationMs: probed.durationMs ?? null} : probed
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

// "Canon EOS R6", of a make that the model says again
function cameraOf({cameraMake, cameraModel}) {
    const [make, model] = [names.clip(cameraMake), names.clip(cameraModel)]
    const isSaid = make && model && model.toLowerCase().startsWith(make.split(" ")[0].toLowerCase())
    return names.clip([isSaid ? null : make, model].filter(Boolean).join(" "))
}
function exposureOf({aperture, exposureSeconds, iso, focalLength35, focalLength}) {
    const [stop, seconds, most, length] = [aperture, exposureSeconds, iso, focalLength35 || focalLength].map(
        value => Number(value) || 0
    )
    const rounded = value => String(Math.round(value * 10) / 10)
    const time = seconds > 0 && seconds < 0.4 ? "1/" + Math.round(1 / seconds) : rounded(seconds)
    return names.clip(
        [stop && "f/" + rounded(stop), seconds && time + " s", most && "ISO " + most, length && rounded(length) + " mm"]
            .filter(Boolean)
            .join(", ")
    )
}

function ofPhoto({place, file, edition, item, out}) {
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
    setTaken(item, camera || times.dayOf(file, {item, zone: times.zoneAt(place)}))
    setPlace(item, number(out.latitude), number(out.longitude))
    setDetails(item, {
        width: out.width ?? null,
        height: out.height ?? null,
        title: names.clip(out.title) || undefined,
        sortTitle: names.clip(out.title) ? names.sortable(out.title) : undefined,
        description: out.caption ? String(out.caption).slice(0, 4000) : undefined,
        cameraName: cameraOf(out),
        lensName: names.clip(out.lens),
        exposureText: exposureOf(out)
    })
    grouping.setTags(item, "MttKeyword", Array.from(out.keywordList || []))
}

function ofVideo({place, file, edition, item: known, out}) {
    if (out.info) {
        file.setAll({streamsSaid: formats.saidOf(out)}).update()
        edition.setAll({durationMs: out.durationMs ?? null}).update()
        keepChapters(file, out)
    }
    // another film than the one that its name says, or a version of it that has nothing to say of the film
    const item = grouping.partVersions(place, known, edition)
    if (item === known && !["MetOriginal", "MetMotion"].includes(edition.editionTypeEnumId)) return
    const tags = times.tagsOf(out)
    const day = times.videoDay(file, tags, {item, zone: times.zoneAt(place)})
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
    const isFilms = place.library.mediaKindEnumId === "MlkVideos"
    const title = isFilms ? names.clip(tags.title) : null
    const episode = firstNumber(tags.episodesort)
    if (isFilms && tags.show && episode != null)
        grouping.setSeries(own, {seriesName: tags.show, season: firstNumber(tags.seasonnumber), episode})
    const year = isFilms && !own.releaseYear ? yearOf(tags.date) : null
    setDetails(own, {
        releaseYear: year ? Number(year) : undefined,
        durationMs: out.durationMs ?? null,
        width: out.width ?? null,
        height: out.height ?? null,
        title: title || undefined,
        sortTitle: title ? names.sortable(title) : undefined
    })
    if (edition.editionTypeEnumId === "MetOriginal")
        grouping.joinFilm(place, file, edition, rowsIn(ITEM, "mediaItemId", [own.mediaItemId])[0])
}

const {listed} = grouping
const firstNumber = value => (/^\s*(\d{1,4})/.exec(String(value ?? "")) ? Number(/^\s*(\d{1,4})/.exec(String(value))[1]) : null)
const yearOf = value => (/(?:^|\D)((?:1[5-9]|20)\d\d)(?:\D|$)/.exec(String(value ?? "")) || [])[1] || null
function ofSound(work) {
    const {place, file, out} = work
    let {edition, item} = work
    const tags = times.tagsOf(out)
    const byName = names.songOf(file.path, place.top)
    const album = names.albumOf(tags.album)
    if (item.itemTypeEnumId === "MitTrack") {
        const its = grouping.bookOfSong(place, file, item, album.title || byName.album)
        if (!its) return ofSong(work, tags)
        item = its.book
        edition = its.edition
    }
    if (item.itemTypeEnumId !== "MitBook") return null
    const book = grouping.placePart(place, file, edition, item, {
        title: album.title || (names.extensionOf(file.path) === "m4b" ? tags.title : null),
        author: tags.albumartist || tags.artist
    })
    const [kept] = rowsIn(FILE, "mediaFileId", [file.mediaFileId])
    const {mediaEditionId} = kept
    grouping.placeInOrder(book, kept, {
        trackNum: firstNumber(tags.track),
        discNum: firstNumber(tags.disc) ?? album.discNum ?? byName.discNum
    })
    const author = tags.albumartist || tags.artist
    if (author) grouping.setCreators(book, "McroAuthor", listed(author))
    // Audible and others name the reader as the composer
    if (tags.composer) grouping.setCreators(book, "McroNarrator", listed(tags.composer), mediaEditionId)
    const year = yearOf(tags.date)
    if (year && !book.releaseYear) setDetails(book, {releaseYear: Number(year)})
    if (out.durationMs) keepChapters(kept, out)
    if (out.info?.coverArt) grouping.coverIn(book, kept)
    return null
}
function ofSong({place, file, item, out}, tags) {
    const byName = names.songOf(file.path, place.top)
    const title = names.clip(tags.title) || byName.title
    const album = names.albumOf(tags.album)
    const releaseYear = Number(yearOf(tags.date)) || null
    setDetails(item, {
        title,
        sortTitle: names.sortable(title),
        trackNum: firstNumber(tags.track) ?? byName.trackNum,
        discNum: firstNumber(tags.disc) ?? album.discNum ?? byName.discNum,
        durationMs: out.durationMs ?? null,
        releaseYear
    })
    const artists = listed(tags.artist)
    grouping.setCreators(item, "McroArtist", artists.length ? artists : [tags.albumartist || byName.albumArtist])
    grouping.setCreators(item, "McroComposer", listed(tags.composer))
    grouping.setTags(item, "MttGenre", listed(tags.genre))
    const isCompilation = String(tags.compilation || "") === "1"
    const albumArtist = tags.albumartist || (isCompilation ? ec.l10n.localize("Various artists") : null)
    return albums.placeTrack(place, file, item, {
        album: album.title,
        albumArtist,
        artist: tags.artist || null,
        releaseYear,
        hasPicture: !!out.info?.coverArt
    })
}
// The chapters of a film, or of a part of an audiobook. A part without any is one, by which the length of the edition is known. Their order is that of the parts, then startMs
function keepChapters(file, out) {
    const {mediaEditionId, mediaFileId} = file
    const CHAPTER = M + "MediaChapter"
    find(CHAPTER, {mediaFileId}).deleteAll()
    const said = Array.from(out.info?.chapters || []).slice(0, 2000)
    const durationMs = Number(out.durationMs)
    const isFilm = names.typeOf(file.path)?.kind === "video"
    const list =
        said.length || isFilm
            ? said
            : [{startMs: 0, endMs: durationMs, title: times.tagsOf(out).title || names.stemOf(names.nameOf(file.path))}]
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
    if (isFilm) return
    const ends = new Map()
    for (const row of rows(CHAPTER, {mediaEditionId}))
        ends.set(row.mediaFileId, Math.max(ends.get(row.mediaFileId) || 0, Number(row.endMs) || 0))
    const total = Array.from(ends.values()).reduce((sum, end) => sum + end, 0)
    const [edition] = rowsIn(EDITION, "mediaEditionId", [mediaEditionId])
    if (Number(edition.durationMs) !== total) edition.setAll({durationMs: total}).update()
}

// ----- by day -----
// Files that wait for the media helper, once this server has one. A PDF waits for the browser that prints, of which nothing says that it is there: it is asked again each time
function requeueWaiting() {
    const status = uncheckedProbe("org.moqui.media.MediaServices.get#MediaStatus", {})?.status
    const isReady = status?.state === "ready"
    let count = 0
    for (;;) {
        const list = Array.from(
            find(FILE, {statusId: "MfilPresent", nextWorkDate: null})
                .condition("workStepEnumId", "in", ["MwsDetails", "MwsPictures"])
                .condition(isReady ? {} : {contentType: "application/pdf"})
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

;({drain, readNow, requeueWaiting})
