// A person's variant preview and creation (ProductServices preview# and create#VariantProducts, Variants.js guard; mr-marble
// plan/MR-Upgrade.md §6.6 C): a catalog viewer previews the combinations but is refused their creation, an editor of the
// product's organization makes the chosen one, another organization's editor is refused the product as missing, and a copy
// field outside the organization's variant policy is refused. Spec-local organizations and users.
// Run: ./moq test mr-mantle --spec VariantAccess
const settle = () => ec.resource.script("component://mr-mantle/test/account/AccountingSettlementFixtures.js")
const PS = "mantle.product.ProductServices."
let f, other, editor, viewer, otherEditor
spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        f = settle().fixtures("SPEC_VACC")
        other = settle().fixtures("SPEC_VACC_B")
        editor = settle().user(f, "EDIT", ["PRODUCT_CATALOG_VIEW", "PRODUCT_CATALOG_EDIT"])
        viewer = settle().user(f, "VIEW", ["PRODUCT_CATALOG_VIEW"])
        otherEditor = settle().user(other, "EDIT", ["PRODUCT_CATALOG_VIEW", "PRODUCT_CATALOG_EDIT"])
        settle().call("create#mantle.product.Product", {
            productId: "SPEC_VACC_TEE",
            productName: "Spec variant tee",
            productTypeEnumId: "PtVirtual",
            amountUomId: "OTH_ea",
            ownerPartyId: f.org
        })
        for (const size of ["S", "L"]) {
            settle().call("create#mantle.product.feature.ProductFeature", {
                productFeatureId: "SPEC_VACC_" + size,
                productFeatureTypeEnumId: "PftSize",
                description: "Size " + size,
                abbrev: size,
                ownerPartyId: f.org
            })
            settle().call("create#mantle.product.feature.ProductFeatureAppl", {
                productId: "SPEC_VACC_TEE",
                productFeatureId: "SPEC_VACC_" + size,
                applTypeEnumId: "PfatSelectable",
                fromDate: "2000-01-01T00:00:00Z"
            })
        }
    },
    setup() {
        ec.artifactExecution.disableAuthz()
    },
    cleanup() {
        login("john.doe")
    }
})

feature("a viewer previews and is refused creation, an editor makes the chosen variant, another organization is refused", {
    when() {
        login(viewer)
        const preview = settle().call(PS + "preview#VariantProducts", {productId: "SPEC_VACC_TEE"})
        const viewerCreate = settle().rejected(PS + "create#VariantProducts", {
            productId: "SPEC_VACC_TEE",
            selectedFeatureSets: [["SPEC_VACC_S"]],
            previewRevision: preview.previewRevision
        })
        login(otherEditor)
        const otherPreview = settle().rejected(PS + "preview#VariantProducts", {productId: "SPEC_VACC_TEE"})
        login(editor)
        const copyRefused = settle().rejected(PS + "preview#VariantProducts", {
            productId: "SPEC_VACC_TEE",
            copyFields: ["productName"]
        })
        const made = settle().call(PS + "create#VariantProducts", {
            productId: "SPEC_VACC_TEE",
            selectedFeatureSets: [["SPEC_VACC_S"]],
            previewRevision: preview.previewRevision
        })
        login("john.doe")
        return {preview, viewerCreate, otherPreview, copyRefused, made}
    },
    then({preview, viewerCreate, otherPreview, copyRefused, made}) {
        preview.totalCount == 2
        preview.rows.every(row => row.featureExtra === undefined)
        viewerCreate.includes("edit authority")
        otherPreview.includes("not available")
        copyRefused.includes("COPY_FIELD_DENIED")
        made.createdCount == 1 && made.results[0].productId == "SPEC_VACC_TEE_S"
    }
})
