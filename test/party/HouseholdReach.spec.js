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
            fromDate: 0
        })
        make("mantle.party.contact.ContactBook", {contactBookId, contactBookName: name, visibilityEnumId: "CbvShared"})
        make("mantle.party.contact.ContactBookShare", {contactBookId, userId, permissionEnumId: "CbpManage", fromDate: 0})
        make("mantle.party.contact.ContactBookShare", {
            contactBookId,
            userId: id("SAM"),
            permissionEnumId: "CbpView",
            fromDate: 1
        })
        make("mantle.work.calendar.Calendar", {
            calendarId,
            calendarName: name,
            ownerPartyId: userId,
            calendarKindEnumId: "CalkShared",
            isDefault: "N"
        })
        make("mantle.work.calendar.CalendarShare", {calendarId, userId: id("SAM"), permissionEnumId: "CalpView", fromDate: 0})
    }
}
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
        books: of(name => books.includes(id(name) + "_BOOK"))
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
const runs = key => system(() => !rows("moqui.maps.LocationShare", {locationShareId: shared[key]})[0].endedDate)

feature("of what is shared with Sam by name, what is from the people where they are a guest does not arrive, and is not there", {
    when() {
        system(shares)
        sharesFile("JIM", JIMS)
        sharesFile("BOB", HOME)
        return {has: has(), places: places()}
    },
    then(it) {
        kinds(it.has) == ["BOB"]
        it.places[0].includes("A person to share with was not found") && it.places[1] == it.places[0]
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
        const error = trust(HOME, JIMS, "end")
        return {error, reached: reached("JIM"), has: has(), runs: ["JIMSAM", "SAMJIM", "SAMBOB"].map(runs)}
    },
    then(it) {
        it.error == ""
        it.reached == "JO"
        kinds(it.has) == ["BOB"]
        it.runs == [false, false, true]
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
