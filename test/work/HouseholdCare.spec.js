// The planned care of a household (mr-home plan/design-home-auto.md §8.4; HA-MEMBER): the job of plans, which runs with no user and in no
// household, makes the work of each household's plans beside that of a business's, each in the scope of its own organization; one plan that
// fails is logged by its id and the others go on; who plans the household's repairs is told in the words of a home, and whoever is given
// the work has no reminder that they did not set. Run: ./moq test mr-mantle --spec HouseholdCare
const prefix = "HCQ"
const owners = {JONES: prefix + "_JONES", SMITH: prefix + "_SMITH", BUSINESS: prefix + "_BUS"}
const {id, system, make, organization, person, member, allow, as, grant} = ec.resource
    .script("component://mr-mantle/test/party/HouseholdFixture.js")
    .fixture({prefix, artifact: "mantle.spec.HouseholdCare", call, login})
const S = "mantle.work.MaintenancePlanServices."
const [WORK, ORDER, SCHEDULE] = [
    "mantle.work.effort.WorkEffort",
    "mantle.work.maintenance.MaintenanceWorkOrder",
    "mantle.work.maintenance.MaintenanceSchedule"
]
const rows = (entity, conditions) =>
    Array.from(ec.entity.find(entity).condition(conditions).useCache(false).disableAuthz().list())
const short = value => String(value).substring(prefix.length + 1)
const ordersOf = plan => rows(ORDER, {maintenanceScheduleId: id(plan)})
const reminded = workEffortId =>
    rows(WORK + "Reminder", {workEffortId})
        .map(row => short(row.partyId))
        .sort()
        .join()
const state = {}

// The job alone, as the scheduler runs it, for the plans of this spec: those of others wait as drafts meanwhile
function job() {
    const others = []
    const each = (statusId, ids) =>
        system(() =>
            ec.transaction.runRequireNew(null, "spec plans", () => {
                for (const maintenanceScheduleId of ids) {
                    const plan = ec.entity.find(SCHEDULE).condition({maintenanceScheduleId}).disableAuthz().one()
                    plan.set("statusId", statusId).update()
                }
            })
        )
    for (const {maintenanceScheduleId} of rows(SCHEDULE, {statusId: "MschActive"}))
        if (!maintenanceScheduleId.startsWith(prefix)) others.push(maintenanceScheduleId)
    each("MschDraft", others)
    ec.user.logoutUser()
    try {
        ec.artifactExecution.disableAuthz()
        ec.user.context.remove("scopeMode")
        const out = call(S + "run#MaintenanceGeneration", {batchSize: 2})
        return {...out, mode: ec.resource.script("component://mr-mantle/service/mantle/party/Households.js").mode()}
    } finally {
        login("john.doe")
        each("MschActive", others)
    }
}

spec({
    stepwise: true,
    setupSpec() {
        system(() => {
            organization(owners.JONES, "Jones Household", true)
            organization(owners.SMITH, "Smith Household", true)
            organization(owners.BUSINESS, "Bob Jones Consulting", false)
            for (const group of ["USERS", "PLANNERS"])
                make("moqui.security.UserGroup", {userGroupId: id(group), description: "Household care " + group})
            for (const userPermissionId of ["MAINTENANCE_PLAN", "MAINTENANCE_VIEW"])
                make("moqui.security.UserGroupPermission", {userGroupId: id("PLANNERS"), userPermissionId, fromDate: 0})
            grant(prefix, prefix + "_USERS", ["MANTLE_USER_ORG", "MANTLE_PRIVATE_CONTACT"])
            for (const [name, home] of [
                ["BOB", "JONES"],
                ["CAROL", "JONES"],
                ["SAM", "JONES"],
                ["LEE", "SMITH"]
            ]) {
                person(name, owners[home], [owners[home]])
                member(name, owners[home], name === "SAM" ? "HmkChild" : "HmkMember")
                if (name !== "SAM")
                    for (const permission of ["VIEW", "PLAN", "EXECUTE", "SUPERVISE", "RESOURCE_VIEW"])
                        allow(name, owners[home], "MAINTENANCE_" + permission)
            }
            person("ERIN", owners.BUSINESS, [], [id("PLANNERS")])
            make("mantle.party.PartyRelationship", {
                fromPartyId: id("ERIN"),
                toPartyId: owners.BUSINESS,
                relationshipTypeEnumId: "PrtEmployee",
                toRoleTypeId: "OrgInternal",
                fromDate: 0
            })
            for (const [name, ownerPartyId] of Object.entries(owners))
                make("mantle.facility.Facility", {
                    facilityId: id("AT_" + name),
                    facilityName: "Cellar & <b>stairs</b>",
                    facilityTypeEnumId: "FcTpRoom",
                    timeZone: "America/Denver",
                    ownerPartyId
                })
            // in the order of the job: a business between two households, and one that fails before the last
            for (const [name, owner, scheduleName] of [
                ["A_BOILER", "JONES", 'Service the "boiler"'],
                ["B_LIFT", "BUSINESS", "Lift check"],
                ["C_BROKEN", "JONES", "Broken"],
                ["D_ROOF", "SMITH", null]
            ]) {
                const plan = {maintenanceScheduleId: id(name), fromDate: "2020-01-01 00:00:00"}
                make(SCHEDULE, {
                    maintenanceScheduleId: id(name),
                    scheduleName,
                    statusId: "MschActive",
                    organizationPartyId: owners[owner],
                    facilityId: id("AT_" + owner),
                    revision: 1
                })
                make("mantle.work.maintenance.MaintenanceScheduleTerm", {
                    ...plan,
                    intervalQuantity: 1,
                    intervalUomId: name === "C_BROKEN" ? "TF_yr" : "TF_mon",
                    firstDueLocal: "2026-12-01 08:00",
                    // a team that is not the household's: its work is refused
                    teamPartyId: name === "C_BROKEN" ? owners.BUSINESS : null
                })
            }
        })
    },
    cleanup() {
        ec.message.clearErrors()
    }
})

feature("the job makes the work of a household's plans, one that fails is named and the next go on", {
    when() {
        const out = job()
        assert(ec.factory.waitWorkerPoolEmpty(50), "The notices were not sent")
        const made = {}
        for (const plan of ["A_BOILER", "B_LIFT", "C_BROKEN", "D_ROOF"]) {
            const [order] = ordersOf(plan)
            if (!order) continue
            const work = rows(WORK, {workEffortId: order.workEffortId})[0]
            const notices = rows("moqui.security.user.NotificationMessageByUser", {recordId: order.workEffortId}).filter(row =>
                row.userId.startsWith(prefix)
            )
            made[plan] = {
                name: work.workEffortName,
                description: work.description,
                organization: work.organizationPartyId,
                people: rows(WORK + "Party", {workEffortId: order.workEffortId}).length,
                told: notices.map(row => row.topic + " " + short(row.userId) + ": " + row.titleText).sort()
            }
        }
        state.boiler = ordersOf("A_BOILER")[0]?.workEffortId
        return {out, made, again: job()}
    },
    then({out, made, again}) {
        out.scheduleCount == 4
        out.generatedCount == 3
        out.failedCount == 1
        out.mode == null
        made.C_BROKEN == undefined
        made.A_BOILER.name == 'Service the "boiler"'
        made.A_BOILER.description == null
        made.A_BOILER.organization == owners.JONES
        // a plan names nobody: what it makes waits for somebody to take it
        made.A_BOILER.people == 0
        made.A_BOILER.told ==
            ["BOB", "CAROL"].map(
                name => "HouseholdCareDue " + name + ': It is time for this: Service the "boiler" (Cellar & <b>stairs</b>)'
            )
        made.D_ROOF.name == "Cellar & <b>stairs</b>"
        made.D_ROOF.organization == owners.SMITH
        made.D_ROOF.told.length == 1 && made.D_ROOF.told[0].startsWith("HouseholdCareDue LEE: ")
        made.B_LIFT.description.startsWith("Preventive maintenance of plan ")
        made.B_LIFT.told.length == 1 && made.B_LIFT.told[0].startsWith("MaintenanceDue ERIN: Preventive work order ")
        // one open work order of each plan
        again.generatedCount == 0
    }
})

feature("whoever is given planned work at home has no reminder of it, and at work they have", {
    when() {
        const give = (workEffortId, name, household, more = {}) => {
            as(name, household, () =>
                call("mantle.work.MaintenanceServices.schedule#MaintenanceWorkOrder", {
                    workEffortId,
                    assigneePartyIds: [id(name)],
                    ...more
                })
            )
            return reminded(workEffortId)
        }
        const home = give(state.boiler, "BOB", owners.JONES)
        system(() =>
            make(WORK + "Reminder", {workEffortId: state.boiler, partyId: id("BOB"), reminderSeqId: "01", offsetMinutes: 60})
        )
        const own = reminded(state.boiler)
        const passed = give(state.boiler, "CAROL", owners.JONES)
        const taken = as("LEE", owners.SMITH, () => {
            const {workEffortId} = ordersOf("D_ROOF")[0]
            call("mantle.work.MaintenanceServices.take#MaintenanceWorkOrder", {workEffortId})
            return reminded(workEffortId)
        })
        return {home, own, passed, taken, work: give(ordersOf("B_LIFT")[0].workEffortId, "ERIN", undefined)}
    },
    then({home, own, passed, taken, work}) {
        home == ""
        own == "BOB"
        passed == ""
        taken == ""
        work == "ERIN"
    }
})

feature("planned care is put on hold, resumed, approved, started and done by who lives there", {
    when() {
        const {workEffortId} = ordersOf("A_BOILER")[0]
        const act = (action, more = {}, workId = workEffortId, name = "BOB", household = owners.JONES) =>
            as(name, household, () => {
                try {
                    return call("mantle.work.MaintenanceServices.transition#MaintenanceWorkOrder", {
                        workEffortId: workId,
                        action,
                        ...more
                    }).statusId
                } catch (error) {
                    return error.message
                } finally {
                    ec.message.clearErrors()
                }
            })
        const moves = [
            act("hold", {holdReasonEnumId: "MhrParts"}),
            act("resume"),
            act("approve"),
            act("hold", {holdReasonEnumId: "MhrParts"}),
            act("resume"),
            act("start"),
            act("complete", {outcomeEnumId: "MoutRepaired", dispositionEnumId: "MdispAvailable"})
        ]
        const changes = rows("moqui.entity.EntityAuditLog", {
            changedEntityName: WORK,
            changedFieldName: "statusId",
            pkPrimaryValue: workEffortId
        })
        const by = changes.filter(row => row.newValueText === "WeOnHold").map(row => short(row.changedByUserId))
        // who may only do repairs holds none that is not started
        const roof = ordersOf("D_ROOF")[0].workEffortId
        system(() => {
            for (const permission of ["PLAN", "SUPERVISE"])
                for (const grantRow of ec.entity
                    .find("mantle.party.OrganizationPermission")
                    .condition({userId: id("LEE"), userPermissionId: "MAINTENANCE_" + permission})
                    .list())
                    grantRow.delete()
        })
        const refused = act("hold", {holdReasonEnumId: "MhrParts"}, roof, "LEE", owners.SMITH)
        return {moves, by, refused}
    },
    then({moves, by, refused}) {
        moves == ["WeOnHold", "WeInPlanning", "WeApproved", "WeOnHold", "WeApproved", "WeInProgress", "WeComplete"]
        by == ["BOB", "BOB"]
        refused.includes("PERMISSION_DENIED")
    }
})

feature("a household's plan names no team, though it has one, as its work orders do not", {
    when() {
        const team = id("TEAM")
        system(() => {
            make("mantle.party.Party", {partyId: team, partyTypeEnumId: "PtyOrganization", ownerPartyId: owners.JONES})
            make("mantle.party.Organization", {partyId: team, organizationName: "Cellar crew"})
            make("mantle.party.PartyRole", {partyId: team, roleTypeId: "OrgTeam"})
        })
        const plan = (operationKey, teamPartyId) =>
            as("BOB", owners.JONES, () => {
                try {
                    return call("mantle.work.MaintenancePlanServices.store#MaintenanceSchedule", {
                        operationKey: id(operationKey),
                        scheduleName: "Bleed the radiators",
                        facilityId: id("AT_JONES"),
                        triggerEnumId: "MstCalendar",
                        intervalQuantity: 1,
                        intervalUomId: "TF_yr",
                        firstDueLocal: "2027-10-01 08:00",
                        teamPartyId
                    }).statusId
                } catch (error) {
                    return error.message
                } finally {
                    ec.message.clearErrors()
                }
            })
        const units = ec.resource.script("component://mr-mantle/service/mantle/humanres/UnitEmployers.js")
        return {theirs: units.teamOrganizations([team])[team], refused: plan("WITH", team), made: plan("WITHOUT", null)}
    },
    then({theirs, refused, made}) {
        theirs == owners.JONES
        refused.includes("Work at home is given to people, not to a team")
        made == "MschDraft"
    }
})
