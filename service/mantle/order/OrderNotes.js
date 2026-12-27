// An order's notes and its parts' other parties (OrderServices create#, update#, delete#OrderNote, add# and
// remove#OrderPartParty; mr-marble plan/MR-Upgrade.md §11, round 2): the writes Order Detail made directly. Each checks
// the order's organization (PurchaseOrders.js holdScopeRefusal, as hold#Order's and apply#OrderBatchItem's: another
// organization's order answers as a missing one, ORDER_UNAVAILABLE). A note, as the other record notes (a store order's
// add#StoreOrderNote, a party's and a request's notes, BOSS's log#Note), is written by anyone who works for the order's
// organization and changed or removed by its author or a holder of RECORD_NOTE_ADMIN. A part's parties change the order, so
// they also need the edit permission of its direction (OrderBatch.js requireEdit: SALES_ORDER_EDIT on a sales part,
// PURCHASE_ORDER_EDIT on a purchase part, the permission of the user’s own side for two internal organizations). A part's
// ship-to (set#OrderPartAddress, validate#PostalAddress's correction; store#OrderPartAddress, Order Detail's address
// dialogs; a person's update#OrderPart and set#OrderBillingShippingInfo, requirePartChange; mr-moqui plans/archive/Big-Reviews1.md
// 2.1) takes the same checks, a part still editable (editableStatusIds, get#OrderDisplayInfo's) of an order not approved
// (ApprovedOrders.js) and an address of the part's parties or facility (requireAddress).
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const purchaseOrders = () => ec.resource.script("component://mr-mantle/service/mantle/order/PurchaseOrders.js")
const orderBatch = () => ec.resource.script("component://mr-mantle/service/mantle/order/OrderBatch.js")
const approvedOrders = () => ec.resource.script("component://mr-mantle/service/mantle/order/ApprovedOrders.js")
const partyNotes = () => ec.resource.script("component://mr-mantle/service/mantle/party/PartyNotes.js")
const partyContacts = () => ec.resource.script("component://mr-mantle/service/mantle/party/PartyContacts.js")
const {one, rows, call, denied} = lib

const ORDER = "mantle.order.OrderHeader"
const notes = ec.resource.script("component://mr-mantle/service/mantle/record/RecordNotes.js")
const PART = "mantle.order.OrderPart"
const PART_PARTY = "mantle.order.OrderPartParty"

const {blank, textOrNull: text} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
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
// ===== a person's call of the older order services (EntityLib.personCall; Mantle's own services beneath check their own) =====
// An edit of the order: its lines, header, codes, amounts and status, by the edit permission of its direction in its
// organization (inScope). A customer sets the shipping and payment of their own cart only (requirePartChange); the shop's own
// services change its lines.
function requirePersonEdit(orderId, orderPartSeqId = null) {
    if (lib.personCall()) inScope(orderId, text(orderPartSeqId), true)
}
// A copy of an order (clone#Order): the order's own rule, and that of a new part for the parties and addresses given for it
function requirePersonCopy(orderId, p) {
    if (!lib.personCall()) return
    const [part] = inScope(orderId, null, true)
    const given = ["vendorPartyId", "customerPartyId", "facilityId", "postalContactMechId", "telecomContactMechId"].filter(name => !blank(p[name]))
    if (!given.length) return
    const next = {orderId, vendorPartyId: part.vendorPartyId, customerPartyId: part.customerPartyId, facilityId: part.facilityId}
    for (const name of given) next[name] = p[name]
    requirePersonPart(next)
}
// Stock reserved for a line or let go, and a part's shipment made: who edits the order, or who picks, packs, ships and moves
// the stock of its organization
const WAREHOUSE = ["SHIPMENT_PICK", "SHIPMENT_PACK", "SHIPMENT_SHIP", "SHIPMENT_LOAD_EDIT", "STOCK_RECEIVE", "STOCK_MOVE"]
function requirePersonStock(orderId, orderPartSeqId = null) {
    if (!lib.personCall()) return
    const parts = inScope(orderId, text(orderPartSeqId))
    if (!WAREHOUSE.some(lib.access.has)) orderBatch().requireEdit(orderId, parts)
}
// The same for reservations and issuances of stock, by the orders they are for; for one of no order, who works the warehouse's stock.
function requirePersonMovement(orderIds) {
    if (!lib.personCall()) return
    for (const orderId of new Set(orderIds))
        if (!blank(orderId)) requirePersonStock(orderId)
        else if (![...WAREHOUSE, "STOCK_ISSUE"].some(lib.access.has))
            denied("PERMISSION_DENIED", "STOCK_MOVE or STOCK_ISSUE is required")
}
// A part packed and shipped at once (ship#OrderPart, REST): both steps' permissions
function requirePersonShipPart(orderId, orderPartSeqId) {
    if (!lib.personCall()) return
    inScope(orderId, text(orderPartSeqId))
    for (const permission of ["SHIPMENT_PACK", "SHIPMENT_SHIP"])
        if (!lib.access.has(permission)) denied("PERMISSION_DENIED", permission + " is required")
}
// An order's file, as its notes: added by anyone who works for the order's organization, changed by who added it or by the
// edit permission. A changed one is found by its own id, with its order. given: the fields of the call, withFile: a new file with
// them; one that shows what was sent or received is made and kept by the order's services (OrderFiles.js).
function requirePersonFile(orderId, orderContentId = null, given = {}, withFile = false) {
    if (!lib.personCall()) return
    const files = ec.resource.script("component://mr-mantle/service/mantle/order/OrderFiles.js")
    if (blank(orderContentId)) {
        files.requireType(given.orderContentTypeEnumId)
        return void inScope(orderId)
    }
    const content = one("mantle.order.OrderContent", {orderContentId})
    if (!content || (!blank(orderId) && content.orderId !== String(orderId)))
        denied("RECORD_UNAVAILABLE", "File " + orderContentId + " is not available")
    inScope(content.orderId, null, content.userId !== ec.user.userId)
    files.requireChange(content, given, withFile)
}
// Called after the order's own access check. Clones get independent event ids. A drop ship
// copies only explicitly external notes to the supplier and never copies other correspondence.
function list(orderId) {
    return notes.visibleList(ORDER, orderId).map(row => ({orderId, ...notes.legacy(row)}))
}
function copy(fromOrderId, orderId, external = false) {
    // only the notes the copier may read: another organization's internal note stays on its order (writerReadable)
    for (const row of notes.list(ORDER, fromOrderId, {external}).filter(notes.writerReader())) {
        notes.create(ORDER, orderId, {
            body: row.body,
            subject: row.subject,
            contentType: row.contentType,
            entryDate: row.entryDate,
            audienceEnumId: row.audienceEnumId || "RecInternal",
            noteUserId: row.noteUserId || null,
            fromPartyId: row.fromPartyId || null,
            noteWriterOrganizationPartyId: row.noteWriterOrganizationPartyId || null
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

// A part's parties (who is billed among them) are terms of an approved order; who looks after it is not. Who looks after a sale sees
// and changes it in Sales (SalesAccess.js orderOf, quoteOf), so who sees the organization's every sale says who does.
function requireRoleChange({orderId, orderPartSeqId, roleTypeId}) {
    const approved = approvedOrders()
    if (!approved.ASSIGNMENT_ROLES.includes(roleTypeId)) return approved.requireChange(orderId, orderPartSeqId)
    const part = one(PART, {orderId, orderPartSeqId})
    if (!purchaseOrders().isPurchasePart(part)) requireAssigner()
}
function requireAssigner() {
    if (!lib.access.has("SALES_TEAM_VIEW")) denied("PERMISSION_DENIED", "SALES_TEAM_VIEW is required")
}
// The parties a person's whole order (store#Order) gives an order there is: who looks after a sale, as above
function requirePersonParties(orderId, orderPartSeqId, parties) {
    for (const {partyId, roleTypeId} of parties)
        if (approvedOrders().ASSIGNMENT_ROLES.includes(roleTypeId) && !one(PART_PARTY, {orderId, orderPartSeqId, partyId, roleTypeId}))
            requireRoleChange({orderId, orderPartSeqId, roleTypeId})
}
// Another party of an order part in a role (a contact, a ship-to, an agent): an existing party and role type, once.
function addPartParty(p) {
    if (blank(p.orderPartSeqId)) denied("ORDER_PART_REQUIRED", "Choose the order part")
    inScope(p.orderId, p.orderPartSeqId, true)
    const partyId = text(p.partyId),
        roleTypeId = text(p.roleTypeId)
    if (!partyId || !one("mantle.party.Party", {partyId})) denied("PARTY_UNAVAILABLE", "Choose an existing party")
    // one the user reads (PartyNotes.readable), since a ship-to party's addresses are then the part's
    partyNotes().readable(partyId)
    if (!roleTypeId || !one("mantle.party.RoleType", {roleTypeId})) denied("ROLE_INVALID", "Choose a role")
    const key = {orderId: p.orderId, orderPartSeqId: p.orderPartSeqId, partyId, roleTypeId}
    if (one(PART_PARTY, key)) return {alreadyAdded: true}
    requireRoleChange(key)
    call("create#" + PART_PARTY, key)
    return {alreadyAdded: false}
}
function removePartParty(p) {
    if (blank(p.orderPartSeqId)) denied("ORDER_PART_REQUIRED", "Choose the order part")
    inScope(p.orderId, p.orderPartSeqId, true)
    const key = {orderId: p.orderId, orderPartSeqId: p.orderPartSeqId, partyId: text(p.partyId), roleTypeId: text(p.roleTypeId)}
    if (!key.partyId || !key.roleTypeId || !one(PART_PARTY, key))
        denied("PARTY_ROLE_UNAVAILABLE", "The party is not in that role on the order part")
    requireRoleChange(key)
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
// Why the ship-to of a part stays as it is, {code, message}, or null: the order is approved, on hold too (ApprovedOrders.js), or the
// part is closed.
const shipToRefusal = part =>
    approvedOrders().refusalOf(part.orderId, part.orderPartSeqId) ||
    (closed(part)
        ? {
              code: "PART_NOT_EDITABLE",
              message: "Order part " + part.orderId + ":" + part.orderPartSeqId + " is " + part.statusId + "; its address stays"
          }
        : null)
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
// Whether an address (or a phone number) may be the parts' ship-to: a current one of their customer or ship-to party, of
// their facility (or the facility named), or the replacement of the address they had (ContactMech.replacesContactMechId, a
// correction).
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
        denied(
            "ADDRESS_UNAVAILABLE",
            "Address or phone " + contactMechId + " is not of the order's customer, ship-to party or facility"
        )
}
// The ship-to address and phone a person gives a part (changed(field): the ones that differ from what it has): each as
// requireAddress takes it, the phone also when the part's address, the one given or the one it has, names it.
function requireShipTo(part, changes, changed, facilityId = null) {
    const given = field => (changed(field) && !blank(changes[field]) ? String(changes[field]) : null)
    const address = given("postalContactMechId")
    const phone = given("telecomContactMechId")
    if (address) requireAddress([part], address, null, facilityId)
    if (phone && !partyContacts().namesPhone(address || part.postalContactMechId, phone))
        requireAddress([part], phone, null, facilityId)
}
// Whether the facility is one of the user's organizations'.
function ownFacility(facilityId) {
    const scopes = ec.resource.script("component://mr-mantle/service/mantle/facility/FacilityScope.js")
    const facility = blank(facilityId) ? null : one("mantle.facility.Facility", {facilityId: text(facilityId)})
    return !!facility && !!scopes.ownsFacility(scopes.scope(), facility)
}
// A new order's organization: one of the user's sells or buys it.
function requireOwnSide(p) {
    const scopes = ec.resource.script("component://mr-mantle/service/mantle/facility/FacilityScope.js")
    if (!scopes.owns(scopes.scope("SALES"), text(p.vendorPartyId)) && !scopes.owns(scopes.scope("PURCHASING"), text(p.customerPartyId)))
        denied("ORGANIZATION_DENIED", "Choose an organization you work for as the seller or the buyer")
}
// Where a person's new part ships from or is received: as update#OrderPart takes it, a facility of the user's organizations, or
// what is there already: that of another part of the order, or one its store ships from, a store the user finds.
function requireFacility(p, parts) {
    const facilityId = text(p.facilityId)
    if (!facilityId || ownFacility(facilityId) || parts.some(part => part.facilityId === facilityId)) return
    const productStoreId = parts.length ? one(ORDER, {orderId: p.orderId})?.productStoreId : text(p.productStoreId)
    const store = productStoreId ? lib.checkedOne("mantle.product.store.ProductStore", {productStoreId}) : null
    const ofStore = () => rows("mantle.product.store.ProductStoreFacility", {productStoreId, facilityId}).some(row => lib.active(row))
    if (!store || (store.inventoryFacilityId !== facilityId && !ofStore()))
        denied("FACILITY_UNAVAILABLE", "Facility " + facilityId + " is not available")
}
// A person's new part (create#OrderPart, and a new order's first: create#Order): the order's other parts in the user's
// organizations with the edit permission of their direction, and the new part's own direction's; the address and phone
// given are of its customer, a party the user reads, or of its facility, one of the user's, or those another part of the
// order has. Mantle's own callers beneath pass.
function requirePersonPart(p) {
    if (!lib.personCall()) return
    const parts = blank(p.orderId) ? [] : rows(PART, {orderId: p.orderId})
    if (parts.length) inScope(p.orderId, null, true)
    else requireOwnSide(p)
    orderBatch().requireEdit(p.orderId, [p])
    requireFacility(p, parts)
    if (blank(p.postalContactMechId) && blank(p.telecomContactMechId)) return
    if (!blank(p.customerPartyId)) partyNotes().readable(p.customerPartyId)
    const part = {
        orderId: p.orderId,
        orderPartSeqId: null,
        customerPartyId: text(p.customerPartyId),
        facilityId: ownFacility(p.facilityId) ? text(p.facilityId) : null
    }
    requireShipTo(part, p, field => !parts.some(row => row[field] === String(p[field])))
}
// A ship-to address on the order's parts: the part named, and each part that had replacesContactMechId (none given: each
// with no address yet). A part named whose ship-to stays (shipToRefusal) is refused; one found by its old address keeps the
// address it was sent to, and when none is left to change the call is refused (with openOnly, validate#PostalAddress's
// correction, it changes nothing instead). The edit permission is checked on the parts changed (on every part when none
// matches, so a non-editor is never answered quietly), then the address (requireAddress). Who changes an order that waits for
// its approval is one of those who wrote it (recordAuthor).
function setPartAddress(p) {
    const postalContactMechId = text(p.postalContactMechId)
    if (!postalContactMechId || !one("mantle.party.contact.PostalAddress", {contactMechId: postalContactMechId}))
        denied("ADDRESS_UNAVAILABLE", "Choose a postal address")
    inScope(p.orderId)
    if (lib.personCall()) approvedOrders().lockOrder(p.orderId)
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
    const refusals = new Map(matched.map(part => [part, shipToRefusal(part)]))
    const targets = matched.filter(part => !refusals.get(part))
    orderBatch().requireEdit(p.orderId, targets.length ? targets : parts)
    requireAddress(parts, postalContactMechId, replaces)
    if (matched.length && !targets.length && openOnly) return {orderPartSeqIds: []}
    const refused = openOnly ? null : refusals.get(namedPart) || (targets.length ? null : refusals.get(matched[0]))
    if (refused) denied(refused.code, refused.message)
    const moved = targets.filter(part => part.postalContactMechId !== postalContactMechId)
    if (moved.length) approvedOrders().recordAuthor(one(ORDER, {orderId: p.orderId}), parts)
    for (const part of moved)
        call("update#" + PART, {orderId: p.orderId, orderPartSeqId: part.orderPartSeqId, postalContactMechId})
    return {orderPartSeqIds: targets.map(part => part.orderPartSeqId)}
}
// Order Detail's ship-to dialogs (store#OrderPartAddress): the order checked first (its organization, the edit permission of
// the part's direction, a part whose ship-to may change), then the address stored for the order's customer or ship-to party (only
// those; PARTY_UNAVAILABLE) through store#PartyContactInfo beneath this Mantle service, so the order's editor adds a ship-to
// without the right to change the customer itself, and then the parts sent to it (setPartAddress).
function storePartAddress(p) {
    const info = Object.assign({}, p.contactInfo || {})
    const named = text(p.orderPartSeqId)
    const parts = inScope(p.orderId, named, true)
    const refusals = parts.map(shipToRefusal)
    if (refusals.every(Boolean)) denied(refusals[0].code, refusals[0].message)
    const partyId = text(info.partyId) || parts[0].customerPartyId
    if (!partyId || !partiesOf(parts).has(partyId))
        denied("PARTY_UNAVAILABLE", "Party " + (partyId || "") + " is not the order's customer or ship-to party")
    // the shipping address and phone only, the address changed only when the parts ship to it now; anything else is the
    // party's own (requireContactEdit; PartyContacts.requireOwn for the ids)
    const {contact, extras} = partyNotes().shipToContact(info, parts.map(part => part.postalContactMechId).filter(Boolean))
    if (extras.length && lib.personCall()) {
        partyNotes().requireContactEdit(partyId)
        partyContacts().requireOwn(partyId, {...contact, postalContactMechId: null})
    }
    const stored = call("mantle.party.ContactServices.store#PartyContactInfo", Object.assign(contact, {partyId}))
    if (!stored.postalContactMechId) return {orderPartSeqIds: []}
    const out = setPartAddress({
        orderId: p.orderId,
        orderPartSeqId: named,
        postalContactMechId: stored.postalContactMechId,
        replacesContactMechId: contact.postalContactMechId || null
    })
    return {postalContactMechId: stored.postalContactMechId, orderPartSeqIds: out.orderPartSeqIds}
}
// A person's change of an order part's fields (update#OrderPart, set#OrderBillingShippingInfo): the order's organization and
// the edit permission of the part's direction, as it is and as it will be (a new seller or customer of the user's own
// organizations only); a change of its ship-to (postalContactMechId, telecomContactMechId, facilityId) also a part still
// editable, and an address and phone of its parties or facility (requireShipTo). The customer's own open part (a cart) is
// theirs to set, but for its seller and customer. A payment method or account given is the customer's (requirePayer).
// On an approved order only how a sales part is handled changes, with the fields that are no term (NOT_TERMS). changes holds
// the fields given, null as a blank: one that says what the part has already is no change. Answers whether the part's terms stand (an approved
// order's), so that the service works out none of them from the fields given either.
const SHIP_TO = ["postalContactMechId", "telecomContactMechId", "facilityId"]
// What is not a term of the order: its computed total, the customer's reference (increment#OrderRevision) and what pays for it
const NOT_TERMS = [
    "partTotal",
    "otherPartyOrderId",
    "otherPartyOrderDate",
    "isNewCustomer",
    "paymentId",
    "paymentInstrumentEnumId",
    "paymentMethodId",
    "toPaymentMethodId",
    "finAccountId"
]
// Placed, and still editable
const PLACED = ["OrderPlaced", "OrderProcessing", "OrderHold"]
// What a customer sets on their own cart (an open part of their party): its shipping, and the payment under requirePayer
const CART_FIELDS = [
    "postalContactMechId",
    "telecomContactMechId",
    "carrierPartyId",
    "shipmentMethodEnumId",
    "carrierAndShipmentMethod",
    "shippingInstructions",
    "giftMessage",
    "isGift",
    "maySplit",
    "signatureRequiredEnumId",
    "paymentId",
    "paymentInstrumentEnumId",
    "paymentMethodId",
    "toPaymentMethodId",
    "finAccountId"
]
const isInternal = partyId => !!partyId && !!one("mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"})
// the item types of product lines
const productTypes = () => rows("moqui.basic.EnumGroupMember", {enumGroupEnumId: "EngItemsProduct"}).map(row => row.enumId)
// What the sales approval rules read of a line a person prices (SalesApprovals.js), for create# and update#OrderItem and
// add#OrderProductQuantity: the calculated price it replaces, that it was entered, by whom and when; never the caller's word
// for them. A price the resolver gave (priceResolved, no parameter of these services) and one that stays keep their own. item: the
// stored line of an update. A product at zero on a sale is judged as on the order's page (SalesApprovals.js requireFreeLine).
function personPrice(p, item, isProductItem) {
    if (p.priceResolved) return {}
    const kept = {calculatedUnitAmount: item?.calculatedUnitAmount ?? null, priceSource: item?.priceSource ?? null}
    // a charge that becomes a product line has a price of its own
    const becomesProduct = item && isProductItem && !productTypes().includes(item.itemTypeEnumId)
    const same = item && !becomesProduct && (p.unitAmount == null || (item.unitAmount != null && toDecimal(p.unitAmount).eq(toDecimal(item.unitAmount))))
    if (p.unitAmount == null || (same && (blank(p.productId) || p.productId === item.productId))) return kept
    const entered = {
        priceSource: toDecimal(p.unitAmount).isZero() && isProductItem ? "free" : "manual",
        priceOverrideUserId: ec.user.userId,
        priceOverrideDate: ec.user.nowTimestamp
    }
    if (!isProductItem) return Object.assign(kept, entered)
    const {orderId, orderPartSeqId, productId, quantity, quantityUomId, priceListId} = p
    const found = call("mantle.product.PriceServices.get#OrderProductPrice", {
        orderId,
        orderPartSeqId,
        productId,
        quantity,
        quantityUomId: quantityUomId || item?.quantityUomId,
        priceListId,
        priceEntered: true
    })
    const calculatedUnitAmount = found?.priceAvailable ? found.price : null
    if (!item && calculatedUnitAmount != null && toDecimal(calculatedUnitAmount).eq(toDecimal(p.unitAmount)))
        return {calculatedUnitAmount, priceSource: found.priceSource || "product-price"}
    if (entered.priceSource === "free") requireFreeLine(orderId, orderPartSeqId || item?.orderPartSeqId, {productId, calculatedUnitAmount})
    return Object.assign({calculatedUnitAmount}, entered)
}
function requireFreeLine(orderId, orderPartSeqId, candidate) {
    const part = one(PART, {orderId, orderPartSeqId})
    // of our own, to a customer or to none named yet
    if (!isInternal(part?.vendorPartyId)) return
    if (part.customerPartyId && !ec.resource.script("component://mr-mantle/service/mantle/order/SalesOrders.js").isSalesPart(part)) return
    ec.resource
        .script("component://mr-mantle/service/mantle/order/SalesApprovals.js")
        .requireFreeLine({order: one(ORDER, {orderId}), organizationPartyId: part.vendorPartyId}, candidate)
}
// For a person's place or approval of an order or a part of it: a product line of a sale that nobody priced (no price or zero, and
// no source: the resolver found none for it) is a free line, judged as one entered is (requireFreeLine), as it is stored: a discount
// rule finds nothing on a line with no price source and no calculated price, so it covers none. It is asked here and not
// when the line is added, as its price may be entered after it.
function requirePricedLines(orderId, orderPartSeqId = null) {
    const types = productTypes()
    const lines = rows("mantle.order.OrderItem", blank(orderPartSeqId) ? {orderId} : {orderId, orderPartSeqId})
        .filter(line => line.productId && types.includes(line.itemTypeEnumId) && blank(line.priceSource))
        .filter(line => !toDecimal(line.quantity ?? 1).isZero() && toDecimal(line.unitAmount ?? 0).isZero())
    for (const {orderItemSeqId, orderPartSeqId: partSeqId, productId} of lines)
        requireFreeLine(orderId, partSeqId, {orderItemSeqId, productId, calculatedUnitAmount: null, priceSource: null, unpriced: true})
}
// Whether the prices a call of store#Order gives (REST, PUT orders) are a person's entered ones: any signed-in user's own call, but
// for a partner's integration account, the receiveUserId of a message connection, whose prices are the external order's.
function entersPrices() {
    return lib.personCall() && !rows("moqui.service.message.SystemMessageRemote", {receiveUserId: ec.user.userId}).length
}
// Who may pay for a part: its customer and its bill-to parties (CustomerBillTo).
const payersOf = part =>
    new Set(
        [
            part.customerPartyId,
            ...rows(PART_PARTY, {orderId: part.orderId, orderPartSeqId: part.orderPartSeqId, roleTypeId: "CustomerBillTo"}).map(
                row => row.partyId
            )
        ].filter(Boolean)
    )
// What pays for a part (set#OrderBillingShippingInfo): the payment it changes (the one named of the part, else its first)
// and the methods given, through PaymentRuns.requireMethods: a paying method or financial account of who may pay for the part
// (payersOf), a receiving method of its seller (for a purchase, the supplier's current bank account),
// and only while the payment is proposed, promised or authorized.
function requirePayer(part, changes) {
    if (!["paymentMethodId", "toPaymentMethodId", "finAccountId"].some(name => changes[name] != null)) return
    const ofPart = row => row && row.orderId === part.orderId && row.orderPartSeqId === part.orderPartSeqId
    const named = blank(changes.paymentId) ? null : one("mantle.account.payment.Payment", {paymentId: text(changes.paymentId)})
    const payment = ofPart(named)
        ? named
        : rows("mantle.account.payment.Payment", {orderId: part.orderId, orderPartSeqId: part.orderPartSeqId}).sort((a, b) =>
              String(a.paymentId).localeCompare(String(b.paymentId))
          )[0] || null
    ec.resource.script("component://mr-mantle/service/mantle/account/PaymentRuns.js").requireMethods(
        {
            payment,
            payers: payersOf(part),
            payee: part.vendorPartyId,
            outgoing: isInternal(part.customerPartyId) && !isInternal(part.vendorPartyId)
        },
        changes
    )
}
// A person's purchase orders of a request (create#PurchaseRequestOrder): a new order of the organization that buys, paid by a
// method of its own
function requirePersonPurchase(p) {
    if (!lib.personCall()) return
    requirePersonPart({customerPartyId: p.customerPartyId})
    if (!blank(p.paymentMethodId))
        ec.resource
            .script("component://mr-mantle/service/mantle/account/PaymentRuns.js")
            .requireMethods({payment: null, payers: new Set([p.customerPartyId]), payee: null, outgoing: true}, {paymentMethodId: p.paymentMethodId})
}
function requirePartChange(orderId, orderPartSeqId, changes) {
    if (blank(orderPartSeqId)) denied("ORDER_PART_REQUIRED", "Choose the order part")
    const found = one(PART, {orderId, orderPartSeqId})
    // a field given changes the part when it differs from the stored value; a blank given clears it (the update writes it
    // as null), so it is a change too, and so is a null
    const given = Object.keys(changes)
    const stored = name =>
        name === "carrierAndShipmentMethod"
            ? [found?.carrierPartyId, found?.shipmentMethodEnumId].filter(Boolean).join(":")
            : String(found?.[name] ?? "")
    const changed = name => name in changes && String(changes[name] ?? "") !== stored(name)
    // the customer's own cart (Mantle's eCommerce verbs, an open part of the user's party): its shipping and payment only
    const partyId = ec.user.userAccount?.partyId
    if (found && partyId && found.customerPartyId === partyId && found.statusId === "OrderOpen") {
        const refused = given.filter(name => !CART_FIELDS.includes(name))
        if (refused.length)
            denied(
                "PERMISSION_DENIED",
                "The customer sets only the shipping and payment of order " + orderId + ", not " + refused.join(", ")
            )
        requireShipTo(found, changes, changed)
        requirePayer(found, changes)
        return false
    }
    const [part] = inScope(orderId, orderPartSeqId, true)
    if (changed("statusId"))
        denied(
            "STATUS_FLOW",
            "Order part " + orderId + ":" + orderPartSeqId + "'s status changes through its own actions, not an update"
        )
    // the total is of the part's lines (update#OrderPartTotal)
    if (!blank(changes.partTotal) && !toDecimal(changes.partTotal).eq(part.partTotal ?? 0))
        denied("TOTAL_COMPUTED", "The total of order part " + orderId + ":" + orderPartSeqId + " is computed from its lines")
    // an approved order's parties, ship-to and terms wait for its revision; how a sales part is handled is no term
    const notTerms = [...NOT_TERMS, ...(purchaseOrders().isPurchasePart(part) ? [] : approvedOrders().HANDLING)]
    const terms = given.filter(name => changed(name) && !notTerms.includes(name))
    if (terms.length)
        approvedOrders().requireChange(orderId, orderPartSeqId, terms.every(name => name === "facilityId") ? "facility" : "part")
    const next = Object.assign({}, part, {
        vendorPartyId: changed("vendorPartyId") ? text(changes.vendorPartyId) : part.vendorPartyId,
        customerPartyId: changed("customerPartyId") ? text(changes.customerPartyId) : part.customerPartyId
    })
    if (changed("vendorPartyId") || changed("customerPartyId")) {
        // who sells and who buys is settled when the order is approved
        if (closed(part)) denied("PART_NOT_EDITABLE", "Order part " + orderId + ":" + orderPartSeqId + " is " + part.statusId)
        // a party the user reads (PartyNotes.readable: PARTY_UNAVAILABLE), whose addresses the part may then take
        for (const name of ["vendorPartyId", "customerPartyId"])
            if (changed(name) && next[name]) partyNotes().readable(next[name])
        orderBatch().requireEdit(orderId, [next])
        const userScope = ec.resource.script("component://mr-mantle/service/mantle/facility/FacilityScope.js").scope()
        for (const partyId of [next.vendorPartyId, next.customerPartyId])
            if (
                partyId &&
                !userScope.systemAdmin &&
                userScope.organizationPartyIds != null &&
                isInternal(partyId) &&
                !userScope.memberPartyIds.includes(partyId)
            )
                denied("ORDER_UNAVAILABLE", "Organization " + partyId + " is not available")
        // a placed purchase order's new supplier passes the buying policy, as its first did when it was placed
        if (changed("vendorPartyId") && PLACED.includes(part.statusId) && purchaseOrders().isPurchasePart(next))
            purchaseOrders().supplierCheck(next.customerPartyId, next.vendorPartyId)
    }
    if (SHIP_TO.some(changed)) {
        if (closed(part)) denied("PART_NOT_EDITABLE", "Order part " + orderId + ":" + orderPartSeqId + " is " + part.statusId)
        // a facility of the user's organizations, as the facility checks take it
        if (changed("facilityId") && !blank(changes.facilityId) && !ownFacility(changes.facilityId))
            denied("FACILITY_UNAVAILABLE", "Facility " + changes.facilityId + " is not available")
        requireShipTo(next, changes, changed, text(changes.facilityId))
    }
    requirePayer(next, changes)
    return !!approvedOrders().refusalOf(orderId, orderPartSeqId)
}

// validate#PostalAddress's check for a person's call with an order: the order's (its organization and edit permission);
// whether the party is its customer or ship-to party, whose address the validation may then write
function coversParty(orderId, partyId) {
    const parts = inScope(orderId, null, true)
    return !blank(partyId) && partiesOf(parts).has(String(partyId))
}

// Whether the address is a part's ship-to of an order the user may change.
function coversAddress(orderId, contactMechId) {
    const parts = inScope(orderId, null, true)
    return !blank(contactMechId) && parts.some(part => part.postalContactMechId === String(contactMechId))
}

const entry = {createNote, updateNote, deleteNote, addPartParty, removePartParty, setPartAddress, storePartAddress}
;({
    list,
    copy,
    editableStatusIds,
    requirePartChange,
    inScope,
    requirePersonEdit,
    requirePersonCopy,
    personPrice,
    requirePricedLines,
    entersPrices,
    payersOf,
    requirePersonPurchase,
    requirePersonPart,
    requirePersonParties,
    requirePersonStock,
    requirePersonMovement,
    requirePersonShipPart,
    requirePersonFile,
    coversParty,
    coversAddress,
    execute: (op, parameters) => {
        if (!entry[op]) throw new Error("Unknown order note operation " + op)
        return entry[op](parameters)
    }
})
