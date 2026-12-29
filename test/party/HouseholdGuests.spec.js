// What a guest of a household is invited to, and what ends with their place (service/mantle/party/HouseholdInvited.js, HouseholdThings.js;
// mr-home plan/design-core-apps.md §4.3, §4.6, §13.3). Bob Jones organizes Jones Household with Carol Jones; Erin organizes Smith Household,
// which keeps the sign-in of the child Sam. Gus is a relative from outside, Nan makes her account by the link, and Walt works with Bob at Bob Jones Consulting.
// Run: ./moq test mr-mantle --spec HouseholdGuests
const prefix = "HHG"
const [HOME, OTHER_HOME, WORKS] = [prefix + "_HOME", prefix + "_HOME2", prefix + "_WORKS"]
const INVITES = "mantle.party.HouseholdInvitationServices."
const FILES = "org.moqui.resource.FileServices."
const CHAT = "org.moqui.chat.ChatServices."
const WORK = "mantle.work.effort.WorkEffort"
const PASSWORD = "Lantern-quartz-41!"
const Household = () => ec.resource.script("component://mr-mantle/service/mantle/party/Household.js")
const {id, system, make, organization, person, as, grant} = ec.resource
    .script("component://mr-mantle/test/party/HouseholdFixture.js")
    .fixture({prefix, artifact: "mantle.spec.HouseholdGuests", call, login})
const rows = (entity, conditions) =>
    Array.from(ec.entity.find(entity).condition(conditions).useCache(false).disableAuthz().list())
const open = list => list.filter(row => row.thruDate == null)
const profile = () => rows("mantle.party.HouseholdProfile", {organizationPartyId: HOME})[0]
const things = {}

function answered(action) {
    try {
        const out = action() || {}
        return ec.message.hasError() ? {error: ec.message.getErrorsString()} : out
    } catch (error) {
        return {error: String(error.message)}
    } finally {
        ec.message.clearErrors()
    }
}
// a service as the user in the household's request, just signed in: its answer, or {error}
const by = (name, service, parameters = {}, home = HOME) =>
    as(name, home, () => {
        signedInAgo(0)
        return answered(() => call(service, parameters))
    })
// as who has the link, signed in or not: no grant lets them in
function holder(name, service, parameters) {
    if (name) login(id(name))
    else logout()
    const out = answered(() =>
        ec.service
            .sync()
            .name(INVITES + service)
            .parameters(parameters)
            .call()
    )
    login("john.doe")
    return out
}
const joins = (name, home, kind, bundle, managesSignIn = false) =>
    Household().join({
        organizationPartyId: home,
        partyId: id(name),
        memberKindEnumId: "Hmk" + kind,
        householdBundleId: prefix + "_" + bundle,
        managesSignIn
    }).householdMemberId
const invite = (name, firstName, thingKeys, more = {}) =>
    by(name, INVITES + "invite#Person", {
        organizationPartyId: HOME,
        firstName,
        lastName: "Jones",
        memberKindEnumId: "HmkGuest",
        householdBundleId: prefix + "_GUEST",
        thingList: thingKeys.map(thingKey => ({thingKey, mayEdit: more.mayEdit})),
        ...more
    })
// an invitation with its link: {householdInvitationId, token}
function invited(name, firstName, thingKeys, more) {
    const made = invite(name, firstName, thingKeys, more)
    if (made.error) throw new Error(made.error)
    const {householdInvitationId} = made
    const {invitationUrl, error} = by(name, INVITES + "reveal#Link", {householdInvitationId, baseUrl: "https://home.example.com"})
    if (error) throw new Error(error)
    return {householdInvitationId, token: invitationUrl.split("/h/")[1]}
}
const placeOf = (name, home = HOME) =>
    open(rows("mantle.party.HouseholdMember", {organizationPartyId: home, partyId: id(name)}))[0]
const givenOf = householdInvitationId =>
    rows("mantle.party.HouseholdInvitationShare", {householdInvitationId}).filter(row => row.givenDate != null).length
// What somebody has of the things, by their own rows, a letter for each: room, folder, drive, calendar, event, task
function has(name) {
    const userId = id(name)
    const partyId = rows("moqui.security.UserAccount", {userId})[0].partyId
    const on = workEffortId => open(rows(WORK + "Party", {workEffortId, partyId})).length
    return [
        ["R", rows("moqui.chat.ChatRoomMember", {chatRoomId: things.room, userId, leftDate: null}).length],
        ["F", rows("moqui.resource.ResourceShare", {driveId: things.files, userId, revokedDate: null}).length],
        ["D", open(rows("moqui.resource.ResourceDriveMember", {driveId: things.drive, userId})).length],
        ["C", open(rows("mantle.work.calendar.CalendarShare", {calendarId: things.calendar, userId})).length],
        ["E", on(things.event)],
        ["T", on(things.task)]
    ]
        .filter(([, count]) => count > 0)
        .map(([letter]) => letter)
        .join("")
}
const work = (type, workEffortName, values) =>
    make(WORK, {workEffortTypeEnumId: type, workEffortName, statusId: "WeInPlanning", ...values}).workEffortId
const day = 86400000
const event = (name, calendarId, ownerPartyId, start = Date.now() + 7 * day) => {
    const times = {estimatedStartDate: start, estimatedCompletionDate: start + 3600000}
    const workEffortId = work("WetEvent", name, {ownerPartyId, ...times})
    make("mantle.work.calendar.CalendarWorkEffort", {calendarId, workEffortId})
    return workEffortId
}
const calendar = (calendarName, ownerPartyId) =>
    make("mantle.work.calendar.Calendar", {calendarName, ownerPartyId, calendarKindEnumId: "CalkPersonal", isDefault: "N"})
        .calendarId
const keys = () => [
    "room:" + things.room,
    "drive:" + things.files + ":Trip",
    "drive:" + things.drive,
    "calendar:" + things.calendar,
    "event:" + things.event,
    "task:" + things.task
]

spec({
    stepwise: true,
    setupSpec() {
        system(() => {
            organization(HOME, "Jones Household", true)
            organization(OTHER_HOME, "Smith Household", true)
            organization(WORKS, "Bob Jones Consulting", false)
            for (const home of [HOME, OTHER_HOME]) make("mantle.party.HouseholdProfile", {organizationPartyId: home})
            make("moqui.security.UserGroup", {userGroupId: prefix + "_USERS", description: "Household guests users"})
            grant(prefix, prefix + "_USERS", ["MANTLE_USER_ORG"])
            const bundle = (name, kind, permissions) => {
                const householdBundleId = prefix + "_" + name
                make("mantle.party.HouseholdBundle", {householdBundleId, memberKindEnumId: "Hmk" + kind, description: name})
                for (const permission of permissions)
                    make("mantle.party.HouseholdBundlePermission", {
                        householdBundleId,
                        userPermissionId: "HOUSEHOLD_" + permission
                    })
            }
            bundle("ORGANIZER", "Member", ["VIEW", "MEMBER_MANAGE", "ACCESS_MANAGE", "GUEST_INVITE"])
            bundle("MEMBER", "Member", ["VIEW", "GUEST_INVITE"])
            bundle("CHILD", "Child", ["VIEW"])
            bundle("GUEST", "Guest", [])
            for (const name of ["BOB", "CAROL"]) person(name, HOME, name === "BOB" ? [WORKS] : [])
            for (const name of ["ERIN", "SAM"]) person(name, OTHER_HOME, [])
            person("GUS", "_NA_", [])
            person("WALT", WORKS, [WORKS])
            joins("BOB", HOME, "Member", "ORGANIZER")
            joins("CAROL", HOME, "Member", "MEMBER")
            joins("ERIN", OTHER_HOME, "Member", "ORGANIZER")
            joins("SAM", OTHER_HOME, "Child", "CHILD", true)
        })
        const {isComplete, error} = by("BOB", "mantle.party.HouseholdServices.make#SharedThings", {organizationPartyId: HOME})
        if (!isComplete) throw new Error(error || "The household's things were not made")
        // of Bob: his files with a folder, a shared drive, a room and a calendar; of the household: an event and a task
        Object.assign(
            things,
            as("BOB", HOME, () => {
                const files = call(FILES + "ensure#PersonalDrive").driveId
                call(FILES + "create#Folder", {driveId: files, name: "Trip"})
                const room = call(CHAT + "create#Room", {roomTypeEnumId: "CrtPrivate", roomName: "Trip plans"}).chatRoomId
                return {files, room, drive: call(FILES + "create#Drive", {driveName: "Pictures"}).driveId}
            }),
            system(() => ({
                calendar: calendar("Trips", id("BOB")),
                event: event("Reunion", profile().calendarId, id("BOB")),
                task: work("WetTask", "Bring the tent", {ownerPartyId: HOME, organizationPartyId: HOME})
            }))
        )
    }
})

feature("who invites a guest finds what is theirs or theirs to manage, and names nothing else", {
    when() {
        const found = (name, term = "", home = HOME) => {
            const {thingList, error} = by(name, INVITES + "find#InvitationThings", {organizationPartyId: HOME, term}, home)
            return (
                error ||
                Array.from(thingList, row => row.name.replace(/,.*/, ""))
                    .sort()
                    .join()
            )
        }
        const refused = keys().map(key => invite("CAROL", "Gus", [key]).error?.includes("THING_UNAVAILABLE") || false)
        const {driveId} = profile()
        return {
            bob: found("BOB"),
            trip: found("BOB", "trip"),
            carol: found("CAROL"),
            erin: found("ERIN", "", OTHER_HOME),
            refused,
            whole: invite("BOB", "Gus", ["drive:" + driveId]).error || "",
            bogus: ["room:NONE", "drive:" + things.files + ":Nowhere", "note:1", ""].every(
                key => invite("BOB", "Gus", [key]).error
            ),
            member:
                invite("BOB", "Max", keys(), {memberKindEnumId: "HmkMember", householdBundleId: prefix + "_MEMBER"}).error || ""
        }
    },
    then(it) {
        // the household's room and calendar are his to manage, and its files as folders alone
        it.bob == "Bring the tent,Household,Household,Pictures,Reunion,Trip,Trip plans,Trips"
        it.trip == "Trip,Trip plans,Trips"
        // a member changes the household's events and tasks, and has none of what is Bob's
        it.carol == "Bring the tent,Reunion"
        it.erin.includes("RECORD_UNAVAILABLE")
        it.refused.join() == "true,true,true,true,false,false"
        it.whole.includes("THING_UNAVAILABLE")
        it.bogus == true
        it.member.includes("GUEST_REQUIRED")
    }
})

feature("a guest who accepts has each thing they were invited to, as who invited gives it, and nothing else of the household", {
    when() {
        const {householdInvitationId, token} = invited("BOB", "Gus", keys())
        const summary = holder(null, "get#InvitationSummary", {token})
        const before = has("GUS")
        const accepted = holder("GUS", "accept#Invitation", {token})
        const {driveId, calendarId, contactBookId, wikiSpaceId, chatRoomId, audienceUserGroupId} = profile()
        const userId = id("GUS")
        const reads = (path, driveId) =>
            as("GUS", HOME, () => answered(() => call(FILES + "get#DriveAccess", {driveId, path})).level)
        return {
            listed: Array.from(summary.thingList, row => row.typeText + ": " + row.name.replace(/,.*/, "")).join(),
            before,
            accepted: accepted.step,
            has: has("GUS"),
            given: givenOf(householdInvitationId),
            isAsked: rows(WORK + "Party", {workEffortId: things.event, partyId: userId})[0].invitationSentDate != null,
            sharedBy: rows("moqui.resource.ResourceShare", {driveId: things.files, userId})[0].createdByUserId,
            level: [reads("Trip", things.files), reads("Other", things.files), reads("", driveId)].join(),
            household: [
                ["moqui.resource.ResourceDriveMember", {driveId, userId}],
                ["mantle.work.calendar.CalendarShare", {calendarId, userId}],
                ["mantle.party.contact.ContactBookShare", {contactBookId, userId}],
                ["moqui.resource.wiki.WikiSpaceUser", {wikiSpaceId, userId}],
                ["moqui.chat.ChatRoomMember", {chatRoomId, userId}],
                ["moqui.security.UserGroupMember", {userGroupId: audienceUserGroupId, userId}]
            ].filter(([entity, key]) => rows(entity, key).length).length
        }
    },
    then(it) {
        it.listed == "Chat room: Trip plans,Folder: Trip,Drive: Pictures,Calendar: Trips,Event: Reunion,Task: Bring the tent"
        it.before == ""
        it.accepted == "done"
        it.has == "RFDCET"
        it.given == 6
        // an attendee who is told of it and asked to answer
        it.isAsked == true
        it.sharedBy == id("BOB")
        it.level == "1,0,0"
        it.household == 0
    }
})

feature("what is no longer of who invited is not given, and the guest is in and has the rest", {
    when() {
        const lake = as(
            "BOB",
            HOME,
            () => call(CHAT + "create#Room", {roomTypeEnumId: "CrtPrivate", roomName: "Lake"}).chatRoomId
        )
        const {householdInvitationId, token} = invited("BOB", "Nan", ["room:" + lake, "calendar:" + things.calendar], {
            mayEdit: true
        })
        const {chatActorId} = rows("moqui.chat.ChatRoomMember", {chatRoomId: lake, userId: id("BOB")})[0]
        system(() => call("update#moqui.chat.ChatRoomMember", {chatRoomId: lake, chatActorId, roleEnumId: "CmrMember"}))
        const listed = Array.from(
            holder(null, "get#InvitationSummary", {token}).thingList,
            row => row.name + (row.mayEdit ? "+" : "")
        )
        const username = id("NAN")
        const {step} = holder(null, "accept#Invitation", {token, username, newPassword: PASSWORD, newPasswordVerify: PASSWORD})
        const {userId} = rows("moqui.security.UserAccount", {username})[0]
        const list = Array.from(
            by("BOB", INVITES + "find#Invitations", {organizationPartyId: HOME, includeEnded: true}).invitationList
        ).find(row => row.householdInvitationId === householdInvitationId).thingList
        return {
            listed: listed.join(),
            step,
            inRoom: rows("moqui.chat.ChatRoomMember", {chatRoomId: lake, userId}).length,
            calendar: open(rows("mantle.work.calendar.CalendarShare", {calendarId: things.calendar, userId}))[0]
                ?.permissionEnumId,
            shown: Array.from(list, row => row.name + ": " + row.isGiven).join()
        }
    },
    then(it) {
        it.listed == "Trips+"
        it.step == "done"
        it.inRoom == 0
        it.calendar == "CalpEdit"
        it.shown == "Something of BOB Household mode: false,Trips: true"
    }
})

feature("a child of another household has the things once their own household agrees", {
    when() {
        const {householdInvitationId, token} = invited("BOB", "Sam", ["event:" + things.event])
        const {step} = holder("SAM", "accept#Invitation", {token})
        const waiting = has("SAM")
        const {error} = by(
            "ERIN",
            INVITES + "confirm#Invitation",
            {organizationPartyId: OTHER_HOME, householdInvitationId, agree: true},
            OTHER_HOME
        )
        return {step, waiting, error: error || "", after: has("SAM")}
    },
    then(it) {
        it.step == "confirming"
        it.waiting == ""
        it.error == ""
        it.after == "E"
    }
})

// What the household ends for a guest beside the things they were invited to: a location share with them and one of theirs
function sharesPlace(name, whom) {
    const locationShareId = prefix + "_" + name + "_" + whom
    const write = (entity, values) =>
        ec.entity
            .makeValue(entity)
            .setAll({locationShareId, fromDate: Date.now(), ...values})
            .create()
    write("moqui.maps.LocationShare", {ownerUserId: id(name), thruDate: Date.now() + day})
    write("moqui.maps.LocationShareAudience", {audienceSeqId: "01", audienceTypeEnumId: "LsaUser", userId: id(whom)})
    return locationShareId
}
const endOf = name =>
    by("BOB", "mantle.party.HouseholdServices.end#Member", {
        organizationPartyId: HOME,
        householdMemberId: placeOf(name).householdMemberId,
        endReason: "The reunion is over"
    }).error || ""

feature(
    "with a guest's place end their rooms, events, tasks, files, calendars and places, but not what somebody they work with gave them",
    {
        when() {
            const {token} = invited("BOB", "Walt", keys())
            holder("WALT", "accept#Invitation", {token})
            const before = has("WALT")
            const own = system(() => {
                // a room of their own that Bob is in, an event of Bob's past, one of Gus's own, and the invitation in a calendar of Gus's
                const room = make("moqui.chat.ChatRoom", {
                    roomTypeEnumId: "CrtPrivate",
                    roomName: "Fishing",
                    createdDate: 0
                }).chatRoomId
                for (const name of ["GUS", "BOB"])
                    make("moqui.chat.ChatRoomMember", {
                        chatRoomId: room,
                        chatActorId: id(name),
                        userId: id(name),
                        roleEnumId: "CmrOwner",
                        joinedDate: 0,
                        addedByUserId: id("GUS")
                    })
                // and one that Bob took them into, archived since
                const old = make("moqui.chat.ChatRoom", {
                    roomTypeEnumId: "CrtPrivate",
                    roomName: "Last year",
                    createdDate: 0,
                    archivedDate: 0
                })
                for (const name of ["GUS", "BOB"])
                    make("moqui.chat.ChatRoomMember", {
                        chatRoomId: old.chatRoomId,
                        chatActorId: id(name),
                        userId: id(name),
                        roleEnumId: "CmrMember",
                        joinedDate: 0,
                        addedByUserId: id("BOB")
                    })
                const gusCalendar = calendar("Mine", id("GUS"))
                const picnic = event("Picnic", things.calendar, id("BOB"), Date.now() - 7 * day)
                const birthday = event("Birthday", gusCalendar, id("GUS"))
                for (const [workEffortId, name] of [
                    [picnic, "GUS"],
                    [picnic, "WALT"],
                    [birthday, "GUS"]
                ])
                    make(WORK + "Party", {workEffortId, partyId: id(name), roleTypeId: "Assignee", fromDate: 0})
                make("mantle.work.calendar.CalendarWorkEffort", {
                    calendarId: gusCalendar,
                    workEffortId: things.event,
                    viewOnly: "Y"
                })
                return {room, old: old.chatRoomId, picnic, birthday, gusCalendar}
            })
            const shares = system(() => [sharesPlace("BOB", "GUS"), sharesPlace("GUS", "BOB"), sharesPlace("BOB", "WALT")])
            const errors = endOf("GUS") + endOf("WALT")
            const on = (workEffortId, name = "GUS") => open(rows(WORK + "Party", {workEffortId, partyId: id(name)})).length
            const isLive = locationShareId =>
                rows("moqui.maps.LocationShareAudience", {locationShareId, revokedDate: null}).length
            // the shares end once the leaving commits, on another thread (registerOnCommit)
            for (let tries = 0; tries < 100 && isLive(shares[0]) + isLive(shares[1]) > 0; tries++) sleep(20)
            return {
                before,
                errors,
                gus: has("GUS"),
                walt: has("WALT"),
                own: [
                    rows("moqui.chat.ChatRoomMember", {chatRoomId: own.room, userId: id("GUS"), leftDate: null}).length,
                    rows("moqui.chat.ChatRoomMember", {chatRoomId: own.old, userId: id("GUS"), leftDate: null}).length,
                    on(own.picnic),
                    on(own.picnic, "WALT"),
                    on(own.birthday),
                    rows("mantle.work.calendar.CalendarWorkEffort", {calendarId: own.gusCalendar}).length
                ].join(),
                live: shares.map(isLive).join()
            }
        },
        then(it) {
            it.before == "RFDCET"
            it.errors == ""
            it.gus == ""
            // Walt works with Bob: what Bob gave him stays, and the household's own event and task do not
            it.walt == "RFDC"
            it.own == "1,0,0,1,1,1"
            it.live == "0,0,1"
        }
    }
)

feature("a guest's place with a last day ends by itself after it, with all of the same", {
    when() {
        const dayText = days => ec.l10n.format(new Date(Date.now() + days * day), "yyyy-MM-dd")
        const refused = [
            invite("BOB", "Gus", [], {untilDay: "2020-01-01"}).error,
            invite("BOB", "Max", [], {untilDay: dayText(3), memberKindEnumId: "HmkMember", householdBundleId: prefix + "_MEMBER"})
                .error
        ].join()
        // the room has Walt in it, who is no longer of the household, so it is not theirs to invite to
        const room = invite("BOB", "Gus", keys().slice(0, 1)).error || ""
        const {token} = invited("BOB", "Gus", keys().slice(1), {untilDay: dayText(3)})
        const {untilDay} = holder(null, "get#InvitationSummary", {token})
        holder("GUS", "accept#Invitation", {token})
        const place = placeOf("GUS")
        const other = invited("BOB", "Nan", [], {untilDay: dayText(3)})
        const {householdInvitationId} = other
        system(() => call("update#mantle.party.HouseholdInvitation", {householdInvitationId, untilDate: Date.now() - 1000}))
        const unused = holder(null, "get#InvitationSummary", {token: other.token}).step
        const ends = () => (logout(), ec.service.sync().name("mantle.party.HouseholdServices.end#PastGuests").call().endedCount)
        const early = ends()
        login("john.doe")
        const during = has("GUS")
        system(() =>
            call("update#mantle.party.HouseholdMember", {
                householdMemberId: place.householdMemberId,
                untilDate: Date.now() - 1000
            })
        )
        const late = ends()
        login("john.doe")
        const notices = rows("moqui.security.user.NotificationMessage", {topic: "HouseholdAccessChanged"}).filter(row =>
            String(row.titleText).startsWith("Your time as a guest")
        )
        return {
            refused,
            room,
            isDay: untilDay === dayText(3),
            place,
            unused,
            early,
            during,
            late,
            after: has("GUS"),
            isThere: !!placeOf("GUS"),
            told: notices.length
        }
    },
    then(it) {
        it.refused.includes("DATE_INVALID") && it.refused.includes("GUEST_REQUIRED")
        it.room.includes("THING_UNAVAILABLE")
        it.isDay == true
        Number(it.place.untilDate) > Date.now() + 2 * day
        // a link that nobody used by the last day gives nothing any more
        it.unused == "spent"
        it.early == 0
        it.during == "FDCET"
        it.late == 1
        it.after == ""
        it.isThere == false
        it.told == 1
    }
})
