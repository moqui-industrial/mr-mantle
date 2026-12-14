// Store administration checks the actor and scope. Lock the store (or group) even for the
// first link. The entity guard also covers direct and cloned rows.
const {find, rows, call, ms, denied} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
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
function schedule(entity, key) {
    const {productStoreId, storeCategoryTypeEnumId} = key
    return rows(entity, singleRoles.includes(storeCategoryTypeEnumId) ? {productStoreId, storeCategoryTypeEnumId} : key)
}

function lock({productStoreGroupId, productStoreId}) {
    const parent = productStoreGroupId
        ? find(S + "ProductStoreGroup", {productStoreGroupId})
        : find(S + "ProductStore", {productStoreId})
    if (!parent.forNoKeyUpdate(true).one()) missing()
}

function guard(name, key, row, original) {
    lock(key)
    const entity = S + name, id = fieldOf(name)
    if (original) {
        const saved = find(entity, {[id]: row[id]}).forUpdate(true).one()
        if (!saved || ms(saved.fromDate) !== ms(original.fromDate) || until(saved) !== until(original))
            denied("STALE_REVISION", "The store assignment changed. Reload before saving")
    }
    const start = ms(row.fromDate)
    if (!Number.isFinite(start) || !(start <= until(row))) denied("VALUE_INVALID", "Check the assignment dates")
    for (const other of schedule(entity, key)) {
        if (other[id] === row[id]) continue
        if (Math.max(start, ms(other.fromDate)) < Math.min(until(row), until(other)))
            denied("DATED_OVERLAP", "Store assignments overlap")
    }
}

// An explicit ID corrects its own period. A new date without an ID schedules a successor.
// The former key remains usable only when it identifies one period in the supplied scope.
function save(entity, key, values, p) {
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
    for (const row of all)
        if (ms(row.fromDate) < fromDate && fromDate < until(row))
            call("update#" + entity, {[id]: row[id], thruDate: fromDate})
    const made = call("create#" + entity, {...key, ...data})
    return {[id]: made[id], fromDate, thruDate: data.thruDate, ended: false}
}

;({save, guard, lock})
