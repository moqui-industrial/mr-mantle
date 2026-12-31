// The shared things of a household and what they are to its people as they come, change and go (mantle.party.HouseholdServices,
// service/mantle/party/HouseholdThings.js, HouseholdLeaving.js, HouseholdSettings.js; mr-home plan/design-core-apps.md §4.2, §4.6, §4.7).
// Bob Jones organizes Jones Household with Carol Jones and the child Sam; Erin organizes Smith Household, where Sam is a child too.
// Run: ./moq test mr-mantle --spec HouseholdShared
const prefix = "HHSH"
const HOME = prefix + "_HOME",
    OTHER_HOME = prefix + "_HOME2"
const Household = () => ec.resource.script("component://mr-mantle/service/mantle/party/Household.js")
const {id, system, make, organization, person, as, grant} = ec.resource
    .script("component://mr-mantle/test/party/HouseholdFixture.js")
    .fixture({prefix, artifact: "mantle.spec.HouseholdShared", call, login})
const rows = (entity, conditions) =>
    Array.from(ec.entity.find(entity).condition(conditions).useCache(false).disableAuthz().list())
const open = list => list.filter(row => row.thruDate == null)
const members = {}
const profile = () => rows("mantle.party.HouseholdProfile", {organizationPartyId: HOME})[0]

// the service as the user in the household's request, just signed in: its answer, or {error}
function by(name, service, parameters = {}, organizationPartyId = HOME) {
    return as(name, organizationPartyId, () => {
        signedInAgo(0)
        try {
            const out = call("mantle.party.HouseholdServices." + service, {organizationPartyId, ...parameters}) || {}
            return ec.message.hasError() ? {error: ec.message.getErrorsString()} : out
        } catch (error) {
            return {error: String(error.message)}
        } finally {
            ec.message.clearErrors()
        }
    })
}
// in a transaction of its own, as a service has it
const joins = (name, home, kind, bundle, managesSignIn = false) => {
    const place = {
        organizationPartyId: home,
        partyId: id(name),
        memberKindEnumId: kind,
        householdBundleId: prefix + bundle,
        managesSignIn
    }
    const row = ec.transaction.runRequireNew(null, "Joining", () => Household().join(place))
    if (home === HOME) members[name] = row.householdMemberId
    return row.householdMemberId
}
// What an account has of each thing: its own row on the drive, the calendar and the book, the pages, the room; owner of the drive
function has(name) {
    const {driveId, calendarId, contactBookId, wikiSpaceId, chatRoomId} = profile()
    const userId = id(name)
    const level = (entity, key) => open(rows(entity, {...key, userId}))[0]?.permissionEnumId || "-"
    const page = rows("moqui.resource.wiki.WikiSpaceUser", {wikiSpaceId, userId})[0]
    const seat = rows("moqui.chat.ChatRoomMember", {chatRoomId, userId})[0]
    const isOwner = rows("moqui.resource.ResourceDrive", {driveId})[0].ownerUserId === userId
    return [
        isOwner ? "owner" : level("moqui.resource.ResourceDriveMember", {driveId}),
        level("mantle.work.calendar.CalendarShare", {calendarId}),
        level("mantle.party.contact.ContactBookShare", {contactBookId}),
        page ? (page.allowAdmin === "Y" ? "admin" : "pages") : "-",
        seat && !seat.leftDate ? seat.roleEnumId : "-"
    ].join(" ")
}
const ORGANIZER = "RdpManage CalpManage CbpManage admin CmrOwner"
const MEMBER = "- - - pages CmrMember"
const NONE = "- - - - -"
const told = (name, topic) =>
    rows("moqui.security.user.NotificationMessageUser", {userId: id(name)}).filter(
        row => rows("moqui.security.user.NotificationMessage", {notificationMessageId: row.notificationMessageId})[0].topic === topic
    ).length

spec({
    stepwise: true,
    setupSpec() {
        system(() => {
            organization(HOME, "Jones Household", true)
            organization(OTHER_HOME, "Smith Household", true)
            for (const home of [HOME, OTHER_HOME]) make("mantle.party.HouseholdProfile", {organizationPartyId: home})
            make("moqui.security.UserGroup", {userGroupId: prefix + "_USERS", description: "Household shared things users"})
            grant(prefix, prefix + "_USERS", ["MANTLE_USER_ORG"])
            const bundle = (name, memberKindEnumId, permissions) => {
                make("mantle.party.HouseholdBundle", {householdBundleId: prefix + name, memberKindEnumId, description: name})
                for (const userPermissionId of permissions)
                    make("mantle.party.HouseholdBundlePermission", {householdBundleId: prefix + name, userPermissionId, isOptional: "N"})
            }
            const organizes = ["VIEW", "SETTINGS_MANAGE", "MEMBER_MANAGE", "ACCESS_MANAGE", "CONTACTS_EDIT"].map(name => "HOUSEHOLD_" + name)
            bundle("_ORGANIZER", "HmkMember", organizes)
            bundle("_MEMBER", "HmkMember", ["HOUSEHOLD_VIEW"])
            bundle("_CHILD", "HmkChild", ["HOUSEHOLD_VIEW"])
            for (const name of ["BOB", "CAROL", "SAM", "ERIN", "PAT"]) person(name, name === "ERIN" ? OTHER_HOME : HOME, [])
            joins("BOB", HOME, "HmkMember", "_ORGANIZER")
            joins("CAROL", HOME, "HmkMember", "_MEMBER")
        })
    }
})

feature("an organizer has what the household shares made, once, and its people have it", {
    when() {
        const refused = by("CAROL", "make#SharedThings").error || ""
        const made = by("BOB", "make#SharedThings")
        const first = profile()
        return {refused, made, first, again: by("BOB", "make#SharedThings")}
    },
    then({refused, made, first, again}) {
        refused.includes("PERMISSION_DENIED")
        Array.from(made.thingList, row => row.ready && !row.failed).join() == "true,true,true,true,true"
        made.isComplete == true && again.isComplete == true
        first.setUpDate != null
        ;["driveId", "calendarId", "contactBookId", "chatRoomId", "wikiSpaceId"].every(name => first[name] && profile()[name] === first[name])
        has("BOB") == ORGANIZER.replace("RdpManage", "owner")
        has("CAROL") == MEMBER
        // the group has the rest
        open(rows("moqui.resource.ResourceDriveMember", {driveId: first.driveId, userGroupId: first.audienceUserGroupId}))[0].permissionEnumId ==
            "RdpEdit"
        rows("mantle.work.calendar.Calendar", {calendarId: first.calendarId})[0].ownerPartyId == HOME
        // a household is under no business
        rows("mantle.party.PartyRelationship", {fromPartyId: HOME}).length == 0
    }
})

feature("who comes in, changes or stops organizing has the things as they are now", {
    when() {
        system(() => joins("SAM", HOME, "HmkChild", "_CHILD", true))
        const sam = has("SAM")
        const kind = bundle => {
            const out = by("BOB", "change#MemberKind", {householdMemberId: members.CAROL, householdBundleId: prefix + bundle})
            members.CAROL = out.householdMemberId || members.CAROL
            return out.error || has("CAROL")
        }
        return {sam, states: [kind("_ORGANIZER"), kind("_MEMBER")]}
    },
    then({sam, states}) {
        sam == MEMBER
        states[0] == ORGANIZER
        states[1] == MEMBER
    }
})

feature("the household's calendar, files and contacts are shared with its people alone, and its group is no choice of a business", {
    when() {
        const {audienceUserGroupId: group, driveId, calendarId, contactBookId} = profile()
        const said = (service, parameters) => {
            try {
                call(service, parameters)
                return ec.message.getErrorsString() || ""
            } catch (error) {
                return String(error.message)
            } finally {
                ec.message.clearErrors()
            }
        }
        // no household: as an app of the business asks
        const tried = (organizationPartyId, service, parameters) =>
            as("BOB", organizationPartyId, () => said(service, parameters))
        const [CALENDAR, BOOK, FILES] = ["mantle.work.CalendarServices.", "mantle.party.ContactBookServices.", "org.moqui.resource.FileServices."]
        const shares = organizationPartyId =>
            ["CAROL", "ERIN"].flatMap(name => [
                tried(organizationPartyId, CALENDAR + "share#Calendar", {calendarId, userId: id(name), permissionEnumId: "CalpView"}),
                tried(organizationPartyId, BOOK + "share#ContactBook", {contactBookId, userId: id(name), permissionEnumId: "CbpView"})
            ])
        const Shares = () => ec.resource.script("component://mr-mantle/service/mantle/party/HouseholdShares.js")
        const offers = organizationPartyId => as("BOB", organizationPartyId, () => ["ADMIN", group].map(Shares().offered()).join())
        return {
            home: shares(HOME),
            work: shares(undefined),
            member: tried(undefined, FILES + "add#DriveMember", {driveId, userId: id("ERIN"), permissionEnumId: "RdpView"}),
            room: tried(HOME, "mantle.work.EventServices.book#Resource", {workEffortId: "_NA_", facilityId: "_NA_"}),
            offers: [offers(HOME), offers(undefined)],
            // who has no part in the household, as for a drive that is not there
            stranger: [driveId, prefix + "_NONE"].map(drive =>
                as("ERIN", undefined, () =>
                    [
                        ["add#DriveMember", {userId: id("PAT"), permissionEnumId: "RdpView"}],
                        ["remove#DriveMember", {userId: id("CAROL")}],
                        ["share#Resource", {path: "a", sharedWithUserId: id("PAT")}],
                        ["share#Resource", {path: "a", isLink: "Y"}]
                    ]
                        .map(([service, parameters]) => said(FILES + service, {driveId: drive, ...parameters}))
                        .join("|")
                )
            ),
            reports: as("BOB", undefined, () => {
                const REPORTS = "org.moqui.report.ReportServices."
                const {groups, refusedGroupIds} = call(REPORTS + "find#ShareGroups", {groupIds: [group]})
                const definition = {id: prefix + "_BOARD", type: "dashboard", title: "Sales", body: {panels: []}, userGroupId: group}
                return {
                    offered: Array.from(groups, row => row.userGroupId).includes(group),
                    refused: Array.from(refusedGroupIds).join() === group,
                    saves: [
                        said(REPORTS + "save#Definition", {definition}),
                        said(REPORTS + "store#Schedule", {definitionId: prefix + "_BOARD", recipientGroupIds: [group]})
                    ]
                }
            }),
            left: open(rows("mantle.work.calendar.CalendarShare", {calendarId, userId: id("CAROL")})).map(row => row.calendarShareId)
        }
    },
    then({home, work, member, room, offers, stranger, reports, left}) {
        stranger[0] == stranger[1]
        stranger[0].includes("Drive not found") == true
        reports.offered == false && reports.refused == true
        reports.saves.map(text => text.includes("That group is not available")).join() == "true,true"
        const refused = "Share with somebody of the household, or with all of it"
        home.map(text => text.includes(refused)).join() == "false,false,true,true"
        home.slice(0, 2).join("") == ""
        // the book is not there at work
        work.map(text => (text.includes("not found") ? "none" : text.includes(refused))).join() == "false,none,true,none"
        member.includes("nobody else is added here") == true
        room.includes("A household has no rooms or equipment to book") == true
        offers == ["false,true", "true,false"]
        left.length == 1
    },
    cleanup() {
        const {calendarId, contactBookId} = profile()
        system(() => {
            for (const [entity, key] of [["mantle.work.calendar.CalendarShare", {calendarId}], ["mantle.party.contact.ContactBookShare", {contactBookId}]])
                for (const row of rows(entity, {...key, userId: id("CAROL")})) call("delete#" + entity, {[row.calendarShareId ? "calendarShareId" : "contactBookShareId"]: row.calendarShareId || row.contactBookShareId})
        })
    }
})

feature("who left the room by themselves stays out of it", {
    when() {
        const {chatRoomId} = profile()
        as("CAROL", HOME, () => call("org.moqui.chat.ChatServices.remove#Member", {chatRoomId}))
        by("BOB", "make#SharedThings")
        return {carol: has("CAROL")}
    },
    then(it) {
        it.carol == MEMBER.replace("CmrMember", "-")
    }
})

feature("an organizer changes the household's settings and address, and a member reads them", {
    when() {
        const address = {address1: "12 Elm Street", city: "Provo", stateProvinceGeoId: "USA_UT", postalCode: "84601", countryGeoId: "USA"}
        const settings = {householdName: "The Joneses", timeZone: "America/Denver", unitSystemEnumId: "HusUsCustomary"}
        return {
            refused: by("CAROL", "update#Household", settings).error || "",
            wrong: by("BOB", "update#Household", {timeZone: "Mars/Base"}).error || "",
            done: by("BOB", "update#Household", {...settings, ...address}).error || "",
            read: by("CAROL", "get#Household").household
        }
    },
    then({refused, wrong, done, read}) {
        refused.includes("PERMISSION_DENIED")
        wrong.includes("TIME_ZONE_REQUIRED")
        done == ""
        read.householdName == "The Joneses"
        read.address.address1 == "12 Elm Street"
        read.canChange == false
        rows("mantle.party.PartySetting", {partyId: HOME, partySettingTypeId: "OrganizationTimeZone"})[0].settingValue == "America/Denver"
    }
})

feature("the household's own address is its organizers' to change and to place on a map, wherever an organization's is", {
    when() {
        const street = name =>
            as(name, HOME, () => {
                try {
                    call("mantle.party.ContactServices.store#PartyContactInfo", {
                        partyId: HOME,
                        address1: "14 Elm Street",
                        city: "Provo",
                        countryGeoId: "USA",
                        postalContactMechPurposeId: "PostalPrimary",
                        replaceByPurpose: true
                    })
                    return ec.message.getErrorsString() || ""
                } catch (error) {
                    return String(error.message)
                } finally {
                    ec.message.clearErrors()
                }
            })
        const place = name =>
            as(name, HOME, () => call("mantle.other.MapPlaceServices.get#PartyPlace", {recordKey: {partyId: HOME}}).permittedActions)
        return {carol: street("CAROL"), bob: street("BOB"), places: ["CAROL", "BOB"].map(name => Array.from(place(name) || []))}
    },
    then({carol, bob, places}) {
        carol.includes("PERMISSION_DENIED")
        bob == ""
        !places[0].includes("chooseLocation")
        places[1].includes("chooseLocation")
        by("CAROL", "get#Household").household.address.address1 == "14 Elm Street"
    }
})

feature("an address given with nothing in it is removed, and with none there it asks for one", {
    when() {
        const empty = {address1: "", city: "", postalCode: ""}
        const street = () => by("BOB", "get#Household").household.address?.address1 || null
        const removed = by("BOB", "update#Household", empty).error || ""
        const after = street()
        const again = by("BOB", "update#Household", empty).error || ""
        // what does not name the address leaves it
        by("BOB", "update#Household", {address1: "14 Elm Street", city: "Provo", countryGeoId: "USA"})
        by("BOB", "update#Household", {locale: "en_US"})
        return {removed, after, again, stays: street()}
    },
    then({removed, after, again, stays}) {
        removed == ""
        after == null
        again.includes("ADDRESS_REQUIRED")
        stays == "14 Elm Street"
    }
})

feature("the others see a birthday and an address of mail when the person lets them", {
    when() {
        system(() => call("update#mantle.party.Person", {partyId: id("CAROL"), birthDate: "1985-04-09"}))
        as("CAROL", HOME, () =>
            call("mantle.party.ContactServices.store#PartyContactInfo", {
                partyId: id("CAROL"),
                emailAddress: "carol.jones@example.com",
                emailContactMechPurposeId: "EmailPrimary"
            })
        )
        const about = name => ({...by(name, "get#Member", {householdMemberId: members.CAROL}).about})
        const before = about("BOB")
        const own = about("CAROL")
        by("CAROL", "store#MemberSharing", {showsBirthday: "Y"})
        // a day is the same one for who reads it far west of the server
        const inZone = timeZone => system(() => call("update#moqui.security.UserAccount", {userId: id("BOB"), timeZone}))
        inZone("Pacific/Honolulu")
        const west = about("BOB").birthday
        inZone(null)
        return {before, own, west, after: about("BOB")}
    },
    then({before, own, west, after}) {
        Object.keys(before).length == 0
        own.emailAddress == "carol.jones@example.com"
        Object.keys(after).join() == "birthday"
        after.birthday == "04-09"
        west == "04-09"
    }
})

// What Mantle's own services answer of Carol's contacts to somebody in the household's request
function contactsOf(name) {
    const contact = "mantle.party.ContactServices."
    return as(name, HOME, () => {
        const partyId = id("CAROL")
        const one = call(contact + "get#PartyContactInfo", {partyId, emailContactMechPurposeId: "EmailPrimary", telecomContactMechPurposeId: "PhoneHome"})
        const all = call(contact + "get#PartyContactInfoList", {partyId, getAll: true})
        const found = emailAddress => Array.from(call("mantle.party.PartyServices.find#Party", {emailAddress}).partyIdList || [])
        return {
            email: one.emailAddress || null,
            homePhone: one.telecomNumber?.contactNumber || null,
            emails: Array.from(all.emailAddressList || []).length,
            phones: Array.from(all.telecomNumberList || []).length,
            isFound: found("carol.jones@example").includes(partyId),
            year: ec.resource.script("component://mr-mantle/service/mantle/party/PersonPrivacy.js").contactPrivacy([partyId]).birthDates([partyId]).size
        }
    })
}
feature("Mantle's contact services answer the others no more of a person than the person lets them see in the household", {
    when() {
        as("CAROL", HOME, () =>
            call("mantle.party.ContactServices.store#PartyContactInfo", {
                partyId: id("CAROL"),
                areaCode: "801",
                contactNumber: "555-0142",
                telecomContactMechPurposeId: "PhoneHome"
            })
        )
        const before = contactsOf("BOB")
        const own = contactsOf("CAROL")
        by("CAROL", "store#MemberSharing", {showsContact: "Y"})
        return {before, own, after: contactsOf("BOB")}
    },
    then({before, own, after}) {
        JSON.stringify(before) == JSON.stringify({email: null, homePhone: null, emails: 0, phones: 0, isFound: false, year: 0})
        JSON.stringify(own) ==
            JSON.stringify({email: "carol.jones@example.com", homePhone: "555-0142", emails: 1, phones: 1, isFound: true, year: 1})
        // the address of mail and the first number: a number at home is not that, and the year is never told
        JSON.stringify(after) == JSON.stringify({email: "carol.jones@example.com", homePhone: null, emails: 1, phones: 0, isFound: true, year: 0})
    }
})

feature("the help for a child to sign in goes to another household when both agree, and passes to one as the child leaves", {
    when() {
        const kept = home =>
            open(rows("mantle.party.HouseholdMember", {partyId: id("SAM"), organizationPartyId: home}))[0]?.managesSignIn || "-"
        const now = () => kept(HOME) + kept(OTHER_HOME)
        const [erin, sam] = system(() => [
            joins("ERIN", OTHER_HOME, "HmkMember", "_ORGANIZER"),
            joins("SAM", OTHER_HOME, "HmkChild", "_CHILD")
        ])
        const accept = () => by("ERIN", "accept#SignInHelp", {householdMemberId: sam}, OTHER_HOME).error || ""
        const unasked = accept()
        const hand = (name, offer = true) => by(name, "hand#SignInHelp", {householdMemberId: members.SAM, offer}).error || ""
        const notHers = hand("CAROL")
        hand("BOB")
        hand("BOB", false)
        const takenBack = accept()
        const offered = hand("BOB")
        const seen = by("ERIN", "get#Member", {householdMemberId: sam}, OTHER_HOME).signInHelp.isOfferedHere
        const accepted = accept()
        const handed = now()
        // back to the first, for the leaving
        by("ERIN", "hand#SignInHelp", {householdMemberId: sam}, OTHER_HOME)
        by("BOB", "accept#SignInHelp", {householdMemberId: members.SAM})
        const back = now()
        by("BOB", "end#Member", {householdMemberId: members.SAM, endReason: "Lives with Erin"})
        return {erin, unasked, notHers, takenBack, offered, seen, accepted, handed, back, left: now()}
    },
    then(it) {
        it.unasked.includes("OFFER_OVER")
        it.notHers.includes("PERMISSION_DENIED")
        it.takenBack.includes("OFFER_OVER")
        it.offered + it.accepted == ""
        it.seen == true
        told("ERIN", "HouseholdInvitation") == 2
        it.handed == "NY"
        it.back == "YN"
        it.left == "-Y"
        has("SAM") == NONE
        told("SAM", "HouseholdAccessChanged") == 1
    }
})

feature("who leaves leaves the household's open tasks to be given on, and shares nothing with it any more", {
    when() {
        const task = (name, assignee) =>
            system(() => {
                const {workEffortId} = make("mantle.work.effort.WorkEffort", {
                    workEffortTypeEnumId: "WetTask",
                    workEffortName: name,
                    statusId: "WeInPlanning",
                    ownerPartyId: HOME
                })
                make("mantle.work.effort.WorkEffortParty", {workEffortId, partyId: id(assignee), roleTypeId: "Assignee", fromDate: 0})
                return workEffortId
            })
        const [porch, own] = [task("Paint the porch", "CAROL"), task("Clean the gutters", "BOB")]
        const {audienceUserGroupId, driveId} = profile()
        const shared = system(() => {
            const drive = make("moqui.resource.ResourceDrive", {
                driveName: "Carol's pictures",
                driveKindEnumId: "RdkShared",
                ownerUserId: id("CAROL"),
                rootLocation: "dbresource://drive/shared/" + prefix
            })
            make("moqui.resource.ResourceDriveMember", {
                driveId: drive.driveId,
                userGroupId: audienceUserGroupId,
                permissionEnumId: "RdpView",
                fromDate: 0
            })
            return drive.driveId
        })
        const share = values => as("CAROL", HOME, () => make("moqui.resource.ResourceShare", values).resourceShareId)
        const link = share({driveId, path: "a", isLink: "Y"})
        const toBob = share({driveId: shared, path: "b", userId: id("BOB")})
        // and what Bob shared with her by name: files, a drive, a calendar and a book
        const [bobDrive, bobCalendar, bobBook] = [id("BOB_DRIVE"), id("BOB_CALENDAR"), id("BOB_BOOK")]
        const given = system(() => {
            const byName = {userId: id("CAROL"), fromDate: 0}
            const rootLocation = "dbresource://drive/shared/" + bobDrive
            make("moqui.resource.ResourceDrive", {driveId: bobDrive, driveKindEnumId: "RdkShared", ownerUserId: id("BOB"), rootLocation})
            make("mantle.work.calendar.Calendar", {calendarId: bobCalendar, ownerPartyId: id("BOB")})
            make("mantle.party.contact.ContactBook", {contactBookId: bobBook, visibilityEnumId: "CbvShared"})
            const books = {contactBookId: bobBook, fromDate: 0}
            make("mantle.party.contact.ContactBookShare", {...books, userId: id("BOB"), permissionEnumId: "CbpManage"})
            return [
                ["moqui.resource.ResourceDriveMember", {driveId: bobDrive, ...byName, permissionEnumId: "RdpView"}],
                ["mantle.work.calendar.CalendarShare", {calendarId: bobCalendar, ...byName, permissionEnumId: "CalpView"}],
                ["mantle.party.contact.ContactBookShare", {...books, ...byName, permissionEnumId: "CbpView"}]
            ].map(([entity, values]) => [entity, (make(entity, values), values)])
        })
        const file = {driveId: bobDrive, path: "c", userId: id("CAROL")}
        as("BOB", HOME, () => make("moqui.resource.ResourceShare", file))
        given.push(["moqui.resource.ResourceShare", file])
        // and invites to the household's room that no account of hers has answered
        const second = id("CAROL_SECOND")
        const invites = system(() => {
            make("moqui.security.UserAccount", {userId: second, username: second, partyId: id("CAROL"), currentPassword: "none"})
            return [id("CAROL"), second].map(
                userId =>
                    make("moqui.chat.ChatRoomInvite", {
                        chatRoomId: profile().chatRoomId,
                        userId,
                        statusId: "CriPending",
                        invitedDate: ec.user.nowTimestamp
                    }).chatRoomInviteId
            )
        })
        const kept = () => given.filter(([entity, {fromDate, ...key}]) => rows(entity, key).some(row => !row.thruDate && !row.revokedDate)).length
        const before = kept()
        const left = by("CAROL", "end#Member", {householdMemberId: members.CAROL}).error || ""
        const tasks = Array.from(by("BOB", "find#UnassignedTasks").taskList || [])
        const isRevoked = resourceShareId => rows("moqui.resource.ResourceShare", {resourceShareId})[0].revokedDate != null
        return {
            left,
            tasks,
            porch,
            own,
            drive: open(rows("moqui.resource.ResourceDriveMember", {driveId: shared})).length,
            link: isRevoked(link),
            toBob: isRevoked(toBob),
            given: [before, kept()],
            invites: invites.map(chatRoomInviteId => rows("moqui.chat.ChatRoomInvite", {chatRoomInviteId})[0].statusId)
        }
    },
    then(it) {
        it.left == ""
        it.tasks.map(row => row.workEffortId).join() == it.porch
        it.tasks[0].formerName == "CAROL Household mode"
        it.drive == 0
        it.link == true
        it.toBob == false
        it.given.join() == "4,0"
        it.invites.join() == "CriExpired,CriExpired"
        has("CAROL") == NONE
    }
})
