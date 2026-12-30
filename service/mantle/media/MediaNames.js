// What a file of Media is by its name, and what its name and its folders say of it (mr-home plan/design-media.md §4, Grouping and Dates): the first answer of
// a scan (MediaGrouping.js), and the only one where a file cannot be read. Of paths alone: nothing is read here. What they say of a film
// and of an episode is MediaFilmNames.js. CC0 plus patent grant.
const languages = ec.resource.script("component://mr-mantle/service/mantle/media/MediaLanguages.js")
const KINDS = {
    photo: {
        jpg: "image/jpeg",
        jpeg: "image/jpeg",
        png: "image/png",
        webp: "image/webp",
        gif: "image/gif",
        heic: "image/heic",
        heif: "image/heif",
        tif: "image/tiff",
        tiff: "image/tiff",
        bmp: "image/bmp"
    },
    raw: Object.fromEntries(
        "dng cr2 cr3 nef nrw arw srf sr2 orf rw2 raf pef srw".split(" ").map(extension => [extension, "image/x-raw-" + extension])
    ),
    video: {
        mp4: "video/mp4",
        m4v: "video/mp4",
        mov: "video/quicktime",
        mkv: "video/x-matroska",
        webm: "video/webm",
        avi: "video/x-msvideo",
        wmv: "video/x-ms-wmv",
        mpg: "video/mpeg",
        mpeg: "video/mpeg",
        mts: "video/mp2t",
        m2ts: "video/mp2t",
        "3gp": "video/3gpp",
        ogv: "video/ogg"
    },
    audio: {
        mp3: "audio/mpeg",
        m4a: "audio/mp4",
        aac: "audio/aac",
        flac: "audio/flac",
        ogg: "audio/ogg",
        oga: "audio/ogg",
        opus: "audio/ogg",
        wav: "audio/wav",
        aif: "audio/aiff",
        aiff: "audio/aiff",
        wma: "audio/x-ms-wma"
    },
    audiobook: {m4b: "audio/mp4"},
    book: {epub: "application/epub+zip", pdf: "application/pdf"},
    subtitle: {srt: "application/x-subrip", vtt: "text/vtt"},
    sidecar: {xmp: "application/rdf+xml"}
}
const BY_EXTENSION = new Map(
    Object.entries(KINDS).flatMap(([kind, extensions]) =>
        Object.entries(extensions).map(([extension, contentType]) => [extension, {kind, contentType}])
    )
)
// The kinds of file that a library of each kind has; a picture is in one of music, videos or books as a cover alone
const WANTED = {
    MlkPhotos: ["photo", "raw", "video", "sidecar"],
    MlkMusic: ["audio", "audiobook", "cover"],
    MlkVideos: ["video", "subtitle", "cover"],
    MlkBooks: ["book", "audio", "audiobook", "cover"],
    MlkMixed: ["photo", "raw", "video", "sidecar", "audio", "audiobook", "subtitle", "book", "cover"]
}

const nameOf = path => path.slice(path.lastIndexOf("/") + 1)
const folderOf = path => path.slice(0, Math.max(0, path.lastIndexOf("/")))
const extensionOf = name => (name.lastIndexOf(".") > 0 ? name.slice(name.lastIndexOf(".") + 1).toLowerCase() : "")
const stemOf = name => (name.lastIndexOf(".") > 0 ? name.slice(0, name.lastIndexOf(".")) : name)
const typeOf = path => BY_EXTENSION.get(extensionOf(nameOf(path))) || null
const isCoverName = path => /^(cover|folder)\.(jpe?g|png|webp)$/i.test(nameOf(path))
// The kind of a file in a library of a kind, or null for one that is none of its things
function kindIn(mediaKindEnumId, path) {
    const type = typeOf(path)
    const wanted = WANTED[mediaKindEnumId] || WANTED.MlkMixed
    if (!type) return null
    if (type.kind === "photo" && isCoverName(path) && wanted.includes("cover")) return "cover"
    return wanted.includes(type.kind) ? type.kind : null
}
// The extensions of the files of some kinds, for a page that asks for files
const extensionsOf = kinds => kinds.flatMap(kind => Object.keys(KINDS[kind] || {}))
// A folder with the subtitles of the film beside it, or of the films, with a folder for each
const isSubtitleFolder = name => /^(?:subs?|subtitles?|untertitel|sous-titres|subtitulos)$/i.test(name)
const FORCED = /^(?:forced|foreign)$/i
const HEARING = /^(?:sdh|cc)$/i
// Name.en.srt is the English subtitle of Name, Name.en.forced.srt what is said there in other languages, and Name.en.sdh.srt one for who does not hear: {stem, languageTag, isForced,
// isHearing}. In a folder of subtitles "2_English.srt" says a language too, and no film (stem "")
function subtitleOf(path) {
    const isLoose = isSubtitleFolder(nameOf(folderOf(path))) || isSubtitleFolder(nameOf(folderOf(folderOf(path))))
    const out = {stem: stemOf(nameOf(path)), languageTag: null, isForced: false, isHearing: false}
    for (;;) {
        const [, rest = "", last] = (isLoose ? /^(?:(.*)[ ._-])?([^ ._-]+)$/ : /^(.+)\.([^.]+)$/).exec(out.stem) || []
        const languageTag = last && !out.languageTag ? (isLoose ? languages.named(last) : languages.tagOf(last)) : null
        if (last && FORCED.test(last)) out.isForced = true
        else if (last && HEARING.test(last)) out.isHearing = true
        else if (languageTag) out.languageTag = languageTag
        else if (!last || !/^default$/i.test(last)) break
        out.stem = rest
    }
    if (isLoose && /^[ ._-]*\d{0,3}[ ._-]*$/.test(out.stem)) out.stem = ""
    return out
}
// What files that belong together have in common: the folder and the name in lower case, without the extension, a subtitle's language, and the photo's
// own extension before a sidecar's (IMG_1.jpg.xmp)
function partsKey(path) {
    const name = nameOf(path)
    const kind = typeOf(path)?.kind
    if (kind === "subtitle") return subtitleKey(path)
    const stem = stemOf(name)
    const own = kind === "sidecar" && ["photo", "raw"].includes(typeOf(stem)?.kind) ? stemOf(stem) : stem
    return folderOf(path) + "/" + own.toLowerCase()
}
// Subs/2_English.srt is of the film in the folder above, and Subs/Film/2_English.srt of Film there
function subtitleKey(path) {
    const {stem} = subtitleOf(path)
    const folder = folderOf(path)
    const [isIn, isBelow] = [folder, folderOf(folder)].map(one => isSubtitleFolder(nameOf(one)))
    if (isIn) return folderOf(folder) + "/" + stem.toLowerCase()
    return isBelow ? folderOf(folderOf(folder)) + "/" + nameOf(folder).toLowerCase() : folder + "/" + stem.toLowerCase()
}

// ----- titles -----
const clip = (value, most = 255) => {
    const text = String(value ?? "")
        .replace(/\s+/g, " ")
        .trim()
    return text ? Array.from(text).slice(0, most).join("") : null
}
const words = value => clip(String(value ?? "").replace(/_+/g, " "))
// A title to compare by: without accents, marks and what is in brackets, in lower case
const plain = value =>
    String(value ?? "")
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/\([^()]*\)|\[[^[\]]*\]/g, " ")
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, " ")
        .trim()
// To sort by: without the article of a title in English, and with numbers of one length
const sortable = value =>
    clip(
        plain(value)
            .replace(/^(the|a|an) (?=.)/, "")
            .replace(/\d+/g, digits => digits.padStart(6, "0"))
    ) || clip(value)
const DISC = /^(?:cd|dis[ck]|disque|disco)[ ._-]*(\d{1,2})\b.*$/i
const isDiscFolder = name => DISC.test(name)
// The album that a tag names, without the number of its disc: "Blue (Disc 2)", "Blue [CD 2]" and "Blue - CD2" are {title: "Blue", discNum: 2}
function albumOf(value) {
    const title = clip(value)
    const found = /^(.+?)\s*(?:[([]\s*(?:cd|dis[ck])\s*(\d{1,2})\b[^)\]]*[)\]]|[-,:]\s*(?:cd|dis[ck])\s*(\d{1,2}))$/i.exec(
        title || ""
    )
    return found ? {title: found[1], discNum: Number(found[2] || found[3])} : {title, discNum: null}
}
// What the names say of a song: Artist/Album/CD1/03 - Title.flac. top is the source's folder, whose name says nothing
function songOf(path, top) {
    const within = folderOf(path).slice(top ? top.length + 1 : 0)
    const folders = within.split("/").filter(Boolean)
    const disc = DISC.exec(folders.at(-1) || "")
    if (disc && folders.length > 1) folders.pop()
    const stem = stemOf(nameOf(path))
    const numbered = /^(?:(\d{1,2})[-.])?(\d{1,3})(?:[ ._)-]+)(.+)$/.exec(stem)
    return {
        title: words(numbered ? numbered[3].replace(/^[-. ]+/, "") : stem) || stem,
        trackNum: numbered ? Number(numbered[2]) : null,
        discNum: numbered?.[1] ? Number(numbered[1]) : disc ? Number(disc[1]) : null,
        album: words(folders.at(-1)),
        albumArtist: words(folders.at(-2))
    }
}
// The part of a book that a name says: "Dune part 2", "Dune - 03"; {title, partNum}
function partOf(name) {
    const stem = stemOf(name)
    const found = /^(.*?)[ ._-]*(?:\b(?:part|pt|cd|disc|disk|teil|partie)[ ._-]*(\d{1,3})|[ ._-](\d{1,3}))$/i.exec(stem)
    return found && found[1]
        ? {title: words(found[1]), partNum: Number(found[2] || found[3])}
        : {title: words(stem), partNum: null}
}
// Author - Title.epub, Title - Author.epub in a folder of the author, Author/Title/file.epub: {title, author}
function bookOf(path, top) {
    const folders = folderOf(path)
        .slice(top ? top.length + 1 : 0)
        .split("/")
        .filter(Boolean)
    const stem = String(words(stemOf(nameOf(path))) || "")
    const cut = stem.indexOf(" - ")
    if (cut <= 0) return {title: words(stem) || stem, author: folders.length > 1 ? words(folders.at(-2)) : words(folders.at(-1))}
    const [left, right] = [stem.slice(0, cut), stem.slice(cut + 3)]
    const isAuthor = folders.slice(-2).some(folder => plain(folder) === plain(right))
    return isAuthor ? {title: words(left), author: words(right)} : {title: words(right), author: words(left)}
}
// The book that a folder of sound files is: Author/Title/01.mp3. Null at the source's top, where each file is its own
function bookFolderOf(path, top) {
    const folders = folderOf(path)
        .slice(top ? top.length + 1 : 0)
        .split("/")
        .filter(Boolean)
    if (DISC.test(folders.at(-1) || "") && folders.length > 1) folders.pop()
    if (!folders.length) return null
    const own = folders.at(-1)
    const cut = own.indexOf(" - ")
    if (cut > 0 && folders.length < 2) return {title: words(own.slice(cut + 3)), author: words(own.slice(0, cut))}
    return {title: words(own), author: words(folders.at(-2))}
}

// ----- the day in a name -----
const twoDigits = value => String(value).padStart(2, "0")
// Whether these numbers are a day, and a time of it
function isDay(year, month, day) {
    const date = new Date(Date.UTC(year, month - 1, day))
    return date.getUTCMonth() === month - 1 && date.getUTCDate() === day
}
// IMG_20260704_183005.jpg, 2026-07-04 18.30.05.jpg, IMG-20260704-WA0001.jpg: {takenDay, takenLocal}, texts, or null. The times of a phone that names
// its files by UTC (PXL_) say the day alone
function dateIn(path) {
    const stem = stemOf(nameOf(path))
    const found =
        /(?:^|\D)((?:19|20)\d\d)([-_.]?)(\d\d)\2(\d\d)(?:(?:[ T_-]|\s?at\s?){1,3}(\d\d)([-_.:]?)(\d\d)\6(\d\d)(?!\d{4}))?(?=\D|\d{3}(?:\D|$)|$)/.exec(
            stem
        )
    if (!found) return null
    const [year, month, day] = [found[1], found[3], found[4]].map(Number)
    if (year < 1900 || !isDay(year, month, day)) return null
    const takenDay = [found[1], found[3], found[4]].join("-")
    const time = found[5] != null ? [found[5], found[7], found[8]].map(Number) : null
    const isTime = time && time[0] < 24 && time[1] < 60 && time[2] < 60 && !/^PXL_/i.test(stem)
    return {takenDay, takenLocal: isTime ? takenDay + "T" + time.map(twoDigits).join(":") : null}
}

// ----- paths to leave out -----
const MOST_PATTERNS = 50
// Whether a path from the source's folder is one that the patterns leave out: a line for each, * for any text in a name and ** for any folders too, and one
// with no / for a name in any folder. Compared piece by piece, so that no pattern takes long
function leftOutBy(patterns) {
    const lines = String(patterns ?? "")
        .split(/\r?\n/)
        .map(line => line.trim().replace(/^\/+|\/+$/g, ""))
        .filter(Boolean)
        .slice(0, MOST_PATTERNS)
    if (!lines.length) return () => false
    const globs = lines.map(line => (line.includes("/") ? line : "**/" + line).toLowerCase().split("/"))
    return path => {
        const parts = path.toLowerCase().split("/")
        return globs.some(glob => covers(glob, parts))
    }
}
// The pattern names the path, or a folder above it
function covers(glob, parts) {
    // the places in the path that the pattern may have come to, one pattern part after another
    let places = new Set([0])
    for (const part of glob) {
        const next = new Set()
        for (const at of places) {
            if (part === "**") for (let to = at; to <= parts.length; to++) next.add(to)
            else if (at < parts.length && like(part, parts[at])) next.add(at + 1)
        }
        places = next
    }
    return Array.from(places).some(at => at > 0)
}
function like(pattern, name) {
    const pieces = pattern.split("*")
    if (pieces.length === 1) return pattern === name
    if (!name.startsWith(pieces[0])) return false
    let at = pieces[0].length
    for (const piece of pieces.slice(1, -1)) {
        const found = name.indexOf(piece, at)
        if (found < 0) return false
        at = found + piece.length
    }
    const last = pieces.at(-1)
    return name.length - at >= last.length && name.endsWith(last)
}

;({
    nameOf,
    folderOf,
    extensionOf,
    stemOf,
    typeOf,
    kindIn,
    extensionsOf,
    isSubtitleFolder,
    subtitleOf,
    partsKey,
    clip,
    words,
    plain,
    sortable,
    songOf,
    albumOf,
    isDiscFolder,
    partOf,
    bookOf,
    bookFolderOf,
    dateIn,
    leftOutBy
})
