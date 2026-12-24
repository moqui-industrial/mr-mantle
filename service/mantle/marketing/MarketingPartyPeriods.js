// Serialize first joins and returns on the same parent as the service writers. Only a party
// merge may change a membership's party.
const {find, denied} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const periods = ec.resource.script("component://mr-mantle/service/mantle/PeriodGuard.js")
const MEMBER = "mantle.marketing.contact.ContactListParty"
const TRANSFER = "MarketingPartyTransfer"

function guard(key, period, original) {
    // a campaign's organization is its organizationPartyId alone (12 #48): a row of the retired role is only imported history
    if (!original && !key.contactListId && key.roleTypeId === "MarketingOrganization")
        denied("ROLE_RETIRED", "A campaign's organization is its organization field, not a party of the campaign")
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
    periods.guard(parent, parentKey, entity, key, id, period, original, {unchanged: ["partyId"]})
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
// Read past the user's filters, as the writes below: every caller checked the list first (get#ContactListAccess,
// requireConsentChange, or a link's token), and a person's own membership is often of a list they do not see.
function member(contactListId, partyId, contactListPartyId) {
    const rows = Array.from(find(MEMBER)
        .condition({contactListId, partyId}).conditionDate("fromDate", "thruDate", ec.user.nowTimestamp).list())
    if (rows.length > 1) denied("DATED_OVERLAP", "Resolve overlapping memberships first")
    if (contactListPartyId && rows[0]?.contactListPartyId !== contactListPartyId)
        denied("STALE_MEMBERSHIP", "Reload the membership before saving")
    return rows[0] || null
}
// A membership or a link's row (ContactListToken) changed after those checks.
function save(row) {
    const wasDisabled = ec.artifactExecution.disableAuthz()
    try {
        row.update()
    } finally {
        if (!wasDisabled) ec.artifactExecution.enableAuthz()
    }
}

;({guard, transfer, member, save})
