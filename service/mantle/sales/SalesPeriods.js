// A deal has one selling organization, owner and team at a time. Contacts can serve together.
const {denied, find, ms} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const periods = ec.resource.script("component://mr-mantle/service/mantle/PeriodGuard.js")
const PARTY = "mantle.party.Party"
const ROLE = "mantle.sales.opportunity.SalesOpportunityParty"
function guard({salesOpportunityId, partyId, roleTypeId}, row, original) {
    // A merge locks the parties before moving their assignments and retains each period's ID.
    if (!original || partyId !== original.partyId) {
        const party = find(PARTY, {partyId}).forNoKeyUpdate(true).one()
        if (!party || party.mergedToPartyId) denied("PARTY_UNAVAILABLE", "Choose an available party")
        if (original && find(PARTY, {partyId: original.partyId}).one()?.mergedToPartyId !== partyId)
            denied("PARTY_MISMATCH", "Only a merge can transfer a deal role")
    }
    const key = {salesOpportunityId, roleTypeId}
    if (!["OrgInternal", "SalesRepresentative", "SalesTeam"].includes(roleTypeId)) key.partyId = partyId
    periods.guard("mantle.sales.opportunity.SalesOpportunity", {salesOpportunityId}, ROLE, key, "salesOpportunityPartyId", row, original)
    if (original && find(ROLE, {salesOpportunityPartyId: row.salesOpportunityPartyId}).one()?.partyId !== original.partyId)
        denied("STALE_REVISION", "The deal role changed. Reload before saving")
}

function checkMerge(toPartyId, fromPartyId) {
    const periods = find(ROLE).condition("partyId", "in", [toPartyId, fromPartyId]).orderBy("fromDate").list()
    const ends = new Map()
    for (const row of periods) {
        const key = JSON.stringify([row.salesOpportunityId, row.roleTypeId])
        const end = ms(row.thruDate) ?? Infinity
        if (end === ms(row.fromDate)) continue
        if (ms(row.fromDate) < ends.get(key))
            denied("DEAL_PERIOD_OVERLAP", "Resolve overlapping roles on the same deal before merging")
        ends.set(key, end)
    }
}
;({guard, checkMerge})
