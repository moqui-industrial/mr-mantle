// What a person says of books (mr-home plan/design-media.md §4, §6; MediaBookServices.xml update#BookItems): title, authors, series, year, language, subjects and words about it. As in MediaSongs.js it is
// kept with the book and held against its files (heldFields), which nothing here writes to, until somebody takes the file's own word again, and an undo puts back what is still
// as that change left it. Who may change a book is who may take it away (MediaItems.js itemsFor). CC0 plus patent grant.
const {find, rows, text, unique, yes} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {denied, given} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const catalog = ec.resource.script("component://mr-mantle/service/mantle/media/MediaCatalog.js")
const grouping = ec.resource.script("component://mr-mantle/service/mantle/media/MediaGrouping.js")
const details = ec.resource.script("component://mr-mantle/service/mantle/media/MediaBookDetails.js")
const names = ec.resource.script("component://mr-mantle/service/mantle/media/MediaNames.js")
const {itemsFor, filesOf} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaItems.js")
const {M, ITEM, EDITION, LIBRARY, asSystem, heldOf, readIn, write} = catalog
const BOOK = "MitBook"
const L = words => ec.l10n.localize(words)
// The name of each field in heldFields
const MARKS = {
    title: "title",
    authorName: "creators",
    seriesName: "series",
    seriesText: "series",
    releaseYear: "releaseYear",
    languageTag: "languageTag",
    genre: "tags",
    description: "description"
}
const FIELDS = Object.keys(MARKS)
const MOST_WORDS = 20000

// ----- as it is -----
// What is said of each book, by field: {value, isOfFile}
function statesOf(items) {
    const ids = items.map(item => item.mediaItemId)
    const linksOf = (entityName, link, key, field, conditions = {}) => {
        const links = readIn(M + link, "mediaItemId", ids)
        // that of a series is a decimal, 2.5
        const placeOf = row => Number(String(row.sequenceNum ?? "")) || 0
        links.sort((left, right) => placeOf(left) - placeOf(right))
        const ownNames = new Map(
            readIn(
                M + entityName,
                key,
                links.map(row => row[key]),
                conditions
            ).map(row => [row[key], row[field]])
        )
        return (mediaItemId, isWanted = () => true) =>
            links
                .filter(row => row.mediaItemId === mediaItemId && isWanted(row) && ownNames.has(row[key]))
                .map(row => ownNames.get(row[key]))
    }
    const authors = linksOf("MediaCreator", "MediaItemCreator", "mediaCreatorId", "creatorName")
    const genres = linksOf("MediaTag", "MediaItemTag", "mediaTagId", "tagName", {tagTypeEnumId: "MttGenre"})
    const series = linksOf("MediaSeries", "MediaItemSeries", "mediaSeriesId", "seriesName")
    const places = new Map(readIn(M + "MediaItemSeries", "mediaItemId", ids).map(row => [row.mediaItemId, row.sequenceText ?? null]))
    const editions = readIn(EDITION, "mediaItemId", ids)
    const valueOf = {
        authorName: ({mediaItemId}) => authors(mediaItemId, row => row.roleEnumId === "McroAuthor").join("; "),
        seriesName: ({mediaItemId}) => series(mediaItemId)[0],
        seriesText: ({mediaItemId}) => places.get(mediaItemId),
        languageTag: ({mediaItemId}) =>
            editions.find(edition => edition.mediaItemId === mediaItemId && edition.languageTag)?.languageTag,
        genre: ({mediaItemId}) => genres(mediaItemId).sort().join("; "),
        releaseYear: ({releaseYear}) => (releaseYear == null ? null : Number(releaseYear))
    }
    return new Map(
        items.map(item => {
            const held = heldOf(item)
            const stateOf = name => ({
                value: (valueOf[name] ? valueOf[name](item) : item[name]) || null,
                isOfFile: !held.has(MARKS[name])
            })
            return [item.mediaItemId, Object.fromEntries(FIELDS.map(name => [name, stateOf(name)]))]
        })
    )
}
const isSameState = (left, right) => yes(left.isOfFile) === yes(right.isOfFile) && text(left.value) === text(right.value)

// ----- writing -----
// One book as a person says it, a map of field to {value, isOfFile}
function writeBook(item, was, said) {
    const held = heldOf(item)
    for (const [name, {isOfFile}] of Object.entries(said)) {
        if (isOfFile) held.delete(MARKS[name])
        else held.add(MARKS[name])
    }
    const {mediaItemId, mediaLibraryId} = item
    // as one of which nothing is held, for what a person says
    const free = {mediaItemId, mediaLibraryId, heldFields: null}
    const values = {heldFields: Array.from(held).join(",") || null}
    const has = name => Object.hasOwn(said, name)
    if (has("title")) Object.assign(values, {title: said.title.value, sortTitle: names.sortable(said.title.value)})
    for (const name of ["releaseYear", "description"]) if (has(name)) values[name] = said[name].value
    if (has("authorName")) grouping.setCreators(free, "McroAuthor", grouping.listed(said.authorName.value))
    if (has("genre")) grouping.setTags(free, "MttGenre", grouping.listed(said.genre.value))
    if (has("seriesName") || has("seriesText")) {
        const [seriesName, seriesText] = ["seriesName", "seriesText"].map(name => (said[name] || was[name]).value)
        details.setSeries(free, seriesName, seriesText)
    }
    if (has("languageTag"))
        for (const edition of rows(EDITION, {mediaItemId})) write(edition, {languageTag: said.languageTag.value})
    write(item, values)
}
function wordFrom(name, value) {
    const said = name === "description" ? text(value).slice(0, MOST_WORDS) || null : names.clip(value)
    if (name === "title" && !said) denied("TITLE_REQUIRED", L("Give it a title"))
    if (name === "languageTag" && said && !/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(said))
        denied("LANGUAGE_UNKNOWN", L("Give the language as its code, as en or pt-BR"))
    if (name === "description") return said && said.replace(/\r\n?/g, "\n")
    if (name !== "releaseYear" || !said) return said
    const year = Number(said)
    if (!Number.isInteger(year) || year < -3000 || year > 2200) denied("NUMBER_UNKNOWN", L("Give a year, as 1996"))
    return year
}
// Changes books by work(item, was), which answers what to write (writeBook), or null; answers {changedCount, undoList}
function change(ids, work) {
    return asSystem(() => {
        const items = () => Array.from(find(ITEM).condition("mediaItemId", "in", ids).orderByKey().forUpdate(true).list())
        for (const mediaLibraryId of unique(readIn(ITEM, "mediaItemId", ids).map(item => item.mediaLibraryId)).sort())
            find(LIBRARY, {mediaLibraryId}).forNoKeyUpdate(true).one()
        const all = items()
        const was = statesOf(all)
        const again = []
        const changed = []
        for (const item of all) {
            const said = work(item, was.get(item.mediaItemId))
            if (!said || !Object.keys(said).length) continue
            writeBook(item, was.get(item.mediaItemId), said)
            changed.push(item.mediaItemId)
            if (Object.values(said).some(state => state.isOfFile)) again.push(item)
        }
        const now = changed.length ? statesOf(readIn(ITEM, "mediaItemId", changed)) : new Map()
        readAgain(again)
        const undoList = changed.flatMap(mediaItemId => {
            const [before, after] = [was, now].map(states => states.get(mediaItemId))
            const others = FIELDS.filter(name => !isSameState(before[name], after[name]))
            const partOf = states => Object.fromEntries(others.map(name => [name, states[name]]))
            return others.length ? [{mediaItemId, was: partOf(before), now: partOf(after)}] : []
        })
        return {changedCount: changed.length, undoList}
    })
}
// The files of books say what they are again: a few before the answer, and the rest when the next minute begins
function readAgain(items) {
    const files = filesOf(items)
        .map(({file}) => file)
        .filter(file => file.statusId === "MfilPresent" && file.fileRoleEnumId === "MfrContent")
    for (const file of files) file.setAll(catalog.withWork("MwsDetails")).update()
    const mediaFileIdList = files.map(file => file.mediaFileId).sort()
    if (mediaFileIdList.length && mediaFileIdList.length <= 20)
        ec.service.special().name("mantle.media.MediaWorkServices.read#MediaDetails").parameters({mediaFileIdList}).runOnCommit()
}

// ----- update#BookItems -----
function update(parameters) {
    const back = Array.from(parameters.backList || [])
    if (back.length) return takeBack(back)
    const items = itemsFor(parameters.mediaItemIdList, {withTracks: false})
    if (items.some(item => item.itemTypeEnumId !== BOOK)) denied("KIND_DIFFERS", L("Choose books alone"))
    const ofFile = unique(Array.from(parameters.fileFieldList || [], text))
    if (ofFile.some(name => !FIELDS.includes(name))) denied("FIELD_UNKNOWN", L("That is not available"))
    if (items.length > 1 && ["title", "seriesText", "description"].some(name => given(parameters, name)))
        denied("ONE_TITLE", L("Give one book a title, a number or words at a time"))
    const said = Object.fromEntries(
        FIELDS.filter(name => given(parameters, name) && !ofFile.includes(name)).map(name => [
            name,
            {value: wordFrom(name, parameters[name]), isOfFile: false}
        ])
    )
    // one mark holds the series and the number in it
    const fileFields = ofFile.some(name => MARKS[name] === "series") ? unique([...ofFile, "seriesName", "seriesText"]) : ofFile
    const out = change(
        items.map(item => item.mediaItemId),
        (item, was) => ({...said, ...Object.fromEntries(fileFields.map(name => [name, {...was[name], isOfFile: true}]))})
    )
    return {...out, leftCount: 0}
}
// An undoList: each field as it was, where it is still as that change left it. What somebody corrected since stays, as does a book that is not there any more or not the
// user's to change, and is counted (leftCount)
function takeBack(backList) {
    const isMap = value => !!value && typeof value === "object"
    if (backList.length > 1000 || !backList.every(row => isMap(row) && isMap(row.was) && isMap(row.now)))
        denied("LIST_UNKNOWN", L("That is no list of what was changed"))
    const rowOf = new Map(backList.map(row => [text(row.mediaItemId), row]))
    const ids = itemsFor(Array.from(rowOf.keys()), {withTracks: false, isPart: true})
        .filter(item => item.itemTypeEnumId === BOOK)
        .map(item => item.mediaItemId)
    let wholeCount = 0
    const {changedCount} = ids.length
        ? change(ids, (item, states) => {
              const {was, now} = rowOf.get(item.mediaItemId)
              const asked = FIELDS.filter(name => isMap(was[name]) && isMap(now[name]))
              const due = asked.filter(name => isSameState(states[name], now[name]))
              if (due.length === asked.length) wholeCount++
              return Object.fromEntries(
                  due.map(name => [name, {value: wordFrom(name, was[name].value), isOfFile: yes(was[name].isOfFile)}])
              )
          })
        : {changedCount: 0}
    return {changedCount, leftCount: rowOf.size - wholeCount, undoList: []}
}

;({update})
