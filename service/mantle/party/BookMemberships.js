// Party rows serialize adds, removals, corrections and merges, including the first membership.
// The book services check access before calling these helpers. Only integrity checks bypass filters.
const {denied, ms, find} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const entity = "mantle.party.contact.ContactBookParty"
const memberships = (contactBookId, partyId) => ec.entity.find(entity).condition({contactBookId, partyId})
const end = row => ms(row.thruDate) ?? Infinity
const overlaps = () => denied("BOOK_MEMBERSHIP_OVERLAP", "Resolve overlapping contact book memberships first")

function guard(row, original) {
    const party = find("mantle.party.Party", {partyId: row.partyId}).forUpdate(true).one()
    if (!party || party.mergedToPartyId) denied("PARTY_UNAVAILABLE", "Choose an available party")
    if (party.privateOwnerUserId) {
        const book = find("mantle.party.contact.ContactBook", {contactBookId: row.contactBookId}).one()
        if (book?.visibilityEnumId !== "CbvPersonal" || book.ownerUserId !== party.privateOwnerUserId)
            denied("BOOK_PRIVATE", "A personal contact belongs only in its owner's personal books")
    }
    const start = ms(row.fromDate)
    const finish = end(row)
    if (!Number.isFinite(start) || finish < start) denied("BOOK_MEMBERSHIP_DATES", "Check the dates of this membership")
    // A merge preserves both parties' past, even if they belonged to the same book at the same time.
    // Its own check covers the surviving schedule while it holds both locks.
    if (original && original.partyId !== row.partyId) {
        if (find("mantle.party.Party", {partyId: original.partyId}).one()?.mergedToPartyId !== row.partyId)
            denied("BOOK_MEMBERSHIP_PARTY", "Only a party merge can transfer a membership")
        return
    }
    if (finish === start || (original && start >= ms(original.fromDate) && finish <= end(original))) return
    const rows = memberships(row.contactBookId, row.partyId).disableAuthz()
    if (row.contactBookPartyId) rows.condition("contactBookPartyId", "!=", row.contactBookPartyId)
    if (row.thruDate != null) rows.condition("fromDate", "<", row.thruDate)
    for (const other of rows.list()) {
        if (end(other) > start && end(other) > ms(other.fromDate)) overlaps()
    }
}

function add(contactBookId, partyId, isFavorite, now) {
    const current = memberships(contactBookId, partyId).conditionDate("fromDate", "thruDate", now).limit(2).list()
    if (current.length > 1) overlaps()
    if (current.length) {
        const row = current[0]
        if (isFavorite && row.isFavorite !== isFavorite) {
            row.set("isFavorite", isFavorite)
            row.update()
        }
        return {id: row.contactBookPartyId, added: false}
    }
    const next = memberships(contactBookId, partyId)
        .condition("fromDate", ">", now)
        .orderBy("fromDate")
        .list()
        .find(row => end(row) > ms(row.fromDate))
    const created = ec.service
        .sync()
        .name("create#" + entity)
        .parameters({contactBookId, partyId, fromDate: now, thruDate: next?.fromDate ?? null, isFavorite: isFavorite || null})
        .call()
    return {id: created?.contactBookPartyId, added: true}
}

// Explicit former keys must match exactly one row, including ended ones. An ID or date that is
// no longer current never ends the successor and never removes its group memberships.
function remove(contactBookId, partyIds, contactBookPartyId, fromDate) {
    if (contactBookPartyId) {
        const selected = ec.entity
            .find(entity)
            .condition("contactBookId", contactBookId)
            .condition("contactBookPartyId", contactBookPartyId)
            .one()
        if (!selected || (partyIds.length && !partyIds.includes(selected.partyId))) return {removed: [], count: 0}
        partyIds = [selected.partyId]
    }
    const removed = []
    let count = 0
    for (const partyId of partyIds.sort()) {
        const party = ec.entity.find("mantle.party.Party").condition("partyId", partyId).forUpdate(true).one()
        if (!party || party.mergedToPartyId || (party.privateOwnerUserId && party.privateOwnerUserId !== ec.user.userId)) continue
        const now = ec.user.nowTimestamp
        const query = memberships(contactBookId, partyId)
        if (contactBookPartyId) query.condition("contactBookPartyId", contactBookPartyId)
        if (fromDate != null) query.condition("fromDate", fromDate)
        if (!contactBookPartyId && fromDate == null) query.conditionDate("fromDate", "thruDate", now)
        const selected = query.limit(2).list()
        if (selected.length > 1) denied("BOOK_MEMBERSHIP_AMBIGUOUS", "Choose a membership by ID")
        const row = selected[0]
        if (!row || end(row) <= ms(now) || end(row) === ms(row.fromDate)) continue
        const scheduled = ms(row.fromDate) > ms(now)
        row.set("thruDate", scheduled ? row.fromDate : now)
        row.update()
        count++
        if (!scheduled) removed.push(partyId)
    }
    return {removed, count}
}

// A shared current membership stays a favorite if either was. Close the other in place
// without losing its DAV metadata. Reject a conflicting future schedule before moving anything.
function merge(toPartyId, fromPartyId, write = false) {
    const now = ec.user.nowTimestamp
    const at = ms(now)
    const all = find(entity).condition("partyId", "in", [toPartyId, fromPartyId]).orderBy("fromDate").list()
    const current = new Map()
    const incoming = new Set()
    for (const row of all) {
        if (ms(row.fromDate) > at || at >= end(row)) continue
        if (row.partyId === toPartyId) {
            if (current.has(row.contactBookId)) overlaps()
            current.set(row.contactBookId, row)
        } else {
            if (incoming.has(row.contactBookId)) overlaps()
            incoming.add(row.contactBookId)
        }
    }
    const ends = new Map()
    const moves = []
    for (const row of all) {
        const start = ms(row.fromDate)
        const finish = end(row)
        const from = row.partyId === fromPartyId
        const kept = from && start <= at && at < finish ? current.get(row.contactBookId) : null
        // Closing a longer incoming period now would silently shorten the surviving schedule.
        if (kept && end(kept) < finish) overlaps()
        if (!kept && finish > at && finish > start) {
            if (start < ends.get(row.contactBookId)) overlaps()
            ends.set(row.contactBookId, finish)
        }
        if (from) moves.push({row, kept})
    }
    if (!write) return
    for (const {row, kept} of moves) {
        if (kept) {
            if (row.isFavorite === "Y" && kept.isFavorite !== "Y") {
                kept.set("isFavorite", "Y")
                kept.update()
            }
            row.set("thruDate", now)
        }
        row.set("partyId", toPartyId)
        row.update()
    }
    return moves.length
}

;({guard, add, remove, merge})
