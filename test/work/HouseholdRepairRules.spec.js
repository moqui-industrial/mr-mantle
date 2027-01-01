// What a household's repairs keep apart (mr-home plan/design-home-auto.md §1.1, §8.1, §11): what somebody does, can and has free at their work is in
// no answer of Maintenance to their household (MaintenanceDispatch.js); only who may do repairs there is given one (MaintenanceAccess.js
// requireAssignee); and no task becomes a repair, or a repair a task, but by Maintenance (RepairTasks.js). Bob and Carol live in Jones Household and
// Sam is a child there; Bob works at Bob Jones Consulting, and Erin plans its maintenance. Run: ./moq test mr-mantle --spec HouseholdRepairRules
const prefix = "HRU"
const [HOME, BUSINESS] = ["_HOME", "_BUS"].map(name => prefix + name)
const {id, system, make, organization, person, member, allow, as, grant} = ec.resource
    .script("component://mr-mantle/test/party/HouseholdFixture.js")
    .fixture({prefix, artifact: "mantle.spec.HouseholdRepairRules", call, login})
const S = "mantle.work.MaintenanceServices."
const T = "mantle.work.TaskServices."
const WORK = "mantle.work.effort.WorkEffort"
const NOTICE = "moqui.security.user.NotificationMessageByUser"
const ONLY_THERE = "A repair is made and changed in Home & Auto"
const SKILL = id("WELDING")
// what of Bob's work has its name, or is a number that nothing else here has
const AT_WORK = ["Secret rebuild", "Secret course", "Secret welding", "Secret licence"]
const script = path => ec.resource.script("component://mr-mantle/service/mantle/" + path)
const rows = (entity, conditions) =>
    Array.from(ec.entity.find(entity).condition(conditions).useCache(false).disableAuthz().list())
const state = {}

// what a service answers somebody, {error} when it refuses
const asks = (name, household, service, parameters = {}) =>
    as(name, household, () => {
        try {
            return call(service, parameters)
        } catch (error) {
            return {error: String(error.message)}
        } finally {
            ec.message.clearErrors()
        }
    })
const candidates = (name, household, workEffortId) =>
    asks(name, household, S + "find#MaintenanceCandidates", {workEffortId, windowFrom: state.from, windowThru: state.thru})
const give = (workEffortId, ...names) =>
    asks("CAROL", HOME, S + "schedule#MaintenanceWorkOrder", {workEffortId, assigneePartyIds: names.map(id)})
const people = workEffortId =>
    rows(WORK + "Party", {workEffortId, thruDate: null})
        .map(row => row.partyId.slice(prefix.length + 1))
        .sort()
        .join()
const purposeOf = workEffortId => rows(WORK, {workEffortId})[0].purposeEnumId
const orderOf = (name, household, thing, workEffortName) =>
    as(name, household, () => call(S + "create#MaintenanceWorkOrder", {assetId: id(thing), workEffortName, estimatedWorkTime: 2}))
        .workEffortId
const repair = workEffortName => orderOf("CAROL", HOME, "OVEN", workEffortName)

spec({
    setupSpec() {
        const day = 24 * 3600000
        state.from = new Date(Date.now() + 2 * day)
        state.thru = new Date(Date.now() + 9 * day)
        system(() => {
            organization(HOME, "Jones Household", true)
            organization(BUSINESS, "Bob Jones Consulting", false)
            for (const group of ["USERS", "PLANNERS"])
                make("moqui.security.UserGroup", {userGroupId: id(group), description: "Household repair rules " + group})
            for (const permission of ["PLAN", "VIEW", "SUPERVISE", "EXECUTE"])
                make("moqui.security.UserGroupPermission", {
                    userGroupId: id("PLANNERS"),
                    userPermissionId: "MAINTENANCE_" + permission,
                    fromDate: 0
                })
            grant(prefix, prefix + "_USERS", ["MANTLE_USER_ORG", "MANTLE_PRIVATE_CONTACT"])
            person("BOB", HOME, [HOME])
            person("CAROL", HOME, [HOME])
            person("SAM", HOME, [HOME])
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
            member("CAROL", HOME, "HmkMember")
            member("SAM", HOME, "HmkChild")
            for (const permission of ["VIEW", "PLAN", "EXECUTE", "SUPERVISE", "RESOURCE_VIEW", "SETTINGS_EDIT", "REQUEST"])
                for (const name of ["BOB", "CAROL"]) allow(name, HOME, "MAINTENANCE_" + permission)
            call("update#mantle.party.Person", {partyId: id("SAM"), firstName: "<i>Sam</i>", lastName: 'O"Jones'})
            for (const [thing, ownerPartyId] of [
                ["OVEN", HOME],
                ["PRINTER", BUSINESS]
            ]) {
                make("mantle.facility.Facility", {
                    facilityId: id("AT_" + thing),
                    facilityName: thing + " room",
                    facilityTypeEnumId: "FcTpRoom",
                    ownerPartyId
                })
                make("mantle.product.asset.Asset", {
                    assetId: id(thing),
                    assetName: thing,
                    assetTypeEnumId: "AstTpEquipment",
                    ownerPartyId,
                    facilityId: id("AT_" + thing)
                })
            }
            // a household whose policy asks for qualifications, which it has no way to know
            make("mantle.work.maintenance.MaintenancePolicy", {
                organizationPartyId: HOME,
                fromDate: 0,
                closurePolicyEnumId: "MclOnComplete",
                qualificationBlocks: "Y"
            })
            // Bob at his work: a skill, a licence that ended, thirty hours a week on a project and a course on the days of the repair
            make("moqui.basic.Enumeration", {enumId: SKILL, enumTypeId: "SkillType", description: "Secret welding"})
            make("moqui.basic.Enumeration", {
                enumId: id("LICENCE"),
                enumTypeId: "QualificationType",
                description: "Secret licence"
            })
            make("mantle.humanres.ability.PartySkill", {
                partyId: id("BOB"),
                skillTypeEnumId: SKILL,
                skillLevel: 2,
                sourceEnumId: "SksEvaluated",
                evaluatedDate: 0
            })
            make("mantle.humanres.ability.PartyQualification", {
                partyQualificationId: id("LICENCE"),
                partyId: id("BOB"),
                qualificationTypeEnumId: id("LICENCE"),
                fromDate: 0,
                thruDate: 1000,
                verificationStatusId: "QlVerVerified"
            })
            make(WORK, {
                workEffortId: id("PROJECT"),
                workEffortTypeEnumId: "WetProject",
                workEffortName: "Secret rebuild",
                ownerPartyId: BUSINESS,
                statusId: "WeInProgress"
            })
            make("mantle.work.effort.WorkEffortAllocation", {
                rootWorkEffortId: id("PROJECT"),
                partyId: id("BOB"),
                hoursPerWeek: 30,
                fromDate: "2020-01-01",
                thruDate: "2099-12-31",
                statusId: "WealAllocated"
            })
            make(WORK, {
                workEffortId: id("COURSE"),
                workEffortTypeEnumId: "WetEvent",
                purposeEnumId: "WepTraining",
                workEffortName: "Secret course",
                statusId: "WeInPlanning",
                estimatedStartDate: new Date(Number(state.from) + day),
                estimatedCompletionDate: new Date(Number(state.from) + day + 3 * 3600000)
            })
            make("mantle.humanres.ability.TrainingSession", {
                workEffortId: id("COURSE"),
                organizationPartyId: BUSINESS,
                trainerPartyId: id("BOB"),
                capacity: 4
            })
        })
        state.home = repair("Mend the oven")
        state.work = orderOf("ERIN", undefined, "PRINTER", "Mend the printer")
        // both works ask for the skill and the licence
        system(() => {
            for (const workEffortId of [state.home, state.work])
                make(WORK + "SkillStandard", {
                    workEffortId,
                    skillTypeEnumId: SKILL,
                    minimumSkillLevel: 3,
                    qualificationTypeEnumId: id("LICENCE")
                })
        })
    },
    cleanup() {
        ec.message.clearErrors()
    }
})

feature("nothing of what somebody does at work is told at home, and their work has it as ever", {
    when() {
        const home = candidates("CAROL", HOME, state.home)
        const given = give(state.home, "BOB")
        const work = candidates("ERIN", undefined, state.work)
        const answers = [
            home,
            given,
            ...["get#MaintenanceWorkOrder", "get#MaintenanceMaterials"].map(name =>
                asks(
                    "CAROL",
                    HOME,
                    S.replace(
                        ".MaintenanceServices",
                        name.includes("Materials") ? ".MaintenanceExecutionServices" : ".MaintenanceServices"
                    ) + name,
                    {workEffortId: state.home}
                )
            ),
            asks("CAROL", HOME, S + "transition#MaintenanceWorkOrder", {workEffortId: state.home, action: "start"}),
            asks("CAROL", HOME, S + "find#MaintenanceWorkOrders", {}),
            asks("CAROL", HOME, "mantle.work.MaintenanceSettingsServices.check#MaintenanceReadiness", {organizationPartyId: HOME})
        ]
        return {
            home,
            bob: Array.from(work.candidateList).find(row => row.partyId === id("BOB")),
            told: AT_WORK.filter(name => JSON.stringify(answers).includes(name)),
            errors: answers.map(answer => answer.error || "").join(""),
            readiness: Array.from(answers[6].checks, row => row.checkKey)
        }
    },
    then({home, bob, told, errors, readiness}) {
        home.candidateList.map(row => Object.keys(row).sort().join()) ==
            ["assigned,label,name,partyId,rank", "assigned,label,name,partyId,rank"]
        home.candidateList.map(row => row.label) == ["BOB Household mode", "CAROL Household mode"]
        Object.keys(home)
            .filter(key => home[key] != null)
            .sort() == ["candidateList", "requirementList"]
        home.requirementList == []
        told == []
        errors == ""
        // nor what they may do and cost there
        readiness == ["maintenance.templates", "maintenance.approvers", "maintenance.generationJob"]
        bob.label.includes("Secret welding") && bob.label.includes("h free")
        // about a quarter of his hours are free
        bob.freeHours > 0 && bob.freeHours < 20
        bob.qualificationText.includes("Secret licence")
    }
})

feature("a repair is given to who may do repairs there, and to a child once they may", {
    when() {
        const workEffortId = repair("Oil the hinge")
        const request = as("CAROL", HOME, () =>
            call(S + "report#MaintenanceProblem", {assetId: id("OVEN"), summary: "It hums"})
        ).requestId
        const handler = () =>
            asks("CAROL", HOME, S + "triage#MaintenanceRequest", {
                requestId: request,
                decision: "assign",
                assigneePartyId: id("SAM")
            })
        const offered = () =>
            Array.from(candidates("CAROL", HOME, workEffortId).candidateList, row => row.partyId).includes(id("SAM"))
        const open = () => asks("SAM", HOME, S + "get#MaintenanceWorkOrder", {workEffortId})
        const replace = () =>
            asks("CAROL", HOME, S + "schedule#MaintenanceWorkOrder", {
                workEffortId,
                replacePartyId: id("BOB"),
                withPartyId: id("SAM")
            })
        give(workEffortId, "BOB")
        const all = () =>
            asks("CAROL", HOME, S + "act#MaintenanceWorkOrders", {
                workEffortIds: [workEffortId],
                action: "assign",
                assigneePartyIds: [id("SAM")]
            })
        const before = {
            offered: offered(),
            refusals: [give(workEffortId, "SAM"), replace(), handler()].map(out => String(out.error)),
            all: all(),
            take: asks("SAM", HOME, S + "take#MaintenanceWorkOrder", {workEffortId}).error,
            generic: asks("CAROL", HOME, "mantle.work.WorkEffortServices.add#WorkEffortParty", {
                workEffortId,
                partyId: id("SAM"),
                roleTypeId: "Assignee"
            }).error,
            people: people(workEffortId)
        }
        // the right to do them alone does not show them
        system(() => allow("SAM", HOME, "MAINTENANCE_EXECUTE"))
        const half = {offered: offered(), refused: !!give(workEffortId, "SAM").error}
        system(() => allow("SAM", HOME, "MAINTENANCE_ASSIGNED_VIEW"))
        const after = {
            offered: offered(),
            error: give(workEffortId, "SAM").error,
            handler: handler().error,
            people: people(workEffortId)
        }
        const started = asks("SAM", HOME, S + "transition#MaintenanceWorkOrder", {workEffortId, action: "start"})
        assert(ec.factory.waitWorkerPoolEmpty(50), "The notices were not sent")
        // who lost the right keeps what they have until somebody else is given it, and is given nothing new
        system(() => {
            for (const row of ec.entity
                .find("mantle.party.OrganizationPermission")
                .condition({userId: id("SAM"), userPermissionId: "MAINTENANCE_EXECUTE"})
                .list())
                row.delete()
        })
        return {
            before,
            half,
            after,
            started,
            shown: open(),
            worked: ["complete", "hold"].map(
                action =>
                    asks("SAM", HOME, S + "transition#MaintenanceWorkOrder", {
                        workEffortId,
                        action,
                        holdReasonEnumId: "MhrParts",
                        outcomeEnumId: "MoutRepaired",
                        dispositionEnumId: "MdispAvailable"
                    }).error
            ),
            listed: Array.from(candidates("CAROL", HOME, workEffortId).candidateList)
                .filter(row => row.assigned)
                .map(row => row.partyId),
            listedElsewhere: Array.from(candidates("CAROL", HOME, state.home).candidateList, row => row.partyId).includes(
                id("SAM")
            ),
            kept: give(workEffortId, "SAM", "CAROL").error,
            people: people(workEffortId),
            lost: !!give(state.home, "SAM").error,
            told: rows(NOTICE, {recordId: workEffortId, userId: id("SAM")}).length
        }
    },
    then({before, half, after, started, shown, worked, listed, listedElsewhere, kept, people, lost, told}) {
        const words = '<i>Sam</i> O"Jones may not do repairs here; who organizes the household can allow it'
        before.offered == false
        before.refusals.every(text => text.includes("ASSIGNEE_UNAVAILABLE: " + words))
        JSON.stringify(before.all).includes("may not do repairs here")
        before.take.includes("PERMISSION_DENIED")
        before.generic.includes("MANAGED_WORK")
        before.people == "BOB"
        half == {offered: false, refused: true}
        after == {offered: true, error: undefined, handler: undefined, people: "SAM"}
        started.statusId == "WeInProgress"
        // told once, when it could be worked
        told == 1
        // it is still theirs to read, and not to work
        shown.error == undefined
        JSON.stringify(shown).includes("Oil the hinge")
        worked.every(text => String(text).includes("PERMISSION_DENIED"))
        listed == [id("SAM")]
        listedElsewhere == false
        kept == undefined
        people == "CAROL,SAM"
        lost == true
    }
})

feature("no service of tasks makes a task a repair or a repair a task, and a business's stays as it was", {
    when() {
        const made = (household, name, more) =>
            asks(name, household, T + "create#SimpleTask", {workEffortName: "Paint fence", ...more})
        const fence = made(HOME, "CAROL", {ownerPartyId: HOME}).workEffortId
        const other = repair("Mend the roof")
        // what answers a write: its refusal, or "" when it is made. By a service, by the entity's own as REST calls it, and by the row
        const into = {purposeEnumId: "WepMaintenance"}
        const away = {purposeEnumId: "WepTask"}
        const tries = (workEffortId, values) => [
            asks("CAROL", HOME, T + "update#Task", {workEffortId, ...values}).error || "",
            asks("CAROL", HOME, "mantle.work.WorkEffortServices.update#WorkEffort", {workEffortId, ...values}).error || "",
            asks("CAROL", HOME, "update#" + WORK, {workEffortId, ...values}).error || "",
            asks("CAROL", HOME, "store#" + WORK, {workEffortId, ...values}).error || "",
            as("CAROL", HOME, () => {
                const was = ec.artifactExecution.disableAuthz()
                try {
                    const row = ec.entity.find(WORK).condition({workEffortId}).one()
                    for (const [field, value] of Object.entries(values)) row.set(field, value)
                    row.update()
                    return ""
                } catch (error) {
                    return String(error.message)
                } finally {
                    ec.message.clearErrors()
                    if (!was) ec.artifactExecution.enableAuthz()
                }
            })
        ]
        const business = as(
            "ERIN",
            undefined,
            () => call(T + "create#SimpleTask", {workEffortName: "Paint shed", assignToPartyId: id("ERIN")}).workEffortId
        )
        // an item of a project of theirs leaves the lists in the same way
        const item = id("ITEM")
        system(() => {
            const project = {
                workEffortId: id("GARDEN"),
                workEffortTypeEnumId: "WetProject",
                workEffortName: "Garden",
                statusId: "WeInProgress"
            }
            make(WORK, {...project, ownerPartyId: HOME})
            make(WORK, {
                workEffortId: item,
                rootWorkEffortId: id("GARDEN"),
                workEffortTypeEnumId: "WetTask",
                purposeEnumId: "WepTask",
                workEffortName: "Dig",
                statusId: "WeInPlanning",
                ownerPartyId: HOME
            })
        })
        return {
            item: tries(item, into).slice(2),
            into: tries(fence, into),
            away: tries(other, away),
            // nor out of the household, or as another kind of work
            leaves: tries(other, {organizationPartyId: null, ownerPartyId: id("CAROL")}).slice(2),
            kind: tries(other, {workEffortTypeEnumId: "WetEvent"}).slice(2),
            made: [
                made(HOME, "CAROL", {ownerPartyId: HOME, ...into}).error,
                asks("CAROL", HOME, T + "create#Task", {workEffortName: "New", ownerPartyId: HOME, ...into}).error,
                asks("CAROL", HOME, "create#" + WORK, {
                    workEffortName: "New",
                    workEffortTypeEnumId: "WetTask",
                    statusId: "WeInPlanning",
                    ownerPartyId: HOME,
                    ...into
                }).error,
                asks("CAROL", HOME, "mantle.work.WorkEffortServices.clone#WorkEffort", {baseWorkEffortId: other}).error,
                asks("CAROL", HOME, "mantle.work.WorkEffortServices.clone#WorkEffort", {baseWorkEffortId: fence, ...into}).error
            ].map(error => String(error)),
            business: asks("ERIN", undefined, "update#" + WORK, {workEffortId: business, ...into}).error || purposeOf(business),
            purposes: [purposeOf(fence), purposeOf(other)],
            number: rows(WORK, {ownerPartyId: HOME, ...into}).length
        }
    },
    then({item, into, away, leaves, kind, made, business, purposes, number}) {
        item.every(text => text.includes(ONLY_THERE))
        into.every(text => text.includes(ONLY_THERE))
        away.every(text => text.includes(ONLY_THERE) || text.includes("MANAGED_WORK"))
        away.slice(2).every(text => text.includes(ONLY_THERE))
        leaves.every(text => text.includes("ORGANIZATION_FIXED"))
        kind.every(text => text.includes(ONLY_THERE))
        made[3].includes("MANAGED_WORK")
        made.every((text, index) => index === 3 || text.includes(ONLY_THERE))
        business == "WepMaintenance"
        purposes == ["WepTask", "WepMaintenance"]
        number == 3
    }
})
