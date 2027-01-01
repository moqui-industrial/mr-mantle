// The chores of a household as they are read (ChoreServices.xml; mr-home plan/design-home-auto.md §4.8, §10.3). Who has CHORE_VIEW in the household whose
// request it is finds all of its chores; anybody else, a guest too, the ones that name them or that they have now. A guest's organizations are none, so
// every row is read past the filters, by the conditions here. Of a place or a thing its name alone is answered, but to who may see what it has. No answer
// counts what a person did, or finds it by person: what was done is found by the chore and by the day.
//
// Not inert: whose request it is counts at each call. CC0 plus patent grant.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {find, active, given} = lib
const {text, textOrNull, unique, yes, rowsIn, likeText} = ec.resource.script(
    "component://framework/service/org/moqui/ScriptLib.js"
)
const access = ec.resource.script("component://mr-mantle/service/mantle/Access.js")
const zones = ec.resource.script("component://mr-mantle/service/mantle/party/TimeZones.js")
const rules = ec.resource.script("component://mr-mantle/service/mantle/work/ChoreAccess.js")
const definitions = ec.resource.script("component://mr-mantle/service/mantle/work/Chores.js")
const looks = ec.resource.script("component://mr-mantle/service/mantle/work/ChoreLooks.js")
const people = ec.resource.script("component://mr-mantle/service/mantle/work/ChorePeople.js")
const {undosOf} = ec.resource.script("component://mr-mantle/service/mantle/work/ChoreTimes.js")
const {CHORE, PARTICIPANT, OCCURRENCE, CLOSED, rightsIn, isOn} = rules
const DETAIL = "mantle.work.chore.ChoreOccurrenceDetail"
const OF_PERSON = "mantle.work.chore.ChoreOccurrenceOfPerson"
const PARTY = "mantle.work.effort.WorkEffortParty"
const SNOOZE = "mantle.work.effort.WorkEffortSnooze"
const FEW = 500
const STATES = {ChoDone: "done", ChoSkipped: "skipped", ChoPassed: "passed", ChoWithdrawn: "withdrawn"}

const me = () => ec.user.userAccount?.partyId || null
const is = () => ec.entity.conditionFactory
const either = (...parts) => is().makeCondition(parts, "or")
const dayText = value => lib.calendarDateText(value) || null
const grouped = (rows, field) => {
    const groups = new Map()
    for (const row of rows) groups.set(row[field], (groups.get(row[field]) || []).concat(row))
    return groups
}
const byKey = (rows, field) => new Map(rows.map(row => [row[field], row]))

// What the user finds here: {organizationPartyId, rights, choreIds}, choreIds null for all of the household's
function scope(p) {
    const organizationPartyId = definitions.home(p.organizationPartyId)
    const rights = rightsIn(organizationPartyId)
    return {organizationPartyId, rights, choreIds: rights.hasView ? null : namedChores()}
}
function namedChores() {
    const partyId = me()
    if (!partyId) return []
    const on = Array.from(find(PARTICIPANT, {partyId}).useCache(false).list()).filter(row => active(row))
    return unique(
        [...on, ...rowsIn(OCCURRENCE, "workEffortId", assignedTo(partyId), {outcomeEnumId: null})].map(row => row.choreId)
    )
}
// The times of chores that somebody has now, open or closed
function assignedTo(partyId) {
    const rows = find("mantle.work.effort.WorkEffortAndParty", {partyId, roleTypeId: "Assignee", purposeEnumId: rules.PURPOSE})
        .condition("statusId", "not-in", CLOSED)
        .conditionDate("fromDate", "thruDate", ec.user.nowTimestamp)
        .condition(
            either(
                is().makeCondition("partyStatusId", "is-null", null),
                is().makeCondition("partyStatusId", "not-in", ["WeptDeclined", "WeptUnassigned"])
            )
        )
        .selectField("workEffortId")
        .useCache(false)
        .list()
    return unique(Array.from(rows, row => row.workEffortId))
}
const within = (query, {organizationPartyId, choreIds}) => {
    query.condition("organizationPartyId", organizationPartyId)
    if (choreIds) query.condition("choreId", "in", choreIds)
    return query
}

// ===== a chore =====
// What the rows of chores say besides themselves, each read once for all of them
function around(chores, organizationPartyId, partyIds = []) {
    const participants = Array.from(
        rowsIn(
            PARTICIPANT,
            "choreId",
            chores.map(row => row.choreId)
        )
    )
        .filter(row => active(row))
        .sort((a, b) => Number(a.sequenceNum || 0) - Number(b.sequenceNum || 0))
    const names = lib.partyNames([...partyIds, ...participants.map(row => row.partyId), ...chores.map(row => row.lookPartyId)])
    const nameMap = (entity, key, name) =>
        new Map(rowsIn(entity, key, unique(chores.map(row => row[key]))).map(row => [row[key], row[name] || row[key]]))
    return {
        people: grouped(participants, "choreId"),
        nameOf: partyId => (partyId ? names[partyId] || ec.l10n.localize("Somebody") : null),
        places: nameMap("mantle.facility.Facility", "facilityId", "facilityName"),
        things: nameMap("mantle.product.asset.Asset", "assetId", "assetName"),
        seesResources: access.hasIn(definitions.RESOURCES, organizationPartyId)
    }
}
const resourcesOf = ({facilityId, assetId}, {places, things, seesResources}) => ({
    placeName: places.get(facilityId) || null,
    thingName: things.get(assetId) || null,
    ...(seesResources ? {facilityId: facilityId || null, assetId: assetId || null} : {})
})
// The id and the name of somebody whom a row tells of, by these names of the fields. Who does not see all chores is told of nobody who is neither on the
// chore nor has this time of it (knownIds)
function told(partyId, [idField, nameField], {rights, knownIds, nameOf}) {
    const isTold = rights.hasView || knownIds.includes(partyId)
    return {...(idField ? {[idField]: isTold ? partyId : null} : {}), [nameField]: isTold ? nameOf(partyId) : null}
}
const personsOf = (partyIds, nameOf) => partyIds.map(partyId => ({partyId, name: nameOf(partyId), isMe: partyId === me()}))
const belongings = () => ec.resource.script("component://mr-mantle/service/mantle/product/BelongingAccess.js")
// A place of the household and those in it, for who sees its places; none of one of elsewhere
function placesAt(facilityId, organizationPartyId) {
    const {home, inside, places} = belongings()
    const ids = inside(facilityId, places(home(organizationPartyId)))
    return ids.length ? ids : ["_NA_"]
}
// find#Chores
function findChores(p) {
    const asked = scope(p)
    const query = within(find(CHORE), asked).useCache(false).orderBy("choreName,choreId")
    const [choreId, statusId, words] = [text(p.choreId), text(p.statusId), text(p.text)]
    if (choreId) query.condition("choreId", choreId)
    if (statusId) query.condition("statusId", statusId)
    if (text(p.facilityId)) query.condition("facilityId", "in", placesAt(text(p.facilityId), p.organizationPartyId))
    if (text(p.assetId)) {
        // for who sees the things
        belongings().home(p.organizationPartyId)
        query.condition("assetId", text(p.assetId))
    }
    if (words) query.condition(is().makeCondition("choreName", "like", likeText(words)).ignoreCase())
    // a file has all of them, however many a household has
    const result = lib.page(query, p, "choreList", query.count(), {noLimitCap: Infinity})
    result.choreList = dressed(result.rows, asked)
    delete result.rows
    return result
}
// search#Chores: the chores that find#Chores answers for these words, for a list of what is found: no more is read of them than their row. Those that go on come
// before the ones that ended, whoever asks for a few. {choreList: [{choreId, choreName, statusId}], hasMore}
function search(p) {
    const words = text(p.text)
    const most = Math.min(50, Math.max(1, Number(p.limit) || 10))
    if (!words) return {choreList: [], hasMore: false}
    const found = named(words, scope(p))
    const isOver = row => Number(row.statusId === "ChoreEnded")
    return {choreList: found.sort((a, b) => isOver(a) - isOver(b)).slice(0, most), hasMore: found.length > most}
}
// The ones that go on, for what a guest may be invited to (party/HouseholdInvited.js)
const going = words => named(words, scope({})).filter(row => row.statusId !== "ChoreEnded")
function named(words, asked) {
    if (asked.choreIds && !asked.choreIds.length) return []
    const query = within(find(CHORE), asked).selectField("choreId,choreName,statusId").orderBy("choreName,choreId")
    if (words) query.condition(is().makeCondition("choreName", "like", likeText(words)).ignoreCase())
    return Array.from(query.limit(FEW).useCache(false).list(), row => lib.pick(row, ["choreId", "choreName", "statusId"]))
}
function dressed(chores, {organizationPartyId, rights}) {
    if (!chores.length) return []
    const choreIds = chores.map(row => row.choreId)
    const open = Array.from(
        find(DETAIL).condition("choreId", "in", choreIds).condition("statusId", "not-in", CLOSED).useCache(false).list()
    )
    const next = byKey(open, "choreId")
    const assigned = assignments(open.map(row => row.workEffortId))
    const lastDone = byKey(rowsIn("mantle.work.chore.ChoreLastDone", "choreId", choreIds, {outcomeEnumId: "ChoDone"}), "choreId")
    const about = around(chores, organizationPartyId, Array.from(assigned.values()).flat())
    return chores.map(row => {
        const people = about.people.get(row.choreId) || []
        const own = people.find(each => each.partyId === me())
        const zone = definitions.zoneOf(row)
        const time = next.get(row.choreId)
        const assigneeIds = assigned.get(time?.workEffortId) || []
        const knownIds = [...people.map(each => each.partyId), ...assigneeIds]
        return {
            ...lib.pick(row, ["choreId", "choreName", "instructions", "statusId", "scheduleEnumId", "rrule", "intervalUomId"]),
            ...lib.pick(row, ["dueTime", "timeZone", "assignmentEnumId", "passedEnumId", "helpNote", "lookReason"]),
            intervalQuantity: row.intervalQuantity == null ? null : Number(row.intervalQuantity),
            firstDueDate: dayText(row.firstDueDate),
            lookRequired: yes(row.lookRequired),
            ...told(row.lookPartyId, ["lookPartyId", "lookName"], {rights, knownIds, nameOf: about.nameOf}),
            ...resourcesOf(row, about),
            personList: people.map(each => ({
                partyId: each.partyId,
                name: about.nameOf(each.partyId),
                isMe: each === own,
                awayThruDate: dayText(each.awayThruDate)
            })),
            isMine: !!own,
            reminder: own?.reminderMethodEnumId
                ? {
                      reminderMinutes: own.reminderMinutes == null ? null : Number(own.reminderMinutes),
                      reminderTime: own.reminderTime,
                      reminderMethodEnumId: own.reminderMethodEnumId
                  }
                : null,
            lastDoneDay: zones.dayIn(lastDone.get(row.choreId)?.lastDoneDate, zone) || null,
            next: time
                ? {
                      ...dueOf(time, row, zone),
                      workEffortId: time.workEffortId,
                      isStarted: time.statusId === "WeInProgress",
                      personList: personsOf(assigneeIds, about.nameOf)
                  }
                : null,
            mayEdit: definitions.mayEdit(
                row,
                people.map(each => each.partyId),
                rights
            ),
            revision: Number(row.revision)
        }
    })
}

// ===== one time of a chore =====
// Who has each of these tasks now: Map of workEffortId to party ids
function assignments(workEffortIds) {
    const rows = rowsIn(PARTY, "workEffortId", workEffortIds, {roleTypeId: "Assignee"}).filter(row => active(row) && isOn(row))
    return new Map(Array.from(grouped(rows, "workEffortId"), ([id, list]) => [id, unique(list.map(row => row.partyId))]))
}
// When it is due, in the chore's zone: the day it was moved to, else the one the schedule gave it
function dueOf(time, chore, zone) {
    const dueDate = dayText(time.movedDate) || dayText(time.scheduledDate)
    const today = zones.dayIn(ec.user.nowTimestamp, zone)
    return {
        dueDate,
        dueTime: dueDate ? time.movedTime || chore.dueTime || null : null,
        isMoved: !!time.movedDate,
        isLate: !!dueDate && !time.outcomeEnumId && dueDate < today,
        isDue: !!dueDate && !time.outcomeEnumId && dueDate <= today
    }
}
// The answers for rows of ChoreOccurrenceDetail, with what the user may do with each (ChoreAccess.js may)
function timesOf(rows, {organizationPartyId, rights}) {
    if (!rows.length) return []
    const chores = byKey(rowsIn(CHORE, "choreId", unique(rows.map(row => row.choreId))), "choreId")
    const assigned = assignments(rows.map(row => row.workEffortId))
    const looked = looks.lookOf(rows, chores, organizationPartyId, me())
    const others = rows.flatMap(row => [
        ...[row.turnPartyId, row.doneByPartyId, row.lookedByPartyId],
        ...(looked.get(row.workEffortId)?.who || [])
    ])
    const about = around(Array.from(chores.values()), organizationPartyId, [...others, ...Array.from(assigned.values()).flat()])
    const doersOf = people.doers(organizationPartyId, rights)
    // asked only for who might, as it reads what became of the next one of each
    const mayBeTheirs = row => CLOSED.includes(row.statusId) && (rights.hasEdit || row.closedByPartyId === me())
    const undos = undosOf(rows.filter(mayBeTheirs).map(row => ({chore: chores.get(row.choreId), work: row, time: row})))
    return rows.map(row => {
        const chore = chores.get(row.choreId)
        const zone = definitions.zoneOf(chore)
        const assigneeIds = assigned.get(row.workEffortId) || []
        const namedIds = (about.people.get(row.choreId) || []).map(each => each.partyId)
        const look = looked.get(row.workEffortId)
        const {question = null, note = null, who = [], mayLook = false, alone = null} = look || {}
        const values = rules.valuesOf({
            ...{work: row, occurrence: row, namedIds, assigneeIds, rights},
            look: {asksLook: !!look, isWaiting: !!question, mayLook, isAlone: !!alone}
        })
        const isOpen = values.isOpen
        const undoThruDate = undos.get(row.workEffortId)?.thruDate || null
        const knownIds = [...namedIds, ...assigneeIds]
        const known = {rights, knownIds, nameOf: about.nameOf}
        const isAsker = !!question && question.askedByPartyId === me()
        const may = rules.may({...values, isHere: true, isUndoTime: !!undoThruDate})
        // who looks is told who is said to have done it, whoever that is. Nobody else is, of one that is not done yet
        const isToldDoer = isAsker || may.look
        const doer = {
            partyId: isOpen && !isToldDoer ? null : row.doneByPartyId,
            known: isOpen ? {...known, rights: {hasView: true}} : known
        }
        return {
            workEffortId: row.workEffortId,
            choreId: row.choreId,
            choreName: row.workEffortName || chore.choreName,
            ...resourcesOf(chore, about),
            helpNote: chore.helpNote,
            // as it was when the time was made; who looks, those whom the user may know of
            lookReason: look?.reason || null,
            lookPersonList: personsOf(
                who.filter(partyId => rights.hasView || knownIds.includes(partyId)),
                about.nameOf
            ),
            isReady: !!question,
            lookRequestId: isAsker || mayLook ? question.workHelpRequestId : null,
            isLookForAnyone: !!question && !question.askedPartyId,
            lookProblem: alone && may.works && !question ? ec.l10n.localize(alone) : null,
            lookNote: note && (values.isAssignee || note.askedByPartyId === me()) ? note.text : null,
            state: isOpen
                ? row.statusId === "WeInProgress"
                    ? "started"
                    : "todo"
                : STATES[row.outcomeEnumId] || (row.statusId === "WeCancelled" ? "skipped" : "done"),
            ...dueOf(row, chore, zone),
            personList: personsOf(assigneeIds, about.nameOf),
            isMine: values.isAssignee,
            isForAnyone: isOpen && values.isForAnyone,
            ...told(row.turnPartyId, ["turnPartyId", "turnName"], known),
            ...told(doer.partyId, ["doneByPartyId", "doneByName"], doer.known),
            // the day and never the time of day
            doneDay: (!isOpen && zones.dayIn(row.doneDate, zone)) || null,
            outcomeNote: row.outcomeNote,
            coveredCount: Number(row.coveredCount || 0),
            ...told(row.lookedByPartyId, [null, "lookedByName"], known),
            may,
            // the page asks find#ChorePeople who that may be
            mayNameDoer: (may.done || may.ready) && doersOf(knownIds).length > 0,
            undoThruDate,
            revision: Number(row.revision)
        }
    })
}
// Times by their ids, a Map, for a service that has asked who sees them (ChoreActs.js)
function timesById(workEffortIds, organizationPartyId) {
    const rows = workEffortIds.length
        ? Array.from(find(DETAIL).condition("workEffortId", "in", workEffortIds).useCache(false).list())
        : []
    return byKey(timesOf(rows, {organizationPartyId, rights: rightsIn(organizationPartyId)}), "workEffortId")
}
const byDue = (a, b) =>
    String(a.dueDate || "9999").localeCompare(String(b.dueDate || "9999")) ||
    String(a.dueTime || "").localeCompare(String(b.dueTime || "")) ||
    a.choreName.localeCompare(b.choreName)
const openTimes = asked =>
    within(find(DETAIL), asked).condition("purposeEnumId", rules.PURPOSE).condition("statusId", "not-in", CLOSED).useCache(false)

// find#MyChores
function findMine(p) {
    const asked = scope(p)
    const partyId = me()
    const zone = zones.organizationZone(asked.organizationPartyId)
    const today = zones.dayIn(ec.user.nowTimestamp, zone)
    const last = lib.addDays(today, Math.min(31, Math.max(0, Number(text(p.daysAhead) || 7))))
    const sectionOf = ({dueDate, isMine, isForAnyone}) => {
        if (dueDate && dueDate > last) return null
        if (isMine) return !dueDate ? "anytime" : dueDate <= today ? "todo" : "coming"
        return isForAnyone ? "anyone" : null
    }
    const open = timesOf(Array.from(openTimes(asked).orderBy("scheduledDate,workEffortId").limit(FEW).list()), asked)
        .map(time => ({...time, section: sectionOf(time)}))
        .filter(time => time.section)
    const isPutOff = putOff(open, partyId)
    // also what somebody else did and the user said so, or looked at
    const closed = within(find(DETAIL), asked)
        .condition(either(...["doneByPartyId", "closedByPartyId"].map(field => is().makeCondition(field, "in", [partyId]))))
        .condition("outcomeEnumId", "in", ["ChoDone", "ChoSkipped"])
        .condition("doneDate", "greater-equals", zones.dayStart(today, zone))
        .orderBy("-doneDate")
        .limit(100)
        .useCache(false)
        .list()
    return {
        occurrenceList: [
            ...open.sort(byDue).map(time => ({...time, isPutOff: isPutOff(time)})),
            ...timesOf(Array.from(closed), asked).map(time => ({...time, section: "done", isPutOff: false}))
        ]
    }
}
// Whether the user put a time off their Today (snooze#UserTodayItem): by their own part in it, or of one that nobody has by a row that says so, which counts
// for nothing once they have a part
function putOff(times, partyId) {
    const isLater = row => lib.ms(row.snoozedThruDate) > lib.ms(ec.user.nowTimestamp)
    const later = (entity, list, isTheirs = () => true) => {
        const ids = list.map(time => time.workEffortId)
        const rows = ids.length ? Array.from(rowsIn(entity, "workEffortId", ids, {partyId})) : []
        return rows.filter(row => isTheirs(row) && isLater(row)).map(row => row.workEffortId)
    }
    const theirs = times.filter(time => time.isMine)
    const nobodys = times.filter(time => !time.isMine)
    const ids = new Set([...later(PARTY, theirs, row => active(row) && isOn(row)), ...later(SNOOZE, nobodys)])
    return time => ids.has(time.workEffortId)
}
// count#MyDueChores: the times that findMine has as theirs to do, by one find, less those that they put off or that wait for a look
function countDue(p) {
    const organizationPartyId = definitions.home(p.organizationPartyId)
    const partyId = me()
    if (!partyId) return {dueCount: 0, lateCount: 0}
    const today = zones.dayIn(ec.user.nowTimestamp, zones.organizationZone(organizationPartyId))
    const by = name => is().makeCondition(name, "less-equals", today)
    const rows = Array.from(
        find(OF_PERSON, {partyId, roleTypeId: "Assignee", organizationPartyId, purposeEnumId: rules.PURPOSE, outcomeEnumId: null})
            .condition("statusId", "not-in", CLOSED)
            .condition(
                either(
                    by("movedDate"),
                    is().makeCondition([is().makeCondition("movedDate", "is-null", null), by("scheduledDate")], "and")
                )
            )
            .conditionDate("fromDate", "thruDate", ec.user.nowTimestamp)
            .useCache(false)
            .list()
    ).filter(row => isOn({roleTypeId: "Assignee", statusId: row.partyStatusId}))
    const isOff = row => row.lookRequestId || lib.ms(row.snoozedThruDate) > lib.ms(ec.user.nowTimestamp)
    const due = Array.from(grouped(rows, "workEffortId").values()).filter(list => !list.some(isOff))
    const isLate = ([row]) => {
        const zone = definitions.zoneOf({...lib.pick(row, ["organizationPartyId", "facilityId"]), timeZone: row.choreTimeZone})
        return dueOf(row, row, zone).isLate
    }
    return {dueCount: due.length, lateCount: due.filter(isLate).length}
}
// find#ChoreOccurrences
function findTimes(p) {
    const asked = scope(p)
    const [choreId, facilityId, partyId] = [text(p.choreId), textOrNull(p.facilityId), text(p.partyId)]
    const doneDays = [text(p.doneFromDate), text(p.doneThruDate)].map(value => value && lib.calendarDateText(value))
    const isOpen = partyId
        ? true
        : doneDays.some(Boolean)
          ? false
          : given(p, "isOpen") && p.isOpen != null && p.isOpen !== ""
            ? yes(p.isOpen)
            : null
    const query =
        isOpen === true
            ? openTimes(asked).orderBy("scheduledDate,workEffortId")
            : within(find(DETAIL), asked).orderBy("-scheduledDate,-doneDate,workEffortId")
    if (isOpen === false) query.condition("statusId", "in", CLOSED)
    // one that was taken back or paused away was no time of it
    query.condition(
        either(
            is().makeCondition("outcomeEnumId", "is-null", null),
            is().makeCondition("outcomeEnumId", "not-equals", "ChoWithdrawn")
        )
    )
    if (choreId) query.condition("choreId", choreId)
    if (p.workEffortIdList) {
        const ids = Array.from(p.workEffortIdList, text)
        query.condition("workEffortId", "in", ids.length ? ids : [null])
    }
    if (facilityId) query.condition("facilityId", facilityId)
    if (partyId) query.condition("workEffortId", "in", assignedTo(partyId))
    for (const [field, operator] of [
        ["fromDate", "greater-equals"],
        ["thruDate", "less-equals"]
    ])
        if (text(p[field])) {
            const day = lib.calendarDateText(p[field])
            const by = name => is().makeCondition(name, operator, day)
            query.condition(
                either(
                    by("movedDate"),
                    is().makeCondition([is().makeCondition("movedDate", "is-null", null), by("scheduledDate")], "and")
                )
            )
        }
    // the days as the household has them
    const zone = zones.organizationZone(asked.organizationPartyId)
    const [doneFrom, doneThru] = doneDays
    if (doneFrom) query.condition("doneDate", "greater-equals", zones.dayStart(doneFrom, zone))
    if (doneThru) query.condition("doneDate", "less", zones.dayStart(lib.addDays(doneThru, 1), zone))
    const result = lib.page(query.useCache(false), p, "occurrenceList", query.count(), {noLimitCap: FEW})
    result.occurrenceList = timesOf(result.rows, asked)
    delete result.rows
    return result
}
;({findChores, search, going, findMine, countDue, findTimes, timesById})
