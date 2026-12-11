// The category tree's guarded changes (mr-marble plan/MR-Upgrade.md §6.14; moved from BOSS's
// ironstone.products.CategoryServices): a parent edge stored, moved or ended, and an unused category deleted. Catalog edit
// authority (PRODUCT_CATALOG_EDIT) over both categories of an edge: one of the user's organizations', or a shared one (_NA_
// or no owner) with catalog administration (PRODUCT_CATALOG_ADMIN); another organization's answers as a missing one
// (CATALOG_RECORD_UNAVAILABLE). Edges are dated (ProductCategoryRollup fromDate, thruDate): no category is its own ancestor
// while two edges overlap in time (CATEGORY_CYCLE), and one child and parent pair has no two overlapping edges. Every change
// locks the tree (the ProductCategoryType enumeration type row), so two moves cannot make a cycle between them.
//
// An occurrence names a place in the tree, the path from a root: a URI-encoded JSON list of [productCategoryId, the edge's
// fromDate in epoch millis] pairs, the root's with no date. BOSS's tree and Marble's send it, so a move changes the edge the
// user saw, never another parent of the same category.
const policy = () => ec.resource.script("component://mr-mantle/service/mantle/product/CatalogPolicy.js")
const R = "mantle.product.category.ProductCategoryRollup",
    CAT = "mantle.product.category.ProductCategory"
const find = (n, p = {}) => policy().find(n, p),
    one = (n, p) => policy().one(n, p),
    rows = (n, p = {}) => policy().rows(n, p),
    call = (n, p = {}) => policy().call(n, p),
    ms = v => policy().ms(v)
const now = () => ms(ec.user.nowTimestamp)
const current = (row, at = now()) =>
    (ms(row.fromDate) == null || ms(row.fromDate) <= at) && (ms(row.thruDate) == null || ms(row.thruDate) > at)
const shared = owner => !owner || owner === "_NA_"
// A category the user reads (write: also changes; a shared one needs catalog administration), else an error.
function category(id, s, write) {
    const r = id ? one(CAT, {productCategoryId: id}) : null
    if (!r || (!s.systemAdmin && !s.ownerPartyIds.includes(r.ownerPartyId || "_NA_")))
        throw new Error("CATALOG_RECORD_UNAVAILABLE: Catalog category " + (id || "") + " is not available")
    if (write && shared(r.ownerPartyId) && !s.admin && !s.systemAdmin)
        throw new Error("PERMISSION_DENIED: A shared category's tree changes with catalog administration (PRODUCT_CATALOG_ADMIN)")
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
    find("moqui.basic.EnumerationType", {enumTypeId: "ProductCategoryType"}).forUpdate(true).one()
}
// No path up from parent reaches child while the edges overlap [from, thru); ignore is the edge being changed.
function assertAcyclic(child, parent, from, thru, ignore) {
    const all = rows(R).filter(
        row =>
            !ignore ||
            !(
                row.productCategoryId === ignore.productCategoryId &&
                row.parentProductCategoryId === ignore.parentProductCategoryId &&
                ms(row.fromDate) === ms(ignore.fromDate)
            )
    )
    const walk = (id, low, high, path) => {
        if (id === child) throw new Error("CATEGORY_CYCLE: Category cycle: " + path.concat(id).join(" → "))
        if (path.length >= 100 || path.includes(id))
            throw new Error("CATEGORY_CYCLE: Invalid existing category path: " + path.concat(id).join(" → "))
        for (const edge of all.filter(row => row.productCategoryId === id)) {
            const a = Math.max(low, ms(edge.fromDate) ?? -Infinity),
                b = Math.min(high, ms(edge.thruDate) ?? Infinity)
            if (a < b) walk(edge.parentProductCategoryId, a, b, path.concat(id))
        }
    }
    walk(parent, from, thru, [])
}
// store#CategoryParent: a new edge, or the edge of that fromDate changed (its thruDate and sequenceNum, each kept when not
// given).
function storeParent(p, s = policy().scope({}, "edit"), locked = false) {
    category(p.productCategoryId, s, true)
    category(p.parentProductCategoryId, s, true)
    if (!locked) graphLock()
    const from = p.fromDate || ec.user.nowTimestamp,
        old = p.fromDate
            ? one(R, {productCategoryId: p.productCategoryId, parentProductCategoryId: p.parentProductCategoryId, fromDate: from})
            : null,
        has = name => Object.keys(p).includes(name),
        thru = has("thruDate") ? p.thruDate || null : old ? old.thruDate : null,
        sequenceNum = has("sequenceNum") ? (p.sequenceNum === "" ? null : p.sequenceNum) : old ? old.sequenceNum : null
    if (ms(thru) != null && ms(thru) <= ms(from)) throw new Error("DATE_RANGE: A category edge's end must follow its start")
    for (const row of rows(R, {productCategoryId: p.productCategoryId, parentProductCategoryId: p.parentProductCategoryId})) {
        if (
            ms(row.fromDate) !== ms(from) &&
            Math.max(ms(row.fromDate), ms(from)) < Math.min(ms(row.thruDate) ?? Infinity, ms(thru) ?? Infinity)
        )
            throw new Error("EDGE_OVERLAP: This parent edge already overlaps that interval")
    }
    assertAcyclic(p.productCategoryId, p.parentProductCategoryId, ms(from), ms(thru) ?? Infinity, {
        productCategoryId: p.productCategoryId,
        parentProductCategoryId: p.parentProductCategoryId,
        fromDate: from
    })
    call((old ? "update#" : "create#") + R, {
        productCategoryId: p.productCategoryId,
        parentProductCategoryId: p.parentProductCategoryId,
        fromDate: from,
        thruDate: thru,
        sequenceNum
    })
    return {productCategoryId: p.productCategoryId, parentProductCategoryId: p.parentProductCategoryId, fromDate: from}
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
// Each category of a path readable, and each step an edge of that date current at the date.
function checkPath(parts, s, at) {
    for (let index = 0; index < parts.length; index++) {
        category(parts[index][0], s, false)
        if (index === 0) continue
        const edge = one(R, {
            productCategoryId: parts[index][0],
            parentProductCategoryId: parts[index - 1][0],
            fromDate: String(Number(parts[index][1]))
        })
        if (!edge || !current(edge, at)) throw new Error("OCCURRENCE_CHANGED: Category occurrence changed; reload the tree")
    }
}
// move#CategoryParent: the edge to the original parent (originalParentProductCategoryId and its fromDate; none for a root)
// ends at effectiveDate and an edge to the new parent starts then, the category's other parents unchanged; or, under the
// same parent, its place among the siblings (previousSiblingId, an occurrence; empty for the first).
function move(p) {
    const s = policy().scope({}, "edit")
    category(p.productCategoryId, s, true)
    graphLock()
    const oldParent = p.originalParentProductCategoryId || null,
        old = oldParent
            ? one(R, {productCategoryId: p.productCategoryId, parentProductCategoryId: oldParent, fromDate: p.fromDate})
            : null
    if (oldParent && (!p.fromDate || !old)) throw new Error("EDGE_CHANGED: Category edge changed; reload before moving it")
    if (oldParent) category(oldParent, s, true)
    if (!oldParent && rows(R, {productCategoryId: p.productCategoryId}).some(row => current(row)))
        throw new Error("EDGE_CHANGED: This category has a parent now; reload, or add a parent")
    const at = ms(p.asOfDate) ?? now(),
        parts = parseOccurrence(p.parentOccurrenceId),
        newParent = p.parentProductCategoryId || (parts.length ? parts[parts.length - 1][0] : null)
    if (newParent) category(newParent, s, true)
    if (parts.length) checkPath(parts, s, at)
    if (p.occurrenceId) {
        const selected = parseOccurrence(p.occurrenceId),
            last = selected[selected.length - 1]
        if (
            !last ||
            last[0] !== p.productCategoryId ||
            (selected.length > 1 ? selected[selected.length - 2][0] : null) !== oldParent ||
            (old && Number(last[1]) !== ms(old.fromDate))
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
            previous = siblings.findIndex(row => row.productCategoryId === last?.[0] && ms(row.fromDate) === Number(last?.[1]))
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
                    throw new Error(
                        "PERMISSION_DENIED: This order has no gap; an administrator must renumber the shared siblings"
                    )
                for (let index = 0; index < siblings.length; index++)
                    call("update#" + R, {
                        productCategoryId: siblings[index].productCategoryId,
                        parentProductCategoryId: newParent,
                        fromDate: siblings[index].fromDate,
                        sequenceNum: (index + 1) * 10
                    })
                sequence = (previous + 1) * 10 + 5
            }
        }
    }
    if (oldParent === newParent) {
        if (old)
            call("update#" + R, {
                productCategoryId: p.productCategoryId,
                parentProductCategoryId: oldParent,
                fromDate: old.fromDate,
                sequenceNum: sequence
            })
        return {productCategoryId: p.productCategoryId, parentProductCategoryId: newParent}
    }
    const effective = p.effectiveDate || ec.user.nowTimestamp
    if (old && ms(effective) < ms(old.fromDate)) throw new Error("DATE_RANGE: The move's date precedes the edge's start")
    if (old) {
        // the old edge ends first, so the new one is checked against the tree as it will be
        if (ms(effective) === ms(old.fromDate))
            call("delete#" + R, {
                productCategoryId: p.productCategoryId,
                parentProductCategoryId: oldParent,
                fromDate: old.fromDate
            })
        else
            call("update#" + R, {
                productCategoryId: p.productCategoryId,
                parentProductCategoryId: oldParent,
                fromDate: old.fromDate,
                thruDate: effective
            })
    }
    if (newParent)
        storeParent(
            {
                productCategoryId: p.productCategoryId,
                parentProductCategoryId: newParent,
                fromDate: effective,
                thruDate: old?.thruDate || null,
                sequenceNum: sequence
            },
            s,
            true
        )
    return {productCategoryId: p.productCategoryId, parentProductCategoryId: newParent}
}
// expire#CategoryParent: an effective edge ends now; operation delete removes an edge that has not started.
function expireParent(p, s = policy().scope({}, "edit")) {
    category(p.productCategoryId, s, true)
    category(p.parentProductCategoryId, s, true)
    graphLock()
    const key = {productCategoryId: p.productCategoryId, parentProductCategoryId: p.parentProductCategoryId, fromDate: p.fromDate}
    const old = p.fromDate ? one(R, key) : null
    if (p.operation === "delete") {
        if (!old || ms(old.fromDate) <= now())
            throw new Error("EDGE_EFFECTIVE: Only a future category edge may be removed; end an effective one")
        call("delete#" + R, key)
        return {productCategoryId: p.productCategoryId, fromDate: old.fromDate}
    }
    if (!old || !current(old) || ms(old.fromDate) >= now())
        throw new Error("EDGE_CHANGED: The effective category edge changed; reload before ending it")
    call("update#" + R, Object.assign({}, key, {thruDate: ec.user.nowTimestamp}))
    return {productCategoryId: p.productCategoryId, fromDate: old.fromDate}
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
    ["mantle.product.category.ProductCategoryParty", "productCategoryId"],
    ["mantle.product.ProductPriceRule", "productCategoryId"],
    ["mantle.order.OrderItem", "productCategoryId"],
    ["mantle.ledger.config.ProductCategoryGlAccount", "productCategoryId"],
    ["mantle.other.tax.TaxAuthorityCategory", "productCategoryId"],
    ["mantle.other.tax.TaxAuthorityRate", "productCategoryId"],
    ["mantle.facility.PutawayRule", "productCategoryId"],
    ["mantle.facility.CountSchedule", "productCategoryId"],
    ["mantle.account.invoice.InvoiceMatchPolicy", "productCategoryId"],
    ["mantle.order.purchase.PurchaseApprovalPolicy", "productCategoryId"],
    ["mantle.order.return.ReturnPolicy", "productCategoryId"],
    ["mantle.product.quality.InspectionTemplate", "productCategoryId"],
    ["mantle.marketing.segment.MarketInterest", "productCategoryId"],
    ["mantle.request.support.ServiceKnowledgeSource", "productCategoryId"],
    ["mantle.sales.forecast.SalesForecastDetail", "productCategoryId"],
    ["mantle.sales.need.PartyNeed", "productCategoryId"]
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
;({execute, storeParent, expireParent, firstUse})
