// A merge holds both party locks. Every writer takes the party lock before the facility lock,
// so a new period cannot be stranded on the disabled party between preview and transfer.
const {denied, find, ms} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")

function guard(scope, row, original) {
    const party = find("mantle.party.Party", {partyId: scope.partyId}).forUpdate(true).one()
    if (!party || party.mergedToPartyId) denied("PARTY_UNAVAILABLE", "Choose an available party")
    if (original && original.partyId !== scope.partyId) {
        const former = find("mantle.party.Party", {partyId: original.partyId}).one()
        if (former?.mergedToPartyId !== scope.partyId) denied("FACILITY_PARTY", "Only a party merge can transfer a facility role")
    }
    ec.resource
        .script("component://mr-mantle/service/mantle/facility/FacilityPeriods.js")
        .guard("FacilityParty", scope, row, original)
}

function checkMerge(toPartyId, fromPartyId, system, write = false) {
    const rows = Array.from(find("mantle.facility.FacilityParty").condition("partyId", "in", [toPartyId, fromPartyId])
        .orderBy("fromDate").list())
    const now = ms(ec.user.nowTimestamp)
    // the shared past stands, a current duplicate of the same role is folded, any other current or future overlap is refused
    const refuse = () => denied("FACILITY_PERIOD_OVERLAP", "Resolve conflicting facility roles before merging")
    ec.resource.script("component://mr-mantle/service/mantle/PeriodGuard.js").mergePeriods(rows, toPartyId, fromPartyId,
        row => JSON.stringify([row.facilityId, row.roleTypeId]), () => true, refuse, write)
    const approvals = new Set()
    for (const row of rows) {
        const finish = ms(row.thruDate) ?? Infinity
        if (!system && row.partyId === fromPartyId && row.roleTypeId === "BookingApprover" && finish > now && finish > ms(row.fromDate))
            approvals.add(row.facilityId)
    }
    // A user transferring booking authority needs the same access as store#ResourceApprover.
    if (approvals.size) {
        const policy = ec.resource.script("component://mr-mantle/service/mantle/work/ResourcePolicy.js")
        for (const facilityId of approvals) policy.requireEditor(policy.resourceOf({facilityId}))
    }
}

;({guard, checkMerge})
