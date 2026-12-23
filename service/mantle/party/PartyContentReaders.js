// Who reads the slots of a party kept from the others who see it: the signatures printed on checks, and the papers of a
// person's employment. On one's own party one reads them all; else a signature is read by who prints checks
// (PaymentWorkflow.js treasury) or keeps it, and a paper by who views or edits HR's records. Any other slot, and a file
// attached to the party, is read with the party; an organization's Constitution has its own rule (PartyContent.js mayRead).
//
// The entity filter MANTLE_PRIVATE_PCNT (OrganizationFilters.xml) holds each find of an app's user to it, so a screen, a
// report, a data document and REST read the same rows. The filter runs this in every such find: it asks permissions alone.
// CC0 plus patent grant.
const {has} = ec.resource.script("component://mr-mantle/service/mantle/Access.js")

const readsSignatures = () =>
    has("ACCOUNTING_ADMIN") || (has("PAYMENT_EDIT") && (has("PAYMENT_VIEW") || has("ACCOUNTING_VIEW")))
const readsPapers = () => has("PEOPLE_HR_VIEW") || has("PEOPLE_HR_EDIT")
const READERS = {
    PcntPaymentSignaturePrimary: readsSignatures,
    PcntPaymentSignatureSecondary: readsSignatures,
    PcntIdentityDocument: readsPapers,
    PcntEmplAuthzDocument: readsPapers
}
const ownPartyId = () => (ec.user.userId && ec.user.userAccount?.partyId) || null

// Whether the user reads a slot (its PartyContent row), of a party they see.
function readable(row) {
    const typeId = row.partyContentTypeEnumId
    if (!Object.hasOwn(READERS, typeId || "")) return true
    return (!!row.partyId && row.partyId === ownPartyId()) || READERS[typeId]()
}
// The same as an EntityFilter's map: no condition for a user who reads every type.
function filterMap() {
    const withheld = Object.keys(READERS).filter(typeId => !READERS[typeId]())
    if (!withheld.length) return {}
    const any = [{partyContentTypeEnumId: null}, {_comp: "not-in", partyContentTypeEnumId: withheld}]
    if (ownPartyId()) any.push({partyId: ownPartyId()})
    return {_join: "or", _list: any}
}
;({KEPT: Object.keys(READERS), readsSignatures, readable, filterMap})
