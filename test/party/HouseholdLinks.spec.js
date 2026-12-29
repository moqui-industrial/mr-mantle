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
const CALL_LINK = "org.moqui.call.CallServices.create#CallLink"
const shared = {}

// the error of a service as the person in a household's request, or in a business's; they signed in this many minutes ago
function tried(name, home, service, parameters, minutes = 0, within = run => run()) {
    return as(name, home, () => {
        signedInAgo(minutes)
        try {
            within(() => call(service, parameters))
            return ec.message.getErrorsString() || ""
        } catch (error) {
            return String(error.message)
        } finally {
            ec.message.clearErrors()
        }
    })
}
const callLink = (name, home, more = {}, minutes) => tried(name, home, CALL_LINK, {name: "Homework", ...more}, minutes)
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
        // an agent's run of the child's, who keeps the permission from it
        const withheld = tried("SAM", HOME, CALL_LINK, {name: "Homework"}, 0, run => withWithheld({permissions: [LINK]}, run))
        return {before, permission, withheld, after: [HOME, OTHER, WORK].flatMap(home => all("SAM", home)).join("")}
    },
    then({before, permission, withheld, after}) {
        refused([withheld]) == "true"
        refused(before) == "true,true,true"
        refused([permission]) == "true"
        after == ""
    }
})

const LOCATIONS = "org.moqui.maps.LocationServices."
const INVITES = "org.moqui.chat.ChatInviteServices."
const GUEST_LINK = {audienceTypeEnumId: "LsaLink"}
// what a service answers the person, after a sign-in this many minutes ago
function answered(name, home, service, parameters, minutes = 0) {
    return as(name, home, () => {
        signedInAgo(minutes)
        try {
            const found = call(service, parameters) || {}
            return {...found, error: ec.message.getErrorsString() || ""}
        } catch (error) {
            return {error: String(error.message)}
        } finally {
            ec.message.clearErrors()
        }
    })
}
const shareWith = (name, entry) =>
    answered(name, HOME, LOCATIONS + "create#Share", {audienceList: [entry], thruDate: later(), label: "Way home"})
const update = (name, values) => answered(name, HOME, LOCATIONS + "update#Share", values).error

feature(
    "a guest from outside makes none in a request of no household either, and into the room of a household's record the household is asked",
    {
        when() {
            system(() => {
                make("moqui.security.UserGroup", {userGroupId: prefix + "_OUTSIDE", description: "Household links outside"})
                make("moqui.security.UserGroupPermission", {
                    userGroupId: prefix + "_OUTSIDE",
                    userPermissionId: "EXTERNAL_USER",
                    fromDate: 0
                })
                // by their place in the household, as HOME gives its group for guests
                make("moqui.security.UserGroupMember", {userGroupId: prefix + "_OUTSIDE", userId: id("DAN"), fromDate: 0, byHousehold: "Y"})
            })
            const guest = callLink("DAN", WORK)
            const chatRoomId = roomOf("CAROL")
            system(() => {
                const {workEffortId} = make("mantle.work.effort.WorkEffort", {
                    workEffortTypeEnumId: "WetTask",
                    workEffortName: "Fence",
                    ownerPartyId: HOME
                })
                call("update#moqui.chat.ChatRoom", {
                    chatRoomId,
                    recordEntityName: "mantle.work.effort.WorkEffort",
                    recordId: workEffortId
                })
            })
            return {guest, record: callLink("CAROL", WORK, {chatRoomId})}
        },
        then({guest, record}) {
            refused([guest, record]) == "true,true"
        }
    }
)

feature(
    "a guest link to a live location asks the household also when it is added, however its kind is written, and when it is to last longer",
    {
        when() {
            const plain = shareWith("CAROL", {audienceTypeEnumId: "LsaUser", userId: id("BOB")})
            const added = update("CAROL", {shareId: plain.shareId, addAudienceList: [GUEST_LINK]})
            const spaced = shareWith("CAROL", {audienceTypeEnumId: " LsaLink "}).error
            const {shareId} = shareWith("BOB", GUEST_LINK)
            const hours = count => new Date(Date.now() + count * 3600000)
            const allowed = update("BOB", {shareId, thruDate: hours(2)})
            system(() =>
                ec.entity
                    .find("mantle.party.OrganizationPermission")
                    .condition({userId: id("BOB"), userPermissionId: LINK})
                    .updateAll({thruDate: new Date(Date.now() - 1000)})
            )
            const longer = update("BOB", {shareId, thruDate: hours(3)})
            const kept = [update("BOB", {shareId, label: "Way back"}), update("BOB", {shareId, thruDate: hours(1)})].join("")
            // a share that has no such link
            const people = update("CAROL", {shareId: plain.shareId, thruDate: hours(3)})
            return {hasShares: !!plain.shareId && !!shareId, added, spaced, allowed, longer, kept, people}
        },
        then(it) {
            it.hasShares == true
            refused([it.added, it.spaced, it.longer]) == "true,true,true"
            it.allowed + it.kept + it.people == ""
        }
    }
)

feature(
    "who may give out no link of a household's room is offered none and shown no address, and who may says who they are first",
    {
        when() {
            system(() =>
                ec.entity
                    .find("mantle.party.OrganizationPermission")
                    .condition({userId: id("BOB"), userPermissionId: LINK})
                    .updateAll({thruDate: null})
            )
            const {chatRoomId} = as("BOB", HOME, () =>
                call("org.moqui.chat.ChatServices.create#Room", {
                    roomTypeEnumId: "CrtPrivate",
                    roomName: "House",
                    memberUserIdList: [id("CAROL")]
                })
            )
            system(() => {
                call("update#mantle.party.HouseholdProfile", {organizationPartyId: HOME, chatRoomId})
                ec.entity
                    .find("moqui.chat.ChatRoomMember")
                    .condition({chatRoomId, userId: id("CAROL")})
                    .updateAll({roleEnumId: "CmrModerator"})
            })
            const {chatInviteLinkId} = answered("BOB", HOME, INVITES + "create#InviteLink", {chatRoomId})
            answered("BOB", WORK, INVITES + "create#InviteLink", {chatRoomId: shared.BOB})
            const list = (name, minutes, workRoomId) => {
                const home = workRoomId ? WORK : HOME
                const {canMake, linkList} = answered(
                    name,
                    home,
                    INVITES + "find#InviteLinks",
                    {chatRoomId: workRoomId || chatRoomId},
                    minutes
                )
                return [
                    canMake,
                    ...Array.from(linkList || [], row => (row.path ? "shown" : row.pathWaits ? "waits" : "none"))
                ].join()
            }
            const picture = (name, minutes) =>
                answered(name, HOME, INVITES + "get#InviteQr", {chatInviteLinkId, baseUrl: "https://home.example.com"}, minutes)
            return {
                carol: list("CAROL"),
                bob: list("BOB"),
                bobLater: list("BOB", 30),
                // in a business's request it is the household's all the same, and that of any other room is as before
                work: [list("BOB", 30, chatRoomId), list("BOB", 30, shared.BOB)],
                pictures: [picture("CAROL").error, picture("BOB", 30).error, picture("BOB").url]
            }
        },
        then({carol, bob, bobLater, work, pictures}) {
            carol == "false,none"
            bob == "true,shown"
            bobLater == "true,waits"
            work == ["true,waits", "true,shown,shown"]
            pictures[0].includes(REFUSED) == true
            pictures[1].includes("Confirm it is you") == true
            pictures[2].startsWith("https://home.example.com/join/") == true
        }
    }
)
