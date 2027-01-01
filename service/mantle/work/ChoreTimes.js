// The times of a household's chores as they are made, closed and withdrawn (ChoreServices.xml; mr-home plan/design-home-auto.md §4.2): the open one of a
// chore, the next one as it closes whoever closed it, a pause, an end, a Done that is taken back, the reminders of who has it, and the job. ChoreRule.js
// says which day and whose turn, and ChoreActs.js has what a person does with one.
//
// A chore has one open time at the most. Every change here holds the chore first, then the task, then its occurrence (hold), and looks what is there
// before it writes, so that of two closings, a closing and a change of the chore, or two runs of the job, the second finds what the first did. A find that
// holds a row reads it anew; any other may answer what the transaction read before. Other writers of a task hold its chore first too (WorkFieldRules.js
// lock, WorkPeriods.js lockWork, the rules ChoreOccurrenceHeld), and so does a service that asks or answers a question about a time: hold() first, then
// WorkHelp.js, which holds the question. Who may do it was asked before; what is written here is written for the chore's own household and in its zone,
// never those of the request, which may be a phone's: a service runs it apart().
//
// Not inert: whose request it is counts at each call. CC0 plus patent grant.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {find, one, uncheckedCall, denied, active, ms} = lib
const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const zones = ec.resource.script("component://mr-mantle/service/mantle/party/TimeZones.js")
const chores = ec.resource.script("component://mr-mantle/service/mantle/work/ChoreAccess.js")
const rule = ec.resource.script("component://mr-mantle/service/mantle/work/ChoreRule.js")
const looks = ec.resource.script("component://mr-mantle/service/mantle/work/ChoreLooks.js")
const {CHORE, OCCURRENCE, CLOSED, PURPOSE, FLOW, peopleOf, isOn, timeOf, own} = chores
const DETAIL = OCCURRENCE + "Detail"
const WORK = "mantle.work.effort.WorkEffort"
const PARTY = WORK + "Party"
const REMINDER = WORK + "Reminder"
const HELP = "mantle.work.effort.WorkHelpRequest"
const help = () => ec.resource.script("component://mr-mantle/service/mantle/work/WorkHelp.js")
const [DONE, SKIPPED, PASSED, WITHDRAWN] = ["ChoDone", "ChoSkipped", "ChoPassed", "ChoWithdrawn"]
const SCHEDULE = ["scheduleEnumId", "rrule", "intervalQuantity", "intervalUomId", "firstDueDate"]
// The turns that are looked back on for the last one of somebody who is still on the chore
const TURNS = 50
// The reminderSeqId of a reminder that is copied from who is on the chore: any other somebody set on this one time
const COPIED = "CHORE"
// The expectationEnumId of who said yes to help with one time, beside who has it
const HELPS = "WepeInvRequested"
// That of who has one only for having done it, when nobody had it: Undo takes them off again, and nobody who took it before
const DID = "WepeFyi"
// The status of who took a finished one off their own list, on a phone: they have it again when it is taken back
const OFF_LIST = "WeptUnassigned"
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
    const occurrence = timeOf(workEffortId)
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
const LAST_FIRST = "-doneDate,-scheduledDate,-workEffortId"
// The closed times of a chore, those that were withdrawn left out, the last one first
const closedOf = choreId =>
    find(OCCURRENCE, {choreId}).condition("outcomeEnumId", "in", [DONE, SKIPPED, PASSED]).orderBy(LAST_FIRST).useCache(false)
// The moment a time closed: that of the press, or of the look, for which its Done waited (doneDate is then when it was said to be ready)
const closedAt = time => time.lookedDate || time.doneDate
// A chore that comes round some time after it was done counts from when it was, and any other from the look
function lastOf({scheduleEnumId}, time, zone) {
    const isPassed = time.outcomeEnumId === PASSED
    const closedDate = scheduleEnumId === "ChsAfterDone" ? time.doneDate : closedAt(time)
    return {
        scheduledDay: dayText(time.scheduledDate),
        closedDay: (isPassed && dueDayOf(time)) || zones.dayIn(closedDate, zone),
        lookedDay: zones.dayIn(time.lookedDate, zone) || null,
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
    const last = lastOf(chore, time, zone)
    const from = [last.scheduledDay, last.closedDay].filter(Boolean).sort()[0]
    return rule.next({schedule: chore, last, today, movesOn, usedDays: usedDays(chore.choreId, from)})
}
// The first date of a chore that nothing is open of. Where its schedule changed, the last day of the old one says nothing of the new one
function openingOf(chore, {zone, today}, isChanged) {
    const [time] = Array.from(closedOf(chore.choreId).limit(1).list())
    const last = time ? lastOf(chore, time, zone) : null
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
// Held, so that they are read as they are now, and not as the transaction may have read them before it held the chore
const assignees = workEffortId =>
    Array.from(find(PARTY, {workEffortId, roleTypeId: "Assignee"}).useCache(false).forNoKeyUpdate(true).list()).filter(
        row => active(row) && isOn(row)
    )
const give = (workEffortId, partyId, more = {}) =>
    uncheckedCall("create#" + PARTY, {workEffortId, partyId, roleTypeId: "Assignee", statusId: "WeptAssigned", ...more})
const take = (rows, now, more = {}) => {
    for (const {workEffortPartyId} of rows) uncheckedCall("update#" + PARTY, {workEffortPartyId, thruDate: now, ...more})
}
const isHelp = row => row.expectationEnumId === HELPS
// Takes a time, which is held, off somebody who has it, with what was asked about it: anyone may take it then, and nobody has it, who helped neither. Who only
// helps takes themself off alone. Whose turn it was stays as it is. By a service inside apart()
function giveUp({chore, work, time}, partyId) {
    const {workEffortId, statusId} = work
    const all = assignees(workEffortId)
    const own = all.filter(row => row.partyId === partyId)
    const isHelper = own.every(isHelp) && !all.every(isHelp)
    take(isHelper ? own : all, ec.user.nowTimestamp)
    endQuestions(workEffortId, row => !isHelper || [row.askedByPartyId, row.answeredByPartyId].includes(partyId))
    write(time, {})
    // who had it worked on it, and nobody has begun with it now
    if (!isHelper && statusId === "WeInProgress") writeTask(workEffortId, {statusId: "WeInPlanning", actualStartDate: null})
    remind(chore, workEffortId)
}
// The same for who is on the chore or in the household no more: one that they had by a swap goes back to whose turn it is, while that is still theirs
function handBack(held, partyId) {
    const {chore, work, time} = held
    const {workEffortId} = work
    const about = {recordEntityName: WORK, recordId: workEffortId, helpKindEnumId: "WhkSwap", thruDate: null}
    const isSwapped = find(HELP, {...about, answeredByPartyId: partyId, isAgreed: "Y"}).useCache(false).count() > 0
    giveUp(held, partyId)
    const {turnPartyId} = time
    if (!isSwapped || !turnPartyId || assignees(workEffortId).length) return
    const now = around(chore, ec.user.nowTimestamp)
    if (turnOf(chore, orderOf(chore), now, dueDayOf(time), turnPartyId) === turnPartyId) give(workEffortId, turnPartyId)
}
// Ends the questions about a time that isOver says of, answered ones too: who has it no more asks nothing about it
function endQuestions(workEffortId, isOver) {
    const about = {recordEntityName: WORK, recordId: workEffortId}
    const standing = Array.from(
        find(HELP, {...about, thruDate: null})
            .orderBy("workHelpRequestId")
            .useCache(false)
            .list()
    )
    for (const row of standing.filter(isOver)) help().end({...about, workHelpRequestId: row.workHelpRequestId})
}

// ===== reminders =====
// The reminders of a time, copied from those on the chore who have it now: each their own, by the due date as it is, which Mantle's job sends
// (EventServices.xml send#DueReminders). After every change of who has it, of its date and of a reminder. One whose moment is over already is written
// as sent, or it would be sent at once: one that is new, one whose moment another moved (wasDue: when the time was due before that), and each of a time
// that is to do again (isAgain). One that is just due and stays where it was is left for the job to send. When the date is moved on it is sent then. A
// time with no date has none, nor has one so long before a time of day that is there no more
function remind(chore, workEffortId, {wasDue, isAgain = false} = {}) {
    const time = one(OCCURRENCE, {workEffortId})
    const [zone, now] = [zoneOf(chore), ms(ec.user.nowTimestamp)]
    const [day, due] = [dueDayOf(time), ms(dueOf(chore, time, zone))]
    const had = new Map(
        Array.from(find(REMINDER, {workEffortId, reminderSeqId: COPIED}).useCache(false).list(), row => [row.partyId, row])
    )
    const have = due == null ? [] : assignees(workEffortId).map(row => row.partyId)
    for (const row of peopleOf(chore.choreId).filter(each => each.reminderMethodEnumId && have.includes(each.partyId))) {
        const {partyId, reminderTime, reminderMethodEnumId: methodEnumId} = row
        if (!reminderTime && !(time.movedTime || chore.dueTime)) continue
        const at = reminderTime ? ms(rule.dueDate(day, reminderTime, zone)) : due - Number(row.reminderMinutes) * 60000
        const before = had.get(partyId)
        had.delete(partyId)
        const fields = {offsetMinutes: Math.round((due - at) / 60000), methodEnumId}
        const wasAt = before && (ms(wasDue) ?? due) - Number(before.offsetMinutes) * 60000
        if (at <= now && (wasAt !== at || isAgain) && !(ms(before?.sentDate) >= at))
            Object.assign(fields, {sentDate: new Date(now), snoozedThruDate: null})
        const isSame = before && Number(before.offsetMinutes) === fields.offsetMinutes && before.methodEnumId === methodEnumId
        if (isSame && !fields.sentDate) continue
        uncheckedCall((before ? "update#" : "create#") + REMINDER, {workEffortId, partyId, reminderSeqId: COPIED, ...fields})
    }
    for (const partyId of had.keys()) uncheckedCall("delete#" + REMINDER, {workEffortId, partyId, reminderSeqId: COPIED})
}
// The same for the open time of a chore, after somebody changed their own reminder
function remindOpen(choreId) {
    holdChore(choreId)
    const workEffortId = openOf(choreId)
    if (workEffortId) remind(hold(workEffortId).chore, workEffortId)
}

// ===== a time is made, withdrawn and opened again =====
// The time of a day (null: with no date) of a chore that has none open, worked out with nothing written, for open(): a new one, or the one of that day
// that was withdrawn (before), which is the same to-do on a phone
function planned(chore, day, about) {
    const {choreId} = chore
    const withdrawn = find(OCCURRENCE, {choreId, outcomeEnumId: WITHDRAWN, scheduledDate: day})
        .orderBy("-occurrenceKey")
        .useCache(false)
    const [before] = Array.from(withdrawn.list())
    return {
        chore,
        day,
        about,
        before,
        turnPartyId: turnOf(chore, orderOf(chore), about, day),
        due: rule.dueDate(day, chore.dueTime, about.zone),
        occurrenceKey: before ? before.occurrenceKey : keyOf(choreId, day)
    }
}
// Opens a time that was planned. Answers its id
function open({chore, day, about, before, turnPartyId, due, occurrenceKey}) {
    if (before) {
        const {workEffortId} = before
        const {work, time} = hold(workEffortId)
        // nothing of what was changed for the one time is left, by which it would look touched (undoOf)
        openAgain(work, {...taskOf(chore), estimatedCompletionDate: due, estimatedStartDate: null, priority: null})
        write(time, {...EMPTY, movedDate: null, movedTime: null, turnPartyId, timeZone: about.zone})
        take(assignees(workEffortId), about.now)
        looks.put(workEffortId, chore, about.now)
        if (turnPartyId) give(workEffortId, turnPartyId)
        remind(chore, workEffortId, {isAgain: true})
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
        estimatedCompletionDate: due
    })
    uncheckedCall("create#" + OCCURRENCE, {
        workEffortId,
        choreId: chore.choreId,
        occurrenceKey,
        scheduledDate: day,
        timeZone: about.zone,
        turnPartyId,
        revision: 1
    })
    looks.put(workEffortId, chore, about.now, true)
    if (turnPartyId) give(workEffortId, turnPartyId)
    remind(chore, workEffortId)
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
// stay the same in another zone. isAgain: it is to do again just now. Answers {workEffortId}, or {isEnded} for a schedule that has no day left, with
// nothing changed
function settle(choreId, {before = null, now = ec.user.nowTimestamp, isAgain = false} = {}) {
    const chore = holdChore(choreId)
    if (chore.statusId !== "ChoreActive") return {}
    const about = around(chore, now)
    const isChanged = !!before && SCHEDULE.some(field => plain(before[field]) !== plain(chore[field]))
    const openId = openOf(choreId)
    let held = openId ? hold(openId) : null
    const wasDue = held?.work.estimatedCompletionDate
    if (!held || (isChanged && held.work.statusId === "WeInPlanning" && !held.time.movedDate)) {
        const {day, isEnded} = openingOf(chore, about, isChanged)
        if (isEnded) return {isEnded}
        if (!held) return {workEffortId: open(planned(chore, day, about))}
        if (day !== dayText(held.time.scheduledDate)) {
            // that day was withdrawn, so it has a to-do already
            if (find(OCCURRENCE, {choreId, outcomeEnumId: WITHDRAWN, scheduledDate: day}).count()) {
                withdraw(openId)
                return {workEffortId: open(planned(chore, day, about))}
            }
            write(held.time, {scheduledDate: day, occurrenceKey: keyOf(choreId, day)})
            held = hold(openId)
        }
    }
    words(chore, held.work, before)
    if (before) wordsOfLast(chore, before, now)
    seat(chore, held, about)
    putDue(chore, openId, about)
    remind(chore, openId, {wasDue, isAgain})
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
// The same for the time that was closed last, while that can be taken back, as it is then to do under the name that the chore has now
function wordsOfLast(chore, before, now) {
    const [was, is] = [taskOf(before), taskOf(chore)]
    if (Object.keys(is).every(field => plain(was[field]) === plain(is[field]))) return
    const [last] = Array.from(closedOf(chore.choreId).limit(1).list())
    const held = last ? hold(last.workEffortId) : null
    if (held && undoOf(held, now).thruDate) words(chore, held.work, before)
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
    if (theirs.length) endQuestions(work.workEffortId, row => row.askedByPartyId === before)
    if (turnPartyId && !rows.some(row => row.partyId === turnPartyId)) give(work.workEffortId, turnPartyId)
}
// When it is due, worked out again
function putDue(chore, workEffortId, {zone}) {
    const {work, time} = hold(workEffortId)
    const due = dueOf(chore, time, zone)
    if (ms(due) !== ms(work.estimatedCompletionDate)) writeTask(workEffortId, {estimatedCompletionDate: due})
    if (time.timeZone !== zone) write(time, {timeZone: zone})
}

// ===== what a schedule gives =====
// The next days of a chore whose schedule is this, each as if the one before is done on its day, for a form that shows them before it is saved:
// {days, isFromNext}. chore: its fields, and before: the chore as it is stored, null for a new one, whose open time counts too. isFromNext: the schedule is
// another one and that time stays where it is, as somebody has begun with it or moved it: the days are those after it. No days for a chore with no dates, or
// whose schedule has none left
function ahead(chore, before, count) {
    if (chore.scheduleEnumId === "ChsWhenever") return {days: [], isFromNext: false}
    const about = around(chore, ec.user.nowTimestamp)
    const openId = before ? openOf(before.choreId) : null
    const time = openId ? one(OCCURRENCE, {workEffortId: openId}) : null
    const said = (row, field) => (field === "firstDueDate" ? dayText(row[field]) : plain(row[field]))
    const isChanged = !!before && SCHEDULE.some(field => said(before, field) !== said(chore, field))
    const stays = !!time && (!isChanged || !!time.movedDate || one(WORK, {workEffortId: openId}).statusId !== "WeInPlanning")
    const after = day => {
        const closedDay = day > about.today ? day : about.today
        return rule.next({schedule: chore, last: {scheduledDay: day, closedDay, isDone: true}, today: about.today}).day
    }
    const openDay = stays ? dueDayOf(time) || about.today : null
    const days = []
    let day = !stays ? openingOf(chore, about, isChanged).day : isChanged ? after(openDay) : openDay
    for (; day && days.length < count; day = after(day)) days.push(day)
    return {days, isFromNext: stays && isChanged}
}

// ===== a chore that is taken away =====
// Takes a chore, which is held, away with its times, of which none was done, skipped or passed (Chores.js remove). false, with nothing said, where somebody has
// written something about one of them: the caller refuses it then, and the transaction is rolled back
function remove(choreId) {
    for (const {workEffortId} of Array.from(find(OCCURRENCE, {choreId}).orderBy("workEffortId").useCache(false).list())) {
        const {work, time} = hold(workEffortId)
        for (const entity of [PARTY, REMINDER, WORK + "ProcessPolicy"])
            for (const row of Array.from(find(entity, {workEffortId}).useCache(false).list())) row.delete()
        help().remove(WORK, workEffortId)
        time.delete()
        if (work.findRelatedFk([WORK]).length) return false
        work.delete()
    }
    return true
}

// ===== a time closed =====
// advance#ChoreOccurrence, by the rule of the task's service (WorkEffort.secas.xml): a time that somebody closed is written so, where its closer has not
// done that already, and the next one is made, in the transaction of the closing. A next one that cannot be worked out is logged and leaves the closing as
// it is, for the job to go on from. A write that fails is thrown on and fails the closing too, which its person is told: a service that ends with an
// error leaves the transaction to be rolled back, whoever catches it
function closed(workEffortId) {
    const closerPartyId = ec.user.userAccount?.partyId || null
    const now = ec.user.nowTimestamp
    apart(() => advance(workEffortId, closerPartyId, now, tried))
}
// Works something out that writes nothing. Null for what fails, which is logged; its errors do not reach the caller
function tried(workEffortId, body) {
    ec.message.pushErrors()
    try {
        return body()
    } catch (error) {
        const choreId = one(OCCURRENCE, {workEffortId})?.choreId
        ec.logger.error(`Chore ${choreId} has no next time after ${workEffortId}: ${error?.message ?? error}`)
        return null
    } finally {
        ec.message.clearErrors()
        ec.message.popErrors()
    }
}
function advance(workEffortId, closerPartyId, now, workOut = (_, body) => body()) {
    const held = hold(workEffortId)
    if (!held || !isClosed(held.work) || held.time.outcomeEnumId === WITHDRAWN) return
    const {chore, work, time} = held
    // from a task's service, REST or a phone: it was the caller, now
    if (!time.outcomeEnumId) {
        const how = {
            outcomeEnumId: work.statusId === "WeCancelled" ? SKIPPED : DONE,
            doneByPartyId: time.doneByPartyId || closerPartyId,
            closedByPartyId: time.closedByPartyId || closerPartyId,
            doneDate: time.doneDate || now
        }
        write(time, how)
        if (how.outcomeEnumId === DONE) giveDoer(workEffortId, how)
    }
    goOn(workOut(workEffortId, () => following(chore, workEffortId, now)))
}
// Who did what nobody had has it from then on
function giveDoer(workEffortId, {doneByPartyId}) {
    if (doneByPartyId && !assignees(workEffortId).length) give(workEffortId, doneByPartyId, {expectationEnumId: DID})
}
// What follows a time that is closed, worked out with nothing written, for goOn(): null where another is open or the chore is not active, and no next
// one where it has no date left
function following(chore, workEffortId, now) {
    if (chore.statusId !== "ChoreActive" || openOf(chore.choreId)) return null
    const about = around(chore, now)
    const {time} = hold(workEffortId)
    const {day, coveredCount, isEnded} = nextOf(chore, time, about)
    return {chore, time, coveredCount, next: isEnded ? null : planned(chore, day, about)}
}
// Writes what follows: the next time, or the end of a chore that has no date left. Answers the id of the new one, or null
function goOn(after) {
    if (!after) return null
    const {chore, time, coveredCount, next} = after
    if (coveredCount !== Number(time.coveredCount || 0)) write(time, {coveredCount})
    if (next) return open(next)
    writeChore(chore, {statusId: "ChoreEnded"})
    return null
}
// Whether a closing may be taken back now, as far as the time itself says it, for a time with its chore and its task as hold() has them: {thruDate}, the
// end of the day after it was closed, or {reason, words} for why not. Who may is ChoreAccess.js's
const undoOf = (held, now) => undosOf([held], now).get(held.work.workEffortId)
// The same of several, what other rows say of them read once for all: a Map by the id of the task
function undosOf(list, now = ec.user.nowTimestamp) {
    const found = new Map()
    const left = []
    for (const held of list) {
        const {chore, work, time} = held
        const no = (reason, words) => found.set(work.workEffortId, {reason, words})
        if (!isClosed(work) || ![DONE, SKIPPED].includes(time.outcomeEnumId)) {
            no("NOTHING_TO_UNDO", NOT_DONE)
            continue
        }
        const zone = zoneOf(chore)
        const lastDay = lib.addDays(zones.dayIn(closedAt(time), zone), 1)
        if (rule.isOver({dueDay: lastDay, today: zones.dayIn(now, zone)}))
            no("UNDO_OVER", "It could be taken back until the end of the next day")
        else if (isStopped(chore, time, now)) no("CHORE_NOT_ACTIVE", STOPPED)
        else left.push({chore, time, thruDate: () => rule.endOf(lastDay, zone)})
    }
    if (!left.length) return found
    const after = afterOf(left)
    for (const {chore, time, thruDate} of left) {
        const {choreId} = chore
        const words =
            after.lastOf(choreId) !== time.workEffortId
                ? "The next one is done or skipped already"
                : after.isTouched(chore, closedAt(time))
                  ? "Somebody has done something about the next one already"
                  : null
        found.set(time.workEffortId, words ? {reason: "CHANGED_SINCE", words} : {thruDate: thruDate()})
    }
    return found
}
const NOT_DONE = "This is not done, or it cannot be taken back"
const STOPPED = "This chore is paused or has ended"
// Whether a person paused or ended the chore of a closed time. One that ended with its last date goes on when that is taken back
const isStopped = (chore, time, now) =>
    chore.statusId === "ChorePaused" || (chore.statusId === "ChoreEnded" && !nextOf(chore, time, around(chore, now)).isEnded)
// What came after these closed times, {chore, time}: lastOf(choreId), the one that closed last, and isTouched(chore, closedDate), whether somebody has done anything
// with the open time of the chore since. Its revision cannot say so, as settle(), the job and an opening again raise it too, but its own rows can: they are as
// open() leaves them
function afterOf(closed) {
    const choreIds = closed.map(({chore}) => chore.choreId)
    const all = query => Array.from(query.useCache(false).list())
    const firstOf = rows => {
        const first = new Map()
        for (const row of rows) if (!first.has(row.choreId)) first.set(row.choreId, row)
        return first
    }
    const since = Math.min(...closed.map(({time}) => ms(time.doneDate)))
    const last = firstOf(
        all(
            find(OCCURRENCE)
                .condition("choreId", "in", choreIds)
                .condition("outcomeEnumId", "in", [DONE, SKIPPED, PASSED])
                .condition("doneDate", "greater-equals", new Date(since))
                .orderBy(LAST_FIRST)
        )
    )
    const open = firstOf(
        all(
            find(DETAIL, {outcomeEnumId: null})
                .condition("choreId", "in", choreIds)
                .condition("statusId", "not-in", CLOSED)
                .orderBy("scheduledDate,workEffortId")
        )
    )
    const ids = Array.from(open.values(), row => row.workEffortId)
    const of = (entity, field = "workEffortId", conditions = {}) =>
        ids.length ? all(find(entity, conditions).condition(field, "in", ids)) : []
    const works = new Map(of(WORK).map(row => [row.workEffortId, row]))
    const people = of(PARTY, "workEffortId", {roleTypeId: "Assignee"}).filter(row => active(row) && isOn(row))
    const noted = new Set([
        ...of(REMINDER)
            .filter(row => row.reminderSeqId !== COPIED)
            .map(row => row.workEffortId),
        // a note or a mail says when it was written, and not when it came here
        ...of(WORK + "CommEvent").map(row => row.workEffortId)
    ])
    const dated = [
        ...of(WORK + "Content").map(row => [row.workEffortId, row.contentDate]),
        ...of(HELP, "recordId", {recordEntityName: WORK}).map(row => [row.recordId, row.fromDate])
    ]
    function isTouched(chore, closedDate) {
        const time = open.get(chore.choreId)
        if (!time) return false
        const {workEffortId, turnPartyId} = time
        const work = works.get(workEffortId)
        if (work.statusId !== "WeInPlanning" || work.actualStartDate || Number(work.percentComplete || 0)) return true
        if (time.movedDate || work.estimatedStartDate || work.priority != null) return true
        if (Object.entries(taskOf(chore)).some(([field, value]) => plain(work[field]) !== plain(value))) return true
        // who left the household has it no more, and that is nobody's doing with this one
        const partyIds = people.filter(row => row.workEffortId === workEffortId).map(row => row.partyId)
        const hasTurn =
            !!turnPartyId && (partyIds.length > 0 || !!households.membershipOf(chore.organizationPartyId, turnPartyId))
        if (partyIds.join() !== (hasTurn ? turnPartyId : "")) return true
        return noted.has(workEffortId) || dated.some(([id, date]) => id === workEffortId && ms(date) >= ms(closedDate))
    }
    return {lastOf: choreId => last.get(choreId)?.workEffortId, isTouched}
}
// Those who took a finished time off their own list have it again, as they had it. Which of them isBack says; the mark goes from all
function giveBack(workEffortId, isBack) {
    const have = assignees(workEffortId).map(row => row.partyId)
    const off = find(PARTY, {workEffortId, statusId: OFF_LIST}).useCache(false).forNoKeyUpdate(true)
    for (const row of Array.from(off.list())) {
        const again = isBack(row) && !have.includes(row.partyId) ? {thruDate: null} : {}
        uncheckedCall("update#" + PARTY, {workEffortPartyId: row.workEffortPartyId, statusId: "WeptAssigned", ...again})
    }
}
// Takes the closing of a time back: the next one that it made is withdrawn, the chore that it ended is active again, and the time is to do as it
// was, with its move and whoever had it, in step with the chore as it is now; who has it only for having done it has it no more, nor has who left
// the household since, so that it is for whose turn it is, or for anyone. It is To do, never Working on it, whatever it was before. A service calls
// this inside apart(), after it asked who may and undoOf(), holding both times: whatever is open is withdrawn. A chore that moves on and whose day
// is over since is closed by the job, on that day. Answers {withdrawnWorkEffortId}
function takeBack(workEffortId) {
    return own(() => {
        const held = hold(workEffortId)
        const {chore, work, time} = held || {}
        const now = ec.user.nowTimestamp
        if (!held || !isClosed(work) || ![DONE, SKIPPED].includes(time.outcomeEnumId)) denied("NOTHING_TO_UNDO", L(NOT_DONE))
        if (isStopped(chore, time, now)) denied("CHORE_NOT_ACTIVE", L(STOPPED))
        const withdrawnWorkEffortId = withdrawOpen(chore.choreId)
        if (chore.statusId === "ChoreEnded") writeChore(chore, {statusId: "ChoreActive"})
        openAgain(work)
        const hasLeft = row => !households.membershipOf(chore.organizationPartyId, row.partyId)
        // whose turn it was and who left is left for settle(), which gives the turn on
        const isOff = row => row.expectationEnumId === DID || (row.partyId !== time.turnPartyId && hasLeft(row))
        take(assignees(workEffortId).filter(isOff), now)
        giveBack(workEffortId, row => !isOff(row))
        write(time, EMPTY)
        // the time of day, the zone or who is away may have changed since
        settle(chore.choreId, {isAgain: true})
        return {withdrawnWorkEffortId}
    })
}

// ===== a date that another service writes =====
// The change of the date of an open time by a task's service or a phone (ChoreAccess.js guard, which has asked and holds them), before the task is
// written: what is kept of the move, with the row's own date by it. The start of a day where the user is means the day alone, at the chore's time of day,
// unless its own time is the start of a day there, as 18:00 in Chicago is in London: then it is that moment. A date taken off puts it back where the
// schedule had it
function moved(row, {chore, work, time}) {
    const zone = zoneOf(chore)
    const to = {movedDate: null, movedTime: null}
    if (row.estimatedCompletionDate) {
        const due = ms(row.estimatedCompletionDate)
        const theirs = ec.user.timeZone
        const theirDay = zones.dayIn(due, theirs)
        const isStart = value => !!value && ms(zones.dayStart(zones.dayIn(value, theirs), theirs)) === ms(value)
        const isDay = isStart(due) && !(chore.dueTime && isStart(work.estimatedCompletionDate))
        const [day, clock] = isDay ? [theirDay, null] : zones.wallIn(due, zone).split(" ")
        Object.assign(to, rule.movedTo({day, time: clock, scheduledDay: dayText(time.scheduledDate), dueTime: chore.dueTime}))
    }
    row.estimatedCompletionDate = dueOf(chore, {scheduledDate: time.scheduledDate, ...to}, zone)
    return {...to, timeZone: zone}
}

// ===== the job =====
// run#ChoreAdvance, every quarter of an hour: the open times whose zone is another now get their day and time in it, those of a chore that moves on are
// closed when their day is over, unless a look keeps them open (ChoreLooks.js), what a closing left undone is done, and an active chore with nothing open
// gets its next time. A time that somebody has who is in the household no more is let go of. Each is one find of what there is to do; of the times it reads the open ones alone, by their index, and never the history. One that
// fails is logged by its chore and the others go on. At the end Chores goes from the guests whose last one is over (ChoreGuests.js). A closed household is left as it is. Sends nothing. Out: {movedCount, passedCount, madeCount}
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
    // one that came to somebody while their place ended, by a write that did not hold the household
    const gone = find("mantle.work.chore.ChoreOccurrenceOfGone", {outcomeEnumId: null, roleTypeId: "Assignee"})
        .condition("statusId", "not-in", CLOSED)
        .conditionDate("fromDate", "thruDate", now)
    for (const {choreId, workEffortId} of list(gone)) alone(choreId, () => letGo(workEffortId))
    // the household before its chores, so not with them
    const guests = ec.resource.script("component://mr-mantle/service/mantle/work/ChoreGuests.js")
    guests.sweep((who, body) => alone(who, body))
    return counts
}
const isPassed = (time, now) => rule.isOver({dueDay: dueDayOf(time), today: zones.dayIn(now, time.timeZone)})
// Closes a time whose day is over, on that day; its task's rule makes the next one
function pass(workEffortId, now) {
    const held = hold(workEffortId)
    const {chore, work, time} = held
    if (isClosed(work) || chore.statusId !== "ChoreActive" || chore.passedEnumId !== "ChpMovesOn" || !isPassed(time, now))
        return false
    if (looks.staysOpen(held, now)) return false
    // nobody did it, though it may have been said to be ready
    write(time, {outcomeEnumId: PASSED, doneByPartyId: null, doneDate: rule.endOf(dueDayOf(time), time.timeZone)})
    writeTask(workEffortId, {statusId: "WeCancelled", resolutionEnumId: "WerWontComplete"})
    return true
}
// Takes an open time off those who are in the household no more, as when their place ended after it
function letGo(workEffortId) {
    const {chore, work} = hold(workEffortId)
    if (isClosed(work)) return
    const isGone = ({partyId}) => !households.membershipOf(chore.organizationPartyId, partyId)
    const gone = Array.from(new Set(assignees(workEffortId).filter(isGone).map(row => row.partyId)))
    for (const partyId of gone) handBack(hold(workEffortId), partyId)
    if (gone.length) settle(chore.choreId)
}
// The next time of an active chore that has none, after the last one that closed
function mend(choreId, now) {
    const chore = holdChore(choreId)
    if (chore.statusId !== "ChoreActive" || openOf(choreId)) return false
    const [last] = Array.from(closedOf(choreId).limit(1).list())
    return last ? !!goOn(following(chore, last.workEffortId, now)) : !!settle(choreId, {now}).workEffortId
}
// Runs body in a transaction of its own; false for one that failed, which is logged. choreId: whose chore it is, or the guest whose Chores it is about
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
    closedAt,
    apart,
    holdChore,
    holdChoreOf,
    hold,
    openOf,
    closedOf,
    write,
    writeTask,
    assignees,
    give,
    giveDoer,
    take,
    giveUp,
    handBack,
    HELPS,
    DID,
    OFF_LIST,
    endQuestions,
    remind,
    remindOpen,
    putDue,
    around,
    settle,
    withdrawOpen,
    ahead,
    remove,
    closed,
    undoOf,
    undosOf,
    takeBack,
    moved,
    run
})
