// What reaches somebody who has no place in the household (mr-home plan/design-core-apps.md §4.7; HouseholdOutsideServices.xml): the user's own links
// to files, into calls and chat rooms and to live locations, their published calendars, and the files, calendars, and libraries and albums of Media
// they shared by name with somebody who is not there. Who organizes the household has those of its drive, its calendars and its room as well,
// and is told of nothing that a person shares of their own, nor that there is anything. What the household's guests have is HouseholdGuests.js's.
//
// Each kind is read by the service that owns it, as the user, in the household's request, and ended by it. One that fails is logged and named, and the others are
// there. What gives nothing now (ran out, revoked, its file in the trash) is not listed, nor what is of somebody's work, as HOME's files say it.
//
// A share is known to a form by its key: file:<id>, call:<id>, room:<id>, location:<id>:<seqId>, calendar:<id>:<shareId>, media:<id>. CC0 plus patent grant.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const access = ec.resource.script("component://mr-mantle/service/mantle/Access.js")
const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const household = ec.resource.script("component://mr-mantle/service/mantle/party/Household.js")
const shares = ec.resource.script("component://mr-mantle/service/mantle/party/HouseholdShares.js")
const routes = () => ec.resource.script("component://mr-mantle/service/mantle/record/RecordRoutes.js")
const {text, unique, rowsIn} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {find, one, rows, call, probe, denied, ms, active, partyName} = lib

const FILES = "org.moqui.resource.FileServices."
const CALLS = "org.moqui.call.CallServices."
const INVITES = "org.moqui.chat.ChatInviteServices."
const LOCATIONS = "org.moqui.maps.LocationServices."
const CALENDARS = "mantle.work.CalendarServices."
const CALENDAR_SHARE = "mantle.work.calendar.CalendarShare"
const [ROOM, ROOM_MEMBER, ROOM_LINK] = ["moqui.chat.ChatRoom", "moqui.chat.ChatRoomMember", "moqui.chat.ChatInviteLink"]
const CALL_LINK = "moqui.call.CallLink"
// as many of a person's call links as their service answers
const MOST_CALLS = 100
const L = words => ec.l10n.localize(words)
const says = (words, values) => ec.resource.expand(words, "", values)
const me = () => ec.user.userAccount?.partyId || null
const userName = userId => {
    const account = one("moqui.security.UserAccount", {userId})
    return (
        (account?.partyId && partyName(account.partyId, {stored: true})) || account?.userFullName || account?.username || userId
    )
}
const byLink = hasPassword => L(hasPassword ? "Anyone who has the link and its password" : "Anyone who has the link")

// What the user asks of the household in use: its people, its profile, and whether they organize it
function asking(organizationPartyId) {
    const {id, mine} = household.reading(organizationPartyId)
    // a business's request, and another household's, is told nothing of it
    if (households.mode()?.householdPartyId !== id || mine.memberKindEnumId === "HmkGuest") household.missing()
    const organizes = access.hasIn("HOUSEHOLD_ACCESS_MANAGE", id)
    const profile = one("mantle.party.HouseholdProfile", {organizationPartyId: id}) || {}
    const people = new Set(households.peopleOf(id, true))
    // whether something shared by name is with somebody who has no place there; a guest has one, and is listed as a guest
    const isOutside = ({userId, userGroupId, partyId}) => {
        if (userGroupId) return userGroupId !== profile.audienceUserGroupId
        const party = partyId || (userId && one("moqui.security.UserAccount", {userId})?.partyId)
        return party !== id && !people.has(party)
    }
    return {id, organizes, profile, isOutside}
}
const withName = ({userId, userGroupId, partyId, emailAddress}) =>
    (userId && userName(userId)) ||
    (partyId && partyName(partyId, {stored: true})) ||
    (userGroupId && (shares.groupName(userGroupId) || one("moqui.security.UserGroup", {userGroupId})?.description)) ||
    emailAddress ||
    ""

// ===== the kinds =====
// Each: read(asked) answers {own, ofHousehold: what the household shares, for who organizes it, notes: what else is to be said}; end(ids) ends one
const files = {
    title: "The links to files",
    read({organizes, profile, isOutside}) {
        const {driveId} = profile
        const works = row => row.state === "works"
        // one of its own for all the rows, as it keeps what it asked of the page
        const {page} = routes()
        const placeOf = ({driveId: drive, path, isDirectory}) =>
            isDirectory ? {drive, path} : {drive, path: path.split("/").slice(0, -1).join("/"), file: path}
        const isOfHousehold = row => !!driveId && row.driveId === driveId
        const drives = new Map()
        const driveName = id => {
            if (!drives.has(id)) drives.set(id, one("moqui.resource.ResourceDrive", {driveId: id})?.driveName || "")
            return drives.get(id)
        }
        const rowOf = isLink => row => {
            const name = row.name || driveName(row.driveId)
            const what = row.isDirectory ? "folder" : "file"
            const outside = {
                userId: row.sharedWithUserId,
                userGroupId: row.sharedWithUserGroupId,
                partyId: row.sharedWithPartyId,
                emailAddress: row.sharedWithEmail
            }
            return {
                shareKey: "file:" + row.shareId,
                isLink,
                typeText: L(isLink ? "Link to a " + what : row.isDirectory ? "Folder" : "File"),
                name,
                whereText: row.name ? driveName(row.driveId) : null,
                withText: isLink ? byLink(row.hasPassword) : withName(outside),
                byUserId: row.createdByUserId,
                untilDate: row.expireDate,
                url: page("page.files", placeOf(row))?.url || null,
                canEnd: true
            }
        }
        const listOf = ({linkList, outgoingList}) => [
            ...Array.from(linkList || [])
                .filter(works)
                .map(rowOf(true)),
            ...Array.from(outgoingList || [])
                .filter(
                    row =>
                        works(row) &&
                        isOutside({
                            userId: row.sharedWithUserId,
                            userGroupId: row.sharedWithUserGroupId,
                            partyId: row.sharedWithPartyId
                        })
                )
                .map(rowOf(false))
        ]
        const mine = probe(FILES + "get#Shares", {ownOnly: true})
        const others = rowList => Array.from(rowList || []).filter(row => !(organizes && isOfHousehold(row)))
        return {
            own: listOf({linkList: others(mine.linkList), outgoingList: others(mine.outgoingList)}),
            ofHousehold: organizes && driveId ? listOf(probe(FILES + "get#Shares", {driveId})) : []
        }
    },
    end: ([shareId]) => call(FILES + "revoke#Share", {shareId})
}
const calls = {
    title: "The links into calls",
    read({organizes, profile}) {
        const {chatRoomId} = profile
        const rowOf = (link, canEnd) => ({
            shareKey: "call:" + link.callLinkId,
            typeText: L("Link into a call"),
            name: link.name,
            withText: byLink(false),
            byUserId: link.ownerUserId || ec.user.userId,
            untilDate: ms(link.expireDate),
            canEnd,
            endText: canEnd ? null : says("${name} ends it, in Comms under Calls", {name: userName(link.ownerUserId)})
        })
        const links = Array.from(probe(CALLS + "find#CallLinks").linkList || [])
        const isOfHousehold = link => organizes && !!chatRoomId && link.chatRoomId === chatRoomId
        const mine = links.filter(link => !isOfWork(link.chatRoomId, link.wikiPageId))
        // into a call of the household's room, whoever made it: theirs alone to end
        const others =
            organizes && chatRoomId
                ? Array.from(
                      find(CALL_LINK, {chatRoomId, revokedDate: null})
                          .condition("expireDate", "greater", ec.user.nowTimestamp)
                          .condition("ownerUserId", "not-equals", ec.user.userId)
                          .orderBy("-createdDate")
                          .limit(MOST_CALLS)
                          .list()
                  )
                : []
        return {
            own: mine.filter(link => !isOfHousehold(link)).map(link => rowOf(link, true)),
            ofHousehold: [
                ...mine.filter(isOfHousehold).map(link => rowOf(link, true)),
                ...others.map(link => rowOf(link, false))
            ],
            notes: links.length >= MOST_CALLS ? [L("Of your links into calls the newest hundred are listed.")] : []
        }
    },
    end: ([callLinkId]) => call(CALLS + "revoke#CallLink", {callLinkId})
}
// Whether a room is of the user's work or of another household: by its record or its board, or as somebody in it is there from elsewhere. One of a
// record of no household, or that every user may read, is of work for who works for a business here, and of nobody else's
function isOfWork(chatRoomId, wikiPageId = null) {
    const {householdOf} = routes()
    const now = households.mode().householdPartyId
    const isElsewhere = home => !!home && home !== now
    if (wikiPageId && isElsewhere(householdOf("moqui.resource.wiki.WikiPage", wikiPageId))) return true
    const room = chatRoomId ? one(ROOM, {chatRoomId}) : null
    if (!room) return false
    const home = householdOf(ROOM, chatRoomId) || (room.recordEntityName && householdOf(room.recordEntityName, room.recordId))
    if (home) return isElsewhere(home)
    if (room.recordEntityName || room.roomTypeEnumId === "CrtPublic") return shares.businessesOf(me()).length > 0
    return rows(ROOM_MEMBER, {chatRoomId, leftDate: null}).some(
        ({userId}) => userId && userId !== ec.user.userId && shares.isFromElsewhere(userId)
    )
}
const rooms = {
    title: "The links into chat rooms",
    read({organizes, profile}) {
        const {roomLink} = ec.resource.script("component://framework/service/org/moqui/ui/CommsLinks.js")
        // a link takes people while who made it looks after its room
        const kept = rows(ROOM_MEMBER, {userId: ec.user.userId, leftDate: null})
            .filter(row => ["CmrOwner", "CmrModerator"].includes(row.roleEnumId))
            .map(row => row.chatRoomId)
        const ours = organizes ? profile.chatRoomId : null
        const having = kept.length
            ? unique(rowsIn(ROOM_LINK, "chatRoomId", kept, {revokedDate: null}).map(row => row.chatRoomId))
            : []
        const linksOf = chatRoomId => {
            const name = one(ROOM, {chatRoomId})?.roomName || L("Chat room")
            const url = roomLink(chatRoomId)
            return Array.from(probe(INVITES + "find#InviteLinks", {chatRoomId}).linkList || [], link => ({
                shareKey: "room:" + link.chatInviteLinkId,
                typeText: L("Link into a chat room"),
                name,
                whereText: link.label,
                withText: L("Anyone with an account here who has the link"),
                byUserId: link.createdByUserId,
                untilDate: link.expireDate,
                url,
                canEnd: true
            }))
        }
        return {
            own: having
                .filter(id => id !== ours && !isOfWork(id))
                .flatMap(linksOf)
                .filter(row => row.byUserId === ec.user.userId),
            ofHousehold: having.includes(ours) ? linksOf(ours) : [],
            notes:
                ours && !kept.includes(ours)
                    ? [L("Links into the household's chat room are not listed while you do not look after it.")]
                    : []
        }
    },
    end: ([chatInviteLinkId]) => call(INVITES + "revoke#InviteLink", {chatInviteLinkId})
}
const locations = {
    title: "The links to live locations",
    read: () => ({
        own: Array.from(probe(LOCATIONS + "find#MyShares").shareList || []).flatMap(share =>
            Array.from(share.audienceList)
                .filter(entry => entry.hasLink && !entry.revoked)
                .map(entry => ({
                    shareKey: "location:" + share.shareId + ":" + entry.audienceSeqId,
                    typeText: L("Link to a live location"),
                    name: share.label || L("Where I am"),
                    withText: byLink(false),
                    byUserId: ec.user.userId,
                    untilDate: share.thruDate,
                    canEnd: true
                }))
        ),
        ofHousehold: []
    }),
    end: ([shareId, audienceSeqId]) => call(LOCATIONS + "revoke#Audience", {shareId, audienceSeqId})
}
const calendars = {
    title: "The calendars",
    read({id, organizes, isOutside}) {
        const {calendarList} = probe(CALENDARS + "get#UserCalendars", {ensureDefault: false})
        const isOurs = row => organizes && row.ownerPartyId === id && row.permissionEnumId === "CalpManage"
        const asked = Array.from(calendarList || []).filter(
            row => (row.isOwner || isOurs(row)) && (row.hasPublishLink || row.shareCount > 0)
        )
        if (!asked.length) return {own: [], ofHousehold: []}
        const byId = new Map(asked.map(row => [row.calendarId, row]))
        const url = routes().page("page.calendars")?.url || null
        const list = rowsIn(CALENDAR_SHARE, "calendarId", Array.from(byId.keys()))
            .filter(share => active(share))
            .map(share => {
                const {userId, userGroupId, partyId, calendarId} = share
                const row = byId.get(calendarId)
                const isNamed = !!(userId || userGroupId || partyId)
                if (isNamed ? !isOutside(share) : !share.publishToken || !row.hasPublishLink) return null
                return {
                    shareKey: "calendar:" + calendarId + ":" + share.calendarShareId,
                    isLink: !isNamed,
                    typeText: L(isNamed ? "Calendar" : "Link to a calendar"),
                    name: row.calendarName,
                    withText: isNamed ? withName(share) : byLink(!!share.passwordHash),
                    untilDate: ms(share.thruDate),
                    url,
                    canEnd: true,
                    isOurs: isOurs(row)
                }
            })
            .filter(Boolean)
        const side = ours => list.filter(row => row.isOurs === ours).map(({isOurs: ignored, ...row}) => row)
        return {own: side(false), ofHousehold: side(true)}
    },
    end: ([calendarId, calendarShareId]) => call(CALENDARS + "unshare#Calendar", {calendarId, calendarShareId})
}
// Of a household's own libraries nobody has anything who has no place there
const mediaShares = isByName => {
    const people = ec.resource.script("component://mr-mantle/service/mantle/media/MediaPeople.js")
    return isByName ? people.named : people.outside
}
const media = {
    title: "Media",
    read: ({isOutside, isByName}) => ({
        own: mediaShares(isByName)(isOutside).map(({share, untilDay, typeText, name, whereText}) => ({
            shareKey: "media:" + share.mediaShareId,
            typeText,
            name,
            whereText,
            withText: withName(share),
            byUserId: share.createdByUserId,
            untilDate: ms(share.thruDate),
            untilDay,
            canEnd: true
        })),
        ofHousehold: []
    }),
    end: ([mediaShareId]) => call("mantle.media.MediaAccessServices.end#MediaShare", {mediaShareId})
}
const KINDS = {file: files, call: calls, room: rooms, location: locations, calendar: calendars, media}

// ===== the services =====
const NONE = {own: [], ofHousehold: [], notes: []}
function read(kind, asked) {
    try {
        return {...NONE, ...kind.read(asked)}
    } catch (error) {
        ec.logger.error(kind.title + " shared from household " + asked.id + " were not read: " + (error?.message || error))
        return {...NONE, notes: [says("${what} could not be read. Others may be missing here.", {what: L(kind.title)})]}
    }
}
// find#OutsideShares
function outside({organizationPartyId}, kinds = KINDS) {
    const asked = asking(organizationPartyId)
    const found = Object.values(kinds).map(kind => read(kind, asked))
    const names = new Map()
    const nameOf = userId => {
        if (!names.has(userId)) names.set(userId, userName(userId))
        return names.get(userId)
    }
    // who made it, where that is somebody else
    const shown = ({byUserId, isLink: ignored, ...row}) => ({
        whereText: null,
        endText: null,
        url: null,
        ...row,
        byName: byUserId && byUserId !== ec.user.userId ? nameOf(byUserId) : null
    })
    return {
        organizes: asked.organizes,
        ownList: found.flatMap(each => each.own).map(shown),
        householdList: found.flatMap(each => each.ofHousehold).map(shown),
        noteList: [
            ...found.flatMap(each => each.notes),
            ...(shares.businessesOf(me()).length ? [L("What you share at work may not be listed here.")] : [])
        ]
    }
}
// end#OutsideShare: one that the list has, by the service that owns it
function endOne({organizationPartyId, shareKey}) {
    const asked = asking(organizationPartyId)
    const key = text(shareKey)
    const [name, ...ids] = key.split(":")
    const kind = Object.hasOwn(KINDS, name) ? KINDS[name] : null
    const {own, ofHousehold} = kind ? kind.read(asked) : NONE
    const row = own.concat(ofHousehold).find(each => each.shareKey === key)
    if (!row) denied("RECORD_UNAVAILABLE", "That is not available")
    if (!row.canEnd) denied("PERMISSION_DENIED", "Who made it ends it")
    kind.end(ids)
}

// ===== what is shared with one person by name =====
// It stays as somebody leaves a household, for the two of them, so it is listed whatever household the user is in, and in none: their own files, calendars and Media
const NAMED = ["file", "calendar", "media"]
const byName = () => ({
    isByName: true,
    id: null,
    organizes: false,
    profile: {},
    isOutside: ({userId, partyId}) => !!(userId || partyId) && userId !== ec.user.userId && !households.isHousehold(partyId)
})
const namedOf = ({own}) => own.filter(row => !row.isLink && row.canEnd)
// find#NamedShares
function named(parameters, kinds = KINDS) {
    const found = NAMED.map(kind => read(kinds[kind], byName()))
    return {
        namedList: found
            .flatMap(namedOf)
            .map(({shareKey, typeText, name, withText, untilDate}) => ({shareKey, typeText, name, withText, untilDate})),
        noteList: [
            ...found.flatMap(each => each.notes),
            ...(shares.businessesOf(me()).length ? [L("What you share at work may not be listed here.")] : [])
        ]
    }
}
// end#NamedShare
function endNamed({shareKey}) {
    const [name, ...ids] = text(shareKey).split(":")
    const kind = NAMED.includes(name) ? KINDS[name] : null
    if (!kind || !namedOf(kind.read(byName())).some(row => row.shareKey === text(shareKey)))
        denied("RECORD_UNAVAILABLE", "That is not available")
    kind.end(ids)
}

;({outside, endOne, named, endNamed, asking, isOfWork, KINDS})
