// The field rules of a status flow (WorkFieldRule) hold for every change of a work item, whatever writes it
// (service/mantle/work/WorkFieldRules.js): a field required in a status is there when the item goes to it, one that is read only keeps its
// value, but for the holders of a rule's roles. What a service works out is no change of the user.
// Run: ./moq test mr-mantle --spec WorkItemFieldRules
const TASK = "mantle.work.TaskServices"
const EFFORT = "mantle.work.WorkEffortServices"
const WORK = "mantle.work.effort.WorkEffort"
const RULE = "mantle.work.effort.WorkFieldRule"
const PASSWORD = "Lantern-quartz-41!"
const grants = ec.resource.script("component://mr-mantle/test/ServiceGrants.js")
const people = {}

// a rule of the flow; roles are those it does not hold for
function rule(fieldName, ruleEnumId, more = {}, roles = []) {
    const { workFieldRuleId } = call("create#" + RULE, { statusFlowId: "WFR_FLOW", fieldName, ruleEnumId, ...more })
    for (const [roleOfEnumId, roleTypeId] of roles) call(`create#${RULE}Role`, { workFieldRuleId, roleOfEnumId, roleTypeId })
}
const project = (workEffortId, statusFlowId) =>
    call("mantle.work.ProjectServices.create#Project", { workEffortId, workEffortName: "Rules " + workEffortId, visibilityEnumId: "WevWorkGroup", statusFlowId })

spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        call("create#moqui.basic.StatusFlow", { statusFlowId: "WFR_FLOW", statusTypeId: "WorkEffort", description: "Ruled" })
        call("create#mantle.work.effort.WorkFlow", { statusFlowId: "WFR_FLOW" })
        for (const [statusId, toStatusId] of [["WeInPlanning", "WeInProgress"], ["WeInProgress", "WeInReview"], ["WeInReview", "WeInProgress"], ["WeInReview", "WeComplete"],
            ["WeInProgress", "WeComplete"]]) call("create#moqui.basic.StatusFlowTransition", { statusFlowId: "WFR_FLOW", statusId, toStatusId })
        project("WFR", "WFR_FLOW")
        project("WFO", null)
        call("create#moqui.entity.CustomField", { customFieldId: "WFR_SEVERITY", entityName: WORK, fieldKey: "wfrSeverity", label: "Severity", fieldTypeEnumId: "CftText" })
        call("create#moqui.entity.CustomField", { customFieldId: "WFR_ENDED", entityName: WORK, fieldKey: "wfrEnded", label: "Ended", fieldTypeEnumId: "CftText", thruDate: 1000 })
        // In Review: an estimate, a component and a severity, but no severity from the item's reporter; the due date stays but for the
        // project's manager, and so do the assignees, the labels and the severity
        rule("estimate", "WfrRequired", { statusId: "WeInReview" })
        rule("component", "WfrRequired", { statusId: "WeInReview", purposeEnumId: "WepFix" })
        rule("custom:wfrSeverity", "WfrRequired", { statusId: "WeInReview", purposeEnumId: "WepFix" }, [["WrrItem", "Reporter"]])
        rule("custom:wfrEnded", "WfrRequired", { statusId: "WeInReview" })
        for (const field of ["due", "assignees", "labels", "milestone", "custom:wfrSeverity"])
            rule(field, "WfrReadOnly", { statusId: "WeInReview", purposeEnumId: "WepTask" }, [["WrrProject", "ProjectManager"]])
        // both: read only
        rule("points", "WfrRequired", { statusId: "WeInReview" })
        rule("points", "WfrReadOnly", { statusId: "WeInReview" })

        grants.workItemScreen("WFR_SCREEN")
        grants.services("WFR_SCREEN", [`${TASK}.set#TaskStatus`, `${TASK}.update#Task`, `${TASK}.create#Task`, `${EFFORT}.add#WorkEffortParty`, `${EFFORT}.clone#WorkEffort`])
        call("create#moqui.security.ArtifactGroupMember", { artifactGroupId: "WFR_SCREEN", artifactName: WORK, artifactTypeEnumId: "AT_ENTITY", nameIsPattern: "N", inheritAuthz: "Y" })
        for (const [name, roleTypeId] of [["Mona", "ProjectManager"], ["Pat", "Programmer"], ["Flora", null]]) {
            const username = "wfr." + name.toLowerCase()
            const { partyId } = call("mantle.party.PartyServices.create#Person", { firstName: name, lastName: "Rules" })
            const { userId } = call("mantle.party.PartyServices.create#PartyUserAccount", { partyId, emailAddress: username + "@example.com", username, newPassword: PASSWORD, newPasswordVerify: PASSWORD })
            call("create#moqui.security.UserGroupMember", { userGroupId: "WFR_SCREEN", fromDate: "0", userId })
            if (roleTypeId) call(EFFORT + ".add#WorkEffortParty", { workEffortId: "WFR", partyId, roleTypeId, statusId: "WeptAssigned" })
            people[name] = { username, partyId, userId }
        }
        people.component = call(`mantle.work.ProjectServices.create#Component`, { rootWorkEffortId: "WFR", workEffortName: "Rules component" }).workEffortId
    },
    setup() { ec.artifactExecution.disableAuthz() },
    cleanup() {
        ec.artifactExecution.enableAuthz()
        login("john.doe")
    },
    cleanupSpec() {
        // ended, so that no project of the specs after this one is offered them, and no item has these fields
        ec.artifactExecution.disableAuthz()
        try {
            ec.entity.find("mantle.work.effort.WorkFlow").condition("statusFlowId", "in", ["WFR_FLOW", "WFR_TWO"]).updateAll({ thruDate: 1000 })
            for (const field of ec.entity.find("moqui.entity.CustomField").condition("customFieldId", "in", ["WFR_SEVERITY", "WFR_SIZE", "WFR_AREAS"]).list())
                call("update#moqui.entity.CustomField", { customFieldId: field.customFieldId, lastUpdatedStamp: field.lastUpdatedStamp, thruDate: 1000 })
        } finally { ec.artifactExecution.enableAuthz() }
    },
})

const row = (id) => ec.entity.find(WORK).condition("workEffortId", id).disableAuthz().one()
const statusOf = (id) => row(id).statusId
function errorOf(action) {
    try { action() } catch (e) { ec.message.clearErrors(); return String(e.message) }
    const errors = ec.message.getErrorsString() || null
    ec.message.clearErrors()
    return errors
}
// an item made by no user, whom no rule holds
function item(statusId, more = {}, root = "WFR") {
    const id = root + "-T" + ec.entity.sequencedIdPrimary(WORK)
    ec.user.logoutLocal()
    try {
        ec.artifactExecution.disableAuthz()
        call("create#" + WORK, { workEffortId: id, rootWorkEffortId: root, workEffortTypeEnumId: "WetTask", purposeEnumId: "WepTask", workEffortName: "Ruled item", statusId, priority: 5,
            resolutionEnumId: "WerUnresolved", ...more })
    } finally { login("john.doe"); ec.artifactExecution.disableAuthz() }
    return id
}
const by = (name, action) => grants.granted(people[name].username, () => errorOf(action), PASSWORD)
const NEEDED = "Estimate is required in status In Review"

feature("a move to a status that requires a field is refused on every way in while the item lacks it, and made when one save fills it", {
    allowMessageErrors: true,
    when() {
        const statusId = "WeInReview"
        const ways = {
            status: (workEffortId) => call(`${TASK}.set#TaskStatus`, { workEffortId, statusId }),
            task: (workEffortId) => call(`${TASK}.update#Task`, { workEffortId, statusId }),
            work: (workEffortId) => call(`${EFFORT}.update#WorkEffort`, { workEffortId, statusId }),
            entity: (workEffortId) => call("update#" + WORK, { workEffortId, statusId }),
            record: (workEffortId) => row(workEffortId).set("statusId", statusId).update(),
        }
        const tried = Object.entries(ways).map(([way, move]) => {
            const [lacks, has] = [item("WeInProgress"), item("WeInProgress", { estimatedWorkTime: 2 })]
            return { way, error: errorOf(() => move(lacks)), stays: statusOf(lacks), otherError: errorOf(() => move(has)), goes: statusOf(has) }
        })
        const both = item("WeInProgress")
        const filled = errorOf(() => call(`${TASK}.update#Task`, { workEffortId: both, statusId, estimatedWorkTime: 3 }))
        // a merge has the rights of who merged, and leaves what lacks a field
        rule("estimate", "WfrRequired", { statusId: "WeComplete" }, [["WrrProject", "ProjectManager"]])
        call("create#moqui.resource.GitRepository", { repositoryId: "wfr" })
        const merged = ([person, more], index) => {
            const [id, mergeRequestId] = [item("WeInProgress", more), "WFR_MR" + index]
            call("create#moqui.resource.GitMergeRequest", { mergeRequestId, repositoryId: "wfr", mergeRequestNum: index + 1, statusId: "GmrMerged", title: "Merged", mergedByUserId: person?.userId })
            call("create#" + WORK + "GitMergeRequest", { workEffortId: id, mergeRequestId, completeOnMerge: "Y" })
            // the event is signed in as who merged; with none it is not known who did
            person ? login(person.username, PASSWORD) : login("john.doe")
            ec.artifactExecution.disableAuthz()
            call("mantle.work.GitServices.handle#MergeRequestEvent", { mergeRequestId, action: "merged" })
            login("john.doe")
            ec.artifactExecution.disableAuthz()
            return statusOf(id)
        }
        return { tried, filled, moved: statusOf(both), commits: [[people.Pat], [null], [people.Mona], [people.Pat, { estimatedWorkTime: 1 }]].map(merged) }
    },
    then({ tried, filled, moved, commits }) {
        tried.filter(({ error }) => !error?.includes(NEEDED)).map(({ way, error }) => [way, error]) == []
        tried.every(({ stays }) => stays == "WeInProgress")
        tried.map(({ otherError }) => otherError) == [null, null, null, null, null]
        tried.every(({ goes }) => goes == "WeInReview")
        [filled, moved] == [null, "WeInReview"]
        commits == ["WeInProgress", "WeInProgress", "WeComplete", "WeComplete"]
    },
})

feature("a field read only in the item's status keeps its value but for the roles left out; the same value passes, and what a service works out", {
    allowMessageErrors: true,
    when() {
        const due = ec.l10n.parseTimestamp("2026-06-01 00:00:00.000", "yyyy-MM-dd HH:mm:ss.SSS")
        const later = ec.l10n.parseTimestamp("2026-06-09 00:00:00.000", "yyyy-MM-dd HH:mm:ss.SSS")
        const made = () => item("WeInReview", { estimatedWorkTime: 2, estimatedCompletionDate: due, customFields: { wfrSeverity: "low" } })
        const label = call(`${TASK}.create#Label`, { description: "Rules label" }).workEffortCategoryId
        const milestone = call("mantle.work.ProjectServices.create#Milestone", { rootWorkEffortId: "WFR", workEffortName: "Rules milestone" }).workEffortId
        const ways = {
            task: (workEffortId) => call(`${TASK}.update#Task`, { workEffortId, estimatedCompletionDate: later }),
            cleared: (workEffortId) => call(`${TASK}.update#Task`, { workEffortId, estimatedCompletionDate: null }),
            dates: (workEffortId) => call(`${TASK}.set#TaskDates`, { workEffortId, dueDay: "2026-06-09" }),
            entity: (workEffortId) => call("update#" + WORK, { workEffortId, estimatedCompletionDate: later }),
            custom: (workEffortId) => call("update#" + WORK, { workEffortId, customFields: { wfrSeverity: "high" } }),
            person: (workEffortId) => call(`${EFFORT}.add#WorkEffortParty`, { workEffortId, partyId: people.Pat.partyId, roleTypeId: "Assignee" }),
            replaced: (workEffortId) => call(`${EFFORT}.replace#WorkEffortParty`, { workEffortId, newPartyId: people.Pat.partyId, roleTypeId: "Assignee" }),
            label: (workEffortId) => call(`${TASK}.add#TaskLabel`, { workEffortId, workEffortCategoryId: label }),
            plan: (workEffortId) => call(`${TASK}.set#TaskPlanItem`, { workEffortId, assocTypeEnumId: "WeatMilestone", planWorkEffortId: milestone }),
        }
        const errors = Object.fromEntries(Object.entries(ways).map(([way, change]) => [way, errorOf(() => change(made()))]))
        const id = made()
        const same = [errorOf(() => call(`${TASK}.update#Task`, { workEffortId: id, workEffortName: "Renamed", estimatedCompletionDate: due, statusId: "WeInReview" })),
            errorOf(() => call("update#" + WORK, { workEffortId: id, customFields: { wfrSeverity: "low" }, workEffortName: "Renamed again" }))]
        const manager = by("Mona", () => call(`${TASK}.update#Task`, { workEffortId: id, estimatedCompletionDate: later }))
        const pat = by("Pat", () => call(`${TASK}.update#Task`, { workEffortId: id, estimatedCompletionDate: due }))
        // back in progress it is anyone's again, and one who is on it already stays so
        const back = errorOf(() => call(`${TASK}.set#TaskStatus`, { workEffortId: id, statusId: "WeInProgress" }))
        const then = errorOf(() => call(`${TASK}.update#Task`, { workEffortId: id, estimatedCompletionDate: due }))
        // the hours left follow a first estimate and the time spent
        rule("remaining", "WfrReadOnly")
        const estimated = item("WeInProgress")
        const defaults = [errorOf(() => call(`${TASK}.update#Task`, { workEffortId: estimated, estimatedWorkTime: 4 })), row(estimated).remainingWorkTime.toNumber()]
        call("mantle.work.TimeServices.store#TimeEntry", { workEffortId: estimated, partyId: ec.user.userAccount.partyId, hours: 1 })
        defaults.push(row(estimated).remainingWorkTime.toNumber())
        // a sub-item goes with its parent to another project whatever is read only there
        const [parent, child] = [item("WeInProgress"), made()]
        ec.entity.find(WORK).condition("workEffortId", child).one().set("parentWorkEffortId", parent).update()
        const moved = errorOf(() => call(`${TASK}.update#Task`, { workEffortId: parent, rootWorkEffortId: "WFO" }))
        // but for its milestone, which would end: where that is read only the move is refused by the sub-item's name, else it ends
        const planItem = (toWorkEffortId) => ec.entity.find(WORK + "Assoc").condition({ workEffortId: milestone, toWorkEffortId }).one()
        const goes = [["WeInReview", "WFO"], ["WeInProgress", "WFO"], ["WeInReview", null], ["WeInProgress", null]]
        const plans = goes.map(([statusId, rootWorkEffortId]) => {
            const [top, under] = [item("WeInProgress"), item(statusId, { estimatedWorkTime: 2 })]
            ec.entity.find(WORK).condition("workEffortId", under).one().set("parentWorkEffortId", top).update()
            call("create#" + WORK + "Assoc", { workEffortId: milestone, toWorkEffortId: under, workEffortAssocTypeEnumId: "WeatMilestone", fromDate: 0 })
            const refused = errorOf(() => call(`${TASK}.update#Task`, { workEffortId: top, rootWorkEffortId }))
            return { refused: (refused || "").replace(under, "UNDER"), at: [top, under].map((id) => row(id).rootWorkEffortId || null), ended: planItem(under).thruDate != null }
        })
        return { errors, same, name: row(id).workEffortName, manager, pat, back, then, defaults, moved, child: row(child).rootWorkEffortId, plans }
    },
    then({ errors, same, name, manager, pat, back, then, defaults, moved, child, plans }) {
        [errors.task, errors.cleared, errors.dates, errors.entity].every((error) => error?.includes("Due cannot be changed in status In Review"))
        !!errors.custom?.includes("Severity cannot be changed in status In Review")
        [errors.person, errors.replaced].every((error) => error?.includes("Assignee cannot be changed in status In Review"))
        !!errors.label?.includes("Label cannot be changed in status In Review")
        !!errors.plan?.includes("Milestone cannot be changed in status In Review")
        same == [null, null]
        name == "Renamed again"
        manager == null
        !!pat?.includes("Due cannot be changed")
        [back, then, moved] == [null, null, null]
        defaults == [null, 4, 3]
        child == "WFO"
        plans[0].refused.includes("Sub-item UNDER") && plans[0].refused.includes("Milestone cannot be changed in status In Review")
        [plans[0].at, plans[0].ended] == [["WFR", "WFR"], false]
        plans[1] == { refused: "", at: ["WFO", "WFO"], ended: true }
        plans[2] == plans[0]
        plans[3] == { refused: "", at: [null, null], ended: true }
    },
})

feature("a rule is of a type and leaves out its roles; an ended field's does nothing, read only goes before required, and an item that lacks a field is worked on", {
    allowMessageErrors: true,
    when() {
        const review = (id) => () => call(`${TASK}.set#TaskStatus`, { workEffortId: id, statusId: "WeInReview" })
        const fix = () => item("WeInProgress", { purposeEnumId: "WepFix", estimatedWorkTime: 1 })
        const [open, reported] = [fix(), fix()]
        call("create#" + WORK + "Party", { workEffortId: reported, partyId: people.Pat.partyId, roleTypeId: "Reporter", fromDate: 0, statusId: "WeptAssigned" })
        const lacks = by("Pat", review(open))
        call(`${TASK}.set#TaskPlanItem`, { workEffortId: reported, assocTypeEnumId: "WeatComponent", planWorkEffortId: people.component })
        const reporter = by("Pat", review(reported))
        const taken = errorOf(() => call(`${TASK}.set#TaskPlanItem`, { workEffortId: reported, assocTypeEnumId: "WeatComponent", planWorkEffortId: null }))
        // there without its estimate, since before the rule
        const old = item("WeInReview")
        const worked = [() => call(`${TASK}.update#Task`, { workEffortId: old, priority: 2 }), () => call(`${TASK}.add#TaskComment`, { workEffortId: old, body: "Still here" }),
            () => call(`${TASK}.set#TaskStatus`, { workEffortId: old, statusId: "WeInProgress" })].map(errorOf)
        const typed = errorOf(() => call(`${TASK}.update#Task`, { workEffortId: item("WeInReview", { estimatedWorkTime: 1 }), purposeEnumId: "WepFix" }))
        const points = errorOf(() => call(`${TASK}.update#Task`, { workEffortId: item("WeInReview", { estimatedWorkTime: 1 }), estimatedPoints: 3 }))
        return { lacks, reporter, taken, worked, typed, points }
    },
    then({ lacks, reporter, taken, worked, typed, points }) {
        !!lacks?.includes("Component is required in status In Review; Severity is required in status In Review")
        reporter == null
        !!taken?.includes("Component is required in status In Review")
        worked == [null, null, null]
        !!typed?.includes("Component is required in status In Review")
        !!points?.includes("Points cannot be changed in status In Review")
    },
})

feature("another type with other rules, and a role that a rule leaves out, are a manager's to give once work has begun, whatever the flow", {
    allowMessageErrors: true,
    when() {
        const due = ec.l10n.parseTimestamp("2026-06-09 00:00:00.000", "yyyy-MM-dd HH:mm:ss.SSS")
        const id = item("WeInReview", { estimatedWorkTime: 1, ownerPartyId: people.Mona.partyId })
        const retype = (workEffortId, purposeEnumId) => () => call(`${TASK}.update#Task`, { workEffortId, purposeEnumId })
        // the due date stays for a Task, not for a Document
        const round = [by("Pat", retype(id, "WepDocument")), by("Pat", () => call(`${TASK}.update#Task`, { workEffortId: id, purposeEnumId: "WepDocument", estimatedCompletionDate: due }))]
        const bug = item("WeInProgress", { purposeEnumId: "WepFix" })
        const roles = [by("Pat", () => call(`${EFFORT}.add#WorkEffortParty`, { workEffortId: bug, partyId: people.Pat.partyId, roleTypeId: "Reporter" })),
            by("Mona", () => call(`${EFFORT}.add#WorkEffortParty`, { workEffortId: bug, partyId: people.Pat.partyId, roleTypeId: "Reporter" }))]
        const free = [by("Pat", retype(item("WeInPlanning"), "WepDocument")), by("Mona", retype(id, "WepDocument"))]
        // a status that no move leaves is written by the service itself, which asks for the field too
        call("create#moqui.basic.StatusItem", { statusId: "WFR_WAIT", statusTypeId: "WorkEffort", description: "Rules waiting" })
        const waits = item("WFR_WAIT")
        const stuck = [errorOf(() => call(`${EFFORT}.update#WorkEffort`, { workEffortId: waits, statusId: "WeInReview" })), statusOf(waits),
            errorOf(() => call(`${EFFORT}.update#WorkEffort`, { workEffortId: waits, statusId: "WeInReview", estimatedWorkTime: 1 })), statusOf(waits)]
        return { round, roles, free, stuck }
    },
    then({ round, roles, free, stuck }) {
        round.every((error) => !!error?.includes("a manager of its project changes it"))
        !!roles[0]?.includes("The status flow has a rule for the Reporter of an item")
        roles[1] == null
        free == [null, null]
        !!stuck[0]?.includes(NEEDED)
        stuck.slice(1) == ["WFR_WAIT", null, "WeInReview"]
    },
})

feature("a new item has what its first status requires, made by a person, a copy or an import, and one that comes into the project; the user's filters hide no rule", {
    allowMessageErrors: true,
    when() {
        rule("budget", "WfrRequired", { statusId: "WeInPlanning" })
        rule("start", "WfrReadOnly", { statusId: "WeInPlanning" })
        const make = (more) => () => call(`${TASK}.create#Task`, { rootWorkEffortId: "WFR", workEffortName: "New", ...more })
        const start = ec.l10n.parseTimestamp("2026-06-01 00:00:00.000", "yyyy-MM-dd HH:mm:ss.SSS")
        const makes = [make(), make({ totalTimeAllowed: 4, estimatedStartDate: start })].map((action) => by("Pat", action))
        const unbudgeted = item("WeInPlanning")
        // one save judges the status by the type the item had, too
        const typed = item("WeInProgress", { purposeEnumId: "WepFix", estimatedWorkTime: 1 })
        makes.push(errorOf(() => call(`${TASK}.update#Task`, { workEffortId: typed, purposeEnumId: "WepTask", statusId: "WeInReview" })),
            by("Pat", () => call(`${EFFORT}.clone#WorkEffort`, { baseWorkEffortId: unbudgeted })))
        const personal = item("WeInPlanning", { rootWorkEffortId: null }, "WFO")
        const enters = errorOf(() => call(`${TASK}.update#Task`, { workEffortId: personal, rootWorkEffortId: "WFR" }))
        const out = call("mantle.work.WorkItemImportServices.import#WorkItems", { rootWorkEffortId: "WFR", fileText: "Issue key,Summary,Status,Original estimate\nR-1,No estimate,In Review,\nR-2,Estimated,In Review,2h\n" })
        // Flora has a part in the item alone: her organizations' filters hide the project, its flow and so its rules
        const id = item("WeInProgress")
        call("create#" + WORK + "Party", { workEffortId: id, partyId: people.Flora.partyId, roleTypeId: "Assignee", fromDate: 0, statusId: "WeptAssigned" })
        const seen = grants.granted(people.Flora.username, () => Array.from(ec.entity.find(WORK).condition("workEffortId", "in", [id, "WFR"]).selectField("workEffortId").list()).map((found) => found.workEffortId), PASSWORD)
        const flora = by("Flora", () => call(`${TASK}.set#TaskStatus`, { workEffortId: id, statusId: "WeInReview" }))
        return { makes, enters, created: out.createdCount, failures: Array.from(out.failureList).map(({ key, error }) => [key, error]), id, seen, flora, status: statusOf(id) }
    },
    then({ makes, enters, created, failures, id, seen, flora, status }) {
        !!makes[0]?.includes("Hours budget is required in status In Planning")
        makes[1] == null
        !!makes[2]?.includes("Component is required in status In Review")
        !!makes[3]?.includes("Hours budget is required in status In Planning")
        !!enters?.includes("Hours budget is required in status In Planning")
        created == 1
        failures.map(([key]) => key) == ["R-1"]
        failures[0][1].includes(NEEDED)
        seen == [id]
        !!flora?.includes(NEEDED)
        status == "WeInProgress"
    },
})

feature("a calendar client's change that a rule refuses is answered 409 and nothing of it is kept; what a release carries over is no change of the user", {
    allowMessageErrors: true,
    when() {
        const johns = { partyId: ec.user.userAccount.partyId, roleTypeId: "Assignee", fromDate: 0, statusId: "WeptAssigned" }
        const id = item("WeInReview", { estimatedWorkTime: 2, universalId: "wfr-todo", workEffortName: "Ruled item" })
        call("create#" + WORK + "Party", { workEffortId: id, ...johns })
        const { name } = Array.from(call("mantle.work.CalendarDavServices.get#TaskObjectTags").objectList).find((object) => object.workEffortId === id)
        const put = (...lines) => call("mantle.work.CalendarDavServices.put#DavObject", { collectionId: "tasks", objectName: name,
            data: ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Test//EN", "BEGIN:VTODO", "UID:wfr-todo", ...lines, "END:VTODO", "END:VCALENDAR", ""].join("\r\n") }).status
        const answers = [put("SUMMARY:Renamed", "DUE;VALUE=DATE:20260609"), row(id).workEffortName, put("SUMMARY:Renamed"), row(id).workEffortName]
        rule("release", "WfrReadOnly")
        const [first, next] = ["1.0", "1.1"].map((version) => call("mantle.work.ProjectServices.create#Release", { rootWorkEffortId: "WFR", workEffortName: version }).workEffortId)
        const planned = item("WeInProgress")
        call("create#" + WORK + "Assoc", { workEffortId: first, toWorkEffortId: planned, workEffortAssocTypeEnumId: "WeatRelease", fromDate: 0 })
        const hand = errorOf(() => call(`${TASK}.set#TaskRelease`, { workEffortId: planned, releaseWorkEffortId: next }))
        const { movedCount } = call("mantle.work.ProjectServices.release#Release", { workEffortId: first, moveUnfinishedTo: next, publish: false, notify: false })
        return { answers, hand, movedCount }
    },
    then({ answers, hand, movedCount }) {
        answers == [409, "Ruled item", null, "Renamed"]
        !!hand?.includes("Release cannot be changed in status In Progress")
        movedCount == 1
    },
})

feature("what a move works out or brings is no obstacle: the next item of a series, a field to fill in the move, a resolution by commit or calendar; and a move to another project clears nothing read only", {
    allowMessageErrors: true,
    when() {
        const flow = { statusFlowId: "WFR_TWO" }
        call("create#moqui.basic.StatusFlow", { ...flow, statusTypeId: "WorkEffort", description: "Ruled too" })
        call("create#mantle.work.effort.WorkFlow", flow)
        for (const [statusId, toStatusId] of [["WeInPlanning", "WeInProgress"], ["WeInProgress", "WeInReview"], ["WeInProgress", "WeComplete"]])
            call("create#moqui.basic.StatusFlowTransition", { ...flow, statusId, toStatusId })
        for (const id of ["WFT", "WFU"]) project(id, "WFR_TWO")
        call("create#moqui.entity.CustomField", { customFieldId: "WFR_SIZE", entityName: WORK, fieldKey: "wfrSize", label: "Size", fieldTypeEnumId: "CftDecimal" })
        call("create#moqui.entity.CustomField", { customFieldId: "WFR_AREAS", entityName: WORK, fieldKey: "wfrAreas", label: "Areas", fieldTypeEnumId: "CftChoices" })
        rule("assignees", "WfrReadOnly", { ...flow, statusId: "WeInPlanning" })
        rule("budget", "WfrRequired", { ...flow, statusId: "WeInPlanning" })
        for (const field of ["estimate", "resolution", "milestone", "due", "custom:wfrSize", "custom:wfrAreas"]) rule(field, "WfrReadOnly", { ...flow, statusId: "WeInProgress" })
        for (const field of ["estimate", "points"]) rule(field, "WfrRequired", { ...flow, statusId: "WeInReview" })
        rule("resolution", "WfrRequired", { ...flow, statusId: "WeComplete" })
        const day = (text) => ec.l10n.parseTimestamp(text, "yyyy-MM-dd HH:mm")
        const johns = { partyId: ec.user.userAccount.partyId, roleTypeId: "Assignee", fromDate: 0, statusId: "WeptAssigned" }
        const made = (more) => {
            const id = item("WeInProgress", { totalTimeAllowed: 8, ...more }, "WFT")
            call("create#" + WORK + "Party", { workEffortId: id, ...johns })
            return id
        }
        const complete = (workEffortId, more) => errorOf(() => call(`${TASK}.set#TaskStatus`, { workEffortId, statusId: "WeComplete", ...more }))
        const task = (workEffortId, more) => errorOf(() => call(`${TASK}.update#Task`, { workEffortId, ...more }))

        const weekly = made({ estimatedCompletionDate: day("2026-06-01 00:00") })
        call(`${TASK}.set#TaskRecurrence`, { workEffortId: weekly, rrule: "FREQ=WEEKLY" })
        const series = [complete(weekly, { resolutionEnumId: "WerCompleted" }), ec.entity.find(WORK + "RecurrenceInstance").condition("seriesWorkEffortId", weekly).count()]

        const [empty, given] = [made({ estimatedPoints: 1 }), made({ estimatedPoints: 1, estimatedWorkTime: 2 })]
        const fills = [task(empty, { estimatedWorkTime: 3 }), task(empty, { estimatedWorkTime: 3, statusId: "WeInReview" }), task(given, { estimatedWorkTime: 3, statusId: "WeInReview" })]

        const [pushed, phoned] = [made(), made({ universalId: "wfr-two" })]
        call("mantle.work.GitServices.move#TaskFromCommit", { workEffortId: pushed, statusId: "WeComplete" })
        const { name } = Array.from(call("mantle.work.CalendarDavServices.get#TaskObjectTags").objectList).find((object) => object.workEffortId === phoned)
        const answer = call("mantle.work.CalendarDavServices.put#DavObject", { collectionId: "tasks", objectName: name,
            data: ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Test//EN", "BEGIN:VTODO", "UID:wfr-two", "SUMMARY:Ruled item", "STATUS:COMPLETED", "END:VTODO", "END:VCALENDAR", ""].join("\r\n") }).status

        const planned = made()
        const milestone = call("mantle.work.ProjectServices.create#Milestone", { rootWorkEffortId: "WFT", workEffortName: "Kept" }).workEffortId
        call("create#" + WORK + "Assoc", { workEffortId: milestone, toWorkEffortId: planned, workEffortAssocTypeEnumId: "WeatMilestone", fromDate: 0 })
        const leaves = [task(planned, { rootWorkEffortId: "WFU" }), task(made(), { rootWorkEffortId: "WFU" })]

        const requestId = call("mantle.request.RequestServices.create#Request", { requestName: "Ruled request", requestTypeEnumId: "RqtSupport", rootWorkEffortId: "WFT" }).requestId
        const asked = errorOf(() => call("mantle.request.RequestServices.make#RequestWorkItem", { requestId }))

        // the same value however it is written
        const valued = made({ estimatedCompletionDate: day("2026-06-01 17:30"), customFields: { wfrSize: "2.5", wfrAreas: ["a", "b"] } })
        const custom = (customFields) => errorOf(() => call("update#" + WORK, { workEffortId: valued, customFields }))
        const same = [custom({ wfrSize: "2.50" }), custom({ "wfrSize:number-decimal": 2.5 }), custom({ wfrAreas: ["b", "a"] }), task(valued, { estimatedCompletionDate: day("2026-06-01 17:30") })]
        const other = [custom({ wfrSize: "2.6" }), custom({ wfrAreas: ["a"] }), task(valued, { estimatedCompletionDate: day("2026-06-01 00:00") }),
            errorOf(() => call("update#" + WORK, { workEffortId: valued, workEffortTypeEnumId: "WetEvent" }))]
        return { series, fills, moved: [pushed, phoned].map(statusOf), answer, leaves, asked, same, other }
    },
    then({ series, fills, moved, answer, leaves, asked, same, other }) {
        series == [null, 1]
        !!fills[0]?.includes("Estimate cannot be changed in status In Progress")
        fills[1] == null
        !!fills[2]?.includes("Estimate cannot be changed in status In Progress")
        moved == ["WeComplete", "WeComplete"]
        answer == null
        !!leaves[0]?.includes("Milestone cannot be changed in status In Progress")
        leaves[1] == null
        !!asked?.includes("Hours budget is required in status In Planning")
        same == [null, null, null, null]
        other.map((error) => /(Size|Areas|Due) cannot be changed|keeps its kind/.test(error || "")) == [true, true, true, true]
    },
})

feature("of two saves at once the second is asked about what the first wrote; an assignee whom the status requires is given no end", {
    allowMessageErrors: true,
    when() {
        const id = item("WeInProgress", { estimatedWorkTime: 2 })
        const futures = []
        ec.transaction.runRequireNew(null, "The item was not held", () => {
            ec.entity.find(WORK).condition("workEffortId", id).forUpdate(true).one()
            grants.granted(people.Mona.username, () => {
                for (const [name, more] of [["set#TaskStatus", { statusId: "WeInReview" }], ["update#Task", { estimatedWorkTime: "" }]])
                    futures.push(ec.service.async().name(`${TASK}.${name}`).parameters({ workEffortId: id, ...more }).callFuture())
            }, PASSWORD)
            const until = Date.now() + 700
            while (Date.now() < until) { /* both reach the item */ }
        })
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        for (const future of futures) try { future.get() } catch (error) { /* the one refused */ }
        ec.message.clearErrors()
        rule("assignees", "WfrRequired", { statusFlowId: "WFR_TWO", statusId: "WeInProgress" })
        const staffed = item("WeInProgress", {}, "WFT")
        const { workEffortPartyId } = call("create#" + WORK + "Party", { workEffortId: staffed, partyId: people.Pat.partyId, roleTypeId: "Assignee", fromDate: 0, statusId: "WeptAssigned" })
        const ends = errorOf(() => call(`${EFFORT}.update#WorkEffortParty`, { workEffortId: staffed, workEffortPartyId, thruDate: new Date(Date.now() + 60000) }))
        return { estimate: row(id).estimatedWorkTime, status: statusOf(id), ends }
    },
    then({ estimate, status, ends }) {
        (status == "WeInReview") == (estimate != null)
        !!ends?.includes("Assignee is required in status In Progress")
    },
})
