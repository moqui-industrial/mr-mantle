// A production run or picklist holds equipment for its assignment interval. Events reserve
// their meeting span through ResourcePolicy, not the time between requesting and releasing.
const {find, rows, denied} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const periods = ec.resource.script("component://mr-mantle/service/mantle/PeriodGuard.js")
const work = "mantle.work.effort.WorkEffort"
const booking = "mantle.work.effort.WorkEffortAssetAssign"
const free = row => row.statusId === "WeaaRequestDenied"
function exclusiveGroup(effort) {
    if (
        effort?.purposeEnumId === "WepProductionRun" &&
        ["WeInPlanning", "WeApproved", "WeInProgress", "WeOnHold"].includes(effort.statusId)
    )
        return "production"
    if (effort?.purposeEnumId === "WepShipmentShip" && !["WeComplete", "WeClosed", "WeCancelled"].includes(effort.statusId))
        return "shipping"
    return null
}
// The group of work ("production", "shipping") in which other open work holds the assignment's equipment over its dates, else null
function heldElsewhere(row) {
    const {workEffortId, assetId} = row
    const group = exclusiveGroup(find(work, {workEffortId}).one())
    if (!group) return null
    const query = find(booking, {assetId}).condition("workEffortId", "!=", workEffortId)
    if (row.thruDate != null) query.condition("fromDate", "less", row.thruDate)
    const others = Array.from(query.list()).filter(other => !free(other) && periods.overlaps(row, other))
    if (!others.length) return null
    const efforts = find(work)
        .condition(
            "workEffortId",
            "in",
            others.map(other => other.workEffortId)
        )
        .list()
    return Array.from(efforts).some(other => exclusiveGroup(other) === group) ? group : null
}
function guard(row, original) {
    const {workEffortId, assetId} = row
    // Serialize on the equipment, including the first booking where there is no assignment row to lock.
    const key = {assetId, workEffortId}
    const checked = periods.guard(
        "mantle.product.asset.Asset",
        {assetId},
        booking,
        key,
        "workEffortAssetAssignId",
        row,
        original,
        {
            unchanged: ["statusId"],
            heldBefore: !!original && !free(original),
            others: () => (free(row) ? [] : rows(booking, key).filter(other => !free(other))),
            refusals: {
                parent: ["RECORD_UNAVAILABLE", "Choose existing equipment"],
                stale: ["STALE_REVISION", "The equipment assignment changed. Reload before saving"],
                dates: ["VALUE_INVALID", "Check the equipment assignment dates"],
                overlap: ["DATED_OVERLAP", "This equipment is already assigned over those dates"]
            }
        }
    )
    if (!checked || free(row)) return
    // another production run or picklist holding it then
    const group = heldElsewhere(row)
    if (group)
        denied(
            group === "production" ? "EQUIPMENT_OVERLAP" : "EQUIPMENT_BUSY",
            "Another assignment holds this equipment over those dates"
        )
}
;({guard, heldElsewhere})
