// Who makes a link into a call or a chat room, or to a live location, where households are (service/LinkHousehold.secas.xml,
// service/mantle/party/HouseholdShares.js; mr-home plan/design-core-apps.md §4.7, §11.2): in a household's request and of a household's room, who has
// HOUSEHOLD_LINK_SHARE there. Bob Jones organizes Jones Household and has it, Carol Jones lives there and has it not, Dan is a guest, and Sam is a child
// there and in Smith Household, for whom the policy of the account counts in both.
// Run: ./moq test mr-mantle --spec HouseholdLinks
const prefix = "HHLK"
const [HOME, OTHER] = [prefix + "_HOME", prefix + "_HOME2"]
const LINK = "HOUSEHOLD_LINK_SHARE"
const {id, system, make, organization, person, member, allow, as, grant} = ec.resource
    .script("component://mr-mantle/test/party/HouseholdFixture.js")
    .fixture({prefix, artifact: "mantle.spec.HouseholdLinks", call, login})
const WORK = undefined
const later = () => new Date(Date.now() + 3600000)
const shared = {}

// the error of a service as the person in a household's request, or in a business's; they signed in this many minutes ago
function tried(name, home, service, parameters, minutes = 0) {
    return as(name, home, () => {
        signedInAgo(minutes)
        try {
            call(service, parameters)
            return ec.message.getErrorsString() || ""
        } catch (error) {
            return String(error.message)
        } finally {
            ec.message.clearErrors()
        }
    })
}
const callLink = (name, home, more = {}, minutes) =>
    tried(name, home, "org.moqui.call.CallServices.create#CallLink", {name: "Homework", ...more}, minutes)
const roomLink = (name, home, chatRoomId) =>
    tried(name, home, "org.moqui.chat.ChatInviteServices.create#InviteLink", {chatRoomId})
const location = (name, home, entry) =>
    tried(name, home, "org.moqui.maps.LocationServices.create#Share", {
        audienceList: [entry],
        thruDate: later(),
        label: "Way home"
    })
const locationLink = (name, home) => location(name, home, {audienceTypeEnumId: "LsaLink"})
// a private room of the person's own
const roomOf = name =>
    as(
        name,
        WORK,
        () => call("org.moqui.chat.ChatServices.create#Room", {roomTypeEnumId: "CrtPrivate", roomName: name + " room"}).chatRoomId
    )
const all = (name, home) => [callLink(name, home), roomLink(name, home, shared[name]), locationLink(name, home)]
const REFUSED = "An organizer of the household says who may give out a link"
const refused = list => list.map(text => text.includes(REFUSED)).join()

spec({
    stepwise: true,
    setupSpec() {
        system(() => {
            organization(HOME, "Jones Household", true)
            organization(OTHER, "Smith Household", true)
            make("moqui.security.UserGroup", {userGroupId: prefix + "_USERS", description: "Household links users"})
            make("moqui.security.UserGroup", {userGroupId: prefix + "_CHILDREN", description: "Household links children"})
            make("moqui.security.UserGroupPermission", {
                userGroupId: prefix + "_CHILDREN",
                userPermissionId: "GUARDED_ACCOUNT",
                fromDate: 0
            })
            grant(prefix, prefix + "_USERS", ["MANTLE_USER_ORG"])
            for (const name of ["BOB", "CAROL", "DAN", "PAT"]) person(name, HOME, [])
            person("SAM", HOME, [], [prefix + "_CHILDREN"])
            make("mantle.party.HouseholdProfile", {organizationPartyId: OTHER})
            member("BOB", HOME, "HmkMember")
            member("CAROL", HOME, "HmkMember")
            member("SAM", HOME, "HmkChild")
            member("SAM", OTHER, "HmkChild")
            member("DAN", HOME, "HmkGuest")
            allow("BOB", HOME, LINK)
        })
        for (const name of ["BOB", "CAROL", "DAN", "SAM", "PAT"]) shared[name] = roomOf(name)
        // the household's own room, with Carol's as it
        system(() => make("mantle.party.HouseholdProfile", {organizationPartyId: HOME, chatRoomId: shared.CAROL}))
    }
})

feature("in a household's request who has the right makes one, after a recent sign-in, and nobody else", {
    expect() {
        all("BOB", HOME).join("") == ""
        callLink("BOB", HOME, {}, 30).includes("Confirm it is you") == true
        refused(all("CAROL", HOME)) == "true,true,true"
        refused(all("DAN", HOME)) == "true,true,true"
        refused(all("SAM", HOME)) == "true,true,true"
    }
})

feature("a live location is shared with a person as before", {
    expect() {
        location("CAROL", HOME, {audienceTypeEnumId: "LsaUser", userId: id("BOB")}).includes(REFUSED) == false
    }
})

feature("in a business's request only a link into a household's room asks the household", {
    expect() {
        callLink("CAROL", WORK) == ""
        locationLink("CAROL", WORK) == ""
        callLink("CAROL", WORK, {}, 30) == ""
        // the household's room
        refused([roomLink("CAROL", WORK, shared.CAROL), callLink("CAROL", WORK, {chatRoomId: shared.CAROL})]) == "true,true"
        // who is in no household is asked nothing, and a room they are not in is not there
        all("PAT", WORK).join("") == ""
        roomLink("PAT", WORK, shared.CAROL).includes("Chat room not found") == true
        callLink("PAT", WORK, {chatRoomId: shared.CAROL}).includes("Chat room not found") == true
    }
})

feature("a child has one policy, in each household and in no household's request", {
    when() {
        const before = [HOME, OTHER, WORK].map(home => callLink("SAM", home))
        // the permission of one household does not do it alone
        system(() => allow("SAM", HOME, LINK))
        const permission = callLink("SAM", HOME)
        system(() => {
            login(id("BOB"))
            call("org.moqui.agent.AccountPolicyServices.store#AccountPolicy", {userId: id("SAM"), allowLinks: true})
        })
        return {before, permission, after: [HOME, OTHER, WORK].flatMap(home => all("SAM", home)).join("")}
    },
    then({before, permission, after}) {
        refused(before) == "true,true,true"
        refused([permission]) == "true"
        after == ""
    }
})
