// A household, its people and what each may do there (mantle.party.HouseholdServices, service/mantle/party/Household.js; mr-home
// plan/design-core-apps.md §3.5, §4). Bob Jones organizes Jones Household with Carol Jones, the child Sam and a guest, Dan; the
// Smith Household is another.
// Run: ./moq test mr-mantle --spec Household
const prefix = "HHD"
const artifact = "mantle.spec.Household"
const S = "mantle.party.HouseholdServices."
const password = "Lantern-quartz-41!"
const id = name => prefix + "_" + name
const Household = () => ec.resource.script("component://mr-mantle/service/mantle/party/Household.js")
const Access = () => ec.resource.script("component://mr-mantle/service/mantle/Access.js")
const make = (entity, values) => call("create#" + entity, values)
const rows = (entity, conditions) => Array.from(ec.entity.find(entity).condition(conditions).disableAuthz().list())
const open = list => list.filter(row => row.thruDate == null)
const homes = {}
const members = {}

function system(action) {
    login("john.doe")
    const was = ec.artifactExecution.disableAuthz()
    try {
        return action()
    } finally {
        if (!was) ec.artifactExecution.enableAuthz()
    }
}
// The service as the user with authorization on, as a screen calls it: its answer, or {error}. confirmed: they said who they are
// just now.
function as(name, service, parameters, confirmed = false) {
    login(name === "john.doe" ? name : id(name), name === "john.doe" ? undefined : password)
    if (confirmed)
        ec.service
            .sync()
            .name("org.moqui.sso.RecentAuthServices.reauthenticate#User")
            .parameters({password})
            .disableAuthz()
            .call()
    ec.artifactExecution.push(artifact, "AT_OTHER", "AUTHZA_ALL", true)
    try {
        const out =
            ec.service
                .sync()
                .name(service.includes(".") ? service : S + service)
                .parameters(parameters)
                .call() || {}
        return ec.message.hasError() ? {error: ec.message.getErrorsString()} : out
    } catch (error) {
        return {error: String(error.message)}
    } finally {
        ec.message.clearErrors()
        ec.artifactExecution.pop()
        login("john.doe")
    }
}
function account(name, partyId) {
    make("moqui.security.UserAccount", {userId: id(name), username: id(name), partyId})
    call("org.moqui.impl.UserServices.update#PasswordInternal", {
        userId: id(name),
        newPassword: password,
        newPasswordVerify: password,
        requirePasswordChange: "N"
    })
    make("moqui.security.UserGroupMember", {userId: id(name), userGroupId: prefix, fromDate: 0})
}
function person(name) {
    make("mantle.party.Party", {partyId: id(name), partyTypeEnumId: "PtyPerson"})
    make("mantle.party.Person", {partyId: id(name), firstName: name, lastName: "Jones"})
    account(name, id(name))
}
// as an accepted invitation brings a person in
const joined = (home, name, kind, bundle) =>
    Household().join({
        organizationPartyId: homes[home],
        partyId: id(name),
        memberKindEnumId: kind,
        householdBundleId: prefix + bundle
    }).householdMemberId
const held = (name, home = "JONES") =>
    open(rows("mantle.party.OrganizationPermission", {userId: id(name), organizationPartyId: homes[home]}))
        .map(row => row.userPermissionId.replace("HOUSEHOLD_", ""))
        .sort()
        .join()
const apps = householdMemberId =>
    open(rows("mantle.party.HouseholdMemberApp", {householdMemberId}))
        .map(row => row.appKey)
        .sort()
        .join()
const switchOne = (name, target, userPermissionId, on, confirmed) =>
    as(
        name,
        "store#MemberPermissions",
        {organizationPartyId: homes.JONES, householdMemberId: members[target], permissionList: [{userPermissionId, on}]},
        confirmed
    ).error || ""

spec({
    stepwise: true,
    setupSpec() {
        system(() => {
            make("moqui.security.UserGroup", {userGroupId: prefix, description: "Household spec"})
            make("moqui.security.ArtifactGroup", {artifactGroupId: prefix, description: "Household spec"})
            make("moqui.security.ArtifactGroupMember", {
                artifactGroupId: prefix,
                artifactName: artifact,
                artifactTypeEnumId: "AT_OTHER",
                inheritAuthz: "Y"
            })
            for (const userGroupId of [prefix, "ADMIN"]) {
                const artifactAuthzId = prefix + "_" + userGroupId
                make("moqui.security.ArtifactAuthz", {
                    artifactAuthzId,
                    userGroupId,
                    artifactGroupId: prefix,
                    authzTypeEnumId: "AUTHZT_ALLOW",
                    authzActionEnumId: "AUTHZA_ALL"
                })
                make("moqui.security.ArtifactAuthzFilter", {artifactAuthzId, entityFilterSetId: "MANTLE_USER_ORG"})
            }
            make("moqui.security.UserPermission", {userPermissionId: prefix + "_MONEY", description: "Household spec money"})
            const bundle = (name, memberKindEnumId, permissions, optional, appKeys, isExtra) => {
                const householdBundleId = prefix + name
                make("mantle.party.HouseholdBundle", {householdBundleId, memberKindEnumId, description: name, isExtra})
                for (const [ids, isOptional] of [
                    [permissions, "N"],
                    [optional, "Y"]
                ])
                    for (const userPermissionId of ids)
                        make("mantle.party.HouseholdBundlePermission", {householdBundleId, userPermissionId, isOptional})
                for (const appKey of appKeys) make("mantle.party.HouseholdBundleApp", {householdBundleId, appKey})
            }
            bundle(
                "_ORGANIZER",
                "HmkMember",
                ["HOUSEHOLD_VIEW", "HOUSEHOLD_MEMBER_MANAGE", "HOUSEHOLD_ACCESS_MANAGE", "HOUSEHOLD_LINK_SHARE"],
                [],
                ["today", "lab"]
            )
            bundle("_MEMBER", "HmkMember", ["HOUSEHOLD_VIEW", "HOUSEHOLD_LINK_SHARE"], ["HOUSEHOLD_MEMBER_MANAGE"], ["today"])
            bundle("_CHILD", "HmkChild", ["HOUSEHOLD_VIEW"], ["HOUSEHOLD_LINK_SHARE"], ["today", "chores"])
            bundle("_GUEST", "HmkGuest", [], [], ["today"])
            make("mantle.party.HouseholdBundleApp", {householdBundleId: prefix + "_ORGANIZER", appKey: "garden", isOptional: "Y"})
            bundle("_MANAGER", "HmkMember", [prefix + "_MONEY"], [], [], "Y")
            for (const name of ["BOB", "CAROL", "DAN", "ERIN"]) person(name)
        })
    }
})

feature("who runs the server sets up a household, and nobody else", {
    when() {
        const refused = as("BOB", "create#Household", {householdName: "Jones Household"})
        const made = ["Jones Household", "Smith Household"].map(householdName =>
            as("john.doe", "create#Household", {householdName, timeZone: "America/Denver"})
        )
        homes.JONES = made[0].organizationPartyId
        homes.SMITH = made[1].organizationPartyId
        return {refused, errors: made.map(out => out.error || "")}
    },
    then({refused, errors}) {
        refused.error.includes("PERMISSION_DENIED")
        errors.join("") == ""
        rows("mantle.party.PartyRole", {partyId: homes.JONES})
            .map(row => row.roleTypeId)
            .sort()
            .join() == "OrgHousehold,OrgInternal"
        rows("mantle.party.Party", {partyId: homes.JONES})[0].ownerPartyId == homes.JONES
    }
})

feature("a person comes in with what their bundle has, and a guest is nobody's staff", {
    when() {
        system(() => {
            members.BOB = joined("JONES", "BOB", "HmkMember", "_ORGANIZER")
            members.CAROL = joined("JONES", "CAROL", "HmkMember", "_MEMBER")
            members.DAN = joined("JONES", "DAN", "HmkGuest", "_GUEST")
            members.ERIN = joined("SMITH", "ERIN", "HmkMember", "_ORGANIZER")
        })
        const sam = as("BOB", "add#Member", {
            organizationPartyId: homes.JONES,
            firstName: "Sam",
            memberKindEnumId: "HmkChild",
            householdBundleId: prefix + "_CHILD"
        })
        members.SAM = sam.householdMemberId
        return {
            sam,
            related: name => open(rows("mantle.party.PartyRelationship", {fromPartyId: id(name), toPartyId: homes.JONES})).length,
            list: as("CAROL", "find#Members", {organizationPartyId: homes.JONES}).memberList
        }
    },
    then({sam, related, list}) {
        held("BOB") == "ACCESS_MANAGE,LINK_SHARE,MEMBER_MANAGE,VIEW"
        held("CAROL") == "LINK_SHARE,VIEW"
        apps(members.BOB) == "lab,today"
        related("CAROL") == 1
        related("DAN") == 0
        rows("mantle.party.Party", {partyId: sam.partyId})[0].ownerPartyId == homes.JONES
        apps(members.SAM) == "chores,today"
        Array.from(list)
            .map(row => [row.name, row.isOrganizer, row.hasAccount].join(" "))
            .join() == "BOB Jones true true,CAROL Jones false true,DAN Jones false true,Sam false false"
    }
})

feature("the name of a person with no account is changed by who may add them, and one with an account changes their own", {
    when() {
        const {householdMemberId, partyId} = as("BOB", "add#Member", {
            organizationPartyId: homes.JONES,
            firstName: "Naan",
            memberKindEnumId: "HmkChild",
            householdBundleId: prefix + "_CHILD"
        })
        const rename = (name, member) =>
            as(name, "rename#Member", {organizationPartyId: homes.JONES, householdMemberId: member, firstName: "Nan", lastName: "Jones"}).error || ""
        const said = [rename("CAROL", householdMemberId), rename("BOB", householdMemberId), rename("BOB", members.CAROL)]
        const {firstName, lastName} = rows("mantle.party.Person", {partyId})[0]
        as("BOB", "end#Member", {organizationPartyId: homes.JONES, householdMemberId, endReason: "x"})
        return {said, name: [firstName, lastName].join(" ")}
    },
    then({said, name}) {
        said[0].includes("PERMISSION_DENIED")
        said[1] == ""
        said[2].includes("NAME_IS_THEIRS")
        name == "Nan Jones"
    }
})

feature("a member manages nothing, and another household's people are not there to be found", {
    expect() {
        as("CAROL", "add#Member", {
            organizationPartyId: homes.JONES,
            firstName: "Pat",
            memberKindEnumId: "HmkChild",
            householdBundleId: prefix + "_CHILD"
        }).error.includes("PERMISSION_DENIED")
        switchOne("CAROL", "SAM", "HOUSEHOLD_LINK_SHARE", true).includes("PERMISSION_DENIED")
        as("ERIN", "find#Members", {organizationPartyId: homes.JONES}).error.includes("RECORD_UNAVAILABLE")
        as("john.doe", "find#Members", {organizationPartyId: homes.JONES}).error.includes("RECORD_UNAVAILABLE")
        as("ERIN", "end#Member", {
            organizationPartyId: homes.SMITH,
            householdMemberId: members.CAROL,
            endReason: "x"
        }).error.includes("RECORD_UNAVAILABLE")
        as("DAN", "find#Members", {organizationPartyId: homes.JONES}).error.includes("PERMISSION_DENIED")
    }
})

feature("an organizer gives what a person of the kind may have, once they can sign in", {
    expect() {
        switchOne("BOB", "SAM", "HOUSEHOLD_LINK_SHARE", true).includes("NO_ACCOUNT")
        system(() => {
            const partyId = rows("mantle.party.HouseholdMember", {householdMemberId: members.SAM})[0].partyId
            account("SAM", partyId)
        })
        held("SAM") == "VIEW"
        switchOne("BOB", "SAM", "HOUSEHOLD_LINK_SHARE", true) == ""
        held("SAM") == "LINK_SHARE,VIEW"
        switchOne("BOB", "SAM", "HOUSEHOLD_MEMBER_MANAGE", true).includes("PERMISSION_UNAVAILABLE")
        switchOne("BOB", "CAROL", "HOUSEHOLD_ACCESS_MANAGE", true).includes("PERMISSION_UNAVAILABLE")
        switchOne("CAROL", "CAROL", "HOUSEHOLD_MEMBER_MANAGE", true).includes("PERMISSION_DENIED")
        // giving up is one's own to do
        switchOne("CAROL", "CAROL", "HOUSEHOLD_LINK_SHARE", false) == ""
        held("CAROL") == "VIEW"
    }
})

feature("an account has what its person has in the household, for as long as it is theirs", {
    when() {
        const seats = name =>
            open(rows("moqui.security.UserGroupMember", {userId: id(name)})).filter(
                row => row.userGroupId === rows("mantle.party.HouseholdProfile", {organizationPartyId: homes.JONES})[0].audienceUserGroupId
            ).length
        const state = () => [held("SAM2") || "none", seats("SAM2")].join()
        const {partyId} = rows("mantle.party.HouseholdMember", {householdMemberId: members.SAM})[0]
        // beside another of theirs, it has what the person has there now
        system(() => account("SAM2", partyId))
        const second = state()
        const become = name => system(() => call("update#moqui.security.UserAccount", {userId: id("SAM2"), partyId: name}))
        become(id("ERIN"))
        const moved = state()
        const smith = held("SAM2", "SMITH")
        become(null)
        return {second, moved, smith, none: open(rows("mantle.party.OrganizationPermission", {userId: id("SAM2")})).length}
    },
    then({second, moved, smith, none}) {
        second == "LINK_SHARE,VIEW,1"
        moved == "none,0"
        smith == held("ERIN", "SMITH") && smith != ""
        none == 0
    }
})

feature("a person is told that somebody changed what they can use or do, and not of their own change", {
    when() {
        const told = name =>
            rows("moqui.security.user.NotificationMessageUser", {userId: id(name)}).filter(
                row =>
                    rows("moqui.security.user.NotificationMessage", {notificationMessageId: row.notificationMessageId})[0].topic ===
                    "HouseholdAccessChanged"
            ).length
        const app = (name, on) =>
            as("BOB", "store#MemberApps", {
                organizationPartyId: homes.JONES,
                householdMemberId: members[name],
                appList: [{appKey: name === "BOB" ? "lab" : "chores", on}]
            }).error || ""
        const before = [told("SAM"), told("BOB")]
        const errors = [app("SAM", false), app("SAM", true), app("BOB", false), app("BOB", true)].join("")
        return {errors, sam: told("SAM") - before[0], bob: told("BOB") - before[1]}
    },
    then({errors, sam, bob}) {
        errors == ""
        sam == 2
        bob == 0
    }
})

feature("who looks after the money is named once by an organizer, and after that by one who does", {
    expect() {
        switchOne("BOB", "CAROL", prefix + "_MONEY", true, true) == ""
        held("CAROL") == prefix + "_MONEY,VIEW"
        switchOne("BOB", "BOB", prefix + "_MONEY", true, true).includes("PERMISSION_DENIED")
        // it is theirs to give up, and then an organizer names somebody else
        switchOne("BOB", "CAROL", prefix + "_MONEY", false).includes("PERMISSION_DENIED")
        switchOne("CAROL", "CAROL", prefix + "_MONEY", false) == ""
        switchOne("BOB", "BOB", prefix + "_MONEY", true, true).includes("PERMISSION_DENIED")
        switchOne("BOB", "CAROL", prefix + "_MONEY", true, true) == ""
    }
})

feature("the only adult of a household takes the money up again", {
    when() {
        const money = on =>
            as(
                "ERIN",
                "store#MemberPermissions",
                {
                    organizationPartyId: homes.SMITH,
                    householdMemberId: members.ERIN,
                    permissionList: [{userPermissionId: prefix + "_MONEY", on}]
                },
                true
            ).error || ""
        return {answers: [money(true), money(false), money(true)]}
    },
    then({answers}) {
        answers.join("") == ""
        open(rows("mantle.party.OrganizationPermission", {userId: id("ERIN"), userPermissionId: prefix + "_MONEY"})).length == 1
    }
})

feature("a child becomes a member: the new bundle starts, what was added stays", {
    expect() {
        system(() =>
            make("mantle.party.HouseholdMemberApp", {
                householdMemberId: members.SAM,
                appKey: "extra",
                fromDate: 0,
                isAdjustment: "Y"
            })
        )
        const old = members.SAM
        const out = as("BOB", "change#MemberKind", {
            organizationPartyId: homes.JONES,
            householdMemberId: old,
            memberKindEnumId: "HmkMember",
            householdBundleId: prefix + "_MEMBER"
        })
        members.SAM = out.householdMemberId
        !!members.SAM && members.SAM != old
        rows("mantle.party.HouseholdMember", {householdMemberId: old})[0].thruDate != null
        apps(old) == ""
        apps(members.SAM) == "today"
        held("SAM") == "LINK_SHARE,VIEW"
    }
})

feature("a household keeps an organizer, and one who leaves keeps nothing there", {
    expect() {
        const leave = () =>
            as("BOB", "end#Member", {organizationPartyId: homes.JONES, householdMemberId: members.BOB}).error || ""
        leave().includes("LAST_ORGANIZER")
        held("BOB") == "ACCESS_MANAGE,LINK_SHARE,MEMBER_MANAGE,VIEW"
        const promoted = as(
            "BOB",
            "change#MemberKind",
            {organizationPartyId: homes.JONES, householdMemberId: members.CAROL, householdBundleId: prefix + "_ORGANIZER"},
            true
        )
        members.CAROL = promoted.householdMemberId
        !!members.CAROL
        // an app that the bundle does not start with is the other organizer's to turn on
        const garden = name =>
            as("BOB", "store#MemberApps", {
                organizationPartyId: homes.JONES,
                householdMemberId: members[name],
                appList: [{appKey: "garden", on: true}]
            }).error || ""
        garden("BOB").includes("PERMISSION_DENIED")
        garden("CAROL") == ""
        leave() == ""
        held("BOB") == ""
        apps(members.BOB) == ""
        open(rows("mantle.party.PartyRelationship", {fromPartyId: id("BOB"), toPartyId: homes.JONES})).length == 0
        // the household's group, which its shares name, has its members and children, and nothing it allows
        const {audienceUserGroupId} = rows("mantle.party.HouseholdProfile", {organizationPartyId: homes.JONES})[0]
        const group = {userGroupId: audienceUserGroupId}
        open(rows("moqui.security.UserGroupMember", group))
            .map(row => row.userId)
            .sort() == [id("CAROL"), id("SAM")]
        rows("moqui.security.UserGroupPermission", group).length + rows("moqui.security.ArtifactAuthz", group).length == 0
        as("CAROL", "end#Member", {organizationPartyId: homes.JONES, householdMemberId: members.DAN}).error.includes(
            "REASON_REQUIRED"
        )
        ;(as("CAROL", "end#Member", {
            organizationPartyId: homes.JONES,
            householdMemberId: members.DAN,
            endReason: "The visit is over"
        }).error || "") == ""
        as("BOB", "find#Members", {organizationPartyId: homes.JONES}).error.includes("RECORD_UNAVAILABLE")
    }
})

feature("an account made after a person's first one was closed has what the person has there, as a member and as the only organizer", {
    when() {
        homes.LANE = as("john.doe", "create#Household", {householdName: "Lane Household"}).organizationPartyId
        const store = (name, userPermissionId, on) =>
            as(name, "store#MemberPermissions", {
                organizationPartyId: homes.LANE,
                householdMemberId: members.HANK,
                permissionList: [{userPermissionId, on}]
            }).error || ""
        system(() => {
            for (const name of ["GAIL", "HANK"]) person(name)
            members.GAIL = joined("LANE", "GAIL", "HmkMember", "_ORGANIZER")
            members.HANK = joined("LANE", "HANK", "HmkMember", "_MEMBER")
        })
        const errors = [store("GAIL", "HOUSEHOLD_LINK_SHARE", false), store("GAIL", "HOUSEHOLD_MEMBER_MANAGE", true)]
        // locked for a time after failed sign-ins, the only organizer is one still
        const organizing = disabledDateTime =>
            system(() => {
                call("update#moqui.security.UserAccount", {userId: id("GAIL"), disabled: "Y", disabledDateTime})
                return Array.from(Household().organizers(homes.LANE)).join()
            })
        const locked = organizing(Date.now())
        const closed = organizing(null)
        system(() => {
            for (const name of ["GAIL", "HANK"]) {
                call("update#moqui.security.UserAccount", {userId: id(name), disabled: "Y"})
                account(name + "2", id(name))
            }
        })
        const found = {organizer: held("GAIL2", "LANE"), member: held("HANK2", "LANE")}
        errors.push(store("GAIL2", "HOUSEHOLD_LINK_SHARE", true))
        return {...found, errors, locked, closed, given: held("HANK2", "LANE")}
    },
    then({organizer, member, errors, locked, closed, given}) {
        errors.join("") == ""
        locked == id("GAIL") && closed == ""
        organizer == "ACCESS_MANAGE,LINK_SHARE,MEMBER_MANAGE,VIEW"
        member == "MEMBER_MANAGE,VIEW"
        given == "LINK_SHARE,MEMBER_MANAGE,VIEW"
    }
})

feature("an account that comes back to its person has what was not taken from them, and nobody has it by the account meanwhile", {
    when() {
        const become = (name, person) =>
            system(() => call("update#moqui.security.UserAccount", {userId: id(name), partyId: person && id(person)}))
        const [organizer, starts] = ["ACCESS_MANAGE,LINK_SHARE,MEMBER_MANAGE,VIEW", "LINK_SHARE,VIEW"]
        homes.MOSS = as("john.doe", "create#Household", {householdName: "Moss Household"}).organizationPartyId
        system(() => {
            for (const name of ["KIT", "LEE", "NED"]) person(name)
            // Ned is in the household and has no account yet
            call("update#moqui.security.UserAccount", {userId: id("NED"), partyId: null})
            members.KIT = joined("MOSS", "KIT", "HmkMember", "_ORGANIZER")
            joined("MOSS", "NED", "HmkMember", "_MEMBER")
            members.LEE = joined("MOSS", "LEE", "HmkMember", "_MEMBER")
            account("LEE2", id("LEE"))
        })
        const has = name => held(name, "MOSS")
        const found = {first: has("KIT") === organizer && has("NED") === ""}
        // the only organizer's account by mistake another member's, who has by it what a member starts with, and back
        become("KIT", "NED")
        found.others = has("KIT") === starts
        become("KIT", "KIT")
        found.back = has("KIT") === organizer
        // nobody's for a time, and theirs by another account
        become("KIT", null)
        become("NED", "KIT")
        found.none = has("KIT") === ""
        found.other = has("NED") === organizer
        // what an organizer takes from the person while one of their accounts is away does not come back with it
        become("LEE2", null)
        found.taken = as("NED", "store#MemberPermissions", {
            organizationPartyId: homes.MOSS,
            householdMemberId: members.LEE,
            permissionList: [{userPermissionId: "HOUSEHOLD_LINK_SHARE", on: false}]
        }).error
        become("LEE2", "LEE")
        found.without = has("LEE2") === "VIEW"
        return found
    },
    then({first, others, back, none, other, taken, without}) {
        first && others && back
        none && other
        !taken
        without
    }
})

feature("while a person has no account, what the next one gets is shown as theirs and an organizer takes it", {
    when() {
        const become = (names, person) =>
            system(() => {
                for (const name of names)
                    call("update#moqui.security.UserAccount", {userId: id(name), partyId: person && id(person)})
            })
        const {MOSS: organizationPartyId} = homes
        const manage = "HOUSEHOLD_MEMBER_MANAGE"
        const lee = {organizationPartyId, householdMemberId: members.LEE}
        // Kit organizes the household by the account NED, and Lee has two
        const store = on => as("NED", "store#MemberPermissions", {...lee, permissionList: [{userPermissionId: manage, on}]}).error
        const shown = () =>
            Array.from(as("NED", "get#Member", lee).permissionList)
                .filter(row => row.on)
                .map(row => row.userPermissionId.replace("HOUSEHOLD_", ""))
                .sort()
                .join()
        const found = {given: store(true)}
        become(["NED"], null)
        found.ended = as("LEE", "end#Member", {organizationPartyId, householdMemberId: members.KIT, endReason: "Moved out"}).error
        become(["NED"], "KIT")
        become(["LEE", "LEE2"], null)
        found.waits = shown()
        // the page saved as it is shown changes nothing
        found.same = store(true)
        found.stillWaits = shown()
        found.taken = store(false)
        found.left = shown()
        become(["LEE"], "LEE")
        found.back = held("LEE", "MOSS")
        return found
    },
    then({given, ended, waits, same, stillWaits, taken, left, back}) {
        !given && !same && !taken
        // who organizes the household is ended by an organizer alone, also while they have no account
        ended.includes("PERMISSION_DENIED")
        waits == "MEMBER_MANAGE,VIEW"
        stillWaits == waits
        left == "VIEW"
        back == "VIEW"
    }
})

feature("a seat in the household's group is had by being there, and not ended by hand", {
    when() {
        const userGroupId = rows("mantle.party.HouseholdProfile", {organizationPartyId: homes.LANE})[0].audienceUserGroupId
        const seats = () =>
            open(rows("moqui.security.UserGroupMember", {userId: id("GAIL2"), userGroupId})).map(row => row.userGroupMemberId)
        const before = seats()
        system(() =>
            call("update#moqui.security.UserGroupMember", {userGroupMemberId: before[0], thruDate: ec.user.nowTimestamp})
        )
        return {before: before.length, after: seats().length}
    },
    then({before, after}) {
        before == 1
        after == 1
    }
})

feature("two parties that are one person: the place, what each account may do and what they were chosen for go with the merge", {
    when() {
        const merge = (to, from) => {
            try {
                call("mantle.party.DuplicateServices.merge#Parties", {toPartyId: id(to), fromPartyId: id(from)})
                return ""
            } catch (error) {
                ec.message.clearErrors()
                return String(error.message)
            }
        }
        return system(() => {
            for (const name of ["IDA", "IDA2", "JUNE"]) person(name)
            homes.PARK = as("john.doe", "create#Household", {householdName: "Park Household"}).organizationPartyId
            ec.artifactExecution.disableAuthz()
            members.IDA = joined("PARK", "IDA", "HmkMember", "_ORGANIZER")
            joined("PARK", "JUNE", "HmkMember", "_MEMBER")
            joined("LANE", "IDA2", "HmkGuest", "_GUEST")
            const {recordAudiencePartyId} = make("mantle.party.RecordAudienceParty", {
                recordEntityName: "mantle.work.effort.WorkEffort",
                recordId: prefix,
                organizationPartyId: homes.PARK,
                partyId: id("IDA"),
                permissionEnumId: "AupView",
                fromDate: 0
            })
            const both = merge("IDA", "JUNE")
            const done = merge("IDA2", "IDA")
            return {
                both,
                done,
                chosen: rows("mantle.party.RecordAudienceParty", {recordAudiencePartyId})[0].partyId,
                place: open(rows("mantle.party.HouseholdMember", {partyId: id("IDA2")}))
                    .map(row => row.organizationPartyId)
                    .sort()
            }
        })
    },
    then({both, done, chosen, place}) {
        both.includes("HOUSEHOLD_PLACE_CONFLICT")
        done == ""
        chosen == id("IDA2")
        place == [homes.PARK, homes.LANE].sort()
        held("IDA", "PARK") == "ACCESS_MANAGE,LINK_SHARE,MEMBER_MANAGE,VIEW"
        held("IDA2", "PARK") == "ACCESS_MANAGE,LINK_SHARE,MEMBER_MANAGE,VIEW"
        apps(members.IDA) == "lab,today"
    }
})

feature("a household's own person is not there for a business's contact administrator to merge", {
    when() {
        system(() => {
            const group = prefix + "_CONTACTS"
            make("moqui.security.UserGroup", {userGroupId: group, description: "Household spec contacts"})
            make("moqui.security.UserGroupPermission", {userGroupId: group, userPermissionId: "CONTACT_ADMIN", fromDate: 0})
            make("moqui.security.UserGroupMember", {userGroupId: group, userId: id("ERIN"), fromDate: 0})
            for (const [name, ownerPartyId] of [["PAT", homes.LANE], ["PAT2", null], ["PAT3", null]]) {
                make("mantle.party.Party", {partyId: id(name), partyTypeEnumId: "PtyPerson", ownerPartyId})
                make("mantle.party.Person", {partyId: id(name), firstName: "Pat", lastName: "Lane"})
            }
        })
        const check = from =>
            as("ERIN", "mantle.party.DuplicateServices.check#PartyMerge", {toPartyId: id("PAT2"), fromPartyId: id(from)}).reasonCode
        return {theirs: check("PAT"), shared: check("PAT3")}
    },
    then({theirs, shared}) {
        theirs == "RECORD_UNAVAILABLE"
        shared == null
    }
})
