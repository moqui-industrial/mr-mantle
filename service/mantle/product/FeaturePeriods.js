// Serialize changes to either kind of link on their common group, even for the first link.
// The caller checks the catalog authority of both endpoints before selecting a period.
const {find, ms, denied} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const periods = ec.resource.script("component://mr-mantle/service/mantle/PeriodGuard.js")
const prefix = "mantle.product.feature."
const missing = () => denied("CATALOG_RECORD_UNAVAILABLE", "Select a link on these catalog records")

function lock({productFeatureGroupId}) {
    if (
        !find(prefix + "ProductFeatureGroup", {productFeatureGroupId})
            .forNoKeyUpdate(true)
            .one()
    )
        missing()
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
    const id = name[0].toLowerCase() + name.slice(1) + "Id"
    const {productFeatureGroupId} = scope
    periods.guard(prefix + "ProductFeatureGroup", {productFeatureGroupId}, prefix + name, scope, id, row, original, {
        refusals: {
            parent: ["CATALOG_RECORD_UNAVAILABLE", "Select a link on these catalog records"],
            stale: ["STALE_REVISION", "The feature link changed. Reload before saving"],
            dates: ["VALUE_INVALID", "Check the feature link dates"],
            overlap: ["DATED_OVERLAP", "This feature link overlaps an existing period"]
        }
    })
}

;({guard, selected})
