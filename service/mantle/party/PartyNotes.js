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
// a system role) are a system administrator's (ROLE_PROTECTED). A party a person makes takes its role by the same rule
// (requireNewParty), but for a customer, a supplier or a contact, which anyone who may make a party makes.
//
// A party's contact information is changed by a person (requirePartyEdit; each ContactServices create#, update#, store#,
// delete# and undelete# for a party, mr-moqui plans/archive/Big-Reviews1.md 2.1) on their own party and their own personal contact;
// another user's party only by the account administrator or a contact admin (ADMIN_IDENTITY_MANAGE or CONTACT_ADMIN, the
// owner's call; and not an account holding access the user lacks); any other party they read (PARTY_UNAVAILABLE): an internal organization or a unit under one by its settings
// manager who works in it (ADMIN_SETTINGS_MANAGE, a household's by HOUSEHOLD_SETTINGS_MANAGE there, as BOSS's check#ContactAccess and MapPlaces.partyAccess), a shared party
// (no owner) by CONTACT_ADMIN alone, anything else by CONTACT_ADMIN, the permission of one of its role kinds above, or
// Sales' account editor for a contact of an account of their scope (as check#ContactAccess's isSalesEditor); and in a household's request a
// contact it shares by HOUSEHOLD_CONTACTS_EDIT there (HouseholdContacts.js). The name,
// details (PartyDetails.js) and contact information of a shared customer or supplier that is nothing else (tradeOnly) are also
// changed by who holds the edit permission of its roles: every organization that trades with it reads the correction, and its
// identification numbers, classes, files, kind, owner and visibility stay the contact admin's. CC0 plus patent grant.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {one, rows, call, denied, access} = lib

const PARTY = "mantle.party.Party"
const notes = ec.resource.script("component://mr-mantle/service/mantle/record/RecordNotes.js")
const {blank, textOrNull: text} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")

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

// Whether the party is one the request's household decides (party/Households.js), and how: in a household's request its own records and
// people are read and no others but the user's; in a business's a household's are nobody's to read by rank. Null: the rules below.
function byHousehold(party) {
    const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
    if (party.partyId === ec.user.userAccount?.partyId) return null
    if (party.privateOwnerUserId) return null
    const mode = households.mode()
    if (!mode) return [party.partyId, party.ownerPartyId].some(households.foreign) ? false : null
    const householdPartyId = households.inside(mode) ? mode.householdPartyId : null
    if (!householdPartyId) return false
    return [party.partyId, party.ownerPartyId].includes(householdPartyId) || households.peopleOf(householdPartyId).includes(party.partyId)
}
// The party, when the user reads it; else PARTY_UNAVAILABLE.
function readable(partyId) {
    const unavailable = () => denied("PARTY_UNAVAILABLE", "Party " + (partyId || "") + " not found")
    const party = blank(partyId) ? null : one("mantle.party.Party", {partyId: String(partyId)})
    if (!party) unavailable()
    const homes = byHousehold(party)
    if (homes === false) unavailable()
    if (homes || (access.systemAdmin && access.systemAdmin())) return party
    if (party.privateOwnerUserId && party.privateOwnerUserId !== ec.user.userId) unavailable()
    // a person who is only an applicant is their recruiters' alone
    if (!ec.resource.script("component://mr-mantle/service/mantle/party/PartyReach.js").withoutApplicants([party]).length) unavailable()
    const owner = party.ownerPartyId || "_NA_"
    if (owner !== "_NA_") {
        const org = ec.resource.script("component://mr-mantle/service/mantle/Access.js").organizations()
        if (!Array.from(org.userOrgIds || []).includes(owner)) unavailable()
    }
    return party
}
// Whether the user reads the party: their own, or one readable answers.
function reads(partyId) {
    if (blank(partyId)) return false
    if (String(partyId) === ec.user.userAccount?.partyId) return true
    try {
        return !!readable(partyId)
    } catch (error) {
        if (lib.reasonCode(error) === "PARTY_UNAVAILABLE") return false
        throw error
    }
}
// The internal organizations a party is or is a unit of: itself when internal, and each internal one up its current
// PrtOrgRollup parents (child to parent, at most ten levels, as MapPlaces.rootOf reads them).
function internalAbove(partyId) {
    const found = []
    const seen = new Set()
    let at = partyId
    for (let depth = 0; at && !seen.has(at) && depth < 10; depth++) {
        seen.add(at)
        if (internal(at)) found.push(at)
        at = rows("mantle.party.PartyRelationship", {fromPartyId: at, relationshipTypeEnumId: "PrtOrgRollup"}).find(row =>
            lib.active(row)
        )?.toPartyId
    }
    return found
}
// Whether the user works in one of these organizations.
function worksIn(organizationPartyIds) {
    const mine = Array.from(ec.resource.script("component://mr-mantle/service/mantle/Access.js").organizations().userOrgIds || [])
    return organizationPartyIds.some(partyId => mine.includes(partyId))
}
const refused = (partyId, needs) => denied("PERMISSION_DENIED", "Changing party " + partyId + " needs " + needs)
// Whether a party is a shared (owned by none, _NA_) customer or supplier and nothing else: each of its roles one the user's own
// permission edits (SALES_ACCOUNT_EDIT, SUPPLIER_PROFILE_EDIT), no account, no internal organization or unit of one, working
// for none of the organizations and never employed by one. The one rule for who corrects such a party besides the contact admin (requirePartyEdit, and
// BOSS's check#ContactAccess for its pages); whether the user reads the party is the caller's to check.
const tradeKinds = ["SALES_ACCOUNT_EDIT", "SUPPLIER_PROFILE_EDIT"]
function tradeOnly(partyId) {
    const party = blank(partyId) ? null : one(PARTY, {partyId})
    if (!party || party.privateOwnerUserId || (party.ownerPartyId || "_NA_") !== "_NA_") return false
    const kinds = rows("mantle.party.PartyRole", {partyId}).map(row => roleKind(row.roleTypeId))
    if (!kinds.length || !kinds.every(kind => tradeKinds.includes(kind) && access.has(kind))) return false
    if (rows("moqui.security.UserAccount", {partyId}).length || internalAbove(partyId).length) return false
    const employers = rows("mantle.party.PartyRelationship", {fromPartyId: partyId, relationshipTypeEnumId: "PrtEmployee"})
    if (employers.some(row => internalAbove(row.toPartyId).length)) return false
    return !ec.resource.script("component://mr-mantle/service/mantle/party/PartyMerge.js").membershipsOf(partyId).length
}
// Whether the user may change the party (refuses otherwise); the party. With correction, its name, details or contact information
// (requireContactEdit) alone, which those of its trade correct on a shared customer or supplier (tradeOnly).
function requirePartyEdit(partyId, correction = false) {
    const id = text(partyId)
    const party = id ? one(PARTY, {partyId: id}) : null
    if (!party) denied("PARTY_UNAVAILABLE", "Party " + (id || "") + " not found")
    if (id === ec.user.userAccount?.partyId) return party
    if (party.privateOwnerUserId && party.privateOwnerUserId === ec.user.userId) return party
    if (byHousehold(party) !== false && access.systemAdmin && access.systemAdmin()) return party
    readable(id)
    // a contact that the household in use shares, by who may change those there (HouseholdContacts.js)
    const home = ec.resource.script("component://mr-mantle/service/mantle/party/HouseholdContacts.js")
    if (home.isHome() && home.kindsOf([party]).get(id) === "household") {
        if (!home.mayEdit()) refused(id, "HOUSEHOLD_CONTACTS_EDIT: it is a contact of the household")
        return party
    }
    const accounts = rows("moqui.security.UserAccount", {partyId: id}).filter(row => row.userId !== ec.user.userId)
    if (accounts.length) {
        if (!access.has("ADMIN_IDENTITY_MANAGE") && !access.has("CONTACT_ADMIN"))
            refused(id, "ADMIN_IDENTITY_MANAGE or CONTACT_ADMIN: it is another user's account")
        for (const account of accounts) {
            const held = ec.user.heldBeyond(account.userId)
            if (held) denied("PERMISSION_DENIED", held + ": the account of party " + id + " is not yours to change")
        }
        return party
    }
    const organizations = internalAbove(id)
    if (organizations.length) {
        if (!access.managesSettings(id)) refused(id, "ADMIN_SETTINGS_MANAGE: it is an internal organization's")
        if (!worksIn([id, ...organizations])) refused(id, "work in its organization")
        return party
    }
    if (access.has("CONTACT_ADMIN")) return party
    // a shared party (owned by none, _NA_) is the contact admin's, as BOSS's contact record and MapPlaces keep it, but for a
    // correction of a customer's or a supplier's name, details or contact information
    if (!party.ownerPartyId || party.ownerPartyId === "_NA_") {
        if (correction && tradeOnly(id)) return party
        refused(id, "CONTACT_ADMIN: it is a shared party")
    }
    const roles = rows("mantle.party.PartyRole", {partyId: id}).map(row => row.roleTypeId)
    if (roles.some(roleTypeId => roleKind(roleTypeId) && access.has(roleKind(roleTypeId)))) return party
    if (
        party.partyTypeEnumId === "PtyPerson" &&
        party.ownerPartyId &&
        party.ownerPartyId !== "_NA_" &&
        access.has("SALES_ACCOUNT_EDIT")
    ) {
        const sales = ec.resource.script("component://mr-mantle/service/mantle/sales/SalesAccess.js")
        const salesScope = sales.scope()
        if (
            salesScope.capabilities.accountEdit &&
            sales.covers(salesScope, party.ownerPartyId) &&
            sales.contactAccounts(salesScope, id).some(account => !account.shared)
        )
            return party
    }
    refused(id, "the permission of one of its roles, or CONTACT_ADMIN")
}
// The contact information an order's or a shipment's ship-to service stores for its party (store#OrderPartAddress,
// store#ShipmentAddress) beneath itself: the postal fields and a phone, as the party's shipping address and phone
// (PostalShippingDest, PhoneShippingDest), and the address changed only when it is one the order or shipment ships to now
// (currentIds; else a new one); extras names any other field given (an email, a web address, replaceByPurpose), which only
// a user who may change the party's contact information (requireContactEdit) stores.
const SHIP_TO_POSTAL = [
    "toName",
    "attnName",
    "address1",
    "address2",
    "unitNumber",
    "directions",
    "city",
    "cityGeoId",
    "countyGeoId",
    "stateProvinceGeoId",
    "countryGeoId",
    "postalCode",
    "postalCodeExt",
    "commercial",
    "accessCode",
    "clearAccessCode"
]
const SHIP_TO_PHONE = ["countryCode", "areaCode", "contactNumber", "telecomExtension"]
const SHIP_TO_KEYS = [
    ...SHIP_TO_POSTAL,
    ...SHIP_TO_PHONE,
    "partyId",
    "postalContactMechId",
    "postalPartyContactMechId",
    "postalContactMechPurposeId",
    "telecomContactMechId",
    "telecomPartyContactMechId",
    "telecomContactMechPurposeId"
]
function shipToContact(info, currentIds) {
    const contact = {}
    for (const name of SHIP_TO_POSTAL) if (info[name] != null) contact[name] = info[name]
    contact.postalContactMechPurposeId = "PostalShippingDest"
    const current = text(info.postalContactMechId)
    if (current && currentIds.includes(current)) contact.postalContactMechId = current
    if (!blank(info.contactNumber)) {
        for (const name of SHIP_TO_PHONE) if (info[name] != null) contact[name] = info[name]
        contact.telecomContactMechPurposeId = "PhoneShippingDest"
    }
    // an email's, a web address's or another contact's purpose or id counts only with its value given
    const valueOf = {email: "emailAddress", web: "webAddress", other: "otherInfoString"}
    const kindOf = name => Object.keys(valueOf).find(kind => name.startsWith(kind) && name !== valueOf[kind])
    const extras = Object.keys(info).filter(
        name => !SHIP_TO_KEYS.includes(name) && !blank(info[name]) && !(kindOf(name) && blank(info[valueOf[kindOf(name)]]))
    )
    for (const name of extras) contact[name] = info[name]
    return {contact, extras}
}
// A person's change of a party's or a facility's contact information (each ContactServices create#, update#, store#,
// delete# and undelete#): requirePartyEdit for the party (a correction), FacilitySetup.requireFacilityEdit for the facility.
function requireContactEdit(partyId, facilityId = null) {
    if (!blank(partyId)) requirePartyEdit(partyId, true)
    if (!blank(facilityId))
        ec.resource.script("component://mr-mantle/service/mantle/facility/FacilitySetup.js").requireFacilityEdit(facilityId)
}
// A person's change of a contact mechanism with neither named (update#ContactMechMutable, validate#PostalAddress): the right to
// change one of the parties or facilities that have it, or had it; one that nobody has is ADDRESS_UNAVAILABLE.
function requireMechEdit(contactMechId) {
    const owners = blank(contactMechId)
        ? []
        : [
              ...rows("mantle.party.contact.PartyContactMech", {contactMechId}).map(row => [row.partyId, null]),
              ...rows("mantle.facility.FacilityContactMech", {contactMechId}).map(row => [null, row.facilityId])
          ]
    if (!owners.length) denied("ADDRESS_UNAVAILABLE", "Contact information " + (contactMechId || "") + " is not available")
    const editable = owners.some(([partyId, facilityId]) => {
        try {
            requireContactEdit(partyId, facilityId)
            return true
        } catch (error) {
            if (!lib.reasonCode(error)) throw error
            return false
        }
    })
    if (!editable) denied("PERMISSION_DENIED", "Contact information " + contactMechId + " is not yours to change")
}
// Whether the user sets the trust level of contact information (verified, greylisted, blacklisted), which holds back or lets go
// what is ordered and paid there: finance's, as a payment method's is (PaymentMethodAccess.js), and the contact admin's.
const trustPermissions = ["PAYMENT_EDIT", "CONTACT_ADMIN"]
const setsTrust = () => access.systemAdmin() || trustPermissions.some(permission => access.has(permission))
function requireTrustEdit(contactMechId, trustLevelEnumId) {
    if (setsTrust()) return
    const stored = one("mantle.party.contact.ContactMech", {contactMechId})
    if (text(trustLevelEnumId) !== text(stored?.trustLevelEnumId))
        denied("TRUST_PROTECTED", "The trust level of contact information is set with " + trustPermissions.join(" or ") + ": ask finance or a contact administrator")
}
// The trust level an address check stores: what the carrier found, but for a level that somebody set, which stays
const setLevels = ["CmtlVerified", "CmtlGreylisted", "CmtlBlacklisted"]
function checkedLevel(contactMechId, foundEnumId) {
    const stored = text(one("mantle.party.contact.ContactMech", {contactMechId})?.trustLevelEnumId)
    return setLevels.includes(stored) ? stored : foundEnumId
}
// The party, when the user reads it and what is written about it: in a household's request nobody's of it (HouseholdContacts.js keepsRecords)
function notable(partyId) {
    const party = readable(partyId)
    if (!ec.resource.script("component://mr-mantle/service/mantle/party/HouseholdContacts.js").keepsRecords(party.partyId))
        denied("PARTY_UNAVAILABLE", "This contact is not available")
    return party
}
// The customer panel of an order or shipment can be open without a right to the party itself.
function visibleNotes(partyId) {
    if (!partyId || !ec.entity.find(PARTY).condition("partyId", partyId).one()) return []
    try {
        notable(partyId)
    } catch (error) {
        if (lib.reasonCode(error) === "PARTY_UNAVAILABLE") return []
        throw error
    }
    return notes.visibleList(PARTY, partyId, {external: ec.resource.script("component://mr-mantle/service/mantle/Access.js").projectClient() || ec.user.hasPermission("EXTERNAL_USER")})
        .map(event => ({...notes.legacy(event), partyId, canEdit: notes.author(event) || access.has("RECORD_NOTE_ADMIN")}))
}
function createNote(p) {
    notable(p.partyId)
    return {communicationEventId: notes.create(PARTY, p.partyId, {body: p.noteText})}
}
function updateNote(p) {
    notable(p.partyId)
    notes.update(PARTY, p.partyId, p.communicationEventId, {body: p.noteText})
    return {}
}
function deleteNote(p) {
    notable(p.partyId)
    notes.remove(PARTY, p.partyId, p.communicationEventId)
    return {}
}

// Whether the user may add or remove the role on the party (refuses otherwise): a party the user reads; an internal
// organization's roles, and OrgInternal on any party, a system administrator's (ROLE_PROTECTED); else the permission of the
// role's kind.
function requireRole(partyId, roleTypeId) {
    const party = readable(partyId)
    return {party, roleTypeId: requireRoleKind(roleTypeId, internal(party.partyId))}
}
// The role, when the user may give or take it by its kind: every role is a system administrator's to change, OrgInternal and
// those of an internal organization no one else's.
function requireRoleKind(roleTypeId, ofInternal = false) {
    const role = text(roleTypeId)
    if (!role || !one("mantle.party.RoleType", {roleTypeId: role})) denied("ROLE_INVALID", "Choose a role")
    if (access.systemAdmin && access.systemAdmin()) return role
    if (role === "OrgInternal" || ofInternal)
        denied("ROLE_PROTECTED", "An internal organization's roles are a system administrator's")
    const permission = roleKind(role)
    if (!permission) denied("ROLE_PROTECTED", "The " + role + " role is a system administrator's to change")
    if (!access.has(permission)) denied("PERMISSION_DENIED", "Changing the " + role + " role needs " + permission)
    return role
}
// ensure#PartyRole as a person calls it (a screen, REST); Mantle's own callers (a hire, an onboarding, a new supplier)
// and a call with no user pass (EntityLib.personCall).
function requireAddRole(p) {
    if (!lib.personCall()) return {}
    requireRole(p.partyId, p.roleTypeId)
    return {}
}
// A party as a person makes it (PartyServices create#Person, create#Organization, create#PersonCustomer and
// create#PersonEmployee; Mantle's own callers and a call with no user pass): any user the service is open to makes one with no
// role or as a customer, a supplier or a contact, and another role is given as ensure#PartyRole gives it. It is owned by one
// of the user's organizations or by none, private to no one else, with no id at a payment gateway and merged into nothing.
// The account it is made a contact of is one the user reads (accountPartyId), and an employer that is an internal organization
// or a unit of one is the user's own, by a holder of PEOPLE_HR_EDIT (employerPartyId).
const newPartyRoles = ["Customer", "Supplier", "Contact"]
function requireNewParty(p) {
    if (!lib.personCall()) return {}
    const role = text(p.roleTypeId)
    if (role && !newPartyRoles.includes(role)) requireRoleKind(role)
    if (!blank(p.accountPartyId)) readable(p.accountPartyId)
    if (!blank(p.employerPartyId)) {
        const employerPartyId = readable(p.employerPartyId).partyId
        const organizations = internalAbove(employerPartyId)
        if (organizations.length && !access.systemAdmin()) {
            if (!access.has("PEOPLE_HR_EDIT")) denied("PERMISSION_DENIED", "Employment by an internal organization needs PEOPLE_HR_EDIT")
            if (!worksIn([employerPartyId, ...organizations]))
                denied("PARTY_UNAVAILABLE", "Employer " + employerPartyId + " is not an organization of yours")
        }
    }
    if (access.systemAdmin()) return {}
    const owner = text(p.ownerPartyId)
    if (owner && owner !== "_NA_" && !worksIn([owner]))
        denied("PARTY_UNAVAILABLE", "Organization " + owner + " is not one of yours to own a party")
    if (text(p.privateOwnerUserId) && text(p.privateOwnerUserId) !== ec.user.userId)
        denied("PARTY_FIELD_RESTRICTED", "A personal contact is made by the user it belongs to")
    for (const name of ["gatewayCimId", "mergedToPartyId"])
        if (text(p[name])) denied("PARTY_FIELD_RESTRICTED", name + " is not given with a new party")
    return {}
}
function removeRole(p) {
    const {party, roleTypeId} = requireRole(p.partyId, p.roleTypeId)
    if (!one("mantle.party.PartyRole", {partyId: party.partyId, roleTypeId}))
        denied("PARTY_ROLE_UNAVAILABLE", "The party is not in that role")
    call("delete#mantle.party.PartyRole", {partyId: party.partyId, roleTypeId})
    return {}
}

// A setting of a party (or of a relationship, for both its parties) as a person sets or removes it: by who may change the
// party (requirePartyEdit: an internal organization's by its settings manager). A template's location (OrgTemplate*), which
// is run as server script where the document is printed, is a system administrator's, and what People and Payroll set in
// their own settings (PeopleSettings.js, PayrollObligations.js, each with its permission) is set there, or by one. An app's
// service that checks its own permission calls with authorization disabled.
function requireSettingEdit(p) {
    if (!lib.personCall() || ec.artifactExecution.authzDisabled()) return {}
    const relationship = blank(p.partyRelationshipId)
        ? null
        : one("mantle.party.PartyRelationship", {partyRelationshipId: p.partyRelationshipId})
    if (relationship) for (const id of [relationship.fromPartyId, relationship.toPartyId]) requirePartyEdit(id)
    else requirePartyEdit(p.partyId)
    if (access.systemAdmin()) return {}
    const partySettingTypeId = String(p.partySettingTypeId || "")
    if (partySettingTypeId.startsWith("OrgTemplate"))
        denied("PERMISSION_DENIED", "A template's location is a system administrator's to set")
    if (/^(People|Payroll)/.test(partySettingTypeId))
        denied("OWNER_SETTING", partySettingTypeId + " is set in the settings of People or Payroll, not here")
    return {}
}
// remove#PartySetting: a setting of a party the user reads, removed by party administration (CONTACT_ADMIN) that may set it
function removeSetting(p) {
    const party = readable(p.partyId)
    if (!access.has("CONTACT_ADMIN")) denied("PERMISSION_DENIED", "Removing a party's setting needs CONTACT_ADMIN")
    requireSettingEdit(p)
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
    if (!repPartyId) denied("PARTY_UNAVAILABLE", "Choose an existing party")
    readable(repPartyId)
    const now = ec.user.nowTimestamp
    for (const row of rows("mantle.party.PartyRelationship", {
        relationshipTypeEnumId: "PrtRepresentative",
        toPartyId: party.partyId
    }))
        if (lib.active(row, now))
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

const entry = {
    createNote,
    updateNote,
    deleteNote,
    removeRole,
    requireAddRole,
    requireNewParty,
    requireSettingEdit,
    removeSetting,
    setRepresentative
}
;({
    readable,
    reads,
    internalAbove,
    worksIn,
    tradeOnly,
    newPartyRoles,
    requirePartyEdit,
    requireContactEdit,
    requireMechEdit,
    setsTrust,
    requireTrustEdit,
    checkedLevel,
    shipToContact,
    visibleNotes,
    execute: (op, parameters) => {
        if (!entry[op]) throw new Error("Unknown party note operation " + op)
        return entry[op](parameters)
    }
})
