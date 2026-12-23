// What is told of an order by itself, each once: the storeless confirmation (SalesOrders.js send#OrderConfirmation) and its stored
// document (OrderConfirmations.js), the store's emails (send#OrderStoreEmail), the EDI acknowledgment (edi/X12.js) and the high
// priority notice (notify#OrderHighPriority). Their rules run each time an order becomes Placed or Approved, which the release of a
// hold makes it again, so each keeps the digest of the order's content with what it sent (contentDigest) and goes out again only
// when the content is not what the last one that went told, or none went. What a person sends again always goes.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const orderFacts = ec.resource.script("component://mr-mantle/service/mantle/order/OrderFacts.js")
const {find, one, rows, ms} = lib
const {rowsIn} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")

const ORDER = "mantle.order.OrderHeader",
    DELIVERY = "mantle.party.MessageDelivery",
    EMAIL = "mantle.order.OrderEmailMessage",
    MESSAGE = "moqui.basic.email.EmailMessage",
    NOTICE = "moqui.security.user.NotificationMessage"
const sentStatuses = ["ES_SENT", "ES_RECEIVED", "ES_VIEWED"]
const unsentOutcomes = ["retryable", "permanent"]
// a delivery that is on its way, went or may have gone; one failed or suppressed told nobody
const toldDeliveries = ["MdsQueued", "MdsSending", "MdsRetry", "MdsSent", "MdsUncertain"]

const amount = value =>
    value == null || value === ""
        ? ""
        : String(value)
              .replace(/(\.\d*?)0+$/, "$1")
              .replace(/\.$/, "")
const texts = list => list.map(row => JSON.stringify(row)).sort()
const addressFields = [
    "toName",
    "attnName",
    "address1",
    "unitNumber",
    "address2",
    "city",
    "stateProvinceGeoId",
    "postalCode",
    "postalCodeExt",
    "countryGeoId"
]

// A digest of what an order tells its customer, in its confirmation (OrderConfirmations.js printOf) and in the store's email
// (mr-marble OrderPlacedBody.html.fancy): its name, each part's lines with their prices, the customer's own number for it, where, how
// and when it is delivered with the instructions and the gift message, and the total. The revision, the statuses and the numbers of
// the parts and lines are not in it, nor is what was cancelled whole.
function contentDigest(orderId) {
    const {order, parts, items} = orderFacts.factsOf(orderId)
    const lines = part =>
        items
            .filter(item => item.orderPartSeqId === part.orderPartSeqId && !orderFacts.cancelledWhole(item))
            .map(item => [
                item.itemTypeEnumId,
                item.productId,
                item.itemDescription,
                amount(item.quantity),
                item.quantityUomId,
                amount(item.unitAmount),
                ms(item.requiredByDate)
            ])
    const shipTo = part => {
        const address = part.postalContactMechId
            ? one("mantle.party.contact.PostalAddress", {contactMechId: part.postalContactMechId})
            : null
        return address && addressFields.map(field => address[field] || "")
    }
    const phone = part => {
        const {telecomContactMechId: contactMechId} = part
        const number = contactMechId ? one("mantle.party.contact.TelecomNumber", {contactMechId}) : null
        return number && ["countryCode", "areaCode", "contactNumber"].map(field => number[field] || "")
    }
    return lib.hash([
        texts(
            orderFacts
                .movedParts(parts)
                .map(part => [
                    texts(lines(part)),
                    shipTo(part),
                    phone(part),
                    ...["otherPartyOrderId", "shippingInstructions", "giftMessage"].map(field => part[field] || ""),
                    part.carrierPartyId,
                    part.shipmentMethodEnumId,
                    ...["shipAfterDate", "shipBeforeDate", "estimatedShipDate", "estimatedDeliveryDate"].map(field =>
                        ms(part[field])
                    )
                ])
        ),
        order.orderName || "",
        amount(order.grandTotal),
        order.currencyUomId
    ])
}

// The emails of an order, oldest first: each with its message, and whether it went or may have (true), or did not (false).
function emailsOf(orderId) {
    const links = rows(EMAIL, {orderId}).sort((a, b) => ms(a.lastUpdatedStamp) - ms(b.lastUpdatedStamp))
    const messages = new Map(
        rowsIn(
            MESSAGE,
            "emailMessageId",
            links.map(row => row.emailMessageId)
        ).map(row => [row.emailMessageId, row])
    )
    return links
        .filter(link => messages.has(link.emailMessageId))
        .map(link => {
            const message = messages.get(link.emailMessageId)
            const waits =
                message.statusId === "ES_READY" &&
                !unsentOutcomes.includes(message.sendOutcome) &&
                message.sendSettlement !== "notDelivered"
            return {link, message, told: sentStatuses.includes(message.statusId) || waits}
        })
}
// Whether the store's email of a type goes out for an order: {due, contentDigest, sentIds}. One of its emails that did not go and
// waits in the mail queue is cancelled for the new one.
function storeEmail(orderId, emailTypeEnumId) {
    const digest = contentDigest(orderId)
    const emails = emailsOf(orderId).filter(({message}) => message.emailTypeEnumId === emailTypeEnumId)
    const told = emails.filter(email => email.told)
    const last = told[told.length - 1]
    const due = !last || (!!last.link.contentDigest && last.link.contentDigest !== digest)
    if (due)
        for (const {message} of emails.filter(email => !email.told && email.message.statusId === "ES_READY"))
            ec.artifactExecution.runAsSystem(() => message.set("statusId", "ES_CANCELLED").update())
    return {due, contentDigest: digest, sentIds: told.map(({link}) => link.emailMessageId)}
}
// Whether the storeless confirmation goes to a recipient: {due, contentDigest, number}, number the one its delivery takes. What
// they were told last is the last delivery to them or, after it, the stored confirmation a person sent them.
function confirmation(orderId, recipientPartyId, sourceEnumId) {
    const digest = contentDigest(orderId)
    const deliveries = rows(DELIVERY, {recordEntityName: ORDER, recordId: orderId, sourceEnumId})
    const told = deliveries
        .filter(row => row.recipientPartyId === recipientPartyId && toldDeliveries.includes(row.statusId))
        .map(row => ({date: ms(row.createdDate), contentDigest: row.contentDigest}))
    for (const {link, told: went} of emailsOf(orderId).filter(
        ({link}) => link.orderContentId && link.partyId === recipientPartyId
    )) {
        const content = went ? one("mantle.order.OrderContent", {orderContentId: link.orderContentId}) : null
        if (content?.contentDigest) told.push({date: ms(link.lastUpdatedStamp), contentDigest: content.contentDigest})
    }
    const last = told.sort((a, b) => a.date - b.date).pop()
    return {
        due: last?.contentDigest !== digest,
        contentDigest: digest,
        number: Math.max(0, ...deliveries.map(row => numberOf(row.eventKey))) + 1
    }
}
const numberOf = eventKey => Number(/@(\d+)$/.exec(String(eventKey))?.[1] || 0)
// Whether the recipient of a confirmation's delivery was sent one before it, and whether one follows it, which leaves this one
// nothing to tell: {before, after}.
function toldBeside(delivery) {
    const {recordId, sourceEnumId, recipientPartyId} = delivery
    const others = rows(DELIVERY, {recordEntityName: ORDER, recordId, sourceEnumId, recipientPartyId})
    const at = numberOf(delivery.eventKey)
    return {
        before: others.some(row => numberOf(row.eventKey) < at && ["MdsSent", "MdsUncertain"].includes(row.statusId)),
        after: others.some(row => numberOf(row.eventKey) > at && toldDeliveries.includes(row.statusId))
    }
}
// Whether a notice of a topic goes to the staff for an order's part: {due, contentDigest}, by the last one stored of it (a topic
// with persistOnSend), whose message holds its orderPartSeqId and contentDigest.
function staffNotice(topic, orderId, orderPartSeqId) {
    const digest = contentDigest(orderId)
    const last = find(NOTICE, {topic, recordEntityName: ORDER, recordId: orderId})
        .orderBy("-sentDate")
        .list()
        .map(row => lib.json(row.messageJson, {}))
        .find(message => message.orderPartSeqId === orderPartSeqId)
    return {due: last?.contentDigest !== digest, contentDigest: digest}
}

;({contentDigest, storeEmail, confirmation, toldBeside, staffNotice})
