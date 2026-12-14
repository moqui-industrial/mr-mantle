// Contact details are immutable. Select current links under their owner's lock, then move exactly
// those purposes to the replacement contact, keeping any scheduled expiry.
const {lockFacility} = ec.resource.script("component://mr-mantle/service/mantle/facility/FacilityPeriods.js")
const {denied} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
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

;({current, replace, expire})
