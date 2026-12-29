// A party may have several phone numbers and a number may have several purposes. Serialize changes
// on the party, including creation of its first link. Unfiltered reads are for integrity checks only.
//
// A contact mechanism has no owner of its own, and its id is easily another party's, so a person's call (EntityLib.personCall)
// names one only for a party that has it. get#PartyContactInfo and get#PartyContactInfoList answer no other (shownInfo,
// shownLists), and a change that takes a contactMechId refuses it with PARTY_CONTACT_UNAVAILABLE (requireOwn; contactOf, store,
// restore and resolve ask it themselves). nameable says which are the party's. An employee's private contacts are left out of the same
// answers and kept from the same changes, by PersonPrivacy.js. A Mantle service beneath reads and writes its own record's
// address, which it has checked: a shipment's labels, an invoice, a payslip.
const {denied, find, one, ms, active, personCall, regionOfCountry, isPlaceholder} = ec.resource.script(
    "component://mr-mantle/service/mantle/ledger/EntityLib.js"
)
const {blank, unique} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const periods = ec.resource.script("component://mr-mantle/service/mantle/PeriodGuard.js")
const entity = "mantle.party.contact.PartyContactMech"
const links = ({partyId, contactMechId}) => ec.entity.find(entity).condition({partyId, contactMechId})
const end = row => ms(row.thruDate) ?? Infinity
const refusals = {
    stale: ["PARTY_CONTACT_CHANGED", "The contact period changed. Refresh before saving"],
    dates: ["PARTY_CONTACT_DATES", "Check the dates of this contact period"],
    overlap: ["PARTY_CONTACT_OVERLAP", "Resolve overlapping contact periods for this purpose first"]
}
const changed = () => denied(...refusals.stale)

// The kinds of contact information, by the prefix of their fields in the ContactServices, with what get#PartyContactInfo answers
// of each beside its ids, purpose and records
const kinds = {
    postal: ["postalAddress", "postalAddressStateGeo", "postalAddressCountryGeo", "postalAddressGeoPoint", "postalTrustLevelEnum"],
    telecom: ["telecomNumber"],
    fax: ["faxTelecomNumber"],
    email: ["emailAddress"],
    web: ["webAddress"],
    other: ["otherInfoString"]
}
const idFields = Object.keys(kinds).map(kind => kind + "ContactMechId")
const partyNotes = () => ec.resource.script("component://mr-mantle/service/mantle/party/PartyNotes.js")
const personPrivacy = () => ec.resource.script("component://mr-mantle/service/mantle/party/PersonPrivacy.js")
const either = (fields, ids) =>
    ec.entity.conditionFactory.makeCondition(
        fields.map(field => ec.entity.conditionFactory.makeCondition(field, "in", ids)),
        "or"
    )

// Of the parties, the organizations the user reads, whose address their people may have too.
function sharingOrganizations(partyIds) {
    if (!partyIds.length || ec.resource.script("component://mr-mantle/service/mantle/Access.js").projectClient() || ec.user.hasPermission("EXTERNAL_USER")) return new Set()
    const organizations = find("mantle.party.Party", {partyTypeEnumId: "PtyOrganization"}).condition("partyId", "in", partyIds)
    return new Set(
        Array.from(organizations.selectField("partyId").list())
            .map(row => row.partyId)
            .filter(partyNotes().reads)
    )
}

// Of the contact mechanisms, those a person may name for the party, as a Set of ids: one it has or had (PartyContactMech of any
// date), one a payment method of its names, the address of an organization the user reads, and a phone number or email
// address that one of its own addresses names and that nobody, or such an organization, has now.
function nameable(partyId, contactMechIds) {
    const asked = unique(contactMechIds.map(id => String(id ?? "")))
    if (blank(partyId) || !asked.length) return new Set()
    const idsOf = (query, fields) => {
        for (const field of fields) query.selectField(field)
        return Array.from(query.list()).flatMap(row => fields.map(field => row[field]))
    }
    const found = new Set(idsOf(find(entity, {partyId}).condition("contactMechId", "in", asked), ["contactMechId"]))
    const others = asked.filter(id => !found.has(id))
    if (!others.length) return found
    const namedBy = (name, key, fields) => new Set(idsOf(find(name, key).condition(either(fields, others)), fields))
    const ofPayment = namedBy("mantle.account.method.PaymentMethod", {ownerPartyId: partyId}, [
        "postalContactMechId",
        "telecomContactMechId",
        "emailContactMechId"
    ])
    const ofAddress = namedBy("mantle.party.contact.PartyContactMechPostalAddress", {partyId}, [
        "telecomContactMechId",
        "emailContactMechId"
    ])
    const holders = Array.from(find(entity).condition("contactMechId", "in", others).list()).filter(row => active(row))
    const sharing = sharingOrganizations(unique(holders.map(row => row.partyId)))
    const addresses = sharing.size
        ? new Set(idsOf(find("mantle.party.contact.PostalAddress").condition("contactMechId", "in", others), ["contactMechId"]))
        : new Set()
    for (const id of others) {
        const having = holders.filter(row => row.contactMechId === id)
        const shared = having.some(row => sharing.has(row.partyId))
        if (ofPayment.has(id) || (shared && addresses.has(id)) || (ofAddress.has(id) && (shared || !having.length))) found.add(id)
    }
    return found
}

// Of those, the ones the user is shown: without a contact the party, an employee, has for private purposes alone.
function shownOf(partyId, contactMechIds, privacy = personPrivacy().contactPrivacy([partyId])) {
    const shown = nameable(partyId, contactMechIds)
    for (const id of shown.size ? privacy.leftOutMechs(partyId) : []) shown.delete(id)
    return shown
}

// A person's change names contact mechanisms of the party only, and none they are not shown: contactMechId and the id of each
// kind in the fields given. Any other call passes.
function requireOwn(partyId, fields) {
    if (!personCall()) return
    const ids = ["contactMechId", ...idFields].map(name => fields[name]).filter(id => !blank(id))
    if (!ids.length) return
    const shown = shownOf(partyId, ids)
    const other = ids.find(id => !shown.has(String(id)))
    if (other) denied("PARTY_CONTACT_UNAVAILABLE", "Contact information " + other + " is not available for this party")
}

// Whether the user is shown the postal address: one of a party they read, that is not left out for them, or of a facility that
// the filters of their grant show.
function showsAddress(contactMechId) {
    if (blank(contactMechId)) return false
    const id = String(contactMechId)
    const having = (name, field) =>
        unique(
            Array.from(find(name, {contactMechId: id}).selectField(field).list()).map(row => row[field])
        )
    return (
        having(entity, "partyId").some(partyId => partyNotes().reads(partyId) && shownOf(partyId, [id]).has(id)) ||
        having("mantle.facility.FacilityContactMech", "facilityId").some(
            facilityId => !!ec.entity.find("mantle.facility.Facility").condition({facilityId}).one()
        )
    )
}

// Whether the postal address names the phone number (PostalAddress.telecomContactMechId), so that an order, a shipment or a
// return that takes the address may take the phone too.
const namesPhone = (postalContactMechId, contactMechId) =>
    !blank(postalContactMechId) &&
    !blank(contactMechId) &&
    find("mantle.party.contact.PostalAddress", {contactMechId: String(postalContactMechId)}).one()?.telecomContactMechId ===
        String(contactMechId)

// The ids of what the parts of the order, or the route segments of the shipment, go to or come from, when the user finds that
// record (under the entity filters of the page that calls): it is the record's own address, whoever has it.
function recordContacts({orderId, shipmentId}) {
    const found = (header, parts, key, fields) => {
        if (blank(Object.values(key)[0]) || !ec.entity.find(header).condition(key).one()) return []
        return Array.from(ec.entity.find(parts).condition(key).list()).flatMap(row => fields.map(field => row[field]))
    }
    return new Set([
        ...found("mantle.order.OrderHeader", "mantle.order.OrderPart", {orderId}, ["postalContactMechId", "telecomContactMechId"]),
        ...found("mantle.shipment.Shipment", "mantle.shipment.ShipmentRouteSegment", {shipmentId}, [
            "originPostalContactMechId",
            "originTelecomContactMechId",
            "destPostalContactMechId",
            "destTelecomContactMechId"
        ])
    ])
}

// get#PartyContactInfo's answer to a person (its context): the fields to empty, those of each contact that is not the party's or
// the order's or shipment's named, or that the user is not shown; for a party the user does not read, all but the record's.
function shownInfo(p) {
    const answered = Object.keys(kinds).filter(kind => !blank(p[kind + "ContactMechId"]))
    if (!answered.length) return {}
    const {partyId} = p
    const idOf = kind => String(p[kind + "ContactMechId"])
    const record = recordContacts(p)
    const privacy = personPrivacy().contactPrivacy([partyId])
    const shown = partyNotes().reads(partyId) ? shownOf(partyId, answered.map(idOf), privacy) : new Set()
    const out = {}
    for (const kind of answered) {
        const purposeId = p[kind + "ContactMechPurposeId"] || p[kind + "PartyContactMech"]?.contactMechPurposeId
        if (record.has(idOf(kind)) || (shown.has(idOf(kind)) && !privacy.hides(partyId, purposeId))) continue
        for (const name of ["ContactMechId", "ContactMech", "ContactMechPurposeId", "PartyContactMech"]) out[kind + name] = null
        for (const name of kinds[kind]) out[name] = null
    }
    return out
}

// The purpose of the email address such an answer takes for want of the one asked for: the work one when the primary one is
// left out.
const primaryEmail = partyId =>
    personPrivacy().contactPrivacy([partyId]).hides(partyId, "EmailPrimary") ? "EmailWork" : "EmailPrimary"

// get#PartyContactInfoList's lists for a person: the rows of the party's contacts without those the user is not shown, and an
// address without the phone number or email address it names when that is not one they are. Of a party the user does not read,
// none.
function shownLists(p) {
    const {partyId} = p
    if (!partyNotes().reads(partyId))
        return Object.fromEntries(
            ["postalAddressList", "telecomNumberList", "emailAddressList", "webAddressList"]
                .filter(name => p[name])
                .map(name => [name, []])
        )
    const privacy = personPrivacy().contactPrivacy([partyId])
    const rowsOf = (name, kind) =>
        p[name] ? Array.from(p[name]).filter(row => !privacy.hides(partyId, row[kind + "ContactMechPurposeId"])) : null
    const addresses = rowsOf("postalAddressList", "postal")
    const linked = (addresses || []).flatMap(row => [row.telecomContactMechId, row.emailContactMechId]).filter(id => !blank(id))
    const shown = shownOf(partyId, linked, privacy)
    const withShownLinks = row => {
        const kept = Object.assign({}, row)
        for (const kind of ["telecom", "email"]) {
            if (blank(row[kind + "ContactMechId"]) || shown.has(String(row[kind + "ContactMechId"]))) continue
            for (const name of [kind + "ContactMechId", kind + "ContactMech", ...kinds[kind]]) kept[name] = null
        }
        return kept
    }
    return {
        postalAddressList: addresses && addresses.map(withShownLinks),
        telecomNumberList: rowsOf("telecomNumberList", "telecom"),
        emailAddressList: rowsOf("emailAddressList", "email"),
        webAddressList: rowsOf("webAddressList", "web")
    }
}

function lock(partyId) {
    // A nested confirmation email must still be able to reference the party through its foreign key.
    const party = find("mantle.party.Party", {partyId}).forNoKeyUpdate(true).one()
    if (!party || party.mergedToPartyId) denied("PARTY_UNAVAILABLE", "Choose an available party")
}

function guard(row, original) {
    const {partyId, contactMechId, contactMechPurposeId} = row
    lock(partyId)
    if (
        original &&
        original.partyId !== partyId &&
        (!ec.artifactExecution.authzDisabled() ||
            find("mantle.party.Party", {partyId: original.partyId}).one()?.mergedToPartyId !== partyId)
    )
        denied("PARTY_CONTACT_TRANSFER", "Only a party merge can transfer contact information")
    // The merge checked the combined schedule under both party locks (PartyContactMerge.js). The guard keeps their shared past.
    periods.guard(null, null, entity, {partyId, contactMechId, contactMechPurposeId}, "partyContactMechId", row, original, {
        unchanged: ["partyId"],
        refusals
    })
}

// An explicit selector includes ended and future periods. Check all supplied fields, including the
// party and purpose. A former key may match several rows after a same-tick remove and return.
function selected(p, purpose, at) {
    const query = links(p)
    if (purpose) query.condition("contactMechPurposeId", purpose)
    if (p.partyContactMechId) query.condition("partyContactMechId", p.partyContactMechId)
    if (p.fromDate != null) query.condition("fromDate", p.fromDate)
    const exact = p.partyContactMechId || p.fromDate != null
    if (!exact) query.conditionDate("fromDate", "thruDate", at)
    const rows = Array.from(query.forUpdate(true).list())
    if (exact && !rows.length) changed()
    if ((exact && rows.length > 1) || new Set(rows.map(row => row.contactMechPurposeId)).size !== rows.length)
        denied("PARTY_CONTACT_AMBIGUOUS", "Choose the contact period by ID")
    return rows
}

// The contact of the party's period, also for a caller that names the period alone (REST); a period named is the party's. Each
// field is a condition of its own, since one() with the whole key leaves out a map's other fields.
function contactOf({partyId, contactMechId, partyContactMechId}) {
    if (!contactMechId && !partyContactMechId) changed()
    if (partyContactMechId) {
        const row = ec.entity.find(entity).condition("partyId", partyId).condition("partyContactMechId", partyContactMechId).one()
        if (!row) changed()
        contactMechId = contactMechId || row.contactMechId
    }
    requireOwn(partyId, {contactMechId})
    return contactMechId
}

function close(row, at) {
    if (end(row) <= ms(at) || end(row) === ms(row.fromDate)) return
    row.set("thruDate", ms(row.fromDate) > ms(at) ? row.fromDate : at)
    row.update()
}

function expire(p) {
    lock(p.partyId)
    const at = ec.user.nowTimestamp
    const rows = selected(p, p.contactMechPurposeId, at)
    for (const row of rows) close(row, at)
    return rows.map(row => row.partyContactMechId)
}

// Undo the end of a period. One that has not ended yet, or ended only now, is reopened; one that ended earlier
// keeps its history, and the contact returns from now in a period of its own (a return after a gap).
function restore(p) {
    if (!p.partyContactMechId && p.fromDate == null) changed()
    lock(p.partyId)
    const at = ec.user.nowTimestamp
    const [row] = selected(p, p.contactMechPurposeId, at)
    requireOwn(p.partyId, {contactMechId: row.contactMechId})
    if (row.thruDate == null) return row.partyContactMechId
    if (end(row) >= ms(at)) {
        row.set("thruDate", null)
        row.update()
        return row.partyContactMechId
    }
    const fields = row.getMap()
    for (const name of ["partyContactMechId", "fromDate", "thruDate", "lastUpdatedStamp"]) delete fields[name]
    const returned = ec.entity.makeValue(entity).setAll(fields).set("fromDate", at)
    returned.setSequencedIdPrimary().create()
    return returned.partyContactMechId
}

function store(p) {
    const {partyId, contactMechId, contactMechPurposeId, oldContactMechPurposeId, expireOld, allowSolicitation} = p
    requireOwn(partyId, {contactMechId})
    lock(partyId)
    const at = ec.user.nowTimestamp
    const rows = selected(p, oldContactMechPurposeId || (expireOld ? null : contactMechPurposeId), at)
    if ((oldContactMechPurposeId && !rows.length) || rows.some(row => !active(row, at))) changed()
    if (expireOld) for (const row of rows) close(row, at)
    const [existing] = expireOld || oldContactMechPurposeId ? selected({partyId, contactMechId}, contactMechPurposeId, at) : rows
    if (existing) {
        if (allowSolicitation && existing.allowSolicitation !== allowSolicitation) {
            existing.set("allowSolicitation", allowSolicitation)
            existing.update()
        }
        return existing.partyContactMechId
    }
    const next = links(p)
        .condition("contactMechPurposeId", contactMechPurposeId)
        .condition("fromDate", ">", at)
        .orderBy("fromDate")
        .list()
        .find(row => end(row) > ms(row.fromDate))
    return ec.service
        .sync()
        .name("create#" + entity)
        .parameters({
            partyId,
            contactMechId,
            contactMechPurposeId,
            fromDate: at,
            thruDate: p.thruDate ?? next?.fromDate ?? null,
            extension: p.extension,
            comments: p.comments,
            allowSolicitation,
            usedSince: p.usedSince,
            usedUntil: p.usedUntil,
            verifyCode: p.verifyCode,
            verifyCodeDate: p.verifyCodeDate,
            verifyCodeAttempts: p.verifyCodeAttempts
        })
        .call()?.partyContactMechId
}

// The composite form may name an exact link, or ask to replace by purpose. A party can have
// several current contacts of one purpose. Only the caller can choose between them.
function resolve(p, prefix) {
    const id = p[prefix + "PartyContactMechId"]
    const purpose = p[prefix + "ContactMechPurposeId"]
    const query = ec.entity
        .find(entity)
        .condition("partyId", p.partyId)
        .conditionDate("fromDate", "thruDate", ec.user.nowTimestamp)
    if (id) query.condition("partyContactMechId", id)
    if (purpose) query.condition("contactMechPurposeId", purpose)
    const rows = query.limit(2).list()
    if (id && !rows.length) changed()
    if (rows.length > 1) denied("PARTY_CONTACT_AMBIGUOUS", "Select the contact to replace for this purpose")
    requireOwn(p.partyId, {contactMechId: rows[0]?.contactMechId})
    return rows[0]?.contactMechId
}

// Immutable contact edits bind before creating the replacement, even when the details haven't
// changed. Without a selector the old payment-method and detached-address paths remain available.
function current(p) {
    lock(p.partyId)
    if (!p.contactMechPurposeId && !p.partyContactMechId) return null
    const at = ec.user.nowTimestamp
    const [row] = selected(p, p.contactMechPurposeId, at)
    if (row && !active(row, at)) changed()
    return row
}

function replace(p, row, newContactMechId, expireCurrent = true) {
    const at = ec.user.nowTimestamp
    const thruDate = row?.thruDate ?? null
    if (row && expireCurrent) close(row, at)
    return ec.service
        .sync()
        .name("create#" + entity)
        .parameters({
            partyId: p.partyId,
            contactMechId: newContactMechId,
            fromDate: at,
            thruDate,
            contactMechPurposeId: row?.contactMechPurposeId || p.contactMechPurposeId,
            extension: p.extension || row?.extension,
            comments: p.comments || row?.comments,
            // Consent is destination-specific. An edit form may echo the old grant. A new destination
            // needs its own consent record, while an explicit refusal still applies.
            allowSolicitation: p.allowSolicitation === "N" || row?.allowSolicitation === "N" ? "N" : null
        })
        .call()?.partyContactMechId
}

// An address as every reader but the one who delivers to it gets it: without its door or gate code (PostalAddress.accessCode, encrypted),
// which a page or a script that a service answers the address to would otherwise open. The value is the reader's own
// copy, so nothing stored changes; a save from what was read sends no code and keeps the stored one.
function withoutAccessCode(address) {
    if (address) address.accessCode = null
    return address
}

// The addresses of these that have a door or gate code, for a form that says so: no code is read.
const withAccessCode = contactMechIds => {
    const found = find("mantle.party.contact.PostalAddress").condition("contactMechId", "in", contactMechIds)
    return new Set(
        contactMechIds.length
            ? Array.from(found.condition("accessCode", "is-not-null", null).selectField("contactMechId").list()).map(
                  row => row.contactMechId
              )
            : []
    )
}

// The words of a place as they are compared: in lower case, without punctuation, and a usual word of a street or a unit as its
// abbreviation. The words themselves stay apart, so 1 23rd St is not 12 3rd St. The points of the compass are left out of the
// table, since E St and East St may be two streets of one city: a change of one is a change.
const ABBREVIATIONS = {
    alley: "aly",
    apartment: "apt",
    av: "ave",
    avenue: "ave",
    boulevard: "blvd",
    building: "bldg",
    circle: "cir",
    court: "ct",
    crescent: "cres",
    drive: "dr",
    expressway: "expy",
    floor: "fl",
    freeway: "fwy",
    highway: "hwy",
    lane: "ln",
    parkway: "pkwy",
    place: "pl",
    plaza: "plz",
    road: "rd",
    room: "rm",
    square: "sq",
    street: "st",
    suite: "ste",
    terrace: "ter",
    trail: "trl"
}
const placeWords = (...parts) =>
    parts
        .map(part =>
            String(part ?? "")
                .normalize("NFC")
                .toLowerCase()
        )
        .join(" ")
        // an apostrophe, and a point that is not in a number (N.W.), part no words
        .replace(/['\u2019]|(?<!\p{N})\.|\.(?!\p{N})/gu, "")
        .split(/[^\p{L}\p{M}\p{N}]+/u)
        .filter(Boolean)
        .map(word => (Object.hasOwn(ABBREVIATIONS, word) ? ABBREVIATIONS[word] : word))
        .join(" ")
// Whether two addresses are the same place: the street with its number, unit and apartment (wherever each is written), the city,
// the postal code (in the USA its first five digits), the state and the country. Whatever is in doubt is another place.
function samePlace(a, b) {
    const [first, second] = [a, b].map(address => {
        const code = String(address.postalCode ?? "")
        return [
            placeWords(address.address1, address.address2, address.unitNumber),
            placeWords(address.city),
            address.countryGeoId === "USA"
                ? code.replace(/\D/g, "").slice(0, 5)
                : (code + (address.postalCodeExt ?? "")).toLowerCase().replace(/[\s-]/g, ""),
            address.cityGeoId || "",
            address.stateProvinceGeoId || "",
            address.countryGeoId || ""
        ]
    })
    return first.every((part, index) => part === second[index])
}
// The door or gate code of an address as an edit leaves it (update#PartyPostalAddress, update#FacilityPostalAddress): a new one when it is
// given, none when it is asked to be cleared, else the one it has, which the one who edits is not shown. That one stays only while
// the address is the same place: elsewhere it would tell the code of the old door to whoever delivers to the new one, and a wrong
// code is worse than none.
const givenCode = p => String(p.accessCode ?? "").trim()
function doorCode(changed, original, p) {
    const code = givenCode(p)
    if (code) return code
    const clear = [true, "true", "Y"].includes(p.clearAccessCode)
    return clear || !samePlace(changed, original) ? null : original.accessCode
}
// The code of the new address row of an edit: none for one that could not be decrypted, which is said.
function writtenCode(accessCode) {
    if (!isPlaceholder(accessCode)) return accessCode
    ec.message.addMessage(ec.l10n.localize("The door or gate code of the address could not be read: enter it again"), "warning")
    return null
}
// Whether an edit leaves an address as it is, so that no new one is made. Never with a code given: that the address stayed would
// tell a caller who tries codes that this one is right.
const unchanged = (changed, original, p) => !givenCode(p) && changed.equals(original)

// The state or province of an address that is saved is one of its country (EntityLib.js regionOfCountry), for whoever saves it: a page,
// an import, service REST or an agent. An address without either is taken.
function checkRegion({stateProvinceGeoId, countryGeoId}) {
    if (!stateProvinceGeoId || !countryGeoId || regionOfCountry(stateProvinceGeoId, countryGeoId)) return
    const nameOf = geoId => one("moqui.basic.Geo", {geoId})?.geoName || geoId
    denied(
        "ADDRESS_STATE_COUNTRY",
        "State or province: " + nameOf(stateProvinceGeoId) + " is not in " + nameOf(countryGeoId) + ". Change it or the country"
    )
}

;({
    withoutAccessCode,
    withAccessCode,
    doorCode,
    writtenCode,
    unchanged,
    checkRegion,
    guard,
    lock,
    contactOf,
    store,
    expire,
    restore,
    resolve,
    current,
    replace,
    requireOwn,
    showsAddress,
    shownInfo,
    shownLists,
    primaryEmail,
    namesPhone
})
