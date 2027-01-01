// A task has one plan item of each kind at a time, even across projects. Other links are
// independent by both ends. Serialize on the task even for the first insertion.
const {find, denied} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const periods = ec.resource.script("component://mr-mantle/service/mantle/PeriodGuard.js")
const WORK = "mantle.work.effort.WorkEffort"
const refusals = {
    parent: ["RECORD_UNAVAILABLE", "Choose an existing work effort"],
    stale: ["STALE_REVISION", "The assignment changed. Reload before saving"],
    dates: ["VALUE_INVALID", "Check the assignment dates"],
    overlap: ["DATED_OVERLAP", "This assignment overlaps another period"]
}
function association({workEffortId, toWorkEffortId, workEffortAssocTypeEnumId}, row, original) {
    const key = {toWorkEffortId, workEffortAssocTypeEnumId}
    if (!["WeatSprint", "WeatMilestone", "WeatRelease", "WeatComponent"].includes(workEffortAssocTypeEnumId))
        key.workEffortId = workEffortId
    periods.guard(
        WORK,
        {workEffortId: toWorkEffortId},
        "mantle.work.effort.WorkEffortAssoc",
        key,
        "workEffortAssocId",
        row,
        original,
        {refusals}
    )
}
function lockWork(workEffortId) {
    // one time of a chore: the chore first (ChoreTimes.js)
    ec.resource.script("component://mr-mantle/service/mantle/work/ChoreTimes.js").holdChoreOf(workEffortId)
    if (!find(WORK, {workEffortId}).forNoKeyUpdate(true).one()) denied(...refusals.parent)
}
function link(entity, key, id, row, original, options = {}) {
    periods.guard(WORK, {workEffortId: key.workEffortId}, entity, key, id, row, original, {refusals, ...options})
}
;({association, lockWork, link})
