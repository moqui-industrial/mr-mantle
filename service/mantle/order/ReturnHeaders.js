// A return's header details (mantle.order.ReturnServices.update#ReturnHeader; MR-Upgrade §6.4, Marble's Edit Return): the
// warehouse the goods go to, the customer's credit account, the address and phone of the other party, the shipment method
// and the customer's reference, changed while the return is open or authorized and at the revision the page showed. A
// customer return is its vendor's (an internal organization) and a supplier return its customer's; either is one of the
// user's organizations (FacilityScope.js), as ReturnPolicies.js and PurchaseReturns.js read them. Reads and writes with
// artifact authorization off: the checks are here.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const facilityScope = ec.resource.script("component://mr-mantle/service/mantle/facility/FacilityScope.js")
const {find, one, rows, call, denied, access, ms} = lib

const HEADER = "mantle.order.return.ReturnHeader"
const changeableStatuses = ["ReturnCreated", "ReturnRequested", "ReturnApproved"]
const fields = [
    "facilityId",
    "finAccountId",
    "postalContactMechId",
    "telecomContactMechId",
    "shipmentMethodEnumId",
    "customerReference"
]
const blank = value => value == null || String(value).trim() === ""
const text = value => (blank(value) ? null : String(value).trim())
const given = (p, field) => Object.keys(p).includes(field) && p[field] !== undefined
const isInternal = partyId => !!partyId && !!one("mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"})

// The return, locked, with its organization and the other party: RECORD_UNAVAILABLE for a missing return and one of another
// organization alike.
function scopedReturn(returnId) {
    const unavailable = () => denied("RECORD_UNAVAILABLE", "Return " + (returnId || "") + " is not available")
    const header = blank(returnId) ? null : find(HEADER, {returnId}).forUpdate(true).one()
    if (!header) unavailable()
    const customerReturn = isInternal(header.vendorPartyId) && !isInternal(header.customerPartyId)
    const organizationPartyId = customerReturn ? header.vendorPartyId : header.customerPartyId
    // the organization first, so a user without the permission learns nothing of another organization's return
    if (!isInternal(organizationPartyId) || !facilityScope.owns(facilityScope.scope(), organizationPartyId)) unavailable()
    const permissions = customerReturn ? ["RETURN_AUTHORIZE", "SUPPORT_CASE_EDIT"] : ["RETURN_AUTHORIZE"]
    if (!permissions.some(permission => access.has(permission)))
        denied("PERMISSION_DENIED", permissions.join(" or ") + " is required")
    return {
        header,
        customerReturn,
        organizationPartyId,
        otherPartyId: customerReturn ? header.customerPartyId : header.vendorPartyId
    }
}
// A contact mechanism of the party in effect now.
function partyContact(partyId, contactMechId) {
    return rows("mantle.party.contact.PartyContactMech", {partyId, contactMechId}).some(row => lib.active(row))
}
function validate(scope, values) {
    if (values.facilityId && facilityScope.facilityOrganization(values.facilityId) !== scope.organizationPartyId)
        denied("FACILITY_UNAVAILABLE", "Choose a warehouse of " + scope.organizationPartyId)
    if (values.finAccountId) {
        const account = one("mantle.account.financial.FinancialAccount", {finAccountId: values.finAccountId})
        if (!scope.customerReturn || account?.ownerPartyId !== scope.header.customerPartyId)
            denied("ACCOUNT_UNAVAILABLE", "Choose a financial account of the customer")
    }
    for (const field of ["postalContactMechId", "telecomContactMechId"])
        if (values[field] && !partyContact(scope.otherPartyId, values[field]))
            denied("CONTACT_UNAVAILABLE", "Choose an address or phone of " + scope.otherPartyId)
    if (
        values.shipmentMethodEnumId &&
        one("moqui.basic.Enumeration", {enumId: values.shipmentMethodEnumId})?.enumTypeId !== "ShipmentMethod"
    )
        denied("VALUE_INVALID", "Choose a shipment method")
}

// update#ReturnHeader: the fields given (an empty one clears it), the others kept; nothing changes when nothing differs.
function update(p) {
    const scope = scopedReturn(p.returnId)
    const header = scope.header
    if (!changeableStatuses.includes(header.statusId)) denied("RETURN_CLOSED", "Return " + header.returnId + " no longer changes")
    if (!blank(p.lastUpdatedStamp) && ms(p.lastUpdatedStamp) !== ms(header.lastUpdatedStamp))
        denied("STALE_REVISION", "Return " + header.returnId + " changed since it was shown; open it again")
    const values = {}
    for (const field of fields.filter(field => given(p, field))) values[field] = text(p[field])
    if (values.customerReference) values.customerReference = values.customerReference.substring(0, 255)
    // only what changes is checked: a field as it was (an address since ended, say) does not block another's change
    const changed = Object.keys(values).filter(field => (header[field] ?? null) !== values[field])
    if (!changed.length) return {changed: false, lastUpdatedStamp: header.lastUpdatedStamp}
    validate(scope, Object.fromEntries(changed.map(field => [field, values[field]])))
    call("update#" + HEADER, Object.assign({returnId: header.returnId}, Object.fromEntries(changed.map(f => [f, values[f]]))))
    return {changed: true, lastUpdatedStamp: one(HEADER, {returnId: header.returnId}).lastUpdatedStamp}
}

const operations = {update}
;({
    execute: (op, parameters) => {
        if (!operations[op]) throw new Error("Unknown return header operation " + op)
        return operations[op](parameters)
    }
})
