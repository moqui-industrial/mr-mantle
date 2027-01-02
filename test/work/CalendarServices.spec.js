// Calendars, events, invitations, free/busy, resource booking and reminders (mantle.work.CalendarServices and
// mantle.work.EventServices): calendar collections with shares and publish links, get#FullCalendarData over calendars,
// parties, rooms and equipment, RSVP, invitations to new and changed attendees, get#FreeBusy, book#Resource, the reminder
// job, recurrence, feeds, export and import and the iMIP REPLY (the framework's ICalendar tool; no feed is fetched over
// the network) and the WorkEffortPartyAsset view: the Mantle side of IronStone M7. New spec, no Groovy original.
function errorOf(name, params) {
    try { call(name, params) } catch (e) { ec.message.clearErrors(); return String(e.message) }
    return null
}
const hour = 3600000
const day = 24 * hour
// Monday 10 May 2027 in Chicago (CDT, UTC-5), the time zone of the spec's users; far from the real clock, so the reminder
// job the scheduler runs never sees these events
const dayStart = Date.UTC(2027, 4, 10, 5, 0, 0)
const at = (hours) => new Date(dayStart + hours * hour)
const setTime = (hours) => ec.user.setEffectiveTime(dayStart + hours * hour)
const CAL = "mantle.work.CalendarServices"
const EV = "mantle.work.EventServices"
const WEP = "mantle.work.effort.WorkEffortParty"
const party = {}
const user = {}
const cal = {}
const we = {}
let publishToken
// the scheduler's fetch job would GET the spec's feed URL (https://calendar.example.com/...): it is paused while the
// spec runs, so no spec step reaches the network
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

// run as one of the spec's users (authz stays disabled, so only the services' own conditions apply)
function as(first, run) {
    login(`cs.${first.toLowerCase()}`, "Lantern-quartz-41!")
    try { return run() } finally { login("john.doe") }
}
const event = (name, fields) => call(`${EV}.create#Event`, Object.assign({ workEffortName: name }, fields)).workEffortId
const invite = (workEffortId, partyId, statusId) => call("mantle.work.WorkEffortServices.add#WorkEffortParty", { workEffortId, partyId,
        roleTypeId: "Assignee", statusId: statusId || "WeptOffered" })
const rowOf = (workEffortId, partyId) => ec.entity.find(WEP).condition("workEffortId", workEffortId).condition("partyId", partyId).one()
const notices = (userId, topic) => Array.from(ec.entity.find("moqui.security.user.NotificationMessageUser").condition("userId", userId).list())
        .map((row) => ec.entity.find("moqui.security.user.NotificationMessage").condition("notificationMessageId", row.notificationMessageId).one())
        .filter((notice) => notice.topic === topic)
const week = (params) => call(`${EV}.get#FullCalendarData`, Object.assign({ start: "2027-05-09", end: "2027-05-15" }, params)).eventList
const namesOf = (events) => events.map((item) => item.title)
const millis = (value) => value == null ? null : (/^-?\d+$/.test(String(value)) ? Number(value) : Date.parse(String(value)))
// a date field (epoch millis text of its UTC day) as yyyy-MM-dd
const dayText = (value) => value == null ? null : new Date(millis(value)).toISOString().substring(0, 10)

feature("four users of an organization, an outside contact, two meeting rooms (one with an approver) and a projector", {
    when() {
        for (const first of ["Ada", "Ben", "Cy", "Dee"]) {
            const username = `cs.${first.toLowerCase()}`
            party[first] = call("mantle.party.PartyServices.create#Person", { firstName: first, lastName: "Calendarspec" }).partyId
            user[first] = call("mantle.party.PartyServices.create#PartyUserAccount", { partyId: party[first], emailAddress: `${username}@example.com`,
                    username, newPassword: "Lantern-quartz-41!", newPasswordVerify: "Lantern-quartz-41!", timeZone: "America/Chicago" }).userId
            call("create#mantle.party.PartyRelationship", { relationshipTypeEnumId: "PrtEmployee", fromPartyId: party[first], fromRoleTypeId: "Employee",
                    toPartyId: "ORG_ZIZI_RETAIL", toRoleTypeId: "OrgInternal", fromDate: dayStart - 30 * day })
        }
        party.Xena = call("mantle.party.PartyServices.create#Person", { firstName: "Xena", lastName: "Outside" }).partyId
        call("mantle.party.ContactServices.create#EmailAddress", { partyId: party.Xena, emailAddress: "xena.outside@example.com",
                contactMechPurposeId: "EmailPrimary" })
        call("create#mantle.facility.Facility", { facilityId: "CS_ROOM_A", facilityTypeEnumId: "FcTpRoom", facilityName: "Calendar Room A",
                ownerPartyId: "ORG_ZIZI_RETAIL" })
        call("create#mantle.facility.Facility", { facilityId: "CS_ROOM_B", facilityTypeEnumId: "FcTpRoom", facilityName: "Calendar Room B",
                ownerPartyId: "ORG_ZIZI_RETAIL" })
        call("create#mantle.facility.FacilityParty", { facilityId: "CS_ROOM_B", partyId: party.Dee, roleTypeId: "BookingApprover",
                fromDate: dayStart - day })
        call("create#mantle.product.asset.Asset", { assetId: "CS_PROJECTOR", assetTypeEnumId: "AstTpEquipment", assetName: "Calendar Projector",
                ownerPartyId: "ORG_ZIZI_RETAIL" })
        return {}
    },
    then() {
        Object.values(user).every((userId) => userId != null)
        party.Xena != null
    },
})

feature("a user's default calendar is made on first use; another can take the default, and the default is not deleted", {
    when() {
        setTime(8.01)
        return as("Ada", () => {
            const first = call(`${CAL}.get#UserCalendars`, {})
            const again = call(`${CAL}.ensure#UserDefaultCalendar`, {})
            cal.adaDefault = again.calendarId
            cal.projects = call(`${CAL}.create#Calendar`, { calendarName: "Ada Projects", color: "#43a047" }).calendarId
            const projects = ec.entity.find("mantle.work.calendar.Calendar").condition("calendarId", cal.projects).one()
            call(`${CAL}.update#Calendar`, { calendarId: cal.projects, isDefault: "Y" })
            const defaultsAfter = Array.from(ec.entity.find("mantle.work.calendar.Calendar").condition("ownerPartyId", party.Ada)
                    .condition("isDefault", "Y").list()).map((row) => row.calendarId)
            call(`${CAL}.update#Calendar`, { calendarId: cal.adaDefault, isDefault: "Y" })
            const deleteDefault = errorOf(`${CAL}.delete#Calendar`, { calendarId: cal.adaDefault })
            // a shared calendar of the organization: its creator gets a manage share
            const team = call(`${CAL}.create#Calendar`, { calendarName: "Zizi All Hands", calendarKindEnumId: "CalkShared", ownerPartyId: "ORG_ZIZI_RETAIL" })
            cal.team = team.calendarId
            const after = call(`${CAL}.get#UserCalendars`, {})
            return { first, again, projects, defaultsAfter, deleteDefault, team, after }
        })
    },
    then({ first, again, projects, defaultsAfter, deleteDefault, team, after }) {
        first.calendarList.length == 1
        first.calendarList[0].calendarName == "Ada Calendarspec"
        first.calendarList[0].isDefault == true
        first.calendarList[0].group == "mine"
        first.calendarList[0].permissionEnumId == "CalpManage"
        again.created == false
        again.calendarId == first.defaultCalendarId
        projects.isDefault == "N"
        projects.calendarKindEnumId == "CalkPersonal"
        defaultsAfter == [cal.projects]
        deleteDefault.includes("default calendar cannot be deleted")
        team.calendarShareId != null
        after.calendarList.map((entry) => entry.calendarName) == ["Ada Calendarspec", "Ada Projects", "Zizi All Hands"]
        after.calendarList.find((entry) => entry.calendarId === cal.team).group == "shared"
        after.calendarList.find((entry) => entry.calendarId === cal.team).permissionEnumId == "CalpManage"
    },
})

feature("shares give view, free/busy or edit to a user, a group or an organization's people; only a manager shares", {
    when() {
        setTime(8.02)
        const shared = as("Ada", () => {
            call(`${CAL}.share#Calendar`, { calendarId: cal.projects, userId: user.Ben, permissionEnumId: "CalpView" })
            call(`${CAL}.share#Calendar`, { calendarId: cal.projects, userId: user.Cy, permissionEnumId: "CalpFreeBusy" })
            // everyone of the organization may view the all-hands calendar
            call(`${CAL}.share#Calendar`, { calendarId: cal.team, partyId: "ORG_ZIZI_RETAIL", permissionEnumId: "CalpView" })
            const lowerLastManager = errorOf(`${CAL}.share#Calendar`, { calendarId: cal.team, userId: user.Ada, permissionEnumId: "CalpView" })
            const publish = call(`${CAL}.share#Calendar`, { calendarId: cal.projects, publish: true, permissionEnumId: "CalpView", password: "open sesame" })
            publishToken = publish.publishToken
            return { lowerLastManager, publish, mine: call(`${CAL}.get#UserCalendars`, {}).calendarList }
        })
        const ben = as("Ben", () => ({
            calendars: call(`${CAL}.get#UserCalendars`, {}).calendarList,
            share: errorOf(`${CAL}.share#Calendar`, { calendarId: cal.projects, userId: user.Dee }),
        }))
        const cy = as("Cy", () => call(`${CAL}.check#CalendarAccess`, { calendarId: cal.projects }))
        const dee = as("Dee", () => ({
            team: call(`${CAL}.check#CalendarAccess`, { calendarId: cal.team }).userPermissionEnumId,
        }))
        // unsharing ends the share
        setTime(8.03)
        as("Ada", () => call(`${CAL}.share#Calendar`, { calendarId: cal.team, userId: user.Dee, permissionEnumId: "CalpEdit" }))
        const deeEdit = as("Dee", () => call(`${CAL}.check#CalendarAccess`, { calendarId: cal.team }).userPermissionEnumId)
        setTime(8.04)
        const unshared = as("Ada", () => call(`${CAL}.unshare#Calendar`, { calendarId: cal.team, userId: user.Dee }).unsharedCount)
        const deeAfter = as("Dee", () => call(`${CAL}.check#CalendarAccess`, { calendarId: cal.team }).userPermissionEnumId)
        return { shared, ben, cy, dee, deeEdit, unshared, deeAfter }
    },
    then({ shared, ben, cy, dee, deeEdit, unshared, deeAfter }) {
        shared.lowerLastManager.includes("keeps at least one manage share")
        shared.publish.publishToken.length == 40
        shared.mine.find((entry) => entry.calendarId === cal.projects).shareCount == 2
        shared.mine.find((entry) => entry.calendarId === cal.projects).hasPublishLink == true
        ben.calendars.filter((entry) => entry.group === "shared").map((entry) => [entry.calendarName, entry.permissionEnumId]) ==
            [["Ada Projects", "CalpView"], ["Zizi All Hands", "CalpView"]]
        ben.calendars.find((entry) => entry.calendarId === cal.projects).ownerName == "Ada Calendarspec"
        ben.share.includes("You need permission to manage")
        cy.userPermissionEnumId == "CalpFreeBusy"
        cy.isOwner == false
        dee.team == "CalpView"
        deeEdit == "CalpEdit"
        unshared == 1
        // the organization's share still gives view
        deeAfter == "CalpView"
    },
})

feature("events in calendars, with invitations, a meeting room, a declined lunch, a daily standup and an all-day holiday", {
    when() {
        setTime(8.1)
        as("Ada", () => {
            we.review = event("Design review", { estimatedStartDate: at(10), estimatedCompletionDate: at(11), assignToPartyId: party.Ada,
                    calendarId: cal.projects, purposeEnumId: "WepMeeting" })
            we.focus = event("Focus time", { estimatedStartDate: at(13), estimatedCompletionDate: at(14), assignToPartyId: party.Ada,
                    calendarId: cal.projects })
            we.standup = event("Daily standup", { estimatedStartDate: at(9), estimatedCompletionDate: at(9.25), assignToPartyId: party.Ada,
                    recurStartCron: "0 0 9 * * ?", recurLimit: 3 })
            we.holiday = event("Company holiday", { allDayStart: "2027-05-14", assignToPartyId: party.Ada, calendarId: cal.team })
            we.roomSync = event("Room sync", { estimatedStartDate: at(24 + 14), estimatedCompletionDate: at(24 + 15), assignToPartyId: party.Ada })
            we.lunch = event("Team lunch", { estimatedStartDate: at(12), estimatedCompletionDate: at(13), assignToPartyId: party.Ada })
            return null
        })
        invite(we.review, party.Ben)
        invite(we.review, party.Cy)
        invite(we.lunch, party.Ben, "WeptDeclined")
        return { calendarRows: ec.entity.find("mantle.work.calendar.CalendarWorkEffort").condition("calendarId", cal.projects).count() }
    },
    then({ calendarRows }) {
        Object.values(we).every((workEffortId) => workEffortId != null)
        calendarRows == 2
        rowOf(we.review, party.Ben).statusId == "WeptOffered"
    },
})

feature("book#Resource: without a policy assigned at once, a conflict refused, with an approver requested, equipment and cancel", {
    when() {
        setTime(8.2)
        return as("Ada", () => {
            const roomA = call(`${EV}.book#Resource`, { workEffortId: we.roomSync, facilityId: "CS_ROOM_A" })
            const again = call(`${EV}.book#Resource`, { workEffortId: we.roomSync, facilityId: "CS_ROOM_A" })
            we.overlap = event("Overlapping sync", { estimatedStartDate: at(24 + 14.5), estimatedCompletionDate: at(24 + 15.5), assignToPartyId: party.Ada })
            const refused = errorOf(`${EV}.book#Resource`, { workEffortId: we.overlap, facilityId: "CS_ROOM_A" })
            const refusedRows = ec.entity.find("mantle.work.effort.WorkEffortFacility").condition("workEffortId", we.overlap).count()
            const allowed = call(`${EV}.book#Resource`, { workEffortId: we.overlap, facilityId: "CS_ROOM_A", allowConflicts: true })
            const cancelled = call(`${EV}.cancel#ResourceBooking`, { workEffortId: we.overlap, facilityId: "CS_ROOM_A" }).cancelledCount
            const roomB = call(`${EV}.book#Resource`, { workEffortId: we.review, facilityId: "CS_ROOM_B" })
            const projector = call(`${EV}.book#Resource`, { workEffortId: we.review, assetId: "CS_PROJECTOR" })
            return { roomA, again, refused, refusedRows, allowed, cancelled, roomB, projector }
        })
    },
    then({ roomA, again, refused, refusedRows, allowed, cancelled, roomB, projector }) {
        roomA.statusId == "WefAssigned"
        roomA.requiresApproval == false
        again.statusId == "WefAssigned"
        refused.includes("Calendar Room A is booked then: Room sync")
        refusedRows == 0
        allowed.statusId == "WefAssigned"
        allowed.conflictList.map((conflict) => conflict.workEffortId) == [we.roomSync]
        cancelled == 1
        roomB.statusId == "WefRequested"
        roomB.requiresApproval == true
        roomB.approverPartyIdList == [party.Dee]
        projector.statusId == "WeaaAssigned"
        ec.entity.find("mantle.work.effort.WorkEffortFacility").condition("workEffortId", we.overlap).count() == 0
    },
})

feature("only the organizer or an editor of its calendar books for an event", {
    when() {
        return { ben: as("Ben", () => errorOf(`${EV}.book#Resource`, { workEffortId: we.focus, facilityId: "CS_ROOM_A" })) }
    },
    then({ ben }) {
        // Ben may view Ada Projects, so he sees the event but may not change it
        ben.includes("Only the organizer of Focus time")
    },
})

// an event's text is what was written, also with a < in it (an invitation's <https://...>): each place that shows it escapes it
feature("update#WorkEffort keeps an event's name and description as written", {
    when() {
        const workEffortName = "Plan: cost < budget"
        const description = "Join at <https://meet.example.com/plan>"
        const workEffortId = as("Ada", () => event("Plan", { estimatedStartDate: at(16) }))
        const error = as("Ada", () => errorOf("mantle.work.WorkEffortServices.update#WorkEffort", { workEffortId, workEffortName, description }))
        const stored = ec.entity.find("mantle.work.effort.WorkEffort").condition("workEffortId", workEffortId).one()
        call("mantle.work.WorkEffortServices.delete#WorkEffort", { workEffortId, deleteWorkEffortParties: true })
        return { workEffortName, description, error, stored }
    },
    then({ workEffortName, description, error, stored }) {
        !error
        stored.workEffortName == workEffortName
        stored.description == description
    },
})

// Commons calendar editors (Nov 12, 2026): putting an event in a calendar gives its editors no more than the one who put it there.
// Ben, invited to Ada's design review, puts it in his own calendar to see it there: he, and Cy who edits Ben's calendar, change
// nothing; Dee, an editor of Ada's calendar, still changes it, and putting it in her own calendar keeps that
feature("an attendee who puts an invitation in a calendar of their own sees it there and changes nothing; an editor of the organizer's calendar still does", {
    when() {
        setTime(8.21)
        const benCalendarId = as("Ben", () => call(`${CAL}.ensure#UserDefaultCalendar`, {}).calendarId)
        as("Ben", () => call(`${CAL}.share#Calendar`, { calendarId: benCalendarId, userId: user.Cy, permissionEnumId: "CalpEdit" }))
        as("Ada", () => call(`${CAL}.share#Calendar`, { calendarId: cal.projects, userId: user.Dee, permissionEnumId: "CalpEdit" }))
        const link = (calendarId) => ec.entity.find("mantle.work.calendar.CalendarWorkEffort").condition("calendarId", calendarId)
                .condition("workEffortId", we.review).one()
        const ben = as("Ben", () => ({
            added: call(`${CAL}.add#CalendarEvent`, { calendarId: benCalendarId, workEffortId: we.review }).added,
            access: call(`${EV}.check#EventAccess`, { workEffortId: we.review }),
            moved: errorOf(`${EV}.update#EventOccurrence`, { workEffortId: we.review, start: "2027-05-10 15:00", end: "2027-05-10 16:00" }),
            cancelled: errorOf(`${EV}.cancel#EventOccurrence`, { workEffortId: we.review }),
            booked: errorOf(`${EV}.book#Resource`, { workEffortId: we.review, facilityId: "CS_ROOM_A" }),
        }))
        const benLink = link(benCalendarId)
        const cy = as("Cy", () => ({
            access: call(`${EV}.check#EventAccess`, { workEffortId: we.review }),
            moved: errorOf(`${EV}.update#EventOccurrence`, { workEffortId: we.review, start: "2027-05-10 15:00", end: "2027-05-10 16:00" }),
        }))
        const deeCalendarId = as("Dee", () => call(`${CAL}.ensure#UserDefaultCalendar`, {}).calendarId)
        const dee = as("Dee", () => ({
            access: call(`${EV}.check#EventAccess`, { workEffortId: we.review }),
            added: call(`${CAL}.add#CalendarEvent`, { calendarId: deeCalendarId, workEffortId: we.review }).added,
        }))
        const deeLink = link(deeCalendarId)
        const review = ec.entity.find("mantle.work.effort.WorkEffort").condition("workEffortId", we.review).one()
        // as it was for the features after
        setTime(8.22)
        as("Ben", () => call(`${CAL}.remove#CalendarEvent`, { calendarId: benCalendarId, workEffortId: we.review }))
        as("Dee", () => call(`${CAL}.remove#CalendarEvent`, { calendarId: deeCalendarId, workEffortId: we.review }))
        as("Ben", () => call(`${CAL}.unshare#Calendar`, { calendarId: benCalendarId, userId: user.Cy }))
        as("Ada", () => call(`${CAL}.unshare#Calendar`, { calendarId: cal.projects, userId: user.Dee }))
        return { ben, benLink, cy, dee, deeLink, review }
    },
    then({ ben, benLink, cy, dee, deeLink, review }) {
        ben.added == true
        ben.access.canView == true
        ben.access.canEdit == false
        ben.moved.includes("Only the organizer of Design review")
        ben.cancelled.includes("Only the organizer of Design review")
        ben.booked.includes("Only the organizer of Design review")
        cy.access.canView == true
        cy.access.canEdit == false
        cy.moved.includes("Only the organizer of Design review")
        benLink.viewOnly == "Y"
        millis(review.estimatedStartDate) == millis(at(10))
        review.statusId != "WeCancelled"
        dee.access.canEdit == true
        dee.added == true
        deeLink.viewOnly == "N"
    },
})

// People follow-up 1 (Nov 12, 2026; impl-manufacturing F39, which BOSS's get#EventAccessInfo guarded alone): a production run, a
// WetEvent of purpose WepProductionRun, is kept by Manufacturing (the EventManager ProductionRun): Mantle's event services change it
// for nobody, its organizer included
feature("a production run is changed by no user through the event services, its organizer included", {
    when() {
        setTime(8.215)
        const runId = as("Ada", () => event("Run of widgets", { estimatedStartDate: at(24 * 40 + 8), estimatedCompletionDate: at(24 * 40 + 12),
                assignToPartyId: party.Ada, purposeEnumId: "WepProductionRun" }))
        const ada = as("Ada", () => ({
            access: call(`${EV}.check#EventAccess`, { workEffortId: runId, permission: "check" }),
            moved: errorOf(`${EV}.update#EventOccurrence`, { workEffortId: runId, start: "2027-06-19 09:00", end: "2027-06-19 13:00" }),
            cancelled: errorOf(`${EV}.cancel#EventOccurrence`, { workEffortId: runId }),
        }))
        const run = ec.entity.find("mantle.work.effort.WorkEffort").condition("workEffortId", runId).one()
        return { ada, run }
    },
    then({ ada, run }) {
        ada.access.canView == true && ada.access.canEdit == false && ada.access.isOrganizer == true
        ada.access.eventManagerId == "ProductionRun" && ada.access.managedBy == "its production run in Manufacturing"
        ada.moved.includes("is changed on its production run in Manufacturing")
        ada.cancelled.includes("is changed on its production run in Manufacturing")
        millis(run.estimatedStartDate) == millis(at(24 * 40 + 8)) && run.statusId != "WeCancelled"
    },
})

// Commons calendar review (Nov 12, 2026): the links made before viewOnly are marked once (migrate#CalendarViewOnlyLinks). Ben's old
// link to Ada's design review in his own calendar is marked to be seen only, so he and Cy, his calendar's editor, change nothing;
// Ada's own links, the call Dee (her delegate) made in Ada's calendar, the all-hands Ben edits through the team calendar and an
// event with no organizer stay as they were; a second run has nothing to do
feature("the calendar links made before viewOnly are marked once: an attendee's invitation in their own calendar to be seen only, the rest as they were", {
    when() {
        setTime(8.23)
        const LINK = "mantle.work.calendar.CalendarWorkEffort"
        const linkOf = (calendarId, workEffortId) => ec.entity.find(LINK).condition("calendarId", calendarId).condition("workEffortId", workEffortId).one()
        // a link as it was before viewOnly
        const legacy = (calendarId, workEffortId) => {
            const row = linkOf(calendarId, workEffortId)
            if (row == null) call(`create#${LINK}`, { calendarId, workEffortId })
            else { row.set("viewOnly", null); row.update() }
        }
        const later = (hours) => new Date(Date.UTC(2028, 0, 10, 15, 0, 0) + hours * hour)
        const benCalendarId = as("Ben", () => call(`${CAL}.ensure#UserDefaultCalendar`, {}).calendarId)
        as("Ben", () => call(`${CAL}.share#Calendar`, { calendarId: benCalendarId, userId: user.Cy, permissionEnumId: "CalpEdit" }))
        as("Ada", () => {
            call(`${CAL}.share#Calendar`, { calendarId: cal.projects, userId: user.Dee, permissionEnumId: "CalpEdit" })
            call(`${CAL}.share#Calendar`, { calendarId: cal.team, userId: user.Ben, permissionEnumId: "CalpEdit" })
        })
        const delegated = as("Dee", () => event("Delegated call", { estimatedStartDate: later(0), estimatedCompletionDate: later(1), calendarId: cal.projects }))
        const allHands = as("Ada", () => event("All hands", { estimatedStartDate: later(2), estimatedCompletionDate: later(3), calendarId: cal.team }))
        const ownerless = call("create#mantle.work.effort.WorkEffort", { workEffortTypeEnumId: "WetEvent", workEffortName: "Imported", statusId: "WeApproved",
                estimatedStartDate: later(4), estimatedCompletionDate: later(5) }).workEffortId
        const added = { delegated: linkOf(cal.projects, delegated).viewOnly, allHands: linkOf(cal.team, allHands).viewOnly }
        for (const [calendarId, workEffortId] of [[benCalendarId, we.review], [cal.projects, we.review], [cal.projects, we.focus], [cal.projects, delegated],
                [cal.team, allHands], [benCalendarId, allHands], [benCalendarId, ownerless]]) legacy(calendarId, workEffortId)
        const calendarIdList = [benCalendarId, cal.projects, cal.team]
        const first = call(`${CAL}.migrate#CalendarViewOnlyLinks`, { calendarIdList })
        const again = call(`${CAL}.migrate#CalendarViewOnlyLinks`, { calendarIdList })
        const marks = { review: linkOf(benCalendarId, we.review).viewOnly, reviewOwn: linkOf(cal.projects, we.review).viewOnly,
            focus: linkOf(cal.projects, we.focus).viewOnly, delegated: linkOf(cal.projects, delegated).viewOnly, teamAllHands: linkOf(cal.team, allHands).viewOnly,
            benAllHands: linkOf(benCalendarId, allHands).viewOnly, ownerless: linkOf(benCalendarId, ownerless).viewOnly }
        const ben = as("Ben", () => ({ review: call(`${EV}.check#EventAccess`, { workEffortId: we.review }).canEdit,
            allHands: call(`${EV}.check#EventAccess`, { workEffortId: allHands }).canEdit }))
        const cy = as("Cy", () => ({ review: errorOf(`${EV}.update#EventOccurrence`, { workEffortId: we.review, start: "2027-05-10 15:00", end: "2027-05-10 16:00" }),
            allHands: call(`${EV}.check#EventAccess`, { workEffortId: allHands }).canEdit }))
        const ada = as("Ada", () => call(`${EV}.check#EventAccess`, { workEffortId: delegated }).canEdit)
        const review = ec.entity.find("mantle.work.effort.WorkEffort").condition("workEffortId", we.review).one()
        // as it was for the features after
        setTime(8.24)
        as("Ben", () => { for (const id of [we.review, allHands, ownerless]) call(`${CAL}.remove#CalendarEvent`, { calendarId: benCalendarId, workEffortId: id }) })
        as("Ada", () => {
            call(`${CAL}.remove#CalendarEvent`, { calendarId: cal.projects, workEffortId: delegated })
            call(`${CAL}.remove#CalendarEvent`, { calendarId: cal.team, workEffortId: allHands })
            call(`${CAL}.unshare#Calendar`, { calendarId: cal.projects, userId: user.Dee })
            call(`${CAL}.unshare#Calendar`, { calendarId: cal.team, userId: user.Ben })
        })
        as("Ben", () => call(`${CAL}.unshare#Calendar`, { calendarId: benCalendarId, userId: user.Cy }))
        return { added, first, again, marks, ben, cy, ada, review }
    },
    then({ added, first, again, marks, ben, cy, ada, review }) {
        added.delegated == "N"
        added.allHands == "N"
        first.markedCount == 1
        first.keptCount == 6
        first.failedCount == 0
        again.markedCount == 0
        again.keptCount == 0
        marks.review == "Y"
        marks.reviewOwn == "N"
        marks.focus == "N"
        marks.delegated == "N"
        marks.teamAllHands == "N"
        marks.benAllHands == "N"
        marks.ownerless == "N"
        ben.review == false
        ben.allHands == true
        cy.review.includes("Only the organizer of Design review")
        cy.allHands == true
        ada == true
        millis(review.estimatedStartDate) == millis(at(10))
    },
})

feature("get#FullCalendarData: calendars with their colors, my events, the standup's recurLimit, all-day days, free/busy calendars", {
    when() {
        setTime(8.3)
        const ada = as("Ada", () => week({ calendarIdList: [cal.projects, cal.team] }))
        const ben = as("Ben", () => week({ calendarIdList: [cal.projects] }))
        const cy = as("Cy", () => week({ calendarIdList: [cal.projects] }))
        const dee = as("Dee", () => call(`${EV}.get#FullCalendarData`, { start: "2027-05-09", end: "2027-05-15", calendarIdList: [cal.projects] }))
        return { ada, ben, cy, dee }
    },
    then({ ada, ben, cy, dee }) {
        // Ada: her two calendars plus every event she is on (the standup is in no calendar), the standup three times by recurLimit
        namesOf(ada).filter((name) => name.startsWith("Daily standup")).length == 3
        ada.filter((item) => item.workEffortId === we.standup).map((item) => item.start) ==
            ["2027-05-10T09:00:00", "2027-05-11T09:00:00", "2027-05-12T09:00:00"]
        ada.find((item) => item.workEffortId === we.standup).recurring == true
        ada.find((item) => item.workEffortId === we.review).color == "#43a047"
        ada.find((item) => item.workEffortId === we.review).calendarId == cal.projects
        ada.find((item) => item.workEffortId === we.review).start == "2027-05-10T10:00:00"
        ada.find((item) => item.workEffortId === we.review).end == "2027-05-10T11:00:00"
        ada.find((item) => item.workEffortId === we.review).title == `Design review [${we.review}]`
        ada.find((item) => item.workEffortId === we.holiday).allDay == true
        ada.find((item) => item.workEffortId === we.holiday).start == "2027-05-14"
        ada.find((item) => item.workEffortId === we.holiday).end == "2027-05-15"
        ada.find((item) => item.workEffortId === we.holiday).calendarId == cal.team
        ada.find((item) => item.workEffortId === we.roomSync).calendarId == null
        ada.find((item) => item.workEffortId === we.lunch) != null
        // Ben: the shared calendar's events and the review he is invited to; the lunch he declined is left out
        ben.map((item) => item.workEffortId).includes(we.focus)
        ben.find((item) => item.workEffortId === we.review).partyStatusId == "WeptOffered"
        !ben.map((item) => item.workEffortId).includes(we.lunch)
        !ben.map((item) => item.workEffortId).includes(we.standup)
        // Cy: free/busy on Ada Projects, so the focus time is Busy without its details; the review Cy is invited to shows
        cy.find((item) => item.workEffortId === we.focus).title == "Busy"
        cy.find((item) => item.workEffortId === we.focus).freeBusyOnly == true
        cy.find((item) => item.workEffortId === we.review).freeBusyOnly == false
        // Dee: not shared, so the calendar is skipped
        dee.skippedCalendarIdList == [cal.projects]
        !dee.eventList.map((item) => item.workEffortId).includes(we.focus)
    },
})

feature("get#FullCalendarData: a room through WorkEffortFacility, equipment, and declined invitations hidden or shown", {
    when() {
        setTime(8.4)
        const roomA = week({ facilityId: "CS_ROOM_A" })
        const roomB = week({ facilityIdList: ["CS_ROOM_B"] })
        const projector = week({ assetId: "CS_PROJECTOR" })
        const benHidden = week({ partyId: party.Ben })
        const benShown = week({ partyId: party.Ben, showDeclined: true })
        return { roomA, roomB, projector, benHidden, benShown }
    },
    then({ roomA, roomB, projector, benHidden, benShown }) {
        // the booking of Room A is a WorkEffortFacility row (Room sync has no WorkEffort.facilityId); the cancelled overlap is gone
        roomA.map((item) => item.workEffortId) == [we.roomSync]
        roomA[0].bookingStatusId == "WefAssigned"
        roomB.map((item) => item.workEffortId) == [we.review]
        roomB[0].bookingStatusId == "WefRequested"
        projector.map((item) => item.workEffortId) == [we.review]
        projector[0].bookingStatusId == "WeaaAssigned"
        !benHidden.map((item) => item.workEffortId).includes(we.lunch)
        benHidden.map((item) => item.workEffortId).includes(we.review)
        benShown.find((item) => item.workEffortId === we.lunch).partyStatusId == "WeptDeclined"
    },
})

feature("RSVP: accept, tentative and decline on my own row, each answer notifying the organizer", {
    when() {
        const statuses = []
        const answers = ["accept", "tentative", "decline", "accept"]
        answers.forEach((response, index) => {
            setTime(8.5 + index * 0.01)
            const out = as("Ben", () => call(`${EV}.respond#EventInvitation`, { workEffortId: we.review, response,
                    message: response === "decline" ? "Out that morning" : null }))
            statuses.push([out.statusId, rowOf(we.review, party.Ben).statusId, out.notifiedUserIds])
        })
        setTime(8.55)
        as("Cy", () => call(`${EV}.respond#EventInvitation`, { workEffortId: we.review, response: "tentative" }))
        return { statuses, adaNotices: notices(user.Ada, "EventInvitationResponse") }
    },
    then({ statuses, adaNotices }) {
        statuses.map((entry) => entry[0]) == ["WeptAssigned", "WeptTentative", "WeptDeclined", "WeptAssigned"]
        statuses.map((entry) => entry[1]) == ["WeptAssigned", "WeptTentative", "WeptDeclined", "WeptAssigned"]
        statuses.every((entry) => entry[2].length == 1 && entry[2][0] === user.Ada)
        adaNotices.length == 5
        adaNotices.some((notice) => notice.titleText === "Ben Calendarspec declined Design review: Out that morning")
        adaNotices.some((notice) => notice.titleText === "Cy Calendarspec tentatively accepted Design review")
        rowOf(we.review, party.Cy).statusId == "WeptTentative"
    },
})

feature("send#EventInvitations goes to new or changed attendees only: users by notification, an outside contact by email", {
    when() {
        setTime(8.6)
        const first = as("Ada", () => call(`${EV}.send#EventInvitations`, { workEffortId: we.review }))
        const firstNotices = { ben: notices(user.Ben, "EventInvitation"), cy: notices(user.Cy, "EventInvitation") }
        setTime(8.61)
        const nothingNew = as("Ada", () => call(`${EV}.send#EventInvitations`, { workEffortId: we.review }))
        // a new attendee from outside
        setTime(8.62)
        invite(we.review, party.Xena)
        const second = as("Ada", () => call(`${EV}.send#EventInvitations`, { workEffortId: we.review }))
        const email = ec.entity.find("moqui.basic.email.EmailMessage").condition("toAddresses", "xena.outside@example.com").one()
        // the event moves: everyone gets the update
        setTime(8.63)
        call("update#mantle.work.effort.WorkEffort", { workEffortId: we.review, estimatedStartDate: at(10.5), estimatedCompletionDate: at(11.5) })
        const third = as("Ada", () => call(`${EV}.send#EventInvitations`, { workEffortId: we.review }))
        const benUpdate = notices(user.Ben, "EventInvitation")
        setTime(8.64)
        const fourth = as("Ada", () => call(`${EV}.send#EventInvitations`, { workEffortId: we.review }))
        return { first, firstNotices, nothingNew, second, email, third, benUpdate, fourth }
    },
    then({ first, firstNotices, nothingNew, second, email, third, benUpdate, fourth }) {
        first.sentPartyIdList.sort() == [party.Ben, party.Cy].sort()
        first.notifiedUserIds.sort() == [user.Ben, user.Cy].sort()
        first.emailedAddressList.length == 0
        firstNotices.ben.length == 1
        firstNotices.ben[0].titleText.startsWith("Ada Calendarspec invited you to Design review, Mon, May 10, 2027 10:00 AM")
        firstNotices.cy.length == 1
        nothingNew.sentPartyIdList.length == 0
        second.sentPartyIdList == [party.Xena]
        second.emailedAddressList == ["xena.outside@example.com"]
        second.notifiedUserIds.length == 0
        email != null
        email.subject.startsWith("Invitation: Design review")
        email.fromAddress == "cs.ada@example.com"
        email.body.includes("Ada Calendarspec invited you to Design review")
        third.sentPartyIdList.sort() == [party.Ben, party.Cy, party.Xena].sort()
        benUpdate.length == 2
        benUpdate.some((notice) => notice.titleText.startsWith("Ada Calendarspec updated Design review, Mon, May 10, 2027 10:30 AM"))
        fourth.sentPartyIdList.length == 0
        rowOf(we.review, party.Xena).invitationSentDate != null
        rowOf(we.review, party.Xena).invitationHash.length == 8
    },
})

feature("get#FreeBusy: a booked room is busy, a declined meeting is not, a tentative answer is tentative; suggested slots", {
    when() {
        setTime(8.7)
        const out = as("Ada", () => call(`${EV}.get#FreeBusy`, { partyIdList: [party.Ben, party.Cy], facilityIdList: ["CS_ROOM_A"],
                fromDate: at(0), thruDate: at(48), workingHoursOnly: true, durationMinutes: 60 }))
        return { out, ben: out.freeBusyList.find((entry) => entry.partyId === party.Ben), cy: out.freeBusyList.find((entry) => entry.partyId === party.Cy),
            room: out.freeBusyList.find((entry) => entry.facilityId === "CS_ROOM_A") }
    },
    then({ out, ben, cy, room }) {
        // Ben accepted the review (now 10:30 to 11:30) and declined the lunch (12:00): only the review is busy
        ben.busyList.map((busy) => [millis(busy.fromDate), millis(busy.thruDate), busy.status]) == [[at(10.5).getTime(), at(11.5).getTime(), "busy"]]
        cy.busyList.map((busy) => busy.status) == ["tentative"]
        room.busyList.map((busy) => [millis(busy.fromDate), millis(busy.thruDate)]) == [[at(24 + 14).getTime(), at(24 + 15).getTime()]]
        // working hours by default, 09:00 to 17:00 on Monday and Tuesday
        ben.workingHourList.map((hours) => [millis(hours.fromDate), millis(hours.thruDate)]) ==
            [[at(9).getTime(), at(17).getTime()], [at(24 + 9).getTime(), at(24 + 17).getTime()]]
        // the first free hour for both and the room: 09:00, then 09:30; the review blocks 10:00 to 11:30
        millis(out.suggestedSlotList[0].fromDate) == at(9).getTime()
        millis(out.suggestedSlotList[1].fromDate) == at(9.5).getTime()
        millis(out.suggestedSlotList[2].fromDate) == at(11.5).getTime()
    },
})

feature("reminders: stored per party, sent once each, a snoozed one held back and sent again after the snooze", {
    when() {
        setTime(9)
        as("Ada", () => {
            we.reminded = event("Reminder check", { estimatedStartDate: at(12), estimatedCompletionDate: at(13), assignToPartyId: party.Ada })
            return null
        })
        invite(we.reminded, party.Ben, "WeptAssigned")
        const stored = as("Ada", () => call(`${EV}.store#WorkEffortReminders`, { workEffortId: we.reminded,
                reminderList: [{ offsetMinutes: 15 }, { offsetMinutes: 60, methodEnumId: "WermEmail" }] }))
        as("Ben", () => call(`${EV}.store#WorkEffortReminders`, { workEffortId: we.reminded, reminderList: [{ offsetMinutes: 10 }] }))
        const run = () => call(`${EV}.send#DueReminders`, {}).sentCount
        setTime(11 + 40 / 60)
        const at1140 = run()
        const at1140again = run()
        const adaEmail = Array.from(ec.entity.find("moqui.basic.email.EmailMessage").condition("toAddresses", "cs.ada@example.com").list())
                .filter((message) => String(message.subject).startsWith("Reminder: Reminder check"))
        setTime(11 + 49 / 60)
        const snoozed = as("Ben", () => call(`${EV}.snooze#Reminder`, { workEffortId: we.reminded, snoozeMinutes: 30 }))
        setTime(11 + 50 / 60)
        const at1150 = run()
        const benAt1150 = notices(user.Ben, "WorkEffortReminder").length
        const adaNotices = notices(user.Ada, "WorkEffortReminder")
        setTime(12 + 20 / 60)
        const at1220 = run()
        const benNotices = notices(user.Ben, "WorkEffortReminder")
        setTime(12 + 25 / 60)
        const at1225 = run()
        // the 15 minute reminder stays when the list is stored again with it; the email one goes
        setTime(12.5)
        const restored = as("Ada", () => call(`${EV}.store#WorkEffortReminders`, { workEffortId: we.reminded, reminderList: [{ offsetMinutes: 15 }] }))
        const adaRows = Array.from(ec.entity.find("mantle.work.effort.WorkEffortReminder").condition("workEffortId", we.reminded)
                .condition("partyId", party.Ada).list())
        return { stored, at1140, at1140again, adaEmail, snoozed, at1150, benAt1150, adaNotices, at1220, benNotices, at1225, restored, adaRows }
    },
    then({ stored, at1140, at1140again, adaEmail, snoozed, at1150, benAt1150, adaNotices, at1220, benNotices, at1225, restored, adaRows }) {
        stored.reminderSeqIdList == ["01", "02"]
        // 11:40: Ada's email an hour before
        at1140 == 1
        at1140again == 0
        adaEmail.length == 1
        adaEmail[0].subject == "Reminder: Reminder check, starts in 20 minutes"
        millis(snoozed.snoozedThruDate) == at(12 + 19 / 60).getTime()
        // 11:50: Ada's 15 minute notification; Ben's 10 minute one is snoozed
        at1150 == 1
        benAt1150 == 0
        adaNotices.length == 1
        adaNotices[0].titleText == "Reminder: Reminder check, starts in 10 minutes"
        // 12:20: the snooze ran out, Ben's comes again once
        at1220 == 1
        benNotices.length == 1
        benNotices[0].titleText == "Reminder: Reminder check, starting now"
        at1225 == 0
        restored.reminderSeqIdList == ["01"]
        restored.removedCount == 1
        adaRows.length == 1
        adaRows[0].sentDate != null
    },
})

// SEC-BOS-109: every recurring event is expanded over the range, so a range is at most 400 days
feature("get#FullCalendarData answers a year and refuses a range of more than 400 days; a booking over a longer event is checked", {
    when() {
        const TASKS = "mantle.work.TaskServices.get#FullCalendarData"
        // an event of 500 days books Room B: book#Resource reads its own span with no limit
        const long = event("Long works", {estimatedStartDate: at(60 * 24), estimatedCompletionDate: at(560 * 24), assignToPartyId: party.Ada})
        return {
            year: call(`${EV}.get#FullCalendarData`, {start: "2027-01-01", end: "2027-12-31", partyId: party.Ada}).eventList,
            wide: errorOf(`${EV}.get#FullCalendarData`, {start: "2027-01-01", end: "2029-01-01", partyId: party.Ada}),
            // no limit is for a service's own use, as the booking's below
            asked: errorOf(`${EV}.get#FullCalendarData`, {start: "2027-01-01", end: "2029-01-01", partyId: party.Ada, maxRangeDays: 0}),
            negative: errorOf(`${EV}.get#FullCalendarData`, {start: "2027-01-01", end: "2029-01-01", partyId: party.Ada, maxRangeDays: -1}),
            // the calendar of tasks is held to the same range
            tasks: errorOf(TASKS, {start: "2027-01-01", end: "2027-12-31", partyId: party.Ada}),
            wideTasks: errorOf(TASKS, {start: "2027-01-01", end: "2029-01-01", partyId: party.Ada}),
            longBooking: errorOf(`${EV}.book#Resource`, {workEffortId: long, facilityId: "CS_ROOM_B"})
        }
    },
    then({year, wide, asked, negative, tasks, wideTasks, longBooking}) {
        negative.includes("at most 400 days")
        year.length > 0
        wide.includes("at most 400 days")
        asked.includes("at most 400 days")
        tasks == null && wideTasks.includes("at most 400 days")
        longBooking == null || !longBooking.includes("at most")
    }
})

feature("a recurring event: without the ICalendar tool the series' first instance only, and a changed instance replaces it", {
    when() {
        setTime(13)
        const series = as("Ada", () => event("Weekly one on one", { estimatedStartDate: at(15), estimatedCompletionDate: at(15.5),
                assignToPartyId: party.Ada, rrule: "FREQ=WEEKLY;COUNT=5", recurrenceTimeZone: "America/Chicago" }))
        we.weekly = series
        const toolAvailable = ec.factory.getToolFactory("ICalendar") != null
        const twoWeeks = (params) => call(`${EV}.get#FullCalendarData`, Object.assign({ start: "2027-05-09", end: "2027-05-22", partyId: party.Ada }, params))
                .eventList.filter((item) => (item.recurringEventId || item.workEffortId) === series)
        const before = twoWeeks()
        const instances = call(`${EV}.get#EventInstances`, { workEffortList: [ec.entity.find("mantle.work.effort.WorkEffort")
                .condition("workEffortId", series).one().getMap()], rangeStart: at(0), rangeEnd: at(14 * 24) })
        // this week's instance moved to 16:00
        const moved = as("Ada", () => event("Weekly one on one (moved)", { estimatedStartDate: at(16), estimatedCompletionDate: at(16.5) }))
        call("create#mantle.work.effort.WorkEffortRecurrenceInstance", { seriesWorkEffortId: series, workEffortId: moved,
                recurrenceDate: at(15) })
        const after = twoWeeks()
        const recurrence = ec.entity.find("mantle.work.effort.WorkEffortRecurrence").condition("workEffortId", series).one()
        return { toolAvailable, before, instances, moved, after, recurrence }
    },
    then({ toolAvailable, before, instances, moved, after, recurrence }) {
        recurrence.rrule == "FREQ=WEEKLY;COUNT=5"
        recurrence.timeZone == "America/Chicago"
        // with the tool (later) two weeks have two instances; until then the first only
        before.length == (toolAvailable ? 2 : 1)
        before[0].start == "2027-05-10T15:00:00"
        before[0].recurring == true
        before[0].recurringEventId == we.weekly
        before[0].instanceStart == "2027-05-10T15:00:00"
        instances.toolMissing == !toolAvailable
        // the changed instance stands for the generated one
        after.filter((item) => item.start === "2027-05-10T15:00:00").length == 0
        after.find((item) => item.workEffortId === moved).start == "2027-05-10T16:00:00"
        after.find((item) => item.workEffortId === moved).recurringEventId == we.weekly
        after.find((item) => item.workEffortId === moved).instanceStart == "2027-05-10T15:00:00"
    },
})

// iCalendar text as a feed or a file has it, CRLF line ends
const icsOf = (lines) => lines.join("\r\n") + "\r\n"
// the feed as its URL would answer it after the restore below: the weekly series (now with a location) and its moved
// instance, by the same UIDs and RECURRENCE-ID
const feedIcs = icsOf(["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Mantle CalendarServices spec//EN", "X-WR-CALNAME:Holidays",
    "BEGIN:VEVENT", "UID:feed-1@example.com", "DTSTAMP:20270501T120000Z", "DTSTART;TZID=America/Chicago:20270511T080000",
    "DTEND;TZID=America/Chicago:20270511T090000", "RRULE:FREQ=WEEKLY", "SUMMARY:Feed weekly", "LOCATION:Feed room", "STATUS:CONFIRMED",
    "END:VEVENT",
    "BEGIN:VEVENT", "UID:feed-1@example.com", "DTSTAMP:20270501T120000Z", "RECURRENCE-ID;TZID=America/Chicago:20270511T080000",
    "DTSTART;TZID=America/Chicago:20270511T100000", "DTEND;TZID=America/Chicago:20270511T110000", "SUMMARY:Feed weekly (later)",
    "END:VEVENT",
    "END:VCALENDAR"])

feature("feeds: a subscription is recorded, parsed events are stored, the feed's text is read by the ICalendar tool, and a fetched feed is not due", {
    when() {
        setTime(14)
        const out = as("Ada", () => {
            const subscribed = call(`${CAL}.subscribe#Calendar`, { url: "webcal://calendar.example.com/holidays.ics", color: "#757575", fetchNow: false })
            cal.feed = subscribed.calendarId
            return {
                addToFeed: errorOf(`${CAL}.add#CalendarEvent`, { calendarId: cal.feed, workEffortId: we.focus }),
                list: call(`${CAL}.get#UserCalendars`, {}).calendarList,
            }
        })
        const subscription = ec.entity.find("mantle.work.calendar.CalendarSubscription").condition("calendarId", cal.feed).one()
        // what the tool's parse gives: a weekly series, an instance of it moved, and an all-day day
        const feedEvents = [
            { uid: "feed-1@example.com", summary: "Feed weekly", start: at(24 + 8).getTime(), end: at(24 + 9).getTime(), rrule: "FREQ=WEEKLY",
                timeZone: "America/Chicago", status: "CONFIRMED" },
            { uid: "feed-1@example.com", recurrenceId: at(24 + 8).getTime(), summary: "Feed weekly (later)", start: at(24 + 10).getTime(), end: at(24 + 11).getTime() },
            { uid: "feed-2@example.com", summary: "Feed holiday", allDay: true, startDate: "2027-05-13", endDate: "2027-05-14" },
            { summary: "No UID" },
        ]
        const stored = call(`${CAL}.store#CalendarFeedEvents`, { calendarId: cal.feed, eventList: feedEvents, replaceAll: true })
        const shown = as("Ada", () => week({ calendarIdList: [cal.feed], partyId: "_NA_" }))
        setTime(14.1)
        const restored = call(`${CAL}.store#CalendarFeedEvents`, { calendarId: cal.feed, eventList: feedEvents.slice(0, 2), replaceAll: true })
        const holiday = ec.entity.find("mantle.work.effort.WorkEffort").condition("universalId", "feed-2@example.com").one()
        // The source drops the override for one refresh, then sends it again.
        const dropped = call(`${CAL}.store#CalendarFeedEvents`, { calendarId: cal.feed, eventList: [feedEvents[0]], replaceAll: true })
        const returned = call(`${CAL}.store#CalendarFeedEvents`, { calendarId: cal.feed, eventList: feedEvents.slice(0, 2), replaceAll: true })
        // the fetch's read of what the URL answered, with the text given here instead of a GET: the same two events, matched
        // by UID and RECURRENCE-ID, so updated rather than made again
        setTime(14.2)
        const fromText = call(`${CAL}.store#CalendarFeedText`, { calendarId: cal.feed, feedText: feedIcs })
        const fetchedSubscription = ec.entity.find("mantle.work.calendar.CalendarSubscription").condition("calendarId", cal.feed).one()
        const feedRows = Array.from(ec.entity.find("mantle.work.calendar.CalendarWorkEffortDetail").condition("calendarId", cal.feed).list())
        const seriesRow = feedRows.find((row) => row.workEffortName === "Feed weekly")
        const laterRow = feedRows.find((row) => row.workEffortName === "Feed weekly (later)")
        const seriesRecurrence = ec.entity.find("mantle.work.effort.WorkEffortRecurrence").condition("workEffortId", seriesRow?.workEffortId).one()
        // the fetch job: a subscription read within its refreshMinutes is not due, so its URL is not fetched
        setTime(14.3)
        const notDue = call(`${CAL}.fetch#CalendarSubscriptions`, { calendarId: cal.feed })
        const afterJob = ec.entity.find("mantle.work.calendar.CalendarSubscription").condition("calendarId", cal.feed).one()
        return { out, subscription, stored, shown, restored, dropped, returned, holiday, fromText, fetchedSubscription, feedRows, seriesRow, laterRow,
            seriesRecurrence, notDue, afterJob }
    },
    then({ out, subscription, stored, shown, restored, dropped, returned, holiday, fromText, fetchedSubscription, feedRows, seriesRow, laterRow,
            seriesRecurrence, notDue, afterJob }) {
        out.addToFeed.includes("come from its feed")
        out.list.find((entry) => entry.calendarId === cal.feed).group == "subscription"
        out.list.find((entry) => entry.calendarId === cal.feed).calendarName == "calendar.example.com"
        out.list.find((entry) => entry.calendarId === cal.feed).subscription.url == "webcal://calendar.example.com/holidays.ics"
        out.list.find((entry) => entry.calendarId === cal.feed).subscription.refreshMinutes == 60
        subscription.lastFetchDate == null
        stored.createdCount == 3
        stored.failedCount == 1
        // the moved instance replaces the series' first on Tuesday; the holiday is all day on Thursday
        shown.filter((item) => item.recurringEventId != null).map((item) => [item.title.replace(/ \[.*\]$/, ""), item.start]) ==
            [["Feed weekly (later)", "2027-05-11T10:00:00"]]
        shown.find((item) => item.title.startsWith("Feed holiday")).start == "2027-05-13"
        shown.find((item) => item.title.startsWith("Feed holiday")).end == "2027-05-14"
        shown.every((item) => item.color == "#757575")
        restored.updatedCount == 2
        dropped.removedCount == 1
        returned.createdCount == 1
        returned.failedCount == 0
        restored.removedCount == 1
        holiday.statusId == "WeCancelled"
        fromText.createdCount == 0
        fromText.updatedCount == 2
        fromText.removedCount == 0
        fromText.failedCount == 0
        feedRows.length == 2
        seriesRow.location == "Feed room"
        seriesRow.statusId == "WeApproved"
        millis(seriesRow.estimatedStartDate) == at(24 + 8).getTime()
        millis(seriesRow.estimatedCompletionDate) == at(24 + 9).getTime()
        seriesRecurrence.rrule == "FREQ=WEEKLY"
        seriesRecurrence.timeZone == "America/Chicago"
        millis(laterRow.estimatedStartDate) == at(24 + 10).getTime()
        fetchedSubscription.lastFetchStatus == "ok"
        fetchedSubscription.lastFetchError == null
        millis(fetchedSubscription.lastFetchDate) == at(14.2).getTime()
        notDue.toolAvailable == true
        notDue.fetchedCount == 0
        notDue.failedCount == 0
        millis(afterJob.lastFetchDate) == at(14.2).getTime()
    },
})

// a weekly series with its third instance moved to the afternoon, and a two-day all-day event
const importIcs = icsOf(["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Mantle CalendarServices spec//EN", "CALSCALE:GREGORIAN",
    "BEGIN:VEVENT", "UID:import-weekly@example.com", "DTSTAMP:20270501T120000Z", "DTSTART;TZID=America/Chicago:20270512T090000",
    "DTEND;TZID=America/Chicago:20270512T100000", "RRULE:FREQ=WEEKLY;COUNT=4", "SUMMARY:Imported planning", "LOCATION:Room 7",
    "DESCRIPTION:Plans for the week\\, with the team", "END:VEVENT",
    "BEGIN:VEVENT", "UID:import-weekly@example.com", "DTSTAMP:20270501T120000Z", "RECURRENCE-ID;TZID=America/Chicago:20270519T090000",
    "DTSTART;TZID=America/Chicago:20270519T140000", "DTEND;TZID=America/Chicago:20270519T150000",
    "SUMMARY:Imported planning (afternoon)", "END:VEVENT",
    "BEGIN:VEVENT", "UID:import-days@example.com", "DTSTAMP:20270501T120000Z", "DTSTART;VALUE=DATE:20270513", "DTEND;VALUE=DATE:20270515",
    "SUMMARY:Imported offsite", "TRANSP:TRANSPARENT", "END:VEVENT",
    "END:VCALENDAR"])

// a feed is fetched over https only, and never from a private address: the URL is the user's, the fetch the server's
// (SEC-BAP-01); the refusal recorded is a fixed text, not what the address answered
feature("a subscription refuses an http URL, and its fetch refuses an internal address with a fixed error", {
    when() {
        setTime(14.5)
        return as("Ada", () => {
            const plain = errorOf(`${CAL}.subscribe#Calendar`, { url: "http://calendar.example.com/plain.ics", fetchNow: false })
            const local = call(`${CAL}.subscribe#Calendar`, { url: "webcal://127.0.0.1:9/local.ics", fetchNow: false }).calendarId
            const fetched = call(`${CAL}.fetch#CalendarSubscriptions`, { calendarId: local, force: true })
            const row = ec.entity.find("mantle.work.calendar.CalendarSubscription").condition("calendarId", local).one()
            call(`${CAL}.delete#Calendar`, { calendarId: local })
            return { plain, fetched, row }
        })
    },
    then({ plain, fetched, row }) {
        plain.includes("needs an https or webcal URL")
        fetched.failedCount == 1
        row.lastFetchStatus == "error"
        row.lastFetchError == "The feed address is on a private network and is not fetched"
    },
})

// a feed larger than mantle@calendar-feed-max-bytes is not parsed, and the subscription records why (SEC-FIL-82)
feature("a feed over the conf's size is refused unparsed, with a fixed error", {
    when() {
        setTime(14.5)
        const http = ec.factory.getTool("HttpFixtures")
        const url = "https://calendar.example.com/large.ics"
        http.enable()
        http.add({method: "GET", url, status: 200, contentType: "text/calendar", body: feedIcs})
        try {
            return withConf("mantle@calendar-feed-max-bytes", "64", () =>
                as("Ada", () => {
                    const large = call(`${CAL}.subscribe#Calendar`, { url, fetchNow: false }).calendarId
                    const fetched = call(`${CAL}.fetch#CalendarSubscriptions`, { calendarId: large, force: true })
                    const row = ec.entity.find("mantle.work.calendar.CalendarSubscription").condition("calendarId", large).one()
                    const events = ec.entity.find("mantle.work.calendar.CalendarWorkEffort").condition("calendarId", large).count()
                    call(`${CAL}.delete#Calendar`, { calendarId: large })
                    return { fetched, row, events, asked: http.count() }
                })
            )
        } finally {
            http.reset()
        }
    },
    then({ fetched, row, events, asked }) {
        asked == 1
        fetched.failedCount == 1
        row.lastFetchStatus == "error"
        row.lastFetchError.includes("larger than the 64 bytes")
        events == 0
    },
})

feature("export#Calendar writes an iCalendar file that reads back through the ICalendar tool; import#Calendar reads a series, its moved instance and an all-day event", {
    when() {
        setTime(14.5)
        return as("Ada", () => {
            const exported = call(`${CAL}.export#Calendar`, { calendarId: cal.projects })
            const reread = ec.factory.getTool("ICalendar").parse(exported.fileText)
            cal.imported = call(`${CAL}.create#Calendar`, { calendarName: "Ada Imported", color: "#8e24aa" }).calendarId
            const imported = call(`${CAL}.import#Calendar`, { calendarId: cal.imported, fileText: importIcs })
            const rows = Array.from(ec.entity.find("mantle.work.calendar.CalendarWorkEffortDetail").condition("calendarId", cal.imported).list())
            const series = rows.find((row) => row.universalId === "import-weekly@example.com" && row.workEffortName === "Imported planning")
            const moved = rows.find((row) => row.workEffortName === "Imported planning (afternoon)")
            const days = rows.find((row) => row.universalId === "import-days@example.com")
            const recurrence = ec.entity.find("mantle.work.effort.WorkEffortRecurrence").condition("workEffortId", series?.workEffortId).one()
            const link = ec.entity.find("mantle.work.effort.WorkEffortRecurrenceInstance").condition("seriesWorkEffortId", series?.workEffortId)
                    .condition("workEffortId", moved?.workEffortId).one()
            const shown = call(`${EV}.get#FullCalendarData`, { start: "2027-05-09", end: "2027-05-22", calendarIdList: [cal.imported], partyId: "_NA_" })
                    .eventList.map((item) => [item.title.replace(/ \[.*\]$/, ""), item.start])
            // the same file again updates the events it made
            setTime(14.6)
            const again = call(`${CAL}.import#Calendar`, { calendarId: cal.imported, fileText: importIcs })
            const rowsAgain = ec.entity.find("mantle.work.calendar.CalendarWorkEffort").condition("calendarId", cal.imported).count()
            return { exported, reread, imported, rows, series, moved, days, recurrence, link, shown, again, rowsAgain }
        })
    },
    then({ exported, reread, imported, rows, series, moved, days, recurrence, link, shown, again, rowsAgain }) {
        exported.contentType == "text/calendar"
        exported.fileName == "Ada Projects.ics"
        exported.fileText.startsWith("BEGIN:VCALENDAR\r\n")
        exported.fileText.includes("METHOD:PUBLISH")
        exported.fileText.includes("BEGIN:VTIMEZONE")
        reread.method == "PUBLISH"
        reread.calendarName == "Ada Projects"
        reread.events.map((item) => item.summary).sort() == ["Design review", "Focus time"]
        reread.events.find((item) => item.summary === "Design review").start == at(10.5).getTime()
        reread.events.find((item) => item.summary === "Design review").end == at(11.5).getTime()
        reread.events.find((item) => item.summary === "Design review").timeZone == "America/Chicago"
        reread.events.find((item) => item.summary === "Design review").uid == `mantle-${we.review}`
        reread.events.find((item) => item.summary === "Design review").organizer.email == "cs.ada@example.com"
        reread.events.find((item) => item.summary === "Design review").attendees.map((person) => `${person.email}:${person.partstat}`).sort() ==
            ["cs.ben@example.com:ACCEPTED", "cs.cy@example.com:TENTATIVE", "xena.outside@example.com:NEEDS-ACTION"]
        reread.events.find((item) => item.summary === "Focus time").start == at(13).getTime()
        imported.createdCount == 3
        imported.updatedCount == 0
        imported.failedCount == 0
        rows.length == 3
        series.location == "Room 7"
        series.description == "Plans for the week, with the team"
        millis(series.estimatedStartDate) == at(48 + 9).getTime()
        millis(series.estimatedCompletionDate) == at(48 + 10).getTime()
        recurrence.rrule == "FREQ=WEEKLY;COUNT=4"
        recurrence.timeZone == "America/Chicago"
        millis(moved.estimatedStartDate) == at(7 * 24 + 48 + 14).getTime()
        moved.universalId == "import-weekly@example.com"
        millis(link.recurrenceDate) == at(7 * 24 + 48 + 9).getTime()
        dayText(days.allDayStart) == "2027-05-13"
        dayText(days.allDayEnd) == "2027-05-14"
        days.estimatedStartDate == null
        // the series' Wednesday instances in the two weeks, the third moved to 14:00, and the two-day event
        shown.filter((entry) => entry[0].startsWith("Imported planning")).sort((a, b) => (a[1] < b[1] ? -1 : 1)) ==
            [["Imported planning", "2027-05-12T09:00:00"], ["Imported planning (afternoon)", "2027-05-19T14:00:00"]]
        shown.filter((entry) => entry[0] === "Imported offsite") == [["Imported offsite", "2027-05-13"]]
        again.createdCount == 0
        again.updatedCount == 3
        rowsAgain == 3
    },
})

// RANGE=THISANDFUTURE: a weekly series of five moved to the afternoon from its third instance on, with its fourth (as first
// given) moved again on its own, and an open weekly series renamed and an hour later from its third on
const splitIcs = icsOf(["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Mantle CalendarServices spec//EN",
    "BEGIN:VEVENT", "UID:split-count@example.com", "DTSTAMP:20270501T120000Z", "DTSTART;TZID=America/Chicago:20270512T090000",
    "DTEND;TZID=America/Chicago:20270512T100000", "RRULE:FREQ=WEEKLY;COUNT=5", "SUMMARY:Split weekly", "END:VEVENT",
    "BEGIN:VEVENT", "UID:split-count@example.com", "DTSTAMP:20270501T120000Z",
    "RECURRENCE-ID;RANGE=THISANDFUTURE;TZID=America/Chicago:20270526T090000", "DTSTART;TZID=America/Chicago:20270526T140000",
    "DTEND;TZID=America/Chicago:20270526T150000", "SUMMARY:Split weekly (afternoon)", "END:VEVENT",
    "BEGIN:VEVENT", "UID:split-count@example.com", "DTSTAMP:20270501T120000Z", "RECURRENCE-ID;TZID=America/Chicago:20270602T090000",
    "DTSTART;TZID=America/Chicago:20270603T080000", "DTEND;TZID=America/Chicago:20270603T090000", "SUMMARY:Split weekly (moved)", "END:VEVENT",
    "BEGIN:VEVENT", "UID:split-open@example.com", "DTSTAMP:20270501T120000Z", "DTSTART;TZID=America/Chicago:20270513T100000",
    "DTEND;TZID=America/Chicago:20270513T103000", "RRULE:FREQ=WEEKLY", "SUMMARY:Open weekly", "END:VEVENT",
    "BEGIN:VEVENT", "UID:split-open@example.com", "DTSTAMP:20270501T120000Z",
    "RECURRENCE-ID;RANGE=THISANDFUTURE;TZID=America/Chicago:20270527T100000", "DTSTART;TZID=America/Chicago:20270527T110000",
    "DTEND;TZID=America/Chicago:20270527T113000", "SUMMARY:Open weekly (renamed)", "END:VEVENT",
    "END:VCALENDAR"])

feature("import#Calendar splits a series at a RANGE=THISANDFUTURE override: the instances before it as they were, the later ones as changed", {
    when() {
        setTime(14.7)
        return as("Ada", () => {
            cal.split = call(`${CAL}.create#Calendar`, { calendarName: "Ada Split", color: "#00897b" }).calendarId
            const imported = call(`${CAL}.import#Calendar`, { calendarId: cal.split, fileText: splitIcs })
            const again = call(`${CAL}.import#Calendar`, { calendarId: cal.split, fileText: splitIcs })
            const ids = Array.from(ec.entity.find("mantle.work.calendar.CalendarWorkEffort").condition("calendarId", cal.split).list())
                    .map((row) => row.workEffortId)
            const workEfforts = Array.from(ec.entity.find("mantle.work.effort.WorkEffort")
                    .condition(ec.entity.conditionFactory.makeCondition("workEffortId", "in", ids)).list()).map((row) => row.getMap())
            const rules = Object.fromEntries(workEfforts.map((row) => [row.universalId + " " + row.workEffortName,
                ec.entity.find("mantle.work.effort.WorkEffortRecurrence").condition("workEffortId", row.workEffortId).one()?.rrule ?? null]))
            const instances = Array.from(call(`${EV}.get#EventInstances`, { workEffortList: workEfforts, rangeStart: at(0), rangeEnd: at(42 * 24) })
                    .instanceList).map((instance) => [instance.workEffort.workEffortName, (instance.start - dayStart) / hour])
            return { imported, again, ids, rules, instances }
        })
    },
    then({ imported, again, ids, rules, instances }) {
        imported.createdCount == 5
        imported.failedCount == 0
        again.createdCount == 0
        again.updatedCount == 5
        ids.length == 5
        rules["split-count@example.com Split weekly"] == "FREQ=WEEKLY;COUNT=2"
        rules[`split-count@example.com/${at(16 * 24 + 9).getTime()} Split weekly (afternoon)`] == "FREQ=WEEKLY;COUNT=3"
        rules["split-open@example.com Open weekly"] == "FREQ=WEEKLY;UNTIL=20270527T145959Z"
        rules[`split-open@example.com/${at(17 * 24 + 10).getTime()} Open weekly (renamed)`] == "FREQ=WEEKLY"
        instances.filter((entry) => entry[0].startsWith("Split weekly")) == [["Split weekly", 2 * 24 + 9], ["Split weekly", 9 * 24 + 9],
            ["Split weekly (afternoon)", 16 * 24 + 14], ["Split weekly (moved)", 24 * 24 + 8], ["Split weekly (afternoon)", 30 * 24 + 14]]
        instances.filter((entry) => entry[0].startsWith("Open weekly")) == [["Open weekly", 3 * 24 + 10], ["Open weekly", 10 * 24 + 10],
            ["Open weekly (renamed)", 17 * 24 + 11], ["Open weekly (renamed)", 24 * 24 + 11], ["Open weekly (renamed)", 31 * 24 + 11],
            ["Open weekly (renamed)", 38 * 24 + 11]]
    },
})

// SEC-BOS-102: the password is checked once, for a grant the events take; only a wrong try counts, ten a link in ten minutes, past
// which even the right one is refused; right ones never lock the link
feature("a publish link reads the calendar with the grant its right password gives, and stops taking wrong tries after ten", {
    when() {
        setTime(15)
        logout()
        const range = { start: "2027-05-09", end: "2027-05-15" }
        const open = (password) => call(`${CAL}.open#PublishedCalendar`, { publishToken, password }).grant
        const wrong = errorOf(`${CAL}.open#PublishedCalendar`, { publishToken, password: "wrong" })
        const noGrant = errorOf(`${CAL}.get#PublishedCalendarEvents`, Object.assign({ publishToken }, range))
        const badGrant = errorOf(`${CAL}.get#PublishedCalendarEvents`, Object.assign({ publishToken, grant: "1.forged" }, range))
        let grant = null
        for (let i = 0; i < 12; i++) grant = open("open sesame")
        const right = call(`${CAL}.get#PublishedCalendarEvents`, Object.assign({ publishToken, grant }, range))
        const guesses = []
        for (let i = 0; i < 9; i++) guesses.push(errorOf(`${CAL}.open#PublishedCalendar`, { publishToken, password: "guess " + i }))
        const limited = errorOf(`${CAL}.open#PublishedCalendar`, { publishToken, password: "open sesame" })
        const stillOpen = call(`${CAL}.get#PublishedCalendarEvents`, Object.assign({ publishToken, grant }, range)).eventList.length
        login("john.doe")
        setTime(15.1)
        const ended = as("Ada", () => call(`${CAL}.unshare#Calendar`, { calendarId: cal.projects, publish: true }).unsharedCount)
        logout()
        const after = errorOf(`${CAL}.get#PublishedCalendarEvents`, Object.assign({ publishToken, grant }, range))
        login("john.doe")
        return { wrong, noGrant, badGrant, right, guesses, limited, stillOpen, ended, after }
    },
    then({ wrong, noGrant, badGrant, right, guesses, limited, stillOpen, ended, after }) {
        wrong.includes("The password is not right")
        noGrant.includes("needs its password")
        badGrant.includes("needs its password")
        right.calendarName == "Ada Projects"
        right.eventList.map((item) => item.title).sort() == ["Design review", "Focus time"]
        guesses.every((error) => error.includes("The password is not right"))
        limited.includes("Too many tries")
        stillOpen == 2
        ended == 1
        after.includes("not valid")
    },
})

feature("the WorkEffortPartyAsset view has the asset assignment's status and dates, not the party's", {
    expect() {
        const rows = Array.from(ec.entity.find("mantle.work.effort.WorkEffortPartyAsset").condition("workEffortId", we.review)
                .condition("partyId", party.Ben).condition("assetId", "CS_PROJECTOR").list())
        const assign = ec.entity.find("mantle.work.effort.WorkEffortAssetAssign").condition("workEffortId", we.review).condition("assetId", "CS_PROJECTOR").one()
        rows.length == 1
        rows[0].assetStatusId == "WeaaAssigned"
        rows[0].partyStatusId == "WeptAssigned"
        millis(rows[0].assetFromDate) == millis(assign.fromDate)
        millis(rows[0].partyFromDate) == millis(rowOf(we.review, party.Ben).fromDate)
    },
})

feature("deleting a calendar keeps its events; deleting a subscription cancels the events of its feed", {
    when() {
        setTime(16)
        return as("Ada", () => {
            const projects = call(`${CAL}.delete#Calendar`, { calendarId: cal.projects })
            const feed = call(`${CAL}.delete#Calendar`, { calendarId: cal.feed })
            return { projects, feed }
        })
    },
    then({ projects, feed }) {
        projects.removedEventCount == 2
        projects.cancelledEventCount == 0
        ec.entity.find("mantle.work.effort.WorkEffort").condition("workEffortId", we.focus).one().statusId == "WeInPlanning"
        ec.entity.find("mantle.work.calendar.Calendar").condition("calendarId", cal.projects).one() == null
        ec.entity.find("mantle.work.calendar.CalendarShare").condition("calendarId", cal.projects).count() == 0
        feed.removedEventCount == 2
        feed.cancelledEventCount == 2
        ec.entity.find("mantle.work.calendar.CalendarSubscription").condition("calendarId", cal.feed).one() == null
    },
})

feature("an organizer outside gets an iMIP REPLY by email that carries the replying attendee only, with the answer", {
    when() {
        setTime(17)
        // Xena (an outside contact, no user) organizes; Ben and Cy are invited
        const visit = event("Supplier visit", { ownerPartyId: party.Xena, estimatedStartDate: at(30 * 24 + 10), estimatedCompletionDate: at(30 * 24 + 11) })
        invite(visit, party.Ben)
        invite(visit, party.Cy)
        const maps = call(`${EV}.get#EventIcsMaps`, { workEffortIdList: [visit] }).eventMapList
        const ben = as("Ben", () => call(`${EV}.respond#EventInvitation`, { workEffortId: visit, response: "accept" }))
        setTime(17.01)
        const cy = as("Cy", () => call(`${EV}.respond#EventInvitation`, { workEffortId: visit, response: "decline", message: "Away that week" }))
        const tool = ec.factory.getTool("ICalendar")
        // the ATTENDEE lines of the text, its folded lines joined
        const attendeeLines = (text) => String(text).replace(/\r\n[ \t]/g, "").split("\r\n").filter((line) => /^ATTENDEE[;:]/.test(line))
        const emails = Array.from(ec.entity.find("moqui.basic.email.EmailMessage").condition("toAddresses", "xena.outside@example.com")
                .condition("emailTemplateId", "MANTLE_CALENDAR_EMAIL").list()).map((row) => row.subject)
        return { maps, ben, cy, benReply: tool.parse(ben.replyIcsText), cyReply: tool.parse(cy.replyIcsText),
            benLines: attendeeLines(ben.replyIcsText), cyLines: attendeeLines(cy.replyIcsText), emails }
    },
    then({ maps, ben, cy, benReply, cyReply, benLines, cyLines, emails }) {
        // the event has both attendees; each REPLY names its replier only
        maps[0].attendees.length == 2
        ben.notifiedUserIds.length == 0
        benReply.method == "REPLY"
        benReply.events.length == 1
        benReply.events[0].summary == "Supplier visit"
        benReply.events[0].organizer.email == "xena.outside@example.com"
        benReply.events[0].attendees.map((person) => `${person.email}:${person.partstat}`) == ["cs.ben@example.com:ACCEPTED"]
        benLines.length == 1
        benLines[0].includes("PARTSTAT=ACCEPTED")
        benLines[0].endsWith(":mailto:cs.ben@example.com")
        cyReply.events[0].attendees.map((person) => `${person.email}:${person.partstat}`) == ["cs.cy@example.com:DECLINED"]
        cyLines.length == 1
        cyLines[0].includes("PARTSTAT=DECLINED")
        emails.includes("Ben Calendarspec accepted: Supplier visit")
        emails.includes("Cy Calendarspec declined: Supplier visit")
    },
})

feature("a REPLY to an organizer the replier may not reach keeps the organizer's address, while their own calendar file leaves it out (SEC-BOS-88)", {
    when() {
        setTime(17.5)
        // Yuri, Ada's personal contact with no user, organizes: Ben may not reach Yuri's address
        const yuri = call("create#mantle.party.Party", { partyTypeEnumId: "PtyPerson", privateOwnerUserId: user.Ada }).partyId
        call("create#mantle.party.Person", { partyId: yuri, firstName: "Yuri", lastName: "Private" })
        call("mantle.party.ContactServices.create#EmailAddress", { partyId: yuri, emailAddress: "yuri.private@example.com", contactMechPurposeId: "EmailPrimary" })
        const visit = event("Private visit", { ownerPartyId: yuri, estimatedStartDate: at(31 * 24 + 10), estimatedCompletionDate: at(31 * 24 + 11) })
        invite(visit, party.Ben)
        // the event services as an app's screen grants them, to a group of Ben's, so they run for him with authorization on
        call("create#moqui.security.UserGroup", { userGroupId: "CS_EVENT_CALLER", description: "Spec event callers" })
        call("create#moqui.security.UserGroupMember", { userGroupId: "CS_EVENT_CALLER", userId: user.Ben, fromDate: 0 })
        call("create#moqui.security.ArtifactGroup", { artifactGroupId: "CS_EVENT_SERVICES", description: "Spec event services" })
        call("create#moqui.security.ArtifactGroupMember", { artifactGroupId: "CS_EVENT_SERVICES", artifactName: "mantle\\.work\\.EventServices\\..*",
            artifactTypeEnumId: "AT_SERVICE", nameIsPattern: "Y", inheritAuthz: "Y" })
        call("create#moqui.security.ArtifactAuthz", { artifactAuthzId: "CS_EVENT_AUTHZ", userGroupId: "CS_EVENT_CALLER", artifactGroupId: "CS_EVENT_SERVICES",
            authzTypeEnumId: "AUTHZT_ALWAYS", authzActionEnumId: "AUTHZA_ALL" })
        const asBen = (run) => as("Ben", () => {
            const wasDisabled = ec.artifactExecution.authzDisabled()
            ec.artifactExecution.enableAuthz()
            try { return run() } finally { if (wasDisabled) ec.artifactExecution.disableAuthz() }
        })
        const own = asBen(() => call(`${EV}.get#EventIcsMaps`, { workEffortIdList: [visit] }).eventMapList[0])
        const reply = asBen(() => call(`${EV}.respond#EventInvitation`, { workEffortId: visit, response: "accept" }))
        ec.entity.find("moqui.security.ArtifactAuthz").condition("artifactAuthzId", "CS_EVENT_AUTHZ").deleteAll()
        ec.entity.find("moqui.security.ArtifactGroupMember").condition("artifactGroupId", "CS_EVENT_SERVICES").deleteAll()
        ec.entity.find("moqui.security.ArtifactGroup").condition("artifactGroupId", "CS_EVENT_SERVICES").deleteAll()
        ec.entity.find("moqui.security.UserGroupMember").condition("userGroupId", "CS_EVENT_CALLER").deleteAll()
        ec.entity.find("moqui.security.UserGroup").condition("userGroupId", "CS_EVENT_CALLER").deleteAll()
        return { own, parsed: ec.factory.getTool("ICalendar").parse(reply.replyIcsText) }
    },
    then({ own, parsed }) {
        own.organizer.email == null
        parsed.events[0].organizer.email == "yuri.private@example.com"
    },
})

// SEC-BOS-107: an event set to "Only the people on it" (WevRestricted) is Busy to a viewer of its calendar who is not on it: no
// title, place or organizer in the grid or its calendar file, and check#EventAccess gives no view; its organizer sees it whole
feature("an event only the people on it see is Busy to a viewer of its calendar who is not on it (SEC-BOS-107)", {
    when() {
        setTime(18)
        const appraisal = as("Ada", () => {
            cal.reviews = call(`${CAL}.create#Calendar`, { calendarName: "Ada Reviews" }).calendarId
            call(`${CAL}.share#Calendar`, { calendarId: cal.reviews, userId: user.Ben, permissionEnumId: "CalpView" })
            return event("Private appraisal", { estimatedStartDate: at(2 * 24 + 16), estimatedCompletionDate: at(2 * 24 + 17),
                assignToPartyId: party.Ada, calendarId: cal.reviews, visibilityEnumId: "WevRestricted", location: "Room 9" })
        })
        we.appraisal = appraisal
        const ben = as("Ben", () => ({
            access: call(`${EV}.check#EventAccess`, { workEffortId: appraisal, permission: "none" }),
            shown: week({ calendarIdList: [cal.reviews] }).find((item) => item.workEffortId === appraisal),
            ics: call(`${EV}.get#EventIcsMaps`, { workEffortIdList: [appraisal] }).eventMapList[0],
        }))
        const ada = as("Ada", () => week({ calendarIdList: [cal.reviews] }).find((item) => item.workEffortId === appraisal))
        return { ben, ada }
    },
    then({ ben, ada }) {
        ben.access.canView == false
        ben.shown.title == "Busy"
        ben.shown.freeBusyOnly == true
        ben.shown.location == null
        ben.ics.summary == "Busy"
        ben.ics.location == null
        ben.ics.organizer == null
        ada.title.includes("Private appraisal")
        ada.freeBusyOnly == false
    },
})

// SEC-BOS-108: Find a time answers the busy times of a party the caller may reach and no other: Ben, with the event services
// granted and authorization on, gets Ada's but not those of Ada's personal contact, who has an appointment that day
feature("get#FreeBusy answers only a party the caller may reach: not another user's personal contact (SEC-BOS-108)", {
    when() {
        setTime(18.5)
        const zed = call("create#mantle.party.Party", { partyTypeEnumId: "PtyPerson", privateOwnerUserId: user.Ada }).partyId
        call("create#mantle.party.Person", { partyId: zed, firstName: "Zed", lastName: "Private" })
        event("Zed's appointment", { ownerPartyId: zed, estimatedStartDate: at(32 * 24 + 10), estimatedCompletionDate: at(32 * 24 + 11) })
        call("create#moqui.security.UserGroup", { userGroupId: "CS_FREEBUSY_CALLER", description: "Spec free/busy callers" })
        call("create#moqui.security.UserGroupMember", { userGroupId: "CS_FREEBUSY_CALLER", userId: user.Ben, fromDate: 0 })
        call("create#moqui.security.ArtifactGroup", { artifactGroupId: "CS_FREEBUSY_SERVICES", description: "Spec free/busy services" })
        call("create#moqui.security.ArtifactGroupMember", { artifactGroupId: "CS_FREEBUSY_SERVICES", artifactName: "mantle\\.work\\.EventServices\\..*",
            artifactTypeEnumId: "AT_SERVICE", nameIsPattern: "Y", inheritAuthz: "Y" })
        call("create#moqui.security.ArtifactAuthz", { artifactAuthzId: "CS_FREEBUSY_AUTHZ", userGroupId: "CS_FREEBUSY_CALLER", artifactGroupId: "CS_FREEBUSY_SERVICES",
            authzTypeEnumId: "AUTHZT_ALWAYS", authzActionEnumId: "AUTHZA_ALL" })
        try {
            return as("Ben", () => {
                const wasDisabled = ec.artifactExecution.authzDisabled()
                ec.artifactExecution.enableAuthz()
                try {
                    const out = call(`${EV}.get#FreeBusy`, { partyIdList: [zed, party.Ada], fromDate: at(32 * 24), thruDate: at(33 * 24) })
                    return { zed, parties: out.freeBusyList.map((entry) => entry.partyId) }
                } finally { if (wasDisabled) ec.artifactExecution.disableAuthz() }
            })
        } finally {
            ec.entity.find("moqui.security.ArtifactAuthz").condition("artifactAuthzId", "CS_FREEBUSY_AUTHZ").deleteAll()
            ec.entity.find("moqui.security.ArtifactGroupMember").condition("artifactGroupId", "CS_FREEBUSY_SERVICES").deleteAll()
            ec.entity.find("moqui.security.ArtifactGroup").condition("artifactGroupId", "CS_FREEBUSY_SERVICES").deleteAll()
            ec.entity.find("moqui.security.UserGroupMember").condition("userGroupId", "CS_FREEBUSY_CALLER").deleteAll()
            ec.entity.find("moqui.security.UserGroup").condition("userGroupId", "CS_FREEBUSY_CALLER").deleteAll()
        }
    },
    then({ zed, parties }) {
        parties.includes(party.Ada)
        !parties.includes(zed)
    },
})

// SEC-BOS-108/112 (review): naming another party (a contact's calendar tab, a REST caller's partyId) shows its events the user
// may not open as Busy: Ben asks for Ada's week and sees her dentist visit's time only, Ada sees it whole
feature("an event in only because another asked party is on it is Busy unless the user may open it", {
    when() {
        setTime(19)
        const dentist = as("Ada", () => event("Dentist visit", { estimatedStartDate: at(3 * 24 + 8), estimatedCompletionDate: at(3 * 24 + 9),
                assignToPartyId: party.Ada, location: "Main Street clinic" }))
        const ben = as("Ben", () => week({ partyId: party.Ada, includeAllUsers: false }).find((item) => item.workEffortId === dentist))
        const ada = as("Ada", () => week({ partyId: party.Ada, includeAllUsers: false }).find((item) => item.workEffortId === dentist))
        return { ben, ada }
    },
    then({ ben, ada }) {
        ben.title == "Busy"
        ben.freeBusyOnly == true
        ben.location == null
        ben.ownerName == null
        ada.title.includes("Dentist visit")
    },
})

// SEC-BOS-107 (review): a changed occurrence is Busy in a calendar file when it or its series is restricted, and the record rule
// (get#RecordLinkInfo, which EventDetail and the popover fall back on) gives a viewer of the calendar no view of a restricted event
feature("a restricted changed occurrence of an open series is Busy in Ben's calendar file, and the record rule hides a restricted event from a calendar viewer", {
    when() {
        setTime(19.5)
        const ids = as("Ada", () => {
            const series = event("Weekly one-to-one", { estimatedStartDate: at(4 * 24 + 9), estimatedCompletionDate: at(4 * 24 + 9.5),
                    assignToPartyId: party.Ada, calendarId: cal.reviews })
            const moved = event("One-to-one about pay", { estimatedStartDate: at(4 * 24 + 15), estimatedCompletionDate: at(4 * 24 + 15.5),
                    assignToPartyId: party.Ada, visibilityEnumId: "WevRestricted", location: "Room 9" })
            return { series, moved }
        })
        call("create#mantle.work.effort.WorkEffortRecurrenceInstance", { seriesWorkEffortId: ids.series, workEffortId: ids.moved,
                recurrenceDate: at(4 * 24 + 9) })
        call("create#moqui.security.UserGroup", { userGroupId: "CS_RECORD_CALLER", description: "Spec record callers" })
        call("create#moqui.security.UserGroupMember", { userGroupId: "CS_RECORD_CALLER", userId: user.Ben, fromDate: 0 })
        call("create#moqui.security.ArtifactGroup", { artifactGroupId: "CS_RECORD_SERVICES", description: "Spec record services" })
        call("create#moqui.security.ArtifactGroupMember", { artifactGroupId: "CS_RECORD_SERVICES",
            artifactName: "mantle\\.(work\\.EventServices|party\\.CommunicationServices)\\..*", artifactTypeEnumId: "AT_SERVICE", nameIsPattern: "Y", inheritAuthz: "Y" })
        call("create#moqui.security.ArtifactAuthz", { artifactAuthzId: "CS_RECORD_AUTHZ", userGroupId: "CS_RECORD_CALLER", artifactGroupId: "CS_RECORD_SERVICES",
            authzTypeEnumId: "AUTHZT_ALWAYS", authzActionEnumId: "AUTHZA_ALL" })
        call("create#moqui.security.ArtifactAuthzFilter", { artifactAuthzId: "CS_RECORD_AUTHZ", entityFilterSetId: "MANTLE_USER_ORG" })
        try {
            return as("Ben", () => {
                const maps = call(`${EV}.get#EventIcsMaps`, { workEffortIdList: [ids.series] }).eventMapList
                const wasDisabled = ec.artifactExecution.authzDisabled()
                ec.artifactExecution.enableAuthz()
                try {
                    const record = (recordId) => call("mantle.party.CommunicationServices.get#RecordLinkInfo", { recordEntityName: "mantle.work.effort.WorkEffort",
                            recordId, checkOnly: true }).recordVisible
                    return { maps, ids, appraisal: record(we.appraisal), series: record(ids.series) }
                } finally { if (wasDisabled) ec.artifactExecution.disableAuthz() }
            })
        } finally {
            ec.entity.find("moqui.security.ArtifactAuthzFilter").condition("artifactAuthzId", "CS_RECORD_AUTHZ").deleteAll()
            ec.entity.find("moqui.security.ArtifactAuthz").condition("artifactAuthzId", "CS_RECORD_AUTHZ").deleteAll()
            ec.entity.find("moqui.security.ArtifactGroupMember").condition("artifactGroupId", "CS_RECORD_SERVICES").deleteAll()
            ec.entity.find("moqui.security.ArtifactGroup").condition("artifactGroupId", "CS_RECORD_SERVICES").deleteAll()
            ec.entity.find("moqui.security.UserGroupMember").condition("userGroupId", "CS_RECORD_CALLER").deleteAll()
            ec.entity.find("moqui.security.UserGroup").condition("userGroupId", "CS_RECORD_CALLER").deleteAll()
        }
    },
    then({ maps, ids, appraisal, series }) {
        maps.length == 2
        maps.find((map) => map.recurrenceId != null).summary == "Busy"
        maps.find((map) => map.recurrenceId != null).location == null
        maps.find((map) => map.recurrenceId == null).summary == "Weekly one-to-one"
        appraisal != true
        series == true
    },
})

// SEC-BAP-104: with authorization on, book#Resource and create#Event's equipment hold an asset to the user's organizations
// (its owner's, or its facility's) and equipment to the bookable; Ben's organization's bookable projector is booked
feature("book#Resource and create#Event book only bookable equipment of the user's organizations", {
    when() {
        call("create#mantle.product.asset.Asset", { assetId: "CS_REACH_ACME", assetTypeEnumId: "AstTpEquipment", assetName: "Acme projector",
            ownerPartyId: "ORG_ACME", bookable: "Y" })
        call("create#mantle.product.asset.Asset", { assetId: "CS_REACH_OWN", assetTypeEnumId: "AstTpEquipment", assetName: "Own projector",
            ownerPartyId: "ORG_ZIZI_RETAIL", bookable: "Y" })
        call("create#moqui.security.UserGroup", { userGroupId: "CS_REACH_CALLER", description: "Spec reach callers" })
        call("create#moqui.security.UserGroupMember", { userGroupId: "CS_REACH_CALLER", userId: user.Ben, fromDate: 0 })
        call("create#moqui.security.ArtifactGroup", { artifactGroupId: "CS_REACH_SERVICES", description: "Spec reach services" })
        call("create#moqui.security.ArtifactGroupMember", { artifactGroupId: "CS_REACH_SERVICES", artifactName: "mantle\\.work\\.EventServices\\..*",
            artifactTypeEnumId: "AT_SERVICE", nameIsPattern: "Y", inheritAuthz: "Y" })
        call("create#moqui.security.ArtifactAuthz", { artifactAuthzId: "CS_REACH_AUTHZ", userGroupId: "CS_REACH_CALLER", artifactGroupId: "CS_REACH_SERVICES",
            authzTypeEnumId: "AUTHZT_ALWAYS", authzActionEnumId: "AUTHZA_ALL" })
        const asBen = (run) => as("Ben", () => {
            const wasDisabled = ec.artifactExecution.authzDisabled()
            ec.artifactExecution.enableAuthz()
            try { return run() } finally { if (wasDisabled) ec.artifactExecution.disableAuthz() }
        })
        try {
            const created = asBen(() => errorOf(`${EV}.create#Event`, { workEffortName: "Reach with Acme's", estimatedStartDate: at(40 * 24 + 10),
                estimatedCompletionDate: at(40 * 24 + 11), assignToPartyId: party.Ben, assetId: "CS_REACH_ACME" }))
            const own = asBen(() => event("Reach with own", { estimatedStartDate: at(40 * 24 + 12), estimatedCompletionDate: at(40 * 24 + 13),
                assignToPartyId: party.Ben }))
            const acme = asBen(() => errorOf(`${EV}.book#Resource`, { workEffortId: own, assetId: "CS_REACH_ACME" }))
            const notBookable = asBen(() => errorOf(`${EV}.book#Resource`, { workEffortId: own, assetId: "CS_PROJECTOR" }))
            const booked = asBen(() => call(`${EV}.book#Resource`, { workEffortId: own, assetId: "CS_REACH_OWN" }))
            return { created, acme, notBookable, booked }
        } finally {
            ec.entity.find("moqui.security.ArtifactAuthz").condition("artifactAuthzId", "CS_REACH_AUTHZ").deleteAll()
        }
    },
    then({ created, acme, notBookable, booked }) {
        created != null && created.includes("is not available to book")
        acme != null && acme.includes("is not available to book")
        notBookable != null && notBookable.includes("is not available to book")
        booked.statusId == "WeaaAssigned"
    },
})

feature("with authorization on, a colleague's calendar shows the events the user may open, and Busy for the others", {
    when() {
        const day42 = 42 * 24
        const times = (hours) => ({ estimatedStartDate: at(day42 + hours), estimatedCompletionDate: at(day42 + hours + 1) })
        const both = event("Ada and Ben", { ...times(10), assignToPartyId: party.Ben, ownerPartyId: party.Ada })
        event("Ada alone", { ...times(12), ownerPartyId: party.Ada })
        call("create#moqui.security.ArtifactAuthz", { artifactAuthzId: "CS_REACH_AUTHZ", userGroupId: "CS_REACH_CALLER", artifactGroupId: "CS_REACH_SERVICES",
            authzTypeEnumId: "AUTHZT_ALWAYS", authzActionEnumId: "AUTHZA_ALL" })
        try {
            return { both, events: as("Ben", () => {
                const wasDisabled = ec.artifactExecution.authzDisabled()
                ec.artifactExecution.enableAuthz()
                try { return call(`${EV}.get#FullCalendarData`, { start: "2027-06-21", end: "2027-06-21", partyId: party.Ada, includeAllUsers: false,
                    titleGString: "${workEffort.workEffortName}" }).eventList } finally { if (wasDisabled) ec.artifactExecution.disableAuthz() }
            }) }
        } finally {
            ec.entity.find("moqui.security.ArtifactAuthz").condition("artifactAuthzId", "CS_REACH_AUTHZ").deleteAll()
        }
    },
    then({ both, events }) {
        namesOf(events) == ["Ada and Ben", "Busy"]
        events[0].workEffortId == both
        events[0].statusId != null
        events[1].freeBusyOnly == true
        events[1].start == "2027-06-21T12:00:00"
        events[1].statusId == null
    },
})

feature("an event for all users is on the calendar of its organization's people, and one of no organization on everyone's", {
    when() {
        const day41 = 41 * 24
        const times = (hours) => ({ estimatedStartDate: at(day41 + hours), estimatedCompletionDate: at(day41 + hours + 1), visibilityEnumId: "WevAllUsers" })
        const ofOrganization = event("Retail all hands", { ...times(10), ownerPartyId: "ORG_ZIZI_RETAIL" })
        const ofNone = event("Open house", { ...times(12), ownerPartyId: party.Ada })
        const seen = (first) => as(first, () => {
            const titles = namesOf(call(`${EV}.get#FullCalendarData`, { start: "2027-06-19", end: "2027-06-22", partyId: party[first],
                    titleGString: "${workEffort.workEffortName}" }).eventList)
            const views = (workEffortId) => call(`${EV}.check#EventAccess`, { workEffortId, permission: "none" }).canView
            return { titles: titles.filter((title) => ["Retail all hands", "Open house"].includes(title)).sort(),
                organization: views(ofOrganization), none: views(ofNone) }
        })
        return { organizationPartyId: ec.entity.find("mantle.work.effort.WorkEffort").condition("workEffortId", ofOrganization).one().organizationPartyId,
            ben: seen("Ben") }
    },
    then({ organizationPartyId, ben }) {
        organizationPartyId == "ORG_ZIZI_RETAIL"
        ben.titles == ["Open house", "Retail all hands"]
        ben.organization == true
        ben.none == true
    },
})
