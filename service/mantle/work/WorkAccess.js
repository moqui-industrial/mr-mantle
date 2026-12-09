/* Who may change a work item through Mantle's generic task services (MR-Upgrade §6.1 and §6.14 in mr-marble's plan):
 * set#TaskStatus, update#Task, move#Task, add#TaskDependency, remove#TaskDependency and replace#WorkEffortParty ask
 * requireChange first. A task is
 * changed by one who may update it (mantle.work.TaskServices.get#TaskAccess, by the rule of its project when it has one), a
 * project's parties by one who manages it (mantle.work.ProjectServices.get#ProjectAccess need manage); a work effort of
 * another kind (an event, a goal, a production run) is its own services' to check. The check is the person's or the app's:
 * a Mantle service beneath this one on the artifact stack (a recurring task, a checklist, a closed issue, a timer) is
 * Mantle's own work and passes, as is a call with authorization off or with no user (PostingGuard.requirePostedEdit is the
 * model). CC0 plus patent grant. */
function mantleCaller() {
    const beneath = Array.from(ec.artifactExecution.getStackArray() || [])
        .filter(frame => frame.typeEnumId === "AT_SERVICE")
        .slice(1)
    return beneath.some(frame => String(frame.name).startsWith("mantle."))
}
/* true when the user may change the work effort; else an error is added and false is answered */
function requireChange(workEffortId) {
    if (!workEffortId || !ec.user.userId || ec.artifactExecution.authzDisabled() || mantleCaller()) return true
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
/* true when the user manages money (ProjectBillingServices.check#Money: TIME_ENTRY_RATE or ADMIN, never a client), for a
 * client billing rate or a contractor's worker rate (humanres.RateServices create#RateAmount, update#RateAmount; an employee's
 * pay rate is PAYROLL_EDIT's there); else an error is added and false is answered. Mantle's own callers pass, as above. */
function requireMoney() {
    if (!ec.user.userId || ec.artifactExecution.authzDisabled() || mantleCaller()) return true
    ec.service.sync().name("mantle.work.ProjectBillingServices.check#Money").call()
    return !ec.message.hasError()
}
/* A new task (create#Task) or a party added to a work item (add#WorkEffortParty), checked by either rule (mr-marble
 * plan/MR-Upgrade.md §11, the user's decision of Dec 9): the projects rule (ADMIN, or PROJECT_MANAGE in the organization of
 * a task of no project; in a project, one who works in it: get#ProjectAccess update, as get#TaskAccess app projects) or BOSS
 * Commons' rule (the task's owner or an assignee: get#TaskAccess app commons). A new task owned by or assigned to the user
 * passes by the Commons rule, in a project the user sees; a viewer of a task may add themself as its Watcher. A project's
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
/* the projects rule for a work item of no project, by its owner: ADMIN, or PROJECT_MANAGE (never a client contact) when the
 * owner is of one of the user's organizations, or of none (get#TaskAccess's rule) */
function managesUnprojected(ownerPartyId) {
    if (ec.user.hasPermission("PROJECT_CLIENT")) return false
    if (ec.user.isInGroup("ADMIN")) return true
    if (!ec.user.hasPermission("PROJECT_MANAGE")) return false
    const owner = ownerPartyId
        ? ec.entity.find("mantle.party.Party").condition("partyId", String(ownerPartyId)).disableAuthz().one()
        : null
    const taskOrgs = !owner ? [] : owner.partyTypeEnumId === "PtyOrganization" ? [owner.partyId] : orgsOf(owner.partyId)
    const userOrgs = orgsOf(me())
    return !taskOrgs.length || taskOrgs.some(id => userOrgs.includes(id))
}
/* true when the user may create the task (p: create#Task's parameters); else an error is added and false is answered */
function requireCreate(p) {
    if (!ec.user.userId || ec.artifactExecution.authzDisabled() || mantleCaller()) return true
    const self = me()
    const own = !!self && (p.ownerPartyId === self || p.assignToPartyId === self)
    if (p.rootWorkEffortId) {
        const project = quiet("mantle.work.ProjectServices.get#ProjectAccess", {workEffortId: p.rootWorkEffortId, need: "none"})
        if (project.canUpdate || (own && project.canView)) return true
        ec.message.addError("PERMISSION_DENIED: You may not add a task to project " + p.rootWorkEffortId)
        return false
    }
    if (own || managesUnprojected(p.ownerPartyId)) return true
    ec.message.addError(
        "PERMISSION_DENIED: A task of no project is made by its owner or assignee, or by one who manages projects"
    )
    return false
}
/* true when the user may add the party (p: add#WorkEffortParty's parameters); else an error is added and false is answered */
function requirePartyAdd(p) {
    if (!p.workEffortId || !ec.user.userId || ec.artifactExecution.authzDisabled() || mantleCaller()) return true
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
    if (row.workEffortTypeEnumId !== "WetTask") return true
    const access = app => quiet("mantle.work.TaskServices.get#TaskAccess", {workEffortId: row.workEffortId, need: "check", app})
    const projects = access("projects")
    if (projects.canUpdate) return true
    const commons = access("commons")
    if (commons.canUpdate) return true
    if (p.roleTypeId === "Watcher" && p.partyId && p.partyId === me() && (projects.visible || commons.visible)) return true
    ec.message.addError("PERMISSION_DENIED: You may not change task " + row.workEffortId)
    return false
}
;({mantleCaller, requireChange, requireMoney, requireCreate, requirePartyAdd})
