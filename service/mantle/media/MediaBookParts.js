// A book by its parts, for the reader of the shell (mr-home plan/design-media.md §6, §8; mr-moqui docs/ui/Qvt-Client.md, "Book reader"): what an EPUB says of itself, one member of it, cleaned by the
// server, and the places of some words. At every call it is asked whether the user may see the file, in any household of theirs, and whether it is the one that the page was opened with
// (MediaBytes.js seen). A PDF is read by ranges of its bytes, which /apps/mediaFile sends. Nothing here is kept of who read what. CC0 plus patent grant.
const bytes = ec.resource.script("component://mr-mantle/service/mantle/media/MediaBytes.js")
const {uncheckedProbe} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const SERVICES = "org.moqui.media.MediaServices."
const EPUB = "application/epub+zip"
const NOT_THERE = {reasonCode: "notFound"}

function asked(service, {mediaFileId, revision}, values = {}) {
    const out = bytes.seen({mediaFileId, revision})
    if (out.reasonCode) return {reasonCode: out.reasonCode}
    const {file, location} = out
    if ((file.contentType || ec.resource.getContentType(file.path)) !== EPUB) return NOT_THERE
    const {versionName} = file
    const found = uncheckedProbe(SERVICES + service, {location, versionName, ...values})
    // its messages name no place in the storage
    return found && found.reasonCode !== "notFound" ? found : NOT_THERE
}
const answered = (name, out) =>
    out.reasonCode ? {reasonCode: out.reasonCode, message: out.message ?? null} : {reasonCode: null, message: null, [name]: out}

const open = parameters => answered("bookPackage", asked("read#BookPackage", parameters))
const member = ({memberPath, structureTag, ...of}) => answered("member", asked("get#BookMember", of, {memberPath, structureTag}))
const search = ({query, after, limit, structureTag, ...of}) =>
    answered("found", asked("search#Book", of, {query, after, limit, structureTag}))

;({open, member, search})
