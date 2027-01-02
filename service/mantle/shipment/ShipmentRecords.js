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
    const {reads} = ec.resource.script("component://mr-mantle/service/mantle/party/PartyNotes.js")
    if (!existing && !reads(key.partyId))
        denied("PARTY_UNAVAILABLE", "Choose an existing party")
    if (!key.roleTypeId || !one("mantle.party.RoleType", {roleTypeId: key.roleTypeId})) denied("ROLE_INVALID", "Choose a role")
    if (!existing) call("create#mantle.shipment.ShipmentParty", key)
    return {removed: false, alreadyAdded: !!existing}
}
// The statuses of a shipment not yet shipped, whose addresses may change (the owner's Q6, mr-moqui plans/archive/Big-Reviews1.md 2.1)
const UNSHIPPED = ["ShipInput", "ShipScheduled", "ShipPicked", "ShipPacked"]
const segmentsOf = shipmentId => rows("mantle.shipment.ShipmentRouteSegment", {shipmentId})
const facilityIdsOf = shipmentId =>
    segmentsOf(shipmentId)
        .flatMap(segment => [segment.originFacilityId, segment.destinationFacilityId])
        .filter(Boolean)
// Whether an address (or a phone number) may be the shipment's: a current one of its to or from party, of a facility of its
// route segments, or the replacement of the address it had (ContactMech.replacesContactMechId, a correction).
function addressAllowed(shipment, contactMechId, replaces = null, facilityIds = facilityIdsOf(shipment.shipmentId)) {
    for (const partyId of [shipment.toPartyId, shipment.fromPartyId].filter(Boolean))
        if (rows("mantle.party.contact.PartyContactMech", {partyId, contactMechId}).some(row => lib.active(row))) return true
    for (const facilityId of new Set(facilityIds))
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
// A sales order's ship-to corrected by its carrier and confirmed by one who may change the order (SalesOrderEdits.js
// confirmAddress, Big-Reviews1 E:C1-9): each still unshipped shipment carrying lines of the order's parts named takes the
// corrected address where it had the old one, so the order and its shipment agree. A module function, reached only from
// Mantle's own service after the order's check, never from a request; a shipped shipment keeps the address it went to.
function followOrderAddress(orderId, fromContactMechId, toContactMechId, orderPartSeqIds) {
    const sources = rows("mantle.shipment.ShipmentItemSource", {orderId}).filter(
        row => !row.orderPartSeqId || orderPartSeqIds.includes(row.orderPartSeqId)
    )
    const shipmentIds = [...new Set(sources.map(row => row.shipmentId))].sort()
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
    // is the party's own (requireContactEdit; PartyContacts.requireOwn for the ids)
    const partyNotes = ec.resource.script("component://mr-mantle/service/mantle/party/PartyNotes.js")
    const currentIds = segmentsOf(shipment.shipmentId)
        .flatMap(segment => [segment.originPostalContactMechId, segment.destPostalContactMechId])
        .filter(Boolean)
    const {contact, extras} = partyNotes.shipToContact(info, currentIds)
    if (extras.length && lib.personCall()) {
        partyNotes.requireContactEdit(partyId)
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
// while unshipped (SHIPMENT_PARTY_FIXED), and no internal organization but the user's (PARTY_UNAVAILABLE); another type only
// before stock is received or issued on it (SHIPMENT_TYPE_FIXED), as the type says what its delivery records. Mantle's own
// callers beneath pass.
const SEGMENT_ADDRESSES = [
    "originPostalContactMechId",
    "destPostalContactMechId",
    "originTelecomContactMechId",
    "destTelecomContactMechId",
    "returnPostalContactMechId"
]
const SEGMENT_FACILITIES = ["originFacilityId", "destinationFacilityId"]
// Whether a phone given is named by the address of its side, the one given or the one the segment has
function phoneOfAddress(field, p, segment = null) {
    const addressField = field.replace("Telecom", "Postal")
    if (addressField === field) return false
    const {namesPhone} = ec.resource.script("component://mr-mantle/service/mantle/party/PartyContacts.js")
    return namesPhone(p[addressField] ?? segment?.[addressField], p[field])
}
const internal = partyId => !blank(partyId) && !!one("mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"})
// A from or to party given for a shipment: one the user reads (PartyNotes.readable: PARTY_UNAVAILABLE), whose addresses the
// shipment may then take, and no internal organization but the user's
function requireShipmentParty(partyId) {
    ec.resource.script("component://mr-mantle/service/mantle/party/PartyNotes.js").readable(partyId)
    if (internal(partyId) && !facilityScope.owns(posting.scope(), partyId))
        denied("PARTY_UNAVAILABLE", "Organization " + partyId + " is not available")
}
// A transfer's two ends, the origin of its first segment and the last destination of its route, have one owner (Transfers.js)
const TRANSFER = "ShpTpTransfer"
function requireTransferOwner(segments) {
    const ends = [
        segments[0]?.originFacilityId,
        [...segments].reverse().find(segment => !blank(segment.destinationFacilityId))?.destinationFacilityId
    ]
    ec.resource
        .script("component://mr-mantle/service/mantle/shipment/Transfers.js")
        .requireOneOwner(...ends.map(id => (blank(id) ? null : one("mantle.facility.Facility", {facilityId: String(id)}))))
}
const inRouteOrder = segments =>
    segments.sort((a, b) => String(a.shipmentRouteSegmentSeqId).localeCompare(String(b.shipmentRouteSegmentSeqId)))
// The same for a shipment that stock is packed on or that ships
function requireTransferRoute({shipmentId, shipmentTypeEnumId}) {
    if (shipmentTypeEnumId === TRANSFER) requireTransferOwner(inRouteOrder(segmentsOf(shipmentId)))
}
function requirePersonUpdate(p) {
    if (!lib.personCall()) return
    posting.requirePermission(WORK)
    const shipment = shipmentOf(p.shipmentId, false)
    if (p.statusId != null && String(p.statusId) !== shipment.statusId)
        denied("STATUS_FLOW", "Shipment " + shipment.shipmentId + "'s status changes through its own actions, not an update")
    const {shipmentId, shipmentTypeEnumId} = shipment
    if (
        p.shipmentTypeEnumId != null &&
        String(p.shipmentTypeEnumId) !== String(shipmentTypeEnumId ?? "") &&
        ["receipt.AssetReceipt", "issuance.AssetIssuance"].some(name => rows("mantle.product." + name, {shipmentId}).length)
    )
        denied("SHIPMENT_TYPE_FIXED", "Shipment " + shipmentId + " has stock received or issued on it; its type stays")
    const segments = inRouteOrder(segmentsOf(shipment.shipmentId))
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
        if (!blank(p[field])) requireShipmentParty(String(p[field]))
    }
    const facilities = SEGMENT_FACILITIES.filter(changed)
    const addresses = SEGMENT_ADDRESSES.filter(changed)
    const typeAfter = String(p.shipmentTypeEnumId ?? shipmentTypeEnumId ?? "")
    if (typeAfter === TRANSFER && (facilities.length || typeAfter !== shipmentTypeEnumId))
        requireTransferOwner(
            segments.map(row => {
                const after = field => (row === segment && p[field] != null ? p[field] : row[field])
                return Object.fromEntries(SEGMENT_FACILITIES.map(field => [field, after(field)]))
            })
        )
    if (!facilities.length && !addresses.length) return
    if (!UNSHIPPED.includes(shipment.statusId))
        denied("SHIPMENT_SHIPPED", "Shipment " + shipment.shipmentId + " is " + shipment.statusId + "; its addresses stay")
    const userScope = posting.scope()
    for (const field of facilities) if (!blank(p[field])) posting.facility(userScope, String(p[field]))
    for (const field of addresses.filter(name => !blank(p[name])))
        if (!phoneOfAddress(field, p, segment)) requireAddress(shipment, String(p[field]))
}
// create#Shipment's check for a person's call (Find Shipment's New, REST): one of the warehouse permissions; a new shipment in
// Input; from or to a facility of the user's organizations, or with none one of those organizations as its from or to party
// (FACILITY_REQUIRED); its parties (requireShipmentParty) and its addresses and phones, of those parties or facilities. It
// joins no work effort here: a picklist takes a shipment by its own services.
function requirePersonCreate(p) {
    if (!lib.personCall()) return
    posting.requirePermission(WORK)
    if (!blank(p.statusId) && p.statusId !== "ShipInput")
        denied("STATUS_FLOW", "A new shipment is in Input; its status changes through its own actions")
    if (["shipWorkEffortId", "receiveWorkEffortId", "assemblyWorkEffortId"].some(field => !blank(p[field])))
        denied("WORK_PATH", "A shipment is put on a picklist or an assembly by its own services")
    const userScope = posting.scope()
    const [origin, destination] = SEGMENT_FACILITIES.map(field => (blank(p[field]) ? null : posting.facility(userScope, String(p[field]))))
    if (p.shipmentTypeEnumId === TRANSFER) requireTransferOwner([p])
    const parties = {
        fromPartyId: blank(p.fromPartyId) ? origin?.ownerPartyId || null : String(p.fromPartyId),
        toPartyId: blank(p.toPartyId) ? destination?.ownerPartyId || null : String(p.toPartyId)
    }
    const partyIds = Object.values(parties).filter(Boolean)
    partyIds.forEach(requireShipmentParty)
    if (!origin && !destination && !partyIds.some(internal))
        denied("FACILITY_REQUIRED", "Choose the facility the shipment leaves from or arrives at")
    const facilityIds = [origin?.facilityId, destination?.facilityId].filter(Boolean)
    for (const field of SEGMENT_ADDRESSES.filter(name => !blank(p[name])))
        if (!phoneOfAddress(field, p) && !addressAllowed(parties, String(p[field]), null, facilityIds))
            denied("ADDRESS_UNAVAILABLE", "Address " + p[field] + " is not of the shipment's parties or facilities")
}
// The shipment for a person's call that changes it by hand, with the permission (or one of the list): of a facility of the
// user's organizations (shipmentOf), or, where its route has no facility, from or to one of those organizations or for an
// order of theirs (a drop shipment). Null for Mantle's own callers beneath, which pass.
function requirePersonWork(shipmentId, permission = WORK) {
    if (!lib.personCall()) return null
    posting.requirePermission(permission)
    if (blank(shipmentId) || facilityIdsOf(shipmentId).length) return shipmentOf(shipmentId, false)
    const shipment = one("mantle.shipment.Shipment", {shipmentId})
    const orderIds = [...new Set(rows("mantle.shipment.ShipmentItemSource", {shipmentId}).map(row => row.orderId))].filter(Boolean)
    const orders = orderIds.map(orderId => one("mantle.order.OrderHeader", {orderId}))
    const userScope = posting.scope()
    const own = [shipment?.fromPartyId, shipment?.toPartyId]
        .concat(orders.flatMap(order => [order?.organizationPartyId, order?.buyerOrganizationPartyId]))
        .some(partyId => internal(partyId) && facilityScope.owns(userScope, partyId))
    if (!shipment || !own) denied("RECORD_UNAVAILABLE", "Shipment " + shipmentId + " is not available")
    return shipment
}
// Whether a shipment comes in, by its type
function incoming(shipment) {
    const type = blank(shipment.shipmentTypeEnumId) ? null : one("moqui.basic.Enumeration", {enumId: shipment.shipmentTypeEnumId})
    return !!type && (type.enumId === "ShpTpIncoming" || type.parentEnumId === "ShpTpIncoming")
}
// The facilities given for an order's shipment, of the user's organizations
function requirePersonFacilities(facilityIds) {
    if (!lib.personCall()) return
    const userScope = posting.scope()
    for (const facilityId of facilityIds) if (!blank(facilityId)) posting.facility(userScope, String(facilityId))
}
// The same for a shipment not yet shipped (put on a picklist)
function requirePersonOpen(shipmentId, permission = WORK) {
    const shipment = requirePersonWork(shipmentId, permission)
    if (shipment && !UNSHIPPED.includes(shipment.statusId))
        denied("SHIPMENT_SHIPPED", "Shipment " + shipmentId + " is " + shipment.statusId)
}
// create#ShipmentItem and update#ShipmentItem: what is on a shipment changes until it ships, on an incoming one until it is
// delivered.
function requirePersonItems(shipmentId) {
    const shipment = requirePersonWork(shipmentId)
    if (!shipment || UNSHIPPED.includes(shipment.statusId) || (shipment.statusId === "ShipShipped" && incoming(shipment))) return
    denied("SHIPMENT_SHIPPED", "Shipment " + shipmentId + " is " + shipment.statusId + "; its items stay")
}
// ship#Shipment and deliver#Shipment: SHIPMENT_SHIP, or for an incoming shipment STOCK_RECEIVE too
function requirePersonShip(shipmentId) {
    const shipment = requirePersonWork(shipmentId, ["SHIPMENT_SHIP", "STOCK_RECEIVE"])
    if (!shipment) return
    if (!incoming(shipment)) posting.requirePermission("SHIPMENT_SHIP")
    if (UNSHIPPED.includes(shipment.statusId)) requireTransferRoute(shipment)
}
// What update#ShipmentPackageAndRouteSeg takes from a person's call: the package's box, weight, amounts and tracking codes. Its
// label is the gateway's (request#ShipmentLabels), and its tracking status a carrier's or a recorded delivery's
// (record#PackageDelivery). Mantle's own callers beneath give every field.
const PACKAGE_FIELDS = [
    ...["shipmentId", "shipmentPackageSeqId", "shipmentRouteSegmentSeqId", "shipmentBoxTypeId", "weight", "weightUomId"],
    ...["boxNumber", "estimatedAmount", "trackingCode", "returnTrackingCode"]
]
function packageUpdate(p) {
    if (!lib.personCall()) return p
    requirePersonWork(p.shipmentId, ["SHIPMENT_PACK", "SHIPMENT_SHIP"])
    return Object.fromEntries(Object.entries(p).filter(([name]) => PACKAGE_FIELDS.includes(name)))
}
// A shipment's file changed by a person: the shipment the file is on
function requirePersonContent(shipmentContentId) {
    if (!lib.personCall()) return
    const content = blank(shipmentContentId) ? null : one("mantle.shipment.ShipmentContent", {shipmentContentId})
    if (!content) denied("RECORD_UNAVAILABLE", "File " + (shipmentContentId || "") + " is not available")
    requirePersonWork(content.shipmentId)
}
// pack#ShipmentProduct's check for a person's call (a screen, REST, an app's service; EntityLib.personCall): the warehouse
// pack permission (SHIPMENT_PACK) and a shipment of a facility of the user's organizations; Mantle's own callers beneath
// (the warehouse and production services) pass. pack#ShipmentProductScan, which a screen offers too, asks it itself.
// taking: stock goes on the shipment, as it does in each but an unpack.
function requirePersonPack(shipmentId, taking = true) {
    if (!lib.personCall()) return
    posting.requirePermission("SHIPMENT_PACK")
    const shipment = shipmentOf(shipmentId, false)
    if (taking) requireTransferRoute(shipment)
}
// pack#ShipmentItemSource's check for a person's call: requirePersonPack for the shipment of the source line (a line not
// found is refused as not available)
function requirePersonPackSource(shipmentItemSourceId) {
    if (!lib.personCall()) return
    const source = blank(shipmentItemSourceId) ? null : one("mantle.shipment.ShipmentItemSource", {shipmentItemSourceId})
    if (!source) denied("RECORD_UNAVAILABLE", "Shipment line " + (shipmentItemSourceId || "") + " is not available")
    requirePersonPack(source.shipmentId)
}
// The asset a person's call of a pack service names or scans: stock the lines it goes to may take (StockScope.js requirePackTakes).
// The packs beneath the scan see this Mantle service and pass, so the scan asks it itself.
function requirePersonPackAsset(named) {
    if (lib.personCall())
        ec.resource.script("component://mr-mantle/service/mantle/product/StockScope.js").requirePackTakes(named)
}
// The statuses of a shipment a pack puts stock in (pack#ShipmentItemSource)
const PACKABLE = ["ShipInput", "ShipScheduled", "ShipPicked"]
// issue#Asset's check for a person's call: requirePersonPack, of a shipment that is still packed; the line named is that
// shipment's; an order named is on it, or a sale of the user's organizations; the invoice named is the seller's or one of the
// user's organizations; the asset named is of the user's organizations and stock its seller may take (StockScope.js requireTakes).
function requirePersonIssue({shipmentId, shipmentItemSourceId, orderId, orderItemSeqId, invoiceId, assetId, quantity}) {
    if (!lib.personCall()) return
    lib.requirePersonQuantity({quantity})
    requirePersonPack(shipmentId)
    const {statusId} = one("mantle.shipment.Shipment", {shipmentId})
    if (!PACKABLE.includes(statusId))
        denied("STATUS_FLOW", "Shipment " + shipmentId + " is " + statusId + "; stock is issued to one that is still packed")
    if (
        !blank(shipmentItemSourceId) &&
        one("mantle.shipment.ShipmentItemSource", {shipmentItemSourceId})?.shipmentId !== shipmentId
    )
        denied("RECORD_UNAVAILABLE", "Shipment line " + shipmentItemSourceId + " is not available")
    const stockScope = ec.resource.script("component://mr-mantle/service/mantle/product/StockScope.js")
    const userScope = stockScope.scope()
    if (
        !blank(orderId) &&
        !lib.rows("mantle.shipment.ShipmentItemSource", {shipmentId, orderId}).length &&
        !stockScope.ownerAllowed(userScope, stockScope.sellerOf({orderId, orderItemSeqId}))
    )
        denied("RECORD_UNAVAILABLE", "Order " + orderId + " is not available")
    const invoice = blank(invoiceId) ? null : one("mantle.account.invoice.Invoice", {invoiceId})
    const seller = stockScope.sellerOf({orderId, orderItemSeqId, shipmentId})
    const billing = [invoice?.fromPartyId, invoice?.toPartyId, invoice?.overrideOrgPartyId].filter(Boolean)
    if (!blank(invoiceId) && !billing.some(partyId => partyId === seller || stockScope.ownerAllowed(userScope, partyId)))
        denied("RECORD_UNAVAILABLE", "Invoice " + invoiceId + " is not available")
    if (blank(assetId)) return
    if (!stockScope.assetAllowed(userScope, one("mantle.product.asset.Asset", {assetId})))
        denied("RECORD_UNAVAILABLE", "Asset " + assetId + " is not available")
    stockScope.requireTakes(assetId, [{orderId, orderItemSeqId, shipmentId}])
}
// unpack#ShipmentItemIssuance's check for a person's call: requirePersonPack for the shipment the issuance was packed on (an
// issuance not found, or of no shipment, is refused as not available)
function requirePersonPackIssuance(assetIssuanceId) {
    if (!lib.personCall()) return
    const issuance = blank(assetIssuanceId) ? null : one("mantle.product.issuance.AssetIssuance", {assetIssuanceId})
    if (!issuance || blank(issuance.shipmentId))
        denied("RECORD_UNAVAILABLE", "Issuance " + (assetIssuanceId || "") + " is not available")
    requirePersonPack(issuance.shipmentId, false)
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
// organizations, and an owner given one of them too; a cost given by hand only with financial read, as receive#Asset takes it
// (COST_NOT_PERMITTED; with none the receipt takes the order's). Mantle's own receipts beneath (those services,
// receive#EntireShipment's lines) and a call with no user pass.
const GUARDED_RECEIPTS = {
    ShpTpPurchase: "receive#ShipmentStock or receive#ExpectedShipment",
    ShpTpSalesReturn: "receive#ReturnItems",
    ShpTpTransfer: "receive#TransferStock"
}
function requirePersonReceive(shipmentId, facilityId, ownerPartyId, acquireCost) {
    if (!lib.personCall()) return
    posting.requirePermission("STOCK_RECEIVE")
    const stockScope = ec.resource.script("component://mr-mantle/service/mantle/product/StockScope.js")
    stockScope.requireCostRead(acquireCost)
    const shipment = blank(shipmentId) ? null : one("mantle.shipment.Shipment", {shipmentId})
    if (!shipment) denied("RECORD_UNAVAILABLE", "Shipment " + (shipmentId || "") + " is not available")
    const type = shipment.shipmentTypeEnumId
    if (!access.systemAdmin()) {
        if (GUARDED_RECEIPTS[type])
            denied("RECEIPT_PATH", "Shipment " + shipmentId + " is received through " + GUARDED_RECEIPTS[type])
        if (!incoming(shipment))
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
    // offers), as receive#Asset takes it
    stockScope.requireReceiptOwner(userScope.organizationPartyIds, ownerPartyId)
}
// The bills and credits that hold what a shipment received: a receipt's own mark, the quantity of it on a bill or on the credit of a
// return, and the credit of its return item that names no receipt, as Mantle's own responses leave it. A credit given before the goods
// came back, or without them (responseImmediate, receiptless), is not of the receipt. cancel#Invoice frees them all.
function receiptBills(shipmentId) {
    const receipts = rows("mantle.product.receipt.AssetReceipt", {shipmentId})
    if (!receipts.length) return []
    const among = (entity, field, ids) => find(entity).condition(field, "in", Array.from(new Set(ids)))
    const billed = (entity, field, ids) => {
        const query = among(entity, field, ids).condition("quantity", "greater", 0)
        return Array.from(query.list())
    }
    const RETURN_BILLING = "mantle.order.return.ReturnItemBilling"
    const receiptIds = receipts.map(row => row.assetReceiptId)
    const links = ["mantle.order.OrderItemBilling", RETURN_BILLING].flatMap(entity =>
        billed(entity, "assetReceiptId", receiptIds)
    )
    const accepted = receipts.filter(row => row.returnId && toDecimal(row.quantityAccepted ?? 0).compare(0) > 0)
    if (accepted.length) {
        const returnIds = accepted.map(row => row.returnId)
        const item = row => row.returnId + " " + row.returnItemSeqId
        const items = new Set(accepted.map(item))
        for (const row of among("mantle.order.return.ReturnItem", "returnId", returnIds).list())
            if (row.responseImmediate === "Y") items.delete(item(row))
        const unnamed = row => !row.assetReceiptId && row.receiptless !== "Y" && items.has(item(row))
        links.push(...billed(RETURN_BILLING, "returnId", returnIds).filter(unnamed))
    }
    const invoiceIds = receipts.concat(links).map(row => row.invoiceId)
    return Array.from(new Set(invoiceIds.filter(Boolean))).sort()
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
    requirePersonCreate,
    requirePersonWork,
    requirePersonOpen,
    requirePersonFacilities,
    requirePersonItems,
    requirePersonShip,
    requirePersonContent,
    packageUpdate,
    requirePersonPack,
    requirePersonPackSource,
    requirePersonPackAsset,
    requirePersonIssue,
    requirePersonPackIssuance,
    requirePersonProduce,
    requirePersonReceive,
    receiptBills,
    requirePersonCancel
})
