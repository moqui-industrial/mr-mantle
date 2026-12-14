// Direct entity writes and the service writers use the same parent locks.
const assetId = "SPEC_ASSET_PERIOD"
const assetPoolId = "SPEC_POOL_PERIOD"
const productStoreId = "SPEC_POOL_PERIOD"
const partyId = "ORG_ZIZI_SERVICES"
spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        call("create#mantle.product.asset.Asset", {assetId, assetTypeEnumId: "AstTpEquipment", ownerPartyId: partyId})
        call("create#mantle.product.asset.AssetPool", {assetPoolId, ownerPartyId: partyId})
        call("create#mantle.product.store.ProductStore", {productStoreId, organizationPartyId: partyId})
    }
})
feature("concurrent first assignments serialize and a type-only meter refuses a simultaneous duplicate", {
    when() {
        const results = []
        for (const [entity, key] of [
            ["asset.AssetPartyAssignment", {assetId, partyId, roleTypeId: "Custodian", fromDate: 1000}],
            ["asset.AssetPoolParty", {assetPoolId, partyId}],
            ["asset.AssetPoolStore", {assetPoolId, productStoreId, fromDate: 1000}],
            ["maintenance.AssetMeter", {assetId, productMeterTypeId: "PdMtrMotorTime", readingDate: 1000, meterValue: 42}]
        ]) {
            results.push(parallel(2, (i, p) => {
                ec.artifactExecution.disableAuthz()
                try {
                    call("create#mantle.product." + p.entity, p.key)
                    return "written"
                } catch (e) {
                    ec.message.clearErrors()
                    return String(e.message)
                }
            }, {entity, key}, {transaction: false}))
        }
        return {results}
    },
    then({results}) {
        results.every(pair => pair.includes("written"))
        results.slice(0, 3).every(pair => pair.some(message => message.includes("DATED_OVERLAP")))
        results[3].some(message => message.includes("READING_EXISTS"))
    }
})
