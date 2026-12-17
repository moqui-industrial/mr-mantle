// One product may leave a category and return. IDs survive date corrections, and selectors stay under the product.
const entity = "mantle.product.category.ProductCategoryMember"
const catalog = "mantle.product.CatalogRecordServices."
const now = Date.now()
const productId = "PCM_SPEC_A"
const productCategoryId = "PCM_SPEC_CATEGORY"
const key = {productId, productCategoryId}
const row = productCategoryMemberId => ec.entity.find(entity).condition({productCategoryMemberId}).one()
const refusal = (name, p) => {
    try {
        call(name, p)
        return ""
    } catch (e) {
        ec.message.clearErrors()
        return String(e.message)
    }
}
spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        for (const id of [productId, "PCM_SPEC_B", "PCM_SPEC_RACE", "PCM_SPEC_REST", "PCM_SPEC_END"])
            call("create#mantle.product.Product", {
                productId: id,
                productName: id,
                productTypeEnumId: "PtDigital",
                ownerPartyId: "ORG_ZIZI_SERVICES"
            })
        call("create#mantle.product.category.ProductCategory", {
            productCategoryId,
            categoryName: "Memberships",
            productCategoryTypeEnumId: "PctCatalog",
            ownerPartyId: "ORG_ZIZI_SERVICES"
        })
    },
    setup() {
        ec.artifactExecution.disableAuthz()
        ec.user.setEffectiveTime(now)
    },
    cleanup() {
        ec.user.setEffectiveTime(null)
        ec.message.clearErrors()
        ec.artifactExecution.enableAuthz()
    }
})
feature("catalog preview and save correct a period by ID without colliding with an adjacent row", {
    when() {
        const p = {...key, kind: "category"}
        const save = catalog + "store#CatalogRow"
        const a = call(save, {...p, fromDate: now - 300, thruDate: now - 200}).productCategoryMemberId
        const b = call(save, {...p, fromDate: now - 100, thruDate: now + 200}).productCategoryMemberId
        const correction = {...p, productCategoryMemberId: b, fromDate: now - 200}
        const preview = call(catalog + "validate#CatalogRow", correction)
        call(save, correction)
        const overlap = refusal(save, {...correction, fromDate: now - 201})
        const wrong = refusal(save, {...correction, productId: "PCM_SPEC_B"})
        const end = call(save, {...p, productCategoryMemberId: b, operation: "expire"})
        const repeat = call(save, p)
        return {a, b, preview, overlap, wrong, end, repeat, rows: [a, b, repeat.productCategoryMemberId].map(row)}
    },
    then(r) {
        new Set([r.a, r.b, r.repeat.productCategoryMemberId]).size === 3
        r.preview.normalizedParameters.productCategoryMemberId === r.b
        r.end.productCategoryMemberId === r.b
        r.overlap.includes("DATED_OVERLAP")
        r.wrong.length > 0
        Number(r.rows[0].thruDate) === now - 200
        Number(r.rows[1].fromDate) === now - 200
        Number(r.rows[1].thruDate) === now
        Number(r.rows[2].fromDate) === now
    }
})
feature("the entity guard serializes first membership, including independent writers", {
    when() {
        const p = {...key, productId: "PCM_SPEC_RACE"}
        const results = parallel(
            2,
            (i, p) => {
                ec.artifactExecution.disableAuthz()
                try {
                    call("create#mantle.product.category.ProductCategoryMember", {...p, fromDate: 100 + i})
                    return "ok"
                } catch (e) {
                    ec.message.clearErrors()
                    return String(e.message)
                }
            },
            p,
            {transaction: false}
        )
        return {results, count: ec.entity.find(entity).condition(p).count()}
    },
    then(r) {
        r.results.includes("ok")
        r.results.some(error => error.includes("DATED_OVERLAP"))
        r.count === 1
    }
})
feature("REST scopes period IDs to their product, filters by old fields and rejects the old path", {
    when() {
        const productId = "PCM_SPEC_REST"
        const id = call("create#" + entity, {productId, productCategoryId, fromDate: now}).productCategoryMemberId
        const rest = screenTest("rest")
        const base = "s1/mantle/products/" + productId + "/categories"
        const item = base + "/" + id
        const get = rest.render(item, null, "get")
        const list = rest.render(base, {productCategoryId, fromDate: new Date(now).toISOString()}, "get")
        const token = {moquiSessionToken: "TestSessionToken"}
        const patch = rest.render(item, {...token, fromDate: now - 10}, "patch")
        const changed = Number(row(id).fromDate)
        const denied = refusal("mantle.product.ProductServices.delete#CategoryMember", {
            productId: "PCM_SPEC_B",
            productCategoryMemberId: id
        })
        const old = rest.render(base + "/" + productCategoryId + "/" + now, null, "get")
        rest.render(item, token, "delete")
        const next = call("create#" + entity, {productId, productCategoryId, fromDate: now + 100}).productCategoryMemberId
        rest.render(item, token, "delete")
        const unaffected = row(next).thruDate
        rest.render(base + "/" + next, token, "delete")
        return {
            get: get.output,
            list: list.output,
            old: old.output,
            changed,
            denied,
            id,
            ended: row(id),
            unaffected,
            cancelled: row(next)
        }
    },
    then(r) {
        r.get.includes(r.id)
        r.list.includes(r.id)
        !r.old.includes(r.id)
        r.changed === now - 10
        r.denied.includes("RECORD_UNAVAILABLE")
        Number(r.ended.fromDate) === now - 10
        Number(r.ended.thruDate) === now
        r.unaffected == null
        Number(r.cancelled.thruDate) === now + 100
    }
})
feature("legacy bulk add stops at a future membership and ensure returns the current period ID", {
    when() {
        const productId = "PCM_SPEC_B"
        const next = call("create#" + entity, {productCategoryId, productId, fromDate: now + 100}).productCategoryMemberId
        const bulk = {productCategoryId, productIdList: [productId]}
        call("mantle.product.ProductServices.add#ProductsToCategory", bulk)
        const ensured = call(catalog + "ensure#CatalogAssignment", {kind: "category", productId, productCategoryId})
        const start = row(ensured.productCategoryMemberId)
        call("mantle.product.ProductServices.remove#ProductsFromCategory", bulk)
        return {start, ended: row(ensured.productCategoryMemberId), next: row(next)}
    },
    then(r) {
        Number(r.start.thruDate) === now + 100
        Number(r.ended.thruDate) === now
        Number(r.next.fromDate) === now + 100
        r.next.thruDate == null
    }
})
feature("ensure gives a new assignment its end, and end closes the one in effect and refuses a product without one", {
    when() {
        const p = {kind: "category", productId: "PCM_SPEC_END", productCategoryId}
        const missing = refusal(catalog + "end#CatalogAssignment", p)
        const ensured = call(catalog + "ensure#CatalogAssignment", {
            ...p,
            fromDate: now - 100,
            thruDate: now + 500
        }).productCategoryMemberId
        const bounded = row(ensured)
        const ended = call(catalog + "end#CatalogAssignment", p)
        const again = refusal(catalog + "end#CatalogAssignment", p)
        return {missing, ensured, bounded, ended, again, rows: ec.entity.find(entity).condition({productId: p.productId}).list()}
    },
    then(r) {
        r.missing.includes("ASSIGNMENT_UNAVAILABLE")
        Number(r.bounded.thruDate) === now + 500
        r.ended.productCategoryMemberId === r.ensured
        r.again.includes("ASSIGNMENT_UNAVAILABLE")
        r.rows.length === 1
        Number(r.rows[0].thruDate) === now
    }
})
