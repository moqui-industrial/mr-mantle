// The bytes of a file of Media for the route /apps/mediaFile (mr-home plan/design-media.md §8; MediaItemServices.xml open#MediaFile): whether the user may
// have what is asked for, in any household of theirs, and where it is, pinned to the revision that the address names. What is not there and what is not
// theirs have one answer. A file is at its path as the catalog has it, so one that was changed since the last scan is not sent for another.
//
// The original of a photo is a download. Sound, a film, a book and subtitles are played or read from theirs, with no right to download. Who is not to
// see where a photo was taken has a copy that says nothing of it, made once and kept with the variants of the framework (media@variant-location); of what
// no copy is made there is none for them. A smaller picture is drawn anew, and says nothing either. CC0 plus patent grant.
const {one, text} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const media = ec.resource.script("component://mr-mantle/service/mantle/media/MediaAccess.js")
const {uncheckedProbe} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const SERVICES = "org.moqui.media.MediaServices."
const SIZES = [320, 960, 2048]
const EXTENSIONS = {"image/jpeg": "jpg", "image/png": "png", "image/webp": "webp"}
const NOT_THERE = {reasonCode: "notFound"}

const locationOf = ({driveId, path}) => {
    const root = one("moqui.resource.ResourceDrive", {driveId})?.rootLocation
    return root ? root.replace(/\/+$/, "") + "/" + path : null
}
const nameOf = path => path.slice(path.lastIndexOf("/") + 1)
const renamed = (name, contentType) => {
    const extension = EXTENSIONS[contentType]
    return extension ? name.replace(/\.[^.]*$/, "") + "." + extension : name
}

// open#MediaFile
function open({mediaFileId, revision, size, download}) {
    const ask = media.reader({everywhere: true})
    const file = ask && mediaFileId ? one("mantle.media.MediaFile", {mediaFileId}) : null
    const found = file ? ask.files([file]).get(mediaFileId) : null
    if (!found?.level || (download && !found.mayDownload)) return NOT_THERE
    const location = locationOf(file)
    if (!location || !file.contentTag) return NOT_THERE
    if (text(revision) !== file.contentTag) return {reasonCode: "changed"}
    const asked = {file, location, inline: !download}
    if (size != null) return SIZES.includes(Number(size)) ? picture(asked, Number(size)) : NOT_THERE
    return original(asked, found)
}
function original({file, location, inline}, found) {
    const kind = String(file.contentType || ec.resource.getContentType(file.path) || "")
    const isImage = kind.startsWith("image/")
    if (isImage && !found.mayDownload) return NOT_THERE
    // a file beside another says what that one's metadata does
    if (file.fileRoleEnumId === "MfrSidecar" && !found.givesOriginal) return NOT_THERE
    if (!found.seesPlace) {
        if (isImage) return withoutMetadata({file, location, inline})
        if (kind.startsWith("video/") || !/^(audio|text)\/|^application\/(pdf|epub\+zip)$/.test(kind)) return NOT_THERE
    }
    return {
        location: file.versionName ? location + "#" + file.versionName : location,
        checksum: file.contentTag,
        fileSize: file.fileSize,
        fileName: nameOf(file.path),
        inline
    }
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
    if (!out?.pictureLocation) return NOT_THERE
    return made(out.pictureLocation, contentTag + "-" + size, renamed(nameOf(path), out.contentType), inline)
}
function withoutMetadata({file, location, inline}) {
    const {contentTag, versionName, path} = file
    const root = String(ec.factory.getConfValue("media@variant-location") || "runtime://tmp/media-variant").replace(/\/+$/, "")
    // by its place too: the tag of a file on disk is its size and time, which another may have
    const key = ec.resource.digestText(["withoutMetadata", location, versionName || "", contentTag].join("\n")).slice(0, 40)
    const folder = root + "/" + key.slice(0, 2)
    const kept = () =>
        Object.entries(EXTENSIONS)
            .map(([contentType, extension]) => ({contentType, location: `${folder}/${key}.${extension}`}))
            .find(copy => ec.resource.getLastChange(copy.location)?.isFile)
    const copy = kept() || (makeCopy() ? kept() : null)
    if (!copy) return NOT_THERE
    return made(copy.location, contentTag + "-plain", renamed(nameOf(path), copy.contentType), inline)

    // Written under another name first, as somebody else may ask for it meanwhile. With no outputLocation there is no copy, and the original is not sent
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
        if (!extension) return false
        const changes = ec.resource.makeChangeSet(folder)
        changes.move(part, `${key}.${extension}`)
        const {failures} = changes.commit(null)
        if (failures.length)
            ec.logger.warn(`Copy without metadata of media file ${file.mediaFileId} not kept: ${failures[0].error}`)
        return true
    }
}
function attempt(work, file) {
    try {
        return work()
    } catch (error) {
        ec.logger.warn(`Media file ${file.mediaFileId} could not be drawn: ${error.message}`)
        return null
    }
}

;({open})
