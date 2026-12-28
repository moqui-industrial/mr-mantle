// IronStone Projects work items in mantle.work.TaskServices and ProjectServices (design-projects.md §5 and §15 Work model,
// impl-projects.md P2): the work item tree one level at a time with roll-ups and the ancestors of matches
// (get#WorkItemTree), and only for users who see the project; moves in the tree (move#Task, set#TaskRank with gaps of
// 1000); the status along the task's or the project's flow, the development flow included (set#TaskStatus,
// get#TaskStatusFlow, move#TaskFromCommit); plan items, labels; a task moved to another project with its subtree
// (update#Task); recurring tasks (set#TaskRecurrence, make#NextRecurringTask through the status rule); and the
// WorkItemAssigned notification. New spec, no Groovy original.
const effectiveTime = Date.UTC(2026, 10, 2, 15, 0, 0)
const dayMillis = 86400000
const TASK = "mantle.work.TaskServices"
const PROJECT = "mantle.work.ProjectServices"
const parties = {}
const grants = ec.resource.script("component://mr-mantle/test/ServiceGrants.js")

spec({
    stepwise: true,
    setupSpec() {
        login("john.doe")
        ec.user.setEffectiveTime(effectiveTime)
    },
    setup() { ec.artifactExecution.disableAuthz() },
    cleanup() {
        ec.artifactExecution.enableAuthz()
        login("john.doe")
    },
})

function errorOf(name, params) {
    try { call(name, params) } catch (e) { ec.message.clearErrors(); return String(e.message) }
    const errors = ec.message.getErrorsString ? ec.message.getErrorsString() : null
    ec.message.clearErrors()
    return errors || null
}
const we = (id) => ec.entity.find("mantle.work.effort.WorkEffort").condition("workEffortId", id).one()
const task = (root, name, more) => call(`${TASK}.create#Task`, Object.assign({ rootWorkEffortId: root, workEffortName: name }, more || {})).workEffortId
const tree = (params) => call(`${PROJECT}.get#WorkItemTree`, params)
const ids = (out) => Array.from(out.workItemList || []).map((row) => row.workEffortId)
const byId = (out) => Object.fromEntries(Array.from(out.workItemList || []).map((row) => [row.workEffortId, row]))
const ranks = (parentId) => Array.from(ec.entity.find("mantle.work.effort.WorkEffort").condition("parentWorkEffortId", parentId)
        .orderBy("sequenceNum").list()).map((row) => `${row.workEffortId}:${row.sequenceNum}`)
const assocs = (toId, type) => Array.from(ec.entity.find("mantle.work.effort.WorkEffortAssoc").condition("toWorkEffortId", toId)
        .condition("workEffortAssocTypeEnumId", type).conditionDate("fromDate", "thruDate", null).list()).map((row) => row.workEffortId)

feature("a closed project refuses manual task and planning changes while complete projects and late actuals remain usable", {
    when() {
        const closedId = "PWCLOSED"
        const openId = "PWOPEN"
        call(`${PROJECT}.create#Project`, {workEffortId: closedId, workEffortName: "Closed work control"})
        call(`${PROJECT}.create#Project`, {workEffortId: openId, workEffortName: "Open work control"})
        const closedTask = task(closedId, "Historical task", {priority: 5, estimatedWorkTime: 2})
        const openTask = task(openId, "Current task", {priority: 5})
        const closedMilestone = call(`${PROJECT}.create#Milestone`, {rootWorkEffortId: closedId, workEffortName: "Historical milestone"}).workEffortId
        const openMilestone = call(`${PROJECT}.create#Milestone`, {rootWorkEffortId: openId, workEffortName: "Current milestone"}).workEffortId
        call(`${TASK}.set#TaskMilestone`, {workEffortId: openTask, milestoneWorkEffortId: openMilestone})
        call("create#mantle.work.effort.WorkEffortCategory", {workEffortCategoryId: "PWCLOSED_LBL", categoryTypeEnumId: "WcatLabel", description: "Historical control"})
        call("create#mantle.work.effort.WorkEffortCategory", {workEffortCategoryId: "PWCLOSED_NEW", categoryTypeEnumId: "WcatLabel", description: "New control"})
        call(`${TASK}.add#TaskLabel`, {workEffortId: closedTask, workEffortCategoryId: "PWCLOSED_LBL"})
        const commentId = call(`${TASK}.add#TaskComment`, {workEffortId: closedTask, body: "Historical note"}).communicationEventId
        // a request waiting on the milestone when the project closes: deciding it is a plan change too
        call("create#mantle.approval.Approval", {approvalId: "PWCLOSED_APR", approvalKindEnumId: "WakMilestone",
            recordEntityName: "mantle.work.effort.WorkEffort", recordId: closedMilestone, recordRevision: "gate:", statusId: "ApvPending",
            requestedDate: effectiveTime})
        call("create#mantle.work.effort.MilestoneApprovalFact", {approvalId: "PWCLOSED_APR", workEffortId: closedMilestone, approverPartyId: "EX_JOHN_DOE"})
        call(`${PROJECT}.update#Project`, {workEffortId: closedId, statusId: "WeComplete"})
        const completeError = errorOf(`${TASK}.update#Task`, {workEffortId: closedTask, priority: 6})
        call(`${PROJECT}.update#Project`, {workEffortId: closedId, statusId: "WeClosed"})
        const errors = {
            update: errorOf(`${TASK}.update#Task`, {workEffortId: closedTask, priority: 8}),
            status: errorOf(`${TASK}.set#TaskStatus`, {workEffortId: closedTask, statusId: "WeApproved"}),
            label: errorOf(`${TASK}.add#TaskLabel`, {workEffortId: closedTask, workEffortCategoryId: "PWCLOSED_NEW"}),
            labelDelete: errorOf(`${TASK}.delete#Label`, {workEffortCategoryId: "PWCLOSED_LBL"}),
            labelMerge: errorOf(`${TASK}.merge#Labels`, {fromCategoryId: "PWCLOSED_LBL", intoCategoryId: "PWCLOSED_NEW"}),
            assignment: errorOf("mantle.work.WorkEffortServices.add#WorkEffortParty", {workEffortId: closedTask, partyId: "ORG_ZIZI_JD", roleTypeId: "Assignee"}),
            comment: errorOf(`${TASK}.update#TaskComment`, {workEffortId: closedTask, communicationEventId: commentId, body: "Refused note edit"}),
            legacyMilestone: errorOf(`${TASK}.set#TaskMilestone`, {workEffortId: openTask, milestoneWorkEffortId: closedMilestone}),
            create: errorOf(`${TASK}.create#Task`, {workEffortId: "PWCLOSED-NEW", rootWorkEffortId: closedId, workEffortName: "Refused new task"}),
            targetMove: errorOf(`${TASK}.update#Task`, {workEffortId: openTask, rootWorkEffortId: closedId}),
            sourceMove: errorOf(`${TASK}.update#Task`, {workEffortId: closedTask, rootWorkEffortId: openId}),
            project: errorOf(`${PROJECT}.update#Project`, {workEffortId: closedId, workEffortName: "Refused project rename"}),
            plan: errorOf(`${PROJECT}.create#Milestone`, {rootWorkEffortId: closedId, workEffortName: "Refused milestone"}),
            setting: errorOf(`${PROJECT}.store#ProjectSetting`, {workEffortId: closedId, settingTypeEnumId: "WstEstimateUnit", settingValue: "points"}),
            profile: errorOf(`${PROJECT}.store#ProjectProfile`, {workEffortId: closedId, modules: "requests"}),
            statusUpdate: errorOf(`${PROJECT}.post#ProjectUpdate`, {workEffortId: closedId, healthEnumId: "WehOnTrack", body: "Refused update"}),
            approvalRequest: errorOf(`${PROJECT}.request#MilestoneApproval`, {workEffortId: closedMilestone}),
            approvalApprove: errorOf(`${PROJECT}.approve#MilestoneApproval`, {approvalId: "PWCLOSED_APR"}),
            approvalRefuse: errorOf(`${PROJECT}.refuse#MilestoneApproval`, {workEffortId: closedMilestone, reason: "Refused refusal"}),
            approvalCancel: errorOf(`${PROJECT}.cancel#MilestoneApproval`, {workEffortId: closedMilestone}),
            docsSpace: errorOf(`${PROJECT}.create#ProjectDocsSpace`, {workEffortId: closedId}),
            dependencyTarget: errorOf(`${TASK}.add#TaskDependency`, {workEffortId: openTask, toWorkEffortId: closedTask}),
        }
        const beforeActuals = we(closedTask).getMap()
        // The time entry's existing EECA updates actuals; closing does not prevent a late billable entry or its roll-up.
        call("create#mantle.work.time.TimeEntry", {workEffortId: closedTask, partyId: "EX_JOHN_DOE", fromDate: effectiveTime,
            hours: 1, clientHourRate: 100, vendorHourRate: 0, isBillable: "Y"})
        const copied = call(`${PROJECT}.clone#Project`, {baseWorkEffortId: closedId, workEffortId: "PWCOPY", workEffortName: "Copy of closed work"})
        const approvalStatus = ec.entity.find("mantle.approval.Approval").condition("approvalId", "PWCLOSED_APR").one().statusId
        // reopening is the one change a closed project takes, and then its work is editable again
        const reopenError = errorOf(`${PROJECT}.update#Project`, {workEffortId: closedId, statusId: "WeInPlanning"})
        const reopenedStatus = we(closedId).statusId
        const afterReopenError = errorOf(`${TASK}.update#Task`, {workEffortId: closedTask, priority: 7})
        return {errors, completeError, beforeActuals, openRoot: we(openTask).rootWorkEffortId, openMilestone,
            approvalStatus, reopenError, reopenedStatus, afterReopenError, reopenedPriority: we(closedTask).priority,
            openMemberships: assocs(openTask, "WeatMilestone"),
            unexpectedTask: we("PWCLOSED-NEW"), projectName: we(closedId).workEffortName,
            actualHours: String(we(closedTask).actualWorkTime), projectHours: String(we(closedId).actualWorkTime),
            copiedId: copied.workEffortId, copiedStatus: we("PWCOPY")?.statusId}
    },
    then({errors, completeError, beforeActuals, openRoot, openMilestone, openMemberships, unexpectedTask, projectName, actualHours, projectHours, copiedId, copiedStatus,
            approvalStatus, reopenError, reopenedStatus, afterReopenError, reopenedPriority}) {
        completeError == null
        Object.keys(errors).filter((key) => !String(errors[key]).includes("PROJECT_CLOSED")) == []
        approvalStatus == "ApvPending"
        reopenError == null
        reopenedStatus == "WeInPlanning"
        afterReopenError == null
        reopenedPriority == 7
        beforeActuals.priority == 6
        beforeActuals.statusId == "WeInPlanning"
        beforeActuals.rootWorkEffortId == "PWCLOSED"
        openRoot == "PWOPEN"
        openMemberships == [openMilestone]
        unexpectedTask == null
        projectName == "Closed work control"
        actualHours == "1"
        projectHours == "1"
        copiedId == "PWCOPY"
        copiedStatus == "WeInPlanning"
    },
})

feature("a project's work item tree: one level in rank order with each row's roll-up", {
    when() {
        call(`${PROJECT}.create#Project`, { workEffortId: "PWI", workEffortName: "Work items project", visibilityEnumId: "WevWorkGroup",
                statusFlowId: "WorkEffortDevelopment" })
        // PWI-1 epic > PWI-2 feature > PWI-3, PWI-4; PWI-1 > PWI-5 (cancelled); PWI-6 top level
        task("PWI", "Epic", { estimatedWorkTime: 2, totalTimeAllowed: 40 })
        task("PWI", "Feature", { parentWorkEffortId: "PWI-1", estimatedWorkTime: 1, sequenceNum: 1000 })
        task("PWI", "Story A", { parentWorkEffortId: "PWI-2", estimatedWorkTime: 6, remainingWorkTime: 2, actualWorkTime: 5, sequenceNum: 2000 })
        task("PWI", "Story B", { parentWorkEffortId: "PWI-2", estimatedWorkTime: 4, sequenceNum: 1000, statusId: "WeComplete" })
        task("PWI", "Dropped", { parentWorkEffortId: "PWI-1", estimatedWorkTime: 50, statusId: "WeCancelled", sequenceNum: 2000 })
        task("PWI", "Loose end", { estimatedWorkTime: 3 })
        return { top: tree({ rootWorkEffortId: "PWI", topLevel: true }), level: tree({ parentWorkEffortId: "PWI-2" }),
            found: tree({ workEffortIds: "PWI-3", withAncestors: true }), open: tree({ parentWorkEffortId: "PWI-2", statusId: "WeInPlanning" }) }
    },
    then({ top, level, found, open }) {
        ids(top) == ["PWI-1", "PWI-6"]
        // the epic: its own 2 hours, the feature's 1, the stories' 6 and 4; the cancelled item left out
        byId(top)["PWI-1"].totalEstimatedWorkTime == 13
        byId(top)["PWI-1"].totalBudget == 40
        byId(top)["PWI-1"].childCount == 2
        byId(top)["PWI-1"].itemCount == 3
        byId(top)["PWI-1"].doneCount == 1
        byId(top)["PWI-6"].childCount == 0
        byId(top)["PWI-6"].depth == 0
        top.totals.totalEstimatedWorkTime == 16
        // a level in rank order: Story B (1000) before Story A (2000)
        ids(level) == ["PWI-4", "PWI-3"]
        byId(level)["PWI-3"].depth == 2
        byId(level)["PWI-3"].percentDone == 67
        // a match with its ancestors first, from the top down
        ids(found) == ["PWI-1", "PWI-2", "PWI-3"]
        ids(open) == ["PWI-3"]
    },
})

feature("a Work group project's tree is not seen by a user who is not on it", {
    when() {
        const partyId = call("mantle.party.PartyServices.create#Person", { firstName: "Wendy", lastName: "Items" }).partyId
        parties.Wendy = partyId
        call("mantle.party.PartyServices.create#PartyUserAccount", { partyId, emailAddress: "pwi.wendy@example.com", username: "pwi.wendy",
                newPassword: "Lantern-quartz-41!", newPasswordVerify: "Lantern-quartz-41!" })
        login("pwi.wendy", "Lantern-quartz-41!")
        const outside = { top: tree({ rootWorkEffortId: "PWI", topLevel: true }), level: tree({ parentWorkEffortId: "PWI-1" }),
            found: tree({ workEffortIds: ["PWI-3"], withAncestors: true }) }
        login("john.doe")
        call("mantle.work.WorkEffortServices.add#WorkEffortParty", { workEffortId: "PWI", partyId, roleTypeId: "Programmer", statusId: "WeptAssigned" })
        login("pwi.wendy", "Lantern-quartz-41!")
        const member = tree({ rootWorkEffortId: "PWI", topLevel: true })
        login("john.doe")
        return { outside, member }
    },
    then({ outside, member }) {
        ids(outside.top) == []
        ids(outside.level) == []
        ids(outside.found) == []
        ids(member) == ["PWI-1", "PWI-6"]
    },
})

feature("move#Task re-parents a task in its project and ranks it; a move under itself or its subtree is refused", {
    when() {
        call(`${PROJECT}.create#Project`, { workEffortId: "PWX", workEffortName: "Other project" })
        task("PWX", "Elsewhere")
        // PWI-6 under the feature, after Story B
        const moved = call(`${TASK}.move#Task`, { workEffortId: "PWI-6", parentWorkEffortId: "PWI-2", previousSiblingId: "PWI-4" })
        const afterMove = ranks("PWI-2")
        // the epic under its own story
        const intoOwn = errorOf(`${TASK}.move#Task`, { workEffortId: "PWI-1", parentWorkEffortId: "PWI-3" })
        // to the top, first
        call(`${TASK}.move#Task`, { workEffortId: "PWI-3", parentWorkEffortId: null, previousSiblingId: null })
        const top = ids(tree({ rootWorkEffortId: "PWI", topLevel: true }))
        const audit = Array.from(ec.entity.find("moqui.entity.EntityAuditLog").condition("changedEntityName", "mantle.work.effort.WorkEffort")
                .condition("changedFieldName", "parentWorkEffortId").condition("pkPrimaryValue", "PWI-6").list())
        return { moved, afterMove, intoOwn, top, audit, pwi6: we("PWI-6") }
    },
    then({ moved, afterMove, intoOwn, top, audit, pwi6 }) {
        moved.oldParentWorkEffortId == null
        moved.sequenceNum == 1500
        afterMove == ["PWI-4:1000", "PWI-6:1500", "PWI-3:2000"]
        intoOwn.includes("cannot go under itself or one of its sub-items")
        top[0] == "PWI-3"
        pwi6.parentWorkEffortId == "PWI-2"
        audit.length == 1
        audit[0].newValueText == "PWI-2"
    },
})

feature("set#TaskRank numbers the siblings again when a gap closes or a rank is missing", {
    when() {
        for (const name of ["R1", "R2", "R3"]) task("PWI", name, { parentWorkEffortId: "PWI-4" })
        // no ranks yet: numbered 1000, 2000, 3000 with PWI-9 first
        const first = call(`${TASK}.set#TaskRank`, { workEffortId: "PWI-9", previousSiblingId: null })
        const numbered = ranks("PWI-4")
        call("update#mantle.work.effort.WorkEffort", { workEffortId: "PWI-8", sequenceNum: 1001 })
        // between 1000 and 1001: no gap left
        const closed = call(`${TASK}.set#TaskRank`, { workEffortId: "PWI-7", previousSiblingId: "PWI-9" })
        const afterClosed = ranks("PWI-4")
        // at the end: the last plus 1000
        const last = call(`${TASK}.set#TaskRank`, { workEffortId: "PWI-9", previousSiblingId: "PWI-8" })
        return { first, numbered, closed, afterClosed, last }
    },
    then({ first, numbered, closed, afterClosed, last }) {
        first.renumbered == true
        numbered == ["PWI-9:1000", "PWI-7:2000", "PWI-8:3000"]
        closed.renumbered == true
        afterClosed == ["PWI-9:1000", "PWI-7:2000", "PWI-8:3000"]
        last.renumbered == false
        last.sequenceNum == 4000
    },
})

feature("the status follows the project's development flow: review and testing, a refused skip, the resolution", {
    when() {
        const flow = call(`${TASK}.get#TaskStatusFlow`, { workEffortId: "PWI-6" })
        const skip = errorOf(`${TASK}.set#TaskStatus`, { workEffortId: "PWI-6", statusId: "WeInReview" })
        call(`${TASK}.set#TaskStatus`, { workEffortId: "PWI-6", statusId: "WeInProgress" })
        call(`${TASK}.set#TaskStatus`, { workEffortId: "PWI-6", statusId: "WeInReview" })
        const inReview = we("PWI-6").statusId
        call(`${TASK}.set#TaskStatus`, { workEffortId: "PWI-6", statusId: "WeInTesting" })
        call(`${TASK}.set#TaskStatus`, { workEffortId: "PWI-6", statusId: "WeComplete", resolutionEnumId: "WerDuplicate" })
        const completed = we("PWI-6")
        call(`${TASK}.set#TaskStatus`, { workEffortId: "PWI-6", statusId: "WeInProgress" })
        const reopened = we("PWI-6")
        // a commit naming a task in review completes it, the development flow allowing it
        call(`${TASK}.set#TaskStatus`, { workEffortId: "PWI-6", statusId: "WeInReview" })
        const fromCommit = call("mantle.work.GitServices.move#TaskFromCommit", { workEffortId: "PWI-6" })
        // a task of a Default project: no review
        const defaultFlow = call(`${TASK}.get#TaskStatusFlow`, { workEffortId: "PWX-1" })
        return { flow, skip, inReview, completed, reopened, fromCommit, afterCommit: we("PWI-6"), defaultFlow }
    },
    then({ flow, skip, inReview, completed, reopened, fromCommit, afterCommit, defaultFlow }) {
        flow.statusFlowId == "WorkEffortDevelopment"
        flow.flowStatusIds.includes("WeInReview")
        flow.transitionList.map((row) => row.toStatusId).includes("WeInProgress")
        !flow.transitionList.map((row) => row.toStatusId).includes("WeComplete")
        skip.includes("Status change not allowed from In Planning to In Review")
        inReview == "WeInReview"
        completed.statusId == "WeComplete"
        completed.resolutionEnumId == "WerDuplicate"
        completed.actualCompletionDate != null
        reopened.resolutionEnumId == "WerUnresolved"
        reopened.actualCompletionDate == null
        fromCommit.moved == true
        afterCommit.statusId == "WeComplete"
        defaultFlow.statusFlowId == "Default"
        !defaultFlow.flowStatusIds.includes("WeInReview")
        defaultFlow.flowStatusIds == ["WeInPlanning", "WeApproved", "WeInProgress", "WeOnHold", "WeComplete", "WeClosed", "WeCancelled"]
    },
})

feature("plan items and labels: a release of the project, not of another; a label applied and taken off", {
    when() {
        call("create#mantle.work.effort.WorkEffort", { workEffortId: "PWI-REL-1", workEffortTypeEnumId: "WetRelease", rootWorkEffortId: "PWI", workEffortName: "1.0" })
        call("create#mantle.work.effort.WorkEffort", { workEffortId: "PWX-REL-1", workEffortTypeEnumId: "WetRelease", rootWorkEffortId: "PWX", workEffortName: "X 1.0" })
        call("create#mantle.work.effort.WorkEffortCategory", { workEffortCategoryId: "PWI_LBL", categoryTypeEnumId: "WcatLabel", description: "Backend" })
        call(`${TASK}.set#TaskRelease`, { workEffortId: "PWI-3", releaseWorkEffortId: "PWI-REL-1" })
        const inRelease = assocs("PWI-3", "WeatRelease")
        const otherProject = errorOf(`${TASK}.set#TaskRelease`, { workEffortId: "PWI-3", releaseWorkEffortId: "PWX-REL-1" })
        call(`${TASK}.set#TaskRelease`, { workEffortId: "PWI-3", releaseWorkEffortId: null })
        const cleared = assocs("PWI-3", "WeatRelease")
        call(`${TASK}.set#TaskRelease`, { workEffortId: "PWI-3", releaseWorkEffortId: "PWI-REL-1" })
        call(`${TASK}.add#TaskLabel`, { workEffortId: "PWI-3", workEffortCategoryId: "PWI_LBL" })
        call(`${TASK}.add#TaskLabel`, { workEffortId: "PWI-3", workEffortCategoryId: "PWI_LBL" })
        const labelled = ec.entity.find("mantle.work.effort.WorkEffortCategoryAppl").condition("workEffortId", "PWI-3").count()
        call(`${TASK}.add#TaskLabel`, { workEffortId: "PWI-4", workEffortCategoryId: "PWI_LBL" })
        call(`${TASK}.remove#TaskLabel`, { workEffortId: "PWI-4", workEffortCategoryId: "PWI_LBL" })
        return { inRelease, otherProject, cleared, labelled,
            removed: ec.entity.find("mantle.work.effort.WorkEffortCategoryAppl").condition("workEffortId", "PWI-4").count() }
    },
    then({ inRelease, otherProject, cleared, labelled, removed }) {
        inRelease == ["PWI-REL-1"]
        otherProject.includes("is not a plan item of the project")
        cleared == []
        labelled == 1
        removed == 0
    },
})

feature("a task taken out of its project takes its subtree with it, and leaves its parent and the project's plan items", {
    when() {
        task("PWI", "Out", { workEffortId: "PWI-OUT", parentWorkEffortId: "PWI-4" })
        task("PWI", "Under out", { workEffortId: "PWI-OUT-1", parentWorkEffortId: "PWI-OUT" })
        task("PWI", "Under that", { workEffortId: "PWI-OUT-2", parentWorkEffortId: "PWI-OUT-1" })
        const ids = ["PWI-OUT", "PWI-OUT-1", "PWI-OUT-2"]
        for (const workEffortId of ids) call(`${TASK}.set#TaskPlanItem`, { workEffortId, assocTypeEnumId: "WeatRelease", planWorkEffortId: "PWI-REL-1" })
        call(`${TASK}.update#Task`, { workEffortId: "PWI-OUT-1", workEffortName: "Another name" })
        const stays = ids.map((id) => we(id).rootWorkEffortId)
        call(`${TASK}.update#Task`, { workEffortId: "PWI-OUT", rootWorkEffortId: null })
        return { stays, found: ids.map((id) => [we(id).rootWorkEffortId || null, we(id).parentWorkEffortId || null, assocs(id, "WeatRelease").length]) }
    },
    then({ stays, found }) {
        stays == ["PWI", "PWI", "PWI"]
        found == [[null, null, 0], [null, "PWI-OUT", 0], [null, "PWI-OUT-1", 0]]
    },
})

feature("a task moved to another project takes its subtree, leaves its parent and the old project's plan items; a copy takes the project's next number", {
    when() {
        // PWI-3 (top level now, in the release) with a child; PWI-7 under PWI-4
        task("PWI", "Child of A", { parentWorkEffortId: "PWI-3", workEffortId: "PWI-3A" })
        call(`${TASK}.update#Task`, { workEffortId: "PWI-3", rootWorkEffortId: "PWX" })
        call(`${TASK}.update#Task`, { workEffortId: "PWI-7", rootWorkEffortId: "PWX" })
        const copyId = call("mantle.work.WorkEffortServices.clone#WorkEffort", { baseWorkEffortId: "PWI-3", deepClone: true }).workEffortId
        const copied = ec.entity.find("mantle.work.effort.WorkEffort").condition("parentWorkEffortId", copyId).list()[0]?.workEffortId
        return { a: we("PWI-3"), child: we("PWI-3A"), seven: we("PWI-7"), release: assocs("PWI-3", "WeatRelease"), copies: [copyId, copied] }
    },
    then({ a, child, seven, release, copies }) {
        a.rootWorkEffortId == "PWX"
        child.rootWorkEffortId == "PWX"
        child.parentWorkEffortId == "PWI-3"
        seven.rootWorkEffortId == "PWX"
        seven.parentWorkEffortId == null
        release == []
        // a copy is numbered in its project, its sub-item too
        copies.every((id) => /^PWX-\d+$/.test(id))
    },
})

feature("a number given by hand is passed over, an id that is taken is refused, and a project copied by clone#WorkEffort numbers from 1", {
    when() {
        const CLONE = "mantle.work.WorkEffortServices.clone#WorkEffort"
        call(`${PROJECT}.create#Project`, { workEffortId: "PWN", workEffortName: "Numbers", description: "When a < b" })
        const made = [task("PWN", "By hand", { workEffortId: "PWN-2" }), task("PWN", "First"), task("PWN", "Third"), task("PWN", "By hand too", { workEffortId: "PWN-5" })]
        made.push(call(CLONE, { baseWorkEffortId: "PWN-1" }).workEffortId, call(CLONE, { baseWorkEffortId: "PWN-1" }).workEffortId)
        const taken = [errorOf(`${TASK}.create#Task`, { rootWorkEffortId: "PWN", workEffortId: "PWN-1", workEffortName: "Again" }),
            errorOf(CLONE, { baseWorkEffortId: "PWN-3", workEffortId: "PWN-1" })]
        call(CLONE, { baseWorkEffortId: "PWN", workEffortId: "PWNC", deepClone: true })
        const copies = Array.from(ec.entity.find("mantle.work.effort.WorkEffort").condition("rootWorkEffortId", "PWNC").orderBy("workEffortId").list()).map((row) => row.workEffortId)
        return { made, taken, copies, first: we("PWN-1").workEffortName, next: task("PWNC", "New") }
    },
    then({ made, taken, copies, first, next }) {
        made == ["PWN-2", "PWN-1", "PWN-3", "PWN-5", "PWN-4", "PWN-6"]
        taken.every((error) => error.includes("The ID PWN-1 is already used"))
        first == "First"
        copies == ["PWNC-1", "PWNC-2", "PWNC-3", "PWNC-4", "PWNC-5", "PWNC-6"]
        next == "PWNC-7"
    },
})

feature("a recurring task: the next is made when one completes, on the rule's next date, and when one is skipped; none after the rule stops", {
    when() {
        const due = Date.UTC(2026, 10, 2, 17, 0, 0)
        const first = task("PWX", "Monthly report", { estimatedCompletionDate: due, estimatedStartDate: due - 2 * 3600000, assignToPartyId: parties.Wendy,
                priority: 3, estimatedWorkTime: 2 })
        call(`${TASK}.add#TaskLabel`, { workEffortId: first, workEffortCategoryId: "PWI_LBL" })
        call("update#mantle.work.effort.WorkEffort", { workEffortId: first, customFields: { pwiShift: "Early" } })
        call(`${TASK}.set#TaskRecurrence`, { workEffortId: first, rrule: "RRULE:FREQ=MONTHLY;BYMONTHDAY=2", timeZone: "UTC" })
        call(`${TASK}.set#TaskStatus`, { workEffortId: first, statusId: "WeComplete" })
        const link1 = Array.from(ec.entity.find("mantle.work.effort.WorkEffortRecurrenceInstance").condition("seriesWorkEffortId", first).list())
        const second = link1[0]?.workEffortId
        const secondRow = we(second)
        // completed again after a reopen: no second copy
        call(`${TASK}.set#TaskStatus`, { workEffortId: first, statusId: "WeInProgress" })
        call(`${TASK}.set#TaskStatus`, { workEffortId: first, statusId: "WeComplete" })
        const afterAgain = ec.entity.find("mantle.work.effort.WorkEffortRecurrenceInstance").condition("seriesWorkEffortId", first).count()
        // skipped: cancelled, the next one comes
        call(`${TASK}.set#TaskStatus`, { workEffortId: second, statusId: "WeCancelled" })
        const links = Array.from(ec.entity.find("mantle.work.effort.WorkEffortRecurrenceInstance").condition("seriesWorkEffortId", first).orderBy("recurrenceDate").list())
        const third = links[1]?.workEffortId
        // stop repeating (from an instance): the rule is gone, completing makes nothing
        call(`${TASK}.set#TaskRecurrence`, { workEffortId: third, rrule: "" })
        call(`${TASK}.set#TaskStatus`, { workEffortId: third, statusId: "WeInProgress" })
        call(`${TASK}.set#TaskStatus`, { workEffortId: third, statusId: "WeComplete" })
        return { secondRow, second, afterAgain, third: we(third), linkCount: links.length,
            finalCount: ec.entity.find("mantle.work.effort.WorkEffortRecurrenceInstance").condition("seriesWorkEffortId", first).count(),
            rule: ec.entity.find("mantle.work.effort.WorkEffortRecurrence").condition("workEffortId", first).one(),
            assignees: Array.from(ec.entity.find("mantle.work.effort.WorkEffortParty").condition("workEffortId", second).condition("roleTypeId", "Assignee").list()).map((row) => row.partyId),
            labels: ec.entity.find("mantle.work.effort.WorkEffortCategoryAppl").condition("workEffortId", second).count() }
    },
    then({ secondRow, second, afterAgain, third, linkCount, finalCount, rule, assignees, labels }) {
        secondRow.workEffortName == "Monthly report"
        secondRow.customFields.pwiShift == "Early"
        secondRow.statusId == "WeInPlanning"
        secondRow.rootWorkEffortId == "PWX"
        Number(String(secondRow.estimatedCompletionDate)) == Date.UTC(2026, 11, 2, 17, 0, 0)
        Number(String(secondRow.estimatedStartDate)) == Date.UTC(2026, 11, 2, 15, 0, 0)
        secondRow.priority == 3
        afterAgain == 1
        linkCount == 2
        Number(String(third.estimatedCompletionDate)) == Date.UTC(2027, 0, 2, 17, 0, 0)
        finalCount == 2
        rule == null
        assignees == [parties.Wendy]
        labels == 1
    },
})

feature("a task repeating from its completion: the next is due a week after the day it was completed, not after its due date", {
    when() {
        const due = Date.UTC(2026, 9, 20, 17, 0, 0)
        const late = task("PWX", "Weekly backup check", { estimatedCompletionDate: due })
        call(`${TASK}.set#TaskRecurrence`, { workEffortId: late, rrule: "FREQ=WEEKLY", recurFromCompletion: "Y", timeZone: "UTC" })
        // completed on Nov 2 (the effective time), two weeks late
        call(`${TASK}.set#TaskStatus`, { workEffortId: late, statusId: "WeComplete" })
        const link = Array.from(ec.entity.find("mantle.work.effort.WorkEffortRecurrenceInstance").condition("seriesWorkEffortId", late).list())[0]
        return { next: link ? we(link.workEffortId) : null }
    },
    then({ next }) {
        next != null
        Number(String(next.estimatedCompletionDate)) == Date.UTC(2026, 10, 9, 17, 0, 0)
    },
})

// Chicago's clocks go back on Nov 1, 2026: 00:00 there is 05:00 UTC before it and 06:00 after
feature("a repeating task finished days late: the dates that passed are skipped, today's is kept, and finishing it again another day makes no second one", {
    when() {
        const series = () => Array.from(ec.entity.find("mantle.work.effort.WorkEffortRecurrenceInstance").condition("seriesWorkEffortId", daily).list())
        // due by the day (its midnight), as Commons writes it, on Wednesday, Oct 28; finished on Monday, Nov 2
        const daily = task("PWX", "Empty the inbox", { estimatedCompletionDate: Date.UTC(2026, 9, 28, 5, 0, 0) })
        call(`${TASK}.set#TaskRecurrence`, { workEffortId: daily, rrule: "FREQ=DAILY", timeZone: "America/Chicago" })
        call(`${TASK}.set#TaskStatus`, { workEffortId: daily, statusId: "WeComplete" })
        const made = series()
        try {
            ec.user.setEffectiveTime(effectiveTime + 2 * dayMillis)
            call(`${TASK}.set#TaskStatus`, { workEffortId: daily, statusId: "WeInProgress" })
            call(`${TASK}.set#TaskStatus`, { workEffortId: daily, statusId: "WeComplete" })
        } finally {
            ec.user.setEffectiveTime(effectiveTime)
        }
        return { count: made.length, next: made[0] ? we(made[0].workEffortId) : null, countAgain: series().length }
    },
    then({ count, next, countAgain }) {
        count == 1
        Number(String(next.estimatedCompletionDate)) == Date.UTC(2026, 10, 2, 6, 0, 0)
        countAgain == 1
    },
})

feature("a task repeating from its completion, done in the evening: the day is the one of the rule's time zone, and one done early goes on to the date after its own", {
    when() {
        const nextOf = (seriesId, id) => Array.from(ec.entity.find("mantle.work.effort.WorkEffortRecurrenceInstance").condition("seriesWorkEffortId", seriesId)
                .orderBy("-recurrenceDate").list()).map((row) => we(row.workEffortId)).find((row) => row.workEffortId !== id)
        try {
            // Monday, Nov 2, 20:00 in Chicago is Tuesday in UTC; it was due at 17:00 there on Oct 20
            ec.user.setEffectiveTime(Date.UTC(2026, 10, 3, 2, 0, 0))
            const water = task("PWX", "Water the plants", { estimatedCompletionDate: Date.UTC(2026, 9, 20, 22, 0, 0) })
            call(`${TASK}.set#TaskRecurrence`, { workEffortId: water, rrule: "FREQ=WEEKLY", recurFromCompletion: "Y", timeZone: "America/Chicago" })
            call(`${TASK}.set#TaskStatus`, { workEffortId: water, statusId: "WeComplete" })
            const second = nextOf(water, water)
            call(`${TASK}.set#TaskStatus`, { workEffortId: second.workEffortId, statusId: "WeComplete" })
            return { second, third: nextOf(water, second.workEffortId) }
        } finally {
            ec.user.setEffectiveTime(effectiveTime)
        }
    },
    then({ second, third }) {
        Number(String(second.estimatedCompletionDate)) == Date.UTC(2026, 10, 9, 23, 0, 0)
        third != null
        Number(String(third.estimatedCompletionDate)) == Date.UTC(2026, 10, 16, 23, 0, 0)
    },
})

feature("a party assigned to a task of a project is told on WorkItemAssigned, not when assigning themselves", {
    when() {
        const messages = () => Array.from(ec.entity.find("moqui.security.user.NotificationMessage").condition("topic", "WorkItemAssigned").list())
        const about = (id) => messages().filter((row) => { try { return JSON.parse(row.messageJson).workEffortId === id } catch (e) { return false } })
        const assigned = task("PWI", "For Wendy", { assignToPartyId: parties.Wendy })
        // john.doe assigns himself: no notification
        const mine = task("PWI", "For me", { assignToPartyId: "EX_JOHN_DOE" })
        // a notice is sent by a worker after the commit
        assert(ec.factory.waitWorkerPoolEmpty(50), "The notices were not sent")
        const toWendy = about(assigned)
        // the feed's notice of the changed task goes to its other parties, an assignee of before too: not to who changed it, nor to
        // who was assigned a moment ago once more
        const topic = "MantleTask", other = "PWI_OTHER", name = "Fed for Wendy"
        if (!ec.entity.find("moqui.security.user.NotificationTopic").condition({ topic }).one())
            call("create#moqui.security.user.NotificationTopic", { topic, persistOnSend: "Y" })
        call("create#mantle.party.Party", { partyId: other, partyTypeEnumId: "PtyPerson" })
        call("create#moqui.security.UserAccount", { userId: other, username: other, partyId: other })
        call("create#mantle.work.effort.WorkEffortParty", { workEffortId: assigned, partyId: other, roleTypeId: "Assignee",
            fromDate: new Date(Date.now() - 24 * 60 * 60 * 1000) })
        const partyList = [parties.Wendy, "EX_JOHN_DOE", other].map((partyId) => ({ partyId }))
        call("mantle.party.PartyServices.send#DataDocumentNotifications", { documentList: [{ _type: topic, _id: assigned, name, partyList }] })
        const fed = Array.from(ec.entity.find("moqui.security.user.NotificationMessageByUser").condition({ topic }).list())
            .filter((row) => JSON.parse(row.messageJson).name === name)
        return { toWendy, toMe: about(mine), fed: fed.map((row) => row.userId) }
    },
    then({ toWendy, toMe, fed }) {
        fed == ["PWI_OTHER"]
        toWendy.length == 1
        toWendy[0].titleText.includes("For Wendy")
        toWendy[0].recordId == toWendy[0].recordId
        toMe.length == 0
    },
})

feature("a work item's history: each save is one entry with who, when, old and new, and an item its reader may not see is not in it", {
    when() {
        call(`${PROJECT}.create#Project`, { workEffortId: "PWH", workEffortName: "History project", visibilityEnumId: "WevWorkGroup" })
        call(`${PROJECT}.create#Project`, { workEffortId: "PWHZ", workEffortName: "Hidden project", visibilityEnumId: "WevWorkGroup" })
        call("mantle.work.WorkEffortServices.add#WorkEffortParty", { workEffortId: "PWH", partyId: parties.Wendy, roleTypeId: "Programmer", statusId: "WeptAssigned" })
        task("PWH", "First name", { description: "One\nTwo\nThree", priority: 5, assignToPartyId: "EX_JOHN_DOE" })
        task("PWH", "Parent")
        task("PWHZ", "Secret work")
        call("create#mantle.work.effort.WorkEffortCategory", { workEffortCategoryId: "PWH_LBL", categoryTypeEnumId: "WcatLabel", description: "Frontend" })
        const at = (seconds) => ec.user.setEffectiveTime(effectiveTime + seconds * 1000)
        // one save that ends after the next two began: fields, an assignee, a label and a link to the hidden item
        ec.transaction.runUseOrBegin(null, "Not saved", () => {
            at(10)
            call(`${TASK}.update#Task`, { workEffortId: "PWH-1", workEffortName: "Second name", description: "One\nTwo is List<String> changed\nThree", priority: 5,
                purposeEnumId: "WepFix", estimatedCompletionDate: effectiveTime + 5 * dayMillis })
            at(25)
            call("mantle.work.WorkEffortServices.add#WorkEffortParty", { workEffortId: "PWH-1", partyId: parties.Wendy, roleTypeId: "Assignee", statusId: "WeptAssigned" })
            call(`${TASK}.add#TaskLabel`, { workEffortId: "PWH-1", workEffortCategoryId: "PWH_LBL" })
            call(`${TASK}.add#TaskDependency`, { workEffortId: "PWH-1", toWorkEffortId: "PWHZ-1" })
        })
        // two at one time: the first parent, and a priority; then the link alone goes
        at(20)
        call(`${TASK}.move#Task`, { workEffortId: "PWH-1", parentWorkEffortId: "PWH-2" })
        call("update#mantle.work.effort.WorkEffort", { workEffortId: "PWH-1", priority: 6 })
        at(30)
        const link = ec.entity.find("mantle.work.effort.WorkEffortAssoc").condition("workEffortId", "PWH-1").condition("toWorkEffortId", "PWHZ-1").one()
        call("update#mantle.work.effort.WorkEffortAssoc", { workEffortAssocId: link.workEffortAssocId, thruDate: effectiveTime + 30000 })
        at(40)
        // the two readers, authorization on, with the timeline granted as an app grants it
        call("create#moqui.security.UserGroup", { userGroupId: "PWH_READERS", description: "Readers of a history" })
        for (const username of ["john.doe", "pwi.wendy"]) call("create#moqui.security.UserGroupMember", { userGroupId: "PWH_READERS", fromDate: "0",
            userId: ec.entity.find("moqui.security.UserAccount").condition("username", username).one().userId })
        grants.services("PWH_READERS", ["mantle.party.CommunicationServices.get#RecordTimeline"])
        grants.workItemScreen("PWH_SCREEN")
        login("john.doe")
        ec.artifactExecution.enableAuthz()
        const read = (more) => Array.from(call("mantle.party.CommunicationServices.get#RecordTimeline", Object.assign({
            recordEntityName: "mantle.work.effort.WorkEffort", recordId: "PWH-1", kinds: "changes" }, more || {})).entryList)
        const john = read()
        const first = call("mantle.party.CommunicationServices.get#RecordTimeline", { recordEntityName: "mantle.work.effort.WorkEffort",
            recordId: "PWH-1", kinds: "changes", pageSize: 2 })
        const rest = read({ beforeDate: first.nextBeforeDate, seenKeys: first.nextSeenKeys, pageSize: 5 })
        login("pwi.wendy", "Lantern-quartz-41!")
        ec.artifactExecution.enableAuthz()
        // with no app that opens work items she is told of no other item by name, then with one of those she sees
        const outside = read()
        ec.artifactExecution.disableAuthz()
        login("john.doe")
        call("create#moqui.security.UserGroupMember", { userGroupId: "PWH_SCREEN", fromDate: "0",
            userId: ec.entity.find("moqui.security.UserAccount").condition("username", "pwi.wendy").one().userId })
        login("pwi.wendy", "Lantern-quartz-41!")
        ec.artifactExecution.enableAuthz()
        const wendy = read()
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        // more changes than one read of the log takes, between the first and the last row of the long save
        ec.transaction.runUseOrBegin(null, "Not saved", () => {
            for (let i = 0; i < 100; i++) ec.entity.makeValue("moqui.entity.EntityAuditLog").setAll({ changedEntityName: "mantle.work.effort.WorkEffort",
                changedFieldName: "priority", pkPrimaryValue: "PWH-1", oldValueText: "7", newValueText: "8", changeOperation: "update",
                changedDate: new Date(effectiveTime + 22000), changedByUserId: ec.user.userId }).setSequencedIdPrimary().create()
        })
        const cut = Array.from(ec.resource.script("component://mr-mantle/service/mantle/work/WorkHistory.js").entries("PWH-1", null, 1))
        ec.user.setEffectiveTime(effectiveTime)
        const userId = ec.user.userId
        return { john, outside, wendy, userId, paged: Array.from(first.entryList).concat(rest).map((entry) => [entry.entryKey, entry.title]),
            cut: cut.map((entry) => entry.changeList.map((change) => change.label).join()) }
    },
    then({ john, outside, wendy, userId, paged, cut }) {
        john.map((entry) => entry.title) == ["Blocked by", "Priority", "Under", "Title, Description, Type, Due, Assignee, Label, Blocked by", "Status"]
        john[3].authorUserId == userId
        Number(john[3].date) == effectiveTime + 10000
        john[3].changeList[0].oldText == "First name"
        john[3].changeList[0].newText == "Second name"
        john[3].changeList[1].diffStats.insertions == 1
        john[3].changeList[1].diffHtml.includes("List&lt;String&gt; changed")
        john[3].changeList[6].newText == "PWHZ-1 Secret work"
        john[3].changeList[4].newText == "Wendy Items"
        john[3].changeList[4].oldText == null
        john[3].changeList[5].newText == "Frontend"
        john[0].changeList[0].oldText == "PWHZ-1 Secret work"
        john[2].newValueDescription == "PWH-2 Parent"
        // a save is whole on the page of its first change, and on no page before
        paged == john.map((entry) => [entry.entryKey, entry.title])
        cut == ["Blocked by"]
        outside.map((entry) => entry.title) == ["Priority", "Title, Description, Type, Due, Assignee, Label", "Status"]
        // Wendy, who is not in the hidden project, reads the same saves without it
        wendy.map((entry) => entry.title) == ["Priority", "Under", "Title, Description, Type, Due, Assignee, Label", "Status"]
        !JSON.stringify(wendy).includes("PWHZ")
        !JSON.stringify(wendy).includes("Secret")
    },
})
