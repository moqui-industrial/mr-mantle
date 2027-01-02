// What a search finds in a request of HOME (mr-home plan/design-core-apps.md §13.2, §13.3; UniversalSearchServices.xml search#Universal asks here
// in place of the organizations' scopes of SearchScope.js). For a member or child of the household in use: its people, by their names alone,
// the contacts it shares and the person's own; its tasks, but no time of a chore (a chore is found by ChoreServices.xml search#Chores, and a place, a thing or a box by
// BelongingServices.xml search#Belongings, and a repair by work/HouseholdRepairs.js search, by the rules of their pages), and events, the events of its calendar whoever is on them, and the person's
// own; its pages and the person's notes. A guest, and who is in no household, finds what is their own or names them. Nothing of a business, of
// another household or of somebody else is a hit, a part of a count or a reason to find one of these.
//
// clauses(type) is the trusted filter of the index, so that totals and pages hold: what a document does not say of itself, as one made before
// it had the field, is left to kept(hits), which asks the record's own rule for each hit and decides.
//
// In a business's request it says what a household keeps apart there: its pages, and the events of its calendar for who is on them too. With no household on
// the server nothing is left out.
//
// Not inert: whose request it is counts at each call. CC0 plus patent grant.
const {find, one, unique} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const script = name => ec.resource.script("component://mr-mantle/service/mantle/" + name)
const households = script("party/Households.js")
const [PARTY, TASK, EVENT, PAGE] = ["MantleParty", "MantleTask", "MantleEvent", "MantleWikiPage"]
// The kinds of records that HOME's apps have; an app that brings another adds it here with its clauses
const TYPES = [PARTY, TASK, EVENT, PAGE]
// What a person of the household is found by, and all that is answered of them: their name. Everything else of their document they may not
// have told anybody at home, such as an address, or it is of their work
const NAMES = ["firstName", "middleName", "lastName", "organizationName", "combinedName"]

const isHome = () => !!households.mode()
const me = () => ec.user.userAccount?.partyId || null
const field = (name, op, value) => ({field: {name, op, [Array.isArray(value) ? "values" : "value"]: value}})
const without = name => ({field: {name, op: "exists", negate: true}})
const any = list => ({bool: {any: list}})
// The household whose records the person finds; null for a guest and with none
function household() {
    const now = households.mode()
    return now && households.inside(now) ? now.householdPartyId : null
}
// The people whom the person finds, themself with them, as the filter of parties has them (Households.js limitParty)
const people = () => unique([].concat(ec.user.context.filterOwnPartyId || [], me() || []))

function partyClauses() {
    const home = household()
    return [
        field("partyId", "in", people()),
        field("privateOwnerUserId", "eq", ec.user.userId),
        ...(home ? [field("ownerPartyId", "eq", home)] : [])
    ]
}
// Of the person's own work that of no organization or of the household in use, and no event that is in a calendar of a business or of another household
// alone (WorkScope.js eventsElsewhere)
function ownWork(type, currentRow) {
    if (!me()) return []
    const used = households.mode().householdPartyId
    const own = [field("ownerPartyId", "eq", me()), currentRow("parties.partyId", field("parties.partyId", "eq", me()))]
    const here = [any([without("organizationPartyId"), ...(used ? [field("organizationPartyId", "eq", used)] : [])])]
    if (type === EVENT) {
        const others = households.businessIds().concat(households.ids()).filter(households.elsewhere)
        const owner = "calendars.calendarOwnerPartyId"
        if (others.length)
            here.push(any([{bool: {none: [field(owner, "in", others)]}}, field(owner, "in", [me(), used].filter(Boolean))]))
    }
    return [{bool: {all: [any(own), ...here]}}]
}
// The calendar of the household whose records the person finds
const calendarId = () =>
    (household() && one("mantle.party.HouseholdProfile", {organizationPartyId: household()})?.calendarId) || null
function workClauses(type, currentRow) {
    const home = household()
    const list = ownWork(type, currentRow)
    if (!home) return list
    list.push(field("ownerPartyId", "eq", home), field("organizationPartyId", "eq", home))
    if (type === EVENT && calendarId()) list.push(field("calendars.calendarId", "eq", calendarId()))
    return list
}
// A task that an app works by a service of its own, as one time of a chore or a repair of the household, is no task to find (WorkScope.js)
function taskClauses(currentRow) {
    const none = [field("purposeEnumId", "in", script("work/WorkScope.js").ownServicePurposes())]
    const homes = households.ids()
    if (homes.length)
        none.push({bool: {all: [field("purposeEnumId", "eq", "WepMaintenance"), field("organizationPartyId", "in", homes)]}})
    return workClauses(TASK, currentRow).map(clause => ({bool: {all: [clause], none}}))
}
// The clauses that show a type's records, any one of them; none leaves the type out, and null is for the pages, which go by their spaces.
// currentRow(name, clause) holds a clause to the rows of a list that have not ended (SearchScope.js)
function clauses(type, currentRow) {
    if (type === PAGE) return null
    if (type === PARTY) return partyClauses()
    if (type === TASK) return taskClauses(currentRow)
    return type === EVENT ? workClauses(type, currentRow) : []
}
// Of the spaces that a person may view, those whose pages a search finds: in a home its own and the person's notes, not the pages of a room;
// at work every one but a household's
function spaces(wikiSpaceIds) {
    const ids = Array.from(wikiSpaceIds || [])
    if (isHome()) return ids.filter(script("party/HouseholdPages.js").knows)
    if (!households.ids().length || !ids.length) return ids
    const homes = new Set(
        Array.from(find("mantle.party.HouseholdProfile").selectField("wikiSpaceId").disableAuthz().list(), row => row.wikiSpaceId)
    )
    return ids.filter(id => !homes.has(id))
}
// The same of all that the user may view, for WikiServices.search#WikiPages to count these alone; null, which is all, with no household on the server
function pageSpaces() {
    if (!isHome() && !households.ids().length) return null
    return spaces(ec.service.sync().name("org.moqui.resource.WikiServices.get#WikiViewScope").call()?.viewSpaceIdList)
}

// ----- a person of the household by name alone -----
// The fields of a party's document that are no name
function untold() {
    const fields = find("moqui.entity.document.DataDocumentField", {dataDocumentId: PARTY}).useCache(true).disableAuthz().list()
    const names = Array.from(fields).flatMap(({fieldPath, fieldNameAlias}) => {
        const parts = String(fieldPath).split(":")
        return [fieldNameAlias, parts[0], parts[parts.length - 1]]
    })
    return unique(names.filter(name => name && /^\w+$/.test(name) && !NAMES.includes(name)))
}
// Everybody who is or was in the household in use, whoever owns their party, and the person
function persons() {
    const organizationPartyId = households.mode().householdPartyId
    if (!organizationPartyId) return people()
    const places = find("mantle.party.HouseholdMember", {organizationPartyId})
        .selectField("partyId")
        .useCache(false)
        .disableAuthz()
        .list()
    return unique([...people(), ...Array.from(places, row => row.partyId)])
}
// A query of the caller's, whose words and fields find a person of the household by their name alone. withhold is SearchScope.js'
function byName(query, withhold) {
    if (query == null || query === "match_all") return query
    const isPerson = field("partyId", "in", persons())
    const named = withhold(query, Object.fromEntries(untold().map(name => [name, null])))
    return any([{bool: {all: [query], none: [isPerson]}}, {bool: {all: [isPerson, named]}}])
}
// The clause of a search by meaning, which knows a document by all of its text: a person of the household only where lexical, a query that byName
// has made, finds them too
const personsBy = lexical => any([{bool: {none: [field("partyId", "in", persons())]}}, lexical])
// A document as it is answered: of a person of the household the name
function shown(type, body) {
    if (type !== PARTY || !persons().includes(body.partyId)) return body
    const kept = ["partyId", "partyTypeEnumId", "type", ...NAMES]
    return Object.fromEntries(Object.entries(body).filter(([name]) => kept.includes(name)))
}

// ----- by the record's own rule -----
// The events of a page of hits that are not of the request, by the calendar they are in
const eventsApart = events => new Set(events.length ? script("work/WorkScope.js").eventsElsewhere(events, me()) : [])
// Of hits ({documentId, id, current}, current the record as read under the caller's filters) those that stay
function kept(hits) {
    if (!isHome()) {
        const left = eventsApart(hits.filter(hit => hit.current && hit.documentId === EVENT).map(hit => hit.current))
        return left.size ? hits.filter(hit => hit.documentId !== EVENT || !left.has(hit.current?.workEffortId)) : hits
    }
    const list = hits.filter(hit => hit.current && TYPES.includes(hit.documentId))
    const work = list.filter(hit => [TASK, EVENT].includes(hit.documentId))
    const isOpen = work.length ? script("work/WorkItems.js").openable(work.map(hit => hit.current.workEffortId)) : new Set()
    const apart = eventsApart(work.filter(hit => hit.documentId === EVENT).map(hit => hit.current))
    const kinds = script("party/HouseholdContacts.js").kindsOf(
        list.filter(hit => hit.documentId === PARTY).map(hit => hit.current)
    )
    const hasOwnService = script("work/WorkScope.js").isOwnService()
    const isKept = {
        // a deleted contact has its row for as long as something names it. The household itself is a party of its own
        [PARTY]: ({partyId, disabled}) => disabled !== "Y" && (kinds.has(partyId) || partyId === household()),
        [TASK]: task => isOpen.has(task.workEffortId) && !hasOwnService(task),
        [EVENT]: ({workEffortId, statusId}) => isOpen.has(workEffortId) && !apart.has(workEffortId) && statusId !== "WeCancelled",
        [PAGE]: ({wikiSpaceId}) => script("party/HouseholdPages.js").knows(wikiSpaceId)
    }
    return list.filter(hit => isKept[hit.documentId](hit.current))
}

;({TYPES, isHome, clauses, calendarId, spaces, pageSpaces, byName, personsBy, shown, kept})
