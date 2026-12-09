// A party's notes and the removal of its roles (PartyServices create#, update#, delete#PartyNote and remove#PartyRole;
// mr-marble plan/MR-Upgrade.md §11, round 2): the writes Marble's party, customer and supplier screens made directly.
//
// A party is the user's when they may read it, as the organization filters read it (MANTLE_USER_ORG_9 and _9P): not another
// user's private contact, and owned by one of the user's organizations or by none (_NA_, shared); a system administrator
// reads every party. Another party answers as a missing one (PARTY_UNAVAILABLE).
//
// A note follows the other record notes (an order's, OrderNotes.js; a request's comments; BOSS's log#Note): written by
// anyone who reads the party, at the call's time and as the user, and changed or removed by its author or a holder of
// RECORD_NOTE_ADMIN (NOTE_UNAVAILABLE otherwise, as for a missing note).
//
// A role is removed by a holder of the edit permission of its kind: a customer's or a sales account's roles
// (SALES_ACCOUNT_EDIT), a supplier's or a vendor's (SUPPLIER_PROFILE_EDIT), any other (CONTACT_ADMIN, party
// administration); an internal organization's role and any role of an internal organization are a system administrator's
// (ROLE_PROTECTED). CC0 plus patent grant.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {one, rows, call, denied, ms, access} = lib

const NOTE = "mantle.party.PartyNote"
const blank = value => value == null || String(value).trim() === ""
const text = value => (blank(value) ? null : String(value).trim())

const customerRoles = [
    "Customer",
    "CustomerBillTo",
    "CustomerShipTo",
    "CustomerPlacing",
    "CustomerDeliveryTo",
    "Account",
    "Prospect"
]
function roleKind(roleTypeId) {
    if (customerRoles.includes(roleTypeId) || roleTypeId.startsWith("Customer")) return "SALES_ACCOUNT_EDIT"
    if (roleTypeId.startsWith("Supplier") || roleTypeId.startsWith("Vendor")) return "SUPPLIER_PROFILE_EDIT"
    return "CONTACT_ADMIN"
}
const internal = partyId => !!one("mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"})

// The party, when the user reads it; else PARTY_UNAVAILABLE.
function readable(partyId) {
    const unavailable = () => denied("PARTY_UNAVAILABLE", "Party " + (partyId || "") + " not found")
    const party = blank(partyId) ? null : one("mantle.party.Party", {partyId: String(partyId)})
    if (!party) unavailable()
    if (access.systemAdmin && access.systemAdmin()) return party
    if (party.privateOwnerUserId && party.privateOwnerUserId !== ec.user.userId) unavailable()
    const owner = party.ownerPartyId || "_NA_"
    if (owner !== "_NA_") {
        const org = call("mantle.party.PartyServices.get#PartyOrganizationInfo")
        if (!Array.from(org.userOrgIds || []).includes(owner)) unavailable()
    }
    return party
}
// A note of the party, by its author or a holder of RECORD_NOTE_ADMIN; the same answer for a missing note and another's.
function ownNote(p) {
    const noteDate = ms(p.noteDate)
    const note = noteDate == null ? null : rows(NOTE, {partyId: p.partyId}).find(row => ms(row.noteDate) === noteDate)
    if (!note) denied("NOTE_UNAVAILABLE", "The note is not available")
    if (note.userId !== ec.user.userId && !ec.user.hasPermission("RECORD_NOTE_ADMIN"))
        denied("NOTE_UNAVAILABLE", "Only its author changes a note")
    return note
}

function createNote(p) {
    readable(p.partyId)
    const noteText = text(p.noteText)
    if (!noteText) denied("NOTE_REQUIRED", "Write the note")
    // the note's key is the party and the time: a second note in the same millisecond takes the next one
    const taken = new Set(rows(NOTE, {partyId: p.partyId}).map(row => ms(row.noteDate)))
    let time = ms(ec.user.nowTimestamp)
    while (taken.has(time)) time++
    call("create#" + NOTE, {partyId: p.partyId, noteDate: time, noteText, userId: ec.user.userId})
    return {noteDate: time}
}
function updateNote(p) {
    readable(p.partyId)
    const note = ownNote(p)
    const noteText = text(p.noteText)
    if (!noteText) denied("NOTE_REQUIRED", "Write the note")
    call("update#" + NOTE, {partyId: note.partyId, noteDate: note.noteDate, noteText})
    return {noteDate: note.noteDate}
}
function deleteNote(p) {
    readable(p.partyId)
    const note = ownNote(p)
    call("delete#" + NOTE, {partyId: note.partyId, noteDate: note.noteDate})
    return {}
}

function removeRole(p) {
    const party = readable(p.partyId)
    const roleTypeId = text(p.roleTypeId)
    if (!roleTypeId || !one("mantle.party.PartyRole", {partyId: party.partyId, roleTypeId}))
        denied("PARTY_ROLE_UNAVAILABLE", "The party is not in that role")
    const admin = !!(access.systemAdmin && access.systemAdmin())
    if (!admin && (roleTypeId === "OrgInternal" || internal(party.partyId)))
        denied("ROLE_PROTECTED", "An internal organization's roles are a system administrator's")
    const permission = roleKind(roleTypeId)
    if (!access.has(permission)) denied("PERMISSION_DENIED", "Removing the role needs " + permission)
    call("delete#mantle.party.PartyRole", {partyId: party.partyId, roleTypeId})
    return {}
}

const entry = {createNote, updateNote, deleteNote, removeRole}
;({
    readable,
    execute: (op, parameters) => {
        if (!entry[op]) throw new Error("Unknown party note operation " + op)
        return entry[op](parameters)
    }
})
