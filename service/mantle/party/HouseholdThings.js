// The shared things of a household (mr-home plan/design-core-apps.md §4.6, §4.7; HouseholdServices.xml): its drive, calendar, contact
// book, room and space for pages, the ids of which its profile has. They are made as the first organizer comes in, each in a transaction
// of its own, so that one that fails is named, keeps none of the others, and is made when an organizer asks again.
//
// The people of the household reach the drive, the calendar and the book by its audience group. What a group cannot say has a row of
// each account: who organizes the household manages the things, who may edit its contacts edits the book, and the space and
// the room know accounts alone. These rows follow the household: settle brings them in step after each change of its people or of
// what they may do, in the transaction of the change, and leave ends an account's as it goes. Only the coming into the room waits
// for the commit, so that the chat keeps nobody out of a household. Called by Household.js, which has the profile locked and has
// checked the caller's right; the rows are then the system's work, under no filter of the page that asked. CC0 plus patent grant.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const {find, one, rows, uncheckedCall} = lib
const {rowsIn} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const shares = ec.resource.script("component://mr-mantle/service/mantle/party/HouseholdShares.js")
const household = () => ec.resource.script("component://mr-mantle/service/mantle/party/Household.js")
const media = () => ec.resource.script("component://mr-mantle/service/mantle/media/MediaPeople.js")

const PROFILE = "mantle.party.HouseholdProfile"
const MEMBER = "mantle.party.HouseholdMember"
const PERMISSION = "mantle.party.OrganizationPermission"
const [ACCESS, CONTACTS] = ["HOUSEHOLD_ACCESS_MANAGE", "HOUSEHOLD_CONTACTS_EDIT"]
const DRIVE = "moqui.resource.ResourceDrive"
const SHARE = "moqui.resource.ResourceShare"
const SPACE_USER = "moqui.resource.wiki.WikiSpaceUser"
const ROOM_MEMBER = "moqui.chat.ChatRoomMember"
const now = () => ec.user.nowTimestamp
const current = (entity, conditions) =>
    Array.from(find(entity, conditions).conditionDate("fromDate", "thruDate", now()).useCache(false).list())
const change = (entity, values) => uncheckedCall("update#" + entity, values)
const make = (entity, values) => uncheckedCall("create#" + entity, values)

// The things that are shared by rows: the row's entity and key, what the group has, what an account has that edits or manages
const DRIVE_MEMBERS = {
    field: "driveId",
    entity: "moqui.resource.ResourceDriveMember",
    key: "resourceDriveMemberId",
    group: "RdpEdit",
    manage: "RdpManage"
}
const CALENDAR_SHARES = {
    field: "calendarId",
    entity: "mantle.work.calendar.CalendarShare",
    key: "calendarShareId",
    group: "CalpEdit",
    manage: "CalpManage"
}
const BOOK_SHARES = {
    field: "contactBookId",
    entity: "mantle.party.contact.ContactBookShare",
    key: "contactBookShareId",
    group: "CbpView",
    edit: "CbpEdit",
    manage: "CbpManage"
}
const SHARED = [DRIVE_MEMBERS, CALENDAR_SHARES, BOOK_SHARES]
const endShare = ({entity, key}, row) => change(entity, {[key]: row[key], thruDate: now()})

// ===== making them =====
// Each for the user, who organizes the household: by = {userId, says}, whose names for them are in the user's language. The first rows
// of whoever organizes come with settle.
const shareWithGroup = ({entity, field, group}, id, {audienceUserGroupId}) =>
    make(entity, {[field]: id, userGroupId: audienceUserGroupId, permissionEnumId: group, fromDate: now()})
// An id of the space that is free: it takes eight characters, and says nothing of the household
function spaceId() {
    for (;;) {
        const id = "H" + ec.user.randomString(7).replace(/\W/g, "x")
        if (!one("moqui.resource.wiki.WikiSpace", {wikiSpaceId: id})) return id
    }
}
const THINGS = [
    {
        thing: "drive",
        field: "driveId",
        label: "Household files",
        make: ({audienceUserGroupId}, {userId, says}) =>
            uncheckedCall("org.moqui.resource.FileServices.create#Drive", {
                driveName: says("Household files"),
                ownerUserId: userId,
                memberList: [{userGroupId: audienceUserGroupId, permissionEnumId: DRIVE_MEMBERS.group}]
            }).driveId
    },
    {
        thing: "calendar",
        field: "calendarId",
        label: "Household calendar",
        make(profile, {says}) {
            const {calendarId} = make("mantle.work.calendar.Calendar", {
                calendarName: says("Household"),
                calendarKindEnumId: "CalkShared",
                ownerPartyId: profile.organizationPartyId,
                timeZone: profile.timeZone,
                color: "#43a047",
                isDefault: "N",
                createdDate: now()
            })
            shareWithGroup(CALENDAR_SHARES, calendarId, profile)
            return calendarId
        }
    },
    {
        thing: "contactBook",
        field: "contactBookId",
        label: "Household contacts",
        make(profile, {says}) {
            const {contactBookId} = make("mantle.party.contact.ContactBook", {
                contactBookName: says("Household contacts"),
                visibilityEnumId: "CbvShared",
                organizationPartyId: profile.organizationPartyId,
                isDefault: "N",
                createdDate: now()
            })
            shareWithGroup(BOOK_SHARES, contactBookId, profile)
            return contactBookId
        }
    },
    {
        thing: "chatRoom",
        field: "chatRoomId",
        label: "Household chat room",
        make: (profile, {userId, says}) =>
            uncheckedCall("org.moqui.chat.ChatServices.make#KeptRoom", {roomName: says("Household"), createdByUserId: userId}).chatRoomId
    },
    {
        thing: "wikiSpace",
        field: "wikiSpaceId",
        label: "Household pages",
        make: (profile, {says}) =>
            uncheckedCall("org.moqui.resource.WikiServices.create#WikiSpace", {
                wikiSpaceId: spaceId(),
                description: says("Household pages"),
                restrictView: "Y",
                restrictUpdate: "Y"
            }).wikiSpaceId
    }
]
const stateOf = profile => THINGS.map(({thing, field, label}) => ({thing, label: ec.l10n.localize(label), ready: !!profile[field]}))
const hasAny = profile => !!profile && THINGS.some(({field}) => profile[field])

// The things that are missing are made: which of them were not
function makeMissing(organizationPartyId, by) {
    const failed = []
    const locked = () => find(PROFILE, {organizationPartyId}).forUpdate(true).one()
    for (const {thing, field, label, make: made} of THINGS) {
        ec.message.pushErrors()
        try {
            ec.transaction.runRequireNew(null, "Error making the " + label + " of a household", () => {
                const profile = locked()
                if (!profile || profile.closedDate || profile[field]) return
                change(PROFILE, {organizationPartyId, [field]: made(profile, by)})
                if (ec.message.hasError()) throw lib.errorsError()
            })
        } catch (error) {
            failed.push(thing)
            ec.logger.error("The " + label + " of household " + organizationPartyId + " was not made: " + (error?.message || error))
        } finally {
            ec.message.clearErrors()
            ec.message.popErrors()
        }
    }
    ec.transaction.runRequireNew(null, "Error opening a household's things to its people", () => {
        const profile = locked()
        if (!profile.setUpDate && THINGS.every(({field}) => profile[field])) change(PROFILE, {organizationPartyId, setUpDate: now()})
        settle(organizationPartyId)
    })
    return failed
}
const asSystem = body => ec.artifactExecution.runAsSystem(body)
// The names of the things in the user's language, read before the system does the work
function namesOf(userId) {
    const names = Object.fromEntries(["Household", ...THINGS.map(({label}) => label)].map(name => [name, ec.l10n.localize(name)]))
    return {userId, says: name => names[name]}
}
// start#SharedThings, once the first organizer is in, for them
function start({organizationPartyId, userId}) {
    const by = namesOf(userId)
    asSystem(() => void makeMissing(organizationPartyId, by))
}
// make#SharedThings: an organizer has what is missing made, {thingList: [{thing, label, ready, failed}], isComplete}
function makeThings(p) {
    const {open, requireIn} = household()
    // the right is asked in a transaction that holds nothing the steps wait for
    const id = ec.transaction.runRequireNew(null, "Error reading a household", () => {
        const {organizationPartyId} = open(p.organizationPartyId)
        requireIn(ACCESS, organizationPartyId)
        return organizationPartyId
    })
    const by = namesOf(ec.user.userId)
    let failed = []
    asSystem(() => {
        failed = makeMissing(id, by)
    })
    const thingList = stateOf(one(PROFILE, {organizationPartyId: id})).map(row => ({...row, failed: failed.includes(row.thing)}))
    return {thingList, isComplete: thingList.every(row => row.ready)}
}

// ===== in step with the household's people =====
// The accounts of its members and children: {userId, manages, editsContacts}
function people(organizationPartyId) {
    const accounts = households.peopleOf(organizationPartyId).flatMap(partyId => rows("moqui.security.UserAccount", {partyId}))
    const held = current(PERMISSION, {organizationPartyId})
    const holds = (userId, id) => held.some(row => row.userId === userId && row.userPermissionId === id)
    return accounts.map(({userId}) => ({userId, manages: holds(userId, ACCESS), editsContacts: holds(userId, CONTACTS)}))
}
function settleShares(kind, id, persons, isOwner = () => false) {
    const {entity, field, key} = kind
    const held = current(entity, {[field]: id})
    for (const {userId, manages, editsContacts} of persons) {
        const wanted = isOwner(userId) ? null : manages ? kind.manage : editsContacts ? kind.edit || null : null
        const [row, ...others] = held.filter(share => share.userId === userId)
        for (const other of others) endShare(kind, other)
        if (row && !wanted) endShare(kind, row)
        else if (row && row.permissionEnumId !== wanted) change(entity, {[key]: row[key], permissionEnumId: wanted, thruDate: null})
        else if (!row && wanted) make(entity, {[field]: id, userId, permissionEnumId: wanted, fromDate: now()})
    }
}
// The drive has one owner, who organizes the household: else the first who does, while there is one
function settleOwner(driveId, organizationPartyId) {
    const {ownerUserId} = one(DRIVE, {driveId})
    const organizing = household().organizers(organizationPartyId)
    if (!organizing.length || organizing.includes(ownerUserId)) return ownerUserId
    change(DRIVE, {driveId, ownerUserId: organizing[0]})
    return organizing[0]
}
function settleSpace(wikiSpaceId, persons) {
    const held = rows(SPACE_USER, {wikiSpaceId})
    for (const {userId, manages} of persons) {
        const row = held.find(member => member.userId === userId)
        const allowAdmin = manages ? "Y" : "N"
        if (!row) make(SPACE_USER, {wikiSpaceId, userId, allowView: "Y", allowUpdate: "Y", allowAdmin, receiveNotifications: "N"})
        else if (row.allowAdmin !== allowAdmin || row.allowView !== "Y")
            change(SPACE_USER, {wikiSpaceId, userId, allowView: "Y", allowAdmin})
    }
}
const inRoom = (chatRoomId, userId, roleEnumId = null) =>
    uncheckedCall("org.moqui.chat.ChatServices.keep#RoomMember", {chatRoomId, userId, roleEnumId})
// Who organizes the household owns its room. A moderator that the members made stays one.
function settleRoom(organizationPartyId, chatRoomId, persons) {
    const held = rows(ROOM_MEMBER, {chatRoomId})
    let isMissing = false
    for (const {userId, manages} of persons) {
        const row = held.find(member => member.userId === userId)
        if (!row || row.leftDate) isMissing = isMissing || !row || row.removedByUserId === userId
        else if (manages !== (row.roleEnumId === "CmrOwner")) inRoom(chatRoomId, userId, manages ? "CmrOwner" : "CmrMember")
    }
    if (isMissing)
        ec.service.special().name("mantle.party.HouseholdServices.join#HouseholdRoom").parameters({organizationPartyId}).runOnCommit()
}
// join#HouseholdRoom, after the commit: whoever is in the household and not in its room yet, each on their own
function joinRoom({organizationPartyId}) {
    const {chatRoomId} = one(PROFILE, {organizationPartyId}) || {}
    if (!chatRoomId) return
    const held = rows(ROOM_MEMBER, {chatRoomId})
    for (const {userId, manages} of people(organizationPartyId)) {
        if (held.some(row => row.userId === userId && !row.leftDate)) continue
        try {
            ec.transaction.runRequireNew(null, "Error bringing somebody into a household's room", () =>
                inRoom(chatRoomId, userId, manages ? "CmrOwner" : "CmrMember")
            )
        } catch (error) {
            ec.message.clearErrors()
            ec.logger.error("User " + userId + " is not in the room of household " + organizationPartyId + ": " + (error?.message || error))
        }
    }
}
// Every account of its people has on each thing what it is to have now
function settle(organizationPartyId) {
    const profile = one(PROFILE, {organizationPartyId})
    if (!hasAny(profile)) return
    const persons = people(organizationPartyId)
    const {driveId, calendarId, contactBookId, wikiSpaceId, chatRoomId} = profile
    if (driveId) {
        const ownerUserId = settleOwner(driveId, organizationPartyId)
        settleShares(DRIVE_MEMBERS, driveId, persons, userId => userId === ownerUserId)
    }
    if (calendarId) settleShares(CALENDAR_SHARES, calendarId, persons)
    if (contactBookId) settleShares(BOOK_SHARES, contactBookId, persons)
    if (wikiSpaceId) settleSpace(wikiSpaceId, persons)
    if (chatRoomId) settleRoom(organizationPartyId, chatRoomId, persons)
}
// These accounts are no member's or child's any more: nothing of the household's things is theirs, nor do the links they made on its drive open it
function leave(organizationPartyId, userIds) {
    const profile = one(PROFILE, {organizationPartyId})
    if (!hasAny(profile)) return
    const {driveId, wikiSpaceId, chatRoomId} = profile
    if (driveId) settleOwner(driveId, organizationPartyId)
    for (const userId of userIds) {
        for (const kind of SHARED)
            if (profile[kind.field])
                for (const row of current(kind.entity, {[kind.field]: profile[kind.field], userId})) endShare(kind, row)
        if (driveId) for (const share of rows(SHARE, {driveId, createdByUserId: userId, revokedDate: null})) revoke(share)
        if (wikiSpaceId && one(SPACE_USER, {wikiSpaceId, userId})) uncheckedCall("delete#" + SPACE_USER, {wikiSpaceId, userId})
        if (chatRoomId) inRoom(chatRoomId, userId)
    }
}
const revoke = ({resourceShareId}) => change(SHARE, {resourceShareId, revokedDate: now()})

// ===== what somebody shared with the household =====
// Who leaves shares their own things with it no more: the drives, files, calendars and contact books that are open to its group or to the
// household by them. What they shared with one person stays, and so does what is the household's.
function endSharedBy(organizationPartyId, partyId, userIds) {
    const profile = one(PROFILE, {organizationPartyId})
    const userGroupId = profile?.audienceUserGroupId
    if (!userGroupId) return
    media().endSharedBy(userGroupId, userIds)
    const isOurs = row => row.userGroupId === userGroupId || row.partyId === organizationPartyId
    for (const userId of userIds) {
        for (const {driveId} of rows(DRIVE, {ownerUserId: userId}))
            if (driveId !== profile.driveId)
                for (const row of current(DRIVE_MEMBERS.entity, {driveId, userGroupId})) endShare(DRIVE_MEMBERS, row)
        for (const share of rows(SHARE, {createdByUserId: userId, revokedDate: null})) if (isOurs(share)) revoke(share)
        for (const {contactBookId} of current(BOOK_SHARES.entity, {userId, permissionEnumId: BOOK_SHARES.manage})) {
            const isTheirs = !one("mantle.party.contact.ContactBook", {contactBookId})?.organizationPartyId
            if (isTheirs) for (const row of current(BOOK_SHARES.entity, {contactBookId, userGroupId})) endShare(BOOK_SHARES, row)
        }
        // each share on its own, once the leaving is committed (LocationShares.js)
        ec.service.special().name("org.moqui.maps.LocationServices.end#GroupShares").parameters({userGroupId, userId}).registerOnCommit()
    }
    for (const {calendarId} of rows("mantle.work.calendar.Calendar", {ownerPartyId: partyId}))
        for (const row of current(CALENDAR_SHARES.entity, {calendarId})) if (isOurs(row)) endShare(CALENDAR_SHARES, row)
}
// The other way: what the people of the household shared with who leaves by name, which they could do because they were in it together. It ends too,
// but between two who also work for one business or are in another household together, and what is of a business. A guest was
// there for such things alone, so their rooms and events end as well, and the places they showed to its people. A thing of no organization (a
// room, a drive, a calendar, a contact book, an event) is the household's while everybody else on it is or was of the household; with anybody
// else on it, it may be of work and stays.
function endSharedWith(organizationPartyId, partyId, userIds, isGuest) {
    const profile = one(PROFILE, {organizationPartyId}) || {}
    const staying = households.peopleOf(organizationPartyId, true)
    const isOver = once(id => staying.includes(id) && !shares.meetElsewhere(id, partyId, organizationPartyId))
    const isOverFor = once(userId => isOver(one("moqui.security.UserAccount", {userId})?.partyId))
    const wasHere = once(id => !!id && rows(MEMBER, {organizationPartyId, partyId: id}).length > 0)
    const isUserOfHome = once(userId => wasHere(one("moqui.security.UserAccount", {userId})?.partyId))
    // of who it is shared with, nobody from outside; the link of a published calendar is nobody
    const isOurs = ({userId, partyId: sharedWith, userGroupId}) =>
        userId
            ? isUserOfHome(userId)
            : sharedWith
              ? sharedWith === organizationPartyId || wasHere(sharedWith)
              : !userGroupId || userGroupId === profile.audienceUserGroupId
    const isAmongUs = (kind, id) => current(kind.entity, {[kind.field]: id}).every(isOurs)
    const isAtHome = once(driveId => {
        const {driveKindEnumId, repositoryId} = one(DRIVE, {driveId}) || {}
        if (["RdkRecords", "RdkMirror"].includes(driveKindEnumId) || repositoryId) return false
        return isAmongUs(DRIVE_MEMBERS, driveId)
    })
    const manages = contactBookId => current(BOOK_SHARES.entity, {contactBookId, permissionEnumId: BOOK_SHARES.manage})
    const isBookAtHome = contactBookId => {
        const owner = one("mantle.party.contact.ContactBook", {contactBookId})?.organizationPartyId
        return owner ? owner === organizationPartyId : isAmongUs(BOOK_SHARES, contactBookId)
    }
    const named = [{partyId}, ...userIds.map(userId => ({userId}))]

    for (const userId of userIds) {
        for (const row of current(DRIVE_MEMBERS.entity, {userId})) {
            if (!isAtHome(row.driveId) || !isOverFor(one(DRIVE, {driveId: row.driveId}).ownerUserId)) continue
            endShare(DRIVE_MEMBERS, row)
            // as remove#DriveMember does: a link they made there would go on
            for (const share of rows(SHARE, {driveId: row.driveId, createdByUserId: userId, revokedDate: null})) revoke(share)
        }
        for (const row of current(BOOK_SHARES.entity, {userId}))
            if (
                manages(row.contactBookId).some(other => other.userId !== userId && isOverFor(other.userId)) &&
                isBookAtHome(row.contactBookId)
            )
                endShare(BOOK_SHARES, row)
    }
    for (const whom of named) {
        for (const share of rows(SHARE, {...whom, revokedDate: null}))
            if (share.driveId === profile.driveId || (isAtHome(share.driveId) && isOverFor(share.createdByUserId))) revoke(share)
        for (const row of current(CALENDAR_SHARES.entity, whom)) {
            const {ownerPartyId} = one("mantle.work.calendar.Calendar", {calendarId: row.calendarId}) || {}
            if (ownerPartyId === organizationPartyId || (isOver(ownerPartyId) && isAmongUs(CALENDAR_SHARES, row.calendarId)))
                endShare(CALENDAR_SHARES, row)
        }
    }
    media().endSharedWith(organizationPartyId, userIds, isOverFor)
    const others = staying.filter(isOver).flatMap(id => rows("moqui.security.UserAccount", {partyId: id}).map(row => row.userId))
    for (const userId of userIds) {
        endPlaces(userId, others)
        if (isGuest) for (const other of others) endPlaces(other, [userId])
    }
    if (!isGuest) return
    leaveRooms(organizationPartyId, partyId, userIds, wasHere)
    leaveEvents(organizationPartyId, partyId, isOver, wasHere)
}
// userId sees no more where these people are, each share on its own once the leaving is committed
const endPlaces = (userId, ownerUserIdList) =>
    ownerUserIdList.length &&
    ec.service.special().name("org.moqui.maps.LocationServices.end#SharesWithUser").parameters({userId, ownerUserIdList}).registerOnCommit()
// Of children who are guests of a household that theirs does not trust, or not any more: they and the people there see no more where the others are
function endPlacesApart(childPartyIds) {
    const {apartFrom} = ec.resource.script("component://mr-mantle/service/mantle/party/HouseholdReach.js")
    const accountsOf = partyIds => rowsIn("moqui.security.UserAccount", "partyId", partyIds).map(row => row.userId)
    for (const partyId of childPartyIds) {
        const others = accountsOf(Array.from(apartFrom(partyId)))
        if (!others.length) continue
        for (const userId of accountsOf([partyId])) {
            endPlaces(userId, others)
            for (const other of others) endPlaces(other, [userId])
        }
    }
}
// The rooms that somebody who is or was of the household took the guest into, while anybody of it is there and nobody from outside. A
// conversation of two stays, and so does a room that somebody took them into whom they also work with or are in another household with.
function leaveRooms(organizationPartyId, partyId, userIds, wasHere) {
    const partyOf = once(userId => one("moqui.security.UserAccount", {userId})?.partyId || null)
    const staying = households.peopleOf(organizationPartyId, true)
    const isGone = once(id => wasHere(id) && !shares.meetElsewhere(id, partyId, organizationPartyId))
    for (const userId of userIds)
        for (const {chatRoomId, addedByUserId, roleEnumId} of rows(ROOM_MEMBER, {userId, leftDate: null})) {
            const adder = addedByUserId && addedByUserId !== userId ? partyOf(addedByUserId) : null
            if (!adder || !isGone(adder) || one("moqui.chat.ChatRoom", {chatRoomId})?.roomTypeEnumId === "CrtDirect") continue
            const others = rows(ROOM_MEMBER, {chatRoomId, leftDate: null}).filter(
                row => row.userId !== userId && row.roleEnumId !== "CmrAgent"
            )
            // one without a user is somebody from another server
            if (!others.every(row => row.userId && wasHere(partyOf(row.userId)))) continue
            const ofHome = others.filter(row => staying.includes(partyOf(row.userId)))
            if (!ofHome.length) continue
            // the room keeps an owner
            if (roleEnumId === "CmrOwner" && !others.some(row => row.roleEnumId === "CmrOwner")) {
                const heir = ofHome.find(row => row.userId === addedByUserId) || ofHome[0]
                inRoom(chatRoomId, heir.userId, "CmrOwner")
            }
            inRoom(chatRoomId, userId)
        }
}
// The events the guest is on that are the household's, by the calendar or the organization, or of one of its people with nobody from outside on it; past ones too,
// as an event opens its comments and files to who is on it. Not one of a business's or of another household's. What the guest put in a
// calendar of their own to see goes with it.
function leaveEvents(organizationPartyId, partyId, isOver, wasHere) {
    const {isEventType} = ec.resource.script("component://mr-mantle/service/mantle/work/WorkRows.js")
    const {calendarsOf} = ec.resource.script("component://mr-mantle/service/mantle/work/WorkScope.js")
    const ids = Array.from(new Set(current("mantle.work.effort.WorkEffortParty", {partyId}).map(row => row.workEffortId)))
    if (!ids.length) return
    const events = Array.from(find("mantle.work.effort.WorkEffort").condition("workEffortId", "in", ids).list()).filter(
        row => isEventType(row.workEffortTypeEnumId) && row.ownerPartyId !== partyId
    )
    const calendars = calendarsOf(events.map(row => row.workEffortId))
    const organizations = new Set(households.businessIds().concat(households.ids()))
    for (const {workEffortId, organizationPartyId: organization, ownerPartyId} of events) {
        const places = calendars.get(workEffortId).filter(row => !row.onlySeen)
        const owners = [organization, ...places.map(row => row.ownerPartyId)]
        const isElsewhere = owners.some(id => id !== organizationPartyId && organizations.has(id))
        const isPrivate = () =>
            !isElsewhere &&
            isOver(ownerPartyId) &&
            current("mantle.work.effort.WorkEffortParty", {workEffortId}).every(row => wasHere(row.partyId))
        if (!owners.includes(organizationPartyId) && !isPrivate()) continue
        uncheckedCall("mantle.work.EventServices.remove#EventAttendee", {workEffortId, partyId, notify: false})
        for (const {calendarId, viewOnly} of rows("mantle.work.calendar.CalendarWorkEffort", {workEffortId}))
            if (viewOnly === "Y" && one("mantle.work.calendar.Calendar", {calendarId})?.ownerPartyId === partyId)
                uncheckedCall("delete#mantle.work.calendar.CalendarWorkEffort", {calendarId, workEffortId})
    }
}
// answer(id), asked once for each id
function once(answer) {
    const known = new Map()
    return id => {
        if (!known.has(id)) known.set(id, answer(id))
        return known.get(id)
    }
}

// follow#HouseholdPeople, which Household.js calls as something changes: the household as it is now, after the accounts of leaverUserIds left
// and, of who left the household itself (leaverPartyId), what they shared with it and it with them; leaverIsGuest: as a guest
function follow({organizationPartyId, leaverUserIds, leaverPartyId, leaverIsGuest}) {
    const gone = Array.from(leaverUserIds || [])
    asSystem(() => {
        if (gone.length) {
            leave(organizationPartyId, gone)
            media().leave(organizationPartyId, gone)
        }
        if (leaverPartyId) {
            media().takeAlbums(organizationPartyId, gone)
            endSharedBy(organizationPartyId, leaverPartyId, gone)
            endSharedWith(organizationPartyId, leaverPartyId, gone, leaverIsGuest === true)
        }
        if (!gone.length) {
            settle(organizationPartyId)
            media().settle(organizationPartyId)
        }
    })
}
const FOLLOW = "mantle.party.HouseholdServices.follow#HouseholdPeople"
// Whether there is anything to follow, asked before the service is
const concerns = organizationPartyId => hasAny(one(PROFILE, {organizationPartyId})) || media().concerns(organizationPartyId)

;({
    stateOf,
    start,
    makeThings,
    follow,
    endPlacesApart,
    joinRoom: ({organizationPartyId}) => asSystem(() => joinRoom({organizationPartyId})),
    // for Household.js
    settle: organizationPartyId => void (concerns(organizationPartyId) && uncheckedCall(FOLLOW, {organizationPartyId})),
    leave: (organizationPartyId, leaverUserIds) =>
        void (concerns(organizationPartyId) && leaverUserIds.length && uncheckedCall(FOLLOW, {organizationPartyId, leaverUserIds})),
    endSharedBy: (organizationPartyId, leaverPartyId, leaverUserIds, leaverIsGuest) =>
        uncheckedCall(FOLLOW, {organizationPartyId, leaverPartyId, leaverUserIds, leaverIsGuest})
})
