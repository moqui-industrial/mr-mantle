// Store administration checks the actor and scope. Lock the store (or group) even for the
// first link. The entity guard also covers direct and cloned rows.
const {find, rows, call, ms, denied} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const periods = ec.resource.script("component://mr-mantle/service/mantle/PeriodGuard.js")
const S = "mantle.product.store."
const missing = () => denied("RECORD_UNAVAILABLE", "Select the period on this store or group")
const fieldOf = name => name[0].toLowerCase() + name.slice(1) + "Id"
const until = row => ms(row.thruDate) ?? Infinity

// These roles admit one category per store at a time. Selection still requires the
// category, so a stale command cannot end a replacement assigned to another category.
const singleRoles = [
    "PsctHomePage",
    "PsctBrowseRoot",
    "PsctSearch",
    "PsctPromotions",
    "PsctNewProducts",
    "PsctFeatured",
    "PsctViewAllow",
    "PsctPurchaseAllow",
    "PsctAdminAllow"
]
function scheduleKey(key) {
    const {productStoreId, storeCategoryTypeEnumId} = key
    return singleRoles.includes(storeCategoryTypeEnumId) ? {productStoreId, storeCategoryTypeEnumId} : key
}
const schedule = (entity, key) => rows(entity, scheduleKey(key))

const parentOf = ({productStoreGroupId, productStoreId}) =>
    productStoreGroupId ? [S + "ProductStoreGroup", {productStoreGroupId}] : [S + "ProductStore", {productStoreId}]
function lock(key) {
    if (!find(...parentOf(key)).forNoKeyUpdate(true).one()) missing()
}

function guard(name, key, row, original) {
    periods.guard(...parentOf(key), S + name, scheduleKey(key), fieldOf(name), row, original, {partyId: key.partyId, refusals: {
        parent: ["RECORD_UNAVAILABLE", "Select the period on this store or group"],
        stale: ["STALE_REVISION", "The store assignment changed. Reload before saving"],
        dates: ["VALUE_INVALID", "Check the assignment dates"],
        overlap: ["DATED_OVERLAP", "Store assignments overlap"]
    }})
}

// An explicit ID corrects its own period. A new date without an ID schedules a successor.
// The former key remains usable only when it identifies one period in the supplied scope.
function save(entity, key, values, p) {
    periods.lockParties(key.partyId)
    lock(key)
    const now = ms(ec.user.nowTimestamp)
    const id = fieldOf(entity.slice(S.length))
    const all = schedule(entity, key)
    const existing = key.productCategoryId ? all.filter(r => r.productCategoryId === key.productCategoryId) : all
    const matches = existing.filter(row =>
        p[id] ? p[id] === row[id] : p.fromDate != null && ms(p.fromDate) === ms(row.fromDate)
    )
    const setting = id === "productStoreSettingId" || id === "productStoreEmailId"
    const candidates = matches.filter(row => !setting || p[id] || ms(row.fromDate) < until(row))
    if (candidates.length > 1 || (p[id] && !candidates.length)) missing()
    const ending = p.end === true || p.end === "true" || p.end === "Y"
    // A withdrawn future assignment leaves an empty interval. Re-entry at the
    // cancelled start creates another ID instead of reviving the withdrawn row.
    const old = candidates.find(row => p[id] || ending || ms(row.fromDate) < until(row))
    if (ending) {
        const at = ms(p.thruDate) ?? now
        const row = old || (p.fromDate == null && existing.find(r => ms(r.fromDate) <= at && at < until(r)))
        if (!row || ms(row.fromDate) === until(row)) missing()
        const thruDate = ms(row.fromDate) > now ? row.fromDate : at
        if (ms(thruDate) < ms(row.fromDate) || ms(thruDate) >= until(row)) missing()
        call("update#" + entity, {[id]: row[id], thruDate})
        return {[id]: row[id], fromDate: row.fromDate, thruDate, ended: true}
    }
    const fromDate = ms(p.fromDate) ?? ms(old?.fromDate) ?? now
    const thruDate = Object.hasOwn(p, "thruDate") ? ms(p.thruDate) : old?.thruDate ?? null
    if (thruDate != null && ms(thruDate) <= fromDate) denied("VALUE_INVALID", "The end comes after the start")
    const data = {...values, fromDate, thruDate}
    if (old) {
        call("update#" + entity, {...data, [id]: old[id]})
        return {[id]: old[id], fromDate, thruDate, ended: false}
    }
    // A setting replacing a bounded policy inherits its end, including a gap before the next period.
    const before = setting && all.find(row => ms(row.fromDate) < fromDate && fromDate < until(row))
    if (before?.thruDate && thruDate == null) data.thruDate = before.thruDate
    for (const row of all)
        if (ms(row.fromDate) > fromDate && ms(row.fromDate) < until(row) && (!setting || until(data) > ms(row.fromDate)))
            denied("DATED_OVERLAP", "A row of it starts later; end or change that one first")
    // the one it replaces keeps its own reason; why it ended is the audit log's
    const why = values.changeReason ? {thruDate_changeReason: values.changeReason} : {}
    for (const row of all)
        if (ms(row.fromDate) < fromDate && fromDate < until(row))
            call("update#" + entity, {[id]: row[id], thruDate: fromDate, ...why})
    const made = call("create#" + entity, {...key, ...data})
    return {[id]: made[id], fromDate, thruDate: data.thruDate, ended: false}
}

;({save, guard, lock})
