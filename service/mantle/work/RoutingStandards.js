// Internal reads after a routing or production scope check. Runs keep using their own method date.
const {find, one, rows, map, ms, active} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const STANDARD = "mantle.work.method.RoutingOperationStandard"
const PREDECESSOR = "mantle.work.method.RoutingOperationPredecessor"
const WORK = "mantle.work.effort.WorkEffort"
const DECISION = "mantle.work.method.MethodReleaseDecision"
const ITEM = "mantle.work.method.MethodReleaseItem"
function releases(id) {
    return rows(DECISION, {methodEntityName: WORK, methodId: id}).sort((a, b) => ms(b.fromDate) - ms(a.fromDate))
}
function decisionAt(id, date) {
    return releases(id).find(row => ms(row.fromDate) <= ms(date))
}
function forRouting(id, date, decision = decisionAt(id, date)) {
    const standards = rows(STANDARD, {routingWorkEffortId: id}).filter(row => active(row, date)).map(map)
    if (!decision && !standards.length) return []
    if (!decision?.approvedByUserId || !decision.approvedDate || decision.methodEntityName !== WORK || decision.methodId !== id)
        throw new Error("Routing release evidence is unavailable")
    const items = rows(ITEM, {
        methodReleaseDecisionId: decision.methodReleaseDecisionId,
        lineEntityName: STANDARD,
        action: "start"
    })
    const approved = new Set(items.filter(item => ms(item.fromDate) === ms(decision.fromDate)).map(item => item.lineId))
    if (
        !standards.length ||
        items.length !== standards.length ||
        standards.some(
            row =>
                !approved.has(row.routingOperationStandardId) ||
                row.methodReleaseDecisionId !== decision.methodReleaseDecisionId ||
                ms(row.fromDate) !== ms(decision.fromDate)
        )
    )
        throw new Error("Routing operation standards do not match the release evidence")
    const operations = new Set(standards.map(row => row.routingOperationWorkEffortId))
    const byId = new Map(standards.map(row => [row.routingOperationStandardId, row]))
    for (const standard of standards) standard.predecessorIds = []
    const links = find(PREDECESSOR).condition("routingOperationStandardId", "in", Array.from(byId.keys()))
    for (const link of links.orderBy("sequenceNum").list()) {
        if (!operations.has(link.predecessorWorkEffortId)) throw new Error("Predecessor is outside this release")
        byId.get(link.routingOperationStandardId).predecessorIds.push(link.predecessorWorkEffortId)
    }
    return standards.sort((a, b) => a.sequenceNum - b.sequenceNum)
}
function forOperation(operation, date, cache) {
    if (!operation?.parentWorkEffortId) return null
    const key = ms(date) + "|" + operation.parentWorkEffortId
    if (!cache?.has(key)) {
        const rows = forRouting(operation.parentWorkEffortId, date)
        if (!cache) return rows.find(row => row.routingOperationWorkEffortId === operation.workEffortId)
        cache.set(key, new Map(rows.map(row => [row.routingOperationWorkEffortId, row])))
    }
    return cache.get(key).get(operation.workEffortId)
}

// An approval becomes immutable when its release items are written. Allow the same sequence in a data load.
function unstamped(methodReleaseDecisionId) {
    if (find(ITEM, {methodReleaseDecisionId}).count()) throw new Error("A stamped routing release cannot be extended")
}
function guardStandard(operation, row, original) {
    if (operation === "delete") throw new Error("A released routing standard cannot be removed")
    if (operation === "update") {
        if (ms(original.thruDate) === ms(row.thruDate)) return
        const releasing = Array.from(ec.artifactExecution.getStackArray() || []).some(
            frame => frame.typeEnumId === "AT_SERVICE" && frame.name === "mantle.work.RoutingServices.release#RoutingDraft"
        )
        if (!releasing || original.thruDate || ms(row.thruDate) <= ms(original.fromDate))
            throw new Error("Only the next routing release may close a standard")
        return
    }
    const decision = one(DECISION, {methodReleaseDecisionId: row.methodReleaseDecisionId})
    if (
        !decision?.approvedByUserId ||
        !decision.approvedDate ||
        decision.methodEntityName !== WORK ||
        decision.methodId !== row.routingWorkEffortId ||
        ms(decision.fromDate) !== ms(row.fromDate) ||
        !JSON.parse(decision.auditRefsJson || "{}").operations?.[row.routingOperationWorkEffortId]
    )
        throw new Error("A routing standard requires a matching release decision")
    unstamped(row.methodReleaseDecisionId)
}
function guardPredecessor(routingOperationStandardId, predecessorWorkEffortId) {
    const row = one(STANDARD, {routingOperationStandardId})
    if (!row) throw new Error("A predecessor requires a routing operation standard")
    unstamped(row.methodReleaseDecisionId)
    const previous = one(STANDARD, {
        methodReleaseDecisionId: row.methodReleaseDecisionId,
        routingOperationWorkEffortId: predecessorWorkEffortId
    })
    if (!previous || row.routingOperationWorkEffortId === predecessorWorkEffortId)
        throw new Error("Choose another operation in the same release")
}
;({STANDARD, PREDECESSOR, releases, decisionAt, forRouting, forOperation, guardStandard, guardPredecessor})
