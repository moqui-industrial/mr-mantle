// Work items: the tasks of a project, or of none, that people plan and work as Projects and Commons show them. The history
// (WorkHistory.js), the notices of changes and the closing rules (WorkClosing.js) hold for these. A production run and its
// operations, a shipment's load, a maintenance work order and its steps, and People's checklists have status services of
// their own and are no work items here.
//
// What a user may see is asked in one of two ways. openable and ownAccess ask for the current user in a scope of their own,
// whatever screen or service calls: a screen may see more than its user (a public tracker, one's own account), so what it
// sees is no answer. accessOf and mayName ask where they are called, and are for such a scope.
//
// Not inert: what the user may see is asked for each call.
const {find, one, blank, unique} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const readers = ec.resource.script("component://mr-mantle/service/mantle/record/RecordReaders.js")
const processes = ec.resource.script("component://mr-mantle/service/mantle/work/WorkProcesses.js")
const WORK = "mantle.work.effort.WorkEffort"
const OTHER_WORK = [
    "WepManufacturing",
    "WepAssembling",
    "WepRouting",
    "WepRoutingTask",
    "WepProductionRun",
    "WepPickAssembly",
    "WepShipmentShip",
    "WepShipmentReceive",
    "WepAssetUsage"
]
const DONE = ["WeComplete", "WeClosed", "WeCancelled"]

// The work items among the ids, as a map of id to row.
function itemsOf(workEffortIds) {
    const ids = Array.from(new Set(Array.from(workEffortIds || []).filter(id => !blank(id)))).map(String)
    if (!ids.length) return new Map()
    const rows = Array.from(
        find(WORK)
            .condition("workEffortId", "in", ids)
            .condition("workEffortTypeEnumId", "WetTask")
            .selectField("workEffortId,workEffortName,purposeEnumId,statusId,rootWorkEffortId,parentWorkEffortId,isTemplate")
            .selectField("ownerPartyId,resolutionEnumId,visibilityEnumId")
            .list()
    ).filter(row => !OTHER_WORK.includes(row.purposeEnumId))
    if (!rows.length) return new Map()
    const above = Array.from(new Set(rows.flatMap(row => [row.rootWorkEffortId, row.parentWorkEffortId]).filter(Boolean)))
    const runs = above.length
        ? new Set(
              Array.from(
                  find(WORK, {purposeEnumId: "WepProductionRun"})
                      .condition("workEffortId", "in", above)
                      .selectField("workEffortId")
                      .list(),
                  row => row.workEffortId
              )
          )
        : new Set()
    const roots = Array.from(new Set(rows.map(row => row.rootWorkEffortId || row.workEffortId)))
    const checklists = new Set(
        Array.from(
            find("mantle.work.effort.WorkEffortProcessPolicy", {processPolicyEnumId: "WppPeopleChecklist"})
                .condition("workEffortId", "in", roots)
                .selectField("workEffortId")
                .list(),
            row => row.workEffortId
        )
    )
    const managed = new Set(processes.managedIds(rows.map(row => row.workEffortId)))
    return new Map(
        rows
            .filter(
                row =>
                    !runs.has(row.rootWorkEffortId) &&
                    !runs.has(row.parentWorkEffortId) &&
                    !checklists.has(row.rootWorkEffortId || row.workEffortId) &&
                    !managed.has(row.workEffortId)
            )
            .map(row => [row.workEffortId, row])
    )
}
const itemOf = workEffortId => itemsOf([workEffortId]).get(String(workEffortId)) || null

// The answer of a check of the current user's access, with its errors kept from the caller's; null when it gives none. It is
// asked with authorization on, though the caller has it off: what a user may see is theirs, not the caller's.
function quiet(name, parameters) {
    const off = !!ec.user.userId && ec.artifactExecution.authzDisabled()
    if (off) ec.artifactExecution.enableAuthz()
    ec.message.pushErrors()
    try {
        const out = ec.service.sync().name(name).parameters(parameters).call()
        return ec.message.hasError() ? null : out
    } catch (error) {
        return null
    } finally {
        ec.message.clearErrors()
        ec.message.popErrors()
        if (off) ec.artifactExecution.disableAuthz()
    }
}
// The user's access to a task: get#TaskAccess, by Projects' rule for a project's and by Commons' for one of none.
const accessOf = row =>
    quiet("mantle.work.TaskServices.get#TaskAccess", {
        workEffortId: row.workEffortId,
        need: "check",
        app: row.rootWorkEffortId ? "projects" : "commons"
    }) || {}
// Whether the current user may be told of a work effort by its id or name: a task they may see, a project they see or
// anything else of such a project, else a record they may see (get#RecordLinkInfo). No when a check gives no answer.
function mayName(workEffortId) {
    if (blank(workEffortId)) return false
    const row = one(WORK, {workEffortId: String(workEffortId)})
    if (!row) return false
    if (row.workEffortTypeEnumId === "WetTask") return !!accessOf(row).visible
    const projectId = row.workEffortTypeEnumId === "WetProject" ? row.workEffortId : row.rootWorkEffortId
    if (!projectId)
        return !!quiet("mantle.party.CommunicationServices.get#RecordLinkInfo", {
            recordEntityName: WORK,
            recordId: row.workEffortId,
            checkOnly: true
        })?.recordVisible
    const info = quiet("mantle.work.ProjectServices.get#VisibleProjectInfo", {})
    return !!info && (!!info.allProjects || Array.from(info.visibleProjectIds || []).includes(projectId))
}
// Whether the current user works for an internal organization.
const employed = () =>
    !!ec.user.userAccount?.partyId &&
    ec.service
        .sync()
        .name("mantle.party.PartyServices.get#PartyInternalOrgIds")
        .parameters({partyId: ec.user.userAccount.partyId})
        .disableAuthz()
        .call()?.userOrgIds?.length > 0
// The work of get#OwnWorkAccess: {staff, access}, access a map of each id to {visible, canUpdate} under the first of the work
// item screens (RecordLinkScreen) the current user holds, empty for one who holds none. staff: not a client contact, and one
// who holds such a screen or works for an internal organization.
function askOwnAccess(workEffortIds) {
    const {userId} = ec.user
    if (!userId) return {staff: false, access: {}}
    const access = {}
    let holds = false
    readers.eachReader([userId], readers.appsOf(WORK), "work items", () => {
        holds = true
        for (const id of unique(workEffortIds).map(String)) {
            const row = one(WORK, {workEffortId: id})
            const own = row?.workEffortTypeEnumId === "WetTask" ? accessOf(row) : null
            access[id] = {visible: own ? !!own.visible : mayName(id), canUpdate: !!own?.canUpdate}
        }
    })
    return {staff: !ec.user.hasPermission("PROJECT_CLIENT") && (holds || employed()), access}
}
// The same from any code: only a service's own may ask in another scope.
const ownAccess = workEffortIds =>
    ec.service
        .sync()
        .name("mantle.work.TaskServices.get#OwnWorkAccess")
        .parameters({workEffortIds: Array.from(workEffortIds)})
        .disableAuthz()
        .call() || {staff: false, access: {}}
// The ids of those work efforts the current user may open, so may be told of by id and name, as a set.
function openable(workEffortIds) {
    const ids = unique(workEffortIds).map(String)
    if (!ids.length) return new Set()
    const {access} = ownAccess(ids)
    return new Set(ids.filter(id => access[id]?.visible))
}
// A task and its name as a message says it: IRON-3 Expand and collapse rows.
const nameOf = row => row.workEffortId + (blank(row.workEffortName) ? "" : " " + row.workEffortName)

;({WORK, DONE, itemsOf, itemOf, accessOf, mayName, employed, askOwnAccess, ownAccess, openable, nameOf})
