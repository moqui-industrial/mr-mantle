// An order's notes and its parts' other parties (OrderServices create#, update#, delete#OrderNote, add# and
// remove#OrderPartParty; mr-marble plan/MR-Upgrade.md §11, round 2): the writes Order Detail made directly. Each checks
// the order's organization (PurchaseOrders.js holdScopeRefusal, as hold#Order's and apply#OrderBatchItem's: another
// organization's order answers as a missing one, ORDER_UNAVAILABLE). A note, as the other record notes (a store order's
// add#StoreOrderNote, a party's and a request's notes, BOSS's log#Note), is written by anyone who works for the order's
// organization and changed or removed by its author or a holder of RECORD_NOTE_ADMIN. A part's parties change the order, so
// they also need the edit permission of its direction (OrderBatch.js requireEdit: SALES_ORDER_EDIT on a sales part,
// PURCHASE_ORDER_EDIT on a purchase part, the permission of the user’s own side for two internal organizations). A part's
// ship-to (set#OrderPartAddress, validate#PostalAddress's correction; store#OrderPartAddress, Order Detail's address
// dialogs; a person's update#OrderPart and set#OrderBillingShippingInfo, requirePartChange; mr-moqui plans/Big-Reviews1.md
// 2.1) takes the same checks, a part still editable (editableStatusIds, get#OrderDisplayInfo's) and an address of the part's
// parties or facility (requireAddress).
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const purchaseOrders = () => ec.resource.script("component://mr-mantle/service/mantle/order/PurchaseOrders.js")
const orderBatch = () => ec.resource.script("component://mr-mantle/service/mantle/order/OrderBatch.js")
const {one, rows, call, denied} = lib

const ORDER = "mantle.order.OrderHeader"
const notes = ec.resource.script("component://mr-mantle/service/mantle/record/RecordNotes.js")
const PART = "mantle.order.OrderPart"
const PART_PARTY = "mantle.order.OrderPartParty"

const blank = value => value == null || String(value).trim() === ""
const text = value => (blank(value) ? null : String(value).trim())
const unwrapped = message => String(message ?? "").replace(/^[A-Z][A-Z0-9_]+:\s*/, "")

// The order (or its part) of the user's organizations; with edit, also the direction's edit permission.
function inScope(orderId, orderPartSeqId = null, edit = false) {
    const unavailable = () => denied("ORDER_UNAVAILABLE", "Order " + (orderId || "") + " not found")
    if (blank(orderId) || !one("mantle.order.OrderHeader", {orderId})) unavailable()
    const parts = rows(PART, {orderId}).filter(part => blank(orderPartSeqId) || part.orderPartSeqId === orderPartSeqId)
    if (!parts.length) unavailable()
    const refusal = purchaseOrders().holdScopeRefusal(orderId, orderPartSeqId, null)
    if (refusal) denied("ORDER_UNAVAILABLE", unwrapped(refusal))
    if (edit) orderBatch().requireEdit(orderId, parts)
    return parts
}
// Called after the order's own access check. Clones get independent event ids. A drop ship
// copies only explicitly external notes to the supplier and never copies other correspondence.
function list(orderId) {
    return notes.visibleList(ORDER, orderId).map(row => ({orderId, ...notes.legacy(row)}))
}
function copy(fromOrderId, orderId, external = false) {
    for (const row of notes.list(ORDER, fromOrderId, {external})) {
        notes.create(ORDER, orderId, {
            body: row.body,
            subject: row.subject,
            contentType: row.contentType,
            entryDate: row.entryDate,
            audienceEnumId: row.audienceEnumId || "RecInternal",
            noteUserId: row.noteUserId || null,
            fromPartyId: row.fromPartyId || null
        })
    }
}
function bodyOf(p) {
    const body = text(p.noteText)
    if (!body) denied("NOTE_REQUIRED", "Write the note")
    return body
}
function createNote(p) {
    inScope(p.orderId)
    const noteDate = ec.user.nowTimestamp
    const communicationEventId = notes.create(ORDER, p.orderId, {
        body: bodyOf(p),
        audienceEnumId: p.internalNote === "N" ? "RecExternal" : "RecInternal",
        entryDate: noteDate
    })
    return {noteDate, communicationEventId}
}
function updateNote(p) {
    inScope(p.orderId)
    const fields = {body: bodyOf(p)}
    if (!blank(p.internalNote)) fields.audienceEnumId = p.internalNote === "N" ? "RecExternal" : "RecInternal"
    notes.update(ORDER, p.orderId, p.communicationEventId, fields)
    return {}
}
function deleteNote(p) {
    inScope(p.orderId)
    notes.remove(ORDER, p.orderId, p.communicationEventId)
    return {}
}

// Another party of an order part in a role (a contact, a ship-to, an agent): an existing party and role type, once.
function addPartParty(p) {
    if (blank(p.orderPartSeqId)) denied("ORDER_PART_REQUIRED", "Choose the order part")
    inScope(p.orderId, p.orderPartSeqId, true)
    const partyId = text(p.partyId),
        roleTypeId = text(p.roleTypeId)
    if (!partyId || !one("mantle.party.Party", {partyId})) denied("PARTY_UNAVAILABLE", "Choose an existing party")
    if (!roleTypeId || !one("mantle.party.RoleType", {roleTypeId})) denied("ROLE_INVALID", "Choose a role")
    const key = {orderId: p.orderId, orderPartSeqId: p.orderPartSeqId, partyId, roleTypeId}
    if (one(PART_PARTY, key)) return {alreadyAdded: true}
    call("create#" + PART_PARTY, key)
    return {alreadyAdded: false}
}
function removePartParty(p) {
    if (blank(p.orderPartSeqId)) denied("ORDER_PART_REQUIRED", "Choose the order part")
    inScope(p.orderId, p.orderPartSeqId, true)
    const key = {orderId: p.orderId, orderPartSeqId: p.orderPartSeqId, partyId: text(p.partyId), roleTypeId: text(p.roleTypeId)}
    if (!key.partyId || !key.roleTypeId || !one(PART_PARTY, key))
        denied("PARTY_ROLE_UNAVAILABLE", "The party is not in that role on the order part")
    call("delete#" + PART_PARTY, key)
    return {}
}

// The part statuses in which an order part is changed (get#OrderDisplayInfo's partEditable, Order Detail's edit buttons).
const editableStatusIds = [
    "OrderBeingChanged",
    "OrderOpen",
    "OrderRequested",
    "OrderProposed",
    "OrderPlaced",
    "OrderHold",
    "OrderProcessing",
    "OrderWishList",
    "OrderGiftRegistry",
    "OrderAutoReorder"
]
const closed = part => !editableStatusIds.includes(part.statusId)
// The parties an order part ships to: its customer and its ship-to parties (CustomerShipTo).
function partiesOf(parts) {
    const parties = new Set()
    for (const part of parts) {
        if (part.customerPartyId) parties.add(part.customerPartyId)
        for (const row of rows(PART_PARTY, {
            orderId: part.orderId,
            orderPartSeqId: part.orderPartSeqId,
            roleTypeId: "CustomerShipTo"
        }))
            parties.add(row.partyId)
    }
    return parties
}
// Whether an address may be the parts' ship-to: a current address of their customer or ship-to party, of their facility (or
// the facility named), or the replacement of the address they had (ContactMech.replacesContactMechId, a correction).
function addressAllowed(parts, contactMechId, replaces = null, facilityId = null) {
    for (const partyId of partiesOf(parts))
        if (rows("mantle.party.contact.PartyContactMech", {partyId, contactMechId}).some(row => lib.active(row))) return true
    const facilities = new Set([facilityId, ...parts.map(part => part.facilityId)].filter(Boolean))
    for (const id of facilities)
        if (rows("mantle.facility.FacilityContactMech", {facilityId: id, contactMechId}).some(row => lib.active(row))) return true
    return !!replaces && one("mantle.party.contact.ContactMech", {contactMechId})?.replacesContactMechId === replaces
}
function requireAddress(parts, contactMechId, replaces = null, facilityId = null) {
    if (!addressAllowed(parts, contactMechId, replaces, facilityId))
        denied("ADDRESS_UNAVAILABLE", "Address " + contactMechId + " is not of the order's customer, ship-to party or facility")
}
// A ship-to address on the order's parts: the part named, and each part that had replacesContactMechId (none given: each
// with no address yet). A part named that is no longer editable is refused; one found by its old address keeps the address
// it was sent to, and when none is left to change the call is refused (with openOnly, validate#PostalAddress's correction,
// it changes nothing instead). The edit permission is checked on the parts changed (on every part when none matches, so a
// non-editor is never answered quietly), then the address (requireAddress).
function setPartAddress(p) {
    const postalContactMechId = text(p.postalContactMechId)
    if (!postalContactMechId || !one("mantle.party.contact.PostalAddress", {contactMechId: postalContactMechId}))
        denied("ADDRESS_UNAVAILABLE", "Choose a postal address")
    const parts = inScope(p.orderId)
    const named = text(p.orderPartSeqId)
    const replaces = text(p.replacesContactMechId)
    const openOnly = p.openOnly === true || p.openOnly === "true" || p.openOnly === "Y"
    if (named && !parts.some(part => part.orderPartSeqId === named))
        denied("ORDER_UNAVAILABLE", "Order part " + p.orderId + ":" + named + " not found")
    const matched = parts.filter(
        part =>
            part.orderPartSeqId === named || (replaces ? part.postalContactMechId === replaces : blank(part.postalContactMechId))
    )
    const namedPart = matched.find(part => part.orderPartSeqId === named)
    const targets = matched.filter(part => !closed(part))
    orderBatch().requireEdit(p.orderId, targets.length ? targets : parts)
    requireAddress(parts, postalContactMechId, replaces)
    if (namedPart && closed(namedPart) && !openOnly)
        denied("PART_NOT_EDITABLE", "Order part " + p.orderId + ":" + named + " is " + namedPart.statusId + "; its address stays")
    if (matched.length && !targets.length) {
        if (openOnly) return {orderPartSeqIds: []}
        denied("PART_NOT_EDITABLE", "Order " + p.orderId + " has no part still editable to send to the new address")
    }
    for (const part of targets)
        if (part.postalContactMechId !== postalContactMechId)
            call("update#" + PART, {orderId: p.orderId, orderPartSeqId: part.orderPartSeqId, postalContactMechId})
    return {orderPartSeqIds: targets.map(part => part.orderPartSeqId)}
}
// Order Detail's ship-to dialogs (store#OrderPartAddress): the order checked first (its organization, the edit permission of
// the part's direction, a part still editable), then the address stored for the order's customer or ship-to party (only
// those; PARTY_UNAVAILABLE) through store#PartyContactInfo beneath this Mantle service, so the order's editor adds a ship-to
// without the right to change the customer itself, and then the parts sent to it (setPartAddress).
function storePartAddress(p) {
    const info = Object.assign({}, p.contactInfo || {})
    const named = text(p.orderPartSeqId)
    const parts = inScope(p.orderId, named, true)
    if (parts.every(closed)) denied("PART_NOT_EDITABLE", "Order " + p.orderId + " has no part still editable")
    const partyId = text(info.partyId) || parts[0].customerPartyId
    if (!partyId || !partiesOf(parts).has(partyId))
        denied("PARTY_UNAVAILABLE", "Party " + (partyId || "") + " is not the order's customer or ship-to party")
    const stored = call("mantle.party.ContactServices.store#PartyContactInfo", Object.assign(info, {partyId}))
    if (!stored.postalContactMechId) return {orderPartSeqIds: []}
    const out = setPartAddress({
        orderId: p.orderId,
        orderPartSeqId: named,
        postalContactMechId: stored.postalContactMechId,
        replacesContactMechId: text(info.postalContactMechId)
    })
    return {postalContactMechId: stored.postalContactMechId, orderPartSeqIds: out.orderPartSeqIds}
}
// A person's change of an order part's fields (update#OrderPart, set#OrderBillingShippingInfo): the order's organization and
// the edit permission of the part's direction, as it is and as it will be (a new seller or customer of the user's own
// organizations only); a change of its ship-to (postalContactMechId, telecomContactMechId, facilityId) also a part still
// editable, and an address of its parties or facility (requireAddress). The customer's own open part (a cart) is theirs to
// set, but for its seller and customer. A payment method or account given is the customer's (requirePayer). changes holds
// the fields given.
const SHIP_TO = ["postalContactMechId", "telecomContactMechId", "facilityId"]
// What pays for a part (set#OrderBillingShippingInfo): a payment method or financial account given is its customer's or
// a bill-to party's (CustomerBillTo); another party's is PAYMENT_METHOD_UNAVAILABLE.
function requirePayer(part, changes) {
    const payers = new Set(
        [
            part.customerPartyId,
            ...rows(PART_PARTY, {orderId: part.orderId, orderPartSeqId: part.orderPartSeqId, roleTypeId: "CustomerBillTo"}).map(
                row => row.partyId
            )
        ].filter(Boolean)
    )
    const owner = (entity, key) => one(entity, key)?.ownerPartyId
    if (
        !blank(changes.paymentMethodId) &&
        !payers.has(owner("mantle.account.method.PaymentMethod", {paymentMethodId: text(changes.paymentMethodId)}))
    )
        denied("PAYMENT_METHOD_UNAVAILABLE", "Payment method " + changes.paymentMethodId + " is not the order's customer's")
    if (
        !blank(changes.finAccountId) &&
        !payers.has(owner("mantle.account.financial.FinancialAccount", {finAccountId: text(changes.finAccountId)}))
    )
        denied("PAYMENT_METHOD_UNAVAILABLE", "Financial account " + changes.finAccountId + " is not the order's customer's")
}
function requirePartChange(orderId, orderPartSeqId, changes) {
    if (blank(orderPartSeqId)) denied("ORDER_PART_REQUIRED", "Choose the order part")
    const found = one(PART, {orderId, orderPartSeqId})
    const changed = name => !blank(changes[name]) && String(changes[name]) !== String(found?.[name] ?? "")
    // the customer's own cart (Mantle's eCommerce verbs, an open part of the user's party): its shipping and options, never
    // its seller or customer
    const partyId = ec.user.userAccount?.partyId
    if (found && partyId && found.customerPartyId === partyId && found.statusId === "OrderOpen") {
        if (changed("vendorPartyId") || changed("customerPartyId"))
            denied("PERMISSION_DENIED", "The seller and customer of order " + orderId + " are not the customer's to change")
        if (changed("postalContactMechId"))
            requireAddress([found], String(changes.postalContactMechId), null, text(changes.facilityId))
        requirePayer(found, changes)
        return found
    }
    const [part] = inScope(orderId, orderPartSeqId, true)
    const next = Object.assign({}, part, {
        vendorPartyId: changed("vendorPartyId") ? String(changes.vendorPartyId) : part.vendorPartyId,
        customerPartyId: changed("customerPartyId") ? String(changes.customerPartyId) : part.customerPartyId
    })
    if (changed("vendorPartyId") || changed("customerPartyId")) {
        orderBatch().requireEdit(orderId, [next])
        const userScope = ec.resource.script("component://mr-mantle/service/mantle/facility/FacilityScope.js").scope()
        for (const partyId of [next.vendorPartyId, next.customerPartyId])
            if (
                partyId &&
                !userScope.systemAdmin &&
                userScope.organizationPartyIds != null &&
                one("mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"}) &&
                !userScope.memberPartyIds.includes(partyId)
            )
                denied("ORDER_UNAVAILABLE", "Organization " + partyId + " is not available")
    }
    if (SHIP_TO.some(changed)) {
        if (closed(part)) denied("PART_NOT_EDITABLE", "Order part " + orderId + ":" + orderPartSeqId + " is " + part.statusId)
        if (changed("postalContactMechId"))
            requireAddress([next], String(changes.postalContactMechId), null, text(changes.facilityId))
    }
    requirePayer(next, changes)
    return part
}

const entry = {createNote, updateNote, deleteNote, addPartParty, removePartParty, setPartAddress, storePartAddress}
;({
    list,
    copy,
    editableStatusIds,
    requirePartChange,
    execute: (op, parameters) => {
        if (!entry[op]) throw new Error("Unknown order note operation " + op)
        return entry[op](parameters)
    }
})
