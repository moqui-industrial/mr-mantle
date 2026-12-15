// Serialize readings and dated assignments on their parent, including the first row.
const {find, rows, denied} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const periods = ec.resource.script("component://mr-mantle/service/mantle/PeriodGuard.js")
const A = "mantle.product.asset."
function lock(parent, key) {
    const row = find(A + parent, key)
        .forNoKeyUpdate(true)
        .one()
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
function guard(name, key, row, original) {
    const id = name[0].toLowerCase() + name.slice(1) + "Id"
    const {assetId, assetPoolId, partyId} = key
    // A custodian holds the asset exclusively. Multiple named booking approvers may serve together.
    if (key.roleTypeId === "Custodian") delete key.partyId
    const parent = name === "AssetPartyAssignment" ? [A + "Asset", {assetId}] : [A + "AssetPool", {assetPoolId}]
    periods.guard(...parent, A + name, key, id, row, original, {
        partyId,
        openStart: true,
        refusals: {
            parent: ["RECORD_UNAVAILABLE", "Choose an existing asset or pool"],
            stale: ["STALE_REVISION", "This assignment changed. Reload before saving"],
            dates: ["VALUE_INVALID", "Check the assignment dates"],
            overlap: ["DATED_OVERLAP", "This assignment overlaps another period"]
        }
    })
}
;({reading, lock, guard})
