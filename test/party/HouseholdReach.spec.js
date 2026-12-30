// Whom the people of households write to first, and what of another household's reaches a child who is a guest there (service/mantle/party/HouseholdReach.js; mr-home
// plan/design-core-apps.md §4.8, T3, T6, T7 and T9). Bob and the child Sam live in the Jones household; its guests are Gran, whose child at home is Gina, the
// tutor Tess, who lives in none here, and Kim, a child of the Smiths. Sam is a guest where Jim and the child Jo live.
// Run: ./moq test mr-mantle --spec HouseholdReach
const prefix = "HHRE"
const {id, system, make, organization, person, member, allow, as, grant} = ec.resource
    .script("component://mr-mantle/test/party/HouseholdFixture.js")
    .fixture({prefix, artifact: "mantle.spec.HouseholdReach", call, login})
const {rows} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const Reach = () => ec.resource.script("component://mr-mantle/service/mantle/party/HouseholdReach.js")
const [HOME, GRANS, JIMS, SMITHS] = ["HOME", "GRANS", "JIMS", "SMITHS"].map(id)
const [CALENDARS, BOOKS] = ["mantle.work.CalendarServices.", "mantle.party.ContactBookServices."]
const MAPS = "org.moqui.maps.LocationServices."
const EVENTS = "mantle.work.EventServices."
const WORK = "component://mr-mantle/service/mantle/work/"
const FILES = "org.moqui.resource.FileServices."
const by = (name, home, service, parameters, minutes = 0) =>
    as(name, home, () => {
        try {
            signedInAgo(minutes)
            const out = call(service, parameters) || {}
            return ec.message.hasError() ? {error: ec.message.getErrorsString()} : out
        } catch (error) {
            return {error: String(error.message)}
        } finally {
            ec.message.clearErrors()
        }
    })
const short = ids =>
    Array.from(ids, each => String(each).replace(prefix + "_", ""))
        .sort()
        .join()
const reached = name => system(() => short(Array.from(Reach().reachOf(id(name))).filter(each => each !== id(name))))
const trust = (home, trustedPartyId, verb = "add") =>
    by(
        home === HOME ? "BOB" : home === GRANS ? "GRAN" : "ERIN",
        home,
        `mantle.party.HouseholdServices.${verb}#TrustedHousehold`,
        {
            organizationPartyId: home,
            trustedPartyId
        }
    ).error || ""
const writing = (name, trustedOnly, minutes) =>
    by(name, HOME, "mantle.party.HouseholdServices.store#ChildWriting", {organizationPartyId: HOME, trustedOnly}, minutes)
        .error || ""

spec({
    stepwise: true,
    setupSpec() {
        system(() => {
            make("moqui.security.UserGroup", {userGroupId: prefix + "_USERS", description: "Household reach users"})
            grant(prefix, prefix + "_USERS", ["MANTLE_USER_ORG"])
            for (const [home, name] of [
                [HOME, "Jones Household"],
                [GRANS, "Rose Cottage"],
                [JIMS, "Jim's Place"],
                [SMITHS, "Smith Household"]
            ]) {
                organization(home, name, true)
                make("mantle.party.HouseholdProfile", {organizationPartyId: home})
            }
            for (const [name, home, kind] of [
                ["BOB", HOME, "Member"],
                ["SAM", HOME, "Child"],
                ["GRAN", GRANS, "Member"],
                ["GINA", GRANS, "Child"],
                ["JIM", JIMS, "Member"],
                ["JO", JIMS, "Child"],
                ["ERIN", SMITHS, "Member"],
                ["KIM", SMITHS, "Child"]
            ]) {
                person(name, home, [home])
                member(name, home, "Hmk" + kind)
                if (kind === "Member") allow(name, home, "HOUSEHOLD_ACCESS_MANAGE")
            }
            person("TESS", null, [])
            for (const name of ["GRAN", "TESS", "KIM"]) member(name, HOME, "HmkGuest")
            member("SAM", JIMS, "HmkGuest")
        })
    }
})

feature("with no trust a guest is reached at home, but no child from elsewhere, nor Sam where they are a guest", {
    expect() {
        reached("BOB") == "GRAN,SAM,TESS"
        reached("SAM") == "BOB,GRAN,TESS"
        reached("JIM") == "JO"
        reached("GRAN") == "GINA"
        reached("TESS") == ""
    }
})

// ----- what is shared with Sam by name, by Jim and by Bob -----
const shared = {}
const shares = () => {
    call("update#mantle.party.HouseholdProfile", {organizationPartyId: JIMS, driveId: id("JIM") + "_ON"})
    for (const name of ["JIM", "BOB"]) {
        const [userId, driveId, contactBookId, calendarId] = ["", "_DRIVE", "_BOOK", "_CAL"].map(part => id(name) + part)
        make("moqui.resource.ResourceDrive", {
            driveId,
            driveName: name,
            ownerUserId: userId,
            driveKindEnumId: "RdkPersonal",
            rootLocation: "dbresource://" + driveId
        })
        // Bob's other drive, and the one of Jim's household, with Sam on them
        const other = {
            driveId: id(name) + "_ON",
            driveName: name,
            driveKindEnumId: "RdkShared",
            rootLocation: "dbresource://on" + driveId
        }
        make("moqui.resource.ResourceDrive", {...other, ownerUserId: name === "BOB" ? userId : null})
        make("moqui.resource.ResourceDriveMember", {
            driveId: other.driveId,
            userId: id("SAM"),
            permissionEnumId: "RdpView",
            addedByUserId: userId,
            fromDate: 0
        })
        make("mantle.party.contact.ContactBook", {contactBookId, contactBookName: name, visibilityEnumId: "CbvShared"})
        make("mantle.party.contact.ContactBookShare", {contactBookId, userId, permissionEnumId: "CbpManage", fromDate: 0})
        make("mantle.party.contact.ContactBookShare", {
            contactBookId,
            userId: id("SAM"),
            permissionEnumId: "CbpView",
            sharedByUserId: userId,
            fromDate: 1
        })
        make("mantle.work.calendar.Calendar", {
            calendarId,
            calendarName: name,
            ownerPartyId: userId,
            calendarKindEnumId: "CalkShared",
            isDefault: "N"
        })
        make("mantle.work.calendar.CalendarShare", {
            calendarId,
            userId: id("SAM"),
            permissionEnumId: "CalpView",
            sharedByUserId: userId,
            fromDate: 0
        })
        const workEffortId = id(name) + "_EVENT"
        make("mantle.work.effort.WorkEffort", {
            workEffortId,
            workEffortName: name,
            workEffortTypeEnumId: "WetEvent",
            ownerPartyId: userId,
            estimatedStartDate: 86400000
        })
        make(PART, {workEffortId, partyId: id("SAM"), roleTypeId: "Assignee", fromDate: 0, addedByUserId: userId})
    }
}
const PART = "mantle.work.effort.WorkEffortParty"
// a share says of itself who made it, which is who is signed in
const sharesFile = (name, home) =>
    as(name, home, () =>
        make("moqui.resource.ResourceShare", {
            driveId: id(name) + "_DRIVE",
            path: "map.txt",
            isLink: "N",
            userId: id("SAM"),
            permissionEnumId: "RspView"
        })
    )
// what of the two reaches Sam, in a request of no household
const has = () => {
    const sam = (service, parameters) => by("SAM", undefined, service, parameters)
    const of = test => ["BOB", "JIM"].filter(test).join()
    const books = Array.from(sam(BOOKS + "get#UserContactBooks", {}).contactBookList || [], row => row.contactBookId)
    return {
        file: of(
            name =>
                sam("org.moqui.resource.FileServices.get#DriveAccess", {driveId: id(name) + "_DRIVE", path: "map.txt"}).level > 0
        ),
        drive: of(name => sam("org.moqui.resource.FileServices.get#DriveAccess", {driveId: id(name) + "_ON"}).level > 0),
        listed: short(
            Array.from(sam("org.moqui.resource.FileServices.get#Shares", {}).incomingList || [], row => row.createdByUserId)
        ),
        calendar: of(name => sam(CALENDARS + "check#CalendarAccess", {calendarId: id(name) + "_CAL"}).userPermissionEnumId),
        book: of(name => sam(BOOKS + "check#ContactBookAccess", {contactBookId: id(name) + "_BOOK"}).userPermissionEnumId),
        books: of(name => books.includes(id(name) + "_BOOK")),
        event: of(
            name => sam(EVENTS + "check#EventAccess", {workEffortId: id(name) + "_EVENT", permission: "none"}).canView === true
        ),
        told: of(name =>
            system(() => ec.resource.script(WORK + "WorkGiven.js").toldOf(id(name) + "_EVENT", [id("SAM")]).length > 0)
        )
    }
}
// one answer where it is the same for each kind of thing
const kinds = has => Array.from(new Set(Object.values(has)))
const places = () =>
    [
        ["JIM", "SAM", JIMS],
        ["SAM", "JIM", JIMS],
        ["SAM", "BOB", HOME]
    ].map(([owner, whom, home]) => {
        const {shareId, error} = by(owner, home, MAPS + "create#Share", {
            audienceList: [{audienceTypeEnumId: "LsaUser", userId: id(whom)}],
            thruDate: new Date(Date.now() + 3600000)
        })
        if (shareId) shared[owner + whom] = shareId
        return error || "shared"
    })
// the live shares of these that their viewers find
const seen = keys =>
    keys.map(key => {
        const found = by(key.slice(3), undefined, MAPS + "find#SharedWithMe", {}).shareList || []
        return Array.from(found).some(share => share.shareId === shared[key])
    })

feature("of what is shared with Sam by name, what is from the people where they are a guest does not arrive, and is not there", {
    when() {
        system(shares)
        sharesFile("JIM", JIMS)
        sharesFile("BOB", HOME)
        return {has: has(), places: places()}
    },
    then(it) {
        kinds(it.has) == ["BOB"]
        it.places[0].includes("A person to share with was not found")
        it.places[1].includes("An organizer of the household says who may share with a guest")
        it.places[2] == "shared"
    }
})

feature("once the child's household trusts that one, its people and Sam write to each other and what they share arrives", {
    when() {
        const error = trust(HOME, JIMS)
        return {error, reached: ["SAM", "JIM", "BOB"].map(reached), has: has(), places: places()}
    },
    then(it) {
        it.error == ""
        it.reached == ["BOB,GRAN,JIM,JO,TESS", "JO,SAM", "GRAN,SAM,TESS"]
        kinds(it.has) == ["BOB,JIM"]
        it.places == ["shared", "shared", "shared"]
    }
})

feature("what was shared closes as the trust ends, and what is from home stays", {
    when() {
        const keys = ["JIMSAM", "SAMJIM", "SAMBOB"]
        const open = seen(keys)
        const error = trust(HOME, JIMS, "end")
        return {error, reached: reached("JIM"), has: has(), open, seen: seen(keys)}
    },
    then(it) {
        it.error == ""
        it.reached == "JO"
        kinds(it.has) == ["BOB"]
        it.open == [true, true, true]
        it.seen == [false, false, true]
    }
})

feature("two households that trust each other find all who live there, children too, and one that trusts alone finds nobody", {
    when() {
        const names = ["BOB", "SAM", "GINA"]
        trust(HOME, GRANS)
        const oneWay = names.map(reached)
        const error = trust(GRANS, HOME)
        return {error, oneWay, both: names.map(reached)}
    },
    then(it) {
        it.oneWay == ["GRAN,SAM,TESS", "BOB,GRAN,TESS", "GRAN"]
        it.error == ""
        it.both == ["GINA,GRAN,SAM,TESS", "BOB,GINA,GRAN,TESS", "BOB,GRAN,SAM"]
    }
})

feature(
    "a household keeps its children to the guests it trusts, where an organizer says so, and to every guest after a recent sign-in",
    {
        when() {
            // Kim's household lets the Joneses write to Kim
            trust(SMITHS, HOME)
            const before = reached("SAM")
            const refused = writing("SAM", true)
            const set = writing("BOB", true, 60)
            const kept = ["SAM", "BOB"].map(reached)
            const asks = !!writing("BOB", false, 60)
            const off = writing("BOB", false)
            return {before, refused, set, kept, asks, off, after: reached("SAM")}
        },
        then(it) {
            it.before == "BOB,GINA,GRAN,KIM,TESS"
            it.refused.includes("PERMISSION_DENIED")
            it.set == ""
            it.kept == ["BOB,GINA,GRAN", "GINA,GRAN,KIM,SAM,TESS"]
            it.asks && it.off == ""
            it.after == it.before
        }
    }
)

// ----- what a child gives a guest (T10) -----
// Sam's file, which Sam and Bob, who may change it, share with a guest; and what of it opens for them
const gives = (giver, whom) =>
    by(giver, HOME, FILES + "share#Resource", {
        driveId: id("SAM") + "_DRIVE",
        path: "poem.txt",
        sharedWithUserId: id(whom),
        permissionEnumId: "RspView"
    }).error || ""
const opens = name => by(name, undefined, FILES + "get#DriveAccess", {driveId: id("SAM") + "_DRIVE", path: "poem.txt"}).level > 0
const listed = () =>
    Array.from(by("SAM", HOME, FILES + "get#Shares", {}).outgoingList || [], row => row.sharedWithUserId + " " + row.state)
        .map(text => text.replace(prefix + "_", ""))
        .sort()
        .join()

feature(
    "a child shares with a guest from a household that theirs trusts, and with who lives with them, and it closes for the guest with the trust",
    {
        when() {
            trust(HOME, GRANS, "end")
            system(() => {
                const driveId = id("SAM") + "_DRIVE"
                const rootLocation = "dbresource://" + driveId
                make("moqui.resource.ResourceDrive", {
                    driveId,
                    driveName: "Sam",
                    ownerUserId: id("SAM"),
                    driveKindEnumId: "RdkShared",
                    rootLocation
                })
                ec.resource.getLocationReference(rootLocation + "/poem.txt").putText("The oak and I")
            })
            const words = ["GRAN", "BOB"].map(name => gives("SAM", name))
            trust(HOME, GRANS)
            const trusted = [gives("SAM", "GRAN"), opens("GRAN")]
            const before = listed()
            trust(HOME, GRANS, "end")
            return {words, trusted, before, after: listed(), opens: ["GRAN", "BOB"].map(opens)}
        },
        then(it) {
            it.words[0].includes("An organizer of the household says who may share with a guest") && it.words[1] == ""
            it.trusted == ["", true]
            it.before == "BOB works,GRAN works"
            it.after == "BOB works,GRAN notReached"
            it.opens == [false, true]
        }
    }
)

feature("what an adult shares of the same with that guest stands, and a child who may invite guests shares with any of them", {
    when() {
        system(() =>
            make("moqui.resource.ResourceDriveMember", {
                driveId: id("SAM") + "_DRIVE",
                userId: id("BOB"),
                permissionEnumId: "RdpManage",
                addedByUserId: id("SAM"),
                fromDate: 0
            })
        )
        const adult = [gives("BOB", "GRAN"), opens("GRAN")]
        const tutor = [gives("SAM", "TESS"), opens("TESS")]
        system(() => allow("SAM", HOME, "HOUSEHOLD_GUEST_INVITE"))
        return {adult, tutor, invites: [gives("SAM", "TESS"), opens("TESS")]}
    },
    then(it) {
        it.adult == ["", true]
        it.tutor[0] != "" && it.tutor[1] == false
        it.invites == ["", true]
    }
})

feature("a guest with a child's account who has no home here is reached by nobody first, and has nothing by name from there", {
    when() {
        system(() => {
            make("moqui.security.UserGroup", {userGroupId: prefix + "_KIDS", description: "Household reach children"})
            make("moqui.security.UserGroupPermission", {
                userGroupId: prefix + "_KIDS",
                userPermissionId: "GUARDED_ACCOUNT",
                fromDate: 0
            })
            person("RAY", null, [], [prefix + "_KIDS"])
            member("RAY", HOME, "HmkGuest")
        })
        const gives = system(() => ["BOB", "TESS"].map(name => Reach().reaches(id("RAY"), id(name))))
        return {reached: reached("BOB"), gives}
    },
    then(it) {
        it.reached.includes("RAY") == false && it.reached.includes("TESS")
        it.gives == [false, true]
    }
})
