// A product may reapply a feature. IDs survive date corrections, and selectors stay under the product.
const entity = "mantle.product.feature.ProductFeatureAppl"
const catalog = "mantle.product.CatalogRecordServices."
const now = Date.now()
const productId = "PFA_SPEC_A"
const productFeatureId = "PFA_SPEC_FEATURE"
const key = {productId, productFeatureId}
const row = productFeatureApplId => ec.entity.find(entity).condition({productFeatureApplId}).one()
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
        for (const id of [productId, "PFA_SPEC_B", "PFA_SPEC_RACE", "PFA_SPEC_BULK"])
            call("create#mantle.product.Product", {
                productId: id,
                productName: id,
                productTypeEnumId: "PtDigital",
                ownerPartyId: "ORG_ZIZI_SERVICES"
            })
        call("create#mantle.product.feature.ProductFeature", {
            productFeatureId,
            description: "Features",
            productFeatureTypeEnumId: "PftColor",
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
        const p = {...key, kind: "feature"}
        const save = catalog + "store#CatalogRow"
        const a = call(save, {...p, fromDate: now - 300, thruDate: now - 200}).productFeatureApplId
        const b = call(save, {
            ...p,
            fromDate: now - 100,
            thruDate: now + 200,
            applTypeEnumId: "PfatSelectable"
        }).productFeatureApplId
        const correction = {...p, productFeatureApplId: b, fromDate: now - 200}
        const preview = call(catalog + "validate#CatalogRow", correction)
        call(save, correction)
        const overlap = refusal(save, {...correction, fromDate: now - 201})
        const wrong = refusal(save, {...correction, productId: "PFA_SPEC_B"})
        const end = call(save, {...p, productFeatureApplId: b, operation: "expire"})
        const repeat = call(save, p)
        return {a, b, preview, overlap, wrong, end, repeat, rows: [a, b, repeat.productFeatureApplId].map(row)}
    },
    then(r) {
        new Set([r.a, r.b, r.repeat.productFeatureApplId]).size === 3
        r.preview.normalizedParameters.productFeatureApplId === r.b
        r.end.productFeatureApplId === r.b
        r.overlap.includes("DATED_OVERLAP")
        r.wrong.length > 0
        Number(r.rows[0].thruDate) === now - 200
        Number(r.rows[1].fromDate) === now - 200
        r.rows[1].applTypeEnumId === "PfatSelectable"
        Number(r.rows[1].thruDate) === now
        Number(r.rows[2].fromDate) === now
    }
})
feature("the entity guard serializes first feature application, including independent writers", {
    when() {
        const p = {...key, productId: "PFA_SPEC_RACE"}
        const results = parallel(
            2,
            (i, p) => {
                ec.artifactExecution.disableAuthz()
                try {
                    call("create#mantle.product.feature.ProductFeatureAppl", {...p, fromDate: 100 + i})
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
feature("bulk apply respects the requested instant and ends just the current application by ID", {
    when() {
        const productId = "PFA_SPEC_BULK"
        const apply = "mantle.product.ProductServices.apply#ProductFeatures"
        const p = {productId, productFeatureIdList: [productFeatureId]}
        const future = call(apply, {...p, fromDate: now + 500}).productFeatureApplIdList[0]
        const initial = call(apply, p).productFeatureApplIdList[0]
        const again = call(apply, p).productFeatureApplIdList[0]
        const until = Number(row(initial).thruDate)
        const ensured = call(catalog + "ensure#CatalogAssignment", {kind: "feature", productId, productFeatureId})
        call("mantle.product.ProductServices.remove#FeatureFromProducts", {productFeatureId, productIdList: [productId]})
        return {initial, again, ensured, until, current: row(initial), future: row(future)}
    },
    then(r) {
        r.initial === r.again
        r.ensured.productFeatureApplId === r.initial
        r.until === now + 500
        Number(r.current.thruDate) === now
        Number(r.future.fromDate) === now + 500
        r.future.thruDate == null
    }
})
feature("an ambiguous former key cannot change or end a different application", {
    when() {
        const p = {...key, kind: "feature", productId: "PFA_SPEC_B", fromDate: now + 500}
        const save = catalog + "store#CatalogRow"
        const old = call(save, p).productFeatureApplId
        call(save, {...p, productFeatureApplId: old, operation: "expire"})
        const next = call(save, p).productFeatureApplId
        const ambiguous = refusal(save, {...p, operation: "expire"})
        const stale = refusal(save, {...p, productFeatureApplId: old, operation: "expire"})
        return {ambiguous, stale, old: row(old), next: row(next)}
    },
    then(r) {
        r.ambiguous.includes("DATED_AMBIGUOUS")
        r.stale.length > 0
        Number(r.old.thruDate) === now + 500
        r.next.thruDate == null
    }
})
feature("variant lookup checks the application window on its first selected feature", {
    when() {
        const baseProductId = "PFA_SPEC_A"
        const toProductId = "PFA_SPEC_B"
        const p = {baseProductId, productFeatureIdSet: [productFeatureId]}
        call("create#mantle.product.ProductAssoc", {
            productId: baseProductId,
            toProductId,
            productAssocTypeEnumId: "PatVariant",
            fromDate: now - 1000
        })
        call("create#" + entity, {
            productId: toProductId,
            productFeatureId,
            fromDate: now - 500,
            thruDate: now,
            applTypeEnumId: "PfatStandard"
        })
        const find = "mantle.product.ProductServices.find#VariantProduct"
        const expired = call(find, p)
        ec.user.setEffectiveTime(now - 1)
        const inside = call(find, p)
        return {expired, inside, toProductId}
    },
    then(r) {
        r.expired.productId == null
        r.inside.productId === r.toProductId
    }
})
