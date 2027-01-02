// The contacts of HOME (mr-home plan/design-core-apps.md §6.3): the household's people, who are its members and no contact book; the contacts it shares,
// which are all parties that it owns but its people, a contact's company too, changed by who may (HOUSEHOLD_CONTACTS_EDIT there) and kept in its one book
// (HouseholdProfile.contactBookId), which they leave as they are deleted; and the person's own, which nobody else sees. A business's directory and another
// household's people are not contacts there. What one person of the household reads of another's phone, email and birthday is PersonPrivacy.js's. A
// business's request asks none of this. CC0 plus patent grant.
const {find, one, unique} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const access = () => ec.resource.script("component://mr-mantle/service/mantle/Access.js")
const MEMBER = "mantle.party.HouseholdMember"
const BOOKS = "mantle.party.ContactBookServices."
const L = text => ec.l10n.localize(text)
const error = (text, values) => ec.message.addError(ec.resource.expand(text, "", values || {}))
const call = (name, parameters) => ec.service.sync().name(name).parameters(parameters).call() || {}

const isHome = () => !!households.mode()
// The household whose contacts the person sees; null for a guest and for who is in none
function household() {
    const now = households.mode()
    return now && households.inside(now) ? now.householdPartyId : null
}
const bookId = () => (household() && one("mantle.party.HouseholdProfile", {organizationPartyId: household()})?.contactBookId) || null
const mayEdit = () => !!bookId() && access().holds("HOUSEHOLD_CONTACTS_EDIT")

// The places in the household in use, now and before, of all its people or of these parties
const placesOf = (partyIds = null) => {
    const organizationPartyId = households.mode()?.householdPartyId
    if (!organizationPartyId || partyIds?.length === 0) return []
    const query = find(MEMBER, {organizationPartyId}).useCache(false).disableAuthz()
    return Array.from((partyIds ? query.condition("partyId", "in", unique(partyIds)) : query).list())
}
// What each of the parties ({partyId, ownerPartyId, privateOwnerUserId}, as read under the caller's filters) is to the person, by partyId: self, mine,
// person (of the household, now or before) or household (a contact it shares); a party that is none of them is left out
function kindsOf(parties) {
    const list = Array.from(parties)
    const ownPartyId = ec.user.userAccount?.partyId
    const organizationPartyId = household()
    const people = new Set(placesOf(list.map(party => party.partyId)).map(row => row.partyId))
    const kindOf = ({partyId, ownerPartyId, privateOwnerUserId}) => {
        if (partyId === ownPartyId) return "self"
        if (privateOwnerUserId) return privateOwnerUserId === ec.user.userId ? "mine" : null
        if (people.has(partyId)) return "person"
        return organizationPartyId && partyId !== organizationPartyId && ownerPartyId === organizationPartyId ? "household" : null
    }
    return new Map(list.map(party => [party.partyId, kindOf(party)]).filter(([, kind]) => kind))
}
const kindOf = partyId => {
    const party = partyId ? one("mantle.party.Party", {partyId}) : null
    return (party && kindsOf([party]).get(partyId)) || null
}
// Which of these parties the household shares now, a Set: not one that was deleted, nor somebody's own or a person of the household. Of a record that all
// the household reads, as who is called about a place, nobody else is named
function sharedOf(partyIds) {
    const ids = unique(Array.from(partyIds).filter(Boolean))
    const parties = ids.length
        ? Array.from(find("mantle.party.Party").condition("partyId", "in", ids).disableAuthz().list()).filter(row => row.disabled !== "Y")
        : []
    const kinds = kindsOf(parties)
    return new Set(parties.map(row => row.partyId).filter(partyId => kinds.get(partyId) === "household"))
}
const isShared = partyId => sharedOf([partyId]).has(partyId)
// Whether the person may change it: their own contacts, and with the right those of the household. A member's page is theirs, on About you
const mayChange = kind => kind === "mine" || (kind === "household" && mayEdit())
// Whether what is written about a party, sent to it and kept with it (its notes, messages, history and files) is on its pages: of one's own contact, of one
// that the household shares and of the household itself. Of its people, oneself too, it is of wherever they work, and is read there
const keepsRecords = partyId =>
    !isHome() || ["mine", "household"].includes(kindOf(partyId)) || (!!partyId && partyId === household())
// Whether a party may leave a book: a contact that the household shares is in its book until it is deleted
const staysInBook = (contactBookId, partyId) => isHome() && contactBookId === bookId() && kindOf(partyId) === "household"
// Which contacts a new one may be the same as (match#Contact): of one that is to be the person's own, their own; else what the household has. Null in a
// business's request
const matching = asPersonal => (!isHome() ? null : asPersonal ? ["mine"] : ["household", "person"])
// Whether a kind of relationship says what somebody is to somebody else, a label that gives nobody anything
const labels = relationshipTypeEnumId => households.HOME_RELATIONSHIPS.includes(relationshipTypeEnumId)
// The people of the household, its guests last: [partyId]
function people() {
    const order = ["HmkMember", "HmkChild", "HmkGuest"]
    const isCurrent = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js").active
    return placesOf()
        .filter(row => isCurrent(row))
        .sort((a, b) => order.indexOf(a.memberKindEnumId) - order.indexOf(b.memberKindEnumId))
        .map(row => row.partyId)
}
// What a person is in the household, in words: Member, Child, Guest, or that they are no longer in it. By partyId
function placeTexts(partyIds) {
    const texts = new Map()
    const isCurrent = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js").active
    for (const row of placesOf(partyIds)) {
        if (isCurrent(row)) texts.set(row.partyId, L(one("moqui.basic.Enumeration", {enumId: row.memberKindEnumId})?.description || ""))
        else if (!texts.has(row.partyId)) texts.set(row.partyId, L("No longer in the household"))
    }
    return texts
}

// The books of HOME, of get#UserContactBooks' list: one's own and the household's
const books = list => list.filter(book => book.isOwner || book.contactBookId === bookId())
// What the list of contacts shows, by its scopes: all of them, the household's people, the contacts it shares, one's own, and one's other books
function scopes(bookList) {
    const shared = bookList.find(book => !book.isOwner)
    return [
        {key: "all", text: L("All contacts")},
        ...(households.mode()?.householdPartyId ? [{key: "household", text: L("Household")}] : []),
        ...(shared ? [{key: shared.contactBookId, text: L("Household contacts")}] : []),
        {key: "mine", text: L("My contacts")},
        ...bookList.filter(book => book.isOwner && !book.isDefault).map(book => ({key: book.contactBookId, text: book.contactBookName}))
    ]
}

// The name of a party that the person sees, for a message; never its id
function refOf(partyId) {
    const party = partyId ? one("mantle.party.PartyDetail", {partyId}) : null
    const name = party && kindsOf([party]).has(partyId) ? ec.resource.expand("PartyNameOnlyTemplate", "", party).trim() : ""
    return name || L("This contact")
}
// A new contact that the household shares, from store#ContactParty's map, in its book and in the person's own: its partyId, or null with an error
function create(contact) {
    if (!mayEdit()) return (error("You may not change the household's contacts"), null)
    const {partyId} = call(BOOKS + "store#ContactParty", {contact})
    if (ec.message.hasError()) return null
    call(BOOKS + "add#ContactBookParties", {contactBookId: bookId(), partyIdList: [partyId]})
    return ec.message.hasError() ? null : partyId
}
// A copy of one's own contact for the household, with its names, birthday, phones, emails, websites and addresses, and nothing written about it: the
// contact itself stays its owner's alone. One that the household has already is the answer, and no second is made. Its partyId with a message, or null with
// an error
function share(partyId) {
    const party = partyId ? one("mantle.party.PartyDetail", {partyId}) : null
    if (!isHome() || !party || kindsOf([party]).get(partyId) !== "mine" || party.disabled === "Y") return error("This contact is not available"), null
    if (!mayEdit()) return (error("You may not change the household's contacts"), null)
    const current = entity =>
        Array.from(find(entity, {partyId}).conditionDate("fromDate", "thruDate", ec.user.nowTimestamp).orderBy("fromDate").list()).map(row => row.getMap())
    const infos = current("mantle.party.contact.PartyContactMechInfo")
    const ofType = contactMechTypeEnumId => infos.filter(row => row.contactMechTypeEnumId === contactMechTypeEnumId && row.infoString)
    const {organizationName, jobTitle} =
        party.partyTypeEnumId === "PtyOrganization" ? party : call("mantle.party.ContactImportServices.get#ContactOrganization", {partyId})
    const names = ["partyTypeEnumId", "firstName", "middleName", "lastName", "personalTitle", "suffix", "nickname"]
    const {birthDate} = one("mantle.party.Person", {partyId}) || {}
    const contact = {
        ...Object.fromEntries(names.map(name => [name, party[name] ?? null])),
        birthDate: birthDate == null ? null : new Date(Number(String(birthDate))).toISOString().substring(0, 10),
        organizationName,
        jobTitle,
        emails: ofType("CmtEmailAddress").map(row => ({emailAddress: row.infoString, contactMechPurposeId: row.contactMechPurposeId})),
        websites: ofType("CmtWebAddress").map(row => ({webAddress: row.infoString, contactMechPurposeId: row.contactMechPurposeId})),
        phones: current("mantle.party.contact.PartyContactMechTelecomNumber"),
        addresses: current("mantle.party.contact.PartyContactMechPostalAddress")
    }
    const {matchedPartyId} = call("mantle.party.ContactImportServices.match#Contact", {contact, homeKinds: ["household"]})
    const sharedPartyId = matchedPartyId || create(contact)
    if (!sharedPartyId || ec.message.hasError()) return null
    if (matchedPartyId) ec.message.addMessage(L("The household has this contact already"), "info")
    else ec.message.addMessage(L("A copy is with the household's contacts"), "success")
    return sharedPartyId
}
;({
    isHome,
    household,
    bookId,
    mayEdit,
    kindsOf,
    kindOf,
    sharedOf,
    isShared,
    mayChange,
    keepsRecords,
    staysInBook,
    matching,
    labels,
    people,
    placeTexts,
    books,
    scopes,
    refOf,
    create,
    share
})
