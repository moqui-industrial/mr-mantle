// Link writers lock the facility, including when the link has no rows yet. The caller supplies the
// business match, so two different groups, purposes or roles can coexist. Only integrity reads bypass filters.
const {denied, find} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const periods = ec.resource.script("component://mr-mantle/service/mantle/PeriodGuard.js")

function lockFacility(facilityId) {
    if (!find("mantle.facility.Facility", {facilityId}).forUpdate(true).one())
        denied("FACILITY_PERIOD_OWNER", "Choose an existing facility")
}

function guard(name, scope, row, original) {
    const id = name[0].toLowerCase() + name.slice(1) + "Id"
    const {facilityId} = scope
    periods.guard("mantle.facility.Facility", {facilityId}, "mantle.facility." + name, scope, id, row, original, {
        lock: "update",
        refusals: {
            parent: ["FACILITY_PERIOD_OWNER", "Choose an existing facility"],
            stale: ["FACILITY_PERIOD_CHANGED", "The facility link changed. Refresh before saving"],
            dates: ["FACILITY_PERIOD_DATES", "Check the dates of this facility link"],
            overlap: ["FACILITY_PERIOD_OVERLAP", "This facility link overlaps an existing period"]
        }
    })
}

;({guard, lockFacility})
