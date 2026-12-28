// Help for a child who forgot their password (mantle.party.HouseholdServices issue#SignInCode, service/mantle/party/
// HouseholdSignIn.js; mr-home plan/design-core-apps.md §4.4): which organizer has a code made for whom, for which accounts, and what
// ends one. The code itself is the framework's (ResetPassword). Bob Jones organizes Jones Household, which made the accounts of the
// children Sam and Pat, and later of Lee; Carol Jones is a member there who may add people. Sam is a child of Smith Household too,
// which Erin organizes.
// Run: ./moq test mr-mantle --spec HouseholdSignIn
const prefix = "HHSI"
const HOME = prefix + "_HOME",
    OTHER_HOME = prefix + "_HOME2",
    BUSINESS = prefix + "_BUS"
const artifact = "mantle.spec.HouseholdSignIn"
const GROUPS = "mantle@household-account-groups"
// with those of an application with households, where there is one, which puts the spec's accounts in them
const named = [prefix + "_USERS", ec.factory.getConfValue(GROUPS)].filter(Boolean).join()
const Household = () => ec.resource.script("component://mr-mantle/service/mantle/party/Household.js")
const {id, system, make, organization, person, allow, as, grant} = ec.resource
    .script("component://mr-mantle/test/party/HouseholdFixture.js")
    .fixture({prefix, artifact, call, login})
const rows = (entity, conditions) =>
    Array.from(ec.entity.find(entity).condition(conditions).useCache(false).disableAuthz().list())
const members = {}

// the service as the user in a household's request, signed in so many minutes ago: its answer, or {error}
function by(name, service, parameters, organizationPartyId = HOME, minutes = 0) {
    return as(name, organizationPartyId, () => {
        signedInAgo(minutes)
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
const codeFor = (name, child, home = HOME, minutes = 0) =>
    by(name, "issue#SignInCode", {householdMemberId: members[home][child]}, home, minutes)
const codes = name => rows("moqui.security.UserResetPassword", {userId: id(name)}).length
const UNAVAILABLE = "SIGN_IN_HELP_UNAVAILABLE"
// The answer to Bob for Sam while Sam is or has something, which is then taken away; "" for a code
function whileHeld(entity, values) {
    const pk = system(() => make(entity, values))
    const {error} = codeFor("BOB", "SAM")
    system(() => call("delete#" + entity, {...values, ...pk}))
    return error || ""
}
// The answer to Bob for a member while a row has other values, which are then put back
function whileChanged(name, entity, values, back) {
    system(() => call("update#" + entity, values))
    const {error} = codeFor("BOB", name)
    system(() => call("update#" + entity, back))
    return error || ""
}

spec({
    stepwise: true,
    setupSpec() {
        system(() => {
            organization(HOME, "Jones Household", true)
            organization(OTHER_HOME, "Smith Household", true)
            organization(BUSINESS, "Bob Jones Consulting", false)
            for (const home of [HOME, OTHER_HOME]) make("mantle.party.HouseholdProfile", {organizationPartyId: home})
            make("mantle.public.PublicSite", {siteId: prefix + "_SITE", name: "Household sign-in site", statusId: "PsiDisabled"})
            make("moqui.security.UserGroup", {userGroupId: prefix + "_USERS", description: "Household sign-in users"})
            make("moqui.security.UserGroup", {userGroupId: prefix + "_STAFF", description: "Household sign-in staff"})
            make("moqui.security.UserGroupPermission", {
                userGroupId: prefix + "_STAFF",
                userPermissionId: "ADMIN_PASSWORD",
                fromDate: 0
            })
            grant(prefix, prefix + "_USERS", ["MANTLE_USER_ORG"])
            for (const [name, memberKindEnumId] of [
                ["_CHILD", "HmkChild"],
                ["_MEMBER", "HmkMember"]
            ])
                make("mantle.party.HouseholdBundle", {householdBundleId: prefix + name, memberKindEnumId, description: name})
            const joined = (home, name, kind, managesSignIn) => {
                members[home] ||= {}
                members[home][name] = Household().join({
                    organizationPartyId: home,
                    partyId: id(name),
                    memberKindEnumId: kind,
                    householdBundleId: prefix + (kind === "HmkChild" ? "_CHILD" : "_MEMBER"),
                    managesSignIn
                }).householdMemberId
            }
            for (const name of ["BOB", "CAROL", "SAM", "PAT", "LEE", "ERIN"]) person(name, name === "ERIN" ? OTHER_HOME : HOME, [])
            joined(HOME, "BOB", "HmkMember")
            joined(HOME, "CAROL", "HmkMember")
            joined(HOME, "SAM", "HmkChild", true)
            joined(HOME, "PAT", "HmkChild", true)
            joined(OTHER_HOME, "ERIN", "HmkMember")
            joined(OTHER_HOME, "SAM", "HmkChild", true)
            allow("BOB", HOME, "HOUSEHOLD_ACCESS_MANAGE")
            allow("BOB", HOME, "HOUSEHOLD_MEMBER_MANAGE")
            allow("CAROL", HOME, "HOUSEHOLD_MEMBER_MANAGE")
            allow("ERIN", OTHER_HOME, "HOUSEHOLD_ACCESS_MANAGE")
        })
        // as the application with households names its groups
        setConf(GROUPS, named)
        setConf("user-facade/password@sign-in-codes", "true")
    }
})

feature("one household at a time keeps a child's sign-in", {
    expect() {
        rows("mantle.party.HouseholdMember", {householdMemberId: members[HOME].SAM})[0].managesSignIn == "Y"
        rows("mantle.party.HouseholdMember", {householdMemberId: members[OTHER_HOME].SAM})[0].managesSignIn == "N"
    }
})

feature("an organizer of the household that keeps a child's sign-in, signed in just now, has a code made", {
    expect() {
        codeFor("BOB", "SAM", HOME, 10).error.includes("Confirm it is you")
        codes("SAM") == 0
        const made = codeFor("BOB", "SAM")
        made.username == id("SAM")
        made.signInCode.length == 19
        codes("SAM") == 1
        rows("moqui.security.UserResetPassword", {userId: id("SAM")})[0].issuedByUserId == id("BOB")
        by("BOB", "end#SignInCode", {householdMemberId: members[HOME].SAM}).ended == true
        codes("SAM") == 0
    }
})

feature("nobody else has one made, and none is made for an adult or by another household", {
    expect() {
        codeFor("CAROL", "SAM").error.includes("PERMISSION_DENIED")
        by("CAROL", "end#SignInCode", {householdMemberId: members[HOME].SAM}).error.includes("PERMISSION_DENIED")
        codeFor("BOB", "CAROL").error.includes(UNAVAILABLE)
        // nor for one whose row still says that the household helps them
        whileChanged(
            "CAROL",
            "mantle.party.HouseholdMember",
            {householdMemberId: members[HOME].CAROL, managesSignIn: "Y"},
            {householdMemberId: members[HOME].CAROL, managesSignIn: "N"}
        ).includes(UNAVAILABLE)
        codeFor("ERIN", "SAM", OTHER_HOME).error.includes(UNAVAILABLE)
        by("ERIN", "issue#SignInCode", {householdMemberId: members[HOME].SAM}, OTHER_HOME).error.includes("RECORD_UNAVAILABLE")
        codes("SAM") + codes("CAROL") == 0
    }
})

feature("an account that reaches anything beside households gets no code, and the organizer is not told what that is", {
    when() {
        const partyId = id("SAM")
        const refused = {
            // no group is allowed until the application names it
            unnamed: withConf(GROUPS, "", () => codeFor("BOB", "SAM").error || ""),
            group: whileHeld("moqui.security.UserGroupMember", {
                userGroupId: prefix + "_STAFF",
                userId: partyId,
                fromDate: Date.now() + 86400000
            }),
            // a group the application names, but with a permission that Bob does not hold
            beyond: withConf(GROUPS, `${named},${prefix}_STAFF`, () =>
                whileHeld("moqui.security.UserGroupMember", {userGroupId: prefix + "_STAFF", userId: partyId, fromDate: 0})
            ),
            adult: whileHeld("mantle.party.HouseholdMember", {
                organizationPartyId: OTHER_HOME,
                partyId,
                memberKindEnumId: "HmkMember",
                fromDate: 0
            }),
            owner: whileChanged(
                "SAM",
                "mantle.party.Party",
                {partyId, ownerPartyId: BUSINESS},
                {partyId, ownerPartyId: HOME}
            ),
            employer: whileHeld("mantle.party.PartyRelationship", {
                fromPartyId: partyId,
                toPartyId: BUSINESS,
                relationshipTypeEnumId: "PrtEmployee",
                toRoleTypeId: "OrgInternal",
                fromDate: 0
            }),
            site: whileHeld("mantle.public.PublicSiteParty", {siteId: prefix + "_SITE", partyId, statusId: "PspActive"}),
            siteSession: whileHeld("moqui.security.public.DelegatedSession", {
                delegatedSessionId: prefix + "_SESSION",
                userId: partyId,
                siteId: prefix + "_SITE",
                tokenHash: prefix
            })
        }
        // a guest elsewhere, as at their grandparents', is a child here all the same
        const guest = whileHeld("mantle.party.HouseholdMember", {
            organizationPartyId: OTHER_HOME,
            partyId,
            memberKindEnumId: "HmkGuest",
            fromDate: 0
        })
        return {refused, guest, after: codeFor("BOB", "SAM")}
    },
    then({refused, guest, after}) {
        guest == ""
        Object.values(refused).every(error => error.includes(UNAVAILABLE))
        new Set(Object.values(refused)).size == 1
        after.signInCode.length == 19
    }
})

feature("a code ends when who made it organizes the household no more, and another organizer's stays", {
    when() {
        system(() => allow("CAROL", HOME, "HOUSEHOLD_ACCESS_MANAGE"))
        const made = [codeFor("CAROL", "PAT"), codeFor("BOB", "SAM")].map(out => out.signInCode?.length)
        const taken = by("BOB", "store#MemberPermissions", {
            householdMemberId: members[HOME].CAROL,
            permissionList: [{userPermissionId: "HOUSEHOLD_ACCESS_MANAGE", on: false}]
        })
        return {made, taken}
    },
    then({made, taken}) {
        made.join() == "19,19"
        !taken.error
        codes("PAT") == 0
        codes("SAM") == 1
        by("BOB", "end#SignInCode", {householdMemberId: members[HOME].SAM}).ended == true
    }
})

feature("the child sets a password of their own with the code", {
    when() {
        const {username, signInCode} = codeFor("BOB", "SAM")
        logout()
        const newPassword = "Kite-lantern-27!"
        const changed = call("org.moqui.impl.UserServices.update#Password", {
            username,
            oldPassword: signInCode,
            newPassword,
            newPasswordVerify: newPassword
        })
        login(username, newPassword)
        const signedIn = ec.user.userId
        login("john.doe")
        return {changed, signedIn}
    },
    then({changed, signedIn}) {
        changed.updateSuccessful == true
        signedIn == id("SAM")
        codes("SAM") == 0
    }
})

feature("who is a child no more, or leaves, is not helped any more, and an open code ends with that", {
    when() {
        const made = ["SAM", "PAT"].map(name => codeFor("BOB", name).signInCode?.length)
        const grown = by("BOB", "change#MemberKind", {
            householdMemberId: members[HOME].SAM,
            memberKindEnumId: "HmkMember",
            householdBundleId: prefix + "_MEMBER"
        })
        const left = by("BOB", "end#Member", {householdMemberId: members[HOME].PAT, endReason: "Moved out"})
        return {made, grown, left}
    },
    then({made, grown, left}) {
        made.join() == "19,19"
        !grown.error && !left.error
        codes("SAM") + codes("PAT") == 0
        rows("mantle.party.HouseholdMember", {organizationPartyId: HOME, managesSignIn: "Y"}).length == 0
        by("BOB", "issue#SignInCode", {householdMemberId: grown.householdMemberId}).error.includes(UNAVAILABLE)
    }
})

feature("an open code ends when the child joins another household as a member, and no other is made", {
    when() {
        const join = (organizationPartyId, memberKindEnumId, bundle) =>
            system(
                () =>
                    Household().join({
                        organizationPartyId,
                        partyId: id("LEE"),
                        memberKindEnumId,
                        householdBundleId: prefix + bundle,
                        managesSignIn: memberKindEnumId === "HmkChild"
                    }).householdMemberId
            )
        members[HOME].LEE = join(HOME, "HmkChild", "_CHILD")
        const made = codeFor("BOB", "LEE")
        const open = codes("LEE")
        join(OTHER_HOME, "HmkMember", "_MEMBER")
        return {made, open, left: codes("LEE"), again: codeFor("BOB", "LEE")}
    },
    then({made, open, left, again}) {
        made.signInCode.length == 19
        open == 1
        left == 0
        again.error.includes(UNAVAILABLE)
        codes("LEE") == 0
    }
})
