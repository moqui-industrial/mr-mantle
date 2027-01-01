// What each guest of a household reaches there, for who may know it, the end of one thing, and a guest's last day (mr-home plan/design-core-apps.md §4.2,
// §4.7, §13.3; HouseholdOutsideServices.xml). It is told by the rows that open the things to the guest, and not by their invitation: chat rooms, drives,
// folders and files, calendars, contact books, libraries, albums and items of Media, events, tasks and chores. Who organizes the household is
// told of what is the household's own; anybody there of what they gave themself, or what is theirs. Of what another person gave of their own nobody is told, nor that there is anything.
//
// Where a row does not say who made it, the invitation (HouseholdInvited.js) or the audit log does. Each thing is ended by the service that owns it, as the
// user. A thing's key is room:<id>:<userId>, drive:<id>, file:<shareId>, calendar:<id>:<shareId>, book:<id>:<shareId>, media:<shareId>, event:<id>,
// task:<id> or chore:<id>. CC0 plus patent grant.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const access = ec.resource.script("component://mr-mantle/service/mantle/Access.js")
const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const household = ec.resource.script("component://mr-mantle/service/mantle/party/Household.js")
const zones = ec.resource.script("component://mr-mantle/service/mantle/party/TimeZones.js")
const {asking, isOfWork} = ec.resource.script("component://mr-mantle/service/mantle/party/HouseholdOutside.js")
const {text, unique, rowsIn} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {one, rows, call, probe, denied, ms, active, partyName} = lib

const FILES = "org.moqui.resource.FileServices."
const CHAT = "org.moqui.chat.ChatServices."
const CALENDARS = "mantle.work.CalendarServices."
const WORK = "mantle.work.effort.WorkEffort"
const [DRIVE, CALENDAR, ROOM] = ["moqui.resource.ResourceDrive", "mantle.work.calendar.Calendar", "moqui.chat.ChatRoom"]
const [BOOK, BOOKS] = ["mantle.party.contact.ContactBook", "mantle.party.ContactBookServices."]
const GUEST = "HmkGuest"
const LEFT = ["WeptDeclined", "WeptUnassigned"]
const L = words => ec.l10n.localize(words)
const says = (words, values) => ec.resource.expand(words, "", values)
const me = () => ec.user.userAccount?.partyId || null
const script = name => ec.resource.script("component://mr-mantle/service/mantle/" + name)
const routes = () => script("record/RecordRoutes.js")

// The rows that name a guest, by their person or an account of theirs
const namedIn = (entity, {partyId, userIds}) =>
    rows(entity, {partyId})
        .concat(userIds.length ? rowsIn(entity, "userId", userIds) : [])
        .filter(row => active(row))
// Whether the user gave the guest a thing by an invitation of theirs, for a row that names nobody who made it
function invitedTo(entity, {id, partyId}) {
    const own = rows("mantle.party.HouseholdInvitation", {
        organizationPartyId: id,
        partyId,
        inviterUserId: ec.user.userId,
        statusId: "HinvAccepted"
    }).map(row => row.householdInvitationId)
    const given = own.length
        ? rowsIn("mantle.party.HouseholdInvitationShare", "householdInvitationId", own, {recordEntityName: entity})
        : []
    const ids = new Set(given.filter(row => row.givenDate && !row.path).map(row => row.recordId))
    return recordId => ids.has(recordId)
}

// ===== the kinds =====
// read(asked) answers the things of the guest that the user may know, each {thingKey, typeText, name, whereText, mayEdit, url, canEnd, endText}; end(ids, asked)
// ends one
const rooms = {
    title: "Chat rooms",
    read({id, userIds, organizes, profile}) {
        const {roomLink} = ec.resource.script("component://framework/service/org/moqui/ui/CommsLinks.js")
        const {householdOf} = routes()
        const held = userIds.length ? rowsIn(ROOM + "Member", "userId", userIds, {leftDate: null}) : []
        return held.flatMap(({chatRoomId, userId, addedByUserId, roleEnumId}) => {
            const room = one(ROOM, {chatRoomId})
            if (!room || room.roomTypeEnumId === "CrtDirect") return []
            const home =
                chatRoomId === profile.chatRoomId
                    ? id
                    : room.recordEntityName && householdOf(room.recordEntityName, room.recordId)
            const isOurs = organizes && home === id
            if (!isOurs && (addedByUserId !== ec.user.userId || isOfWork(chatRoomId))) return []
            const found = probe(CHAT + "get#RoomAccess", {chatRoomId})
            const canEnd = !!found.canModerate && (roleEnumId !== "CmrOwner" || !!found.isOwner)
            return [
                {
                    thingKey: "room:" + chatRoomId + ":" + userId,
                    typeText: L("Chat room"),
                    // one that the user left has the name that is theirs to know no more
                    name: found.canRead || isOurs ? room.roomName || L("(no title)") : L("One that you are not in"),
                    url: found.canRead ? roomLink(chatRoomId) : null,
                    canEnd,
                    endText: canEnd ? null : L("Somebody who looks after the chat room ends it")
                }
            ]
        })
    },
    end: ([chatRoomId, userId]) => call(CHAT + "remove#Member", {chatRoomId, userId})
}
const drives = {
    title: "Drives",
    read(asked) {
        if (!asked.userIds.length) return []
        const gave = invitedTo(DRIVE, asked)
        const {page} = routes()
        const held = rowsIn(DRIVE + "Member", "userId", asked.userIds).filter(row => active(row))
        return unique(held.map(row => row.driveId)).flatMap(driveId => {
            const {ownerUserId} = one(DRIVE, {driveId}) || {}
            if (ownerUserId !== ec.user.userId && !gave(driveId)) return []
            // one of somebody's work is not there at home
            const {drive, level} = probe(FILES + "get#DriveAccess", {driveId})
            if (!drive) return []
            const canEnd = Number(level) >= 3
            return [
                {
                    thingKey: "drive:" + driveId,
                    typeText: L("Drive"),
                    name: drive.driveName,
                    mayEdit: held.some(row => row.driveId === driveId && row.permissionEnumId !== "RdpView"),
                    url: page("page.files", {drive: driveId})?.url || null,
                    canEnd,
                    endText: canEnd ? null : L("Whose drive it is ends it")
                }
            ]
        })
    },
    end([driveId], {userIds}) {
        for (const userId of userIds) call(FILES + "remove#DriveMember", {driveId, userId})
    }
}
const files = {
    title: "Files",
    read(asked) {
        const {organizes, profile} = asked
        const {sharesOf} = ec.resource.script("component://framework/service/org/moqui/resource/Shares.js")
        const {page} = routes()
        const byDrive = new Map()
        const driveOf = driveId => {
            if (!byDrive.has(driveId)) {
                const row = one(DRIVE, {driveId})
                const {drive, level} = row ? probe(FILES + "get#DriveAccess", {driveId}) : {}
                byDrive.set(driveId, {row, drive, level: Number(level || 0), state: row && sharesOf(row).state})
            }
            return byDrive.get(driveId)
        }
        return namedIn("moqui.resource.ResourceShare", asked)
            .filter(share => !share.revokedDate && share.isLink !== "Y")
            .flatMap(share => {
                const {driveId, createdByUserId} = share
                const mine = createdByUserId === ec.user.userId
                if (!mine && !(organizes && driveId === profile.driveId) && one(DRIVE, {driveId})?.ownerUserId !== ec.user.userId)
                    return []
                const {drive, level, state} = driveOf(driveId)
                if (!drive || state(share) !== "works") return []
                const path = text(share.path)
                const isDirectory = share.isDirectory === "Y"
                const [folder, name] = [path.split("/").slice(0, -1).join("/"), path.split("/").pop()]
                const place = isDirectory ? {path} : {path: folder, file: path}
                return [
                    {
                        thingKey: "file:" + share.resourceShareId,
                        typeText: L(isDirectory ? "Folder" : "File"),
                        name: name || drive.driveName,
                        whereText: name ? drive.driveName : null,
                        mayEdit: share.permissionEnumId !== "RspView",
                        url: page("page.files", {drive: driveId, ...place})?.url || null,
                        canEnd: mine || level >= 3
                    }
                ]
            })
    },
    end: ([shareId]) => call(FILES + "revoke#Share", {shareId})
}
const calendars = {
    title: "Calendars",
    read(asked) {
        const {id, organizes} = asked
        const held = namedIn(CALENDAR + "Share", asked)
        if (!held.length) return []
        const gave = invitedTo(CALENDAR, asked)
        const calendarIds = unique(held.map(row => row.calendarId))
        const byId = new Map(rowsIn(CALENDAR, "calendarId", calendarIds).map(row => [row.calendarId, row]))
        const {permissionMap} = probe(CALENDARS + "check#CalendarAccess", {calendarIdList: calendarIds})
        const url = routes().page("page.calendars")?.url || null
        return held.flatMap(({calendarId, calendarShareId, permissionEnumId}) => {
            const {ownerPartyId, calendarName} = byId.get(calendarId) || {}
            const isKnown = (organizes && ownerPartyId === id) || ownerPartyId === me() || gave(calendarId)
            if (!isKnown || households.elsewhere(ownerPartyId)) return []
            const canEnd = permissionMap[calendarId] === "CalpManage"
            return [
                {
                    thingKey: "calendar:" + calendarId + ":" + calendarShareId,
                    typeText: L("Calendar"),
                    name: calendarName,
                    mayEdit: ["CalpEdit", "CalpManage"].includes(permissionEnumId),
                    url,
                    canEnd,
                    endText: canEnd ? null : L("Whose calendar it is ends it")
                }
            ]
        })
    },
    end: ([calendarId, calendarShareId]) => call(CALENDARS + "unshare#Calendar", {calendarId, calendarShareId})
}

const books = {
    title: "Contact books",
    read(asked) {
        if (!asked.userIds.length) return []
        const held = rowsIn(BOOK + "Share", "userId", asked.userIds).filter(row => active(row))
        const url = held.length ? routes().page("page.contacts")?.url || null : null
        return held.flatMap(({contactBookId, contactBookShareId, permissionEnumId}) => {
            const {organizationPartyId, contactBookName} = one(BOOK, {contactBookId}) || {}
            const isOurs = asked.organizes && organizationPartyId === asked.id
            if (households.elsewhere(organizationPartyId)) return []
            // who shares a book are those who manage it
            const {userPermissionEnumId} = probe(BOOKS + "check#ContactBookAccess", {contactBookId})
            const canEnd = userPermissionEnumId === "CbpManage"
            if (!isOurs && !canEnd) return []
            return [
                {
                    thingKey: "book:" + contactBookId + ":" + contactBookShareId,
                    typeText: L("Contact book"),
                    name: contactBookName,
                    mayEdit: permissionEnumId !== "CbpView",
                    url,
                    canEnd,
                    endText: canEnd ? null : L("Whose contact book it is ends it")
                }
            ]
        })
    },
    end: ([contactBookId, contactBookShareId]) => call(BOOKS + "unshare#ContactBook", {contactBookId, contactBookShareId})
}
// Who organizes the household knows of its libraries, and of an album only who made it or shared it: that is a person's own
const media = {
    title: "Media",
    read: ({id, userIds, organizes}) =>
        script("media/MediaPeople.js")
            .given(id, userIds, organizes)
            .map(({share, typeText, name, whereText, canEnd}) => ({
                thingKey: "media:" + share.mediaShareId,
                typeText,
                name,
                whereText,
                canEnd,
                endText: canEnd ? null : L("Somebody who manages the library ends it")
            })),
    end: ([mediaShareId]) => call("mantle.media.MediaAccessServices.end#MediaShare", {mediaShareId})
}

// ----- events and tasks -----
// The work the guest is on, [{work, partyRows}], of the kinds that isKind takes
function workOf(asked, isKind) {
    const held = rows(WORK + "Party", {partyId: asked.partyId}).filter(row => active(row) && !LEFT.includes(row.statusId))
    if (!held.length) return []
    return rowsIn(WORK, "workEffortId", unique(held.map(row => row.workEffortId)))
        .filter(work => isKind(work) && work.statusId !== "WeCancelled" && work.ownerPartyId !== asked.partyId)
        .map(work => ({work, partyRows: held.filter(row => row.workEffortId === work.workEffortId)}))
}
// Which of these rows the user made, by the audit log: a row of somebody on an event or a task names nobody
function madeByUser(partyRows) {
    if (!partyRows.length) return () => false
    const made = rowsIn(
        "moqui.entity.EntityAuditLog",
        "pkPrimaryValue",
        partyRows.map(row => row.workEffortPartyId),
        {
            changedEntityName: WORK + "Party",
            changedFieldName: "partyId",
            changeOperation: "create",
            changedByUserId: ec.user.userId
        }
    )
    const ids = new Set(made.map(row => row.pkPrimaryValue))
    return list => list.some(row => ids.has(row.workEffortPartyId))
}
const onWork = (kind, {work, partyRows}, more) => ({
    thingKey: kind + ":" + work.workEffortId,
    typeText: L(kind === "event" ? "Event" : "Task"),
    name: work.workEffortName || L("(no title)"),
    url: routes().page("page." + kind, {workEffortId: work.workEffortId})?.url || null,
    ...more
})
const events = {
    title: "Events",
    read(asked) {
        const {isEventType} = script("work/WorkRows.js")
        const {calendarsOf} = script("work/WorkScope.js")
        const found = workOf(asked, work => isEventType(work.workEffortTypeEnumId))
        if (!found.length) return []
        const gave = madeByUser(found.flatMap(each => each.partyRows))
        const places = calendarsOf(found.map(({work}) => work.workEffortId))
        const zone = zones.organizationZone(asked.id)
        const known = found.flatMap(each => {
            const {workEffortId, organizationPartyId, ownerPartyId} = each.work
            const owners = [
                organizationPartyId,
                ...(places.get(workEffortId) || []).filter(row => !row.onlySeen).map(row => row.ownerPartyId)
            ]
            const isOurs = owners.includes(asked.id)
            // one of somebody's work, or of another household
            if (!isOurs && owners.some(households.elsewhere)) return []
            const mine = ownerPartyId === me() || gave(each.partyRows)
            return mine || (isOurs && asked.organizes) ? [{...each, isOurs}] : []
        })
        // the times of one repeating event are one thing
        const instances = known.length
            ? rowsIn(
                  WORK + "RecurrenceInstance",
                  "workEffortId",
                  known.map(({work}) => work.workEffortId)
              )
            : []
        const seriesOf = new Map(instances.map(row => [row.workEffortId, row.seriesWorkEffortId]))
        const ids = new Set(known.map(({work}) => work.workEffortId))
        const isPart = ({work}) =>
            ids.has(seriesOf.get(work.workEffortId)) && seriesOf.get(work.workEffortId) !== work.workEffortId
        const now = Number(ec.user.nowTimestamp)
        const startOf = ({work}) => ms(work.estimatedStartDate) ?? 0
        const isOver = each => (ms(each.work.estimatedCompletionDate) ?? startOf(each)) < now
        return known
            .filter(each => !isPart(each))
            .sort(
                (a, b) => Number(isOver(a)) - Number(isOver(b)) || (isOver(a) ? startOf(b) - startOf(a) : startOf(a) - startOf(b))
            )
            .map(each => {
                const {workEffortId, estimatedStartDate} = each.work
                const canEnd = each.isOurs || each.work.ownerPartyId === me() || mayEditEvent(workEffortId)
                return onWork("event", each, {
                    whereText: estimatedStartDate ? ec.l10n.format(estimatedStartDate, "MMM d, yyyy", null, zone) : null,
                    canEnd,
                    endText: canEnd ? null : L("Whose event it is ends it")
                })
            })
    },
    end([workEffortId], {partyId}) {
        const times = rows(WORK + "RecurrenceInstance", {seriesWorkEffortId: workEffortId}).map(row => row.workEffortId)
        const others = times.filter(
            id => id !== workEffortId && rows(WORK + "Party", {workEffortId: id, partyId}).some(row => active(row))
        )
        for (const id of [workEffortId, ...others])
            call("mantle.work.EventServices.remove#EventAttendee", {workEffortId: id, partyId, notify: id === workEffortId})
    }
}
const mayEditEvent = workEffortId =>
    probe("mantle.work.EventServices.check#EventAccess", {workEffortId, permission: "none"}).canEdit === true
const tasks = {
    title: "Tasks",
    read(asked) {
        const {householdOf} = script("work/HouseholdTasks.js")
        // a chore is no task here: who is on it is said in Chores. Nor is a repair, which no guest is given
        const hasOwnService = script("work/WorkScope.js").isOwnService()
        const found = workOf(asked, work => householdOf(work) === asked.id && !hasOwnService(work))
        const gave = asked.organizes ? () => true : madeByUser(found.flatMap(each => each.partyRows))
        // whoever lives in the household changes its tasks
        return found.filter(each => gave(each.partyRows)).map(each => onWork("task", each, {canEnd: true}))
    },
    end: ([workEffortId], {partyId}) => call("mantle.work.WorkEffortServices.remove#WorkEffortParty", {workEffortId, partyId})
}
// One of their chores each, and never one of its times. Who ends it may put a guest on it
const chores = {
    title: "Chores",
    read: asked =>
        script("work/ChorePlaces.js")
            .ofGuest(asked.id, asked.partyId, {isAll: asked.organizes, isGiven: invitedTo("mantle.work.chore.Chore", asked)})
            .map(({choreId, choreName, canEnd}) => ({
                thingKey: "chore:" + choreId,
                typeText: L("Chore"),
                name: choreName,
                url: routes().page("page.chore", {choreId})?.url || null,
                canEnd,
                endText: canEnd ? null : L("Somebody who arranges the chores ends it")
            })),
    end: ([choreId], {id, partyId}) =>
        call("mantle.work.ChoreServices.remove#ChoreGuest", {choreId, partyId, organizationPartyId: id})
}
const KINDS = {
    room: rooms,
    drive: drives,
    file: files,
    calendar: calendars,
    book: books,
    media,
    event: events,
    task: tasks,
    chore: chores
}

// ===== the services =====
const ofGuest = (asked, {partyId}) => ({...asked, partyId, userIds: household.accountsOf(partyId).map(row => row.userId)})
// Those of a kind, and what is said in their place where they cannot be read: the others are there
function read(kind, asked) {
    try {
        return {list: kind.read(asked).map(row => ({whereText: null, mayEdit: false, endText: null, ...row})), notes: []}
    } catch (error) {
        ec.logger.error(kind.title + " of guest " + asked.partyId + " were not read: " + (error?.message || error))
        return {list: [], notes: [says("${what} could not be read. Others may be missing here.", {what: L(kind.title)})]}
    }
}
// find#GuestThings: of one guest, or of each who is there
function guestThings({organizationPartyId, householdMemberId}) {
    const asked = asking(organizationPartyId)
    household.requireIn("HOUSEHOLD_VIEW", asked.id)
    const all = text(householdMemberId)
        ? [household.memberRow(asked.id, householdMemberId)]
        : household.current("mantle.party.HouseholdMember", {organizationPartyId: asked.id})
    const guestList = all
        .filter(row => row.memberKindEnumId === GUEST)
        .map(row => {
            const found = Object.values(KINDS).map(kind => read(kind, ofGuest(asked, row)))
            return {
                householdMemberId: row.householdMemberId,
                name: partyName(row.partyId, {stored: true}),
                untilDay: household.lastDayOf(row),
                thingList: found.flatMap(each => each.list),
                noteList: found.flatMap(each => each.notes)
            }
        })
        .sort((a, b) => a.name.localeCompare(b.name))
    return {guestList, organizes: asked.organizes}
}
// end#GuestThing: one that the user may know, by the service that owns it
function endThing({organizationPartyId, householdMemberId, thingKey}) {
    const asked = asking(organizationPartyId)
    household.requireIn("HOUSEHOLD_VIEW", asked.id)
    const member = household.memberRow(asked.id, householdMemberId)
    const key = text(thingKey)
    const [name, ...ids] = key.split(":")
    const kind = member.memberKindEnumId === GUEST && Object.hasOwn(KINDS, name) ? KINDS[name] : null
    const guest = ofGuest(asked, member)
    const thing = kind?.read(guest).find(each => each.thingKey === key)
    if (!thing) denied("RECORD_UNAVAILABLE", "That is not available")
    if (!thing.canEnd) denied("PERMISSION_DENIED", "Whose it is ends it")
    kind.end(ids, guest)
}
// store#GuestLastDay, by who may invite a guest. More time than the guest has asks who the user is, as an invitation does
function storeLastDay({organizationPartyId, householdMemberId, untilDay}) {
    const {organizationPartyId: id} = household.open(organizationPartyId)
    household.requireAdds(id, GUEST)
    const member = household.memberRow(id, householdMemberId)
    const {untilOf} = script("party/HouseholdInvitations.js")
    // which refuses it to who is no guest
    const untilDate = untilOf(id, member.memberKindEnumId, untilDay)
    const [before, after] = [ms(member.untilDate), ms(untilDate)]
    if (before === after) return
    if (before !== null && (after === null || after > before)) household.confirmUser()
    household.change("mantle.party.HouseholdMember", {householdMemberId: member.householdMemberId, untilDate})
    household.tell(
        member,
        null,
        after === null
            ? "${changedByName} took away the last day of your time as a guest of ${householdName}"
            : "Your last day as a guest of ${householdName} is ${untilDay} now, says ${changedByName}",
        {untilDay: household.lastDayOf({untilDate, organizationPartyId: id})}
    )
}

;({guestThings, endThing, storeLastDay})
