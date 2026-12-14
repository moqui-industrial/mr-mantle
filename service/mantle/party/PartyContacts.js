// A party may have several phone numbers and a number may have several purposes. Serialize changes
// on the party, including creation of its first link. Unfiltered reads are for integrity checks only.
const {denied, find, ms, active} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const entity = "mantle.party.contact.PartyContactMech"
const links = ({partyId, contactMechId}) => ec.entity.find(entity).condition({partyId, contactMechId})
const end = row => ms(row.thruDate) ?? Infinity
const conflict = () => denied("PARTY_CONTACT_OVERLAP", "Resolve overlapping contact periods for this purpose first")
const changed = () => denied("PARTY_CONTACT_CHANGED", "The contact period changed. Refresh before saving")

function lock(partyId) {
    // A nested confirmation email must still be able to reference the party through its foreign key.
    const party = find("mantle.party.Party", {partyId}).forNoKeyUpdate(true).one()
    if (!party || party.mergedToPartyId) denied("PARTY_UNAVAILABLE", "Choose an available party")
}

function guard(row, original) {
    const {partyId, contactMechId, contactMechPurposeId, partyContactMechId} = row
    const start = ms(row.fromDate)
    const finish = end(row)
    if (!Number.isFinite(start) || !(finish >= start)) denied("PARTY_CONTACT_DATES", "Check the dates of this contact period")
    lock(partyId)
    if (original) {
        // An entity update may have read the original before it waited on the party lock.
        const saved = find(entity, {partyContactMechId}).forUpdate(true).one()
        if (
            !saved ||
            saved.partyId !== original.partyId ||
            ms(saved.fromDate) !== ms(original.fromDate) ||
            end(saved) !== end(original)
        )
            changed()
        if (original.partyId !== partyId) {
            if (
                !ec.artifactExecution.authzDisabled() ||
                find("mantle.party.Party", {partyId: original.partyId}).one()?.mergedToPartyId !== partyId
            )
                denied("PARTY_CONTACT_TRANSFER", "Only a party merge can transfer contact information")
            // The merge checks the combined schedule under both party locks. Their pasts may overlap.
            return
        }
        if (start >= ms(original.fromDate) && finish <= end(original)) return
    }
    if (start === finish) return
    const others = find(entity, {partyId, contactMechId, contactMechPurposeId})
    if (partyContactMechId) others.condition("partyContactMechId", "!=", partyContactMechId)
    if (row.thruDate != null) others.condition("fromDate", "<", row.thruDate)
    for (const other of others.list()) if (end(other) > start && end(other) > ms(other.fromDate)) conflict()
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

;({guard, lock, store, expire, restore, resolve, current, replace})
