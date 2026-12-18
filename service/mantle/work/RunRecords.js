// The records of a production run and its operations: the work effort with what only a run has (ProductionRun, and the
// methods it was read from, ProductionRunMethod) or only its operation (ProductionOperation), the extensions of
// plans/archive/Data-Model-Review2.md step 3. They are read with the work effort in one view, WorkEffortAndProduction, under the
// names the production services take and answer (productionRevision, productionReleaseDate, operationSequenceNum), and a
// write under those names is parted between the entities. A run made by the legacy services has neither row until a
// production service writes one of their fields. The caller checks access.
const {find, one, rows, call} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const WORK = "mantle.work.effort.WorkEffort"
const VIEW = "mantle.work.production.WorkEffortAndProduction"
const RUN = "mantle.work.production.ProductionRun"
const OPERATION = "mantle.work.production.ProductionOperation"
const RUN_METHOD = "mantle.work.production.ProductionRunMethod"
const runFields = {
    productionRevision: "revision",
    productionMethodDate: "methodDate",
    productionReleaseDate: "releaseDate",
    productionGatesDate: "gatesDate",
    productBomId: "productBomId",
    productionRoutingId: "routingWorkEffortId",
    productStandardCostId: "productStandardCostId",
    demandOrderId: "demandOrderId",
    demandOrderItemSeqId: "demandOrderItemSeqId",
    demandRequirementId: "demandRequirementId",
    productionSourceRunId: "sourceWorkEffortId",
    productionSourceEnumId: "sourceEnumId",
    productionCostClosedDate: "costClosedDate",
    productionCostCloseTransId: "costCloseTransId",
    productionAllocationPolicyId: "productionAllocationPolicyId",
    productionCostReviewStatusId: "costReviewStatusId",
    productionCostAccountingDate: "costAccountingDate",
    productionCostReviewNote: "costReviewNote"
}
const operationFields = {
    routingOperationWorkEffortId: "routingOperationWorkEffortId",
    operationSequenceNum: "sequenceNum",
    workCenterFacilityId: "workCenterFacilityId",
    scheduleRevision: "scheduleRevision",
    productionGoodQuantity: "goodQuantity",
    productionLossQuantity: "lossQuantity",
    productionStartOverride: "startOverride",
    productionStartOverrideChecks: "startOverrideChecks"
}
const REASON = "_changeReason"

// A run or operation by its id, its work effort locked first when asked (a view over optional rows takes no lock).
function read(workEffortId, lock = false) {
    if (workEffortId == null || workEffortId === "") return null
    if (lock && !find(WORK, {workEffortId}).selectField("workEffortId").forUpdate(true).one()) return null
    return one(VIEW, {workEffortId})
}
// The methods a run was read from, in order: {bomIds, routingIds}, or null for a run with none.
function methodRefs(workEffortId) {
    const found = Array.from(find(RUN_METHOD, {workEffortId}).orderBy("sequenceNum").list())
    if (!found.length) return null
    return {
        bomIds: found.map(row => row.productBomId).filter(Boolean),
        routingIds: found.map(row => row.routingWorkEffortId).filter(Boolean)
    }
}
function storeMethodRefs(workEffortId, refs) {
    find(RUN_METHOD, {workEffortId}).deleteAll()
    const methods = [
        ...(refs?.bomIds || []).map(productBomId => ({productBomId})),
        ...(refs?.routingIds || []).map(routingWorkEffortId => ({routingWorkEffortId}))
    ]
    methods.forEach((method, index) =>
        call("create#" + RUN_METHOD, Object.assign({workEffortId, sequenceNum: index + 1}, method))
    )
}
// The fields of an extension taken out of data, under their own names, with their change reasons.
function part(data, fields) {
    const out = {}
    for (const name of Object.keys(data)) {
        const base = name.endsWith(REASON) ? name.slice(0, -REASON.length) : name
        if (!fields[base]) continue
        out[fields[base] + (base === name ? "" : REASON)] = data[name]
        delete data[name]
    }
    return out
}
function extend(entityName, workEffortId, data) {
    if (!Object.keys(data).length) return
    const verb = find(entityName, {workEffortId}).count() ? "update#" : "create#"
    call(verb + entityName, Object.assign({workEffortId}, data))
}
function store(verb, given) {
    const data = Object.assign({}, given),
        refs = data.productionMethodRefs
    delete data.productionMethodRefs
    const run = part(data, runFields),
        operation = part(data, operationFields)
    let workEffortId = data.workEffortId
    if (verb === "create#") workEffortId = call("create#" + WORK, data).workEffortId || workEffortId
    else if (Object.keys(data).length > 1) call("update#" + WORK, data)
    extend(RUN, workEffortId, run)
    extend(OPERATION, workEffortId, operation)
    if (refs !== undefined) storeMethodRefs(workEffortId, refs)
    return {workEffortId}
}
// A run made by Mantle's own service with the work effort's fields of the map, then given the rest.
function createRun(given) {
    const own = {workEffortId: null},
        work = {}
    for (const [name, value] of Object.entries(given))
        (runFields[name] || name === "productionMethodRefs" ? own : work)[name] = value
    own.workEffortId = call("mantle.work.ManufacturingServices.create#ProductionRun", work).workEffortId
    return update(own)
}
const create = data => store("create#", data)
const update = data => store("update#", data)
;({VIEW, RUN, OPERATION, runFields, operationFields, read, methodRefs, createRun, create, update})
