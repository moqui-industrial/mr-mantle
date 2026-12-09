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
            .parameters({workEffortId: row.workEffortId, need: "update", app: row.rootWorkEffortId ? "projects" : "commons"})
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
;({mantleCaller, requireChange, requireMoney})
