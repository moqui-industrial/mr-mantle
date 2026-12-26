// A file's kind by its leading bytes, against the extension of its name (OWASP ASVS 5.2.2). A file given for a record, a
// document, a product's content, a receipt or a public request form is checked here before it is stored: the types a browser
// or a program opens it as are taken from its name, so a name that says PDF must hold one. The kinds told are in the table;
// a name of any other extension passes, as does one with none (a .doc or .xls is often RTF, HTML or text by another name).
// PortalMedia.js, for the files of a public page, takes its signatures from here. CC0 1.0 Universal plus Grant of Patent License.
const ZIP = [0x50, 0x4b, 0x03, 0x04]
// an Office document with a password to open it is kept in this older container
const OLE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]
const JPEG = [[0xff, 0xd8, 0xff]]
const TIFF = [
    [0x49, 0x49, 0x2a, 0x00],
    [0x4d, 0x4d, 0x00, 0x2a]
]
// by extension: the first bytes a file of it may have, -1 matching any byte
const signatures = {
    pdf: [[0x25, 0x50, 0x44, 0x46, 0x2d]],
    png: [[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]],
    jpg: JPEG,
    jpeg: JPEG,
    gif: [
        [0x47, 0x49, 0x46, 0x38, 0x37, 0x61],
        [0x47, 0x49, 0x46, 0x38, 0x39, 0x61]
    ],
    webp: [[0x52, 0x49, 0x46, 0x46, -1, -1, -1, -1, 0x57, 0x45, 0x42, 0x50]],
    bmp: [[0x42, 0x4d]],
    tif: TIFF,
    tiff: TIFF,
    woff2: [[0x77, 0x4f, 0x46, 0x32]],
    rtf: [[0x7b, 0x5c, 0x72, 0x74, 0x66]],
    gz: [[0x1f, 0x8b]],
    // an archive with nothing in it, and the first part of a divided one
    zip: [ZIP, [0x50, 0x4b, 0x05, 0x06], [0x50, 0x4b, 0x07, 0x08]]
}
for (const extension of ["docx", "docm", "dotx", "xlsx", "xlsm", "xltx", "pptx", "pptm", "potx", "ppsx"])
    signatures[extension] = [ZIP, OLE]
for (const extension of ["odt", "ods", "odp"]) signatures[extension] = [ZIP]
const headBytes = 12

const extensionOf = name => (/\.([^.\\/]+)$/.exec(String(name || ""))?.[1] || "").toLowerCase()
// Whether leading bytes (numbers 0-255) are those of an extension's kind; false for a kind not in the table.
const headMatches = (head, extension) =>
    Object.hasOwn(signatures, extension) &&
    signatures[extension].some(signature => signature.every((byte, index) => byte < 0 || head[index] === byte))
const headOf = stream => Array.from(stream.read(0, headBytes)).map(byte => byte & 0xff)
// The first bytes of an uploaded file or of a resource reference
function headOfFile(file) {
    const stream = file.openStream ? file.openStream() : file.getInputStream()
    if (!stream) return []
    try {
        return headOf(stream)
    } finally {
        stream.close?.()
    }
}
// Whether what a file holds may be what its name says: a kind the table does not know may be anything.
function fits(name, file) {
    const extension = extensionOf(name)
    return !Object.hasOwn(signatures, extension) || headMatches(headOfFile(file), extension)
}
const refusal = name =>
    ec.resource.expand(
        "What ${name} holds is not a .${extension} file. Send the original file, or give it the extension of what it is.",
        "",
        {name, extension: extensionOf(name)}
    )
// Refuse a file whose content is not its name's kind (FILE_KIND_MISMATCH), before it is stored under that name.
function check(name, file) {
    if (!fits(name, file))
        ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js").denied("FILE_KIND_MISMATCH", refusal(name))
}
;({signatures, headBytes, headOf, headMatches, extensionOf, fits, refusal, check})
