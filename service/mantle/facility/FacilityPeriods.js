// Link writers lock the facility, including when the link has no rows yet. The caller supplies the
// business match, so two different groups, purposes or roles can coexist. Only integrity reads bypass filters.
const {denied, find, ms} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")

function lockFacility(facilityId) {
    if (!find("mantle.facility.Facility", {facilityId}).forUpdate(true).one())
        denied("FACILITY_PERIOD_OWNER", "Choose an existing facility")
}

function guard(name, scope, row, original) {
    const start = ms(row.fromDate)
    const end = ms(row.thruDate) ?? Infinity
    if (!Number.isFinite(start) || !(start <= end)) denied("FACILITY_PERIOD_DATES", "Check the dates of this facility link")
    lockFacility(scope.facilityId)

    const entity = "mantle.facility." + name
    const id = name[0].toLowerCase() + name.slice(1) + "Id"
    if (original) {
        // The entity writer can have read its original before waiting for the facility lock.
        const saved = find(entity, {[id]: row[id]}).forUpdate(true).one()
        if (!saved || ms(saved.fromDate) !== ms(original.fromDate) || ms(saved.thruDate) !== ms(original.thruDate))
            denied("FACILITY_PERIOD_CHANGED", "The facility link changed. Refresh before saving")
    }
    if (start === end) return
    const others = find(entity, scope)
    if (row[id]) others.condition(id, "!=", row[id])
    if (row.thruDate != null) others.condition("fromDate", "<", row.thruDate)
    const merge = ec.resource.script("component://mr-mantle/service/mantle/PeriodGuard.js")
    for (const other of others.list()) {
        const until = ms(other.thruDate) ?? Infinity
        // a merge keeps the duplicates' shared past
        if (merge.merging() && merge.pastOverlap(row, other)) continue
        if (until > start && until > ms(other.fromDate))
            denied("FACILITY_PERIOD_OVERLAP", "This facility link overlaps an existing period")
    }
}

;({guard, lockFacility})
