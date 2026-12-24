// The status flow of a work item holds for every change of its status, whatever writes it (service/mantle/work/WorkRules.js):
// the item's own, else its project's, else Default. A move of another flow is refused on each way in, other kinds of work move as
// before, and an item whose status its flow has not can leave it.
// Run: ./moq test mr-mantle --spec WorkItemFlow
const TASK = "mantle.work.TaskServices"
const WORK = "mantle.work.effort.WorkEffort"
const grants = ec.resource.script("component://mr-mantle/test/ServiceGrants.js")
const state = {}

spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        for (const [workEffortId, statusFlowId] of [["PFD", "WorkEffortDevelopment"], ["PFX", null]])
            call("mantle.work.ProjectServices.create#Project", { workEffortId, workEffortName: "Flow " + workEffortId, visibilityEnumId: "WevRestricted", statusFlowId })
        // Flora has a part in an item alone: her organizations' filters hide the project, and so its flow
        state.flora = call("mantle.party.PartyServices.create#Person", { firstName: "Flora", lastName: "Flow" }).partyId
        const { userId } = call("mantle.party.PartyServices.create#PartyUserAccount", { partyId: state.flora, emailAddress: "pf.flora@example.com",
            username: "pf.flora", newPassword: "Lantern-quartz-41!", newPasswordVerify: "Lantern-quartz-41!" })
        grants.workItemScreen("PF_SCREEN")
        grants.services("PF_SCREEN", [`${TASK}.set#TaskStatus`, `${TASK}.update#Task`, `${TASK}.get#TaskStatusFlow`, `${TASK}.create#Task`])
        call("create#moqui.security.ArtifactGroupMember", { artifactGroupId: "PF_SCREEN", artifactName: WORK, artifactTypeEnumId: "AT_ENTITY",
            nameIsPattern: "N", inheritAuthz: "Y" })
        call("create#moqui.security.UserGroupMember", { userGroupId: "PF_SCREEN", fromDate: "0", userId })
    },
    setup() { ec.artifactExecution.disableAuthz() },
    cleanup() {
        ec.artifactExecution.enableAuthz()
        login("john.doe")
    },
})

const row = (id) => ec.entity.find(WORK).condition("workEffortId", id).disableAuthz().one()
const statusOf = (id) => row(id).statusId
const item = (root, statusId, more) => call(`${TASK}.create#Task`, Object.assign({ rootWorkEffortId: root, workEffortName: "Flow item", statusId }, more)).workEffortId
function errorOf(action) {
    try { action() } catch (e) { ec.message.clearErrors(); return String(e.message) }
    const errors = ec.message.getErrorsString() || null
    ec.message.clearErrors()
    return errors
}
const NOT_ALLOWED = "Status change not allowed from In Planning to Complete"

feature("a move that the item's flow has not is refused on every way in, though another flow has it; one of a Default project makes it", {
    allowMessageErrors: true,
    when() {
        const rest = (workEffortId, path) => ec.screen.makeTest().rootScreen("component://webroot/screen/webroot.xml")
            .render(`rest/s1/mantle/workEfforts/${workEffortId}${path}`, { statusId: "WeComplete" }, "patch")
        const ways = {
            task: (id) => call(`${TASK}.update#Task`, { workEffortId: id, statusId: "WeComplete" }),
            status: (id) => call(`${TASK}.set#TaskStatus`, { workEffortId: id, statusId: "WeComplete" }),
            work: (id) => call("mantle.work.WorkEffortServices.update#WorkEffort", { workEffortId: id, statusId: "WeComplete" }),
            entity: (id) => call("update#" + WORK, { workEffortId: id, statusId: "WeComplete" }),
            record: (id) => row(id).set("statusId", "WeComplete").update(),
            // the flow of the write itself does not open the move
            withFlow: (id) => call("update#" + WORK, { workEffortId: id, statusId: "WeComplete", statusFlowId: "Default" }),
        }
        const tried = Object.entries(ways).map(([way, move]) => {
            const [kept, moved] = [item("PFD", "WeInPlanning"), item("PFX", "WeInPlanning")]
            return { way, error: errorOf(() => move(kept)), stays: statusOf(kept), otherError: errorOf(() => move(moved)), goes: statusOf(moved) }
        })
        const [kept, moved, wide] = [item("PFD", "WeInPlanning"), item("PFX", "WeInPlanning"), item("PFD", "WeInPlanning")]
        ec.artifactExecution.enableAuthz()
        const answers = { kept: rest(kept, "/task"), moved: rest(moved, "/task"), wide: rest(wide, "") }
        ec.artifactExecution.disableAuthz()
        ec.message.clearErrors()
        const commit = item("PFD", "WeInPlanning")
        const fromCommit = call("mantle.work.GitServices.complete#TaskFromCommit", { workEffortId: commit, commitId: "abc123" }).completed
        return { tried, answers, stays: [kept, wide, commit].map(statusOf), goes: statusOf(moved), fromCommit }
    },
    then({ tried, answers, stays, goes, fromCommit }) {
        tried.filter(({ error }) => !error?.includes(NOT_ALLOWED)).map(({ way }) => way) == []
        tried.every(({ stays: status }) => status == "WeInPlanning")
        tried.map(({ otherError }) => otherError) == [null, null, null, null, null, null]
        tried.every(({ goes: status }) => status == "WeComplete")
        [answers.kept.status, answers.wide.status] == [400, 400]
        answers.kept.output.includes(NOT_ALLOWED)
        answers.moved.status == 200
        stays == ["WeInPlanning", "WeInPlanning", "WeInPlanning"]
        goes == "WeComplete"
        fromCommit == false
    },
})

feature("an import that would move an item past its flow says so and leaves its status; the flow of an item is its own before its project's", {
    when() {
        const listed = item("PFD", "WeInPlanning", { sourceReferenceId: "OLD-1" })
        const out = call("mantle.work.WorkItemImportServices.import#WorkItems", { rootWorkEffortId: "PFD", existingPolicy: "update",
            fileText: "Issue key,Summary,Status\nOLD-1,Flow item renamed,Done\nOLD-2,Made complete,Done\n" })
        const own = item("PFD", "WeInPlanning", { statusFlowId: "Default" })
        call(`${TASK}.update#Task`, { workEffortId: own, statusId: "WeComplete" })
        const made = ec.entity.find(WORK).condition({ rootWorkEffortId: "PFD", sourceReferenceId: "OLD-2" }).one()
        return { listed: row(listed), warnings: Array.from(out.warningList).map(({ warning }) => warning), made, own: statusOf(own) }
    },
    then({ listed, warnings, made, own }) {
        listed.workEffortName == "Flow item renamed"
        listed.statusId == "WeInPlanning"
        warnings.some((warning) => warning.includes(NOT_ALLOWED))
        made.statusId == "WeComplete"
        own == "WeComplete"
    },
})

feature("the flow of a project that the user's filters hide still holds for the item they have a part in", {
    when() {
        const id = item("PFD", "WeInPlanning", { assignToPartyId: state.flora })
        const asFlora = (action) => grants.granted("pf.flora", action, "Lantern-quartz-41!")
        const seen = asFlora(() => ec.entity.find(WORK).condition("workEffortId", "in", [id, "PFD"]).selectField("workEffortId").list().map((found) => found.workEffortId))
        const flow = asFlora(() => call(`${TASK}.get#TaskStatusFlow`, { workEffortId: id }))
        const refused = ["set#TaskStatus", "update#Task"].map((name) => asFlora(() => errorOf(() => call(`${TASK}.${name}`, { workEffortId: id, statusId: "WeComplete" }))))
        const begun = asFlora(() => errorOf(() => call(`${TASK}.update#Task`, { workEffortId: id, statusId: "WeInProgress" })))
        return { id, seen: Array.from(seen), flow, refused, begun, status: statusOf(id) }
    },
    then({ id, seen, flow, refused, begun, status }) {
        seen == [id]
        flow.statusFlowId == "WorkEffortDevelopment"
        !flow.transitionList.some(({ toStatusId }) => toStatusId == "WeComplete")
        refused.every((error) => error?.includes(NOT_ALLOWED))
        begun == null
        status == "WeInProgress"
    },
})

feature("an item in a status that its flow has not goes to any open status of the flow, and other kinds of work move as before", {
    when() {
        const id = item("PFX", "WeInTesting")
        const flow = call(`${TASK}.get#TaskStatusFlow`, { workEffortId: id })
        const done = errorOf(() => call("update#" + WORK, { workEffortId: id, statusId: "WeComplete" }))
        const back = errorOf(() => call(`${TASK}.set#TaskStatus`, { workEffortId: id, statusId: "WeInProgress" }))
        // a project, a milestone and a run's operation, which no work item's flow holds, by a move that only another flow has
        const other = [["WetProject", null], ["WetMilestone", null], ["WetTask", "WepProductionRun"]].map(([workEffortTypeEnumId, purposeEnumId]) => {
            const { workEffortId } = call("create#" + WORK, { workEffortTypeEnumId, purposeEnumId, workEffortName: "Other work", statusId: "WeInProgress" })
            return [errorOf(() => call("update#" + WORK, { workEffortId, statusId: "WeClosed" })), statusOf(workEffortId)]
        })
        return { offered: Array.from(flow.transitionList).map(({ toStatusId }) => toStatusId), done, back, status: statusOf(id), other }
    },
    then({ offered, done, back, status, other }) {
        offered == ["WeInPlanning", "WeApproved", "WeInProgress", "WeOnHold"]
        done.includes("Status change not allowed from In Testing to Complete")
        back == null
        status == "WeInProgress"
        other == [[null, "WeClosed"], [null, "WeClosed"], [null, "WeClosed"]]
    },
})

// A flow of the projects' own: a review sends an item back or completes it, the last by a quality lead on the project or the
// reporter of the item; and a way back to planning that no other flow has.
function reviewFlow() {
    call("create#moqui.basic.StatusFlow", { statusFlowId: "PF_REVIEW", statusTypeId: "WorkEffort", description: "Reviewed" })
    call("create#mantle.work.effort.WorkFlow", { statusFlowId: "PF_REVIEW" })
    for (const [statusId, toStatusId] of [["WeInPlanning", "WeInProgress"], ["WeInProgress", "WeInReview"], ["WeInReview", "WeInProgress"], ["WeInReview", "WeComplete"],
        ["WeInProgress", "WeInPlanning"]]) call("create#moqui.basic.StatusFlowTransition", { statusFlowId: "PF_REVIEW", statusId, toStatusId })
    for (const [roleOfEnumId, roleTypeId] of [["WrrProject", "QualityLead"], ["WrrItem", "Reporter"]])
        call("create#mantle.work.effort.WorkFlowMoveRole", { statusFlowId: "PF_REVIEW", statusId: "WeInReview", toStatusId: "WeComplete", roleOfEnumId, roleTypeId })
}

feature("a move kept for roles is made by who has one on the project or the item, or manages the project; others are told whose it is", {
    when() {
        reviewFlow()
        call("mantle.work.ProjectServices.create#Project", { workEffortId: "PFR", workEffortName: "Flow PFR", visibilityEnumId: "WevWorkGroup", statusFlowId: "PF_REVIEW" })
        const people = {}
        for (const [name, roleTypeId] of [["Quinn", "QualityLead"], ["Mona", "ProjectManager"], ["Pat", "Programmer"]]) {
            const username = "pf." + name.toLowerCase()
            const { partyId } = call("mantle.party.PartyServices.create#Person", { firstName: name, lastName: "Flow" })
            const { userId } = call("mantle.party.PartyServices.create#PartyUserAccount", { partyId, emailAddress: username + "@example.com", username,
                newPassword: "Lantern-quartz-41!", newPasswordVerify: "Lantern-quartz-41!" })
            call("create#moqui.security.UserGroupMember", { userGroupId: "PF_SCREEN", fromDate: "0", userId })
            call("mantle.work.WorkEffortServices.add#WorkEffortParty", { workEffortId: "PFR", partyId, roleTypeId, statusId: "WeptAssigned" })
            people[name] = { username, partyId, userId }
        }
        const reviewed = (more) => item("PFR", "WeInReview", more)
        const by = (name, id, service = "set#TaskStatus") => grants.granted(people[name].username, () => ({
            offered: Array.from(call(`${TASK}.get#TaskStatusFlow`, { workEffortId: id }).transitionList).map(({ toStatusId }) => toStatusId),
            error: errorOf(() => call(`${TASK}.${service}`, { workEffortId: id, statusId: "WeComplete" })) }), "Lantern-quartz-41!")
        const asked = reviewed()
        const reported = reviewed()
        call("mantle.work.WorkEffortServices.add#WorkEffortParty", { workEffortId: reported, partyId: people.Pat.partyId, roleTypeId: "Reporter", statusId: "WeptAssigned" })
        const out = { refused: by("Pat", asked), updated: by("Pat", asked, "update#Task"), stays: statusOf(asked), reporter: by("Pat", reported), lead: by("Quinn", asked),
            manager: by("Mona", reviewed()) }
        // a commit has the rights of who pushed it
        const pushed = (actorUserId) => { const id = reviewed(); return [call("mantle.work.GitServices.complete#TaskFromCommit", { workEffortId: id, commitId: "abc", actorUserId }).completed, statusOf(id)] }
        return { ...out, commits: [people.Pat.userId, "_NA_", people.Quinn.userId].map(pushed) }
    },
    then({ refused, updated, stays, reporter, lead, manager, commits }) {
        refused.offered == ["WeInProgress"]
        [refused, updated].every(({ error }) => error?.includes("From In Review to Complete it is moved by: Quality Lead on the project, Reporter of the item, or a manager of the project"))
        stays == "WeInReview"
        [reporter, lead, manager].map(({ offered }) => offered) == [["WeInProgress", "WeComplete"], ["WeInProgress", "WeComplete"], ["WeInProgress", "WeComplete"]]
        [reporter, lead, manager].map(({ error }) => error) == [null, null, null]
        commits == [[false, "WeInReview"], [false, "WeInReview"], [true, "WeComplete"]]
    },
})

feature("a person makes an item in a first status of its flow, any open one when none is marked; one given none starts in the first", {
    when() {
        const make = (statusId) => {
            let made = null
            const error = grants.granted("pf.pat", () => errorOf(() => { made = call(`${TASK}.create#Task`, { rootWorkEffortId: "PFR", workEffortName: "Started", statusId }).workEffortId }),
                "Lantern-quartz-41!")
            return error || statusOf(made)
        }
        const unmarked = [make(), make("WeInReview"), make("WeComplete")]
        call("create#moqui.basic.StatusFlowItem", { statusFlowId: "PF_REVIEW", statusId: "WeInProgress", isInitial: "Y" })
        const marked = [make(), make("WeInProgress"), make("WeInPlanning")]
        call("delete#moqui.basic.StatusFlowItem", { statusFlowId: "PF_REVIEW", statusId: "WeInProgress" })
        return { unmarked, marked }
    },
    then({ unmarked, marked }) {
        unmarked.slice(0, 2) == ["WeInPlanning", "WeInReview"]
        unmarked[2].includes("A new item starts in one of the first statuses of its flow: In Planning, In Progress, In Review")
        marked.slice(0, 2) == ["WeInProgress", "WeInProgress"]
        marked[2].includes("first statuses of its flow: In Progress")
    },
})

feature("a type of a project has a flow of its own; a move that only the projects' own flows have is none of other work, but of a record that names the flow", {
    when() {
        call("create#mantle.work.effort.WorkTypeFlow", { workEffortId: "PFX", purposeEnumId: "WepFix", statusFlowId: "PF_REVIEW" })
        const flowOf = (id) => call(`${TASK}.get#TaskStatusFlow`, { workEffortId: id }).statusFlowId
        const [fix, task] = [item("PFX", "WeInProgress", { purposeEnumId: "WepFix" }), item("PFX", "WeInProgress")]
        const flows = [fix, task].map(flowOf)
        const back = (id) => [errorOf(() => call("update#" + WORK, { workEffortId: id, statusId: "WeInPlanning" })), statusOf(id)]
        const other = (fields) => call("create#" + WORK, { workEffortName: "Other work", statusId: "WeInProgress", ...fields }).workEffortId
        // the copy of a project has its flows; and who may give an item a flow, and which
        call("mantle.work.ProjectServices.clone#Project", { baseWorkEffortId: "PFX", workEffortId: "PFY", workEffortName: "Copy" })
        const copied = ec.entity.find("mantle.work.effort.WorkTypeFlow").condition({ workEffortId: "PFY", purposeEnumId: "WepFix" }).one()?.statusFlowId
        const given = item("PFR", "WeInPlanning")
        const give = (username, statusFlowId) => grants.granted(username, () => errorOf(() => call(`${TASK}.update#Task`, { workEffortId: given, statusFlowId })), "Lantern-quartz-41!")
        const gives = [give("pf.pat", "Default"), give("pf.mona", "WorkEffortOther"), give("pf.mona", "Default")]
        return { copied, gives, own: row(given).statusFlowId, flows, fix: back(fix), task: back(task), project: back(other({ workEffortTypeEnumId: "WetProject", statusFlowId: "PF_REVIEW" })),
            operation: back(other({ workEffortTypeEnumId: "WetTask", purposeEnumId: "WepProductionRun" })),
            named: back(other({ workEffortTypeEnumId: "WetMilestone", statusFlowId: "PF_REVIEW" })) }
    },
    then({ copied, gives, own, flows, fix, task, project, operation, named }) {
        copied == "PF_REVIEW"
        gives[0].includes("The status flow of an item is set by a manager of its project")
        gives[1].includes("WorkEffortOther is not a status flow that projects take")
        gives[2] == null
        own == "Default"
        flows == ["PF_REVIEW", "Default"]
        fix == [null, "WeInPlanning"]
        [task, project, operation].every(([error, status]) => error?.includes("Status change not allowed from In Progress to In Planning") && status == "WeInProgress")
        named == [null, "WeInPlanning"]
    },
})
