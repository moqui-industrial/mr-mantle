/* Who may change a work item through Mantle's generic task services (MR-Upgrade §6.1 and §6.14 in mr-marble's plan):
 * set#TaskStatus, update#Task, move#Task, add#TaskDependency, remove#TaskDependency, add#TaskLabel, remove#TaskLabel,
 * set#TaskRecurrence and replace#WorkEffortParty ask
 * requireChange first. A task is
 * changed by one who may update it (mantle.work.TaskServices.get#TaskAccess, by the rule of its project when it has one), a
 * project's parties by one who manages it (mantle.work.ProjectServices.get#ProjectAccess need manage); a work effort of
 * another kind (an event, a goal, a production run) is its own services' to check. The check is the person's or the app's:
 * a Mantle service beneath this one on the artifact stack (a recurring task, a checklist, a closed issue, a timer) is
 * Mantle's own work and passes, as is a call with authorization off or with no user (EntityLib.personCall). CC0 plus patent grant. */
const entityLib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
// Mantle's own work or the system's, which passes: authorization off, or no person's call (EntityLib.personCall: no user, or
// a Mantle service beneath)
const systemCall = () => ec.artifactExecution.authzDisabled() || !entityLib.personCall()
/* true when the user may change the work effort; else an error is added and false is answered */
function requireChange(workEffortId) {
    if (!workEffortId || systemCall()) return true
    const row = ec.entity
        .find("mantle.work.effort.WorkEffort")
        .condition("workEffortId", String(workEffortId))
        .disableAuthz()
        .one()
    if (!row) return true
    if (row.workEffortTypeEnumId === "WetTask") {
        ec.service
            .sync()
            .name("mantle.work.TaskServices.get#TaskAccess")
            .parameters({workEffortId: row.workEffortId, need: "update", app: "projects"})
            .call()
    } else if (row.workEffortTypeEnumId === "WetProject") {
        ec.service
            .sync()
            .name("mantle.work.ProjectServices.get#ProjectAccess")
            .parameters({workEffortId: row.workEffortId, need: "manage"})
            .call()
    }
    return !ec.message.hasError()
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
    ec.message.addError(ec.resource.expand("Task ${workEffortId} is not available", "", {workEffortId}))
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
    const user = projects.scope()
    if (onIt || user.all || (user.selection && user.selection === row.organizationPartyId)) return true
    ec.message.addError("PERMISSION_DENIED: You may not change event " + row.workEffortId)
    return false
}
;({requireChange, requireView, requireMoney, requireCreate, requirePartyAdd, managesUnprojected})
