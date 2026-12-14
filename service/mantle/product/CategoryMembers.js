// Prices and tax use past membership. Serialize first assignment, date corrections and successors
// on the product. A category and product may have many periods, never two effective at once.
const {find, denied, ms, active, call} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const entity = "mantle.product.category.ProductCategoryMember"
const end = row => ms(row.thruDate) ?? Infinity
const overlap = () => denied("DATED_OVERLAP", "Assignment overlaps a dated row. Select the membership or end it first")
const missing = () => denied("RECORD_UNAVAILABLE", "Choose a membership on this product and category")
const key = ({productId, productCategoryId}) => ({productId, productCategoryId})

function lock(productId) {
    if (!find("mantle.product.Product", {productId}).forNoKeyUpdate(true).one()) missing()
}

function validate(data, others) {
    const start = ms(data.fromDate)
    const finish = end(data)
    if (!Number.isFinite(start) || !(start <= finish)) denied("VALUE_INVALID", "Check the membership dates")
    if (start === finish) return
    for (const row of others) {
        if (row.productCategoryMemberId === data.productCategoryMemberId || row.productCategoryId !== data.productCategoryId)
            continue
        if (Math.max(start, ms(row.fromDate)) < Math.min(finish, end(row))) overlap()
    }
}

function guard(row, original) {
    lock(row.productId)
    if (original) {
        const saved = find(entity, {productCategoryMemberId: row.productCategoryMemberId}).forUpdate(true).one()
        if (!saved || ms(saved.fromDate) !== ms(original.fromDate) || end(saved) !== end(original))
            denied("STALE_REVISION", "Membership changed while saving. Reload the product")
    }
    validate(row, find(entity, key(row)).list())
}

// Compatibility for services that used the former key. Never pick a period from a partial or
// ambiguous match. Without an explicit start a new assignment can follow cancellation immediately.
function selected(p, rows) {
    const matches = rows.filter(
        row =>
            row.productId === p.productId &&
            row.productCategoryId === p.productCategoryId &&
            (p.productCategoryMemberId
                ? row.productCategoryMemberId === p.productCategoryMemberId
                : p.fromDate != null && ms(row.fromDate) === ms(p.fromDate))
    )
    if (matches.length > 1) denied("DATED_AMBIGUOUS", "Select the membership by ID")
    if (p.productCategoryMemberId && !matches.length) missing()
    return matches[0]
}

// A store schedules a successor by closing the previous assignment. Validate the entire proposed
// change before writing either half, because a bulk request can accept some products and refuse others.
function merchandise(productId, p) {
    lock(productId)
    const scope = {productId, productCategoryId: p.productCategoryId}
    const rows = Array.from(find(entity, scope).list())
    const old = selected({...scope, productCategoryMemberId: p.productCategoryMemberId, fromDate: p.fromDate}, rows)
    const now = ec.user.nowTimestamp
    if (p.end) {
        const at = p.thruDate ?? now
        const matching = old ? [old] : p.fromDate == null ? rows.filter(row => active(row, at)) : []
        if (matching.length !== 1) missing()
        const row = matching[0]
        const future = ms(row.fromDate) > ms(now)
        const until = future && p.thruDate == null ? row.fromDate : at
        if (!active(row, until)) missing()
        const productCategoryMemberId = row.productCategoryMemberId
        call("update#" + entity, {productCategoryMemberId, thruDate: until})
        return {productCategoryMemberId, ended: true}
    }
    const fromDate = p.fromDate ?? old?.fromDate ?? now
    const thruDate = p.thruDate ?? old?.thruDate ?? null
    const data = {...scope, fromDate, thruDate, productCategoryMemberId: old?.productCategoryMemberId}
    if (p.sequenceNum != null || !old) data.sequenceNum = p.sequenceNum ?? null
    if (ms(fromDate) >= end(data)) denied("VALUE_INVALID", "The end comes after the start")
    if (old) {
        validate(data, rows)
        call("update#" + entity, data)
        return {productCategoryMemberId: old.productCategoryMemberId, ended: false}
    }
    const prior = rows.filter(row => ms(row.fromDate) < ms(fromDate) && active(row, fromDate))
    if (prior.length > 1) overlap()
    validate(
        data,
        rows.filter(row => row !== prior[0])
    )
    if (prior.length) call("update#" + entity, {productCategoryMemberId: prior[0].productCategoryMemberId, thruDate: fromDate})
    return {productCategoryMemberId: call("create#" + entity, data).productCategoryMemberId, ended: false}
}

// The legacy add operation means "ensure membership now". A future return remains its own period.
function nextStart(productId, productCategoryId) {
    const next = ec.entity
        .find(entity)
        .condition({productId, productCategoryId})
        .condition("fromDate", ">", ec.user.nowTimestamp)
        .orderBy("fromDate")
        .list()
        .find(row => end(row) > ms(row.fromDate))
    return next?.fromDate ?? null
}

// The REST item path scopes its period ID to the product. Keep the caller's artifact and entity filters.
function item(p, operation) {
    if (operation !== "get") lock(p.productId)
    const row = ec.entity
        .find(entity)
        .condition("productId", p.productId)
        .condition("productCategoryMemberId", p.productCategoryMemberId)
        .list()[0]
    if (!row || (p.productCategoryId && p.productCategoryId !== row.productCategoryId)) missing()
    if (operation === "get") return row.getMap()
    const params = {productCategoryMemberId: row.productCategoryMemberId}
    if (operation === "update")
        for (const name of ["fromDate", "thruDate", "sequenceNum", "quantity", "comments"])
            if (Object.keys(p).includes(name)) params[name] = p[name]
    if (operation === "delete") {
        // Keep evidence for historical pricing and tax. A future assignment is cancelled at its start.
        const now = ec.user.nowTimestamp
        if (end(row) <= ms(now) || end(row) === ms(row.fromDate)) return params
        params.thruDate = ms(row.fromDate) > ms(now) ? row.fromDate : now
    }
    ec.service
        .sync()
        .name("update#" + entity)
        .parameters(params)
        .call()
    return params
}

;({lock, guard, selected, validate, merchandise, nextStart, item})
