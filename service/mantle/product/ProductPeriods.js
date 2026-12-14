// A product may have many roles, features and paid resources. Within each business key an
// assignment is effective only once. Lock the product even when the first row is added.
const {find, rows, ms, denied} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const end = row => ms(row.thruDate) ?? Infinity
const missing = () => denied("RECORD_UNAVAILABLE", "Choose a period on this product")
function lock(productId) {
    const product = find("mantle.product.Product", {productId}).forNoKeyUpdate(true).one()
    if (!product) missing()
    return product
}
function guard(entity, key, id, row, original) {
    lock(key.productId)
    if (original) {
        const saved = find(entity, {[id]: row[id]})
            .forUpdate(true)
            .one()
        if (!saved || ms(saved.fromDate) !== ms(original.fromDate) || end(saved) !== end(original))
            denied("STALE_REVISION", "The product assignment changed. Reload before saving")
    }
    validate(id, row, rows(entity, key))
}
function validate(id, row, others) {
    const start = ms(row.fromDate)
    if (!Number.isFinite(start) || !(start <= end(row))) denied("VALUE_INVALID", "Check the assignment dates")
    for (const other of others) {
        if (other[id] === row[id]) continue
        if (Math.max(start, ms(other.fromDate)) < Math.min(end(row), end(other)))
            denied("DATED_OVERLAP", "This product assignment overlaps another period")
    }
}
// A correction names its period. Old callers may give the full former key only if it is unambiguous.
function selected(entity, key, id, value, fromDate) {
    lock(key.productId)
    return selectPeriod(rows(entity, key), id, value, fromDate)
}
function selectPeriod(others, id, value, fromDate) {
    if (!value && fromDate == null) return null
    const matches = others.filter(row => (value ? row[id] === value : ms(row.fromDate) === ms(fromDate)))
    if (matches.length > 1) denied("DATED_AMBIGUOUS", "Select the assignment by ID")
    if (value && !matches.length) missing()
    return matches[0]
}
// Bulk feature application fills a gap only up to the next scheduled period. Caller holds the product lock.
function nextFeatureStart(productId, productFeatureId, at) {
    const next = ec.entity
        .find("mantle.product.feature.ProductFeatureAppl")
        .condition({productId, productFeatureId})
        .condition("fromDate", ">", at)
        .orderBy("fromDate")
        .list()
        .find(row => ms(row.fromDate) < end(row))
    return next?.fromDate ?? null
}
;({guard, selected, selectPeriod, validate, lock, nextFeatureStart})
