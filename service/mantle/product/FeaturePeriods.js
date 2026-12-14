// Serialize changes to either kind of link on their common group, even for the first link.
// The caller checks the catalog authority of both endpoints before selecting a period.
const {find, ms, denied} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const prefix = "mantle.product.feature."
const missing = () => denied("CATALOG_RECORD_UNAVAILABLE", "Select a link on these catalog records")

function lock({productFeatureGroupId}) {
    if (!find(prefix + "ProductFeatureGroup", {productFeatureGroupId}).forNoKeyUpdate(true).one()) missing()
}

function selected(spec, scope, p) {
    lock(scope)
    const id = p[spec.period]
    const matches = Array.from(find(spec.entity, scope).list()).filter(row =>
        id ? row[spec.period] === id : p.fromDate != null && ms(row.fromDate) === ms(p.fromDate)
    )
    if (matches.length > 1 || (!matches.length && (id || p.operation === "update" || p.operation === "expire"))) missing()
    return matches[0]
}

function guard(name, scope, row, original) {
    lock(scope)
    const entity = prefix + name
    const id = name[0].toLowerCase() + name.slice(1) + "Id"
    if (original) {
        const saved = find(entity, {[id]: row[id]}).forUpdate(true).one()
        if (!saved || ms(saved.fromDate) !== ms(original.fromDate) || ms(saved.thruDate) !== ms(original.thruDate))
            denied("STALE_REVISION", "The feature link changed. Reload before saving")
    }
    const start = ms(row.fromDate)
    const end = ms(row.thruDate) ?? Infinity
    if (!Number.isFinite(start) || !(start <= end)) denied("VALUE_INVALID", "Check the feature link dates")
    for (const other of find(entity, scope).list()) {
        if (row[id] === other[id]) continue
        if (Math.max(start, ms(other.fromDate)) < Math.min(end, ms(other.thruDate) ?? Infinity))
            denied("DATED_OVERLAP", "This feature link overlaps an existing period")
    }
}

;({guard, selected})
