// What an order is compared with before its approval (mantle.order.OrderInfoServices.check#OrderPreApprove): the customer's other orders,
// counted and summed in the query, so the check takes no longer for a customer with many.
// hemp: mr-mantle:process/ApproveOrder
const {find} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")

// {count, values, sum, squares} of a row of the stats views: how many rows, how many with a value, their sum and that of their squares
const statsOf = (row, countField) => ({
    count: Number(row?.[countField] ?? 0),
    values: Number(row?.valueCount ?? 0),
    sum: toNumber(row?.valueSum ?? 0),
    squares: toNumber(row?.squareSum ?? 0)
})
// The totals of the customer's other order parts in these statuses.
const otherParts = (orderId, customerPartyId, statusIds) =>
    statsOf(
        find("mantle.order.OrderPartTotalStats", {customerPartyId})
            .condition("orderId", "not-equals", orderId)
            .condition("statusId", "in", Array.from(statusIds))
            .selectFields(["partCount", "valueCount", "valueSum", "squareSum"])
            .one(),
        "partCount"
    )
// The quantities the customer ordered of each of these products before, by productId.
function pastItems(orderId, customerPartyId, productIds, itemTypeEnumIds) {
    const ids = Array.from(new Set(Array.from(productIds).filter(Boolean)))
    if (!ids.length) return {}
    const found = find("mantle.order.OrderItemQuantityStats", {customerPartyId})
        .condition("orderId", "not-equals", orderId)
        .condition("productId", "in", ids)
        .condition("itemTypeEnumId", "in", Array.from(itemTypeEnumIds))
        .selectFields(["productId", "itemCount", "valueCount", "valueSum", "squareSum"])
        .list()
    return Object.fromEntries(Array.from(found).map(row => [row.productId, statsOf(row, "itemCount")]))
}
// The average and so many standard deviations above it, null for fewer than two values.
function usualMax({values, sum, squares}, deviations) {
    if (values < 2) return null
    const deviation = Math.sqrt(Math.abs(squares - (sum * sum) / values) / (values - 1))
    return sum / values + deviation * toNumber(deviations)
}

;({otherParts, pastItems, usualMax})
