// A party's identifications (plans/archive/Data-Model-Review.md K2, 12 #1): a party may hold more than one of a type, so "the" one
// of a type is the open one (no expiry) first, then the latest expiring, then the latest made. A descending date in SQL
// puts an empty one last (DESC NULLS LAST), so the order is made here.
//
// Whoever sees a party reads the numbers others know it by in trade (OPEN). Every other one is a tax or government number (a
// type an installation adds too, until it is named there): the party's own to read, and that of who keeps the books, does the
// payroll or the tax forms, or works for HR. The entity filter MANTLE_PRIVATE_PID (OrganizationFilters.xml) holds each find of
// an app's user to it; it runs filterMap in every such find, so that asks permissions alone. Accounting's and People's own
// lists of a party's identifications have their services' rules (CustomerFinance.js, Employees.js). CC0 plus patent grant.
const {has} = ec.resource.script("component://mr-mantle/service/mantle/Access.js")
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {denied} = lib
const ENTITY = "mantle.party.PartyIdentification"
const OPEN = ["PtidGln", "PtidDuns", "PtidDuns4", "PtidCust", "PtidVend"]
const READERS = [
    "ACCOUNTING_VIEW",
    "ACCOUNTING_ADMIN",
    "TAX_STATEMENT_EDIT",
    "PAYROLL_VIEW",
    "PAYROLL_EDIT",
    "PEOPLE_HR_VIEW",
    "PEOPLE_HR_EDIT"
]
const readsAll = () => READERS.some(has)
const ownPartyId = () => (ec.user.userId && ec.user.userAccount?.partyId) || null

// Whether the user reads the party's number of a type, of a party they see.
const readable = ({partyId, partyIdTypeEnumId}) =>
    OPEN.includes(partyIdTypeEnumId) || (!!partyId && partyId === ownPartyId()) || readsAll()
// The same as an EntityFilter's map: no condition for a user who reads every type.
function filterMap() {
    if (readsAll()) return {}
    const any = [{partyIdTypeEnumId: OPEN}]
    if (ownPartyId()) any.push({partyId: ownPartyId()})
    return {_join: "or", _list: any}
}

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
// The party's identification of the type, or null: what a tax form, a payslip or an invoice states, so whichever organization
// has the party, for a user who reads the type. One whose value could not be decrypted is refused by its id, so that none of
// them is made with a placeholder for the number, or as if the party had none.
function current(partyId, partyIdTypeEnumId) {
    if (!partyId || !partyIdTypeEnumId) return null
    if (!ec.artifactExecution.authzDisabled() && !readable({partyId, partyIdTypeEnumId})) return null
    const rows = Array.from(ec.entity.find(ENTITY).disableAuthz().condition({partyId, partyIdTypeEnumId}).useCache(false).list())
    const found = rows.sort(compare)[0] || null
    if (found?.isUnreadable("idValue"))
        denied(
            "IDENTIFICATION_UNREADABLE",
            "The identification " + found.partyIdentificationId + " of party " + partyId + " could not be decrypted: enter its number again"
        )
    return found
}
// What is decided by whether a party has a number, such as an employee's wage form, asks this first: current answers null for
// no number and for one that is not the user's to read.
function requireReader() {
    if (!ec.artifactExecution.authzDisabled() && !readsAll())
        denied("PERMISSION_DENIED", "Reading tax numbers needs one of " + READERS.join(", "))
}
;({current, requireReader, ordered, compare, readable, filterMap})
