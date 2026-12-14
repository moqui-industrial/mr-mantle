// An order's notes and its parts' other parties (OrderServices create#, update#, delete#OrderNote, add# and
// remove#OrderPartParty; mr-marble plan/MR-Upgrade.md §11, round 2): the writes Order Detail made directly. Each checks
// the order's organization (PurchaseOrders.js holdScopeRefusal, as hold#Order's and apply#OrderBatchItem's: another
// organization's order answers as a missing one, ORDER_UNAVAILABLE). A note, as the other record notes (a store order's
// add#StoreOrderNote, a party's and a request's notes, BOSS's log#Note), is written by anyone who works for the order's
// organization and changed or removed by its author or a holder of RECORD_NOTE_ADMIN. A part's parties change the order, so
// they also need the edit permission of its direction (OrderBatch.js requireEdit: SALES_ORDER_EDIT on a sales part,
// PURCHASE_ORDER_EDIT on a purchase part, the permission of the user’s own side for two internal organizations).
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const purchaseOrders = () => ec.resource.script("component://mr-mantle/service/mantle/order/PurchaseOrders.js")
const orderBatch = () => ec.resource.script("component://mr-mantle/service/mantle/order/OrderBatch.js")
const {one, rows, call, denied, ms} = lib

const NOTE = "mantle.order.OrderNote"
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
// A note of the order, by its author or a holder of RECORD_NOTE_ADMIN; the same answer for a missing note and another's.
function ownNote(p) {
    const noteDate = ms(p.noteDate)
    const note = noteDate == null ? null : rows(NOTE, {orderId: p.orderId}).find(row => ms(row.noteDate) === noteDate)
    if (!note) denied("NOTE_UNAVAILABLE", "The note is not available")
    if (note.userId !== ec.user.userId && !ec.user.hasPermission("RECORD_NOTE_ADMIN"))
        denied("NOTE_UNAVAILABLE", "Only its author changes a note")
    return note
}
const internalOf = value => (value == null ? null : value === true || value === "Y" || value === "true" ? "Y" : "N")

function createNote(p) {
    inScope(p.orderId)
    const noteText = text(p.noteText)
    if (!noteText) denied("NOTE_REQUIRED", "Write the note")
    // the note's key is the order and the time: a second note in the same millisecond takes the next one
    const taken = new Set(rows(NOTE, {orderId: p.orderId}).map(row => ms(row.noteDate)))
    let time = ms(ec.user.nowTimestamp)
    while (taken.has(time)) time++
    call("create#" + NOTE, {
        orderId: p.orderId,
        noteDate: time,
        noteText,
        internalNote: internalOf(p.internalNote) || "N",
        userId: ec.user.userId
    })
    return {noteDate: time}
}
function updateNote(p) {
    inScope(p.orderId)
    const note = ownNote(p)
    const noteText = text(p.noteText)
    if (!noteText) denied("NOTE_REQUIRED", "Write the note")
    const fields = {orderId: note.orderId, noteDate: note.noteDate, noteText}
    if (internalOf(p.internalNote)) fields.internalNote = internalOf(p.internalNote)
    call("update#" + NOTE, fields)
    return {noteDate: note.noteDate}
}
function deleteNote(p) {
    inScope(p.orderId)
    const note = ownNote(p)
    call("delete#" + NOTE, {orderId: note.orderId, noteDate: note.noteDate})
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

const entry = {createNote, updateNote, deleteNote, addPartParty, removePartParty}
;({
    execute: (op, parameters) => {
        if (!entry[op]) throw new Error("Unknown order note operation " + op)
        return entry[op](parameters)
    }
})
