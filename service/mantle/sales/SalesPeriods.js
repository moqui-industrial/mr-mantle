// A deal has one selling organization, owner and team at a time. Contacts can serve together.
const {denied, find} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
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

// The preview and the merge (write, folding) keep the shared past, fold a current duplicate of the same deal role and
// refuse any other current or future overlap (PeriodGuard.mergePeriods).
function checkMerge(toPartyId, fromPartyId, write = false) {
    const rows = Array.from(find(ROLE).condition("partyId", "in", [toPartyId, fromPartyId]).orderBy("fromDate").list())
    const refuse = () => denied("DEAL_PERIOD_OVERLAP", "Resolve overlapping roles on the same deal before merging")
    return periods.mergePeriods(
        rows,
        toPartyId,
        fromPartyId,
        row => JSON.stringify([row.salesOpportunityId, row.roleTypeId]),
        () => true,
        refuse,
        write
    )
}
;({guard, checkMerge})
