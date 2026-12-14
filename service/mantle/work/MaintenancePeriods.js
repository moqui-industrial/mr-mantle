// Each settings editor reads the selected row and the whole schedule in the same query.
// In a gap only the schedule has a revision. A partial internal append reads fresh values under the lock.
const {find, ms, denied} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const periods = ec.resource.script("component://mr-mantle/service/mantle/PeriodGuard.js")
const present = value => value != null && String(value).trim() !== ""
function lockParty(partyId) {
    if (!find("mantle.party.Party", {partyId}).useCache(false).forNoKeyUpdate(true).one())
        denied("RECORD_UNAVAILABLE", "Choose an existing party")
}
function selection(all, id, row, revision = "expectedRevision") {
    return {
        [id]: row?.[id] || null,
        [revision]: String(ms(row?.lastUpdatedStamp) ?? 0),
        scheduleRevision: periods.revision(all, id)
    }
}
function check(p, all, id, row, required = false, revision = "expectedRevision") {
    if (!required && ![p[id], p[revision], p.scheduleRevision].some(present)) return
    const expected = selection(all, id, row, revision)
    if (expected[id] !== (p[id] || null) || expected[revision] !== String(p[revision]) ||
        expected.scheduleRevision !== p.scheduleRevision)
        denied("RECORD_CHANGED", "The selected period or its schedule changed. Reload before saving")
}
;({lockParty, selection, check})
