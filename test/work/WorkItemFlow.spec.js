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
        grants.services("PF_SCREEN", [`${TASK}.set#TaskStatus`, `${TASK}.update#Task`, `${TASK}.get#TaskStatusFlow`])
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
