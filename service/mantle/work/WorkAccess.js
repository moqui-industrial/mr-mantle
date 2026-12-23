/* Who may change a work effort through Mantle's generic work services (MR-Upgrade §6.1 and §6.14 in mr-marble's plan). The task
 * services (TaskServices.xml: update#Task, set#TaskStatus, move#Task, the dependencies, labels, ranks, plan items and the repeat
 * rule) ask requireTask: a task, by one who may update it (mantle.work.TaskServices.get#TaskAccess, by the rule of its project
 * when it has one). The services for any kind (update# and delete#WorkEffort, add#WorkEffortProduct, set#TaskDates, a plan
 * item's changes) ask requireChange, which has a rule for each kind and refuses a kind that has none; the parties of a work
 * effort are requirePartyAdd's, its files requireContent's and requireContentChange's, a project's plan and repositories
 * requireProject's and requireRepository's. The check is the person's or the app's:
 * a Mantle service beneath this one on the artifact stack (a recurring task, a checklist, a closed issue, a timer) is
 * Mantle's own work and passes, as is a call with authorization off or with no user (EntityLib.personCall). CC0 plus patent grant. */
const entityLib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
// Mantle's own work or the system's, which passes: authorization off, or no person's call (EntityLib.personCall: no user, or
// a Mantle service beneath)
const systemCall = () => ec.artifactExecution.authzDisabled() || !entityLib.personCall()
const workRow = workEffortId =>
    ec.entity.find("mantle.work.effort.WorkEffort").condition("workEffortId", String(workEffortId)).disableAuthz().one()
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
const taskChange = workEffortId =>
    asked("mantle.work.TaskServices.get#TaskAccess", {workEffortId, need: "update", app: "projects"})
const projectNeed = (workEffortId, need) => asked("mantle.work.ProjectServices.get#ProjectAccess", {workEffortId, need})
/* each of these answers true when the user may, else adds an error and answers false */
/* a task the user may update; a work effort of another kind is no task, and is refused as one that is not there */
function requireTask(workEffortId) {
    return !workEffortId || systemCall() || taskChange(String(workEffortId))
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
function requireChange(workEffortId) {
    if (!workEffortId || systemCall()) return true
    const row = workRow(workEffortId)
    if (!row) return notAvailable(workEffortId)
    const kind = row.workEffortTypeEnumId
    if (kind === "WetTask") return taskChange(row.workEffortId)
    if (kind === "WetProject") return projectNeed(row.workEffortId, "manage")
    if (row.purposeEnumId === "WepProductionRun") return ownsRun(row) || notAvailable(row.workEffortId)
    const root = row.rootWorkEffortId ? workRow(row.rootWorkEffortId) : null
    if (root?.workEffortTypeEnumId === "WetProject" && projectParts.includes(kind)) return projectNeed(root.workEffortId, "update")
    if (kind === "WetEvent") {
        const event = quiet("mantle.work.EventServices.check#EventAccess", {workEffortId: row.workEffortId})
        if (event.canEdit || (!event.managedBy && administers(row))) return true
        return asked("mantle.work.EventServices.check#EventAccess", {workEffortId: row.workEffortId, permission: "edit"})
    }
    return refused("PERMISSION_DENIED: Work effort " + row.workEffortId + " is changed by the services of its kind")
}
/* a work effort (row) changed field by field (update#WorkEffort): one the user may change, which keeps its kind, and goes only
 * into a project or under a parent they may change too */
function requireWorkUpdate(row, p) {
    if (systemCall()) return true
    if (!requireChange(row.workEffortId)) return false
    if (p.workEffortTypeEnumId && p.workEffortTypeEnumId !== row.workEffortTypeEnumId)
        return refused("PERMISSION_DENIED: Work effort " + row.workEffortId + " keeps its kind")
    return ["rootWorkEffortId", "parentWorkEffortId"].every(
        field => !p[field] || p[field] === row[field] || p[field] === row.workEffortId || requireChange(p[field])
    )
}
/* an administrator of Projects, for every organization or the one selected (ProjectScope.js) */
function administers(row) {
    const user = projects.scope()
    return user.all || (!!user.selection && user.selection === row.organizationPartyId)
}
/* a production run of one of the user's organizations, in one of their facilities or in none (an older one with no owner is its
 * facility's), as Marble's run screens find them */
function ownsRun(run) {
    const facilities = ec.resource.script("component://mr-mantle/service/mantle/facility/FacilityScope.js")
    const user = facilities.scope()
    if (user.allOrganizations) return true
    const owner = run.organizationPartyId || run.ownerPartyId
    return (!owner || facilities.owns(user, owner)) && (run.facilityId ? facilities.ownsFacility(user, run.facilityId) : !!owner)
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
    if (["WepRouting", "WepRoutingTask"].includes(workRow(workEffortId)?.purposeEnumId))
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
/* true when the user manages money (ProjectBillingServices.check#Money: TIME_ENTRY_RATE or ADMIN, never a client), for a
 * client billing rate or a contractor's worker rate (humanres.RateServices create#RateAmount, update#RateAmount; an employee's
 * pay rate is PAYROLL_EDIT's there); else an error is added and false is answered. Mantle's own callers pass, as above. */
function requireMoney() {
    if (systemCall()) return true
    ec.service.sync().name("mantle.work.ProjectBillingServices.check#Money").call()
    return !ec.message.hasError()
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
/* the projects rule for a work item of no project, by its organization (organizationPartyId) else its owner: every
 * organization's (allOrganizations), or PROJECT_MANAGE (never a client contact) when that is one of the user's organizations,
 * or none (get#TaskAccess's rule) */
function managesUnprojected(ownerPartyId, organizationPartyId) {
    if (ec.user.hasPermission("PROJECT_CLIENT")) return false
    const user = projects.scope()
    if (user.all) return true
    if (!user.admin && !ec.user.hasPermission("PROJECT_MANAGE")) return false
    const owner =
        !organizationPartyId && ownerPartyId
            ? ec.entity.find("mantle.party.Party").condition("partyId", String(ownerPartyId)).disableAuthz().one()
            : null
    const taskOrgs = organizationPartyId
        ? [String(organizationPartyId)]
        : !owner
          ? []
          : owner.partyTypeEnumId === "PtyOrganization"
            ? [owner.partyId]
            : orgsOf(owner.partyId)
    return !taskOrgs.length || taskOrgs.some(id => user.orgIds.includes(id))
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
/* true when the user may create the task (p: create#Task's or create#SimpleTask's parameters); else an error is added and
 * false is answered. A task in an organization (taskOrganization) only of one of the user's organizations, but for
 * allOrganizations.
 * In a project, one who works in it (get#ProjectAccess update: a member or one who manages it, never a client contact,
 * never in a closed project; BOSS Projects' quick add asks the same); of no project, a personal task (the user its owner or
 * its assignee), or ADMIN or PROJECT_MANAGE in its organization (managesUnprojected); under a parent, a task the user may
 * change (get#TaskAccess, the projects or the Commons rule). */
function requireCreate(p) {
    if (systemCall()) return true
    const refuse = message => {
        ec.message.addError("PERMISSION_DENIED: " + message)
        return false
    }
    const organization = taskOrganization(p)
    const user = projects.scope()
    if (organization && !user.all && !user.orgIds.includes(organization))
        return refuse("A task of organization " + organization + " is made by one who works for it")
    if (p.parentWorkEffortId) {
        const access = app =>
            quiet("mantle.work.TaskServices.get#TaskAccess", {workEffortId: p.parentWorkEffortId, need: "check", app})
        if (!access("projects").canUpdate && !access("commons").canUpdate)
            return refuse("You may not add a task under " + p.parentWorkEffortId)
    }
    if (p.rootWorkEffortId) {
        const project = quiet("mantle.work.ProjectServices.get#ProjectAccess", {workEffortId: p.rootWorkEffortId, need: "none"})
        if (project.canUpdate) return true
        // a closed project's work is read only, as get#TaskAccess answers it (PROJECT_CLOSED)
        if (project.canView && project.project?.statusId === "WeClosed") {
            ec.message.addError("PROJECT_CLOSED: The project is closed; reopen it before changing its work or plan")
            return false
        }
        return refuse("You may not add a task to project " + p.rootWorkEffortId)
    }
    const self = me()
    if (
        (!!self && (p.ownerPartyId === self || p.assignToPartyId === self)) ||
        managesUnprojected(p.ownerPartyId, p.organizationPartyId)
    )
        return true
    return refuse("A task of no project is made by its owner or assignee, or by one who manages projects")
}
/* true when the user may add the party (p: add#WorkEffortParty's parameters); else an error is added and false is answered */
function requirePartyAdd(p) {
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
    if (row.workEffortTypeEnumId !== "WetTask") return requireOtherKind(row)
    const access = app => quiet("mantle.work.TaskServices.get#TaskAccess", {workEffortId: row.workEffortId, need: "check", app})
    if (access("projects").canUpdate || access("commons").canUpdate) return true
    ec.message.addError("PERMISSION_DENIED: You may not change task " + row.workEffortId)
    return false
}
/* true when the user may add the party (p: add#WorkEffortParty's or replace#WorkEffortParty's parameters) as requirePartyAdd says,
 * and, on a project, one they reach (PartyReach.js) who works for no organization or in their own group of them
 * (ProjectPeople.js mayPutOn) */
function requireParty(p) {
    if (!p.workEffortId || systemCall()) return true
    if (!requirePartyAdd(p)) return false
    const row = workRow(p.workEffortId)
    return row?.workEffortTypeEnumId !== "WetProject" || mayPutOn(p.newPartyId || p.partyId, row.organizationPartyId)
}
function mayPutOn(partyId, organizationPartyId) {
    const script = name => ec.resource.script("component://mr-mantle/service/mantle/" + name)
    if (!Array.from(script("party/PartyReach.js").visibleParties([partyId], true)).includes(String(partyId)))
        return refused("PARTY_UNAVAILABLE: Choose an available party")
    if (projects.scope().all || script("work/ProjectPeople.js").mayPutOn(partyId, me(), organizationPartyId)) return true
    return refused("PARTY_UNAVAILABLE: " + partyId + " works for another organization, whose own people put them on a project")
}
/* true when the user may make the project (p: create#Project's parameters); else an error is added and false is answered: one who
 * manages projects (ADMIN's scope or PROJECT_MANAGE, never a client contact), a project and no other kind, owned by and with the
 * vendor of the user's own organizations (or a party that is none of them), under a project or parent the user may change, with
 * parties the user may put on a project. */
function requireProjectCreate(p) {
    if (systemCall()) return true
    const user = projects.scope()
    if (ec.user.hasPermission("PROJECT_CLIENT") || !(user.admin || ec.user.hasPermission("PROJECT_MANAGE")))
        return refused("PERMISSION_DENIED: A project is made by one who manages projects")
    if (p.workEffortTypeEnumId && p.workEffortTypeEnumId !== "WetProject")
        return refused("PERMISSION_DENIED: A work effort of another kind is made by the services of its kind")
    const {internal} = ec.resource.script("component://mr-mantle/service/mantle/OrganizationScope.js")
    const {userOrgIds} = ec.resource.script("component://mr-mantle/service/mantle/Access.js").organizations()
    const theirs = user.orgIds.concat(Array.from(userOrgIds || []))
    const owners = [p.ownerPartyId, p.vendorPartyId].filter(id => id)
    const other = owners.find(id => internal(id) && !user.all && !theirs.includes(String(id)))
    if (other) return refused("PERMISSION_DENIED: A project of organization " + other + " is made by one who works for it")
    const above = [p.rootWorkEffortId, p.parentWorkEffortId].filter(id => id && id !== p.workEffortId)
    if (!above.every(id => requireChange(id))) return false
    const organizationPartyId = owners.find(id => internal(id)) || null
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
 * (get#ProjectAccess update); an event of no project by its owner, a party already on it or ADMIN; another kind, whose own
 * services say who changes it, by one who sees it. A watcher follows a task (CommunicationServices.follow#Record), not as one of its parties, which
 * would read as entitlement (get#VisibleProjectInfo, a checklist's task party). */
function requireOtherKind(row) {
    const root = row.rootWorkEffortId
        ? ec.entity.find("mantle.work.effort.WorkEffort").condition("workEffortId", row.rootWorkEffortId).disableAuthz().one()
        : null
    if (root?.workEffortTypeEnumId === "WetProject") {
        const project = quiet("mantle.work.ProjectServices.get#ProjectAccess", {workEffortId: root.workEffortId, need: "none"})
        if (project.canUpdate) return true
        ec.message.addError("PERMISSION_DENIED: You may not change project " + root.workEffortId + "'s work")
        return false
    }
    if (row.workEffortTypeEnumId !== "WetEvent") {
        const scope = ec.resource.script("component://mr-mantle/service/mantle/search/SearchScope.js")
        if (scope.recordSeen("MantleTask", row.workEffortId)) return true
        ec.message.addError("RECORD_UNAVAILABLE: Work effort " + row.workEffortId + " is not available")
        return false
    }
    const self = me()
    const onIt =
        !!self &&
        (row.ownerPartyId === self ||
            ec.entity
                .find("mantle.work.effort.WorkEffortParty")
                .condition({workEffortId: row.workEffortId, partyId: self})
                .conditionDate("fromDate", "thruDate", null)
                .disableAuthz()
                .count() > 0)
    if (onIt || administers(row)) return true
    ec.message.addError("PERMISSION_DENIED: You may not change event " + row.workEffortId)
    return false
}
;({
    requireChange,
    requireTask,
    requireWorkUpdate,
    requireProject,
    requireContent,
    requireContentChange,
    requireRepository,
    requireMoney,
    requireCreate,
    requirePartyAdd,
    requireParty,
    requireProjectCreate,
    managesUnprojected
})
