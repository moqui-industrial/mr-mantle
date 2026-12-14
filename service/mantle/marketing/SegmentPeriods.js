// Member periods are scoped to the role. An undated imported member was already present.
const {find, denied, ms, rows, call} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const periods = ec.resource.script("component://mr-mantle/service/mantle/PeriodGuard.js")
const member = "mantle.marketing.segment.MarketSegmentParty"
const segment = "mantle.marketing.segment.MarketSegment"
const transfer = "SegmentMemberTransfer"
function lockParty(partyId) {
    const party = find("mantle.party.Party", {partyId}).forNoKeyUpdate(true).one()
    if (!party || party.mergedToPartyId) denied("RECORD_UNAVAILABLE", "Choose an available party")
}
function guard(key, row, original) {
    const moving = original && original.partyId !== key.partyId
    if (moving && ec.context.sharedMap[transfer] !== row.marketSegmentPartyId)
        denied("RECORD_UNAVAILABLE", "Only a party merge can transfer segment membership")
    if (!original || moving) lockParty(key.partyId)
    periods.guard(segment, {marketSegmentId: key.marketSegmentId}, member, key, "marketSegmentPartyId", row, original, true)
    if (original && find(member, {marketSegmentPartyId: row.marketSegmentPartyId}).useCache(false).one()?.partyId !== original.partyId)
        denied("STALE_REVISION", "This segment membership has moved")
}

// Subtract another membership only where it wins. The receiving party wins ties, an exclusion wins a conflict.
// Retain both sides of a split and genuine gaps, including open bounds on undated imports.
const start = row => ms(row.fromDate) ?? -Infinity
const end = row => ms(row.thruDate) ?? Infinity
const stamp = n => Number.isFinite(n) ? new Date(n) : null
function remaining(row, others, receiving) {
    let spans = [[start(row), end(row)]]
    for (const other of others) {
        const exclude = row.memberKindEnumId === "MspExclude"
        const otherExcludes = other.memberKindEnumId === "MspExclude"
        if (exclude === otherExcludes ? receiving : exclude) continue
        const left = start(other), right = end(other)
        if (left >= right) continue
        spans = spans.flatMap(([from, thru]) => {
            if (thru <= left || right <= from) return [[from, thru]]
            const kept = []
            if (from < left) kept.push([from, left])
            if (thru > right) kept.push([right, thru])
            return kept
        })
    }
    // Keep the ID and audit trail even for a fully absorbed row.
    const cancelled = ms(row.fromDate) ?? ms(row.thruDate) ?? ms(ec.user.nowTimestamp)
    return spans.length ? spans : [[cancelled, cancelled]]
}
function merge(fromPartyId, toPartyId) {
    const source = rows(member, {partyId: fromPartyId})
    const segments = Array.from(new Set(source.map(row => row.marketSegmentId))).sort()
    let moved = 0
    for (const marketSegmentId of segments) {
        find(segment, {marketSegmentId}).forNoKeyUpdate(true).one()
        const from = rows(member, {marketSegmentId, partyId: fromPartyId})
        const to = rows(member, {marketSegmentId, partyId: toPartyId})
        const plan = (row, others, receiving) => ({
            row, receiving, spans: remaining(row, others.filter(item => item.roleTypeId === row.roleTypeId), receiving)
        })
        // Narrow receiving rows first, then move rows and finally make any additional pieces.
        const plans = to.map(row => plan(row, from, true)).concat(from.map(row => plan(row, to, false)))
        for (const {row, receiving, spans} of plans) {
            const [first, last] = spans[0]
            if (receiving && start(row) === first && end(row) === last) continue
            const shared = ec.context.sharedMap
            const before = shared[transfer]
            shared[transfer] = row.marketSegmentPartyId
            try {
                row.set("partyId", toPartyId)
                row.set("fromDate", stamp(first))
                row.set("thruDate", stamp(last))
                row.update()
            } finally {
                shared[transfer] = before
            }
            if (!receiving) moved++
        }
        for (const {row, spans} of plans)
            for (const [first, last] of spans.slice(1))
                call("create#" + member, {
                    marketSegmentId, partyId: toPartyId, roleTypeId: row.roleTypeId,
                    fromDate: stamp(first), thruDate: stamp(last),
                    memberKindEnumId: row.memberKindEnumId, comments: row.comments
                })
    }
    return {moved}
}
;({guard, lockParty, merge})
