// What a person says of films, episodes and home videos (mr-home plan/design-media.md §4 and §6; MediaVideoServices.xml update#Videos): the title, the year, and the series with its
// season and number. As with songs (MediaSongs.js) it is kept with the item and held against its files (heldFields), which nothing here writes to, until somebody takes the
// file's own word again, and an undo puts back what is still as that change left it. Who may change an item is who may take it away (MediaItems.js itemsFor). Also
// "Keep this version" (keep#VideoVersion): the converted copy of a film, which the framework throws away after a while, as a file beside it. CC0 plus patent grant.
const {find, one, text, unique, yes} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {denied, given} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const catalog = ec.resource.script("component://mr-mantle/service/mantle/media/MediaCatalog.js")
const grouping = ec.resource.script("component://mr-mantle/service/mantle/media/MediaGrouping.js")
const moves = ec.resource.script("component://mr-mantle/service/mantle/media/MediaMoves.js")
const bytes = ec.resource.script("component://mr-mantle/service/mantle/media/MediaBytes.js")
const names = ec.resource.script("component://mr-mantle/service/mantle/media/MediaNames.js")
const films = ec.resource.script("component://mr-mantle/service/mantle/media/MediaFilmNames.js")
const media = ec.resource.script("component://mr-mantle/service/mantle/media/MediaAccess.js")
const videos = ec.resource.script("component://mr-mantle/service/mantle/media/MediaVideos.js")
const {itemsFor, filesOf, writable, missing} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaItems.js")
const {M, SOURCE, ITEM, EDITION, LIBRARY, FILE, apart, asSystem, heldOf, join, make, readIn, withWork} = catalog
const L = words => ec.l10n.localize(words)
const says = (words, values) => ec.resource.expand(L(words), "", values)
// The name of each field in heldFields: the series, the season and the number are one word
const FIELDS = ["title", "releaseYear", "series"]
const SERIES_FIELDS = ["seriesName", "season", "episodeText"]
const MOST = 1000

// ----- as it is -----
// What is said of each item, by field: {value, isOfFile}, of its series {seriesName, season, episodeText, isOfFile}
function statesOf(items) {
    const links = readIn(
        M + "MediaItemSeries",
        "mediaItemId",
        items.map(item => item.mediaItemId)
    )
    const seriesOf = new Map(
        readIn(
            M + "MediaSeries",
            "mediaSeriesId",
            links.map(link => link.mediaSeriesId)
        ).map(row => [row.mediaSeriesId, row.seriesName])
    )
    const linkOf = new Map(links.map(link => [link.mediaItemId, link]))
    return new Map(
        items.map(item => {
            const held = heldOf(item)
            const link = linkOf.get(item.mediaItemId)
            const isOfFile = name => !held.has(name)
            return [
                item.mediaItemId,
                {
                    title: {value: item.title ?? null, isOfFile: isOfFile("title")},
                    releaseYear: {
                        value: item.releaseYear == null ? null : Number(item.releaseYear),
                        isOfFile: isOfFile("releaseYear")
                    },
                    series: {
                        seriesName: link ? seriesOf.get(link.mediaSeriesId) : null,
                        season: link?.groupText ?? null,
                        episodeText: link?.sequenceText ?? null,
                        isOfFile: isOfFile("series")
                    }
                }
            ]
        })
    )
}
const isSameState = (left, right) =>
    ["isOfFile", "value", ...SERIES_FIELDS].every(name =>
        name === "isOfFile" ? yes(left[name]) === yes(right[name]) : text(left[name]) === text(right[name])
    )

// ----- writing -----
function titleFrom(value) {
    return names.clip(value) || denied("TITLE_REQUIRED", L("Give it a title"))
}
function numberFrom(value, most) {
    const said = text(value)
    if (!said) return null
    const number = Number(said)
    if (!Number.isInteger(number) || number < 0 || number > most)
        denied("NUMBER_UNKNOWN", says("Give a whole number, ${most} at the most", {most}))
    return number
}
// "2", or "2-3" of a file with two of them
function episodeFrom(value) {
    const said = text(value)
    if (!said) return {episode: null, lastEpisode: null}
    const [, first, last] =
        /^(\d{1,4})(?:\s*-\s*(\d{1,4}))?$/.exec(said) ||
        denied("EPISODE_UNKNOWN", L("Give the number of an episode, as 2 or 2-3"))
    return {episode: Number(first), lastEpisode: last == null ? null : Number(last)}
}
function writeField(item, name, state) {
    const held = heldOf(item)
    if (yes(state.isOfFile)) held.delete(name)
    else held.add(name)
    const values = {heldFields: Array.from(held).join(",") || null}
    if (name === "title") {
        const title = titleFrom(state.value)
        Object.assign(values, {title, sortTitle: names.sortable(title)})
    } else if (name === "releaseYear") values.releaseYear = numberFrom(state.value, 2200)
    else {
        const {mediaItemId, mediaLibraryId} = item
        const seriesName = names.clip(state.seriesName)
        // as one of which nothing is held, for what a person says
        grouping.setSeries(
            {mediaItemId, mediaLibraryId, heldFields: null},
            {seriesName, season: numberFrom(state.season, 9999), ...episodeFrom(state.episodeText)}
        )
    }
    catalog.write(item, values)
}
// The names of its file say each field, until the file is read again
function wordsOf(items) {
    const found = new Map()
    for (const {file, edition, item} of filesOf(items)) {
        if (edition.editionTypeEnumId !== "MetOriginal" || file.fileRoleEnumId !== "MfrContent") continue
        const place = catalog.placeOf(one(SOURCE, {mediaSourceId: file.mediaSourceId}))
        const said = grouping.filmNamed(place, file.path, grouping.dayAt(place, file)) || {}
        const {seriesName = null, season = null, episode = null, lastEpisode = null} = said
        found.set(item.mediaItemId, {
            file,
            title: {value: said.title || names.stemOf(names.nameOf(file.path)), isOfFile: true},
            releaseYear: {value: said.releaseYear ?? null, isOfFile: true},
            series: {
                seriesName,
                season,
                episodeText: seriesName ? films.numberText(episode, lastEpisode) : null,
                isOfFile: true
            }
        })
    }
    return found
}
function readAgain(files) {
    const mediaFileIdList = unique(files.filter(file => file.statusId === "MfilPresent").map(file => file.mediaFileId)).sort()
    for (const file of readIn(FILE, "mediaFileId", mediaFileIdList)) file.setAll(withWork("MwsDetails")).update()
    // a few are read before the answer, and the rest when the next minute begins
    if (mediaFileIdList.length && mediaFileIdList.length <= 10)
        ec.service.special().name("mantle.media.MediaWorkServices.read#MediaDetails").parameters({mediaFileIdList}).runOnCommit()
}
// Changes the items by work(item, was, set, word), set(name, state) being each change of a field and word what its file says; answers {changedCount, undoList}
function change(ids, work) {
    return asSystem(() => {
        const some = readIn(ITEM, "mediaItemId", ids)
        for (const mediaLibraryId of unique(some.map(item => item.mediaLibraryId)).sort())
            find(LIBRARY, {mediaLibraryId}).forNoKeyUpdate(true).one()
        const items = Array.from(find(ITEM).condition("mediaItemId", "in", ids).orderByKey().forUpdate(true).list())
        const was = statesOf(items)
        const words = wordsOf(items)
        const changed = new Set()
        const again = []
        for (const item of items) {
            const word = words.get(item.mediaItemId)
            work(
                item,
                was.get(item.mediaItemId),
                (name, state) => {
                    writeField(item, name, yes(state.isOfFile) && word ? word[name] : {...state, isOfFile: false})
                    changed.add(item)
                    if (yes(state.isOfFile) && word) again.push(word.file)
                },
                word
            )
        }
        readAgain(again)
        const now = statesOf(Array.from(changed))
        const undoList = Array.from(changed)
            .map(({mediaItemId}) => {
                const [before, after] = [was.get(mediaItemId), now.get(mediaItemId)]
                const others = FIELDS.filter(name => !isSameState(before[name], after[name]))
                const partOf = all => Object.fromEntries(others.map(name => [name, all[name]]))
                return others.length ? {mediaItemId, was: partOf(before), now: partOf(after)} : null
            })
            .filter(Boolean)
        return {changedCount: changed.size, undoList}
    })
}
const isVideo = item => item.itemTypeEnumId === "MitVideo"

// ----- update#Videos -----
function update(parameters) {
    const back = Array.from(parameters.backList || [])
    if (back.length) return takeBack(back)
    const items = itemsFor(parameters.mediaItemIdList, {withTracks: false})
    if (!items.every(isVideo)) denied("KIND_DIFFERS", L("Choose videos alone"))
    const ofFile = unique(Array.from(parameters.fileFieldList || [], text))
    if (ofFile.some(name => !FIELDS.includes(name))) denied("FIELD_UNKNOWN", L("That is not available"))
    const one = ["title", "episodeText"].some(name => text(parameters[name]))
    if (items.length > 1 && one) denied("ONE_TITLE", L("Give one video a title or a number at a time"))
    const isSeries = SERIES_FIELDS.some(name => given(parameters, name)) && !ofFile.includes("series")
    const out = change(
        items.map(item => item.mediaItemId),
        (item, was, set) => {
            for (const name of ["title", "releaseYear"])
                if (given(parameters, name) && !ofFile.includes(name)) set(name, {value: parameters[name]})
            if (isSeries) {
                const said = Object.fromEntries(
                    SERIES_FIELDS.map(name => [name, given(parameters, name) ? parameters[name] : was.series[name]])
                )
                // with no series there is no season
                set("series", text(said.seriesName) ? said : {})
            }
            for (const name of ofFile) set(name, {isOfFile: true})
        }
    )
    return {...out, leftCount: 0}
}
// An undoList: each field as it was, where it is still as that change left it. What somebody corrected since stays, as does an item that is not there any more or
// not the user's to change, and is counted (leftCount)
function takeBack(backList) {
    const isMap = value => !!value && typeof value === "object"
    if (backList.length > MOST || !backList.every(row => isMap(row) && isMap(row.was) && isMap(row.now)))
        denied("LIST_UNKNOWN", L("That is no list of what was changed"))
    const rowOf = new Map(backList.map(row => [text(row.mediaItemId), row]))
    const ids = itemsFor(Array.from(rowOf.keys()), {withTracks: false, isPart: true})
        .filter(isVideo)
        .map(item => item.mediaItemId)
    let wholeCount = 0
    const work = (item, states, set) => {
        const {was, now} = rowOf.get(item.mediaItemId)
        const asked = FIELDS.filter(name => isMap(was[name]) && isMap(now[name]))
        const due = asked.filter(name => isSameState(states[name], now[name]))
        if (due.length === asked.length) wholeCount++
        for (const name of due) set(name, was[name])
    }
    const {changedCount} = ids.length ? change(ids, work) : {changedCount: 0}
    return {changedCount, leftCount: rowOf.size - wholeCount, undoList: []}
}

// ----- keep#VideoVersion -----
// A converted copy of a film as a file beside it, another version of the film, by who manages its library. Which one: the best that was made, with the sound or the picture
// that the film has. Copies are kept by the framework for some days alone
function keep({mediaItemId}) {
    const found = videos.rowFor(mediaItemId) || missing()
    const {row, ask} = found
    if ((ask.libraries().get(row.mediaLibraryId)?.grant.level || 0) < media.MANAGE)
        denied("PERMISSION_DENIED", L("Who manages the library does that"))
    const parts = videos.partsOf([row.mediaItemId], ask).get(row.mediaItemId)
    const [copy] = videos.playable(parts).flatMap(part => bytes.filmsMade(part.file).map(made => ({...made, part})))
    if (!copy) denied("NO_COPY", L("There is no converted version now. Watch it in this browser first, and keep it then"))
    const {file} = copy.part
    const copied = sizeAndTag(copy.videoLocation)
    const refuseKnown = () => {
        if (hasContent(row.mediaItemId, copied)) denied("KEPT_ALREADY", L("This version is kept already"))
    }
    refuseKnown()
    const place = writable(catalog.placeOf(one(SOURCE, {mediaSourceId: file.mediaSourceId})))
    const extension = copy.contentType === "video/webm" ? "webm" : "mp4"
    const path = freePath(place, names.folderOf(file.path), names.stemOf(names.nameOf(file.path)), extension)
    const {tag, size, date, versionName} = written(place, copy.videoLocation, path)
    const userId = ec.user.userId
    const mediaFileId = asSystem(() =>
        apart(() => {
            find(SOURCE, {mediaSourceId: file.mediaSourceId}).forUpdate(true).one()
            moves.holdingLibrary(row.mediaLibraryId, () => null, true)
            // somebody kept it while this one was written
            if (hasContent(row.mediaItemId, copied, path)) return null
            const values = catalog.placed(path)
            // the catalog may have seen it already, as anything that is written to the drive
            const known = find(FILE, {driveId: file.driveId, pathHash: values.pathHash}).one()
            const edition = make(EDITION, {
                mediaItemId: row.mediaItemId,
                editionTypeEnumId: "MetAlternate",
                editionName: L("Converted"),
                sequenceNum: parts.editions.length + 1
            })
            const its = {
                ...values,
                mediaSourceId: file.mediaSourceId,
                driveId: file.driveId,
                mediaEditionId: edition.mediaEditionId,
                fileRoleEnumId: "MfrContent",
                contentTag: tag,
                versionName: versionName ?? null,
                fileSize: size,
                modifiedDate: date != null ? new Date(Number(date)) : null,
                quickTag: catalog.quickTagOf(join(place.root, path), Number(size) || 0),
                statusId: "MfilPresent",
                ...withWork("MwsDetails")
            }
            if (!known) return make(FILE, its).mediaFileId
            const old = known.mediaEditionId
            known.setAll(its).update()
            const [other] = old ? readIn(EDITION, "mediaEditionId", [old]) : []
            if (other) grouping.dropEmpty(other)
            return known.mediaFileId
        })
    )
    if (!mediaFileId) {
        unwritten(place, path)
        refuseKnown()
    }
    ec.logger.info(`Media item ${row.mediaItemId} has a converted version that ${userId} keeps, file ${mediaFileId}`)
    return {mediaFileId, fileName: names.nameOf(path)}
}
function sizeAndTag(location) {
    const size = Number(ec.resource.getLastChange(location)?.size) || 0
    return {size, quickTag: catalog.quickTagOf(location, size)}
}
// Whether a version of a film that is there has a content; but: a path that is not asked for
function hasContent(mediaItemId, {size, quickTag}, but = null) {
    const editions = readIn(EDITION, "mediaItemId", [mediaItemId]).map(edition => edition.mediaEditionId)
    const files = readIn(FILE, "mediaEditionId", editions, {fileRoleEnumId: "MfrContent", statusId: "MfilPresent"})
    const tagOf = file => {
        const {root} = catalog.placeOf(one(SOURCE, {mediaSourceId: file.mediaSourceId}))
        return file.quickTag || catalog.quickTagOf(join(root, file.path), size)
    }
    return !!quickTag && files.some(file => file.path !== but && Number(file.fileSize) === size && tagOf(file) === quickTag)
}
function freePath(place, folder, stem, extension) {
    for (let count = 1; count < 100; count++) {
        const path = join(folder, `${stem} web${count > 1 ? " " + count : ""}.${extension}`)
        if (catalog.isAbsent(join(place.root, path))) return path
    }
    return denied("NAME_TAKEN", L("Too many files there have its name"))
}
function written(place, from, path) {
    const stream = ec.resource.getLocationReference(from).openStream()
    if (!stream) denied("FILE_MISSING", L("A file of it is not there now"))
    try {
        const changes = ec.resource.makeChangeSet(place.root)
        changes.write(path, stream, {isNew: true})
        if (changes.commit(L("Keep a converted version of a film")).failures.length)
            denied("NOT_COPIED", L("It could not be written beside the film. The folder may be read-only, or its disk full"))
    } finally {
        stream.close()
    }
    const there = catalog.fileAt(join(place.root, path))
    if (ec.resource.digest(from) === ec.resource.digest(join(place.root, path))) return there
    unwritten(place, path)
    return denied("NOT_COPIED", L("It could not be copied"))
}
function unwritten(place, path) {
    const undo = ec.resource.makeChangeSet(place.root)
    undo.delete(path)
    undo.commit(null)
}

;({update, keep})
