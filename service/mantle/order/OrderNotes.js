// An order's notes and its parts' other parties (OrderServices create#, update#, delete#OrderNote, add# and
// remove#OrderPartParty; mr-marble plan/MR-Upgrade.md §11, round 2): the writes Order Detail made directly. Each checks
// the order's organization (PurchaseOrders.js holdScopeRefusal, as hold#Order's and apply#OrderBatchItem's: another
// organization's order answers as a missing one, ORDER_UNAVAILABLE). A note, as the other record notes (a store order's
// add#StoreOrderNote, a party's and a request's notes, BOSS's log#Note), is written by anyone who works for the order's
// organization and changed or removed by its author or a holder of RECORD_NOTE_ADMIN. A part's parties change the order, so
// they also need the edit permission of its direction (OrderBatch.js requireEdit: SALES_ORDER_EDIT on a sales part,
// PURCHASE_ORDER_EDIT on a purchase part, the permission of the user’s own side for two internal organizations). A part's
// ship-to (set#OrderPartAddress, Order Detail's address dialog and validate#PostalAddress's correction; mr-moqui
// plans/Big-Reviews1.md 2.1) takes the same checks and a part still editable (editableStatusIds, get#OrderDisplayInfo's).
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
// A ship-to address on the order's parts: the part named, and each part that had replacesContactMechId (none given: each
// with no address yet). A part named that is no longer editable is refused; one found by its old address keeps the address
// it was sent to, and when none is left to change the call is refused. The edit permission is checked on the parts changed
// (on every part when none matches, so a non-editor is never answered quietly).
function setPartAddress(p) {
    const postalContactMechId = text(p.postalContactMechId)
    if (!postalContactMechId || !one("mantle.party.contact.PostalAddress", {contactMechId: postalContactMechId}))
        denied("ADDRESS_UNAVAILABLE", "Choose a postal address")
    const parts = inScope(p.orderId)
    const named = text(p.orderPartSeqId)
    const replaces = text(p.replacesContactMechId)
    if (named && !parts.some(part => part.orderPartSeqId === named))
        denied("ORDER_UNAVAILABLE", "Order part " + p.orderId + ":" + named + " not found")
    const matched = parts.filter(
        part =>
            part.orderPartSeqId === named || (replaces ? part.postalContactMechId === replaces : blank(part.postalContactMechId))
    )
    const closed = part => !editableStatusIds.includes(part.statusId)
    const namedPart = matched.find(part => part.orderPartSeqId === named)
    if (namedPart && closed(namedPart))
        denied("PART_NOT_EDITABLE", "Order part " + p.orderId + ":" + named + " is " + namedPart.statusId + "; its address stays")
    const targets = matched.filter(part => !closed(part))
    orderBatch().requireEdit(p.orderId, targets.length ? targets : parts)
    if (matched.length && !targets.length)
        denied("PART_NOT_EDITABLE", "Order " + p.orderId + " has no part still editable to send to the new address")
    for (const part of targets)
        if (part.postalContactMechId !== postalContactMechId)
            call("update#" + PART, {orderId: p.orderId, orderPartSeqId: part.orderPartSeqId, postalContactMechId})
    return {orderPartSeqIds: targets.map(part => part.orderPartSeqId)}
}

const entry = {createNote, updateNote, deleteNote, addPartParty, removePartParty, setPartAddress}
;({
    list,
    copy,
    editableStatusIds,
    execute: (op, parameters) => {
        if (!entry[op]) throw new Error("Unknown order note operation " + op)
        return entry[op](parameters)
    }
})
