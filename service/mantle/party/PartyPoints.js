// The map writer, corrections and merges lock the same party, even before its first point.
const {find, denied, ms} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const entity = "mantle.party.PartyGeoPoint"

function guard(row, original) {
    const party = find("mantle.party.Party", {partyId: row.partyId}).forUpdate(true).one()
    if (!party || party.mergedToPartyId) denied("PARTY_UNAVAILABLE", "Choose an available party")
    if (original && original.partyId !== row.partyId) {
        const former = find("mantle.party.Party", {partyId: original.partyId}).one()
        if (former?.mergedToPartyId !== row.partyId) denied("LOCATION_PARTY", "Only a party merge can transfer a location")
    }
    const start = ms(row.fromDate)
    if (!Number.isFinite(start) || (row.thruDate != null && ms(row.thruDate) < start))
        denied("LOCATION_DATES", "Check the dates of this location")
}

// The Java model allows simultaneous points. Refuse a collision on the same point and
// start instead of dropping either row. A private contact's location stays private.
function checkMerge(to, from) {
    const points = find(entity, {partyId: from.partyId}).list()
    if (!points.length) return
    if (from.privateOwnerUserId && from.privateOwnerUserId !== to.privateOwnerUserId)
        denied("LOCATION_PRIVATE", "A personal contact's location cannot become a directory location")
    const key = row => JSON.stringify([row.geoPointId, row.fromDate])
    const taken = new Set(points.map(key))
    for (const row of find(entity, {partyId: to.partyId}).list())
        if (taken.has(key(row))) denied("LOCATION_CONFLICT", "Resolve duplicate location periods before merging")
}

;({guard, checkMerge})
