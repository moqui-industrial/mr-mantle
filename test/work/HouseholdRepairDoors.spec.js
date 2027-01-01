// Every service of Maintenance asked with a household's records by somebody they are not for (mr-home plan/design-home-auto.md §10, §11):
// a colleague, somebody of the household at work, an administrator held to no organization, somebody of another household, its guest, and a
// child. None of their answers names anything of the household, and nothing of it is changed; who plans the repairs there gets an answer. The
// services are those that are defined, so a new one is asked too. Run: ./moq test mr-mantle --spec HouseholdRepairDoors
const prefix = "HRD"
const [HOME, OTHER, BUSINESS] = ["_HOME", "_OTHER", "_BUS"].map(name => prefix + name)
const {id, system, make, organization, person, member, allow, as, grant} = ec.resource
    .script("component://mr-mantle/test/party/HouseholdFixture.js")
    .fixture({prefix, artifact: "mantle.spec.HouseholdRepairDoors", call, login})
const SECRET = "Attic leak"
const PERMISSIONS = [
    "VIEW",
    "REQUEST",
    "REQUEST_VIEW_OWN",
    "PLAN",
    "EXECUTE",
    "SUPERVISE",
    "RESOURCE_VIEW",
    "RESOURCE_MANAGE",
    "METER_RECORD"
]
const WORK = "mantle.work.effort.WorkEffort"
const M = "mantle.work.maintenance."
const SERVICES = Array.from(ec.service.getKnownServiceNames())
    .filter(name => /^mantle\.(work|product)\.Maintenance\w*Services\./.test(name))
    // the job's own, of every plan: HouseholdCare has it
    .filter(name => !/run#MaintenanceGeneration|EquipmentImport/.test(name))
    .sort()
const ACTIONS = {transition: "cancel", act: "cancel", reconcile: "skip", store: "pause", triage: "create"}
const given = {
    workEffortId: id("WORK"),
    workEffortIds: [id("WORK")],
    maintenanceScheduleId: id("PLAN"),
    maintenanceScheduleIds: [id("PLAN")],
    assetId: id("THING"),
    facilityId: id("PLACE"),
    toFacilityId: id("PLACE"),
    requestId: id("REQUEST"),
    organizationPartyId: HOME,
    statusId: "all",
    decision: "create",
    summary: "Another",
    workEffortName: "Changed",
    changeReason: "Changed",
    comments: "Changed",
    cancelReasonEnumId: "McrNotNeeded",
    meterValue: 1,
    hours: 1,
    quantity: 1,
    pageNoLimit: true
}
const rows = (entity, conditions) =>
    Array.from(ec.entity.find(entity).condition(conditions).useCache(false).disableAuthz().list(), row => row.getMap())
// what the household has, to compare
const owned = () =>
    JSON.stringify([
        rows(WORK, {ownerPartyId: HOME}),
        rows(M + "MaintenanceWorkOrder", {workEffortId: id("WORK")}),
        rows(M + "MaintenanceSchedule", {organizationPartyId: HOME}),
        rows(M + "MaintenancePolicy", {organizationPartyId: HOME}),
        rows("mantle.request.Request", {organizationPartyId: HOME}),
        rows("mantle.product.asset.Asset", {ownerPartyId: HOME}),
        rows(WORK + "Party", {workEffortId: id("WORK")})
    ])
// Each service asked by somebody, of all they may see and then of the household's records: those whose answer names what it has, and those
// that answered
function asked(name, household) {
    const found = {named: new Set(), answered: new Set()}
    const ask = (service, parameters) => {
        const verb = service.replace(/^.*\.|#.*$/g, "")
        const noun = service.replace(/^.*\./, "")
        try {
            const out = call(service, {...parameters, ...(ACTIONS[verb] ? {action: ACTIONS[verb]} : {})})
            found.answered.add(noun)
            if (JSON.stringify(out ?? "").includes(SECRET)) found.named.add(noun)
        } catch (error) {
            if (String(error.message).includes(SECRET)) found.named.add(noun)
        } finally {
            ec.message.clearErrors()
        }
    }
    as(name, household, () => {
        for (const parameters of [{}, given]) for (const service of SERVICES) ask(service, parameters)
    })
    return {named: Array.from(found.named).sort(), answered: Array.from(found.answered).sort()}
}

// which of the household's records somebody is shown by a link to them: its request, repair and plan
const links = (name, household) =>
    as(name, household, () =>
        [
            ["mantle.request.Request", "REQUEST"],
            [WORK, "WORK"],
            [M + "MaintenanceSchedule", "PLAN"]
        ]
            .filter(([recordEntityName, key]) => {
                try {
                    const out = call("mantle.party.CommunicationServices.get#RecordLinkInfo", {
                        recordEntityName,
                        recordId: id(key)
                    })
                    return out.recordVisible || JSON.stringify(out).includes(SECRET)
                } catch (error) {
                    return String(error.message).includes(SECRET)
                } finally {
                    ec.message.clearErrors()
                }
            })
            .map(([, key]) => key)
            .join()
    )

spec({
    setupSpec() {
        system(() => {
            organization(HOME, "Jones Household", true)
            organization(OTHER, "Smith Household", true)
            organization(BUSINESS, "Bob Jones Consulting", false)
            for (const group of ["USERS", "PLANNERS"])
                make("moqui.security.UserGroup", {userGroupId: id(group), description: "Repair doors " + group})
            for (const permission of PERMISSIONS)
                make("moqui.security.UserGroupPermission", {
                    userGroupId: id("PLANNERS"),
                    userPermissionId: "MAINTENANCE_" + permission,
                    fromDate: 0
                })
            grant(prefix, prefix + "_USERS", ["MANTLE_USER_ORG", "MANTLE_PRIVATE_CONTACT"])
            grant(prefix + "_ADMIN", "ADMIN", ["MANTLE_ACTIVE_ORG", "MANTLE_PRIVATE_CONTACT"], "AUTHZT_ALWAYS")
            person("BOB", HOME, [HOME], [id("PLANNERS")])
            person("SAM", HOME, [HOME])
            person("LEE", OTHER, [OTHER])
            person("GINA", "_NA_", [])
            person("ERIN", BUSINESS, [], [id("PLANNERS")])
            for (const name of ["BOB", "ERIN"])
                make("mantle.party.PartyRelationship", {
                    fromPartyId: id(name),
                    toPartyId: BUSINESS,
                    relationshipTypeEnumId: "PrtEmployee",
                    toRoleTypeId: "OrgInternal",
                    fromDate: 0
                })
            member("BOB", HOME, "HmkMember")
            member("SAM", HOME, "HmkChild")
            member("GINA", HOME, "HmkGuest")
            member("LEE", OTHER, "HmkMember")
            for (const permission of PERMISSIONS) {
                allow("BOB", HOME, "MAINTENANCE_" + permission)
                allow("LEE", OTHER, "MAINTENANCE_" + permission)
            }
            for (const permission of ["REQUEST", "REQUEST_VIEW_OWN"]) allow("SAM", HOME, "MAINTENANCE_" + permission)
            make("mantle.facility.Facility", {
                facilityId: id("PLACE"),
                facilityName: SECRET + " place",
                facilityTypeEnumId: "FcTpRoom",
                ownerPartyId: HOME
            })
            make("mantle.product.asset.Asset", {
                assetId: id("THING"),
                assetName: SECRET + " thing",
                assetTypeEnumId: "AstTpEquipment",
                ownerPartyId: HOME,
                facilityId: id("PLACE")
            })
            make(M + "MaintenancePolicy", {organizationPartyId: HOME, fromDate: 0, closurePolicyEnumId: "MclOnComplete"})
            make(M + "MaintenanceSchedule", {
                maintenanceScheduleId: id("PLAN"),
                scheduleName: SECRET + " plan",
                statusId: "MschActive",
                organizationPartyId: HOME,
                assetId: id("THING"),
                revision: 1
            })
            make(M + "MaintenanceScheduleTerm", {
                maintenanceScheduleId: id("PLAN"),
                fromDate: "2020-01-01 00:00:00",
                intervalQuantity: 1,
                intervalUomId: "TF_mon",
                firstDueLocal: "2026-12-01 08:00"
            })
            // as Maintenance makes it, and nothing else
            const {own} = ec.resource.script("component://mr-mantle/service/mantle/work/RepairTasks.js")
            own(() =>
                make(WORK, {
                    workEffortId: id("WORK"),
                    workEffortName: SECRET,
                    workEffortTypeEnumId: "WetTask",
                    purposeEnumId: "WepMaintenance",
                    statusId: "WeApproved",
                    ownerPartyId: HOME,
                    assetId: id("THING")
                })
            )
            make(M + "MaintenanceWorkOrder", {
                workEffortId: id("WORK"),
                assetId: id("THING"),
                maintenanceKindEnumId: "MkCorrective",
                revision: 1
            })
            make("mantle.request.Request", {
                requestId: id("REQUEST"),
                requestTypeEnumId: "RqtMaintenance",
                statusId: "ReqSubmitted",
                requestName: SECRET + " request",
                organizationPartyId: HOME,
                filedByPartyId: id("BOB")
            })
        })
    },
    cleanup() {
        ec.message.clearErrors()
    }
})

feature("no service of Maintenance names or changes what a household has for anybody it is not for", {
    when() {
        const before = owned()
        const out = {}
        const outside = {ERIN: undefined, BOB: undefined, "john.doe": undefined, LEE: OTHER, GINA: HOME}
        for (const [name, household] of Object.entries(outside)) {
            out[name] = [asked(name, household).named.join(), owned() === before]
        }
        const shown = Object.entries(outside).map(([name, household]) => links(name, household))
        return {out, shown, child: links("SAM", HOME), member: links("BOB", HOME)}
    },
    then({out, shown, child, member}) {
        out == {ERIN: ["", true], BOB: ["", true], "john.doe": ["", true], LEE: ["", true], GINA: ["", true]}
        // nor does a link to one of them show it
        shown == ["", "", "", "", ""]
        child == ""
        member == "REQUEST,WORK,PLAN"
    }
})

feature("a child is answered about what may be reported, and who plans the repairs about all of it", {
    when() {
        return {child: asked("SAM", HOME), member: asked("BOB", HOME)}
    },
    then({child, member}) {
        child.named == ["find#MaintenanceReportTargets"]
        member.named ==
            [
                "find#MaintenanceDue",
                "find#MaintenanceEquipment",
                "find#MaintenanceFacilities",
                "find#MaintenanceReportTargets",
                "find#MaintenanceRequests",
                "find#MaintenanceSchedules",
                "find#MaintenanceWorkOrders",
                "generate#MaintenanceWorkOrders",
                "get#MaintenanceCompliance",
                "get#MaintenanceDue",
                "get#MaintenanceSchedule",
                "get#MaintenanceStatusReport",
                "get#MaintenanceWorkOrder",
                "reconcile#MaintenanceSchedule"
            ]
        member.answered.includes("get#MaintenancePolicy") && !child.answered.includes("get#MaintenancePolicy")
    }
})
