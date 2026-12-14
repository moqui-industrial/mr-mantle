// A production run or picklist holds equipment for its assignment interval. Events reserve
// their meeting span through ResourcePolicy, not the time between requesting and releasing.
const {find, ms, denied} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const work = "mantle.work.effort.WorkEffort"
const booking = "mantle.work.effort.WorkEffortAssetAssign"
const end = row => ms(row.thruDate) ?? Infinity
function exclusiveGroup(effort) {
    if (effort?.purposeEnumId === "WepProductionRun" && ["WeInPlanning", "WeApproved", "WeInProgress", "WeOnHold"].includes(effort.statusId))
        return "production"
    if (effort?.purposeEnumId === "WepShipmentShip" && !["WeComplete", "WeClosed", "WeCancelled"].includes(effort.statusId))
        return "shipping"
    return null
}
function guard(row, original) {
    const {workEffortAssetAssignId, workEffortId, assetId} = row
    const start = ms(row.fromDate)
    if (!Number.isFinite(start) || !(start <= end(row))) denied("VALUE_INVALID", "Check the equipment assignment dates")
    // Serialize on the equipment, including the first booking where there is no assignment row to lock.
    if (!find("mantle.product.asset.Asset", {assetId}).forNoKeyUpdate(true).one())
        denied("RECORD_UNAVAILABLE", "Choose existing equipment")
    if (original) {
        const stored = find(booking, {workEffortAssetAssignId}).forUpdate(true).one()
        if (!stored || ms(stored.fromDate) !== ms(original.fromDate) || end(stored) !== end(original) || stored.statusId !== original.statusId)
            denied("STALE_REVISION", "The equipment assignment changed. Reload before saving")
    }
    if (start === end(row) || row.statusId === "WeaaRequestDenied") return
    const group = exclusiveGroup(find(work, {workEffortId}).one())
    const query = find(booking, {assetId})
    if (!group) query.condition("workEffortId", workEffortId)
    if (row.thruDate != null) query.condition("fromDate", "less", row.thruDate)
    const overlaps = Array.from(query.list()).filter(other =>
        other.workEffortAssetAssignId !== workEffortAssetAssignId && other.statusId !== "WeaaRequestDenied" &&
        Math.max(start, ms(other.fromDate)) < Math.min(end(row), end(other))
    )
    if (overlaps.some(other => other.workEffortId === workEffortId))
        denied("DATED_OVERLAP", "This equipment is already assigned over those dates")
    if (!group || !overlaps.length) return
    const efforts = find(work).condition("workEffortId", "in", overlaps.map(other => other.workEffortId)).list()
    if (Array.from(efforts).some(other => exclusiveGroup(other) === group))
        denied(group === "production" ? "EQUIPMENT_OVERLAP" : "EQUIPMENT_BUSY", "Another assignment holds this equipment over those dates")
}
;({guard})
