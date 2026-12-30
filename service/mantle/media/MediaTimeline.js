// The photos and videos that a person sees, by the day they were taken (mr-home plan/design-media.md §6, Photos): months with their counts, the items of a
// month from a place in it, where one item is, and what there is to see first. Whose they are is one condition of the find (MediaScope.js), for any number of
// them; no item is asked for by itself. A film of a library of films is not among them, nor what was removed or is of a library that was closed.
//
// The order is one for every find: the newest day first, in a day the latest time, those with no time last, and then by id. A month's version is another as
// soon as one of its items, or their order, is another; of a list of favorites also with every change of a mark. CC0 plus patent grant.
const {find, text, toMillis, yes} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {calendarDateText, denied, partyName} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {conditionOf} = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const media = ec.resource.script("component://mr-mantle/service/mantle/media/MediaAccess.js")
const scope = ec.resource.script("component://mr-mantle/service/mantle/media/MediaScope.js")
const catalog = ec.resource.script("component://mr-mantle/service/mantle/media/MediaCatalog.js")
const bytes = ec.resource.script("component://mr-mantle/service/mantle/media/MediaBytes.js")
const names = ec.resource.script("component://mr-mantle/service/mantle/media/MediaNames.js")
const progress = ec.resource.script("component://mr-mantle/service/mantle/media/MediaProgress.js")
const {mayTakeOf} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaItems.js")
const {M, LIBRARY, ITEM, EDITION, FILE, SOURCE, readIn} = catalog
const DAYS = M + "MediaItemDay"
const MARK = M + "MediaItemUser"
const MOST_ITEMS = 500
const NO_DATE = "none"
const ORDER = "-takenDay,-takenLocal,mediaItemId"
const FIELDS =
    "mediaItemId,mediaLibraryId,mediaSourceId,itemTypeEnumId,parentItemId,title,description,takenDay,takenLocal,takenSourceEnumId,durationMs,width,height,coverFileId," +
    "placeholder,addedByUserId,addedDate,removedDate,missingDate"
const factory = () => ec.entity.conditionFactory
const either = (...conditions) => factory().makeCondition(conditions, "or")
const where = (field, operator, value) => factory().makeCondition(field, operator, value)
const L = words => ec.l10n.localize(words)

// ----- which -----
// What a list is asked for, as a find's conditions: {ask, narrow(query)}, or null for nobody
function listOf({mediaLibraryId, mediaCollectionId, isFavorite, kind, year, addedByUserId}, ask = media.reader()) {
    if (!ask) return null
    const closed = Array.from(ask.libraries().values())
        .filter(({row}) => row.closedDate)
        .map(({row}) => row.mediaLibraryId)
    const ofFilms = Array.from(
        find(LIBRARY, {mediaKindEnumId: "MlkVideos"}).selectField("mediaLibraryId").list(),
        row => row.mediaLibraryId
    )
    const conditions = [scope.condition("MediaItem", ask), where("removedDate", "is-null", null)]
    if (closed.length) conditions.push(where("mediaLibraryId", "not-in", closed))
    if (ofFilms.length) conditions.push(where("mediaLibraryId", "not-in", ofFilms))
    const types = {photo: ["MitPhoto"], video: ["MitVideo"]}[text(kind)] || ["MitPhoto", "MitVideo"]
    conditions.push(where("itemTypeEnumId", "in", types))
    // of a library or an album that the user has; any other holds nothing for them, not even what they see of it by another way
    if (text(mediaLibraryId)) {
        const id = text(mediaLibraryId)
        conditions.push(conditionOf({mediaLibraryId: ask.libraries().has(id) ? id : []}))
    }
    if (text(mediaCollectionId)) {
        const its = {mediaCollectionId: ask.collections().has(text(mediaCollectionId)) ? text(mediaCollectionId) : []}
        conditions.push(inCollections(its))
    }
    // who added something is told to who has its library
    if (text(addedByUserId)) conditions.push(where("addedByUserId", "equals", text(addedByUserId)), inLibraries(ask))
    const isMarked = yes(isFavorite)
    if (isMarked) conditions.push(marked())
    const its = /^\d{4}$/.test(text(year)) ? text(year) : null
    if (its) conditions.push(where("takenDay", "between", [its + "-01-01", its + "-12-31"]))
    return {ask, isMarked, narrow: query => conditions.reduce((found, condition) => found.condition(condition), query)}
}
const inCollections = where => conditionOf({_exists: M + "MediaCollectionItem", _on: {mediaItemId: "mediaItemId"}, _where: where})
const inLibraries = ask => where("mediaLibraryId", "in", Array.from(ask.libraries().keys()))
// The person's favorites, of which no agent that works for them is told
const marked = () => (progress.mine() ? withMark() : conditionOf({mediaItemId: []}))
const withMark = () => factory().makeConditionExists(MARK, {mediaItemId: "mediaItemId"}, {userId: ec.user.userId, isFavorite: "Y"})
// The days of a group: a month as 2026-07, or those with none
function inGroup(query, groupId) {
    const id = text(groupId)
    if (id === NO_DATE) return query.condition("takenDay", null)
    const month = /^(\d{4})-(\d\d)$/.exec(id)
    if (!month) denied("GROUP_UNKNOWN", L("That is not available"))
    const last = new Date(Date.UTC(Number(month[1]), Number(month[2]), 0)).getUTCDate()
    return query.condition(where("takenDay", "between", [id + "-01", id + "-" + String(last).padStart(2, "0")]))
}

// ----- get#MediaTimeline -----
function timeline(parameters) {
    const list = listOf(parameters)
    if (!list) return {groupList: [], itemCount: 0}
    const days = list.narrow(find(DAYS)).selectField("takenDay,itemCount,lastStamp,stampParts").orderBy("-takenDay").list()
    const groups = new Map()
    let itemCount = 0
    for (const {takenDay, itemCount: count, lastStamp, stampParts} of Array.from(days)) {
        const day = takenDay == null ? "" : calendarDateText(takenDay)
        const groupId = day ? day.slice(0, 7) : NO_DATE
        if (!groups.has(groupId)) groups.set(groupId, {groupId, itemCount: 0, parts: []})
        const group = groups.get(groupId)
        group.itemCount += Number(count)
        group.parts.push([day, count, toMillis(lastStamp), stampParts].join(" "))
        itemCount += Number(count)
    }
    // of one item that is shown no more and another that is instead, the days say it; of favorites their marks do
    const besides = list.isMarked ? marksVersion() : ""
    const versionOf = parts => ec.resource.digestText([besides, ...parts].join("\n")).slice(0, 16)
    const ids = idsVersion(list, groups)
    return {
        itemCount,
        groupList: Array.from(groups.values(), ({groupId, itemCount: count, parts}) => ({
            groupId,
            itemCount: count,
            version: versionOf(parts.concat(ids))
        }))
    }
}
// Which shares and libraries the list is by: with others of them other items may be there, as many and as old
function idsVersion({ask}) {
    const {ofLibrary, ofCollection, ofItem} = ask.shares()
    const shares = [ofLibrary, ofCollection, ofItem].flatMap(rows => Array.from(rows.values()).flat())
    return [
        ask.libraryIds().join(),
        shares.map(row => row.mediaShareId).join(),
        Array.from(ask.collections().values(), ({row}) => row.mediaCollectionId + " " + toMillis(row.lastUpdatedStamp)).join()
    ]
}
const marksVersion = () => {
    if (!progress.mine()) return ""
    const query = find(MARK, {userId: ec.user.userId, isFavorite: "Y"})
    const last = query.selectField("lastUpdatedStamp").orderBy("-lastUpdatedStamp").limit(1).list()
    return Array.from(last, row => toMillis(row.lastUpdatedStamp)).join()
}

// ----- get#MediaTimelineItems -----
function items({groupId, from, count, ...parameters}) {
    const list = listOf(parameters)
    if (!list) return {itemList: []}
    const offset = Math.max(0, Math.floor(Number(from) || 0))
    const most = Math.min(MOST_ITEMS, Math.max(1, Math.floor(Number(count) || 100)))
    const found = inGroup(list.narrow(find(ITEM)), groupId)
        .selectField(FIELDS)
        .orderBy(ORDER)
        .offset(offset)
        .limit(most)
        .list()
    return {itemList: shown(Array.from(found), list.ask)}
}

// ----- get#MediaTimelinePlace -----
// Where an item is in the list: its group and the number of items before it there, or nothing where it is in no such list
function place({mediaItemId, ...parameters}) {
    const list = text(mediaItemId) ? listOf(parameters) : null
    const item = list && list.narrow(find(ITEM, {mediaItemId: text(mediaItemId)})).one()
    if (!item) return {}
    const day = item.takenDay == null ? null : calendarDateText(item.takenDay)
    const groupId = day ? day.slice(0, 7) : NO_DATE
    const isBefore = where("mediaItemId", "less", item.mediaItemId)
    const sameTime = item.takenLocal
        ? either(
              where("takenLocal", "greater", item.takenLocal),
              factory().makeCondition([where("takenLocal", "equals", item.takenLocal), isBefore])
          )
        : either(
              where("takenLocal", "is-not-null", null),
              factory().makeCondition([where("takenLocal", "is-null", null), isBefore])
          )
    const before = day
        ? either(where("takenDay", "greater", day), factory().makeCondition([where("takenDay", "equals", day), sameTime]))
        : sameTime
    return {
        groupId,
        itemIndex: Number(
            inGroup(list.narrow(find(ITEM)), groupId)
                .condition(before)
                .count()
        )
    }
}

// ----- get#MediaHighlights -----
// What a page shows first: the photos that were added last, those of this day in other years, and the favorites that were marked last
function highlights({limit}) {
    const list = listOf({})
    if (!list) return {recentList: [], onThisDayList: [], favoriteList: []}
    const most = Math.min(100, Math.max(1, Math.floor(Number(limit) || 12)))
    const query = () => list.narrow(find(ITEM)).selectField(FIELDS)
    const recent = Array.from(query().orderBy("-addedDate,mediaItemId").limit(most).list())
    const favorites = Array.from(query().condition(marked()).orderBy(ORDER).limit(most).list())
    const today = ec.l10n.format(ec.user.nowTimestamp, "yyyy-MM-dd")
    const days = Array.from({length: 150}, (_, index) => String(Number(today.slice(0, 4)) - 1 - index) + today.slice(4)).filter(
        day => !day.endsWith("-02-29") || isLeap(Number(day.slice(0, 4)))
    )
    const onThisDay = Array.from(
        query()
            .condition(where("takenDay", "in", days))
            .orderBy(ORDER)
            .limit(most)
            .list()
    )
    const all = new Map(shown(uniqueRows([recent, favorites, onThisDay].flat()), list.ask).map(row => [row.mediaItemId, row]))
    const listed = rows => rows.map(row => all.get(row.mediaItemId))
    return {recentList: listed(recent), onThisDayList: listed(onThisDay), favoriteList: listed(favorites)}
}
const isLeap = year => (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
const uniqueRows = rows => Array.from(new Map(rows.map(row => [row.mediaItemId, row])).values())

// ----- get#MediaTimelineChoices -----
// By what a list may be narrowed: the libraries, the years that have something, and who added something to a library that the person has
function choices(parameters) {
    const list = listOf({mediaLibraryId: parameters.mediaLibraryId})
    if (!list) return {libraryList: [], yearList: [], addedByList: []}
    const libraryIds = grouped(list, "mediaLibraryId")
    const seen = new Set(libraryIds)
    if (parameters.mediaLibraryId) for (const id of grouped(listOf({}), "mediaLibraryId")) seen.add(id)
    const libraryList = readIn(LIBRARY, "mediaLibraryId", Array.from(seen)).map(({mediaLibraryId, libraryName}) => ({
        mediaLibraryId,
        // one of which the person sees some items alone is not named to them
        libraryName: list.ask.libraries().has(mediaLibraryId) ? libraryName : null
    }))
    const days = grouped(list, "takenDay").filter(day => day != null)
    const yearList = Array.from(new Set(days.map(day => calendarDateText(day).slice(0, 4))))
        .sort()
        .reverse()
    const adderIds = grouped(list, "addedByUserId", inLibraries(list.ask)).filter(Boolean)
    const accounts = readIn("moqui.security.UserAccount", "userId", adderIds)
    const addedByList = accounts.map(({userId, partyId, userFullName, username}) => ({
        userId,
        name: (partyId && partyName(partyId, {stored: true})) || userFullName || username || userId
    }))
    const byName = field => (left, right) => String(left[field]).localeCompare(String(right[field]))
    return {
        libraryList: libraryList.filter(row => row.libraryName).sort(byName("libraryName")),
        yearList,
        addedByList: addedByList.sort(byName("name"))
    }
}
function grouped(list, field, condition) {
    const query = list.narrow(find(ITEM)).selectField(field).distinct(true)
    return Array.from((condition ? query.condition(condition) : query).list(), row => row[field])
}

// ----- items as a page shows them -----
// Of rows of items that the person sees: what each is, and the files that a page has an address for, {mediaFileId, revision}: pictureFile, videoFile, motionFile, and
// originalFile where the person may download it. For who may take it away shownList says what was shown (MediaItems.js asShown)
function shown(rows, ask) {
    const ids = rows.map(row => row.mediaItemId)
    const editions = groupedBy(readIn(EDITION, "mediaItemId", ids), "mediaItemId")
    const files = readIn(
        FILE,
        "mediaEditionId",
        Array.from(editions.values()).flatMap(some => some.map(row => row.mediaEditionId)),
        {fileRoleEnumId: "MfrContent"}
    )
    const ofEdition = groupedBy(files, "mediaEditionId")
    const grants = ask.files(files)
    const sources = new Map(
        readIn(
            SOURCE,
            "mediaSourceId",
            files.map(file => file.mediaSourceId)
        ).map(source => [source.mediaSourceId, source])
    )
    const levels = ask.libraries()
    const ofVideos = rows.filter(row => row.itemTypeEnumId === "MitVideo").map(row => row.mediaLibraryId)
    const filmLibraries = new Set(
        readIn(LIBRARY, "mediaLibraryId", Array.from(new Set(ofVideos)), {mediaKindEnumId: "MlkVideos"}).map(
            row => row.mediaLibraryId
        )
    )
    const marks = new Map(
        rows.length && progress.mine()
            ? readIn(MARK, "mediaItemId", ids, {userId: ec.user.userId}).map(row => [row.mediaItemId, row.isFavorite === "Y"])
            : []
    )
    return rows.map(row => {
        const its = (editions.get(row.mediaItemId) || []).sort(
            (a, b) => (Number(a.sequenceNum) || 0) - (Number(b.sequenceNum) || 0)
        )
        const filesOf = type =>
            its
                .filter(edition => edition.editionTypeEnumId === type)
                .flatMap(edition => ofEdition.get(edition.mediaEditionId) || [])
        const isOpen = file => (grants.get(file.mediaFileId) || media.NOTHING).level > 0
        const originals = filesOf("MetOriginal").filter(isOpen)
        const kindOf = file => names.typeOf(file.path)?.kind
        const main = originals.find(file => kindOf(file) !== "raw") || originals[0]
        const motion = filesOf("MetMotion").find(isOpen)
        const grant = main ? grants.get(main.mediaFileId) : media.NOTHING
        const isVideo = row.itemTypeEnumId === "MitVideo"
        const library = levels.get(row.mediaLibraryId)
        const level = library ? library.grant.level : 0
        const mayChange = mayTakeOf(row, level)
        const isRaw = !!main && kindOf(main) === "raw"
        return {
            mediaItemId: row.mediaItemId,
            mediaLibraryId: library ? row.mediaLibraryId : null,
            isVideo,
            isFilm: isVideo && filmLibraries.has(row.mediaLibraryId),
            title: row.title,
            description: row.description ?? null,
            takenDay: row.takenDay == null ? null : calendarDateText(row.takenDay),
            takenLocal: row.takenLocal ?? null,
            takenSourceEnumId: row.takenSourceEnumId ?? null,
            width: row.width == null ? null : Number(row.width),
            height: row.height == null ? null : Number(row.height),
            durationMs: row.durationMs == null ? null : Number(row.durationMs),
            placeholder: row.placeholder ?? null,
            isFavorite: marks.get(row.mediaItemId) === true,
            // what a video or a photo that cannot be read has is its name alone
            pictureFile: main && !isRaw && main.workStepEnumId !== "MwsUnreadable" ? addressed(main) : null,
            videoFile: main && isVideo ? addressed(main) : null,
            motionFile: motion && !isVideo ? addressed(motion) : null,
            originalFile: main && grant.mayDownload ? addressed(main) : null,
            isRaw,
            isUnreadable: !!main && main.workStepEnumId === "MwsUnreadable",
            missingDate: main ? null : (row.missingDate ?? null),
            mayChange,
            shownList: mayChange
                ? its
                      .flatMap(edition => ofEdition.get(edition.mediaEditionId) || [])
                      .filter(file => ["MfilPresent", "MfilMissing"].includes(file.statusId))
                      .map(file => ({...addressed(file), statusId: file.statusId}))
                : [],
            mayTrash: mayChange && !!main && sources.get(main.mediaSourceId)?.canWrite === "Y"
        }
    })
}
const addressed = file => ({mediaFileId: file.mediaFileId, revision: bytes.revisionOf(file)})
function groupedBy(rows, field) {
    const groups = new Map()
    for (const row of rows) {
        if (!groups.has(row[field])) groups.set(row[field], [])
        groups.get(row[field]).push(row)
    }
    return groups
}

;({timeline, items, place, highlights, choices, shown, listOf, inLibraries, inCollections, FIELDS, ORDER, MOST_ITEMS})
