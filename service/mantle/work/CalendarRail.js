// Which calendars of a person are off, in their preferences: on the calendar (BOSS's CalendarServices.xml get#CalendarSetup, save#CalendarRailState)
// and on a household's Today (HouseholdToday.js), which has the events of the household's calendars that are on.
// Their own suite's are on until they turn one off (CALENDAR_HIDDEN). One that an organization of the other suite shares with them,
// as their household's in BOSS, is off until they turn it on (CALENDAR_TURNED_ON; Mantle's Households.js elsewhere), so that a
// household's events are not on a work calendar unasked. What is off in one suite says nothing of the other. CC0 plus patent grant.
const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const [HIDDEN, TURNED_ON] = ["CALENDAR_HIDDEN", "CALENDAR_TURNED_ON"]
const idsIn = value =>
    (Array.isArray(value) ? value : String(value ?? "").split(","))
        .map(id => String(id).trim())
        .filter(id => /^[A-Za-z0-9_.:-]+$/.test(id))
const kept = key => idsIn(ec.user.getPreference(key))
const keep = (key, ids) => ec.user.setPreference(key, Array.from(new Set(ids)).slice(0, 200).join(","))

// Of calendars as get#UserCalendars answers them, the ids that are off, with those that were turned off and are not among them now
function hiddenOf(calendars) {
    const other = calendars.filter(calendar => calendar.isElsewhere).map(calendar => calendar.calendarId)
    const on = new Set(kept(TURNED_ON))
    return kept(HIDDEN)
        .filter(id => !other.includes(id))
        .concat(other.filter(id => !on.has(id)))
}
// Of these ids, the calendars of an organization of the other suite
function elsewhereOf(calendarIds) {
    if (!calendarIds.length || (!households.mode() && !households.ids().length)) return new Set()
    const rows = ec.entity.find("mantle.work.calendar.Calendar").condition("calendarId", "in", calendarIds).disableAuthz().list()
    return new Set(
        Array.from(rows)
            .filter(row => households.elsewhere(row.ownerPartyId))
            .map(row => row.calendarId)
    )
}
// The ids that are off now, as the page has them, and the one that was just turned on. One of the other suite is turned on by that alone: a
// page that was opened before it was shared does not name it among those that are off.
function save(hiddenCalendarIds, shownCalendarId) {
    const [hidden, shown, before] = [idsIn(hiddenCalendarIds), idsIn(shownCalendarId), kept(HIDDEN)]
    const other = elsewhereOf(hidden.concat(shown, before))
    keep(HIDDEN, hidden.filter(id => !other.has(id)).concat(before.filter(id => other.has(id))))
    if (!other.size) return
    const turnedOn = kept(TURNED_ON).filter(id => !hidden.includes(id))
    keep(TURNED_ON, turnedOn.concat(shown.filter(id => other.has(id))))
}

// The calendars of an organization of the page's own suite that are on
function shownOf(ownerPartyId) {
    const hidden = kept(HIDDEN)
    const rows = ec.entity.find("mantle.work.calendar.Calendar").condition({ownerPartyId}).selectField("calendarId").disableAuthz().list()
    return Array.from(rows, row => row.calendarId).filter(id => !hidden.includes(id))
}

;({hiddenOf, save, shownOf})
