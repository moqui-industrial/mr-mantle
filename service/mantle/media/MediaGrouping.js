// The items that the files of a source are (mr-home plan/design-media.md §4, Grouping). A scan has a first answer by their names (group): a photo with its motion
// video and its raw file, a film with its subtitles, a song, a book's file, and a folder of sound files as one book. What is read in the files corrects it
// (MediaDetails.js): the album of a song (MediaAlbums.js), the book of a sound file (placePart), a video that is no motion video (partVideo) or is one that
// came before its photo or after it (joinFilm), and a film whose length says that it is no version of another one (partVersions). A video whose file was
// renamed or moved is called as that says now (nameAgain). An item whose
// editions somebody joined or separated (editions in MediaItem.heldFields) is left as it is: nothing joins or leaves it by itself. Runs as the system.
// CC0 plus patent grant.
const catalog = ec.resource.script("component://mr-mantle/service/mantle/media/MediaCatalog.js")
const names = ec.resource.script("component://mr-mantle/service/mantle/media/MediaNames.js")
const films = ec.resource.script("component://mr-mantle/service/mantle/media/MediaFilmNames.js")
const moves = ec.resource.script("component://mr-mantle/service/mantle/media/MediaMoves.js")
const {dayOf, zoneAt} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaTimes.js")
const {find, rows, rowsIn, unique} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {M, SOURCE, ITEM, EDITION, FILE, now, digest, make, readIn, withWork, firstStep, heldOf} = catalog
const {folderOf, nameOf, extensionOf, plain, clip} = names
const PAGE = 500
// A video beside a photo that is longer is a video of its own
const MOTION_MOST_MS = 10000
const MOTION = ["mov", "mp4"]
const FIRST = ["heic", "heif", "jpg", "jpeg"]
const isHeld = item => heldOf(item).has("editions")

// ----- rows -----
function addEdition(mediaItemId, editionTypeEnumId, values = {}) {
    return make(EDITION, {mediaItemId, editionTypeEnumId, sequenceNum: 1, ...values}).mediaEditionId
}
function addItem(work, row, itemTypeEnumId, title, values = {}) {
    const {mediaLibraryId} = work.place.library
    const item = make(ITEM, {
        mediaLibraryId,
        mediaSourceId: row.mediaSourceId,
        itemTypeEnumId,
        title: clip(title),
        sortTitle: names.sortable(title),
        addedDate: now(),
        addedByUserId: work.addedByUserId,
        ...values
    })
    return item
}
const attach = (row, mediaEditionId, fileRoleEnumId = "MfrContent", values = {}) =>
    row.setAll({mediaEditionId, fileRoleEnumId, ...withWork(firstStep(fileRoleEnumId)), ...values}).update()

// ----- what names say -----
// New files of a source, those that share a name in one go. ids: only these. Answers {itemCount}
function group(place, {ids = null, addedByUserId = null, beat = () => {}, isInside = false} = {}) {
    const work = {place, addedByUserId, isInside, itemCount: 0, audiobooks: new Set()}
    let last = null
    for (;;) {
        const read = after => {
            const query = moves.bareFiles({mediaSourceId: place.source.mediaSourceId, workStepEnumId: null})
            if (after) query.condition("nameHash", "greater", after)
            if (ids) query.condition("mediaFileId", "in", ids)
            const slice = Array.from(query.orderBy("nameHash,mediaFileId").limit(PAGE).list())
            // files of one name are not parted by the page
            const end = slice.at(-1)?.nameHash
            const whole = slice.length < PAGE ? slice : slice.filter(row => row.nameHash !== end)
            return whole.length ? whole : slice
        }
        const slice = read(last)
        if (!slice.length) break
        beat()
        const byName = groupBy(slice)
        try {
            settleNames(work, byName)
        } catch (error) {
            // one that cannot be written stops no other
            for (const [nameHash, some] of byName)
                try {
                    settleNames(work, new Map([[nameHash, some]]))
                } catch (error) {
                    ec.logger.error(
                        `Media source ${place.source.mediaSourceId}: files ${some.map(row => row.mediaFileId).join()} are part of no item: ${catalog.told(error)}`
                    )
                }
        }
        last = Array.from(byName.keys()).at(-1)
    }
    placeSubtitles(work)
    placeCovers(work)
    return {itemCount: work.itemCount}
}
function groupBy(list) {
    const groups = new Map()
    for (const row of list) groups.set(row.nameHash, (groups.get(row.nameHash) || []).concat([row]))
    return groups
}
// The files with the same names that are there, and are part of an item already or wait for one
function knownBeside(place, nameHashes) {
    // nothing before a first scan
    const files = place.isFresh
        ? []
        : readIn(FILE, "nameHash", nameHashes, {driveId: place.source.driveId}).filter(
              row => row.mediaSourceId === place.source.mediaSourceId && !moves.isBare(row) && row.statusId === "MfilPresent"
          )
    const editions = new Map(
        readIn(
            EDITION,
            "mediaEditionId",
            files.map(row => row.mediaEditionId)
        ).map(row => [row.mediaEditionId, row])
    )
    const items = new Map(
        readIn(
            ITEM,
            "mediaItemId",
            Array.from(editions.values(), row => row.mediaItemId)
        ).map(row => [row.mediaItemId, row])
    )
    const all = files.map(row => {
        const edition = editions.get(row.mediaEditionId) || null
        return {row, edition, item: edition ? items.get(edition.mediaItemId) : null}
    })
    return nameHash => all.filter(({row}) => row.nameHash === nameHash)
}
function settleNames(work, byName) {
    const before = work.itemCount
    const ids = Array.from(byName.values()).flatMap(files => files.map(row => row.mediaFileId))
    try {
        moves.holdingLibrary(
            work.place.library.mediaLibraryId,
            () => {
                work.audiobooks.clear()
                // as they are now: another server may have had them meanwhile
                const files = groupBy(readIn(FILE, "mediaFileId", ids).filter(row => moves.isBare(row) && !row.workStepEnumId))
                const known = knownBeside(work.place, Array.from(files.keys()))
                for (const [nameHash, some] of files) settleName(work, some, known(nameHash))
                for (const mediaEditionId of work.audiobooks) orderParts(mediaEditionId)
            },
            work.isInside
        )
    } catch (error) {
        work.itemCount = before
        throw error
    }
}
function settleName(work, files, known) {
    const {mediaKindEnumId} = work.place.library
    const isBooks = mediaKindEnumId === "MlkBooks"
    const of = {photo: [], raw: [], video: [], subtitle: [], sidecar: [], audio: [], audiobook: [], book: [], cover: []}
    // one that its library's kind has no place for was there before the kind changed, and is left alone
    for (const row of files) of[names.kindIn(mediaKindEnumId, row.path)]?.push(row)
    const main = pictures(work, of, known)
    for (const row of of.audio) isBooks ? addPart(work, row) : addSong(work, row)
    for (const row of of.audiobook) addPart(work, row)
    for (const row of of.book) addBook(work, row)
    for (const row of of.cover) row.setAll({fileRoleEnumId: "MfrCover"}).update()
    // beside the picture or the film of that name, or waiting for one
    const waiting = known.filter(({row, edition}) => !edition && ["MfrSubtitle", "MfrSidecar"].includes(row.fileRoleEnumId))
    const besides = of.subtitle
        .concat(of.sidecar)
        .concat(main ? waiting.map(({row}) => row) : [])
        .map(row => [row, names.typeOf(row.path).kind === "subtitle"])
    for (const [row, isSubtitle] of besides)
        row.setAll({
            mediaEditionId: main?.mediaEditionId || null,
            fileRoleEnumId: isSubtitle ? "MfrSubtitle" : "MfrSidecar",
            languageTag: isSubtitle ? names.subtitleOf(row.path).languageTag : null
        }).update()
}

// ----- photos and videos -----
// Photos, raw files and videos of one name: a photo with its motion video and its raw file is one item. Two cameras use one name too, so what comes later is no
// part of an item that others are shown (shownBeside), and a video joins a photo that was there before only once its details fit (joinFilm). Answers the
// edition that others go beside
function pictures(work, of, known) {
    const kindOf = ({row}) => names.typeOf(row.path)?.kind
    const own = known.filter(({item, edition}) => item && edition.editionTypeEnumId === "MetOriginal")
    const free = own.filter(({item}) => !isHeld(item) && !item.removedDate)
    const photo = free.find(part => kindOf(part) === "photo")
    const raw = free.find(part => kindOf(part) === "raw")
    const isShown = part => catalog.shownBeside([part.item.mediaItemId]).size > 0
    const isRawFree = !!raw && !isShown(raw)
    const video = free.find(part => kindOf(part) === "video")
    const rank = row => (FIRST.indexOf(extensionOf(row.path)) + 1 || FIRST.length + 1) + row.path
    const photos = of.photo.sort((left, right) => (rank(left) < rank(right) ? -1 : 1))
    let main = photo
        ? {mediaItemId: photo.item.mediaItemId, mediaEditionId: photo.edition.mediaEditionId, item: photo.item}
        : null
    let isNewMain = false
    for (const row of photos) {
        if (!main && isRawFree) {
            // the camera's raw file was there first: the photo is what is shown
            const {item, edition} = raw
            edition.setAll({editionTypeEnumId: "MetAlternate", editionName: "Raw", sequenceNum: 2}).update()
            main = {mediaItemId: item.mediaItemId, mediaEditionId: addEdition(item.mediaItemId, "MetOriginal"), item}
        } else {
            const made = addPhoto(work, row)
            if (!main) {
                main = made
            } else {
                attach(row, made.mediaEditionId)
                continue
            }
        }
        attach(row, main.mediaEditionId)
        isNewMain = true
    }
    let rawMain = photo && of.raw.length && isShown(photo) ? null : main
    for (const row of of.raw) {
        const beside = rawMain || (isRawFree ? {mediaItemId: raw.item.mediaItemId} : null)
        if (beside) attach(row, addEdition(beside.mediaItemId, "MetAlternate", {editionName: "Raw", sequenceNum: 2}))
        else {
            rawMain = addPhoto(work, row)
            attach(row, rawMain.mediaEditionId)
        }
    }
    const hasMotion = main && hasFilm(main.mediaItemId)
    const isMotion = row => isNewMain && !hasMotion && of.video.length === 1 && !video && MOTION.includes(extensionOf(row.path))
    let film = null
    for (const row of of.video) {
        if (isMotion(row)) {
            attach(row, addEdition(main.mediaItemId, "MetMotion", {sequenceNum: 3}))
            continue
        }
        const made = addVideo(work, row)
        attach(row, made.mediaEditionId)
        film = film || made
    }
    // the video came before its photo
    if (isNewMain && video && !of.video.length && !hasMotion) asFilm(main.item, video)
    return (
        main ||
        rawMain ||
        film ||
        (video ? {mediaEditionId: video.edition.mediaEditionId} : null) ||
        (raw ? {mediaEditionId: raw.edition.mediaEditionId} : null)
    )
}
const hasFilm = mediaItemId =>
    readIn(
        FILE,
        "mediaEditionId",
        rows(EDITION, {mediaItemId, editionTypeEnumId: "MetMotion"}).map(edition => edition.mediaEditionId),
        {statusId: "MfilPresent"}
    ).length > 0
// Whether somebody did anything with an item: corrected or shared it, put it in a collection, or began to watch it
function isUsed(item) {
    const {mediaItemId} = item
    const editions = rows(EDITION, {mediaItemId}).map(edition => edition.mediaEditionId)
    return (
        heldOf(item).size > 0 ||
        ["MediaShare", "MediaCollectionItem", "MediaItemUser"].some(name => rows(M + name, {mediaItemId}).length > 0) ||
        rows(M + "MediaCollection", {coverItemId: mediaItemId}).length > 0 ||
        ["MediaProgress", "MediaProgressDevice", "MediaBookmark"].some(
            name => readIn(M + name, "mediaEditionId", editions).length > 0
        )
    )
}
// A video of its own is the motion of the photo of its name, once it is known to be as short as one and of the photo's time, and while it is nobody's yet. Answers
// whether it is that now
function asFilm(photoItem, {row, edition, item}) {
    const {durationMs, takenLocal, takenZone, takenSourceEnumId} = item
    const said = {durationMs, takenLocal: takenSourceEnumId === "MtsCamera" && takenZone ? takenLocal : null}
    const isAlone = item.itemTypeEnumId === "MitVideo" && rows(EDITION, {mediaItemId: item.mediaItemId}).length === 1
    if (!isAlone || !MOTION.includes(extensionOf(row.path)) || !(Number(durationMs) > 0)) return false
    // nobody sees the video by its photo who did not see it
    if (isNoFilm(said, photoItem) || isUsed(item) || catalog.shownBeside([photoItem.mediaItemId]).size) return false
    catalog.mergeItem(item.mediaItemId, photoItem.mediaItemId)
    const [kept] = rowsIn(EDITION, "mediaEditionId", [edition.mediaEditionId])
    kept.setAll({editionTypeEnumId: "MetMotion", sequenceNum: 3}).update()
    return true
}
// The same for a video whose details were read just now, when its photo is there already
function joinFilm(place, row, edition, item) {
    if (isHeld(item) || item.removedDate) return false
    const parts = knownBeside(place, [row.nameHash])(row.nameHash).filter(
        part => part.item && !part.item.removedDate && part.edition.editionTypeEnumId === "MetOriginal"
    )
    const ofKind = kind => parts.filter(part => names.typeOf(part.row.path)?.kind === kind)
    const photo = ofKind("photo").find(part => part.item.itemTypeEnumId === "MitPhoto" && !isHeld(part.item))
    if (!photo || ofKind("video").length !== 1 || hasFilm(photo.item.mediaItemId)) return false
    return asFilm(photo.item, {row, edition, item})
}
function added(work, item, editionType = "MetOriginal", values = {}) {
    work.itemCount++
    return {mediaItemId: item.mediaItemId, mediaEditionId: addEdition(item.mediaItemId, editionType, values), item}
}
const dayAt = (place, row) => dayOf(row, {zone: zoneAt(place)})
const addPhoto = (work, row) =>
    added(work, addItem(work, row, "MitPhoto", names.stemOf(nameOf(row.path)), dayAt(work.place, row)))
function addVideo(work, row) {
    const {place} = work
    const day = dayAt(place, row)
    const said = filmNamed(place, row.path, day)
    if (!said) return added(work, addItem(work, row, "MitVideo", names.stemOf(nameOf(row.path)), day))
    const {title, releaseYear, versionName, groupKey} = said
    const film = said.isVersion ? filmBy(place, groupKey) : null
    if (film) {
        const count = rows(EDITION, {mediaItemId: film.mediaItemId}).length
        const editionName = versionName || extensionOf(row.path).toUpperCase()
        const mediaEditionId = addEdition(film.mediaItemId, "MetAlternate", {editionName, sequenceNum: count + 1})
        return {mediaItemId: film.mediaItemId, mediaEditionId, item: film}
    }
    const item = addItem(work, row, "MitVideo", title, {...day, releaseYear, groupKey: said.isVersion ? groupKey : null})
    if (said.seriesName) setSeries(item, said)
    return added(work, item, "MetOriginal", {editionName: versionName})
}

// ----- films, their versions, and episodes -----
const plainTitle = title => plain(title.replace(/[()[\]{}]/g, " ")) || title
// What names say of a film or an episode, with what all versions of it agree on (groupKey): the title and the year, or without a year the title and the folder. Null for a video that
// somebody made, in a library of photos too or with a name that is a day. In a library of everything only a name with a season and a number is an episode
function filmNamed({library, top}, path, day) {
    const isFilms = library.mediaKindEnumId === "MlkVideos"
    if (!isFilms && library.mediaKindEnumId !== "MlkMixed") return null
    const keyed = parts => digest(parts.join("\n"))
    const episode = films.episodeOf(path, top, {isSure: !isFilms})
    if (episode) {
        const {seriesName, season, episode: number, lastEpisode} = episode
        const groupKey = keyed(["episode", plainTitle(seriesName), season, films.numberText(number, lastEpisode)])
        return {...episode, title: episode.title || films.calledAs(episode), releaseYear: null, groupKey}
    }
    if (!isFilms || day.takenSourceEnumId === "MtsName") return null
    const film = films.filmOf(path)
    return {...film, groupKey: keyed(["film", plainTitle(film.title), film.releaseYear || folderOf(path)])}
}
// The film that another version joins, by the name that its main file has now: none of which somebody said what it is, and none that others are shown, who would see more by it
const SAID = ["editions", "title", "releaseYear", "series"]
function filmBy({library: {mediaLibraryId}}, groupKey) {
    const isOpen = item => !item.removedDate && !SAID.some(name => heldOf(item).has(name))
    const found = rowsIn(ITEM, "groupKey", [groupKey], {mediaLibraryId, itemTypeEnumId: "MitVideo"}).filter(
        item => isOpen(item) && isNamed(item, groupKey)
    )
    const shown = catalog.shownBeside(found.map(item => item.mediaItemId))
    return found.find(item => !shown.has(item.mediaItemId)) || null
}
const placeOfFile = ({mediaSourceId}) => catalog.placeOf(rowsIn(SOURCE, "mediaSourceId", [mediaSourceId])[0])
function isNamed({mediaItemId}, groupKey) {
    const editions = rows(EDITION, {mediaItemId, editionTypeEnumId: "MetOriginal"}).map(row => row.mediaEditionId)
    const files = readIn(FILE, "mediaEditionId", editions, {fileRoleEnumId: "MfrContent"})
    return files.length > 0 && files.every(file => wordOf(file, file.path).groupKey === groupKey)
}
// What the name of a video says of it, in the form of filmNamed; groupKey is null for one that no other file is a version of
function wordOf(file, path, place = placeOfFile(file)) {
    const said = filmNamed(place, path, dayAt(place, {...file.getMap(), path}))
    if (!said) return {title: names.stemOf(nameOf(path)), releaseYear: null, versionName: null, groupKey: null}
    return {...said, groupKey: said.isVersion ? said.groupKey : null}
}
// The file of a video was at another path before (was: {mediaSourceId, path}): what its name says now goes for all that nobody corrected, and what the file itself says, which goes
// before its name, is read again. Which films are versions of one stays: people have places in them
function nameAgain(file, was) {
    if (file.fileRoleEnumId !== "MfrContent" || names.typeOf(file.path)?.kind !== "video") return
    const [edition] = readIn(EDITION, "mediaEditionId", [file.mediaEditionId])
    const [item] = edition ? readIn(ITEM, "mediaItemId", [edition.mediaItemId]) : []
    if (item?.itemTypeEnumId !== "MitVideo") return
    const [before, said] = [wordOf(file, was.path, placeOfFile(was)), wordOf(file, file.path)]
    if (JSON.stringify(before) === JSON.stringify(said)) return
    const isMain = edition.editionTypeEnumId === "MetOriginal"
    const versionName = (word, path) => word.versionName || (isMain ? null : extensionOf(path).toUpperCase())
    // one that has its name of the file, and of nobody
    if ((edition.editionName ?? null) === versionName(before, was.path))
        catalog.write(edition, {editionName: versionName(said, file.path)})
    if (!isMain) return
    const held = heldOf(item)
    const {title, releaseYear, groupKey, seriesName = null, season = null, episode = null, lastEpisode = null} = said
    catalog.write(item, {
        groupKey,
        ...(held.has("title") ? {} : {title: clip(title), sortTitle: names.sortable(title)}),
        ...(held.has("releaseYear") ? {} : {releaseYear})
    })
    setSeries(item, {seriesName, season, episode, lastEpisode})
    if (file.statusId === "MfilPresent") file.setAll(withWork("MwsDetails")).update()
}
// A film that is longer or shorter than the main one of its item is another film, or another cut of it: a place in one is none in the other
const SAME_LENGTH = 0.02
// The versions of a film whose lengths are known by now are each an item of its own, where they differ from the main one. Answers the item that the edition is of then
function partVersions(place, item, edition) {
    if (isHeld(item) || item.itemTypeEnumId !== "MitVideo") return item
    const editions = rows(EDITION, {mediaItemId: item.mediaItemId})
    const length = Number(editions.find(row => row.editionTypeEnumId === "MetOriginal")?.durationMs) || 0
    const isOther = row =>
        row.editionTypeEnumId === "MetAlternate" &&
        Number(row.durationMs) > 0 &&
        Math.abs(Number(row.durationMs) - length) > length * SAME_LENGTH
    let its = item
    for (const other of length ? editions.filter(isOther) : []) {
        const [file] = rows(FILE, {mediaEditionId: other.mediaEditionId, fileRoleEnumId: "MfrContent"})
        if (!file) continue
        const work = {place, addedByUserId: item.addedByUserId}
        const title = clip(`${item.title} (${other.editionName || nameOf(file.path)})`)
        const own = addItem(work, file, "MitVideo", title, {
            ...dayAt(place, file),
            releaseYear: item.releaseYear ?? null,
            durationMs: other.durationMs
        })
        for (const link of rows(M + "MediaItemSeries", {mediaItemId: item.mediaItemId}))
            ec.entity
                .makeValue(M + "MediaItemSeries")
                .setAll({...link.getMap(), mediaItemId: own.mediaItemId})
                .create()
        other.setAll({mediaItemId: own.mediaItemId, editionTypeEnumId: "MetOriginal", sequenceNum: 1}).update()
        if (other.mediaEditionId === edition.mediaEditionId) its = own
    }
    return its
}
// The series of an episode, in place of the one that it had: {seriesName, season, episode, lastEpisode}. No seriesName: none
function setSeries(item, {seriesName, season, episode, lastEpisode}) {
    if (heldOf(item).has("series")) return
    const {mediaItemId, mediaLibraryId} = item
    const name = clip(seriesName)
    const link = M + "MediaItemSeries"
    const known = name
        ? rows(M + "MediaSeries", {mediaLibraryId}).find(row => plainTitle(row.seriesName) === plainTitle(name))
        : null
    const old = rows(link, {mediaItemId})
    const values = {
        groupText: season == null ? null : String(season),
        sequenceText: films.numberText(episode, lastEpisode) || null,
        sequenceNum: episode ?? null
    }
    const isSame = row =>
        row.mediaSeriesId === known?.mediaSeriesId &&
        row.groupText === values.groupText &&
        row.sequenceText === values.sequenceText
    if (name ? old.length === 1 && isSame(old[0]) : !old.length) return
    catalog.withoutUnused([mediaItemId], () => {
        for (const row of old) row.delete()
        if (!name) return
        const {mediaSeriesId} = known || make(M + "MediaSeries", {mediaLibraryId, seriesName: name})
        ec.entity
            .makeValue(link)
            .setAll({mediaItemId, mediaSeriesId, ...values})
            .create()
    })
}
// Subtitles that wait for their film: with names that are not the film's, as "Film.en.srt" beside "Film 1080p.mkv", or in a folder Subs beside it. Of several films there the one that
// they name; one that names none goes to the only film of the folder
function placeSubtitles(work) {
    const {place} = work
    const {mediaSourceId, driveId} = place.source
    const waiting = Array.from(
        find(FILE, {mediaSourceId, fileRoleEnumId: "MfrSubtitle", mediaEditionId: null, statusId: "MfilPresent"})
            .orderByKey()
            .limit(5000)
            .list()
    )
    if (!waiting.length) return
    // Subs/2_English.srt is as a file of the folder above
    const placeOf = row => {
        const key = names.partsKey(row.path)
        return {row, folder: folderOf(key), stem: nameOf(key)}
    }
    const all = waiting.map(placeOf)
    const beside = readIn(FILE, "folderHash", unique(all.map(({folder}) => digest(folder))), {
        driveId,
        fileRoleEnumId: "MfrContent",
        statusId: "MfilPresent"
    }).filter(row => row.mediaEditionId && names.typeOf(row.path)?.kind === "video")
    const editions = new Map(
        readIn(
            EDITION,
            "mediaEditionId",
            beside.map(row => row.mediaEditionId)
        ).map(row => [row.mediaEditionId, row])
    )
    const byFolder = Map.groupBy(beside, row => folderOf(row.path))
    const numbersOf = path => {
        const said = films.episodeOf(path, place.top)
        return said && [said.season, said.episode].join("x")
    }
    const isOf = ({row, stem}) => {
        const path = folderOf(row.path) + "/" + stem + ".srt"
        const numbers = numbersOf(path)
        const title = plainTitle(films.filmOf(path).title)
        return film => (numbers ? numbersOf(film.path) === numbers : plainTitle(films.filmOf(film.path).title) === title)
    }
    for (const one of all) {
        const there = byFolder.get(one.folder) || []
        const isOnly = unique(there.map(film => editions.get(film.mediaEditionId)?.mediaItemId)).length === 1
        const named = one.stem ? there.filter(isOf(one)) : []
        const [film] = named.length ? named : isOnly && !numbersOf(one.row.path) ? there : []
        if (!film) continue
        const {languageTag} = names.subtitleOf(one.row.path)
        one.row.setAll({mediaEditionId: film.mediaEditionId, languageTag}).update()
    }
}
// Whether the details of a video say that it is no motion video: longer than one, or of another time than its photo
function isNoFilm({durationMs, takenLocal}, item) {
    const seconds = text => (text ? Date.parse(text.slice(0, 19) + "Z") / 1000 : null)
    const [mine, photos] = [seconds(takenLocal), item.takenSourceEnumId === "MtsCamera" ? seconds(item.takenLocal) : null]
    const isLong = Number(durationMs) > MOTION_MOST_MS
    return isLong || (mine != null && photos != null && Math.abs(mine - photos) > 60 && Math.abs(mine - photos) % 900 > 60)
}
// A motion video that is none is an item of its own
function partVideo(place, fileRow, edition, item, said) {
    if (edition.editionTypeEnumId !== "MetMotion" || isHeld(item) || !isNoFilm(said, item)) return null
    const work = {place, addedByUserId: item.addedByUserId, itemCount: 0}
    const own = addItem(work, fileRow, "MitVideo", names.stemOf(nameOf(fileRow.path)), dayAt(place, fileRow))
    edition.setAll({mediaItemId: own.mediaItemId, editionTypeEnumId: "MetOriginal", sequenceNum: 1}).update()
    return own
}

// ----- creators and tags -----
// Several names in one text, as tags have them
const listed = value =>
    String(value || "")
        .split(/\s*[;\0]\s*/)
        .filter(Boolean)
function named(entityName, key, mediaLibraryId, conditions, values) {
    const [found] = rows(M + entityName, {mediaLibraryId, ...conditions})
    return (found || make(M + entityName, {mediaLibraryId, ...conditions, ...values}))[key]
}
// Who made an item in a role, in place of those it had in it
function setCreators(item, roleEnumId, list, mediaEditionId = null) {
    const wanted = unique(list.map(name => clip(name))).slice(0, 20)
    if (heldOf(item).has("creators")) return
    const {mediaItemId, mediaLibraryId} = item
    const ids = wanted.map(creatorName =>
        named("MediaCreator", "mediaCreatorId", mediaLibraryId, {creatorName}, {sortName: names.sortable(creatorName)})
    )
    const link = M + "MediaItemCreator"
    const old = rows(link, {mediaItemId, roleEnumId, mediaEditionId})
    if (old.map(row => row.mediaCreatorId).join() === ids.join()) return
    catalog.withoutUnused([mediaItemId], () => {
        for (const row of old) row.delete()
        for (const [index, mediaCreatorId] of ids.entries())
            make(link, {mediaItemId, mediaEditionId, mediaCreatorId, roleEnumId, sequenceNum: index + 1})
    })
}
function setTags(item, tagTypeEnumId, list) {
    if (heldOf(item).has("tags")) return
    const {mediaItemId, mediaLibraryId} = item
    const ids = new Set(
        unique(list.map(name => clip(name)))
            .slice(0, 200)
            .map(tagName => named("MediaTag", "mediaTagId", mediaLibraryId, {tagTypeEnumId, tagName}, {}))
    )
    const link = M + "MediaItemTag"
    const old = rows(link, {mediaItemId})
    const ofType = new Set(
        readIn(
            M + "MediaTag",
            "mediaTagId",
            old.map(row => row.mediaTagId),
            {tagTypeEnumId}
        ).map(row => row.mediaTagId)
    )
    const has = new Set(old.map(row => row.mediaTagId))
    catalog.withoutUnused([mediaItemId], () => {
        for (const row of old) if (ofType.has(row.mediaTagId) && !ids.has(row.mediaTagId)) row.delete()
        for (const mediaTagId of ids)
            if (!has.has(mediaTagId)) ec.entity.makeValue(link).setAll({mediaItemId, mediaTagId}).create()
    })
}

// ----- songs -----
function addSong(work, row) {
    const {title, trackNum, discNum} = names.songOf(row.path, work.place.top)
    attach(row, added(work, addItem(work, row, "MitTrack", title, {trackNum, discNum})).mediaEditionId)
}
// Without the folder of one disc
const albumFolder = path => {
    const folder = folderOf(path)
    return names.isDiscFolder(nameOf(folder)) ? folderOf(folder) : folder
}

// ----- books -----
// The book of a title in a folder. One that only the names of sound files speak for has ~ before it, until a file says its title
const bookKey = (path, title) => digest(["book", albumFolder(path), plain(title) || title].join("\n"))
function booksBy(place, key) {
    const {mediaLibraryId} = place.library
    const found = rowsIn(ITEM, "groupKey", [key, "~" + key], {mediaLibraryId, itemTypeEnumId: "MitBook"})
    return found.filter(item => !isHeld(item) && !item.removedDate)
}
// The one of these books that an edition of another kind joins, as with the versions of a film: its main file still has that name, nobody said which book it is, it is by no other author,
// and it is none that others are shown, who would see more by it. Two files of one kind and title are two books
const SAID_OF_BOOK = ["editions", "title", "creators", "series", "releaseYear"]
function bookFor(place, books, key, type, author) {
    const free = books.filter(
        item =>
            !SAID_OF_BOOK.some(name => heldOf(item).has(name)) &&
            !rows(EDITION, {mediaItemId: item.mediaItemId, editionTypeEnumId: type}).length &&
            isBookNamed(place, item, key) &&
            !isByOther(item, author)
    )
    const shown = free.length ? catalog.shownBeside(free.map(item => item.mediaItemId)) : new Set()
    return free.find(item => !shown.has(item.mediaItemId)) || null
}
// The main files of a book are its EPUB, else its PDF, else its sound files, which have a name by their folder or the title that they said
function isBookNamed({top}, {mediaItemId, title}, key) {
    const editions = rows(EDITION, {mediaItemId})
    const main = ["MetEpub", "MetPdf", "MetAudiobook"]
        .map(type => editions.filter(row => row.editionTypeEnumId === type))
        .find(some => some.length)
    const files = readIn(
        FILE,
        "mediaEditionId",
        (main || []).map(row => row.mediaEditionId),
        {fileRoleEnumId: "MfrContent"}
    )
    const titlesOf = ({path}) =>
        names.typeOf(path)?.kind === "book"
            ? [names.bookOf(path, top).title]
            : [title, names.bookFolderOf(path, top)?.title, names.partOf(nameOf(path)).title].filter(Boolean)
    return files.length > 0 && files.every(file => titlesOf(file).some(name => bookKey(file.path, name) === key))
}
function addBook(work, row) {
    const {title, author} = names.bookOf(row.path, work.place.top)
    const type = extensionOf(row.path) === "pdf" ? "MetPdf" : "MetEpub"
    const key = bookKey(row.path, title)
    const book = bookFor(work.place, booksBy(work.place, key), key, type, author)
    if (book) {
        notAllOf(book, null)
        return attach(row, addEdition(book.mediaItemId, type, {sequenceNum: 2}))
    }
    const made = added(work, addItem(work, row, "MitBook", title, {groupKey: key}), type)
    if (author) setCreators(made.item, "McroAuthor", [author])
    attach(row, made.mediaEditionId)
}
// Whether a book names an author and none who has a word of this name
function isByOther({mediaItemId}, author) {
    const links = rows(M + "MediaItemCreator", {mediaItemId, roleEnumId: "McroAuthor"})
    const known = readIn(
        M + "MediaCreator",
        "mediaCreatorId",
        links.map(link => link.mediaCreatorId)
    )
    const wordsOf = name =>
        plain(name)
            .split(" ")
            .filter(word => word.length > 1)
    const all = new Set(known.flatMap(row => wordsOf(row.creatorName)))
    return !!author && all.size > 0 && !wordsOf(author).some(word => all.has(word))
}
// A sound file of a book: a file of its own (.m4b), with others whose names say that they are its parts, or one of a folder that is a book
function addPart(work, row) {
    const isOwn = extensionOf(row.path) === "m4b"
    const folder = names.bookFolderOf(row.path, work.place.top)
    const named = names.partOf(nameOf(row.path))
    const {title, author} = isOwn || !folder ? {title: named.title, author: folder?.author} : folder
    const {book, mediaEditionId} = audiobookOf(work, row, title, author, false)
    attach(row, mediaEditionId)
    work.audiobooks.add(mediaEditionId)
    return book
}
// A book or an album that the files of one other made (fromItemId) has a file that was not of that
function notAllOf(book, fromItemId) {
    if (book.fromItemId && book.fromItemId !== fromItemId) book.setAll({fromItemId: null}).update()
}
// The audiobook edition of the book of a title in the folder of a file, made when there is none. fromItemId: the book that the file is of until now
function audiobookOf(work, row, title, author, isTold, fromItemId = null) {
    const key = bookKey(row.path, title)
    const books = booksBy(work.place, key)
    // one that has sound files has all of them that say so
    const isHeard = item => rows(EDITION, {mediaItemId: item.mediaItemId, editionTypeEnumId: "MetAudiobook"}).length > 0
    const found = books.find(isHeard) || bookFor(work.place, books, key, "MetAudiobook", author)
    const book = found || addItem(work, row, "MitBook", title, {groupKey: (isTold ? "" : "~") + key, fromItemId})
    if (found) notAllOf(found, fromItemId)
    else {
        work.itemCount++
        if (author) setCreators(book, "McroAuthor", [author])
    }
    const [edition] = rows(EDITION, {mediaItemId: book.mediaItemId, editionTypeEnumId: "MetAudiobook"})
    const mediaEditionId = edition?.mediaEditionId || addEdition(book.mediaItemId, "MetAudiobook", {sequenceNum: found ? 2 : 1})
    return {book, mediaEditionId}
}
// The book that the tags of a sound file name. The first file that says a title gives it to the book that its folder's name made; a file of another title in
// that folder is of another book. A book whose files all say the same other title is that book still, with its shares and all that people did with it: once the last
// of them says so it has the edition that the others made. One whose files went to a book that has more goes there with what people did, but no share
function placePart(place, fileRow, edition, item, {title, author}) {
    const told = clip(title)
    if (!told || isHeld(item)) return item
    const key = bookKey(fileRow.path, told)
    if (item.groupKey === key) return item
    const isByName = String(item.groupKey || "").startsWith("~")
    const others = booksBy(place, key)
    const other = others.find(row => row.mediaItemId === item.mediaItemId) || others[0] || null
    const isAlone = rows(EDITION, {mediaItemId: item.mediaItemId}).length === 1
    const isWhole =
        !other && isAlone && rows(FILE, {mediaEditionId: edition.mediaEditionId, fileRoleEnumId: "MfrContent"}).length === 1
    const rename = () => {
        const [kept] = rowsIn(ITEM, "mediaItemId", [item.mediaItemId])
        const values = {groupKey: key}
        if (!heldOf(item).has("title")) Object.assign(values, {title: told, sortTitle: names.sortable(told)})
        kept.setAll(values).update()
        if (author) setCreators(kept, "McroAuthor", [author])
        return kept
    }
    if (isWhole || (isByName && (!other || other.mediaItemId === item.mediaItemId))) return rename()
    const work = {place, addedByUserId: item.addedByUserId, itemCount: 0}
    const {book, mediaEditionId} = audiobookOf(work, fileRow, told, author, true, item.mediaItemId)
    fileRow.setAll({mediaEditionId}).update()
    for (const id of [edition.mediaEditionId, mediaEditionId]) orderParts(id)
    if (rows(FILE, {mediaEditionId: edition.mediaEditionId}).length) return book
    catalog.movePlaces(edition.mediaEditionId, mediaEditionId)
    const isSameBook = isAlone && book.fromItemId === item.mediaItemId && !isHeld(book) && !isShared(book)
    if (isSameBook) catalog.mergeItem(book.mediaItemId, item.mediaItemId)
    else if (isAlone) catalog.mergeItem(item.mediaItemId, book.mediaItemId)
    dropEmpty(rowsIn(EDITION, "mediaEditionId", [edition.mediaEditionId])[0])
    return isSameBook ? rename() : book
}
const isShared = ({mediaItemId}) => rows(M + "MediaShare", {mediaItemId}).length > 0
// An edition that no file is of any more, with its item when that has nothing else
function dropEmpty({mediaEditionId, mediaItemId}) {
    if (rows(FILE, {mediaEditionId}).length) return
    for (const entityName of [
        "MediaChapter",
        "MediaItemCreator",
        "MediaProgress",
        "MediaProgressDevice",
        "MediaBookmark",
        "MediaEdition"
    ])
        find(M + entityName, {mediaEditionId}).deleteAll()
    if (!rows(EDITION, {mediaItemId}).length) catalog.dropItems([mediaItemId])
}
// The parts of an audiobook in the order of their names, 2 before 10
const natural = path => path.toLowerCase().replace(/\d+/g, digits => digits.padStart(8, "0"))
// The place that a track number and a disc say, or null (MediaFile.trackOrder)
const trackOrder = ({trackNum, discNum}) => (trackNum == null ? null : (Number(discNum) || 1) * 100000 + Number(trackNum))
// The parts of an audiobook in the order of their tracks where all have one, else in that of their names, as a person counts. A part that is new in a book which is in the order of its tracks
// has the place that its name says, or is the last one, until its file is read; the others stay in their order
function orderParts(mediaEditionId) {
    const parts = rows(FILE, {mediaEditionId, fileRoleEnumId: "MfrContent"}).map(row => ({row, key: natural(row.path)}))
    const placeOf = ({row}) => (row.trackOrder == null ? null : Number(row.trackOrder))
    const old = parts.filter(({row}) => row.partNum != null)
    const known = old.length ? old : parts
    if (known.length && known.every(part => placeOf(part) != null)) {
        let last = Math.max(...known.map(placeOf))
        for (const part of parts.filter(part => placeOf(part) == null).sort(byKey)) {
            const said = trackOrder(names.songOf(part.row.path, null))
            const isFree = said != null && !parts.some(other => placeOf(other) === said)
            part.row.setAll({trackOrder: isFree ? said : ++last}).update()
        }
    }
    const places = parts.map(placeOf)
    // numbers that many have, as those of discs that do not say which they are, say no order
    const isOrder = !places.includes(null) && parts.length - new Set(places).size <= Math.max(1, parts.length / 10)
    parts.sort((left, right) => (isOrder ? placeOf(left) - placeOf(right) : 0) || byKey(left, right))
    for (const [index, {row}] of parts.entries()) if (Number(row.partNum) !== index + 1) row.setAll({partNum: index + 1}).update()
}
const byKey = (left, right) => (left.key < right.key ? -1 : left.key > right.key ? 1 : 0)
// What the tags of a part say of its place, unless a person said it. The others move with it
function placeInOrder(book, fileRow, said) {
    const order = trackOrder(said)
    if (order == null || order === Number(fileRow.trackOrder) || heldOf(book).has("partOrder")) return
    fileRow.setAll({trackOrder: order}).update()
    orderParts(fileRow.mediaEditionId)
}
// A new song whose album is an audiobook by now is a part of it: {book, edition}, or null. Not one that somebody has in a list of theirs
function bookOfSong(place, fileRow, song, title) {
    const books = title && !song.parentItemId && !isHeld(song) ? booksBy(place, bookKey(fileRow.path, title)) : []
    const spokenOf = ({mediaItemId}) => rows(EDITION, {mediaItemId, editionTypeEnumId: "MetAudiobook"})[0]
    const book = books.find(spokenOf)
    const edition = book && spokenOf(book)
    const {mediaItemId} = song
    const isTheirs = () =>
        ["MediaCollectionItem", "MediaItemUser", "MediaShare"].some(name => rows(M + name, {mediaItemId}).length > 0)
    if (!edition || isTheirs()) return null
    fileRow.setAll({mediaEditionId: edition.mediaEditionId}).update()
    catalog.dropItems([mediaItemId])
    notAllOf(book, null)
    orderParts(edition.mediaEditionId)
    return {book, edition}
}

// ----- covers -----
const waitingCovers = driveId => find(FILE, {driveId, fileRoleEnumId: "MfrCover", mediaEditionId: null, statusId: "MfilPresent"})
// The cover in the folder of an album's song, or in the one above for a disc's folder
function coverOf(place, item, path) {
    if (item.coverFileId || heldOf(item).has("coverFileId")) return
    const folders = unique([folderOf(path), albumFolder(path)])
        .concat(folderOf(path) ? [] : [""])
        .map(digest)
    const [cover] = Array.from(
        waitingCovers(place.source.driveId).condition("folderHash", "in", folders).orderBy("path").limit(1).list()
    )
    if (cover) giveCover(item, cover)
}
// The picture in a sound file itself, when there is no cover beside it
function coverIn(item, fileRow) {
    const [row] = rowsIn(ITEM, "mediaItemId", [item.mediaItemId])
    if (!row.coverFileId && !heldOf(row).has("coverFileId")) row.setAll({coverFileId: fileRow.mediaFileId}).update()
}
function giveCover(item, cover) {
    const editions = rows(EDITION, {mediaItemId: item.mediaItemId})
    if (!editions.length) return
    cover.setAll({mediaEditionId: editions[0].mediaEditionId, ...withWork("MwsPictures")}).update()
    const [row] = rowsIn(ITEM, "mediaItemId", [item.mediaItemId])
    // before the cover that is in a book, or the first page of a PDF
    const [known] = row.itemTypeEnumId === "MitBook" ? readIn(FILE, "mediaFileId", [row.coverFileId]) : []
    const isOpen = !row.coverFileId || known?.fileRoleEnumId === "MfrContent"
    if (isOpen && !heldOf(row).has("coverFileId")) row.setAll({coverFileId: cover.mediaFileId}).update()
}
// Covers that wait: of the one film or book in their folder. That of an album waits until a song's tags name it. In a library of everything one beside
// photos alone is a photo
function placeCovers(work) {
    const {place} = work
    const {mediaSourceId, driveId} = place.source
    const covers = Array.from(waitingCovers(driveId).condition("mediaSourceId", mediaSourceId).orderByKey().limit(5000).list())
    if (!covers.length) return
    const beside = readIn(
        FILE,
        "folderHash",
        covers.map(cover => cover.folderHash),
        {driveId, fileRoleEnumId: "MfrContent"}
    )
    const editions = new Map(
        readIn(
            EDITION,
            "mediaEditionId",
            beside.map(row => row.mediaEditionId)
        ).map(row => [row.mediaEditionId, row.mediaItemId])
    )
    const items = new Map(readIn(ITEM, "mediaItemId", Array.from(editions.values())).map(row => [row.mediaItemId, row]))
    for (const cover of covers) {
        const own = unique(beside.filter(row => row.folderHash === cover.folderHash).map(row => editions.get(row.mediaEditionId)))
            .map(id => items.get(id))
            .filter(Boolean)
        const others = own.filter(item => item.itemTypeEnumId !== "MitPhoto")
        moves.holdingLibrary(
            place.library.mediaLibraryId,
            () => {
                const [row] = rowsIn(FILE, "mediaFileId", [cover.mediaFileId])
                if (!row || row.mediaEditionId) return
                if (others.length === 1 && ["MitVideo", "MitBook"].includes(others[0].itemTypeEnumId)) {
                    if (!others[0].coverFileId && !isHeld(others[0])) giveCover(others[0], row)
                } else if (own.length && !others.length) attach(row, addPhoto(work, row).mediaEditionId)
            },
            work.isInside
        )
    }
}

;({
    group,
    coverIn,
    placePart,
    partVideo,
    partVersions,
    filmNamed,
    wordOf,
    nameAgain,
    joinFilm,
    setSeries,
    orderParts,
    trackOrder,
    placeInOrder,
    bookOfSong,
    dropEmpty,
    setCreators,
    setTags,
    listed,
    notAllOf,
    isShared,
    albumFolder,
    bookKey,
    coverOf,
    dayAt,
    addItem,
    added,
    isHeld,
    waitingCovers
})
