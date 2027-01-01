// The work a user finds through their organizations: the filter maps of WorkEffort, Timesheet and TimeEntry in the
// organization filters (data/15-seed-initial/OrganizationFilters.xml). The parts of a work effort are found as it is
// (relationship@filter-through), and a time entry as its work or its week is, or, of neither, by its person. What an application shows of them is its services'
// to narrow (WorkAccess.js, get#ProjectAccess, get#TaskAccess, check#EventAccess, get#TimesheetAccess); what a service reads or
// writes beside these rules it does past the filters, after a check of its own (WorkRows.js). These rules read their records with
// authorization off: they cannot themselves depend on the find. CC0.
const base = "component://mr-mantle/service/mantle/"
const access = ec.resource.script(base + "Access.js")
const {find, unique} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const households = ec.resource.script(base + "party/Households.js")
const WORK = "mantle.work.effort.WorkEffort"
const PARTY = "mantle.work.effort.WorkEffortParty"
const ISSUE = "mantle.smithy.SmithyIssue"
const REPOSITORY = "mantle.smithy.SmithyRepository"
const any = (...parts) => ({_join: "or", _list: parts})
const all = (...parts) => ({_join: "and", _list: parts})
const except = (field, values) => any({[field]: null}, {[field]: values, _comp: "not-in"})
const ids = query => Array.from(query.useCache(false).selectField("workEffortId").list(), row => row.workEffortId)
const project = {workEffortTypeEnumId: "WetProject"}
const nothing = {workEffortId: []}
const visibleProjects = () =>
    ec.user.userId
        ? ec.service.sync().name("mantle.work.ProjectServices.get#VisibleProjectInfo").parameters({forFilter: true}).disableAuthz().call()
        : null

// Who sees work marked for all users (WevAllUsers): the people of its organization, and everyone only when it has none, as the
// holidays and a person's own event. The filter, the calendar, check#EventAccess and the look-ups all ask here. A project so
// marked is its organizations' people's (get#VisibleProjectInfo). In a request of HOME everyone's is what nobody owns, as the holidays: an event
// that somebody marked so at work is not every household's. One's own and those of the household's calendars are found by other rules.
const SHARED = "WevAllUsers"
const everyones = () => ({organizationPartyId: null, ...(households.mode() ? {ownerPartyId: null} : {})})
// orgIds: null for an administrator limited to none.
function allUsersMap(orgIds) {
    const shared = {visibilityEnumId: SHARED}
    return orgIds == null ? shared : all(shared, any(everyones(), {organizationPartyId: orgIds}))
}
// The same for a service, by the user's own organizations: condition() for its find of work, sees(row) for one row. The row is to have been read with
// organizationPartyId and ownerPartyId: without them it would be taken for nobody's, and so for everybody's.
function allUsers() {
    const scope = ec.user.userId ? ec.resource.script(base + "work/ProjectScope.js").scope() : {all: true}
    const every = scope.all
    // of those marked in a household, its own people's alone
    const {foreign, ids: homeIds} = households
    const homes = homeIds().filter(foreign)
    const orgIds = Array.from(scope.orgIds || [])
    const open = everyones()
    return {
        condition() {
            const cf = ec.entity.conditionFactory
            const shared = cf.makeCondition("visibilityEnumId", "equals", SHARED)
            const none = households.conditionOf(open)
            if (every)
                return homes.length
                    ? cf.makeCondition(shared, "and", cf.makeCondition(none, "or", cf.makeCondition("organizationPartyId", "not-in", homes)))
                    : shared
            const theirs = orgIds.length ? cf.makeCondition(none, "or", cf.makeCondition("organizationPartyId", "in", orgIds)) : none
            return cf.makeCondition(shared, "and", theirs)
        },
        sees: row =>
            row?.visibilityEnumId === SHARED && ((every && !homes.includes(row.organizationPartyId)) ||
                Object.keys(open).every(field => !row[field]) ||
                orgIds.includes(row.organizationPartyId))
    }
}

// Work with a current part of the user in it that reaches them (WorkGiven.js); or, by on, work that names such work.
function mine(partyId, on = {workEffortId: "workEffortId"}, reached = ec.resource.script(base + "work/WorkGiven.js").without(partyId)) {
    const now = ec.user.nowTimestamp
    return {
        _exists: PARTY,
        _on: on,
        _where: all(
            {partyId},
            any({fromDate: null}, {fromDate: now, _comp: "less-equals"}),
            any({thruDate: null}, {thruDate: now, _comp: "greater"}),
            ...reached
        )
    }
}
// The items of a project the user sees, by get#VisibleProjectInfo's answer: a Restricted or Confidential one only for its own
// people and the project's managers; for a client's contact those shared with the client.
function itemsMap(info) {
    if (info.isClient) return {visibilityEnumId: Array.from(info.itemVisibilityIds || [])}
    return any(
        except("visibilityEnumId", ["WevRestricted", "WevConfidential"]),
        {rootWorkEffortId: Array.from(info.managedProjectIds || [])},
        {workEffortId: Array.from(info.restrictedItemIds || [])}
    )
}
// The projects of other organizations the user sees, and for one who manages projects the templates of none.
function otherProjects(info, orgIds) {
    const cf = ec.entity.conditionFactory
    const visible = Array.from(info.visibleProjectIds || [])
    const other = orgIds.length
        ? cf.makeCondition(cf.makeCondition("organizationPartyId", "is-null", null), "or",
            cf.makeCondition("organizationPartyId", "not-in", orgIds))
        : null
    const seen = visible.length ? find(WORK).condition("workEffortId", "in", visible) : null
    const found = seen ? ids(other ? seen.condition(other) : seen) : []
    if (!info.isClient && (access.holds("PROJECT_MANAGE") || access.areaAdmin("PROJECTS")))
        found.push(...ids(find(WORK).condition({...project, isTemplate: "Y"}).condition("organizationPartyId", "is-null", null)))
    // in one order, whatever the database gives them in: a page is read again when a filter of its user changes
    return Array.from(new Set(found)).sort()
}
// The projects for the confidential issues of repositories, {hidden, owned, isUsed} (get#IssueProjects): null for a system
// administrator, from whom nothing is hidden. A failure hides those of every repository.
function issueProjects() {
    if (access.systemAdmin()) return null
    // an error the caller has already is no reason to answer nothing
    ec.message.pushErrors()
    try {
        const out = ec.service.sync().name("mantle.smithy.SmithyIssueServices.get#IssueProjects")
            .parameters({userId: ec.user.userId}).disableAuthz().call()
        if (ec.message.hasError()) throw new Error(ec.message.getErrorsString())
        return {hidden: Array.from(out.hidden), owned: Array.from(out.owned), isUsed: out.isUsed}
    } catch (err) {
        ec.logger.error(`Confidential issues hidden from user ${ec.user.userId} not read, all are hidden: ${err}`)
        const hidden = Array.from(find(REPOSITORY).condition("confidentialWorkEffortId", "is-not-null", null).useCache(false)
            .selectField("confidentialWorkEffortId").list(), row => row.confidentialWorkEffortId)
        return {hidden, owned: [], isUsed: true}
    } finally {
        ec.message.clearErrors()
        ec.message.popErrors()
    }
}
// Work but for the tasks of confidential issues of repositories the user is no Owner of, whoever owns the task or is on it; null
// when there is nothing to hide. Such a task is in its repository's project (smithy/ConfidentialTask.js), so the map names projects
// and no task, and of a repository's confidential issues only the first, which makes the project, changes it: a page is read again
// when a filter of its user changes (mr-moqui docs/logic/Entity-Watch.md), which everybody can tell. The values of a row say nearly
// always whether it is shown. The database is asked for work in the hidden projects, whose plain tasks are found as any other, and
// for a confidential task in none of these projects: an issue's that came there past the rules, as by a load of data without them.
const KEPT = ["WevConfidential"]
function notHidden(projects) {
    if (!projects?.isUsed) return null
    const {hidden, owned} = projects
    const plain = except("visibilityEnumId", KEPT)
    return any(
        hidden.length ? all(plain, except("rootWorkEffortId", hidden)) : plain,
        ...(owned.length ? [{rootWorkEffortId: owned}] : []),
        {_exists: ISSUE, _on: {workEffortId: "workEffortId"}, _not: true, _where: {confidential: "Y"}}
    )
}
// The rows of a map that are not hidden so
function withoutHidden(rows) {
    const shown = notHidden(issueProjects())
    return shown ? all(rows, shown) : rows
}

// An event in the household's calendar is everybody's there, on it or not, and is found by them with its files and comments: most name no
// organization, so the calendar says it. An occurrence changed on its own is in the calendar of its series. Null for a guest and in a business's request.
function householdEvents() {
    const now = households.mode()
    if (!now || !households.inside(now)) return null
    const {calendarId} = find("mantle.party.HouseholdProfile", {organizationPartyId: now.householdPartyId}).useCache(true).one() || {}
    if (!calendarId) return null
    const inCalendar = field => ({
        _exists: "mantle.work.calendar.CalendarWorkEffort",
        _on: {[field]: "workEffortId"},
        _where: all({calendarId}, except("viewOnly", ["Y"]))
    })
    const occurrence = {_exists: WORK + "RecurrenceInstance", _on: {workEffortId: "workEffortId"}, _where: inCalendar("seriesWorkEffortId")}
    return all(households.here(), any(inCalendar("workEffortId"), occurrence))
}

// The work a user finds: that of the organizations; the projects of others they see, with the items get#VisibleProjectInfo gives;
// what they own or have a part in, itself or the work order or run it is a step of, where it is shown (a household's in that
// household, party/Households.js here); in a household's request the events of its calendar; and work of no project that is marked for all
// users (allUsersMap).
function filterMap(organizationIds) {
    const info = visibleProjects()
    if (!info) return nothing
    const orgIds = Array.from(organizationIds || []).filter(Boolean)
    const partyId = ec.user.userAccount?.partyId
    const found = [all({rootWorkEffortId: null}, allUsersMap(info.allProjects ? null : orgIds))]
    if (orgIds.length) found.push({organizationPartyId: orgIds})
    if (info.allProjects) {
        // a Projects administrator limited to no organization
        found.push(project, {_exists: WORK, _on: {rootWorkEffortId: "workEffortId"}, _where: project})
    } else {
        const others = otherProjects(info, orgIds)
        if (others.length) found.push({workEffortId: others}, all({rootWorkEffortId: others}, itemsMap(info)))
    }
    if (partyId) {
        const isMine = mine(partyId)
        const own = all(households.here(), any(
            {ownerPartyId: partyId},
            isMine,
            {
                _exists: WORK,
                _on: {rootWorkEffortId: "workEffortId"},
                _where: all(except("workEffortTypeEnumId", ["WetProject"]), isMine)
            }
        ))
        // one who administers the projects of a selected organization is limited to it (ProjectScope.js)
        const {selection} = ec.resource.script(base + "work/ProjectScope.js").scope()
        found.push(selection ? all({organizationPartyId: null}, own) : own)
    }
    const events = householdEvents()
    if (events) found.push(events)
    return withoutHidden(any(...found))
}
// What a user may create besides: one who manages projects makes a project before its people and its owner are on it.
function writeMap() {
    return access.holds("PROJECT_MANAGE") ? {...project, organizationPartyId: null, rootWorkEffortId: null} : nothing
}
// The weeks of the organizations' people, the user's own and those of the people who report to them. A contractor's week, which
// has no organization, its approvers read past the filters after get#TimesheetAccess.
function timesheetMap(organizationIds) {
    const partyId = ec.user.userAccount?.partyId
    if (!partyId) return {timesheetId: []}
    const reports = ec.service.sync().name("mantle.humanres.PeopleServices.get#LineReports").disableAuthz().call()?.partyIdList
    return any({organizationPartyId: Array.from(organizationIds || [])}, {partyId: [partyId, ...Array.from(reports || [])]})
}
// Time: that of the weeks and of the work the user finds, and their own that is on neither.
function timeEntryMap(organizationIds) {
    const partyId = ec.user.userAccount?.partyId
    const found = [
        {_exists: "mantle.work.time.Timesheet", _on: {timesheetId: "timesheetId"}, _where: timesheetMap(organizationIds)},
        {_exists: WORK, _on: {workEffortId: "workEffortId"}, _where: filterMap(organizationIds)}
    ]
    return partyId ? any(...found, all({timesheetId: null}, {workEffortId: null}, {partyId})) : any(...found)
}

// ----- Today (WorkEffortServices.xml get#UserTodayItems) -----
// What the Today of a request has of a person's work. The page and the badge ask here, as the badge counts with authorization off, where
// no filter keeps a household's work and a business's apart.
//
// The purposes of tasks that an app works by a service of its own and shows by its own today-source: the members of this enumeration
// group, each put there by the app that brings the purpose. WorkUndo.js asks too.
const OWN_SERVICE = "EngTaskOwnService"
const ownServicePurposes = () =>
    Array.from(find("moqui.basic.EnumGroupMember", {enumGroupEnumId: OWN_SERVICE}).useCache(true).list(), row => row.enumId)
// A household's repairs and care (Maintenance's work orders) are its Home & Auto's in the same way, and a business's are tasks of whoever
// has them, as ever
const {PURPOSE: REPAIR} = ec.resource.script(base + "work/RepairTasks.js")
// For every list of tasks: a condition of the find that leaves out those of such a purpose, and the repairs of households
const withoutOwnService = () => {
    const [purposes, homes] = [ownServicePurposes(), households.ids()]
    const parts = [
        ...(purposes.length ? [except("purposeEnumId", purposes)] : []),
        ...(homes.length ? [any(except("purposeEnumId", [REPAIR]), except("organizationPartyId", homes))] : [])
    ]
    return parts.length > 1 ? all(...parts) : parts[0] || {}
}
// The same of tasks that are read already: a function of a row with its purposeEnumId and organizationPartyId
function isOwnService() {
    const purposes = ownServicePurposes()
    return ({purposeEnumId, organizationPartyId}) =>
        purposes.includes(purposeEnumId) || (purposeEnumId === REPAIR && households.isHousehold(organizationPartyId))
}
// As a condition of the find of tasks: those of the organizations the request may know and of none, and no task of such a purpose
function onToday() {
    // what does not reach them by their part in it (WorkGiven.js), for the badge too
    const apart = ec.resource.script(base + "work/WorkGiven.js").partsApart(ec.user.userAccount?.partyId)
    const parts = [
        households.here(),
        ofHome(),
        withoutOwnService(),
        apart.length ? {workEffortId: apart.map(part => part.workEffortId), _comp: "not-in"} : {}
    ]
    return all(...parts.filter(part => Object.keys(part).length))
}
// In a home a task that names no organization is there by who owns it: the person, somebody who lives in the household in use, or nobody. One
// that a colleague made at work and gave to them names none either, and is not
function ofHome() {
    const now = households.mode()
    if (!now) return {}
    const own = unique([ec.user.userAccount?.partyId, ...(now.householdPartyId ? households.peopleOf(now.householdPartyId) : [])])
    return any({organizationPartyId: null, _comp: "is-not-null"}, {ownerPartyId: null}, {ownerPartyId: own})
}
// The calendars that events are in, a map of the event's id to [{calendarId, ownerPartyId, onlySeen}]: an occurrence changed on its own is in
// those of its series. onlySeen: put there to be seen by somebody who may not change the event, so it is not that calendar's.
function calendarsOf(workEffortIds) {
    const events = unique(workEffortIds)
    if (!events.length) return new Map()
    const series = new Map(
        Array.from(find(WORK + "RecurrenceInstance").condition("workEffortId", "in", events).list(), row => [
            row.workEffortId,
            row.seriesWorkEffortId
        ])
    )
    const links = Array.from(
        find("mantle.work.calendar.CalendarWorkEffort")
            .condition("workEffortId", "in", unique(events.concat(...series.values())))
            .selectField("calendarId,workEffortId,viewOnly")
            .list()
    )
    const owners = new Map()
    if (links.length)
        for (const {calendarId, ownerPartyId} of find("mantle.work.calendar.Calendar")
            .condition("calendarId", "in", unique(links.map(row => row.calendarId)))
            .selectField("calendarId,ownerPartyId")
            .list())
            owners.set(calendarId, ownerPartyId)
    const isIn = id => link => link.workEffortId === id || link.workEffortId === series.get(id)
    const entry = ({calendarId, viewOnly}) => ({calendarId, ownerPartyId: owners.get(calendarId) || null, onlySeen: viewOnly === "Y"})
    return new Map(events.map(id => [id, links.filter(isIn(id)).map(entry)]))
}
// Most events have no organization, and the calendar says whose they are: one in a household's calendar is the household's, on its Today and on no
// business's, and in HOME one in a business's calendar or another household's is not shown. One that is also in a calendar of the
// request's own organization, or in one of the person's own, is theirs here as well. Of these events (rows) the ids of those that are not
// shown; none on a server with no household.
function eventsElsewhere(rows, partyId, calendars = null) {
    const now = households.mode()
    const open = Array.from(rows).filter(row => !row.organizationPartyId)
    if (!open.length || (!now && !households.ids().length)) return []
    const businesses = now ? [] : households.businessIds()
    const isHere = ({ownerPartyId}) =>
        ownerPartyId === partyId || (now ? !!ownerPartyId && ownerPartyId === now.householdPartyId : businesses.includes(ownerPartyId))
    const isApart = ({ownerPartyId, onlySeen}) => !onlySeen && households.elsewhere(ownerPartyId)
    const ids = open.map(row => row.workEffortId)
    const found = calendars || calendarsOf(ids)
    return ids.filter(id => {
        const list = found.get(id) || []
        return list.some(isApart) && !list.some(isHere)
    })
}
// Of the events of get#FullCalendarData those that a page of the request shows beside its calendar: a list of the next days, the meetings
// (IronStone's home page and Comms)
function eventsHere(events, partyId) {
    const list = Array.from(events || [])
    const apart = new Set(eventsElsewhere(list, partyId))
    return list.filter(({workEffortId, organizationPartyId}) => !apart.has(workEffortId) && !households.elsewhere(organizationPartyId))
}
;({filterMap, writeMap, timesheetMap, timeEntryMap, itemsMap, issueProjects, withoutHidden, allUsers, onToday, ownServicePurposes, isOwnService, withoutOwnService, calendarsOf, eventsElsewhere, eventsHere})
