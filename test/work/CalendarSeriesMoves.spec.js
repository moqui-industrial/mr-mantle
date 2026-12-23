// A recurring event moved as a whole on the Mantle side (mantle.work.EventServices update#EventOccurrence, cancel#EventOccurrence,
// restore#EventOccurrence, get#EventInstances): its instances changed on their own keep their instance, across a change of
// clocks, between all day and timed and between zones; a monthly rule takes the day it lands on; its cancelled instances,
// its last one and its count go along. The other calendar changes are in CalendarChanges.spec.js. New spec, no Groovy original.
const hour = 3600000
const day = 24 * hour
// Monday 7 June 2027 in Chicago (CDT, UTC-5), the time zone of the spec's user; far from the real clock, so the reminder
// jobs never see these events
const dayStart = Date.UTC(2027, 5, 7, 5, 0, 0)
const at = (hours) => new Date(dayStart + hours * hour)
const past = Date.now() - 30 * day
const EV = "mantle.work.EventServices"
const WORK = "mantle.work.effort.WorkEffort"
// the spec's person has a first name after S, so the directory lists that show 50 people by first name are not pushed
// past by it when the suites share a database
const party = {}
const cal = {}

spec({
    stepwise: true,
    setupSpec() {
        login("john.doe")
        ec.user.setEffectiveTime(dayStart + 8 * hour)
    },
    setup() { ec.artifactExecution.disableAuthz() },
    cleanup() {
        ec.artifactExecution.enableAuthz()
        login("john.doe")
    },
})

// run as the spec's user (authz stays disabled, so only the services' own checks apply)
function asTess(run) {
    login("csm.tess", "Lantern-quartz-41!")
    try { return run() } finally { login("john.doe") }
}
const event = (name, fields) => call(`${EV}.create#Event`, Object.assign({ workEffortName: name }, fields)).workEffortId
const millis = (value) => value == null ? null : (value instanceof Date ? value.getTime() : (/^-?\d+$/.test(String(value)) ? Number(value) : Date.parse(String(value))))
const workEffort = (id) => ec.entity.find(WORK).condition("workEffortId", id).one()
const recurrenceOf = (id) => ec.entity.find("mantle.work.effort.WorkEffortRecurrence").condition("workEffortId", id).one()

feature("a user of an organization in Chicago with a calendar of her own", {
    when() {
        party.Tess = call("mantle.party.PartyServices.create#Person", { firstName: "Tess", lastName: "Seriesmoves" }).partyId
        const userId = call("mantle.party.PartyServices.create#PartyUserAccount", { partyId: party.Tess, emailAddress: "csm.tess@example.com",
                username: "csm.tess", newPassword: "Lantern-quartz-41!", newPasswordVerify: "Lantern-quartz-41!", timeZone: "America/Chicago" }).userId
        call("create#mantle.party.PartyRelationship", { relationshipTypeEnumId: "PrtEmployee", fromPartyId: party.Tess, fromRoleTypeId: "Employee",
                toPartyId: "ORG_ZIZI_RETAIL", toRoleTypeId: "OrgInternal", fromDate: past })
        cal.own = asTess(() => call("mantle.work.CalendarServices.create#Calendar", { calendarName: "Tess Series", color: "#43a047" }).calendarId)
        return { userId }
    },
    then({ userId }) {
        userId != null
        cal.own != null
    },
})

feature("moving a series by a full week preserves adjacent overrides in either direction and a split keeps their identities", {
    when() {
        return asTess(() => {
            const series = event("Slot changes", { estimatedStartDate: at(9), estimatedCompletionDate: at(10), assignToPartyId: party.Tess,
                    calendarId: cal.own, rrule: "FREQ=WEEKLY;COUNT=6", recurrenceTimeZone: "America/Chicago" })
            const change = (scope, instanceStart, start) => call(EV + ".update#EventOccurrence", { workEffortId: series, scope,
                    instanceStart: instanceStart + " 09:00", start: start + " 09:00", end: start + " 10:00" }).targetWorkEffortId
            const second = change("this", "2027-06-14", "2027-06-15")
            const third = change("this", "2027-06-21", "2027-06-22")
            const instance = (id) => ec.entity.find("mantle.work.effort.WorkEffortRecurrenceInstance").condition("workEffortId", id).one()
            const weeks = () => [second, third].map((id) => (millis(instance(id).recurrenceDate) - at(9).getTime()) / (7 * day))
            change("all", "2027-06-07", "2027-06-14")
            const later = weeks()
            change("all", "2027-06-14", "2027-06-07")
            const earlier = weeks()
            const split = change("following", "2027-06-21", "2027-06-28")
            return { series, later, earlier, split, after: weeks(), secondSeries: instance(second).seriesWorkEffortId,
                thirdSeries: instance(third).seriesWorkEffortId }
        })
    },
    then({ series, later, earlier, split, after, secondSeries, thirdSeries }) {
        later == [2, 3]
        earlier == [1, 2]
        after == [1, 3]
        secondSeries == series
        thirdSeries == split
        split != series
    }
})

feature("a series moved by an instance across a change of clocks keeps its hour at every instance", {
    when() {
        // Fridays at 10:00 in Chicago from 8 January 2027; the clocks go forward on 14 March
        const chicago = (text) => Number(String(ec.l10n.parseTimestamp(text + ":00.000", "yyyy-MM-dd HH:mm:ss.SSS", null, "America/Chicago")))
        const wall = (value) => ec.l10n.format(new Date(millis(value)), "yyyy-MM-dd HH:mm", null, "America/Chicago")
        return asTess(() => {
            const id = event("Across the clocks", { estimatedStartDate: new Date(chicago("2027-01-08 10:00")), estimatedCompletionDate: new Date(chicago("2027-01-08 11:00")),
                rrule: "FREQ=WEEKLY;BYDAY=FR", recurrenceTimeZone: "America/Chicago" })
            const own = call(`${EV}.update#EventOccurrence`, { workEffortId: id, instanceStart: "2027-01-15 10:00", scope: "this", start: "2027-01-15 12:00", end: "2027-01-15 13:00" }).targetWorkEffortId
            call(`${EV}.update#EventOccurrence`, { workEffortId: id, instanceStart: "2027-03-12 10:00", scope: "all", start: "2027-03-15 10:00", end: "2027-03-15 11:00" })
            return { first: wall(workEffort(id).estimatedStartDate), rrule: recurrenceOf(id).rrule,
                key: wall(ec.entity.find("mantle.work.effort.WorkEffortRecurrenceInstance").condition("workEffortId", own).one().recurrenceDate) }
        })
    },
    then({ first, rrule, key }) {
        first == "2027-01-11 10:00"
        rrule == "FREQ=WEEKLY;BYDAY=MO"
        // the instance changed on its own stays of its instance
        key == "2027-01-18 10:00"
    },
})

// the days and hours of a series as its user sees them, over some weeks from January 2027
const shownAs = (id, from, thru) => call(`${EV}.get#EventInstances`, { workEffortList: [workEffort(id).getMap()], rangeStart: new Date(Date.parse(from)), rangeEnd: new Date(Date.parse(thru)) })
        .instanceList.map((item) => item.allDay ? item.startDay : ec.l10n.format(new Date(Number(item.start)), "yyyy-MM-dd HH:mm"))
// Tess's clock in another zone for a while
const inZone = (zone, run) => asTess(() => {
    const own = ec.user.timeZone
    ec.user.setTimeZone(zone)
    try { return run() } finally { ec.user.setTimeZone(own) }
})

feature("a series made all day and timed again by a user east or west of its zone stays on the days that user sees", {
    where: [
        // Tuesdays 20:00 in New York are Wednesdays 02:00 in Berlin, and 10:00 there is 00:00 in Tokyo and 07:00 in Los Angeles
        { zone: "Europe/Berlin", hour: "20:00", seen: "2027-01-06 02:00", day: "2027-01-06", days: ["2027-01-06", "2027-01-13", "2027-01-20"], byDay: "WE" },
        { zone: "America/Los_Angeles", hour: "10:00", seen: "2027-01-05 07:00", day: "2027-01-05", days: ["2027-01-05", "2027-01-12", "2027-01-19"], byDay: "TU" },
        { zone: "Asia/Tokyo", hour: "10:00", seen: "2027-01-06 00:00", day: "2027-01-06", days: ["2027-01-06", "2027-01-13", "2027-01-20"], byDay: "WE" },
    ],
    when({ zone, hour, seen, day }) {
        const id = asTess(() => event("Both sides " + zone, { estimatedStartDate: ec.l10n.parseTimestamp(`2027-01-05 ${hour}`, "yyyy-MM-dd HH:mm", null, "America/New_York"),
            estimatedCompletionDate: ec.l10n.parseTimestamp(`2027-01-05 ${hour.slice(0, 3)}30`, "yyyy-MM-dd HH:mm", null, "America/New_York"), rrule: "FREQ=WEEKLY;BYDAY=TU", recurrenceTimeZone: "America/New_York" }))
        return inZone(zone, () => {
            const change = (fields) => call(`${EV}.update#EventOccurrence`, Object.assign({ workEffortId: id, scope: "all" }, fields))
            const weeks = () => shownAs(id, "2027-01-04T00:00:00Z", "2027-01-21T12:00:00Z")
            const before = weeks()
            change({ instanceStart: seen, start: day, allDay: "Y" })
            const allDay = { rule: recurrenceOf(id).rrule, days: weeks() }
            change({ instanceStart: day, start: seen, end: day + " " + seen.slice(11, 14) + "30", allDay: "N" })
            return { before, allDay, after: weeks(), rule: recurrenceOf(id).rrule }
        })
    },
    then({ before, allDay, after, rule, days, byDay }) {
        allDay.days == days
        allDay.rule == "FREQ=WEEKLY;BYDAY=" + byDay
        after == before
        rule == "FREQ=WEEKLY;BYDAY=TU"
    },
})

feature("an all-day instance changed by a user in one zone is the same instance to a user in another, read, cancelled and restored", {
    when() {
        const id = asTess(() => event("Day off together", { allDayStart: "2027-02-01", rrule: "FREQ=WEEKLY;BYDAY=MO;COUNT=3" }))
        const shown = () => shownAs(id, "2027-01-31T00:00:00Z", "2027-02-20T00:00:00Z")
        const occurrence = (verb, fields) => call(`${EV}.${verb}#EventOccurrence`, Object.assign({ workEffortId: id, instanceStart: "2027-02-08", scope: "this" }, fields))
        const changed = inZone("Asia/Tokyo", () => occurrence("update", { start: "2027-02-09" }).targetWorkEffortId)
        const key = millis(ec.entity.find("mantle.work.effort.WorkEffortRecurrenceInstance").condition("workEffortId", changed).one().recurrenceDate)
        const west = inZone("America/Los_Angeles", shown)
        // by the series and the day, from the west: the instance changed in the east is the one cancelled, then restored
        const cancelled = inZone("America/Los_Angeles", () => Array.from(occurrence("cancel").cancelledWorkEffortIds))
        const east = inZone("Asia/Tokyo", shown)
        const restored = inZone("Europe/Berlin", () => Array.from(occurrence("restore").restoredWorkEffortIds))
        return { changed, key, west, cancelled, east, restored, again: inZone("America/Los_Angeles", shown) }
    },
    then({ changed, key, west, cancelled, east, restored, again }) {
        key == Date.UTC(2027, 1, 8)
        west == ["2027-02-01", "2027-02-09", "2027-02-15"]
        cancelled == [changed]
        east == ["2027-02-01", "2027-02-15"]
        restored == [changed]
        again == west
    },
})

feature("an all-day instance keyed at the midnight of its changer's zone, as older keys are, is read as that day from UTC-10 to UTC+13", {
    where: [{ zone: "Pacific/Honolulu" }, { zone: "Pacific/Tongatapu" }],
    when({ zone }) {
        return asTess(() => {
            const id = event("Older key " + zone, { allDayStart: "2027-02-01", rrule: "FREQ=WEEKLY;BYDAY=MO;COUNT=3" })
            const changed = event("Older key, changed", { allDayStart: "2027-02-09" })
            call("create#mantle.work.effort.WorkEffortRecurrenceInstance", { workEffortId: changed, seriesWorkEffortId: id,
                recurrenceDate: ec.l10n.parseTimestamp("2027-02-08 00:00", "yyyy-MM-dd HH:mm", null, zone) })
            return { shown: shownAs(id, "2027-01-31T00:00:00Z", "2027-02-20T00:00:00Z") }
        })
    },
    then({ shown }) {
        shown == ["2027-02-01", "2027-02-09", "2027-02-15"]
    },
})

feature("a monthly series moved by an instance names the day it lands on: over a week's edge, over a month's edge, onto a day some months lack, and back a week", {
    where: [
        // the 1st moved back a week into the month before: the 25th of each month, not a week from its end
        { rule: "FREQ=MONTHLY;BYMONTHDAY=1;COUNT=4", first: "2027-01-01", from: "2027-04-01", to: "2027-03-25",
            moved: "FREQ=MONTHLY;BYMONTHDAY=25;COUNT=4", days: ["2026-12-25", "2027-01-25", "2027-02-25", "2027-03-25"] },
        // the second Tuesday moved to the Monday after it, the third Monday of February
        { rule: "FREQ=MONTHLY;BYDAY=2TU;COUNT=4", first: "2027-01-12", from: "2027-02-09", to: "2027-02-15",
            moved: "FREQ=MONTHLY;BYDAY=3MO;COUNT=4", days: ["2027-01-18", "2027-02-15", "2027-03-15", "2027-04-19"] },
        // the first Monday moved back over the month's start: the last Sunday
        { rule: "FREQ=MONTHLY;BYDAY=1MO;COUNT=4", first: "2027-01-04", from: "2027-02-01", to: "2027-01-31",
            moved: "FREQ=MONTHLY;BYDAY=-1SU;COUNT=4", days: ["2026-12-27", "2027-01-31", "2027-02-28", "2027-03-28"] },
        // the 28th moved forward over the month's end
        { rule: "FREQ=MONTHLY;BYMONTHDAY=28;COUNT=3", first: "2027-01-28", from: "2027-01-28", to: "2027-02-02",
            moved: "FREQ=MONTHLY;BYMONTHDAY=2;COUNT=3", days: ["2027-02-02", "2027-03-02", "2027-04-02"] },
        // the 1st moved back to the 31st: the last day, so February has its own
        { rule: "FREQ=MONTHLY;BYMONTHDAY=1;COUNT=4", first: "2027-01-01", from: "2027-04-01", to: "2027-03-31",
            moved: "FREQ=MONTHLY;BYMONTHDAY=-1;COUNT=4", days: ["2026-12-31", "2027-01-31", "2027-02-28", "2027-03-31"] },
        // the 30th moved to the 31st: the last day, so February has its own
        { rule: "FREQ=MONTHLY;BYMONTHDAY=30;COUNT=3", first: "2027-01-30", from: "2027-01-30", to: "2027-01-31",
            moved: "FREQ=MONTHLY;BYMONTHDAY=-1;COUNT=3", days: ["2027-01-31", "2027-02-28", "2027-03-31"] },
        // the last Friday moved back to the Thursday before it, still in the month's last week: the last Thursday
        { rule: "FREQ=MONTHLY;BYDAY=-1FR;COUNT=3", first: "2027-01-29", from: "2027-01-29", to: "2027-01-28",
            moved: "FREQ=MONTHLY;BYDAY=-1TH;COUNT=3", days: ["2027-01-28", "2027-02-25", "2027-03-25"] },
    ],
    when({ rule, first, from, to }) {
        return asTess(() => {
            const chicago = (text) => ec.l10n.parseTimestamp(text, "yyyy-MM-dd HH:mm", null, "America/Chicago")
            const id = event("Monthly " + rule, { estimatedStartDate: chicago(first + " 10:00"), estimatedCompletionDate: chicago(first + " 11:00"),
                rrule: rule, recurrenceTimeZone: "America/Chicago" })
            call(`${EV}.update#EventOccurrence`, { workEffortId: id, instanceStart: from + " 10:00", scope: "all", start: to + " 10:00", end: to + " 11:00" })
            const shown = shownAs(id, "2026-12-01T00:00:00Z", "2027-08-01T00:00:00Z")
            return { rrule: recurrenceOf(id).rrule, shown: shown.map((at) => at.slice(0, 10)), hours: Array.from(new Set(shown.map((at) => at.slice(11)))) }
        })
    },
    then({ rrule, shown, hours, moved, days }) {
        rrule == moved
        shown == days
        hours == ["10:00"]
    },
})

feature("a monthly series moved takes its cancelled instance, one changed on its own and its end along by their place in the series", {
    where: [
        // the 28th to the 2nd: February's cancelled 28th is March's 2nd, April's changed one is May's, and July's last is August's
        { rule: "FREQ=MONTHLY;BYMONTHDAY=28;UNTIL=20270729T045959Z", first: "2027-01-28", from: "2027-01-28", to: "2027-02-02", cancel: "2027-02-28",
            change: "2027-04-28", instances: ["2027-02-02 10:00", "2027-04-02 10:00", "2027-04-28 12:00", "2027-06-02 10:00", "2027-07-02 10:00", "2027-08-02 10:00"] },
        // the second Tuesday to the third Monday: June 2027 starts on a Tuesday, so its last one, the 8th, is the 21st
        { rule: "FREQ=MONTHLY;BYDAY=2TU;UNTIL=20270609T045959Z", first: "2027-01-12", from: "2027-02-09", to: "2027-02-15", cancel: "2027-03-09",
            change: "2027-05-11", instances: ["2027-01-18 10:00", "2027-02-15 10:00", "2027-04-19 10:00", "2027-05-11 12:00", "2027-06-21 10:00"] },
    ],
    when({ rule, first, from, to, cancel, change }) {
        return asTess(() => {
            const chicago = (text) => ec.l10n.parseTimestamp(text, "yyyy-MM-dd HH:mm", null, "America/Chicago")
            const id = event("Places " + rule, { estimatedStartDate: chicago(first + " 10:00"), estimatedCompletionDate: chicago(first + " 11:00"),
                rrule: rule, recurrenceTimeZone: "America/Chicago" })
            call(`${EV}.cancel#EventOccurrence`, { workEffortId: id, instanceStart: cancel + " 10:00", scope: "this" })
            call(`${EV}.update#EventOccurrence`, { workEffortId: id, instanceStart: change + " 10:00", scope: "this", start: change + " 12:00", end: change + " 13:00" })
            call(`${EV}.update#EventOccurrence`, { workEffortId: id, instanceStart: from + " 10:00", scope: "all", start: to + " 10:00", end: to + " 11:00" })
            return { shown: shownAs(id, "2026-12-01T00:00:00Z", "2027-09-01T00:00:00Z") }
        })
    },
    then({ shown, instances }) {
        shown == instances
    },
})

feature("a series that moves keeps its cancelled instances cancelled and its last one, by all and by this and following", {
    when() {
        return asTess(() => {
            const chicago = (text) => ec.l10n.parseTimestamp(text, "yyyy-MM-dd HH:mm", null, "America/Chicago")
            const make = (name) => {
                const id = event(name, { estimatedStartDate: chicago("2027-01-04 10:00"), estimatedCompletionDate: chicago("2027-01-04 11:00"),
                    rrule: "FREQ=WEEKLY;BYDAY=MO;UNTIL=20270201T160000Z", recurrenceTimeZone: "America/Chicago" })
                call(`${EV}.cancel#EventOccurrence`, { workEffortId: id, instanceStart: "2027-01-18 10:00", scope: "this" })
                return id
            }
            const shown = (id) => shownAs(id, "2027-01-01T00:00:00Z", "2027-03-01T00:00:00Z")
            const move = (id, scope, from, start, more) => call(`${EV}.update#EventOccurrence`, Object.assign({ workEffortId: id, instanceStart: from, scope, start }, more)).targetWorkEffortId
            const all = make("Ends and gaps"), split = make("Ends and gaps, split"), days = make("Ends and gaps, days")
            const before = shown(all)
            move(all, "all", "2027-01-04 10:00", "2027-01-05 15:00")
            const next = move(split, "following", "2027-01-11 10:00", "2027-01-12 15:00")
            move(days, "all", "2027-01-04 10:00", "2027-01-05", { allDay: "Y" })
            return { before, all: shown(all), head: shown(split), tail: shown(next), days: shown(days), rule: recurrenceOf(days).rrule }
        })
    },
    then({ before, all, head, tail, days, rule }) {
        before == ["2027-01-04 10:00", "2027-01-11 10:00", "2027-01-25 10:00", "2027-02-01 10:00"]
        all == ["2027-01-05 15:00", "2027-01-12 15:00", "2027-01-26 15:00", "2027-02-02 15:00"]
        head == ["2027-01-04 10:00"]
        tail == ["2027-01-12 15:00", "2027-01-26 15:00", "2027-02-02 15:00"]
        days == ["2027-01-05", "2027-01-12", "2027-01-26", "2027-02-02"]
        rule == "FREQ=WEEKLY;BYDAY=TU;UNTIL=20270202"
    },
})

feature("a series that repeats until the end of a day ends on that day whatever hour it moves to, and one by count keeps its count when split", {
    when() {
        return asTess(() => {
            const chicago = (text) => ec.l10n.parseTimestamp(text, "yyyy-MM-dd HH:mm", null, "America/Chicago")
            const make = (name, rrule) => event(name, { estimatedStartDate: chicago("2027-05-03 10:00"), estimatedCompletionDate: chicago("2027-05-03 11:00"), rrule, recurrenceTimeZone: "America/Chicago" })
            const move = (id, scope, from, start, more) => call(`${EV}.update#EventOccurrence`, Object.assign({ workEffortId: id, instanceStart: from, scope, start }, more)).targetWorkEffortId
            const until = (id) => /UNTIL=(.*)$/.exec(recurrenceOf(id).rrule)[1]
            // until Friday May 7
            const id = make("Daily until Friday", "FREQ=DAILY;UNTIL=20270508T045959Z"), ends = [], step = (from, start, more) => { move(id, "all", from, start, more); ends.push(until(id)) }
            step("2027-05-03 10:00", "2027-05-03 11:00")
            step("2027-05-03 11:00", "2027-05-04 09:00")
            step("2027-05-04 09:00", "2027-05-03", { allDay: "Y" })
            step("2027-05-03", "2027-05-03 10:00", { allDay: "N", end: "2027-05-03 11:00" })
            // five, the second cancelled and the third changed: two are left from the fourth on
            const five = make("Five times", "FREQ=DAILY;COUNT=5")
            call(`${EV}.cancel#EventOccurrence`, { workEffortId: five, instanceStart: "2027-05-04 10:00", scope: "this" })
            move(five, "this", "2027-05-05 10:00", "2027-05-05 12:00")
            const next = move(five, "following", "2027-05-06 10:00", "2027-05-06 15:00")
            return { ends, tail: shownAs(next, "2027-05-01T00:00:00Z", "2027-06-01T00:00:00Z") }
        })
    },
    then({ ends, tail }) {
        ends == ["20270508T045959Z", "20270509T045959Z", "20270507", "20270508T045959Z"]
        tail == ["2027-05-06 15:00", "2027-05-07 15:00"]
    },
})
