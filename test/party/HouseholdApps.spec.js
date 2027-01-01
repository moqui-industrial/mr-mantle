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
const keep = (name, appKey, what) => system(() => inOne(() => Household().keepApp(memberRow(name), appKey, what)))
// What a rule of an app says: a thing is given now, one that was there is written again, and the last is gone
const [GIVEN, THERE, NONE] = [{isGiven: true}, {isWanted: true}, {isWanted: false}]
// What an action answers in a transaction that is rolled back
function rolledBack(action) {
    const began = ec.transaction.begin(null)
    try {
        return system(action)
    } finally {
        ec.transaction.rollback(began, "Household apps spec", null)
    }
}
const gives = (by, name, appKey, field = "permissionIds") => {
    const {appList} = as(by, S + "get#Member", {...JONES(), householdMemberId: at[name]})
    const ids = Array.from(Array.from(appList).find(row => row.appKey === appKey)[field])
    return names(ids.map(userPermissionId => ({userPermissionId})))
}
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
                ["today", "chores", "?home", "?garden"]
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
            bundle("TEEN", "Child", ["HOUSEHOLD_VIEW", "purse:OWN"], ["today", "?purse"])
            bundle("GUEST", "Guest", ["chores:DO"], ["today", "?chores", "?garden"])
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

feature(
    "for a place with an app an organizer invites whatever it brings, and who only adds people what they may give themselves",
    {
        when() {
            const add = name => {
                const made = as("BOB", S + "add#Member", newPerson(name, "Child", "CHILD"), 0)
                at[name] = made.householdMemberId
                return made.partyId
            }
            const invite = (by, name) => as(by, I + "invite#Person", {...JONES(), householdMemberId: at[name]}, 0)
            const link = (by, {householdInvitationId}) =>
                as(by, I + "reveal#Link", {householdInvitationId, baseUrl: "https://home.example.com/"}, 0).invitationUrl.split(
                    "/h/"
                )[1]
            const step = token => as(null, I + "get#InvitationSummary", {token}).step
            // Carol has the link: what the place gets after it, and she does not have, is not hers by it
            add("KIT")
            const byCarol = invite("CAROL", "KIT")
            const token = link("CAROL", byCarol)
            const steps = [step(token)]
            turn("BOB", "KIT", "home", true)
            steps.push(step(token))
            // nor one that she makes then, which would go where she says
            add("LEA")
            turn("BOB", "LEA", "home", true)
            const refused = invite("CAROL", "LEA").error
            // Bob could not turn purse on
            keep("LEA", "purse", GIVEN)
            const byBob = link("BOB", invite("BOB", "LEA"))
            as(null, I + "accept#Invitation", {
                token: byBob,
                username: id("LEA"),
                newPassword: password,
                newPasswordVerify: password
            })
            const [{userId}] = rows("moqui.security.UserAccount", {username: id("LEA")})
            // the same right by hand, which waits for an account of theirs, is asked for
            const partyId = add("NED")
            system(() =>
                make(PERMISSION, {
                    ...JONES(),
                    userId: id("FAY"),
                    partyId,
                    userPermissionId: id("OWN"),
                    fromDate: Date.now(),
                    thruDate: Date.now(),
                    endedWithAccount: "Y"
                })
            )
            keep("NED", "purse", GIVEN)
            return {steps, refused, has: names(open(rows(PERMISSION, {userId}))), byHand: invite("BOB", "NED").error}
        },
        then({steps, refused, has, byHand}) {
            steps.join() == "invitation,spent"
            refused.includes("PERMISSION_DENIED")
            has == "DO,OWN,SEE,VIEW"
            byHand.includes("PERMISSION_DENIED")
        }
    }
)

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
        const byHand = gives("BOB", "SAM", "chores", "byHandIds")
        const home = offAndOn("SAM", "home")
        // given and taken while the app is off: it does not come, and the page does not say so
        turn("BOB", "SAM", "home", false)
        const undone = give("BOB", "SAM", "SEE", true) + give("BOB", "SAM", "SEE", false)
        const without = [gives("BOB", "SAM", "home"), offAndOn("SAM", "home")].join()
        return {said: took + back + added + undone, taken, shown, again, stays, home, byHand, without}
    },
    then({said, taken, shown, again, stays, home, byHand, without}) {
        said == ""
        taken == " / MEMBER_MANAGE,VIEW / DO,MEMBER_MANAGE,VIEW"
        shown == "DO"
        again == " / MEMBER_MANAGE,VIEW / DO,EDIT,MEMBER_MANAGE,VIEW"
        stays == " / ADD,DO,SEE,VIEW / ADD,DO,SEE,VIEW"
        home == " / ADD,DO,VIEW / ADD,DO,SEE,VIEW"
        byHand == "DO"
        without == ", / ADD,DO,VIEW / ADD,DO,VIEW"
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
            // a guest is given no app that the guest's bundle only allows, and one that a rule turned on ends with the last thing still
            keep("CAROL", "garden", GIVEN)
            const guest = to("CAROL", "Guest", "GUEST")
            keep("CAROL", "garden", NONE)
            return {member, off, without, guest, back: to("CAROL", "Member", "MEMBER")}
        },
        then({member, off, without, guest, back}) {
            // DO was given by hand to the child, and is the member's by the bundle
            member == "true chores,home,today DO,EDIT,SEE,VIEW"
            off == ""
            without == "VIEW"
            guest == "true garden,today "
            back == "true chores,today DO,EDIT,VIEW"
        }
    }
)

feature("a rule of an app turns it on for a guest with a thing that is given and off with the last, and for a member only on", {
    when() {
        const said = []
        const say = (name, appKey, what) => said.push([keep(name, appKey, what), apps(name), held(name)].join(" "))
        say("DAN", "chores", GIVEN)
        // asked while the household is held
        say("DAN", "chores", {isWanted: () => false})
        say("DAN", "chores", THERE)
        say("DAN", "chores", GIVEN)
        // an app that a guest may not have, and one that they start with
        say("DAN", "home", GIVEN)
        say("DAN", "today", NONE)
        // a closed household is only read
        const closed = rolledBack(() => {
            change("mantle.party.HouseholdProfile", {...JONES(), closedDate: Date.now()})
            const rule = what => Household().keepApp(memberRow("DAN"), "chores", what)
            return [rule(NONE), apps("DAN")].join(" ")
        })
        // what was taken from them stays taken
        give("BOB", "DAN", "DO", false)
        keep("DAN", "chores", NONE)
        say("DAN", "chores", GIVEN)
        // an organizer's hand wins: what they turned on stays without a thing, and what they turned off stays off whatever is given
        keep("DAN", "chores", NONE)
        const byHand = turn("BOB", "DAN", "chores", true)
        say("DAN", "chores", NONE)
        const off = turn("BOB", "DAN", "chores", false)
        say("DAN", "chores", THERE)
        say("DAN", "chores", GIVEN)
        // of a child, as by a child who organizes nothing; purse brings what no organizer could give
        at.FAY = system(() => joined("FAY", "Child", "CHILD"))
        ec.user.internalLoginUser(id("SAM"))
        inOne(() => Household().keepApp(memberRow("FAY"), "purse", GIVEN))
        login("john.doe")
        say("FAY", "purse", NONE)
        return {said, closed, switched: byHand + off}
    },
    then({said, closed, switched}) {
        switched == ""
        closed == "false chores,today"
        said ==
            [
                "true chores,today DO",
                "false today ",
                "false today ",
                "true chores,today DO",
                "false chores,today DO",
                "true chores,today DO",
                "true chores,today ",
                "true chores,today ",
                "false today ",
                "false today ",
                "true chores,purse,today DO,OWN,VIEW"
            ]
    }
})

feature("a change of kind with an app that stays gives by it only what who makes the change may give", {
    when() {
        const taken = give("BOB", "FAY", "OWN", false)
        const changed = as("BOB", S + "change#MemberKind", {
            ...JONES(),
            householdMemberId: at.FAY,
            memberKindEnumId: "HmkChild",
            householdBundleId: id("TEEN")
        }).error
        return {taken, changed}
    },
    then({taken, changed}) {
        taken == ""
        changed.includes("PERMISSION_DENIED")
        held("FAY") == "DO,VIEW"
    }
})

feature("who left has nothing, and no rule of an app gives them anything", {
    when() {
        const left = memberRow("FAY")
        const ended = as("BOB", S + "end#Member", {...JONES(), householdMemberId: at.FAY, endReason: "Moved"}).error || ""
        return {
            ended,
            on: system(() => inOne(() => Household().keepApp(left, "home", GIVEN))),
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
        become(partyId)
        const third = held("LOU")
        become(null)
        // what waits again as the app is on again is there to be taken
        turn("BOB", "LOU", "chores", false)
        turn("BOB", "LOU", "chores", true)
        const took = give("BOB", "LOU", "DO", false)
        become(partyId)
        const taken = offAndOn("LOU", "chores")
        // a bundle that has more later on gives it to no second account
        const other = rolledBack(() => {
            make("mantle.party.HouseholdBundlePermission", {
                householdBundleId: id("CHILD"),
                userPermissionId: id("EDIT"),
                appKey: "chores"
            })
            account("LOU2", partyId)
            return held("LOU2")
        })
        return {switched, waits, first, none, second, third, took, taken, other}
    },
    then({switched, waits, first, none, second, third, took, taken, other}) {
        switched + took == ""
        waits == "SEE"
        first == "SEE,VIEW"
        none == ""
        second == "DO,VIEW"
        third == "DO,SEE,VIEW"
        other == "SEE,VIEW"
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
            // with home off, which brings back what ended with it
            turn("BOB", "LOU", "home", false)
            const lou = memberRow("LOU")
            system(() => change("moqui.security.UserAccount", {userId: id("LOU"), partyId: null}))
            at.ERIN = system(() => Household().takePlace(lou, id("ERIN"))).householdMemberId
            const erin = held("ERIN")
            turn("BOB", "ERIN", "home", true)
            return {before, after, has, erin, taken: offAndOn("ERIN", "chores")}
        },
        then({before, after, has, erin, taken}) {
            before == "DO,VIEW"
            after == "SEE,VIEW"
            has == "SEE,VIEW"
            erin == "VIEW"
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

feature("an account goes to nobody as its person's place ends, and neither waits for the other", {
    when() {
        const [{userId}] = rows("moqui.security.UserAccount", {username: id("MAX")})
        const kept = memberRow("MAX").managesSignIn
        const work = (thread, {home, member, bob, userId}) => {
            ec.user.internalLoginUser(bob)
            signedInAgo(0)
            ec.artifactExecution.disableAuthz()
            const run = (name, parameters) => ec.service.sync().name(name).parameters(parameters).call()
            ec.transaction.runRequireNew(null, null, () => {
                if (thread) {
                    sleep(50)
                    run("update#moqui.security.UserAccount", {userId, partyId: null})
                } else {
                    // the end of the child's sign-in codes writes the account, with the household held
                    ec.resource.script("component://mr-mantle/service/mantle/party/Household.js").open(home)
                    sleep(150)
                    run("mantle.party.HouseholdServices.end#Member", {
                        organizationPartyId: home,
                        householdMemberId: member,
                        endReason: "Moved"
                    })
                }
            })
            return true
        }
        const done = Array.from(parallel(2, work, {home: at.HOME, member: at.MAX, bob: id("BOB"), userId}, {transaction: false}))
        return {
            kept,
            done,
            partyId: rows("moqui.security.UserAccount", {userId})[0].partyId,
            has: open(rows(PERMISSION, {userId})).length
        }
    },
    then({kept, done, partyId, has}) {
        kept == "Y"
        done == [true, true]
        partyId == null
        has == 0
        memberRow("MAX").thruDate != null
    }
})

feature("an app that goes off leaves nothing to an account the person gets meanwhile, given or by a merge", {
    when() {
        system(() => {
            for (const name of ["NED", "NED_TWICE"]) person(name)
            at.NED = joined("NED", "Member", "MEMBER")
            account("NED_GIVEN", null)
        })
        const before = held("NED")
        const work = (thread, {home, member, bob, person, twice, given}) => {
            ec.user.internalLoginUser(bob)
            signedInAgo(0)
            ec.artifactExecution.disableAuthz()
            const run = (name, parameters) => ec.service.sync().name(name).parameters(parameters).call()
            if (thread) sleep(100)
            ec.transaction.runRequireNew(null, null, () => {
                if (thread === 1) run("update#moqui.security.UserAccount", {userId: given, partyId: person})
                else if (thread) run("mantle.party.DuplicateServices.merge#Parties", {toPartyId: person, fromPartyId: twice})
                else {
                    run("mantle.party.HouseholdServices.store#MemberApps", {
                        organizationPartyId: home,
                        householdMemberId: member,
                        appList: [{appKey: "chores", on: false}]
                    })
                    // not yet written for the others
                    sleep(500)
                }
            })
            return ec.message.getErrorsString() || ""
        }
        const about = {
            home: at.HOME,
            member: at.NED,
            bob: id("BOB"),
            person: id("NED"),
            twice: id("NED_TWICE"),
            given: id("NED_GIVEN")
        }
        const said = Array.from(parallel(3, work, about, {transaction: false}))
        const accounts = ["NED", "NED_GIVEN", "NED_TWICE"]
        return {
            before,
            said,
            theirs: accounts.map(name => rows("moqui.security.UserAccount", {userId: id(name)})[0].partyId === id("NED")),
            has: accounts.map(held)
        }
    },
    then({before, said, theirs, has}) {
        before == "DO,EDIT,VIEW"
        said == ["", "", ""]
        theirs == [true, true, true]
        has == ["VIEW", "VIEW", "VIEW"]
    }
})
