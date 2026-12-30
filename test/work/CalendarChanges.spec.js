// The calendar gaps of IronStone M7 on the Mantle side (mantle.work.EventServices and CalendarServices): changing or
// cancelling one occurrence, this and following, or all of a recurring event (update#EventOccurrence,
// cancel#EventOccurrence, restore#EventOccurrence), the user's declined invitations and the location and organizer in get#FullCalendarData, the
// invitation digest (get#InvitationDigest), optional attendees in the iCalendar maps, the cancel to a removed attendee
// (remove#EventAttendee), the bookings checked again when an event moves (check#ResourceBookings), an event seen through a
// shared calendar in get#RecordLinkInfo, and who may fetch a calendar subscription. New spec, no Groovy original.
function errorOf(name, params) {
    try { call(name, params) } catch (e) { ec.message.clearErrors(); return String(e.message) }
    return null
}
const hour = 3600000
const day = 24 * hour
// Monday 7 June 2027 in Chicago (CDT, UTC-5), the time zone of the spec's users; far from the real clock, so the reminder
// and fetch jobs never see these events
const dayStart = Date.UTC(2027, 5, 7, 5, 0, 0)
const at = (hours) => new Date(dayStart + hours * hour)
// before both the clock and the pinned time: the authorization checks read memberships at the clock's time
const past = Date.now() - 30 * day
const setTime = (hours) => ec.user.setEffectiveTime(dayStart + hours * hour)
const CAL = "mantle.work.CalendarServices"
const EV = "mantle.work.EventServices"
const WEP = "mantle.work.effort.WorkEffortParty"
const WORK = "mantle.work.effort.WorkEffort"
// the spec's people have first names after S, so the directory lists that show 50 people by first name (IronStone BOSS's
// Contacts spec looks for its demo contact Sam) are not pushed past by them when the suites share a database
const party = {}
const user = {}
const cal = {}
const we = {}
const FETCH_JOB = "fetch_CalendarSubscriptions"
let fetchJobPaused = null

spec({
    stepwise: true,
    setupSpec() {
        login("john.doe")
        setTime(8)
        ec.artifactExecution.disableAuthz()
        try {
            const job = ec.entity.find("moqui.service.job.ServiceJob").condition("jobName", FETCH_JOB).one()
            if (job != null) {
                fetchJobPaused = job.paused ?? "N"
                call("update#moqui.service.job.ServiceJob", { jobName: FETCH_JOB, paused: "Y" })
            }
        } finally { ec.artifactExecution.enableAuthz() }
    },
    cleanupSpec() {
        if (fetchJobPaused == null) return
        ec.artifactExecution.disableAuthz()
        try { call("update#moqui.service.job.ServiceJob", { jobName: FETCH_JOB, paused: fetchJobPaused }) }
        finally { ec.artifactExecution.enableAuthz() }
    },
    setup() { ec.artifactExecution.disableAuthz() },
    cleanup() {
        ec.artifactExecution.enableAuthz()
        login("john.doe")
    },
})

// run as one of the spec's users (authz stays disabled, so only the services' own checks apply)
function as(first, run) {
    login(`cc.${first.toLowerCase()}`, "Lantern-quartz-41!")
    try { return run() } finally { login("john.doe") }
}
// run as one of the spec's users with authz on, as a screen would, the user's organizations in the user context
function asAuthorized(first, run) {
    login(`cc.${first.toLowerCase()}`, "Lantern-quartz-41!")
    call("mantle.party.PartyServices.setup#UserOrganizationInfo", {})
    ec.artifactExecution.enableAuthz()
    try { return run() } finally {
        ec.artifactExecution.disableAuthz()
        for (const name of ["userOrgIds", "filterOrgIds", "activeOrgId"]) delete ec.user.context[name]
        login("john.doe")
    }
}
const event = (name, fields) => call(`${EV}.create#Event`, Object.assign({ workEffortName: name }, fields)).workEffortId
const invite = (workEffortId, partyId, fields) => call("mantle.work.WorkEffortServices.add#WorkEffortParty", Object.assign({ workEffortId, partyId,
        roleTypeId: "Assignee", statusId: "WeptOffered" }, fields || {}))
const rowOf = (workEffortId, partyId) => ec.entity.find(WEP).condition("workEffortId", workEffortId).condition("partyId", partyId)
        .condition("thruDate", null).one()
const notices = (userId, topic) => Array.from(ec.entity.find("moqui.security.user.NotificationMessageUser").condition("userId", userId).list())
        .map((row) => ec.entity.find("moqui.security.user.NotificationMessage").condition("notificationMessageId", row.notificationMessageId).one())
        .filter((notice) => notice.topic === topic)
const week = (params) => call(`${EV}.get#FullCalendarData`, Object.assign({ start: "2027-06-06", end: "2027-06-12" }, params)).eventList
const millis = (value) => value == null ? null : (value instanceof Date ? value.getTime() : (/^-?\d+$/.test(String(value)) ? Number(value) : Date.parse(String(value))))
const workEffort = (id) => ec.entity.find(WORK).condition("workEffortId", id).one()
const recurrenceOf = (id) => ec.entity.find("mantle.work.effort.WorkEffortRecurrence").condition("workEffortId", id).one()
// the weekly series' instances in the six weeks from 7 June, as [title, start]
const sixWeeks = () => as("Tara", () => call(`${EV}.get#FullCalendarData`, { start: "2027-06-06", end: "2027-07-17", calendarIdList: [cal.team],
        titleGString: "${workEffort.workEffortName}" })).eventList.filter((item) => item.title.startsWith("Weekly sync"))
        .map((item) => [item.title, item.start])

feature("five users of an organization, an outside contact, two rooms (one with an approver) and a team calendar shared three ways", {
    when() {
        for (const first of ["Tara", "Umar", "Vin", "Wren", "Yves"]) {
            const username = `cc.${first.toLowerCase()}`
            party[first] = call("mantle.party.PartyServices.create#Person", { firstName: first, lastName: "Calendarchanges" }).partyId
            user[first] = call("mantle.party.PartyServices.create#PartyUserAccount", { partyId: party[first], emailAddress: `${username}@example.com`,
                    username, newPassword: "Lantern-quartz-41!", newPasswordVerify: "Lantern-quartz-41!", timeZone: "America/Chicago" }).userId
            call("create#mantle.party.PartyRelationship", { relationshipTypeEnumId: "PrtEmployee", fromPartyId: party[first], fromRoleTypeId: "Employee",
                    toPartyId: "ORG_ZIZI_RETAIL", toRoleTypeId: "OrgInternal", fromDate: past })
        }
        party.Zola = call("mantle.party.PartyServices.create#Person", { firstName: "Zola", lastName: "Changes" }).partyId
        call("mantle.party.ContactServices.create#EmailAddress", { partyId: party.Zola, emailAddress: "zola.changes@example.com",
                contactMechPurposeId: "EmailPrimary" })
        call("create#mantle.facility.Facility", { facilityId: "CC_ROOM", facilityTypeEnumId: "FcTpRoom", facilityName: "Changes Room",
                ownerPartyId: "ORG_ZIZI_RETAIL" })
        call("create#mantle.facility.Facility", { facilityId: "CC_ROOM_B", facilityTypeEnumId: "FcTpRoom", facilityName: "Changes Room B",
                ownerPartyId: "ORG_ZIZI_RETAIL" })
        call("create#mantle.facility.FacilityParty", { facilityId: "CC_ROOM_B", partyId: party.Wren, roleTypeId: "BookingApprover", fromDate: dayStart - day })
        // record visibility under the user organization filter, as an app's authorization has it
        call("create#moqui.security.UserGroup", { userGroupId: "CC_FILTERED", description: "Calendar changes filtered" })
        call("create#moqui.security.ArtifactGroup", { artifactGroupId: "CC_FILTERED", description: "Calendar changes filtered" })
        for (const artifactName of ["mantle.party.CommunicationServices.get#RecordLinkInfo", `${EV}.get#InvitationDigest`])
            call("create#moqui.security.ArtifactGroupMember", { artifactGroupId: "CC_FILTERED", artifactTypeEnumId: "AT_SERVICE",
                    artifactName, nameIsPattern: "N", inheritAuthz: "Y" })
        call("create#moqui.security.ArtifactAuthz", { artifactAuthzId: "CC_FILTERED", userGroupId: "CC_FILTERED", artifactGroupId: "CC_FILTERED",
                authzTypeEnumId: "AUTHZT_ALLOW", authzActionEnumId: "AUTHZA_ALL" })
        call("create#moqui.security.ArtifactAuthzFilter", { artifactAuthzId: "CC_FILTERED", entityFilterSetId: "MANTLE_USER_ORG" })
        for (const first of ["Vin", "Wren", "Yves"]) call("create#moqui.security.UserGroupMember", { userGroupId: "CC_FILTERED", userId: user[first],
                fromDate: past })
        as("Tara", () => {
            cal.team = call(`${CAL}.create#Calendar`, { calendarName: "Tara Team", color: "#43a047" }).calendarId
            call(`${CAL}.share#Calendar`, { calendarId: cal.team, userId: user.Umar, permissionEnumId: "CalpView" })
            call(`${CAL}.share#Calendar`, { calendarId: cal.team, userId: user.Vin, permissionEnumId: "CalpView" })
            call(`${CAL}.share#Calendar`, { calendarId: cal.team, userId: user.Wren, permissionEnumId: "CalpFreeBusy" })
        })
        return {}
    },
    then() {
        Object.values(user).every((userId) => userId != null)
        cal.team != null
    },
})

feature("get#FullCalendarData: an invitation the user declined is left out even in a calendar asked for; location and organizer come with each event", {
    when() {
        setTime(8.1)
        we.planning = as("Tara", () => event("Planning", { estimatedStartDate: at(10), estimatedCompletionDate: at(11), calendarId: cal.team,
                location: "Room 5", assignToPartyId: party.Tara }))
        invite(we.planning, party.Umar)
        as("Umar", () => call(`${EV}.respond#EventInvitation`, { workEffortId: we.planning, response: "decline" }))
        const find = (list) => list.find((item) => item.workEffortId === we.planning)
        return {
            umar: find(as("Umar", () => week({ calendarIdList: [cal.team] }))),
            umarShown: find(as("Umar", () => week({ calendarIdList: [cal.team], showDeclined: true }))),
            vin: find(as("Vin", () => week({ calendarIdList: [cal.team] }))),
            wren: find(as("Wren", () => week({ calendarIdList: [cal.team] }))),
            tara: find(as("Tara", () => week({ calendarIdList: [cal.team] }))),
        }
    },
    then({ umar, umarShown, vin, wren, tara }) {
        umar == null
        umarShown.partyStatusId == "WeptDeclined"
        vin.location == "Room 5"
        vin.ownerPartyId == party.Tara
        vin.ownerName == "Tara Calendarchanges"
        vin.freeBusyOnly == false
        // free/busy: no details
        wren.freeBusyOnly == true
        wren.title == "Busy"
        wren.location == null
        wren.ownerPartyId == null
        wren.ownerName == null
        tara.location == "Room 5"
    },
})

feature("an optional attendee is OPT-PARTICIPANT and one for information NON-PARTICIPANT in the iCalendar maps and the written file", {
    when() {
        setTime(8.2)
        we.review = as("Tara", () => event("Review", { estimatedStartDate: at(13), estimatedCompletionDate: at(14), assignToPartyId: party.Tara,
                location: "Room 7" }))
        invite(we.review, party.Umar, { expectationEnumId: "WepeInvRequired" })
        invite(we.review, party.Vin, { expectationEnumId: "WepeInvRequested" })
        invite(we.review, party.Wren, { expectationEnumId: "WepeFyi" })
        const maps = as("Tara", () => call(`${EV}.get#EventIcsMaps`, { workEffortIdList: [we.review] })).eventMapList
        const text = ec.factory.getTool("ICalendar").write({ method: "REQUEST", events: maps })
        const lines = String(text).replace(/\r\n[ \t]/g, "").split("\r\n").filter((line) => /^ATTENDEE[;:]/.test(line))
        return { roles: Object.fromEntries(maps[0].attendees.map((person) => [person.email, person.role])), lines }
    },
    then({ roles, lines }) {
        roles["cc.umar@example.com"] == "REQ-PARTICIPANT"
        roles["cc.vin@example.com"] == "OPT-PARTICIPANT"
        roles["cc.wren@example.com"] == "NON-PARTICIPANT"
        lines.find((line) => line.endsWith("cc.vin@example.com")).includes("ROLE=OPT-PARTICIPANT")
    },
})

feature("get#InvitationDigest: who has the latest invitation, as send#EventInvitations decides it; a change makes everyone pending again", {
    when() {
        setTime(8.3)
        const digest = () => as("Tara", () => call(`${EV}.get#InvitationDigest`, { workEffortId: we.review }))
        const before = digest()
        as("Tara", () => call(`${EV}.send#EventInvitations`, { workEffortId: we.review }))
        const sent = digest()
        setTime(8.31)
        call("update#mantle.work.effort.WorkEffort", { workEffortId: we.review, location: "Room 9" })
        const changed = digest()
        return { before, sent, changed, umarRow: rowOf(we.review, party.Umar),
            umar: as("Umar", () => call(`${EV}.get#InvitationDigest`, { workEffortId: we.review })) }
    },
    then({ before, sent, changed, umarRow, umar }) {
        before.digest.length == 8
        before.pendingPartyIdList.sort() == [party.Umar, party.Vin, party.Wren].sort()
        before.attendeeList.every((attendee) => attendee.sentBefore == false && attendee.upToDate == false)
        sent.digest == before.digest
        sent.pendingPartyIdList == []
        sent.attendeeList.every((attendee) => attendee.upToDate == true)
        umarRow.invitationHash == sent.digest
        changed.digest != sent.digest
        changed.pendingPartyIdList.length == 3
        changed.attendeeList.every((attendee) => attendee.sentBefore == true && attendee.upToDate == false)
        // an attendee may read it (leaving out the attendee's own row)
        umar.digest == changed.digest
        !umar.attendeeList.some((attendee) => attendee.partyId === party.Umar)
    },
})

feature("remove#EventAttendee: an attendee with an invitation is told, a user by notification, an outside contact by an iMIP CANCEL naming only them", {
    when() {
        setTime(8.4)
        invite(we.review, party.Zola)
        as("Tara", () => call(`${EV}.send#EventInvitations`, { workEffortId: we.review }))
        setTime(8.41)
        const umar = as("Tara", () => call(`${EV}.remove#EventAttendee`, { workEffortId: we.review, partyId: party.Umar, message: "Not needed after all" }))
        const zola = as("Tara", () => call(`${EV}.remove#EventAttendee`, { workEffortId: we.review, partyId: party.Zola }))
        invite(we.review, party.Yves)
        const yves = as("Tara", () => call(`${EV}.remove#EventAttendee`, { workEffortId: we.review, partyId: party.Yves }))
        const cancel = zola.cancelIcsText ? ec.factory.getTool("ICalendar").parse(zola.cancelIcsText) : null
        const umarNotices = notices(user.Umar, "EventInvitation").sort((a, b) => millis(a.sentDate) - millis(b.sentDate))
        return { umar, zola, yves, cancel, umarNotice: umarNotices[umarNotices.length - 1], umarRow: rowOf(we.review, party.Umar), zolaRow: rowOf(we.review, party.Zola),
            organizer: as("Tara", () => errorOf(`${EV}.remove#EventAttendee`, { workEffortId: we.review, partyId: party.Tara })),
            email: ec.entity.find("moqui.basic.email.EmailMessage").condition("toAddresses", "zola.changes@example.com").orderBy("-emailMessageId").list()[0] }
    },
    then({ umar, zola, yves, cancel, umarNotice, umarRow, zolaRow, organizer, email }) {
        umar.removedCount == 1
        umar.notified == true
        umar.notifiedUserIds == [user.Umar]
        umarNotice.titleText.startsWith("Tara Calendarchanges removed you from Review, ")
        JSON.parse(umarNotice.messageJson).message == "Not needed after all"
        umarRow == null
        zola.notified == true
        zola.emailedAddressList == ["zola.changes@example.com"]
        cancel.method == "CANCEL"
        cancel.events[0].status == "CANCELLED"
        cancel.events[0].attendees.map((person) => person.email) == ["zola.changes@example.com"]
        email.subject.startsWith("Cancelled: Review")
        zolaRow == null
        // never invited: nothing to cancel
        yves.removedCount == 1
        yves.notified == false
        organizer.includes("The organizer stays on the event")
    },
})

feature("update#EventOccurrence: this occurrence, the same one again, this and following with the count carried, all; attendees told", {
    when() {
        setTime(9)
        we.weekly = as("Tara", () => event("Weekly sync", { estimatedStartDate: at(15), estimatedCompletionDate: at(15.5), assignToPartyId: party.Tara,
                calendarId: cal.team, rrule: "FREQ=WEEKLY;COUNT=6", recurrenceTimeZone: "America/Chicago" }))
        invite(we.weekly, party.Umar, { statusId: "WeptAssigned" })
        as("Tara", () => {
            call(`${EV}.book#Resource`, { workEffortId: we.weekly, facilityId: "CC_ROOM" })
            call(`${EV}.send#EventInvitations`, { workEffortId: we.weekly })
        })
        const umarBefore = notices(user.Umar, "EventInvitation").length
        const start = sixWeeks()
        setTime(9.01)
        const thisOne = as("Tara", () => call(`${EV}.update#EventOccurrence`, { workEffortId: we.weekly, instanceStart: "2027-06-14 15:00", scope: "this",
                start: "2027-06-14 16:00", end: "2027-06-14 16:30", notify: "Y", eventUrl: "/apps/Home/openRecord?recordEntityName=mantle.work.effort.WorkEffort&id=" + we.weekly }))
        const again = as("Tara", () => call(`${EV}.update#EventOccurrence`, { workEffortId: we.weekly, instanceStart: "2027-06-14 15:00", scope: "this",
                workEffortName: "Weekly sync (late)" }))
        we.override = thisOne.targetWorkEffortId
        const link = ec.entity.find("mantle.work.effort.WorkEffortRecurrenceInstance").condition("workEffortId", we.override).one()
        const afterThis = sixWeeks()
        setTime(9.02)
        const following = as("Tara", () => call(`${EV}.update#EventOccurrence`, { workEffortId: we.weekly, instanceStart: "2027-06-28 15:00", scope: "following",
                start: "2027-06-28 16:00", end: "2027-06-28 16:30", notify: "Y" }))
        we.next = following.targetWorkEffortId
        const afterFollowing = sixWeeks()
        setTime(9.03)
        const all = as("Tara", () => call(`${EV}.update#EventOccurrence`, { workEffortId: we.next, instanceStart: "2027-07-05 16:00", scope: "all",
                workEffortName: "Weekly sync (new)" }))
        return { umarBefore, start, thisOne, again, link, afterThis, following, afterFollowing, all,
            overrideRow: workEffort(we.override), overrideUmar: rowOf(we.override, party.Umar),
            overrideRoom: ec.entity.find("mantle.work.effort.WorkEffortFacility").condition("workEffortId", we.override).condition("facilityId", "CC_ROOM").one(),
            overrideCalendar: ec.entity.find("mantle.work.calendar.CalendarWorkEffort").condition("workEffortId", we.override).count(),
            oldRule: recurrenceOf(we.weekly).rrule, newRule: recurrenceOf(we.next).rrule, nextRow: workEffort(we.next),
            nextUmar: rowOf(we.next, party.Umar), umarNotices: notices(user.Umar, "EventInvitation").length,
            umarLinks: notices(user.Umar, "EventInvitation").map((notice) => notice.linkText) }
    },
    then({ umarBefore, start, thisOne, again, link, afterThis, following, afterFollowing, all, overrideRow, overrideUmar, overrideRoom, overrideCalendar,
            oldRule, newRule, nextRow, nextUmar, umarNotices, umarLinks }) {
        start.map((entry) => entry[1]) == ["2027-06-07T15:00:00", "2027-06-14T15:00:00", "2027-06-21T15:00:00", "2027-06-28T15:00:00",
            "2027-07-05T15:00:00", "2027-07-12T15:00:00"]
        // this: an instance of its own, keyed by the rule's start, with the series' people, room and calendar
        thisOne.seriesWorkEffortId == we.weekly
        thisOne.targetWorkEffortId != we.weekly
        thisOne.notifiedCount == 1
        thisOne.message.startsWith("Event changed: ")
        thisOne.bookingList.map((booking) => [booking.facilityId, booking.statusId]) == [["CC_ROOM", "WefAssigned"]]
        thisOne.conflictList == []
        again.targetWorkEffortId == thisOne.targetWorkEffortId
        link.seriesWorkEffortId == we.weekly
        millis(link.recurrenceDate) == at(7 * 24 + 15).getTime()
        overrideRow.workEffortName == "Weekly sync (late)"
        millis(overrideRow.estimatedStartDate) == at(7 * 24 + 16).getTime()
        overrideUmar.statusId == "WeptAssigned"
        overrideRoom.statusId == "WefAssigned"
        overrideCalendar == 1
        afterThis.filter((entry) => entry[1].startsWith("2027-06-14")) == [["Weekly sync (late)", "2027-06-14T16:00:00"]]
        afterThis.length == 6
        // this and following: the series ends before the 28th; the new one starts an hour later with the three left
        oldRule == "FREQ=WEEKLY;UNTIL=20270628T195959Z"
        newRule == "FREQ=WEEKLY;COUNT=3"
        following.seriesWorkEffortId == we.next
        following.notifiedCount == 1
        millis(nextRow.estimatedStartDate) == at(21 * 24 + 16).getTime()
        nextUmar.statusId == "WeptAssigned"
        afterFollowing == [["Weekly sync", "2027-06-07T15:00:00"], ["Weekly sync (late)", "2027-06-14T16:00:00"], ["Weekly sync", "2027-06-21T15:00:00"],
            ["Weekly sync", "2027-06-28T16:00:00"], ["Weekly sync", "2027-07-05T16:00:00"], ["Weekly sync", "2027-07-12T16:00:00"]]
        // all, with no new time: the series' own fields
        all.targetWorkEffortId == we.next
        workEffort(we.next).workEffortName == "Weekly sync (new)"
        all.bookingList == []
        umarNotices == umarBefore + 2
        // the link of the notice, which has the record, is of the instance moved
        umarLinks.includes("/apps/Home/openRecord?recordEntityName=mantle.work.effort.WorkEffort&id=" + thisOne.targetWorkEffortId) == true
    },
})

feature("cancel#EventOccurrence: this occurrence by EXDATE, a changed instance cancelled, this and following by UNTIL, and a single event", {
    when() {
        setTime(10)
        const umarBefore = notices(user.Umar, "EventInvitation").length
        const third = as("Tara", () => call(`${EV}.cancel#EventOccurrence`, { workEffortId: we.weekly, instanceStart: "2027-06-21 15:00", scope: "this", notify: "Y" }))
        const umarAfter = notices(user.Umar, "EventInvitation").length
        const afterThird = sixWeeks()
        const changed = as("Tara", () => call(`${EV}.cancel#EventOccurrence`, { workEffortId: we.override, scope: "this" }))
        const afterChanged = sixWeeks()
        const following = as("Tara", () => call(`${EV}.cancel#EventOccurrence`, { workEffortId: we.next, instanceStart: "2027-07-05 16:00", scope: "following" }))
        const afterFollowing = sixWeeks()
        we.single = as("Tara", () => event("One-off", { estimatedStartDate: at(24 + 9), estimatedCompletionDate: at(24 + 10), assignToPartyId: party.Tara }))
        const single = as("Tara", () => call(`${EV}.cancel#EventOccurrence`, { workEffortId: we.single }))
        return { umarBefore, third, umarAfter, afterThird, changed, afterChanged, following, afterFollowing, single,
            exdates: recurrenceOf(we.weekly).exdates, nextRule: recurrenceOf(we.next).rrule }
    },
    then({ umarBefore, third, umarAfter, afterThird, changed, afterChanged, following, afterFollowing, single, exdates, nextRule }) {
        third.exdate == "20270621T200000Z"
        third.cancelledWorkEffortIds == []
        third.notifiedCount == 1
        umarAfter == umarBefore + 1
        !afterThird.some((entry) => entry[1].startsWith("2027-06-21"))
        changed.cancelledWorkEffortIds == [we.override]
        changed.exdate == "20270614T200000Z"
        workEffort(we.override).statusId == "WeCancelled"
        exdates == "20270621T200000Z,20270614T200000Z"
        afterChanged.map((entry) => entry[1]) == ["2027-06-07T15:00:00", "2027-06-28T16:00:00", "2027-07-05T16:00:00", "2027-07-12T16:00:00"]
        nextRule == "FREQ=WEEKLY;UNTIL=20270705T205959Z"
        following.cancelledWorkEffortIds == []
        afterFollowing.map((entry) => entry[1]) == ["2027-06-07T15:00:00", "2027-06-28T16:00:00"]
        single.cancelledWorkEffortIds == [we.single]
        workEffort(we.single).statusId == "WeCancelled"
    },
})

feature("restore#EventOccurrence: an instance's EXDATE taken off, a changed instance restored to its status, a single event; an attendee and a live event refused", {
    when() {
        setTime(10.5)
        const params = { workEffortId: we.weekly, instanceStart: "2027-06-21 15:00", notify: "Y" }
        const attendee = as("Umar", () => errorOf(`${EV}.restore#EventOccurrence`, params))
        const third = as("Tara", () => call(`${EV}.restore#EventOccurrence`, params))
        const changed = as("Tara", () => call(`${EV}.restore#EventOccurrence`, { workEffortId: we.override }))
        const again = as("Tara", () => errorOf(`${EV}.restore#EventOccurrence`, { workEffortId: we.override }))
        const single = as("Tara", () => call(`${EV}.restore#EventOccurrence`, { workEffortId: we.single }))
        return { attendee, third, changed, again, single, exdates: recurrenceOf(we.weekly).exdates, weeks: sixWeeks() }
    },
    then({ attendee, third, changed, again, single, exdates, weeks }) {
        attendee.includes("may change it")
        third.exdate == "20270621T200000Z"
        third.restoredWorkEffortIds == []
        third.notifiedCount == 1
        third.message.startsWith("Event restored: ")
        changed.exdate == "20270614T200000Z"
        changed.restoredWorkEffortIds == [we.override]
        workEffort(we.override).statusId != "WeCancelled"
        again.includes("This event is not cancelled")
        exdates == null
        single.restoredWorkEffortIds == [we.single]
        workEffort(we.single).statusId == "WeInPlanning"
        weeks.map((entry) => entry[1]) == ["2027-06-07T15:00:00", "2027-06-14T16:00:00", "2027-06-21T15:00:00", "2027-06-28T16:00:00"]
        weeks[1][0] == "Weekly sync (late)"
    },
})

feature("a move checks the bookings again: a clash refuses it unless allowed, and an approved booking of a room with an approver is asked again", {
    when() {
        setTime(11)
        return as("Tara", () => {
            we.first = event("Room first", { estimatedStartDate: at(24 + 10), estimatedCompletionDate: at(24 + 11), assignToPartyId: party.Tara })
            we.second = event("Room second", { estimatedStartDate: at(24 + 13), estimatedCompletionDate: at(24 + 14), assignToPartyId: party.Tara })
            call(`${EV}.book#Resource`, { workEffortId: we.first, facilityId: "CC_ROOM" })
            call(`${EV}.book#Resource`, { workEffortId: we.second, facilityId: "CC_ROOM" })
            const clash = errorOf(`${EV}.update#EventOccurrence`, { workEffortId: we.second, start: "2027-06-08 10:30", end: "2027-06-08 11:30" })
            const unmoved = millis(workEffort(we.second).estimatedStartDate)
            const allowed = call(`${EV}.update#EventOccurrence`, { workEffortId: we.second, start: "2027-06-08 10:30", end: "2027-06-08 11:30", allowConflicts: true })
            // a room with an approver, its booking approved (assigned)
            we.roomB = event("Room B meeting", { estimatedStartDate: at(24 + 15), estimatedCompletionDate: at(24 + 16), assignToPartyId: party.Tara })
            call("create#mantle.work.effort.WorkEffortFacility", { workEffortId: we.roomB, facilityId: "CC_ROOM_B", statusId: "WefAssigned" })
            const moved = call(`${EV}.update#EventOccurrence`, { workEffortId: we.roomB, start: "2027-06-08 16:00", end: "2027-06-08 17:00" })
            const renamed = call(`${EV}.update#EventOccurrence`, { workEffortId: we.first, workEffortName: "Room first (renamed)" })
            return { clash, unmoved, allowed, moved, renamed, roomB: ec.entity.find("mantle.work.effort.WorkEffortFacility")
                    .condition("workEffortId", we.roomB).condition("facilityId", "CC_ROOM_B").one() }
        })
    },
    then({ clash, unmoved, allowed, moved, renamed, roomB }) {
        clash.includes("Changes Room is booked then: Room first")
        unmoved == at(24 + 13).getTime()
        allowed.conflictList.map((conflict) => [conflict.facilityId, conflict.workEffortId]) == [["CC_ROOM", we.first]]
        millis(workEffort(we.second).estimatedStartDate) == at(24 + 10.5).getTime()
        moved.bookingList.map((booking) => [booking.facilityId, booking.previousStatusId, booking.statusId]) == [["CC_ROOM_B", "WefAssigned", "WefRequested"]]
        roomB.statusId == "WefRequested"
        renamed.bookingList == []
    },
})

// SEC-MAR-222: update#WorkEffort (REST's PATCH of a work effort) checks an event's new time as update#EventOccurrence does
feature("an event changed field by field moves with its room to a free time, is refused a time when the room is taken, and is completed late; a task's dates are its own", {
    when() {
        setTime(11.2)
        const UPDATE = "mantle.work.WorkEffortServices.update#WorkEffort"
        call("create#moqui.security.UserGroup", { userGroupId: "CC_CHANGERS", description: "Calendar changes by field" })
        call("create#moqui.security.UserGroupMember", { userGroupId: "CC_CHANGERS", userId: user.Tara, fromDate: past })
        ec.resource.script("component://mr-mantle/test/ServiceGrants.js").services("CC_CHANGERS", [UPDATE])
        const span = (from) => ({ estimatedStartDate: at(48 + from), estimatedCompletionDate: at(48 + from + 1) })
        const [taken, late, mine] = as("Tara", () => [["Taken", 19], ["Late", 22], ["Mine", 17]].map(([name, from]) => {
            const id = event(name, { ...span(from), assignToPartyId: party.Tara })
            call(`${EV}.book#Resource`, { workEffortId: id, facilityId: "CC_ROOM" })
            return id
        }))
        const change = (fields, workEffortId = mine) => asAuthorized("Tara", () => errorOf(UPDATE, { workEffortId, ...fields }))
        const now = () => { const row = workEffort(mine); return [row.workEffortName, (millis(row.estimatedStartDate) - at(48).getTime()) / hour] }
        const refused = change({ workEffortName: "Moved", ...span(19.5) }), kept = now()
        const moved = change({ workEffortName: "Moved", ...span(20.5) }), there = now()
        // over its own old time, and by one on it who may not book for it: the app that calls for them has checked them
        const own = change(span(21)), nearer = now()
        const assignee = as("Umar", () => errorOf(UPDATE, { workEffortId: mine, ...span(19.5) }))
        const inRoom = as("Tara", () => call(`${EV}.get#FullCalendarData`, { facilityId: "CC_ROOM", start: "2027-06-09", end: "2027-06-09" }).eventList)
                .filter((one) => one.workEffortId === mine).map((one) => (millis(one.startMillis) - at(48).getTime()) / hour)
        // it ended when the next one had begun
        const done = change({ statusId: "WeComplete", actualCompletionDate: at(48 + 22.5) })
        const { workEffortId: taskId } = call(`create#${WORK}`, { workEffortTypeEnumId: "WetTask", workEffortName: "Task of Tara", statusId: "WeInPlanning",
            ownerPartyId: party.Tara, ...span(9) })
        const task = change(span(19), taskId)
        return { refused, kept, moved, there, own, nearer, assignee, inRoom, done, status: workEffort(mine).statusId, task, taskStart: millis(workEffort(taskId).estimatedStartDate) }
    },
    then({ refused, kept, moved, there, own, nearer, assignee, inRoom, done, status, task, taskStart }) {
        // told once
        refused.split("Changes Room is booked then: Taken").length == 2
        kept == ["Mine", 17]
        moved == null && there == ["Moved", 20.5]
        own == null && nearer == ["Moved", 21]
        assignee.includes("Changes Room is booked then: Busy")
        inRoom == [21]
        done == null && status == "WeComplete"
        task == null && taskStart == at(48 + 19).getTime()
    },
})

feature("a meeting is begun early, completed, resumed and corrected with its approved room, and holds it by the times it had", {
    when() {
        const UPDATE = "mantle.work.WorkEffortServices.update#WorkEffort"
        const plan = { estimatedStartDate: at(48 + 14), estimatedCompletionDate: at(48 + 15) }
        const [before, id] = as("Tara", () => [event("Room B before", { estimatedStartDate: at(48 + 13), estimatedCompletionDate: at(48 + 14), assignToPartyId: party.Tara }),
            event("Room B approved", { ...plan, assignToPartyId: party.Tara })])
        for (const workEffortId of [before, id])
            call("create#mantle.work.effort.WorkEffortFacility", { workEffortId, facilityId: "CC_ROOM_B", statusId: "WefAssigned" })
        // each change with the status of the booking after it and the event's actual times
        const change = (hours, fields) => {
            setTime(hours)
            const error = asAuthorized("Tara", () => errorOf(UPDATE, { workEffortId: id, ...fields }))
            const { actualStartDate, actualCompletionDate } = workEffort(id)
            return [error, ec.entity.find("mantle.work.effort.WorkEffortFacility").condition({ workEffortId: id, facilityId: "CC_ROOM_B" }).one().statusId,
                ...[actualStartDate, actualCompletionDate].map((value) => value == null ? null : (millis(value) - at(48).getTime()) / hour)]
        }
        return { begun: change(48 + 13.75, { statusId: "WeInProgress", description: "All are here", ...plan }), done: change(48 + 14.75, { statusId: "WeComplete" }),
            resumed: change(48 + 14.8, { statusId: "WeInProgress" }), again: change(48 + 15, { statusId: "WeComplete" }),
            corrected: change(48 + 16, { estimatedCompletionDate: at(48 + 15.5) }), planned: millis(workEffort(id).estimatedCompletionDate) }
    },
    then({ begun, done, resumed, again, corrected, planned }) {
        begun == [null, "WefAssigned", 13.75, null]
        done == [null, "WefAssigned", 13.75, 14.75]
        resumed == [null, "WefAssigned", 13.75, 14.75]
        again == [null, "WefAssigned", 13.75, 14.75]
        corrected == [null, "WefAssigned", 13.75, 14.75] && planned == at(48 + 15.5).getTime()
    },
})

feature("a cancelled event moves freely, and it or an instance comes back only where its room is not taken", {
    when() {
        setTime(11.3)
        const UPDATE = "mantle.work.WorkEffortServices.update#WorkEffort"
        const span = (from) => ({ estimatedStartDate: at(72 + from), estimatedCompletionDate: at(72 + from + 1) })
        const booked = (name, from, fields) => as("Tara", () => {
            const id = event(name, { ...span(from), assignToPartyId: party.Tara, ...fields })
            call(`${EV}.book#Resource`, { workEffortId: id, facilityId: "CC_ROOM" })
            return id
        })
        const id = booked("Called off", 17)
        const change = (fields) => asAuthorized("Tara", () => errorOf(UPDATE, { workEffortId: id, ...fields }))
        const occurrence = (verb, fields, workEffortId = id) => as("Tara", () => errorOf(`${EV}.${verb}#EventOccurrence`, { workEffortId, ...fields }))
        const now = () => { const row = workEffort(id); return [row.statusId, (millis(row.estimatedStartDate) - at(72).getTime()) / hour] }
        const cancelled = change({ statusId: "WeCancelled" })
        booked("Room taken", 19)
        booked("Room taken too", 21)
        const byField = change(span(19)), there = now()
        const byMove = occurrence("update", { start: "2027-06-10 21:00", end: "2027-06-10 22:00" })
        const setBack = change({ statusId: "WeInPlanning" }), restored = occurrence("restore"), kept = now()
        const toFree = change(span(23)), back = occurrence("restore"), live = now()
        // one instance of a series left out, and its hour given to another
        const series = booked("Thursdays", 7, { rrule: "FREQ=WEEKLY;COUNT=3", recurrenceTimeZone: "America/Chicago" })
        const second = { instanceStart: "2027-06-17 07:00" }
        const left = occurrence("cancel", { ...second, scope: "this" }, series)
        const other = booked("Instead", 7 * 24 + 7)
        const instance = occurrence("restore", second, series), exdates = recurrenceOf(series).exdates
        as("Tara", () => call(`${EV}.cancel#EventOccurrence`, { workEffortId: other }))
        const instanceBack = occurrence("restore", second, series)
        return { cancelled, byField, there, byMove, setBack, restored, kept, toFree, back, live, left, instance, exdates, instanceBack, after: recurrenceOf(series).exdates }
    },
    then({ cancelled, byField, there, byMove, setBack, restored, kept, toFree, back, live, left, instance, exdates, instanceBack, after }) {
        cancelled == null && byField == null && there == ["WeCancelled", 19]
        byMove == null
        setBack.includes("Changes Room is booked then: Room taken too")
        restored.includes("Changes Room is booked then: Room taken too")
        kept == ["WeCancelled", 21]
        toFree == null && back == null && live == ["WeInPlanning", 23]
        left == null && instance.includes("Changes Room is booked then: Instead") && exdates == "20270617T120000Z"
        instanceBack == null && after == null
    },
})

// SEC-BOS-270: a move keeps the booking of equipment its mover could no longer book, and says so once
feature("moving an event whose equipment can no longer be booked goes through with one warning, by its name to who sees the equipment; a save at the same time has none", {
    when() {
        setTime(11.5)
        for (const [assetId, assetName, ownerPartyId] of [["CC_BEAMER", "Changes Beamer", "ORG_ZIZI_RETAIL"], ["CC_ACME", "Acme Beamer", "ORG_ACME"]])
            call("create#mantle.product.asset.Asset", { assetId, assetTypeEnumId: "AstTpEquipment", assetName, ownerPartyId, bookable: "Y" })
        call("create#moqui.security.UserGroup", { userGroupId: "CC_MOVERS", description: "Calendar changes movers" })
        call("create#moqui.security.UserGroupMember", { userGroupId: "CC_MOVERS", userId: user.Tara, fromDate: past })
        ec.resource.script("component://mr-mantle/test/ServiceGrants.js").services("CC_MOVERS",
                [`${EV}.book#Resource`, `${EV}.check#ResourceBookings`, `${EV}.update#EventOccurrence`])
        const id = as("Tara", () => event("Beamer show", { estimatedStartDate: at(96 + 9), estimatedCompletionDate: at(96 + 10), assignToPartyId: party.Tara }))
        const tara = (name, params) => asAuthorized("Tara", () => call(`${EV}.${name}`, Object.assign({ workEffortId: id }, params)))
        const move = (from, to) => tara("update#EventOccurrence", { start: `2027-06-11 ${from}:00`, end: `2027-06-11 ${to}:00` }).warningList
        tara("book#Resource", { assetId: "CC_BEAMER" })
        const bookable = move("10", "11")
        call("update#mantle.product.asset.Asset", { assetId: "CC_BEAMER", bookable: "N" })
        const same = move("10", "11")
        const named = move("12", "13")
        // another organization's, which was put on the event for them
        call("create#mantle.work.effort.WorkEffortAssetAssign", { workEffortId: id, assetId: "CC_ACME", fromDate: past, statusId: "WeaaAssigned" })
        call("update#mantle.product.asset.Asset", { assetId: "CC_BEAMER", bookable: "Y" })
        const unseen = move("14", "15")
        const checked = tara("check#ResourceBookings", { startDate: at(96 + 16), endDate: at(96 + 17), checkOnly: true })
        return { bookable, same, named, unseen, checked, start: millis(workEffort(id).estimatedStartDate),
            booked: Array.from(ec.entity.find("mantle.work.effort.WorkEffortAssetAssign").condition("workEffortId", id).condition("thruDate", null)
                    .orderBy("assetId").list()).map((row) => [row.assetId, row.statusId]) }
    },
    then({ bookable, same, named, unseen, checked, start, booked }) {
        bookable == []
        same == []
        named == ["No longer available to book: Changes Beamer. The event keeps the booking."]
        unseen == ["Equipment of this event is no longer available to book. The event keeps the booking."]
        // a calendar program's move asks for clashes alone, and there are none
        checked.conflictList == []
        start == at(96 + 14).getTime()
        booked == [["CC_ACME", "WeaaAssigned"], ["CC_BEAMER", "WeaaAssigned"]]
    },
})

feature("get#RecordLinkInfo under the organization filter: an event in a calendar shared for viewing is visible, free/busy is not", {
    when() {
        setTime(12)
        we.everyone = as("Tara", () => event("Town hall", { estimatedStartDate: at(48 + 9), estimatedCompletionDate: at(48 + 10),
                assignToPartyId: party.Tara, visibilityEnumId: "WevAllUsers" }))
        const sees = (first, workEffortId) => asAuthorized(first, () => {
            const out = ec.service.sync().name("mantle.party.CommunicationServices.get#RecordLinkInfo").parameters({ recordEntityName: WORK,
                recordId: workEffortId, checkOnly: true }).call()
            if (ec.message.hasError()) { const errors = ec.message.getErrorsString(); ec.message.clearErrors(); return `error: ${errors}` }
            return out.recordVisible === true
        })
        return { vin: sees("Vin", we.planning), wren: sees("Wren", we.planning), yves: sees("Yves", we.planning), yvesEveryone: sees("Yves", we.everyone),
            yvesReview: sees("Yves", we.review) }
    },
    then({ vin, wren, yves, yvesEveryone, yvesReview }) {
        vin == true
        wren == false
        yves == false
        yvesEveryone == true
        // Yves was on the review and was taken off it
        yvesReview == false
    },
})

feature("a calendar subscription is fetched by the job or by a user who manages its calendar, not by another user", {
    when() {
        setTime(13)
        cal.feed = as("Tara", () => call(`${CAL}.subscribe#Calendar`, { url: "https://calendar.example.com/changes.ics", fetchNow: false })).calendarId
        // fetched a moment ago, so not due: nothing reaches the network
        call("update#mantle.work.calendar.CalendarSubscription", { calendarId: cal.feed, lastFetchDate: ec.user.nowTimestamp, lastFetchStatus: "ok" })
        const userCall = (first, name, params) => asAuthorized(first, () => {
            const out = ec.service.sync().name(name).parameters(params).call()
            if (ec.message.hasError()) { const errors = ec.message.getErrorsString(); ec.message.clearErrors(); return `error: ${errors}` }
            return out
        })
        return {
            // fetch#CalendarSubscription for one calendar has the same check as the job's service
            umar: userCall("Umar", `${CAL}.fetch#CalendarSubscription`, { calendarId: cal.feed }),
            tara: userCall("Tara", `${CAL}.fetch#CalendarSubscriptions`, { calendarId: cal.feed }),
            job: call(`${CAL}.fetch#CalendarSubscriptions`, { calendarId: cal.feed }),
        }
    },
    then({ umar, tara, job }) {
        umar.includes(`Calendar ${cal.feed} not found`)
        tara.fetchedCount == 0
        tara.failedCount == 0
        job.fetchedCount == 0
        job.failedCount == 0
    },
})

// SEC-MAR-214: who may change an event of no project puts people on it and ends their part; one on it has their own part
feature("an event's people are changed by its owner and an editor of its calendar; one on it answers for themselves, again after a no, and leaves", {
    when() {
        setTime(14)
        const shared = as("Tara", () => {
            const calendarId = call(`${CAL}.create#Calendar`, { calendarName: "Tara Guests" }).calendarId
            call(`${CAL}.share#Calendar`, { calendarId, userId: user.Wren, permissionEnumId: "CalpEdit" })
            return calendarId
        })
        const id = as("Tara", () => event("Guests", { estimatedStartDate: at(72 + 9), estimatedCompletionDate: at(72 + 10), calendarId: shared,
                assignToPartyId: party.Tara }))
        // under a grant of the services with the filters of their organizations
        call("create#moqui.security.UserGroup", { userGroupId: "CC_GUESTS", description: "Calendar changes guests" })
        for (const first of ["Tara", "Umar", "Wren"]) call("create#moqui.security.UserGroupMember", { userGroupId: "CC_GUESTS", userId: user[first],
                fromDate: past })
        const service = (verb) => `mantle.work.WorkEffortServices.${verb}#WorkEffortParty`
        ec.resource.script("component://mr-mantle/test/ServiceGrants.js").services("CC_GUESTS",
                ["add", "update", "remove"].map(service).concat(`${EV}.check#EventAccess`))
        const change = (first, verb, fields) => asAuthorized(first, () => errorOf(service(verb), Object.assign({ workEffortId: id }, fields)))
        const add = (first, other) => change(first, "add", { partyId: party[other], roleTypeId: "Assignee", statusId: "WeptOffered" })
        const answer = (first, other, statusId) => change(first, "update", { workEffortPartyId: rowOf(id, party[other])?.workEffortPartyId, statusId })
        const out = { byOwner: add("Tara", "Umar"), byEditor: add("Wren", "Vin"), byGuest: add("Umar", "Yves"),
            declined: answer("Umar", "Umar", "WeptDeclined"), accepted: answer("Umar", "Umar", "WeptAssigned"), forOther: answer("Umar", "Vin", "WeptDeclined"),
            endsOther: change("Umar", "remove", { partyId: party.Vin }) }
        out.answers = [rowOf(id, party.Umar).statusId, rowOf(id, party.Vin).statusId]
        const offers = (first) => asAuthorized(first, () => ec.resource.script("component://mr-mantle/service/mantle/work/WorkAccess.js").changesParties(id))
        out.offered = ["Tara", "Wren", "Umar"].map(offers)
        out.leaves = change("Umar", "remove", { partyId: party.Umar })
        out.again = add("Umar", "Umar")
        out.ownerEnds = change("Tara", "remove", { partyId: party.Vin })
        out.people = Array.from(ec.entity.find(WEP).condition("workEffortId", id).condition("thruDate", null).list()).map((row) => row.partyId)
        return out
    },
    then({ byOwner, byEditor, byGuest, declined, accepted, forOther, endsOther, answers, offered, leaves, again, ownerEnds, people }) {
        [byOwner, byEditor, declined, accepted, leaves, ownerEnds] == [null, null, null, null, null, null]
        byGuest.includes("PERMISSION_DENIED")
        forOther.includes("PERMISSION_DENIED")
        endsOther.includes("PERMISSION_DENIED")
        again.includes("PERMISSION_DENIED")
        answers == ["WeptAssigned", "WeptOffered"]
        offered == [true, true, false]
        people == [party.Tara]
    },
})
