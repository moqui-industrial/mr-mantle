// Which of a person's calendars go to a new owner when the person leaves, and what changes with the owner (CalendarServices.xml
// find#OwnedCalendars and transfer#CalendarOwner).
// What others use goes on: a shared calendar, a resource calendar, and a personal one that is shared with somebody else. What is the
// person's alone stays: the main personal calendar, shared or not, a personal one nobody else has, the one of their own working hours
// while nobody else has it, and a feed they follow. A publish link is no share here: it ends with the account and with the owner.
// A calendar handed on is a shared one from then on where its kind would make it the new owner's own: a personal one would become the
// main calendar of who has none yet, and a resource one their working hours.
const CALENDAR = "mantle.work.calendar.Calendar"
const SHARE = "mantle.work.calendar.CalendarShare"
const {find} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {scheduleCalendarId} = ec.resource.script("component://mr-mantle/service/mantle/party/TimeZones.js")

// The main personal calendar of a party: the default one, else the oldest, which becomes the default as soon as the person needs one
// (ensure#UserDefaultCalendar); null without a personal calendar.
function mainCalendar(partyId) {
    const personal = Array.from(
        find(CALENDAR, {ownerPartyId: partyId, calendarKindEnumId: "CalkPersonal"}).orderBy("createdDate,calendarId").list()
    )
    return personal.find(row => row.isDefault === "Y") || personal[0] || null
}
// The current shares of a calendar that name somebody, and of these the ones that name the party itself, also by an account of it
const sharesOf = calendarId =>
    Array.from(find(SHARE, {calendarId}).conditionDate("fromDate", "thruDate", ec.user.nowTimestamp).list()).filter(
        share => share.userId || share.userGroupId || share.partyId
    )
const names = (share, partyId) =>
    share.userId
        ? find("moqui.security.UserAccount", {userId: share.userId, partyId}).count() > 0
        : !share.userGroupId && share.partyId === partyId
const sharedWithOthers = calendar => sharesOf(calendar.calendarId).some(share => !names(share, calendar.ownerPartyId))
// Whether the calendar, owned by a person, goes to a new owner when the person leaves
function goesOn(calendar) {
    const {calendarId, ownerPartyId, calendarKindEnumId: kind} = calendar
    if (kind === "CalkShared") return true
    if (kind === "CalkResource") return calendarId !== scheduleCalendarId(ownerPartyId) || sharedWithOthers(calendar)
    return kind === "CalkPersonal" && calendarId !== mainCalendar(ownerPartyId)?.calendarId && sharedWithOthers(calendar)
}
// The calendars of a person that go on, by name
const goingOn = partyId => Array.from(find(CALENDAR, {ownerPartyId: partyId}).orderBy("calendarName").list()).filter(goesOn)
// The calendar given to another person. Who owns a calendar needs no share of it: theirs ends, so that it opens nothing when they hand
// the calendar on themselves.
function giveTo(calendar, toPartyId) {
    const {calendarId} = calendar
    calendar.set("ownerPartyId", toPartyId)
    calendar.set("isDefault", "N")
    if (calendar.calendarKindEnumId === "CalkPersonal") calendar.set("calendarKindEnumId", "CalkShared")
    calendar.update()
    if (scheduleCalendarId(toPartyId) === calendarId) {
        calendar.set("calendarKindEnumId", "CalkShared")
        calendar.update()
    }
    for (const share of sharesOf(calendarId).filter(share => names(share, toPartyId))) {
        share.set("thruDate", ec.user.nowTimestamp)
        share.update()
    }
}
;({mainCalendar, goesOn, goingOn, giveTo})
