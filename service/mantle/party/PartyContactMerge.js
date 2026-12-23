// Both parties are already locked for merge. Keep a duplicate's history on the surviving party,
// without activating an expired address again. Guest claims deliberately skip the entire transfer.
const {find, ms, active, denied} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const entity = "mantle.party.contact.PartyContactMech"
const key = row => JSON.stringify([row.contactMechId, row.contactMechPurposeId])
const end = row => ms(row.thruDate) ?? Infinity
const conflict = () => denied("PARTY_CONTACT_OVERLAP", "Resolve conflicting contact periods before merging")

// Exact duplicates of the same purpose can also have separate immutable mechanisms. Include the
// phone extension and full delivery address so a similar address never hides a distinct contact.
function detail(row) {
    const {contactMechId, contactMechPurposeId} = row
    const contact = find("mantle.party.contact.ContactMech", {contactMechId}).one()
    if (!contact) return key(row)
    const type = contact.contactMechTypeEnumId
    const same = fields => JSON.stringify([type, contactMechPurposeId, ...fields])
    if (type === "CmtTelecomNumber") {
        const phone = find("mantle.party.contact.TelecomNumber", {contactMechId}).one()
        if (phone?.contactNumber) return same([phone.countryCode, phone.areaCode, phone.contactNumber, row.extension])
    } else if (type === "CmtPostalAddress") {
        const p = find("mantle.party.contact.PostalAddress", {contactMechId}).one()
        if (p?.address1 && p.postalCode)
            return same([
                p.toName,
                p.attnName,
                p.address1,
                p.address2,
                p.unitNumber,
                p.directions,
                p.city,
                p.cityGeoId,
                p.schoolDistrictGeoId,
                p.countyGeoId,
                p.stateProvinceGeoId,
                p.countryGeoId,
                p.postalCode,
                p.postalCodeExt,
                p.postalCodeGeoId,
                p.geoPointId,
                p.commercial,
                // two codes are never compared, which would tell who merges whether a code tried on one address is the other's:
                // an address with a door code is the same as no other
                p.accessCode ? contactMechId : null,
                p.telecomContactMechId,
                p.emailContactMechId,
                p.shipGatewayAddressId
            ])
    } else if (contact.infoString) return same([contact.infoString])
    return key(row)
}

function merge(toPartyId, fromPartyId, write = false) {
    const now = ec.user.nowTimestamp
    const all = Array.from(find(entity).condition("partyId", "in", [toPartyId, fromPartyId]).orderBy("fromDate").list())
    const current = new Map()
    const details = new Map()
    const incoming = new Set()
    for (const row of all) {
        if (!active(row, now)) continue
        const k = key(row)
        if (row.partyId === toPartyId) {
            if (current.has(k)) conflict()
            current.set(k, row)
            details.set(detail(row), row)
        } else {
            if (incoming.has(k)) conflict()
            incoming.add(k)
        }
    }
    const ends = new Map()
    const moves = []
    for (const row of all) {
        const k = key(row)
        const start = ms(row.fromDate)
        const finish = end(row)
        const from = row.partyId === fromPartyId
        const kept = from && active(row, now) && (current.get(k) || details.get(detail(row)))
        // Do not shorten a longer assignment or let a withdrawal disappear when collapsing a duplicate.
        if (kept && (end(kept) < finish || (row.allowSolicitation === "N" && kept.allowSolicitation !== "N"))) conflict()
        if (!kept && finish > ms(now) && finish > start) {
            if (start < ends.get(k)) conflict()
            ends.set(k, finish)
        }
        if (from) moves.push({row, kept})
    }
    if (write)
        for (const {row, kept} of moves) {
            if (kept) row.set("thruDate", now)
            row.set("partyId", toPartyId)
            row.update()
        }
}

;({merge})
