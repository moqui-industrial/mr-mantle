// A permission that comes with an app, and ends with it (HouseholdBundlePermission.appKey, service/mantle/party/Household.js; mr-home
// plan/design-home-auto.md §1.1). Bob and Ruth Jones organize Jones Household, Carol is a member who may add people, Sam is a child and
// Dan a guest. The apps are the spec's: chores, home, and purse, whose permission no organizer has.
// Run: ./moq test mr-mantle --spec HouseholdApps
const prefix = "HHQ"
const artifact = "mantle.spec.HouseholdApps"
const S = "mantle.party.HouseholdServices."
const I = "mantle.party.HouseholdInvitationServices."
const PERMISSION = "mantle.party.OrganizationPermission"
const password = "Lantern-quartz-41!"
const id = name => prefix + "_" + name
const Household = () => ec.resource.script("component://mr-mantle/service/mantle/party/Household.js")
const make = (entity, values) => call("create#" + entity, values)
const change = (entity, values) => call("update#" + entity, values)
const rows = (entity, conditions) =>
    Array.from(ec.entity.find(entity).condition(conditions).useCache(false).disableAuthz().list())
const open = list => list.filter(row => row.thruDate == null)
const at = {}
const JONES = () => ({organizationPartyId: at.HOME})

function system(action) {
    login("john.doe")
    const was = ec.artifactExecution.disableAuthz()
    try {
        return action()
    } finally {
        if (!was) ec.artifactExecution.enableAuthz()
    }
}
// A service with authorization on, as a user who signed in an hour ago (minutes), or as nobody: its answer, or {error}
function as(name, service, parameters, minutes = 60) {
    if (name) {
        ec.user.internalLoginUser(id(name))
        signedInAgo(minutes)
        ec.artifactExecution.push(artifact, "AT_OTHER", "AUTHZA_ALL", true)
    } else logout()
    try {
        const out = ec.service.sync().name(service).parameters(parameters).call() || {}
        return ec.message.hasError() ? {error: ec.message.getErrorsString()} : out
    } catch (error) {
        return {error: String(error.message)}
    } finally {
        ec.message.clearErrors()
        if (name) ec.artifactExecution.pop()
        login("john.doe")
    }
}
const account = (name, partyId) => {
    make("moqui.security.UserAccount", {userId: id(name), username: id(name), partyId})
    make("moqui.security.UserGroupMember", {userId: id(name), userGroupId: prefix, fromDate: 0})
}
function person(name) {
    make("mantle.party.Party", {partyId: id(name), partyTypeEnumId: "PtyPerson"})
    make("mantle.party.Person", {partyId: id(name), firstName: name, lastName: "Jones"})
    account(name, id(name))
}
const joined = (name, kind, bundle) =>
    Household().join({...JONES(), partyId: id(name), memberKindEnumId: "Hmk" + kind, householdBundleId: id(bundle)})
        .householdMemberId
const memberRow = name => rows("mantle.party.HouseholdMember", {householdMemberId: at[name]})[0]
const names = list =>
    list
        .map(row => row.userPermissionId.replace(prefix + "_", "").replace("HOUSEHOLD_", ""))
        .sort()
        .join()
const held = name => names(open(rows(PERMISSION, {userId: id(name), ...JONES()})))
const apps = name =>
    open(rows("mantle.party.HouseholdMemberApp", {householdMemberId: at[name]}))
        .map(row => row.appKey)
        .sort()
        .join()
const turn = (by, name, appKey, on) =>
    as(by, S + "store#MemberApps", {...JONES(), householdMemberId: at[name], appList: [{appKey, on}]}).error || ""
const give = (by, name, permission, on) =>
    as(by, S + "store#MemberPermissions", {
        ...JONES(),
        householdMemberId: at[name],
        permissionList: [{userPermissionId: id(permission), on}]
    }).error || ""
const offAndOn = (name, appKey) => {
    const said = turn("BOB", name, appKey, false)
    const between = held(name)
    return [said + turn("BOB", name, appKey, true), between, held(name)].join(" / ")
}
const inOne = body => ec.transaction.runRequireNew(null, null, body)
const keep = (name, appKey, isWanted) => system(() => inOne(() => Household().keepApp(memberRow(name), appKey, isWanted)))
const gives = (by, name, appKey) =>
    Array.from(
        Array.from(as(by, S + "get#Member", {...JONES(), householdMemberId: at[name]}).appList).find(row => row.appKey === appKey)
            .permissionIds
    )
        .map(each => each.replace(prefix + "_", ""))
        .sort()
        .join()
const newPerson = (firstName, kind, bundle) => ({
    ...JONES(),
    firstName,
    lastName: "Jones",
    memberKindEnumId: "Hmk" + kind,
    householdBundleId: id(bundle)
})

spec({
    stepwise: true,
    setupSpec() {
        system(() => {
            make("moqui.security.UserGroup", {userGroupId: prefix, description: "Household apps spec"})
            make("moqui.security.ArtifactGroup", {artifactGroupId: prefix, description: "Household apps spec"})
            make("moqui.security.ArtifactGroupMember", {
                artifactGroupId: prefix,
                artifactName: artifact,
                artifactTypeEnumId: "AT_OTHER",
                inheritAuthz: "Y"
            })
            make("moqui.security.ArtifactAuthz", {
                artifactAuthzId: prefix,
                userGroupId: prefix,
                artifactGroupId: prefix,
                authzTypeEnumId: "AUTHZT_ALLOW",
                authzActionEnumId: "AUTHZA_ALL"
            })
            make("moqui.security.ArtifactAuthzFilter", {artifactAuthzId: prefix, entityFilterSetId: "MANTLE_USER_ORG"})
            for (const name of ["DO", "EDIT", "SEE", "ADD", "OWN", "MONEY"])
                make("moqui.security.UserPermission", {userPermissionId: id(name), description: "Household apps spec " + name})
            // permissions: a name, "app:name" for one that comes with the app, and "?" before one that an organizer may add
            const bundle = (name, kind, permissions, appKeys, isExtra = "N") => {
                const householdBundleId = id(name)
                make("mantle.party.HouseholdBundle", {
                    householdBundleId,
                    memberKindEnumId: "Hmk" + kind,
                    description: name,
                    isExtra
                })
                const optional = word => (word.startsWith("?") ? "Y" : "N")
                for (const word of permissions) {
                    const [permission, appKey = null] = word.replace("?", "").split(":").reverse()
                    const userPermissionId =
                        permission.includes("_") || permission === permission.toLowerCase() ? permission : id(permission)
                    make("mantle.party.HouseholdBundlePermission", {
                        householdBundleId,
                        userPermissionId,
                        appKey,
                        isOptional: optional(word)
                    })
                }
                for (const word of appKeys)
                    make("mantle.party.HouseholdBundleApp", {
                        householdBundleId,
                        appKey: word.replace("?", ""),
                        isOptional: optional(word)
                    })
            }
            at.sealed = Array.from(UserSecurityChecks.sealedPermissions())[0]
            bundle(
                "ORGANIZER",
                "Member",
                [
                    "HOUSEHOLD_VIEW",
                    "HOUSEHOLD_MEMBER_MANAGE",
                    "HOUSEHOLD_ACCESS_MANAGE",
                    "chores:DO",
                    "chores:EDIT",
                    "home:SEE",
                    "home:ADD"
                ],
                ["today", "chores", "?home"]
            )
            bundle(
                "MEMBER",
                "Member",
                ["HOUSEHOLD_VIEW", "?HOUSEHOLD_MEMBER_MANAGE", "chores:DO", "chores:EDIT", "home:SEE"],
                ["today", "chores", "?home"]
            )
            // the last three are mistakes, which give nothing
            bundle(
                "CHILD",
                "Child",
                [
                    "HOUSEHOLD_VIEW",
                    "chores:DO",
                    "home:SEE",
                    "?home:ADD",
                    "purse:OWN",
                    "chores:HOUSEHOLD_ACCESS_MANAGE",
                    "chores:MONEY",
                    "chores:" + at.sealed
                ],
                ["today", "chores", "?home", "?purse"]
            )
            bundle("GUEST", "Guest", ["chores:DO"], ["today", "?chores"])
            bundle("MANAGER", "Member", ["MONEY"], [], "Y")
            for (const name of ["BOB", "RUTH", "CAROL", "SAM", "DAN", "ERIN", "FAY"]) person(name)
            at.HOME = call(S + "create#Household", {householdName: "Jones Household"}).organizationPartyId
            at.BOB = joined("BOB", "Member", "ORGANIZER")
            at.RUTH = joined("RUTH", "Member", "ORGANIZER")
            at.CAROL = joined("CAROL", "Member", "MEMBER")
            at.SAM = joined("SAM", "Child", "CHILD")
            at.DAN = joined("DAN", "Guest", "GUEST")
            make(PERMISSION, {
                ...JONES(),
                userId: id("CAROL"),
                partyId: id("CAROL"),
                userPermissionId: "HOUSEHOLD_MEMBER_MANAGE",
                fromDate: Date.now()
            })
        })
    }
})

feature(
    "a person starts with what comes with the apps they start with, and never with an organizer's, the money's or a sealed permission",
    {
        expect() {
            held("CAROL") == "DO,EDIT,MEMBER_MANAGE,VIEW"
            held("SAM") == "DO,VIEW"
            held("DAN") == ""
            gives("BOB", "SAM", "chores") == "DO"
            gives("BOB", "SAM", "home") == "SEE"
            gives("SAM", "SAM", "chores") == "DO"
            // nor by hand
            as(
                "BOB",
                S + "store#MemberPermissions",
                {
                    ...JONES(),
                    householdMemberId: at.SAM,
                    permissionList: [{userPermissionId: "HOUSEHOLD_ACCESS_MANAGE", on: true}]
                },
                0
            ).error.includes("PERMISSION_UNAVAILABLE")
        }
    }
)

feature("an app switch gives and ends what comes with the app, with no recent sign-in, by who organizes the household alone", {
    when() {
        const refused = [
            turn("CAROL", "SAM", "chores", false),
            turn("SAM", "SAM", "home", true),
            turn("DAN", "DAN", "chores", true)
        ]
        const off = turn("BOB", "SAM", "chores", false)
        const without = held("SAM")
        const [ended] = rows(PERMISSION, {userId: id("SAM"), userPermissionId: id("DO")})
        const on = turn("BOB", "SAM", "chores", true) + turn("BOB", "SAM", "home", true)
        return {refused, off, without, ended, on}
    },
    then({refused, off, without, ended, on}) {
        refused.every(said => said.includes("PERMISSION_DENIED")) == true
        off + on == ""
        without == "VIEW"
        ended.endedWithApp == "Y" && ended.thruDate != null
        held("SAM") == "DO,SEE,VIEW"
    }
})

feature("nobody gives by an app, or by a start with it, what they could not give", {
    when() {
        // no organizer has OWN, nor does their bundle list it
        const purse = turn("BOB", "SAM", "purse", true)
        const add = kind => as("CAROL", S + "add#Member", newPerson("Kit", kind, kind.toUpperCase()), 0).error || ""
        const holding = add("Child")
        turn("BOB", "CAROL", "chores", false)
        const without = add("Child")
        const invited = as("CAROL", I + "invite#Person", newPerson("Kim", "Child", "CHILD"), 0).error || ""
        turn("BOB", "CAROL", "chores", true)
        // one's own: the app is another organizer's to turn on, and so is what comes with it
        const own = [turn("BOB", "BOB", "home", true), give("BOB", "BOB", "SEE", true)]
        return {purse, holding, without, invited, own}
    },
    then({purse, holding, without, invited, own}) {
        purse.includes("PERMISSION_DENIED")
        apps("SAM") == "chores,home,today"
        held("SAM") == "DO,SEE,VIEW"
        holding == ""
        without.includes("PERMISSION_DENIED") && invited.includes("PERMISSION_DENIED")
        own.every(said => said.includes("PERMISSION_DENIED")) == true
        held("BOB") == "ACCESS_MANAGE,DO,EDIT,MEMBER_MANAGE,VIEW"
    }
})

feature("what an organizer took away does not come back with the app, and what they added stays without it", {
    when() {
        const took = give("BOB", "CAROL", "EDIT", false)
        const taken = offAndOn("CAROL", "chores")
        const shown = gives("BOB", "CAROL", "chores")
        // put back while the app is on it is the bundle's again
        const back = give("BOB", "CAROL", "EDIT", true)
        const again = offAndOn("CAROL", "chores")
        // given while the app is off, and one that the app does not bring
        turn("BOB", "SAM", "chores", false)
        const added = give("BOB", "SAM", "DO", true) + give("BOB", "SAM", "ADD", true)
        turn("BOB", "SAM", "chores", true)
        const stays = offAndOn("SAM", "chores")
        return {said: took + back + added, taken, shown, again, stays, home: offAndOn("SAM", "home")}
    },
    then({said, taken, shown, again, stays, home}) {
        said == ""
        taken == " / MEMBER_MANAGE,VIEW / DO,MEMBER_MANAGE,VIEW"
        shown == "DO"
        again == " / MEMBER_MANAGE,VIEW / DO,EDIT,MEMBER_MANAGE,VIEW"
        stays == " / ADD,DO,SEE,VIEW / ADD,DO,SEE,VIEW"
        home == " / ADD,DO,VIEW / ADD,DO,SEE,VIEW"
    }
})

feature(
    "with a change of kind an app that was turned on stays with what the new bundle ties to it, and nothing outlives the app",
    {
        when() {
            const to = (name, kind, bundle) => {
                const says = system(() => Household().changesTo(at.HOME, at[name], id(bundle)))
                const out = as("BOB", S + "change#MemberKind", {
                    ...JONES(),
                    householdMemberId: at[name],
                    memberKindEnumId: "Hmk" + kind,
                    householdBundleId: id(bundle)
                })
                if (out.error) return out.error
                at[name] = out.householdMemberId
                return [
                    names(says.permissions.map(userPermissionId => ({userPermissionId}))) === held(name),
                    apps(name),
                    held(name)
                ].join(" ")
            }
            const member = to("SAM", "Member", "MEMBER")
            const off = turn("BOB", "SAM", "home", false) + turn("BOB", "SAM", "chores", false)
            const without = held("SAM")
            // a guest is given no app that the guest's bundle only allows
            const guest = to("CAROL", "Guest", "GUEST")
            return {member, off, without, guest, back: to("CAROL", "Member", "MEMBER")}
        },
        then({member, off, without, guest, back}) {
            // DO was given by hand to the child, and is the member's by the bundle
            member == "true chores,home,today DO,EDIT,SEE,VIEW"
            off == ""
            without == "VIEW"
            guest == "true today "
            back == "true chores,today DO,EDIT,VIEW"
        }
    }
)

feature("a rule of an app turns it on for a guest with the first thing and off with the last, and for a member only on", {
    when() {
        const said = []
        const say = (name, answer) => said.push([answer, apps(name), held(name)].join(" "))
        say("DAN", keep("DAN", "chores", true))
        say("DAN", keep("DAN", "chores", true))
        // asked while the household is held
        say(
            "DAN",
            keep("DAN", "chores", () => false)
        )
        // an app that a guest may not have, and one that they start with
        say("DAN", keep("DAN", "home", true))
        say("DAN", keep("DAN", "today", false))
        // what was taken from them stays taken
        keep("DAN", "chores", true)
        give("BOB", "DAN", "DO", false)
        keep("DAN", "chores", false)
        say("DAN", keep("DAN", "chores", true))
        // of a child, as by a child who organizes nothing; purse brings what no organizer could give
        const child = system(() => joined("FAY", "Child", "CHILD"))
        at.FAY = child
        ec.user.internalLoginUser(id("SAM"))
        const on = inOne(() => Household().keepApp(memberRow("FAY"), "purse", true))
        login("john.doe")
        say("FAY", on)
        say("FAY", keep("FAY", "purse", false))
        return {said}
    },
    then({said}) {
        said ==
            [
                "true chores,today DO",
                "true chores,today DO",
                "false today ",
                "false today ",
                "true today ",
                "true chores,today ",
                "true chores,purse,today DO,OWN,VIEW",
                "true chores,purse,today DO,OWN,VIEW"
            ]
    }
})

feature("who left has nothing, and no rule of an app gives them anything", {
    when() {
        const left = memberRow("FAY")
        const ended = as("BOB", S + "end#Member", {...JONES(), householdMemberId: at.FAY, endReason: "Moved"}).error || ""
        return {
            ended,
            on: system(() => inOne(() => Household().keepApp(left, "home", true))),
            has: [apps("FAY"), held("FAY")].join("|")
        }
    },
    then({ended, on, has}) {
        ended == ""
        on == false
        has == "|"
    }
})

feature("for a person with no account what waits goes by the apps that are on for them then, and what was taken stays taken", {
    when() {
        const {householdMemberId, partyId} = as("BOB", S + "add#Member", newPerson("Lou", "Child", "CHILD"), 0)
        at.LOU = householdMemberId
        const switched = turn("BOB", "LOU", "home", true) + turn("BOB", "LOU", "chores", false)
        const waits = gives("BOB", "LOU", "home")
        system(() => account("LOU", partyId))
        const first = held("LOU")
        const become = to => system(() => change("moqui.security.UserAccount", {userId: id("LOU"), partyId: to}))
        // the account is nobody's for a time
        become(null)
        const none = held("LOU")
        turn("BOB", "LOU", "home", false)
        turn("BOB", "LOU", "chores", true)
        become(partyId)
        const second = held("LOU")
        become(null)
        turn("BOB", "LOU", "home", true)
        turn("BOB", "LOU", "chores", false)
        turn("BOB", "LOU", "chores", true)
        become(partyId)
        const third = held("LOU")
        become(null)
        const took = give("BOB", "LOU", "DO", false)
        become(partyId)
        return {switched, waits, first, none, second, third, took, taken: offAndOn("LOU", "chores")}
    },
    then({switched, waits, first, none, second, third, took, taken}) {
        switched + took == ""
        waits == "SEE"
        first == "SEE,VIEW"
        none == ""
        second == "DO,VIEW"
        third == "DO,SEE,VIEW"
        taken == " / SEE,VIEW / SEE,VIEW"
    }
})

feature(
    "an invitation gives what comes with the apps that are on as it is accepted, and a place that is taken over brings back nothing taken",
    {
        when() {
            const {householdMemberId} = as("BOB", S + "add#Member", newPerson("Max", "Child", "CHILD"), 0)
            at.MAX = householdMemberId
            const {householdInvitationId} = as("BOB", I + "invite#Person", {...JONES(), householdMemberId}, 0)
            const token = as(
                "BOB",
                I + "reveal#Link",
                {householdInvitationId, baseUrl: "https://home.example.com/"},
                0
            ).invitationUrl.split("/h/")[1]
            const says = () =>
                names(
                    Array.from(as(null, I + "get#InvitationSummary", {token}).userPermissionIds, userPermissionId => ({
                        userPermissionId
                    }))
                )
            const before = says()
            turn("BOB", "MAX", "chores", false)
            turn("BOB", "MAX", "home", true)
            const after = says()
            as(null, I + "accept#Invitation", {token, username: id("MAX"), newPassword: password, newPasswordVerify: password})
            const [{userId}] = rows("moqui.security.UserAccount", {username: id("MAX")})
            const has = names(open(rows(PERMISSION, {userId})))
            // Lou's account is somebody else's, and Erin, who has one, takes the place
            const lou = memberRow("LOU")
            system(() => change("moqui.security.UserAccount", {userId: id("LOU"), partyId: null}))
            at.ERIN = system(() => Household().takePlace(lou, id("ERIN"))).householdMemberId
            return {before, after, has, erin: held("ERIN"), taken: offAndOn("ERIN", "chores")}
        },
        then({before, after, has, erin, taken}) {
            before == "DO,VIEW"
            after == "SEE,VIEW"
            has == "SEE,VIEW"
            erin == "SEE,VIEW"
            taken == " / SEE,VIEW / SEE,VIEW"
        }
    }
)

feature("of switches and a change of kind at once the second sees the first", {
    when() {
        const work = (thread, {home, member, users, prefix}) => {
            ec.user.internalLoginUser(users[thread % users.length])
            signedInAgo(0)
            ec.artifactExecution.disableAuthz()
            const service = name => ec.service.sync().name("mantle.party.HouseholdServices." + name)
            const place = {organizationPartyId: home, householdMemberId: member}
            try {
                if (thread === 0)
                    service("change#MemberKind")
                        .parameters({...place, memberKindEnumId: "HmkMember", householdBundleId: prefix + "_MEMBER"})
                        .call()
                else
                    service("store#MemberApps")
                        .parameters({...place, appList: [{appKey: "chores", on: thread % 2 === 0}]})
                        .call()
            } catch (error) {
                // the place that a change of kind ended is not there any more
            }
            const said = ec.message.getErrorsString() || ""
            ec.message.clearErrors()
            return said
        }
        const said = Array.from(
            parallel(5, work, {home: at.HOME, member: at.ERIN, users: [id("BOB"), id("RUTH")], prefix}, {transaction: false})
        )
        const places = open(rows("mantle.party.HouseholdMember", {...JONES(), partyId: id("ERIN")}))
        at.ERIN = places[0].householdMemberId
        const on = rows("mantle.party.HouseholdMemberApp", {householdMemberId: at.ERIN}).filter(
            row => row.thruDate == null && row.appKey === "chores"
        )
        const grants = open(rows(PERMISSION, {userId: id("ERIN"), ...JONES()})).map(row => row.userPermissionId)
        return {said, places, on, grants}
    },
    then({said, places, on, grants}) {
        said.every(words => words === "" || words.includes("RECORD_UNAVAILABLE")) == true
        places.length == 1
        places[0].memberKindEnumId == "HmkMember"
        on.length == 1
        grants.sort() == ["HOUSEHOLD_VIEW", id("DO"), id("EDIT"), id("SEE")].sort()
    }
})
