// How a work item closes, whatever writes its status (service/mantle/work/WorkClosing.js; design-projects.md §5 Closing): not
// completed over an open sub-item or blocker, not cancelled over an open sub-item, each named only to those who may see it; its
// duplicates completed once it is committed, each on its own by the rules of its own; and one notice a user for all that a
// transaction changed, and nothing of another one (WorkNotices.js). New spec, no Groovy original.
// Run: ./moq test mr-mantle --spec WorkItemClosing
const effectiveTime = Date.UTC(2026, 10, 2, 15, 0, 0)
const dayMillis = 86400000
const TASK = "mantle.work.TaskServices"
const PROJECT = "mantle.work.ProjectServices"
const state = {}
const grants = ec.resource.script("component://mr-mantle/test/ServiceGrants.js")

spec({
    stepwise: true,
    setupSpec() {
        login("john.doe")
        ec.user.setEffectiveTime(effectiveTime)
        ec.artifactExecution.disableAuthz()
        // Wendy, who with John may change work items through an app of the spec's own, and a project she is not on
        state.wendy = call("mantle.party.PartyServices.create#Person", { firstName: "Wendy", lastName: "Closing" }).partyId
        const { userId } = call("mantle.party.PartyServices.create#PartyUserAccount", { partyId: state.wendy, emailAddress: "pwc.wendy@example.com", username: "pwc.wendy",
            newPassword: "Lantern-quartz-41!", newPasswordVerify: "Lantern-quartz-41!" })
        state.wendyUserId = userId
        grants.workItemScreen("PWC_SCREEN")
        grants.services("PWC_SCREEN", [`${TASK}.set#TaskStatus`, "mantle.party.CommunicationServices.get#RecordTimeline"])
        for (const id of [userId, "EX_JOHN_DOE"]) call("create#moqui.security.UserGroupMember", { userGroupId: "PWC_SCREEN", fromDate: "0", userId: id })
        call(`${PROJECT}.create#Project`, { workEffortId: "PCZ", workEffortName: "Hidden project", visibilityEnumId: "WevWorkGroup" })
        task("PCZ", "Secret work")
    },
    setup() { ec.artifactExecution.disableAuthz() },
    cleanup() {
        ec.artifactExecution.enableAuthz()
        login("john.doe")
    },
})

function errorOf(name, params) {
    try { call(name, params) } catch (e) { ec.message.clearErrors(); return String(e.message) }
    const errors = ec.message.getErrorsString() || null
    ec.message.clearErrors()
    return errors
}
const we = (id) => ec.entity.find("mantle.work.effort.WorkEffort").condition("workEffortId", id).one()
const task = (root, name, more) => call(`${TASK}.create#Task`, Object.assign({ rootWorkEffortId: root, workEffortName: name }, more || {})).workEffortId

feature("a work item is not completed over open sub-items or blockers nor cancelled over sub-items, and completing it completes its duplicates", {
    when() {
        call(`${PROJECT}.create#Project`, { workEffortId: "PWC", workEffortName: "Closing project", visibilityEnumId: "WevWorkGroup" })
        call("mantle.work.WorkEffortServices.add#WorkEffortParty", { workEffortId: "PWC", partyId: state.wendy, roleTypeId: "Programmer", statusId: "WeptAssigned" })
        for (const [name, more] of [["Whole", {}], ["Part", { parentWorkEffortId: "PWC-1" }], ["Before", {}], ["Same", {}], ["Same but bigger", {}],
            ["Its part", { parentWorkEffortId: "PWC-5" }], ["Same, every week", { estimatedCompletionDate: effectiveTime + dayMillis }],
            ["Mirrored", { assignToPartyId: state.wendy }], ["Mirrored too", { assignToPartyId: state.wendy }]]) task("PWC", name, more)
        task("PCZ", "Mirrored elsewhere")
        const link = (from, to, type) => call("create#mantle.work.effort.WorkEffortAssoc", { workEffortId: from, toWorkEffortId: to, workEffortAssocTypeEnumId: type })
        for (const blocker of ["PWC-3", "PCZ-1"]) link("PWC-1", blocker, "WeatDependsOn")
        for (const duplicate of ["PWC-4", "PWC-5", "PWC-7"]) link(duplicate, "PWC-1", "WeatDuplicates")
        for (const duplicate of ["PWC-9", "PCZ-2"]) link(duplicate, "PWC-8", "WeatDuplicates")
        const programmer = (workEffortId) => call("mantle.work.WorkEffortServices.add#WorkEffortParty", { workEffortId, partyId: "EX_JOHN_DOE",
            roleTypeId: "Programmer", statusId: "WeptAssigned" })
        programmer("PWC-8")
        // one save of a field, a person and a link
        ec.transaction.runUseOrBegin(null, "Not saved", () => {
            call("update#mantle.work.effort.WorkEffort", { workEffortId: "PWC-9", priority: 3 })
            programmer("PWC-9")
            link("PWC-8", "PWC-9", "WeatRelatesTo")
        })
        // an action that makes an item and then changes it, each in a transaction of its own, as an import does
        let fresh = null
        ec.resource.script("component://mr-mantle/service/mantle/work/WorkNotices.js").together(() => {
            fresh = task("PWC", "New", { assignToPartyId: state.wendy })
            call("update#mantle.work.effort.WorkEffort", { workEffortId: fresh, priority: 3 })
        })
        call(`${TASK}.set#TaskRecurrence`, { workEffortId: "PWC-7", rrule: "FREQ=WEEKLY" })
        const set = (workEffortId, statusId, more) => errorOf(`${TASK}.set#TaskStatus`, Object.assign({ workEffortId, statusId }, more || {}))
        login("pwc.wendy", "Lantern-quartz-41!")
        ec.artifactExecution.enableAuthz()
        const complete = set("PWC-1", "WeComplete")
        const cancel = set("PWC-1", "WeCancelled")
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        const direct = errorOf("update#mantle.work.effort.WorkEffort", { workEffortId: "PWC-1", statusId: "WeComplete" })
        const byCommit = call("mantle.work.GitServices.complete#TaskFromCommit", { workEffortId: "PWC-1", commitId: "abc123" })
        const order = Array.from(ec.resource.script("component://mr-mantle/service/mantle/work/WorkClosing.js").order(["PWC-1", "PWC-3", "PWC-2"]))
        const before = we("PWC-1").statusId
        const inOrder = ["PWC-3", "PWC-2", "PCZ-1"].map((id) => set(id, "WeComplete"))
        login("john.doe")
        ec.artifactExecution.enableAuthz()
        ec.message.clearAll()
        const completed = set("PWC-1", "WeComplete", { resolutionEnumId: "WerCannotReproduce" })
        const told = Array.from(ec.message.getMessages()).join(" | ")
        const history = Array.from(call("mantle.party.CommunicationServices.get#RecordTimeline", { recordEntityName: "mantle.work.effort.WorkEffort", recordId: "PWC-4",
            kinds: "changes" }).entryList)
        ec.artifactExecution.disableAuthz()
        // a shipment's work has status rules of its own
        call("create#mantle.work.effort.WorkEffort", { workEffortId: "PWCSHIP", workEffortTypeEnumId: "WetTask", purposeEnumId: "WepPickAssembly", statusId: "WeInProgress" })
        call("create#mantle.work.effort.WorkEffort", { workEffortId: "PWCSHIP2", workEffortTypeEnumId: "WetTask", parentWorkEffortId: "PWCSHIP", statusId: "WeInProgress" })
        const shipment = errorOf("update#mantle.work.effort.WorkEffort", { workEffortId: "PWCSHIP", statusId: "WeComplete" })
        // a mirror's commit has no user: its item's duplicate in another project stays open, and the notice has no author
        ec.user.logoutLocal()
        ec.artifactExecution.disableAuthz()
        const mirrored = call("mantle.work.GitServices.complete#TaskFromCommit", { workEffortId: "PWC-8", commitId: "def456" })
        assert(ec.factory.waitWorkerPoolEmpty(50), "The notices were not sent")
        login("john.doe")
        const sent = Array.from(ec.entity.find("moqui.security.user.NotificationMessage").condition("topic", "WorkItemChanged").list(),
            (row) => ({ title: row.titleText, ...JSON.parse(row.messageJson) }))
        const notices = sent.filter((row) => [row, ...(row.itemList || [])].some((item) => item.workEffortId === "PWC-8"))
        // the notice of one save, asked for again now that the others are committed
        const toldOf = (entityName, conditions, key) => {
            const pkPrimaryValue = ec.entity.find(entityName).condition(conditions).one()[key]
            const row = Array.from(ec.entity.find("moqui.entity.EntityAuditLog").condition({ changedEntityName: entityName, pkPrimaryValue, changeOperation: "create" }).list())[0]
            return Array.from(call(`${TASK}.notify#WorkItemChanged`, { transactionIds: [row.changedInTransactionId], fromDate: row.changedDate }).notifiedUserIds)
        }
        const later = { link: toldOf("mantle.work.effort.WorkEffortAssoc", { workEffortId: "PCZ-2", toWorkEffortId: "PWC-8" }, "workEffortAssocId"),
            person: toldOf("mantle.work.effort.WorkEffortParty", { workEffortId: "PWC-8", partyId: "EX_JOHN_DOE", roleTypeId: "Programmer" }, "workEffortPartyId") }
        return { complete, cancel, direct, byCommit, order, before, inOrder, completed, told, history, shipment, same: we("PWC-4"), bigger: we("PWC-5"),
            weekly: we("PWC-7"), mirrored, notices, later, ofNew: sent.filter((row) => JSON.stringify(row).includes(fresh)), twins: ["PWC-9", "PCZ-2"].map((id) => we(id).statusId) }
    },
    then({ complete, cancel, direct, byCommit, order, before, inOrder, completed, told, history, shipment, same, bigger, weekly, mirrored, notices, later, ofNew, twins }) {
        complete.includes("open sub-items: PWC-2 Part; blocked by: PWC-3 Before, 1 you may not see")
        !complete.includes("PCZ")
        cancel.includes("open sub-items: PWC-2 Part")
        !cancel.includes("blocked by")
        direct.includes("OPEN_WORK")
        byCommit.completed == false
        before == "WeInPlanning"
        order == ["PWC-3", "PWC-2", "PWC-1"]
        inOrder == [null, null, null]
        completed == null
        same.statusId == "WeComplete"
        same.resolutionEnumId == "WerCannotReproduce"
        same.actualCompletionDate != null
        history[0].title.includes("Status, Resolution")
        told.includes("PWC-4 Same, a duplicate of PWC-1, is complete too")
        bigger.statusId == "WeInPlanning"
        told.includes("PWC-5 Same but bigger, a duplicate of PWC-1, stays open: ")
        told.includes("open sub-items: PWC-6 Its part")
        // a series does not end with it
        weekly.statusId == "WeInPlanning"
        told.includes("PWC-7 Same, every week, a duplicate of PWC-1, stays open: it repeats")
        mirrored.completed == true
        twins == ["WeComplete", "WeInPlanning"]
        // its assignee, who has both ends of the link, was told of it once, of the person John added, and once of the save of three
        // changes; not of the link to a project she does not see, whatever else is committed when that is asked
        notices.length == 4
        later == { link: [], person: [state.wendyUserId] }
        notices.filter((row) => row.authorName === "John Doe" && row.itemCount === 1).map((row) => row.changeList.map((change) => change.text).join()) == ["Added John Doe"]
        notices.filter((row) => row.itemCount === 2).map((row) => row.itemList.map((item) => item.summary).sort()).sort() == [["Duplicated by: Added PWC-9 Mirrored too", "Duplicates: Added PWC-8 Mirrored"],
            ["Priority: 5 → 3; Programmer: Added John Doe; Relates to: Added PWC-8 Mirrored", "Relates to: Added PWC-9 Mirrored too"]]
        notices.find((row) => row.authorName == null).title.startsWith("PWC-8 Mirrored changed: Status")
        ofNew == []
        shipment == null
    },
})

feature("duplicates are completed after their item, each on its own: one refused stays open, and one that blocks another goes first", {
    when() {
        call(`${PROJECT}.create#Project`, { workEffortId: "PWD", workEffortName: "Duplicates" })
        for (const [name, more] of [["First", {}], ["Refused", { statusFlowId: "WorkEffortDevelopment" }], ["Blocked twin", {}], ["Blocking twin", {}],
            ["Twin of a twin", {}], ["One of two", {}], ["Two of two", {}]]) task("PWD", name, more)
        const link = (from, to, type) => call("create#mantle.work.effort.WorkEffortAssoc", { workEffortId: from, toWorkEffortId: to, workEffortAssocTypeEnumId: type })
        for (const duplicate of ["PWD-2", "PWD-3", "PWD-4"]) link(duplicate, "PWD-1", "WeatDuplicates")
        link("PWD-5", "PWD-4", "WeatDuplicates")
        link("PWD-3", "PWD-4", "WeatDependsOn")
        link("PWD-6", "PWD-7", "WeatDuplicates")
        link("PWD-7", "PWD-6", "WeatDuplicates")
        ec.message.clearAll()
        const inside = ec.transaction.runRequireNew(null, "The item was not completed", () => {
            call(`${TASK}.set#TaskStatus`, { workEffortId: "PWD-1", statusId: "WeComplete" })
            return we("PWD-3").statusId
        })
        const told = Array.from(ec.message.getMessages())
        const statuses = ["PWD-1", "PWD-2", "PWD-3", "PWD-4", "PWD-5"].map((id) => we(id).statusId)
        // a caller that fails leaves the duplicates as they were
        let failed = null
        try {
            ec.transaction.runRequireNew(null, "The caller failed", () => {
                call(`${TASK}.set#TaskStatus`, { workEffortId: "PWD-6", statusId: "WeComplete" })
                throw new Error("the caller fails")
            })
        } catch (error) { failed = String(error.message); ec.message.clearErrors() }
        const undone = ["PWD-6", "PWD-7"].map((id) => we(id).statusId)
        // a label added twice at once is added once: the second waits for the first
        const labelId = call(`${TASK}.create#Label`, { description: "PWD label" }).workEffortCategoryId
        const labels = parallel(2, (thread, { labelId }) => {
            login("john.doe")
            ec.artifactExecution.disableAuthz()
            sleep(thread * 150)
            call("mantle.work.TaskServices.add#TaskLabel", { workEffortId: "PWD-1", workEffortCategoryId: labelId })
            if (thread === 0) sleep(400)
            return ec.message.getErrorsString() || null
        }, { labelId })
        // two that duplicate each other, completed at once
        const both = parallel(2, (thread) => {
            login("john.doe")
            ec.artifactExecution.disableAuthz()
            call("mantle.work.TaskServices.set#TaskStatus", { workEffortId: ["PWD-6", "PWD-7"][thread], statusId: "WeComplete" })
            return ec.message.getErrorsString() || null
        }, {}, { transaction: false })
        return { labels, inside, told, statuses, failed, undone, both, mutual: ["PWD-6", "PWD-7"].map((id) => we(id).statusId) }
    },
    then({ labels, inside, told, statuses, failed, undone, both, mutual }) {
        labels == [null, null]
        inside == "WeInPlanning"
        statuses == ["WeComplete", "WeInPlanning", "WeComplete", "WeComplete", "WeComplete"]
        told.some((line) => line.startsWith("PWD-2 Refused, a duplicate of PWD-1, stays open: "))
        told.includes("PWD-3 Blocked twin, a duplicate of PWD-1, is complete too")
        told.includes("PWD-4 Blocking twin, a duplicate of PWD-1, is complete too")
        told.includes("PWD-5 Twin of a twin, a duplicate of PWD-4, is complete too")
        failed.includes("the caller fails")
        undone == ["WeInPlanning", "WeInPlanning"]
        both == [null, null]
        mutual == ["WeComplete", "WeComplete"]
    },
})
