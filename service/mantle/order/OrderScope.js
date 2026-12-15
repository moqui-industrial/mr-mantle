// Sales belong to their internal seller, purchases from an outside vendor to their buyer.
// Only a sale between two internal organizations has a second audience.
const {one, find, rows, denied, call, pick} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const ORDER = "mantle.order.OrderHeader",
    PART = "mantle.order.OrderPart"
const internal = partyId => !!partyId && !!one("mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"})
const scopeKeys = ["organizationPartyId", "buyerOrganizationPartyId"]
const same = (a, b) => scopeKeys.every(k => (a[k] || null) === (b[k] || null))
const refuse = () => denied("ORDER_OWNER_MISMATCH", "Choose the order for this vendor and customer")
const locked = orderId => find(ORDER, {orderId}).useCache(false).forNoKeyUpdate(true).one() || refuse()
// What takes its audience from the order (entity/OrderScope.eecas.xml), and gets it when the first part gives the order one
const CHILDREN = [
    "order.OrderItem",
    "order.OrderContent",
    "order.OrderCommunicationEvent",
    "order.OrderHoldReason",
    "order.OrderItemBilling",
    "order.OrderItemParty",
    "order.OrderItemWorkEffort",
    "order.OrderItemFormResponse",
    "order.OrderPartParty",
    "order.OrderPartContactMech",
    "order.OrderPartTerm",
    "order.OrderPromoCode",
    "order.OrderEmailMessage",
    "order.OrderSystemMessage",
    "order.purchase.ServiceAcceptance",
    "account.method.GiftCardFulfillment"
]
const siblings = leadOrderId => rows(ORDER, {leadOrderId})
const marker = "OrderScopeFromPart"
const leadMarker = "OrderScopeNewSeller"
function scope(p) {
    const seller = internal(p.vendorPartyId) ? p.vendorPartyId : null
    const buyer = internal(p.customerPartyId) ? p.customerPartyId : null
    return {organizationPartyId: seller || buyer, buyerOrganizationPartyId: seller && buyer !== seller ? buyer : null}
}
function assign(p, source, old) {
    for (const k of scopeKeys) {
        if ((p[k] || (old && old[k])) && p[k] !== source[k]) refuse()
        p[k] = source[k] || null
    }
}
function marked(key, value, action) {
    const shared = ec.context.sharedMap,
        before = shared[key]
    shared[key] = value
    try {
        return action()
    } finally {
        if (before == null) delete shared[key]
        else shared[key] = before
    }
}
function header(p, old) {
    if (old) {
        if (!same(p, old) && (old.organizationPartyId || ec.context.sharedMap[marker] !== p.orderId)) refuse()
        if ((p.leadOrderId || null) !== (old.leadOrderId || null)) refuse()
        if (old.currencyUomId !== p.currencyUomId && (old.leadOrderId || siblings(p.orderId).length)) refuse()
        return
    }
    if (p.leadOrderId && ec.context.sharedMap[leadMarker] !== p.leadOrderId) refuse()
    if (!p.organizationPartyId && p.productStoreId)
        p.organizationPartyId =
            one("mantle.product.store.ProductStore", {productStoreId: p.productStoreId})?.organizationPartyId || null
    if (
        scopeKeys.some(k => p[k] && !internal(p[k])) ||
        (p.buyerOrganizationPartyId && (!p.organizationPartyId || p.buyerOrganizationPartyId === p.organizationPartyId))
    )
        refuse()
}
function removing(orderId, part = false) {
    const order = locked(orderId)
    if ((order.leadOrderId || siblings(orderId).length) && (!part || find(PART, {orderId}).count() <= 1))
        denied("LEAD_ORDER_REQUIRED", "A seller order and its final part must stay with the group")
}
function child(p, old) {
    if (old && old.orderId !== p.orderId) refuse()
    if (!p.orderId) return assign(p, {}, old)
    assign(p, one(ORDER, {orderId: p.orderId}) || refuse(), old)
}
function part(p, old) {
    if (old && p.vendorPartyId === old.vendorPartyId && p.customerPartyId === old.customerPartyId) return assign(p, old, old)
    const owner = scope(p)
    const order = locked(p.orderId)
    if (!order.organizationPartyId && owner.organizationPartyId) {
        if (rows(PART, {orderId: p.orderId}).some(row => row.orderPartSeqId !== p.orderPartSeqId)) refuse()
        marked(marker, p.orderId, () => order.setAll(owner).update())
        for (const name of CHILDREN) find("mantle." + name, {orderId: p.orderId}).updateAll(owner)
    }
    if (!same(order, owner)) refuse()
    if (order.leadOrderId || siblings(p.orderId).length) {
        const source = rows(PART, {orderId: order.leadOrderId || order.orderId})
        if (
            !p.customerPartyId ||
            p.vendorPartyId !== order.organizationPartyId ||
            source.some(r => r.customerPartyId !== p.customerPartyId)
        )
            refuse()
    }
    assign(p, owner, old)
}
function authority(...owners) {
    if (!ec.user.userId) return
    const access = ec.resource.script("component://mr-mantle/service/mantle/facility/FacilityScope.js")
    const user = access.requestScope()
    if (!user.systemAdmin && (!ec.user.hasPermission("SALES_ORDER_EDIT") || !owners.every(id => access.owns(user, id))))
        denied("ORDER_UNAVAILABLE", "Choose an available order")
}
// Adding a new internal seller to a draft creates its own order. Reuse the existing one
// for a further part of that seller. Lock the same lead on either path.
function orderForPart(p) {
    const original = one(ORDER, {orderId: p.orderId}) || refuse()
    const owner = scope(p)
    if (!original.organizationPartyId || same(original, owner)) return p.orderId
    const lead = locked(original.leadOrderId || original.orderId)
    authority(original.organizationPartyId, lead.organizationPartyId, owner.organizationPartyId)
    const first = rows(PART, {orderId: lead.orderId})
    if (
        lead.statusId !== "OrderOpen" ||
        lead.leadOrderId ||
        !p.customerPartyId ||
        !first.length ||
        (lead.buyerOrganizationPartyId || null) !== (owner.buyerOrganizationPartyId || null) ||
        !internal(p.vendorPartyId) ||
        first.some(r => r.customerPartyId !== p.customerPartyId || r.vendorPartyId !== lead.organizationPartyId)
    )
        refuse()
    const present = [lead, ...siblings(lead.orderId)].find(row => same(row, owner))
    if (present) {
        if (present.statusId !== "OrderOpen") refuse()
        return present.orderId
    }
    const source = pick(lead, ["entryDate", "currencyUomId", "salesChannelEnumId", "orderPurposeEnumId"])
    return marked(
        leadMarker,
        lead.orderId,
        () =>
            call("create#" + ORDER, {...source, ...owner, leadOrderId: lead.orderId, statusId: "OrderOpen", orderRevision: 1})
                .orderId
    )
}
;({header, part, child, removing, scope, orderForPart, authority})
