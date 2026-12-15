// The overlap guard of every dated association. Serialize on the parent before checking the complete schedule,
// including the first insert. Periods are [start, end), open ended when thruDate is empty.
const {find, ms, denied, hash} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const start = (row, field = "fromDate") => ms(row[field]) ?? -Infinity
const end = row => ms(row.thruDate) ?? Infinity
// An empty period (its end at its start) overlaps nothing.
const overlaps = (a, b, field) => Math.max(start(a, field), start(b, field)) < Math.min(end(a), end(b))
const now = () => ms(ec.user.nowTimestamp)
const MERGE = "mantle.PeriodGuard.merge"

// A party merge (merge#Parties) moves both duplicates' periods onto the survivor. The history two duplicates share
// stays as it was: an overlap that ended by now is not a conflict while a merge runs (merging, pastOverlap). A rule on the end
// of a period asks merging too, since a period folded into the survivor's goes on there.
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
            const clash = ours.filter(o => overlaps(o, theirs) && !pastOverlap(o, theirs))
            if (!clash.length) continue
            const [kept] = clash
            if (clash.length > 1 || !same(kept, theirs) || start(kept) > Math.max(start(theirs), at) || end(kept) < end(theirs))
                refuse()
            folds.push(theirs)
        }
        // The guard would refuse the second of two overlapping rows of the merged party (imported ones) in the middle of the
        // merge. A folded one ends now, so it overlaps nothing that is left.
        const left = group.filter(row => row[partyField] === fromPartyId && live(row) && !folds.includes(row))
        if (left.some((a, i) => left.some((b, j) => i < j && overlaps(a, b) && !pastOverlap(a, b)))) refuse()
    }
    if (!write) return folds.length
    const endFolds = beginMerge()
    try {
        for (const row of folds) {
            row.set("thruDate", start(row) > at ? row.fromDate : ec.user.nowTimestamp)
            row.update()
        }
    } finally {
        endFolds()
    }
    return folds.length
}
const REFUSALS = {
    parent: ["RECORD_UNAVAILABLE", "Choose an existing parent record"],
    party: ["ASSIGNMENT_MISMATCH", "Only a party merge can transfer an assignment"],
    stale: ["STALE_REVISION", "The period changed. Reload before saving"],
    dates: ["VALUE_INVALID", "Check the period dates"],
    overlap: ["DATED_OVERLAP", "This change overlaps another period"]
}
const refuse = (options, name) => denied(...(options.refusals?.[name] ?? REFUSALS[name]))
// Whether the time a and b share lies in what the row held before: an overlap that was there already.
const held = (before, a, b, field) =>
    !!before && Math.max(start(a, field), start(b, field)) >= start(before, field) && Math.min(end(a), end(b)) <= end(before)
// The dates of a row and its overlap with the others of its schedule (a list, or a function that reads it). before is the
// row's earlier dates in the same schedule. An overlap within them is not new: two merged duplicates share a past, and an
// imported overlap is corrected a row at a time. False when the row covers no time it did not before.
function check(id, row, others, options = {}, before = null) {
    const field = options.startField
    const from = start(row, field)
    if ((from === -Infinity && !options.openStart) || !(from <= end(row))) refuse(options, "dates")
    if (from === end(row) || held(before, row, row, field)) return false
    for (const other of typeof others === "function" ? others() : others) {
        if (other[id] === row[id] || (merging() && pastOverlap(row, other))) continue
        if (overlaps(row, other, field) && !held(before, row, other, field)) refuse(options, "overlap")
    }
    return true
}
// A merge holds its two parties' locks and then takes the parent's of each row it moves. A writer that locks the parent (an
// asset, a store, a position) before it makes a row for a party locks that party first, as guard does, or the two can wait
// for each other.
function lockParties(...partyIds) {
    const ids = Array.from(new Set(partyIds.filter(Boolean)))
    if (ids.length)
        find("mantle.party.Party").condition("partyId", "in", ids).orderBy("partyId").useCache(false).forNoKeyUpdate(true).list()
}
// A period keeps its party. Only merge#Parties, which holds both parties' locks, moves it to the surviving party.
function checkParty(partyId, original, options) {
    const moved = original && original.partyId !== partyId
    if (original && !moved) return
    if (
        moved &&
        !(merging() && find("mantle.party.Party", {partyId: original.partyId}).useCache(false).one()?.mergedToPartyId === partyId)
    )
        refuse(options, "party")
    const party = find("mantle.party.Party", {partyId}).useCache(false).forNoKeyUpdate(true).one()
    if (!party || party.mergedToPartyId) denied("PARTY_UNAVAILABLE", "Choose an available party")
}
// Called before a write of row (its id and dates), with the original on an update. key finds the schedule: the rows of
// entity that must not overlap. False when the row covers no time it did not before (an empty or shortened period), so a
// caller's further checks of the same time are not needed either. The options:
// - lock: "update" locks the parent FOR UPDATE, the default is FOR NO KEY UPDATE. With no parentEntity the caller holds the lock
// - startField: the start's field, fromDate by default
// - openStart: a row with no start is accepted (an undated Java row): it already applied at any earlier time
// - unchanged: more fields that must still be as the original has them once the lock is held
// - heldBefore: false when the original did not hold its dates (a denied booking), so all of them are compared
// - others: a function that reads the schedule, where key alone does not find it
// - partyId: the row's party, which only a party merge changes (checkParty)
// - refusals: [code, text] by name in place of REFUSALS
function guard(parentEntity, parentKey, entity, key, id, row, original, options = {}) {
    const field = options.startField
    if (options.partyId) checkParty(options.partyId, original, options)
    if (parentEntity) {
        const parent = find(parentEntity, parentKey).useCache(false)
        if (!(options.lock === "update" ? parent.forUpdate(true) : parent.forNoKeyUpdate(true)).one()) refuse(options, "parent")
    }
    if (original) {
        // the writer can have read its original before it waited for the lock
        const saved = find(entity, {[id]: row[id]})
            .useCache(false)
            .forUpdate(true)
            .one()
        const unchanged = [...(options.unchanged ?? []), ...(options.partyId ? ["partyId"] : [])]
        if (
            !saved ||
            start(saved, field) !== start(original, field) ||
            end(saved) !== end(original) ||
            unchanged.some(name => (saved[name] ?? null) !== (original[name] ?? null))
        )
            refuse(options, "stale")
    }
    const sameSchedule = original && Object.entries(key).every(([name, value]) => (original[name] ?? null) === (value ?? null))
    const before = sameSchedule && options.heldBefore !== false ? original : null
    return check(id, row, options.others ?? (() => find(entity, key).useCache(false).list()), options, before)
}
// Include scheduled and ended periods. A new row may leave the currently effective row untouched.
function revision(rows, idField) {
    return hash(
        Array.from(rows, row => [row[idField], ms(row.fromDate), ms(row.thruDate), ms(row.lastUpdatedStamp)]).sort(([a], [b]) =>
            a === b ? 0 : a < b ? -1 : 1
        )
    )
}
;({guard, check, overlaps, lockParties, revision, beginMerge, merging, mergePeriods})
