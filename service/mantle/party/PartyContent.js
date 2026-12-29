// A party's content, as PartyServices' create#PartyContent, update#PartyContent and save#PartyContentFile write it: a typed
// slot (PartyContent: its photo, logo, the message on its invoices, a signature), and a file attached to the party as to any
// record (RecordContent, the types UPLOADS).
//
// A person's call (EntityLib.js personCall) attaches a file to a party the person reads, as a note (PartyNotes.js), and
// changes one they attached or, with the right to change the party (requirePartyEdit), another's. A slot takes the right to
// change the party, and a type given here: SLOTS; on one's own party OWN alone; a KEPT type with the permission of who
// answers for it. A type not listed is a system administrator's, as a role not listed is.
//
// Whoever sees the party reads its slots and files, but for the KEPT types (PartyContentReaders.js) and the Constitution,
// read as ConstitutionServices says; mayRead answers for a row, and inFolder for a file by its place in the party's folder.
//
// An organization's Constitution (PcntConstitution) is written by ConstitutionServices alone, which asks
// ORG_CONSTITUTION_EDIT, checks the document and records the change: these services refuse it whoever calls, and the document
// is read only from the folder that service writes (constitution). CC0 plus patent grant.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {denied, access, personCall} = lib
const notes = ec.resource.script("component://mr-mantle/service/mantle/party/PartyNotes.js")
const readers = ec.resource.script("component://mr-mantle/service/mantle/party/PartyContentReaders.js")

// in a household's request nothing kept with a person of it is read or added (HouseholdContacts.js keepsRecords)
const home = () => ec.resource.script("component://mr-mantle/service/mantle/party/HouseholdContacts.js")

const UPLOADS = ["PcntInternal", "PcntUserDefined"]
const OWN = ["PcntPrimaryImage", "PcntFaceImage", "PcntBio"]
const SLOTS = [...OWN, "PcntLogoImage", "PcntVendorShipping", "PcntInvoiceMessageFrom", "PcntInvoiceMessageTo"]
// the signature printed on checks, and the papers of a person's employment: who writes each
const KEPT = {
    PcntPaymentSignaturePrimary: "ACCOUNTING_ADMIN",
    PcntPaymentSignatureSecondary: "ACCOUNTING_ADMIN",
    PcntIdentityDocument: "PEOPLE_HR_EDIT",
    PcntEmplAuthzDocument: "PEOPLE_HR_EDIT"
}
const CONSTITUTION = "PcntConstitution"
// What a person gives of a slot, and what else a service does: the date and the author are the call's own on a person's
const GIVEN = ["partyContentTypeEnumId", "description", "partyIdTypeEnumId"]
const SERVICE_GIVEN = [...GIVEN, "contentDate", "viewedDate", "userId", "originalPartyContentId"]

const isUpload = typeId => UPLOADS.includes(typeId)
const isOwn = partyId => !!partyId && partyId === ec.user.userAccount?.partyId

// The slot types of the party for a user who may change it.
function slotTypes(partyId) {
    if (isOwn(partyId)) return OWN
    return [...SLOTS, ...Object.keys(KEPT).filter(typeId => access.has(KEPT[typeId]))]
}
// Refuses a slot of this type of the party: the Constitution always, anything else on a person's call by the rule above.
function requireSlot(partyId, typeId) {
    if (typeId === CONSTITUTION)
        denied("PARTY_SLOT", "An organization's Constitution is changed in its own editor, not as a file of the party")
    if (!personCall()) return
    notes.requirePartyEdit(partyId)
    if (access.systemAdmin() || slotTypes(partyId).includes(typeId)) return
    denied("PERMISSION_DENIED", "Content " + (typeId || "of no type") + " of party " + partyId + " needs " + (KEPT[typeId] || "ADMIN"))
}
// Refuses an attachment to a party the person does not read.
function requireUpload(partyId) {
    if (personCall() && !home().keepsRecords(partyId)) denied("PARTY_UNAVAILABLE", "This contact is not available")
    if (personCall() && !isOwn(partyId)) notes.readable(partyId)
}
// Refuses a change of an attachment (its RecordContent row) of another user without the right to change the party.
function requireUploadChange(row) {
    if (!personCall()) return
    requireUpload(row.recordId)
    if (row.userId !== ec.user.userId) notes.requirePartyEdit(row.recordId)
}
// Whether the user reads a slot (its PartyContent row) of a party they see.
function mayRead(row) {
    if (row.partyContentTypeEnumId !== CONSTITUTION) return readers.readable(row)
    return (
        lib.call("mantle.party.ConstitutionServices.check#OrganizationConstitutionAccess", {
            organizationPartyId: row.partyId
        })?.canRead === true
    )
}
// Whether the user reads what is under name in the content folder of a party they see (party/<partyId>/<name>/...). A slot is
// found by its id, whichever party holds it: a merged party's stays in the folder it was saved in. An attachment's folder is
// named the same way by an id of its own, so a slot counts only when its file is in this folder, or it names none.
function inFolder(partyId, name) {
    if (!home().keepsRecords(partyId)) return false
    if (/^constitution$/i.test(name)) return mayRead({partyId, partyContentTypeEnumId: CONSTITUTION})
    const partyContentId = /^content_(.+)$/i.exec(name)?.[1]
    if (!partyContentId) return true
    // a store may read a folder's name in any case
    const ids = [partyContentId, partyContentId.toUpperCase(), partyContentId.toLowerCase()]
    const folder = ("/party/" + partyId + "/").toLowerCase()
    return Array.from(ec.entity.find("mantle.party.PartyContent").condition("partyContentId", "in", ids).disableAuthz().list())
        .filter(row => !row.contentLocation || String(row.contentLocation).toLowerCase().includes(folder))
        .every(mayRead)
}
// The content types a form offers the user for the party: an attachment's, and the slots they may give it (a system
// administrator every type but the Constitution).
function choices(partyId) {
    if (access.systemAdmin())
        return lib
            .rows("moqui.basic.Enumeration", {enumTypeId: "PartyContentType"})
            .map(row => row.enumId)
            .filter(typeId => typeId !== CONSTITUTION)
    try {
        notes.requirePartyEdit(partyId)
    } catch (error) {
        if (!error.moquiRefusal) throw error
        return UPLOADS
    }
    return [...UPLOADS, ...slotTypes(partyId)]
}
// The fields of a slot given in parameters, for its row; an empty type leaves the slot its own.
function given(parameters) {
    const all = Object.assign({}, parameters)
    const out = {}
    for (const name of personCall() ? GIVEN : SERVICE_GIVEN) if (all[name] !== undefined) out[name] = all[name]
    if (!out.partyContentTypeEnumId) delete out.partyContentTypeEnumId
    return out
}

const roots = () =>
    [ec.factory.getConfValue("mantle@content-root"), "dbresource://mantle/content"]
        .filter(Boolean)
        .map(root => String(root).replace(/\/+$/, ""))
// The folder of an organization's Constitution under the content root.
const constitutionFolder = organizationPartyId => roots()[0] + "/party/" + organizationPartyId + "/constitution/"
// Whether a content row's file is one directly in the folder of its organization's Constitution.
function isConstitutionFile(row) {
    const location = String(row.contentLocation || "")
    const folder = roots()
        .map(root => root + "/party/" + row.partyId + "/constitution/")
        .find(path => location.startsWith(path))
    return !!folder && /^[^\\/?#%]+$/.test(location.slice(folder.length))
}
// The row of an organization's own Constitution: its newest whose file is in the folder ConstitutionServices writes; null
// without one. A row whose file is anywhere else is logged and not read.
function constitution(organizationPartyId) {
    const rows = ec.entity
        .find("mantle.party.PartyContent")
        .condition({partyId: organizationPartyId, partyContentTypeEnumId: CONSTITUTION})
        .orderBy("-contentDate,-partyContentId")
        .disableAuthz()
        .list()
    for (const row of rows) {
        if (isConstitutionFile(row)) return row
        ec.logger.warn(
            `The Constitution ${row.partyContentId} of organization ${organizationPartyId} is not used: ` +
                `${row.contentLocation || "no file"} is not in the folder of its Constitution`
        )
    }
    return null
}
;({
    isUpload,
    choices,
    requireSlot,
    requireUpload,
    requireUploadChange,
    mayRead,
    inFolder,
    given,
    constitutionFolder,
    isConstitutionFile,
    constitution
})
