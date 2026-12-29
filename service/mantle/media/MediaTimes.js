// When a photo or a video was taken, as its file or its name says (mr-home plan/design-media.md §4): for the details of an item (MediaDetails.js), its first day
// (MediaGrouping.js), and to tell a photo that somebody edited from another one in its place (MediaMoves.js settleChanged). Runs as the system. CC0 plus patent grant.
const {uncheckedProbe} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const catalog = ec.resource.script("component://mr-mantle/service/mantle/media/MediaCatalog.js")
const names = ec.resource.script("component://mr-mantle/service/mantle/media/MediaNames.js")
const SERVICES = "org.moqui.media.MediaServices."
// Reasons of the moment, which say nothing of the file
const NOT_NOW = ["busy", "timeout", "memory", "stuck", "crashed", "refused"]
const ask = (service, place, row, values = {}) =>
    uncheckedProbe(SERVICES + service, {
        location: catalog.join(place.root, row.path),
        versionName: row.versionName || null,
        ...values
    }) || {
        reasonCode: "failed"
    }

// The day of a photo or a video before its details are read, and where they say none
function dayOf(row) {
    const named = names.dateIn(row.path)
    if (named) return {...named, takenSourceEnumId: "MtsName", takenDate: null, takenZone: null}
    if (!row.modifiedDate) return {}
    const takenLocal = ec.l10n.format(row.modifiedDate, "yyyy-MM-dd'T'HH:mm:ss")
    return {takenDay: takenLocal.slice(0, 10), takenLocal, takenSourceEnumId: "MtsFile", takenDate: null, takenZone: null}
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
    if (!instant || instant.getTime() < Date.UTC(1990, 0, 1)) return dayOf(file)
    if (named) return {...named, takenDate: instant, takenSourceEnumId: "MtsName"}
    const takenLocal = ec.l10n.format(instant, "yyyy-MM-dd'T'HH:mm:ss")
    return {takenDay: takenLocal.slice(0, 10), takenLocal, takenDate: instant, takenSourceEnumId: "MtsCamera"}
}

// The clock's time that a file says it was taken at, to the second: "" when it says none, and null when that cannot be told now
function timeOf(place, row) {
    const kind = names.typeOf(row.path)?.kind
    const isPhoto = ["photo", "raw"].includes(kind)
    if (!isPhoto && kind !== "video") return ""
    const out = ask(isPhoto ? "read#ImageInfo" : "probe#Media", place, row)
    if (NOT_NOW.includes(out.reasonCode) || !catalog.isAsKnown(place, row)) return null
    const day = out.reasonCode ? {} : isPhoto ? {...out, takenSourceEnumId: "MtsCamera"} : videoDay(row, tagsOf(out))
    return day.takenSourceEnumId === "MtsCamera" && day.takenLocal ? String(day.takenLocal).slice(0, 19) : ""
}
// Whether the file of a row is the photo or the video of an item, edited: taken at the same second, where the camera and nobody else says when that of the item was.
// Null when that cannot be told now. mayRead is asked before the file is read
function isSameTaken(place, item, row, mayRead = () => true) {
    const held = catalog.heldOf(item)
    const isSaid = item.takenSourceEnumId === "MtsCamera" && item.takenLocal && !held.has("takenDay") && !held.has("takenDate")
    if (!isSaid) return false
    const time = mayRead() ? timeOf(place, row) : null
    return time == null ? null : time === String(item.takenLocal).slice(0, 19)
}

;({NOT_NOW, ask, dayOf, tagsOf, videoDay, isSameTaken})
