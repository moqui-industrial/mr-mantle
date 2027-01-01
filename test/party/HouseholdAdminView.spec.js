// The records of a household and an administrator (mr-home plan/design-core-apps.md §3.8; the MPC_HOME filters of
// MANTLE_PRIVATE_CONTACT, service/mantle/party/Households.js): one who is held to no organization finds every business's records
// and those of none, and a household's are found in its own request alone. Records are made for a household, a business and no
// organization. What an application keeps for a household is listed here before it does.
// Run: ./moq test mr-mantle --spec HouseholdAdminView
const prefix = "HAV"
const HOME = prefix + "_HOME",
    BUSINESS = prefix + "_BUS"
const {id, system, make, organization, person, member, as, grant} = ec.resource
    .script("component://mr-mantle/test/party/HouseholdFixture.js")
    .fixture({prefix, artifact: "mantle.spec.HouseholdAdminView", call, login})
const Households = () => ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const all = (entity, conditions = {}) => Array.from(ec.entity.find(entity).condition(conditions).disableAuthz().list())
const same = (found, wanted) => JSON.stringify(found) === JSON.stringify(wanted)

// each kind of record of an organization, by its key; NONE is the row of no organization
const owners = {HOME, BUS: BUSINESS, NONE: null}
const kinds = {
    "mantle.party.Party": "partyId",
    "mantle.work.effort.WorkEffort": "workEffortId",
    "mantle.party.contact.ContactBook": "contactBookId",
    "mantle.record.RecordTagDefinition": "recordTagDefinitionId"
}
const found = entity =>
    Array.from(
        ec.entity
            .find(entity)
            .condition(
                kinds[entity],
                "in",
                Object.keys(owners).map(name => id("R_" + name))
            )
            .list()
    )
        .map(row => row[kinds[entity]].substring(prefix.length + 3))
        .sort()
        .join()
const foundAll = () => Object.keys(kinds).map(found)
const of = (entity, conditions) => Array.from(ec.entity.find(entity).condition(conditions).list()).length
// views over kinds of records that households have, each of which a list of a business reads
const views = ["PartyTaskSummary", "WorkEffortProductionRunFind", "WorkEffortShipmentLoadFind"]
const inView = view =>
    Array.from(
        ec.entity
            .find("mantle.work.effort." + view)
            .condition(
                "workEffortId",
                "in",
                Object.keys(owners).map(name => id("R_" + name))
            )
            .selectField("workEffortId")
            .distinct(true)
            .list()
    )
        .map(row => row.workEffortId.substring(prefix.length + 3))
        .sort()
        .join()
const comments = () =>
    Array.from(ec.entity.find("mantle.party.communication.CommunicationEvent").condition("subject", prefix).list())
        .map(row => row.communicationEventId.substring(prefix.length + 3))
        .sort()
        .join()
const friends = () =>
    Array.from(
        ec.entity
            .find("mantle.party.PartyRelationship")
            .condition({relationshipTypeEnumId: "PrtFriend"})
            .condition("fromPartyId", "in", [id("R_HOME"), id("R_BUS")])
            .list()
    )
        .map(row => row.relationshipName)
        .sort()
        .join()
const reads = name => {
    try {
        return !!ec.resource.script("component://mr-mantle/service/mantle/party/PartyNotes.js").readable(id("R_" + name))
    } catch (error) {
        return false
    }
}
const visible = name =>
    call("mantle.party.CommunicationServices.get#RecordLinkInfo", {
        recordEntityName: "mantle.work.effort.WorkEffort",
        recordId: id("R_" + name),
        checkOnly: true
    }).recordVisible === true

// Records HOME's first applications keep, with what holds each: a filter of the set, the record it is found by, or a reason
const kept = {
    "mantle.party.Party": "",
    "mantle.party.PartyRelationship": "",
    "mantle.party.HouseholdProfile": "",
    "mantle.party.HouseholdMember": "",
    "mantle.party.HouseholdInvitation": "",
    "mantle.party.MessageDelivery": "",
    "mantle.party.OrganizationPermission": "",
    "mantle.party.RecordAudienceParty": "",
    "mantle.work.effort.WorkEffort": "",
    "mantle.work.effort.WorkEffortAssoc": "",
    "mantle.work.effort.WorkEffortAssetAssign": "",
    "mantle.work.effort.WorkEffortFacility": "",
    "mantle.work.time.TimeEntry": "",
    "mantle.party.contact.ContactBook": "",
    "mantle.record.RecordTag": "",
    "mantle.record.RecordTagDefinition": "",
    "mantle.record.RecordContent": "",
    "mantle.party.communication.CommunicationEvent": "",
    "mantle.work.chore.Chore": "",
    // found as such an administrator finds them, and as the household does, in facility/HouseholdPlaces.spec.js
    "mantle.facility.Facility": "",
    "mantle.product.asset.Container": "",
    "mantle.product.asset.Asset": "",
    "mantle.request.Request": "",
    "mantle.work.maintenance.MaintenanceSchedule": "",
    "mantle.work.maintenance.MaintenancePolicy": "",
    "mantle.product.maintenance.AssetMaintenance": "",
    "mantle.work.measurement.Measurement": "",
    "mantle.work.effort.ResourceUnavailability": "",
    "mantle.work.effort.ResourceBookingPolicy": "",
    "mantle.product.asset.AssetDetail":
        "the quantity of stock, which a household has none of (a row would join it to every find of AssetAndDetail)",
    "mantle.product.asset.PhysicalInventory": "",
    "mantle.facility.FacilityContactMech": "found by its facility (filter-through)",
    "mantle.product.asset.AssetIdentification": "found by its asset (filter-through)",
    "mantle.product.asset.AssetPartyAssignment": "found by its asset (filter-through)",
    "mantle.request.RequestParty": "found by its request (filter-through)",
    "mantle.work.chore.ChoreParticipant": "found by its chore (filter-through)",
    "mantle.work.chore.ChoreOccurrence": "found by its chore (filter-through)",
    "mantle.party.HouseholdMemberApp": "found by the member's row (filter-through)",
    "mantle.party.HouseholdInvitationShare": "found by the invitation (filter-through)",
    "mantle.work.effort.WorkEffortParty": "found by its work (filter-through)",
    "mantle.work.calendar.Calendar": "read by CalendarServices alone, by its owner and shares"
}

spec({
    stepwise: true,
    setupSpec() {
        system(() => {
            organization(HOME, "Jones Household", true)
            organization(BUSINESS, "Bob Jones Consulting", false)
            make("moqui.security.UserGroup", {userGroupId: prefix + "_USERS", description: "Household view users"})
            grant(prefix, prefix + "_USERS", ["MANTLE_USER_ORG", "MANTLE_PRIVATE_CONTACT"])
            grant(prefix + "_ADMIN", "ADMIN", ["MANTLE_ACTIVE_ORG", "MANTLE_PRIVATE_CONTACT"], "AUTHZT_ALWAYS")
            // the household made the party of one who works at the business too
            person("CAROL", HOME, [HOME, BUSINESS])
            member("CAROL", HOME, "HmkMember")
            for (const [name, organizationPartyId] of Object.entries(owners)) {
                const key = id("R_" + name)
                make("mantle.party.Party", {partyId: key, partyTypeEnumId: "PtyPerson", ownerPartyId: organizationPartyId})
                make("mantle.party.Person", {partyId: key, firstName: name, lastName: "Household view"})
                make("mantle.work.effort.WorkEffort", {
                    workEffortId: key,
                    workEffortTypeEnumId: "WetTask",
                    workEffortName: name,
                    ownerPartyId: organizationPartyId
                })
                make("mantle.party.contact.ContactBook", {
                    contactBookId: key,
                    contactBookName: name,
                    visibilityEnumId: "CbvShared",
                    organizationPartyId
                })
                make("mantle.party.contact.ContactBookShare", {
                    contactBookShareId: key,
                    contactBookId: key,
                    userId: id("CAROL"),
                    fromDate: 0
                })
                make("mantle.party.communication.CommunicationEvent", {
                    communicationEventId: key,
                    communicationEventTypeId: "Comment",
                    subject: prefix,
                    content: name
                })
                make("mantle.work.effort.WorkEffortCommEvent", {workEffortId: key, communicationEventId: key})
                // a tag is always an organization's
                if (organizationPartyId)
                    make("mantle.record.RecordTagDefinition", {
                        recordTagDefinitionId: key,
                        tagCode: name,
                        description: name,
                        organizationPartyId
                    })
            }
            // who a contact of the household and one of a business are to a member of the household and to somebody shared by all
            for (const name of ["HOME", "BUS"])
                for (const toPartyId of [id("CAROL"), id("R_NONE")])
                    make("mantle.party.PartyRelationship", {
                        relationshipTypeEnumId: "PrtFriend",
                        fromPartyId: id("R_" + name),
                        toPartyId,
                        relationshipName: name,
                        fromDate: 0
                    })
        })
    },
    cleanup() {
        ec.message.clearErrors()
    }
})

feature("an administrator held to no organization finds every business's records and those of none", {
    when() {
        return as("john.doe", undefined, () => ({
            found: foundAll(),
            relationships: of("mantle.party.PartyRelationship", {toPartyId: HOME}),
            working: of("mantle.party.PartyRelationship", {toPartyId: BUSINESS}),
            friends: friends(),
            profiles: of("mantle.party.HouseholdMember", {organizationPartyId: HOME}),
            organizations: [HOME, BUSINESS].map(organizationPartyId =>
                of("mantle.party.InternalOrganization", {organizationPartyId})
            ),
            visible: Object.keys(owners).map(visible),
            lists: views.map(inView),
            comments: comments(),
            reads: Object.keys(owners).map(reads)
        }))
    },
    then({found, relationships, working, friends, profiles, organizations, visible, lists, comments, reads}) {
        same(found, ["BUS,NONE", "BUS,NONE", "BUS,NONE", "BUS"])
        relationships === 0
        working === 1
        friends === "BUS"
        profiles === 0
        same(organizations, [0, 1])
        same(visible, [false, true, true])
        same(lists, ["BUS,NONE", "BUS,NONE", "BUS,NONE"])
        comments === "BUS,NONE"
        same(reads, [false, true, true])
    }
})

feature("a member finds the household's records in it, and their own party in a business's request", {
    when() {
        return {
            home: as("CAROL", HOME, () => ({
                found: foundAll().map(names => names.split(",").includes("HOME") && !names.split(",").includes("BUS")),
                visible: visible("HOME"),
                comments: comments(),
                friends: friends(),
                reads: Object.keys(owners).map(reads)
            })),
            business: as("CAROL", undefined, () => ({
                own: of("mantle.party.Party", {partyId: id("CAROL")}),
                found: foundAll().some(names => names.includes("HOME"))
            }))
        }
    },
    then({home, business}) {
        home.found.every(Boolean)
        home.visible
        home.comments.split(",").includes("HOME")
        home.friends === "HOME"
        same(home.reads, [true, false, false])
        business.own === 1
        !business.found
    }
})

feature("a list of organizations offers businesses, and a refused password names no household", {
    when() {
        return as("john.doe", undefined, () => ({
            businesses: Households().businessIds(),
            words: Array.from(call("mantle.party.PartyServices.find#PasswordRefuseWords", {}).words)
        }))
    },
    then({businesses, words}) {
        businesses.includes(BUSINESS)
        !businesses.includes(HOME)
        !words.includes("Jones Household")
    }
})

feature(
    "every grant with an organization filter set, and the Mantle REST API's, has the one that holds the records of households",
    {
        when() {
            const sets = new Map()
            for (const row of all("moqui.security.ArtifactAuthzFilter"))
                sets.set(row.artifactAuthzId, (sets.get(row.artifactAuthzId) || []).concat(row.entityFilterSetId))
            return {
                without: Array.from(sets)
                    .filter(([, ids]) => ids.some(setId => ["MANTLE_USER_ORG", "MANTLE_ACTIVE_ORG"].includes(setId)))
                    .filter(([, ids]) => !ids.includes("MANTLE_PRIVATE_CONTACT"))
                    // the shipped ones: another spec's are its own
                    .filter(([artifactAuthzId]) =>
                        /^(BOSS|HOME|MANTLE|Mantle|MARBLE|Marble|MY|PASS|Simple|SVC|THREE)/.test(artifactAuthzId)
                    )
                    .map(([artifactAuthzId]) => artifactAuthzId)
                    .join(", "),
                rest: sets.get("MANTLE_API_ADMIN") || []
            }
        },
        then({without, rest}) {
            without === ""
            rest.includes("MANTLE_PRIVATE_CONTACT")
        }
    }
)

feature("each kind of record HOME keeps has a filter in that set, or a reason why not", {
    when() {
        const filtered = new Set(
            all("moqui.security.EntityFilter", {entityFilterSetId: "MANTLE_PRIVATE_CONTACT"})
                .filter(row => row.entityFilterId.startsWith("MPC_HOME_"))
                .map(row => row.entityName)
        )
        return {
            missing: Object.keys(kept)
                .filter(name => !kept[name] && !filtered.has(name))
                .join(", "),
            unlisted: Array.from(filtered)
                .filter(name => kept[name] !== "" && !/InternalOrganization$|UserAccountOrganization$/.test(name))
                .join(", ")
        }
    },
    then({missing, unlisted}) {
        missing === ""
        unlisted === ""
    }
})
