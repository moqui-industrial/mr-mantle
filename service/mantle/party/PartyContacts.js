// A party may have several phone numbers and a number may have several purposes. Serialize changes
// on the party, including creation of its first link. Unfiltered reads are for integrity checks only.
const {denied, find, one, ms, active, regionOfCountry} = ec.resource.script(
    "component://mr-mantle/service/mantle/ledger/EntityLib.js"
)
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

// The contact of the party's period, for a caller that names the period alone (REST). Each field is a condition of its own,
// since one() with the whole key leaves out a map's other fields.
function contactOf({partyId, contactMechId, partyContactMechId}) {
    if (contactMechId) return contactMechId
    if (!partyContactMechId) changed()
    const row = ec.entity.find(entity).condition("partyId", partyId).condition("partyContactMechId", partyContactMechId).one()
    if (!row) changed()
    return row.contactMechId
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
// which a service that answers the address would otherwise open for REST, an agent's tool or a page. The value is the reader's own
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
    replace
})
