/* Who may change a work effort through Mantle's generic work services (MR-Upgrade §6.1 and §6.14 in mr-marble's plan). The task
 * services (TaskServices.xml: update#Task, set#TaskStatus, move#Task, the dependencies, labels, ranks, plan items and the repeat
 * rule) ask requireTask: a task, by one who may update it (mantle.work.TaskServices.get#TaskAccess, by the rule of its project
 * when it has one). The services for any kind (update# and delete#WorkEffort, add# and update#WorkEffortProduct, set#TaskDates,
 * a plan item's changes) ask requireChange, which has a rule for each kind and refuses a kind that has none; the parties of a work
 * effort are requirePartyAdd's, its files requireContent's and requireContentChange's, a project's plan and repositories
 * requireProject's and requireRepository's. The check is the person's or the app's:
 * a Mantle service beneath this one on the artifact stack (a recurring task, a checklist, a closed issue, a timer) is
 * Mantle's own work and passes, as is a call with authorization off or with no user (EntityLib.personCall). CC0 plus patent grant. */
const entityLib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
// Mantle's own work or the system's, which passes: authorization off, or no person's call (EntityLib.personCall: no user, or
// a Mantle service beneath)
const systemCall = () => ec.artifactExecution.authzDisabled() || !entityLib.personCall()
const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
// the tasks of a home, whose people alone have them
const homeTasks = ec.resource.script("component://mr-mantle/service/mantle/work/HouseholdTasks.js")
const workRow = workEffortId =>
    workEffortId
        ? ec.entity.find("mantle.work.effort.WorkEffort").condition("workEffortId", String(workEffortId)).disableAuthz().one()
        : null
const refused = message => {
    ec.message.addError(message)
    return false
}
const notAvailable = workEffortId => refused("RECORD_UNAVAILABLE: Work effort " + workEffortId + " is not available")
/* the access service of a kind, which adds its own error when the user may not */
function asked(name, parameters) {
    ec.service.sync().name(name).parameters(parameters).call()
    return !ec.message.hasError()
}
// a routing and its operations, whose rows are of a task's type, are changed by their own services (RoutingServices.xml)
const isRouting = row => ["WepRouting", "WepRoutingTask"].includes(row?.purposeEnumId)
const chores = ec.resource.script("component://mr-mantle/service/mantle/work/ChoreAccess.js")
/* one time of a chore is changed by the services of chores; those that write the state, the dates or the words of a task alone say withChore, and what
 * they write is then held to who may (ChoreAccess.js guard) */
function taskChange(workEffortId, withChore = false) {
    const row = workRow(workEffortId)
    if (isRouting(row)) return notAvailable(workEffortId)
    if (!asked("mantle.work.TaskServices.get#TaskAccess", {workEffortId, need: "update", app: "projects"})) return false
    return withChore || !chores.isChore(row) || refused("CHORES_ONLY: " + ec.l10n.localize(chores.ONLY_THERE))
}
const projectNeed = (workEffortId, need) => asked("mantle.work.ProjectServices.get#ProjectAccess", {workEffortId, need})
/* each of these answers true when the user may, else adds an error and answers false */
/* a task the user may update; a work effort of another kind is no task, and is refused as one that is not there */
function requireTask(workEffortId, withChore = false) {
    return !workEffortId || systemCall() || taskChange(String(workEffortId), withChore)
}
/* a work effort the user deletes: one they may change, and a household's task by who made it or an organizer (get#TaskAccess
 * canDelete) */
function requireDelete(workEffortId) {
    if (!requireChange(workEffortId)) return false
    const row = systemCall() ? null : workRow(workEffortId)
    return (
        !homeTasks.householdOf(row) ||
        homeTasks.mayDelete(row) ||
        refused("PERMISSION_DENIED: " + ec.l10n.localize("Only who made the task, or an organizer, deletes it"))
    )
}
/* a project, for what the need says (get#ProjectAccess: update by its team, manage by its managers) */
function requireProject(workEffortId, need) {
    return systemCall() || projectNeed(String(workEffortId), need)
}
/* the kinds of a project's plan and calendar, changed by its team (get#ProjectAccess update), as BOSS Projects' planning */
const projectParts = ["WetMilestone", "WetRelease", "WetComponent", "WetSprint", "WetEvent"]
/* a work effort of any kind: a task as requireTask, a project by its managers, a part of a project by its team, a production run
 * by its organization and facility, an event of no project by its organizer or an editor of its calendar (check#EventAccess) or
 * an administrator of Projects, but never one an application keeps. Another kind (leave, working hours, a goal, a plan item of
 * no project) is changed by its own services alone. */
function requireChange(workEffortId, withChore = false) {
    if (!workEffortId || systemCall()) return true
    const row = workRow(workEffortId)
    if (!row) return notAvailable(workEffortId)
    const kind = row.workEffortTypeEnumId
    if (kind === "WetTask") return taskChange(row.workEffortId, withChore)
    if (kind === "WetProject") return projectNeed(row.workEffortId, "manage")
    if (row.purposeEnumId === "WepProductionRun") return runSeen(row) || notAvailable(row.workEffortId)
    const root = row.rootWorkEffortId ? workRow(row.rootWorkEffortId) : null
    if (root?.workEffortTypeEnumId === "WetProject" && projectParts.includes(kind)) return projectNeed(root.workEffortId, "update")
    if (kind === "WetEvent") {
        const event = quiet("mantle.work.EventServices.check#EventAccess", {workEffortId: row.workEffortId})
        if (event.canEdit || (!event.managedBy && administers(row))) return true
        return asked("mantle.work.EventServices.check#EventAccess", {workEffortId: row.workEffortId, permission: "edit"})
    }
    return refused("PERMISSION_DENIED: Work effort " + row.workEffortId + " is changed by the services of its kind")
}
/* work joined to a work effort (a commit, a branch, a merge request, a record it is on): by one who works in the project, or who
 * may change another work effort */
function requireWork(workEffortId) {
    if (!workEffortId || systemCall()) return true
    const row = workRow(workEffortId)
    return row?.workEffortTypeEnumId === "WetProject" ? projectNeed(row.workEffortId, "update") : requireChange(workEffortId)
}
/* whether a work effort (row) stays of its kind with the fields given (p): its type, and no production run or routing made of
 * other work, or other work of one */
const production = work => work.purposeEnumId === "WepProductionRun" || isRouting(work)
function keepsKind(row, p) {
    const type = !p.workEffortTypeEnumId || p.workEffortTypeEnumId === row.workEffortTypeEnumId
    const purpose = !p.purposeEnumId || p.purposeEnumId === row.purposeEnumId || (!production(row) && !production(p))
    return (type && purpose) || refused("PERMISSION_DENIED: Work effort " + row.workEffortId + " keeps its kind")
}
/* the first of the parties that is an internal organization the user does not work for; none for a user of all of them */
function othersOrganization(partyIds) {
    const user = projects.scope()
    if (user.all) return undefined
    const {internal} = ec.resource.script("component://mr-mantle/service/mantle/OrganizationScope.js")
    const {userOrgIds} = ec.resource.script("component://mr-mantle/service/mantle/Access.js").organizations()
    const theirs = user.orgIds.concat(Array.from(userOrgIds || []))
    return partyIds.find(id => id && internal(id) && !theirs.includes(String(id)))
}
/* whether a project or another work effort (row) may get the owner given: the one it has or none, the user, an organization of
 * theirs, or another party they may put on a project of its organization (mayPutOn); a home's task keeps its owner, who says who
 * sees it (HouseholdTasks.js) */
function takesOwner(row, ownerPartyId) {
    const fixed = ownerPartyId ? homeTasks.ownerRefusal(row, String(ownerPartyId)) : null
    if (fixed) return refused("AUDIENCE_FIXED: " + fixed)
    if (row.workEffortTypeEnumId === "WetTask" && ownerPartyId && String(ownerPartyId) !== row.ownerPartyId && !givesRole(row, "Owner")) return false
    if (!ownerPartyId || [row.ownerPartyId, me()].includes(String(ownerPartyId))) return true
    if (othersOrganization([ownerPartyId]))
        return refused("PERMISSION_DENIED: Work is given to organization " + ownerPartyId + " by one who works for it")
    return mayPutOn(ownerPartyId, row.organizationPartyId)
}
/* a work effort (row) changed field by field (update#WorkEffort): one the user may change, which keeps its kind, gets another
 * owner only as takesOwner says, and goes only into a project or under a parent they may change too (entersProject) */
function requireWorkUpdate(row, p) {
    if (systemCall()) return true
    if (!requireChange(row.workEffortId, true) || !keepsKind(row, p) || !takesOwner(row, p.ownerPartyId) || !takesFlow(p, row) || !takesMoney(p, row))
        return false
    const changeable = ["rootWorkEffortId", "parentWorkEffortId"].every(
        field => !p[field] || p[field] === row[field] || p[field] === row.workEffortId || requireChange(p[field])
    )
    return changeable && (row.workEffortTypeEnumId !== "WetTask" || entersProject(row, p))
}
/* a project the user puts a task in, a new one or one moved there: one they work in (get#ProjectAccess update: a member or one
 * who manages it, never a client contact, never a closed project; BOSS Projects' quick add asks the same) */
function requireTaskProject(workEffortId) {
    const access = quiet("mantle.work.ProjectServices.get#ProjectAccess", {workEffortId, need: "none"})
    if (access.canUpdate) return true
    // a closed project's work is read only, as get#TaskAccess answers it (PROJECT_CLOSED)
    if (access.canView && access.project?.statusId === "WeClosed")
        return refused("PROJECT_CLOSED: The project is closed; reopen it before changing its work or plan")
    return refused("PERMISSION_DENIED: You may not add a task to project " + workEffortId)
}
/* the status flow given for work (p; row as it is stored, none for new work): one that projects may take (WorkRules.js choices), and
 * for an item of a project by one who manages it, since who chooses the flow of an item chooses its rules */
function takesFlow(p, row = null) {
    const {statusFlowId} = p
    if (!statusFlowId || statusFlowId === row?.statusFlowId) return true
    const rules = ec.resource.script("component://mr-mantle/service/mantle/work/WorkRules.js")
    if (!rules.isChoice(statusFlowId, row?.statusFlowId))
        return refused("FLOW_NOT_OFFERED: " + statusFlowId + " is not a status flow that projects take")
    const kind = row?.workEffortTypeEnumId || p.workEffortTypeEnumId || "WetTask"
    const project = kind === "WetTask" && (row?.rootWorkEffortId || p.rootWorkEffortId)
    return !project || rules.manages(project) || refused("PERMISSION_DENIED: The status flow of an item is set by a manager of its project")
}
/* the client budget and the costs given for work (p; row as it is stored, none for new work): set, changed or cleared by one who
 * manages money (Access.js managesMoney); a field not given, or given as it is, is nobody's change */
function takesMoney(p, row = null) {
    const {managesMoney, workMoney} = ec.resource.script("component://mr-mantle/service/mantle/Access.js")
    const amount = value => (value == null || value === "" ? null : Number(String(value)))
    const given = field => (p.containsKey ? p.containsKey(field) : field in p)
    const changed = workMoney.some(field => given(field) && amount(p[field]) !== amount(row?.[field]))
    return !changed || managesMoney() || refused("PERMISSION_DENIED: Only those who manage money set the client budget")
}
/* a new task (p) starts in a first status of its flow (WorkRules.js firstStatuses): else making it goes round the flow */
function startsInFlow(p) {
    if (!p.statusId) return true
    const {flowOf, firstStatuses} = ec.resource.script("component://mr-mantle/service/mantle/work/WorkRules.js")
    const first = firstStatuses(flowOf(p))
    if (!first.length || first.includes(p.statusId)) return true
    const {nameOf} = ec.resource.script("component://mr-mantle/service/mantle/work/StatusWords.js")
    const names = Array.from(new Set(first.map(statusId => nameOf(statusId, p.organizationPartyId || p.ownerPartyId)))).join(", ")
    return refused(ec.resource.expand("A new item starts in one of the first statuses of its flow: ${names}", "", {names}))
}
/* a new task (p) has the fields that its flow requires in its first status (WorkFieldRules.js) */
function startsComplete(p) {
    const refusal = ec.resource.script("component://mr-mantle/service/mantle/work/WorkFieldRules.js").newRefusal(p)
    return !refusal || refused(refusal)
}
/* whether the user may make someone the reporter or the owner of an item (row), a role that its flow may keep a move for (WorkRules.js
 * roleRefusal) */
function givesRole(row, roleTypeId) {
    const why = ec.resource.script("component://mr-mantle/service/mantle/work/WorkRules.js").roleRefusal(row, roleTypeId)
    return !why || refused("PERMISSION_DENIED: " + why)
}
/* Writes the status of a work item that no move of the server leads to (WorkRules.js isUnknownMove: from a status that no move leaves),
 * which update#mantle.work.effort.WorkEffort refuses, before that service writes the rest; the rule on the entity refuses one that
 * the item's flow does not allow. What follows a change of status there is done here: the start of the work, the end of what was asked
 * about it, and the line of a public issue. For update#Task and update#WorkEffort, once they have checked the user. */
function writeStatus(workEffortId, statusId) {
    const row = statusId ? workRow(workEffortId) : null
    const script = name => ec.resource.script("component://mr-mantle/service/mantle/work/" + name)
    if (!row?.statusId || row.statusId === statusId || !script("WorkRules.js").isUnknownMove(row.statusId, statusId)) return
    if (!script("WorkItems.js").itemOf(workEffortId)) return
    const oldStatusId = row.statusId
    row.set("statusId", statusId)
    if (statusId === "WeInProgress" && !row.actualStartDate) row.set("actualStartDate", ec.user.nowTimestamp)
    // the services have asked the field rules for the status with the rest that they write
    script("WorkFieldRules.js").settled(workEffortId, () => script("WorkRows.js").save(row))
    if (script("WorkItems.js").DONE.includes(statusId)) script("WorkHelp.js").taskClosed(workEffortId)
    ec.service.sync().name("mantle.smithy.SmithyIssueServices.note#TaskStatus").parameters({workEffortId, oldStatusId}).disableAuthz().call()
}
/* a task (row) changed by the fields given (p) goes into another project, by its root or under a parent there, only where the user
 * may make one (requireTaskProject); one that stays in its project passes */
function entersProject(row, p) {
    const root = p.rootWorkEffortId || row.rootWorkEffortId
    const moved = p.parentWorkEffortId && String(p.parentWorkEffortId) !== row.parentWorkEffortId
    const parent = moved ? workRow(p.parentWorkEffortId) : null
    return Array.from(new Set([root, parent?.rootWorkEffortId]))
        .filter(id => id && String(id) !== row.rootWorkEffortId && workRow(id)?.workEffortTypeEnumId === "WetProject")
        .every(id => requireTaskProject(String(id)))
}
/* a task changed field by field (p: update#Task's parameters): one the user may update, which stays a task and gets another
 * owner only as takesOwner says; a new parent is a task they may update too, and a new root a project they work in
 * (entersProject), the new parent's own root, or other work they may change */
function requireTaskUpdate(p) {
    if (systemCall()) return true
    if (!requireTask(p.workEffortId, true)) return false
    const row = workRow(p.workEffortId)
    const changed = field => (p[field] && String(p[field]) !== row[field] ? workRow(p[field]) : null)
    const parent = changed("parentWorkEffortId")
    // a parent that is no task is update#Task's own refusal (PARENT_NOT_TASK)
    if (!keepsKind(row, p) || (parent?.workEffortTypeEnumId === "WetTask" && !requireTask(parent.workEffortId))) return false
    const apart = homeTasks.parentRefusal(row, parent)
    if (apart) return refused("AUDIENCE_FIXED: " + apart)
    if (!takesOwner(row, p.ownerPartyId) || !entersProject(row, p) || !takesFlow(p, row) || !takesMoney(p, row)) return false
    const root = changed("rootWorkEffortId")
    if (!root || root.workEffortTypeEnumId === "WetProject" || root.workEffortId === row.workEffortId) return true
    return parent?.rootWorkEffortId === root.workEffortId || requireChange(root.workEffortId)
}
/* an administrator of Projects, for every organization or the one selected (ProjectScope.js) */
function administers(row) {
    const user = projects.scope()
    return user.all || (!!user.selection && user.selection === row.organizationPartyId)
}
/* a production run the user sees and changes: of one of their organizations, in one of their facilities (a line or a room is its
 * building's) or in none, an older one with no owner its facility's; every run for an administrator of Manufacturing, as
 * Marble's run screens find them (RunScope.js there) */
function runSeen(run) {
    const facilityScope = ec.resource.script("component://mr-mantle/service/mantle/facility/FacilityScope.js")
    const userScope = facilityScope.scope("MANUFACTURING")
    if (userScope.allOrganizations) return true
    const owner = run.organizationPartyId || run.ownerPartyId
    if (owner && !facilityScope.owns(userScope, owner)) return false
    return run.facilityId ? facilityScope.ownsFacility(userScope, run.facilityId) : !!owner
}
/* a file added to a work effort: by one who sees the work effort, as a comment is (SearchScope.js recordSeen) */
function requireContent(workEffortId) {
    if (systemCall()) return true
    const scope = ec.resource.script("component://mr-mantle/service/mantle/search/SearchScope.js")
    return scope.recordSeen("MantleTask", String(workEffortId)) || notAvailable(workEffortId)
}
/* a file of a work effort changed (content: its row): managed work's by the people it says may (get#EvidencePolicy), a
 * routing's by one who may edit the routing, another's by one who may change the work effort */
function requireContentChange(content) {
    if (systemCall()) return true
    const {workEffortId} = content
    const evidence = quiet("mantle.work.ProcessServices.get#EvidencePolicy", {workEffortId})
    if (evidence.managed)
        return (evidence.canChange && evidence.canChangeOthers) ||
            refused("PERMISSION_DENIED: You may not change the files of work effort " + workEffortId)
    if (isRouting(workRow(workEffortId)))
        return !!quiet("mantle.work.RoutingServices.get#RoutingAccess", {workEffortId, need: "edit"}).recordVisible ||
            notAvailable(workEffortId)
    return requireChange(workEffortId)
}
/* a repository linked to a project or unlinked: by one who manages the project; to link it, one who may also change the
 * repository's settings (get#GitRepositoryAccess canDelete) or administers repositories, since the project's members get its
 * rights */
function requireRepository(workEffortId, repositoryId, linking) {
    if (systemCall()) return true
    if (!projectNeed(String(workEffortId), "manage")) return false
    if (!linking || ec.resource.script("component://mr-mantle/service/mantle/Access.js").has("GIT_REPOSITORY_ADMIN")) return true
    const access = quiet("org.moqui.git.GitServices.get#GitRepositoryAccess", {repositoryId: String(repositoryId)})
    if (access.canDelete) return true
    return refused(
        access.canView
            ? "PERMISSION_DENIED: Only the maintainers of " + repositoryId + " link it to a project"
            : "RECORD_UNAVAILABLE: Repository " + repositoryId + " is not available"
    )
}
/* true when the user may see the task, by the projects rule or Commons' (get#TaskAccess), or the project (get#ProjectAccess),
 * which a comment on it needs; else, and for a work effort of another kind, an error that does not say whether there is one is
 * added and false is answered. Mantle's own callers pass, as above. */
function requireView(workEffortId) {
    if (!workEffortId || systemCall()) return true
    const row = ec.entity
        .find("mantle.work.effort.WorkEffort")
        .condition("workEffortId", String(workEffortId))
        .disableAuthz()
        .one()
    const sees = app => quiet("mantle.work.TaskServices.get#TaskAccess", {workEffortId, need: "check", app}).visible
    if (row?.workEffortTypeEnumId === "WetTask" && (sees("projects") || sees("commons"))) return true
    if (
        row?.workEffortTypeEnumId === "WetProject" &&
        quiet("mantle.work.ProjectServices.get#ProjectAccess", {workEffortId, need: "none"}).canView
    )
        return true
    ec.message.addError(ec.resource.script("component://mr-mantle/service/mantle/work/StatusWords.js").missing(workEffortId))
    return false
}
/* true when the user manages money (ProjectBillingServices.check#Money: TIME_ENTRY_RATE or ADMIN, never a client), for a
 * client billing rate or a contractor's worker rate (humanres.RateServices create#RateAmount, update#RateAmount; an employee's
 * pay rate is PAYROLL_EDIT's there); else an error is added and false is answered. Mantle's own callers pass, as above. */
function requireMoney() {
    if (systemCall()) return true
    ec.service.sync().name("mantle.work.ProjectBillingServices.check#Money").call()
    return !ec.message.hasError()
}
/* true when the user keeps the rates of the time entries (rows of TimeEntry; TimeServices get#TimeEntryRate, the rates found again):
 * one who manages money (requireMoney), and may change the rate of each entry's person (check#TimeEntryPerson rateOnly) */
function requireRates(entries) {
    if (systemCall()) return true
    if (!requireMoney()) return false
    const day = row => String(row.fromDate ?? row.thruDate ?? "")
    const asks = new Map(Array.from(entries, row => [[row.partyId, row.workEffortId, day(row)].join("|"), row]))
    return Array.from(asks.values()).every(
        row =>
            !row.partyId ||
            asked("mantle.work.TimeServices.check#TimeEntryPerson", {
                partyId: row.partyId,
                date: row.fromDate ?? row.thruDate,
                workEffortId: row.workEffortId,
                storedOnItem: true,
                rateOnly: true
            })
    )
}
/* A new task (create#Task) or a party added to a work item (add#WorkEffortParty), checked by either rule (mr-marble
 * plan/MR-Upgrade.md §11, the user's decision of Dec 9): the projects rule (ADMIN, or PROJECT_MANAGE in the organization of
 * a task of no project; in a project, one who works in it: get#ProjectAccess update, as get#TaskAccess app projects) or BOSS
 * Commons' rule (the task's owner or an assignee: get#TaskAccess app commons); a new task as requireCreate says. A project's
 * parties are its managers' (get#ProjectAccess manage, as replace#WorkEffortParty). Mantle's own callers pass, as above. */
const me = () => ec.user.userAccount?.partyId || null
function quiet(name, parameters) {
    ec.message.pushErrors()
    try {
        return ec.service.sync().name(name).parameters(parameters).call() || {}
    } catch (error) {
        return {}
    } finally {
        ec.message.clearErrors()
        ec.message.popErrors()
    }
}
function orgsOf(partyId) {
    return partyId
        ? Array.from(
              ec.service
                  .sync()
                  .name("mantle.party.PartyServices.get#PartyOrganizationInfo")
                  .parameters({partyId})
                  .disableAuthz()
                  .call()?.filterOrgIds || []
          )
        : []
}
const projects = ec.resource.script("component://mr-mantle/service/mantle/work/ProjectScope.js")
/* one who manages projects: false for no such user, true for one of every organization, else their organizations (a list) */
function managedOrganizations() {
    if (entityLib.access.projectClient()) return false
    const user = projects.scope()
    return user.all || ((user.admin || entityLib.access.holds("PROJECT_MANAGE")) && user.orgIds)
}
const managesProjects = () => !!managedOrganizations()
/* the projects rule for a work item of no project, by its organization (get#TaskAccess's rule): one who manages projects, when it
 * is of one of their organizations. Work of no organization is its own people's: only an administrator of every organization
 * manages it besides, as the filters find it. A household's is managed by nobody out of its own requests (HouseholdTasks.js). */
function managesUnprojected(organizationPartyId) {
    if (households.foreign(organizationPartyId)) return false
    const managed = managedOrganizations()
    return managed === true || (!!managed && !!organizationPartyId && managed.includes(String(organizationPartyId)))
}
/* whether one who manages projects may make a task of no project for its owner (ownerPartyId, or none): an organization of theirs
 * or a person who works for one, or for none. The task is its owner's then (managesUnprojected). */
function makesTaskFor(ownerPartyId) {
    const managed = managedOrganizations()
    if (managed === true || !managed || !ownerPartyId) return !!managed
    const owner = ec.entity.find("mantle.party.Party").condition("partyId", String(ownerPartyId)).disableAuthz().one()
    const organizations = !owner ? [] : owner.partyTypeEnumId === "PtyOrganization" ? [owner.partyId] : orgsOf(owner.partyId)
    return !organizations.length || organizations.some(id => managed.includes(id))
}
/* the organization a new task is in, as OrganizationScope.js assigns it (newWorkOrganization: the one named, else its owner
 * when an internal organization, else its facility's for a maintenance task, a production run or a task with no owner); a
 * parent's is the parent's, which requireCreate's parent and project rules decide */
function taskOrganization(p) {
    const parent = p.parentWorkEffortId || p.rootWorkEffortId
    if (parent) return p.organizationPartyId ? String(p.organizationPartyId) : null
    return ec.resource
        .script("component://mr-mantle/service/mantle/OrganizationScope.js")
        .newWorkOrganization(Object.assign({}, p, {workEffortTypeEnumId: "WetTask"}))
}
/* the household whose request a new task is made for (requestId), which createTask makes it a task of; null for none */
function requestHousehold({requestId, parentWorkEffortId, rootWorkEffortId}) {
    if (!requestId || parentWorkEffortId || rootWorkEffortId) return null
    const {organizationPartyId} =
        ec.entity.find("mantle.request.Request").condition("requestId", String(requestId)).disableAuthz().one() || {}
    return households.isHousehold(organizationPartyId) ? organizationPartyId : null
}
/* true when the user may create the task (p: create#Task's or create#SimpleTask's parameters); else an error is added and
 * false is answered. A task in an organization (taskOrganization) only of one of the user's organizations, but for
 * allOrganizations.
 * In a project, one who works in it (requireTaskProject); of no project, a personal task (the user its owner or its
 * assignee), or ADMIN or PROJECT_MANAGE in its or its owner's organization (makesTaskFor); under a parent, a task the user may
 * change (get#TaskAccess, the projects or the Commons rule); for a request (requestId), one they see and change
 * (requireRequest). A home's task of no project, private or its household's, is made as HouseholdTasks.js making says. */
function requireCreate(p) {
    if (systemCall()) return true
    if (!requireRequest(p.requestId) || !takesFlow(p) || !startsInFlow(p) || !startsComplete(p) || !takesMoney(p)) return false
    const refuse = message => {
        ec.message.addError("PERMISSION_DENIED: " + message)
        return false
    }
    const organization = taskOrganization(p) || requestHousehold(p)
    const user = projects.scope()
    const atHome = homeTasks.making(p, organization)
    if (atHome?.refusal) return refused(atHome.refusal)
    if (!atHome && organization && !user.all && !user.orgIds.includes(organization))
        return refuse("A task of organization " + organization + " is made by one who works for it")
    if (p.parentWorkEffortId) {
        const access = app =>
            quiet("mantle.work.TaskServices.get#TaskAccess", {workEffortId: p.parentWorkEffortId, need: "check", app})
        if (!access("projects").canUpdate && !access("commons").canUpdate)
            return refuse("You may not add a task under " + p.parentWorkEffortId)
    }
    if (atHome) return true
    if (p.rootWorkEffortId) return requireTaskProject(String(p.rootWorkEffortId))
    const self = me()
    if (
        (!!self && (p.ownerPartyId === self || p.assignToPartyId === self)) ||
        (organization ? managesUnprojected(organization) : makesTaskFor(p.ownerPartyId))
    )
        return true
    return refuse("A task of no project is made by its owner or assignee, or by one who manages projects")
}
/* Runs a service's call of create#Task or create#Event for the one work effort it makes for its user by a rule of its own, which it
 * has checked: a video call of a work order by the technician on it, an issue by one who may write to a repository linked to the
 * project. The filters of the user's grant hold new work to their own organizations, projects and maintenance work, which this
 * need not be of, so create writes that row past them, as the user still. fields name the row, its kind among them. */
const MAKING = "WorkEffortMaking"
function making(fields, action) {
    const context = ec.context.sharedMap
    const before = context[MAKING]
    context[MAKING] = JSON.stringify(fields)
    try {
        return action()
    } finally {
        context[MAKING] = before
    }
}
/* Runs a service's call of create#Task or create#SimpleTask for a record of an organization (a deal, a subscription, a customer's
 * account), which the caller has checked: a task of no project is then the organization's, beside its own people's
 * (OrganizationScope.js work). */
const TASK_ORGANIZATION = "WorkTaskOrganization"
function forOrganization(organizationPartyId, action) {
    const context = ec.context.sharedMap
    const before = context[TASK_ORGANIZATION]
    context[TASK_ORGANIZATION] = organizationPartyId || null
    try {
        return action()
    } finally {
        context[TASK_ORGANIZATION] = before
    }
}
/* The row create#Task and create#SimpleTask make: for a request (requestId) which requireCreate has answered for, a task of no
 * project is of the request's organization. A confidential case has none. */
function createTask(parameters) {
    const fields = Object.assign({}, parameters, {workEffortTypeEnumId: "WetTask"})
    if (!parameters.requestId) return create(fields)
    const request = ec.entity.find("mantle.request.Request").condition("requestId", String(parameters.requestId)).disableAuthz().one()
    return forOrganization(request?.organizationPartyId, () => create(fields))
}
/* Puts the person who makes a task of a project on it as its reporter, where that says more than who made it: on a restricted or
 * confidential one that they have no other part in, since only its own people and the project's managers see it, and on one whose
 * flow keeps a move for the reporter. Nothing for Mantle's own work. */
function putMakerOn(workEffortId, p) {
    if (!p.rootWorkEffortId || systemCall()) return
    const own = ["WevRestricted", "WevConfidential"].includes(p.visibilityEnumId)
    const kept = ec.resource.script("component://mr-mantle/service/mantle/work/WorkRules.js").keepsFor(p, "Reporter")
    const self = own || kept ? me() : null
    if (!self || (!kept && p.assignToPartyId === self)) return
    ec.service
        .sync()
        .name("create#mantle.work.effort.WorkEffortParty")
        .parameters({
            workEffortId,
            partyId: self,
            roleTypeId: "Reporter",
            fromDate: ec.user.nowTimestamp,
            statusId: "WeptAssigned"
        })
        .disableAuthz()
        .call()
}
/* The row create#Task, create#SimpleTask and create#Event make, within the user's filters but for the one named by making, once,
 * and a task or event of no project, or a restricted one of a project, which requireCreate, requireEventCreate or the Mantle
 * service calling have answered for by what the row does not say (its assignee, its owner's organization, its parent, that its
 * people are put on it next); maintenance work and production runs stay within them. */
function create(parameters) {
    const service = ec.service.sync().name("create#mantle.work.effort.WorkEffort").parameters(parameters)
    const context = ec.context.sharedMap
    const fields = Object.entries(JSON.parse(context[MAKING] || "{}"))
    if (fields.length && fields.every(([key, value]) => value && parameters[key] === value)) {
        context[MAKING] = null
        return service.disableAuthz().call()
    }
    const own =
        ["WetTask", "WetEvent"].includes(parameters.workEffortTypeEnumId) &&
        (!parameters.rootWorkEffortId || ["WevRestricted", "WevConfidential"].includes(parameters.visibilityEnumId)) &&
        !["WepMaintenance", "WepProductionRun"].includes(parameters.purposeEnumId)
    return own ? service.disableAuthz().call() : service.call()
}
/* true when the user may join the request to a record or take it off (a task made for it, link#RequestRecord), as a request
 * follows its work (complete#RequestFromWork): one they see and change, as update#Request asks (RequestScope.js visible) */
function requireRequest(requestId) {
    if (!requestId || systemCall()) return true
    const row = ec.entity.find("mantle.request.Request").condition("requestId", String(requestId)).useCache(false).disableAuthz().one()
    const scope = ec.resource.script("component://mr-mantle/service/mantle/request/RequestScope.js")
    if (row && row.requestTypeEnumId !== "RqtHrCase" && scope.visible(row)) return true
    return refused("RECORD_UNAVAILABLE: Request " + requestId + " is not available")
}
/* true when the user may add the party (p: add#WorkEffortParty's parameters), or with isOwn also when they change or end their own
 * part in an event (update#, remove#WorkEffortParty); else an error is added and false is answered */
function requirePartyAdd(p, isOwn = false) {
    if (!p.workEffortId || systemCall()) return true
    const row = ec.entity
        .find("mantle.work.effort.WorkEffort")
        .condition("workEffortId", String(p.workEffortId))
        .disableAuthz()
        .one()
    if (!row) return true
    if (row.workEffortTypeEnumId === "WetProject") {
        ec.service
            .sync()
            .name("mantle.work.ProjectServices.get#ProjectAccess")
            .parameters({workEffortId: row.workEffortId, need: "manage"})
            .call()
        return !ec.message.hasError()
    }
    if (row.workEffortTypeEnumId !== "WetTask") return requireOtherKind(row, isOwn && ownPart(p))
    if (chores.isChore(row)) return requireTask(row.workEffortId)
    const access = app => quiet("mantle.work.TaskServices.get#TaskAccess", {workEffortId: row.workEffortId, need: "check", app})
    if (access("projects").canUpdate || access("commons").canUpdate) return true
    ec.message.addError("PERMISSION_DENIED: You may not change task " + row.workEffortId)
    return false
}
/* true when the user may add the party (p: add#WorkEffortParty's or replace#WorkEffortParty's parameters) as requirePartyAdd says,
 * on a home's task one of its people (HouseholdTasks.js), and, on a project, one they reach (PartyReach.js) who works for no
 * organization or in their own group of them
 * (ProjectPeople.js mayPutOn) */
function requireParty(p, isOwn = false) {
    if (!p.workEffortId || systemCall()) return true
    if (!requirePartyAdd(p, isOwn)) return false
    const row = workRow(p.workEffortId)
    if (row?.workEffortTypeEnumId === "WetTask" && !isOn(row.workEffortId, p.newPartyId || p.partyId, p.roleTypeId)) {
        const outside = homeTasks.partyRefusal(row, p.newPartyId || p.partyId)
        if (outside) return refused("PARTY_UNAVAILABLE: " + outside)
        if (!givesRole(row, p.roleTypeId)) return false
    }
    return row?.workEffortTypeEnumId !== "WetProject" || mayPutOn(p.newPartyId || p.partyId, row.organizationPartyId)
}
/* why the user may not put the party on a project of the organization; null when they may */
function keptOff(partyId, organizationPartyId) {
    const script = name => ec.resource.script("component://mr-mantle/service/mantle/" + name)
    if (!Array.from(script("party/PartyReach.js").visibleParties([partyId], true)).includes(String(partyId)))
        return "PARTY_UNAVAILABLE: Choose an available party"
    if (projects.scope().all || script("work/ProjectPeople.js").mayPutOn(partyId, me(), organizationPartyId)) return null
    return "PARTY_UNAVAILABLE: " + partyId + " works for another organization, whose own people put them on a project"
}
function mayPutOn(partyId, organizationPartyId) {
    const reason = keptOff(partyId, organizationPartyId)
    return !reason || refused(reason)
}
const isOn = (workEffortId, partyId, roleTypeId) =>
    ec.entity
        .find("mantle.work.effort.WorkEffortParty")
        .condition(Object.assign({workEffortId, partyId}, roleTypeId ? {roleTypeId} : {}))
        .conditionDate("fromDate", "thruDate", null)
        .disableAuthz()
        .count() > 0
// whether the assignment named (p: update#, remove#WorkEffortParty's parameters) is the user's own and in effect
function ownPart({workEffortId, partyId, workEffortPartyId}) {
    const self = me()
    if (!self || (partyId && String(partyId) !== self) || !(partyId || workEffortPartyId)) return false
    const own = ec.entity
        .find("mantle.work.effort.WorkEffortParty")
        .condition(Object.assign({workEffortId, partyId: self}, workEffortPartyId ? {workEffortPartyId} : {}))
    return own.conditionDate("fromDate", "thruDate", null).disableAuthz().count() > 0
}
/* whether a page of an event offers the user to put people on it and to change or end another's part, or with isOwn their own
 * part, as requirePartyAdd says */
function changesParties(workEffortId, isOwn = false) {
    if (workRow(workEffortId)?.workEffortTypeEnumId === "WetProject") return false
    ec.message.pushErrors()
    try {
        return requirePartyAdd(isOwn ? {workEffortId, partyId: me()} : {workEffortId}, isOwn)
    } finally {
        ec.message.clearErrors()
        ec.message.popErrors()
    }
}
// on the work as one who works on it, not as its client
const worksOn = (workEffortId, partyId) =>
    ec.entity
        .find("mantle.work.effort.WorkEffortParty")
        .condition({workEffortId, partyId})
        .condition("roleTypeId", "not-in", ["Customer", "CustomerBillTo", "ClientManager", "ClientBilling"])
        .conditionDate("fromDate", "thruDate", null)
        .disableAuthz()
        .count() > 0
/* true when the party may be put on the project by a service that has its own rule of who changes the project (update#Project, an
 * allocation): one on it now (in the role, when one is given), or whom the user may put on a project (mayPutOn) */
function requireProjectParty(workEffortId, partyId, roleTypeId) {
    if (!partyId || systemCall() || isOn(workEffortId, partyId, roleTypeId)) return true
    return mayPutOn(partyId, workRow(workEffortId)?.organizationPartyId)
}
/* true when the user may change the project (p: update#Project's parameters): one they manage, which stays a project, gets another
 * owner only as takesOwner says and another client budget as takesMoney does, goes only under a parent they may change too, and takes in a new role only a party they may put
 * on a project */
function requireProjectUpdate(p) {
    if (systemCall()) return true
    if (!requireProject(p.workEffortId, "manage")) return false
    const row = workRow(p.workEffortId)
    if (!keepsKind(row, p) || !takesOwner(row, p.ownerPartyId) || !takesFlow(p, row) || !takesMoney(p, row))
        return false
    const {parentWorkEffortId: parent} = p
    if (parent && parent !== row.parentWorkEffortId && !requireChange(parent)) return false
    const parties = {
        Customer: p.clientPartyId,
        ClientBilling: p.clientBillingPartyId,
        ClientManager: p.clientManagerPartyId,
        Vendor: p.vendorPartyId,
        Manager: p.managerPartyId
    }
    return Object.keys(parties).every(roleTypeId => requireProjectParty(row.workEffortId, parties[roleTypeId], roleTypeId))
}
/* true when the user may make the project (p: create#Project's parameters, or what a copy will have); else an error is added and
 * false is answered: one who manages projects (ADMIN's scope or PROJECT_MANAGE, never a client contact), a project and no other
 * kind, its organization, owner and vendor of the user's own organizations (or no internal organization), under a project or
 * parent the user may change, with parties the user may put on a project. */
function requireProjectCreate(p) {
    if (systemCall()) return true
    const user = projects.scope()
    if (entityLib.access.projectClient() || !(user.admin || entityLib.access.holds("PROJECT_MANAGE")))
        return refused("PERMISSION_DENIED: A project is made by one who manages projects")
    if (p.workEffortTypeEnumId && p.workEffortTypeEnumId !== "WetProject")
        return refused("PERMISSION_DENIED: A work effort of another kind is made by the services of its kind")
    if (!takesFlow({...p, workEffortTypeEnumId: "WetProject"}) || !takesMoney(p)) return false
    const {internal} = ec.resource.script("component://mr-mantle/service/mantle/OrganizationScope.js")
    const owners = [p.ownerPartyId, p.vendorPartyId].filter(id => id)
    const other = othersOrganization([...owners, p.organizationPartyId])
    if (other) return refused("PERMISSION_DENIED: A project of organization " + other + " is made by one who works for it")
    const above = [p.rootWorkEffortId, p.parentWorkEffortId].filter(id => id && id !== p.workEffortId)
    if (!above.every(id => requireChange(id))) return false
    const organizationPartyId = owners.find(id => internal(id)) || p.organizationPartyId || null
    const parties = [
        ...owners,
        p.clientPartyId,
        p.clientBillingPartyId,
        p.clientManagerPartyId,
        p.vendorManagerPartyId,
        p.assignToPartyId
    ].filter(id => id && id !== me())
    return Array.from(new Set(parties)).every(id => mayPutOn(id, organizationPartyId))
}
/* another kind of work effort: one of a project (a milestone, a project's event) by one who works in the project
 * (get#ProjectAccess update), a component by one who manages it; an event of no project by one who may change it (its owner or
 * an editor of its calendar: check#EventAccess) or ADMIN, and one's own part in it (isOwn) by a party on it, who answers and leaves; another kind, whose own services say who changes it, by one who sees it. A watcher
 * follows a task (CommunicationServices.follow#Record), not as one of its parties, which would read as entitlement
 * (get#VisibleProjectInfo, a checklist's task party). */
function requireOtherKind(row, isOwn = false) {
    const root = row.rootWorkEffortId
        ? ec.entity.find("mantle.work.effort.WorkEffort").condition("workEffortId", row.rootWorkEffortId).disableAuthz().one()
        : null
    if (root?.workEffortTypeEnumId === "WetProject") {
        const project = quiet("mantle.work.ProjectServices.get#ProjectAccess", {workEffortId: root.workEffortId, need: "none"})
        // a component's party is its lead, whom those who manage the project choose
        if (row.workEffortTypeEnumId === "WetComponent" ? project.canManage : project.canUpdate) return true
        ec.message.addError("PERMISSION_DENIED: You may not change project " + root.workEffortId + "'s work")
        return false
    }
    if (row.workEffortTypeEnumId !== "WetEvent") {
        const scope = ec.resource.script("component://mr-mantle/service/mantle/search/SearchScope.js")
        if (scope.recordSeen("MantleTask", row.workEffortId)) return true
        ec.message.addError("RECORD_UNAVAILABLE: Work effort " + row.workEffortId + " is not available")
        return false
    }
    if (isOwn || administers(row)) return true
    if (quiet("mantle.work.EventServices.check#EventAccess", {workEffortId: row.workEffortId}).canEdit) return true
    ec.message.addError("PERMISSION_DENIED: You may not change event " + row.workEffortId)
    return false
}
const taskSeen = workEffortId =>
    ["projects", "commons"].some(
        app => quiet("mantle.work.TaskServices.get#TaskAccess", {workEffortId, need: "check", app}).visible === true
    )
/* a project the user sees (get#ProjectAccess), or a template offered to the user's organizations (get#ProjectTemplates: of one
 * of them, with one as a current party, or of none), never to a client contact */
function projectSeen(project) {
    const {workEffortId, organizationPartyId} = project
    if (quiet("mantle.work.ProjectServices.get#ProjectAccess", {workEffortId, need: "none"}).canView) return true
    if (project.isTemplate !== "Y" || !ec.user.userId || entityLib.access.projectClient()) return false
    const {orgIds} = projects.scope()
    if (!organizationPartyId || orgIds.includes(organizationPartyId)) return true
    const parties = ec.entity.find("mantle.work.effort.WorkEffortParty").condition("workEffortId", workEffortId)
    return parties.conditionDate("fromDate", "thruDate", null).disableAuthz().list().some(row => orgIds.includes(row.partyId))
}
/* create#ProductionRun's check (Find Run's Legacy run, REST; p: its parameters): PRODUCTION_PLAN, as create#ProductionOrder asks,
 * the facilities and the owner, when given, of the user's organizations, the products ones the user finds, and the project and
 * parent, when given, work the user may work in (requireWork); true when it may be made. Mantle's own callers pass, as above. */
function requireRunCreate(p) {
    if (systemCall()) return true
    if (!entityLib.access.holds("PRODUCTION_PLAN")) entityLib.denied("PERMISSION_DENIED", "PRODUCTION_PLAN is required")
    const facilityScope = ec.resource.script("component://mr-mantle/service/mantle/facility/FacilityScope.js")
    const userScope = facilityScope.scope("MANUFACTURING")
    for (const facilityId of [p.facilityId, p.originFacilityId].filter(Boolean))
        if (!facilityScope.ownsFacility(userScope, facilityId))
            entityLib.denied("RECORD_UNAVAILABLE", "Facility " + facilityId + " is not available")
    for (const partyId of [p.ownerPartyId, p.organizationPartyId].filter(Boolean))
        if (!facilityScope.owns(userScope, partyId))
            entityLib.denied("RECORD_UNAVAILABLE", "Organization " + partyId + " is not available")
    for (const productId of [p.consumeProductId, p.produceProductId].filter(Boolean)) requireProduct(productId)
    return [p.rootWorkEffortId, p.parentWorkEffortId].every(requireWork)
}
/* a product that a person's call names: one the user finds; Mantle's own callers, for a stored run's products, pass */
function requireProduct(productId) {
    if (!systemCall() && !entityLib.checkedOne("mantle.product.Product", {productId}))
        entityLib.denied("RECORD_UNAVAILABLE", "Product " + productId + " is not available")
}
/* whether a load has a shipment from or to one of the organizations */
function shipsFor(workEffortId, organizationPartyIds) {
    if (!organizationPartyIds?.length) return false
    const factory = ec.entity.conditionFactory
    const sides = ["fromPartyId", "toPartyId"].map(field => factory.makeCondition(field, "in", organizationPartyIds))
    const shipments = ec.entity.find("mantle.shipment.Shipment").condition("shipWorkEffortId", workEffortId)
    return shipments.condition(factory.makeCondition(sides, "or")).disableAuthz().count() > 0
}
/* a shipment load (a picklist) the user sees: in one of their organizations' facilities, owned by one or with a shipment from or
 * to one (another party's warehouse ships for them), else as a record */
function loadSeen(load) {
    const facilityScope = ec.resource.script("component://mr-mantle/service/mantle/facility/FacilityScope.js")
    const userScope = facilityScope.scope()
    return (
        userScope.allOrganizations ||
        facilityScope.owns(userScope, load.ownerPartyId) ||
        (!!load.facilityId && facilityScope.ownsFacility(userScope, load.facilityId)) ||
        shipsFor(load.workEffortId, userScope.organizationPartyIds) ||
        ec.resource
            .script("component://mr-mantle/service/mantle/search/SearchScope.js")
            .recordSeen("MantleTask", load.workEffortId)
    )
}
/* whether the user sees a work effort, by the rule of its kind: a project, a task (Projects' or Commons' rule), a production
 * run or its operation, a shipment load, an event, and another kind by its project, else as a record (get#RecordLinkInfo) */
function workSeen(row) {
    if (row.workEffortTypeEnumId === "WetProject") return projectSeen(row)
    const root = row.rootWorkEffortId === row.workEffortId ? null : workRow(row.rootWorkEffortId)
    const run = [row, root].find(work => work?.purposeEnumId === "WepProductionRun")
    if (run) return runSeen(run)
    if (/^WepShipment/.test(row.purposeEnumId || "")) return loadSeen(row)
    if (row.workEffortTypeEnumId === "WetTask") return taskSeen(row.workEffortId)
    if (row.workEffortTypeEnumId === "WetEvent")
        return quiet("mantle.work.EventServices.check#EventAccess", {workEffortId: row.workEffortId}).canView === true
    if (root?.workEffortTypeEnumId === "WetProject") return projectSeen(root)
    return ec.resource
        .script("component://mr-mantle/service/mantle/search/SearchScope.js")
        .recordSeen("MantleTask", row.workEffortId)
}
/* of the work efforts given (ids), those what names work to the user may name (a look-up, a drop-down, a calendar), as a Set: all
 * of them in Mantle's own work and with authorization off. A project and its work by get#VisibleProjectInfo, as the finds of
 * projects and tasks apply it: a Restricted or Confidential task only for its parties and its project's managers, a client
 * contact's only what is shared with it; the user's own work in any project. A task of no project: of the user or their
 * organizations (its owner or a party), visible to all users, or one they manage (managesUnprojected); a household's for its people
 * alone (HouseholdTasks.js). Neither when the task is
 * kept from them by its own rule (SearchScope.js keptTasks). Other work as workSeen. */
function seenWork(workEffortIds) {
    return systemCall() ? new Set(Array.from(workEffortIds || [], String)) : seenByUser(workEffortIds)
}
/* the same for a service beneath the one a person called, which has asked whether it is a person's call */
function seenByUser(workEffortIds) {
    const ids = Array.from(new Set(Array.from(workEffortIds || [], String)))
    if (!ids.length) return new Set()
    const work = list =>
        list.length
            ? Array.from(ec.entity.find("mantle.work.effort.WorkEffort").condition("workEffortId", "in", list).disableAuthz().list())
            : []
    const rows = work(ids)
    const roots = new Map(rows.map(row => [row.workEffortId, row]))
    for (const row of work(rows.map(row => row.rootWorkEffortId).filter(id => id && !roots.has(id)))) roots.set(row.workEffortId, row)
    const projectOf = row => [row, roots.get(row.rootWorkEffortId)].find(one => one?.workEffortTypeEnumId === "WetProject")
    const info = quiet("mantle.work.ProjectServices.get#VisibleProjectInfo", {})
    const among = name => new Set(Array.from(info[name] || []))
    const [visible, managed, restricted, hidden, shared] = [
        "visibleProjectIds",
        "managedProjectIds",
        "restrictedItemIds",
        "hiddenItemIds",
        "itemVisibilityIds"
    ].map(among)
    const isTask = row => row.workEffortTypeEnumId === "WetTask"
    const admin = ec.resource.script("component://mr-mantle/service/mantle/Access.js").systemAdmin()
    const self = me()
    const kept = ec.resource
        .script("component://mr-mantle/service/mantle/search/SearchScope.js")
        .keptTasks(rows.filter(row => isTask(row) && !hidden.has(row.workEffortId)).map(row => row.workEffortId), self)
    const theirs = [self, ...projects.scope().orgIds].filter(id => id)
    const partyRows = !theirs.length
        ? []
        : ec.entity
              .find("mantle.work.effort.WorkEffortParty")
              .condition("workEffortId", "in", Array.from(roots.keys()))
              .condition("partyId", "in", theirs)
              .conditionDate("fromDate", "thruDate", null)
              .disableAuthz()
              .list()
    const on = new Set(Array.from(partyRows, row => row.workEffortId + "|" + row.partyId))
    const ofTheirs = (row, partyIds) =>
        partyIds.some(partyId => partyId && (row?.ownerPartyId === partyId || on.has(row?.workEffortId + "|" + partyId)))
    const inProject = (row, project) => {
        if (!info.allProjects && !visible.has(project.workEffortId) && !(project.isTemplate === "Y" && projectSeen(project))) return false
        if (!isTask(row)) return true
        if (info.isClient) return shared.has(row.visibilityEnumId)
        const open = !["WevRestricted", "WevConfidential"].includes(row.visibilityEnumId)
        return open || !!info.allProjects || managed.has(project.workEffortId) || restricted.has(row.workEffortId)
    }
    const shownToAll = ec.resource.script("component://mr-mantle/service/mantle/work/WorkScope.js").allUsers()
    const sees = row => {
        if (hidden.has(row.workEffortId) || kept.has(row.workEffortId)) return false
        if (homeTasks.householdOf(row)) return homeTasks.allows(row)
        const project = projectOf(row)
        if (project) return inProject(row, project) || (!info.isClient && ofTheirs(row, [self]))
        const run = [row, roots.get(row.rootWorkEffortId)].some(one => one?.purposeEnumId === "WepProductionRun")
        // of no project: a system administrator is told of any, as get#RecordLinkInfo has it
        if (admin) return true
        if (!isTask(row) || run) return workSeen(row)
        return (
            shownToAll.sees(row) ||
            [row, roots.get(row.rootWorkEffortId)].some(one => ofTheirs(one, theirs)) ||
            managesUnprojected(row.organizationPartyId)
        )
    }
    return new Set(rows.filter(sees).map(row => row.workEffortId))
}
/* whether another person may put time on a work effort, by their own rule and not the caller's (the badge scan): they are on it or
 * on its project, or one of their logins sees it (seenByUser) */
function seenByPerson(partyId, workEffortId) {
    const row = partyId ? workRow(workEffortId) : null
    if (!row) return false
    if (partyId === me()) return seenByUser([row.workEffortId]).size > 0
    if ([row.workEffortId, row.rootWorkEffortId].some(id => id && worksOn(id, partyId))) return true
    return Array.from(ec.entity.find("moqui.security.UserAccount").condition("partyId", partyId).disableAuthz().list()).some(account =>
        entityLib.inLogin(
            account.userId,
            () => {
                ec.user.context.queuedActiveOrgId = ""
                ec.service.sync().name("mantle.party.PartyServices.setup#UserOrganizationInfo").disableAuthz().call()
                return seenByUser([row.workEffortId]).size > 0
            },
            () => false
        )
    )
}
/* true when the user may copy the work effort (clone#WorkEffort, clone#Project, create#ProjectTemplate): one the user sees
 * (workSeen); else RECORD_UNAVAILABLE is added and false is answered, for a missing one too. Mantle's own callers pass, as
 * above. */
function requireBase(workEffortId) {
    if (systemCall()) return true
    const row = workRow(workEffortId)
    if (row && workSeen(row)) return true
    ec.message.addError("RECORD_UNAVAILABLE: Work effort " + workEffortId + " is not available")
    return false
}
/* the items of a copied work effort that are copied with it: a restricted or confidential one, or a confidential issue's task,
 * only when the user sees it (get#TaskAccess). A template's items, and those of a call with no user, are all copied. */
function copiedItems(items) {
    const rows = Array.from(items)
    if (!rows.length || !ec.user.userId || ec.artifactExecution.authzDisabled()) return rows
    if (workRow(rows[0].rootWorkEffortId)?.isTemplate === "Y") return rows
    const info = quiet("mantle.work.ProjectServices.get#VisibleProjectInfo", {})
    const hidden = Array.from(info.hiddenItemIds || [])
    const restricted = row =>
        row.workEffortTypeEnumId === "WetTask" &&
        (info.isClient || hidden.includes(row.workEffortId) || ["WevRestricted", "WevConfidential"].includes(row.visibilityEnumId))
    return rows.filter(row => !restricted(row) || taskSeen(row.workEffortId))
}
/* stores the row of a copy (clone#WorkEffort), within the user's filters but for an event, and an item copied with the project or
 * task above it, or a household's task, which requireCopy answered for: an event's organizer may be another whose calendar the
 * user edits, and a new project is not among those the user sees until its parties are on it */
function createCopy(row) {
    const copied = !entityLib.personCall() && !!(row.rootWorkEffortId || row.parentWorkEffortId)
    const answered = copied || homeTasks.householdOf(row)
    if (row.workEffortTypeEnumId !== "WetEvent" && (!answered || row.workEffortTypeEnumId === "WetProject")) {
        row.create()
        return
    }
    const wasDisabled = ec.artifactExecution.disableAuthz()
    try {
        row.create()
    } finally {
        if (!wasDisabled) ec.artifactExecution.enableAuthz()
    }
}
/* the parties (rows of WorkEffortParty) of a work effort (baseWorkEffortId) that come with its copy (workEffortId): on a project
 * and the work in it those already on the project and those the user may put on it (mayPutOn); the others are left out. All of
 * them in a copy within the same project or of other work, and in a call with no user. On a copy of a home's task those who may
 * be on it (HouseholdTasks.js): who left the household is not. */
function copiedParties(rows, baseWorkEffortId, workEffortId) {
    const row = workRow(workEffortId)
    if (ec.user.userId && row?.workEffortTypeEnumId === "WetTask")
        rows = Array.from(rows).filter(({partyId}) => !homeTasks.partyRefusal(row, partyId))
    const project = row?.workEffortTypeEnumId === "WetProject" ? row : workRow(row?.rootWorkEffortId)
    const same = project?.workEffortId === workRow(baseWorkEffortId)?.rootWorkEffortId
    if (project?.workEffortTypeEnumId !== "WetProject" || same || !ec.user.userId || ec.artifactExecution.authzDisabled())
        return Array.from(rows)
    const {workEffortId: projectId, organizationPartyId} = project
    return Array.from(rows).filter(
        ({partyId}) => partyId === me() || isOn(projectId, partyId) || !keptOff(partyId, organizationPartyId)
    )
}
/* stores a row that copiedParties has answered for: on a household's task past the user's filters, by which a guest is on the copy
 * only once the row is there */
function createCopiedParty(row) {
    if (homeTasks.householdOf(workRow(row.workEffortId)))
        ec.resource.script("component://mr-mantle/service/mantle/work/WorkRows.js").past(() => row.create())
    else row.create()
}
/* how many of the parties now on a project are not on its copy (clone#Project, after copiedParties) */
function partiesLeftOut(baseWorkEffortId, workEffortId) {
    const partiesOf = id =>
        ec.entity
            .find("mantle.work.effort.WorkEffortParty")
            .condition("workEffortId", id)
            .conditionDate("fromDate", "thruDate", null)
            .selectField("partyId")
            .disableAuthz()
            .list()
            .map(row => row.partyId)
    const copied = new Set(partiesOf(workEffortId))
    return new Set(partiesOf(baseWorkEffortId).filter(id => !copied.has(id))).size
}
/* true when the user may make the event (p: create#Event's parameters, or what a copy will have): an event and no other kind (a
 * production run as requireRunCreate says), in a project or under other work only by one who works in it, its organizer the
 * user, an organization of theirs or no one, but for an administrator of Projects; for a request (requestId), one they see and
 * change (requireRequest) */
function requireEventCreate(p) {
    if (systemCall()) return true
    if (!requireRequest(p.requestId) || !takesMoney(p)) return false
    if (p.workEffortTypeEnumId && p.workEffortTypeEnumId !== "WetEvent")
        return refused("PERMISSION_DENIED: A work effort of another kind is made by the services of its kind")
    if (p.purposeEnumId === "WepProductionRun") return requireRunCreate(p)
    if (p.ownerPartyId && p.ownerPartyId !== me()) {
        const user = projects.scope()
        if (!user.admin && !user.orgIds.includes(p.ownerPartyId))
            return refused("PERMISSION_DENIED: An event is made by its organizer")
    }
    return [p.rootWorkEffortId, p.parentWorkEffortId].every(requireWork)
}
/* true when the user may store the work of a bulk time entry (p: store#TimeEntryWorkEffort's parameters) and its paid break: the
 * stored ones as requireWorkUpdate says, a new one as an event is made, its organizer the user when none is given */
function requireBulkWork(p) {
    if (systemCall()) return true
    const stored = [p.workEffortId, p.childWorkEffortId].map(workRow)
    if (!stored[0] && !p.ownerPartyId) p.ownerPartyId = me()
    return stored[0]
        ? stored.every(row => !row || requireWorkUpdate(row, p))
        : requireEventCreate(p) && (!stored[1] || requireWorkUpdate(stored[1], p))
}
/* true when the user may make the copy (p: the parameters of clone#WorkEffort, clone#Project or create#ProjectTemplate): of a
 * work effort they see (requireBase), of the same kind, and as a new one of that kind is made, by what the copy will have: p's
 * owner, organization, project and parent, else the base's. A copy beside its base and with its owner, or the user as the owner,
 * needs no more than the right to change the base; of a household's task it is a new one there (HouseholdTasks.js making). A kind
 * no copy is made of here (leave, a goal) is refused. */
function requireCopy(workEffortId, p) {
    if (systemCall()) return true
    if (!requireBase(workEffortId)) return false
    const base = workRow(workEffortId)
    if (!keepsKind(base, p)) return false
    if (!takesMoney(p, base)) return false
    const type = base.workEffortTypeEnumId
    const kept = ["ownerPartyId", "organizationPartyId", "rootWorkEffortId", "parentWorkEffortId", "purposeEnumId", "facilityId"]
    const copy = Object.assign({}, p, {workEffortTypeEnumId: type})
    for (const field of kept) copy[field] = p[field] || (base[field] === base.workEffortId ? null : base[field])
    if (type === "WetProject") return requireProjectCreate(copy)
    const above = [copy.rootWorkEffortId, copy.parentWorkEffortId].filter(id => id)
    if (production(base)) {
        if (isRouting(base)) return requireChange(base.workEffortId)
        return requireRunCreate(copy)
    }
    const beside =
        ["organizationPartyId", "rootWorkEffortId", "parentWorkEffortId"].every(field => !p[field] || p[field] === base[field]) &&
        (!p.ownerPartyId || [me(), base.ownerPartyId].includes(p.ownerPartyId))
    if (type === "WetTask") {
        if (!startsInFlow({...copy, statusFlowId: p.statusFlowId || base.statusFlowId})) return false
        const home = homeTasks.householdOf(base)
        // who comes with it is whom it is for
        if (home) copy.assignToPartyId = p.copyParty && homeTasks.isAssigned(base.workEffortId, me()) ? me() : null
        const atHome = home && beside ? homeTasks.making(copy, home) : null
        if (atHome) return !atHome.refusal || refused(atHome.refusal)
        const access = {workEffortId: base.workEffortId, need: "check", app: "projects"}
        if (!home && beside && quiet("mantle.work.TaskServices.get#TaskAccess", access).canUpdate) return true
        // under a project or parent the organization is theirs, as create#Task's
        return requireCreate(above.length ? Object.assign(copy, {organizationPartyId: p.organizationPartyId}) : copy)
    }
    if (type === "WetEvent" && (!beside || copy.ownerPartyId === me())) return requireEventCreate(copy)
    if (projectParts.includes(type) && workRow(copy.rootWorkEffortId)?.workEffortTypeEnumId === "WetProject")
        return above.every(requireWork)
    return requireChange(base.workEffortId)
}
;({
    requireChange,
    requireDelete,
    requireView,
    requireTask,
    requireTaskUpdate,
    requireWork,
    requireWorkUpdate,
    requireProject,
    requireContent,
    requireContentChange,
    requireRepository,
    requireMoney,
    requireRates,
    systemCall,
    requireCreate,
    making,
    forOrganization,
    create,
    createTask,
    putMakerOn,
    givesRole,
    writeStatus,
    requirePartyAdd,
    requireParty,
    changesParties,
    requireProjectParty,
    requireProjectCreate,
    requireProjectUpdate,
    requireEventCreate,
    requireBulkWork,
    requireCopy,
    managesUnprojected,
    managesProjects,
    requireRunCreate,
    requireProduct,
    copiedItems,
    createCopy,
    copiedParties,
    createCopiedParty,
    partiesLeftOut,
    requireRequest,
    seenWork,
    seenByUser,
    seenByPerson
})
