// The books that a person sees (mr-home plan/design-media.md §2, §6; MediaBookServices.xml): books, authors and series of all their libraries, by the rule of one condition of each find
// (MediaScope.js), and one book with its editions, which are what is read or listened to. As in MediaMusic.js an author or a series of one name in several libraries is one, and the parameter is the
// id of any of them. What is told of a person's own place, rating and bookmarks is told to them alone (MediaProgress.js). CC0 plus patent grant.
const {find, one, text, unique, yes} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {denied, given, uncheckedCall} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const media = ec.resource.script("component://mr-mantle/service/mantle/media/MediaAccess.js")
const scope = ec.resource.script("component://mr-mantle/service/mantle/media/MediaScope.js")
const catalog = ec.resource.script("component://mr-mantle/service/mantle/media/MediaCatalog.js")
const bytes = ec.resource.script("component://mr-mantle/service/mantle/media/MediaBytes.js")
const names = ec.resource.script("component://mr-mantle/service/mantle/media/MediaNames.js")
const progress = ec.resource.script("component://mr-mantle/service/mantle/media/MediaProgress.js")
const {conditionOf} = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const {mayTakeOf} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaItems.js")
const {coversOf} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaMusic.js")
const {joinOf} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaBookJoins.js")
const {M, ITEM, EDITION, FILE, LIBRARY, readIn, heldOf} = catalog
const [BOOK, MARK, ORDER] = ["MitBook", M + "MediaItemUser", M + "MediaBookOrder"]
const MOST_ITEMS = 500
const MOST_CHOSEN = 1000
const FIELDS =
    "mediaItemId,mediaLibraryId,mediaSourceId,itemTypeEnumId,title,sortTitle,releaseYear,durationMs,coverFileId,placeholder,addedByUserId,addedDate," +
    "removedDate,missingDate,unreadableCount,heldFields,mediaSeriesId,seriesName,sequenceText"
const ORDERS = {
    title: "sortTitle,title,mediaItemId",
    author: "authorSortName,seriesName,seriesPlace,releaseYear,sortTitle,mediaItemId",
    series: "seriesName,seriesPlace,sequenceText,sortTitle,mediaItemId",
    year: "-releaseYear,sortTitle,title,mediaItemId",
    added: "-addedDate,mediaItemId"
}
// What can be done with an edition, as a page asks for it
const KINDS = {read: ["MetEpub", "MetPdf"], listen: ["MetAudiobook"]}
const STATES = {reading: "MpsInProgress", finished: "MpsFinished"}
const L = words => ec.l10n.localize(words)
const missing = () => denied("RECORD_UNAVAILABLE", L("That is not available"))
const number = value => (value == null ? null : Number(value))
const where = (field, operator, value) => ec.entity.conditionFactory.makeCondition(field, operator, value)

// ----- which -----
// All ids of one name for who sees something of it; none for anybody else, by whom it is not told that there is one
function idsOf(entityName, countEntity, key, nameField, value, ask) {
    const row = text(value) ? one(entityName, {[key]: text(value)}) : null
    const isSeen =
        row &&
        find(countEntity, {[nameField]: row[nameField]})
            .condition(scope.condition("MediaItem", ask))
            .condition("removedDate", null)
            .condition("itemTypeEnumId", BOOK)
            .selectField(nameField)
            .limit(1)
            .list().length
    if (!isSeen) return []
    return Array.from(
        find(entityName, {[nameField]: row[nameField]})
            .selectField(key)
            .list(),
        other => other[key]
    )
}
const authorIds = (author, ask) =>
    idsOf(M + "MediaCreator", M + "MediaCreatorCount", "mediaCreatorId", "sortName", author, ask)
const seriesIds = (series, ask) => idsOf(M + "MediaSeries", M + "MediaSeriesCount", "mediaSeriesId", "seriesName", series, ask)
const linked = (entityName, _where) => ({_exists: M + entityName, _on: {mediaItemId: "mediaItemId"}, _where})
// Books that the user began, by the state of any of their editions
const begun = state =>
    linked("MediaEdition", {
        _exists: M + "MediaProgress",
        _on: {mediaEditionId: "mediaEditionId"},
        _where: {userId: ec.user.userId, ...(state ? {stateEnumId: state} : {})}
    })
function listOf({mediaLibraryId, author, series, genre, language, kind, state, mediaCollectionId, isFavorite, search}) {
    const ask = media.reader()
    if (!ask) return null
    const closed = Array.from(ask.libraries().values())
        .filter(({row}) => row.closedDate)
        .map(({row}) => row.mediaLibraryId)
    const wheres = [{itemTypeEnumId: BOOK, removedDate: null}]
    if (closed.length) wheres.push({mediaLibraryId: closed, _comp: "not-in"})
    if (text(mediaLibraryId)) wheres.push({mediaLibraryId: text(mediaLibraryId)})
    // what the person read, began or marked is told to them alone, so an agent that asks for it finds nothing
    if ((yes(isFavorite) || text(state)) && !progress.mine()) wheres.push({mediaItemId: []})
    if (yes(isFavorite)) wheres.push(linked("MediaItemUser", {userId: ec.user.userId, isFavorite: "Y"}))
    if (text(author))
        wheres.push(linked("MediaItemCreator", {mediaCreatorId: authorIds(author, ask), roleEnumId: ["McroAuthor", "McroNarrator"]}))
    if (text(series)) wheres.push(linked("MediaItemSeries", {mediaSeriesId: seriesIds(series, ask)}))
    if (text(genre))
        wheres.push(
            linked("MediaItemTag", {
                _exists: M + "MediaTag",
                _on: {mediaTagId: "mediaTagId"},
                _where: {tagTypeEnumId: "MttGenre", tagName: text(genre)}
            })
        )
    if (KINDS[text(kind)]) wheres.push(linked("MediaEdition", {editionTypeEnumId: KINDS[text(kind)]}))
    // a language with the countries that it is said for
    if (/^[a-z]{2,3}$/.test(text(language))) {
        const [tag, field] = [text(language), "languageTag"]
        wheres.push(linked("MediaEdition", {_join: "or", _list: [{[field]: tag}, {[field]: tag + "-%", _comp: "like"}]}))
    }
    if (STATES[text(state)]) wheres.push(begun(STATES[text(state)]))
    const conditions = [scope.condition("MediaItem", ask), conditionOf({_list: wheres})]
    if (text(state) === "new") for (const part of catalog.slices(begunIds())) conditions.push(where("mediaItemId", "not-in", part))
    const shelf = text(mediaCollectionId)
    if (shelf) {
        // of a shelf that the user has not, nothing is told
        const isTheirs = ask.collections().get(shelf)?.row.collectionTypeEnumId === "MctBookshelf"
        conditions.push(conditionOf(isTheirs ? linked("MediaCollectionItem", {mediaCollectionId: shelf}) : {mediaItemId: []}))
    }
    const words = text(search) ? searched(text(search)) : null
    if (words) conditions.push(words)
    return {ask, narrow: query => conditions.reduce((found, condition) => found.condition(condition), query)}
}
function begunIds() {
    const rows = find(M + "MediaProgress", {userId: ec.user.userId}).selectField("mediaEditionId").limit(5000).list()
    const editions = readIn(
        EDITION,
        "mediaEditionId",
        Array.from(rows, row => row.mediaEditionId)
    )
    return unique(editions.map(edition => edition.mediaItemId))
}
// By every word in the title, the series or the name of any of its authors, as it is typed or without its accents
function searched(words) {
    const factory = ec.entity.conditionFactory
    const digits = words.replace(/[-\s]/g, "")
    const any = parts => factory.makeCondition(parts.filter(Boolean), "or")
    const byAuthor = word => {
        const named = any([factory.makeContains("creatorName", word), factory.makeContains("sortName", names.plain(word))])
        const creator = factory.makeConditionExists(M + "MediaCreator", {mediaCreatorId: "mediaCreatorId"}, named)
        const link = factory.makeCondition([where("roleEnumId", "equals", "McroAuthor"), creator], "and")
        return factory.makeConditionExists(M + "MediaItemCreator", {mediaItemId: "mediaItemId"}, link)
    }
    const byWord = words
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 10)
        .map(word => any([factory.makeContains(["title", "seriesName"], word), factory.makeContains("sortTitle", names.plain(word)), byAuthor(word)]))
    const isNumber = /^(97[89])?\d{9}[\dxX]$/.test(digits)
    return any([factory.makeCondition(byWord, "and"), isNumber ? conditionOf(linked("MediaEdition", {identifier: digits.toUpperCase()})) : null])
}
// A page of a find, and with the first how many there are
function page(query, {from, count}) {
    const offset = Math.max(0, Math.floor(Number(from) || 0))
    const limit = Math.min(MOST_ITEMS, Math.max(1, Math.floor(Number(count) || 100)))
    const itemCount = offset ? null : Number(query.count())
    return {rows: itemCount === 0 ? [] : Array.from(query.offset(offset).limit(limit).list()), itemCount}
}
// ----- find#Books -----
function books(parameters) {
    const list = listOf(parameters)
    if (!list) return {bookList: [], itemCount: 0}
    const query = list
        .narrow(find(ORDER))
        .selectField(FIELDS)
        .orderBy(ORDERS[text(parameters.orderBy)] || ORDERS.title)
    const {rows, itemCount} = page(query, parameters)
    return {bookList: shown(rows, list.ask), itemCount}
}

// ----- find#BookAuthors, find#BookSeries -----
function named(entityName, fields, conditions, {mediaLibraryId, search, from, count}) {
    const list = listOf({mediaLibraryId})
    if (!list) return {rows: [], itemCount: 0}
    const query = list.narrow(find(entityName))
    for (const condition of conditions(text(search))) query.condition(condition)
    return page(query.selectField(fields.join(",") + ",itemCount").orderBy(fields[0]), {from, count})
}
function authors(parameters) {
    const factory = ec.entity.conditionFactory
    const byName = words =>
        [factory.makeContains("creatorName", words), factory.makeContains("sortName", names.plain(words))].filter(Boolean)
    const {rows, itemCount} = named(
        M + "MediaCreatorCount",
        ["sortName", "firstCreatorId", "firstName"],
        words => [
            where("roleEnumId", "equals", "McroAuthor"),
            ...(words && byName(words).length ? [factory.makeCondition(byName(words), "or")] : [])
        ],
        parameters
    )
    return {
        itemCount,
        authorList: rows.map(row => ({author: row.firstCreatorId, authorName: row.firstName, bookCount: Number(row.itemCount)}))
    }
}
function series(parameters) {
    const {rows, itemCount} = named(
        M + "MediaSeriesCount",
        ["seriesName", "firstSeriesId"],
        words => [words && ec.entity.conditionFactory.makeContains("seriesName", words)].filter(Boolean),
        parameters
    )
    return {
        itemCount,
        seriesList: rows.map(row => ({series: row.firstSeriesId, seriesName: row.seriesName, bookCount: Number(row.itemCount)}))
    }
}

// ----- get#BookChoices -----
function choices({mediaLibraryId, author, series: ofSeries}) {
    const all = listOf({})
    const none = {libraryList: [], genreList: [], languageList: [], kindList: [], authorName: null, seriesName: null}
    if (!all) return none
    const ids = Array.from(
        all.narrow(find(ORDER)).selectField("mediaLibraryId").distinct(true).list(),
        row => row.mediaLibraryId
    ).filter(id => all.ask.libraries().has(id))
    const list = text(mediaLibraryId) ? listOf({mediaLibraryId}) : all
    const genres = list
        .narrow(find(M + "MediaTagCount"))
        .condition("tagTypeEnumId", "MttGenre")
        .selectField("tagName,itemCount")
        .orderBy("tagName")
        .limit(MOST_ITEMS)
        .list()
    const valuesOf = field =>
        Array.from(
            list
                .narrow(find(M + "MediaBookEdition"))
                .condition(field, "is-not-null", null)
                .selectField(field)
                .distinct(true)
                .limit(MOST_ITEMS)
                .list(),
            row => row[field]
        )
    const types = valuesOf("editionTypeEnumId")
    const nameOf = (entityName, id, field) => (id ? (one(entityName, {[id[0]]: id[1]})?.[field] ?? null) : null)
    const [authorId] = text(author) ? authorIds(author, all.ask) : []
    const [seriesId] = text(ofSeries) ? seriesIds(ofSeries, all.ask) : []
    return {
        libraryList: readIn(LIBRARY, "mediaLibraryId", ids)
            .map(row => ({mediaLibraryId: row.mediaLibraryId, libraryName: row.libraryName}))
            .sort((left, right) => left.libraryName.localeCompare(right.libraryName)),
        genreList: Array.from(genres, row => ({genre: row.tagName, bookCount: Number(row.itemCount)})),
        languageList: unique(valuesOf("languageTag").map(tag => tag.split("-")[0].toLowerCase())).sort(),
        kindList: Object.keys(KINDS).filter(kind => KINDS[kind].some(type => types.includes(type))),
        authorName: nameOf(M + "MediaCreator", authorId && ["mediaCreatorId", authorId], "creatorName"),
        seriesName: nameOf(M + "MediaSeries", seriesId && ["mediaSeriesId", seriesId], "seriesName")
    }
}

// ----- as a page shows them -----
// The names of who made books, by the book and the role, or that and the edition: [{author, authorName}]
function creatorsOf(ids) {
    const links = readIn(M + "MediaItemCreator", "mediaItemId", ids)
    links.sort((left, right) => (Number(left.sequenceNum) || 0) - (Number(right.sequenceNum) || 0))
    const creators = new Map(
        readIn(
            M + "MediaCreator",
            "mediaCreatorId",
            links.map(link => link.mediaCreatorId)
        ).map(row => [row.mediaCreatorId, row.creatorName])
    )
    const byRole = Map.groupBy(links, link => link.mediaItemId + " " + link.roleEnumId)
    return (mediaItemId, role) =>
        (byRole.get(mediaItemId + " " + role) || []).map(({mediaCreatorId}) => ({
            author: mediaCreatorId,
            authorName: creators.get(mediaCreatorId)
        }))
}
const levelIn = (ask, row) => ask.libraries().get(row.mediaLibraryId)?.grant.level || 0
const typesOf = editions => Object.values(KINDS).flat().filter(type => editions.some(row => row.editionTypeEnumId === type))
// The user's place in books, that of the edition they were in last: a map by the book
function placesIn(editions) {
    const rows = progress.mine()
        ? readIn(
              M + "MediaProgress",
              "mediaEditionId",
              editions.map(edition => edition.mediaEditionId),
              {userId: ec.user.userId}
          )
        : []
    const itemOf = new Map(editions.map(edition => [edition.mediaEditionId, edition.mediaItemId]))
    const found = new Map()
    const timeOf = row => new Date(row.savedDate || row.finishedDate || row.startedDate || 0).getTime()
    for (const row of rows) {
        const mediaItemId = itemOf.get(row.mediaEditionId)
        const known = found.get(mediaItemId)
        if (!known || timeOf(row) > timeOf(known)) found.set(mediaItemId, row)
    }
    return found
}
function shown(rows, ask) {
    const ids = rows.map(row => row.mediaItemId)
    const coverOf = coversOf(rows, ask)
    const creatorOf = creatorsOf(ids)
    const editions = readIn(EDITION, "mediaItemId", ids)
    const byItem = Map.groupBy(editions, edition => edition.mediaItemId)
    const places = placesIn(editions)
    const marks = new Map(
        (ids.length && progress.mine() ? readIn(MARK, "mediaItemId", ids, {userId: ec.user.userId}) : []).map(row => [row.mediaItemId, row])
    )
    return rows.map(row => {
        const authorList = creatorOf(row.mediaItemId, "McroAuthor")
        const place = places.get(row.mediaItemId)
        const mark = marks.get(row.mediaItemId)
        return {
            mediaItemId: row.mediaItemId,
            title: row.title,
            authorList,
            authorName: authorList.map(one => one.authorName).join(", ") || null,
            series: row.mediaSeriesId ?? null,
            seriesName: row.seriesName ?? null,
            seriesText: row.sequenceText ?? null,
            releaseYear: number(row.releaseYear),
            editionTypeList: typesOf(byItem.get(row.mediaItemId) || []),
            coverFile: coverOf(row),
            placeholder: row.placeholder ?? null,
            isFavorite: mark?.isFavorite === "Y",
            rating: number(mark?.rating),
            stateEnumId: place?.stateEnumId ?? null,
            fraction: number(place?.fraction),
            placeTypeEnumId: place ? editions.find(row => row.mediaEditionId === place.mediaEditionId).editionTypeEnumId : null,
            isMissing: !!row.missingDate,
            isUnreadable: Number(row.unreadableCount) > 0,
            addedDate: row.addedDate ?? null,
            mayChange: mayTakeOf(row, levelIn(ask, row))
        }
    })
}

// ----- get#Book -----
function rowOf(mediaItemId, list) {
    const id = text(mediaItemId)
    const row = list && id ? Array.from(list.narrow(find(ORDER, {mediaItemId: id})).limit(1).list())[0] : null
    return row || missing()
}
function book({mediaItemId}) {
    const list = listOf({})
    const row = rowOf(mediaItemId, list)
    const {ask} = list
    const [its] = shown([row], ask)
    const creatorOf = creatorsOf([row.mediaItemId])
    const editions = readIn(EDITION, "mediaItemId", [row.mediaItemId]).filter(edition => typesOf([edition]).length)
    const files = readIn(
        FILE,
        "mediaEditionId",
        editions.map(edition => edition.mediaEditionId),
        {fileRoleEnumId: "MfrContent"}
    )
    const grants = ask.files(files)
    const order = Object.values(KINDS).flat()
    editions.sort(
        (left, right) => order.indexOf(left.editionTypeEnumId) - order.indexOf(right.editionTypeEnumId) || (left.mediaEditionId < right.mediaEditionId ? -1 : 1)
    )
    const isMine = !!progress.mine()
    const library = ask.libraries().get(row.mediaLibraryId)
    return {
        book: {
            ...its,
            description: row.description ?? null,
            genreList: genresOf(row.mediaItemId),
            narratorList: creatorOf(row.mediaItemId, "McroNarrator"),
            // the library is told of to who has it, not to who has the book alone
            libraryName: library?.row.libraryName ?? null,
            mayShare: (library?.grant.level || 0) >= media.CONTRIBUTE,
            // an audiobook alone in a library that has music: who manages it may say that it is an album (settle#PossibleAudiobooks)
            musicLibraryId:
                library?.grant.level >= media.MANAGE &&
                ["MlkMusic", "MlkMixed"].includes(library.row.mediaKindEnumId) &&
                editions.length === 1 &&
                KINDS.listen.includes(editions[0].editionTypeEnumId)
                    ? row.mediaLibraryId
                    : null,
            heldFieldList: its.mayChange ? Array.from(heldOf(row)) : [],
            nextBook: nextOf(row)
        },
        editionList: editions.map(edition => {
            const joined = joinOf(edition)
            const own = files.filter(file => file.mediaEditionId === edition.mediaEditionId)
            const there = own.filter(file => file.statusId === "MfilPresent" && (grants.get(file.mediaFileId)?.level || 0) >= media.VIEW)
            const isOne = edition.editionTypeEnumId !== "MetAudiobook"
            return {
                mediaEditionId: edition.mediaEditionId,
                editionTypeEnumId: edition.editionTypeEnumId,
                // of one that was another book before they were joined, what that was called
                editionName: edition.editionName || joined?.from.title || null,
                fileName: isOne && there.length && grants.get(there[0].mediaFileId).seesPlace ? names.nameOf(there[0].path) : null,
                languageTag: edition.languageTag ?? null,
                publisher: edition.publisher ?? null,
                publishedYear: number(edition.publishedYear),
                identifier: edition.identifier ?? null,
                pageCount: number(edition.pageCount),
                durationMs: number(edition.durationMs),
                isFixed: edition.layoutEnumId === "MelFixed",
                structureTag: edition.structureTag ?? null,
                isMissing: !there.length,
                isUnreadable: there.length > 0 && there.every(file => file.workStepEnumId === "MwsUnreadable"),
                problemText: there.map(file => file.workStepEnumId === "MwsUnreadable" && file.workMessage).filter(Boolean)[0] || null,
                // of an audiobook in parts each is a file of its own
                file: isOne && there.length ? {...addressed(there[0]), fileSize: number(there[0].fileSize)} : null,
                mayDownload: there.length > 0 && there.every(file => !!grants.get(file.mediaFileId).mayDownload),
                progress: isMine ? progress.get({mediaEditionId: edition.mediaEditionId}).progress : null
            }
        })
    }
}
const addressed = file => ({mediaFileId: file.mediaFileId, revision: bytes.revisionOf(file)})
function genresOf(mediaItemId) {
    const links = readIn(M + "MediaItemTag", "mediaItemId", [mediaItemId])
    const tags = readIn(
        M + "MediaTag",
        "mediaTagId",
        links.map(link => link.mediaTagId),
        {tagTypeEnumId: "MttGenre"}
    )
    return tags.map(tag => tag.tagName).sort()
}
// The book after this one in its series, of those that the user sees
function nextOf({mediaSeriesId, seriesPlace}) {
    if (!mediaSeriesId || seriesPlace == null) return null
    const list = listOf({series: mediaSeriesId})
    const [next] = Array.from(
        list
            .narrow(find(ORDER))
            .condition("seriesPlace", "greater", seriesPlace)
            .selectField("mediaItemId,title,sequenceText")
            .orderBy("seriesPlace,mediaItemId")
            .limit(1)
            .list()
    )
    return next ? {mediaItemId: next.mediaItemId, title: next.title, seriesText: next.sequenceText ?? null} : null
}
// get#BookList: books by their ids, with what a page that corrects them has to know, in the order of the ids
function bookList({mediaItemIdList}) {
    const ids = unique(Array.from(mediaItemIdList || [], text).filter(Boolean)).slice(0, MOST_CHOSEN)
    const list = ids.length ? listOf({}) : null
    if (!list) return {bookList: []}
    const rows = Array.from(list.narrow(find(ORDER)).condition("mediaItemId", "in", ids).list())
    rows.sort((left, right) => ids.indexOf(left.mediaItemId) - ids.indexOf(right.mediaItemId))
    const languages = new Map(
        readIn(
            EDITION,
            "mediaItemId",
            rows.map(row => row.mediaItemId)
        )
            .filter(edition => edition.languageTag)
            .map(edition => [edition.mediaItemId, edition.languageTag])
    )
    const about = new Map(rows.map(row => [row.mediaItemId, row]))
    return {
        bookList: shown(rows, list.ask).map(row => ({
            ...row,
            description: about.get(row.mediaItemId).description ?? null,
            languageTag: languages.get(row.mediaItemId) ?? null,
            genreList: genresOf(row.mediaItemId),
            heldFieldList: row.mayChange ? Array.from(heldOf(about.get(row.mediaItemId))) : []
        }))
    }
}

// ----- rate#Book -----
// 1 to 5, or none. Answers what it was, to take it back
function rate(parameters) {
    if (!progress.mine()) missing()
    const row = rowOf(parameters.mediaItemId, listOf({}))
    const said = text(parameters.rating)
    if (!given(parameters, "rating") || !/^[1-5]?$/.test(said)) denied("RATING_UNKNOWN", L("Give 1 to 5 stars, or none"))
    const key = {userId: ec.user.userId, mediaItemId: row.mediaItemId}
    const known = one(MARK, key)
    // two presses at once make one row
    if (said || known) uncheckedCall("store#" + MARK, {...key, rating: said ? Number(said) : null})
    return {wasRating: number(known?.rating)}
}

;({books, authors, series, choices, book, bookList, rate, listOf, KINDS})
