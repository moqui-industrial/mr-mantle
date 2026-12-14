// A deal has one selling organization, owner and team at a time. Contacts can serve together.
const periods = ec.resource.script("component://mr-mantle/service/mantle/PeriodGuard.js")
const ROLE = "mantle.sales.opportunity.SalesOpportunityParty"
function guard({salesOpportunityId, partyId, roleTypeId}, row, original) {
    const key = {salesOpportunityId, roleTypeId}
    if (!["OrgInternal", "SalesRepresentative", "SalesTeam"].includes(roleTypeId)) key.partyId = partyId
    // A merge locks the parties before moving their assignments and retains each period's ID.
    periods.guard(
        "mantle.sales.opportunity.SalesOpportunity",
        {salesOpportunityId},
        ROLE,
        key,
        "salesOpportunityPartyId",
        row,
        original,
        {partyId, refusals: {party: ["PARTY_MISMATCH", "Only a merge can transfer a deal role"]}}
    )
}

;({guard})
