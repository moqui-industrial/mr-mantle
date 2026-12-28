// A request in a household, in HOME with none, and in a business (service/mantle/party/Households.js, service/mantle/Access.js,
// PartyServices.get#PartyOrganizationInfo; mr-home plan/design-core-apps.md §3): whose organizations it knows, which permissions
// count, whom it reaches, and that the request is as it was after. Bob Jones is in Jones Household and in Bob Jones Consulting,
// Carol Jones and the child Sam in the household alone, Dan is a guest there and Erin a colleague at the business.
// Run: ./moq test mr-mantle --spec HouseholdMode
const prefix = "HHM"
const HOME = prefix + "_HOME",
    OTHER_HOME = prefix + "_HOME2",
    BUSINESS = prefix + "_BUS"
const artifact = "mantle.spec.HouseholdMode"
const P = "mantle.party.PartyServices."
const Access = () => ec.resource.script("component://mr-mantle/service/mantle/Access.js")
const Households = () => ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const Queued = () => ec.resource.script("component://mr-mantle/service/mantle/party/QueuedContext.js")
const id = name => prefix + "_" + name

function system(action) {
    login("john.doe")
    const was = ec.artifactExecution.disableAuthz()
    try {
        return action()
    } finally {
        if (!was) ec.artifactExecution.enableAuthz()
    }
}
const make = (entity, values) => call("create#" + entity, values)
function organization(partyId, name, household) {
    make("mantle.party.Party", {partyId, partyTypeEnumId: "PtyOrganization", ownerPartyId: partyId})
    make("mantle.party.Organization", {partyId, organizationName: name})
    for (const roleTypeId of household ? ["OrgInternal", "OrgHousehold"] : ["OrgInternal"])
        make("mantle.party.PartyRole", {partyId, roleTypeId})
}
// a person with an account: whose party it is, the organizations they work for or are a member of, their groups
function person(name, ownerPartyId, organizationPartyIds, groups = []) {
    const partyId = id(name)
    make("mantle.party.Party", {partyId, partyTypeEnumId: "PtyPerson", ownerPartyId})
    make("mantle.party.Person", {partyId, firstName: name, lastName: "Household mode"})
    for (const toPartyId of organizationPartyIds)
        make("mantle.party.PartyRelationship", {
            fromPartyId: partyId,
            toPartyId,
            relationshipTypeEnumId: "PrtMember",
            toRoleTypeId: "OrgInternal",
            fromDate: 0
        })
    make("moqui.security.UserAccount", {
        userId: partyId,
        username: partyId,
        partyId,
        currentPassword: "16ac58bbfa332c1c55bd98b53e60720bfa90d394",
        passwordHashType: "SHA"
    })
    for (const userGroupId of [prefix + "_USERS"].concat(groups))
        make("moqui.security.UserGroupMember", {userId: partyId, userGroupId, fromDate: 0})
}
const member = (name, organizationPartyId, memberKindEnumId) =>
    make("mantle.party.HouseholdMember", {
        householdMemberId: id(name) + "_" + organizationPartyId,
        organizationPartyId,
        partyId: id(name),
        memberKindEnumId,
        fromDate: 0
    })
const allow = (name, organizationPartyId, userPermissionId, more = {}) =>
    make("mantle.party.OrganizationPermission", {organizationPartyId, userId: id(name), userPermissionId, fromDate: 0, ...more})

// The action as the user under the spec's grant and its filters, in a household (null for HOME with none) or, with none given, in
// a business's request.
function as(name, household, action) {
    login(name === "john.doe" ? name : id(name))
    const was = ec.artifactExecution.disableAuthz()
    if (household === undefined) call(P + "setup#UserOrganizationInfo", {})
    else if (!Access().enterHousehold(household)) throw new Error(name + " is not in " + household)
    ec.artifactExecution.enableAuthz()
    ec.artifactExecution.push(artifact, "AT_OTHER", "AUTHZA_ALL", true)
    try {
        return action()
    } finally {
        ec.artifactExecution.pop()
        if (was) ec.artifactExecution.disableAuthz()
        for (const key of ["userOrgIds", "filterOrgIds", "activeOrgId", "filterOwnPartyId", "scopeMode"])
            ec.user.context.remove(key)
        login("john.doe")
    }
}
const info = (parameters = {}) =>
    ec.service
        .sync()
        .name(P + "get#PartyOrganizationInfo")
        .parameters(parameters)
        .disableAuthz()
        .call()
const known = answer => [Array.from(answer.userOrgIds).join(), Array.from(answer.filterOrgIds).join(), answer.activeOrgId ?? null]
const people = ["BOB", "CAROL", "SAM", "DAN", "ERIN"]
const reach = () =>
    Array.from(ec.resource.script("component://mr-mantle/service/mantle/party/PartyReach.js").visibleParties(people.map(id)))
        .map(partyId => partyId.substring(prefix.length + 1))
        .join()
const NONE = "_NO_ORG_"

// the assertions compare whole answers: by their JSON
const same = (found, wanted) => JSON.stringify(found) === JSON.stringify(wanted)
const covers = (found, wanted) => Object.entries(wanted).every(([name, value]) => same(found[name], value))
function refusal(action) {
    try {
        action()
        return ""
    } catch (error) {
        return error.message
    }
}

spec({
    stepwise: true,
    setupSpec() {
        system(() => {
            organization(HOME, "Jones Household", true)
            organization(OTHER_HOME, "Smith Household", true)
            organization(BUSINESS, "Bob Jones Consulting", false)
            make("moqui.security.UserGroup", {userGroupId: prefix + "_USERS", description: "Household mode users"})
            make("moqui.security.UserGroup", {userGroupId: prefix + "_STAFF", description: "Household mode business staff"})
            make("moqui.security.UserGroupPermission", {
                userGroupId: prefix + "_STAFF",
                userPermissionId: "CONTACT_ADMIN",
                fromDate: 0
            })
            make("moqui.security.ArtifactGroup", {artifactGroupId: prefix + "_ARTIFACT", description: "Household mode spec"})
            make("moqui.security.ArtifactGroupMember", {
                artifactGroupId: prefix + "_ARTIFACT",
                artifactName: artifact,
                artifactTypeEnumId: "AT_OTHER",
                inheritAuthz: "Y"
            })
            make("moqui.security.ArtifactAuthz", {
                artifactAuthzId: prefix,
                userGroupId: prefix + "_USERS",
                artifactGroupId: prefix + "_ARTIFACT",
                authzTypeEnumId: "AUTHZT_ALLOW",
                authzActionEnumId: "AUTHZA_ALL"
            })
            for (const entityFilterSetId of ["MANTLE_USER_ORG", "MANTLE_PRIVATE_CONTACT"])
                make("moqui.security.ArtifactAuthzFilter", {artifactAuthzId: prefix, entityFilterSetId})
            // the business made Bob's party, so the household does not own it
            person("BOB", BUSINESS, [BUSINESS, HOME], [prefix + "_STAFF"])
            person("CAROL", HOME, [HOME])
            person("SAM", HOME, [HOME])
            person("DAN", "_NA_", [])
            person("ERIN", BUSINESS, [BUSINESS], [prefix + "_STAFF"])
            for (const name of ["BOB", "CAROL"]) member(name, HOME, "HmkMember")
            member("SAM", HOME, "HmkChild")
            member("DAN", HOME, "HmkGuest")
            allow("CAROL", HOME, "CONTACT_ADMIN")
            allow("CAROL", HOME, "CALENDAR_OWNER_CHANGE", {thruDate: 1000})
        })
    }
})

feature("a business's request knows the businesses, and a household's the household alone, also for one in both", {
    expect() {
        same(
            as("BOB", undefined, () => known(info())),
            [BUSINESS, BUSINESS, null]
        )
        same(
            as("BOB", HOME, () => known(info())),
            [HOME, HOME, HOME]
        )
        same(
            as("CAROL", undefined, () => known(info())),
            ["", "", null]
        )
        // another person is of the household when they are in it, and of nothing otherwise
        same(
            as("CAROL", HOME, () => [known(info({partyId: id("BOB")})), known(info({partyId: id("ERIN")}))]),
            [
                [HOME, HOME, HOME],
                ["", "", NONE]
            ]
        )
        // a guest, and one in no household, find no organization's records
        same(
            as("DAN", HOME, () => known(info())),
            ["", "", NONE]
        )
        same(
            as("ERIN", null, () => known(info())),
            ["", "", NONE]
        )
    }
})
feature("a household is not chosen in a business's request, by an administrator either, and HOME leaves the choice as it is", {
    expect() {
        const chosen = system(() => {
            ec.user.setPreference("ACTIVE_ORGANIZATION", HOME)
            return info().activeOrgId ?? null
        })
        same(chosen, null)
        login(id("BOB"))
        ec.user.setPreference("ACTIVE_ORGANIZATION", BUSINESS)
        as("BOB", HOME, () => info())
        login(id("BOB"))
        same(ec.user.getPreference("ACTIVE_ORGANIZATION"), BUSINESS)
        ec.user.setPreference("ACTIVE_ORGANIZATION", null)
        login("john.doe")
    }
})
feature("only one's own household is entered, by a current membership", {
    expect() {
        login(id("BOB"))
        same(Access().enterHousehold(OTHER_HOME), false)
        same(Access().enterHousehold(BUSINESS), false)
        same(Households().mode(), null)
        login("john.doe")
        same(Access().enterHousehold(HOME), false)
    }
})

feature("a permission counts where it was given: a group's in a business, a scoped one in its household", {
    expect() {
        const asked = () => [
            Access().has("CONTACT_ADMIN"),
            Access().holds("CONTACT_ADMIN"),
            Access().hasIn("CONTACT_ADMIN", HOME),
            Access().hasIn("CONTACT_ADMIN", BUSINESS)
        ]
        same(as("BOB", undefined, asked), [true, true, false, true])
        same(as("BOB", HOME, asked), [false, false, false, false])
        same(as("CAROL", undefined, asked), [false, false, true, false])
        same(as("CAROL", HOME, asked), [true, true, true, false])
        // an ended grant, and a business one is only a member of nothing in
        same(
            as("CAROL", HOME, () => Access().has("CALENDAR_OWNER_CHANGE")),
            false
        )
        same(
            as("ERIN", undefined, () => Access().hasIn("CONTACT_ADMIN", OTHER_HOME)),
            false
        )
        same(
            as("CAROL", HOME, () => Access().hasIn("CONTACT_ADMIN", null)),
            false
        )
    }
})
feature("other people's permissions count where they were given", {
    expect() {
        const users = people.map(id)
        const held = () =>
            [
                Access().heldBy(users, ["CONTACT_ADMIN"]),
                Access().heldIn(users, "CONTACT_ADMIN", HOME),
                Access().heldIn(users, "CONTACT_ADMIN", BUSINESS)
            ].map(found =>
                Array.from(found)
                    .map(user => user.substring(4))
                    .join()
            )
        same(as("BOB", undefined, held), ["BOB,ERIN", "CAROL", "BOB,ERIN"])
        same(as("BOB", HOME, held), ["CAROL", "CAROL", ""])
    }
})
feature("an administrator of the server has no rank in HOME", {
    expect() {
        system(() => {
            make("mantle.party.HouseholdMember", {
                organizationPartyId: HOME,
                partyId: ec.user.userAccount.partyId,
                memberKindEnumId: "HmkMember",
                fromDate: 0
            })
            make("moqui.security.UserGroupMember", {userId: ec.user.userId, userGroupId: prefix + "_USERS", fromDate: 0})
        })
        const asked = () => [
            Access().systemAdmin(),
            Access().has("CONTACT_ADMIN"),
            Access().areaAdmin("ACCOUNTING"),
            Access().managesMoney(),
            Access().isEvery([HOME, BUSINESS]),
            Access().scope("ADMIN").ids
        ]
        same(as("john.doe", HOME, asked), [false, false, false, false, false, [HOME]])
        same(as("john.doe", null, asked), [false, false, false, false, false, []])
        same(
            system(() => Access().systemAdmin()),
            true
        )
    }
})
feature("a household's people are found in it, whoever owns their party, and not from a business", {
    expect() {
        same(as("CAROL", HOME, reach), "BOB,CAROL,SAM,DAN")
        same(as("BOB", HOME, reach), "BOB,CAROL,SAM,DAN")
        same(as("ERIN", undefined, reach), "BOB,DAN,ERIN")
        same(as("BOB", undefined, reach), "BOB,DAN,ERIN")
    }
})
feature("a user sees the full names of a business's people in a business, and of the household's in it", {
    expect() {
        const colleagues = () =>
            Array.from(
                ec.resource.script("component://mr-mantle/service/mantle/party/PartyReach.js").sameOrganization(people.map(id))
            )
                .map(user => user.substring(4))
                .join()
        same(as("BOB", undefined, colleagues), "BOB,ERIN")
        same(as("BOB", HOME, colleagues), "BOB,CAROL,SAM")
    }
})

feature("a call in a household leaves the request as it was, after an error too", {
    expect() {
        const seen = as("BOB", undefined, () => {
            const before = known(info())
            const inside = Access().inHousehold(HOME, () => known(info()))
            let error = null
            try {
                Access().inHousehold(HOME, () => {
                    throw new Error("stopped")
                })
            } catch (e) {
                error = e.message
            }
            const refused = Access().inHousehold(OTHER_HOME, () => "entered")
            return {before, inside, error, refused, after: known(info()), filter: Array.from(ec.user.context.filterOrgIds)}
        })
        same(seen.inside, [HOME, HOME, HOME])
        seen.error.includes("stopped")
        same(seen.refused, null)
        same(seen.after, seen.before)
        same(seen.filter, [BUSINESS])
        // where no filters were set there are none after, which is not the same as empty ones
        login(id("BOB"))
        Access().inHousehold(HOME, () => true)
        !("filterOrgIds" in ec.user.context) && !("scopeMode" in ec.user.context)
        login("john.doe")
    }
})
feature("a household's own document is changed by who may in the household, and a business's right to do that does not count there", {
    expect() {
        system(() => make("moqui.security.UserGroupPermission", {userGroupId: prefix + "_STAFF", userPermissionId: "ORG_CONSTITUTION_EDIT", fromDate: 0}))
        const may = organizationPartyId => {
            const out = ec.service.sync().name("mantle.party.ConstitutionServices.check#OrganizationConstitutionAccess")
                .parameters({organizationPartyId, readOnly: true}).disableAuthz().call()
            return [out.canRead, out.canEdit]
        }
        same(as("BOB", HOME, () => may(HOME)), [true, false])
        same(as("BOB", HOME, () => may(BUSINESS)), [false, false])
        same(as("BOB", undefined, () => may(HOME)), [false, false])
        same(as("BOB", undefined, () => may(BUSINESS)), [true, true])
    }
})
feature("another sign-in in the request is not in the household", {
    expect() {
        login(id("BOB"))
        Access().enterHousehold(HOME)
        login(id("CAROL"))
        same(Households().mode(), null)
        ec.user.context.remove("scopeMode")
        login("john.doe")
    }
})
feature("work queued in a household keeps it, one of a business is as it was, and one whose membership ended is refused", {
    expect() {
        const service = "mantle.work.TaskServices.create#Task"
        const scope = as("CAROL", HOME, () => Queued().restore(service, {}, null, null))
        covers(scope, {householdPartyId: HOME, activeOrgId: HOME, members: [HOME]})
        const business = as("BOB", undefined, () => Queued().restore(service, {}, null, null))
        same("householdPartyId" in business, false)
        const again = submitted => {
            login(submitted === scope ? id("CAROL") : id("BOB"))
            try {
                return Queued().restore(service, {}, null, submitted)
            } finally {
                for (const key of ["scopeMode", "queuedActiveOrgId", "userOrgIds", "filterOrgIds", "activeOrgId"])
                    ec.user.context.remove(key)
                login("john.doe")
            }
        }
        same(again(scope), scope)
        same(again(business), business)
        system(() =>
            call("update#mantle.party.HouseholdMember", {
                householdMemberId: id("CAROL") + "_" + HOME,
                thruDate: ec.user.nowTimestamp
            })
        )
        refusal(() => again(scope)).includes("no longer available")
    }
})
