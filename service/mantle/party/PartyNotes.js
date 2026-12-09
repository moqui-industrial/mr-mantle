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
// A role is added (ensure#PartyRole, a person's call) or removed by a holder of the edit permission of its kind (roleKinds:
// employment's PEOPLE_HR_EDIT, a customer's or sales account's SALES_ACCOUNT_EDIT, a sales team's SALES_TEAM_MANAGE, a
// supplier's or vendor's SUPPLIER_PROFILE_EDIT, a carrier's SHIPPING_CARRIER_EDIT, a directory contact's CONTACT_ADMIN);
// OrgInternal, any role of an internal organization and any role not listed (the other Org* roles, OrgAccountingTemplate,
// a system role) are a system administrator's (ROLE_PROTECTED). CC0 plus patent grant.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {one, rows, call, denied, ms, access} = lib

const NOTE = "mantle.party.PartyNote"
const blank = value => value == null || String(value).trim() === ""
const text = value => (blank(value) ? null : String(value).trim())

// The permission that adds or removes a role, by its kind; a role not listed (OrgDepartment, OrgTeam, the other Org*
// roles, OrgAccountingTemplate, a system role) is a system administrator's alone.
const roleKinds = {
    // employment (People's hire#Employee, contracts, recruiting)
    PEOPLE_HR_EDIT: ["Employee", "Contractor", "Applicant", "Worker"],
    // a customer's and a sales account's
    SALES_ACCOUNT_EDIT: [
        "Customer",
        "CustomerBillTo",
        "CustomerEndUser",
        "CustomerPlacing",
        "CustomerShipFrom",
        "CustomerShipTo",
        "Account",
        "AccountLead",
        "Prospect",
        "Consumer"
    ],
    // a sales team (Sales' team settings)
    SALES_TEAM_MANAGE: ["SalesTeam"],
    // a supplier's and a vendor's
    SUPPLIER_PROFILE_EDIT: [
        "Supplier",
        "SupplierAgent",
        "Vendor",
        "VendorBillFrom",
        "VendorPickUpFrom",
        "VendorShipFrom",
        "VendorShipTo",
        "Manufacturer",
        "Distributor"
    ],
    // a carrier (Carriers' setup)
    SHIPPING_CARRIER_EDIT: ["Carrier"],
    // a directory's contacts
    CONTACT_ADMIN: [
        "Contact",
        "Agent",
        "Affiliate",
        "Competitor",
        "Partner",
        "FamilyMember",
        "Spouse",
        "Referrer",
        "Sponsor",
        "Visitor",
        "TechContact",
        "Shareholder",
        "InternetSp",
        "HostingProvider",
        "Delegate"
    ]
}
function roleKind(roleTypeId) {
    for (const [permission, roles] of Object.entries(roleKinds)) if (roles.includes(roleTypeId)) return permission
    return null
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

// Whether the user may add or remove the role on the party (refuses otherwise): a party the user reads; an internal
// organization's roles, and OrgInternal on any party, a system administrator's (ROLE_PROTECTED); else the permission of the
// role's kind.
function requireRole(partyId, roleTypeId) {
    const party = readable(partyId)
    const role = text(roleTypeId)
    if (!role || !one("mantle.party.RoleType", {roleTypeId: role})) denied("ROLE_INVALID", "Choose a role")
    const admin = !!(access.systemAdmin && access.systemAdmin())
    if (!admin && (role === "OrgInternal" || internal(party.partyId)))
        denied("ROLE_PROTECTED", "An internal organization's roles are a system administrator's")
    if (admin) return {party, roleTypeId: role}
    const permission = roleKind(role)
    if (!permission) denied("ROLE_PROTECTED", "The " + role + " role is a system administrator's to change")
    if (!access.has(permission)) denied("PERMISSION_DENIED", "Changing the " + role + " role needs " + permission)
    return {party, roleTypeId: role}
}
// ensure#PartyRole as a person calls it (a screen, REST); Mantle's own callers (a hire, an onboarding, a new supplier)
// and a call with no user pass (EntityLib.personCall).
function requireAddRole(p) {
    if (!lib.personCall()) return {}
    requireRole(p.partyId, p.roleTypeId)
    return {}
}
function removeRole(p) {
    const {party, roleTypeId} = requireRole(p.partyId, p.roleTypeId)
    if (!one("mantle.party.PartyRole", {partyId: party.partyId, roleTypeId}))
        denied("PARTY_ROLE_UNAVAILABLE", "The party is not in that role")
    call("delete#mantle.party.PartyRole", {partyId: party.partyId, roleTypeId})
    return {}
}

// remove#PartySetting: a setting of a party the user reads, removed by party administration (CONTACT_ADMIN)
function removeSetting(p) {
    const party = readable(p.partyId)
    if (!access.has("CONTACT_ADMIN")) denied("PERMISSION_DENIED", "Removing a party's setting needs CONTACT_ADMIN")
    const key = {partyId: party.partyId, partySettingTypeId: text(p.partySettingTypeId)}
    if (!key.partySettingTypeId || !one("mantle.party.PartySetting", key))
        denied("SETTING_UNAVAILABLE", "The party has no such setting")
    call("delete#mantle.party.PartySetting", key)
    return {}
}
// set#VendorRepresentative: a vendor's representative (a PrtRepresentative relationship from a person, Manager, to the
// vendor), the current one ended now; SUPPLIER_PROFILE_EDIT on a vendor the user reads
function setRepresentative(p) {
    const party = readable(p.partyId)
    if (!access.has("SUPPLIER_PROFILE_EDIT")) denied("PERMISSION_DENIED", "A vendor's representative needs SUPPLIER_PROFILE_EDIT")
    const repPartyId = text(p.repPartyId)
    if (!repPartyId || !one("mantle.party.Party", {partyId: repPartyId})) denied("PARTY_UNAVAILABLE", "Choose an existing party")
    const now = ec.user.nowTimestamp
    for (const row of rows("mantle.party.PartyRelationship", {
        relationshipTypeEnumId: "PrtRepresentative",
        toPartyId: party.partyId
    }))
        if ((ms(row.fromDate) ?? 0) <= ms(now) && (row.thruDate == null || ms(row.thruDate) > ms(now)))
            call("update#mantle.party.PartyRelationship", {partyRelationshipId: row.partyRelationshipId, thruDate: now})
    const made = call("create#mantle.party.PartyRelationship", {
        relationshipTypeEnumId: "PrtRepresentative",
        fromPartyId: repPartyId,
        fromRoleTypeId: "Manager",
        toPartyId: party.partyId,
        toRoleTypeId: "Vendor",
        fromDate: now
    })
    return {partyRelationshipId: made.partyRelationshipId}
}

const entry = {createNote, updateNote, deleteNote, removeRole, requireAddRole, removeSetting, setRepresentative}
;({
    readable,
    execute: (op, parameters) => {
        if (!entry[op]) throw new Error("Unknown party note operation " + op)
        return entry[op](parameters)
    }
})
