// What people have at home is nothing of an employer's (mantle/facility/HouseholdResources.js atWork): a household's thing that an employee has in
// a role is in no list of what they hold, opens no custody page, is not theirs to return, and a separation neither counts it nor makes a task for
// it; what the employer owns is, in the household's place too. And a household is no employer in People's lists. Run: ./moq test mr-mantle --spec HouseholdHoldings
const prefix = "HHO"
const HOME = prefix + "_HOME",
    EMPLOYER = prefix + "_ORG"
const {id, system, make, organization, person, member} = ec.resource
    .script("component://mr-mantle/test/party/HouseholdFixture.js")
    .fixture({prefix, artifact: "mantle.spec.HouseholdHoldings", call, login})
const P = "mantle.humanres.PeopleServices."
const SINCE = "2001-01-01T00:00:00Z"
let employment

function run(name, service, parameters) {
    login(id(name))
    ec.artifactExecution.disableAuthz()
    ec.message.pushErrors()
    try {
        const out = ec.service
            .sync()
            .name(P + service)
            .parameters(parameters)
            .requireNewTransaction(true)
            .call()
        return ec.message.hasError() ? {error: ec.message.getErrorsString()} : out
    } catch (error) {
        return {error: String(error.message || error)}
    } finally {
        ec.message.clearErrors()
        ec.message.popErrors()
        login("john.doe")
        ec.artifactExecution.enableAuthz()
    }
}
const held = name =>
    Array.from(run(name, "get#AssignedEquipment", {partyId: id("CAROL")}).equipmentList || [], row => row.assetName)
        .sort()
        .join()
const opens = (name, asset) => !!run(name, "get#EquipmentCustody", {assetId: id(asset)}).asset
const things = {SAW: HOME, LADDER: null, LAPTOP: EMPLOYER}

spec({
    setupSpec() {
        system(() => {
            organization(HOME, "Jones Household", true)
            organization(EMPLOYER, "Bob Jones Consulting", false)
            for (const [name, permissions] of Object.entries({
                USERS: [],
                HR: ["PEOPLE_HR_VIEW", "PEOPLE_HR_EDIT"],
                SELF: ["PEOPLE_SELF_SERVICE"]
            })) {
                make("moqui.security.UserGroup", {userGroupId: id(name), description: "Holdings " + name})
                for (const userPermissionId of permissions)
                    make("moqui.security.UserGroupPermission", {userGroupId: id(name), userPermissionId, fromDate: SINCE})
            }
            person("DANA", EMPLOYER, [EMPLOYER], [id("HR")])
            person("CAROL", HOME, [HOME], [id("SELF")])
            member("CAROL", HOME, "HmkMember")
            employment = call("mantle.humanres.EmploymentServices.create#Employment", {
                fromPartyId: id("CAROL"),
                toPartyId: EMPLOYER,
                fromDate: SINCE
            }).partyRelationshipId
            make("mantle.facility.Facility", {facilityId: HOME, facilityName: "Home", ownerPartyId: HOME})
            for (const [name, ownerPartyId] of Object.entries(things)) {
                make("mantle.product.asset.Asset", {
                    assetId: id(name),
                    assetTypeEnumId: "AstTpEquipment",
                    assetName: name,
                    ownerPartyId,
                    facilityId: HOME
                })
                make("mantle.product.asset.AssetPartyAssignment", {
                    assetId: id(name),
                    partyId: id("CAROL"),
                    roleTypeId: name === "LAPTOP" ? "Custodian" : "Owner",
                    fromDate: SINCE
                })
            }
        })
    },
    cleanup() {
        ec.message.clearErrors()
    }
})

feature("HR and the person read the employer's laptop that is at home, and nothing of the household's", {
    when() {
        return {
            hr: held("DANA"),
            self: held("CAROL"),
            opened: ["DANA", "CAROL"].map(name =>
                Object.keys(things)
                    .filter(asset => opens(name, asset))
                    .join()
            ),
            returned: run("DANA", "return#Equipment", {
                assetId: id("SAW"),
                partyId: id("CAROL"),
                roleTypeId: "Owner",
                newPartyId: id("DANA")
            }).error
        }
    },
    then({hr, self, opened, returned}) {
        hr === "LAPTOP"
        self === "LAPTOP"
        opened.join("|") === "LAPTOP|LAPTOP"
        returned.includes("RECORD_UNAVAILABLE")
    }
})

feature("for who administers People at every employer, a household is none of them", {
    when() {
        const units = system(() => JSON.stringify(call("mantle.humanres.OrganizationServices.find#Units", {})))
        return {household: units.includes(HOME), employer: units.includes(EMPLOYER)}
    },
    then({household, employer}) {
        !household
        employer
    }
})

feature("a separation counts the laptop alone, and makes the one task for it", {
    when() {
        const preview = run("DANA", "preview#EmploymentChange", {
            partyRelationshipId: employment,
            changeKind: "separation",
            effectiveDate: ec.user.nowTimestamp,
            reason: "Moves away"
        })
        const text = Array.from(preview.impact || []).find(row => row.kind === "equipment")?.impactText
        return system(() => {
            make("mantle.humanres.employment.EmploymentChange", {
                employmentChangeId: id("LEAVES"),
                partyRelationshipId: employment,
                partyId: id("CAROL"),
                organizationPartyId: EMPLOYER,
                changeKindEnumId: "EckSeparation",
                statusId: "EchApplied",
                effectiveDate: ec.user.nowTimestamp
            })
            const {taskCount} = call(P + "start#EquipmentReturn", {employmentChangeId: id("LEAVES")})
            return {text, taskCount}
        })
    },
    then({text, taskCount}) {
        text === "1 piece of equipment is to be returned: a return task each"
        taskCount === 1
    }
})
