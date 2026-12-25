// Contact details are immutable. Select current links under their owner's lock, then move exactly
// those purposes to the replacement contact, keeping any scheduled expiry.
const {lockFacility} = ec.resource.script("component://mr-mantle/service/mantle/facility/FacilityPeriods.js")
const {checkedOne, denied, find, one, pick, rows, personCall} = ec.resource.script(
    "component://mr-mantle/service/mantle/ledger/EntityLib.js"
)
const entity = "mantle.facility.FacilityContactMech"

function current({facilityId, contactMechId, contactMechPurposeId, facilityContactMechId, fromDate}, at) {
    if (!contactMechId && !contactMechPurposeId && !facilityContactMechId)
        denied("FACILITY_CONTACT_REQUIRED", "Choose a contact or purpose")
    lockFacility(facilityId)
    const query = ec.entity.find(entity).condition({facilityId}).conditionDate("fromDate", "thruDate", at)
    if (contactMechId) query.condition("contactMechId", contactMechId)
    if (contactMechPurposeId) query.condition("contactMechPurposeId", contactMechPurposeId)
    if (facilityContactMechId) query.condition("facilityContactMechId", facilityContactMechId)
    if (fromDate != null) query.condition("fromDate", fromDate)
    const rows = Array.from(query.forUpdate(true).list())
    if (!rows.length) denied("FACILITY_CONTACT_CHANGED", "Choose a current contact for this facility")
    // An unqualified contact edit applies to all its distinct purposes. A purpose alone must pick one contact.
    if (new Set(rows.map(row => row.contactMechPurposeId)).size !== rows.length)
        denied("FACILITY_CONTACT_AMBIGUOUS", "Choose a specific facility contact")
    return rows
}

// The facility whose addresses a service may answer: the one given, of a person's call only when the filters of their grant show it.
const shown = facilityId => (!facilityId || !personCall() || checkedOne("mantle.facility.Facility", {facilityId}) ? facilityId : null)
// The facility that a found document names, as its page and papers show it: its record where the user finds it, else what names it.
const NAMED = ["facilityId", "pseudoId", "facilityName", "facilityTypeEnumId"]
function named(facilityId) {
    if (!facilityId) return null
    const facility = checkedOne("mantle.facility.Facility", {facilityId})
    return facility || pick(one("mantle.facility.Facility", {facilityId}) || {facilityId}, NAMED)
}
// For a person's call of get#FacilityContactInfo (its context): the fields to empty of each kind whose contactMechId is not one
// the facility has or had, so that no other's contact is read by its id.
function notOwn(p) {
    const out = {}
    for (const kind of ["postal", "telecom", "email", "other"]) {
        const contactMechId = p[kind + "ContactMechId"]
        if (!contactMechId || find(entity, {facilityId: p.facilityId, contactMechId}).count()) continue
        out[kind + "ContactMechId"] = null
        out[kind + "ContactMechPurposeId"] = null
    }
    return out
}
// A person's change of a facility's address names a phone number or email address of the facility only: one it has or had, or
// that one of its addresses names already (create#PostalAddress with a facility, create# and update#Facility,
// update#FacilityPostalAddress).
function requireOwn(facilityId, {telecomContactMechId, emailContactMechId}) {
    if (!personCall()) return
    const others = notOwn({facilityId, telecomContactMechId, emailContactMechId})
    const named = {telecomContactMechId, emailContactMechId}
    const left = Object.keys(named).filter(field => field in others)
    if (!left.length) return
    const addressIds = facilityId ? rows(entity, {facilityId}).map(row => row.contactMechId) : []
    for (const field of left) {
        const known =
            addressIds.length &&
            find("mantle.party.contact.PostalAddress", {[field]: named[field]}).condition("contactMechId", "in", addressIds).count()
        if (!known)
            denied("FACILITY_CONTACT_UNAVAILABLE", "Contact information " + named[field] + " is not available for this facility")
    }
}

function end(row, at) {
    row.set("thruDate", at)
    row.update()
}

function replace(rows, contactMechId, at, expireCurrent) {
    return rows.map(row => {
        const {facilityId, contactMechPurposeId, thruDate, extension, comments} = row
        if (expireCurrent) end(row, at)
        const next = ec.entity.makeValue(entity)
        next.setAll({facilityId, contactMechId, contactMechPurposeId, fromDate: at, thruDate, extension, comments})
        next.setSequencedIdPrimary()
        next.create()
        return next.facilityContactMechId
    })
}

function expire(params) {
    const at = ec.user.nowTimestamp
    for (const row of current(params, at)) end(row, at)
}

;({current, replace, expire, notOwn, shown, named, requireOwn})
