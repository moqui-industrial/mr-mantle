// Serialize on the parent before checking the complete schedule, including the first insert.
// A Java class skill was undated. Its missing start means it already applied at any earlier time.
const {find, ms, denied, hash} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const start = row => ms(row.fromDate) ?? -Infinity
const end = row => ms(row.thruDate) ?? Infinity
const now = () => ms(ec.user.nowTimestamp)
const MERGE = "mantle.PeriodGuard.merge"

// A party merge (merge#Parties) moves both duplicates' periods onto the survivor. The history two duplicates share
// stays as it was: an overlap that ended by now is not a conflict while a merge runs (merging, pastOverlap).
function merging() {
    return !!ec.context.sharedMap[MERGE]
}
function pastOverlap(a, b) {
    return Math.min(end(a), end(b)) <= now()
}
// Start a merge's moves; the function returned ends it, as merge#Parties does in its finally.
function beginMerge() {
    const shared = ec.context.sharedMap
    const before = shared[MERGE]
    shared[MERGE] = true
    return () => {
        shared[MERGE] = before
    }
}
// The merged party's (fromPartyId) periods against the survivor's (toPartyId), grouped by the business key a party
// holds one period of at a time (scope). An overlap in the past is shared history. A current or scheduled period of
// the merged party that one survivor period holding the same thing (same) covers from now to its end is folded: it
// ends now, or at its own start when it has not begun. Any other current or future overlap refuses the merge. The
// folds are made when write is true (the merge, after the preview's check).
function mergePeriods(rows, toPartyId, fromPartyId, scope, same, refuse, write = false, partyField = "partyId") {
    const at = now()
    const live = row => end(row) > at && end(row) > start(row)
    const groups = new Map()
    for (const row of rows) {
        const key = scope(row)
        if (!groups.has(key)) groups.set(key, [])
        groups.get(key).push(row)
    }
    const folds = []
    for (const group of groups.values()) {
        const ours = group.filter(row => row[partyField] === toPartyId && end(row) > start(row))
        for (const theirs of group.filter(row => row[partyField] === fromPartyId && live(row))) {
            const clash = ours.filter(o => Math.max(start(o), start(theirs)) < Math.min(end(o), end(theirs)) && !pastOverlap(o, theirs))
            if (!clash.length) continue
            const [kept] = clash
            if (clash.length > 1 || !same(kept, theirs) || start(kept) > Math.max(start(theirs), at) || end(kept) < end(theirs))
                refuse()
            folds.push(theirs)
        }
    }
    if (write)
        for (const row of folds) {
            row.set("thruDate", start(row) > at ? row.fromDate : ec.user.nowTimestamp)
            row.update()
        }
    return folds.length
}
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
        if (other[id] === row[id] || (merging() && pastOverlap(row, other))) continue
        if (Math.max(start(row), start(other)) < Math.min(end(row), end(other)))
            denied("DATED_OVERLAP", "This change overlaps another period")
    }
}
// Include scheduled and ended periods. A new row may leave the currently effective row untouched.
function revision(rows, idField) {
    return hash(Array.from(rows, row => [row[idField], ms(row.fromDate), ms(row.thruDate), ms(row.lastUpdatedStamp)])
        .sort(([a], [b]) => a === b ? 0 : a < b ? -1 : 1))
}
;({guard, revision, beginMerge, merging, pastOverlap, mergePeriods})
