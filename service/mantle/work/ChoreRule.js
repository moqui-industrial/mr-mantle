// When a chore comes round next, and whose turn it is (mr-home plan/design-home-auto.md §4.2): functions of plain values, with no record in them. A
// day is text, yyyy-MM-dd, a day in the zone of the chore and never an instant; the time of day is text too, HH:mm, and is put back with the zone at
// the end (dueDate). ChoreTimes.js reads the values and writes what these answer.
//
//   schedule   {scheduleEnumId, rrule, intervalQuantity, intervalUomId, firstDueDate}, as a chore has them
//   last       the time that closed last: {scheduledDay, closedDay, lookedDay, isDone}. scheduledDay: where the schedule put it, whatever it was moved to;
//              closedDay: the day it was done or skipped, or the day that passed; lookedDay: when somebody looked at it, before which none comes;
//              isDone: by Done, and not by a skip or because its day passed
//   usedDays   the days that a closed time of the chore has already. One that was withdrawn does not count: it is opened again
const {calendarDateText, addDays, ms} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const zones = ec.resource.script("component://mr-mantle/service/mantle/party/TimeZones.js")
const DAYS = "ChsDays"
const AFTER_DONE = "ChsAfterDone"
const DAY_MS = 86400000
// How far to look for the next date, in days: most rules answer in the first, and one that gives nothing in the last has ended
const AHEAD = [100, 2000, 40000]
// The days of the calendar come round alike after 400 years, which are whole weeks
const CYCLE = 146097

const later = (a, b) => (!a || (b && b > a) ? b : a)

// ===== the days of a schedule =====
// The days that a schedule of certain days gives from one day to another, both included. They are worked out on days alone, so no change of the clocks and no
// zone moves one. firstDay: the day it is counted from
function daysOf(schedule, fromDay, thruDay) {
    const firstDay = startOf(schedule)
    return firstDay ? expand(schedule.rrule, firstDay, fromDay, thruDay) : []
}
function expand(rrule, firstDay, fromDay, thruDay) {
    if (fromDay > thruDay) return []
    const at = day => Date.parse(day + "T00:00:00Z")
    const found = ec.factory.getTool("ICalendar").expand(rrule, at(firstDay), "UTC", [], [], at(fromDay), at(thruDay))
    return Array.from(found || [], each => new Date(Number(each)).toISOString().slice(0, 10))
}
// The first day of it from a day on; null when it has no more
function firstOf(schedule, fromDay) {
    const firstDay = startOf(schedule)
    if (!firstDay) return null
    let from = later(firstDay, fromDay)
    for (const days of AHEAD) {
        const thru = addDays(from, days)
        const [day] = expand(schedule.rrule, firstDay, from, thru)
        if (day) return day
        from = addDays(thru, 1)
    }
    return null
}
// The day that an RRULE is counted from: the first one from firstDueDate on that fits it, as "every Tuesday" said on a Thursday begins on the Tuesday after. By
// itself an RRULE has the day it is counted from always, and counts it. Null when there is none
function startOf({rrule, firstDueDate}) {
    const fromDay = calendarDateText(firstDueDate)
    const plain = rrule
        .split(";")
        .filter(part => !/^(COUNT|UNTIL|INTERVAL)=/.test(part))
        .join(";")
    // from long before, on the same day of the week, the month and the year, so that this day is not the one it is counted from
    const before = addDays(fromDay, -CYCLE)
    const day = AHEAD.reduce((found, days) => found || expand(plain, before, fromDay, addDays(fromDay, days))[0], null)
    const until = /(?:^|;)UNTIL=(\d{4})(\d{2})(\d{2})/.exec(rrule)
    return day && !(until && day > until.slice(1).join("-")) ? day : null
}
const plus = (day, {intervalQuantity, intervalUomId}) =>
    String(ec.l10n.addPeriod(day, Number(intervalQuantity), intervalUomId)).slice(0, 10)
// Some time after it was last done: after a Done from the day it was done, unless that is no later than the day it was due
function afterDone(schedule, {scheduledDay, closedDay, isDone}) {
    const day = isDone ? plus(closedDay, schedule) : null
    return day && (!scheduledDay || day > scheduledDay) ? day : plus(later(scheduledDay, closedDay), schedule)
}

// ===== the next one =====
// The next date after a time that closed: {day, coveredCount, isEnded}. day is null for a chore with no dates and for one that has no more, which is
// isEnded. coveredCount: the dates of the schedule that passed with it. movesOn: a day that is over already is passed over
function next({schedule, last, today, movesOn = false, usedDays = []}) {
    const {scheduledDay, closedDay} = last
    let coveredCount = 0
    let day = null
    if (schedule.scheduleEnumId === DAYS) {
        if (scheduledDay && closedDay > scheduledDay) coveredCount = daysOf(schedule, addDays(scheduledDay, 1), closedDay).length
        const from = addDays(later(scheduledDay, closedDay), 1)
        day = firstOf(schedule, from)
        if (movesOn && day && day < today) {
            coveredCount += daysOf(schedule, day, addDays(today, -1)).length
            day = firstOf(schedule, today)
        }
    } else if (schedule.scheduleEnumId === AFTER_DONE) {
        day = later(afterDone(schedule, last), last.lookedDay)
        for (; movesOn && day < today; coveredCount++) day = plus(day, schedule)
    } else return {day, coveredCount, isEnded: false}
    day = unused(schedule, day, usedDays)
    return {day, coveredCount, isEnded: !day}
}
// The day itself, or the first after it that no closed time has: of the rule, or for an interval the day after
function unused(schedule, day, usedDays) {
    let free = day
    while (free && usedDays.includes(free)) {
        free = addDays(free, 1)
        if (schedule.scheduleEnumId === DAYS) free = firstOf(schedule, free)
    }
    return free
}
// The first date of a chore that has nothing open: a new one, one that goes on after a pause, one whose schedule changed: {day, isEnded}. last: null
// for one that was never closed. A day before today is none
function opening({schedule, last = null, today, usedDays = []}) {
    const {scheduleEnumId} = schedule
    let day = null
    if (scheduleEnumId === DAYS) day = firstOf(schedule, last && last.closedDay >= today ? addDays(last.closedDay, 1) : today)
    else if (scheduleEnumId === AFTER_DONE)
        day = later(last ? afterDone(schedule, last) : calendarDateText(schedule.firstDueDate), today)
    else return {day, isEnded: false}
    day = unused(schedule, day, usedDays)
    return {day, isEnded: !day}
}

// ===== turns =====
// Whose turn a time is, by party; null when everybody is away or gone, so that it is for anyone, and for a chore with nobody on it. One person is a
// round of one.
//   order       those on the chore in their order: {partyId, awayThruDay (the last day away), hasLeft}. Who is away or has left keeps their place
//   lastTurns   whose turn it was, the last one first; who is on the chore no more is passed by, so the round goes on from the one before them
//   currentId   whose turn an open time is, who keeps it while they can
//   day         the day it is due, or today when that is over or there is none
function turn({order, lastTurns = [], currentId = null, day}) {
    const at = partyId => order.findIndex(each => each.partyId === partyId)
    const isThere = ({awayThruDay, hasLeft}) => !hasLeft && !(awayThruDay && awayThruDay >= day)
    const lastId = lastTurns.find(partyId => at(partyId) >= 0)
    const from = at(currentId) >= 0 ? at(currentId) : at(lastId) + 1
    return order.map((_, step) => order[(from + step) % order.length]).find(isThere)?.partyId || null
}

// ===== a day, a time and a zone =====
// When a time is due, as its task has it: a local day and a time of day in a zone, a Timestamp; the day alone is its start. A time that the clocks leave
// out is as long after midnight as it would be: 02:30 is 03:30 there
const dueDate = (day, time, zone) =>
    day ? ec.l10n.parseTimestamp(day + " " + (time || "00:00") + ":00", "yyyy-MM-dd HH:mm:ss", null, zone) : null
// Whether the day that a time is due is over
const isOver = ({dueDay, today}) => !!dueDay && dueDay < today
// The end of a day in a zone, its last second
const endOf = (day, zone) => new Date(ms(zones.dayStart(addDays(day, 1), zone)) - 1000)
// The moment when somebody pressed Done or Skip, which a page or a phone may send late: not before the time was made (madeDate, the createdDate of its
// task) and not after now
const pressedAt = ({pressedDate, madeDate, now}) =>
    new Date(Math.min(ms(now), Math.max(ms(madeDate) ?? 0, ms(pressedDate) ?? ms(now))))
// What is kept of a move: {movedDate, movedTime}, both null for one that is where the schedule put it, and no time where it is the chore's own, which
// for a chore with none is the start of the day
function movedTo({day, time, scheduledDay, dueTime}) {
    const movedTime = time && time !== (dueTime || "00:00") ? time : null
    return {movedDate: day && (day !== scheduledDay || movedTime) ? day : null, movedTime: day ? movedTime : null}
}
;({DAYS, AFTER_DONE, daysOf, startOf, next, opening, turn, dueDate, isOver, endOf, pressedAt, movedTo})
