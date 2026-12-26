// The key of an instance of a recurring event changed on its own (WorkEffortRecurrenceInstance.recurrenceDate, an
// iCalendar RECURRENCE-ID): the start the series' rule gives the instance, so every viewer finds the same one.
//
// - A timed series: the instant of that start (its wall clock is the series' zone's), the same for everyone.
// - An all-day series: the day, which is the same day in every zone. It is stored as that day's midnight in UTC. The
//   services that expand the rule (EventServices.get#EventInstances) give an all-day instance's start as the midnight of
//   its day in the user's zone; startOf turns a stored key into that start and storedKey a start into the key. A key
//   stored at some zone's own midnight reads as that zone's day for the zones from UTC-10 to UTC+13 (a midnight at UTC-11
//   is the same instant as the next day's at UTC+13, which wins).
const DAY_MS = 86400000
const PATTERN = "yyyy-MM-dd HH:mm:ss.SSS"

// Epoch millis of a timestamp, a Date, epoch millis text or date text; null for none.
const millisOf = (value) => {
    if (value == null || value === "") return null
    if (typeof value === "number") return value
    if (value instanceof Date) return value.getTime()
    const text = String(value)
    if (/^-?\d+$/.test(text)) return Number(text)
    const parsed = Date.parse(text)
    return Number.isNaN(parsed) ? null : parsed
}
// Whether a work effort (a map or a row) is all day: a first day and no start time.
function isAllDay(workEffort) {
    return workEffort != null && millisOf(workEffort.actualStartDate || workEffort.estimatedStartDate) == null && workEffort.allDayStart != null
}
// The day (yyyy-MM-dd) of a date field (allDayStart), which a script reads as its millis or its text.
const dayText = (value) => ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js").calendarDateText(value)
// The day (yyyy-MM-dd) of an all-day series' stored key.
function keyDay(stored) {
    const millis = millisOf(stored)
    return millis == null ? null : new Date(Math.round((millis + 3600000) / DAY_MS) * DAY_MS).toISOString().substring(0, 10)
}
// The stored key (a Date) of the instance the rule starts at `start`: epoch millis, for an all-day series the midnight
// of its day in the user's zone, as get#EventInstances gives it.
function storedKey(start, allDay) {
    const millis = millisOf(start)
    if (millis == null) return null
    if (!allDay) return new Date(millis)
    const [y, m, d] = ec.l10n.format(String(millis), "yyyy-MM-dd").split("-").map(Number)
    return new Date(Date.UTC(y, m - 1, d))
}
// The start (epoch millis, as get#EventInstances gives it) of the instance a stored key stands for.
function startOf(stored, allDay) {
    if (!allDay) return millisOf(stored)
    const day = keyDay(stored)
    return day == null ? null : millisOf(ec.l10n.parseTimestamp(day + " 00:00:00.000", PATTERN))
}
// The stored key's epoch millis as it is written now: for an all-day series its day's UTC midnight.
function keyMillis(stored, allDay) {
    if (!allDay) return millisOf(stored)
    const day = keyDay(stored)
    return day == null ? null : Date.parse(day + "T00:00:00Z")
}
// The key millis of an iCalendar RECURRENCE-ID as the framework's ICalendar parse gives it (epoch millis; a day as its
// midnight in the event's zone, UTC when it has none) for a series that is all day or not.
function feedKeyMillis(recurrenceId, zone, allDay) {
    const millis = millisOf(recurrenceId)
    if (millis == null || !allDay) return millis
    return Date.parse(ec.l10n.format(new Date(millis), "yyyy-MM-dd", null, zone || "UTC") + "T00:00:00Z")
}
// The instance of a series changed on its own at a start (as get#EventInstances gives it): its
// WorkEffortRecurrenceInstance, else null.
function changedAt(seriesWorkEffortId, start, allDay) {
    const millis = millisOf(start)
    if (!seriesWorkEffortId || millis == null) return null
    // past the user's filters: the caller has checked the series
    const instances = ec.entity.find("mantle.work.effort.WorkEffortRecurrenceInstance").condition("seriesWorkEffortId", seriesWorkEffortId)
    return Array.from(instances.disableAuthz().list())
            .find((link) => startOf(link.recurrenceDate, allDay) === millis) ?? null
}
// Whether a rule gives the series the instance of a stored key: its EXDATE and RDATE values are not looked at. False when it cannot be
// expanded.
function ruleGives(rrule, series, stored, timeZone) {
    const allDay = isAllDay(series)
    // the days of an all-day series are looked at in UTC, where each has a midnight: a change of the clock may skip it in the user's zone
    const start = keyMillis(stored, allDay)
    const first = allDay
            ? Date.parse(dayText(series.allDayStart) + "T00:00:00Z")
            : millisOf(series.actualStartDate || series.estimatedStartDate)
    if (!rrule || start == null || first == null || ec.factory.getToolFactory("ICalendar") == null) return false
    try {
        const zone = allDay ? "UTC" : timeZone || ec.user.timeZone || null
        return Array.from(ec.factory.getTool("ICalendar").expand(String(rrule), first, zone, [], [], start - DAY_MS, start + DAY_MS) || [])
                .some((instance) => millisOf(instance) === start)
    } catch (error) {
        ec.logger.error("The rule " + rrule + " of series " + series.workEffortId + " is not expanded: " + error.message)
        return false
    }
}

;({isAllDay, keyDay, storedKey, startOf, keyMillis, feedKeyMillis, changedAt, ruleGives})
