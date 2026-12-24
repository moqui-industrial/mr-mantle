// The rules of a work item (WorkItems.js) that its status flow gives. The flow of an item is its own (statusFlowId), else its
// project's, else Default; it holds for every change of the status, whoever makes it and on whatever way: Work.eecas.xml asks
// guard at each write, and the services ask refusal first, for an answer in place of an error. A write with no user passes the
// guard (a data load, a job); a job's services ask as a person's do.
//
// A flow holds for work items alone: the framework lets other work (a project, a run, a work order) make a move that any flow
// has. What an item's flow is, and its project, are read past the user's filters: a rule holds though its user sees neither.
const {find, one, blank, statusText} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {denied} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {WORK, DONE, itemOf} = ec.resource.script("component://mr-mantle/service/mantle/work/WorkItems.js")
const ASKED = "WorkRules|asked"
const statusItem = statusId => find("moqui.basic.StatusItem", {statusId}).useCache(true).one()
const sequence = statusId => Number(String(statusItem(statusId)?.sequenceNum ?? 999))
const inOrder = (left, right) => sequence(left) - sequence(right)

// The flow of a task, a row or a map with its statusFlowId and rootWorkEffortId.
const flowOf = task =>
    task.statusFlowId ||
    (task.rootWorkEffortId && one(WORK, {workEffortId: task.rootWorkEffortId})?.statusFlowId) ||
    "Default"
const movesOf = statusFlowId =>
    Array.from(find("moqui.basic.StatusFlowTransition", {statusFlowId}).useCache(true).list()).filter(
        move => statusItem(move.statusId)?.statusTypeId === "WorkEffort" && statusItem(move.toStatusId)?.statusTypeId === "WorkEffort"
    )
// The work statuses of a flow, in order: Default has the moves of every type of status.
const statusesOf = statusFlowId =>
    Array.from(new Set(movesOf(statusFlowId).flatMap(move => [move.statusId, move.toStatusId]))).sort(inOrder)
// The moves of a flow from a status that the user may make, {toStatusId, transitionName}, in the order of the statuses they go to:
// one with a permission only its holder makes. From a status that the flow has not (its project's flow was changed) an item goes
// to any of the flow's open ones, so it is not stuck.
function movesFrom(statusFlowId, statusId) {
    if (!blank(statusId) && !statusesOf(statusFlowId).includes(statusId))
        return statusesOf(statusFlowId)
            .filter(toStatusId => !DONE.includes(toStatusId))
            .map(toStatusId => ({toStatusId, transitionName: null}))
    return movesOf(statusFlowId)
        .filter(move => move.statusId === statusId && (!move.userPermissionId || ec.user.hasPermission(move.userPermissionId)))
        .sort((left, right) => inOrder(left.toStatusId, right.toStatusId))
        .map(({toStatusId, transitionName}) => ({toStatusId, transitionName: transitionName || null}))
}
const mayMove = (task, toStatusId) => movesFrom(flowOf(task), task.statusId).some(move => move.toStatusId === toStatusId)
// The framework's message for a move that a status flow has not.
function notAllowed(statusId, toStatusId) {
    const localized = ec.l10n.localize("StatusFlowTransitionNotFoundTemplate")
    const template =
        localized && localized !== "StatusFlowTransitionNotFoundTemplate"
            ? localized
            : "Status change not allowed from ${lookedUpStatusName || lookedUpStatusId} to ${parameterStatusName || parameterStatusId}"
    return ec.resource.expand(template, "", {
        fullEntityName: "Work Effort",
        lookedUpStatusId: statusId,
        lookedUpStatusName: statusText(statusId),
        parameterStatusId: toStatusId,
        parameterStatusName: statusText(toStatusId)
    })
}
const changes = (task, toStatusId) => !blank(toStatusId) && !blank(task.statusId) && task.statusId !== toStatusId
// Why a task, a row as it is stored, may not go to a status; null when it may, and for work that is no work item.
const refusal = (task, toStatusId) =>
    !changes(task, toStatusId) || mayMove(task, toStatusId) || !itemOf(task.workEffortId)
        ? null
        : notAllowed(task.statusId, toStatusId)
// The same of a task by its id, null within asked: for a service that changes more than the status.
function refusalOf(workEffortId, toStatusId) {
    if (blank(toStatusId) || isAsked(workEffortId, toStatusId)) return null
    const task = one(WORK, {workEffortId})
    return task ? refusal(task, toStatusId) : null
}

// ---- a service that has asked for a move, so the writes beneath it do not ask again ----
const isAsked = (workEffortId, toStatusId) => ec.context.sharedMap[ASKED] === workEffortId + ">" + toStatusId
function asked(workEffortId, toStatusId, body) {
    const before = ec.context.sharedMap[ASKED] ?? null
    ec.context.sharedMap[ASKED] = workEffortId + ">" + toStatusId
    try {
        return body()
    } finally {
        ec.context.sharedMap[ASKED] = before
    }
}
// Refuses a write of a status that the item's flow has no move to. original is the row as it was: a flow or a project given with
// the status does not allow it.
function guard(workEffortId, original, toStatusId) {
    if (!ec.user.userId || isAsked(workEffortId, toStatusId)) return
    const message = refusal(original, toStatusId)
    if (message) denied("STATUS_FLOW", message)
}

;({flowOf, statusesOf, movesFrom, notAllowed, refusal, refusalOf, asked, guard})
