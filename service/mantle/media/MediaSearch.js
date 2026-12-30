// Media in a search (mr-home plan/design-media.md §12, HM-SEARCH; MediaSearchServices.xml): photos and videos by their words, tags, albums and days, albums and libraries by
// their names. It asks the catalog itself and not the index of the search: whose an item is changes with every share, album and library, and is said by the one
// condition of MediaScope.js, as in the timeline, so nothing is left out after a find, and a page and its "more" tell of nothing else.
//
// Who added something, and the name of a library, find items in the libraries of the user alone, as nobody else is told of them (MediaTimeline.js). CC0 plus patent grant.
const {find, text, unique} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {partyName} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const media = ec.resource.script("component://mr-mantle/service/mantle/media/MediaAccess.js")
const {listOf, shown, inLibraries, inCollections, FIELDS, ORDER} = ec.resource.script(
    "component://mr-mantle/service/mantle/media/MediaTimeline.js"
)
const {M, ITEM, readIn} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaCatalog.js")
const MOST_WORDS = 8
const factory = () => ec.entity.conditionFactory
const where = (field, operator, value) => factory().makeCondition(field, operator, value)
const either = conditions => factory().makeCondition(conditions, "or")
const all = conditions => factory().makeCondition(conditions, "and")
const holds = (field, word) => where(field, "contains", word).ignoreCase()
const exists = (name, id, condition) => factory().makeConditionExists(M + name, {[id]: id}, condition)
const plain = value => String(value ?? "").toLowerCase()

// ----- days -----
const twoDigits = value => String(value).padStart(2, "0")
// The number of a month whose name a word is, or begins with three letters or more; in the language of the user
function monthOf(word) {
    const asked = plain(word).replace(/\.$/, "")
    if (asked.length < 3 || /\d/.test(asked)) return null
    const isNamed = month => plain(ec.l10n.format(new Date(Date.UTC(2001, month - 1, 15)), "MMMM", null, "UTC")).startsWith(asked)
    return Array.from({length: 12}, (_, index) => index + 1).find(isNamed) || null
}
const lastDay = (year, month) => new Date(Date.UTC(year, month, 0)).getUTCDate()
const isYear = word => /^(1[89]|20)\d\d$/.test(word)
// What the words that say a day, a month or a year say: {words, condition}, or null where there are none
function daysOf(words) {
    const exact = words.find(word => /^\d{4}-\d\d(-\d\d)?$/.test(word))
    if (exact) {
        const [year, month, day] = exact.split("-").map(Number)
        if (month < 1 || month > 12 || (day !== undefined && (day < 1 || day > lastDay(year, month)))) return null
        const days = day ? [exact, exact] : [exact + "-01", exact + "-" + twoDigits(lastDay(year, month))]
        return {words: [exact], condition: where("takenDay", "between", days)}
    }
    const yearWord = words.find(isYear)
    const monthWord = words.find(word => monthOf(word))
    if (!monthWord)
        return yearWord
            ? {words: [yearWord], condition: where("takenDay", "between", [yearWord + "-01-01", yearWord + "-12-31"])}
            : null
    const month = monthOf(monthWord)
    const at = words.indexOf(monthWord)
    const dayWord = [words[at + 1], words[at - 1]].find(word => /^\d{1,2}(st|nd|rd|th|\.)?$/i.test(word || ""))
    const day = dayWord ? parseInt(dayWord, 10) : null
    const thisYear = Number(ec.l10n.format(ec.user.nowTimestamp, "yyyy"))
    const years = yearWord ? [Number(yearWord)] : Array.from({length: 100}, (_, index) => thisYear - index)
    const rangeOf = year => {
        const [first, last] = day ? [day, day] : [1, lastDay(year, month)]
        if (first < 1 || last > lastDay(year, month)) return []
        return [
            where(
                "takenDay",
                "between",
                [first, last].map(each => [year, twoDigits(month), twoDigits(each)].join("-"))
            )
        ]
    }
    const ranges = years.flatMap(rangeOf)
    return ranges.length ? {words: [monthWord, yearWord, dayWord].filter(Boolean), condition: either(ranges)} : null
}

// ----- words -----
function addersOf(list) {
    const query = list.narrow(find(ITEM)).condition(inLibraries(list.ask)).selectField("addedByUserId").distinct(true)
    const ids = Array.from(query.list(), row => row.addedByUserId).filter(Boolean)
    return readIn("moqui.security.UserAccount", "userId", ids).map(({userId, partyId, userFullName, username}) => ({
        userId,
        name: (partyId && partyName(partyId, {stored: true})) || userFullName || username || ""
    }))
}
// An item with a word somewhere: known holds the names that the user knows
function having(word, {collections, libraries, adders}) {
    const named = (rows, field, id) => rows.filter(row => plain(row[field]).includes(plain(word))).map(row => row[id])
    const tagged = holds("tagName", word)
    const [tag] = Array.from(find(M + "MediaTag").condition(tagged).selectField("mediaTagId").limit(1).list())
    // The tags of each item are looked at, and not each tag with the word at every item, which took 25 seconds with a thousand such tags while the
    // database had no statistics yet, as after a first scan. One tag that is known to have the word stands beside the condition on the tag,
    // as the database turns that around only where it stands alone
    const hasIt = () => either([where("mediaTagId", "equals", tag.mediaTagId), exists("MediaTag", "mediaTagId", tagged)])
    const mediaCollectionId = named(collections, "collectionName", "mediaCollectionId")
    const mediaLibraryId = named(libraries, "libraryName", "mediaLibraryId")
    const userIds = named(adders, "name", "userId")
    const mine = libraries.map(row => row.mediaLibraryId)
    return either([
        holds("title", word),
        holds("description", word),
        ...(tag ? [exists("MediaItemTag", "mediaItemId", hasIt())] : []),
        ...(mediaCollectionId.length ? [inCollections({mediaCollectionId})] : []),
        ...(mediaLibraryId.length ? [where("mediaLibraryId", "in", mediaLibraryId)] : []),
        ...(userIds.length ? [all([where("addedByUserId", "in", userIds), where("mediaLibraryId", "in", mine)])] : [])
    ])
}

// search#Media
function search({text: asked, limit, from}) {
    const none = {itemList: [], hasMore: false, collectionList: [], libraryList: []}
    const words = unique(
        text(asked)
            .replace(/["“”(),;:*]+/g, " ")
            .split(/\s+/)
            .filter(Boolean)
    ).slice(0, MOST_WORDS)
    const list = words.length ? listOf({}) : null
    if (!list) return none
    const most = Math.min(100, Math.max(1, Math.floor(Number(limit) || 10)))
    const offset = Math.max(0, Math.floor(Number(from) || 0))
    const known = {
        collections: Array.from(list.ask.collections().values(), ({row}) => row),
        libraries: Array.from(list.ask.libraries().values(), ({row}) => row).filter(row => !row.closedDate),
        adders: addersOf(list)
    }
    const says = given => all(given.map(word => having(word, known)))
    const days = daysOf(words)
    const others = days ? words.filter(word => !days.words.includes(word)) : words
    // a word that says a day may be one of a title as well
    const matches = days ? [either([days.condition, says(days.words)]), ...(others.length ? [says(others)] : [])] : [says(words)]
    const query = matches.reduce((found, condition) => found.condition(condition), list.narrow(find(ITEM)).selectField(FIELDS))
    const found = Array.from(
        query
            .orderBy(ORDER)
            .offset(offset)
            .limit(most + 1)
            .list()
    )
    const isNamed = name => words.every(word => plain(name).includes(plain(word)))
    const firstOf = (rows, field) =>
        offset
            ? []
            : rows
                  .filter(row => isNamed(row[field]))
                  .sort((a, b) => String(a[field]).localeCompare(String(b[field])))
                  .slice(0, most)
    const collections = firstOf(known.collections, "collectionName")
    const owners = new Map(
        readIn(
            "moqui.security.UserAccount",
            "userId",
            collections.map(row => row.ownerUserId)
        ).map(({userId, partyId, userFullName}) => [
            userId,
            (partyId && partyName(partyId, {stored: true})) || userFullName || null
        ])
    )
    return {
        itemList: shown(found.slice(0, most), list.ask),
        hasMore: found.length > most,
        collectionList: collections.map(({mediaCollectionId, collectionTypeEnumId, collectionName, ownerUserId}) => ({
            mediaCollectionId,
            collectionTypeEnumId,
            collectionName,
            isMine: ownerUserId === ec.user.userId,
            ownerName: ownerUserId === ec.user.userId ? null : (owners.get(ownerUserId) ?? null)
        })),
        libraryList: firstOf(known.libraries, "libraryName").map(({mediaLibraryId, libraryName, mediaKindEnumId}) => ({
            mediaLibraryId,
            libraryName,
            mediaKindEnumId
        }))
    }
}

;({search})
