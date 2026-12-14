// Both product-party and paid-resource periods serialize on the product, including direct creates.
const productId = "SPEC_PRODUCT_PERIODS"
const resourceId = "SPEC_PERIOD_RESOURCE"
spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        call("create#mantle.product.Product", {productId, productTypeEnumId: "PtDigital"})
        call("create#mantle.product.subscription.SubscriptionResource", {subscriptionResourceId: resourceId})
    }
})

feature("two writers cannot establish overlapping first periods for the same role or paid resource", {
    when() {
        const results = []
        for (const [entity, key] of [
            ["mantle.product.ProductParty", {productId, partyId: "ORG_ZIZI_SERVICES", roleTypeId: "Customer"}],
            ["mantle.product.subscription.ProductSubscriptionResource", {productId, subscriptionResourceId: resourceId}]
        ]) {
            results.push(parallel(2, (i, p) => {
                ec.artifactExecution.disableAuthz()
                try {
                    call("create#" + p.entity, {...p.key, fromDate: 1000 + i})
                    return "written"
                } catch (e) {
                    ec.message.clearErrors()
                    return String(e.message)
                }
            }, {entity, key}, {transaction: false}))
        }
        return {results}
    },
    then(r) {
        r.results.every(pair => pair.includes("written") && pair.some(message => message.includes("DATED_OVERLAP")))
    }
})
