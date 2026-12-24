// A party's identifications (plans/archive/Data-Model-Review.md K2, 12 #1): a party may hold more than one of a type, so "the" one
// of a type is the open one (no expiry) first, then the latest expiring, then the latest made. A descending date in SQL
// puts an empty one last (DESC NULLS LAST), so the order is made here. CC0 plus patent grant.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const ENTITY = "mantle.party.PartyIdentification"

// before (negative) when a comes first: open, then the later expiry, then the later id (sequenced ids of one length)
function compare(a, b) {
    const ea = lib.ms(a.expireDate),
        eb = lib.ms(b.expireDate)
    if ((ea == null) !== (eb == null)) return ea == null ? -1 : 1
    if (ea != null && ea !== eb) return eb - ea
    const ia = String(a.partyIdentificationId),
        ib = String(b.partyIdentificationId)
    return ia.length !== ib.length ? ib.length - ia.length : ib.localeCompare(ia)
}
// rows in reading order: by type, then the current first in each type
function ordered(rows) {
    return Array.from(rows).sort(
        (a, b) => String(a.partyIdTypeEnumId).localeCompare(String(b.partyIdTypeEnumId)) || compare(a, b)
    )
}
// The party's identification of the type, or null. One whose value could not be decrypted is refused by its id, so that no tax form,
// statement or invoice is made with a placeholder for the number, or as if the party had none.
function current(partyId, partyIdTypeEnumId) {
    if (!partyId || !partyIdTypeEnumId) return null
    const rows = Array.from(ec.entity.find(ENTITY).condition({partyId, partyIdTypeEnumId}).useCache(false).list())
    const found = rows.sort(compare)[0] || null
    if (found?.isUnreadable("idValue"))
        lib.denied(
            "IDENTIFICATION_UNREADABLE",
            "The identification " + found.partyIdentificationId + " of party " + partyId + " could not be decrypted: enter its number again"
        )
    return found
}
;({current, ordered, compare})
