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
function guard(entity, key, id, row, original) {
    if (original) {
        const stored = find(entity, {[id]: row[id]}).forUpdate(true).one()
        if (!stored || ms(stored.fromDate) !== ms(original.fromDate) || end(stored) !== end(original))
            denied("STALE_REVISION", "The assignment changed. Reload before saving")
    }
    const start = ms(row.fromDate)
    if (!Number.isFinite(start) || !(start <= end(row))) denied("VALUE_INVALID", "Check the assignment dates")
    for (const other of rows(entity, key)) {
        if (row[id] !== other[id] && Math.max(start, ms(other.fromDate)) < Math.min(end(row), end(other)))
            denied("DATED_OVERLAP", "This assignment overlaps another period")
    }
}
;({association, guard})
