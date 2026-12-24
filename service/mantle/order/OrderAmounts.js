/* This software is in the public domain under CC0 1.0 Universal plus a Grant of Patent License. */
// Whom an order's total and currency are shown to where any reader of the record meets it (a search's answer, a record's
// card), as the app that keeps the order has it: a purchase's to a purchaser, an approver of purchases, a reader of supplier
// prices or of the books; a sale's to a reader of prices, of receivables or of the books, and to one Sales (SalesAccess.js
// orderOf), or for a store's order Commerce (StoreOperations.js storeOrder), opens the order for. An order between parties of
// which none is an internal organization is of neither side: for who reads both.
const {find, one, access, reasonCode} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const saleReaders = ["PRICE_VIEW", "ACCOUNTING_VIEW", "RECEIVABLE_VIEW"]
const purchaseReaders = [
    "PURCHASE_ORDER_EDIT",
    "PURCHASE_APPROVE",
    "PURCHASE_ORDER_APPROVE",
    "SUPPLIER_PRICE_VIEW",
    "ACCOUNTING_VIEW"
]
const holdsOne = permissions => permissions.some(permission => access.has(permission))
// The sides of which the caller reads every order's amounts: {sale, purchase}.
const sidesRead = () => ({sale: holdsOne(saleReaders), purchase: holdsOne(purchaseReaders)})

// The caller's reading of several orders: shown(orderId), which reads what it needs of the caller once.
function reader() {
    const sides = sidesRead()
    const memo = {internal: {}}
    const internal = partyId => {
        if (!partyId) return false
        return (memo.internal[partyId] ??= !!one("mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"}))
    }
    // whether an app opens the order for the user: not when its scope refuses them, nor when it cannot be read (logged)
    const opens = read => {
        try {
            return !!read()
        } catch (error) {
            if (reasonCode(error) == null) ec.logger.error("The scope of an order was not read: " + (error?.message ?? error))
            return false
        }
    }
    function salesOpens(orderId) {
        const sales = ec.resource.script("component://mr-mantle/service/mantle/sales/SalesAccess.js")
        memo.salesScope ??= sales.scope()
        return sales.orderOf(memo.salesScope, orderId)
    }
    function storeOpens(order) {
        if (!order.productStoreId || !access.has("COMMERCE_ORDER_VIEW")) return false
        const operations = ec.resource.script("component://mr-mantle/service/mantle/order/StoreOperations.js")
        memo.storeScope ??= operations.scope("orders")
        return operations.storeOrder(memo.storeScope, order.orderId, order.statusId === "OrderOpen")
    }
    function shown(orderId) {
        if (sides.sale && sides.purchase) return true
        const order = orderId ? one("mantle.order.OrderHeader", {orderId}) : null
        if (!order) return false
        const parts = Array.from(find("mantle.order.OrderPart", {orderId}).list())
        if (sides.purchase && parts.some(part => internal(part.customerPartyId))) return true
        if (!parts.some(part => internal(part.vendorPartyId))) return false
        return sides.sale || opens(() => salesOpens(orderId)) || opens(() => storeOpens(order))
    }
    return {shown}
}
const amountsShown = orderId => reader().shown(orderId)
;({sidesRead, reader, amountsShown})
