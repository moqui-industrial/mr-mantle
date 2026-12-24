// The project hub of IronStone Projects in mantle.work.ProjectServices and TaskServices (design-projects.md §3, §4, §12 and
// §15, impl-projects.md P2): a status update (post#ProjectUpdate: the StatusUpdate message on the project's Chatter, the
// WorkEffortUpdate row, the project's health, the ProjectStatusUpdate notification to the other members); the project's
// activity (get#ProjectActivity: changes by save, comments, updates and time, newest first and paged, a Restricted item left out
// for a member who is not its party); the counters of Projects Home (get#ProjectHomeCounts); the labels (create#Label,
// update#Label, merge#Labels, delete#Label); and the templates (create#ProjectTemplate from a project and blank,
// get#ProjectTemplates with its uses, clone#Project copying the settings but not the public form token). New spec, no
// Groovy original.
const effectiveTime = Date.now()
const dayMillis = 86400000
const TASK = "mantle.work.TaskServices"
const PROJECT = "mantle.work.ProjectServices"
const parties = {}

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
    cleanupSpec() {
        // john.doe's assignments on the spec's tasks end: left open, the late one is on his Today in the specs after this one
        ec.artifactExecution.disableAuthz()
        try {
            ec.transaction.runUseOrBegin(null, "End the test projects and their assignments", () => {
                if (parties.homeControlTaskIds?.length) ec.entity.find("mantle.work.effort.WorkEffortParty")
                        .condition("workEffortId", "in", parties.homeControlTaskIds).condition("thruDate", null)
                        .updateAll({ thruDate: ec.user.nowTimestamp })
                // the counter projects are cancelled, so no later spec counts them among a user's projects
                ec.entity.find("mantle.work.effort.WorkEffort").condition("workEffortId", "in", ["PHCNT", "PHCNTH", "PHCNTT"])
                        .updateAll({ statusId: "WeCancelled" })
                const taskIds = Array.from(ec.entity.find("mantle.work.effort.WorkEffort").condition("rootWorkEffortId", "PHA")
                        .condition("workEffortTypeEnumId", "WetTask").list()).map((row) => row.workEffortId)
                if (taskIds.length) ec.entity.find("mantle.work.effort.WorkEffortParty").condition("workEffortId", "in", taskIds)
                        .condition("partyId", "EX_JOHN_DOE").condition("thruDate", null).updateAll({ thruDate: ec.user.nowTimestamp })
            })
        } finally { ec.artifactExecution.enableAuthz() }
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
const homeCounts = (managers) => call(`${PROJECT}.get#ProjectHomeCounts`, { managers: !!managers })

feature("a project with a member who has a user, and work items", {
    when() {
        const partyId = call("mantle.party.PartyServices.create#Person", { firstName: "Hana", lastName: "Hub" }).partyId
        call("mantle.party.PartyServices.create#PartyUserAccount", { partyId, emailAddress: "ph.hana@example.com", username: "ph.hana",
                newPassword: "Lantern-quartz-41!", newPasswordVerify: "Lantern-quartz-41!" })
        parties.Hana = partyId
        call(`${PROJECT}.create#Project`, { workEffortId: "PHA", workEffortName: "Hub project", visibilityEnumId: "WevWorkGroup",
                assignToPartyId: partyId, assignRoleTypeId: "Programmer" })
        task("PHA", "First item")
        task("PHA", "Second item")
        task("PHA", "Hana's restricted item", { visibilityEnumId: "WevRestricted", assignToPartyId: partyId })
        return { project: we("PHA") }
    },
    then({ project }) {
        project.workEffortTypeEnumId == "WetProject"
    },
})

feature("post#ProjectUpdate puts the update on the project's Chatter, sets its health and tells the other members", {
    when() {
        const out = call(`${PROJECT}.post#ProjectUpdate`, { workEffortId: "PHA", healthEnumId: "WehAtRisk", percentComplete: 30,
                body: "The **API** is late by a week.", audienceEnumId: "RecExternal" })
        const event = ec.entity.find("mantle.party.communication.CommunicationEvent").condition("communicationEventId", out.communicationEventId).one()
        const link = ec.entity.find("mantle.work.effort.WorkEffortCommEvent").condition("workEffortId", "PHA")
                .condition("communicationEventId", out.communicationEventId).one()
        const update = ec.entity.find("mantle.work.effort.WorkEffortUpdate").condition("workEffortId", "PHA")
                .condition("communicationEventId", out.communicationEventId).one()
        const notes = Array.from(ec.entity.find("moqui.security.user.NotificationMessage").condition("topic", "ProjectStatusUpdate").list())
                .filter((row) => { try { return JSON.parse(row.messageJson).workEffortId === "PHA" } catch (e) { return false } })
        return { event, link, update, project: we("PHA"), notes }
    },
    then({ event, link, update, project, notes }) {
        event.communicationEventTypeId == "StatusUpdate"
        event.subject == "Status update: At risk"
        event.body == "The **API** is late by a week."
        event.contentType == "text/markdown"
        event.fromPartyId == "EX_JOHN_DOE"
        link != null
        update.healthEnumId == "WehAtRisk"
        update.percentComplete == 30
        update.audienceEnumId == "RecExternal" && event.audienceEnumId == "RecExternal"
        project.healthEnumId == "WehAtRisk"
        // Hana is told, john.doe (who posted) is not
        notes.length == 1
        notes[0].titleText.includes("Hub project is At risk")
    },
})

feature("get#ProjectActivity: one entry a save, with the comments, updates and time of the project, newest first and paged by time", {
    when() {
        let minutes = 0
        const later = () => ec.user.setEffectiveTime(effectiveTime + ++minutes * 60000)
        const update = (fields) => ec.transaction.runRequireNew(null, "A save", () => call("update#mantle.work.effort.WorkEffort", fields))
        later()
        update({ workEffortId: "PHA-1", statusId: "WeInProgress" })
        later()
        call(`${TASK}.add#TaskComment`, { workEffortId: "PHA-2", body: "Needs the design first." })
        later()
        // one save of two fields and a link, of an item and by its link of another
        ec.transaction.runRequireNew(null, "A save", () => {
            call("update#mantle.work.effort.WorkEffort", { workEffortId: "PHA-2", priority: 2, statusId: "WeInProgress" })
            call("create#mantle.work.effort.WorkEffortAssoc", { workEffortId: "PHA-2", toWorkEffortId: "PHA-1", workEffortAssocTypeEnumId: "WeatDependsOn", fromDate: ec.user.nowTimestamp })
        })
        later()
        update({ workEffortId: "PHA-3", statusId: "WeInProgress" })
        later()
        // the project's sum of it is no change of its own, and a component's lead is named so
        update({ workEffortId: "PHA-1", estimatedWorkTime: 7 })
        const sum = we("PHA").estimatedWorkTime
        later()
        const component = call(`${PROJECT}.create#Component`, { rootWorkEffortId: "PHA", workEffortName: "Doors" }).workEffortId
        later()
        ec.resource.script("component://mr-mantle/service/mantle/work/WorkComponents.js").setLead(component, "PHA", parties.Hana)
        ec.user.setEffectiveTime(effectiveTime)
        const worked = new Date(effectiveTime + dayMillis)
        call("create#mantle.work.time.TimeEntry", { workEffortId: "PHA-1", partyId: parties.Hana, fromDate: worked, thruDate: new Date(worked.getTime() + 9000000), hours: 2.5, comments: "Pairing" })
        const activity = (parameters) => call(`${PROJECT}.get#ProjectActivity`, { workEffortId: "PHA", ...parameters })
        const all = activity({ pageSize: 200 })
        const pages = []
        for (let before = null; pages.length < 50; ) {
            const page = activity({ pageSize: 2, before })
            pages.push(Array.from(page.activityList))
            before = page.nextBefore
            if (!page.hasMore) break
        }
        const kindsOf = (parameters) => Array.from(new Set(Array.from(activity(parameters).activityList, (entry) => entry.kind))).sort()
        return { all, pages, comments: kindsOf({ kinds: "comment" }), byHana: kindsOf({ partyId: parties.Hana }), byJohn: kindsOf({ partyId: "EX_JOHN_DOE" }), sum, component }
    },
    then({ all, pages, comments, byHana, byJohn, sum, component }) {
        const list = Array.from(all.activityList)
        const told = list.map((entry) => [entry.kind, entry.workEffortId, entry.title, entry.text].join("|"))
        const missing = ["change|PHA-1|Status: In Planning → In Progress|", "comment|PHA-2|Note|Needs the design first.", "update|PHA|Status update: At risk|The **API** is late by a week.",
            "time|PHA-1|2.5 h|Pairing", "change|PHA-1|Blocks: Added PHA-2 Second item|"].filter((entry) => !told.includes(entry))
        missing == []
        sum == 7
        told.filter((entry) => entry.includes("Estimate")).map((entry) => entry.split("|")[1]) == ["PHA-1"]
        told.filter((entry) => entry.startsWith(`change|${component}|`) && !entry.includes("|Added|")) == [`change|${component}|Lead: Added Hana Hub|`]
        const save = list.filter((entry) => entry.kind === "change" && entry.workEffortId === "PHA-2" && entry.title !== "Added")
        save.length == 1
        save[0].title == "Status, Priority, Blocked by"
        save[0].text.includes("Status: In Planning → In Progress; ")
        list.every((entry, i) => i === 0 || entry.date <= list[i - 1].date)
        Array.from(all.failedSources).length == 0
        all.hasMore == false
        // page after page has each entry once
        pages.length > 2
        pages.flat().map((entry) => entry.key) == list.map((entry) => entry.key)
        [comments, byHana, byJohn] == [["comment"], ["time"], ["change", "comment", "update"]]
    },
})

// their own time on it too, which their time list has
feature("get#ProjectActivity leaves out a Restricted item for a member who is not its party and does not manage the project", {
    when() {
        const partyId = call("mantle.party.PartyServices.create#Person", { firstName: "Ivo", lastName: "Hub" }).partyId
        call("mantle.party.PartyServices.create#PartyUserAccount", { partyId, emailAddress: "ph.ivo@example.com", username: "ph.ivo",
                newPassword: "Lantern-quartz-41!", newPasswordVerify: "Lantern-quartz-41!" })
        call("mantle.work.WorkEffortServices.add#WorkEffortParty", { workEffortId: "PHA", partyId, roleTypeId: "Programmer", statusId: "WeptAssigned" })
        const timed = ["PHA-1", "PHA-3"].map((workEffortId, at) => call("create#mantle.work.time.TimeEntry", { workEffortId, partyId, fromDate: new Date(effectiveTime + 2 * dayMillis + at * 7200000),
            thruDate: new Date(effectiveTime + 2 * dayMillis + at * 7200000 + 3600000), hours: 1 }).timeEntryId)
        login("ph.ivo", "Lantern-quartz-41!")
        try {
            const out = call(`${PROJECT}.get#ProjectActivity`, { workEffortId: "PHA", pageSize: 50 })
            const listed = Array.from(call("mantle.work.TimeServices.find#TimeEntries", { rootWorkEffortId: "PHA" }).rowList, (row) => row.timeEntryId)
            return { ids: Array.from(out.activityList).map((entry) => entry.workEffortId), times: Array.from(out.activityList).filter((entry) => entry.kind === "time" && timed.includes(entry.timeEntryId)).map((entry) => entry.workEffortId),
                listed: timed.every((id) => listed.includes(id)) }
        } finally {
            login("john.doe")
            timed.forEach((timeEntryId) => call("delete#mantle.work.time.TimeEntry", { timeEntryId }))
        }
    },
    then({ ids, times, listed }) {
        [times, listed] == [["PHA-1"], true]
        ids.includes("PHA-1")
        !ids.includes("PHA-3")
    },
})

feature("get#ProjectHomeCounts: my open, due this week and overdue items, my hours this week, and the projects at risk and milestones soon I manage", {
    when() {
        const before = homeCounts(true)
        task("PHA", "Due soon", { assignToPartyId: "EX_JOHN_DOE", estimatedCompletionDate: effectiveTime + 2 * dayMillis })
        task("PHA", "Late", { assignToPartyId: "EX_JOHN_DOE", estimatedCompletionDate: effectiveTime - 3 * dayMillis })
        task("PHA", "Some day", { assignToPartyId: "EX_JOHN_DOE" })
        call("create#mantle.work.time.TimeEntry", { partyId: "EX_JOHN_DOE", workEffortId: "PHA-1", fromDate: effectiveTime, hours: 2.5 })
        call(`${PROJECT}.create#Milestone`, { rootWorkEffortId: "PHA", workEffortId: "PHA-MS-1", workEffortName: "Beta",
                estimatedCompletionDate: effectiveTime + 5 * dayMillis })
        // Hana's current project assignments, rather than every Assignee row in every app, define both counters.
        call(`${PROJECT}.create#Project`, {workEffortId: "PHCNT", workEffortName: "Home counter scope", visibilityEnumId: "WevWorkGroup",
            assignToPartyId: parties.Hana, assignRoleTypeId: "Programmer"})
        call(`${PROJECT}.create#Project`, {workEffortId: "PHCNTH", workEffortName: "Hidden counter project", visibilityEnumId: "WevRestricted"})
        call(`${PROJECT}.create#Project`, {workEffortId: "PHCNTT", workEffortName: "Counter template", isTemplate: "Y",
            assignToPartyId: parties.Hana, assignRoleTypeId: "Programmer"})
        const hanaCounts = () => {
            login("ph.hana", "Lantern-quartz-41!")
            ec.user.setEffectiveTime(effectiveTime)
            try { return homeCounts(false).counts }
            finally { login("john.doe"); ec.user.setEffectiveTime(effectiveTime) }
        }
        const hanaBefore = hanaCounts()
        parties.homeControlTaskIds = []
        const assigned = (root, name, more) => {
            const id = task(root, name, Object.assign({assignToPartyId: parties.Hana}, more || {}))
            parties.homeControlTaskIds.push(id)
            return id
        }
        assigned("PHCNT", "Current open counter control")
        const ended = task("PHCNT", "Ended assignment counter control")
        parties.homeControlTaskIds.push(ended)
        call("create#mantle.work.effort.WorkEffortParty", {workEffortId: ended, partyId: parties.Hana, roleTypeId: "Assignee",
            fromDate: effectiveTime - 2 * dayMillis, thruDate: effectiveTime - dayMillis, statusId: "WeptAssigned"})
        const excluded = [ended, assigned(null, "Nonproject counter control"), assigned("PHCNTH", "Hidden counter control"),
            assigned("PHCNTT", "Template counter control")]
        const hanaOpen = hanaCounts()
        for (const workEffortId of excluded) call("update#mantle.work.effort.WorkEffort", {workEffortId,
            statusId: "WeComplete", actualCompletionDate: effectiveTime - dayMillis})
        assigned("PHCNT", "Recently complete counter control", {statusId: "WeComplete", actualCompletionDate: effectiveTime - dayMillis})
        assigned("PHCNT", "Recently closed counter control", {statusId: "WeClosed", actualCompletionDate: effectiveTime - dayMillis})
        assigned("PHCNT", "Old completion counter control", {statusId: "WeComplete", actualCompletionDate: effectiveTime - 8 * dayMillis})
        // the window is calendar days in the user's zone: the first minute of the day six days ago counts, the minute before does not
        login("ph.hana", "Lantern-quartz-41!")
        ec.user.setEffectiveTime(effectiveTime)
        const recentStart = Number(String(ec.user.getPeriodRange("day", "-6")[0]))
        login("john.doe")
        ec.user.setEffectiveTime(effectiveTime)
        assigned("PHCNT", "Six days ago counter control", {statusId: "WeComplete", actualCompletionDate: recentStart + 60000})
        assigned("PHCNT", "Seven days ago counter control", {statusId: "WeComplete", actualCompletionDate: recentStart - 60000})
        assigned("PHCNT", "Future completion counter control", {statusId: "WeComplete", actualCompletionDate: effectiveTime + dayMillis})
        const hanaDone = hanaCounts()
        const after = homeCounts(true)
        const team = homeCounts(false)
        return { before: before.counts, after: after.counts, atRisk: Array.from(after.atRiskProjectIds), failed: Array.from(after.failedParts),
            team: team.counts, hanaBefore, hanaOpen, hanaDone }
    },
    then({ before, after, atRisk, failed, team, hanaBefore, hanaOpen, hanaDone }) {
        after.myOpen == before.myOpen + 3
        after.dueWeek == before.dueWeek + 1
        after.overdue == before.overdue + 1
        Math.round((after.hoursWeek - before.hoursWeek) * 10) == 25
        atRisk.includes("PHA")
        after.milestonesSoon == before.milestonesSoon + 1
        // the reviews waiting are the git hosting's (none asked of john.doe here); the unbilled amount is for one who manages money (P8a)
        after.reviewsWaiting == null || typeof after.reviewsWaiting == "number"
        after.unbilledAmount != null
        team.unbilledAmount == null
        failed.length == 0
        team.projectsAtRisk == null
        team.myOpen == after.myOpen
        hanaOpen.myOpen == hanaBefore.myOpen + 1
        hanaDone.myOpen == hanaOpen.myOpen
        hanaDone.myDoneRecent == hanaBefore.myDoneRecent + 3
        team.myDoneRecent == after.myDoneRecent
    },
})

feature("labels: made with a color, a name the organization has already refused, renamed, merged into another and deleted", {
    when() {
        const ui = call(`${TASK}.create#Label`, { description: "PH UI", colorName: "blue", ownerPartyId: "EX_JOHN_DOE" }).workEffortCategoryId
        const front = call(`${TASK}.create#Label`, { description: "PH Front end", colorName: "teal", ownerPartyId: "EX_JOHN_DOE" }).workEffortCategoryId
        const dup = errorOf(`${TASK}.create#Label`, { description: "ph ui", colorName: "blue", ownerPartyId: "EX_JOHN_DOE" })
        call(`${TASK}.add#TaskLabel`, { workEffortId: "PHA-1", workEffortCategoryId: ui })
        call(`${TASK}.add#TaskLabel`, { workEffortId: "PHA-2", workEffortCategoryId: ui })
        call(`${TASK}.add#TaskLabel`, { workEffortId: "PHA-2", workEffortCategoryId: front })
        call(`${TASK}.update#Label`, { workEffortCategoryId: front, description: "PH Front", colorName: "green" })
        const merged = call(`${TASK}.merge#Labels`, { fromCategoryId: ui, intoCategoryId: front })
        const applied = Array.from(ec.entity.find("mantle.work.effort.WorkEffortCategoryAppl").condition("workEffortCategoryId", front).orderBy("workEffortId").list())
                .map((row) => row.workEffortId)
        const frontRow = ec.entity.find("mantle.work.effort.WorkEffortCategory").condition("workEffortCategoryId", front).one()
        const uiGone = ec.entity.find("mantle.work.effort.WorkEffortCategory").condition("workEffortCategoryId", ui).one() == null
        const deleted = call(`${TASK}.delete#Label`, { workEffortCategoryId: front })
        return { dup, merged, applied, frontRow, uiGone, deleted, frontGone: ec.entity.find("mantle.work.effort.WorkEffortCategoryAppl")
                .condition("workEffortCategoryId", front).count() == 0 }
    },
    then({ dup, merged, applied, frontRow, uiGone, deleted, frontGone }) {
        dup.includes("already")
        merged.itemCount == 1
        applied == ["PHA-1", "PHA-2"]
        frontRow.description == "PH Front"
        frontRow.colorName == "green"
        uiGone
        deleted.itemCount == 2
        frontGone
    },
})

feature("templates: one saved from a project, a blank one, both listed with their counts, and a project made from one is a use", {
    when() {
        call(`${PROJECT}.store#ProjectProfile`, { workEffortId: "PHA", modules: "time" })
        call(`${PROJECT}.store#ProjectSetting`, { workEffortId: "PHA", settingTypeEnumId: "WstIntakeToken", settingValue: "secret-token" })
        call("store#mantle.work.effort.ProjectProfile", { workEffortId: "PHA", docsWikiSpaceId: "PHADOCS", estimateMilestoneId: "PHA-MS-1",
            intakeTriagePartyId: "EX_JOHN_DOE" })
        call(`${PROJECT}.create#ProjectTemplate`, { baseWorkEffortId: "PHA", workEffortId: "PHT", workEffortName: "PH hub template" })
        call(`${PROJECT}.create#ProjectTemplate`, { workEffortId: "PHB", workEffortName: "PH blank template" })
        call(`${PROJECT}.clone#Project`, { baseWorkEffortId: "PHT", workEffortId: "PHC", workEffortName: "From the template" })
        const list = Array.from(call(`${PROJECT}.get#ProjectTemplates`, {}).templateList).filter((row) => String(row.workEffortId).startsWith("PH"))
        const settings = (id) => Object.fromEntries(Array.from(ec.entity.find("mantle.work.effort.WorkEffortSetting").condition("workEffortId", id).list())
                .map((row) => [row.settingTypeEnumId, row.settingValue]))
        const profile = (id) => ec.entity.find("mantle.work.effort.ProjectProfile").condition("workEffortId", id).one()
        return { list, template: we("PHT"), copy: we("PHC"), templateSettings: settings("PHT"),             templateProfile: profile("PHT"), copyProfile: profile("PHC"),
            templateItems: Array.from(ec.entity.find("mantle.work.effort.WorkEffort").condition("rootWorkEffortId", "PHT").condition("workEffortTypeEnumId", "WetTask").list()) }
    },
    then({ list, template, copy, templateSettings, templateProfile, copyProfile, templateItems }) {
        template.isTemplate == "Y"
        copy.isTemplate == "N"
        templateItems.length == 6
        templateItems.every((item) => item.statusId === "WeInPlanning")
        templateProfile.modules == "time" && templateProfile.intakeTriagePartyId == "EX_JOHN_DOE"
        // its documentation and its Estimate milestone stay the base project's
        templateProfile.docsWikiSpaceId == null && templateProfile.estimateMilestoneId == null
        templateSettings.WstIntakeToken == null
        copyProfile.modules == "time"
        const hub = list.find((row) => row.workEffortId === "PHT")
        hub.itemCount == 6
        hub.milestoneCount == 1
        hub.usedCount == 1
        list.find((row) => row.workEffortId === "PHB").itemCount == 0
    },
})
