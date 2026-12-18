// A transaction belongs to the trading organization at creation. Never infer historical access from a new store owner.
const {find, rows, one, denied} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const STORE = "mantle.product.store.ProductStore"
const CONTRACT = "mantle.product.subscription.StoreRecurringContract"
const CART = "mantle.order.StoreCartAccess"
const CHECKOUT = "mantle.order.StoreCheckout"
const FULFILLMENT = "mantle.product.store.StoreItemFulfillment"
const GRANT = "mantle.product.store.StoreDownloadGrant"
const REVIEW = "mantle.product.ProductReview"
const conflict = () => denied("ORGANIZATION_MISMATCH", "Review the organization of the store and its source records")
const storeOwner = productStoreId => productStoreId ? one(STORE, {productStoreId})?.organizationPartyId || null : null
function subscriptionOwner(row) {
    const contract = row.resourceInstanceId ? one(CONTRACT, {storeRecurringContractId: row.resourceInstanceId}) : null
    const order = row.orderId ? one("mantle.order.OrderHeader", {orderId: row.orderId}) : null
    const store = storeOwner(order?.productStoreId)
    if (contract) {
        if ((order?.productStoreId && order.productStoreId !== contract.productStoreId) ||
            (row.subscriberPartyId && row.subscriberPartyId !== contract.customerPartyId)) conflict()
        return contract.organizationPartyId || null
    }
    if (!order || order.productStoreId) return store
    const item = row.orderItemSeqId && one("mantle.order.OrderItem", {orderId: row.orderId, orderItemSeqId: row.orderItemSeqId})
    const parts = rows("mantle.order.OrderPart", {orderId: row.orderId})
        .filter(part => !item?.orderPartSeqId || part.orderPartSeqId === item.orderPartSeqId)
    const vendors = new Set(parts.map(part => part.vendorPartyId))
    if (vendors.size > 1) conflict()
    const partyId = parts[0]?.vendorPartyId
    return partyId && one("mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"}) ? partyId : null
}
function owner(type, row) {
    let organizationPartyId
    if (type === "Subscription") organizationPartyId = subscriptionOwner(row)
    else if (type === "StoreRenewalOccurrence") {
        const contract = row.storeRecurringContractId && one(CONTRACT, {storeRecurringContractId: row.storeRecurringContractId})
        organizationPartyId = contract?.organizationPartyId
    } else {
        const orderId = type === "StoreRecurringContract" ? row.originOrderId : row.orderId
        if (orderId) {
            const order = one("mantle.order.OrderHeader", {orderId})
            if (order?.productStoreId && order.productStoreId !== row.productStoreId) conflict()
        }
        organizationPartyId = storeOwner(row.productStoreId)
        let parent
        if (type === "StoreCheckout" && row.storeCartAccessId) parent = one(CART, {storeCartAccessId: row.storeCartAccessId})
        if (type === "StoreDownloadGrant" && row.storeItemFulfillmentId) parent = one(FULFILLMENT, {storeItemFulfillmentId: row.storeItemFulfillmentId})
        if ((type === "StoreCheckout" && row.storeCartAccessId && !parent) ||
            (type === "StoreDownloadGrant" && row.storeItemFulfillmentId && !parent)) conflict()
        if (parent && (parent.productStoreId !== row.productStoreId || parent.organizationPartyId !== organizationPartyId ||
            (row.orderId && parent.orderId && row.orderId !== parent.orderId))) conflict()
    }
    if (row.organizationPartyId && row.organizationPartyId !== organizationPartyId) conflict()
    if (!organizationPartyId) ec.logger.warn("Unresolved organization on " + type + ". Review its source before granting access")
    return organizationPartyId || null
}
function checkTransfer(productStoreId) {
    find(STORE, {productStoreId}).useCache(false).forNoKeyUpdate(true).one()
    for (const entity of ["mantle.order.OrderHeader", CART, CHECKOUT, CONTRACT, REVIEW, FULFILLMENT, GRANT]) {
        if (find(entity, {productStoreId}).limit(1).list().length)
            denied("STORE_HAS_ORDERS", "A store with transactions keeps its organization")
    }
}
function owned(row) {
    return !!row?.organizationPartyId && row.organizationPartyId === storeOwner(row.productStoreId)
}
function matches(row, store) {
    return !!row?.organizationPartyId && !!store?.productStoreId && row.productStoreId === store.productStoreId &&
        row.organizationPartyId === store.organizationPartyId
}
// Store access and organization must agree on the same row, including for operators of several stores.
function scoped(query, storeIds) {
    const cf = ec.entity.conditionFactory
    const groups = new Map()
    if (storeIds.length) {
        for (const store of find(STORE).condition("productStoreId", "in", storeIds).selectField("productStoreId,organizationPartyId").list()) {
            if (!store.organizationPartyId) continue
            if (!groups.has(store.organizationPartyId)) groups.set(store.organizationPartyId, [])
            groups.get(store.organizationPartyId).push(store.productStoreId)
        }
    }
    if (!groups.size) return query.condition("productStoreId", "is-null", null).condition("productStoreId", "is-not-null", null)
    return query.condition(cf.makeCondition(Array.from(groups, ([org, ids]) => cf.makeCondition([
        cf.makeCondition("organizationPartyId", "equals", org), cf.makeCondition("productStoreId", "in", ids)
    ], "and")), "or"))
}
// Store configuration follows its parent. Resolve current owners without recursing into the filters on ProductStore.
// Transactions use their own stamped organization. StoreStaff is a separate filter on Commerce grants only.
function configurationMap(organizationIds) {
    const ids = Array.from(organizationIds || [])
    if (!ids.length) return {productStoreId: []}
    const stores = ec.entity.find(STORE).disableAuthz().useCache(false).condition("organizationPartyId", "in", ids)
        .selectField("productStoreId").list()
    return {productStoreId: Array.from(stores, row => row.productStoreId)}
}
;({owner, checkTransfer, matches, owned, storeOwner, scoped, configurationMap})
