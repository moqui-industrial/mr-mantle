// A new card staff add for the customer of a sales order (SalesOrderServices.xml get#SalesOrderCardOptions, open#SalesOrderCardEntry):
// whose card, at which payment gateway, and what the customer agreed to. The card itself is typed at the gateway
// (mantle/account/CardEntries.js), and is then a payment method like any other of the payer.
//
// - Who: the order's editor (SalesAccess.js requireEditableOrder), while a payment of the part can be added or changed.
// - The payer is the part's customer or bill-to party.
// - The gateway is the one the order's store takes cards through. An order of no store has the organization's one gateway that can take
//   the card; with several, nothing on the order says which one.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const salesAccess = ec.resource.script("component://mr-mantle/service/mantle/sales/SalesAccess.js")
const orderFacts = ec.resource.script("component://mr-mantle/service/mantle/order/OrderFacts.js")
const cardEntries = ec.resource.script("component://mr-mantle/service/mantle/account/CardEntries.js")
const {refusals, payersOf} = ec.resource.script("component://mr-mantle/service/mantle/order/SalesOrderEdits.js")
const {blank, textOrNull: text} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {rows, active, denied} = lib
const L = value => ec.l10n.localize(value)

// The order as its editor sees it, and the part named, else the first: {facts, part, organizationPartyId}.
function editable(p) {
    const {order, organizationPartyId} = salesAccess.requireEditableOrder(salesAccess.scope(), text(p.orderId))
    const facts = orderFacts.factsOf(order.orderId)
    const part = blank(p.orderPartSeqId)
        ? facts.parts[0]
        : facts.parts.find(row => row.orderPartSeqId === String(p.orderPartSeqId))
    if (!part) denied("PART_REQUIRED", "Choose the part of order " + order.orderId)
    return {facts, part, organizationPartyId: part.vendorPartyId || organizationPartyId}
}
// Why no card is added now: the part takes no change, or no payment of the order can be added or changed.
const refusalOf = ({facts, part}) =>
    refusals.part(facts, part) ||
    (facts.payments.some(payment => !refusals.changePayment(facts, payment)) ? null : refusals.addPayment(facts))

const unavailable = reasonText => ({can: {ready: false, code: "NO_GATEWAY", reasonText, adminText: ""}})
// The gateway for a new card of the part, and whether it takes one now (CardEntries.js availability): {paymentGatewayConfigId, can}.
function gatewayFor({facts, part, organizationPartyId}, siteUrl) {
    const {productStoreId, currencyUomId} = facts.order
    const at = paymentGatewayConfigId => ({
        paymentGatewayConfigId,
        can: cardEntries.availability({paymentGatewayConfigId, organizationPartyId, currencyUomId, siteUrl})
    })
    if (productStoreId) {
        const stores = rows("mantle.product.store.ProductStorePaymentGateway", {
            productStoreId,
            paymentInstrumentEnumId: "PiCreditCard"
        })
        return stores.length
            ? at(stores[0].paymentGatewayConfigId)
            : unavailable(L("The order's store has no payment gateway for cards"))
    }
    const enabled = rows("mantle.account.method.PaymentGatewayOrganization", {organizationPartyId})
        .filter(row => row.disabled !== "Y" && active(row))
        .map(row => at(row.paymentGatewayConfigId))
    const ready = enabled.filter(row => row.can.ready)
    if (ready.length === 1) return ready[0]
    if (ready.length) return unavailable(L("This order has no store that says which payment gateway to use"))
    return enabled.length === 1 ? enabled[0] : unavailable(L("There is no payment gateway for cards"))
}
// Where the payer's bills go, which a gateway checks the card's address against.
function billingAddressOf(partyId) {
    const purposes = rows("mantle.party.contact.PartyContactMech", {partyId}).filter(row => active(row))
    const shown = orderFacts.contactIdsOf(partyId)
    const found = purpose =>
        purposes.find(row => row.contactMechPurposeId === purpose && shown.includes(row.contactMechId))?.contactMechId
    return found("PostalBilling") || found("PostalPrimary") || null
}

function options(p) {
    const order = editable(p)
    const {part} = order
    const refused = refusalOf(order)
    const can = refused
        ? {ready: false, code: refused.code, reasonText: refused.message, adminText: ""}
        : gatewayFor(order, text(p.siteUrl)).can
    const readsGateways = ["ADMIN_CONNECTION_VIEW", "ADMIN_CONNECTION_MANAGE"].some(id => ec.user.hasPermission(id))
    const payerIds = Array.from(payersOf(part))
    const names = lib.partyNames(payerIds)
    return {
        orderPartSeqId: part.orderPartSeqId,
        ready: can.ready,
        gatewayName: can.gatewayName || "",
        reasonCode: can.code || "",
        reasonText: can.reasonText || "",
        adminText: readsGateways ? can.adminText || "" : "",
        payerOptions: payerIds.map(partyId => ({
            value: partyId,
            label: names[partyId] || partyId,
            keepText: cardEntries.consentTexts(partyId).keep,
            orderText: cardEntries.consentTexts(partyId).order
        }))
    }
}
function openEntry(p) {
    const order = editable(p)
    const {facts, part, organizationPartyId} = order
    const refused = refusalOf(order)
    if (refused) denied(refused.code, refused.message)
    const partyId = text(p.partyId) || part.customerPartyId
    if (!payersOf(part).has(partyId)) denied("PAYER_INVALID", "Choose who of the order the card is for")
    const {paymentGatewayConfigId, can} = gatewayFor(order, text(p.siteUrl))
    if (!can.ready) denied(can.code, can.reasonText)
    return cardEntries.open({
        paymentGatewayConfigId,
        partyId,
        organizationPartyId,
        orderId: facts.orderId,
        orderPartSeqId: part.orderPartSeqId,
        keepCard: p.keepCard,
        postalContactMechId: billingAddressOf(partyId),
        currencyUomId: facts.order.currencyUomId,
        siteUrl: text(p.siteUrl)
    })
}

const operations = {options, openEntry}
;({
    execute: (op, parameters) => {
        if (!operations[op]) throw new Error("Unknown order card operation " + op)
        return operations[op](parameters || {})
    }
})
