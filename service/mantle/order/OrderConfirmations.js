// A sales order's confirmation as placed (design-customer-service §4 OrderDetail; impl-customer-service §2, §4, P3, F29, F55;
// OrderConfirmationServices.xml). Sales orders have no commercial revision (F55), so the version a customer was sent is a stored
// PDF, the order's OrderContent of type OctOrderConfirmation. The rules of a placed order (an organization with
// orderConfirmationOnPlace, off by default, and the storeless confirmation) store the order as it is, and again when it is placed or
// approved with other content than the newest stored one tells (OrderNotices.js contentDigest), as after a change during a hold.
// store#OrderConfirmation of an order with none stored renders it as placed: its lines read back from the audit log as of the placed
// time (product, quantity and unit price are audit-logged on create and update). A resend attaches the order as it is: the newest
// stored PDF while that tells it, else a new one (of an order cancelled or rejected, the newest stored one as it is). It goes to a
// checked recipient
// (an email of the order's customer or of a current contact or employee of it) as a mail client draft of an account the user may
// send from, through send#EmailDraft, filed on the order, and is recorded as an OrderEmailMessage naming the recipient's party
// and the stored content it sent; the message keeps the address and its result. The same operation key answers the first result.
// Each service checks SUPPORT_CASE_EDIT, ORDER_APPROVE or SALES_ORDER_APPROVE (a sales order's approver) and the order's selling
// organization (get#PartyOrganizationInfo).
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const facilityScope = ec.resource.script("component://mr-mantle/service/mantle/facility/FacilityScope.js")
const {find, one, rows, call, denied, access, ms} = lib

const ORDER = "mantle.order.OrderHeader",
    PART = "mantle.order.OrderPart",
    ITEM = "mantle.order.OrderItem",
    CONTENT = "mantle.order.OrderContent",
    EMAIL = "mantle.order.OrderEmailMessage"
const contentType = "OctOrderConfirmation"
const orderFacts = () => ec.resource.script("component://mr-mantle/service/mantle/order/OrderFacts.js")
const notices = () => ec.resource.script("component://mr-mantle/service/mantle/order/OrderNotices.js")
const permissions = ["SUPPORT_CASE_EDIT", "ORDER_APPROVE", "SALES_ORDER_APPROVE"]
// who reads the print's prices and total (§2: an amount the user may not read is not in the answer)
const amountPermissions = ["PRICE_VIEW", "ACCOUNTING_VIEW", "ORDER_APPROVE", "SALES_ORDER_APPROVE"]
const contactRelationships = ["PrtContact", "PrtEmployee", "PrtRepresentative"]
const emailPattern = /^[^\s<>@,;]+@[^\s<>@,;]+\.[^\s<>@,;]+$/

const {blank, statusText} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const partyName = partyId => (partyId ? lib.partyNames([partyId])[partyId] || partyId : "")
const isInternal = partyId => !!partyId && !!one("mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"})
const quantityText = value => (value == null ? "" : ec.l10n.format(toDecimal(value), "#,##0.###"))
const escapeHtml = text =>
    String(text ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")

function requirePermission() {
    if (!permissions.some(permission => access.has(permission)))
        denied("PERMISSION_DENIED", permissions.join(" or ") + " is required")
}
const partsOf = orderId =>
    rows(PART, {orderId}).sort((a, b) => String(a.orderPartSeqId).localeCompare(String(b.orderPartSeqId)))
// A sales order of one of the user's organizations: every part sold by an internal organization to an outside party. A
// missing order, a purchase order and another organization's are refused alike (RECORD_UNAVAILABLE).
function salesOrder(orderId, lock = false, scoped = true) {
    const unavailable = () => denied("RECORD_UNAVAILABLE", "Order " + (orderId || "") + " is not available")
    // A confirmation's order ID becomes one path segment and part of the PDF filename.
    if (blank(orderId) || /[\\/%?#]/.test(orderId) || [".", ".."].includes(String(orderId))) unavailable()
    const order = lock ? find(ORDER, {orderId}).forUpdate(true).one() : one(ORDER, {orderId})
    const parts = order ? partsOf(orderId) : []
    if (!parts.length || !parts.every(part => isInternal(part.vendorPartyId) && !isInternal(part.customerPartyId))) unavailable()
    const organizationPartyId = parts[0].vendorPartyId
    if (scoped) {
        const userScope = facilityScope.scope()
        if (!parts.every(part => facilityScope.owns(userScope, part.vendorPartyId))) unavailable()
    }
    const customerPartyIds = Array.from(new Set(parts.map(part => part.customerPartyId).filter(Boolean)))
    return {order, parts, orderId: String(orderId), organizationPartyId, customerPartyIds, scoped}
}

// ===== the order as placed =====
// A field's value at a time: the new value of its last logged change at or before the time (a field logged on create has
// one from the line's create), else the old value of its first change after the time, else the value now.
function valueAt(logs, field, secondary, at, current) {
    const ofField = logs.filter(row => row.changedFieldName === field && row.pkSecondaryValue === secondary)
    const before = ofField.filter(row => ms(row.changedDate) <= at).pop()
    if (before) return before.newValueText
    const change = ofField.find(row => ms(row.changedDate) > at)
    return change ? change.oldValueText : current
}
// The order's lines as they were when it was placed: a line logged as created after the placed time is left out, and each
// logged field takes its value then. A deleted line is not in the audit log, so an order whose lines may have been deleted
// since it was placed is refused (ORDER_CHANGED_SINCE_PLACED) rather than printed without them: a store order with a line
// created after placement (Mantle's handle#OrderMajorChange deletes and recreates a placed store order's promotion,
// shipping and tax lines on any change), or a line number created again after placement.
function linesAsPlaced(so) {
    const placedAt = ms(so.order.placedDate)
    const fields = ["productId", "quantity", "unitAmount", "requiredByDate"]
    const logs = Array.from(
        find("moqui.entity.EntityAuditLog")
            .condition("changedEntityName", ITEM)
            .condition("pkPrimaryValue", so.orderId)
            .condition("changedFieldName", "in", fields)
            .orderBy("changedDate")
            .list()
    )
    const creates = logs.filter(row => row.changedFieldName === "quantity" && row.oldValueText == null)
    const createdAfter = creates.filter(row => ms(row.changedDate) > placedAt)
    if (
        createdAfter.length &&
        (so.order.productStoreId ||
            createdAfter.some(late => creates.some(row => row.pkSecondaryValue === late.pkSecondaryValue && row !== late)))
    )
        denied(
            "ORDER_CHANGED_SINCE_PLACED",
            "Order " + so.orderId + "'s lines were changed after it was placed, so its confirmation as placed cannot be rebuilt"
        )
    const lines = []
    for (const item of rows(ITEM, {orderId: so.orderId}).sort((a, b) =>
        String(a.orderItemSeqId).localeCompare(String(b.orderItemSeqId))
    )) {
        if (createdAfter.some(row => row.pkSecondaryValue === item.orderItemSeqId)) continue
        const at = field => valueAt(logs, field, item.orderItemSeqId, placedAt, item[field])
        const decimal = value => (value == null || value === "" ? toDecimal(0) : toDecimal(value))
        lines.push({
            orderItemSeqId: item.orderItemSeqId,
            orderPartSeqId: item.orderPartSeqId,
            productId: at("productId"),
            itemDescription: item.itemDescription || "",
            quantity: decimal(at("quantity")),
            unitAmount: decimal(at("unitAmount")),
            quantityUomId: item.quantityUomId,
            requiredByDate: at("requiredByDate")
        })
    }
    return lines
}
// The order's lines as they are now, without those cancelled whole.
const linesNow = so =>
    rows(ITEM, {orderId: so.orderId})
        .filter(item => !orderFacts().cancelledWhole(item))
        .sort((a, b) => String(a.orderItemSeqId).localeCompare(String(b.orderItemSeqId)))
        .map(item => ({
            orderItemSeqId: item.orderItemSeqId,
            orderPartSeqId: item.orderPartSeqId,
            productId: item.productId,
            itemDescription: item.itemDescription || "",
            quantity: toDecimal(item.quantity ?? 0),
            unitAmount: toDecimal(item.unitAmount ?? 0),
            quantityUomId: item.quantityUomId,
            requiredByDate: item.requiredByDate
        }))
// How and when a part is delivered, as it is now.
function deliveryText(part) {
    const day = (label, value) => (value ? ec.l10n.localize(label) + " " + lib.dateText(value) : "")
    const method = part.shipmentMethodEnumId ? one("moqui.basic.Enumeration", {enumId: part.shipmentMethodEnumId}) : null
    return [
        [part.carrierPartyId === "_NA_" ? "" : partyName(part.carrierPartyId), method?.description].filter(Boolean).join(" "),
        day("ship after", part.shipAfterDate),
        day("ship by", part.shipBeforeDate),
        day("estimated ship date", part.estimatedShipDate),
        day("estimated delivery", part.estimatedDeliveryDate)
    ]
        .filter(Boolean)
        .join(", ")
}
// The confirmation's print: the order as placed, or with asNow as it is now, changedDate when it replaces one stored before: its
// HTML, a hash of it and the file name. With copy it is no confirmation: the order with its status and when it was printed. Of an
// order in several parts the lines stand under the part they are in, each with its own address, delivery and customer's reference.
function printOf(so, {asNow = false, changedDate = null, copy = false} = {}) {
    if (!so.order.placedDate) denied("ORDER_NOT_PLACED", "Order " + so.orderId + " has not been placed")
    const currencyUomId = so.order.currencyUomId
    let total = toDecimal(0)
    const lines = (asNow ? linesNow(so) : linesAsPlaced(so)).map(line => {
        const product = line.productId ? one("mantle.product.Product", {productId: line.productId}) : null
        const productText = product
            ? [product.pseudoId || product.productId, product.productName].filter(Boolean).join(" · ")
            : line.itemDescription
        const amount = ec.l10n.roundCurrency(line.quantity.multiply(line.unitAmount), currencyUomId)
        total = total.add(amount)
        const uom = line.quantityUomId ? one("moqui.basic.Uom", {uomId: line.quantityUomId}) : null
        return {
            orderPartSeqId: line.orderPartSeqId,
            seq: line.orderItemSeqId,
            productText,
            description: product && line.itemDescription !== product.productName ? line.itemDescription : "",
            quantityText: quantityText(line.quantity),
            unitText: uom?.abbreviation || line.quantityUomId || "",
            priceText: ec.l10n.formatCurrency(line.unitAmount, currencyUomId),
            amountText: ec.l10n.formatCurrency(amount, currencyUomId),
            requiredText: line.requiredByDate ? lib.dateText(line.requiredByDate) : ""
        }
    })
    const several = so.parts.length > 1
    const shipToText = contactMechId => {
        const shipTo = contactMechId ? one("mantle.party.contact.PostalAddress", {contactMechId}) : null
        return shipTo
            ? [shipTo.toName, shipTo.address1, shipTo.address2, [shipTo.city, shipTo.postalCode].filter(Boolean).join(" ")]
                  .filter(Boolean)
                  .join(", ")
            : ""
    }
    const groups = so.parts
        .map((part, index) => ({
            titleText: several
                ? ec.resource.expand("Part ${number} of ${count}", "", {number: index + 1, count: so.parts.length})
                : "",
            shipToText: shipToText(part.postalContactMechId),
            deliveryText: asNow ? deliveryText(part) : "",
            customerReference: part.otherPartyOrderId || "",
            lines: lines.filter(line => !several || line.orderPartSeqId === part.orderPartSeqId)
        }))
        .filter(group => !several || group.lines.length)
    const only = several ? {shipToText: "", deliveryText: "", customerReference: ""} : groups[0]
    const printHtml = ec.resource.template("component://mr-mantle/template/order/OrderConfirmation.print.html.fancy", {
        orderId: so.orderId,
        titleText: ec.l10n.localize(copy ? "Order" : "Order confirmation"),
        copyText: copy ? lib.dateText(ec.user.nowTimestamp) : "",
        statusText: copy ? statusText(so.order.statusId) : "",
        orderName: so.order.orderName || "",
        organizationName: partyName(so.organizationPartyId),
        customerName: so.customerPartyIds.map(partyName).join(", "),
        customerReference: only.customerReference,
        placedText: lib.dateText(so.order.placedDate),
        changedText: lib.dateText(changedDate),
        deliveryText: only.deliveryText,
        shipToText: only.shipToText,
        currencyText: currencyUomId || "",
        totalText: ec.l10n.formatCurrency(ec.l10n.roundCurrency(total, currencyUomId), currencyUomId),
        groups
    })
    return {
        printHtml,
        placedDate: so.order.placedDate,
        contentHash: ec.user.singleUseCodeHash(printHtml),
        fileName: (copy ? "Order-" : "OrderConfirmation-") + so.orderId + ".pdf"
    }
}
// A copy of the order as it is now, for its page (OrderRecords.js printOf, which has checked who asks): {printHtml, fileName}.
function printNow(orderId) {
    const order = one(ORDER, {orderId})
    const parts = partsOf(orderId)
    const customerPartyIds = Array.from(new Set(parts.map(part => part.customerPartyId).filter(Boolean)))
    const so = {order, parts, orderId: String(orderId), organizationPartyId: parts[0]?.vendorPartyId, customerPartyIds}
    const {printHtml, fileName} = printOf(so, {asNow: true, copy: true})
    return {printHtml, fileName}
}

// ===== the stored confirmation =====
// The order's files of the type, oldest first.
const versionsOf = orderId =>
    rows(CONTENT, {orderId, orderContentTypeEnumId: contentType}).sort((a, b) => ms(a.contentDate) - ms(b.contentDate))
// The order's confirmation, or null: the newest file of the type that storeVersion generated for this order and that is still as it
// was stored. The customer's page and download, staff's, the delivery ledger and a manual resend all read it here.
function storedOf(orderId) {
    return (
        versionsOf(orderId)
            .reverse()
            .find(row => {
                if (generated(orderId, String(row.contentLocation)) && unchanged(row)) return true
                ec.logger.warn("File " + row.orderContentId + " of order " + orderId + " is not its confirmation as it was stored, so it is left out")
                return false
            }) || null
    )
}
function generated(orderId, location) {
    const prefix = "dbresource://mantle/content/order-confirmation/" + orderId + "/"
    const key = location.slice(prefix.length).split("/")[0]
    return /^[A-Za-z0-9]{1,24}$/.test(key) && location === prefix + key + "/OrderConfirmation-" + orderId + ".pdf"
}
// one stored before its hash was kept has none to compare
function unchanged(content) {
    if (!content.contentHash) return true
    const file = ec.resource.getLocationReference(content.contentLocation)
    return file.getExists() && ec.resource.digest(content.contentLocation, "sha256") === content.contentHash
}
// The order's stored confirmation: the newest one, else the order as placed.
const storeOf = so => storeVersion(so, {}, stored => !!stored)
// The stored confirmation of the order as it is now: the newest one while the order's content is what it tells, else a new one.
function storeNow(so) {
    const contentDigest = notices().contentDigest(so.orderId)
    const changedDate = storedOf(so.orderId) ? ec.user.nowTimestamp : null
    return storeVersion(so, {asNow: true, changedDate, contentDigest}, stored => stored?.contentDigest === contentDigest)
}
// The newest stored confirmation when it holds, else one printed and stored. The render (a PDF) runs before the order's lock,
// which is taken only to check again and store, so a slow render never holds up the order's next change (an approval right after
// placement); a render that loses the race is dropped.
function storeVersion(so, print, holds) {
    const existing = storedOf(so.orderId)
    if (holds(existing)) return {content: existing, stored: false}
    const printed = printOf(so, print)
    const pdf = ec.resource.xslFoTransform(printed.printHtml, null, null, "application/pdf")
    salesOrder(so.orderId, true, so.scoped)
    const again = storedOf(so.orderId)
    if (holds(again)) return {content: again, stored: false}
    const key = lib
        .hash([printed.contentHash, versionsOf(so.orderId).length])
        .replace(/[^A-Za-z0-9]/g, "")
        .slice(0, 24)
    const location = "dbresource://mantle/content/order-confirmation/" + so.orderId + "/" + key + "/" + printed.fileName
    ec.resource.getLocationReference(location).putBytes(pdf)
    const content = {
        orderId: so.orderId,
        orderContentTypeEnumId: contentType,
        partyId: so.customerPartyIds[0] || null,
        roleTypeId: so.customerPartyIds.length ? "Customer" : null,
        contentLocation: location,
        contentDate: ec.user.nowTimestamp,
        contentDigest: print.contentDigest || null,
        userId: ec.user.userId,
        description:
            "Confirmation of order " +
            so.orderId +
            (print.changedDate
                ? " as changed " + lib.dateText(print.changedDate)
                : " as placed " + lib.dateText(so.order.placedDate))
    }
    // At placement and on a delivery attempt the server stores its own document under the order lock.
    // A manual store or resend uses the caller's ordinary grant.
    const created =
        !so.scoped && ec.artifactExecution.authzDisabled()
            ? ec.service
                  .sync()
                  .name("create#" + CONTENT)
                  .parameters(content)
                  .disableAuthz()
                  .throwOnError(true)
                  .call()
            : call("create#" + CONTENT, content)
    const orderContentId = created.orderContentId
    return {content: one(CONTENT, {orderContentId}), stored: true}
}
function contentResult(so, stored) {
    return {
        orderId: so.orderId,
        orderContentId: stored.content.orderContentId,
        contentLocation: stored.content.contentLocation,
        stored: stored.stored,
        placedDate: so.order.placedDate
    }
}

// ===== recipients =====
// The addresses a confirmation may go to: the current emails of the order's customers and of their current contacts and
// employees, lower case, each with its party; without those of an employee that the user is not shown (PersonPrivacy.js).
function allowedRecipients(customerPartyIds) {
    const partyIds = new Set(customerPartyIds)
    for (const customerPartyId of customerPartyIds)
        for (const row of rows("mantle.party.PartyRelationship", {toPartyId: customerPartyId}))
            if (contactRelationships.includes(row.relationshipTypeEnumId) && lib.active(row)) partyIds.add(row.fromPartyId)
    const {shown} = ec.resource.script("component://mr-mantle/service/mantle/party/PersonPrivacy.js").contactPrivacy(partyIds)
    const allowed = new Map()
    for (const partyId of partyIds) {
        const mechIds = shown(rows("mantle.party.contact.PartyContactMech", {partyId}).filter(row => lib.active(row))).map(
            row => row.contactMechId
        )
        if (!mechIds.length) continue
        for (const mech of find("mantle.party.contact.ContactMech")
            .condition("contactMechId", "in", mechIds)
            .condition("contactMechTypeEnumId", "CmtEmailAddress")
            .list()) {
            const address = String(mech.infoString || "")
                .trim()
                .toLowerCase()
            if (address && !allowed.has(address)) allowed.set(address, partyId)
        }
    }
    return allowed
}
// The account the user sends from: the one named (which they may send from), else their first account of the selling
// organization they may send from, else their first one; none is refused.
function senderAccount(emailAccountId, organizationPartyId) {
    const access = lib.call("org.moqui.mail.EmailClientServices.get#EmailAccountAccess")
    const sendable = Array.from(access.accountList || []).filter(account => account.canSend)
    const account = !blank(emailAccountId)
        ? sendable.find(row => row.emailAccountId === emailAccountId)
        : sendable.find(row => row.ownerPartyId === organizationPartyId) || sendable[0]
    if (!account)
        denied(
            "SEND_ACCOUNT_REQUIRED",
            blank(emailAccountId) ? "You have no mail account to send from" : "You may not send from " + emailAccountId
        )
    return account
}

// The addresses a person gives for an email to customers: each one of theirs or of their contacts, or one of others.
const addressList = addresses =>
    addresses
        .flatMap(address => String(address || "").split(","))
        .map(address => address.trim().toLowerCase())
        .filter(Boolean)
function requireCustomerAddresses(customerPartyIds, addresses, others = [], whose = "the") {
    const given = addressList(addresses)
    if (!given.length) return
    const allowed = allowedRecipients(customerPartyIds)
    for (const address of given)
        if (!allowed.has(address) && !others.includes(address))
            denied("RECIPIENT_UNCHECKED", address + " is not an address of " + whose + " customer or of its contacts")
}
// for a store's email of orders: their customers' and contacts', or the orders' checkouts'
function requireAddresses(orderIds, toAddresses) {
    if (!addressList([toAddresses]).length) return
    const parts = orderIds.flatMap(orderId => rows("mantle.order.OrderPart", {orderId}))
    const checkouts = orderIds.map(orderId => String(one("mantle.order.StoreCheckout", {orderId})?.contactEmail || "").toLowerCase())
    const customerPartyIds = [...new Set(parts.map(part => part.customerPartyId).filter(Boolean))]
    requireCustomerAddresses(customerPartyIds, [toAddresses], checkouts, "the order's")
}
// send#OrderStoreEmail's check for a person's call (Order Detail's Email): the order's edit permission in its organization, and
// the addresses given. The rules that send on a status pass: after the commit they run as whoever changed it (a customer who
// placed their order), with the entity's own service beneath.
const sentByPerson = () => lib.personCall() && !lib.ruleBeneath()
function requirePersonSend(orderId, toAddresses) {
    if (!sentByPerson()) return
    ec.resource.script("component://mr-mantle/service/mantle/order/OrderNotes.js").requirePersonEdit(orderId)
    requireAddresses([orderId], toAddresses)
}
// send#ShipmentStoreEmail's (Shipment Detail's Email): a warehouse permission and a shipment of the user's organizations, and
// the addresses given, of the customers of its orders
function requirePersonShipmentSend(shipmentId, toAddresses) {
    if (!sentByPerson()) return
    ec.resource.script("component://mr-mantle/service/mantle/shipment/ShipmentRecords.js").requirePersonWork(shipmentId)
    const orderIds = rows("mantle.shipment.ShipmentItemSource", {shipmentId}).map(row => row.orderId)
    requireAddresses([...new Set(orderIds.filter(Boolean))], toAddresses)
}

// ===== services =====
// get#OrderConfirmationPrint: the confirmation as placed, rendered (not stored).
function print(p) {
    requirePermission()
    if (!amountPermissions.some(permission => access.has(permission)))
        denied("PERMISSION_DENIED", amountPermissions.join(" or ") + " is required to read the confirmation's amounts")
    const so = salesOrder(p.orderId)
    return Object.assign({orderId: so.orderId}, printOf(so))
}
// store#OrderConfirmation: the newest stored confirmation, one as placed made for an order with none.
function store(p) {
    requirePermission()
    const so = salesOrder(p.orderId)
    return contentResult(so, storeOf(so))
}
// resend#OrderConfirmation: the confirmation of the order as it is to a checked recipient; one cancelled or rejected has nothing left
// to tell, so what was stored of it goes.
function resend(p) {
    requirePermission()
    const so = salesOrder(p.orderId)
    const recipient = String(p.toAddress || "")
        .trim()
        .toLowerCase()
    if (!recipient) denied("RECIPIENT_REQUIRED", "Give the address to send the confirmation to")
    const request = {orderId: so.orderId, recipient, emailAccountId: p.emailAccountId || null, note: p.note || null}
    const operation = lib.operation(p, "OrderConfirmationResend", so.organizationPartyId, request)
    if (operation.old) return lib.previous(operation)
    if (!emailPattern.test(recipient)) denied("RECIPIENT_INVALID", recipient + " is not an email address")
    const allowed = allowedRecipients(so.customerPartyIds)
    if (!allowed.has(recipient))
        denied(
            "RECIPIENT_UNCHECKED",
            recipient + " is not an address of " + so.customerPartyIds.map(partyName).join(", ") + " or of its contacts"
        )
    if (!so.order.placedDate) denied("ORDER_NOT_PLACED", "Order " + so.orderId + " has not been placed")
    const account = senderAccount(p.emailAccountId, so.organizationPartyId)
    const stored = ["OrderCancelled", "OrderRejected"].includes(so.order.statusId) ? storeOf(so) : storeNow(so)
    const content = stored.content
    const fileName = "OrderConfirmation-" + so.orderId + ".pdf"
    const organizationName = partyName(so.organizationPartyId)
    const body =
        (p.note ? "<p>" + escapeHtml(p.note).replace(/\n/g, "<br>") + "</p>" : "") +
        "<p>" +
        escapeHtml(
            ec.l10n.localize("Attached is the confirmation of your order") +
                " " +
                so.orderId +
                ", " +
                ec.l10n.localize("placed on") +
                " " +
                lib.dateText(so.order.placedDate) +
                "."
        ) +
        "</p>"
    // the draft in the user's account with the stored PDF (a file of the order, not of the account: authorization off), then
    // the mail client's send, filed on the order once it is sent
    const draft = ec.service
        .sync()
        .name("org.moqui.mail.EmailClientServices.save#Draft")
        .parameters({
            emailAccountId: account.emailAccountId,
            toAddresses: recipient,
            subject: p.subject || ec.l10n.localize("Your order") + " " + so.orderId + " · " + organizationName,
            body,
            attachmentList: [{attachmentLocation: content.contentLocation, fileName, contentType: "application/pdf"}]
        })
        .disableAuthz()
        .throwOnError(true)
        .call()
    const sent = lib.call("mantle.party.CommunicationServices.send#EmailDraft", {
        emailMessageId: draft.emailMessageId,
        recordEntityName: ORDER,
        recordId: so.orderId
    })
    call("create#" + EMAIL, {
        orderId: so.orderId,
        emailMessageId: draft.emailMessageId,
        partyId: allowed.get(recipient),
        roleTypeId: allowed.get(recipient) && so.customerPartyIds.includes(allowed.get(recipient)) ? "Customer" : null,
        orderContentId: content.orderContentId
    })
    const result = Object.assign(contentResult(so, stored), {
        emailMessageId: draft.emailMessageId,
        recipient,
        recipientPartyId: allowed.get(recipient),
        emailAccountId: account.emailAccountId,
        statusId: sent.statusId || null,
        status: sent.sent ? "sent" : sent.sendError ? "failed" : "queued"
    })
    lib.complete(operation, "moqui.basic.email.EmailMessage", draft.emailMessageId, result)
    return Object.assign(result, {alreadyApplied: false})
}

// store#PlacedOrderConfirmation: at placement (the OrderPlacedStoreConfirmation rule), for an organization that turned
// orderConfirmationOnPlace on; no user checks, never failing.
function storeOnPlace(p) {
    try {
        const order = one(ORDER, {orderId: p.orderId})
        const part = order?.placedDate ? rows(PART, {orderId: p.orderId})[0] : null
        if (!part || !isInternal(part.vendorPartyId) || isInternal(part.customerPartyId)) return {stored: false}
        const sales = ec.resource.script("component://mr-mantle/service/mantle/order/SalesApprovals.js")
        if (!sales.switchOn(part.vendorPartyId, "orderConfirmationOnPlace")) return {stored: false}
        const out = storeNow(salesOrder(p.orderId, false, false))
        return {orderContentId: out.content.orderContentId, stored: out.stored}
    } catch (error) {
        ec.logger.error("Order " + p.orderId + "'s confirmation was not stored at placement: " + error.message)
        ec.message.clearErrors()
        return {stored: false}
    }
}

// cancel#FailedConfirmationSend: a resend whose send failed is cancelled, not left editable in the shared mailbox's Outbox. As
// the system: the OrderConfirmationSendFailed rule calls it for any failed send, as whoever sent it.
const cancelFailed = p => ec.artifactExecution.runAsSystem(() => cancelFailedSend(p))
function cancelFailedSend(p) {
    const sends = find(EMAIL, {emailMessageId: p.emailMessageId}).condition("orderContentId", "is-not-null", null).count()
    if (!sends) return {cancelled: false}
    const message = find("moqui.basic.email.EmailMessage", {emailMessageId: p.emailMessageId}).forUpdate(true).one()
    if (!message || message.statusId !== "ES_READY" || !message.sendError) return {cancelled: false}
    message.set("statusId", "ES_CANCELLED")
    message.update()
    ec.logger.warn("Order confirmation message " + p.emailMessageId + " was not sent and is cancelled: " + message.sendError)
    return {cancelled: true}
}

const operations = {print, store, resend, storeOnPlace, cancelFailed}
;({
    allowedRecipients,
    printNow,
    storedOf,
    versionsOf,
    // P10: the order-change confirmation's sender (OrderChanges.js confirm)
    senderAccount,
    requirePersonSend,
    requirePersonShipmentSend,
    requireCustomerAddresses,
    // Sales P11: the storeless confirmation's build (SalesOrders.js), after its own order checks: the stored confirmation of the
    // order as it is, with no user check (the delivery ledger's attempt runs as the system)
    storeAsSystem: orderId => {
        const stored = storeNow(salesOrder(orderId, false, false))
        return {
            orderContentId: stored.content.orderContentId,
            contentLocation: stored.content.contentLocation,
            contentDigest: stored.content.contentDigest,
            stored: stored.stored
        }
    },
    execute: (op, parameters) => {
        if (!operations[op]) throw new Error("Unknown order confirmation operation " + op)
        return operations[op](parameters)
    }
})
