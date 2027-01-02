// A file of a record as a picture for a page: PNG, upright, and no side over size. It is made once and kept in the temporary folder of this server. The caller has asked who may see the
// record, at every view again. CC0 plus patent grant.
const PREVIEWS = "runtime://tmp/preview/"
// row: of RecordContent. Its location, or null where it is not read as a picture
function pictureOf({recordContentId, contentLocation}, asked) {
    const size = Math.min(2048, Math.max(64, Number(asked) || 256))
    const key = ec.resource.digestText([recordContentId, contentLocation, size].join("\n"), "sha256").slice(0, 40)
    const location = PREVIEWS + key + ".png"
    if (ec.resource.getLocationReference(location).getExists()) return location
    // one that no picture is made of is not read again at each view
    const refused = ec.resource.getLocationReference(PREVIEWS + key + ".none")
    if (refused.getExists()) return null
    if (ec.resource.makeThumbnail(contentLocation, location, size)) return location
    refused.putText("none")
    return null
}
;({pictureOf})
