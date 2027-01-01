// What a guest of a household is invited to (mantle.party.HouseholdInvitationShare; mr-home plan/design-core-apps.md §4.3, §13.3;
// HouseholdInvitationServices.xml): chat rooms, drives with their folders and files, calendars, events, tasks, chores, and libraries and albums of
// Media. Who invites names only what is their own or theirs to manage in the household, by the answer of the service that owns the thing: a
// room they moderate that only people of the household are in, something in a drive they manage, a calendar they manage, an event they may
// change, a task of the household, a chore that they may put a guest on, and with MEDIA_SHARE_OUTSIDE a library or an album they manage. To be a guest gives none of the
// household's things by itself.
//
// Once the guest is in, and that is committed, each thing is given by the service that owns it, in a login of who invited, whose right
// to it is asked again then. Each has a transaction of its own: one that fails is logged, stays without a givenDate, and undoes neither
// the others nor the join. What a child asks somebody in for by trust alone (TrustedGuests.js) is of the child's own: a file or a folder of their drive, a calendar, an
// event, or a library or an album of Media, for which that right is not asked. What ends with the guest's place is HouseholdThings.js's.
//
// A thing is known to a form by its key: room:<id>, drive:<id>, calendar:<id>, event:<id>, task:<id>, chore:<id>, library:<id>, collection:<id>, or
// drive:<id>:<path> for a folder or a file, with the path URI-encoded, so that no key has a comma. CC0 plus patent grant.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const access = ec.resource.script("component://mr-mantle/service/mantle/Access.js")
const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const zones = ec.resource.script("component://mr-mantle/service/mantle/party/TimeZones.js")
const {text} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {find, one, rows, call, probe, denied} = lib

const INVITATION = "mantle.party.HouseholdInvitation"
const SHARE = "mantle.party.HouseholdInvitationShare"
const WORK = "mantle.work.effort.WorkEffort"
const GUEST = "HmkGuest"
const FILES = "org.moqui.resource.FileServices."
const CHAT = "org.moqui.chat.ChatServices."
const CALENDARS = "mantle.work.CalendarServices."
const DONE = ["WeComplete", "WeClosed", "WeCancelled"]
const [VIEW, EDIT] = ["AupView", "AupEdit"]
// how many things one invitation names, how many of a kind a list offers, and how far ahead it looks for events
const [MOST, LISTED, DAYS_AHEAD] = [30, 12, 120]
const L = words => ec.l10n.localize(words)
const now = () => ec.user.nowTimestamp
const me = () => ec.user.userAccount?.partyId || null
const home = () => households.mode()?.householdPartyId || null
const script = name => ec.resource.script("component://mr-mantle/service/mantle/" + name)
// What a service answers, or null where it refuses
function asked(service, parameters) {
    try {
        return probe(service, parameters)
    } catch (error) {
        return null
    }
}
const current = (entity, conditions) => Array.from(find(entity, conditions).conditionDate("fromDate", "thruDate", now()).list())

const named = (field, term) => row =>
    String(row[field] || "")
        .toLowerCase()
        .includes(term.toLowerCase())

// ===== the kinds =====
// read(row) is the thing, {name, type, canEdit: whether it may be given to change; whereText: a file's drive; startDate: an event's}, where the
// user may invite somebody to it now, else null, with no word of the reader's language (said has them); give(row, guest) gives it; list(term)
// finds things that read may answer for
const isOfHome = partyId => !!partyId && !!households.membershipOf(home(), partyId)
const peopleAlone = members =>
    members.every(({userId, roleEnumId}) => {
        if (roleEnumId === "CmrAgent") return true
        return !!userId && isOfHome(one("moqui.security.UserAccount", {userId})?.partyId)
    })
const room = {
    entity: "moqui.chat.ChatRoom",
    read({recordId}) {
        const found = asked(CHAT + "get#RoomAccess", {chatRoomId: recordId})
        if (!found?.canModerate || found.isArchived || found.room.roomTypeEnumId !== "CrtPrivate") return null
        if (!peopleAlone(rows("moqui.chat.ChatRoomMember", {chatRoomId: recordId, leftDate: null}))) return null
        return {name: found.room.roomName, type: "Chat room", canEdit: false}
    },
    give: ({recordId}, {userId}) => call(CHAT + "add#Member", {chatRoomId: recordId, userId}),
    list: term =>
        Array.from(asked(CHAT + "find#Rooms", {filter: "rooms", searchText: term || null})?.roomList || [])
            .filter(({roleEnumId}) => ["CmrOwner", "CmrModerator"].includes(roleEnumId))
            .map(({chatRoomId}) => ({recordId: chatRoomId}))
}
const CALENDAR_LEVELS = ["CalpFreeBusy", "CalpView", "CalpEdit", "CalpManage"]
// A permission as the service that owns the thing has it, or null for one of an organizer's two
const exact = permissionEnumId => ([VIEW, EDIT].includes(permissionEnumId) ? null : permissionEnumId)
const CHANGES = [EDIT, "RspEdit", "CalpEdit", "CalpManage"]
// What is given that is less than to look at a thing, in the words of a list of things
const lessOf = ({permissionEnumId}) =>
    ({RspUpload: "only to add files to it", CalpFreeBusy: "only when they are busy"})[permissionEnumId] || null
// What somebody has already is not made less by an invitation
const hasMore = (held, manage, edit, permissionEnumId) =>
    held.some(row => [manage, edit, permissionEnumId].includes(row.permissionEnumId))
const isShared = drive => drive.driveKindEnumId === "RdkShared" && !script("party/HouseholdFiles.js").householdOf(drive.driveId)
const drive = {
    entity: "moqui.resource.ResourceDrive",
    read({recordId, path}) {
        const {inTrash} = ec.resource.script("component://framework/service/org/moqui/resource/DrivePaths.js")
        const found = asked(FILES + "get#DriveAccess", {driveId: recordId, path: path || null})
        if (!found?.drive || Number(found.level) < 3 || found.drive.archivedDate || (path && inTrash(path))) return null
        const canEdit = !found.drive.readOnly
        // the household's drive as a whole is its people's alone
        if (!path) return isShared(found.drive) ? {name: found.drive.driveName, type: "Drive", canEdit} : null
        const file = asked(FILES + "get#ResourceInfo", {driveId: recordId, path})?.resource
        return file
            ? {name: file.name, type: file.isDirectory ? "Folder" : "File", whereText: found.drive.driveName, canEdit}
            : null
    },
    // what a child chooses of them is kept as it was chosen (TrustedGuests.js)
    permissionsOf: ({type}) => ["RspView", "RspEdit", ...(type === "Folder" ? ["RspUpload"] : [])],
    isOwn: ({recordId, path}) =>
        !!path && one("moqui.resource.ResourceDrive", {driveId: recordId})?.ownerUserId === ec.user.userId,
    give({recordId, path, permissionEnumId, thruDate}, {userId}) {
        const mayEdit = permissionEnumId === EDIT
        if (path) {
            const permission = exact(permissionEnumId) || (mayEdit ? "RspEdit" : "RspView")
            return call(FILES + "share#Resource", {
                driveId: recordId,
                path,
                sharedWithUserId: userId,
                permissionEnumId: permission,
                expireDate: thruDate || null
            })
        }
        const permission = mayEdit ? "RdpEdit" : "RdpView"
        if (
            hasMore(
                current("moqui.resource.ResourceDriveMember", {driveId: recordId, userId}),
                "RdpManage",
                "RdpEdit",
                permission
            )
        )
            return
        call(FILES + "add#DriveMember", {driveId: recordId, userId, permissionEnumId: permission})
    },
    list(term) {
        const drives = Array.from(asked(FILES + "get#UserDrives", {skipPersonalCreation: true})?.driveList || []).filter(
            ({level}) => Number(level) >= 3
        )
        const whole = drives.filter(each => isShared(each) && named("driveName", term)(each))
        // the folders at the top of each, and by a name whatever is in them
        const inside = drives.flatMap(({driveId}) =>
            Array.from(asked(FILES + "list#Folder", {driveId})?.fileList || [])
                .filter(row => row.isDirectory && named("name", term)(row))
                .map(({path}) => ({driveId, path}))
        )
        const isListed = row => inside.some(({driveId, path}) => driveId === row.driveId && path === row.path)
        const found = term ? Array.from(asked(FILES + "find#Resources", {text: term, limit: 4 * LISTED})?.resultList || []) : []
        inside.push(...found.filter(row => drives.some(({driveId}) => driveId === row.driveId) && !isListed(row)))
        return whole.concat(inside).map(({driveId, path}) => ({recordId: driveId, path: path || null}))
    }
}
const calendar = {
    entity: "mantle.work.calendar.Calendar",
    read({recordId}) {
        const found = asked(CALENDARS + "check#CalendarAccess", {calendarId: recordId})
        if (found?.userPermissionEnumId !== "CalpManage" || households.elsewhere(found.calendar.ownerPartyId)) return null
        const canEdit = found.calendar.calendarKindEnumId !== "CalkSubscription"
        return {name: found.calendar.calendarName, type: "Calendar", canEdit}
    },
    permissionsOf: () => CALENDAR_LEVELS,
    isOwn: ({recordId}) => one("mantle.work.calendar.Calendar", {calendarId: recordId})?.ownerPartyId === me(),
    give({recordId, permissionEnumId}, {userId}) {
        const permission = exact(permissionEnumId) || (permissionEnumId === EDIT ? "CalpEdit" : "CalpView")
        const levelOf = id => CALENDAR_LEVELS.indexOf(id)
        const held = current("mantle.work.calendar.CalendarShare", {calendarId: recordId, userId})
        if (held.some(row => levelOf(row.permissionEnumId) >= levelOf(permission))) return
        call(CALENDARS + "share#Calendar", {calendarId: recordId, userId, permissionEnumId: permission})
    },
    list: term =>
        ownCalendars()
            .filter(named("calendarName", term))
            .map(({calendarId}) => ({recordId: calendarId}))
}
const ownCalendars = () =>
    Array.from(asked(CALENDARS + "get#UserCalendars", {ensureDefault: false})?.calendarList || []).filter(row => !row.isElsewhere)
// Puts the guest on an event or a task, once: whether they were not on it before
function joinWork(workEffortId, partyId, values) {
    if (current(WORK + "Party", {workEffortId, partyId}).length) return false
    call("mantle.work.WorkEffortServices.add#WorkEffortParty", {workEffortId, partyId, roleTypeId: "Assignee", ...values})
    return true
}
const event = {
    entity: WORK,
    type: "WetEvent",
    read({recordId}) {
        const found = asked("mantle.work.EventServices.check#EventAccess", {workEffortId: recordId, permission: "none"})
        const row = found?.workEffort
        if (!found?.canEdit || row.statusId === "WeCancelled" || households.elsewhere(row.organizationPartyId)) return null
        if (script("work/WorkScope.js").eventsElsewhere([row], me()).length) return null
        return {name: row.workEffortName, type: "Event", startDate: lib.ms(row.estimatedStartDate), canEdit: false}
    },
    isOwn: ({recordId}) => one(WORK, {workEffortId: recordId})?.ownerPartyId === me(),
    // as an attendee whom the organizer invited, who is asked to answer
    give({recordId: workEffortId}, {partyId}) {
        const answer = {statusId: "WeptOffered", expectationEnumId: "WepeInvRequired", mustRsvp: "Y"}
        if (joinWork(workEffortId, partyId, answer))
            call("mantle.work.EventServices.send#EventInvitations", {workEffortId, partyIdList: [partyId]})
    },
    list(term) {
        const calendarIdList = ownCalendars().map(({calendarId}) => calendarId)
        const zone = zones.organizationZone(home())
        const today = zones.dayIn(Number(now()), zone)
        const {eventList} =
            asked("mantle.work.EventServices.get#FullCalendarData", {
                start: today,
                end: lib.addDays(today, DAYS_AHEAD),
                partyId: me(),
                calendarIdList,
                includeAllUsers: false,
                excludeCancelled: true,
                titleGString: "${workEffort.workEffortName}"
            }) || {}
        const found = Array.from(eventList || [])
            .filter(row => !row.freeBusyOnly && named("title", term)(row))
            .sort((a, b) => String(a.start).localeCompare(String(b.start)))
            .map(row => row.recurringEventId || row.workEffortId)
        return Array.from(new Set(found), recordId => ({recordId}))
    }
}
const task = {
    entity: WORK,
    type: "WetTask",
    // a private task is its owner's alone, an item of a project comes with the project, one time of a chore is given to nobody by itself, and a
    // repair to no guest
    read({recordId}) {
        const row = one(WORK, {workEffortId: recordId})
        if (!row || script("work/HouseholdTasks.js").householdOf(row) !== home() || DONE.includes(row.statusId)) return null
        if (script("work/WorkScope.js").isOwnService()(row)) return null
        const found = asked("mantle.work.TaskServices.get#TaskAccess", {workEffortId: recordId, need: "check"})
        return found?.canUpdate ? {name: row.workEffortName, type: "Task", canEdit: false} : null
    },
    give: ({recordId}, {partyId}) => joinWork(recordId, partyId, {statusId: "WeptAssigned"}),
    list(term) {
        if (!households.inside(households.mode())) return []
        const query = find(WORK, {organizationPartyId: home(), workEffortTypeEnumId: "WetTask"})
            .condition(households.conditionOf(script("work/WorkScope.js").withoutOwnService()))
            .condition("statusId", "not-in", DONE)
            .selectField("workEffortId,workEffortName")
            .orderBy("estimatedCompletionDate,workEffortName")
            .limit(500)
        return Array.from(query.list())
            .filter(named("workEffortName", term))
            .map(({workEffortId}) => ({recordId: workEffortId}))
    }
}
// A chore as a whole, whichever of its times is open: the guest does it in turn with who is on it, and has Chores by it (work/ChorePlaces.js)
const chore = {
    entity: "mantle.work.chore.Chore",
    appKey: "Chores",
    read({recordId}) {
        const found = script("work/ChorePlaces.js").forGuest(recordId)
        return found && {name: found.choreName, type: "Chore", takesTurns: found.takesTurns, canEdit: false}
    },
    give: ({recordId}, {partyId}) => call("mantle.work.ChoreServices.add#ChoreGuest", {choreId: recordId, partyId}),
    list: term =>
        script("work/ChoreFinds.js")
            .going(term)
            .map(({choreId}) => ({recordId: choreId}))
}
// Of Media, for who may share with somebody from outside: a library of the household's or of one's own that one manages, or an album. The guest sees it, and has
// neither the originals nor where a photo was taken: a share made in Media gives more
const mediaKind = ({kind, all, type}) => {
    const reader = () => script("media/MediaAccess.js").reader()
    const {entity, field, name} = script("media/MediaShares.js").KINDS[kind]
    const isOwn = ({recordId}) => script("media/MediaShares.js").isTheirOwn(kind, one(entity, {[field]: recordId}) || {})
    // that of somebody else, who may not share outside where they live, no guest would have (MediaAccess.js keptBy)
    const isKept = (row, ask) =>
        kind === "library" &&
        !row.organizationPartyId &&
        row.ownerUserId !== ec.user.userId &&
        !(ask.homesOf(row).length && ask.homesOf(row).every(place => ask.mayShareOutside(place, row.ownerUserId)))
    const isOpen = ({row, grant}, ask) =>
        grant.level >= 3 && !row.closedDate && [null, home()].includes(row.organizationPartyId || null) && !isKept(row, ask)
    const mayShare = () => access.hasIn("MEDIA_SHARE_OUTSIDE", home())
    const shareService = "mantle.media.MediaAccessServices.share#Media"
    return {
        entity,
        isOwn,
        read({recordId}, byTrust = false) {
            const row = byTrust || mayShare() ? one(entity, {[field]: recordId}) : null
            const ask = row && reader()
            return ask && isOpen({row, grant: ask[kind](row)}, ask) ? {name: name(row), type: type(row), canEdit: false} : null
        },
        permissionsOf: () => ["MshView"],
        give({recordId, thruDate, mayDownload, showLocation}, {userId}) {
            if (!script("media/MediaShares.js").currentShares({[field]: recordId, userId}).length)
                call(shareService, {
                    [field]: recordId,
                    userId,
                    permissionEnumId: "MshView",
                    mayDownload: mayDownload === "Y",
                    showLocation: showLocation === "Y",
                    thruDate: thruDate || null
                })
        },
        list(term) {
            const ask = mayShare() ? reader() : null
            return Array.from(ask?.[all]().values() || [])
                .filter(found => isOpen(found, ask) && named("title", term)({title: name(found.row)}))
                .map(({row}) => ({recordId: row[field]}))
        }
    }
}
const COLLECTIONS = {MctAlbum: "Album", MctPlaylist: "Playlist", MctBookshelf: "Bookshelf"}
const library = mediaKind({kind: "library", all: "libraries", type: () => "Media library"})
const collection = mediaKind({
    kind: "collection",
    all: "collections",
    type: row => COLLECTIONS[row.collectionTypeEnumId] || "Album"
})
const KINDS = {room, drive, calendar, event, task, chore, library, collection}
const kindOf = ({recordEntityName, recordId}) => {
    const type = recordEntityName === WORK ? one(WORK, {workEffortId: recordId})?.workEffortTypeEnumId : undefined
    return Object.values(KINDS).find(kind => kind.entity === recordEntityName && kind.type === type) || null
}
const keyOf = (name, {recordId, path}) => [name, recordId, path && encodeURIComponent(path)].filter(Boolean).join(":")
// The kind and the row that a key names, or null
function parsed(thingKey) {
    const [, name, recordId, encoded] = /^(\w+):([^:]+)(?::(.+))?$/.exec(text(thingKey)) || []
    let path = null
    try {
        if (encoded) path = decodeURIComponent(encoded)
    } catch (error) {
        return null
    }
    const kind = Object.hasOwn(KINDS, name || "") ? KINDS[name] : null
    if (!kind || (path && kind !== drive)) return null
    const row = {recordEntityName: kind.entity, recordId, path}
    return kindOf(row) === kind ? row : null
}
// byTrust: for a child who asks somebody in (TrustedGuests.js), only what is their own
function readRow(row, byTrust = false) {
    const kind = kindOf(row)
    if (!kind || (byTrust && !kind.isOwn?.(row))) return null
    return kind.read(row, byTrust)
}
const isByTrust = invitation => !!invitation.trustedPartyId
// A thing in the words of who reads it, {name, typeText, whereText, canEdit}; an event's name has its day at the household's
function said({name, type, whereText: where, startDate, takesTurns, canEdit}, organizationPartyId) {
    const typeText = L(type)
    const whereText = takesTurns ? L("in turn with who does it") : where
    const title = name || (type === "Chat room" ? typeText : L("(no title)"))
    const day = startDate && ec.l10n.format(new Date(startDate), "MMM d, yyyy", null, zones.organizationZone(organizationPartyId))
    return {name: day ? title + ", " + day : title, typeText, whereText, canEdit}
}
const here = (organizationPartyId, body) => access.inHousehold(organizationPartyId, body)

// ===== who invites =====
// What a child chose for the one asked in, in the service's own words for it, exactly: what cannot be given to somebody asked in is refused and not made another
function chosenPermission(kind, thing, {permissionEnumId}) {
    if (!kind.permissionsOf) return VIEW
    if (!kind.permissionsOf(thing).includes(permissionEnumId))
        denied("GUEST_SEES", "A guest sees what is shared with them, and changes nothing")
    if (CHANGES.includes(permissionEnumId) && !thing.canEdit)
        denied("NOT_CHANGED", "Nobody can change this: share it to be looked at")
    return permissionEnumId
}
// The rows for the things a user names, [{thingKey, mayEdit}], each once: one that is not theirs to invite to is refused as one that is
// not there
function wanted(organizationPartyId, thingList, byTrust = false) {
    const list = Array.from(thingList || [])
    if (list.length > MOST) denied("TOO_MANY_THINGS", "Name fewer things: share the others once they are here")
    const found = new Map()
    here(organizationPartyId, () => {
        for (const asked of list) {
            const {thingKey, mayEdit} = asked
            const row = parsed(thingKey)
            const thing = row && readRow(row, byTrust)
            if (!thing) denied("THING_UNAVAILABLE", "Invite them to something of yours, or that you manage")
            if (byTrust) {
                const isYes = value => ([true, "true", "Y"].includes(value) ? "Y" : null)
                found.set(text(thingKey), {
                    ...row,
                    permissionEnumId: chosenPermission(kindOf(row), thing, asked),
                    thruDate: asked.thruDate || null,
                    mayDownload: isYes(asked.mayDownload),
                    showLocation: isYes(asked.showLocation)
                })
                continue
            }
            const isEdit = thing.canEdit && [true, "true", "Y"].includes(mayEdit)
            found.set(text(thingKey), {...row, permissionEnumId: isEdit ? EDIT : VIEW})
        }
    })
    return Array.from(found.values())
}
// Whether a thing is one that others are added to later, as a folder is and a file is not
const grows = (organizationPartyId, row) => here(organizationPartyId, () => !["File", "Event"].includes(readRow(row, true)?.type))
const IDS = ["recordEntityName", "recordId", "path"]
const GIVES = ["permissionEnumId", "thruDate", "mayDownload", "showLocation"]
const isSame = (a, b, names) =>
    names.every(name => (name === "thruDate" ? lib.ms(a[name]) === lib.ms(b[name]) : (a[name] || null) === (b[name] || null)))
// Whether an invitation names a thing already, as it would be given now
const names = (householdInvitationId, thing) => rowsOf(householdInvitationId).some(row => isSame(row, thing, [...IDS, ...GIVES]))
// One more thing of an invitation that waits, once
function add(householdInvitationId, thing) {
    const held = rowsOf(householdInvitationId)
    const same = held.find(row => isSame(row, thing, IDS))
    if (!same && held.length >= MOST) denied("TOO_MANY_THINGS", "Name fewer things: share the others once they are here")
    if (same)
        lib.uncheckedCall("update#" + SHARE, {
            ...lib.pick(thing, GIVES),
            householdInvitationShareId: same.householdInvitationShareId
        })
    else lib.uncheckedCall("create#" + SHARE, {householdInvitationId, ...thing})
}
// find#InvitationThings: what the user may invite a guest to, by a part of its name, or the first of each kind. A kind that fails is logged
// and the others are there
function options(organizationPartyId, term) {
    return (
        here(organizationPartyId, () =>
            Object.entries(KINDS).flatMap(([name, kind]) => {
                try {
                    const found = []
                    for (const row of kind.list(text(term))) {
                        const thing = found.length < LISTED && kind.read(row)
                        if (thing) found.push({thingKey: keyOf(name, row), kind: name, ...said(thing, organizationPartyId)})
                    }
                    return found
                } catch (error) {
                    ec.logger.error(
                        "What a guest may be invited to of the kind " + name + " was not read: " + (error?.message || error)
                    )
                    return []
                }
            })
        ) || []
    )
}
// Those of these keys that the user may invite a guest to
function chosen(organizationPartyId, thingKeys) {
    const read = thingKey => {
        const row = parsed(thingKey)
        const thing = row && readRow(row)
        return thing && {thingKey, appKey: kindOf(row).appKey || null, ...said(thing, organizationPartyId)}
    }
    return (here(organizationPartyId, () => Array.from(thingKeys).slice(0, MOST).map(read)) || []).filter(Boolean)
}
// The things of an invitation in a state (HouseholdInvitations.js stateOf) as the user may read them, [{name, typeText, mayEdit, isGiven,
// isMissed: it was not given, or would not be now}]. Of what they may not invite to it says no name: it is something of ofName's, who invited,
// unless that is the user or somebody who may not give it either, as after another organizer made the link anew
function listFor(invitation, state, ofName) {
    const {householdInvitationId, organizationPartyId, inviterUserId} = invitation
    const list = rowsOf(householdInvitationId)
    if (!list.length) return []
    const isOwn = inviterUserId === ec.user.userId
    const isOpen = ["waiting", "confirming", "expired"].includes(state)
    const givable = isOpen && !isOwn ? givableOf(invitation).map(thing => thing.householdInvitationShareId) : []
    const answer = row => {
        const thing = readRow(row, isByTrust(invitation))
        const isGiven = !!row.givenDate
        const mayBeGiven = isOwn ? !!thing : givable.includes(row.householdInvitationShareId)
        const isMissed = isOpen ? !mayBeGiven : state === "accepted" && !isGiven
        const {name, typeText} = thing
            ? said(thing, organizationPartyId)
            : {
                  name:
                      isOwn || isMissed
                          ? L("Something you cannot see")
                          : ec.resource.expand("Something of ${ownerName}", "", {ownerName: ofName}),
                  typeText: null
              }
        return {name, typeText, mayEdit: CHANGES.includes(row.permissionEnumId), lessText: lessTextOf(row), isGiven, isMissed}
    }
    return here(organizationPartyId, () => list.map(answer)) || []
}
const lessTextOf = row => (lessOf(row) ? L(lessOf(row)) : null)
const rowsOf = householdInvitationId =>
    rows(SHARE, {householdInvitationId}).sort((a, b) =>
        String(a.householdInvitationShareId).localeCompare(b.householdInvitationShareId)
    )

// ===== as who invited =====
// The two services below run in the login of who invited (lib.inLogin), for an invitation of theirs alone
const inviting = (row, body) => lib.inLogin(row.inviterUserId, body, () => null)
function ownInvitation(householdInvitationId) {
    const row = one(INVITATION, {householdInvitationId})
    if (!row || !ec.user.userId || row.inviterUserId !== ec.user.userId) denied("RECORD_UNAVAILABLE", "That is not available")
    return row
}
// The app that a guest has by such a thing, where their bundle may have it (Household.js keepApp), or null
function comesWith(row, {householdBundleId}) {
    const {appKey} = kindOf(row)
    return appKey && rows("mantle.party.HouseholdBundleApp", {householdBundleId, appKey}).length ? appKey : null
}
// read#InvitedThings: what the invitation would give now, for its page and its list, whose reader has other words: said is for there
function invitedThings({householdInvitationId}) {
    const invitation = ownInvitation(householdInvitationId)
    const {organizationPartyId} = invitation
    const read = row => {
        const thing = readRow(row, isByTrust(invitation))
        if (!thing) return null
        const {name, type, startDate, canEdit} = thing
        const {householdInvitationShareId} = row
        return {
            householdInvitationShareId,
            name,
            type,
            appKey: comesWith(row, invitation),
            startDate,
            mayEdit: canEdit && CHANGES.includes(row.permissionEnumId),
            permissionEnumId: row.permissionEnumId
        }
    }
    return {thingList: (here(organizationPartyId, () => rowsOf(householdInvitationId).map(read)) || []).filter(Boolean)}
}
const givableOf = row =>
    rowsOf(row.householdInvitationId).length
        ? Array.from(
              inviting(row, () => call(SERVICES + "read#InvitedThings", {householdInvitationId: row.householdInvitationId}))
                  ?.thingList || []
          )
        : []
// For who has the link, in their words, with the app that comes with each
const thingsOf = row =>
    givableOf(row).map(thing => {
        const {name, typeText} = said(thing, row.organizationPartyId)
        return {name, typeText, mayEdit: thing.mayEdit, lessText: lessTextOf(thing), appKey: thing.appKey}
    })
const SERVICES = "mantle.party.HouseholdInvitationServices."
// give#InvitedThing: one thing of an accepted invitation
function giveOne({householdInvitationShareId}) {
    const row = find(SHARE, {householdInvitationShareId}).forUpdate(true).one()
    const invitation = ownInvitation(row?.householdInvitationId || "_NA_")
    const {organizationPartyId, partyId, acceptedUserId: userId} = invitation
    if (row.givenDate) return
    const isGuest =
        invitation.statusId === "HinvAccepted" &&
        households.membershipOf(organizationPartyId, partyId)?.memberKindEnumId === GUEST
    const isGiven =
        isGuest &&
        here(organizationPartyId, () => {
            if (!readRow(row, isByTrust(invitation))) return false
            kindOf(row).give(row, {partyId, userId})
            return true
        })
    if (!isGiven) denied("THING_UNAVAILABLE", "It is not there any more, or not theirs to give")
    lib.uncheckedCall("update#" + SHARE, {householdInvitationShareId, givenDate: now()})
}
// give#InvitedThings, once the guest's coming in is committed
function giveAll({householdInvitationId}) {
    const invitation = one(INVITATION, {householdInvitationId})
    if (invitation?.statusId !== "HinvAccepted") return
    for (const row of rowsOf(householdInvitationId).filter(({givenDate}) => !givenDate)) {
        ec.message.pushErrors()
        try {
            const {householdInvitationShareId} = row
            ec.transaction.runRequireNew(null, "Error giving a guest what they were invited to", () => {
                const asInviter = () => (call(SERVICES + "give#InvitedThing", {householdInvitationShareId}), true)
                if (!inviting(invitation, asInviter)) throw new Error("who invited cannot sign in now")
            })
        } catch (error) {
            const what = [row.recordEntityName, row.recordId, row.path].filter(Boolean).join(" ")
            ec.logger.error(
                "Household invitation " +
                    householdInvitationId +
                    ": the guest was not given " +
                    what +
                    ": " +
                    (error?.message || error)
            )
        } finally {
            ec.message.clearErrors()
            ec.message.popErrors()
        }
    }
}
// How many the guest of an accepted one was not given
const missedOf = ({householdInvitationId}) => rowsOf(householdInvitationId).filter(({givenDate}) => !givenDate).length
const giveOnCommit = householdInvitationId => {
    if (rowsOf(householdInvitationId).length)
        ec.service
            .special()
            .name(SERVICES + "give#InvitedThings")
            .parameters({householdInvitationId})
            .runOnCommit()
}

;({
    wanted,
    add,
    names,
    grows,
    countOf: householdInvitationId => rowsOf(householdInvitationId).length,
    options,
    chosen,
    listFor,
    thingsOf,
    invitedThings,
    giveOne,
    giveAll,
    giveOnCommit,
    missedOf,
    SHARE
})
