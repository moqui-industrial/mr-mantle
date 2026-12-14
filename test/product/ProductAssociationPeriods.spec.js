// Associations preserve independent periods for catalog, kit, packaging and manufacturing writers.
const entity = "mantle.product.ProductAssoc"
const save = "mantle.product.CatalogRecordServices.store#CatalogRow"
const now = Date.now()
const productId = "PAS_A"
const toProductId = "PAS_B"
const key = {productId, toProductId, productAssocTypeEnumId: "PatEquivalent"}
const row = productAssocId => ec.entity.find(entity).condition({productAssocId}).one()
function refused(name, params) {
    try {
        call(name, params)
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
        for (const id of [productId, toProductId, "PAS_C", "PAS_KIT", "PAS_PACK", "PAS_RACE", "PAS_ROOT"]) {
            call("create#mantle.product.Product", {
                productId: id,
                productName: id,
                ownerPartyId: "ORG_ZIZI_SERVICES",
                productTypeEnumId: id === "PAS_KIT" ? "PtPickAssembly" : "PtAsset",
                amountUomId: "OTH_ea"
            })
        }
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
feature("substitute edits and expiry require one scoped period and preserve a scheduled return", {
    when() {
        const p = {...key, kind: "association"}
        const first = call(save, {...p, fromDate: now - 200, thruDate: now + 100}).productAssocId
        const next = call(save, {...p, fromDate: now + 100}).productAssocId
        const corrected = call(save, {...p, productAssocId: first, operation: "update", fromDate: now - 500})
        const legacy = call(save, {...p, fromDate: now - 500, quantity: 4})
        const wrong = refused(save, {...p, productAssocId: first, toProductId: "PAS_C", operation: "expire"})
        const otherType = refused(save, {...p, productAssocId: first, productAssocTypeEnumId: "PatSparePart"})
        const overlap = refused(save, {...p, productAssocId: next, fromDate: now + 99})
        const missing = refused(save, {...p, operation: "update", fromDate: now - 500})
        call(save, {...p, productAssocId: first, operation: "expire"})
        const stale = refused(save, {...p, productAssocId: first, operation: "expire"})
        return {corrected, legacy, wrong, otherType, overlap, missing, stale, first: row(first), next: row(next)}
    },
    then(r) {
        r.corrected.productAssocId === r.first.productAssocId
        r.legacy.productAssocId === r.first.productAssocId
        r.wrong.includes("RECORD_UNAVAILABLE")
        r.otherType.includes("RECORD_UNAVAILABLE")
        r.missing.includes("RECORD_UNAVAILABLE")
        r.overlap.includes("DATED_OVERLAP")
        r.stale.includes("RECORD_UNAVAILABLE")
        Number(r.first.fromDate) === now - 500
        Number(r.first.thruDate) === now
        r.first.quantity.toNumber() === 4
        Number(r.next.fromDate) === now + 100
        r.next.thruDate == null
    }
})
feature("kit corrections keep the positive quantity and cancellation cannot reopen the withdrawn period by tuple", {
    when() {
        const p = {kind: "kit", productId: "PAS_KIT", toProductId, fromDate: now + 500}
        const id = call(save, {...p, quantity: 2}).productAssocId
        call(save, {...p, productAssocId: id, operation: "update", fromDate: now + 300})
        call(save, {...p, productAssocId: id, operation: "expire"})
        const again = call(save, {...p, fromDate: now + 300, quantity: 4})
        const ambiguous = refused(save, {...p, fromDate: now + 300, quantity: 8})
        return {first: row(id), next: row(again.productAssocId), ambiguous}
    },
    then(r) {
        r.first.productAssocId !== r.next.productAssocId
        r.first.quantity.toNumber() === 2
        Number(r.first.fromDate) === now + 300
        Number(r.first.thruDate) === now + 300
        r.next.quantity.toNumber() === 4
        r.ambiguous.includes("DATED_AMBIGUOUS")
    }
})
feature("one package holds one base at a time and a cloned base gets fresh substitute links only", {
    when() {
        const p = {...key, productId: "PAS_PACK", productAssocTypeEnumId: "PatPackagingFor", quantity: 3, fromDate: now - 100}
        call("create#" + entity, p)
        const overlap = refused("create#" + entity, {...p, toProductId: "PAS_C"})
        const first = call("create#" + entity, {...key, productId: "PAS_C", fromDate: now - 100})
        const clone = call("mantle.product.ProductServices.clone#Product", {baseProductId: toProductId, productId: "PAS_COPY"})
        const copies = ec.entity.find(entity).condition({toProductId: clone.productId}).list()
        return {overlap, first, copies}
    },
    then(r) {
        r.overlap.includes("DATED_OVERLAP")
        r.copies.length === 1
        r.copies[0].productAssocId !== r.first.productAssocId
        r.copies[0].productAssocTypeEnumId === "PatEquivalent"
    }
})
feature("legacy production detail selects the effective component and its period ID", {
    when() {
        const productId = "PAS_ROOT"
        const p = {productId, toProductId, productAssocTypeEnumId: "PatMfgBom"}
        const first = call("create#" + entity, {...p, quantity: 2, fromDate: now - 500, thruDate: now})
        const next = call("create#" + entity, {...p, quantity: 3, fromDate: now})
        const detail = asOfDate =>
            call("mantle.work.ManufacturingServices.get#ProductBomDetail", {productId, asOfDate}).bomDetailList
        return {first, next, before: detail(now - 1), after: detail(now)}
    },
    then(r) {
        r.before.length === 1 && r.after.length === 1
        r.before[0].productAssocId === r.first.productAssocId
        r.after[0].productAssocId === r.next.productAssocId
        toDecimal(r.after[0].bomQuantity).compare(3) === 0
    }
})
feature("independent first association writers cannot commit overlapping periods", {
    when() {
        const p = {...key, productId: "PAS_RACE"}
        const results = parallel(
            2,
            (i, p) => {
                ec.artifactExecution.disableAuthz()
                try {
                    call("create#mantle.product.ProductAssoc", {...p, fromDate: 100 + i})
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
