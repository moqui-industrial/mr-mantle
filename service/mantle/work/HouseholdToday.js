// The Today of a home (WorkEffortServices.xml get#UserTodayItems; mr-home plan/design-core-apps.md §5): what a person has to do and what is on
// today in the household in use, and their own work of no organization. A business's work is never on it, nor another household's. In
// HOME with no household it is their own work alone.
//
// Everything is read past the filters of the page, by the conditions here and in WorkScope.js: the badge counts with authorization off,
// and counts what the page lists. No find is made for one item.
//
// - Tasks: the person's own of no organization, a private one that names nobody but them as its owner too, and
//   one that somebody of the household owns and gave to them, but none that anybody else does (WorkScope.js); of the household those given to them;
//   and for its members and children those of no project that nobody has. A task is on Today by its due date or by the day it is planned for
//   (its start). Only one whose due date has passed is late.
//   With wholeHousehold also the household's that others have, none of them late or from earlier: a glance at the household, and
//   no list of who is behind.
//   Work that has services of its own (a checklist of an employer, a production run, a work order; WorkItems.js) is on no home's Today.
// - Events: of get#FullCalendarData, which expands what recurs, those the person is on and those of the household's calendars that they have on.
//   An event is there once, however the person has it. What the calendar shows as Busy is Busy here, with nothing to open.
//
// What the person put off is on none of it until then: by their own part in it (WorkEffortParty), or where they have none by WorkEffortSnooze. That one
// says nothing any more once they have a part: what is given to somebody who put it off while it was anybody's is on their day.
//
// Not inert: whose request it is counts at each call. CC0 plus patent grant.
const {find, one, unique, toMillis} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const script = name => ec.resource.script("component://mr-mantle/service/mantle/" + name)
const households = script("party/Households.js")
const scope = script("work/WorkScope.js")
const words = script("work/StatusWords.js")
const {WORK, DONE, itemsOf} = script("work/WorkItems.js")
const PARTY = WORK + "Party"
const SNOOZE = WORK + "Snooze"
// The statuses of one who is on work in name only
const AWAY = ["WeptDeclined", "WeptUnassigned"]
// The app whose items these are: another app's own version of one of them takes its place (merged)
const APP = "Commons"
const GROUPS = [
    ["earlier", "From earlier"],
    ["today", "Today"],
    ["later", "Later today"],
    // what an app's source has of theirs that is for no day, or waits for something
    ["open", "Also yours"],
    ["anyone", "Anyone can do these"]
]
const WORK_FIELDS =
    "workEffortId,workEffortName,purposeEnumId,statusId,priority,ownerPartyId,organizationPartyId,visibilityEnumId"
const TASK_FIELDS = WORK_FIELDS + ",statusFlowId,rootWorkEffortId,parentWorkEffortId,estimatedStartDate,estimatedCompletionDate"
const L = text => ec.l10n.localize(text)
const keyOf = workEffortId => WORK + ":" + workEffortId
const listed = rows => Array.from(rows, row => row.getMap())
const byId = rows => new Map(Array.from(rows, row => [row.workEffortId, row]))
const ask = (service, parameters) => ec.service.sync().name(service).parameters(parameters).disableAuthz().call() || {}

// day: {now, todayText, todayStart, tomorrowStart} in milliseconds, dayStart(text) the start of a day of the person's; countOnly leaves out what a
// count has no use for; wholeHousehold adds the household's tasks that others have
function dayOf({partyId, day, countOnly, wholeHousehold}) {
    const {householdPartyId} = households.mode()
    const isInside = households.inside(households.mode())

    // The household's people among these parties, and the person: nobody else is named by an id
    let people = null
    function named(partyIds) {
        if (!people) people = householdPartyId ? households.peopleOf(householdPartyId, true) : []
        return unique(partyIds).filter(id => id === partyId || people.includes(id))
    }
    // Who is on work now, a map of its id to rows
    function peopleOn(workEffortIds) {
        const found = new Map(workEffortIds.map(id => [id, []]))
        if (!workEffortIds.length) return found
        for (const row of find(PARTY)
            .condition("workEffortId", "in", workEffortIds)
            .conditionDate("fromDate", "thruDate", ec.user.nowTimestamp)
            .selectField("workEffortId,partyId,roleTypeId,statusId,snoozedThruDate")
            .list())
            if (!AWAY.includes(row.statusId)) found.get(row.workEffortId).push(row)
        return found
    }
    const isSnoozed = rows => rows.some(row => row.partyId === partyId && toMillis(row.snoozedThruDate) > day.now)
    // What the person put off without a part in it
    let putOff = null
    function isPutOff(workEffortId) {
        const later = ec.entity.conditionFactory.makeCondition("snoozedThruDate", "greater", new Date(day.now))
        putOff ||= new Set(Array.from(find(SNOOZE, {partyId}).condition(later).list(), row => row.workEffortId))
        return putOff.has(workEffortId)
    }

    // ----- tasks -----
    function openTasks(query) {
        const factory = ec.entity.conditionFactory
        const due = field => factory.makeCondition(field, "less", new Date(day.tomorrowStart))
        return query
            .condition("workEffortTypeEnumId", "WetTask")
            .condition(factory.makeCondition("statusId", "not-in", DONE, true))
            .condition(factory.makeCondition([due("estimatedCompletionDate"), due("estimatedStartDate")], "or"))
            .condition(households.conditionOf(scope.onToday()))
            .selectField(TASK_FIELDS)
    }
    // Of tasks of no organization those that an employer or a repository keeps to some: a confidential case's, a confidential issue's
    function keptBack(rows) {
        const workEffortIdList = rows.filter(row => !row.organizationPartyId).map(row => row.workEffortId)
        if (!workEffortIdList.length) return []
        const hidden = ask("mantle.smithy.SmithyIssueServices.get#HiddenTaskIds", {userId: ec.user.userId, workEffortIdList})
        return Array.from(hidden.workEffortIdList || []).concat(
            script("request/PeopleCases.js").protectedTaskIds(workEffortIdList)
        )
    }
    function tasks() {
        const own = new Map()
        for (const row of openTasks(find(WORK + "AndParty", {partyId}))
            .conditionDate("fromDate", "thruDate", ec.user.nowTimestamp)
            .selectField("roleTypeId,partyStatusId,snoozedThruDate")
            .list()) {
            if (AWAY.includes(row.partyStatusId)) continue
            const entry = own.get(row.workEffortId) || {row: row.getMap(), isAssignee: false, isSnoozed: false}
            entry.isAssignee = entry.isAssignee || row.roleTypeId === "Assignee"
            entry.isSnoozed = entry.isSnoozed || toMillis(row.snoozedThruDate) > day.now
            own.set(row.workEffortId, entry)
        }
        // whoever only follows a household's task does not have it to do
        const given = Array.from(own.values()).filter(
            ({row, isAssignee, isSnoozed}) => !isSnoozed && (isAssignee || !row.organizationPartyId)
        )
        const rows = given.map(entry => entry.row).concat(ownOfNobody(own).filter(row => !isPutOff(row.workEffortId)))
        const rest =
            countOnly || !isInside
                ? []
                : listed(openTasks(find(WORK, {organizationPartyId: householdPartyId})).list()).filter(({workEffortId}) => {
                      const entry = own.get(workEffortId)
                      return entry ? !entry.isAssignee && !entry.isSnoozed : !isPutOff(workEffortId)
                  })
        const items = itemsOf(rows.concat(rest).map(row => row.workEffortId))
        const hidden = keptBack(rows)
        const shown = rows.filter(row => items.has(row.workEffortId) && !hidden.includes(row.workEffortId))
        if (countOnly) return shown.map(row => taskItem(row))

        const above = tasksAbove(shown.concat(rest))
        const on = peopleOn(shown.concat(rest).map(row => row.workEffortId))
        const assignees = ({workEffortId}) =>
            on
                .get(workEffortId)
                .filter(row => row.roleTypeId === "Assignee")
                .map(row => row.partyId)
        // the items of a project that nobody has are its own app's to offer
        const ofNoProject = rest.filter(row => items.has(row.workEffortId) && !above.projectOf(row))
        const free = ofNoProject.filter(row => !assignees(row).length)
        const others = wholeHousehold ? ofNoProject.filter(row => assignees(row).length) : []
        const may = actionsOf(shown.concat(free, others), assignees, above.projectOf)
        const complete = (row, isFree) => {
            const isWithOthers = [row.ownerPartyId, ...on.get(row.workEffortId).map(other => other.partyId)].some(
                id => id && id !== partyId
            )
            const people = named(assignees(row))
            const {at, item} = taskItem(row, isFree)
            Object.assign(item, {
                canUpdate: may.canChange(row),
                forPartyIds: isFree || people.length ? people : [partyId],
                actions: may.actionsFor(row, isFree),
                note: above.nameOf(row),
                othersSee: !!row.organizationPartyId || isWithOthers,
                inHousehold: !!row.organizationPartyId
            })
            return {at, item}
        }
        const theirs = others.map(row => complete(row, false))
        for (const {item} of theirs) Object.assign(item, {isLate: false, group: "today"})
        return shown
            .map(row => complete(row, false))
            .concat(
                free.map(row => complete(row, true)),
                theirs
            )
    }
    // The person's own of no organization and no project that nobody has, as a private task is made: its owner has it to do (HouseholdTasks.js)
    function ownOfNobody(own) {
        const rows = listed(
            openTasks(find(WORK).condition(households.conditionOf({ownerPartyId: partyId, organizationPartyId: null}))).list()
        ).filter(row => !own.has(row.workEffortId))
        if (!rows.length) return []
        const {projectOf} = tasksAbove(rows)
        const on = peopleOn(rows.map(row => row.workEffortId))
        return rows.filter(row => !projectOf(row) && !on.get(row.workEffortId).some(({roleTypeId}) => roleTypeId === "Assignee"))
    }
    function taskItem(row, isFree = false) {
        const due = toMillis(row.estimatedCompletionDate)
        const planned = toMillis(row.estimatedStartDate)
        const isLate = due != null && due < day.todayStart
        // one that is due today is today's, whenever it was planned for
        const isDueToday = due != null && !isLate && due < day.tomorrowStart
        const isEarlier = isLate || (!isDueToday && planned != null && planned < day.todayStart)
        const item = {
            ...anItem(row),
            kind: {WepPhoneCall: "call", WepEmail: "email", WepToDo: "todo", WepMeeting: "meeting"}[row.purposeEnumId] || "task",
            title: row.workEffortName || L("(no title)"),
            dueDate: due == null ? null : new Date(due),
            startDate: planned == null ? null : new Date(planned),
            state: words.stateOf(row.statusId),
            stateText: words.nameOf(row.statusId, row.organizationPartyId),
            group: isFree ? "anyone" : isEarlier ? "earlier" : "today",
            isLate
        }
        return {at: due != null && due < day.tomorrowStart ? due : planned, item}
    }
    // The projects and the tasks that tasks are under. A name is a caption to who is of the household, and to the owner of their own.
    function tasksAbove(rows) {
        const ids = unique(rows.flatMap(row => [row.rootWorkEffortId, row.parentWorkEffortId]))
        const found = ids.length
            ? byId(
                  find(WORK)
                      .condition("workEffortId", "in", ids)
                      .selectField("workEffortId,workEffortName,workEffortTypeEnumId,statusId,ownerPartyId,organizationPartyId")
                      .list()
              )
            : new Map()
        const other = (row, id) => (id === row.workEffortId ? null : found.get(id) || null)
        const projectOf = row => {
            const root = other(row, row.rootWorkEffortId)
            return root?.workEffortTypeEnumId === "WetProject" ? root : null
        }
        const maySee = work => work.ownerPartyId === partyId || (isInside && work.organizationPartyId === householdPartyId)
        const nameOf = row => {
            const work = projectOf(row) || other(row, row.parentWorkEffortId)
            return (work && maySee(work) && work.workEffortName) || null
        }
        return {projectOf, nameOf}
    }
    // What the person may do with the tasks now, by the rule of each service: who may change it (HouseholdTasks.js, get#TaskAccess), the moves and
    // the fields of its flow, and the work that has to be done before it. done and start are set#TaskStatus to WeComplete and
    // WeInProgress, take is add#WorkEffortParty of oneself as the Assignee.
    function actionsOf(rows, assignees, projectOf) {
        const moves = script("work/WorkRules.js").movesOfEach(rows)
        const held = script("work/WorkClosing.js").heldOf(rows.map(row => row.workEffortId))
        const fields = script("work/WorkFieldRules.js")
        const canChange = row => {
            const project = projectOf(row)
            const isTheirs = assignees(row).includes(partyId) || row.ownerPartyId === partyId
            if (project) return isTheirs && project.statusId !== "WeClosed"
            return isTheirs || (isInside && row.organizationPartyId === householdPartyId)
        }
        const actions = (row, isFree) => {
            const {workEffortId} = row
            const {statusFlowId, toStatusIds} = moves.get(workEffortId)
            // only a flow of its own has rules of fields, which are asked for each task
            const isRuled = statusFlowId !== "Default"
            const mayMove = statusId =>
                toStatusIds.includes(statusId) && !(isRuled && fields.refusalOf(workEffortId, () => ({status: statusId})))
            const mayTake = isFree && !(isRuled && fields.assigneeRefusal(workEffortId, "Assignee", ids => ids.concat(partyId)))
            return [
                mayTake && {key: "take", label: L("I'll do it"), needsText: false},
                !held.has(workEffortId) && mayMove("WeComplete") && {key: "done", label: L("Done"), needsText: false},
                !isFree &&
                    row.statusId !== "WeInProgress" &&
                    mayMove("WeInProgress") && {key: "start", label: L("Working on it"), needsText: false}
            ].filter(Boolean)
        }
        return {canChange, actionsFor: (row, isFree) => (canChange(row) ? actions(row, isFree) : [])}
    }

    // ----- events -----
    // Whether an occurrence is of today and has not ended; one with no end lasts to the end of its day
    function isNow({allDay, start, end, startMillis, endMillis}) {
        if (allDay) return start <= day.todayText && (end ? end > day.todayText : start === day.todayText)
        return startMillis < day.tomorrowStart && (endMillis == null ? startMillis >= day.todayStart : endMillis > day.now)
    }
    function events() {
        // the household's that are on; the calendar's own read leaves out one that the person may not see, as a guest most of them
        const shownIds = householdPartyId ? script("work/CalendarRail.js").shownOf(householdPartyId) : []
        const {eventList} = ec.service
            .sync()
            .name("mantle.work.EventServices.get#FullCalendarData")
            .parameters({
                start: day.todayText,
                end: day.todayText,
                partyId,
                calendarIdList: shownIds,
                includeAllUsers: false,
                excludeCancelled: true,
                titleGString: "${workEffort.workEffortName}"
            })
            .requireNewTransaction(true)
            .disableAuthz()
            .call()
        const found = Array.from(eventList || []).filter(isNow)
        const idsOf = ({workEffortId, recurringEventId}) => unique([workEffortId, recurringEventId])
        const ids = unique(found.flatMap(idsOf))
        if (!ids.length) return []
        const rows = byId(find(WORK).condition("workEffortId", "in", ids).selectField(WORK_FIELDS).list())
        const calendars = scope.calendarsOf(ids)
        // a business's: by its organization, by its calendar, or as one of its apps keeps it (an interview, a training)
        const elsewhere = scope.eventsElsewhere(rows.values(), partyId, calendars)
        const {managedMap} = ask("mantle.work.EventServices.get#ManagedEvents", {workEffortIdList: ids})
        const own = scope.ownServicePurposes()
        const isKept = id => {
            const {organizationPartyId, purposeEnumId} = rows.get(id)
            const isOther = !!organizationPartyId && organizationPartyId !== householdPartyId
            return isOther || !!managedMap?.[id] || own.includes(purposeEnumId) || elsewhere.includes(id)
        }
        const on = peopleOn(ids)
        const isTheirs = id => on.get(id).some(row => row.partyId === partyId)
        const isOff = ids => (ids.some(isTheirs) ? ids.some(id => isSnoozed(on.get(id))) : ids.some(isPutOff))
        const shown = found.filter(event => !idsOf(event).some(isKept) && !isOff(idsOf(event)))
        const shared = countOnly ? null : sharedCalendars(calendars)
        return shown.map(event => {
            const row = rows.get(event.workEffortId)
            const {at, item} = eventItem(row, event)
            if (countOnly || event.freeBusyOnly) return {at, item}
            const partyIds = on.get(event.workEffortId).map(other => other.partyId)
            const isShared = calendars.get(event.workEffortId).some(({calendarId}) => shared.includes(calendarId))
            const others = [row.ownerPartyId, ...partyIds].some(id => id && id !== partyId)
            const isHouseholds = shownIds.includes(event.calendarId)
            const people = named(partyIds)
            Object.assign(item, {
                // nobody's in particular is everybody's of a calendar of the household
                forPartyIds: people.length || isHouseholds ? people : [partyId],
                note: event.location || null,
                othersSee:
                    isHouseholds || isShared || others || !!row.organizationPartyId || row.visibilityEnumId === "WevAllUsers",
                inHousehold: isHouseholds || !!row.organizationPartyId
            })
            return {at, item}
        })
    }
    function eventItem(row, {allDay, start, end, startMillis, endMillis, freeBusyOnly, instanceStart}) {
        const from = allDay ? day.dayStart(start) : startMillis
        const thru = allDay ? (end ? day.dayStart(end) : day.tomorrowStart) - 1 : endMillis
        const isMeeting = !freeBusyOnly && row.purposeEnumId === "WepMeeting"
        const item = {
            ...anItem(row),
            kind: isMeeting ? "meeting" : "event",
            // what is Busy has nothing to open
            workEffortId: freeBusyOnly ? null : row.workEffortId,
            title: freeBusyOnly ? L("Busy") : row.workEffortName || L("(no title)"),
            startDate: new Date(from),
            endDate: thru == null ? null : new Date(thru),
            allDay: !!allDay,
            priority: freeBusyOnly ? null : (row.priority ?? null),
            statusId: freeBusyOnly ? null : (row.statusId ?? null),
            group: !allDay && startMillis > day.now ? "later" : "today",
            instanceStart: instanceStart || null,
            othersSee: true
        }
        return {at: from, item}
    }
    // Of the calendars of events those that somebody else reads: another's, and one's own that is shared
    function sharedCalendars(calendars) {
        const all = Array.from(calendars.values()).flat()
        const own = unique(all.filter(({ownerPartyId}) => ownerPartyId === partyId).map(({calendarId}) => calendarId))
        const shares = own.length
            ? Array.from(
                  find("mantle.work.calendar.CalendarShare")
                      .condition("calendarId", "in", own)
                      .conditionDate("fromDate", "thruDate", ec.user.nowTimestamp)
                      .selectField("calendarId")
                      .list(),
                  row => row.calendarId
              )
            : []
        return unique(all.map(({calendarId}) => calendarId)).filter(id => !own.includes(id) || shares.includes(id))
    }

    return [
        {label: "Tasks", read: tasks},
        {label: "Events", read: events}
    ]
}
// The fields of every item: those of a business's Today, and those of a home's
const anItem = ({workEffortId, priority, statusId}) => ({
    itemKey: keyOf(workEffortId),
    appKey: APP,
    kind: "task",
    workEffortId,
    title: null,
    dueDate: null,
    startDate: null,
    endDate: null,
    allDay: false,
    priority: priority ?? null,
    statusId: statusId ?? null,
    assignees: [],
    record: null,
    canUpdate: false,
    hasCallLink: false,
    source: null,
    ...homeFields()
})
const homeFields = () => ({
    state: null,
    stateText: null,
    group: "today",
    isLate: false,
    forPartyIds: [],
    actions: [],
    note: null,
    othersSee: false,
    inHousehold: false,
    instanceStart: null
})

// ----- the items of the apps' sources -----
// A list as a service gives it; nothing else is one, as a text whose letters would be read
const listOf = list => (list && typeof list === "object" && typeof list.length === "number" ? Array.from(list) : [])
const isGroup = key => GROUPS.some(([group]) => group === key)
// What a source may say of an action beside its key and its words (mr-home TodayServices.xml define#TodayItems), and how each is read
const ACTION_FIELDS = {
    needsText: Boolean,
    textLabel: value => value || null,
    isTextOptional: Boolean,
    needsPerson: Boolean,
    personList: list => listOf(list).flatMap(person => (person?.partyId ? [{partyId: person.partyId, name: person.name}] : [])),
    anyoneText: value => value || null,
    isButton: Boolean,
    mayWait: Boolean,
    revision: value => (value == null || value === "" ? null : String(value)),
    url: value => value || null
}
const actionOf = given => ({
    key: given.key,
    label: given.label,
    ...Object.fromEntries(Object.entries(ACTION_FIELDS).map(([name, read]) => [name, read(given[name])]))
})
// what cannot wait is the first of its group
const timeOf = item => (item.isNow ? -Infinity : (toMillis(item.dueDate) ?? toMillis(item.startDate) ?? Infinity))
// What a source answered, for merged(): {appKey, entries: [{item, at}]}. It is read by itself, so that an item that is none fails its own source alone
const fromSource = (items, source) => ({
    appKey: source.appKey,
    entries: Array.from(items, given => {
        const item = itemFrom(given, source)
        return {item, at: timeOf(item)}
    })
})
// An item of a source with every field, as get#UserTodayItems completes it, and the app and the key it is known by
function itemFrom(given, {appKey, label}) {
    const key =
        given.itemKey ||
        (given.workEffortId && keyOf(given.workEffortId)) ||
        (given.requestId && "mantle.request.Request:" + given.requestId)
    return {
        ...homeFields(),
        ...given,
        itemKey: key || null,
        appKey: given.appKey || appKey || null,
        group: isGroup(given.group) ? given.group : "today",
        detailList: listOf(given.detailList).filter(words => typeof words === "string"),
        actions: listOf(given.actions).slice(0, 3).map(actionOf),
        source: label
    }
}
// The groups of the day, [{key, label, items}] with every group: own the items here, with their time (at), and sources
// (fromSource) in their order. A thing that two of them name (itemKey) is there by one of them: the app it is of (appKey), else a
// source before the one here, else the first source. That one's occurrences of an event, which have one itemKey, are all there.
function merged(own, sources) {
    const rankIn = ({appKey}, item) => (appKey && item.appKey === appKey ? 2 : 1)
    const entries = [
        ...own.map(entry => ({...entry, rank: 0, from: null})),
        ...sources.flatMap(source => source.entries.map(entry => ({...entry, rank: rankIn(source, entry.item), from: source})))
    ]
    const best = new Map()
    for (const entry of entries) {
        const {itemKey} = entry.item
        if (itemKey && !(best.get(itemKey)?.rank >= entry.rank)) best.set(itemKey, entry)
    }
    const seen = new Set()
    const isKept = ({from, item: {itemKey, instanceStart, startDate}}) => {
        if (!itemKey) return true
        const occurrence = itemKey + "|" + (instanceStart ?? startDate ?? "")
        if (best.get(itemKey).from !== from || seen.has(occurrence)) return false
        seen.add(occurrence)
        return true
    }
    const kept = entries.filter(isKept).sort(inOrder)
    return GROUPS.map(([key, label]) => ({
        key,
        label: L(label),
        items: kept.filter(entry => entry.item.group === key).map(entry => entry.item)
    }))
}
const inOrder = (left, right) =>
    (left.at ?? Infinity) - (right.at ?? Infinity) ||
    (left.item.priority ?? 99) - (right.item.priority ?? 99) ||
    String(left.item.title).localeCompare(String(right.item.title))

// ----- the record an item is linked to -----
// Whether a home's day names it: one the person sees in this request (get#RecordLinkInfo). A page has no organization, so a business's that is open to
// all of its server would be seen too: of the pages those of the household's space and the person's own notes.
function namesRecord(recordEntityName, recordId) {
    const {recordVisible} = ec.service
        .sync()
        .name("mantle.party.CommunicationServices.get#RecordLinkInfo")
        .parameters({recordEntityName, recordId, checkOnly: true})
        .call()
    if (recordVisible !== true) return false
    if (recordEntityName !== "moqui.resource.wiki.WikiPage") return true
    const {householdPartyId} = households.mode()
    const profile = householdPartyId && one("mantle.party.HouseholdProfile", {organizationPartyId: householdPartyId})
    return [profile?.wikiSpaceId, "NOTES_" + ec.user.userId].includes(one(recordEntityName, {wikiPageId: recordId}).wikiSpaceId)
}

;({dayOf, fromSource, merged, namesRecord})
