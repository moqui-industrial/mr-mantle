// What is in the file of a film (MediaFile.streamsSaid; mr-home plan/design-media.md §6, Video player): its container, pictures, sounds and subtitles, as the media helper read
// them. A page asks its browser whether it plays that, so nothing here goes by the name of a browser. A file that was read before this was kept is asked again
// when it is shown, of what the framework keeps of it. CC0 plus patent grant.
const {json, one} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const languages = ec.resource.script("component://mr-mantle/service/mantle/media/MediaLanguages.js")
const {clip} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaNames.js")
const FIELDS = [
    "index",
    "kind",
    "codec",
    "codecString",
    "width",
    "height",
    "frameRate",
    "bitRate",
    "channels",
    "sampleRate",
    "language",
    "isDefault",
    "isForced",
    "isHearingImpaired"
]
// a film with more has the first ones alone
const MOST_STREAMS = 100
// Subtitles that are text. Others are pictures, which only the converted film could have in it
const TEXTS = ["subrip", "srt", "ass", "ssa", "mov_text", "webvtt", "text", "ttml"]

// The text of the field, from what probe#Media answers
function saidOf({info, durationMs}) {
    const streams = Array.from(info?.streams || [])
        .slice(0, MOST_STREAMS)
        .map(stream => ({
            ...Object.fromEntries(
                FIELDS.filter(name => stream[name] != null && stream[name] !== false).map(name => [name, stream[name]])
            ),
            ...(stream.title ? {title: clip(stream.title, 80)} : {})
        }))
    return streams.length
        ? JSON.stringify({container: info.container ?? null, bitRate: info.bitRate ?? null, durationMs, streams})
        : null
}
// {container, bitRate, durationMs, streams} of a file, or null when nothing is known of it
function of(file) {
    const kept = json(file.streamsSaid)
    if (kept?.streams) return kept
    const {rootLocation} = one("moqui.resource.ResourceDrive", {driveId: file.driveId}) || {}
    if (!rootLocation) return null
    const {uncheckedProbe} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
    const location = rootLocation.replace(/\/+$/, "") + "/" + file.path
    try {
        const {versionName} = file
        return json(saidOf(uncheckedProbe("org.moqui.media.MediaServices.probe#Media", {location, versionName}) || {}))
    } catch {
        return null
    }
}
const streamsOf = (said, kind) => Array.from(said?.streams || []).filter(stream => stream.kind === kind)
// The picture and the sound that a browser plays of it: the first picture, and the sound that is meant first
const pictureIn = said => streamsOf(said, "video")[0] || null
const soundIn = said => streamsOf(said, "audio").find(stream => stream.isDefault) || streamsOf(said, "audio")[0] || null
const textsIn = said => streamsOf(said, "subtitle").filter(stream => TEXTS.includes(String(stream.codec).toLowerCase()))
// A sound or a subtitle in a few words: "English, Commentary"
const nameOf = ({language, title}) => [languages.nameOf(language), title].filter(Boolean).join(", ") || null

;({saidOf, of, streamsOf, pictureIn, soundIn, textsIn, nameOf})
