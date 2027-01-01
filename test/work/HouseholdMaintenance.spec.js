// Maintenance's reads past the filters, for an administrator held to no organization, on a server with a household (mr-home
// plan/design-home-auto.md §10.2): what is due, compliance, Home's counts and the status report have every business's plans and work and no
// household's. The system's scope, which the job of plans has, has both. Run: ./moq test mr-mantle --spec HouseholdMaintenance
const prefix = "HQM"
const owners = {HOME: prefix + "_HOME", BUS: prefix + "_BUS"}
const {id, system, make, organization, as, grant} = ec.resource
    .script("component://mr-mantle/test/party/HouseholdFixture.js")
    .fixture({prefix, artifact: "mantle.spec.HouseholdMaintenance", call, login})
const S = "mantle.work.MaintenancePlanServices."
const R = "mantle.work.MaintenanceReportServices."
// which of the two an answer names
const named = answer =>
    Object.keys(owners)
        .filter(name => JSON.stringify(answer).includes(id("P_" + name)))
        .join()

spec({
    setupSpec() {
        system(() => {
            organization(owners.HOME, "Jones Household", true)
            organization(owners.BUS, "Bob Jones Consulting", false)
            grant(prefix + "_ADMIN", "ADMIN", ["MANTLE_ACTIVE_ORG", "MANTLE_PRIVATE_CONTACT"], "AUTHZT_ALWAYS")
            for (const [name, ownerPartyId] of Object.entries(owners)) {
                const key = id("P_" + name)
                make("mantle.facility.Facility", {facilityId: key, facilityName: key, ownerPartyId})
                make("mantle.product.asset.Asset", {
                    assetId: key,
                    assetName: key,
                    assetTypeEnumId: "AstTpEquipment",
                    ownerPartyId,
                    facilityId: key
                })
                make("mantle.work.maintenance.MaintenanceSchedule", {
                    maintenanceScheduleId: key,
                    description: key,
                    statusId: "MschActive",
                    organizationPartyId: ownerPartyId,
                    assetId: key
                })
                // Maintenance alone makes a household's
                ec.resource.script("component://mr-mantle/service/mantle/work/RepairTasks.js").own(() =>
                    make("mantle.work.effort.WorkEffort", {
                        workEffortId: key,
                        workEffortTypeEnumId: "WetTask",
                        purposeEnumId: "WepMaintenance",
                        workEffortName: key,
                        statusId: "WeApproved",
                        ownerPartyId,
                        assetId: key
                    })
                )
                make("mantle.work.maintenance.MaintenanceWorkOrder", {workEffortId: key, assetId: key, revision: 1})
            }
        })
    },
    cleanup() {
        ec.message.clearErrors()
    }
})

feature("what is due, compliance and the status report have a business's plan and repair, and no household's", {
    when() {
        return as("john.doe", undefined, () => ({
            due: named(call(S + "find#MaintenanceDue", {})),
            compliance: named(call(R + "get#MaintenanceCompliance", {})),
            report: named(call(R + "get#MaintenanceStatusReport", {pageNoLimit: true}))
        }))
    },
    then({due, compliance, report}) {
        due === "BUS"
        compliance === "BUS"
        report === "BUS"
    }
})

feature("a generation with no plan named takes no household's, and the system's scope, which the job of plans has, both", {
    when() {
        const Access = ec.resource.script("component://mr-mantle/service/mantle/work/MaintenanceAccess.js")
        return as("john.doe", undefined, () => {
            const was = ec.artifactExecution.disableAuthz()
            try {
                const plans = ec.entity.find("mantle.work.maintenance.MaintenanceSchedule")
                return {
                    asked: named(call(S + "generate#MaintenanceWorkOrders", {preview: true})),
                    job: named(Access.ofScope({organizationPartyIds: null, system: true}, plans).list())
                }
            } finally {
                if (!was) ec.artifactExecution.enableAuthz()
            }
        })
    },
    then({asked, job}) {
        asked === "BUS"
        job === "HOME,BUS"
    }
})
