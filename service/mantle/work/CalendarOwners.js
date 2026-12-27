// Which of a person's calendars go to a new owner when the person leaves, and what changes with the owner (CalendarServices.xml
// find#OwnedCalendars and transfer#CalendarOwner).
// What others use goes on: a personal or a shared calendar that somebody else has a share of, and a resource calendar. What is the
// person's alone stays: the main personal calendar, shared or not, one nobody else has, the one of their own working hours while nobody
// else has it, and a feed they follow. A publish link is no share here: it ends with the account and with the owner. Nor is one with
// somebody whose accounts are all closed.
// A calendar handed on is a shared one from then on where its kind would make it the new owner's own: a personal one would become the
// main calendar of who has none yet, and a resource one their working hours.
const CALENDAR = "mantle.work.calendar.Calendar"
const SHARE = "mantle.work.calendar.CalendarShare"
const {find} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {scheduleCalendarId} = ec.resource.script("component://mr-mantle/service/mantle/party/TimeZones.js")
const {isClosed, isOrganization, looksAfterOwn} = ec.resource.script("component://mr-mantle/service/mantle/work/CalendarLinks.js")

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
// whether who the share names can open the calendar with it: a group or an organization, or a person who can sign in
function opens({userId, userGroupId, partyId}) {
    if (userGroupId) return true
    if (!userId) return isOrganization(partyId) || looksAfterOwn(partyId)
    const account = find("moqui.security.UserAccount", {userId}).one()
    return !!account && !isClosed(account)
}
const sharedWithOthers = (calendar, managerId) =>
    sharesOf(calendar.calendarId).some(
        share => !names(share, calendar.ownerPartyId) && !(managerId && share.userId === managerId) && opens(share)
    )
// Whether the calendar, owned by a person, goes to a new owner when the person leaves; or, of a person who has left, to a new manager
// when the account managerId leaves that looked after it since
function goesOn(calendar, managerId = null) {
    const {calendarId, ownerPartyId, calendarKindEnumId: kind} = calendar
    if (kind === "CalkShared") return sharedWithOthers(calendar, managerId)
    if (kind === "CalkResource") return calendarId !== scheduleCalendarId(ownerPartyId) || sharedWithOthers(calendar, managerId)
    return (
        kind === "CalkPersonal" && calendarId !== mainCalendar(ownerPartyId)?.calendarId && sharedWithOthers(calendar, managerId)
    )
}
// Whether the caller, whose permission lets them hand on others' calendars, hands on those of the party: of an organization its own
// operator, and of a person that of an organization the person works or worked for (Access.js handsOver)
function mayHandOn(ownerPartyId) {
    const {handsOver} = ec.resource.script("component://mr-mantle/service/mantle/Access.js")
    const may = partyId => handsOver("CALENDAR_OWNER_CHANGE", partyId)
    if (!ownerPartyId || may(ownerPartyId)) return true
    if (isOrganization(ownerPartyId)) return false
    const works = find("mantle.party.PartyRelationship", {fromPartyId: ownerPartyId}).condition("relationshipTypeEnumId", "in", [
        "PrtAgent",
        "PrtEmployee",
        "PrtMember"
    ])
    return Array.from(works.list()).some(row => may(row.toPartyId))
}
// The calendars of a person that go on, by name
const goingOn = partyId =>
    Array.from(find(CALENDAR, {ownerPartyId: partyId}).orderBy("calendarName").list()).filter(row => goesOn(row))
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
;({mainCalendar, goesOn, goingOn, mayHandOn, giveTo})
