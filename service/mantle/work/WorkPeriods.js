// A task has one plan item of each kind at a time, even across projects. Other links are
// independent by both ends. Serialize on the task even for the first insertion.
const {find, rows, ms, denied} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const end = row => ms(row.thruDate) ?? Infinity
function association({workEffortId, toWorkEffortId, workEffortAssocTypeEnumId}, row, original) {
    const key = {toWorkEffortId, workEffortAssocTypeEnumId}
    if (!["WeatSprint", "WeatMilestone", "WeatRelease", "WeatComponent"].includes(workEffortAssocTypeEnumId))
        key.workEffortId = workEffortId
    const task = find("mantle.work.effort.WorkEffort", {workEffortId: toWorkEffortId}).forNoKeyUpdate(true).one()
    if (!task) denied("RECORD_UNAVAILABLE", "Choose an existing work effort")
    guard("mantle.work.effort.WorkEffortAssoc", key, "workEffortAssocId", row, original)
}
function lockWork(workEffortId) {
    if (!find("mantle.work.effort.WorkEffort", {workEffortId}).forNoKeyUpdate(true).one())
        denied("RECORD_UNAVAILABLE", "Choose an existing work effort")
}
function link(entity, key, id, row, original, startField) {
    lockWork(key.workEffortId)
    guard(entity, key, id, row, original, startField)
}
function guard(entity, key, id, row, original, startField = "fromDate") {
    if (original) {
        const stored = find(entity, {[id]: row[id]}).forUpdate(true).one()
        if (!stored || ms(stored[startField]) !== ms(original[startField]) || end(stored) !== end(original))
            denied("STALE_REVISION", "The assignment changed. Reload before saving")
    }
    const start = ms(row[startField])
    if (!Number.isFinite(start) || !(start <= end(row))) denied("VALUE_INVALID", "Check the assignment dates")
    for (const other of rows(entity, key)) {
        if (row[id] !== other[id] && Math.max(start, ms(other[startField])) < Math.min(end(row), end(other)))
            denied("DATED_OVERLAP", "This assignment overlaps another period")
    }
}
;({association, guard, lockWork, link})
