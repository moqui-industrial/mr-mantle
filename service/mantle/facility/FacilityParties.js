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

function checkMerge(toPartyId, fromPartyId, system) {
    const rows = find("mantle.facility.FacilityParty")
        .condition("partyId", "in", [toPartyId, fromPartyId])
        .orderBy("fromDate")
        .list()
    const ends = new Map()
    const approvals = new Set()
    const now = ms(ec.user.nowTimestamp)
    for (const row of rows) {
        const key = JSON.stringify([row.facilityId, row.roleTypeId])
        const finish = ms(row.thruDate) ?? Infinity
        if (finish === ms(row.fromDate)) continue
        if (ms(row.fromDate) < ends.get(key))
            denied("FACILITY_PERIOD_OVERLAP", "Resolve conflicting facility roles before merging")
        ends.set(key, finish)
        if (!system && row.partyId === fromPartyId && row.roleTypeId === "BookingApprover" && finish > now)
            approvals.add(row.facilityId)
    }
    // A user transferring booking authority needs the same access as store#ResourceApprover.
    if (approvals.size) {
        const policy = ec.resource.script("component://mr-mantle/service/mantle/work/ResourcePolicy.js")
        for (const facilityId of approvals) policy.requireEditor(policy.resourceOf({facilityId}))
    }
}

;({guard, checkMerge})
