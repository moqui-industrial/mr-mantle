// Store the scope at creation. A later role change must never transfer an existing document.
const {one, denied} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const internal = partyId => partyId && one("mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"})
function checked(row, original, owner) {
    if ((row.organizationPartyId && row.organizationPartyId !== owner) ||
        (original && (original.organizationPartyId || null) !== owner))
        denied("OWNER_MISMATCH", "The organization must match the document's scope")
    return owner
}
function period(row, original) {
    if (original && original.timePeriodId === row.timePeriodId) return checked(row, original, original.organizationPartyId || null)
    const owner = row.timePeriodId && one("mantle.party.time.TimePeriod", {timePeriodId: row.timePeriodId})?.partyId
    if (!internal(owner)) denied("PERIOD_UNAVAILABLE", "Select a period of an internal organization")
    return checked(row, original, owner)
}
function returned(row, original) {
    if (original && original.vendorPartyId === row.vendorPartyId && original.customerPartyId === row.customerPartyId)
        return checked(row, original, original.organizationPartyId || null)
    if (original) {
        // A party merge may replace the external participant, never the owner or a shared endpoint.
        const owner = original.organizationPartyId
        if (!owner || (owner === original.customerPartyId
            ? row.customerPartyId !== owner || internal(row.vendorPartyId)
            : row.vendorPartyId !== owner || internal(row.customerPartyId)))
            denied("OWNER_MISMATCH", "Return ownership cannot be transferred")
        return checked(row, original, owner)
    }
    const vendor = !!internal(row.vendorPartyId)
    const customer = !!internal(row.customerPartyId)
    // An intercompany return has two participants. Neither acquires the other's private state.
    row.intercompany = vendor && customer ? "Y" : "N"
    const owner = vendor === customer ? null : vendor ? row.vendorPartyId : row.customerPartyId
    return checked(row, original, owner)
}
function child(row, original, parent, id) {
    if (original && row[id] === original[id]) return checked(row, original, original.organizationPartyId || null)
    const header = row[id] && one(parent, {[id]: row[id]})
    if (!header) denied("RECORD_UNAVAILABLE", "Select a document for this record")
    return checked(row, original, header.organizationPartyId || null)
}
// A return between two internal parties is shared. Keep both participants on each shared
// child for direct finds, including when there is no single organizationPartyId.
function returnChild(row, original) {
    if (original) {
        if (original.returnId !== row.returnId) denied("OWNER_MISMATCH", "A return record cannot be moved")
        return
    }
    const header = row.returnId && one("mantle.order.return.ReturnHeader", {returnId: row.returnId})
    if (!header) denied("RECORD_UNAVAILABLE", "Select a return")
    row.organizationPartyId = checked(row, null, header.organizationPartyId || null)
    const shared = header.intercompany === "Y"
    row.returnVendorPartyId = shared || header.vendorPartyId === header.organizationPartyId ? header.vendorPartyId : null
    row.returnCustomerPartyId = shared || header.customerPartyId === header.organizationPartyId ? header.customerPartyId : null
}
;({period, returned, child, returnChild})
