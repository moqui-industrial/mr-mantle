// Where a record opens in an application, by what is registered and never by a path written here (mr-home plan/design-core-apps.md §6.1;
// RecordRouteServices.xml). The registry is the framework's moqui.maps.MapRoute: a key, an app (routeApp) and a URL template. The keys
// here are of pages and apart from those of the maps: page.task, page.event and the others of ICONS, page.open for the
// transition that opens a record from a mail or a notice, and any key an app adds for a page of its own.
//
// In a household's request the app is home and every template names {householdPartyId}, the household in use, so a link stays in it. A
// page is a link only where the person may open it: their own grant of the app's root, the app turned on for them in this household,
// and the page itself there (a row may be registered before its screen is built). Otherwise there is no link, and what would have
// been one is plain text.
//
// A route tells nothing of a record. One the person may not see has the same answer as one that is not there. CC0 plus patent grant.
const {find, one, active} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const access = ec.resource.script("component://mr-mantle/service/mantle/Access.js")
const maps = ec.resource.script("component://framework/service/org/moqui/maps/MapRoutes.js")
const chores = ec.resource.script("component://mr-mantle/service/mantle/work/ChoreAccess.js")
const {text} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")

const HOME = "home"
const OPEN = "page.open"
const [WORK, PARTY, PAGE] = ["mantle.work.effort.WorkEffort", "mantle.party.Party", "moqui.resource.wiki.WikiPage"]
const MEMBER = "mantle.party.HouseholdMember"
const {CHORE, OCCURRENCE} = chores
// A household's places, things and boxes, and who sees them (HOME's Home & Auto)
const belongings = ec.resource.script("component://mr-mantle/service/mantle/product/BelongingAccess.js")
const {FACILITY: PLACE, ASSET: THING, BOX} = belongings
const [DRIVE, ROOM] = ["moqui.resource.ResourceDrive", "moqui.chat.ChatRoom"]
const MESSAGE = "mantle.party.communication.CommunicationEvent"
const REQUEST = "mantle.request.Request"
const CARE_PLAN = "mantle.work.maintenance.MaintenanceSchedule"
const ICONS = {
    "page.household": "sym_o_groups",
    "page.member": "sym_o_person",
    "page.contact": "sym_o_person",
    "page.task": "sym_o_task_alt",
    "page.chore": "sym_o_cleaning_services",
    "page.place": "sym_o_door_front",
    "page.belonging": "sym_o_package_2",
    "page.vehicle": "sym_o_directions_car",
    "page.box": "sym_o_inventory_2",
    "page.repair": "sym_o_build",
    "page.event": "sym_o_event",
    "page.note": "sym_o_sticky_note_2",
    "page.wiki": "sym_o_description",
    "page.files": "sym_o_folder_open",
    "page.message": "sym_o_mail",
    "page.chat": "sym_o_forum"
}
const NONE = {url: null, icon: null, title: null}
const me = () => ec.user.userAccount?.partyId || null

// ===== a page by its key =====
// What was asked of a row, by who asked in which household, for a caller that asks for many links. A file with a let at its top is run anew by
// each ec.resource.script, so the answers are kept for that caller alone, and a grant that ends is not found here later.
let asked = null
function once(row, what, answer) {
    const key = [what, row.mapRouteId, ec.user.userId, access.household()].join("|")
    asked ??= new Map()
    if (!asked.has(key)) asked.set(key, answer())
    return asked.get(key)
}
// /qapps and /apps are one place: the page in the shell, and the same page or transition by itself
const pathOf = row =>
    text(row.urlTemplate)
        .split("?")[0]
        .replace(/^\/q?apps\//, "")
const isThere = row => ec.screen.pathTarget("", "apps/" + pathOf(row)) != null
// Whether an app of HOME (its root, as HomeComms) is on for the person in the household in use; with none in use there is nobody to ask
function isAppOn(appKey) {
    const householdPartyId = access.household()
    if (!householdPartyId) return true
    const member = households.membershipOf(householdPartyId, me())
    return (
        !!member &&
        Array.from(
            find("mantle.party.HouseholdMemberApp", {
                householdMemberId: member.householdMemberId,
                appKey
            })
                .useCache(false)
                .list()
        ).some(on => active(on))
    )
}
const appIsOn = row => isAppOn(pathOf(row).split("/")[0])
const mayOpen = row => once(row, "open", () => maps.opens(row) && isThere(row) && appIsOn(row))

// The URL of a row, with the values its template has no place for after it, as a mounted screen reads them
function withRest({row, url}, parameters) {
    const placed = Array.from(text(row.urlTemplate).matchAll(/\{(\w+)\}/g), match => match[1])
    const rest = Object.entries(parameters)
        .filter(([name, value]) => value != null && !placed.includes(name))
        .map(([name, value]) => encodeURIComponent(name) + "=" + encodeURIComponent(value))
    return rest.length ? url + (url.includes("?") ? "&" : "?") + rest.join("&") : url
}
const appOf = routeApp => text(routeApp) || (households.mode() ? HOME : null)
// The first page of the key that the person may open, {url, icon, title}, or null. title is the page's name and never a record's.
function page(routeKey, parameters = {}, routeApp = null) {
    const app = appOf(routeApp)
    if (!app) return null
    const given = {...parameters}
    delete given.householdPartyId
    const found = maps.firstRoute(maps.rowsOf(routeKey, app), {...given, householdPartyId: access.household()}, mayOpen)
    if (!found) return null
    return {
        url: withRest(found, given),
        icon: ICONS[routeKey] || "sym_o_description",
        title: found.row.description ? ec.l10n.localize(found.row.description) : null
    }
}

// ===== a record =====
// Of a person of the household in use their page there, and of anybody else the contact
const personPages = partyId => {
    const member = households.membershipOf(access.household(), partyId)
    return [...(member ? [["page.member", {householdMemberId: member.householdMemberId}]] : []), ["page.contact", {partyId}]]
}
// A household's repair has one page from the report to the end, which takes the report or the work. A repair opens as no task, and a request of another kind nowhere
const {isRepair} = ec.resource.script("component://mr-mantle/service/mantle/work/RepairTasks.js")
const repairs = () => ec.resource.script("component://mr-mantle/service/mantle/work/HouseholdRepairs.js")
const isProblem = row => row?.requestTypeEnumId === "RqtMaintenance" && !!households.isHousehold(row.organizationPartyId)
const repairPages = ({workEffortId}) => [["page.repair", {workEffortId}]]
const problemPages = requestId => (isProblem(one(REQUEST, {requestId})) ? [["page.repair", {requestId}]] : [])
// A vehicle is a thing with a page of its own, and where an application has none that of a thing
const isVehicle = classEnumId =>
    ec.resource.script("component://mr-mantle/service/mantle/product/BelongingMeters.js").isVehicle(classEnumId)
// The pages a record may have, in the order they are tried: [key, parameters]
const PAGES = {
    [PARTY]: id => (id === access.household() ? [["page.household", {}]] : personPages(id)),
    [MEMBER]: householdMemberId => [["page.member", {householdMemberId}]],
    [WORK]: workEffortId => {
        const row = one(WORK, {workEffortId})
        if (isRepair(row)) return repairPages(row)
        const key = {WetTask: "page.task", WetEvent: "page.event"}[row?.workEffortTypeEnumId]
        // one time of a chore opens on the page of its chore, and as a task for who has no Chores
        const chore = chores.isChore(row) ? one(OCCURRENCE, {workEffortId}) : null
        return [
            ...(chore ? [["page.chore", {choreId: chore.choreId, workEffortId}]] : []),
            ...(key ? [[key, {workEffortId}]] : [])
        ]
    },
    [REQUEST]: problemPages,
    [CHORE]: choreId => [["page.chore", {choreId}]],
    [PLACE]: facilityId => [["page.place", {facilityId}]],
    [THING]: assetId => [
        ...(isVehicle(one(THING, {assetId})?.classEnumId) ? [["page.vehicle", {assetId}]] : []),
        ["page.belonging", {assetId}]
    ],
    [BOX]: containerId => [["page.box", {containerId}]],
    [PAGE]: wikiPageId => {
        const own = one(PAGE, {wikiPageId})?.wikiSpaceId === "NOTES_" + ec.user.userId
        return [[own ? "page.note" : "page.wiki", {wikiPageId}]]
    },
    [MESSAGE]: communicationEventId => [["page.message", {communicationEventId}]],
    [DRIVE]: drive => [["page.files", {drive}]],
    [ROOM]: chatRoomId => [["page.chat", {chatRoomId}]]
}
const answer = (name, parameters) => ec.service.sync().name(name).parameters(parameters).call() || {}
const SEEN = {
    // who is in the household in use now, for who may read its people
    [MEMBER]: householdMemberId => {
        const row = one(MEMBER, {householdMemberId})
        if (!row || !active(row) || row.organizationPartyId !== access.household()) return false
        return row.partyId === me() || access.hasIn("HOUSEHOLD_VIEW", row.organizationPartyId)
    },
    // a person of the household in use, whoever owns their party, as MEMBER has it; anybody else by the rule of a party
    [PARTY]: partyId => {
        const member = households.membershipOf(access.household(), partyId)
        return (!!member && SEEN[MEMBER](member.householdMemberId)) || byLinkInfo(PARTY, partyId)
    },
    // the chores of the household in use, and of a guest those that name them
    [CHORE]: choreId => !!chores.seenChore(choreId),
    // by the rule of their pages, which refuses what it does not show: of the household in use, for who holds MAINTENANCE_RESOURCE_VIEW there
    [PLACE]: facilityId => one(PLACE, {facilityId})?.ownerPartyId === belongings.home(),
    [THING]: assetId => !!belongings.thing(assetId, belongings.home()),
    [BOX]: containerId => !!belongings.box(containerId, belongings.home()),
    [WORK]: workEffortId => {
        const row = one(WORK, {workEffortId})
        if (isRepair(row)) return repairs().sees({workEffortId})
        return chores.isChore(row) ? !!chores.seenTask(workEffortId) : byLinkInfo(WORK, workEffortId)
    },
    [REQUEST]: requestId => (isProblem(one(REQUEST, {requestId})) ? repairs().sees({requestId}) : byLinkInfo(REQUEST, requestId)),
    [DRIVE]: (driveId, {file, path}) =>
        Number(answer("org.moqui.resource.FileServices.get#DriveAccess", {driveId, path: file || path || null}).level || 0) > 0,
    [ROOM]: chatRoomId => !!answer("org.moqui.chat.ChatServices.get#RoomAccess", {chatRoomId}).canRead
}
const byLinkInfo = (recordEntityName, recordId) =>
    answer("mantle.party.CommunicationServices.get#RecordLinkInfo", {recordEntityName, recordId, checkOnly: true})
        .recordVisible === true
// Whether the person sees the record, by its own rule and by the grants they came with: also where the caller has turned
// authorization off, which would answer for any record that is there. What fails is not seen.
function sees(entity, id, parameters) {
    if (!ec.user.userId || !PAGES[entity]) return false
    const wasOff = ec.artifactExecution.authzDisabled()
    if (wasOff) ec.artifactExecution.enableAuthz()
    ec.message.pushErrors()
    try {
        const seen = (SEEN[entity] || (recordId => byLinkInfo(entity, recordId)))(id, parameters)
        return seen && !ec.message.hasError()
    } catch (err) {
        ec.logger.info(`Record route of ${entity} ${id}: not seen: ${err?.message ?? err}`)
        return false
    } finally {
        ec.message.clearErrors()
        ec.message.popErrors()
        if (wasOff) ec.artifactExecution.disableAuthz()
    }
}
// What the person has of a record: null when they do not see it; with no page the icon of its kind, for the plain text
function routeOf(entity, id, parameters, routeApp) {
    const further = parameters || {}
    if (!id || !appOf(routeApp) || !sees(entity, id, further)) return null
    const pages = PAGES[entity](id)
    for (const [key, own] of pages) {
        const found = page(key, {...further, ...own}, routeApp)
        if (found) return found
    }
    return {...NONE, icon: ICONS[pages[0]?.[0]] || null}
}
// get#RecordRoute. parameters are the page's further ones
const recordRoute = ({recordEntityName, recordId, parameters, routeApp}) =>
    routeOf(text(recordEntityName), text(recordId), parameters, routeApp) || {...NONE}

// ===== opening a stored link =====
const profileOf = (field, id) => (id ? find("mantle.party.HouseholdProfile", {[field]: id}).list()[0]?.organizationPartyId : null)
function calendarHousehold(workEffortId) {
    const calendars = Array.from(find("mantle.work.calendar.CalendarWorkEffort", {workEffortId}).list(), row => row.calendarId)
    return calendars.length
        ? find("mantle.party.HouseholdProfile").condition("calendarId", "in", calendars).list()[0]?.organizationPartyId
        : null
}
const placeOwner = facilityId => (facilityId ? one(PLACE, {facilityId})?.ownerPartyId : null)
// The household a record is of, or null. It asks nobody's right, so it is for this file and for the link of a notice, which a sender
// writes of a record they have, and never an answer to a request
const OWNERS = {
    [PARTY]: partyId => (households.isHousehold(partyId) ? partyId : one(PARTY, {partyId})?.ownerPartyId),
    [MEMBER]: householdMemberId => one(MEMBER, {householdMemberId})?.organizationPartyId,
    [WORK]: workEffortId => one(WORK, {workEffortId})?.organizationPartyId || calendarHousehold(workEffortId),
    [REQUEST]: requestId => one(REQUEST, {requestId})?.organizationPartyId,
    [CHORE]: choreId => one(CHORE, {choreId})?.organizationPartyId,
    [CARE_PLAN]: maintenanceScheduleId => one(CARE_PLAN, {maintenanceScheduleId})?.organizationPartyId,
    [PLACE]: placeOwner,
    [THING]: assetId => one(THING, {assetId})?.ownerPartyId,
    [BOX]: containerId => placeOwner(one(BOX, {containerId})?.facilityId),
    [PAGE]: wikiPageId => profileOf("wikiSpaceId", one(PAGE, {wikiPageId})?.wikiSpaceId),
    [DRIVE]: driveId => profileOf("driveId", driveId),
    [ROOM]: chatRoomId => profileOf("chatRoomId", chatRoomId)
}
function householdOf(entity, id) {
    if (!OWNERS[entity] || !households.ids().length) return null
    const owner = OWNERS[entity](id)
    return households.isHousehold(owner) ? owner : null
}
// open#Record: a household's record in that household, entered first, for who is in it; in a household's request also a record of no
// household, such as one's own or a file that somebody shares out of their own: in the household in use, else in the first of the person's others
// where they see it, as the link names none. Nothing for any other: not for a household the person is not in, nor for a record of theirs that they do
// not see, as for a record that is not there.
function openRecord({recordEntityName, recordId, parameters}) {
    const [entity, id] = [text(recordEntityName), text(recordId)]
    const route = () => routeOf(entity, id, parameters)
    const home = id ? householdOf(entity, id) : null
    const found = home ? access.inHousehold(home, route) : id && households.mode() ? route() || elsewhere(route) : null
    return {url: found?.url || null, householdPartyId: found ? home : null}
}
function elsewhere(route) {
    for (const {organizationPartyId} of households.membershipsOf(me())) {
        const found = organizationPartyId === access.household() ? null : access.inHousehold(organizationPartyId, route)
        if (found?.url) return found
    }
    return null
}
// HOME's link to store in a mail, a push or a notice of a record: the transition that opens it, and not a page, as each who has
// the link may use other apps. It names the record and no household. Null where the app has no such transition.
function openUrl(recordEntityName, recordId, parameters = {}) {
    const given = {...parameters, recordEntityName, id: recordId}
    const found = maps.firstRoute(maps.rowsOf(OPEN, HOME), given, isThere)
    return found && withRest(found, given)
}
// The links of a notice of a record (link() of ec.makeNotificationMessage): the one given, the business's, and after it HOME's on a server
// with households. Each recipient gets the first they may open, so it does not matter which suite the sender is in.
// A request, a place, a thing or a box of a business has no page in HOME for anybody, so its notice has the business's link alone.
function noticeLinks(url, recordEntityName, recordId, parameters) {
    const isHomes =
        !!PAGES[recordEntityName] &&
        households.ids().length > 0 &&
        (![REQUEST, PLACE, THING, BOX].includes(recordEntityName) || !!householdOf(recordEntityName, recordId))
    const home = url && isHomes ? openUrl(recordEntityName, recordId, parameters) : null
    return [url, home].filter(Boolean)
}

;({page, isAppOn, personPages, sees, householdOf, recordRoute, openRecord, openUrl, noticeLinks})
