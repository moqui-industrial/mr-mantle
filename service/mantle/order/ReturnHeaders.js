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
const {blank, textOrNull: text} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const given = (p, field) => Object.keys(p).includes(field) && p[field] !== undefined
const isInternal = partyId => !!partyId && !!one("mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"})

// The return, locked, with its organization and the other party: RECORD_UNAVAILABLE for a missing return and one of another
// organization alike.
function ownerOf(header) {
    return header.organizationPartyId || (header.intercompany === "Y" ? header.customerPartyId : null)
}
function customerSideOf(header) {
    return !!header.organizationPartyId && header.organizationPartyId === header.vendorPartyId
}
function scopedReturn(returnId) {
    const unavailable = () => denied("RECORD_UNAVAILABLE", "Return " + (returnId || "") + " is not available")
    const header = blank(returnId) ? null : find(HEADER, {returnId}).forUpdate(true).one()
    if (!header) unavailable()
    const customerReturn = customerSideOf(header)
    const organizationPartyId = ownerOf(header)
    // the organization first, so a user without the permission learns nothing of another organization's return
    if (!isInternal(organizationPartyId) || !facilityScope.owns(facilityScope.scope(), organizationPartyId)) unavailable()
    const permissions = customerReturn ? ["RETURN_AUTHORIZE", "SUPPORT_CASE_EDIT"] : ["SUPPLIER_RETURN_AUTHORIZE"]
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
// The address and phone a person gives a return: the party's in effect, the phone also when the return's address names it.
function requireContacts(partyId, {postalContactMechId, telecomContactMechId}, addressId = postalContactMechId) {
    const {namesPhone} = ec.resource.script("component://mr-mantle/service/mantle/party/PartyContacts.js")
    if (
        (postalContactMechId && !partyContact(partyId, postalContactMechId)) ||
        (telecomContactMechId && !partyContact(partyId, telecomContactMechId) && !namesPhone(addressId, telecomContactMechId))
    )
        denied("CONTACT_UNAVAILABLE", "Choose an address or phone of " + partyId)
}
// Those of a person's new return (create#Return, create#ReturnFromOrder): of its other party, one the user reads, or the
// ones the order's part it is made from has. Mantle's own callers beneath pass.
function requirePersonContacts(p, part = null) {
    if (!lib.personCall()) return
    const {vendorPartyId, customerPartyId} = part || p
    const partyId = isInternal(vendorPartyId) ? customerPartyId : vendorPartyId
    const given = {}
    for (const field of ["postalContactMechId", "telecomContactMechId"])
        if (!blank(p[field]) && String(p[field]) !== part?.[field]) given[field] = String(p[field])
    if (!Object.keys(given).length) return
    ec.resource.script("component://mr-mantle/service/mantle/party/PartyNotes.js").readable(partyId)
    requireContacts(partyId, given, text(p.postalContactMechId) || part?.postalContactMechId)
}
// What a new return may name beside its parties (create#Return, and create#ReturnFromOrder with its order part, also beneath
// submit#CustomerReturn, which passes a facility on): a facility of its vendor or customer, the part's, another of the user's
// organizations' or, for who works on returns, one outside our organizations (a third-party warehouse); a payment method of its
// customer; and on a customer return a credit account of the customer. None is asked of a call with no user.
function requireOwnRecords(p, part = null) {
    if (part ? !ec.user.userId : !lib.personCall()) return
    const {vendorPartyId, customerPartyId} = part || p
    const [facilityId, paymentMethodId, finAccountId] = [p.facilityId, p.paymentMethodId, p.finAccountId].map(text)
    if (facilityId && facilityId !== part?.facilityId) {
        const owner = one("mantle.facility.Facility", {facilityId}) ? facilityScope.facilityOrganization(facilityId) : undefined
        const outside = owner !== undefined && !isInternal(owner) && ec.user.userAccount?.partyId !== customerPartyId
        if (!outside && !(owner && ([vendorPartyId, customerPartyId].includes(owner) || facilityScope.owns(facilityScope.scope(), owner))))
            denied("FACILITY_UNAVAILABLE", "Choose a warehouse of " + (isInternal(vendorPartyId) ? vendorPartyId : customerPartyId))
    }
    if (paymentMethodId && one("mantle.account.method.PaymentMethod", {paymentMethodId})?.ownerPartyId !== customerPartyId)
        denied("PAYMENT_METHOD_UNAVAILABLE", "Choose a payment method of the customer")
    if (finAccountId && one("mantle.account.financial.FinancialAccount", {finAccountId})?.ownerPartyId !== customerPartyId)
        denied("ACCOUNT_UNAVAILABLE", "Choose a financial account of the customer")
}
function validate(scope, values) {
    if (values.facilityId && facilityScope.facilityOrganization(values.facilityId) !== scope.organizationPartyId)
        denied("FACILITY_UNAVAILABLE", "Choose a warehouse of " + scope.organizationPartyId)
    if (values.finAccountId) {
        const account = one("mantle.account.financial.FinancialAccount", {finAccountId: values.finAccountId})
        if (!scope.customerReturn || account?.ownerPartyId !== scope.header.customerPartyId)
            denied("ACCOUNT_UNAVAILABLE", "Choose a financial account of the customer")
    }
    requireContacts(scope.otherPartyId, values, values.postalContactMechId || scope.header.postalContactMechId)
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

// create#ReturnFromOrder's check for a person's call (a screen, REST, an app's service; EntityLib.personCall), by the part's
// side. A customer return (its vendor internal, its customer not) passes for:
// - the customer returning its own order (the legacy self-service request, ReturnToResponseBasicFlow);
// - a holder of ReturnPolicies.js's customer return permissions (SUPPORT_CASE_EDIT or RETURN_AUTHORIZE) with the vendor one
//   of the user's organizations;
// - a receiver (STOCK_RECEIVE) of the receiving facility (the call's, else the part's), a facility of the user's
//   organizations that the part shipped from or the vendor owns: BOSS Warehouse's New Return.
// A supplier return (its customer internal, its vendor not), or a part between two internal organizations, takes
// SUPPLIER_RETURN_AUTHORIZE, as authorize#SupplierReturn does, and its customer (else its vendor) as one of the user's organizations.
// A part not found, another customer's order and another organization's are refused alike (RECORD_UNAVAILABLE). Mantle's
// own callers beneath pass.
function requirePersonFromOrder(orderId, orderPartSeqId, facilityId) {
    if (!lib.personCall()) return
    const part = blank(orderId) || blank(orderPartSeqId) ? null : one("mantle.order.OrderPart", {orderId, orderPartSeqId})
    const unavailable = () =>
        denied("RECORD_UNAVAILABLE", "Order part " + (orderId || "") + ":" + (orderPartSeqId || "") + " is not available")
    if (!part) unavailable()
    const vendorInternal = isInternal(part.vendorPartyId)
    const customerInternal = isInternal(part.customerPartyId)
    const customerSide = vendorInternal && !customerInternal
    const userScope = facilityScope.scope()
    if (customerSide) {
        const userPartyId = ec.user.userAccount?.partyId || null
        if (userPartyId && userPartyId === part.customerPartyId) return
        const returnsHolder = ["SUPPORT_CASE_EDIT", "RETURN_AUTHORIZE"].some(permission => access.has(permission))
        if (returnsHolder && facilityScope.owns(userScope, part.vendorPartyId)) return
        if (access.has("STOCK_RECEIVE")) {
            const receivingId = text(facilityId) || part.facilityId
            const receiving = receivingId ? one("mantle.facility.Facility", {facilityId: receivingId}) : null
            if (
                receiving &&
                facilityScope.owns(userScope, receiving.ownerPartyId) &&
                (receiving.facilityId === part.facilityId || receiving.ownerPartyId === part.vendorPartyId)
            )
                return
        }
        if (!returnsHolder && !access.has("STOCK_RECEIVE"))
            denied("PERMISSION_DENIED", "SUPPORT_CASE_EDIT, RETURN_AUTHORIZE or STOCK_RECEIVE is required")
        unavailable()
    }
    if (!access.has("SUPPLIER_RETURN_AUTHORIZE")) denied("PERMISSION_DENIED", "SUPPLIER_RETURN_AUTHORIZE is required")
    const organizationPartyId = customerInternal ? part.customerPartyId : part.vendorPartyId
    if (!isInternal(organizationPartyId) || !facilityScope.owns(userScope, organizationPartyId)) unavailable()
}

// Whether the user authorizes returns of the return's side: RETURN_AUTHORIZE a customer return's (its vendor internal, its
// customer not), SUPPLIER_RETURN_AUTHORIZE any other's (a supplier return, or one between internal organizations); the
// legacy item services ask it of an item past Requested (ReturnServices.xml)
function authorizes(returnHeader) {
    const customerReturn = !!returnHeader && customerSideOf(returnHeader)
    return access.has(customerReturn ? "RETURN_AUTHORIZE" : "SUPPLIER_RETURN_AUTHORIZE")
}

// The legacy status services' check for a person's call (request#Return, approve#Return, cancel#Return: a screen's or REST's),
// by the return's side, with its organization one of the user's. A supplier return (or one between internal organizations,
// as authorizes reads it) takes SUPPLIER_RETURN_AUTHORIZE in its customer organization; while open (Created or Requested)
// its request and cancel also take PURCHASE_ORDER_EDIT, the buyer's (BOSS Purchasing's Cancel before authorization). A
// customer return's cancel is cancel#CustomerReturn's (CUSTOMER_RETURN); its approve takes RETURN_AUTHORIZE in its vendor
// organization; its request is its customer's own, or takes the entry permissions (SUPPORT_CASE_EDIT or RETURN_AUTHORIZE) in
// the vendor organization, or a receiver's or quality disposer's (STOCK_RECEIVE, QUALITY_DISPOSE) in the return's facility of
// the user's organizations (BOSS Warehouse's Submit). A missing return and another organization's are refused alike (RECORD_UNAVAILABLE). Mantle's own
// callers beneath (authorize#Return, authorize#SupplierReturn, cancel#CustomerReturn) pass.
function requirePersonStatus(returnId, action) {
    if (!lib.personCall()) return
    const header = blank(returnId) ? null : one(HEADER, {returnId})
    const unavailable = () => denied("RECORD_UNAVAILABLE", "Return " + (returnId || "") + " is not available")
    if (!header) unavailable()
    const userScope = facilityScope.scope()
    const has = permissions => permissions.some(permission => access.has(permission))
    const require = permissions => {
        if (!has(permissions)) denied("PERMISSION_DENIED", permissions.join(" or ") + " is required")
    }
    const customerReturn = customerSideOf(header)
    const open = ["ReturnCreated", "ReturnRequested"].includes(header.statusId)
    if (!customerReturn) {
        require(
            open && action !== "approve" ? ["SUPPLIER_RETURN_AUTHORIZE", "PURCHASE_ORDER_EDIT"] : ["SUPPLIER_RETURN_AUTHORIZE"]
        )
        const organizationPartyId = ownerOf(header)
        if (!organizationPartyId) unavailable()
        if (!facilityScope.owns(userScope, organizationPartyId)) unavailable()
        return
    }
    // the customer asking for its own return (the legacy self-service request, ReturnToResponseBasicFlow)
    const userPartyId = ec.user.userAccount?.partyId || null
    if (action === "request" && userPartyId && userPartyId === header.customerPartyId) return
    if (action === "cancel")
        denied("CUSTOMER_RETURN", "Return " + returnId + " is a customer return; cancel it through cancel#CustomerReturn")
    if (action === "approve") {
        require(["RETURN_AUTHORIZE"])
        if (!facilityScope.owns(userScope, header.vendorPartyId)) unavailable()
        return
    }
    if (has(["SUPPORT_CASE_EDIT", "RETURN_AUTHORIZE"]) && facilityScope.owns(userScope, header.vendorPartyId)) return
    if (has(["STOCK_RECEIVE", "QUALITY_DISPOSE"])) {
        const facility = header.facilityId ? one("mantle.facility.Facility", {facilityId: header.facilityId}) : null
        if (facility && facilityScope.owns(userScope, facility.ownerPartyId)) return
        unavailable()
    }
    require(["SUPPORT_CASE_EDIT", "RETURN_AUTHORIZE", "STOCK_RECEIVE", "QUALITY_DISPOSE"])
    unavailable()
}

// The legacy write services' check for a person's call (create#Return, update#ReturnItem, delete#ReturnItem,
// add#OrderItemToReturn, process#ReturnItemResponses, receive#ReturnWithoutShipment, create#ReturnShipment: a screen's or
// REST's), by the return's side, as requirePersonStatus reads it. A customer return (its vendor internal, its customer not)
// takes the entry permissions (SUPPORT_CASE_EDIT or RETURN_AUTHORIZE) in its vendor organization, or, where customerOwn, is
// its customer's own while it is open (Created or Requested; a new one made in one of those): the legacy self-service return
// and its lines (ReturnToResponseBasicFlow). Any other (a supplier return, or one between internal organizations) takes
// SUPPLIER_RETURN_AUTHORIZE, or while open PURCHASE_ORDER_EDIT, in its customer organization (else its vendor). Either side
// also takes a receiver's or quality disposer's (STOCK_RECEIVE, QUALITY_DISPOSE) in the return's facility of the user's
// organizations (BOSS Warehouse's new return, items and return shipment); a new return made so is the facility's own
// organization's (a customer return's vendor, a supplier return's customer), so a receiver makes none for another. So a user
// who only settles (Marble's Money: receivables and payables) or reads makes and changes no return. A header not yet made
// (options.isNew) is given by its vendor, customer, status and facility (create#Return). Another organization's return is
// refused as not found (RECORD_UNAVAILABLE). Mantle's own callers beneath (returnAndResell#Shipment, the approval and
// receipt rules, save#ReturnItem, a delete's children) and a call with no user pass.
function requirePersonWrite(header, options = {}) {
    if (!lib.personCall()) return
    const unavailable = () =>
        denied(
            "RECORD_UNAVAILABLE",
            header?.returnId ? "Return " + header.returnId + " is not available" : "This return is not available"
        )
    if (!header) unavailable()
    const userScope = facilityScope.scope()
    const has = permissions => permissions.some(permission => access.has(permission))
    const customerReturn = options.isNew
        ? isInternal(header.vendorPartyId) && !isInternal(header.customerPartyId)
        : customerSideOf(header)
    const organizationPartyId = options.isNew
        ? (customerReturn ? header.vendorPartyId : header.customerPartyId)
        : ownerOf(header)
    if (!organizationPartyId) unavailable()
    const open = (options.isNew && !header.statusId) || ["ReturnCreated", "ReturnRequested"].includes(header.statusId)
    let sidePermissions
    if (customerReturn) {
        const userPartyId = ec.user.userAccount?.partyId || null
        if (options.customerOwn && open && userPartyId && userPartyId === header.customerPartyId) return
        sidePermissions = ["SUPPORT_CASE_EDIT", "RETURN_AUTHORIZE"]
    } else {
        sidePermissions = open ? ["SUPPLIER_RETURN_AUTHORIZE", "PURCHASE_ORDER_EDIT"] : ["SUPPLIER_RETURN_AUTHORIZE"]
    }
    if (has(sidePermissions) && facilityScope.owns(userScope, organizationPartyId)) return
    const facilityId = options.facilityId || header.facilityId
    if (has(["STOCK_RECEIVE", "QUALITY_DISPOSE"])) {
        const facilityOwner = facilityId ? facilityScope.facilityOrganization(facilityId) : null
        if (
            facilityOwner &&
            facilityScope.owns(userScope, facilityOwner) &&
            (!options.isNew || facilityOwner === organizationPartyId)
        )
            return
        unavailable()
    }
    if (!has(sidePermissions)) denied("PERMISSION_DENIED", sidePermissions.join(" or ") + " is required")
    unavailable()
}
// requirePersonWrite of the return returnId names.
function requirePersonWriteOf(returnId, options = {}) {
    if (!lib.personCall()) return
    requirePersonWrite(blank(returnId) ? null : one(HEADER, {returnId}), options)
}

// ===== a return item received (receive#ReturnItem) =====
// A person's call records what a shipment brought: STOCK_RECEIVE and each shipment the item is on, of the user's organizations
// (ShipmentRecords.js). An item on no shipment takes who may change the return. An item the user does not find is refused as
// missing. Answers whether the item is on a shipment; Mantle's own callers beneath and a call with no user pass.
const ITEM = "mantle.order.return.ReturnItem"
function requirePersonReceiptOf(returnId, returnItemSeqId) {
    if (!lib.personCall()) return false
    if (!ec.entity.find(ITEM).condition({returnId, returnItemSeqId}).one())
        denied("RECORD_UNAVAILABLE", "Return item " + returnId + ":" + returnItemSeqId + " is not available")
    const sources = rows("mantle.shipment.ShipmentItemSource", {returnId, returnItemSeqId}).filter(row => row.statusId !== "SisCancelled")
    const shipmentIds = [...new Set(sources.map(row => row.shipmentId))].filter(
        shipmentId => !["ShipRejected", "ShipCancelled"].includes(one("mantle.shipment.Shipment", {shipmentId})?.statusId)
    )
    const shipments = ec.resource.script("component://mr-mantle/service/mantle/shipment/ShipmentRecords.js")
    for (const shipmentId of shipmentIds) shipments.requirePersonWork(shipmentId, "STOCK_RECEIVE")
    if (!shipmentIds.length) requirePersonWriteOf(returnId)
    return shipmentIds.length > 0
}
// What the item's receipts accepted and receive#ReturnItem has not recorded, at most the quantity given; the item is locked, so
// two deliveries of it at the same time are counted one after the other
function unrecordedReceipt(returnId, returnItemSeqId, quantity) {
    const item = find(ITEM, {returnId, returnItemSeqId}).forUpdate(true).one()
    const accepted = rows("mantle.product.receipt.AssetReceipt", {returnId, returnItemSeqId}).reduce(
        (sum, row) => sum.add(toDecimal(row.quantityAccepted ?? 0)),
        toDecimal(0)
    )
    const left = accepted.subtract(toDecimal(item?.receivedQuantity ?? 0))
    return left.compare(quantity) < 0 ? left : toDecimal(quantity)
}
// What a return item may have received: its quantity or, while it has no response and is not completed, the one it was
// authorized for, which a receipt of a part lowered (receive#ReturnItem)
const receivableOf = item =>
    (item.responseDate || item.statusId === "ReturnCompleted" ? null : item.authorizedQuantity) ?? item.returnQuantity
// What a return item still waits for: up to its receivable quantity while it is out, and after a receipt of a part closed it, until
// its response or the close of the rest (ReturnPolicies.js closeRemainder)
function awaitedOf(item) {
    const isOut = ["ReturnApproved", "ReturnShipped"].includes(item.statusId)
    if (!isOut && !(["ReturnReceived", "ReturnManResp"].includes(item.statusId) && item.authorizedQuantity != null)) return toDecimal(0)
    const left = toDecimal(receivableOf(item) ?? 0).subtract(toDecimal(item.receivedQuantity ?? 0))
    return left.compare(0) > 0 ? left : toDecimal(0)
}
// A return item of another organization, received by a warehouse whose delivery was checked: recorded as the system, as the
// return and the responses its receipt starts are that organization's, up to what was authorized and not yet received. What is
// over stays in the receipt. Answers whether it was; what the services said names that organization's records, so it is logged.
// Who received is the reason of the return's changes of status and the drafter of its credit memo (OtherCompany.js).
function receiveForOther({returnId, returnItemSeqId, receivedQuantity}) {
    const item = find(ITEM, {returnId, returnItemSeqId}).forUpdate(true).one()
    if (!item) return false
    const about = "Return item " + returnId + ":" + returnItemSeqId + " received for its organization"
    const left = toDecimal(receivableOf(item) ?? 0).subtract(toDecimal(item.receivedQuantity ?? 0))
    const over = left.compare(receivedQuantity) < 0
    const quantity = over ? left : toDecimal(receivedQuantity)
    if (over) ec.logger.warn(`${about}: received ${receivedQuantity}, authorized and not yet received ${left}`)
    if (quantity.compare(0) <= 0) return true
    return ec.resource.script("component://mr-mantle/service/mantle/party/OtherCompany.js").runForOther(() => {
        try {
            call("mantle.order.ReturnServices.receive#ReturnItem", {returnId, returnItemSeqId, receivedQuantity: quantity})
            if (ec.message.messagesString) ec.logger.info(about + ": " + ec.message.messagesString)
            return true
        } catch (error) {
            ec.logger.error(about + " was not recorded: " + error.message)
            return false
        } finally {
            ec.message.clearAll()
        }
    })
}
// The quantity of a person's call, the item locked
function requirePersonReceived(item, receivedQuantity, onShipment) {
    if (!lib.personCall()) return
    const quantity = toDecimal(receivedQuantity)
    if (quantity.compare(0) < 0) denied("QUANTITY_INVALID", "The quantity received cannot be below zero")
    if (onShipment && unrecordedReceipt(item.returnId, item.returnItemSeqId, quantity).compare(quantity) < 0)
        denied("QUANTITY_EXCEEDS_RECEIVED", "The receipts of return item " + item.returnItemSeqId + " have less than that left to record")
    const total = quantity.add(toDecimal(item.receivedQuantity ?? 0))
    const receivable = receivableOf(item)
    if (receivable != null && total.compare(receivable) > 0)
        denied("QUANTITY_EXCEEDS_RETURNED", "Return item " + item.returnItemSeqId + " is a return of " + receivable)
}

// Who adds, changes or removes a line of an open customer return, noted as an author of it beside who entered it: an author
// does not decide the return's exception (ReturnPolicies.js answerKind). Every service that writes a line calls it.
function noteLineAuthor(returnId) {
    const header = one(HEADER, {returnId})
    if (header && customerSideOf(header) && ["ReturnCreated", "ReturnRequested"].includes(header.statusId))
        ec.resource.script("component://mr-mantle/service/mantle/approval/Approvals.js").contribute(HEADER, returnId)
}

// How many a person returns of a line: above zero for a new item, none below zero for a changed one.
function requirePersonQuantity(returnQuantity, isNew = false) {
    lib.requirePersonQuantity({returnQuantity})
    if (isNew && lib.personCall() && toDecimal(returnQuantity ?? 0).isZero())
        denied("QUANTITY_INVALID", "Give a return quantity above zero")
}

// ===== a return item's price given by a person (add#OrderItemToReturn, update#ReturnItem) =====
// At most what was billed for one of a product line (before it is billed, the line's unit amount), and for a charge line its
// billed amount in all, less what other returns take of it: what the item credits, as a settlement caps it (ReturnSettlement.js).
// None given is the line's own.
// Only a line billed below zero (a discount) is returned below zero, by its price or its amount.
// line: the order line and calculate#OrderItemReturnable's isProductItemType, invoiceQuantity (in stock units), invoiceTotal and
// returnedTotal (of the other returns).
// A price is for one of the line's unit, a box of a line ordered by the box (LineUnits.js).
function requireBilledSign(line, amount) {
    if (amount != null && toDecimal(amount).compare(0) < 0 && toDecimal(line.invoiceTotal ?? 0).compare(0) >= 0)
        denied("PRICE_INVALID", "The price or amount of a return cannot be below zero")
}
function priceOf(line, returnPrice, returnQuantity) {
    requireBilledSign(line, returnPrice)
    const none = returnPrice == null || toDecimal(returnPrice).isZero()
    if (!line.isProductItemType) {
        const left = toDecimal(line.invoiceTotal ?? 0).subtract(toDecimal(line.returnedTotal ?? 0))
        if (!none && toDecimal(returnPrice).multiply(toDecimal(returnQuantity ?? 1)).compare(left) > 0)
            denied("PRICE_ABOVE_BILLED", "The amount is more than was billed for this line, less what other returns take of it")
        return returnPrice
    }
    const units = ec.resource.script("component://mr-mantle/service/mantle/order/LineUnits.js").of(line.orderItem)
    const quantity = units.line(line.invoiceQuantity ?? 0),
        unit = toDecimal(line.orderItem.unitAmount ?? 0),
        total = toDecimal(line.invoiceTotal ?? 0)
    // billed at the line's price to the cent, as a part of a box is, it was billed at that price
    const {currencyUomId} = one("mantle.order.OrderHeader", {orderId: line.orderItem.orderId}) || {}
    const atPrice = quantity.isZero() || ec.l10n.roundCurrency(unit.multiply(quantity), currencyUomId || null).eq(total)
    const billed = atPrice ? unit : total.divide(quantity).setScale(6, "HALF_UP")
    if (none) return unit.compare(billed) > 0 ? billed : unit
    if (toDecimal(returnPrice).compare(billed) > 0) denied("PRICE_ABOVE_BILLED", "The return price is more than was billed for one")
    return returnPrice
}
// A changed price, and a charge line's amount in all when only its quantity is raised (a product's quantity has
// update#ReturnItem's own check).
function requirePersonPrice(item, returnPrice, returnQuantity) {
    if (!lib.personCall()) return
    const repriced = returnPrice != null && !toDecimal(returnPrice).eq(toDecimal(item.returnPrice ?? 0))
    const raised = returnQuantity != null && toDecimal(returnQuantity).compare(toDecimal(item.returnQuantity ?? 0)) > 0
    if (!repriced && !raised) return
    const open = ["ReturnCreated", "ReturnRequested"].includes(item.statusId)
    if (repriced && (item.responseDate || !(open || authorizes(one(HEADER, {returnId: item.returnId})))))
        denied("RETURN_NOT_OPEN", "Return " + item.returnId + " is authorized; its prices no longer change")
    const {orderId, orderItemSeqId} = item
    const orderItem = orderId ? one("mantle.order.OrderItem", {orderId, orderItemSeqId}) : null
    if (!orderItem) {
        if (repriced) denied("PRICE_ABOVE_BILLED", "A return item of no order line keeps its price")
        return
    }
    const returnable = lib.call("mantle.order.ReturnServices.calculate#OrderItemReturnable", {
        orderId,
        orderItemSeqId,
        exceptReturnId: item.returnId,
        exceptReturnItemSeqId: item.returnItemSeqId
    })
    if (!repriced && returnable.isProductItemType) return
    priceOf(Object.assign({}, returnable, {orderItem}), returnPrice ?? item.returnPrice, returnQuantity ?? item.returnQuantity)
}

const operations = {update}
;({
    execute: (op, parameters) => {
        if (!operations[op]) throw new Error("Unknown return header operation " + op)
        return operations[op](parameters)
    },
    requirePersonFromOrder,
    requirePersonQuantity,
    requirePersonContacts,
    requireOwnRecords,
    requirePersonStatus,
    requirePersonWrite,
    requirePersonWriteOf,
    requirePersonReceiptOf,
    requirePersonReceived,
    unrecordedReceipt,
    receivableOf,
    awaitedOf,
    receiveForOther,
    noteLineAuthor,
    priceOf,
    requireBilledSign,
    requirePersonPrice,
    authorizes
})
