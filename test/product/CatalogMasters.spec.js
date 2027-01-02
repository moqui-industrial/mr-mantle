// Catalog master data through store#CatalogMaster (mr-marble's MR Upgrade, round 2, plan/MR-Upgrade.md §11 Catalog;
// CatalogRecords.js storeMaster): a category, a feature and a feature group of the organization are made and changed by a
// catalog editor at their revision; another organization's are refused as missing, a shared one needs catalog
// administration, a viewer is refused; a category's rollup and feature group and a group's feature are linked on the first
// record's authority with the other readable. Spec-local organizations and users.
// Run: ./moq test mr-mantle --spec CatalogMasters
const settle = () => ec.resource.script("component://mr-mantle/test/account/AccountingSettlementFixtures.js")
const S = "mantle.product.CatalogRecordServices.store#CatalogMaster"
let f, other, editor, admin, viewer, otherEditor
const one = (entity, key) => settle().lib.one(entity, key)
const rows = (entity, key) => settle().lib.rows(entity, key)
spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        f = settle().fixtures("SPEC_CMS")
        other = settle().fixtures("SPEC_CMS_B")
        editor = settle().user(f, "EDIT", ["PRODUCT_CATALOG_VIEW", "PRODUCT_CATALOG_EDIT"])
        admin = settle().user(f, "ADMIN", ["PRODUCT_CATALOG_VIEW", "PRODUCT_CATALOG_EDIT", "PRODUCT_CATALOG_ADMIN"])
        viewer = settle().user(f, "VIEW", ["PRODUCT_CATALOG_VIEW"])
        otherEditor = settle().user(other, "EDIT", ["PRODUCT_CATALOG_VIEW", "PRODUCT_CATALOG_EDIT"])
    },
    setup() {
        ec.artifactExecution.disableAuthz()
    },
    cleanup() {
        login("john.doe")
    }
})

feature("a category is made and changed by a catalog editor of its organization at its revision", {
    when() {
        login(editor)
        const {productCategoryId} = settle().call(S, {kind: "category", categoryName: "Spec tools", ownerPartyId: f.org})
        const stamp = () => one("mantle.product.category.ProductCategory", {productCategoryId}).lastUpdatedStamp
        const stale = settle().rejected(S, {
            kind: "category",
            productCategoryId,
            categoryName: "Stale",
            lastUpdatedStamp: Number(stamp()) - 1000
        })
        settle().call(S, {kind: "category", productCategoryId, categoryName: "Spec hand tools", lastUpdatedStamp: stamp()})
        const sharedRefused = settle().rejected(S, {kind: "category", categoryName: "Spec shared", ownerPartyId: "_NA_"})
        // the refusal's class: a refusal (EntityLib denied), a 4xx a client does not retry, not the 500 of a fault (Big-Reviews1 2.5)
        ec.message.pushErrors()
        let sharedClass
        try {
            ec.service
                .sync()
                .name(S)
                .parameters({kind: "category", categoryName: "Spec shared", ownerPartyId: "_NA_"})
                .requireNewTransaction(true)
                .call()
            sharedClass = ec.message.errorClass()
        } catch (error) {
            sharedClass = ec.message.errorClass(error)
        } finally {
            ec.message.clearErrors()
            ec.message.popErrors()
        }
        login(otherEditor)
        const otherOrg = settle().rejected(S, {
            kind: "category",
            productCategoryId,
            categoryName: "Not ours",
            lastUpdatedStamp: stamp()
        })
        login(viewer)
        const viewerRefused = settle().rejected(S, {kind: "category", categoryName: "Spec viewer", ownerPartyId: f.org})
        login(admin)
        const sharedMade = settle().call(S, {kind: "category", categoryName: "Spec shared", ownerPartyId: "_NA_"})
        login("john.doe")
        return {
            stale,
            sharedRefused,
            sharedClass,
            otherOrg,
            viewerRefused,
            category: one("mantle.product.category.ProductCategory", {productCategoryId}),
            shared: one("mantle.product.category.ProductCategory", {productCategoryId: sharedMade.productCategoryId})
        }
    },
    then({stale, sharedRefused, sharedClass, otherOrg, viewerRefused, category, shared}) {
        stale.includes("STALE_REVISION")
        sharedRefused.includes("PRODUCT_CATALOG_ADMIN")
        sharedClass == "refusal"
        otherOrg.includes("CATALOG_RECORD_UNAVAILABLE")
        viewerRefused.includes("edit authority")
        category.categoryName == "Spec hand tools" && category.ownerPartyId == f.org
        shared.ownerPartyId == "_NA_"
    }
})

feature("a category's rollup and feature group and a group's feature link on the first record's authority", {
    when() {
        login(editor)
        const cat = name => settle().call(S, {kind: "category", categoryName: name, ownerPartyId: f.org}).productCategoryId
        const parent = cat("Spec parent"),
            child = cat("Spec child")
        const rollup = settle().call(S, {kind: "categoryRollup", productCategoryId: child, parentProductCategoryId: parent})
        login("john.doe")
        settle().call("create#mantle.product.category.ProductCategory", {
            productCategoryId: "SPEC_CMS_SHARED",
            categoryName: "Spec shared tree",
            ownerPartyId: "_NA_"
        })
        login(editor)
        const underShared = settle().rejected(S, {
            kind: "categoryRollup",
            productCategoryId: child,
            parentProductCategoryId: "SPEC_CMS_SHARED"
        })
        const {productFeatureGroupId} = settle().call(S, {kind: "featureGroup", description: "Spec sizes", ownerPartyId: f.org})
        const {productFeatureId} = settle().call(S, {
            kind: "feature",
            productFeatureTypeEnumId: "PftSize",
            description: "Spec large",
            ownerPartyId: f.org
        })
        settle().call(S, {kind: "groupFeature", productFeatureGroupId, productFeatureId})
        settle().call(S, {kind: "categoryFeatureGroup", productCategoryId: child, productFeatureGroupId})
        const ident = settle().call(S, {
            kind: "categoryIdent",
            productCategoryId: child,
            identTypeEnumId: "PcitUrlSlug",
            idValue: "spec-child"
        })
        // for one store: one of the user's organization
        const storeOf = (productStoreId, organizationPartyId) => {
            settle().call("create#mantle.product.store.ProductStore", {
                productStoreId,
                organizationPartyId,
                storeName: productStoreId
            })
            return {
                kind: "categoryIdent",
                productCategoryId: child,
                identTypeEnumId: "PcitUrlSlug",
                idValue: "spec-store",
                productStoreId
            }
        }
        login("john.doe")
        const [ownStore, theirStore] = [storeOf("SPEC_CMS_S", f.org), storeOf("SPEC_CMS_SB", other.org)]
        login(editor)
        const storeIdent = settle().call(S, ownStore)
        const theirs = settle().rejected(S, theirStore)
        login(otherEditor)
        const otherGroup = settle().call(S, {kind: "featureGroup", description: "Their sizes", ownerPartyId: other.org})
        const otherLink = settle().rejected(S, {
            kind: "groupFeature",
            productFeatureGroupId: otherGroup.productFeatureGroupId,
            productFeatureId
        })
        login(editor)
        const theirGroup = settle().rejected(S, {
            kind: "categoryFeatureGroup",
            productCategoryId: child,
            productFeatureGroupId: otherGroup.productFeatureGroupId
        })
        // a rollup is the category tree's (CategoryTree.js): an effective one ends rather than goes, and no cycle
        const effectiveDelete = settle().rejected(S, {
            kind: "categoryRollup",
            operation: "delete",
            productCategoryId: child,
            parentProductCategoryId: parent,
            fromDate: rollup.fromDate
        })
        const cycle = settle().rejected(S, {kind: "categoryRollup", productCategoryId: parent, parentProductCategoryId: child})
        login("john.doe")
        return {
            effectiveDelete,
            cycle,
            underShared,
            otherLink,
            theirGroup,
            rollups: rows("mantle.product.category.ProductCategoryRollup", {productCategoryId: child}),
            groupFeatures: rows("mantle.product.feature.ProductFeatureGroupAppl", {productFeatureGroupId}),
            categoryGroups: rows("mantle.product.feature.ProductCategoryFeatGrpAppl", {productCategoryId: child}),
            theirs,
            storeIdent: one("mantle.product.category.ProductCategoryIdent", storeIdent),
            ident: one("mantle.product.category.ProductCategoryIdent", {productCategoryIdentId: ident.productCategoryIdentId})
        }
    },
    then({
        effectiveDelete,
        cycle,
        underShared,
        otherLink,
        theirGroup,
        rollups,
        groupFeatures,
        categoryGroups,
        theirs,
        storeIdent,
        ident
    }) {
        effectiveDelete.includes("EDGE_EFFECTIVE")
        cycle.includes("CATEGORY_CYCLE")
        underShared.includes("PRODUCT_CATALOG_ADMIN")
        otherLink.includes("CATALOG_RECORD_UNAVAILABLE")
        theirGroup.includes("CATALOG_RECORD_UNAVAILABLE")
        rollups.length == 1
        groupFeatures.length == 1 && categoryGroups.length == 1
        ident.idValue == "spec-child"
        storeIdent.productStoreId == "SPEC_CMS_S" && theirs.includes("ORGANIZATION_DENIED")
    }
})

feature("feature links keep their identity across corrections and reject cross-group edits and overlaps", {
    when() {
        login(editor)
        const group = () => settle().call(S, {kind: "featureGroup", description: "Sizes", ownerPartyId: f.org}).productFeatureGroupId
        const productFeatureGroupId = group()
        const {productFeatureId} = settle().call(S, {
            kind: "feature", productFeatureTypeEnumId: "PftSize", description: "Medium", ownerPartyId: f.org
        })
        const {productCategoryId} = settle().call(S, {kind: "category", categoryName: "Shirts", ownerPartyId: f.org})
        const otherGroupId = group()
        const start = Number(ec.user.nowTimestamp) - 10000
        const links = [
            ["ProductFeatureGroupAppl", {kind: "groupFeature", productFeatureGroupId, productFeatureId}],
            ["ProductCategoryFeatGrpAppl", {kind: "categoryFeatureGroup", productFeatureGroupId, productCategoryId}]
        ]
        return {checks: links.map(([name, p]) => {
            const id = name[0].toLowerCase() + name.slice(1) + "Id"
            const first = settle().call(S, {...p, fromDate: start, thruDate: start + 5000})[id]
            const next = settle().call(S, {...p, fromDate: start + 5000})[id]
            const correction = settle().call(S, {...p, [id]: first, fromDate: start + 1000})
            const overlap = settle().rejected(S, {...p, [id]: first, thruDate: start + 5001})
            const wrong = settle().rejected(S, {...p, [id]: next, productFeatureGroupId: otherGroupId})
            const saved = one("mantle.product.feature." + name, {[id]: first})
            return first && next && first !== next && correction[id] === first &&
                Number(saved.fromDate) === start + 1000 && Number(saved.thruDate) === start + 5000 &&
                overlap.includes("DATED_OVERLAP") && wrong.includes("CATALOG_RECORD_UNAVAILABLE")
        })}
    },
    then({checks}) {
        checks[0] == true
        checks[1] == true
    }
})
