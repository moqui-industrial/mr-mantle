// The bytes of a file of Media for the route /apps/mediaFile (mr-home plan/design-media.md §8; MediaItemServices.xml open#MediaFile): whether the user may
// have what is asked for, in any household of theirs, and where it is, pinned to the revision that the address names. What is not there and what is not
// theirs have one answer. The file is asked of its storage first, so one that went away is not there, and one that was changed since the last scan has
// changed, with no error that names a place in the storage.
//
// The original of a photo is a download. Sound, a film, a book and subtitles are played or read from theirs, with no right to download. Who is not to
// see where a photo was taken has a copy that says nothing of it, made once and kept with the variants of the framework (media@variant-location). Who is not to
// see where a film or a sound was made has a copy too, which the media helper makes on the first ask and the framework keeps (media/plain-copies): until it is
// there they are to ask again, and where none can be made there is nothing for them. A smaller picture is drawn anew, and says nothing either. Subtitles and other
// text go to them only in a library of films, music or books: in one with photos they come from a camera or a drone, which writes its position into them in
// many ways. A PDF and an EPUB are sent as they are to who may save them; who may not has the ranges of a PDF that a reader asks for, and an EPUB by its members
// (MediaBookParts.js). That keeps no copy from being made of what a page shows.
//
// Of a sound or a film that browsers do not play there is a copy that they do (playable), made once by the media helper and kept with the variants of the
// framework: of the copy that does not say where it was made, for who is not to see that. Of a film the picture or the sound may stay as it is (keeps), for a browser that
// plays the one and not the other, or not the container. While it is made the answer says how far it is, and it is broken off when nobody asks any more.
//
// Subtitles are sent as WebVTT, a file of them or one of the streams of a film (track), and a chapter of a film has a picture (chapter), by its number: no other
// time of a film can be asked for. Both have the access of the film.
//
// The address and the ETag of a file on a disk have a name in place of its tag, which is its size and the times it was changed. Pages take it from
// revisionOf.
// CC0 plus patent grant.
const {find, one, text} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const media = ec.resource.script("component://mr-mantle/service/mantle/media/MediaAccess.js")
const {uncheckedProbe} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const SERVICES = "org.moqui.media.MediaServices."
const SIZES = [320, 960, 2048]
const EXTENSIONS = {"image/jpeg": "jpg", "image/png": "png", "image/webp": "webp"}
const PLAYED = {
    "video/mp4": "mp4",
    "video/webm": "webm",
    "video/x-matroska": "mkv",
    "audio/mp4": "m4a",
    "audio/ogg": "ogg",
    "audio/wav": "wav",
    "audio/mpeg": "mp3"
}
const NOT_THERE = {reasonCode: "notFound"}
// The file is theirs to play, and there is no copy that leaves out where it was made
const NO_COPY = {reasonCode: "noCopy"}
// No copy that a browser plays
const NOT_PLAYABLE = {reasonCode: "notPlayable"}
const BUSY = {reasonCode: "busy"}
const CHANGED = {reasonCode: "changed"}
// What of theirs is sent as it is to who is not to see the place. A PDF and an EPUB may name an author, a program and dates, and have pictures with
// metadata of their own: they are books here, and a copy of one without is not made
const BOOK = /^application\/(pdf|epub\+zip)$/
const TEXT = /^(text\/|application\/x-subrip$)/
// The libraries whose text is of what somebody published, not of a camera
const PUBLISHED = ["MlkVideos", "MlkMusic", "MlkBooks"]

const locationOf = ({driveId, path}) => {
    const root = one("moqui.resource.ResourceDrive", {driveId})?.rootLocation
    return root ? root.replace(/\/+$/, "") + "/" + path : null
}
// For the log, with no name of a file (MediaCatalog.js, which an answer needs for nothing else)
const catalogOf = () => ec.resource.script("component://mr-mantle/service/mantle/media/MediaCatalog.js")
const told = error => catalogOf().told(error)
// What the storage has there now: a reason to send nothing, or null for the content that the catalog has. Storage that keeps versions is asked for the
// version alone
function changeOf({mediaFileId, contentTag, versionName}, location) {
    try {
        const now = ec.resource.getContentAddress(versionName ? location + "#" + versionName : location)
        if (!now || (!versionName && now.kind !== "file-time")) return NOT_THERE
        return now.tag === contentTag ? null : CHANGED
    } catch (error) {
        ec.logger.warn(`Media file ${mediaFileId} could not be read: ${told(error)}`)
        return NOT_THERE
    }
}
// What an address of the file has as its revision: a name of its content. The tag of a file on a disk is also another one after a rename, a change of its rights or a restore, which
// is no reason to send its pictures again, so here the quick tag has the place of what those change. What is sent is compared with the whole tag (changeOf)
function revisionOf(file) {
    return file.contentTag && ec.resource.getPublicTag(nameOfContent(file))
}
// Of a file on a disk its size, its time and its quick tag: files of one size with the same ends (sounds that begin and end silent, scanned pages) are common
function nameOfContent({contentTag, quickTag}) {
    const [ofDisk] = /^disk-\d+--?\d+/.exec(contentTag) || []
    return ofDisk ? [ofDisk, quickTag || ""].join("-") : contentTag
}
// What a copy of a file is kept by, for define#KnownContent: the hash of the whole where it is known, so that equal files share the copy, else the name above. The
// place is no part of it, so a copy of a file that moved is not made again. Empty for a file whose content is not known, whose copies are named by the place
function knownContent({contentTag, contentHash, quickTag}) {
    const isDisk = contentTag.startsWith("disk-")
    if (isDisk && !quickTag) return {}
    const contentName = isDisk && contentHash ? "sha256-" + contentHash : nameOfContent({contentTag, quickTag})
    return {contentName, contentTag, quickTag: isDisk ? quickTag : null}
}
const nameOf = path => path.slice(path.lastIndexOf("/") + 1)
const renamed = (name, contentType) => {
    const extension = EXTENSIONS[contentType] || PLAYED[contentType]
    return extension ? name.replace(/\.[^.]*$/, "") + "." + extension : name
}

// Sound and films that the browsers in use play. What such a file has inside may still be of another kind, which its page finds out
const PLAYS = ["audio/mpeg", "audio/mp4", "audio/ogg", "audio/flac", "audio/wav", "audio/aac", "video/mp4", "video/webm"]
const isPlayed = ({contentType}) => PLAYS.includes(contentType)

// A file that the user sees, as it was when the address of it was made: {file, found (the grant), location}, or a reason to send nothing
function seen({mediaFileId, revision}, isAllowed = () => true) {
    const ask = media.reader({everywhere: true})
    const file = ask && mediaFileId ? one("mantle.media.MediaFile", {mediaFileId}) : null
    const found = file ? ask.files([file]).get(mediaFileId) : null
    if (!found?.level || !isAllowed(found)) return NOT_THERE
    const location = locationOf(file)
    if (!location || !file.contentTag) return NOT_THERE
    if (text(revision) !== revisionOf(file)) return CHANGED
    return changeOf(file, location) || {file, found, location}
}
// open#MediaFile
function open({mediaFileId, revision, size, download, playable, range, keeps, subtitles, track, chapter}) {
    const out = seen({mediaFileId, revision}, ({mayDownload}) => mayDownload || !download)
    if (out.reasonCode) return out
    const {file, found, location} = out
    const asked = {file, location, inline: !download, range}
    if (size != null) return SIZES.includes(Number(size)) ? picture(asked, Number(size)) : NOT_THERE
    if (chapter != null) return chapterPicture(asked, Number(chapter))
    if (subtitles || track != null) return subtitlesIn(asked, found, track)
    if (playable && !download) return isFilm(file) ? filmToPlay(asked, found, text(keeps).split(",")) : copyToPlay(asked, found)
    return original(asked, found)
}
const isFilm = ({contentType}) => String(contentType || "").startsWith("video/")
function original({file, location, inline, range}, found) {
    const kind = String(file.contentType || ec.resource.getContentType(file.path) || "")
    // who may look and not save has a book by its parts, as a reader asks for them (MediaBookParts.js)
    if (BOOK.test(kind) && !found.mayDownload && !(kind === "application/pdf" && isPart(range))) return NOT_THERE
    const isImage = kind.startsWith("image/")
    if (isImage && !found.mayDownload) return NOT_THERE
    // a file beside another says what that one's metadata does
    if (file.fileRoleEnumId === "MfrSidecar" && !found.givesOriginal) return NOT_THERE
    if (!found.seesPlace) {
        if (isImage) return withoutMetadata({file, location, inline})
        if (/^(video|audio)\//.test(kind)) return played({file, location, inline})
        if (TEXT.test(kind)) {
            if (!isPublished(file)) return NO_COPY
        } else if (!BOOK.test(kind)) return NOT_THERE
    }
    return {
        location: file.versionName ? location + "#" + file.versionName : location,
        checksum: file.contentTag,
        fileSize: file.fileSize,
        fileName: nameOf(file.path),
        inline
    }
}

// Whether a Range header asks for one part that is no more than a reader asks for at once
const MOST_PART = 4 * 1024 * 1024
function isPart(range) {
    const [, from, to] = /^bytes=(\d{1,15})-(\d{1,15})$/.exec(text(range)) || []
    // one that ends before it begins is none, and answered with all of the file
    return from !== undefined && Number(from) <= Number(to) && Number(to) - Number(from) < MOST_PART
}

function isPublished({mediaSourceId}) {
    const mediaLibraryId = one("mantle.media.MediaSource", {mediaSourceId})?.mediaLibraryId
    return PUBLISHED.includes(mediaLibraryId && one("mantle.media.MediaLibrary", {mediaLibraryId})?.mediaKindEnumId)
}

// ----- made of the original -----
// A file that was made, as the answer. Its address in the storage of this server names no revision, so it is one of the original's, and of what was made
const made = (location, checksum, fileName, inline) => {
    const change = ec.resource.getLastChange(location)
    return change?.isFile ? {location, checksum, fileSize: change.size, fileName, inline} : NOT_THERE
}
function picture({file, location, inline}, size) {
    const {contentTag, versionName, path} = file
    const out = attempt(() => uncheckedProbe(SERVICES + "get#DerivedPicture", {location, versionName, contentTag, size}), file)
    if (out?.reasonCode === "busy") return BUSY
    if (!out?.pictureLocation) return NOT_THERE
    // drawn of what was there then, which may no longer be the content that the catalog has
    const change = changeOf(file, location)
    if (change) return change
    return made(out.pictureLocation, contentTag + "-" + size, renamed(nameOf(path), out.contentType), inline)
}
// A film or a sound without what it says of itself. The answer never waits for one that is being made
function played({file, location, inline}) {
    const {contentTag, versionName, path} = file
    const out = attempt(
        () => uncheckedProbe(SERVICES + "copy#MediaWithoutMetadata", {location, versionName, ...knownContent(file), start: true}),
        file
    )
    // of the content that is there now, which may no longer be the one that the catalog has
    const change = changeOf(file, location)
    if (change) return change
    if (["preparing", "busy"].includes(out?.reasonCode)) return BUSY
    if (!out?.copyLocation) return NO_COPY
    return made(out.copyLocation, contentTag + "-plain", renamed(nameOf(path), out.contentType), inline)
}
// What the converted copy of a film is made of: one for all who watch it, of the copy without metadata, so that it is converted once. Who may see the place has one of the file itself
// where there is no such copy. {source, isPlain}, or {answer} while there is none
function filmSource(asked, seesPlace) {
    const {source, answer} = sourceFor(asked, false)
    if (source) return {source, isPlain: true}
    return seesPlace && answer === NO_COPY ? {...sourceFor(asked, true), isPlain: false} : {answer}
}
// What a copy is made of: the file, or its copy without the place, which has its own name and time that stay while it is kept. {source}, or {answer} while there is none
function sourceFor({file, location, inline}, seesPlace) {
    if (seesPlace) return {source: {location, versionName: file.versionName, ...knownContent(file)}}
    const plain = played({file, location, inline})
    return plain.location ? {source: {location: plain.location}} : {answer: plain}
}
// A film as one that browsers play: {reasonCode: "busy", fraction, isWaiting} while it is made, which the framework begins and all who ask share
function filmToPlay(asked, {seesPlace}, keeps) {
    const {file, location, inline} = asked
    const {source, isPlain, answer} = filmSource(asked, seesPlace)
    if (answer) return answer
    const [keepVideo, keepAudio] = ["video", "audio"].map(kind => keeps.includes(kind))
    const out = attempt(() => uncheckedProbe(SERVICES + "prepare#WebVideo", {...source, keepVideo, keepAudio, start: true}), file)
    const change = changeOf(file, location)
    if (change) return change
    if (out?.videoLocation) {
        const kind = [isPlain ? "-plain" : "", "-web", keepVideo ? "-video" : "", keepAudio ? "-audio" : ""].join("")
        return made(out.videoLocation, file.contentTag + kind, renamed(nameOf(file.path), out.contentType), inline)
    }
    if (!["preparing", "busy", "notReady"].includes(out?.reasonCode)) return NOT_PLAYABLE
    return {...BUSY, isWaiting: out.reasonCode === "busy" || out.isWaiting === true, fraction: out.fraction ?? null}
}
// The kept copies of a film that somebody who watched it had made: [{videoLocation, contentType}]
function filmsMade(file) {
    const location = locationOf(file)
    if (!location || !file.contentTag || changeOf(file, location)) return []
    const {source} = sourceFor({file, location}, true)
    // where it is kept, and none is begun for this
    const plain = attempt(() => uncheckedProbe(SERVICES + "copy#MediaWithoutMetadata", {...source, start: false}), file)
    const sources = [plain?.copyLocation && {location: plain.copyLocation}, source].filter(Boolean)
    const kinds = [
        [true, true],
        [true, false],
        [false, true],
        [false, false]
    ]
    return sources
        .flatMap(source =>
            kinds.map(([keepVideo, keepAudio]) =>
                attempt(
                    () => uncheckedProbe(SERVICES + "prepare#WebVideo", {...source, keepVideo, keepAudio, start: false}),
                    file
                )
            )
        )
        .filter(out => out?.videoLocation)
}
// Subtitles as WebVTT: {text}. What a camera or a drone writes there says where it was, so who is not to see that has those of published films alone
function subtitlesIn({file, location}, {seesPlace}, track) {
    if (!seesPlace && !isPublished(file)) return NO_COPY
    const {versionName, languageTag} = file
    const isInside = track != null
    if (isInside ? !isFilm(file) : file.fileRoleEnumId !== "MfrSubtitle") return NOT_THERE
    let source = {location, versionName, languageTag}
    if (isInside) {
        const out = attempt(
            () => uncheckedProbe(SERVICES + "prepare#Subtitles", {location, versionName, ...knownContent(file), start: true}),
            file
        )
        if (["preparing", "busy", "notReady"].includes(out?.reasonCode)) return BUSY
        if (!out?.subtitlesLocation) return NOT_THERE
        source = {location: out.subtitlesLocation, streamIndex: Number(track)}
    }
    const out = attempt(() => uncheckedProbe(SERVICES + "read#Subtitles", source), file)
    return changeOf(file, location) || (out?.vttText ? {text: out.vttText} : NOT_THERE)
}
// The picture of a chapter that the catalog has, the first being 1, a little after it begins, where many are dark
const INTO_CHAPTER_MS = 3000
function chapterPicture({file, location, inline}, number) {
    if (!isFilm(file) || !Number.isInteger(number) || number < 1) return NOT_THERE
    const {mediaFileId, contentTag, versionName, path} = file
    const [row] = find("mantle.media.MediaChapter", {mediaFileId})
        .orderBy("startMs,chapterSeqId")
        .offset(number - 1)
        .limit(1)
        .list()
    if (!row) return NOT_THERE
    const [start, end] = [row.startMs, row.endMs].map(value => Number(value) || 0)
    const atMs = start + Math.min(INTO_CHAPTER_MS, Math.max(0, Math.floor((end - start) / 2)))
    const out = attempt(() => uncheckedProbe(SERVICES + "make#Thumbnail", {location, versionName, atMs, size: 320}), file)
    if (out?.reasonCode === "busy") return BUSY
    if (!out?.thumbnailLocation) return NOT_THERE
    const change = changeOf(file, location)
    return (
        change || made(out.thumbnailLocation, contentTag + "-chapter-" + number, renamed(nameOf(path), out.contentType), inline)
    )
}
// The variant of a sound that browsers play: {source, variant} with what is there now, or {answer} where there is none to make
function variantOf(asked, seesPlace) {
    const {file} = asked
    if (!String(file.contentType || "").startsWith("audio/")) return {answer: NOT_THERE}
    const {source: from, answer} = sourceFor(asked, seesPlace)
    if (answer) return {answer}
    const source = {...from, preset: "web-audio"}
    return {source, variant: attempt(() => uncheckedProbe(SERVICES + "get#MediaVariant", {...source, keptOnly: true}), file)}
}
function copyToPlay(asked, {seesPlace}) {
    const {file, location, inline} = asked
    const {answer, variant} = variantOf(asked, seesPlace)
    if (answer) return answer
    const change = changeOf(file, location)
    if (change) return change
    if (variant?.variantLocation) {
        const name = renamed(nameOf(file.path), variant.contentType)
        return made(variant.variantLocation, file.contentTag + (seesPlace ? "-playable" : "-plain-playable"), name, inline)
    }
    if (variant?.reasonCode === "notReady")
        // on a worker, as nobody waits for it in a request. Who asks has the file's id and revision from a page of theirs
        ec.service
            .async()
            .name("mantle.media.MediaWorkServices.make#PlayableCopy")
            .parameters({mediaFileId: file.mediaFileId, hidesPlace: !seesPlace})
            .call()
    return ["notReady", "preparing", "busy"].includes(variant?.reasonCode) ? BUSY : NOT_PLAYABLE
}
// make#PlayableCopy, as the system
function makePlayable({mediaFileId, hidesPlace}) {
    const file = one("mantle.media.MediaFile", {mediaFileId})
    const location = file && locationOf(file)
    if (!location || !file.contentTag || changeOf(file, location)) return
    const {source, variant} = variantOf({file, location, inline: true}, !hidesPlace)
    if (variant?.reasonCode === "notReady")
        attempt(() => uncheckedProbe(SERVICES + "get#MediaVariant", {...source, queueWaitSeconds: 30}), file)
}
function withoutMetadata({file, location, inline}) {
    const {contentTag, versionName, path} = file
    const root = String(ec.factory.getConfValue("media@variant-location") || "runtime://tmp/media-variant").replace(/\/+$/, "")
    const {contentName, quickTag} = knownContent(file)
    const ofContent = contentName ? ["content", contentName] : [location, versionName || "", contentTag]
    const key = ec.resource.digestText(["withoutMetadata", ...ofContent].join("\n")).slice(0, 40)
    const folder = root + "/" + key.slice(0, 2)
    const kept = () =>
        Object.entries(EXTENSIONS)
            .map(([contentType, extension]) => ({contentType, location: `${folder}/${key}.${extension}`}))
            .find(copy => ec.resource.getLastChange(copy.location)?.isFile)
    const refused = kept() ? null : makeCopy()
    if (refused) return refused
    const copy = kept()
    if (!copy) return NOT_THERE
    return made(copy.location, contentTag + "-plain", renamed(nameOf(path), copy.contentType), inline)

    // Written under another name first, as somebody else may ask for it meanwhile, and kept only when the file is still the one that the catalog has. With
    // no outputLocation there is no copy, and the original is not sent. A reason to send nothing, or null
    function makeCopy() {
        const part = `${key}.part-${ec.user.randomString(8).replace(/\W/g, "x")}`
        const out = attempt(
            () =>
                uncheckedProbe(SERVICES + "copy#ImageWithoutMetadata", {
                    location,
                    versionName,
                    outputLocation: `${folder}/${part}`
                }),
            file
        )
        const extension = out?.outputLocation && EXTENSIONS[out.contentType]
        if (!extension) return NOT_THERE
        const isOther = () => quickTag && catalogOf().quickTagOf(location, Number(file.fileSize) || 0) !== quickTag
        const change = changeOf(file, location) || (isOther() ? CHANGED : null)
        const changes = ec.resource.makeChangeSet(folder)
        if (change) changes.delete(part)
        else changes.move(part, `${key}.${extension}`)
        const {failures} = changes.commit(null)
        if (failures.length)
            ec.logger.warn(`Copy without metadata of media file ${file.mediaFileId} not kept: ${told(failures[0].error)}`)
        return change
    }
}
function attempt(work, file) {
    try {
        return work()
    } catch (error) {
        ec.logger.warn(`Media file ${file.mediaFileId} could not be drawn: ${told(error)}`)
        return null
    }
}

;({open, seen, makePlayable, filmsMade, isPublished, isPlayed, revisionOf})
