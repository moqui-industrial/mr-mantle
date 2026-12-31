// The times of a household's chores as they are made, closed and withdrawn (ChoreServices.xml; mr-home plan/design-home-auto.md §4.2): the open one of a
// chore, the next one as it closes whoever closed it, a pause, an end, a Done that is taken back, and the job. ChoreRule.js says which day and whose turn.
//
// A chore has one open time at the most. Every change here holds the chore first, then the task, then its occurrence (hold), and looks what is there
// before it writes, so that of two closings, a closing and a change of the chore, or two runs of the job, the second finds what the first did. A find that
// holds a row reads it anew; any other may answer what the transaction read before. Other writers of a task hold its chore first too (WorkFieldRules.js
// lock, WorkPeriods.js lockWork, the rule ChoreOccurrenceHeld). Who may do it was asked before; what is written here is written for the chore's own
// household and in its zone, never those of the request, which may be a phone's: a service runs it apart().
//
// Not inert: whose request it is counts at each call. CC0 plus patent grant.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {find, one, uncheckedCall, denied, active, ms} = lib
const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const zones = ec.resource.script("component://mr-mantle/service/mantle/party/TimeZones.js")
const chores = ec.resource.script("component://mr-mantle/service/mantle/work/ChoreAccess.js")
const rule = ec.resource.script("component://mr-mantle/service/mantle/work/ChoreRule.js")
const {CHORE, OCCURRENCE, CLOSED, PURPOSE, FLOW, peopleOf, isOn, own} = chores
const DETAIL = OCCURRENCE + "Detail"
const WORK = "mantle.work.effort.WorkEffort"
const PARTY = WORK + "Party"
const [DONE, SKIPPED, PASSED, WITHDRAWN] = ["ChoDone", "ChoSkipped", "ChoPassed", "ChoWithdrawn"]
const SCHEDULE = ["scheduleEnumId", "rrule", "intervalQuantity", "intervalUomId", "firstDueDate"]
// The turns that are looked back on for the last one of somebody who is still on the chore
const TURNS = 50
const L = text => ec.l10n.localize(text)
const dayText = value => lib.calendarDateText(value) || null
const isClosed = work => CLOSED.includes(work.statusId)

// The time zone of a chore's days and times: its own, else that of the home it is at, else its household's
const zoneOf = ({timeZone, facilityId, organizationPartyId}) =>
    timeZone || zones.facilityChainZone(facilityId)?.timeZone || zones.organizationZone(organizationPartyId)
// Runs body as the server's own work, in the transaction of the call: the request's household, filters and rights count for nothing in it. Only a
// service may (ec.artifactExecution.runAsSystem)
const apart = body => ec.artifactExecution.runAsSystem(() => own(body))

// ===== the rows, held =====
const holdChore = choreId => find(CHORE, {choreId}).useCache(false).forUpdate(true).one()
// The chore of a task, held until the transaction ends, so before the task itself; null for a task that is none
function holdChoreOf(workEffortId) {
    if (!households.ids().length) return null
    const occurrence = one(OCCURRENCE, {workEffortId})
    return occurrence ? holdChore(occurrence.choreId) : null
}
// One time of a chore with its chore and its task as they are now, held: {chore, work, time}; null for a task that is none
function hold(workEffortId) {
    const chore = holdChoreOf(workEffortId)
    if (!chore) return null
    const work = find(WORK, {workEffortId}).useCache(false).forNoKeyUpdate(true).one()
    return {chore, work, time: find(OCCURRENCE, {workEffortId}).useCache(false).forUpdate(true).one()}
}
// The open time of a chore that is held: its id, or null
function openOf(choreId) {
    const rows = find(DETAIL, {choreId, outcomeEnumId: null})
        .condition("statusId", "not-in", CLOSED)
        .orderBy("scheduledDate,workEffortId")
    return Array.from(rows.useCache(false).list())[0]?.workEffortId || null
}
const write = (time, fields) =>
    uncheckedCall("update#" + OCCURRENCE, {workEffortId: time.workEffortId, ...fields, revision: Number(time.revision) + 1})
const writeTask = (workEffortId, fields) => uncheckedCall("update#" + WORK, {workEffortId, ...fields})
const writeChore = (chore, fields) =>
    uncheckedCall("update#" + CHORE, {choreId: chore.choreId, ...fields, revision: Number(chore.revision) + 1})

// ===== what the rule asks =====
const dueDayOf = time => dayText(time.movedDate) || dayText(time.scheduledDate)
const dueOf = (chore, time, zone) => rule.dueDate(dueDayOf(time), time.movedTime || chore.dueTime, zone)
// The closed times of a chore, those that were withdrawn left out, the last one first
const closedOf = choreId =>
    find(OCCURRENCE, {choreId})
        .condition("outcomeEnumId", "in", [DONE, SKIPPED, PASSED])
        .orderBy("-doneDate,-scheduledDate,-workEffortId")
        .useCache(false)
function lastOf(time, zone) {
    const isPassed = time.outcomeEnumId === PASSED
    return {
        scheduledDay: dayText(time.scheduledDate),
        closedDay: (isPassed && dueDayOf(time)) || zones.dayIn(time.doneDate, zone),
        isDone: time.outcomeEnumId === DONE
    }
}
const usedDays = (choreId, fromDay) =>
    Array.from(closedOf(choreId).condition("scheduledDate", "greater-equals", fromDay).list(), row => dayText(row.scheduledDate))
// What the rule goes by for a chore, now
function around(chore, now) {
    const zone = zoneOf(chore)
    return {now, zone, today: zones.dayIn(now, zone), movesOn: chore.passedEnumId === "ChpMovesOn"}
}
function nextOf(chore, time, {zone, today, movesOn}) {
    const last = lastOf(time, zone)
    const from = [last.scheduledDay, last.closedDay].filter(Boolean).sort()[0]
    return rule.next({schedule: chore, last, today, movesOn, usedDays: usedDays(chore.choreId, from)})
}
// The first date of a chore that nothing is open of. Where its schedule changed, the last day of the old one says nothing of the new one
function openingOf(chore, {zone, today}, isChanged) {
    const [time] = Array.from(closedOf(chore.choreId).limit(1).list())
    const last = time ? lastOf(time, zone) : null
    if (last && isChanged) last.scheduledDay = null
    return rule.opening({schedule: chore, last, today, usedDays: usedDays(chore.choreId, today)})
}
// Those who are on a chore, in their order; none for one that is for anyone
const orderOf = chore =>
    chore.assignmentEnumId === "ChaAnyone"
        ? []
        : peopleOf(chore.choreId).map(({partyId, awayThruDate}) => ({
              partyId,
              awayThruDay: dayText(awayThruDate),
              hasLeft: !households.membershipOf(chore.organizationPartyId, partyId)
          }))
function turnOf(chore, order, {today}, dueDay, currentId = null) {
    const lastTurns = Array.from(closedOf(chore.choreId).limit(TURNS).list(), row => row.turnPartyId).filter(Boolean)
    return rule.turn({order, lastTurns, currentId, day: dueDay && dueDay > today ? dueDay : today})
}

// ===== who has it =====
const assignees = workEffortId =>
    Array.from(find(PARTY, {workEffortId, roleTypeId: "Assignee"}).useCache(false).list()).filter(row => active(row) && isOn(row))
const give = (workEffortId, partyId) =>
    uncheckedCall("create#" + PARTY, {workEffortId, partyId, roleTypeId: "Assignee", statusId: "WeptAssigned"})
const take = (rows, now) => {
    for (const {workEffortPartyId} of rows) uncheckedCall("update#" + PARTY, {workEffortPartyId, thruDate: now})
}

// ===== a time is made, withdrawn and opened again =====
// Opens the time of a day (null: with no date) of a chore that has none open: a new one, or the one of that day that was withdrawn, which is the same
// to-do on a phone. Answers its id
function open(chore, day, about) {
    const {choreId} = chore
    const withdrawn = find(OCCURRENCE, {choreId, outcomeEnumId: WITHDRAWN, scheduledDate: day})
        .orderBy("-occurrenceKey")
        .useCache(false)
    const [before] = Array.from(withdrawn.list())
    const turnPartyId = turnOf(chore, orderOf(chore), about, day)
    if (before) {
        const {workEffortId} = before
        const {work, time} = hold(workEffortId)
        openAgain(work, {...taskOf(chore), estimatedCompletionDate: rule.dueDate(day, chore.dueTime, about.zone)})
        write(time, {...EMPTY, movedDate: null, movedTime: null, turnPartyId, timeZone: about.zone})
        take(assignees(workEffortId), about.now)
        if (turnPartyId) give(workEffortId, turnPartyId)
        return workEffortId
    }
    const {workEffortId} = uncheckedCall("create#" + WORK, {
        ...taskOf(chore),
        workEffortTypeEnumId: "WetTask",
        purposeEnumId: PURPOSE,
        statusFlowId: FLOW,
        visibilityEnumId: "WevWorkGroup",
        statusId: "WeInPlanning",
        resolutionEnumId: "WerUnresolved",
        organizationPartyId: chore.organizationPartyId,
        ownerPartyId: chore.organizationPartyId,
        estimatedCompletionDate: rule.dueDate(day, chore.dueTime, about.zone)
    })
    uncheckedCall("create#" + OCCURRENCE, {
        workEffortId,
        choreId,
        occurrenceKey: keyOf(choreId, day),
        scheduledDate: day,
        timeZone: about.zone,
        turnPartyId,
        revision: 1
    })
    if (turnPartyId) give(workEffortId, turnPartyId)
    return workEffortId
}
const taskOf = ({choreName, instructions}) => ({workEffortName: choreName, description: instructions || null})
// Its day, or the next number of those with no date
function keyOf(choreId, day) {
    if (day) return day
    let number = find(OCCURRENCE, {choreId, scheduledDate: null}).count() + 1
    while (one(OCCURRENCE, {choreId, occurrenceKey: String(number)})) number++
    return String(number)
}
// What a closing writes on a time, emptied
const EMPTY = Object.fromEntries(
    [
        "outcomeEnumId",
        "doneByPartyId",
        "closedByPartyId",
        "doneDate",
        "outcomeNote",
        "coveredCount",
        "lookedByPartyId",
        "lookedDate"
    ].map(field => [field, null])
)
const openAgain = ({workEffortId}, fields = {}) =>
    writeTask(workEffortId, {
        statusId: "WeInPlanning",
        resolutionEnumId: "WerUnresolved",
        percentComplete: null,
        actualStartDate: null,
        actualCompletionDate: null,
        ...fields
    })
// Closes a time as one that was not: its outcome is written first, so that the rule makes no next one of it
function withdraw(workEffortId) {
    const {time} = hold(workEffortId)
    write(time, {...EMPTY, outcomeEnumId: WITHDRAWN})
    writeTask(workEffortId, {statusId: "WeCancelled", resolutionEnumId: "WerWontComplete"})
}
function withdrawOpen(choreId) {
    const workEffortId = openOf(choreId)
    if (workEffortId) withdraw(workEffortId)
    return workEffortId
}

// ===== the open time after a chore, its people or its zone changed =====
// Brings the open time of an active chore, which is held, in step with it, and makes one where there is none. before: the chore as it was, null where it
// did not change. A new schedule moves the open one while it is to do and nobody moved it, and else counts from the next. Its day and its time of day
// stay the same in another zone. Answers {workEffortId}, or {isEnded} for a schedule that has no day left, with nothing changed
function settle(choreId, {before = null, now = ec.user.nowTimestamp} = {}) {
    const chore = holdChore(choreId)
    if (chore.statusId !== "ChoreActive") return {}
    const about = around(chore, now)
    const isChanged = !!before && SCHEDULE.some(field => plain(before[field]) !== plain(chore[field]))
    const openId = openOf(choreId)
    let held = openId ? hold(openId) : null
    if (!held || (isChanged && held.work.statusId === "WeInPlanning" && !held.time.movedDate)) {
        const {day, isEnded} = openingOf(chore, about, isChanged)
        if (isEnded) return {isEnded}
        if (!held) return {workEffortId: open(chore, day, about)}
        if (day !== dayText(held.time.scheduledDate)) {
            // that day was withdrawn, so it has a to-do already
            if (find(OCCURRENCE, {choreId, outcomeEnumId: WITHDRAWN, scheduledDate: day}).count()) {
                withdraw(openId)
                return {workEffortId: open(chore, day, about)}
            }
            write(held.time, {scheduledDate: day, occurrenceKey: keyOf(choreId, day)})
            held = hold(openId)
        }
    }
    words(chore, held.work, before)
    seat(chore, held, about)
    putDue(chore, openId, about)
    return {workEffortId: openId}
}
const plain = value => String((value instanceof Date ? dayText(value) : value) ?? "")
// The name and the text of the chore, unless they were changed for this one time
function words(chore, work, before) {
    if (!before) return
    const [was, is] = [taskOf(before), taskOf(chore)]
    const changed = Object.keys(is).filter(
        field => plain(was[field]) !== plain(is[field]) && plain(work[field]) === plain(was[field])
    )
    if (changed.length) writeTask(work.workEffortId, lib.pick(is, changed))
}
// Whose turn it is, when who had it is away, gone or on the chore no more. It stays as it is for who has begun, for somebody else who took it, and when it was
// given up for anyone to take
function seat(chore, {work, time}, about) {
    if (work.statusId !== "WeInPlanning") return
    const before = time.turnPartyId || null
    const order = orderOf(chore)
    const turnPartyId = turnOf(chore, order, about, dueDayOf(time), before)
    if (turnPartyId === before) return
    const rows = assignees(work.workEffortId)
    const theirs = rows.filter(row => row.partyId === before)
    const isGivenUp = !!before && order.some(each => each.partyId === before && !each.hasLeft)
    if (!theirs.length && (rows.length || isGivenUp)) return
    write(time, {turnPartyId})
    take(theirs, about.now)
    if (turnPartyId && !rows.some(row => row.partyId === turnPartyId)) give(work.workEffortId, turnPartyId)
}
// When it is due, worked out again
function putDue(chore, workEffortId, {zone}) {
    const {work, time} = hold(workEffortId)
    const due = dueOf(chore, time, zone)
    if (ms(due) !== ms(work.estimatedCompletionDate)) writeTask(workEffortId, {estimatedCompletionDate: due})
    if (time.timeZone !== zone) write(time, {timeZone: zone})
}

// ===== a time closed =====
// advance#ChoreOccurrence, by the rule of the task's service (WorkEffort.secas.xml): a time that somebody closed is written so, where its closer has not
// done that already, and the next one is made. An error is logged and leaves the closing as it is, for the job to go on from
function closed(workEffortId) {
    const closerPartyId = ec.user.userAccount?.partyId || null
    const now = ec.user.nowTimestamp
    try {
        apart(() => advance(workEffortId, closerPartyId, now))
    } catch (error) {
        const choreId = one(OCCURRENCE, {workEffortId})?.choreId
        ec.logger.error(`Chore ${choreId} has no next time after ${workEffortId}: ${error?.message ?? error}`)
    }
}
function advance(workEffortId, closerPartyId, now) {
    const held = hold(workEffortId)
    if (!held || !isClosed(held.work) || held.time.outcomeEnumId === WITHDRAWN) return
    const {chore, work, time} = held
    // from a task's service, REST or a phone: it was the caller, now
    if (!time.outcomeEnumId)
        write(time, {
            outcomeEnumId: work.statusId === "WeCancelled" ? SKIPPED : DONE,
            doneByPartyId: time.doneByPartyId || closerPartyId,
            closedByPartyId: time.closedByPartyId || closerPartyId,
            doneDate: time.doneDate || now
        })
    goOn(chore, workEffortId, now)
}
// The next time after one that is closed, unless one is open; a chore with no date left ends. Answers the id of the new one, or null
function goOn(chore, workEffortId, now) {
    if (chore.statusId !== "ChoreActive" || openOf(chore.choreId)) return null
    const about = around(chore, now)
    const {time} = hold(workEffortId)
    const {day, coveredCount, isEnded} = nextOf(chore, time, about)
    if (coveredCount !== Number(time.coveredCount || 0)) write(time, {coveredCount})
    if (!isEnded) return open(chore, day, about)
    writeChore(chore, {statusId: "ChoreEnded"})
    return null
}
// Takes the closing of a time back: the next one that it made is withdrawn, the chore that it ended is active again, and the time is to do as it was,
// with its move and whoever has it. Who may, and until when, the caller has asked (reopen#ChoreOccurrence), as it holds what it reads by hold().
// Answers {withdrawnWorkEffortId}
function takeBack(workEffortId) {
    return own(() => {
        const held = hold(workEffortId)
        const {chore, work, time} = held || {}
        if (!held || !isClosed(work) || ![DONE, SKIPPED].includes(time.outcomeEnumId))
            denied("NOTHING_TO_UNDO", L("This is not done, or it cannot be taken back"))
        // one that was ended or paused by a person has no more to do
        const isLast = () => nextOf(chore, time, around(chore, ec.user.nowTimestamp)).isEnded
        if (chore.statusId === "ChorePaused" || (chore.statusId === "ChoreEnded" && !isLast()))
            denied("CHORE_NOT_ACTIVE", L("This chore is paused or has ended"))
        const withdrawnWorkEffortId = withdrawOpen(chore.choreId)
        if (chore.statusId === "ChoreEnded") writeChore(chore, {statusId: "ChoreActive"})
        openAgain(work)
        write(time, EMPTY)
        return {withdrawnWorkEffortId}
    })
}

// ===== a date that another service writes =====
// The change of the date of an open time by a task's service or a phone (ChoreAccess.js guard, which has asked and holds them), before the task is
// written: what is kept of the move, with the row's own date by it. The start of a day where the user is means the day alone, at the chore's time of day.
// A date taken off puts it back where the schedule had it
function moved(row, {chore, time}) {
    const zone = zoneOf(chore)
    const to = {movedDate: null, movedTime: null}
    if (row.estimatedCompletionDate) {
        const due = ms(row.estimatedCompletionDate)
        const theirs = ec.user.timeZone
        const theirDay = zones.dayIn(due, theirs)
        const isDay = ms(zones.dayStart(theirDay, theirs)) === due
        const [day, clock] = isDay ? [theirDay, null] : zones.wallIn(due, zone).split(" ")
        Object.assign(to, rule.movedTo({day, time: clock, scheduledDay: dayText(time.scheduledDate), dueTime: chore.dueTime}))
    }
    row.estimatedCompletionDate = dueOf(chore, {scheduledDate: time.scheduledDate, ...to}, zone)
    return {...to, timeZone: zone}
}

// ===== the job =====
// run#ChoreAdvance, every quarter of an hour: the open times whose zone is another now get their day and time in it, those of a chore that moves on are
// closed when their day is over, what a closing left undone is done, and an active chore with nothing open gets its next time. Each is one find of what
// there is to do; of the times it reads the open ones alone, by their index, and never the history. One that fails is logged by its chore and the others
// go on. A closed household is left as it is. Sends nothing. Out: {movedCount, passedCount, madeCount}
function run() {
    const counts = {movedCount: 0, passedCount: 0, madeCount: 0}
    if (!households.ids().length) return counts
    const now = ec.user.nowTimestamp
    const shut = Array.from(
        find("mantle.party.HouseholdProfile").condition("closedDate", "is-not-null", null).useCache(false).list(),
        row => row.organizationPartyId
    )
    const list = (query, orderBy = "choreId") => {
        if (shut.length) query.condition("organizationPartyId", "not-in", shut)
        return Array.from(query.orderBy(orderBy).useCache(false).list())
    }
    const each = (rows, count, body) => {
        for (const row of rows) if (alone(row.choreId, () => body(row))) counts[count]++
    }
    const open = () => find(DETAIL, {outcomeEnumId: null, choreStatusId: "ChoreActive"})
    const places = ["organizationPartyId", "facilityId", "choreTimeZone", "timeZone"]
    const inZones = open().condition("statusId", "not-in", CLOSED).selectField(places.join()).distinct(true)
    for (const place of list(inZones, places.join())) {
        if (zoneOf({...lib.pick(place, places), timeZone: place.choreTimeZone}) === place.timeZone) continue
        each(
            list(open().condition("statusId", "not-in", CLOSED).condition(lib.pick(place, places))),
            "movedCount",
            ({choreId}) => {
                settle(choreId, {now})
                return true
            }
        )
    }
    // a day that is over began before now
    const due = open().condition({passedEnumId: "ChpMovesOn"}).condition("statusId", "not-in", CLOSED)
    const over = list(due.condition("estimatedCompletionDate", "less-than", now)).filter(time => isPassed(time, now))
    each(over, "passedCount", ({workEffortId}) => pass(workEffortId, now))
    each(list(open().condition("statusId", "in", CLOSED)), "madeCount", ({workEffortId}) => {
        advance(workEffortId, null, now)
        return true
    })
    each(list(find("mantle.work.chore.ChoreWithNothingOpen", {statusId: "ChoreActive"})), "madeCount", ({choreId}) =>
        mend(choreId, now)
    )
    return counts
}
const isPassed = (time, now) => rule.isOver({dueDay: dueDayOf(time), today: zones.dayIn(now, time.timeZone)})
// Closes a time whose day is over, on that day; its task's rule makes the next one
function pass(workEffortId, now) {
    const {chore, work, time} = hold(workEffortId)
    if (isClosed(work) || chore.statusId !== "ChoreActive" || chore.passedEnumId !== "ChpMovesOn" || !isPassed(time, now))
        return false
    write(time, {outcomeEnumId: PASSED, doneDate: rule.endOf(dueDayOf(time), time.timeZone)})
    writeTask(workEffortId, {statusId: "WeCancelled", resolutionEnumId: "WerWontComplete"})
    return true
}
// The next time of an active chore that has none, after the last one that closed
function mend(choreId, now) {
    const chore = holdChore(choreId)
    if (chore.statusId !== "ChoreActive" || openOf(choreId)) return false
    const [last] = Array.from(closedOf(choreId).limit(1).list())
    return last ? !!goOn(chore, last.workEffortId, now) : !!settle(choreId, {now}).workEffortId
}
// Runs body in a transaction of its own; false for one that failed, which is logged
function alone(choreId, body) {
    ec.message.pushErrors()
    try {
        return ec.transaction.runRequireNew(null, "Error in the next time of a chore", () => own(body))
    } catch (error) {
        ec.logger.error(`The times of chore ${choreId} were not brought up to date: ${error?.message ?? error}`)
        return false
    } finally {
        ec.message.clearErrors()
        ec.message.popErrors()
    }
}
;({
    zoneOf,
    apart,
    holdChoreOf,
    hold,
    openOf,
    write,
    settle,
    withdrawOpen,
    closed,
    takeBack,
    moved,
    run
})
