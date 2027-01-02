// The category tree's guarded changes (mr-marble plan/MR-Upgrade.md §6.14; moved from BOSS's
// ironstone.products.CategoryServices): a parent edge stored, moved or ended, and an unused category deleted. Catalog edit
// authority (PRODUCT_CATALOG_EDIT) over both categories of an edge: one of the user's organizations', or a shared one (_NA_
// or no owner) with catalog administration (PRODUCT_CATALOG_ADMIN); another organization's answers as a missing one
// (CATALOG_RECORD_UNAVAILABLE). Edges are dated (ProductCategoryRollup fromDate, thruDate): no category is its own ancestor
// while two edges overlap in time (CATEGORY_CYCLE), and one child and parent pair has no two overlapping edges. Every change
// locks the tree (the ProductCategoryType enumeration type row), so two moves cannot make a cycle between them.
//
// An occurrence names a place in the tree, the path from a root: a URI-encoded JSON list of [productCategoryId,
// productCategoryRollupId] pairs, the root's with no edge. BOSS's tree and Marble's send it, so a move changes the edge the
// user saw, never another parent of the same category.
const policy = () => ec.resource.script("component://mr-mantle/service/mantle/product/CatalogPolicy.js")
const R = "mantle.product.category.ProductCategoryRollup",
    CAT = "mantle.product.category.ProductCategory"
const find = (n, p = {}) => policy().find(n, p),
    one = (n, p) => policy().one(n, p),
    rows = (n, p = {}) => policy().rows(n, p),
    call = (n, p = {}) => policy().call(n, p)
const {ms, active: current, denied} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const periods = ec.resource.script("component://mr-mantle/service/mantle/PeriodGuard.js")
const now = () => ms(ec.user.nowTimestamp)
const shared = owner => !owner || owner === "_NA_"
// A category the user reads (write: also changes; a shared one needs catalog administration), else an error.
function category(id, s, write) {
    const r = id ? one(CAT, {productCategoryId: id}) : null
    if (!r || (!s.systemAdmin && !s.ownerPartyIds.includes(r.ownerPartyId || "_NA_")))
        throw new Error("CATALOG_RECORD_UNAVAILABLE: Catalog category " + (id || "") + " is not available")
    if (write && shared(r.ownerPartyId) && !s.admin && !s.systemAdmin)
        denied("PERMISSION_DENIED", "A shared category's tree changes with catalog administration (PRODUCT_CATALOG_ADMIN)")
    return r
}
function quietly(id, s, write) {
    try {
        return category(id, s, write)
    } catch (e) {
        return null
    }
}
function graphLock() {
    if (!find("moqui.basic.EnumerationType", {enumTypeId: "ProductCategoryType"}).forNoKeyUpdate(true).one())
        throw new Error("CATEGORY_TREE_UNAVAILABLE: Missing ProductCategoryType")
}
// the most parent edges one change reads on its way up the tree
const edgeLimit = 10000
// No path up from parent reaches child while the edges overlap [from, thru); ignore is the edge being changed. A category found
// free of a cycle for a period is not walked again for it.
function assertAcyclic(child, parent, from, thru, ignore) {
    const parents = new Map()
    for (const row of rows(R)) {
        if (row.productCategoryRollupId === ignore) continue
        if (!parents.has(row.productCategoryId)) parents.set(row.productCategoryId, [])
        parents.get(row.productCategoryId).push(row)
    }
    const free = new Set()
    let edgeCount = 0
    const walk = (id, low, high, path) => {
        if (id === child) throw new Error("CATEGORY_CYCLE: Category cycle: " + path.concat(id).join(" → "))
        if (path.length >= 100 || path.includes(id))
            throw new Error("CATEGORY_CYCLE: Invalid existing category path: " + path.concat(id).join(" → "))
        const key = JSON.stringify([id, String(low), String(high)])
        if (free.has(key)) return
        for (const edge of parents.get(id) || []) {
            if (++edgeCount > edgeLimit)
                denied("CATEGORY_TREE_LIMIT", "The categories above this one have more than " + edgeLimit + " parent links")
            const a = Math.max(low, ms(edge.fromDate) ?? -Infinity),
                b = Math.min(high, ms(edge.thruDate) ?? Infinity)
            if (a < b) walk(edge.parentProductCategoryId, a, b, path.concat(id))
        }
        free.add(key)
    }
    walk(parent, from, thru, [])
}
const refusals = {
    parent: ["CATEGORY_TREE_UNAVAILABLE", "Missing ProductCategoryType"],
    stale: ["EDGE_CHANGED", "Category edge changed. Reload before saving"],
    dates: ["DATE_RANGE", "Check the category edge dates"],
    overlap: ["EDGE_OVERLAP", "This parent edge already overlaps that interval"]
}
// Entity writes from both catalog editors and merchandising serialize against the same graph.
function guard(row, original) {
    const {productCategoryId, parentProductCategoryId, productCategoryRollupId} = row
    const checked = periods.guard("moqui.basic.EnumerationType", {enumTypeId: "ProductCategoryType"}, R,
        {productCategoryId, parentProductCategoryId}, "productCategoryRollupId", row, original, {refusals})
    // an empty or shorter interval and a sequence change cannot make a cycle
    if (!checked) return
    const thru = ms(row.thruDate) ?? Infinity
    assertAcyclic(productCategoryId, parentProductCategoryId, ms(row.fromDate), thru, productCategoryRollupId)
}
function changed() {
    throw new Error("EDGE_CHANGED: Category edge changed. Reload before saving")
}
// A supplied ID is never allowed to fall through to a successor or a different parent.
// Legacy callers may identify an unambiguous period by the original child, parent and exact start.
function selected(p, parentProductCategoryId) {
    const {productCategoryId, productCategoryRollupId, fromDate} = p
    if (productCategoryRollupId) {
        const row = one(R, {productCategoryRollupId})
        if (!row || row.productCategoryId !== productCategoryId || row.parentProductCategoryId !== parentProductCategoryId)
            changed()
        return row
    }
    if (fromDate == null) return null
    const matches = rows(R, {productCategoryId, parentProductCategoryId, fromDate})
    if (matches.length > 1) changed()
    return matches[0] || null
}
function storeParent(p, s = policy().scope({}, "edit"), moving = false) {
    const {productCategoryId, parentProductCategoryId} = p
    category(productCategoryId, s, true)
    category(parentProductCategoryId, s, true)
    if (!moving) graphLock()
    const old = moving ? null : selected(p, parentProductCategoryId)
    const fromDate = p.fromDate ?? old?.fromDate ?? ec.user.nowTimestamp
    const thruDate = Object.hasOwn(p, "thruDate") ? p.thruDate ?? null : old?.thruDate ?? null
    const sequenceNum = Object.hasOwn(p, "sequenceNum") ? p.sequenceNum : old?.sequenceNum
    if (thruDate != null && ms(thruDate) <= ms(fromDate))
        throw new Error("DATE_RANGE: A category edge's end must follow its start")
    const data = {fromDate, thruDate, sequenceNum: sequenceNum === "" ? null : sequenceNum}
    const productCategoryRollupId = old?.productCategoryRollupId ??
        call("create#" + R, {...data, productCategoryId, parentProductCategoryId}).productCategoryRollupId
    if (old) call("update#" + R, {...data, productCategoryRollupId})
    return {productCategoryRollupId, productCategoryId, parentProductCategoryId, fromDate}
}
function parseOccurrence(value) {
    if (!value) return []
    try {
        const parts = JSON.parse(decodeURIComponent(value))
        if (
            !Array.isArray(parts) ||
            parts.length > 100 ||
            parts.some(part => !Array.isArray(part) || typeof part[0] !== "string")
        )
            throw new Error("shape")
        return parts
    } catch (e) {
        throw new Error("OCCURRENCE_CHANGED: Category occurrence changed; reload the tree")
    }
}
// A string is a stable ID. Only old clients used a numeric epoch in this position.
function matchesStep(row, selector) {
    return typeof selector === "number" ? ms(row.fromDate) === selector : row.productCategoryRollupId === selector
}
function pathChanged() {
    throw new Error("OCCURRENCE_CHANGED: Category occurrence changed. Reload the tree")
}
function checkPath(parts, s, at) {
    for (let index = 0; index < parts.length; index++) {
        const [productCategoryId, selector] = parts[index]
        category(productCategoryId, s, false)
        if (!index) {
            if (rows(R, {productCategoryId}).some(row => current(row, at) && quietly(row.parentProductCategoryId, s, false)))
                pathChanged()
            continue
        }
        const matches = rows(R, {productCategoryId, parentProductCategoryId: parts[index - 1][0]})
            .filter(row => matchesStep(row, selector))
        if (matches.length !== 1 || !current(matches[0], at)) pathChanged()
    }
}
// move#CategoryParent: the selected edge to the original parent (none for a root)
// ends at effectiveDate and an edge to the new parent starts then, the category's other parents unchanged; or, under the
// same parent, its place among the siblings (previousSiblingId, an occurrence; empty for the first).
function move(p) {
    const s = policy().scope({}, "edit")
    category(p.productCategoryId, s, true)
    graphLock()
    const oldParent = p.originalParentProductCategoryId || null
    if (oldParent) category(oldParent, s, true)
    const old = oldParent ? selected(p, oldParent) : null
    if (oldParent && !old) changed()
    if (!oldParent && (p.productCategoryRollupId || rows(R, {productCategoryId: p.productCategoryId}).some(row => current(row))))
        changed()
    const at = ms(p.asOfDate) ?? now(),
        parts = parseOccurrence(p.parentOccurrenceId),
        newParent = p.parentProductCategoryId || (parts.length ? parts[parts.length - 1][0] : null)
    if (newParent) category(newParent, s, true)
    if (parts.length) {
        if (newParent !== parts[parts.length - 1][0]) pathChanged()
        checkPath(parts, s, at)
    }
    if (p.occurrenceId) {
        const path = parseOccurrence(p.occurrenceId),
            last = path[path.length - 1]
        checkPath(path, s, at)
        if (
            !last ||
            last[0] !== p.productCategoryId ||
            (path.length > 1 ? path[path.length - 2][0] : null) !== oldParent ||
            (old && !matchesStep(old, last[1]))
        )
            throw new Error("OCCURRENCE_CHANGED: Category occurrence changed; reload before moving it")
    }
    if (old && !current(old, at)) throw new Error("EDGE_NOT_EFFECTIVE: Only an effective parent edge can be moved")
    const ordering = Object.keys(p).includes("previousSiblingId") && p.previousSiblingId !== undefined
    let sequence = Number(old?.sequenceNum || 0)
    if (oldParent !== newParent || ordering) {
        if (!newParent && ordering)
            throw new Error("ROOT_ORDER: Root categories are sorted by name; move to a parent to place a category among siblings")
        const name = id => String(one(CAT, {productCategoryId: id})?.categoryName || "")
        const siblings = newParent
            ? rows(R, {parentProductCategoryId: newParent})
                  .filter(
                      row =>
                          row.productCategoryId !== p.productCategoryId &&
                          current(row, ms(p.effectiveDate) ?? now()) &&
                          quietly(row.productCategoryId, s, false)
                  )
                  .sort(
                      (a, b) =>
                          Number(a.sequenceNum || 0) - Number(b.sequenceNum || 0) ||
                          name(a.productCategoryId).localeCompare(name(b.productCategoryId))
                  )
            : []
        let previous = ordering ? -1 : siblings.length - 1
        if (p.previousSiblingId) {
            const path = parseOccurrence(p.previousSiblingId),
                last = path[path.length - 1]
            checkPath(path, s, ms(p.effectiveDate) ?? now())
            previous = siblings.findIndex(row => row.productCategoryId === last?.[0] && matchesStep(row, last?.[1]))
            if (previous < 0) throw new Error("OCCURRENCE_CHANGED: The previous sibling changed; reload before moving")
        }
        if (previous < 0) sequence = siblings.length ? Number(siblings[0].sequenceNum || 0) - 10 : 10
        else if (previous === siblings.length - 1) sequence = Number(siblings[previous].sequenceNum || 0) + 10
        else {
            const left = Number(siblings[previous].sequenceNum || 0),
                right = Number(siblings[previous + 1].sequenceNum || 0)
            if (right - left > 1) sequence = Math.floor((left + right) / 2)
            else {
                // renumber only when the user may change every sibling's edge
                if (siblings.some(row => !quietly(row.productCategoryId, s, true)))
                    denied("PERMISSION_DENIED", "This order has no gap; an administrator must renumber the shared siblings")
                for (let index = 0; index < siblings.length; index++)
                    call("update#" + R, {
                        productCategoryRollupId: siblings[index].productCategoryRollupId,
                        sequenceNum: (index + 1) * 10
                    })
                sequence = (previous + 1) * 10 + 5
            }
        }
    }
    const effective = p.effectiveDate ?? ec.user.nowTimestamp
    if (old && ms(effective) < ms(old.fromDate)) throw new Error("DATE_RANGE: The move's date precedes the edge's start")
    if (old && !current(old, ms(effective))) changed()
    let productCategoryRollupId = old?.productCategoryRollupId ?? null
    if (oldParent === newParent) {
        if (old) call("update#" + R, {productCategoryRollupId, sequenceNum: sequence})
    } else {
        // End first so the new edge is checked against the resulting graph. Same-tick moves retain an empty period.
        if (old) call("update#" + R, {productCategoryRollupId, thruDate: effective})
        if (newParent) {
            const moved = storeParent({
                productCategoryId: p.productCategoryId,
                parentProductCategoryId: newParent,
                fromDate: effective,
                thruDate: old?.thruDate ?? null,
                sequenceNum: sequence
            }, s, true)
            productCategoryRollupId = moved.productCategoryRollupId
        } else productCategoryRollupId = null
    }
    return {productCategoryRollupId, productCategoryId: p.productCategoryId, parentProductCategoryId: newParent}
}
// expire#CategoryParent: an effective edge ends now; operation delete removes an edge that has not started.
function expireParent(p, s = policy().scope({}, "edit")) {
    category(p.productCategoryId, s, true)
    category(p.parentProductCategoryId, s, true)
    graphLock()
    const old = selected(p, p.parentProductCategoryId)
    if (!old) changed()
    const key = {productCategoryRollupId: old.productCategoryRollupId}
    if (p.operation === "delete") {
        if (ms(old.fromDate) <= now())
            throw new Error("EDGE_EFFECTIVE: Only a future category edge may be removed. End an effective one")
        call("delete#" + R, key)
    } else {
        if (!current(old)) changed()
        call("update#" + R, {...key, thruDate: ec.user.nowTimestamp})
    }
    return {...key, productCategoryId: p.productCategoryId, fromDate: old.fromDate}
}
// What uses a category: then it is ended (its edges and memberships), not deleted.
const categoryUses = [
    ["mantle.product.category.ProductCategoryMember", "productCategoryId"],
    [R, "productCategoryId"],
    [R, "parentProductCategoryId"],
    ["mantle.product.feature.ProductCategoryFeatGrpAppl", "productCategoryId"],
    ["mantle.product.store.ProductStoreCategory", "productCategoryId"],
    ["mantle.product.store.ProductStoreFeed", "productCategoryId"],
    ["mantle.product.category.ProductCategoryContent", "productCategoryId"],
    ["mantle.product.category.ProductCategoryIdent", "productCategoryId"],
    ["mantle.product.ProductPriceRule", "productCategoryId"],
    ["mantle.order.OrderItem", "productCategoryId"],
    ["mantle.ledger.config.ProductCategoryGlAccount", "productCategoryId"],
    ["mantle.other.tax.TaxAuthorityCategory", "productCategoryId"],
    ["mantle.other.tax.TaxAuthorityRate", "productCategoryId"],
    ["mantle.facility.PutawayRule", "productCategoryId"],
    ["mantle.facility.CountSchedule", "productCategoryId"],
    ["mantle.account.invoice.InvoiceMatchPolicy", "productCategoryId"],
    ["mantle.order.purchase.PurchaseApprovalRule", "productCategoryId"],
    ["mantle.order.return.ReturnPolicy", "productCategoryId"],
    ["mantle.product.quality.InspectionTemplate", "productCategoryId"],
    ["mantle.request.support.ServiceKnowledgeSource", "productCategoryId"],
    ["mantle.sales.forecast.SalesForecastDetail", "productCategoryId"]
]
// The first use of a category, as [entity, field], or null.
function firstUse(productCategoryId) {
    for (const [entity, field] of categoryUses) if (find(entity, {[field]: productCategoryId}).count()) return [entity, field]
    return null
}
// delete#UnusedCategory: a category nothing uses, ever (an ended edge or membership counts).
function deleteUnused(p) {
    const s = policy().scope({}, "edit")
    category(p.productCategoryId, s, true)
    graphLock()
    const use = firstUse(p.productCategoryId)
    if (use)
        throw new Error(
            "CATEGORY_USED: Category " + p.productCategoryId + " is used by " + use[0] + "; end its relationships instead"
        )
    call("delete#" + CAT, {productCategoryId: p.productCategoryId})
    return {productCategoryId: p.productCategoryId}
}
function execute(op, p) {
    const operations = {storeParent: q => storeParent(q), move, expireParent: q => expireParent(q), deleteUnused}
    if (!operations[op]) throw new Error("Unknown category tree operation " + op)
    return operations[op](p || {})
}
;({execute, storeParent, expireParent, firstUse, guard, graphLock, matchesStep})
