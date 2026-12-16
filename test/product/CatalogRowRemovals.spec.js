// A product's rows removed and associated through store#CatalogRow (CatalogRecords.js deleteRow; mr-marble's MR Upgrade,
// plan/MR-Upgrade.md §11 Catalog): a catalog editor of the product's organization removes an identification, a unit
// dimension, an unused maintenance default and then its meter, is refused a meter a maintenance default uses (ROW_USED) and
// a row of another product; stores a cross-sell, while a variant link is left to its own editor; another organization's
// editor is refused the product. Spec-local organizations and users.
// Run: ./moq test mr-mantle --spec CatalogRowRemovals
const settle = () => ec.resource.script("component://mr-mantle/test/account/AccountingSettlementFixtures.js")
const S = "mantle.product.CatalogRecordServices.store#CatalogRow"
const M = "SPEC_CRR_MODEL",
    OTHER = "SPEC_CRR_OTHER"
let f, other, editor, otherEditor
const one = (entity, key) => settle().lib.one(entity, key)
spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        f = settle().fixtures("SPEC_CRR")
        other = settle().fixtures("SPEC_CRR_B")
        editor = settle().user(f, "EDIT", ["PRODUCT_CATALOG_VIEW", "PRODUCT_CATALOG_EDIT"])
        otherEditor = settle().user(other, "EDIT", ["PRODUCT_CATALOG_VIEW", "PRODUCT_CATALOG_EDIT"])
        for (const productId of [M, OTHER])
            settle().call("create#mantle.product.Product", {
                productId,
                productName: "Spec row " + productId,
                productTypeEnumId: "PtAsset",
                assetTypeEnumId: "AstTpEquipment",
                ownerPartyId: f.org
            })
        settle().call("create#mantle.product.ProductIdentification", {
            productId: M,
            productIdTypeEnumId: "PidtSku",
            idValue: "SPEC-CRR-SKU"
        })
        settle().call("create#mantle.product.ProductUomDimension", {
            productUomDimensionId: "SPEC_CRR_DIM",
            productId: M,
            uomDimensionTypeId: "Weight",
            value: 2,
            uomId: "WT_kg"
        })
        settle().call("create#mantle.product.maintenance.ProductMeter", {
            productMeterId: "SPEC_CRR_HOURS",
            productId: M,
            productMeterTypeId: "PdMtrMotorTime",
            meterName: "Hours"
        })
        settle().call("create#mantle.product.maintenance.ProductMaintenance", {
            productMaintenanceId: "SPEC_CRR_SERVICE",
            productId: M,
            description: "Service",
            intervalQuantity: 100,
            intervalProductMeterId: "SPEC_CRR_HOURS"
        })
    },
    setup() {
        ec.artifactExecution.disableAuthz()
    },
    cleanup() {
        login("john.doe")
    }
})

feature("an editor removes a product's rows and stores a cross-sell; a used meter, another product and organization refused", {
    when() {
        login(otherEditor)
        const otherOrg = settle().rejected(S, {
            kind: "identifier",
            operation: "delete",
            productId: M,
            productIdTypeEnumId: "PidtSku"
        })
        login(editor)
        const wrongProduct = settle().rejected(S, {
            kind: "dimension",
            operation: "delete",
            productId: OTHER,
            productUomDimensionId: "SPEC_CRR_DIM"
        })
        settle().call(S, {
            kind: "identifier",
            operation: "delete",
            productId: M,
            productIdTypeEnumId: "PidtSku",
            changeReason: "Wrong"
        })
        settle().call(S, {kind: "dimension", operation: "delete", productId: M, productUomDimensionId: "SPEC_CRR_DIM"})
        const meterUsed = settle().rejected(S, {
            kind: "meter",
            operation: "delete",
            productId: M,
            productMeterId: "SPEC_CRR_HOURS"
        })
        settle().call(S, {kind: "maintenance", operation: "delete", productId: M, productMaintenanceId: "SPEC_CRR_SERVICE"})
        settle().call(S, {kind: "meter", operation: "delete", productId: M, productMeterId: "SPEC_CRR_HOURS"})
        settle().call(S, {kind: "association", productId: M, toProductId: OTHER, productAssocTypeEnumId: "PatCrossSell"})
        const variant = settle().rejected(S, {
            kind: "association",
            productId: M,
            toProductId: OTHER,
            productAssocTypeEnumId: "PatVariant"
        })
        login("john.doe")
        return {
            otherOrg,
            wrongProduct,
            meterUsed,
            variant,
            ident: one("mantle.product.ProductIdentification", {productId: M, productIdTypeEnumId: "PidtSku"}),
            dimension: one("mantle.product.ProductUomDimension", {productUomDimensionId: "SPEC_CRR_DIM"}),
            meter: one("mantle.product.maintenance.ProductMeter", {productMeterId: "SPEC_CRR_HOURS"}),
            crossSell: settle().lib.rows("mantle.product.ProductAssoc", {productId: M, productAssocTypeEnumId: "PatCrossSell"}),
            // keyed by the identification's own id (K2), so found by the value it held
            audit: settle().lib.rows("moqui.entity.EntityAuditLog", {
                changedEntityName: "mantle.product.ProductIdentification",
                oldValueText: "SPEC-CRR-SKU"
            })
        }
    },
    then({otherOrg, wrongProduct, meterUsed, variant, ident, dimension, meter, crossSell, audit}) {
        otherOrg.includes("not available")
        wrongProduct.includes("ROW_UNAVAILABLE")
        meterUsed.includes("ROW_USED")
        variant.includes("dedicated")
        ident == null && dimension == null && meter == null
        crossSell.length == 1
        audit.some(row => row.oldValueText == "SPEC-CRR-SKU" && row.changeReason == "Wrong")
    }
})
