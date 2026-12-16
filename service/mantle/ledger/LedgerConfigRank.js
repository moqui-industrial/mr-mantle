// The row of a posting match table (plans/archive/Data-Model-Review.md K2, R5; Accounting.md 2.3): within one table the nearest
// organization first (the posting organization, then its rollup parents by distance, as of the posting's date), then the most
// specific row within that organization (a dimension of the exact value before one of any value: E, or empty). Two rows of one
// rank that answer differently are a conflict and refused (LEDGER_CONFIG_CONFLICT, naming both), so the row a posting takes
// never depends on the order rows were inserted. The order of the tables is the lookup's own: this ranks within one.
const {find, call, denied} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const ANY = ["E", "", null, undefined]

// The organization and its parents by distance: [[organization], [its parents], [theirs], ...], each organization once, at its
// nearest distance. The rollup is read as of asOfDate, or as of now for a date before the organization's first rollup (the rule of
// expand#ParentOrganizationList).
function organizationLevels(organizationPartyId, asOfDate) {
    let date = asOfDate || null
    if (date)
        date = call("mantle.ledger.LedgerServices.find#PartyAcctgPreference", {organizationPartyId, asOfDate: date}).rollupDate
    const at = date || ec.user.nowTimestamp
    const seen = new Set([organizationPartyId])
    const levels = [[organizationPartyId]]
    for (let level = levels[0]; level.length; ) {
        const next = []
        for (const fromPartyId of level)
            for (const rel of Array.from(
                find("mantle.party.PartyRelationship", {
                    fromPartyId,
                    relationshipTypeEnumId: "PrtOrgRollup",
                    fromRoleTypeId: "OrgInternal",
                    toRoleTypeId: "OrgInternal"
                })
                    .conditionDate("fromDate", "thruDate", at)
                    .useCache(true)
                    .list()
            ))
                if (!seen.has(rel.toPartyId)) {
                    seen.add(rel.toPartyId)
                    next.push(rel.toPartyId)
                }
        if (next.length) levels.push(next)
        level = next
    }
    return levels
}

// The best of rows found for the organizations of levels. dimensions: [[field, value]] of the dimensions a row may leave any; a
// row matches when each is the value or any. outputs: the fields that are the row's answer; idField names a row in a conflict.
function rank(entityName, found, levels, {dimensions = [], outputs = ["glAccountId"], idField} = {}) {
    const rows = Array.from(found || [])
    const exact = row => {
        let count = 0
        for (const [field, value] of dimensions) {
            if (row[field] === value) count++
            else if (!ANY.includes(row[field])) return -1
        }
        return count
    }
    for (const level of levels) {
        const scored = rows
            .filter(row => level.includes(row.organizationPartyId))
            .map(row => ({row, score: exact(row)}))
            .filter(entry => entry.score >= 0)
        if (!scored.length) continue
        const top = Math.max(...scored.map(entry => entry.score))
        const best = scored.filter(entry => entry.score === top).map(entry => entry.row)
        const answer = row => JSON.stringify(outputs.map(field => row[field] ?? null))
        const other = best.find(row => answer(row) !== answer(best[0]))
        if (other) {
            const name = row => (idField ? row[idField] : null) || row.organizationPartyId
            denied(
                "LEDGER_CONFIG_CONFLICT",
                entityName.split(".").pop() +
                    " rows " +
                    name(best[0]) +
                    " and " +
                    name(other) +
                    " match equally and answer differently"
            )
        }
        return best[0]
    }
    return null
}

// The row of a table for the organization: match the fields every row must equal, dimensions those a row may leave any.
// levels: the organization's levels when the caller has them (organizationLevels), else read as of asOfDate.
function best(entityName, organizationPartyId, {match = {}, dimensions = [], outputs, asOfDate, levels} = {}) {
    levels = levels || organizationLevels(organizationPartyId, asOfDate)
    const rows = Array.from(find(entityName, match).condition("organizationPartyId", "in", levels.flat()).useCache(true).list())
    const short = entityName.split(".").pop()
    return rank(entityName, rows, levels, {
        dimensions,
        outputs,
        idField: short.charAt(0).toLowerCase() + short.slice(1) + "Id"
    })
}

;({organizationLevels, rank, best})
