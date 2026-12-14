// Serialize readings and dated assignments on their parent, including the first row.
const {find, rows, ms, denied} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const A = "mantle.product.asset."
function lock(parent, key) {
    const row = find(A + parent, key).forNoKeyUpdate(true).one()
    if (!row) denied("RECORD_UNAVAILABLE", "Choose an existing asset or pool")
    return row
}
// Equipment with no model may have only a meter type. A legacy interval reading may have neither.
function reading({assetId, productMeterId, productMeterTypeId, readingDate}) {
    lock("Asset", {assetId})
    const other = rows("mantle.product.maintenance.AssetMeter", {assetId, readingDate}).some(row =>
        productMeterId
            ? row.productMeterId === productMeterId
            : !row.productMeterId && (row.productMeterTypeId || null) === (productMeterTypeId || null)
    )
    if (other) denied("READING_EXISTS", "A reading of this meter is already recorded at that time")
}
const start = row => ms(row.fromDate) ?? -Infinity
const end = row => ms(row.thruDate) ?? Infinity
function guard(name, key, row, original) {
    const id = name[0].toLowerCase() + name.slice(1) + "Id"
    if (name === "AssetPartyAssignment") {
        lock("Asset", {assetId: key.assetId})
        // A custodian holds the asset exclusively. Multiple named booking approvers may serve together.
        if (key.roleTypeId === "Custodian") delete key.partyId
    } else lock("AssetPool", {assetPoolId: key.assetPoolId})
    if (original) {
        const saved = find(A + name, {[id]: row[id]}).forUpdate(true).one()
        if (!saved || start(saved) !== start(original) || end(saved) !== end(original))
            denied("STALE_REVISION", "This assignment changed. Reload before saving")
    }
    if (!(start(row) <= end(row))) denied("VALUE_INVALID", "Check the assignment dates")
    for (const other of rows(A + name, key)) {
        if (other[id] !== row[id] && Math.max(start(row), start(other)) < Math.min(end(row), end(other)))
            denied("DATED_OVERLAP", "This assignment overlaps another period")
    }
}
;({reading, lock, guard})
