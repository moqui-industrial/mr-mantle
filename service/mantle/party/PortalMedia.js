// A public page's file (CX-PORTALS, impl-customer-service F58): staged under PASS's media root and scanned, as Forum stages an
// attachment, then kept as a record's content. Moved here from Accounting's Portal.js (a supplier's bill, Purchasing's quote and
// acknowledgement files) so the Support app's case files and return evidence (Customer Service P15) use the same rules: the
// file's leading bytes must be the PDF, PNG or JPEG it says it is, at most 10 MB, clean by the scanner (scannerService), kept under a
// name whose extension is its type's; anything else is refused (Unprocessable), and with no scanner or media root nothing is
// received (Unavailable). The type table (media), its byte check (matches, headMatches) and the scan step (scan) are also
// Forum's, ForumImport's and ThemeAuthoring's (R:B2-9): a forum post's file and avatar, an imported upload and a theme's image
// or font are held to the bytes of the type they are given as. CC0 1.0 Universal plus Grant of Patent License.
const fail = (kind, message) => {
    const error = new Error(message)
    error.moquiErrorKind = kind
    throw error
}
// The types this module knows, by their leading bytes (signatures; a WebP's "WEBP" at byte 8 too), or by the text rule (text:
// no NUL byte, valid UTF-8 throughout), and the extension a kept file's name takes.
const media = {
    "application/pdf": {extension: "pdf", signatures: [[0x25, 0x50, 0x44, 0x46, 0x2d]]},
    "image/png": {extension: "png", signatures: [[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]]},
    "image/jpeg": {extension: "jpg", signatures: [[0xff, 0xd8, 0xff]]},
    "image/gif": {
        extension: "gif",
        signatures: [
            [0x47, 0x49, 0x46, 0x38, 0x37, 0x61],
            [0x47, 0x49, 0x46, 0x38, 0x39, 0x61]
        ]
    },
    "image/webp": {extension: "webp", signatures: [[0x52, 0x49, 0x46, 0x46, -1, -1, -1, -1, 0x57, 0x45, 0x42, 0x50]]},
    "font/woff2": {extension: "woff2", signatures: [[0x77, 0x4f, 0x46, 0x32]]},
    "text/plain": {extension: "txt", text: true}
}
// A public page's types (stage)
const types = ["application/pdf", "image/png", "image/jpeg"]
const maxBytes = 10485760
const headBytes = 12
// Whether leading bytes (numbers 0-255) are a binary type's: one of its signatures, -1 matching any byte.
function headMatches(head, type) {
    const known = media[type]
    return !!known?.signatures && known.signatures.some(sig => sig.every((b, i) => b < 0 || head[i] === b))
}
const headOf = stream => Array.from(stream.read(0, headBytes)).map(b => b & 0xff)
// The binary type of a file by its leading bytes ({type, extension}), null for none of the table's. Only those twelve bytes are
// read, not the whole staged file (up to 10 MB a post; SEC-PSS-65).
function sniff(location) {
    const stream = ec.resource.getLocationReference(location).openStream()
    let head
    try {
        head = headOf(stream)
    } finally {
        stream.close()
    }
    const type = Object.keys(media).find(type => headMatches(head, type))
    return type ? {type, extension: media[type].extension} : null
}
// Whether bytes (numbers 0-255, from start) are valid UTF-8 with no NUL; a sequence cut at the window's end is answered by
// cut (its length), for the next window to take again.
function utf8Window(bytes, last) {
    let i = 0
    while (i < bytes.length) {
        const b = bytes[i]
        if (b === 0) return {valid: false}
        if (b < 0x80) {
            i++
            continue
        }
        const n = b >= 0xc2 && b <= 0xdf ? 1 : b >= 0xe0 && b <= 0xef ? 2 : b >= 0xf0 && b <= 0xf4 ? 3 : -1
        if (n < 0) return {valid: false}
        if (i + n >= bytes.length && !last) return {valid: true, cut: bytes.length - i}
        if (i + n >= bytes.length) return {valid: false}
        const second = bytes[i + 1]
        const low = b === 0xe0 ? 0xa0 : b === 0xf0 ? 0x90 : 0x80
        const high = b === 0xed ? 0x9f : b === 0xf4 ? 0x8f : 0xbf
        if (second < low || second > high) return {valid: false}
        for (let k = 2; k <= n; k++) if ((bytes[i + k] & 0xc0) !== 0x80) return {valid: false}
        i += n + 1
    }
    return {valid: true, cut: 0}
}
// Whether a staged file's bytes are the type it is given as: a binary type's leading bytes, or the text rule read a window at
// a time; false for a type the table does not know. textBytes bounds the text rule to the file's first bytes (an import's
// files, of any size: the rest is the scanner's); a sequence cut at the bound is not refused.
function matches(location, type, {textBytes = Infinity} = {}) {
    const known = media[type]
    if (!known) return false
    const stream = ec.resource.getLocationReference(location).openStream()
    if (!stream) return false
    try {
        if (!known.text) return headMatches(headOf(stream), type)
        const window = 1048576
        for (let offset = 0; offset < textBytes; ) {
            const asked = Math.min(window, textBytes - offset)
            // a Uint8Array: its values are 0-255
            const bytes = stream.read(offset, asked)
            const last = bytes.length < asked
            const checked = utf8Window(bytes, last)
            if (!checked.valid) return false
            if (last) return true
            // a window of nothing but a cut sequence (a bound under 4 bytes) ends the check
            if (bytes.length === checked.cut) return true
            offset += bytes.length - checked.cut
        }
        return true
    } finally {
        stream.close()
    }
}
// The service that scans: pass@scanner-service, else the server's own malware scan when it has a scanner (the framework's
// resource-facade/malware-scan, which scanned the file already if it came as an upload and does not send it again); "" with neither.
const scannerService = () =>
    ec.factory.getConfValue("pass@scanner-service") ||
    (ec.factory.getConfValue("resource-facade/malware-scan@address") ? "org.moqui.resource.MalwareServices.scan#File" : "")
// The scan step: whether the scanner finds the staged file clean. False with no scanner or when the scan fails (logged naming
// what); the caller refuses or quarantines it.
function scan(location, type, what = "File at " + location) {
    const scanner = scannerService()
    if (!scanner) return false
    try {
        const answer = ec.service.sync().throwOnError(true).name(scanner).parameters({location, mimeType: type}).call()
        // not looked at (over malware-scan@max-bytes, which over-size="allow" lets by elsewhere) is not clean
        if (answer.unscannedReason) ec.logger.warn(what + " was not scanned (" + answer.unscannedReason + "): held back")
        return answer.clean === true
    } catch (error) {
        ec.message.clearErrors()
        ec.logger.error(what + " could not be scanned")
        return false
    }
}
// Stage and scan a file (a FileItem of a form post or a remote multipart request): {location, filename, byteSize, contentType}.
// noun names it in the refusals; folder is its place under the media root (bills, supplier, support).
function stage(file, noun = "file", folder = "support") {
    if (!file || Number(file.size) < 1 || Number(file.size) > maxBytes)
        fail("Unprocessable", "Attach the " + noun + ", at most 10 MB")
    const type = String(file.contentType || "")
    if (!types.includes(type)) fail("Unprocessable", "Attach the " + noun + " as a PDF, PNG or JPEG file")
    const root = ec.factory.getConfValue("pass@media-root")
    if (!scannerService() || !root) fail("Unavailable", "Files cannot be received now")
    const location = String(root).replace(/\/$/, "") + "/" + folder + "/" + ec.user.randomString(32)
    file.write(location)
    const refuse = (message, why) => {
        ec.resource.getLocationReference(location).delete()
        if (why) ec.logger.warn("Public " + noun + " file refused: " + why)
        fail("Unprocessable", message)
    }
    if (!matches(location, type)) refuse("The file is not the PDF, PNG or JPEG it says it is", "content is not " + type)
    if (!scan(location, type, "Public " + noun + " file at " + location + " (refused)"))
        refuse("The file could not be accepted; send another copy")
    const base =
        String(file.name || noun)
            .replace(/\.[^.]*$/, "")
            .replace(/[^a-zA-Z0-9_ -]/g, "_")
            .slice(0, 90) || noun
    return {location, filename: base + "." + media[type].extension, byteSize: Number(file.size), contentType: type}
}
// A file given (a FileItem with a size) staged, else null.
const stageGiven = (file, noun, folder) => (file && Number(file.size) > 0 ? stage(file, noun, folder) : null)
// Copy a staged file to its record's content location.
function keep(staged, location) {
    const stream = ec.resource.getLocationReference(staged.location).openStream()
    try {
        ec.resource.getLocationReference(location).putStream(stream)
    } finally {
        stream.close()
    }
    return location
}
// Remove a staged file once kept, or when its write failed; a failure is logged.
function unstage(staged) {
    if (!staged) return
    try {
        ec.resource.getLocationReference(staged.location).delete()
    } catch (error) {
        ec.logger.warn("Staged public file " + staged.location + " was not removed")
    }
}
// The content root of a record's files (the mantle@content-large-root setting, else the database resource store).
const contentRoot = () => ec.factory.getConfValue("mantle@content-large-root") || "dbresource://mantle/content"
// The type of a kept file by its name, for a download.
function typeOf(filename) {
    const name = String(filename || "").toLowerCase()
    if (name.endsWith(".pdf")) return "application/pdf"
    if (name.endsWith(".png")) return "image/png"
    if (name.endsWith(".jpg") || name.endsWith(".jpeg")) return "image/jpeg"
    if (name.endsWith(".txt")) return "text/plain"
    return "application/octet-stream"
}
;({media, types, headMatches, sniff, matches, scannerService, scan, stage, stageGiven, keep, unstage, contentRoot, typeOf})
