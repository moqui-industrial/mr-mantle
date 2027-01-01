// A reusable WorkEffort process (mantle.work.ProcessServices; IronStone Maintenance design §4.1 and §4.2, MT-03), built first and
// minimal for People's lifecycle checklists (mr-boss impl-people P7, §4, F14, F54) and extended by Maintenance's P6, never
// replaced. A template is a root WorkEffort with isTemplate Y and its child steps, each step with a dated WorkEffortStepPolicy
// (required, the role it is assigned by, its due offset) and the root with a dated WorkEffortProcessPolicy (the policy using it
// and whether that policy guards execution).
//
// - storeStep (store#ProcessStep): a step of a template tree, new or changed, with its step policy (a change ends the policy in
//   effect and starts the next; an ended step is left out of new executions);
// - instantiate (instantiate#WorkProcess): the two-pass copy of design-maintenance §4.2 in its own module, so clone#WorkEffort and
//   clone#Project stay as they are: pass one copies the definition fields of each node in effect into a fresh WorkEffort (template
//   flag, status, resolution, actual dates, effort and recurrence reset; due dates from the step's offset after the start) and
//   builds the old to new id map; pass two remaps the WeatDependsOn edges inside the tree, links each new node to its template
//   node by one WeatBasedOn association, copies the step and process policies, and assigns each step to the party its caller
//   names for the step's role (a role no party is named for stays a requirement). One tree in one transaction (the caller's);
//   an operation key answers the first root;
// - checkManagedWork (check#ManagedWork): the managed-work rule of impl-people §4 and impl-maintenance §4, in the same words:
//   the generic task and work-effort services refuse a root that has a MaintenanceWorkOrder row and its steps, and work whose
//   process policy guards execution (MANAGED_WORK). People's checklist tasks stay ordinary tasks: its policy does not guard.
//
// The services check the using policy's permission (policies below); a Mantle owner that checked its own records (People's
// Checklists.js) calls the module's functions directly. Maintenance's P6 added its policy, WppMaintenanceProcedure, with its own
// edit and instantiation permissions and its checked path (MaintenanceProcedures.js: the organization's scope, the template's
// state, approval, effectivity and applicability, then this module's storeStep and instantiate, then the requirements copied
// after the clone, impl-maintenance F58), and the step fields its policy reads (stepFields: carried by storeStep and copied by
// instantiate, empty for People's checklists). People's path is as it was.
const periods = ec.resource.script("component://mr-mantle/service/mantle/work/MaintenancePeriods.js")
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
// The rows of managed work are written past the user's filters (uncheckedCall): People's checklists are of no organization, and
// the service that keeps the work, or requires it here, answers for it first.
const {find, one, rows, denied, call, uncheckedCall} = lib

const WORK = "mantle.work.effort.WorkEffort"
const ASSOC = "mantle.work.effort.WorkEffortAssoc"
const PROCESS = "mantle.work.effort.WorkEffortProcessPolicy"
const STEP = "mantle.work.effort.WorkEffortStepPolicy"
const PARTY = "mantle.work.effort.WorkEffortParty"
// a root that has a work order is managed (Maintenance's record, once it is built)
const WORK_ORDER = "mantle.work.maintenance.MaintenanceWorkOrder"
// The policies using a process: the permission their processes are changed and instantiated with through the services, or a
// policy's own checked path (a module whose storeStep and instantiate check it and call this module's), with the permissions it
// names (for the record; the module checks them). requireProcess asks whose process it is.
const policies = {
    WppPeopleChecklist: {
        permission: "PEOPLE_HR_EDIT",
        // its employer in the caller's People scope, as People's own services ask
        requireProcess: workEffortId =>
            ec.resource.script("component://mr-mantle/service/mantle/humanres/Checklists.js").requireProcess(workEffortId)
    },
    // impl-maintenance P6 (F58): authored with WORK_PROCESS_EDIT, made into work with MAINTENANCE_PLAN or _SUPERVISE through
    // create#MaintenanceWorkOrder
    WppMaintenanceProcedure: {
        permission: "WORK_PROCESS_EDIT",
        instantiatePermissions: ["MAINTENANCE_PLAN", "MAINTENANCE_SUPERVISE"],
        checkedPath: "component://mr-mantle/service/mantle/work/MaintenanceProcedures.js"
    },
    // mr-home plan/design-home-auto.md §4.6: one time of a household's chore that asks for a look. It has no template and no steps, so no permission makes
    // one here: ChoreLooks.js gives it the policy, and only the chores' services, which write its task themselves (ChoreAccess.js own), work it. reason:
    // what is said in place of the general words; requireSeen refuses who does not see the work, as if it were not there
    WppChoreLook: {
        reason: () => ec.l10n.localize(ec.resource.script("component://mr-mantle/service/mantle/work/ChoreLooks.js").ELSEWHERE),
        requireSeen: workEffortId => {
            if (ec.resource.script("component://mr-mantle/service/mantle/work/ChoreAccess.js").seenTask(workEffortId)) return
            denied("RECORD_UNAVAILABLE", ec.resource.script("component://mr-mantle/service/mantle/work/StatusWords.js").missing(workEffortId))
        }
    }
}
// The step policy's fields beyond People's (impl-maintenance P6, design-maintenance §4.3): a change of any starts the next policy
// row, and an execution's copy carries them. People's checklist steps leave them empty.
const stepFields = [
    "responseKindEnumId",
    "measurementTypeId",
    "measurementUomId",
    "minimumValue",
    "maximumValue",
    "evidenceRequired",
    "commentRequired",
    "waiverAllowed"
]
const sameValue = (a, b) => String(a ?? "") === String(b ?? "")
// the definition fields a node keeps in an execution (design-maintenance §4.2 step 2); everything else is fresh
const definitionFields = [
    "workEffortTypeEnumId",
    "purposeEnumId",
    "visibilityEnumId",
    "workTypeEnumId",
    "ownerPartyId",
    "priority",
    "sequenceNum",
    "workEffortName",
    "description",
    "location",
    "facilityId",
    "estimatedWorkTime",
    "estimatedSetupTime",
    "timeUomId"
]
const DAY = 24 * 60 * 60 * 1000
// the deepest a template tree is read
const maxDepth = 20

const ms = lib.ms
const {text, yes: truthy, nowMillis: nowMs} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const stamp = millis => (millis == null ? null : new Date(millis))
const openAt = lib.active
const processPolicyOf = (workEffortId, at = nowMs()) => {
    const policy = one(PROCESS, {workEffortId})
    return policy && openAt(policy, at) ? policy : null
}
const stepPolicyOf = (workEffortId, at = nowMs()) =>
    rows(STEP, {workEffortId}).find(row => openAt(row, at)) || null

// The same snapshot supplies the values and edit token, including a gap before a scheduled policy.
function stepPeriod(workEffortId, all = rows(STEP, {workEffortId}), at = nowMs()) {
    const policy = all.find(row => openAt(row, at)) || null
    return {policy, selection: periods.selection(all, "workEffortStepPolicyId", policy)}
}

// ===== the services' check =====
// The caller holds the permission of the policy using the template (PROCESS_UNAVAILABLE for a template with none in effect), and
// the process is one of theirs (requireProcess).
function requirePolicy(templateId) {
    const policy = processPolicyOf(templateId)
    const known = policy ? policies[policy.processPolicyEnumId] : null
    if (!policy || !known?.permission) denied("PROCESS_UNAVAILABLE", "Process " + templateId + " is not available")
    if (!ec.user.hasPermission(known.permission)) denied("PERMISSION_DENIED", "Changing this process needs " + known.permission)
    if (known.requireProcess) known.requireProcess(templateId)
    return policy
}
function template(workEffortId) {
    const row = workEffortId ? one(WORK, {workEffortId}) : null
    if (!row || row.isTemplate !== "Y") denied("PROCESS_UNAVAILABLE", "Process " + workEffortId + " is not available")
    return row
}

// ===== store#ProcessStep =====
// A step of a template tree: a new child WorkEffort of the root (or of parentWorkEffortId, a node of the same tree), or a change
// of one, with its step policy from now (the one in effect ends). With end, the step's policy ends now: the step is left out of
// new executions, its executions and history stay. dependsOnIds names the steps of the same tree it waits for (WeatDependsOn);
// a step of another tree is refused (DEPENDENCY_INVALID).
function storeStep(p) {
    const root = template(text(p.rootWorkEffortId))
    if (root.rootWorkEffortId && root.rootWorkEffortId !== root.workEffortId)
        denied("PROCESS_UNAVAILABLE", "Steps are added to a template's root")
    find(WORK, {workEffortId: root.workEffortId}).forNoKeyUpdate(true).one()
    const at = nowMs()
    const treeIds = new Set(rows(WORK, {rootWorkEffortId: root.workEffortId}).map(row => row.workEffortId))
    let stepId = text(p.workEffortId)
    if (stepId) {
        if (stepId === root.workEffortId || !treeIds.has(stepId)) denied("RECORD_UNAVAILABLE", "Step " + stepId + " is not a step of this process")
        find(WORK, {workEffortId: stepId}).forNoKeyUpdate(true).one()
        const all = rows(STEP, {workEffortId: stepId})
        const before = all.find(row => openAt(row, at))
        periods.check(p, all, "workEffortStepPolicyId", before, true)
        if (truthy(p.end)) {
            if (before)
                uncheckedCall("update#" + STEP, {
                    workEffortStepPolicyId: before.workEffortStepPolicyId,
                    thruDate: stamp(at)
                })
            return {workEffortId: stepId, ended: true}
        }
        const fields = {workEffortId: stepId}
        for (const field of ["workEffortName", "description", "sequenceNum", "estimatedWorkTime"])
            if (p[field] != null) fields[field] = p[field] === "" ? null : p[field]
        // a step of a template the caller has checked for its user, whose entity filters may list work alone
        if (Object.keys(fields).length > 1)
            ec.service.sync().name("update#" + WORK).parameters(fields).disableAuthz().throwOnError(true).call()
        const next = {
            isRequired: p.isRequired != null ? (truthy(p.isRequired) ? "Y" : "N") : before?.isRequired || "Y",
            roleTypeId: p.roleTypeId != null ? text(p.roleTypeId) || null : before?.roleTypeId || null,
            dueOffsetDays:
                p.dueOffsetDays != null && p.dueOffsetDays !== "" ? Number(p.dueOffsetDays) : (before?.dueOffsetDays ?? null)
        }
        for (const field of stepFields)
            next[field] = lib.given(p, field) ? (p[field] === "" ? null : p[field]) : (before?.[field] ?? null)
        const same =
            before &&
            before.isRequired === next.isRequired &&
            (before.roleTypeId || null) === next.roleTypeId &&
            (before.dueOffsetDays ?? null) === (next.dueOffsetDays ?? null) &&
            stepFields.every(field => sameValue(before[field], next[field]))
        if (!same) {
            const scheduled = all.filter(row => ms(row.fromDate) > at && openAt(row, ms(row.fromDate)))
                .sort((a, b) => ms(a.fromDate) - ms(b.fromDate))[0]
            if (before)
                uncheckedCall("update#" + STEP, {
                    workEffortStepPolicyId: before.workEffortStepPolicyId,
                    thruDate: stamp(at)
                })
            uncheckedCall("create#" + STEP, {
                workEffortId: stepId, fromDate: stamp(at), thruDate: before?.thruDate || scheduled?.fromDate || null,
                changeReason: text(p.changeReason) || null, ...next
            })
        }
    } else {
        const name = text(p.workEffortName)
        if (!name) denied("NAME_REQUIRED", "Name the step")
        const parentId = text(p.parentWorkEffortId) || root.workEffortId
        if (parentId !== root.workEffortId && !treeIds.has(parentId))
            denied("RECORD_UNAVAILABLE", "Step " + parentId + " is not a step of this process")
        stepId = uncheckedCall("create#" + WORK, {
            workEffortTypeEnumId: "WetTask",
            purposeEnumId: text(p.purposeEnumId) || root.purposeEnumId || null,
            parentWorkEffortId: parentId,
            rootWorkEffortId: root.workEffortId,
            ownerPartyId: root.ownerPartyId || null,
            isTemplate: "Y",
            statusId: "WeInPlanning",
            workEffortName: name,
            description: text(p.description) || null,
            sequenceNum: p.sequenceNum != null && p.sequenceNum !== "" ? Number(p.sequenceNum) : null,
            estimatedWorkTime: p.estimatedWorkTime != null && p.estimatedWorkTime !== "" ? p.estimatedWorkTime : null
        }).workEffortId
        const created = {
            workEffortId: stepId,
            changeReason: text(p.changeReason) || null,
            fromDate: stamp(at),
            isRequired: p.isRequired != null ? (truthy(p.isRequired) ? "Y" : "N") : "Y",
            roleTypeId: text(p.roleTypeId) || null,
            dueOffsetDays: p.dueOffsetDays != null && p.dueOffsetDays !== "" ? Number(p.dueOffsetDays) : null
        }
        for (const field of stepFields) if (p[field] != null && p[field] !== "") created[field] = p[field]
        uncheckedCall("create#" + STEP, created)
        treeIds.add(stepId)
    }
    if (p.dependsOnIds != null) {
        const wanted = Array.from(p.dependsOnIds || [])
            .map(text)
            .filter(Boolean)
        for (const id of wanted) {
            if (id === stepId || !treeIds.has(id))
                denied("DEPENDENCY_INVALID", "A step waits only for another step of its process")
            if (dependsOn(id, stepId, treeIds)) denied("DEPENDENCY_INVALID", "A step cannot wait for a step that waits for it")
        }
        const current = rows(ASSOC, {workEffortId: stepId, workEffortAssocTypeEnumId: "WeatDependsOn"}).filter(row =>
            openAt(row, at)
        )
        for (const row of current)
            if (!wanted.includes(row.toWorkEffortId))
                uncheckedCall("update#" + ASSOC, {workEffortAssocId: row.workEffortAssocId, thruDate: stamp(at)})
        for (const id of wanted)
            if (!current.some(row => row.toWorkEffortId === id))
                uncheckedCall("create#" + ASSOC, {
                    workEffortId: stepId,
                    toWorkEffortId: id,
                    workEffortAssocTypeEnumId: "WeatDependsOn",
                    fromDate: stamp(at)
                })
    }
    return {workEffortId: stepId, ended: false, stepSelection: stepPeriod(stepId).selection}
}
// whether fromId waits for toId, at any remove, within the tree
function dependsOn(fromId, toId, treeIds, seen = new Set()) {
    if (fromId === toId) return true
    if (seen.has(fromId)) return false
    seen.add(fromId)
    return rows(ASSOC, {workEffortId: fromId, workEffortAssocTypeEnumId: "WeatDependsOn"})
        .filter(row => openAt(row, nowMs()) && treeIds.has(row.toWorkEffortId))
        .some(row => dependsOn(row.toWorkEffortId, toId, treeIds, seen))
}

// ===== instantiate#WorkProcess =====
// The template's tree in effect at the time: the root, and each child whose step policy is in effect (a node with no policy, a
// group, is kept), breadth first, a child left out with its sub-steps.
function treeOf(root, at) {
    const nodes = [root]
    let level = [root.workEffortId]
    for (let depth = 0; level.length && depth < maxDepth; depth++) {
        const children = Array.from(
            find(WORK).condition("parentWorkEffortId", "in", level).orderBy(["sequenceNum", "workEffortId"]).list()
        ).filter(row => row.rootWorkEffortId === root.workEffortId && row.workEffortId !== root.workEffortId)
        const kept = children.filter(row => {
            const stepRows = rows(STEP, {workEffortId: row.workEffortId})
            return !stepRows.length || stepRows.some(policy => openAt(policy, at))
        })
        nodes.push(...kept)
        level = kept.map(row => row.workEffortId)
    }
    return nodes
}
// The answer of an execution made earlier under the key: its root and the id map read back from its WeatBasedOn links.
function earlierExecution(operationKey) {
    const policy = rows(PROCESS, {operationKey})[0]
    if (!policy) return null
    const root = one(WORK, {workEffortId: policy.workEffortId})
    const nodeIds = [root.workEffortId].concat(rows(WORK, {rootWorkEffortId: root.workEffortId}).map(row => row.workEffortId))
    const idMap = {}
    for (const row of Array.from(
        find(ASSOC).condition("workEffortId", "in", nodeIds).condition("workEffortAssocTypeEnumId", "WeatBasedOn").list()
    ))
        idMap[row.toWorkEffortId] = row.workEffortId
    return {workEffortId: root.workEffortId, idMap, repeated: true}
}
// The two-pass copy (design-maintenance §4.2): the template (isTemplate Y, its process policy in effect) and its tree in effect
// into fresh WorkEfforts. rootFields override the new root's name, description and owner; startDate (now when empty) is the base
// of the due offsets; roleParties names the party assigned to each role (roleTypeId to partyId). A retry with operationKey
// answers the first root (repeated).
function instantiate(p) {
    const templateRoot = template(text(p.templateWorkEffortId))
    const at = nowMs()
    const policy = processPolicyOf(templateRoot.workEffortId, at)
    if (!policy) denied("PROCESS_UNAVAILABLE", "Process " + templateRoot.workEffortId + " is not in use")
    const operationKey = text(p.operationKey) || null
    if (operationKey) {
        const earlier = earlierExecution(operationKey)
        if (earlier) return earlier
    }
    const startMs = p.startDate == null || p.startDate === "" ? at : ms(p.startDate)
    const roleParties = p.roleParties && typeof p.roleParties === "object" ? p.roleParties : {}
    const rootFields = p.rootFields && typeof p.rootFields === "object" ? p.rootFields : {}
    const nodes = treeOf(templateRoot, at)
    const idMap = {}
    const steps = {}
    // pass one: each node's definition fields into a fresh WorkEffort, children after their parent
    for (const node of nodes) {
        const isRoot = node.workEffortId === templateRoot.workEffortId
        const fields = {}
        for (const field of definitionFields) if (node[field] != null) fields[field] = node[field]
        if (isRoot)
            for (const field of ["workEffortName", "description", "ownerPartyId"])
                if (rootFields[field] != null) fields[field] = rootFields[field]
        const stepPolicy = isRoot ? null : stepPolicyOf(node.workEffortId, at)
        steps[node.workEffortId] = stepPolicy
        Object.assign(fields, {
            isTemplate: "N",
            statusId: "WeInPlanning",
            resolutionEnumId: "WerUnresolved",
            percentComplete: null,
            parentWorkEffortId: isRoot ? null : idMap[node.parentWorkEffortId],
            rootWorkEffortId: isRoot ? null : idMap[templateRoot.workEffortId],
            remainingWorkTime: fields.estimatedWorkTime ?? null,
            estimatedStartDate: stamp(startMs),
            estimatedCompletionDate:
                stepPolicy?.dueOffsetDays != null ? stamp(startMs + Number(stepPolicy.dueOffsetDays) * DAY) : null
        })
        idMap[node.workEffortId] = uncheckedCall("create#" + WORK, fields).workEffortId
    }
    const rootId = idMap[templateRoot.workEffortId]
    // the execution's policy before its steps are assigned, so an assignment's notice knows whose work it is (People's lifecycle
    // work is told on its own topic, impl-people P8)
    uncheckedCall("create#" + PROCESS, {
        workEffortId: rootId,
        fromDate: stamp(at),
        processPolicyEnumId: policy.processPolicyEnumId,
        guardsExecution: policy.guardsExecution || "N",
        operationKey
    })
    // pass two: the dependencies inside the tree remapped, one WeatBasedOn link per node, the policies, the assignments
    const templateIds = nodes.map(node => node.workEffortId)
    for (const edge of Array.from(
        find(ASSOC).condition("workEffortId", "in", templateIds).condition("workEffortAssocTypeEnumId", "WeatDependsOn").list()
    ).filter(row => openAt(row, at) && idMap[row.toWorkEffortId]))
        uncheckedCall("create#" + ASSOC, {
            workEffortId: idMap[edge.workEffortId],
            toWorkEffortId: idMap[edge.toWorkEffortId],
            workEffortAssocTypeEnumId: "WeatDependsOn",
            fromDate: stamp(at),
            lagDays: edge.lagDays ?? null
        })
    for (const node of nodes) {
        uncheckedCall("create#" + ASSOC, {
            workEffortId: idMap[node.workEffortId],
            toWorkEffortId: node.workEffortId,
            workEffortAssocTypeEnumId: "WeatBasedOn",
            fromDate: stamp(at)
        })
        const stepPolicy = steps[node.workEffortId]
        if (stepPolicy) {
            const copied = {
                workEffortId: idMap[node.workEffortId],
                fromDate: stamp(at),
                isRequired: stepPolicy.isRequired,
                roleTypeId: stepPolicy.roleTypeId,
                dueOffsetDays: stepPolicy.dueOffsetDays
            }
            for (const field of stepFields) if (stepPolicy[field] != null) copied[field] = stepPolicy[field]
            uncheckedCall("create#" + STEP, copied)
        }
        const partyId = stepPolicy?.roleTypeId ? text(roleParties[stepPolicy.roleTypeId]) : ""
        if (partyId)
            uncheckedCall("create#" + PARTY, {
                workEffortId: idMap[node.workEffortId],
                partyId,
                roleTypeId: "Assignee",
                fromDate: stamp(at),
                statusId: "WeptAssigned"
            })
    }
    return {workEffortId: rootId, idMap, repeated: false}
}

// ===== check#ManagedWork =====
// The owner's way through (impl-maintenance P7, F159): a managed record's own service, having checked its caller, calls a guarded
// generic service (the time services from Maintenance's time entry points) inside asManagedOwner, which admits the work of the roots
// it names for that call alone. It is held in the execution context's user map, which no caller's parameters reach, and restored
// when the call returns.
const PASS = "managedWorkPass"
function passedRoots() {
    const value = ec.user.context.get(PASS)
    return value ? String(value).split(",").filter(Boolean) : []
}
function asManagedOwner(workEffortIds, body) {
    const before = ec.user.context.get(PASS) ?? null
    const ids = Array.from(workEffortIds || []).filter(Boolean)
    const roots = ids.length
        ? Array.from(find(WORK).condition("workEffortId", "in", ids).selectField("workEffortId,rootWorkEffortId").list()).map(
              row => row.rootWorkEffortId || row.workEffortId
          )
        : []
    ec.user.context.put(PASS, Array.from(new Set(passedRoots().concat(roots))).join(","))
    try {
        return body()
    } finally {
        if (before == null) ec.user.context.remove(PASS)
        else ec.user.context.put(PASS, before)
    }
}
// Whether work is managed (impl-people §4, impl-maintenance §4): its own process policy, its root's or its parent's guards
// execution, or its root has a work order (Maintenance's record, when it is defined). Refused with MANAGED_WORK. Work of a root
// its owner passes through (asManagedOwner) is not refused.
const managedReason = workEffortIds => managedBy(workEffortIds)?.reason ?? null
// What the policy that guards work says of it in its own words; null where it has none, as a work order's
const ownReason = workEffortIds => managedBy(workEffortIds)?.policy?.reason?.() ?? null
// The same with the policy's own answers: {reason, policy, workEffortId}, the last two for work that a policy guards; null for work that is not managed
function managedBy(workEffortIds) {
    let ids = Array.from(new Set(workEffortIds.filter(Boolean)))
    if (!ids.length) return null
    const at = nowMs()
    let work = Array.from(
        find(WORK).condition("workEffortId", "in", ids).selectField("workEffortId,rootWorkEffortId,parentWorkEffortId").list()
    )
    const passed = passedRoots()
    if (passed.length) {
        const rootOf = id => {
            const row = work.find(item => item.workEffortId === id)
            return row ? row.rootWorkEffortId || row.workEffortId : id
        }
        ids = ids.filter(id => !passed.includes(rootOf(id)))
        work = work.filter(row => ids.includes(row.workEffortId))
        if (!ids.length) return null
    }
    const related = Array.from(
        new Set(ids.concat(work.flatMap(row => [row.rootWorkEffortId, row.parentWorkEffortId]).filter(Boolean)))
    )
    const guard = Array.from(
        find(PROCESS).condition("workEffortId", "in", related).condition("guardsExecution", "Y").list()
    ).find(row => openAt(row, at))
    if (guard) {
        const policy = policies[guard.processPolicyEnumId]
        const reason = policy?.reason?.() || "This work follows its process; change it there"
        return {reason, policy, workEffortId: guard.workEffortId}
    }
    if (ec.entity.isEntityDefined(WORK_ORDER)) {
        const roots = Array.from(new Set(work.map(row => row.rootWorkEffortId || row.workEffortId)))
        const order = roots.length ? Array.from(find(WORK_ORDER).condition("workEffortId", "in", roots).limit(1).list())[0] : null
        if (order) {
            const {isHousehold} = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
            const isHome = isHousehold(one(WORK, {workEffortId: order.workEffortId})?.organizationPartyId)
            return {
                reason: isHome
                    ? ec.l10n.localize("This is a repair or care of the household; it is changed on its own page")
                    : "This work is a work order's; change it from the work order"
            }
        }
    }
    return null
}
// The managed ones among several work efforts, read in a few queries, by the same rule (a list's or a Today's filter: Maintenance's
// P3 leaves managed work out of the generic lists, which an app's own source lists instead).
function managedIds(workEffortIds) {
    const wanted = Array.from(new Set(Array.from(workEffortIds || []).filter(Boolean)))
    if (!wanted.length) return []
    const at = nowMs()
    const work = Array.from(
        find(WORK).condition("workEffortId", "in", wanted).selectField("workEffortId,rootWorkEffortId,parentWorkEffortId").list()
    )
    const related = Array.from(
        new Set(wanted.concat(work.flatMap(row => [row.rootWorkEffortId, row.parentWorkEffortId]).filter(Boolean)))
    )
    const guarded = new Set(
        Array.from(find(PROCESS).condition("workEffortId", "in", related).condition("guardsExecution", "Y").list())
            .filter(row => openAt(row, at))
            .map(row => row.workEffortId)
    )
    const roots = Array.from(new Set(work.map(row => row.rootWorkEffortId || row.workEffortId)))
    const orders =
        ec.entity.isEntityDefined(WORK_ORDER) && roots.length
            ? new Set(
                  Array.from(find(WORK_ORDER).condition("workEffortId", "in", roots).selectField("workEffortId").list()).map(
                      row => row.workEffortId
                  )
              )
            : new Set()
    return work
        .filter(
            row =>
                [row.workEffortId, row.rootWorkEffortId, row.parentWorkEffortId].some(id => id && guarded.has(id)) ||
                orders.has(row.rootWorkEffortId || row.workEffortId)
        )
        .map(row => row.workEffortId)
}
function checkManagedWork(p) {
    const ids = [text(p.workEffortId)].concat(Array.from(p.workEffortIdList || []).map(text))
    const managed = managedBy(ids)
    managed?.policy?.requireSeen?.(managed.workEffortId)
    if (managed) denied("MANAGED_WORK", managed.reason)
    return {managed: false}
}

// ===== the services =====
// A policy with its own checked path (Maintenance's procedures) runs it; any other is People's path, as built.
function checkedPathOf(templateId) {
    const policy = templateId ? processPolicyOf(templateId) : null
    const known = policy ? policies[policy.processPolicyEnumId] : null
    return known?.checkedPath ? ec.resource.script(known.checkedPath) : null
}
function storeProcessStep(p) {
    const checked = checkedPathOf(text(p.rootWorkEffortId))
    if (checked) return checked.execute("storeProcessStep", p)
    requirePolicy(text(p.rootWorkEffortId))
    return storeStep(p)
}
function instantiateWorkProcess(p) {
    const checked = checkedPathOf(text(p.templateWorkEffortId))
    if (checked) return checked.execute("instantiateProcedure", p)
    requirePolicy(text(p.templateWorkEffortId))
    return instantiate(p)
}

const operations = {storeProcessStep, instantiateWorkProcess, checkManagedWork}
;({
    execute: (op, parameters) => {
        if (!Object.hasOwn(operations, op)) throw new Error("Unknown work process operation " + op)
        return operations[op](parameters || {})
    },
    // for a Mantle owner that checked its own records (People's Checklists.js)
    storeStep,
    instantiate,
    processPolicyOf,
    // impl-maintenance P6: the policies table, the step fields and the tree read for a policy's checked path
    policies,
    stepFields,
    treeOf,
    dependsOn,
    stepPolicyOf,
    stepPeriod,
    managedReason,
    ownReason,
    managedIds,
    // impl-maintenance P7: an owner's call of a guarded generic service on its own managed work, and the roots it passes now
    asManagedOwner,
    passedRoots
})
