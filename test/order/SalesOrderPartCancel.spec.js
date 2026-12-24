// A part of a sales order cancelled while the others go on: the last open part of an order that shipped in part ends it, by a proposed
// change (OrderChanges.js) and by the page's cancel of what is left; a cancelled part of a store's order keeps no shipping, and gives
// its promotion to another part (OrderParts.js cancelled). Standalone: SalesOrderEditFixtures.
// Run: ./moq test mr-mantle --spec SalesOrderPartCancel
const lib = ec.resource.script("component://mr-mantle/test/order/SalesOrderEditFixtures.js")
const {S, O, since, one, rows, n, user, run, orderOf, revisionOf} = lib
const fx = lib.fixtures("SOK")
const {org, customer, productA, productB, state, salesOrder} = fx
const C = "mantle.order.OrderChangeServices."
const store = "SOK_STORE"
const totalOf = orderId => n(orderOf(orderId).grandTotal)
// a cancel of a line proposed, approved and applied at once
const cancelByChange = (orderId, orderItemSeqId, quantity) =>
    run(state.all, C + "propose#OrderChange", {
        ...{orderId, orderChangeKindEnumId: "OckCancel", applyNow: true, reason: "Spec"},
        expectedOrderRevision: revisionOf(orderId),
        lines: [{orderItemSeqId, quantity}]
    })
// an order of the store, whose shipping is 5 for each part, with a discount of 1 once an order
function storeOrder(lines) {
    const {orderId} = call(O + "create#Order", {
        ...{vendorPartyId: org, customerPartyId: customer, productStoreId: store},
        currencyUomId: "USD",
        facilityId: "SOK_FAC"
    })
    fx.addLines(orderId, "01", lines)
    fx.shipTo(orderId, "01")
    call(O + "place#Order", {orderId})
    return orderId
}

spec({
    setupSpec() {
        fx.setup()
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        state.all = user(
            "SOK_ALL",
            [
                ...["SALES_TEAM_VIEW", "SALES_ORDER_CHANGE", "SALES_ORDER_EDIT", "PRICE_VIEW"],
                ...["ORDER_CHANGE_REQUEST", "ORDER_CHANGE_APPROVE", "ORDER_CHANGE_APPLY", "ORDER_CHANGE_HOLD_RELEASE"]
            ],
            org
        )
        call("create#mantle.request.support.ServicePolicy", {
            organizationPartyId: org,
            orderChangeSelfApproval: "Y",
            fromDate: since
        })
        const P = "mantle.product.store."
        const carrier = {productStoreId: store, carrierPartyId: "_NA_"}
        call("create#" + P + "ProductStore", {productStoreId: store, organizationPartyId: org})
        call("create#" + P + "ProductStoreShippingGateway", {...carrier, shippingGatewayConfigId: "NA_LOCAL"})
        call("create#" + P + "ProductStoreShippingRate", {
            ...{...carrier, shipmentMethodEnumId: "ShMthGround", shippingAmount: 5, currencyUomId: "USD"},
            ...{geoId: "USA", priority: 1, fromDate: since}
        })
        const {storePromotionId} = call("create#" + P + "ProductStorePromotion", {
            ...{productStoreId: store, itemDescription: "One off", serviceRegisterId: "FlatDiscount"},
            ...{sequenceNum: 1, requireCode: "N", useLimitPerOrder: 1, fromDate: since}
        })
        call("create#" + P + "ProductStorePromoParameter", {
            ...{storePromotionId, parameterName: "discountAmount"},
            parameterValue: "1"
        })
        ec.artifactExecution.enableAuthz()
    },
    setup() {
        ec.artifactExecution.disableAuthz()
    },
    cleanup() {
        ec.message.clearErrors()
        login("john.doe")
        ec.artifactExecution.enableAuthz()
    }
})

feature("the last open part of a partly shipped order is cancelled by a change, and the order is complete", {
    when() {
        const twoParts = () => {
            const orderId = salesOrder([[productA, 4, 7]], {part2: [[productB, 2, 7]]})
            call(O + "approve#Order", {orderId})
            call("mantle.shipment.ShipmentServices.ship#OrderPart", {orderId, orderPartSeqId: "01"})
            return orderId
        }
        const [byChange, byPage] = [twoParts(), twoParts()]
        // a hold a person placed ends with the order
        const held = {orderId: byChange, holdTypeEnumId: "OhtManual", holdComment: "Spec"}
        call(O + "hold#Order", held)
        const change = cancelByChange(byChange, "02", 2)
        const page = run(state.all, S + "cancel#SalesOrderRemainder", {orderId: byPage, orderRevision: revisionOf(byPage)})
        const after = orderId => ({
            status: orderOf(orderId).statusId,
            parts: rows("mantle.order.OrderPart", {orderId})
                .map(row => row.statusId.slice(5))
                .sort()
                .join(" "),
            open: rows("mantle.order.OrderHoldReason", {orderId}).filter(row => !row.releasedDate).length
        })
        // saved, decided and applied by one piece of work, whose proposal a transaction of its own does not see
        let unsaved = ""
        try {
            ec.transaction.runRequireNew(null, "Spec", () => {
                const orderId = salesOrder([[productA, 4, 7]])
                const {requestId} = call(C + "save#OrderChange", {
                    ...{orderId, orderChangeKindEnumId: "OckCancel"},
                    lines: [{orderItemSeqId: "01", changeActionEnumId: "OclCancel", quantity: 1}]
                })
                call(C + "apply#OrderChange", {requestId, previewVersion: "x", confirmed: true, operationKey: "sok-unsaved"})
            })
        } catch (error) {
            unsaved = String(error.message)
            ec.message.clearErrors()
        }
        return {change, page, unsaved, changed: after(byChange), paged: after(byPage)}
    },
    then({change, page, unsaved, changed, paged}) {
        change.outcome == "applied" && page.error == ""
        ;[changed, paged].every(row => row.status == "OrderCompleted" && row.parts == "Cancelled Completed" && row.open == 0)
        unsaved.includes("NOT_SAVED")
    }
})

feature("a cancelled part of a store's order keeps no shipping, and gives its promotion to another part that qualifies", {
    when() {
        const parted = () => {
            const orderId = storeOrder([
                [productA, 4, 7],
                [productB, 2, 7]
            ])
            const {orderItemSeqId} = rows("mantle.order.OrderItem", {orderId}).find(row => row.productId === productB)
            const moved = run(state.all, S + "move#SalesOrderLines", {
                ...{orderId, orderRevision: revisionOf(orderId)},
                ...{orderItemSeqIds: [orderItemSeqId], postalContactMechId: state.address2}
            })
            return {orderId, moved}
        }
        const promotionIn = orderId =>
            rows("mantle.order.OrderItem", {orderId})
                .filter(row => row.isPromo === "Y" && n(row.quantity) !== 0)
                .map(row => row.orderPartSeqId)
                .join(" ")
        // placed: 28 and 14 with 5 of shipping each, less 1 on one part
        const {orderId, moved} = parted()
        const before = {total: totalOf(orderId), promotion: promotionIn(orderId)}
        call(O + "cancel#OrderPart", {orderId, orderPartSeqId: before.promotion})
        const after = {total: totalOf(orderId), promotion: promotionIn(orderId)}
        call(O + "approve#Order", {orderId})
        call("mantle.shipment.ShipmentServices.ship#OrderPart", {orderId, orderPartSeqId: after.promotion})
        // approved: by a change
        const other = parted()
        call(O + "approve#Order", {orderId: other.orderId})
        const change = cancelByChange(other.orderId, "01", 4)
        return {
            ...{moved, before, after, status: orderOf(orderId).statusId, change},
            changed: {total: totalOf(other.orderId), promotion: promotionIn(other.orderId)}
        }
    },
    then({moved, before, after, status, change, changed}) {
        moved.error == "" && before.total == 51 && before.promotion == "01"
        after.promotion == "02" && after.total == 18
        status == "OrderCompleted"
        change.outcome == "applied" && changed.promotion == "02" && changed.total == 18
    }
})
