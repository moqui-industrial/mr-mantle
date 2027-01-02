// Product usability and kit validation shared by the catalog and transaction entry points.
// hemp: mr-mantle:process/ProductUse
const {
    checkedFind: find,
    checkedOne: one,
    checkedRows: rows
} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const call = (name, p) =>
    ec.service
        .sync()
        .name(name)
        .parameters(p || {})
        .call() || {}
const millis = value => (value == null || value === "" ? null : Number(String(value)))
const now = () => millis(ec.user.nowTimestamp)
function usable(p) {
    const product = one("mantle.product.Product", {productId: p.productId})
    const fail = reason => ({usable: false, reason, statusId: product?.statusId || null})
    if (!product) return fail("Product is not available")
    if (!["Sell", "Purchase", "Replenish", "Produce", "Receive", "Return"].includes(p.usage)) return fail("Unknown product usage")
    const statusId =
        product.statusId ||
        (millis(product.salesDiscontinuationDate) != null && millis(product.salesDiscontinuationDate) <= now()
            ? "PrdDiscontinued"
            : "PrdActive")
    if (["Receive", "Return"].includes(p.usage)) return {usable: true, reason: null, statusId}
    if (p.usage === "Sell" && product.salesAllowed === "N") return {usable: false, reason: "Sales are not allowed", statusId}
    if (["Purchase", "Replenish"].includes(p.usage) && product.purchaseAllowed === "N")
        return {usable: false, reason: "Purchases are not allowed", statusId}
    if (["PrdDraft", "PrdObsolete"].includes(statusId))
        return {usable: false, reason: statusId === "PrdDraft" ? "Draft product" : "Obsolete product", statusId}
    if (p.usage === "Sell" && millis(product.salesIntroductionDate) > now())
        return {usable: false, reason: "Sales introduction date has not arrived", statusId}
    if (statusId === "PrdDiscontinued") {
        if (p.usage !== "Sell") return {usable: false, reason: "Discontinued product cannot create new supply", statusId}
        if (!["PtAsset", "PtDigitalAsset", "PtAssetUse", "PtPickAssembly"].includes(product.productTypeEnumId))
            return {usable: false, reason: "Discontinued product has no remaining stock", statusId}
        const available = call("mantle.product.AssetServices.get#AvailableInventory", {
            productId: p.productId,
            facilityId: p.facilityId,
            productStoreId: p.productStoreId,
            vendorPartyId: p.vendorPartyId,
            customerPartyId: p.customerPartyId
        }).availableToPromiseTotal
        // the quantity may be in another unit than the stock
        const {needs} = ec.resource.script("component://mr-mantle/service/mantle/order/LineUnits.js").of({
            productId: p.productId,
            quantity: p.quantity || 1,
            quantityUomId: p.quantityUomId
        })
        if (toDecimal(available || 0).compare(needs) < 0)
            return {usable: false, reason: "Discontinued product has insufficient remaining stock", statusId}
    }
    if (!["PrdActive", "PrdDiscontinued"].includes(statusId))
        return {usable: false, reason: "Unsupported product status", statusId}
    return {usable: true, reason: null, statusId}
}
// Whether a product may be on an order: sold by its part's seller, or bought where the seller is not one of the own organizations
// and the customer is.
function usableOnOrder(p) {
    const part =
        p.orderId && p.orderPartSeqId
            ? one("mantle.order.OrderPart", {orderId: p.orderId, orderPartSeqId: p.orderPartSeqId})
            : null
    const vendor = part?.vendorPartyId || p.vendorPartyId
    const buyer = part?.customerPartyId || p.customerPartyId
    const internal = id => !!id && !!one("mantle.party.PartyRole", {partyId: id, roleTypeId: "OrgInternal"})
    const header = p.orderId ? one("mantle.order.OrderHeader", {orderId: p.orderId}) : null
    return usable(
        Object.assign({}, p, {
            productStoreId: header?.productStoreId,
            vendorPartyId: vendor,
            customerPartyId: buyer,
            usage: !internal(vendor) && internal(buyer) ? "Purchase" : "Sell",
            facilityId: part?.facilityId
        })
    )
}
function orderUsable(p) {
    const result = usableOnOrder(p)
    if (!result.usable) ec.message.addError(`Product ${p.productId} (${result.statusId || "unknown"}): ${result.reason}`)
    return result
}
// The product lines of an order, or of one of its parts, whose product could not be put on it now, such as one whose sales have
// ended since: {lines: [{orderItemSeqId, productId, reason}]}. A cancelled line asks nothing.
function unusableLines(p) {
    const {orderId} = p
    const types = rows("moqui.basic.EnumGroupMember", {enumGroupEnumId: "EngItemsProduct"}).map(row => row.enumId)
    const part = p.orderPartSeqId ? {orderPartSeqId: p.orderPartSeqId} : {}
    const lines = rows("mantle.order.OrderItem", {orderId, ...part})
        .filter(item => item.productId && types.includes(item.itemTypeEnumId) && toDecimal(item.quantity ?? 0).compare(0) > 0)
        .map(({orderPartSeqId, orderItemSeqId, productId, quantity, quantityUomId}) => {
            const {reason} = usableOnOrder({orderId, orderPartSeqId, productId, quantity, quantityUomId})
            return {orderItemSeqId, productId, reason}
        })
    return {lines: lines.filter(line => line.reason)}
}
// the most component links one change of a kit reads on its way down
const kitEdgeLimit = 10000
function kit(p) {
    find("moqui.basic.EnumerationType", {enumTypeId: "ProductAssocType"}).forUpdate(true).one()
    const parent = find("mantle.product.Product", {productId: p.productId}).forUpdate(true).one()
    if (parent?.productTypeEnumId !== "PtPickAssembly") throw new Error("Kit components require a pick-assembly product")
    if (!one("mantle.product.Product", {productId: p.toProductId})) throw new Error("Component product is not available")
    const periods = ec.resource.script("component://mr-mantle/service/mantle/product/ProductPeriods.js")
    const {old, data} = periods.association({...p, productAssocTypeEnumId: "PatMfgBom"})
    if (p.operation === "expire") {
        call("update#mantle.product.ProductAssoc", data)
        return {productAssocId: old.productAssocId, fromDate: old.fromDate}
    }
    const quantity = Object.hasOwn(data, "quantity") ? data.quantity : old?.quantity
    if (toDecimal(quantity ?? 0).compare(0) <= 0) throw new Error("Kit component quantity must be positive")
    const from = millis(data.fromDate),
        thru = millis(data.thruDate) ?? Infinity
    // Graph lock precedes product locks so reciprocal writers cannot deadlock on different parents.
    // A component found free of a cycle for a period is not walked again for it.
    const free = new Set()
    let edgeCount = 0
    const walk = (id, low, high, path) => {
        if (id === p.productId) throw new Error("Kit component cycle: " + path.concat(id).join(" → "))
        if (path.length >= 100 || path.includes(id))
            throw new Error("Invalid existing kit component path: " + path.concat(id).join(" → "))
        const key = JSON.stringify([id, String(low), String(high)])
        if (free.has(key)) return
        if (one("mantle.product.Product", {productId: id})?.productTypeEnumId !== "PtPickAssembly") return
        for (const edge of rows("mantle.product.ProductAssoc", {productId: id, productAssocTypeEnumId: "PatMfgBom"})) {
            if (++edgeCount > kitEdgeLimit) throw new Error("The kit has more than " + kitEdgeLimit + " component links")
            const a = Math.max(low, millis(edge.fromDate) ?? -Infinity),
                b = Math.min(high, millis(edge.thruDate) ?? Infinity)
            if (a < b) walk(edge.toProductId, a, b, path.concat(id))
        }
        free.add(key)
    }
    walk(p.toProductId, from, thru, [])
    const saved = call((old ? "update#" : "create#") + "mantle.product.ProductAssoc", data)
    return {productAssocId: old?.productAssocId || saved.productAssocId, fromDate: data.fromDate}
}
function execute(op, p) {
    const disabled = ec.artifactExecution.disableAuthz()
    try {
        return {usable, orderUsable, unusableLines, kit}[op](p || {})
    } finally {
        if (!disabled) ec.artifactExecution.enableAuthz()
    }
}
;({execute})
