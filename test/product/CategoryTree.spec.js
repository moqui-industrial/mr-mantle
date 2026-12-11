// The category tree's guarded changes (CatalogRecordServices store#, move#, expire#CategoryParent, delete#UnusedCategory;
// CategoryTree.js), moved from BOSS for mr-marble's MR Upgrade (plan/MR-Upgrade.md §6.14): a placement moves with the
// category's other parent kept, a move or an edge that would make a cycle is refused, an effective edge ends and only a
// future one is removed, a used category is not deleted and an unused one is; another organization's editor and a viewer
// are refused. Spec-local organizations and users.
// Run: ./moq test mr-mantle --spec CategoryTree
const settle = () => ec.resource.script("component://mr-mantle/test/account/AccountingSettlementFixtures.js")
const T = "mantle.product.CatalogRecordServices."
let f, other, editor, viewer, otherEditor
const rows = (entity, key) => settle().lib.rows(entity, key)
const occurrence = parts => encodeURIComponent(JSON.stringify(parts))
spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        f = settle().fixtures("SPEC_CTREE")
        other = settle().fixtures("SPEC_CTREE_B")
        editor = settle().user(f, "EDIT", ["PRODUCT_CATALOG_VIEW", "PRODUCT_CATALOG_EDIT"])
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

feature("a placement moves with the other parent kept, and a cycle, another organization and a viewer are refused", {
    when() {
        login(editor)
        const cat = name =>
            settle().call(T + "store#CatalogMaster", {kind: "category", categoryName: name, ownerPartyId: f.org})
                .productCategoryId
        const [a, b, c, child] = ["Spec tree A", "Spec tree B", "Spec tree C", "Spec tree child"].map(cat)
        const from = Number(ec.user.nowTimestamp) - 60000
        for (const parent of [a, b])
            settle().call(T + "store#CategoryParent", {productCategoryId: child, parentProductCategoryId: parent, fromDate: from})
        settle().call(T + "store#CategoryParent", {productCategoryId: c, parentProductCategoryId: a, fromDate: from})
        // the placement under A, as a tree shows it, moves to C
        const stale = settle().rejected(T + "move#CategoryParent", {
            productCategoryId: child,
            originalParentProductCategoryId: a,
            fromDate: from,
            occurrenceId: occurrence([[a], [child, from - 1]]),
            parentProductCategoryId: c
        })
        settle().call(T + "move#CategoryParent", {
            productCategoryId: child,
            originalParentProductCategoryId: a,
            fromDate: from,
            occurrenceId: occurrence([[a], [child, from]]),
            parentOccurrenceId: occurrence([[a], [c, from]])
        })
        // A under its own grandchild's branch: a cycle, by a move and by a new edge
        const cycleMove = settle().rejected(T + "move#CategoryParent", {productCategoryId: a, parentProductCategoryId: child})
        const cycleEdge = settle().rejected(T + "store#CategoryParent", {productCategoryId: a, parentProductCategoryId: child})
        // the edge under B ends; a future edge under it is removed; an effective one is not
        const ended = settle().call(T + "expire#CategoryParent", {
            productCategoryId: child,
            parentProductCategoryId: b,
            fromDate: from
        })
        const later = Number(ec.user.nowTimestamp) + 86400000
        settle().call(T + "store#CategoryParent", {productCategoryId: child, parentProductCategoryId: b, fromDate: later})
        settle().call(T + "expire#CategoryParent", {
            productCategoryId: child,
            parentProductCategoryId: b,
            fromDate: later,
            operation: "delete"
        })
        const effectiveRemove = settle().rejected(T + "expire#CategoryParent", {
            productCategoryId: c,
            parentProductCategoryId: a,
            fromDate: from,
            operation: "delete"
        })
        // B's ended edge to the child is a use; a category nothing names goes
        const used = settle().rejected(T + "delete#UnusedCategory", {productCategoryId: b})
        const unused = cat("Spec tree unused")
        login(viewer)
        const viewerRefused = settle().rejected(T + "delete#UnusedCategory", {productCategoryId: unused})
        login(otherEditor)
        const otherRefused = settle().rejected(T + "store#CategoryParent", {productCategoryId: child, parentProductCategoryId: b})
        login(editor)
        settle().call(T + "delete#UnusedCategory", {productCategoryId: unused})
        login("john.doe")
        return {
            stale,
            cycleMove,
            cycleEdge,
            effectiveRemove,
            used,
            viewerRefused,
            otherRefused,
            ended,
            edges: rows("mantle.product.category.ProductCategoryRollup", {productCategoryId: child}).map(row => ({
                parent: row.parentProductCategoryId,
                ended: row.thruDate != null
            })),
            gone: rows("mantle.product.category.ProductCategory", {productCategoryId: unused}).length,
            a,
            b,
            c
        }
    },
    then({stale, cycleMove, cycleEdge, effectiveRemove, used, viewerRefused, otherRefused, edges, gone, a, b, c}) {
        stale.includes("OCCURRENCE_CHANGED")
        cycleMove.includes("CATEGORY_CYCLE") && cycleEdge.includes("CATEGORY_CYCLE")
        effectiveRemove.includes("EDGE_EFFECTIVE")
        used.includes("CATEGORY_USED")
        viewerRefused.includes("edit authority")
        otherRefused.includes("CATALOG_RECORD_UNAVAILABLE")
        edges.length == 3
        edges.some(e => e.parent == a && e.ended) && edges.some(e => e.parent == b && e.ended)
        edges.some(e => e.parent == c && !e.ended)
        gone == 0
    }
})
