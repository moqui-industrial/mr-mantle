// The organizations that Mantle's lists for an administrator held to no organization name, on a server with a household (mr-home
// plan/impl-home-auto.md FA61): those a block of messages may be for and a new site may be given to. They have a business and no household.
// Run: ./moq test mr-mantle --spec HouseholdChoices
const prefix = "MHC"
const HOME = prefix + "_HOME",
    BUSINESS = prefix + "_BUS"
const {id, system, make, organization, person, as, grant} = ec.resource
    .script("component://mr-mantle/test/party/HouseholdFixture.js")
    .fixture({prefix, artifact: "mantle.spec.HouseholdChoices", call, login})
const SUPPRESSIONS = "mantle.party.MessageServices.find#Suppressions"
// each list is cut at a number of organizations, and other specs leave theirs: whether the two are in it, of all there are when it is not full
const inList = (list, field, most) => {
    const ids = Array.from(list, row => row[field])
    return {home: ids.includes(HOME), business: ids.includes(BUSINESS) || ids.length >= most}
}
// which of the parties are for a list, as its query and as a function of each that is read already
const offeredParties = () => {
    const {ofBusinessParties, isBusinessParty} = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
    const query = () =>
        ec.entity
            .find("mantle.party.Party")
            .condition("partyId", "in", [HOME, BUSINESS, id("CAROL"), id("DAVE"), id("NOBODYS")])
            .disableAuthz()
    const names = rows =>
        Array.from(rows, row => row.partyId.substring(prefix.length + 1))
            .sort()
            .join()
    const found = names(ofBusinessParties(query()).list())
    return found === names(Array.from(query().list()).filter(isBusinessParty())) ? found : "the two differ"
}
const blocks = parameters =>
    Array.from(call(SUPPRESSIONS, parameters).suppressionList, row => row.suppressionId)
        .sort()
        .join()

spec({
    setupSpec() {
        system(() => {
            // first by name and by id, so a list that is cut would have the household
            organization(HOME, " Aaa household choices", true)
            organization(BUSINESS, " Aab household choices", false)
            make("moqui.security.UserGroup", {userGroupId: prefix + "_USERS", description: "Household choices users"})
            grant(prefix, prefix + "_USERS", ["MANTLE_USER_ORG", "MANTLE_PRIVATE_CONTACT"])
            grant(prefix + "_ADMIN", "ADMIN", ["MANTLE_ACTIVE_ORG", "MANTLE_PRIVATE_CONTACT"], "AUTHZT_ALWAYS")
            // two whom the household made the party of, one of whom works at the business, and a party of no owner
            person("CAROL", HOME, [HOME, BUSINESS])
            person("DAVE", HOME, [HOME])
            make("mantle.party.Party", {partyId: id("NOBODYS"), partyTypeEnumId: "PtyOrganization"})
            for (const [name, organizationPartyId] of Object.entries({HOME, BUS: BUSINESS, NONE: null}))
                make("mantle.party.MessageSuppression", {
                    messageSuppressionId: id("R_" + name),
                    channelEnumId: "MdcEmail",
                    destinationKey: "mhc." + name.toLowerCase() + "@example.com",
                    organizationPartyId,
                    reasonEnumId: "MsrStaff",
                    sourceEnumId: "MssStaff",
                    evidenceText: "Household choices",
                    fromDate: 0
                })
        })
    },
    cleanup() {
        ec.message.clearErrors()
    }
})

feature("a block of messages is offered for a business and not for a household, and a household's blocks are not listed", {
    when() {
        return as("john.doe", undefined, () => ({
            offered: inList(call(SUPPRESSIONS, {}).organizationOptions, "value", 100),
            listed: blocks({text: "mhc."}),
            ofBusiness: blocks({organizationPartyId: BUSINESS})
        }))
    },
    then({offered, listed, ofBusiness}) {
        !offered.home
        offered.business
        listed === [id("R_BUS"), id("R_NONE")].join()
        ofBusiness === id("R_BUS")
    }
})

feature("a site is offered to a business and not to a household, which runs none", {
    when() {
        return as("john.doe", undefined, () =>
            inList(call("mantle.public.SiteServices.find#Sites", {input: {}}).result.organizationList, "organizationId", 200)
        )
    },
    then({home, business}) {
        !home
        business
    }
})

feature("a list of parties has no household and none that one owns, but for the user themself", {
    when() {
        return {
            administrator: as("john.doe", undefined, offeredParties),
            worker: as("CAROL", undefined, offeredParties)
        }
    },
    then({administrator, worker}) {
        administrator === "BUS,NOBODYS"
        worker === "BUS,CAROL,NOBODYS"
    }
})
