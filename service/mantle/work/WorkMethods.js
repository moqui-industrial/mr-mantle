// The method facts of a routing, its operations and the operation templates: WorkEffortMethod, the extension of the work
// effort that holds them, and WorkEffortMethodPredecessor (plans/archive/Data-Model-Review2.md step 3). A work effort is read here
// with them under the names the routing services take and answer (methodDraft, methodWorkCenterId, methodPredecessorIds as
// comma separated text), and a write under those names is parted between the entities. The caller checks access and locks
// the routing.
const {find, rows, call, map, ms, audit} = ec.resource.script("component://mr-mantle/service/mantle/product/MethodPolicy.js")
const W = "mantle.work.effort.WorkEffort"
const METHOD = "mantle.work.method.WorkEffortMethod"
const PREDECESSOR = "mantle.work.method.WorkEffortMethodPredecessor"
const methodFields = {
    methodDraft: "draft",
    methodRemoved: "removed",
    methodArchived: "archived",
    methodFromDate: "fromDate",
    methodBatchQuantity: "batchQuantity",
    methodQuantityUomId: "quantityUomId",
    methodMachineSetupTime: "machineSetupTime",
    methodMachineRunTime: "machineRunTime",
    methodWorkCenterId: "workCenterFacilityId",
    methodWorkCenterNotNeeded: "workCenterNotNeeded",
    methodSourceWorkEffortId: "sourceWorkEffortId",
    methodRequiredEvidence: "requiredEvidence",
    methodInspectionTemplateId: "inspectionTemplateId",
    methodChangeReason: "changeReason"
}
const PREDECESSORS = "methodPredecessorIds"
const idsOf = text => [...new Set(String(text || "").split(",").map(id => id.trim()).filter(Boolean))].sort()

// The work efforts (rows or maps) as maps with their method facts; one with none has them empty. methodStamp is when they
// last changed, for a revision of the whole.
function read(workEfforts) {
    const out = Array.from(workEfforts).map(row => Object.assign({}, map(row)))
    const ids = out.map(row => row.workEffortId)
    if (!ids.length) return out
    const among = entity => find(entity).condition("workEffortId", "in", ids)
    const methods = new Map(Array.from(among(METHOD).list()).map(row => [row.workEffortId, row]))
    const predecessors = new Map()
    for (const row of among(PREDECESSOR).orderBy("predecessorWorkEffortId").list()) {
        if (!predecessors.has(row.workEffortId)) predecessors.set(row.workEffortId, [])
        predecessors.get(row.workEffortId).push(row.predecessorWorkEffortId)
    }
    for (const row of out) {
        const method = methods.get(row.workEffortId)
        for (const [name, field] of Object.entries(methodFields)) row[name] = method?.[field] ?? null
        row[PREDECESSORS] = (predecessors.get(row.workEffortId) || []).join(",") || null
        row.methodStamp = method ? ms(method.lastUpdatedStamp) : null
    }
    return out
}
const withMethod = row => (row ? read([row])[0] : null)
const one = workEffortId => (workEffortId ? withMethod(rows(W, {workEffortId})[0]) : null)

// Create or update a work effort and its method facts from one map; the reason goes to the audit log of each field. A
// field the map does not have keeps its value. Out: the work effort's id.
function store(create, data, why) {
    const work = {},
        method = {}
    for (const [name, value] of Object.entries(data))
        if (methodFields[name]) method[methodFields[name]] = value
        else if (name !== PREDECESSORS && name !== "methodStamp") work[name] = value
    let workEffortId = data.workEffortId
    if (create) workEffortId = call("create#" + W, work).workEffortId || workEffortId
    else if (Object.keys(work).length > 1) call("update#" + W, work)
    audit([...Object.keys(method), "predecessorWorkEffortId"], why)
    const current = find(METHOD, {workEffortId}).one()
    if (!current) call("create#" + METHOD, Object.assign({workEffortId}, method))
    else if (Object.keys(method).length) call("update#" + METHOD, Object.assign({workEffortId}, method))
    if (Object.keys(data).includes(PREDECESSORS)) {
        const wanted = idsOf(data[PREDECESSORS])
        const had = rows(PREDECESSOR, {workEffortId}).map(row => row.predecessorWorkEffortId)
        for (const predecessorWorkEffortId of had.filter(id => !wanted.includes(id)))
            call("delete#" + PREDECESSOR, {workEffortId, predecessorWorkEffortId})
        for (const predecessorWorkEffortId of wanted.filter(id => !had.includes(id)))
            call("create#" + PREDECESSOR, {workEffortId, predecessorWorkEffortId})
    }
    return workEffortId
}
;({METHOD, PREDECESSOR, methodFields, idsOf, read, withMethod, one, store})
