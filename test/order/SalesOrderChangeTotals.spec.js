// A proposed change of an approved order whose total, once its shipping and tax are worked out, meets an amount rule it was not approved
// for: undone, and it waits for that rule with the total it came to (OrderChanges.js judgeTotal). Also what may be proposed of a line
// that is no product or that the order works out itself, and what a reader without amounts is told. SalesOrderChangeRules has the
// rules on what a change says itself. Standalone: SalesOrderEditFixtures.
// Run: ./moq test mr-mantle --spec SalesOrderChangeTotals
const lib = ec.resource.script("component://mr-mantle/test/order/SalesOrderEditFixtures.js")
const {S, O, since, one, rows, n, code, user, run, orderOf, itemOf, revisionOf} = lib
const fx = lib.fixtures("SOX")
const {org, customer, productA, productB, state, salesOrder, edit} = fx
const C = "mantle.order.OrderChangeServices."
const store = "SOX_STORE",
    freeFrom100 = "SOX_FREE"
let keySeq = 0

const totalOf = orderId => n(orderOf(orderId).grandTotal)
const propose = (username, orderId, orderChangeKindEnumId, line, applyNow = false, more = {}) =>
    run(username, C + "propose#OrderChange", {
        ...{orderId, orderChangeKindEnumId, applyNow, reason: "Spec"},
        expectedOrderRevision: revisionOf(orderId),
        lines: line ? [line] : [],
        ...more
    })
const nextDay = {shipmentMethodEnumId: "ShMthNextDay"}
const decide = (username, change) =>
    run(username, C + "decide#OrderChange", {requestId: change.requestId, sourceRevision: change.sourceRevision})
const readChange = (username, change) => run(username, C + "get#OrderChange", {requestId: change.requestId}).change
function applyChange(username, change) {
    const {preview} = run(username, C + "preview#OrderChange", {requestId: change.requestId})
    return run(username, C + "apply#OrderChange", {
        requestId: change.requestId,
        sourceRevision: change.sourceRevision,
        previewVersion: preview.previewVersion,
        confirmed: true,
        operationKey: "sox-" + ++keySeq
    })
}
// an order of the store, whose shipping is 5 by ground and 60 by the next day, with a discount of 1; approved unless told otherwise
function storeOrder(lines, approved = true, productStoreId = store) {
    const {orderId} = call(O + "create#Order", {
        ...{vendorPartyId: org, customerPartyId: customer, productStoreId},
        currencyUomId: "USD",
        facilityId: "SOX_FAC"
    })
    fx.addLines(orderId, "01", lines)
    fx.shipTo(orderId, "01")
    call(O + "place#Order", {orderId})
    if (approved) call(O + "approve#Order", {orderId})
    return orderId
}
// the seller's order rules while a test runs
function withRules(rules, work) {
    const ids = rules.map(
        values =>
            run(state.config, "mantle.order.SalesApprovalServices.store#SalesApprovalPolicy", {
                ...{organizationPartyId: org, purposeEnumId: "SapOrder", changeReason: "Spec"},
                ...values
            }).approvalPolicyId
    )
    try {
        return work()
    } finally {
        for (const approvalPolicyId of ids)
            call("update#mantle.approval.ApprovalPolicy", {approvalPolicyId, thruDate: ec.user.nowTimestamp})
    }
}
const from100 = {ruleTypeEnumId: "SarAmount", thresholdAmount: 100, currencyUomId: "USD"}

spec({
    setupSpec() {
        fx.setup()
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        const all = [
            ...[
                "SALES_VIEW",
                "SALES_TEAM_VIEW",
                "SALES_APPROVE",
                "SALES_ORDER_APPROVE",
                "SALES_ORDER_CHANGE",
                "SALES_ORDER_EDIT"
            ],
            ...["ORDER_CHANGE_REQUEST", "ORDER_CHANGE_HOLD_RELEASE", "PRICE_VIEW"]
        ]
        state.all = user("SOX_ALL", all, org)
        state.boss = user("SOX_BOSS", all, org)
        // who may also cancel by a change
        state.third = user("SOX_THIRD", all.concat(["ORDER_CHANGE_APPROVE", "ORDER_CHANGE_APPLY"]), org)
        state.config = user("SOX_CONFIG", ["SALES_VIEW", "SALES_CONFIGURE"], org)
        state.plain = user("SOX_PLAIN", ["ORDER_CHANGE_REQUEST"], org)
        call("create#mantle.request.support.ServicePolicy", {
            organizationPartyId: org,
            orderChangeSelfApproval: "Y",
            fromDate: since
        })
        for (const productId of [productA, productB])
            call("mantle.product.AssetServices.receive#Asset", {
                ...{productId, quantity: 200, facilityId: "SOX_FAC", locationSeqId: "PICK1", ownerPartyId: org},
                ...{assetTypeEnumId: "AstTpInventory", statusId: "AstAvailable", acquireCost: 2, acquireCostUomId: "USD"}
            })
        const P = "mantle.product.store."
        call("create#" + P + "ProductStore", {productStoreId: store, organizationPartyId: org})
        const rate = {productStoreId: store, carrierPartyId: "_NA_"}
        call("create#" + P + "ProductStoreShippingGateway", {...rate, shippingGatewayConfigId: "NA_LOCAL"})
        for (const [shipmentMethodEnumId, shippingAmount] of [
            ["ShMthGround", 5],
            ["ShMthNextDay", 60]
        ])
            call("create#" + P + "ProductStoreShippingRate", {
                ...{...rate, shipmentMethodEnumId, shippingAmount, currencyUomId: "USD"},
                ...{geoId: "USA", priority: 1, fromDate: since}
            })
        // another store ships for 30, and for nothing from 100 of goods
        call("create#" + P + "ProductStore", {productStoreId: freeFrom100, organizationPartyId: org})
        const free = {productStoreId: freeFrom100, carrierPartyId: "_NA_"}
        call("create#" + P + "ProductStoreShippingGateway", {...free, shippingGatewayConfigId: "NA_LOCAL"})
        for (const [fromAmount, thruAmount, shippingAmount] of [
            [0, 99.99, 30],
            [100, 99999, 0]
        ])
            call("create#" + P + "ProductStoreShippingRate", {
                ...{...free, fromAmount, thruAmount, shippingAmount, shipmentMethodEnumId: "ShMthGround"},
                ...{currencyUomId: "USD", geoId: "USA", priority: 1, fromDate: since}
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

feature(
    "a change whose shipping takes the total over an amount rule is undone, and waits for the rule with the total it came to",
    {
        when() {
            return withRules([from100], () => {
                // 84 with 5 of shipping, less 1
                const orderId = storeOrder([[productA, 12, 7]])
                const before = {total: totalOf(orderId), revision: revisionOf(orderId)}
                const atOnce = propose(state.all, orderId, "OckShipMethod", null, true, nextDay)
                const after = {total: totalOf(orderId), revision: revisionOf(orderId), status: orderOf(orderId).statusId}
                const read = readChange(state.boss, atOnce)
                const own = code(decide(state.all, atOnce))
                const decided = decide(state.boss, atOnce)
                const applied = applyChange(state.all, atOnce)
                const total = totalOf(orderId)

                // the same, approved as one that meets no rule and then applied; and one the estimate finds
                const later = storeOrder([[productA, 12, 7]])
                const change = propose(state.all, later, "OckShipMethod", null, false, nextDay)
                const first = decide(state.boss, change)
                const refused = applyChange(state.all, change)
                const waiting = {
                    ...readChange(state.boss, change),
                    total: totalOf(later),
                    holds: rows("mantle.order.OrderHoldReason", {orderId: later}).length
                }
                const stale = decide(state.boss, change)
                Object.assign(change, {sourceRevision: readChange(state.boss, change).sourceRevision})
                const second = decide(state.boss, change)
                const raised = storeOrder([[productA, 13, 7]])
                const more = propose(state.all, raised, "OckQuantity", {orderItemSeqId: "01", quantity: 14}, true)
                return {
                    ...{before, atOnce, after, own, decided, applied, total, first, refused, waiting, stale, second, more},
                    rules: Array.from(read.rules),
                    laterApplied: applyChange(state.all, change),
                    laterTotal: totalOf(later),
                    raisedTotal: totalOf(raised)
                }
            })
        },
        then(r) {
            r.before.total == 88
            r.atOnce.error == "" && r.atOnce.outcome == "waiting"
            r.atOnce.reason.includes("comes to $143.00") && r.atOnce.reason.includes("Total at or above $100.00")
            r.after.total == 88 && r.after.revision == r.before.revision && r.after.status == "OrderApproved"
            r.rules.length == 1 && r.rules[0].inputsText.includes("143.00") && r.rules[0].state == "requested"
            r.own == "SELF_APPROVAL"
            r.decided.error == "" && r.applied.error == ""
            r.total == 143
            r.first.error == ""
            code(r.refused) == "NOT_APPROVED" && r.refused.error.includes("$143.00")
            r.waiting.state == "requested" && r.waiting.rules.length == 1
            r.waiting.total == 88 && r.waiting.holds == 0
            // the total is another than the one its approver read before
            code(r.stale) == "STALE_REVISION"
            r.second.error == "" && r.laterApplied.error == "" && r.laterTotal == 143
            r.more.outcome == "waiting" && r.raisedTotal == 95
        }
    }
)

feature(
    "a discount's quantity is not raised and its amount is judged as one entered; no change is proposed of a line the order works out",
    {
        when() {
            return withRules([{ruleTypeEnumId: "SarDiscount", discountPercent: 20}], () => {
                const orderId = salesOrder([[productA, 10, 7]])
                for (const [orderItemSeqId, priceSource] of [
                    ["20", null],
                    ["21", "external"]
                ])
                    call("create#mantle.order.OrderItem", {
                        ...{orderId, orderItemSeqId, priceSource, orderPartSeqId: "01"},
                        ...{itemTypeEnumId: "ItemDiscount", quantity: 1, unitAmount: -2}
                    })
                call(O + "approve#Order", {orderId})
                const raised = ["20", "21"].map(orderItemSeqId =>
                    code(propose(state.all, orderId, "OckQuantity", {orderItemSeqId, quantity: 15}, true))
                )
                const price = proposedUnitAmount =>
                    propose(state.all, orderId, "OckPrice", {orderItemSeqId: "20", proposedUnitAmount}, true)
                const [positive, large, small] = [price(5), price(-20), price(-3)]

                const storeId = storeOrder([[productA, 4, 7]], false)
                const lineOf = test => rows("mantle.order.OrderItem", {orderId: storeId}).find(test).orderItemSeqId
                const promotion = lineOf(row => row.isPromo === "Y")
                const shipping = lineOf(row => row.itemTypeEnumId === "ItemShipping")
                const worked = [
                    propose(state.plain, storeId, "OckCancel", {orderItemSeqId: promotion, quantity: 1}),
                    propose(state.plain, storeId, "OckPrice", {orderItemSeqId: shipping, proposedUnitAmount: 1})
                ].map(code)
                // one there before that names the promotion's line stops nothing
                const old = propose(state.plain, storeId, "OckPrice", {orderItemSeqId: "01", proposedUnitAmount: 6})
                const [link] = rows("mantle.request.RequestItemOrder", {requestId: old.requestId})
                call("update#mantle.request.RequestItemOrder", {
                    requestItemOrderId: link.requestItemOrderId,
                    orderItemSeqId: promotion
                })
                const edited = edit("store#SalesOrderLine", storeId, {orderItemSeqId: "01", quantity: 5})
                const kept = readChange(state.all, old)
                const options = run(state.all, "mantle.order.OrderRecordServices.get#OrderRecord", {orderId: storeId}).parts[0]
                    .lines
                return {
                    ...{raised, positive, large, small, worked, edited, kept},
                    total: totalOf(orderId),
                    workedOut: Array.from(options, line => line.workedOut).join(" ")
                }
            })
        },
        then(r) {
            r.raised.join(" ") == "LINE_NOT_PRODUCT LINE_NOT_PRODUCT"
            code(r.positive) == "PRICE_REQUIRED"
            r.large.outcome == "waiting" && r.large.reason.startsWith("Discount at or beyond")
            r.small.error == "" && r.small.outcome == "applied"
            r.total == 65
            r.worked.join(" ") == "PROMOTION_LINE SHIPPING_CALCULATED"
            r.edited.error == ""
            r.kept.state == "stale"
            // its promotion's line stands under the product's
        r.workedOut == "false true"
        }
    }
)

// the next day's shipping of the store, as its carrier's rate would move
function nextDayRate(shippingAmount) {
    const key = {productStoreId: store, shipmentMethodEnumId: "ShMthNextDay"}
    const {productStoreShippingRateId} = one("mantle.product.store.ProductStoreShippingRate", key)
    call("update#mantle.product.store.ProductStoreShippingRate", {productStoreShippingRateId, shippingAmount})
}
feature("a cancel asks nobody, unless the order's total rises by it over an amount rule", {
    when() {
        return withRules([from100, {ruleTypeEnumId: "SarDiscount", discountPercent: 20}], () => {
            const cancel = (orderId, quantity) =>
                propose(state.third, orderId, "OckCancel", {orderItemSeqId: "01", quantity}, true)
            // 15 of 7 ship free: one less ships for 30
            const dearer = storeOrder([[productA, 15, 7]], true, freeFrom100)
            const raised = cancel(dearer, 1)
            const kept = totalOf(dearer)
            const decided = decide(state.boss, raised)
            const applied = applyChange(state.third, raised)
            const cheaper = storeOrder([[productA, 20, 7]], true, freeFrom100)
            return {
                ...{raised, kept, decided, applied, total: totalOf(dearer)},
                cancelled: cancel(cheaper, 2),
                left: totalOf(cheaper)
            }
        })
    },
    then({raised, kept, decided, applied, total, cancelled, left}) {
        raised.outcome == "waiting" && raised.reason.includes("$128.00") && raised.reason.includes("Total at or above")
        kept == 105
        decided.error == "" && applied.error == "" && total == 128
        cancelled.outcome == "applied"
        left == 126
    }
})

feature("a total found and approved covers a little more shipping and tax, counted from the first one approved", {
    when() {
        return withRules([from100], () => {
            try {
                const orderId = storeOrder([[productA, 12, 7]])
                const change = propose(state.all, orderId, "OckShipMethod", null, true, nextDay)
                // the rate the change is asked for again with, as the page reads it then
                const tried = rate => {
                    nextDayRate(rate)
                    const {sourceRevision} = readChange(state.boss, change)
                    return applyChange(state.all, {...change, sourceRevision})
                }
                const again = () => decide(state.boss, {...change, sourceRevision: readChange(state.boss, change).sourceRevision})
                const first = decide(state.boss, change)
                const more = tried(61.01)
                // who reads the change as it was does not decide the new total
                const stale = decide(state.boss, change)
                const second = again()
                const later = tried(61.02)
                const third = again()
                const down = tried(61)
                return {...{first, more, stale, second, later, third, down}, total: totalOf(orderId)}
            } finally {
                nextDayRate(60)
            }
        })
    },
    then({first, more, stale, second, later, third, down, total}) {
        first.error == ""
        code(more) == "NOT_APPROVED" && more.error.includes("$144.01")
        code(stale) == "STALE_REVISION"
        second.error == ""
        code(later) == "NOT_APPROVED" && later.error.includes("$144.02")
        third.error == "" && down.error == "" && total == 144
    }
})

feature("who does not see an order's amounts is told of a change and of its rules without them", {
    when() {
        return withRules([from100, {ruleTypeEnumId: "SarDiscount", discountPercent: 20}], () => {
            const orderId = salesOrder([[productA, 10, 7]])
            call("update#mantle.order.OrderItem", {orderId, orderItemSeqId: "01", calculatedUnitAmount: 7})
            call(O + "approve#Order", {orderId})
            const price = propose(state.all, orderId, "OckPrice", {orderItemSeqId: "01", proposedUnitAmount: 3.21})
            const line = propose(state.all, orderId, "OckQuantity", {productId: productB, quantity: 9})
            const charge = propose(state.all, orderId, "OckCharge", {
                ...{itemTypeEnumId: "ItemFee", itemDescription: "Pallet"},
                proposedUnitAmount: 77
            })
            const told = username => {
                const {approvalRules} = run(username, C + "get#OrderChangeOptions", {orderId})
                return JSON.stringify([approvalRules, ...[price, line, charge].map(change => readChange(username, change))])
            }
            return {plain: told(state.plain), seller: told(state.boss)}
        })
    },
    then({plain, seller}) {
        for (const amount of ["3.21", "77.00", "$100.00", "20 %", "7.00"]) assert(seller.includes(amount), amount)
        for (const amount of ["3.21", "77.00", "100.00", "20 %", "7.00"]) assert(!plain.includes(amount), amount)
        plain.includes("Total at or above a set amount")
        plain.includes("New charge: Pallet")
    }
})
