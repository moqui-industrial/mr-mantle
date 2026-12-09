// The product lifecycle moves (mantle.product.CatalogRecordServices transition#ProductStatus and delete#UnusedDraft, moved
// from IronStone BOSS by mr-marble plan/MR-Upgrade.md §6.14): a catalog editor activates a draft only when the catalog checks
// find no error, moves it on as the lifecycle allows, and deletes a draft nothing uses; a reader and another organization's
// product are refused; store#Product keeps the shipping requirements Marble's Edit Product sets. Spec-local groups hold the
// permissions, so no application's groups are needed.
// Run: ./moq test mr-mantle --spec ProductLifecycleMoves
const R = "mantle.product.CatalogRecordServices.",
    ORG = "PLM_ORG",
    OTHER = "PLM_OTHER",
    since = "2000-01-01T00:00:00Z"
const find = (n, p = {}) => ec.entity.find(n).condition(p).disableAuthz(),
    one = (n, p) => find(n, p).one()
function as(user, fn) {
    login(user)
    ec.artifactExecution.disableAuthz()
    try {
        return fn()
    } finally {
        ec.message.clearErrors()
        login("john.doe")
    }
}
function invoke(n, p) {
    try {
        const out = call(n, p) || {},
            error = ec.message.getErrorsString()
        ec.message.clearErrors()
        return Object.assign({}, out, {error})
    } catch (e) {
        ec.message.clearErrors()
        return {error: String(e.message || e)}
    }
}
const draft = (productId, ownerPartyId = ORG) =>
    call("create#mantle.product.Product", {
        productId,
        productName: "Lifecycle " + productId,
        productTypeEnumId: "PtAsset",
        amountUomId: "OTH_ea",
        ownerPartyId,
        statusId: "PrdDraft"
    })
spec({
    setupSpec() {
        as("john.doe", () => {
            const groups = {PLM_EDITORS: ["PRODUCT_CATALOG_EDIT"], PLM_READERS: ["PRODUCT_CATALOG_VIEW"]}
            for (const [group, permissions] of Object.entries(groups)) {
                call("create#moqui.security.UserGroup", {userGroupId: group})
                for (const userPermissionId of permissions)
                    call("create#moqui.security.UserGroupPermission", {userGroupId: group, userPermissionId, fromDate: since})
            }
            for (const id of [ORG, OTHER]) {
                call("create#mantle.party.Party", {partyId: id, partyTypeEnumId: "PtyOrganization"})
                call("create#mantle.party.Organization", {partyId: id, organizationName: id})
                call("create#mantle.party.PartyRole", {partyId: id, roleTypeId: "OrgInternal"})
            }
            for (const [id, group] of [
                ["PLM_EDITOR", "PLM_EDITORS"],
                ["PLM_READER", "PLM_READERS"]
            ]) {
                call("create#mantle.party.Party", {partyId: id, partyTypeEnumId: "PtyPerson"})
                call("create#mantle.party.Person", {partyId: id, firstName: id})
                call("create#moqui.security.UserAccount", {
                    userId: id,
                    username: id.toLowerCase(),
                    partyId: id,
                    currentPassword: "16ac58bbfa332c1c55bd98b53e60720bfa90d394",
                    passwordHashType: "SHA"
                })
                call("create#moqui.security.UserGroupMember", {userId: id, userGroupId: group, fromDate: since})
                call("create#mantle.party.PartyRelationship", {
                    fromPartyId: id,
                    toPartyId: ORG,
                    relationshipTypeEnumId: "PrtAgent",
                    toRoleTypeId: "OrgInternal",
                    fromDate: since
                })
            }
            ec.artifactExecution.disableAuthz()
            draft("PLM_LIFE")
            call("update#mantle.product.Product", {productId: "PLM_LIFE", amountUomId: null})
            draft("PLM_OTHER_ORG", OTHER)
            draft("PLM_UNUSED")
            call("create#mantle.product.ProductUomDimension", {
                productId: "PLM_UNUSED",
                uomDimensionTypeId: "Height",
                uomId: "LEN_m",
                value: 2
            })
            draft("PLM_LINKED")
            call("create#mantle.product.ProductAssoc", {
                productId: "PLM_LINKED",
                toProductId: "PLM_UNUSED",
                productAssocTypeEnumId: "PatEquivalent",
                fromDate: since
            })
            // a draft an order line names
            draft("PLM_ORDERED")
            call("create#mantle.order.OrderHeader", {orderId: "PLM_ORDER", statusId: "OrderOpen", currencyUomId: "USD"})
            call("create#mantle.order.OrderPart", {orderId: "PLM_ORDER", orderPartSeqId: "01", customerPartyId: ORG})
            call("create#mantle.order.OrderItem", {
                orderId: "PLM_ORDER",
                orderItemSeqId: "01",
                orderPartSeqId: "01",
                productId: "PLM_ORDERED",
                itemTypeEnumId: "ItemProduct",
                quantity: 1,
                unitAmount: 1
            })
        })
    }
})

feature("an editor activates a draft once the catalog checks pass and moves it as the lifecycle allows; a reader is refused", {
    when() {
        const reader = as("plm_reader", () =>
            invoke(R + "transition#ProductStatus", {productId: "PLM_LIFE", statusId: "PrdActive"})
        )
        return as("plm_editor", () => {
            const missing = invoke(R + "transition#ProductStatus", {productId: "PLM_LIFE", statusId: "PrdActive"})
            const stillDraft = one("mantle.product.Product", {productId: "PLM_LIFE"}).statusId
            call("update#mantle.product.Product", {productId: "PLM_LIFE", amountUomId: "OTH_ea"})
            const skipped = invoke(R + "transition#ProductStatus", {productId: "PLM_LIFE", statusId: "PrdObsolete"})
            const active = invoke(R + "transition#ProductStatus", {
                productId: "PLM_LIFE",
                statusId: "PrdActive",
                expectedStatusId: "PrdDraft"
            })
            const stale = invoke(R + "transition#ProductStatus", {
                productId: "PLM_LIFE",
                statusId: "PrdDiscontinued",
                expectedStatusId: "PrdDraft"
            })
            const discontinued = invoke(R + "transition#ProductStatus", {productId: "PLM_LIFE", statusId: "PrdDiscontinued"})
            const other = invoke(R + "transition#ProductStatus", {productId: "PLM_OTHER_ORG", statusId: "PrdActive"})
            return {
                reader,
                missing,
                stillDraft,
                skipped,
                active,
                stale,
                discontinued,
                other,
                after: one("mantle.product.Product", {productId: "PLM_LIFE"}).statusId
            }
        })
    },
    then({reader, missing, stillDraft, skipped, active, stale, discontinued, other, after}) {
        reader.error.includes("Catalog edit authority")
        missing.error.includes("Cannot activate product")
        missing.error.includes("amountUomId")
        stillDraft == "PrdDraft"
        skipped.error.includes("PrdDraft → PrdObsolete is not allowed")
        active.error == ""
        active.statusId == "PrdActive"
        stale.error.includes("status changed")
        discontinued.error == ""
        other.error.includes("not available")
        after == "PrdDiscontinued"
    }
})
feature(
    "an editor deletes a draft nothing uses with its own rows; a linked or ordered draft, a moved product and a reader are refused",
    {
        when() {
            const reader = as("plm_reader", () => invoke(R + "delete#UnusedDraft", {productId: "PLM_UNUSED"}))
            return as("plm_editor", () => {
                const linked = invoke(R + "delete#UnusedDraft", {productId: "PLM_LINKED"})
                const ordered = invoke(R + "delete#UnusedDraft", {productId: "PLM_ORDERED"})
                call("update#mantle.product.ProductAssoc", {
                    productId: "PLM_LINKED",
                    toProductId: "PLM_UNUSED",
                    productAssocTypeEnumId: "PatEquivalent",
                    fromDate: since,
                    thruDate: since
                })
                const stillLinked = invoke(R + "delete#UnusedDraft", {productId: "PLM_UNUSED"})
                call("delete#mantle.product.ProductAssoc", {
                    productId: "PLM_LINKED",
                    toProductId: "PLM_UNUSED",
                    productAssocTypeEnumId: "PatEquivalent",
                    fromDate: since
                })
                const deleted = invoke(R + "delete#UnusedDraft", {productId: "PLM_UNUSED"})
                const moved = invoke(R + "delete#UnusedDraft", {productId: "PLM_LIFE"})
                return {
                    reader,
                    linked,
                    ordered,
                    orderedKept: one("mantle.product.Product", {productId: "PLM_ORDERED"}) != null,
                    stillLinked,
                    deleted,
                    moved,
                    product: one("mantle.product.Product", {productId: "PLM_UNUSED"}),
                    dimensions: find("mantle.product.ProductUomDimension", {productId: "PLM_UNUSED"}).count()
                }
            })
        },
        then({reader, linked, ordered, orderedKept, stillLinked, deleted, moved, product, dimensions}) {
            reader.error.includes("Catalog edit authority")
            linked.error.includes("Remove product relationships")
            ordered.error.includes("Product is used by mantle.order.OrderItem")
            orderedKept == true
            stillLinked.error.includes("Remove product relationships")
            deleted.error == ""
            product == null
            dimensions == 0
            moved.error.includes("Only unused drafts")
        }
    }
)
feature("an editor's product save keeps the signature and insurance requirements, and refuses an unknown signature value", {
    when() {
        return as("plm_editor", () => {
            const saved = invoke(R + "store#Product", {
                productId: "PLM_LIFE",
                signatureRequiredEnumId: "PsrAdult",
                shippingInsuranceReqd: "Y"
            })
            const wrong = invoke(R + "store#Product", {productId: "PLM_LIFE", signatureRequiredEnumId: "PrdActive"})
            return {saved, wrong, product: one("mantle.product.Product", {productId: "PLM_LIFE"})}
        })
    },
    then({saved, wrong, product}) {
        saved.error == ""
        wrong.error.includes("signature requirement")
        product.signatureRequiredEnumId == "PsrAdult"
        product.shippingInsuranceReqd == "Y"
    }
})
