// What a household shares outside, and what its guests reach (service/mantle/party/HouseholdOutside.js, HouseholdGuests.js; mr-home
// plan/design-core-apps.md §4.2, §4.7, §13.3). Bob Jones organizes Jones Household, Carol Jones lives there, Sam is a child, Gus a guest; Walt works with
// Bob at Bob Jones Consulting.
// Run: ./moq test mr-mantle --spec HouseholdOutside
const prefix = "HHO"
const [HOME, OTHER_HOME, WORKS] = [prefix + "_HOME", prefix + "_HOME2", prefix + "_WORKS"]
const OUTSIDE = "mantle.party.HouseholdOutsideServices."
const FILES = "org.moqui.resource.FileServices."
const CHAT = "org.moqui.chat.ChatServices."
const INVITES = "org.moqui.chat.ChatInviteServices."
const CALLS = "org.moqui.call.CallServices."
const CALENDARS = "mantle.work.CalendarServices."
const BOOKS = "mantle.party.ContactBookServices."
const LOCATIONS = "org.moqui.maps.LocationServices."
const WORK = "mantle.work.effort.WorkEffort"
const Household = () => ec.resource.script("component://mr-mantle/service/mantle/party/Household.js")
const {id, system, make, organization, person, as, grant} = ec.resource
    .script("component://mr-mantle/test/party/HouseholdFixture.js")
    .fixture({prefix, artifact: "mantle.spec.HouseholdOutside", call, login})
const rows = (entity, conditions) =>
    Array.from(ec.entity.find(entity).condition(conditions).useCache(false).disableAuthz().list())
const day = 86400000
const dayText = days => ec.l10n.format(new Date(Date.now() + days * day), "yyyy-MM-dd")
const things = {}
const members = {}

// a service as the user in a household's request, or a business's (home undefined): its answer, or {error}
const by = (name, service, parameters = {}, {home = HOME, minutes = 0} = {}) =>
    as(name, home || undefined, () => {
        signedInAgo(minutes)
        try {
            const out = call(service, parameters) || {}
            return ec.message.hasError() ? {error: ec.message.getErrorsString()} : out
        } catch (error) {
            return {error: String(error.message)}
        } finally {
            ec.message.clearErrors()
        }
    })
const done = (name, service, parameters, options) => {
    const out = by(name, service, parameters, options)
    if (out.error) throw new Error(name + " " + service + ": " + out.error)
    return out
}
const shares = (name, options) => by(name, OUTSIDE + "find#OutsideShares", {organizationPartyId: HOME}, options)
const names = list =>
    Array.from(list || [], row => row.name)
        .sort()
        .join()
const keyOf = (list, name) => Array.from(list).find(row => row.name === name)?.shareKey
// the reason code of a refusal, "" for none
const reason = ({error}) => (error ? /[A-Z]+_[A-Z_]+/.exec(error)?.[0] || error : "")
const endShare = (name, shareKey) => reason(by(name, OUTSIDE + "end#OutsideShare", {organizationPartyId: HOME, shareKey}))
const guest = (name, options) => {
    const {guestList, error} = by(
        name,
        OUTSIDE + "find#GuestThings",
        {organizationPartyId: HOME, householdMemberId: members.GUS},
        options
    )
    return error ? {error} : guestList[0]
}
const endThing = (name, thingKey) =>
    reason(by(name, OUTSIDE + "end#GuestThing", {organizationPartyId: HOME, householdMemberId: members.GUS, thingKey}))
const thingsText = found =>
    Array.from(found.thingList || [], row => row.typeText + ": " + row.name + (row.canEnd ? "" : "="))
        .sort()
        .join()

// a folder of a drive that a link opens
function linkedFolder(name, driveId, folder, options) {
    done(name, FILES + "create#Folder", {driveId, name: folder}, options)
    done(name, FILES + "share#Resource", {driveId, path: folder, isLink: "Y"}, options)
}
const room = (name, roomName) => done(name, CHAT + "create#Room", {roomTypeEnumId: "CrtPrivate", roomName}).chatRoomId
// a room made the room of a task or an event, by its id
const ofRecord = (chatRoomId, recordId) =>
    system(() => call("update#moqui.chat.ChatRoom", {chatRoomId, recordEntityName: WORK, recordId}))
const calendar = (name, calendarName, options) => done(name, CALENDARS + "create#Calendar", {calendarName}, options).calendarId
const event = (name, workEffortName, calendarId) => {
    const estimatedStartDate = Date.now() + 7 * day
    const estimatedCompletionDate = estimatedStartDate + 3600000
    return done(name, "mantle.work.EventServices.create#Event", {
        workEffortName,
        calendarId,
        estimatedStartDate,
        estimatedCompletionDate
    }).workEffortId
}

spec({
    stepwise: true,
    setupSpec() {
        system(() => {
            organization(HOME, "Jones Household", true)
            organization(OTHER_HOME, "Smith Household", true)
            organization(WORKS, "Bob Jones Consulting", false)
            make("mantle.party.HouseholdProfile", {organizationPartyId: HOME})
            make("moqui.security.UserGroup", {userGroupId: prefix + "_USERS", description: "Household outside users"})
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
            bundle("ORGANIZER", "Member", ["VIEW", "MEMBER_MANAGE", "ACCESS_MANAGE", "GUEST_INVITE", "LINK_SHARE"])
            bundle("MEMBER", "Member", ["VIEW", "GUEST_INVITE", "LINK_SHARE"])
            bundle("CHILD", "Child", ["VIEW"])
            bundle("GUEST", "Guest", [])
            person("BOB", HOME, [WORKS])
            person("CAROL", HOME, [])
            person("SAM", HOME, [])
            person("GUS", "_NA_", [])
            person("WALT", WORKS, [WORKS])
            for (const [name, kind, start] of [
                ["BOB", "Member", "ORGANIZER"],
                ["CAROL", "Member", "MEMBER"],
                ["SAM", "Child", "CHILD"],
                ["GUS", "Guest", "GUEST"]
            ])
                members[name] = Household().join({
                    organizationPartyId: HOME,
                    partyId: id(name),
                    memberKindEnumId: "Hmk" + kind,
                    householdBundleId: prefix + "_" + start
                }).householdMemberId
        })
        const {isComplete} = done("BOB", "mantle.party.HouseholdServices.make#SharedThings", {organizationPartyId: HOME})
        if (!isComplete) throw new Error("The household's things were not made")
        Object.assign(things, rows("mantle.party.HouseholdProfile", {organizationPartyId: HOME})[0].getMap())
        // of each of the two: a folder, a room, a calendar, a call and a live location that a link opens
        const thruDate = new Date(Date.now() + 3600000)
        for (const name of ["BOB", "CAROL"]) {
            const own = {drive: done(name, FILES + "ensure#PersonalDrive").driveId}
            linkedFolder(name, own.drive, name + " folder")
            own.room = room(name, name + " room")
            done(name, INVITES + "create#InviteLink", {chatRoomId: own.room})
            own.calendar = calendar(name, name + " calendar")
            done(name, CALENDARS + "share#Calendar", {calendarId: own.calendar, publish: true})
            done(name, CALLS + "create#CallLink", {name: name + " call"})
            done(name, LOCATIONS + "create#Share", {
                audienceList: [{audienceTypeEnumId: "LsaLink"}],
                thruDate,
                label: name + " place"
            })
            things[name] = own
        }
        // and of the household
        linkedFolder("BOB", things.driveId, "Home folder")
        done("BOB", CALENDARS + "share#Calendar", {calendarId: things.calendarId, publish: true})
        done("BOB", INVITES + "create#InviteLink", {chatRoomId: things.chatRoomId})
        done("CAROL", CALLS + "create#CallLink", {name: "Home call", chatRoomId: things.chatRoomId})
        // a call about an event of Carol's own, who works for no business
        const party = room("CAROL", "Birthday room")
        ofRecord(party, event("CAROL", "Birthday", things.CAROL.calendar))
        done("CAROL", CALLS + "create#CallLink", {name: "Birthday call", chatRoomId: party})
        // what Bob shares where Carol looks after it with him
        const both = done("BOB", FILES + "create#Drive", {driveName: "Garden"}).driveId
        done("BOB", FILES + "add#DriveMember", {driveId: both, userId: id("CAROL"), permissionEnumId: "RdpManage"})
        linkedFolder("BOB", both, "Garden folder")
        const garden = room("BOB", "Garden room")
        done("BOB", CHAT + "add#Member", {chatRoomId: garden, userId: id("CAROL"), roleEnumId: "CmrModerator"})
        done("BOB", INVITES + "create#InviteLink", {chatRoomId: garden})
        // what Bob shares at work, and a calendar of his own that he shows a colleague
        const atWork = {home: null}
        const {driveId} = done("BOB", FILES + "create#Drive", {driveName: "Bids"}, atWork)
        done("BOB", FILES + "add#DriveMember", {driveId, userId: id("WALT")}, atWork)
        linkedFolder("BOB", driveId, "Work folder", atWork)
        const {chatRoomId} = done("BOB", CHAT + "create#Room", {roomTypeEnumId: "CrtPrivate", roomName: "Work room"}, atWork)
        system(() => call(CHAT + "keep#RoomMember", {chatRoomId, userId: id("WALT"), roleEnumId: "CmrMember"}))
        done("BOB", INVITES + "create#InviteLink", {chatRoomId}, atWork)
        things.workRoom = chatRoomId
        things.hours = calendar("BOB", "Hours", atWork)
        done("BOB", CALENDARS + "share#Calendar", {calendarId: things.hours, userId: id("WALT")}, atWork)
    }
})

feature(
    "each has their own, and who organizes the household also what is the household's, and nothing of what another person shares",
    {
        when() {
            const [bob, carol, sam] = [shares("BOB"), shares("CAROL"), shares("SAM")]
            const call_ = Array.from(bob.householdList).find(row => row.name === "Home call")
            return {bob, carol, sam, call_, guest: shares("GUS").error || "", walt: shares("WALT", {home: null}).error || ""}
        },
        then({bob, carol, sam, call_, guest, walt}) {
            names(bob.ownList) == "BOB calendar,BOB call,BOB folder,BOB place,BOB room,Garden folder,Garden room,Hours"
            names(bob.householdList) == "Home call,Home folder,Household,Household"
            JSON.stringify(bob).includes("CAROL calendar") == false && JSON.stringify(bob).includes("CAROL folder") == false
            names(carol.ownList) == "Birthday call,CAROL calendar,CAROL call,CAROL folder,CAROL place,CAROL room,Home call"
            carol.organizes == false && carol.householdList.length == 0
            sam.ownList.length + sam.householdList.length + sam.noteList.length == 0
            bob.noteList.join() == "What you share at work may not be listed here."
            carol.noteList.length == 0
            // hers to end, and he reads who does
            call_.canEnd == false && call_.byName.includes("CAROL") && call_.endText.includes("CAROL")
            guest.includes("RECORD_UNAVAILABLE") == true
            walt.includes("RECORD_UNAVAILABLE") == true
        }
    }
)

feature("a business's request is told nothing of the household", {
    expect() {
        shares("BOB", {home: null}).error.includes("RECORD_UNAVAILABLE") == true
        guest("BOB", {home: null}).error.includes("RECORD_UNAVAILABLE") == true
    }
})

feature("a kind that cannot be read is named, and the others are there", {
    when() {
        // find#MyShares reads a share's own end: one without it is no share
        const broken = ec.resource.script("component://mr-mantle/service/mantle/party/HouseholdOutside.js")
        return {
            found: as("BOB", HOME, () =>
                broken.outside(
                    {organizationPartyId: HOME},
                    {...broken.KINDS, call: {title: "The links into calls", read: () => null.none}}
                )
            )
        }
    },
    then({found}) {
        names(found.ownList) == "BOB calendar,BOB folder,BOB place,BOB room,Garden folder,Garden room,Hours"
        found.noteList[0] == "The links into calls could not be read. Others may be missing here."
    }
})

feature("each row is ended by the service that owns it, and one of another person's is not there", {
    when() {
        const {ownList, householdList} = shares("BOB")
        const carol = shares("CAROL").ownList
        const refused = Array.from(carol).map(row => endShare("BOB", row.shareKey))
        const others = [
            endShare("CAROL", keyOf(householdList, "Home folder")),
            endShare(
                "BOB",
                "calendar:" +
                    things.calendarId +
                    ":" +
                    rows("mantle.work.calendar.CalendarShare", {calendarId: things.calendarId}).find(row => row.userGroupId)
                        .calendarShareId
            ),
            endShare("BOB", "note:1")
        ]
        const errors = Array.from(ownList)
            .concat(Array.from(householdList).filter(row => row.canEnd))
            .map(row => endShare("BOB", row.shareKey))
            .join("")
        const after = shares("BOB")
        return {
            refused,
            others,
            errors,
            own: names(after.ownList),
            household: names(after.householdList),
            carol: names(shares("CAROL").ownList)
        }
    },
    then(it) {
        // that into the household's room is there, and hers to end
        it.refused.sort()[0] == "PERMISSION_DENIED"
        it.refused.length == 7 && it.refused.slice(1).every(code => code === "RECORD_UNAVAILABLE")
        it.others.join() == "RECORD_UNAVAILABLE,RECORD_UNAVAILABLE,RECORD_UNAVAILABLE"
        it.errors == ""
        it.own == ""
        it.household == "Home call"
        it.carol == "Birthday call,CAROL calendar,CAROL call,CAROL folder,CAROL place,CAROL room,Home call"
    }
})

feature("what a guest reaches is told by the rows: to who organizes what is the household's, and to each what they gave", {
    when() {
        const userId = id("GUS")
        for (const name of ["BOB", "CAROL"]) {
            const own = things[name]
            done(name, FILES + "share#Resource", {driveId: own.drive, path: name + " folder", sharedWithUserId: userId})
            done(name, CALENDARS + "share#Calendar", {calendarId: own.calendar, userId})
            done(name, CHAT + "add#Member", {chatRoomId: own.room, userId})
            own.shared = done(name, FILES + "create#Drive", {driveName: name + " drive"}).driveId
            done(name, FILES + "add#DriveMember", {driveId: own.shared, userId, permissionEnumId: "RdpEdit"})
            const {contactBookId} = done(name, BOOKS + "create#ContactBook", {
                contactBookName: name + " book",
                visibilityEnumId: "CbvShared"
            })
            done(name, BOOKS + "share#ContactBook", {contactBookId, userId})
        }
        done("BOB", FILES + "share#Resource", {driveId: things.driveId, path: "Home folder", sharedWithUserId: userId})
        // and into rooms of Bob's work and of another household, which are not of this one
        const job = organizationPartyId => () =>
            make(WORK, {
                workEffortTypeEnumId: "WetTask",
                workEffortName: "Job",
                statusId: "WeInPlanning",
                ownerPartyId: organizationPartyId,
                organizationPartyId
            }).workEffortId
        const [jobRoom, fairRoom] = [room("BOB", "Job room"), room("CAROL", "Fair room")]
        ofRecord(jobRoom, system(job(WORKS)))
        ofRecord(fairRoom, system(job(OTHER_HOME)))
        for (const [name, chatRoomId] of [
            ["BOB", things.workRoom],
            ["BOB", jobRoom],
            ["CAROL", fairRoom]
        ])
            system(() => {
                call(CHAT + "keep#RoomMember", {chatRoomId, userId, roleEnumId: "CmrMember"})
                const [{chatActorId}] = rows("moqui.chat.ChatRoomMember", {chatRoomId, userId})
                call("update#moqui.chat.ChatRoomMember", {chatRoomId, chatActorId, addedByUserId: id(name)})
            })
        const task = system(
            () =>
                make(WORK, {
                    workEffortTypeEnumId: "WetTask",
                    workEffortName: "Bring the tent",
                    statusId: "WeInPlanning",
                    ownerPartyId: HOME,
                    organizationPartyId: HOME
                }).workEffortId
        )
        const reunion = event("BOB", "Reunion", things.calendarId)
        const lunch = event("CAROL", "Lunch", things.CAROL.calendar)
        const adds = (name, workEffortId) =>
            done(name, "mantle.work.WorkEffortServices.add#WorkEffortParty", {
                workEffortId,
                partyId: userId,
                roleTypeId: "Assignee"
            })
        adds("CAROL", reunion)
        adds("CAROL", lunch)
        adds("CAROL", task)
        return {
            bob: guest("BOB"),
            carol: guest("CAROL"),
            sam: guest("SAM"),
            self: guest("GUS").error || "",
            work: endThing("BOB", "room:" + things.workRoom + ":" + userId)
        }
    },
    then({bob, carol, sam, self, work}) {
        thingsText(bob) ==
            "Calendar: BOB calendar,Chat room: BOB room,Contact book: BOB book,Drive: BOB drive,Event: Reunion,Folder: BOB folder,Folder: Home folder,Task: Bring the tent"
        thingsText(carol) ==
            "Calendar: CAROL calendar,Chat room: CAROL room,Contact book: CAROL book,Drive: CAROL drive,Event: Lunch,Event: Reunion,Folder: CAROL folder,Task: Bring the tent"
        Array.from(bob.thingList).filter(row => row.mayEdit).length == 1
        // a child lives there too, and gave nothing
        sam.thingList.length == 0
        self.includes("RECORD_UNAVAILABLE") == true
        // nor is a room of work ended from here
        work == "RECORD_UNAVAILABLE"
    }
})

feature("each ends a thing they may know, one at a time, by the service that owns it", {
    when() {
        const [bob, carol] = [guest("BOB"), guest("CAROL")]
        const mine = Array.from(carol.thingList, row => row.thingKey)
        const known = new Set(Array.from(bob.thingList, row => row.thingKey))
        const refused = mine.filter(key => !known.has(key)).map(key => endThing("BOB", key))
        const sam = endThing("SAM", bob.thingList[0].thingKey)
        const first = endThing("BOB", bob.thingList[0].thingKey)
        const left = guest("BOB").thingList.length
        const errors = mine.map(key => endThing("CAROL", key)).join("")
        return {
            refused,
            sam,
            first,
            left,
            count: bob.thingList.length,
            errors,
            after: thingsText(guest("CAROL")),
            bob: thingsText(guest("BOB"))
        }
    },
    then(it) {
        it.refused.length == 6 && it.refused.every(code => code === "RECORD_UNAVAILABLE")
        it.sam == "RECORD_UNAVAILABLE"
        it.first == ""
        it.left == it.count - 1
        it.errors == ""
        it.after == ""
        it.bob == "Calendar: BOB calendar,Contact book: BOB book,Drive: BOB drive,Folder: BOB folder,Folder: Home folder"
    }
})

feature("who may invite a guest sets their last day, changes it and takes it away, and the guest is told", {
    when() {
        const set = (name, untilDay, {member = "GUS", minutes = 0} = {}) =>
            by(
                name,
                OUTSIDE + "store#GuestLastDay",
                {organizationPartyId: HOME, householdMemberId: members[member], untilDay},
                {minutes}
            ).error || ""
        const day_ = () => guest("BOB").untilDay
        const told = () =>
            rows("moqui.security.user.NotificationMessage", {topic: "HouseholdAccessChanged"})
                .map(row => String(row.titleText || ""))
                .filter(title => title.includes("last day"))
        const refused = [
            set("SAM", dayText(5)),
            set("GUS", dayText(5)),
            set("BOB", "2020-01-01"),
            set("BOB", dayText(5), {member: "CAROL"})
        ]
        const out = []
        // less time asks nobody who they are, and more does
        for (const [name, untilDay, minutes] of [
            ["CAROL", dayText(5), 60],
            ["BOB", dayText(3), 60],
            ["BOB", dayText(9), 60],
            ["BOB", "", 60],
            ["BOB", dayText(9), 0],
            ["CAROL", "", 0]
        ])
            out.push([set(name, untilDay, {minutes}) ? "asked" : "done", day_()].join(" "))
        return {refused, out, told: told()}
    },
    then({refused, out, told}) {
        refused[0].includes("PERMISSION_DENIED") == true
        refused[1].length > 0
        refused[2].includes("DATE_INVALID") == true
        refused[3].includes("GUEST_REQUIRED") == true
        out ==
            [
                "done " + dayText(5),
                "done " + dayText(3),
                "asked " + dayText(3),
                "asked " + dayText(3),
                "done " + dayText(9),
                "done "
            ]
        told.length == 4
        told.some(title => title.includes(dayText(9))) == true
    }
})
