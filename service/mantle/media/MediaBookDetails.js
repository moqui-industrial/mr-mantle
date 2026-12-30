// What the file of a book says of itself (mr-home plan/design-media.md §4; MediaDetails.js asks it of each new and changed one): title, authors, series, subjects and year for the
// book, and language, publisher, ISBN, layout, pages and what a place in it depends on (structureTag) for the edition. An EPUB speaks for the book before a PDF, whose title is
// often that of a draft or of a program. What a person corrected stays.
//
// An EPUB, a PDF and an audiobook of one book are one item when they are in one folder with one title (MediaGrouping.js). Those of one title and one author in other folders are a question to who
// manages the library (doubted), and until it is answered they are two books. Two files of one kind are two books, and so is a file that would come into a book that others are shown.
// Runs as the system, but for settle.
// CC0 plus patent grant.
const {find, rows, rowsIn, text, toMillis, unique} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {denied} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const catalog = ec.resource.script("component://mr-mantle/service/mantle/media/MediaCatalog.js")
const names = ec.resource.script("component://mr-mantle/service/mantle/media/MediaNames.js")
const grouping = ec.resource.script("component://mr-mantle/service/mantle/media/MediaGrouping.js")
const times = ec.resource.script("component://mr-mantle/service/mantle/media/MediaTimes.js")
const {M, SOURCE, ITEM, EDITION, FILE, readIn, write, heldOf} = catalog
const BOOK = "MitBook"
const MOST_DOUBTS = 500
const MOST_WORDS = 20000
const L = words => ec.l10n.localize(words)

// ----- one file -----
const isPdf = path => names.extensionOf(path) === "pdf"
// As MediaDetails.js said: info.coverArt for one that a picture can be made of
function said(place, row) {
    const out = times.ask(isPdf(row.path) ? "read#PdfInfo" : "read#BookPackage", place, row)
    // a large PDF is read by its page, and nothing here looks into it
    if (isPdf(row.path) && out.reasonCode === "refused") return {}
    return out.reasonCode ? out : {...out, info: {coverArt: isPdf(row.path) || !!out.coverMemberId}}
}
const isLocked = ({reasonCode}) => ["encrypted", "protected"].includes(reasonCode)

const yearOf = value => Number((/^\s*(\d{4})(?:\D|$)/.exec(String(value ?? "")) || [])[1]) || null
// The title that a program wrote for want of one: the name of a file, of itself or of a draft
const isDraft = title =>
    !/\p{L}{2}/u.test(title) ||
    /\.(docx?|pdf|indd|qxd|qxp|tex|dvi|rtf|odt|pages|ps|eps|html?|txt|pptx?|xlsx?|cdr|ai|pub)$/i.test(title) ||
    /^(microsoft (word|powerpoint|excel)|untitled|unbenannt|sans titre|layout ?\d|document ?\d*$|slide ?\d|presentation ?\d|book ?\d*$|unknown|none$|title$|cover$|print$|scan)/i.test(
        title
    )
const isNobody = name => /^(unknown|anonymous|admin(istrator)?|user|owner|microsoft.*|.*@.*|\d+)$/i.test(name)
// "Austen, Jane" is Jane Austen, and "Martin Luther King, Jr." is as he is
const SUFFIX = /^(jr|sr|ph\.? ?d|m\.? ?d|esq|ii|iii|iv|s\.? ?j|o\.? ?p)\.?$/i
function nameOf(value) {
    const name = names.clip(value)
    const parts = String(name || "").split(/\s*,\s*/)
    const isTurned =
        parts.length === 2 && parts.every(Boolean) && !SUFFIX.test(parts[1]) && parts.every(part => part.split(" ").length < 4)
    return isTurned ? parts[1] + " " + parts[0] : name
}
function authorsOf(creatorList) {
    const all = Array.from(creatorList || []).filter(row => row.name)
    const ofRole = role => all.filter(row => row.role === role)
    const beside = ["ill", "trl", "nrt", "ctb", "edt"]
    const found = [ofRole("aut"), all.filter(row => !beside.includes(row.role)), ofRole("edt")].find(some => some.length) || []
    return unique(found.map(row => nameOf(row.name)))
}

function ofBook({file, edition, item, out}, setDetails) {
    if (item.itemTypeEnumId !== BOOK) return null
    const isOfPdf = edition.editionTypeEnumId === "MetPdf"
    const languageTag = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(out.language || "") ? out.language : null
    write(edition, {
        ...(heldOf(item).has("languageTag") ? {} : {languageTag}),
        publisher: names.clip(out.publisher),
        publishedYear: yearOf(out.publishedDate),
        identifier: names.clip(out.isbn),
        layoutEnumId: out.layout === "fixed" || isOfPdf ? "MelFixed" : out.layout ? "MelReflowable" : null,
        pageCount: out.pageCount ?? (Array.from(out.pageList || []).length || null),
        structureTag: out.structureTag ?? null
    })
    const others = rows(EDITION, {mediaItemId: item.mediaItemId}).map(row => row.editionTypeEnumId)
    if (!isOfPdf) sayOfEpub(item, out, setDetails)
    else if (!others.includes("MetEpub")) sayOfPdf(item, out, setDetails)
    if (out.info?.coverArt) setCover(item, file)
    return null
}
function sayOfEpub(item, out, setDetails) {
    const title = names.clip(out.title)
    setDetails(item, {
        title: title || undefined,
        sortTitle: title && !heldOf(item).has("title") ? names.sortable(out.sortTitle || title) : undefined,
        description: out.description ? String(out.description).slice(0, MOST_WORDS) : undefined,
        releaseYear: yearOf(out.publishedDate) ?? undefined
    })
    const authors = authorsOf(out.creatorList)
    if (authors.length) grouping.setCreators(item, "McroAuthor", authors)
    grouping.setTags(item, "MttGenre", Array.from(out.subjectList || []).slice(0, 20))
    if (!heldOf(item).has("series")) setSeries(item, out.seriesName, out.seriesPosition)
}
function sayOfPdf(item, out, setDetails) {
    const title = names.clip(out.title)
    if (!title || isDraft(title)) return
    setDetails(item, {title, sortTitle: heldOf(item).has("title") ? undefined : names.sortable(title)})
    const authors = grouping
        .listed(out.author)
        .map(nameOf)
        .filter(name => name && !isNobody(name))
    if (authors.length) grouping.setCreators(item, "McroAuthor", authors)
}
// Its one series and its place there, "2.5"; none for no name
function setSeries({mediaItemId, mediaLibraryId}, value, sequence) {
    const [entityName, link] = [M + "MediaSeries", M + "MediaItemSeries"]
    const seriesName = names.clip(value)
    const sequenceText = names.clip(sequence, 40)
    const [found] = seriesName ? rows(entityName, {mediaLibraryId, seriesName}) : []
    const series = found || (seriesName ? catalog.make(entityName, {mediaLibraryId, seriesName}) : null)
    const number = Number(String(sequenceText ?? "").replace(",", "."))
    const values = {sequenceText, sequenceNum: sequenceText && Number.isFinite(number) ? number : null}
    catalog.withoutUnused([mediaItemId], () => {
        const old = rows(link, {mediaItemId})
        const kept = old.find(row => row.mediaSeriesId === series?.mediaSeriesId)
        for (const row of old) if (row !== kept) row.delete()
        if (kept) {
            if ((kept.sequenceText ?? null) !== sequenceText) kept.setAll(values).update()
        } else if (series)
            ec.entity
                .makeValue(link)
                .setAll({mediaItemId, mediaSeriesId: series.mediaSeriesId, ...values})
                .create()
    })
}
// A picture beside the book is its cover before the one in it, and that before the first page of a PDF
function setCover(item, file) {
    const [now] = rowsIn(ITEM, "mediaItemId", [item.mediaItemId])
    if (heldOf(now).has("coverFileId") || now.coverFileId === file.mediaFileId) return
    const rank = row => (!row || row.statusId !== "MfilPresent" ? 0 : row.fileRoleEnumId === "MfrCover" ? 3 : isPdf(row.path) ? 1 : 2)
    const [cover] = readIn(FILE, "mediaFileId", [now.coverFileId])
    if (rank(file) > rank(cover)) write(now, {coverFileId: file.mediaFileId, placeholder: null})
}
// One that has none after all
function noCover({mediaFileId, mediaEditionId}) {
    catalog.apart(() => {
        const [edition] = rowsIn(EDITION, "mediaEditionId", [mediaEditionId])
        const [item] = edition ? rowsIn(ITEM, "mediaItemId", [edition.mediaItemId]) : []
        if (item?.coverFileId === mediaFileId) write(item, {coverFileId: null, placeholder: null})
    })
    return "done"
}

// ----- one book, several files -----
const KINDS = ["MetEpub", "MetPdf", "MetAudiobook"]
const isFree = item => item.itemTypeEnumId === BOOK && !item.removedDate && !grouping.isHeld(item)
// Books of a library that may be one, of different kinds: [{item, other}], other the one that is here longer. Read anew each time, so that no question outlives its reason
function doubted({mediaLibraryId, mediaKindEnumId, closedDate}) {
    if (closedDate || !["MlkBooks", "MlkMixed"].includes(mediaKindEnumId)) return []
    const connected = new Set(
        rows(SOURCE, {mediaLibraryId})
            .filter(row => row.statusId !== "MsoDisconnected")
            .map(row => row.mediaSourceId)
    )
    const book = () => find(M + "MediaBookEdition", {mediaLibraryId, itemTypeEnumId: BOOK, removedDate: null})
    const alike = book()
        .condition("sortTitle", "is-not-null", null)
        .havingCondition(ec.entity.conditionFactory.makeCondition("itemCount", "greater", 1))
        .selectField("sortTitle,itemCount")
        .orderBy("sortTitle")
        .limit(1000)
        .list()
    const titles = Array.from(alike, row => row.sortTitle)
    if (!titles.length) return []
    const ids = catalog
        .slices(titles, 500)
        .flatMap(part => Array.from(book().condition("sortTitle", "in", part).selectField("mediaItemId").list()))
        .map(row => row.mediaItemId)
    const items = readIn(ITEM, "mediaItemId", ids).filter(row => isFree(row) && connected.has(row.mediaSourceId))
    items.sort((left, right) => toMillis(left.addedDate) - toMillis(right.addedDate) || (left.mediaItemId < right.mediaItemId ? -1 : 1))
    const editions = Map.groupBy(readIn(EDITION, "mediaItemId", ids), row => row.mediaItemId)
    const kindsIn = ({mediaItemId}) => (editions.get(mediaItemId) || []).map(row => row.editionTypeEnumId)
    const authorOf = authorsIn(ids)
    const pairs = []
    for (const its of Map.groupBy(items, row => row.sortTitle).values())
        its.forEach((item, at) => {
            const [author, kinds] = [authorOf(item.mediaItemId), kindsIn(item)]
            const isLike = row => authorOf(row.mediaItemId) === author && !kindsIn(row).some(type => kinds.includes(type))
            const other = author && its.slice(0, at).find(isLike)
            if (other) pairs.push({item, other})
        })
    return pairs.slice(0, MOST_DOUBTS)
}
// As a page of problems asks of them (get#MediaProblems), for who manages the library
function asked(library) {
    const pairs = doubted(library)
    const ids = pairs.flatMap(({item, other}) => [item.mediaItemId, other.mediaItemId])
    const editions = readIn(EDITION, "mediaItemId", ids).filter(row => KINDS.includes(row.editionTypeEnumId))
    const files = readIn(
        FILE,
        "mediaEditionId",
        editions.map(row => row.mediaEditionId),
        {fileRoleEnumId: "MfrContent"}
    ).sort((left, right) => (Number(left.partNum) || 0) - (Number(right.partNum) || 0))
    const authorOf = authorsIn(ids, "creatorName")
    const shownIds = ids.length ? catalog.shownBeside(ids) : new Set()
    const told = item => {
        const own = editions.filter(row => row.mediaItemId === item.mediaItemId)
        return {
            mediaItemId: item.mediaItemId,
            title: item.title,
            authorName: authorOf(item.mediaItemId),
            editionTypeList: own.map(row => row.editionTypeEnumId),
            path: files.find(file => own.some(row => row.mediaEditionId === file.mediaEditionId))?.path ?? null,
            // others than those of the library have it, who would have the other files too
            isShown: shownIds.has(item.mediaItemId)
        }
    }
    return pairs.map(({item, other}) => ({book: told(item), other: told(other)}))
}
// The first author of each book, as names are in their order
function authorsIn(ids, field = "sortName") {
    const links = readIn(M + "MediaItemCreator", "mediaItemId", ids, {roleEnumId: "McroAuthor"})
    const creators = new Map(
        readIn(
            M + "MediaCreator",
            "mediaCreatorId",
            links.map(link => link.mediaCreatorId)
        ).map(row => [row.mediaCreatorId, row[field]])
    )
    const first = new Map(links.filter(link => Number(link.sequenceNum) === 1).map(link => [link.mediaItemId, link.mediaCreatorId]))
    return id => creators.get(first.get(id)) || null
}
// settle#MediaBooks: of pairs as a page of problems shows them those that are asked still. isSame: the two are one book from now on; else they are two, and nobody is asked again
function settle({mediaLibraryId, pairList, isSame}) {
    const {libraryFor} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaLibraries.js")
    const {MANAGE} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaAccess.js")
    const library = libraryFor(mediaLibraryId, MANAGE)
    if (isSame == null) denied("ANSWER_REQUIRED", L("Say whether they are the same book"))
    const pairs = Array.from(pairList || [], pair => [text(pair.mediaItemId), text(pair.otherItemId)].join(" "))
    if (!pairs.length) denied("ITEM_REQUIRED", L("Choose something first"))
    const {joinEditions} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaItems.js")
    let settledCount = 0
    const due = catalog.asSystem(() => {
        find(catalog.LIBRARY, {mediaLibraryId: library.mediaLibraryId}).forNoKeyUpdate(true).one()
        return doubted(library).filter(({item, other}) =>
            pairs.includes([item.mediaItemId, other.mediaItemId].join(" "))
        )
    })
    for (const {item, other} of due) {
        // one that went with a pair before it is asked anew
        const [now, then] = [item, other].map(row => rowsIn(ITEM, "mediaItemId", [row.mediaItemId])[0])
        if (!now || !then) continue
        // the one that others are shown goes on for them
        const shown = isSame ? catalog.asSystem(() => catalog.shownBeside([now.mediaItemId, then.mediaItemId])) : null
        const [kept, from] = shown?.has(now.mediaItemId) && !shown.has(then.mediaItemId) ? [now, then] : [then, now]
        if (isSame) joinEditions({mediaItemId: kept.mediaItemId, fromMediaItemId: from.mediaItemId})
        else catalog.asSystem(() => write(now, {heldFields: catalog.holding(now, "editions")}))
        settledCount++
    }
    return {settledCount, changedCount: pairs.length - settledCount}
}

;({said, isLocked, ofBook, noCover, setSeries, doubted, asked, settle, authorsIn, KINDS})
