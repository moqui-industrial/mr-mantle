// What a person may change of a party with its details, and what is a decision of its own (PartyServices update#PartyDetail,
// convert#PartyToOrganization, convert#PartyToPerson and set#PartyVisibility).
//
// The details are the descriptive fields: names, ids, comments, instructions. A person changes them by the right to change the
// party (PartyNotes.js requirePartyEdit), and those of a shared customer or supplier that is nothing else by the edit
// permission of its roles too. The fields other rules read to decide who may see or change the party, or that a
// service of its own keeps, are not details (decided): whose personal contact it is (made with the contact, ended by
// link#PersonalContactToDirectory), its owner organization and whether it is hidden (set#PartyVisibility), its kind (convert#),
// what it was merged into and its duplicate flags (DuplicateServices), its id at a payment gateway (the gateway's services).
// A person's call that would change one is refused (PARTY_FIELD_RESTRICTED); a form that posts the stored value, or none, is not.
// An employee's birth date and gender are refused too from a caller who is not shown them (PersonPrivacy.js).
//
// Hiding a party or giving it to an organization (setVisibility) takes it from the lists of others: a contact administrator's
// (CONTACT_ADMIN), to an organization they work in, while no other organization has orders, invoices, payments, opportunities
// or agreements with it; that of an internal organization or a party with a user account is a system administrator's
// (PARTY_PROTECTED, as delete#Contact), one's own personal contact is one's own to hide, and one's own party no one's. A
// merged party stays hidden. Mantle's own callers and a call with no user pass. CC0 plus patent grant.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const notes = ec.resource.script("component://mr-mantle/service/mantle/party/PartyNotes.js")
const privacy = ec.resource.script("component://mr-mantle/service/mantle/party/PersonPrivacy.js")
const {one, rows, call, denied, access} = lib
const {textOrNull: text} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")

const shared = "_NA_"
const decided = [
    "partyTypeEnumId",
    "privateOwnerUserId",
    "ownerPartyId",
    "disabled",
    "mergedToPartyId",
    "gatewayCimId",
    "hasDuplicates",
    "lastDupCheckDate"
]
// A value as it is compared: a party not disabled may say so or nothing, as one with no owner organization.
function plain(name, value) {
    const found = text(value)
    if (name === "disabled") return found === "Y" ? "Y" : "N"
    if (name === "ownerPartyId") return found || shared
    return found || ""
}
const differs = (party, name, value) => !!text(value) && plain(name, value) !== plain(name, party[name])

// update#PartyDetail: the decided fields as they are stored, for the update to keep; nothing for Mantle's own call.
function keepDecided(p) {
    if (!lib.personCall()) return {}
    const party = notes.requirePartyEdit(p.partyId, true)
    const kept = {}
    for (const name of decided) {
        if (differs(party, name, p[name])) denied("PARTY_FIELD_RESTRICTED", name + " is not changed with a party's details")
        kept[name] = party[name] ?? null
    }
    return Object.assign(kept, keepPrivate(p))
}
// An employee's birth date and gender (PersonPrivacy.js), for a person's call by one who is not shown them: as they are stored.
// update#PartyDetail and update#Account.
function keepPrivate(p) {
    if (!lib.personCall() || !p.partyId || !privacy.contactPrivacy([p.partyId]).limits(p.partyId)) return {}
    const person = one("mantle.party.Person", {partyId: p.partyId})
    const kept = {}
    for (const name of privacy.privateFields) {
        if (text(p[name])) denied("PARTY_FIELD_RESTRICTED", name + " of an employee is changed with the employee's record")
        kept[name] = person?.[name] ?? null
    }
    return kept
}
// convert#PartyToOrganization and convert#PartyToPerson
function requireConvert(p) {
    if (lib.personCall()) notes.requirePartyEdit(p.partyId)
    return {}
}

function requireVisibility(party, changes) {
    const partyId = party.partyId
    if (partyId === ec.user.userAccount?.partyId) denied("OWN_PARTY", "Your own party is not yours to hide or to give to an organization")
    if (changes.disabled === "N" && party.mergedToPartyId)
        denied("PARTY_MERGED", "Party " + partyId + " was merged into " + party.mergedToPartyId + " and stays hidden")
    const owner = changes.ownerPartyId && changes.ownerPartyId !== shared ? changes.ownerPartyId : null
    if (party.privateOwnerUserId) {
        if (changes.ownerPartyId) denied("PARTY_FIELD_RESTRICTED", "A personal contact belongs to its user, not to an organization")
        return
    }
    if (owner && !one("mantle.party.PartyRole", {partyId: owner, roleTypeId: "OrgInternal"}))
        denied("PARTY_UNAVAILABLE", "Organization " + owner + " is not available")
    if (access.systemAdmin()) return
    if (!access.has("CONTACT_ADMIN")) denied("PERMISSION_DENIED", "Hiding a party or changing its organization needs CONTACT_ADMIN")
    if (notes.internalAbove(partyId).length || rows("moqui.security.UserAccount", {partyId}).length)
        denied(
            "PARTY_PROTECTED",
            "An internal organization or a party with a user account is a system administrator's to hide or to give to an organization"
        )
    if (!owner) return
    if (!notes.worksIn([owner])) denied("PARTY_UNAVAILABLE", "Organization " + owner + " is not available")
    const merge = ec.resource.script("component://mr-mantle/service/mantle/party/PartyMerge.js")
    if (merge.organizationsWith(partyId).some(id => id !== owner))
        denied("DEPENDENCY_OTHER_ORGANIZATION", "Another organization has records with party " + partyId + ": it stays shared")
}
// set#PartyVisibility: whether the party is hidden and its owner organization, each only when given and different.
function setVisibility(p) {
    const party = notes.readable(p.partyId)
    const changes = {}
    for (const name of ["disabled", "ownerPartyId"]) if (differs(party, name, p[name])) changes[name] = plain(name, p[name])
    if (!Object.keys(changes).length) return {changed: false}
    if (lib.personCall()) requireVisibility(party, changes)
    call("update#mantle.party.Party", Object.assign({partyId: party.partyId}, changes))
    return {changed: true}
}

const operations = {keepDecided, keepPrivate, requireConvert, setVisibility}
;({
    execute(op, parameters) {
        if (!Object.hasOwn(operations, op)) throw new Error("Unknown party detail operation " + op)
        return operations[op](parameters || {})
    }
})
