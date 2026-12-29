// Work items: the tasks of a project, or of none, that people plan and work as Projects and Commons show them. The history
// (WorkHistory.js), the notices of changes and the closing rules (WorkClosing.js) hold for these. A production run and its
// operations, a shipment's load, a maintenance work order and its steps, and People's checklists have status services of
// their own and are no work items here.
//
// What a user may see is asked in one of two ways. openable and ownAccess ask for the current user in a scope of their own,
// whatever screen or service calls: a screen may see more than its user (a public tracker, one's own account), so what it
// sees is no answer. accessOf and mayName ask where they are called, and are for such a scope. In a household's request that scope is
// in the household too.
//
// Not inert: what the user may see is asked for each call.
const {find, one, blank, unique} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const readers = ec.resource.script("component://mr-mantle/service/mantle/record/RecordReaders.js")
const processes = ec.resource.script("component://mr-mantle/service/mantle/work/WorkProcesses.js")
const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const homeTasks = ec.resource.script("component://mr-mantle/service/mantle/work/HouseholdTasks.js")
const {refOf} = ec.resource.script("component://mr-mantle/service/mantle/work/StatusWords.js")
const {inHousehold, projectClient} = ec.resource.script("component://mr-mantle/service/mantle/Access.js")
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
            .selectField("ownerPartyId,organizationPartyId,resolutionEnumId,visibilityEnumId")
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

// The answer of a check of the current user's access, with its errors kept from the caller's; null when it gives none. whole:
// under no filter of the app in place, for a check that reads what it decides by itself.
function quiet(name, parameters, whole = false) {
    ec.message.pushErrors()
    try {
        const check = ec.service.sync().name(name).parameters(parameters)
        const out = (whole ? check.disableAuthz() : check).call()
        return ec.message.hasError() ? null : out
    } catch (error) {
        return null
    } finally {
        ec.message.clearErrors()
        ec.message.popErrors()
    }
}
// What a check of any task reads of the current user: the projects they see and the confidential tasks hidden from them
// (get#VisibleProjectInfo), with the organization they selected (selection); null when it is not known.
function visibleProjects() {
    const info = quiet("mantle.work.ProjectServices.get#VisibleProjectInfo", {})
    const {scope} = ec.resource.script("component://mr-mantle/service/mantle/work/ProjectScope.js")
    return info && {...info, selection: scope().selection || null}
}
// The user's access to a task: get#TaskAccess, by Projects' rule for a project's and by Commons' for one of none.
// visibleProjectInfo is visibleProjects of the same user, for one who asks about many.
const accessOf = (row, visibleProjectInfo) =>
    quiet("mantle.work.TaskServices.get#TaskAccess", {
        workEffortId: row.workEffortId,
        need: "check",
        app: row.rootWorkEffortId ? "projects" : "commons",
        visibleProjectInfo
    }) || {}
// Whether the current user may be told of a work effort by its id or name: a task they may see, a project they see or
// anything else of such a project, an event of no project they may view (check#EventAccess: it is on the calendar, whatever app
// this is asked under), else a record they may see (get#RecordLinkInfo). No when a check gives no answer.
function mayName(workEffortId, visibleProjectInfo) {
    if (blank(workEffortId)) return false
    const row = one(WORK, {workEffortId: String(workEffortId)})
    if (!row) return false
    if (row.workEffortTypeEnumId === "WetTask") return !!accessOf(row, visibleProjectInfo).visible
    const projectId = row.workEffortTypeEnumId === "WetProject" ? row.workEffortId : row.rootWorkEffortId
    if (!projectId && row.workEffortTypeEnumId === "WetEvent")
        return !!quiet("mantle.work.EventServices.check#EventAccess", {workEffortId: row.workEffortId, permission: "none"}, true)
            ?.canView
    if (!projectId)
        return !!quiet("mantle.party.CommunicationServices.get#RecordLinkInfo", {
            recordEntityName: WORK,
            recordId: row.workEffortId,
            checkOnly: true
        })?.recordVisible
    const info = visibleProjectInfo || visibleProjects()
    return !!info && (!!info.allProjects || Array.from(info.visibleProjectIds || []).includes(projectId))
}
// Whether the current user works for an internal organization the request may know: a business, or in a household's request it.
const employed = () =>
    !!ec.user.userAccount?.partyId &&
    households.inMode(
        ec.service
            .sync()
            .name("mantle.party.PartyServices.get#PartyInternalOrgIds")
            .parameters({partyId: ec.user.userAccount.partyId})
            .disableAuthz()
            .call()?.userOrgIds
    ).length > 0
// The user's access to a home's task of no project, a household's or in HOME a private one, by the rule that gives it, wherever
// it is asked; null for other work.
function homeAccess(row) {
    if (!homeTasks.householdOf(row) && !homeTasks.isPrivate(row)) return null
    const task = {workEffortId: row.workEffortId, need: "check", app: "commons"}
    const out = quiet("mantle.work.TaskServices.get#TaskAccess", task, true) || {}
    const isTheirs = !!out.householdPartyId || out.isOwner || out.isParty
    return {visible: !!out.visible && isTheirs, canUpdate: !!out.canUpdate}
}
// The work of get#OwnWorkAccess: {staff, access}, access a map of each id to {visible, canUpdate} under the first of the work
// item screens (RecordLinkScreen) the current user holds, empty for one who holds none. staff: not a client contact, and one
// who holds such a screen or works for an internal organization. A home's tasks are answered for who holds none too. In a household's
// request all of it is asked there; householdPartyId is the household a question from another request is about, as from a phone.
function askOwnAccess(workEffortIds, householdPartyId) {
    const now = households.mode()
    if (now || !householdPartyId) return askedIn(workEffortIds, now)
    return inHousehold(householdPartyId, () => askedIn(workEffortIds, households.mode())) || askedIn(workEffortIds, null)
}
function askedIn(ids, mode) {
    const {userId} = ec.user
    const workEffortIds = unique(ids).map(String)
    if (!userId) return {staff: false, access: {}}
    const access = {}
    const others = []
    for (const id of workEffortIds) {
        const own = mode ? homeAccess(one(WORK, {workEffortId: id})) : null
        if (own) access[id] = own
        else others.push(id)
    }
    let holds = false
    const ask = () => {
        if (!readers.limited()) return
        holds = true
        const projects = visibleProjects()
        for (const id of others) {
            const row = one(WORK, {workEffortId: id})
            const own = row?.workEffortTypeEnumId === "WetTask" ? accessOf(row, projects) : null
            access[id] = {visible: own ? !!own.visible : mayName(id, projects), canUpdate: !!own?.canUpdate}
        }
    }
    // the reader is signed in anew there, so out of the household
    const apps = readers.appsOf(WORK).concat(mode ? readers.appsOf(WORK, true) : [])
    readers.eachReader([userId], apps, "work items", () => (mode ? inHousehold(mode.householdPartyId, ask) : ask()))
    // in a household its members and children; a guest, or somebody in none, about what is all theirs
    const staff = employed() || (mode ? workEffortIds.every(id => access[id]?.visible) : holds)
    return {staff: !projectClient() && staff, access}
}
// The same from any code: only a service's own may ask in another scope. item is the work item (a row) that the others are asked
// for, whose household's people are asked there.
const ownAccess = (workEffortIds, item = null) =>
    ec.service
        .sync()
        .name("mantle.work.TaskServices.get#OwnWorkAccess")
        .parameters({
            workEffortIds: Array.from(workEffortIds),
            householdPartyId: households.isHousehold(item?.organizationPartyId) ? item.organizationPartyId : null
        })
        .disableAuthz()
        .call() || {staff: false, access: {}}
// The ids of those work efforts the current user may open, so may be told of by id and name, as a set.
function openable(workEffortIds) {
    const ids = unique(workEffortIds).map(String)
    if (!ids.length) return new Set()
    const {access} = ownAccess(ids)
    return new Set(ids.filter(id => access[id]?.visible))
}
// A task and its name as a message says it: IRON-3 Expand and collapse rows. In a home the name alone.
const nameOf = row => {
    const ref = refOf(row)
    return ref + (blank(row.workEffortName) || ref === row.workEffortName ? "" : " " + row.workEffortName)
}

;({
    WORK,
    DONE,
    OTHER_WORK,
    itemsOf,
    itemOf,
    visibleProjects,
    accessOf,
    mayName,
    employed,
    askOwnAccess,
    ownAccess,
    openable,
    nameOf,
    refOf
})
