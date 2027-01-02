// The meeting room of an event People keeps (a training session, Training.js; an interview, Recruiting.js): IronStone People
// follow-up 3 (impl-people, the user's call of Nov 12, 2026; impl-maintenance F356). The room is a booking of Maintenance's
// resource booking (mantle.work.EventServices book#Resource and cancel#ResourceBooking: a WorkEffortFacility row), so the room's
// policy, its other bookings and its blackouts and outages apply, its approvers decide a booking that waits, and the room's
// calendar shows it. A free-text place stays for a place that is no bookable room (off site).
//
// The event is an application's (the EventManager rows PeopleTrainingSession and PeopleInterview): the owning module checks its
// caller first (a development editor or recruiter of the employer, who need not be the event's organizer) and then books the room
// chosen and lets go of one no longer chosen here, as the system (runAsSystem: no user, authorization off), which the booking
// services admit for any event. A move and a cancel are Maintenance's (ResourceBookingDecisions.js keptEventMoved, called by place
// when the event moved, and keptEventCancelled, called by the module's cancel), which recheck or withdraw every booking of the
// event, rooms and equipment, the same way. As the system no event is visible (ResourcePolicy.js eventVisibility, F358), so a clash
// is named Busy: it says when, not whose. A refusal (a clash, a blackout or outage, the policy's maximum or horizon, a room no
// longer bookable) is ROOM_UNAVAILABLE with the booking service's words, and the caller's change is rolled back with it. The
// organizer may also book the event's rooms and equipment on Commons (check#EventAccess canBook, impl-maintenance F356).
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {find, one, rows, denied, ms} = lib

const ROOM = "mantle.facility.Facility"
const BOOKING = "mantle.work.effort.WorkEffortFacility"
const EVENTS = "mantle.work.EventServices."
// Maintenance's recheck of a kept event's bookings after a move (keptEventMoved), as the system
const decisions = () => ec.resource.script("component://mr-mantle/service/mantle/work/ResourceBookingDecisions.js")
const DENIED = "WefRequestDenied"
const statuses = {
    WefAssigned: {roomStatus: "booked", roomStatusText: "Room booked"},
    WefRequested: {roomStatus: "requested", roomStatusText: "Room waiting for its approver"},
    [DENIED]: {roomStatus: "refused", roomStatusText: "Room refused: choose another"}
}
const {text} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")

// Whether an event of these employers may take a room (the facility row), as an asset is held (ResourcePolicy.js
// assetReachRefusal): a room of one of them or of an organization the user works for (FacilityScope.js facilityOrganization), a
// shared one, and one of no organization.
function servesEmployers(room, employerIds) {
    const owner = ec.resource.script("component://mr-mantle/service/mantle/facility/FacilityScope.js").facilityOrganization(room)
    if (!owner || owner === "_NA_" || employerIds.includes(owner)) return true
    const access = ec.resource.script("component://mr-mantle/service/mantle/Access.js")
    return Array.from(access.organizations().userOrgIds || []).includes(owner)
}
// A bookable meeting room (a Facility of type FcTpRoom, bookable, not closed), {facilityId, roomName}; ROOM_UNAVAILABLE otherwise.
// A module that books one for an event names the event's employer: a room of another organization is ROOM_UNAVAILABLE.
function roomOf(facilityId, employerId) {
    const id = text(facilityId)
    const room = id ? one(ROOM, {facilityId: id}) : null
    const closed = room?.closedDate != null && (ms(room.closedDate) ?? Infinity) <= ms(ec.user.nowTimestamp)
    const usable = room && room.facilityTypeEnumId === "FcTpRoom" && room.bookable === "Y" && !closed
    if (!usable || (employerId && !servesEmployers(room, [employerId])))
        denied("ROOM_UNAVAILABLE", "Room " + id + " is not a bookable meeting room")
    return {facilityId: id, roomName: room.facilityName || id}
}

// A booking step run for the event its caller checked; a refusal is ROOM_UNAVAILABLE with its words.
function refusedAsRoom(step) {
    let problem = null
    let out = {}
    ec.message.pushErrors()
    try {
        out = step() || {}
        if (ec.message.hasError()) problem = ec.message.getErrorsString()
    } catch (error) {
        problem = String(error.message || error)
    } finally {
        ec.message.clearErrors()
        ec.message.popErrors()
    }
    if (problem) denied("ROOM_UNAVAILABLE", problem)
    return out
}
// A booking service called as the system.
const asSystem = (name, parameters) =>
    refusedAsRoom(() =>
        ec.artifactExecution.runAsSystem(() =>
            ec.service
                .sync()
                .name(EVENTS + name)
                .parameters(parameters)
                .call()
        )
    )

// The room of the event from now on: facilityId (null for none) at the event's stored time. A room no longer chosen is let go
// first; when the event moved, its other bookings (the room kept, any equipment) are checked again at the new time by Maintenance's
// keptEventMoved (a clash or block refuses the move, an approval is asked again where its policy says); then a new room, or one
// refused before that is kept for a new time, is booked (at once, or waiting for its approvers).
function place(workEffortId, facilityId, moved) {
    const current = rows(BOOKING, {workEffortId})
    const wanted = text(facilityId) || null
    for (const row of current)
        if (row.facilityId !== wanted) asSystem("cancel#ResourceBooking", {workEffortId, facilityId: row.facilityId})
    if (moved) refusedAsRoom(() => decisions().keptEventMoved(workEffortId))
    const kept = wanted ? current.find(row => row.facilityId === wanted) || null : null
    if (wanted && (!kept || (kept.statusId === DENIED && moved)))
        asSystem("book#Resource", {workEffortId, facilityId: roomOf(wanted).facilityId})
}

// The room of each event: {workEffortId: {facilityId, roomName, roomStatus (booked, requested, refused), roomStatusText}}.
function roomsOf(workEffortIds) {
    const found = {}
    const ids = Array.from(new Set(workEffortIds.filter(Boolean)))
    if (!ids.length) return found
    const bookings = Array.from(find(BOOKING).condition("workEffortId", "in", ids).list())
    if (!bookings.length) return found
    const names = new Map(
        Array.from(
            find(ROOM)
                .condition("facilityId", "in", Array.from(new Set(bookings.map(row => row.facilityId))))
                .selectField("facilityId,facilityName")
                .list()
        ).map(row => [row.facilityId, row.facilityName || row.facilityId])
    )
    // a refused room is shown only while no other room is booked
    for (const row of bookings.sort((a, b) => (a.statusId === DENIED ? 1 : 0) - (b.statusId === DENIED ? 1 : 0)))
        if (!found[row.workEffortId])
            found[row.workEffortId] = Object.assign(
                {facilityId: row.facilityId, roomName: names.get(row.facilityId) || row.facilityId},
                statuses[row.statusId] || {roomStatus: "booked", roomStatusText: "Room booked"}
            )
    return found
}

;({roomOf, servesEmployers, place, roomsOf})
