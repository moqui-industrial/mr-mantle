// The rules of a work item's fields that its status flow gives (WorkFieldRule), whoever writes the item and on whatever way: a field is
// required, or read only, in a status and for a type, or in all, but for those who hold a role of the rule. The Default flow has none.
//
// Read only is judged by the status, type and flow that the item has before a save, required by those it has after it, so one save may
// fill a field and move the item on: one too that is read only and empty, when the status it goes to requires it. A save is asked for what
// it writes, and for all that is required when the item goes to another status or type, or into a project. An item that lacks a field made required since is still read, commented, planned and moved on. Where one
// field is both for a user, it is read only.
//
// The services of a change ask refusal first, for all of its fields at once, and write what they asked for in settled. A rule of
// Work.eecas.xml asks guard at a write of the item that no service has asked for. The people, labels and plan items of an item are rows of
// other entities, whose services ask. Values that a service works out (a sum of hours, the project of a sub-item, what a sprint carries
// over) are no write of the user: it writes them in settled too. So is a write with no user.
//
// What decides is read past the user's filters, as in WorkRules.js. Not inert: who the user is counts at each call.
const {find, one, blank, toMillis} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {denied, mantleInStack} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {WORK, DONE, itemOf, ownAccess, nameOf} = ec.resource.script("component://mr-mantle/service/mantle/work/WorkItems.js")
const {flowOf, rolesOf, firstStatus} = ec.resource.script("component://mr-mantle/service/mantle/work/WorkRules.js")
const RULE = "mantle.work.effort.WorkFieldRule"
const SETTLED = "WorkFieldRules|settled"
const ALL = "_ALL_"
const CUSTOM = "custom:"
const [REQUIRED, READ_ONLY] = ["WfrRequired", "WfrReadOnly"]
// The statuses of one who is on a work item in name only.
const AWAY = ["WeptDeclined", "WeptUnassigned"]
// The fields of a work item by the names its forms and services give them: [label, kind, the field of the entity, or for a plan item the
// type of its link].
const FIELDS = {
    title: ["Title", "text", "workEffortName"],
    type: ["Type", "enum", "purposeEnumId"],
    description: ["Description", "text", "description"],
    priority: ["Priority", "number", "priority"],
    start: ["Starts", "day", "estimatedStartDate"],
    due: ["Due", "day", "estimatedCompletionDate"],
    estimate: ["Estimate", "number", "estimatedWorkTime"],
    remaining: ["Remaining", "number", "remainingWorkTime"],
    points: ["Points", "number", "estimatedPoints"],
    budget: ["Hours budget", "number", "totalTimeAllowed"],
    parent: ["Under", "work", "parentWorkEffortId"],
    milestone: ["Milestone", "plan", "WeatMilestone"],
    release: ["Release", "plan", "WeatRelease"],
    component: ["Component", "plan", "WeatComponent"],
    sprint: ["Sprint", "plan", "WeatSprint"],
    labels: ["Label", "labels", "label"],
    status: ["Status", "status", "statusId"],
    resolution: ["Resolution", "enum", "resolutionEnumId"],
    visibility: ["Visibility", "enum", "visibilityEnumId"],
    assignees: ["Assignee", "parties", "party:Assignee"]
}
const kindOf = field => FIELDS[field]?.[1]
const isColumn = field => !["plan", "labels", "parties"].includes(kindOf(field))
const COLUMNS = Object.keys(FIELDS).filter(isColumn)
// The fields that a rule may be of, but the custom ones.
const RULED = Object.keys(FIELDS).filter(field => !["title", "type", "status"].includes(field))
const planField = assocTypeEnumId => Object.keys(FIELDS).find(field => FIELDS[field][2] === assocTypeEnumId)
const L = (text, values) => ec.resource.expand(text, "", values || {})
const cached = (entity, fields) => Array.from(find(entity, fields).useCache(true).list())
const customField = field =>
    field.startsWith(CUSTOM)
        ? Array.from(ec.entity.getCustomFields(WORK, true)).find(({key}) => key === field.slice(CUSTOM.length))
        : null

// ---- the rules ----
// Whether there is any rule, by finds that the cache keeps, as it does not keep one with no condition.
const hasRules = () => [REQUIRED, READ_ONLY].some(ruleEnumId => cached(RULE, {ruleEnumId}).length > 0)
// Whether a rule's field is one that a task of the type has: a custom one that ended, or is for other types, is not.
function inUse(field, task) {
    if (FIELDS[field]) return true
    const custom = customField(field)
    return (
        !!custom &&
        !custom.ended &&
        (!custom.typeFieldName || !custom.recordTypes.length || custom.recordTypes.includes(task[custom.typeFieldName]))
    )
}
const rolesLeftOut = ({workFieldRuleId}) => cached(RULE + "Role", {workFieldRuleId})
// What a flow's rules make of the fields of a task in its status, for the user: {field: WfrRequired or WfrReadOnly}. The task is a row,
// or a map with its statusFlowId, rootWorkEffortId, purposeEnumId and statusId; holds answers whether the user has a role there.
function rulesAt(task, holds = rolesOf(task)) {
    const found = {}
    if (!hasRules()) return found
    for (const rule of cached(RULE, {statusFlowId: flowOf(task)})) {
        const {fieldName: field, ruleEnumId} = rule
        if (
            (rule.statusId && rule.statusId !== task.statusId) ||
            (rule.purposeEnumId && rule.purposeEnumId !== task.purposeEnumId)
        )
            continue
        if (found[field] === READ_ONLY || !inUse(field, task) || rolesLeftOut(rule).some(holds)) continue
        // an item that is not done has no resolution, and nobody is asked for a custom field that they may not change
        if (
            ruleEnumId === REQUIRED &&
            ((field === "resolution" && !DONE.includes(task.statusId)) || customField(field)?.mayChange === false)
        )
            continue
        found[field] = ruleEnumId
    }
    return found
}

// ---- a save ----
const isSettled = workEffortId => {
    const settledIds = ec.context.sharedMap[SETTLED]
    return !!settledIds && (settledIds.includes(ALL) || (!!workEffortId && settledIds.includes(workEffortId)))
}
// Runs body, whose writes of a task (none given: of any) have been asked for, or are worked out by the service.
function settled(workEffortId, body) {
    if (!hasRules()) return body()
    const before = ec.context.sharedMap[SETTLED] ?? null
    ec.context.sharedMap[SETTLED] = Array.from(before || []).concat(workEffortId || ALL)
    try {
        return body()
    } finally {
        ec.context.sharedMap[SETTLED] = before
    }
}
// Holds a task until the transaction is over, so that of two saves at once the second is asked about what the first wrote. One time of a chore is
// held whatever rules there are, and its chore before it (ChoreTimes.js).
function lock(workEffortId) {
    const {holdChoreOf} = ec.resource.script("component://mr-mantle/service/mantle/work/ChoreTimes.js")
    if (holdChoreOf(workEffortId) || (ec.user.userId && !isSettled(workEffortId) && hasRules()))
        ec.resource.script("component://mr-mantle/service/mantle/work/WorkPeriods.js").lockWork(workEffortId)
}
const onTask = (entity, field, workEffortId) => find(WORK + entity, {[field]: workEffortId})
// The assignees of a task now, party ids.
const assigneesOf = workEffortId =>
    Array.from(
        onTask("Party", "workEffortId", workEffortId)
            .condition({roleTypeId: "Assignee"})
            .conditionDate("fromDate", "thruDate", null)
            .list()
    )
        .filter(row => !AWAY.includes(row.statusId))
        .map(row => row.partyId)
const labelsOf = workEffortId =>
    Array.from(onTask("CategoryAppl", "workEffortId", workEffortId).list(), row => row.workEffortCategoryId)
const planItemOf = (workEffortId, workEffortAssocTypeEnumId) =>
    Array.from(
        onTask("Assoc", "toWorkEffortId", workEffortId)
            .condition({workEffortAssocTypeEnumId})
            .conditionDate("fromDate", "thruDate", null)
            .list()
    )[0]?.workEffortId
function storedValue(task, field) {
    if (field.startsWith(CUSTOM)) return task.customFields?.[field.slice(CUSTOM.length)]
    if (isColumn(field)) return task[FIELDS[field][2]]
    if (!task.workEffortId) return null
    if (field === "labels") return labelsOf(task.workEffortId)
    return field === "assignees" ? assigneesOf(task.workEffortId) : planItemOf(task.workEffortId, FIELDS[field][2])
}
const isEmpty = (field, value) =>
    blank(value) || (typeof value === "object" && value.length === 0) || (field === "resolution" && value === "WerUnresolved")
const labelOf = field => {
    const custom = customField(field)
    return custom ? L(custom.maySee ? custom.label : "A field that you may not see") : L(FIELDS[field]?.[0] || field)
}
const {nameOf: statusName} = ec.resource.script("component://mr-mantle/service/mantle/work/StatusWords.js")
const readOnlyText = (field, statusId, organizationPartyId) =>
    L("${label} cannot be changed in status ${status}", {label: labelOf(field), status: statusName(statusId, organizationPartyId)})
const requiredText = (field, statusId, organizationPartyId) =>
    L("${label} is required in status ${status}", {label: labelOf(field), status: statusName(statusId, organizationPartyId)})
// The rules that hold for the user of a task in its status, each in a sentence: for a form that has no marks of its own.
const textsOf = task =>
    Object.entries(rulesAt(task)).map(([field, rule]) => (rule === READ_ONLY ? readOnlyText : requiredText)(field, task.statusId, task.organizationPartyId))
/* What the rules have against a user's save of a task: {field, ruleEnumId, text} each; none within settled. task is its row, or for a new
 * one a map with no workEffortId. changes are the new values of the fields that the save changes, by their names, project and flow (their
 * ids) among them. now has the values as they are, where the caller has read them or works them out, and saved names the fields that a
 * form gives back too, changed or not. holds says whether a role is the user's, where that is not to be read. */
function problems(task, changes, {now = {}, saved = []} = {}, holds = null) {
    if (isSettled(task.workEffortId) || !hasRules()) return []
    const isNew = !task.workEffortId
    const {workEffortId, ownerPartyId, workEffortTypeEnumId} = task
    const before = {
        workEffortId,
        ownerPartyId,
        workEffortTypeEnumId,
        statusId: now.status || task.statusId,
        purposeEnumId: now.type || task.purposeEnumId,
        rootWorkEffortId: task.rootWorkEffortId || null,
        statusFlowId: task.statusFlowId || null
    }
    const has = name => Object.hasOwn(changes, name)
    const after = {
        ...before,
        statusId: changes.status || before.statusId,
        purposeEnumId: changes.type || before.purposeEnumId,
        rootWorkEffortId: (has("project") ? changes.project : before.rootWorkEffortId) || null,
        statusFlowId: (has("flow") ? changes.flow : before.statusFlowId) || null
    }
    const moved = before.rootWorkEffortId !== after.rootWorkEffortId
    const goes = before.statusId !== after.statusId
    const ruledAnew = moved || before.purposeEnumId !== after.purposeEnumId || before.statusFlowId !== after.statusFlowId
    const arrives = isNew || goes || ruledAnew
    const holdsNow = holds || rolesOf(before)
    const held = isNew ? {} : rulesAt(before, holdsNow)
    const wanted = arrives ? rulesAt(after, holds || (moved ? rolesOf(after) : holdsNow)) : held
    // a save that gives the item another type, project or flow with the status has what the status requires where the item was, too
    if (goes && ruledAnew && !isNew)
        for (const [field, ruleEnumId] of Object.entries(rulesAt({...before, statusId: after.statusId}, holdsNow)))
            if (ruleEnumId === REQUIRED) wanted[field] ??= REQUIRED
    const valueNow = field => (Object.hasOwn(now, field) ? now[field] : storedValue(task, field))
    // a move between projects ends the plan items of the item, which it cannot give anew
    const ends = field => moved && !!before.rootWorkEffortId && kindOf(field) === "plan"
    const found = []
    for (const field of Object.keys(held).filter(name => held[name] === READ_ONLY)) {
        if (!(has(field) || (ends(field) && !isEmpty(field, valueNow(field))))) continue
        // one that the status it goes to requires is filled with the move
        if (goes && wanted[field] === REQUIRED && isEmpty(field, valueNow(field))) continue
        found.push({field, ruleEnumId: READ_ONLY, text: readOnlyText(field, before.statusId, task.organizationPartyId)})
    }
    for (const field of arrives ? Object.keys(wanted) : new Set([...Object.keys(changes), ...saved])) {
        if (wanted[field] !== REQUIRED || ends(field) || found.some(problem => problem.field === field)) continue
        if (isEmpty(field, has(field) ? changes[field] : valueNow(field)))
            found.push({field, ruleEnumId: REQUIRED, text: requiredText(field, after.statusId, task.organizationPartyId)})
    }
    return found
}
// The resolution that a move to a status brings by itself (set#TaskStatus), as a value there is and no write of the user.
const workedOut = statusId =>
    statusId === "WeComplete" ? {resolution: "WerCompleted"} : statusId === "WeCancelled" ? {resolution: "WerWontComplete"} : {}
// Why a user's save of a task (problems) is not made, or with holds one of no user; null when it is, and for work that is no work item.
// One outside the organization is told of no field.
function refusal(task, changes, given, holds) {
    if (!ec.user.userId && !holds) return null
    const found = problems(task, changes, given, holds)
    if (!found.length || (task.workEffortId && !itemOf(task.workEffortId))) return null
    if (!ownAccess(task.workEffortId ? [task.workEffortId] : []).staff)
        return L("The rules of the project do not allow this change now")
    return found.map(({text}) => text).join("; ")
}
// The values that a new task of a type has of its custom fields, as changes: those given, by key, and the defaults of the others.
function customChanges(given, purposeEnumId) {
    const values = Object.fromEntries(Object.entries(given || {}).map(([typed, value]) => [typed.split(":")[0], value]))
    const found = Array.from(ec.entity.getCustomFields(WORK, true))
        .filter(
            ({ended, typeFieldName, recordTypes}) =>
                !ended && (!typeFieldName || !recordTypes.length || recordTypes.includes(purposeEnumId))
        )
        .map(({key, defaultValue}) => [CUSTOM + key, key in values ? values[key] : defaultValue])
    return Object.fromEntries(found.filter(([, value]) => !blank(value)))
}
// A task to be made of the parameters of create#Task (p), as refusal and problems take it: [row, changes]. others are the values of the
// fields that are no parameter there and that it is given next.
function newTask(p, others = {}) {
    const {statusFlowId, rootWorkEffortId, ownerPartyId, milestoneWorkEffortId: milestone, assignToPartyId} = p
    const row = {statusFlowId, rootWorkEffortId, ownerPartyId, purposeEnumId: p.purposeEnumId || "WepTask"}
    row.statusId = p.statusId || firstStatus(row)
    const isAssigned = assignToPartyId && (p.assignRoleTypeId || "Assignee") === "Assignee"
    const changes = {
        // the defaults that create#Task gives it (WorkCustomFields.js setDefaults)
        ...(p.customDefaults === false ? {} : customChanges(p.customFields, row.purposeEnumId)),
        ...changesOf({}, name => p[name]),
        project: rootWorkEffortId,
        milestone,
        assignees: isAssigned ? [assignToPartyId] : []
    }
    return [row, {...changes, ...others}]
}
// Why a user does not make it; null when they do.
const newRefusal = (p, others) => (ec.user.userId && !isSettled(null) && hasRules() ? refusal(...newTask(p, others)) : null)
// What it lacks for one who holds no role, in a sentence each: for an item that is made all the same.
const newLacks = p => problems(...newTask(p), {}, () => false).map(({text}) => text)
// The same of a task by its id, for a service of its people, labels or plan items: changesOf(task) are its changes.
function refusalOf(workEffortId, changesOf, given) {
    if (!ec.user.userId || isSettled(workEffortId) || !hasRules()) return null
    const task = one(WORK, {workEffortId})
    return task?.workEffortTypeEnumId === "WetTask" ? refusal(task, changesOf(task), given) : null
}
// The work under a task, at every depth.
function subItemsOf(workEffortId) {
    const found = new Map()
    for (let parents = [workEffortId]; parents.length; ) {
        const rows = find(WORK).condition("parentWorkEffortId", "in", parents).list()
        const added = Array.from(rows).filter(row => row.workEffortId !== workEffortId && !found.has(row.workEffortId))
        for (const row of added) found.set(row.workEffortId, row)
        parents = added.map(row => row.workEffortId)
    }
    return found
}
// Why a user does not move a task to another project, or with no id out of any: a sub-item, which goes along, would leave a milestone,
// release, sprint or component that is read only on it now. Its other fields stay as they are. null when they do.
const NAMED = 5
function subItemsRefusal(workEffortId, rootWorkEffortId) {
    if (!ec.user.userId || !hasRules()) return null
    // a confidential issue's task does not go along, and nothing is said of it
    const {along} = ec.resource.script("component://mr-mantle/service/mantle/smithy/ConfidentialTask.js").subtree(workEffortId)
    const under = subItemsOf(workEffortId)
    for (const id of Array.from(under.keys())) if (!along.includes(id)) under.delete(id)
    if (!under.size) return null
    const types = Object.values(FIELDS).flatMap(([, kind, type]) => (kind === "plan" ? [type] : []))
    const planned = find(WORK + "Assoc")
        .condition("toWorkEffortId", "in", Array.from(under.keys()))
        .condition("workEffortAssocTypeEnumId", "in", types)
        .conditionDate("fromDate", "thruDate", null)
        .list()
    const kept = new Map()
    for (const id of new Set(Array.from(planned, row => row.toWorkEffortId))) {
        const readOnly = problems(under.get(id), {project: rootWorkEffortId}).filter(({ruleEnumId}) => ruleEnumId === READ_ONLY)
        if (readOnly.length) kept.set(id, readOnly.map(({text}) => text).join("; "))
    }
    if (!kept.size) return null
    const {staff, access} = ownAccess(Array.from(kept.keys()))
    if (!staff) return L("The rules of the project do not allow this change now")
    const told = Array.from(kept, ([id, reason]) =>
        access[id]?.visible
            ? L("Sub-item ${item}: ${reason}", {item: nameOf(under.get(id)), reason})
            : L("A sub-item that you may not see: ${reason}", {reason})
    )
    const more = told.length > NAMED ? L(" and ${count} more", {count: told.length - NAMED}) : ""
    return told.slice(0, NAMED).join(". ") + more
}

// The same for a change of who has a role on a task: change(the assignees now) gives those it leaves.
const assigneeRefusal = (workEffortId, roleTypeId, change) =>
    roleTypeId !== "Assignee"
        ? null
        : refusalOf(workEffortId, () => {
              const now = assigneesOf(workEffortId)
              const assignees = Array.from(new Set(change(now)))
              return assignees.length === now.length && assignees.every(id => now.includes(id)) ? {} : {assignees}
          })

// ---- a write of the row ----
// Whether a value given is the one there is, whatever its form: a number is a number, a date has its time, and a list no order.
function isSame(kind, given, stored) {
    if (blank(given) || blank(stored)) return blank(given) && blank(stored)
    if (kind === "day") return toMillis(given) === toMillis(stored)
    if (kind === "number") return toDecimal(given).eq(toDecimal(stored))
    return String(given).replace(/\r\n?/g, "\n").trim() === String(stored).replace(/\r\n?/g, "\n").trim()
}
const customKind = {CftInteger: "number", CftDecimal: "number", CftDateTime: "day"}
const textOf = value =>
    value != null && typeof value === "object" && value.length !== undefined ? Array.from(value, String).sort().join("\n") : value
// The changes that fields given for a row make of it, by the names of FIELDS: given(name) is the value given for a field of the entity,
// undefined for one that is not given.
function changesOf(row, given) {
    const changes = {}
    for (const field of COLUMNS) {
        const [, kind, name] = FIELDS[field]
        const value = given(name)
        if (value !== undefined && !isSame(kind, value, row[name])) changes[field] = value
    }
    for (const [field, name] of [
        ["project", "rootWorkEffortId"],
        ["flow", "statusFlowId"]
    ]) {
        const value = given(name)
        if (value !== undefined && !isSame("work", value, row[name])) changes[field] = value
    }
    for (const [typed, value] of Object.entries(given("customFields") || {})) {
        const key = typed.split(":")[0]
        const kind = customKind[customField(CUSTOM + key)?.type]
        if (!isSame(kind, textOf(value), textOf(row.customFields?.[key]))) changes[CUSTOM + key] = value
    }
    return changes
}
// Why the fields given for a task, as an update of its row takes them (given, as in changesOf), are not written; null when they are. now is
// as in problems.
const updateRefusal = (workEffortId, given, now) => refusalOf(workEffortId, task => changesOf(task, given), {now})
// Refuses a user's write of a task that the rules do not allow and no service has asked for. original is the row as it was, null for a new
// one, which Mantle's services make as they see fit.
function guard(value, original) {
    if (!ec.user.userId || !hasRules() || isSettled(value.workEffortId) || (!original && mantleInStack())) return
    const kind = value.isFieldSet("workEffortTypeEnumId") ? value.workEffortTypeEnumId : null
    if (original && kind && kind !== original.workEffortTypeEnumId && cached(RULE, {statusFlowId: flowOf(original)}).length)
        denied("FIELD_RULE", L("Work effort ${workEffortId} keeps its kind", {workEffortId: value.workEffortId}))
    const row = original || {statusFlowId: value.statusFlowId, ownerPartyId: value.ownerPartyId}
    const changes = changesOf(row, name => (original && !value.isFieldSet(name) ? undefined : (value[name] ?? null)))
    const message = Object.keys(changes).length ? refusal(row, changes) : null
    if (message) denied("FIELD_RULE", message)
}

;({
    FIELDS,
    RULED,
    CUSTOM,
    REQUIRED,
    READ_ONLY,
    AWAY,
    planField,
    customField,
    rolesLeftOut,
    rulesAt,
    textsOf,
    settled,
    assigneesOf,
    labelsOf,
    problems,
    readOnlyText,
    labelOf,
    refusal,
    workedOut,
    refusalOf,
    subItemsRefusal,
    newRefusal,
    customChanges,
    newLacks,
    lock,
    assigneeRefusal,
    updateRefusal,
    guard
})
