// Serialize first joins and returns on the same parent as the service writers. Only a party
// merge may change a membership's party. The campaign's organization has one schedule.
const {find, denied} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const periods = ec.resource.script("component://mr-mantle/service/mantle/PeriodGuard.js")
const TRANSFER = "MarketingPartyTransfer"

function guard(key, period, original) {
    const list = !!key.contactListId
    const id = list ? "contactListPartyId" : "marketingCampaignPartyId"
    const parent = list ? "mantle.marketing.contact.ContactList" : "mantle.marketing.campaign.MarketingCampaign"
    const entity = parent + "Party"
    const transferred = original && original.partyId !== key.partyId
    if (transferred && ec.context.sharedMap[TRANSFER] !== period[id])
        denied("ASSIGNMENT_MISMATCH", "Only a party merge can transfer an assignment")
    if (!original || transferred) {
        const party = find("mantle.party.Party", {partyId: key.partyId}).forNoKeyUpdate(true).one()
        if (!party || party.mergedToPartyId) denied("PARTY_UNAVAILABLE", "Choose an available party")
    }
    const parentKey = list ? {contactListId: key.contactListId} : {marketingCampaignId: key.marketingCampaignId}
    const scope = key.roleTypeId === "MarketingOrganization" ? {...parentKey, roleTypeId: key.roleTypeId} : key
    periods.guard(parent, parentKey, entity, scope, id, period, original)
    if (original && find(entity, {[id]: period[id]}).useCache(false).one()?.partyId !== original.partyId)
        denied("STALE_REVISION", "The assignment changed. Reload before saving")
}

function transfer(row, partyId) {
    const shared = ec.context.sharedMap
    const before = shared[TRANSFER]
    shared[TRANSFER] = row.contactListPartyId || row.marketingCampaignPartyId
    try {
        row.set("partyId", partyId)
        row.update()
    } finally {
        shared[TRANSFER] = before
    }
}

// Current-only compatibility for callers without an ID. A named membership must still
// be the one in effect for this party on this list, even after leaving and joining again.
function member(contactListId, partyId, contactListPartyId) {
    const rows = Array.from(ec.entity.find("mantle.marketing.contact.ContactListParty")
        .condition({contactListId, partyId}).conditionDate("fromDate", "thruDate", ec.user.nowTimestamp).list())
    if (rows.length > 1) denied("DATED_OVERLAP", "Resolve overlapping memberships first")
    if (contactListPartyId && rows[0]?.contactListPartyId !== contactListPartyId)
        denied("STALE_MEMBERSHIP", "Reload the membership before saving")
    return rows[0] || null
}

;({guard, transfer, member})
