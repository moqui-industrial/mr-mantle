// Serialize on the parent before checking the complete schedule, including the first insert.
// A Java class skill was undated. Its missing start means it already applied at any earlier time.
const {find, ms, denied, hash} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const start = row => ms(row.fromDate) ?? -Infinity
const end = row => ms(row.thruDate) ?? Infinity
function guard(parentEntity, parentKey, entity, key, id, row, original, allowUndated = false) {
    if (!find(parentEntity, parentKey).useCache(false).forNoKeyUpdate(true).one())
        denied("RECORD_UNAVAILABLE", "Choose an existing parent record")
    if (original) {
        const saved = find(entity, {[id]: row[id]}).useCache(false).forUpdate(true).one()
        if (!saved || start(saved) !== start(original) || end(saved) !== end(original))
            denied("STALE_REVISION", "The period changed. Reload before saving")
    }
    if ((start(row) === -Infinity && !allowUndated) || !(start(row) <= end(row)))
        denied("VALUE_INVALID", "Check the period dates")
    for (const other of find(entity, key).useCache(false).list()) {
        if (other[id] !== row[id] && Math.max(start(row), start(other)) < Math.min(end(row), end(other)))
            denied("DATED_OVERLAP", "This change overlaps another period")
    }
}
// Include scheduled and ended periods. A new row may leave the currently effective row untouched.
function revision(rows, idField) {
    return hash(Array.from(rows, row => [row[idField], ms(row.fromDate), ms(row.thruDate), ms(row.lastUpdatedStamp)])
        .sort(([a], [b]) => a === b ? 0 : a < b ? -1 : 1))
}
;({guard, revision})
