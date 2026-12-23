// A shipment's header writes of Marble's Shipment Detail (mr-marble plan/MR-Upgrade.md §11 Stock and shipping): its schedule
// (schedule#Shipment), its other parties (store#ShipmentParty) and its addresses (set#ShipmentAddress), and a person's
// pack#ShipmentProduct and cancel#Shipment. The shipment is one of a facility of the user's organizations (its first origin,
// else its last destination, as unship#Shipment reads it); the user holds one of the warehouse permissions of a shipment's
// work. CC0 plus patent grant.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const posting = ec.resource.script("component://mr-mantle/service/mantle/shipment/StockPosting.js")
const access = ec.resource.script("component://mr-mantle/service/mantle/product/ProductAccess.js")
const facilityScope = ec.resource.script("component://mr-mantle/service/mantle/facility/FacilityScope.js")
const {find, one, rows, call, denied, ms} = lib
const {blank, yes} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const WORK = ["SHIPMENT_PICK", "SHIPMENT_PACK", "SHIPMENT_SHIP", "STOCK_RECEIVE"]

function shipmentOf(shipmentId, lock = true) {
    const shipment = blank(shipmentId) ? null : find("mantle.shipment.Shipment", {shipmentId}).forUpdate(lock).one()
    const segments = shipment
        ? rows("mantle.shipment.ShipmentRouteSegment", {shipmentId}).sort((a, b) =>
              String(a.shipmentRouteSegmentSeqId).localeCompare(String(b.shipmentRouteSegmentSeqId))
          )
        : []
    const facilityId =
        segments.find(row => row.originFacilityId)?.originFacilityId ||
        [...segments].reverse().find(row => row.destinationFacilityId)?.destinationFacilityId
    if (!shipment || !facilityId) denied("RECORD_UNAVAILABLE", "Shipment " + (shipmentId || "") + " is not available")
    posting.facility(posting.scope(), facilityId)
    return shipment
}
// Input to Scheduled, at the shipment's lastUpdatedStamp (required: STALE_REVISION)
function schedule(p) {
    posting.requirePermission(WORK)
    const shipment = shipmentOf(p.shipmentId)
    if (p.lastUpdatedStamp == null || ms(shipment.lastUpdatedStamp) !== ms(p.lastUpdatedStamp))
        denied("STALE_REVISION", "Shipment " + shipment.shipmentId + " changed; reload before scheduling it")
    if (shipment.statusId !== "ShipInput")
        denied("STATUS_FLOW", "Shipment " + shipment.shipmentId + " is " + shipment.statusId + "; only an input one is scheduled")
    call("update#mantle.shipment.Shipment", {shipmentId: shipment.shipmentId, statusId: "ShipScheduled"})
    return {statusId: "ShipScheduled"}
}
// a party in a role on the shipment, once; with remove Y the row removed
function storeParty(p) {
    posting.requirePermission(WORK)
    const shipment = shipmentOf(p.shipmentId)
    const key = {shipmentId: shipment.shipmentId, partyId: String(p.partyId || ""), roleTypeId: String(p.roleTypeId || "")}
    const existing = key.partyId && key.roleTypeId ? one("mantle.shipment.ShipmentParty", key) : null
    if (p.remove === "Y" || p.remove === true || p.remove === "true") {
        if (!existing) denied("PARTY_ROLE_UNAVAILABLE", "The party is not in that role on the shipment")
        call("delete#mantle.shipment.ShipmentParty", key)
        return {removed: true}
    }
    if (!key.partyId || !one("mantle.party.Party", {partyId: key.partyId}))
        denied("PARTY_UNAVAILABLE", "Choose an existing party")
    if (!key.roleTypeId || !one("mantle.party.RoleType", {roleTypeId: key.roleTypeId})) denied("ROLE_INVALID", "Choose a role")
    if (!existing) call("create#mantle.shipment.ShipmentParty", key)
    return {removed: false, alreadyAdded: !!existing}
}
// The statuses of a shipment not yet shipped, whose addresses may change (the owner's Q6, mr-moqui plans/Big-Reviews1.md 2.1)
const UNSHIPPED = ["ShipInput", "ShipScheduled", "ShipPicked", "ShipPacked"]
const segmentsOf = shipmentId => rows("mantle.shipment.ShipmentRouteSegment", {shipmentId})
// Whether an address (or a phone number) may be the shipment's: a current one of its to or from party, of a facility of its
// route segments, or the replacement of the address it had (ContactMech.replacesContactMechId, a correction).
function addressAllowed(shipment, contactMechId, replaces = null) {
    for (const partyId of [shipment.toPartyId, shipment.fromPartyId].filter(Boolean))
        if (rows("mantle.party.contact.PartyContactMech", {partyId, contactMechId}).some(row => lib.active(row))) return true
    const facilities = new Set(
        segmentsOf(shipment.shipmentId)
            .flatMap(segment => [segment.originFacilityId, segment.destinationFacilityId])
            .filter(Boolean)
    )
    for (const facilityId of facilities)
        if (rows("mantle.facility.FacilityContactMech", {facilityId, contactMechId}).some(row => lib.active(row))) return true
    return !!replaces && one("mantle.party.contact.ContactMech", {contactMechId})?.replacesContactMechId === replaces
}
function requireAddress(shipment, contactMechId, replaces = null) {
    if (!addressAllowed(shipment, contactMechId, replaces))
        denied("ADDRESS_UNAVAILABLE", "Address or phone " + contactMechId + " is not of the shipment's parties or facilities")
}
// An address on the shipment's route segments: on each segment with replacesContactMechId on a side, that side; with
// setOrigin or setDest, that side of the segment named and of each segment with no address on it yet (when nothing is
// replaced), as the party's address services did before. A shipped one is refused, or with openOnly (validate#PostalAddress's
// correction) left as it is.
function setAddress(p) {
    posting.requirePermission(WORK)
    const shipment = shipmentOf(p.shipmentId)
    if (!UNSHIPPED.includes(shipment.statusId)) {
        if (yes(p.openOnly)) return {shipmentRouteSegmentSeqIds: []}
        denied("SHIPMENT_SHIPPED", "Shipment " + shipment.shipmentId + " is " + shipment.statusId + "; its addresses stay")
    }
    return writeAddress(shipment, p)
}
// setAddress's write, once the shipment is checked and unshipped: the address of a party or facility of the shipment's, or
// the replacement of the one it had, on the sides named
function writeAddress(shipment, p) {
    const postalContactMechId = blank(p.postalContactMechId) ? null : String(p.postalContactMechId)
    if (!postalContactMechId || !one("mantle.party.contact.PostalAddress", {contactMechId: postalContactMechId}))
        denied("ADDRESS_UNAVAILABLE", "Choose a postal address")
    const replaces = blank(p.replacesContactMechId) ? null : String(p.replacesContactMechId)
    requireAddress(shipment, postalContactMechId, replaces)
    const named = blank(p.shipmentRouteSegmentSeqId) ? null : String(p.shipmentRouteSegmentSeqId)
    const side = (segment, field, asked) =>
        (replaces && segment[field] === replaces) ||
        (asked && (segment.shipmentRouteSegmentSeqId === named || (!replaces && blank(segment[field]))))
    const changed = []
    for (const segment of segmentsOf(shipment.shipmentId)) {
        const values = {}
        if (side(segment, "originPostalContactMechId", yes(p.setOrigin))) values.originPostalContactMechId = postalContactMechId
        if (side(segment, "destPostalContactMechId", yes(p.setDest))) values.destPostalContactMechId = postalContactMechId
        if (!Object.keys(values).length) continue
        call("update#mantle.shipment.ShipmentRouteSegment", {
            shipmentId: shipment.shipmentId,
            shipmentRouteSegmentSeqId: segment.shipmentRouteSegmentSeqId,
            ...values
        })
        changed.push(segment.shipmentRouteSegmentSeqId)
    }
    return {shipmentRouteSegmentSeqIds: changed}
}
// A sales order's ship-to corrected by its carrier and confirmed by one who may change the order (SalesOrders.js
// applyAddress, Big-Reviews1 E:C1-9): each still unshipped shipment carrying the order's lines takes the corrected address
// where it had the old one, so the order and its shipment agree. A module function, reached only from Mantle's own service
// after the order's check, never from a request; a shipped shipment keeps the address it went to.
function followOrderAddress(orderId, fromContactMechId, toContactMechId) {
    const shipmentIds = [...new Set(rows("mantle.shipment.ShipmentItemSource", {orderId}).map(row => row.shipmentId))].sort()
    const changed = []
    for (const shipmentId of shipmentIds) {
        const shipment = find("mantle.shipment.Shipment", {shipmentId}).forUpdate(true).one()
        if (!shipment || !UNSHIPPED.includes(shipment.statusId)) continue
        if (!segmentsOf(shipmentId).some(segment => segment.destPostalContactMechId === fromContactMechId)) continue
        writeAddress(shipment, {postalContactMechId: toContactMechId, replacesContactMechId: fromContactMechId})
        changed.push(shipmentId)
    }
    return changed
}
// Shipment Detail's address dialogs (store#ShipmentAddress): the shipment checked first (setAddress's permission, scope and
// unshipped status), then the address stored for its to or from party (only those; PARTY_UNAVAILABLE) through
// store#PartyContactInfo beneath this Mantle service, then set on the shipment (setAddress)
function storeAddress(p) {
    posting.requirePermission(WORK)
    const shipment = shipmentOf(p.shipmentId)
    if (!UNSHIPPED.includes(shipment.statusId))
        denied("SHIPMENT_SHIPPED", "Shipment " + shipment.shipmentId + " is " + shipment.statusId + "; its addresses stay")
    const info = Object.assign({}, p.contactInfo || {})
    const partyId = blank(info.partyId) ? (yes(p.setOrigin) ? shipment.fromPartyId : shipment.toPartyId) : String(info.partyId)
    if (!partyId || ![shipment.toPartyId, shipment.fromPartyId].includes(partyId))
        denied("PARTY_UNAVAILABLE", "Party " + (partyId || "") + " is not the shipment's")
    // the shipping address and phone only, the address changed only when the shipment goes to or from it now; anything else
    // is the party's own (requirePartyEdit; PartyContacts.requireOwn for the ids)
    const partyNotes = ec.resource.script("component://mr-mantle/service/mantle/party/PartyNotes.js")
    const currentIds = segmentsOf(shipment.shipmentId)
        .flatMap(segment => [segment.originPostalContactMechId, segment.destPostalContactMechId])
        .filter(Boolean)
    const {contact, extras} = partyNotes.shipToContact(info, currentIds)
    if (extras.length && lib.personCall()) {
        partyNotes.requirePartyEdit(partyId)
        const {requireOwn} = ec.resource.script("component://mr-mantle/service/mantle/party/PartyContacts.js")
        requireOwn(partyId, {...contact, postalContactMechId: null})
    }
    const stored = call("mantle.party.ContactServices.store#PartyContactInfo", Object.assign(contact, {partyId}))
    if (!stored.postalContactMechId) return {shipmentRouteSegmentSeqIds: []}
    const out = setAddress({
        shipmentId: shipment.shipmentId,
        shipmentRouteSegmentSeqId: p.shipmentRouteSegmentSeqId,
        setOrigin: p.setOrigin,
        setDest: p.setDest,
        postalContactMechId: stored.postalContactMechId,
        replacesContactMechId: contact.postalContactMechId || null
    })
    return {postalContactMechId: stored.postalContactMechId, shipmentRouteSegmentSeqIds: out.shipmentRouteSegmentSeqIds}
}
// validate#PostalAddress's check for a person's call with a shipment: the shipment's (setAddress's permission and scope);
// whether the party is its to or from party, whose address the validation may then write
function coversParty(shipmentId, partyId) {
    posting.requirePermission(WORK)
    const shipment = shipmentOf(shipmentId, false)
    return !blank(partyId) && [shipment.toPartyId, shipment.fromPartyId].includes(String(partyId))
}
// update#ShipmentAndRouteSegment's check for a person's call (Shipment Detail's Update, REST): one of the warehouse
// permissions and a shipment of the user's organizations; a facility given of them too; a change of its route segment's
// addresses or facilities (a blank given clears one: a change) only while it is unshipped, and an address of its parties or
// facilities; no status, which its own services change (schedule, pick, pack, ship, cancel); another from or to party only
// while unshipped (SHIPMENT_PARTY_FIXED), and no internal organization but the user's (PARTY_UNAVAILABLE). Mantle's own
// callers beneath pass.
const SEGMENT_ADDRESSES = [
    "originPostalContactMechId",
    "destPostalContactMechId",
    "originTelecomContactMechId",
    "destTelecomContactMechId",
    "returnPostalContactMechId"
]
const SEGMENT_FACILITIES = ["originFacilityId", "destinationFacilityId"]
function requirePersonUpdate(p) {
    if (!lib.personCall()) return
    posting.requirePermission(WORK)
    const shipment = shipmentOf(p.shipmentId, false)
    if (p.statusId != null && String(p.statusId) !== shipment.statusId)
        denied("STATUS_FLOW", "Shipment " + shipment.shipmentId + "'s status changes through its own actions, not an update")
    const segments = segmentsOf(shipment.shipmentId).sort((a, b) =>
        String(a.shipmentRouteSegmentSeqId).localeCompare(String(b.shipmentRouteSegmentSeqId))
    )
    const segment = blank(p.shipmentRouteSegmentSeqId)
        ? segments[0]
        : segments.find(row => row.shipmentRouteSegmentSeqId === String(p.shipmentRouteSegmentSeqId))
    // a blank given clears the field (the update writes it as null), so it is a change too
    const changed = field => p[field] != null && String(p[field]) !== String(segment?.[field] ?? "")
    // its from or to party (an incoming shipment's supplier) while it is unshipped, and never to another of our internal
    // organizations than the user's (the owner's call)
    for (const field of ["fromPartyId", "toPartyId"]) {
        if (p[field] == null || String(p[field]) === String(shipment[field] ?? "")) continue
        if (!UNSHIPPED.includes(shipment.statusId))
            denied(
                "SHIPMENT_PARTY_FIXED",
                "Shipment " + shipment.shipmentId + " is " + shipment.statusId + "; its " + field + " stays"
            )
        const partyId = blank(p[field]) ? null : String(p[field])
        // a party the user reads (PartyNotes.readable: PARTY_UNAVAILABLE), whose addresses the shipment may then take
        if (partyId) ec.resource.script("component://mr-mantle/service/mantle/party/PartyNotes.js").readable(partyId)
        if (
            partyId &&
            one("mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"}) &&
            !facilityScope.owns(posting.scope(), partyId)
        )
            denied("PARTY_UNAVAILABLE", "Organization " + partyId + " is not available")
    }
    const facilities = SEGMENT_FACILITIES.filter(changed)
    const addresses = SEGMENT_ADDRESSES.filter(changed)
    if (!facilities.length && !addresses.length) return
    if (!UNSHIPPED.includes(shipment.statusId))
        denied("SHIPMENT_SHIPPED", "Shipment " + shipment.shipmentId + " is " + shipment.statusId + "; its addresses stay")
    const userScope = posting.scope()
    for (const field of facilities) if (!blank(p[field])) posting.facility(userScope, String(p[field]))
    const {namesPhone} = ec.resource.script("component://mr-mantle/service/mantle/party/PartyContacts.js")
    for (const field of addresses.filter(name => !blank(p[name]))) {
        // a phone also when the address of its side, the one given or the one it has, names it
        const addressField = field.replace("Telecom", "Postal")
        if (addressField !== field && namesPhone(p[addressField] ?? segment?.[addressField], p[field])) continue
        requireAddress(shipment, String(p[field]))
    }
}
// pack#ShipmentProduct's check for a person's call (a screen, REST, an app's service; EntityLib.personCall): the warehouse
// pack permission (SHIPMENT_PACK) and a shipment of a facility of the user's organizations; Mantle's own callers beneath
// (the warehouse and production services) pass. pack#ShipmentProductScan, which a screen offers too, asks it itself.
function requirePersonPack(shipmentId) {
    if (!lib.personCall()) return
    posting.requirePermission("SHIPMENT_PACK")
    shipmentOf(shipmentId, false)
}
// pack#ShipmentItemSource's check for a person's call: requirePersonPack for the shipment of the source line (a line not
// found is refused as not available)
function requirePersonPackSource(shipmentItemSourceId) {
    if (!lib.personCall()) return
    const source = blank(shipmentItemSourceId) ? null : one("mantle.shipment.ShipmentItemSource", {shipmentItemSourceId})
    if (!source) denied("RECORD_UNAVAILABLE", "Shipment line " + (shipmentItemSourceId || "") + " is not available")
    requirePersonPack(source.shipmentId)
}
// unpack#ShipmentItemIssuance's check for a person's call: requirePersonPack for the shipment the issuance was packed on (an
// issuance not found, or of no shipment, is refused as not available)
function requirePersonPackIssuance(assetIssuanceId) {
    if (!lib.personCall()) return
    const issuance = blank(assetIssuanceId) ? null : one("mantle.product.issuance.AssetIssuance", {assetIssuanceId})
    if (!issuance || blank(issuance.shipmentId))
        denied("RECORD_UNAVAILABLE", "Issuance " + (assetIssuanceId || "") + " is not available")
    requirePersonPack(issuance.shipmentId)
}
// produce#AvailableAssemblies's check for a person's call (Shipment Detail's and Pack Shipment's Produce, which name any work
// effort and shipment): with a shipment, requirePersonPack for it, since the pack beneath sees this Mantle service and passes;
// with none, a receive permission of what it receives (STOCK_ISSUE as receive#ProductionOutput asks, or STOCK_RECEIVE). Either way the work effort's facility, where the kits
// are received, is one of the user's organizations (a work effort not found, or of no facility, is refused as not available).
function requirePersonProduce(workEffortId, shipmentId) {
    if (!lib.personCall()) return
    if (!blank(shipmentId)) requirePersonPack(shipmentId)
    else posting.requirePermission(["STOCK_ISSUE", "STOCK_RECEIVE"])
    const effort = blank(workEffortId) ? null : one("mantle.work.effort.WorkEffort", {workEffortId})
    if (!effort || blank(effort.facilityId))
        denied("RECORD_UNAVAILABLE", "Work effort " + (workEffortId || "") + " is not available")
    posting.facility(posting.scope(), effort.facilityId)
}
// receive#ShipmentProduct's and receive#EntireShipment's check for a person's call (Shipment Detail's Receive and Receive All,
// Find Shipment's bulk receive, REST): STOCK_RECEIVE; a shipment found; an incoming one, and not of a kind whose receipt has
// its own guarded service (a purchase receipt: receive#ShipmentStock or receive#ExpectedShipment; a customer return:
// receive#ReturnItems; a transfer: receive#TransferStock), which a system administrator may still receive here (REST, the
// demo loads); the facility received into, the shipment's last destination (a facility given must be it), one of the user's
// organizations, and an owner given one of them too. Mantle's own receipts beneath (those services, receive#EntireShipment's
// lines) and a call with no user pass.
const GUARDED_RECEIPTS = {
    ShpTpPurchase: "receive#ShipmentStock or receive#ExpectedShipment",
    ShpTpSalesReturn: "receive#ReturnItems",
    ShpTpTransfer: "receive#TransferStock"
}
function requirePersonReceive(shipmentId, facilityId, ownerPartyId) {
    if (!lib.personCall()) return
    posting.requirePermission("STOCK_RECEIVE")
    const shipment = blank(shipmentId) ? null : one("mantle.shipment.Shipment", {shipmentId})
    if (!shipment) denied("RECORD_UNAVAILABLE", "Shipment " + (shipmentId || "") + " is not available")
    const type = shipment.shipmentTypeEnumId
    if (!access.systemAdmin()) {
        if (GUARDED_RECEIPTS[type])
            denied("RECEIPT_PATH", "Shipment " + shipmentId + " is received through " + GUARDED_RECEIPTS[type])
        const typeEnum = blank(type) ? null : one("moqui.basic.Enumeration", {enumId: type})
        if (!typeEnum || (typeEnum.enumId !== "ShpTpIncoming" && typeEnum.parentEnumId !== "ShpTpIncoming"))
            denied("SHIPMENT_NOT_INCOMING", "Shipment " + shipmentId + " is not an incoming shipment")
    }
    const destination =
        rows("mantle.shipment.ShipmentRouteSegment", {shipmentId})
            .sort((a, b) => String(b.shipmentRouteSegmentSeqId).localeCompare(String(a.shipmentRouteSegmentSeqId)))
            .find(row => row.destinationFacilityId)?.destinationFacilityId || null
    if (!blank(facilityId) && destination && facilityId !== destination)
        denied("FACILITY_MISMATCH", "Shipment " + shipmentId + " is received at its destination " + destination)
    const userScope = posting.scope()
    posting.facility(userScope, blank(facilityId) ? destination : facilityId)
    // an owner of the user's organizations, or one outside the install (a supplier's consignment stock, as Receive Item
    // offers); another internal organization's is not the user's to name
    if (
        !blank(ownerPartyId) &&
        !facilityScope.owns(userScope, ownerPartyId) &&
        one("mantle.party.PartyRole", {partyId: ownerPartyId, roleTypeId: "OrgInternal"})
    )
        denied("RECORD_UNAVAILABLE", "Owner " + ownerPartyId + " is not available")
}
// cancel#Shipment's check for a person's call: one of the warehouse permissions of a shipment's work and a shipment of a
// facility of the user's organizations (its first origin, else its last destination; a drop shipment, which passes through
// no facility of ours, is refused to a person and cancelled by Mantle's own order and return services). A packed shipment,
// whose cancel unpacks it and cancels an outgoing one's invoices, takes SHIPMENT_PACK or SHIPMENT_SHIP; a shipped one also
// SHIPMENT_UNSHIP, since cancelling it un-ships it, which unship#Shipment keeps for that permission. Mantle's own callers
// beneath (an order's or a return's cancel, receiving) pass.
function requirePersonCancel(shipmentId) {
    if (!lib.personCall()) return
    posting.requirePermission(WORK)
    const shipment = shipmentOf(shipmentId, false)
    if (shipment.statusId === "ShipShipped") posting.requirePermission("SHIPMENT_UNSHIP")
    if (["ShipPacked", "ShipShipped"].includes(shipment.statusId)) posting.requirePermission(["SHIPMENT_PACK", "SHIPMENT_SHIP"])
}
// Whether the address is one of the shipment's own (a route segment's origin or destination), for one who works it.
function coversAddress(shipmentId, contactMechId) {
    posting.requirePermission(WORK)
    shipmentOf(shipmentId, false)
    return (
        !blank(contactMechId) &&
        rows("mantle.shipment.ShipmentRouteSegment", {shipmentId}).some(row =>
            [row.originPostalContactMechId, row.destPostalContactMechId].includes(String(contactMechId))
        )
    )
}
// Whether the shipment was taken back from delivered (unship#Shipment's UNDELIVERED): a delivery after that is the same
// delivery again, so the Delivered rules (the store's email, the review requests) do not run twice (Big-Reviews1 E:C1-6).
function wasUndelivered(shipmentId) {
    if (blank(shipmentId)) return false
    return rows("mantle.ledger.transaction.PostingOperation", {resultRecordId: shipmentId, operationType: "ShipmentUnship"}).some(
        row =>
            row.resultRecordEntityName === "mantle.shipment.Shipment" &&
            JSON.parse(row.resultJson || "{}").resultCode === "UNDELIVERED"
    )
}

;({
    schedule,
    wasUndelivered,
    storeParty,
    setAddress,
    storeAddress,
    coversParty,
    coversAddress,
    followOrderAddress,
    requirePersonUpdate,
    requirePersonPack,
    requirePersonPackSource,
    requirePersonPackIssuance,
    requirePersonProduce,
    requirePersonReceive,
    requirePersonCancel
})
