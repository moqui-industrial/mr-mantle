// A merge holds both party locks. Every writer takes the party lock before the facility lock,
// so a new period cannot be stranded on the disabled party between preview and transfer.
const {denied, find} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")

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

;({guard})
