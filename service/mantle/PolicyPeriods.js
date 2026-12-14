// Dated organization policies share the organization lock and edit contract.
// Check the complete schedule, even when no row is currently effective.
const {find, ms, active, denied, call} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {revision} = ec.resource.script("component://mr-mantle/service/mantle/PeriodGuard.js")
function tokens(rows, id, selected) {
    return {
        [id]: selected?.[id] ?? null,
        expectedRevision: ms(selected?.lastUpdatedStamp),
        scheduleRevision: revision(rows, id)
    }
}

function edit(p, entity, id, key, label) {
    find("mantle.party.Party", {partyId: key.organizationPartyId}).forNoKeyUpdate(true).one()
    const all = Array.from(find(entity, key).useCache(false).orderBy("fromDate").list())
    const now = ms(ec.user.nowTimestamp)
    const correct = p.correct === true
    const selected = correct ? all.find(row => row[id] === p[id]) : all.find(row => active(row, now))
    const expected = tokens(all, id, selected)
    if (
        (correct && !selected) ||
        (p[id] || null) !== expected[id] ||
        ms(p.expectedRevision) !== expected.expectedRevision ||
        ((all.length || p.scheduleRevision) && p.scheduleRevision !== expected.scheduleRevision)
    )
        denied("POLICY_CHANGED", label + " policy changed. Reload before saving")

    // Correct one row under its original ID. Do not silently shift an adjacent period.
    if (correct) {
        const at = ms(p.fromDate) ?? ms(selected.fromDate)
        if (!Number.isFinite(at) || (selected.thruDate != null && at >= ms(selected.thruDate)))
            denied("POLICY_INVALID", "Check the corrected start date")
        return {
            before: selected,
            fromDate: at,
            save(fields) {
                const updates = {...fields, [id]: selected[id], fromDate: at}
                delete updates.createdByUserId
                call("update#" + entity, updates)
                return selected[id]
            }
        }
    }

    // A dated successor inherits values at its own start and never fills a later gap.
    const at = ms(p.fromDate) ?? Math.max(now, (ms(selected?.fromDate) || 0) + 1)
    if (!Number.isFinite(at) || at < now) denied("POLICY_INVALID", label + " changes must take effect now or later")
    if (all.some(row => ms(row.fromDate) === at)) denied("POLICY_INVALID", "A " + label + " policy already starts at this time")
    const before = all.find(row => active(row, at))
    const next = all.find(row => ms(row.fromDate) > at)
    return {
        before,
        fromDate: at,
        save(fields) {
            const thruDate = before?.thruDate ?? next?.fromDate ?? null
            if (before) call("update#" + entity, {[id]: before[id], thruDate: at})
            return call("create#" + entity, {...key, ...fields, fromDate: at, thruDate})[id]
        }
    }
}

;({tokens, edit})
