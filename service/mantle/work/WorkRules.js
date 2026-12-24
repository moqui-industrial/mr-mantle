// The rules of a work item (WorkItems.js) that its status flow gives, whoever changes the item and on whatever way: Work.eecas.xml
// asks guard at each write of a status, and the services ask refusal first, for an answer in place of an error. A write with no user
// passes the guard (a data load, a job); a job's services ask as a person's do.
//
// The flow of an item is its own (statusFlowId), else that of its type in its project (WorkTypeFlow), else its project's, else
// Default. A move is one of the flow, from where the item is. One with roles (WorkFlowMoveRole) is made by who has one of them on the
// project or on the item, by a manager of the project and by an administrator of Projects: nobody passes the flow, managers pass
// the roles.
//
// A flow holds for work items alone. The framework lets other work (a project, a run, a work order) make a move that any flow has;
// one that only the projects' own flows have (WorkFlow) is no move of it, but for a record that names the flow.
//
// What decides is read past the user's filters: a rule holds though its user sees neither the project nor the flow. Not inert: who
// the user is counts at each call.
const {find, one, blank, statusText} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {active, denied, inLogin} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {WORK, DONE, itemOf, ownAccess} = ec.resource.script("component://mr-mantle/service/mantle/work/WorkItems.js")
const ASKED = "WorkRules|asked"
const GROUP = "WorkRules|group"
const NOBODY = "_NA_"
const MOVE = "moqui.basic.StatusFlowTransition"
const ON_PROJECT = "WrrProject"
const L = (text, values) => ec.resource.expand(text, "", values || {})
const cached = (entity, fields) => Array.from(find(entity, fields).useCache(true).list())
const statusItem = statusId => find("moqui.basic.StatusItem", {statusId}).useCache(true).one()
const sequence = statusId => Number(String(statusItem(statusId)?.sequenceNum ?? 999))
const inOrder = (left, right) => sequence(left) - sequence(right)

// ---- the flow ----
const typeFlow = (workEffortId, purposeEnumId) =>
    purposeEnumId ? find("mantle.work.effort.WorkTypeFlow", {workEffortId, purposeEnumId}).useCache(true).one()?.statusFlowId : null
// The flow of a task: a row, or a map with its statusFlowId, rootWorkEffortId and purposeEnumId.
const flowOf = task =>
    task.statusFlowId ||
    (task.rootWorkEffortId && (typeFlow(task.rootWorkEffortId, task.purposeEnumId) || projectFlow(task.rootWorkEffortId))) ||
    "Default"
const projectFlow = projectId => {
    const group = groupOf(projectId)
    return group ? group.flows[projectId] : one(WORK, {workEffortId: projectId})?.statusFlowId
}
// The flows a project may take, {statusFlowId, description}: Default and the projects' own that have not ended, with those given that
// a project or a type of it has now.
function choices(...current) {
    const own = cached("mantle.work.effort.WorkFlow", {}).filter(row => active(row))
    const all = Array.from(new Set(["Default", ...own.map(row => row.statusFlowId), ...current.filter(id => !blank(id))]))
    return all
        .map(statusFlowId => ({statusFlowId, description: one("moqui.basic.StatusFlow", {statusFlowId})?.description || statusFlowId}))
        .sort(
            (left, right) =>
                (right.statusFlowId === "Default") - (left.statusFlowId === "Default") || left.description.localeCompare(right.description)
        )
}
// The one flow that the items of projects have, or _NA_ when they may be of several: for what is shown of many items at once.
function flowOfAll(projectIds) {
    const ids = Array.from(projectIds || []).filter(id => !blank(id))
    if (ids.length !== 1 || find("mantle.work.effort.WorkTypeFlow", {workEffortId: ids[0]}).count() > 0) return "_NA_"
    return flowOf({rootWorkEffortId: ids[0]})
}
const isChoice = (statusFlowId, current) => choices(current).some(flow => flow.statusFlowId === statusFlowId)
// How many open items of a project are in a status that their flow has not.
function strandedCount(projectId) {
    const flows = new Map()
    const has = (purposeEnumId, statusId) => {
        if (!flows.has(purposeEnumId)) flows.set(purposeEnumId, statusesOf(flowOf({rootWorkEffortId: projectId, purposeEnumId})))
        return flows.get(purposeEnumId).includes(statusId)
    }
    return Array.from(
        find(WORK, {rootWorkEffortId: projectId, workEffortTypeEnumId: "WetTask", statusFlowId: null})
            .condition("statusId", "not-in", DONE)
            .selectField("purposeEnumId,statusId")
            .list()
    ).filter(row => !has(row.purposeEnumId, row.statusId)).length
}
const isWorkFlow = statusFlowId => cached("mantle.work.effort.WorkFlow", {statusFlowId}).length > 0
const movesOf = statusFlowId =>
    cached(MOVE, {statusFlowId}).filter(
        move => statusItem(move.statusId)?.statusTypeId === "WorkEffort" && statusItem(move.toStatusId)?.statusTypeId === "WorkEffort"
    )
// The work statuses of a flow, in order: Default has the moves of every type of status.
const statusesOf = statusFlowId =>
    Array.from(new Set(movesOf(statusFlowId).flatMap(move => [move.statusId, move.toStatusId]))).sort(inOrder)
// The statuses that a person makes an item in, of a flow, in order: those marked as its first (StatusFlowItem.isInitial), else its open
// ones.
function firstStatuses(statusFlowId) {
    const open = statusesOf(statusFlowId).filter(statusId => !DONE.includes(statusId))
    const marked = cached("moqui.basic.StatusFlowItem", {statusFlowId, isInitial: "Y"}).map(row => row.statusId)
    const first = open.filter(statusId => marked.includes(statusId))
    return first.length ? first : open
}
// The status of a new item that is given none: In Planning where the flow starts there, else the first of its first ones. fields as
// flowOf takes them.
function firstStatus(fields) {
    const first = firstStatuses(flowOf(fields))
    return first.includes("WeInPlanning") || !first.length ? "WeInPlanning" : first[0]
}
// The moves of a flow from a status, {toStatusId, transitionName}, in the order of the statuses they go to; one with a permission for
// its holder alone. From a status that the flow has not (its project's flow was changed) an item goes to any of the flow's open
// ones, so it is not stuck.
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

// ---- who makes a move ----
// The roles of a move, {roleOfEnumId, roleTypeId}; none when whoever may change the item makes it.
const moveRoles = (statusFlowId, statusId, toStatusId) =>
    cached("mantle.work.effort.WorkFlowMoveRole", {statusFlowId}).filter(
        row => row.statusId === statusId && row.toStatusId === toStatusId
    )
const partiesOn = (workEffortIds, partyIds) =>
    partyIds.length && workEffortIds.length
        ? Array.from(
              find(WORK + "Party")
                  .condition("workEffortId", "in", workEffortIds)
                  .condition("partyId", "in", partyIds)
                  .conditionDate("fromDate", "thruDate", null)
                  .list()
          )
              .filter(row => !["WeptDeclined", "WeptUnassigned"].includes(row.statusId))
              .map(({workEffortId, partyId, roleTypeId}) => ({workEffortId, partyId, roleTypeId}))
        : []
const rolesOn = (workEffortId, partyIds) =>
    (groupOf(workEffortId)?.parties || partiesOn(workEffortId ? [workEffortId] : [], partyIds))
        .filter(row => row.workEffortId === workEffortId && partyIds.includes(row.partyId))
        .map(row => row.roleTypeId)
const teamsOf = partyId =>
    ec.context.sharedMap[GROUP]?.teams ||
    Array.from(
        find("mantle.party.PartyRelationship", {fromPartyId: partyId, relationshipTypeEnumId: "PrtMember"})
            .conditionDate("fromDate", "thruDate", null)
            .list(),
        row => row.toPartyId
    )
// Runs body, a change of the tasks of workEffortIds, and of the projects named, one after the other: the flows of their projects and what the user holds on them
// all are read at the first question, once, as they are then.
function together(workEffortIds, body) {
    const before = ec.context.sharedMap[GROUP] ?? null
    ec.context.sharedMap[GROUP] = {ids: Array.from(workEffortIds, String), userId: ec.user.userId}
    try {
        return body()
    } finally {
        ec.context.sharedMap[GROUP] = before
    }
}
// What together has read, when the task or project is one of its; else null.
function groupOf(workEffortId) {
    let group = ec.context.sharedMap[GROUP]
    if (!group || !workEffortId || group.userId !== ec.user.userId) return null
    if (!group.parties) {
        const read = ids =>
            ids.length
                ? Array.from(find(WORK).condition("workEffortId", "in", ids).selectField("workEffortId,rootWorkEffortId,statusFlowId").list())
                : []
        const rows = read(group.ids)
        const roots = new Set(rows.map(row => row.rootWorkEffortId).filter(id => id && !group.ids.includes(id)))
        const flows = Object.fromEntries(rows.concat(read(Array.from(roots))).map(row => [row.workEffortId, row.statusFlowId || null]))
        const partyId = ec.user.userAccount?.partyId
        const teams = partyId ? teamsOf(partyId) : []
        const ids = Object.keys(flows)
        group = {...group, ids, flows, teams, parties: partyId ? partiesOn(ids, [partyId, ...teams]) : []}
        ec.context.sharedMap[GROUP] = group
    }
    return group.ids.includes(workEffortId) ? group : null
}
// Whether the user manages the projects' work: an administrator of Projects, a manager of the project, or one who manages projects
// and sees it.
function manages(projectId) {
    const info = ec.service.sync().name("mantle.work.ProjectServices.get#VisibleProjectInfo").disableAuthz().call() || {}
    if (info.isClient) return false
    const among = ids => !!projectId && Array.from(ids || []).includes(projectId)
    return (
        !!info.allProjects ||
        among(info.managedProjectIds) ||
        (among(info.visibleProjectIds) && ec.user.hasPermission("PROJECT_MANAGE"))
    )
}
// Whether the user holds a role on a task, or on its project: (role) => true or false, what decides it read once. Who makes a task
// (one with no id yet) is its reporter.
function rolesOf(task) {
    const partyId = ec.user.userAccount?.partyId
    const read = {}
    const once = (name, get) => read[name] ?? (read[name] = get())
    const own = partyId ? [partyId] : []
    const project = () =>
        once("project", () => new Set(rolesOn(task.rootWorkEffortId, own).filter(roleTypeId => roleTypeId !== "OrgTeam")))
    const team = () => once("team", () => partyId && rolesOn(task.rootWorkEffortId, teamsOf(partyId)).includes("OrgTeam"))
    const item = () =>
        once("item", () => new Set((task.workEffortId ? rolesOn(task.workEffortId, own) : ["Reporter"]).concat(partyId && task.ownerPartyId === partyId ? ["Owner"] : [])))
    return ({roleOfEnumId, roleTypeId}) =>
        roleOfEnumId === ON_PROJECT
            ? project().has(roleTypeId) || (roleTypeId === "OrgTeam" && team())
            : item().has(roleTypeId)
}
// The same for the moves of a task: (roles) => whether one of them is the user's, or needs none, or the user manages the project. A
// call with no user holds every role.
function holderOf(task) {
    const holds = rolesOf(task)
    let managing
    return roles =>
        !roles.length || !ec.user.userId || roles.some(holds) || (managing ?? (managing = manages(task.rootWorkEffortId)))
}
// The moves the user may make of a task from where it is, {toStatusId, transitionName}.
function movesOfUser(task) {
    const statusFlowId = flowOf(task)
    const holds = holderOf(task)
    return movesFrom(statusFlowId, task.statusId).filter(({toStatusId}) => holds(moveRoles(statusFlowId, task.statusId, toStatusId)))
}
const mayMove = (task, toStatusId) => movesOfUser(task).some(move => move.toStatusId === toStatusId)
// The same for the account that a git event comes from: actorUserId, _NA_ for one that is not known, who has no role; none for the
// current user.
function mayMoveAs(task, toStatusId, actorUserId) {
    if (!actorUserId || actorUserId === ec.user.userId) return mayMove(task, toStatusId)
    const statusFlowId = flowOf(task)
    if (!movesFrom(statusFlowId, task.statusId).some(move => move.toStatusId === toStatusId)) return false
    if (!moveRoles(statusFlowId, task.statusId, toStatusId).length) return true
    return actorUserId !== NOBODY && inLogin(actorUserId, () => mayMove(task, toStatusId), () => false)
}

// ---- why a move is not made ----
// The framework's message for a move that a status flow has not.
function notAllowed(statusId, toStatusId) {
    const localized = ec.l10n.localize("StatusFlowTransitionNotFoundTemplate")
    const template =
        localized && localized !== "StatusFlowTransitionNotFoundTemplate"
            ? localized
            : "Status change not allowed from ${lookedUpStatusName || lookedUpStatusId} to ${parameterStatusName || parameterStatusId}"
    return L(template, {
        fullEntityName: "Work Effort",
        lookedUpStatusId: statusId,
        lookedUpStatusName: statusText(statusId),
        parameterStatusId: toStatusId,
        parameterStatusName: statusText(toStatusId)
    })
}
const roleText = ({roleOfEnumId, roleTypeId}) =>
    L(roleOfEnumId === ON_PROJECT ? "${role} on the project" : "${role} of the item", {
        role: ec.l10n.localize(find("mantle.party.RoleType", {roleTypeId}).useCache(true).one()?.description || roleTypeId)
    })
// Why the user may not make a move; the roles that make it are named to staff alone.
function reason(task, toStatusId) {
    const statusFlowId = flowOf(task)
    const roles = movesFrom(statusFlowId, task.statusId).some(move => move.toStatusId === toStatusId)
        ? moveRoles(statusFlowId, task.statusId, toStatusId)
        : []
    if (!roles.length || !ownAccess([task.workEffortId]).staff) return notAllowed(task.statusId, toStatusId)
    return L("From ${from} to ${to} it is moved by: ${roles}, or a manager of the project", {
        from: ec.l10n.localize(statusText(task.statusId)),
        to: ec.l10n.localize(statusText(toStatusId)),
        roles: roles.map(roleText).sort().join(", ")
    })
}
const changes = (task, toStatusId) => !blank(toStatusId) && !blank(task.statusId) && task.statusId !== toStatusId
// Why a task, a row as it is stored, may not go to a status; null when it may, and for work that is no work item.
const refusal = (task, toStatusId) =>
    !changes(task, toStatusId) || mayMove(task, toStatusId) || !itemOf(task.workEffortId) ? null : reason(task, toStatusId)
// The same of a task by its id, null within asked: for a service that changes more than the status.
function refusalOf(workEffortId, toStatusId) {
    if (blank(toStatusId) || isAsked(workEffortId, toStatusId)) return null
    const task = one(WORK, {workEffortId})
    return task ? refusal(task, toStatusId) : null
}
// The same for the service of a change of status, which keeps any task to its flow.
const moveRefusal = (task, toStatusId) =>
    isAsked(task.workEffortId, toStatusId) || mayMove(task, toStatusId) ? null : reason(task, toStatusId)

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
// Whether other work goes from a status to another: by a move of a flow that is not the projects' own, or of the one the record
// names, whose permission, if it has one, the user holds. A project names the flow of its items, not its own.
function otherWorkMoves(row, toStatusId) {
    const named = row.workEffortTypeEnumId === "WetProject" ? null : row.statusFlowId
    const moves = cached(MOVE, {statusId: row.statusId, toStatusId})
    return (
        !moves.length ||
        moves.some(
            ({statusFlowId, userPermissionId}) =>
                (statusFlowId === named || !isWorkFlow(statusFlowId)) && (!userPermissionId || ec.user.hasPermission(userPermissionId))
        )
    )
}
// Refuses a write of a status that the rules have no move to. original is the row as it was: a flow or a project given with the
// status does not allow it.
function guard(workEffortId, original, toStatusId) {
    if (!ec.user.userId || !changes(original, toStatusId) || isAsked(workEffortId, toStatusId)) return
    const task = original.workEffortTypeEnumId === "WetTask"
    if (task && mayMove(original, toStatusId)) return
    if (task && itemOf(workEffortId)) denied("STATUS_FLOW", reason(original, toStatusId))
    if (!otherWorkMoves(original, toStatusId)) denied("STATUS_FLOW", notAllowed(original.statusId, toStatusId))
}

;({flowOf, together, rolesOf, roleText, flowOfAll, statusesOf, firstStatuses, firstStatus, choices, isChoice, strandedCount, manages, movesOfUser, mayMoveAs, refusalOf, moveRefusal, asked, guard})
