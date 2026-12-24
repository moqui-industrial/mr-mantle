// Lines of a sales order sent to another address, which makes a part, or moved to another part (move#SalesOrderLines,
// SalesOrderEdits.js moveLines): who may, what goes with them, the payments of each part, the part left empty, and a store's
// promotions and shipping of both parts. Standalone: SalesOrderEditFixtures.
// Run: ./moq test mr-mantle --spec SalesOrderMoves
const lib = ec.resource.script("component://mr-mantle/test/order/SalesOrderEditFixtures.js")
const {S, O, since, find, one, rows, n, code, run, orderOf, partOf, itemOf, revisionOf, reserved, hold, release} = lib
const fx = lib.fixtures("SOM")
const {org, customer, productA, productB, state, salesOrder, edit} = fx
const MOVE = "move#SalesOrderLines"
const PAYMENT = "mantle.account.payment.Payment"
const store = "SOM_STORE",
    otherFacility = "SOM_FAC2"

const pay = (orderId, values = {}) =>
    call(O + "add#OrderPartPayment", {orderId, orderPartSeqId: "01", paymentMethodId: state.method, ...values}).paymentId
// the payments of the order: "part status amount", by part
const paymentsOf = orderId =>
    rows(PAYMENT, {orderId})
        .map(row => [row.orderPartSeqId, row.statusId.slice(4), n(row.amount)].join(" "))
        .sort()
        .join(", ")
const partsOf = orderId =>
    rows("mantle.order.OrderPart", {orderId})
        .map(row => [row.orderPartSeqId, row.statusId.slice(5), n(row.partTotal)].join(" "))
        .sort()
        .join(", ")
const linesOf = (orderId, orderPartSeqId) =>
    rows("mantle.order.OrderItem", {orderId, orderPartSeqId})
        .filter(row => n(row.quantity) > 0)
        .map(row => row.itemTypeEnumId + " " + n(row.quantity) * n(row.unitAmount))
        .sort()
        .join(", ")
const twoLines = options =>
    salesOrder(
        [
            [productA, 4, 5],
            [productB, 2, 6]
        ],
        options
    )
const toAddress2 = lineIds => ({orderItemSeqIds: lineIds, postalContactMechId: state.address2})

spec({
    setupSpec() {
        fx.setup()
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        call("create#mantle.facility.Facility", {
            facilityId: otherFacility,
            facilityTypeEnumId: "FcTpWarehouse",
            ownerPartyId: org
        })
        const P = "mantle.product.store."
        call("create#" + P + "ProductStore", {productStoreId: store, organizationPartyId: org})
        call("create#" + P + "ProductStoreShippingGateway", {
            productStoreId: store,
            carrierPartyId: "_NA_",
            shippingGatewayConfigId: "NA_LOCAL"
        })
        call("create#" + P + "ProductStoreShippingRate", {
            productStoreId: store,
            geoId: "USA",
            carrierPartyId: "_NA_",
            shipmentMethodEnumId: "ShMthGround",
            shippingAmount: "5.00",
            currencyUomId: "USD",
            priority: 1,
            fromDate: since
        })
        const {storePromotionId} = call("create#" + P + "ProductStorePromotion", {
            productStoreId: store,
            itemDescription: "One off",
            serviceRegisterId: "FlatDiscount",
            sequenceNum: 1,
            requireCode: "N",
            useLimitPerOrder: 1,
            fromDate: since
        })
        call("create#" + P + "ProductStorePromoParameter", {
            storePromotionId,
            parameterName: "discountAmount",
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

feature("a line sent to another address makes a part with its stock and a payment like the first, and moved back undoes it", {
    when() {
        const orderId = twoLines()
        pay(orderId)
        call("update#mantle.order.OrderPart", {
            orderId,
            orderPartSeqId: "01",
            otherPartyOrderId: "PO 7",
            shippingInstructions: "Dock 3",
            isGift: "Y",
            giftMessage: "For you"
        })
        // a discount under the line
        call("create#mantle.order.OrderItem", {
            orderId,
            orderItemSeqId: "09",
            parentItemSeqId: "02",
            orderPartSeqId: "01",
            itemTypeEnumId: "ItemDiscount",
            quantity: 1,
            unitAmount: -2
        })
        call(O + "update#OrderPartTotal", {orderId, orderPartSeqId: "01"})
        const settlementTermId = "SOM_TERM"
        call("create#mantle.account.invoice.SettlementTerm", {settlementTermId, description: "Spec"})
        call("create#mantle.order.OrderPartTerm", {orderId, orderPartSeqId: "01", settlementTermId})
        const read = revisionOf(orderId)
        const move = toAddress2(["02"])
        const refused = {
            agent: code(edit(MOVE, orderId, move, state.agent)),
            outsider: code(edit(MOVE, orderId, move, state.outsider)),
            stale: code(edit(MOVE, orderId, Object.assign({orderRevision: read - 1}, move))),
            none: code(edit(MOVE, orderId, {orderItemSeqIds: [], postalContactMechId: state.address2})),
            noAddress: code(edit(MOVE, orderId, {orderItemSeqIds: ["02"]})),
            foreign: code(edit(MOVE, orderId, {orderItemSeqIds: ["02"], postalContactMechId: state.foreignAddress})),
            all: code(edit(MOVE, orderId, toAddress2(["01", "02"]))),
            samePart: code(edit(MOVE, orderId, {orderItemSeqIds: ["02"], toOrderPartSeqId: "01"})),
            child: code(edit(MOVE, orderId, toAddress2(["09"])))
        }
        const untouched = [partsOf(orderId), paymentsOf(orderId), revisionOf(orderId) === read]
        const split = edit(
            MOVE,
            orderId,
            Object.assign({carrierAndShipmentMethod: "_NA_:ShMthNextDay", shipBeforeDate: "2031-01-01 00:00:00"}, move)
        )
        const after = {
            part: partOf(orderId, "02"),
            parts: partsOf(orderId),
            payments: paymentsOf(orderId),
            lines: linesOf(orderId, "02"),
            reserved: reserved(orderId, "02"),
            terms: rows("mantle.order.OrderPartTerm", {orderId, orderPartSeqId: "02"}).length,
            parties: rows("mantle.order.OrderPartParty", {orderId, orderPartSeqId: "02"}).length,
            revision: revisionOf(orderId)
        }
        const back = edit(MOVE, orderId, {orderItemSeqIds: ["02"], toOrderPartSeqId: "01"})
        const undone = {parts: partsOf(orderId), payments: paymentsOf(orderId), reserved: reserved(orderId, "02")}
        return {read, refused, untouched, split, after, back, undone, status: orderOf(orderId).statusId}
    },
    then({read, refused, untouched, split, after, back, undone, status}) {
        refused.agent == "RECORD_UNAVAILABLE"
        refused.outsider == "RECORD_UNAVAILABLE"
        refused.stale == "REVISION_CHANGED"
        refused.none == "LINES_REQUIRED"
        refused.noAddress == "ADDRESS_REQUIRED"
        refused.foreign == "ADDRESS_INVALID"
        refused.all == "ALL_LINES"
        refused.samePart == "PART_INVALID"
        refused.child == "ITEM_UNAVAILABLE"
        untouched[0] == "01 Placed 30"
        untouched[1] == "01 Promised 30"
        untouched[2]
        !split.error
        split.orderPartSeqId == "02"
        split.cancelledPartSeqId == null
        n(split.previousTotal) == 30 && n(split.grandTotal) == 30
        Array.from(split.parts).every(part => n(part.unpaidAmount) === 0)
        after.revision > read
        after.parts == "01 Placed 20, 02 Placed 10"
        after.payments == "01 Promised 20, 02 Promised 10"
        after.lines == "ItemDiscount -2, ItemProduct 12"
        after.reserved == 2
        after.terms == 1
        after.parties == rows("mantle.order.OrderPartParty", {orderId: split.orderId, orderPartSeqId: "01"}).length
        after.part.postalContactMechId == state.address2
        after.part.shipmentMethodEnumId == "ShMthNextDay"
        after.part.shipBeforeDate != null
        after.part.otherPartyOrderId == "PO 7"
        after.part.shippingInstructions == null && after.part.isGift == null && after.part.giftMessage == null
        !back.error
        back.cancelledPartSeqId == "02"
        undone.parts == "01 Placed 30, 02 Cancelled 0"
        undone.payments == "01 Promised 30, 02 Cancelled 0"
        undone.reserved == 2
        status == "OrderPlaced"
    }
})

feature("an authorized payment stays with its part, which keeps a line, and the answer says what a part still needs", {
    when() {
        const orderId = twoLines()
        const paymentId = pay(orderId)
        const {lastUpdatedStamp} = one(PAYMENT, {paymentId})
        call("update#" + PAYMENT, {paymentId, statusId: "PmntAuthorized", lastUpdatedStamp})
        const split = edit(MOVE, orderId, toAddress2(["02"]))
        const covered = paymentsOf(orderId)
        // more ordered in the new part than the payment covers
        edit("store#SalesOrderLine", orderId, {orderItemSeqId: "02", quantity: 4})
        const emptied = code(edit(MOVE, orderId, {orderItemSeqIds: ["01"], toOrderPartSeqId: "02"}))
        const back = edit(MOVE, orderId, {orderItemSeqIds: ["02"], toOrderPartSeqId: "01"})
        // a charge moves with a product, never alone, and none is left alone
        const chargedId = twoLines()
        const chargeId = "30"
        call("create#mantle.order.OrderItem", {
            orderId: chargedId,
            orderItemSeqId: chargeId,
            orderPartSeqId: "01",
            itemTypeEnumId: "ItemFee",
            quantity: 1,
            unitAmount: 3
        })
        const charges = [toAddress2([chargeId]), toAddress2(["01", "02"]), toAddress2(["01", chargeId])].map(move =>
            code(edit(MOVE, chargedId, move))
        )
        return {
            charges,
            chargedLines: linesOf(chargedId, "02"),
            split,
            covered,
            emptied,
            back,
            parts: partsOf(orderId),
            payments: paymentsOf(orderId)
        }
    },
    then({charges, chargedLines, split, covered, emptied, back, parts, payments}) {
        charges.join(" ") == "LINES_REQUIRED CHARGES_LEFT "
        chargedLines == "ItemFee 3, ItemProduct 20"
        !split.error
        Array.from(split.parts).every(part => n(part.unpaidAmount) === 0)
        covered == "01 Authorized 32"
        emptied == "PART_PAID"
        n(back.parts[0].unpaidAmount) == 12
        parts == "01 Placed 44, 02 Cancelled 0"
        payments == "01 Authorized 32"
    }
})

feature(
    "tax and shipping entered by hand go with the last lines of a part, and a move of the same total asks for no credit check",
    {
        when() {
            const orderId = twoLines()
            const enter = (orderItemSeqId, itemTypeEnumId, unitAmount) =>
                call("create#mantle.order.OrderItem", {
                    ...{orderId, orderItemSeqId, itemTypeEnumId, unitAmount},
                    orderPartSeqId: "01",
                    quantity: 1
                })
            enter("40", "ItemSalesTax", 4.2)
            enter("41", "ItemShipping", 3)
            // over the limit since the order was placed
            const {customerCreditPolicyId} = call("create#mantle.account.billing.CustomerCreditPolicy", {
                organizationPartyId: org,
                customerPartyId: customer,
                creditLimit: 1,
                currencyUomId: "USD",
                actionEnumId: "CpaHold",
                fromDate: since
            })
            const split = edit(MOVE, orderId, toAddress2(["02"]))
            const splitParts = partsOf(orderId)
            const emptied = edit(MOVE, orderId, {orderItemSeqIds: ["01"], toOrderPartSeqId: "02"})
            const moved = {parts: partsOf(orderId), lines: linesOf(orderId, "02")}
            // the first part is gone: the other one is meant when none is named
            const added = edit("store#SalesOrderLine", orderId, {
                productId: productA,
                quantity: 1,
                unitAmount: 5,
                overrideReason: "x"
            })
            const raised = partOf(orderId, "02").statusId
            call("update#mantle.account.billing.CustomerCreditPolicy", {customerCreditPolicyId, thruDate: ec.user.nowTimestamp})
            return {
                split,
                splitParts,
                emptied,
                moved,
                added,
                raised,
                addedTo: itemOf(orderId, added.orderItemSeqId)?.orderPartSeqId
            }
        },
        then({split, splitParts, emptied, moved, added, raised, addedTo}) {
            !split.error && !emptied.error
            splitParts == "01 Placed 27.2, 02 Placed 12"
            moved.parts == "01 Cancelled 0, 02 Placed 39.2"
            moved.lines == "ItemProduct 12, ItemProduct 20, ItemSalesTax 4.2, ItemShipping 3"
            n(emptied.previousTotal) == 39.2 && n(emptied.grandTotal) == 39.2
            !added.error
            addedTo == "02"
            raised == "OrderHold"
        }
    }
)

feature("an approved order, a part on hold, a supplier's line and stock reserved elsewhere are refused; a held order may split", {
    when() {
        const orderId = twoLines({part2: [[productA, 1, 5]]})
        const back = {orderItemSeqIds: ["02"], toOrderPartSeqId: "02"}
        call("update#mantle.order.OrderPart", {orderId, orderPartSeqId: "02", facilityId: otherFacility})
        const reservedElsewhere = code(edit(MOVE, orderId, back))
        call("update#mantle.order.OrderPart", {orderId, orderPartSeqId: "02", facilityId: partOf(orderId, "01").facilityId})
        const partHold = hold(orderId, "02")
        const intoHeld = code(edit(MOVE, orderId, back))
        const outOfHeld = code(edit(MOVE, orderId, {orderItemSeqIds: ["03"], toOrderPartSeqId: "01"}))
        release(partHold)
        // a supplier's purchase order ships the line to the customer
        const {orderId: purchaseId} = call("create#mantle.order.OrderHeader", {statusId: "OrderPlaced"})
        call("create#mantle.order.OrderPart", {orderId: purchaseId, orderPartSeqId: "01", statusId: "OrderPlaced"})
        call("create#mantle.order.OrderItem", {
            orderId: purchaseId,
            orderItemSeqId: "01",
            orderPartSeqId: "01",
            salesOrderId: orderId,
            salesOrderItemSeqId: "02"
        })
        const supplied = code(edit(MOVE, orderId, back))
        const wholeHold = hold(orderId)
        const held = edit(MOVE, orderId, toAddress2(["01"]))
        const heldParts = partsOf(orderId)
        release(wholeHold)
        const released = partsOf(orderId)
        call(O + "approve#Order", {orderId})
        const approved = code(edit(MOVE, orderId, toAddress2(["01"])))
        return {reservedElsewhere, intoHeld, outOfHeld, supplied, held, heldParts, released, approved}
    },
    then({reservedElsewhere, intoHeld, outOfHeld, supplied, held, heldParts, released, approved}) {
        reservedElsewhere == "FACILITY_LOCKED"
        intoHeld == "PART_ON_HOLD"
        outOfHeld == "PART_ON_HOLD"
        supplied == "LINE_DROP_SHIPPED"
        !held.error
        held.orderPartSeqId == "03"
        heldParts == "01 Hold 12, 02 Hold 5, 03 Hold 20"
        released == "01 Placed 12, 02 Placed 5, 03 Placed 20"
        approved == "ORDER_APPROVED"
    }
})

feature("a store works out the shipping and promotions of each part again, and a draft with an undone split is placed", {
    when() {
        const {orderId} = call(O + "create#Order", {
            vendorPartyId: org,
            customerPartyId: customer,
            currencyUomId: "USD",
            productStoreId: store,
            facilityId: "SOM_FAC"
        })
        fx.addLines(orderId, "01", [
            [productA, 4, 5],
            [productB, 2, 6]
        ])
        fx.shipTo(orderId, "01")
        call(O + "place#Order", {orderId})
        pay(orderId)
        const before = {parts: partsOf(orderId), lines: linesOf(orderId, "01")}
        const shippingId = rows("mantle.order.OrderItem", {orderId, itemTypeEnumId: "ItemShipping"})[0].orderItemSeqId
        const shipping = code(edit(MOVE, orderId, toAddress2([shippingId])))
        const lineB = rows("mantle.order.OrderItem", {orderId, productId: productB})[0].orderItemSeqId
        const split = edit(MOVE, orderId, toAddress2([lineB]))
        const after = {
            parts: partsOf(orderId),
            lines: [linesOf(orderId, "01"), linesOf(orderId, "02")],
            payments: paymentsOf(orderId)
        }
        const back = edit(MOVE, orderId, {orderItemSeqIds: [lineB], toOrderPartSeqId: "01"})
        const undone = {parts: partsOf(orderId), lines: linesOf(orderId, "01")}

        const draftId = run(state.desk, S + "create#SalesOrder", {
            organizationPartyId: org,
            customerPartyId: customer,
            operationKey: "som-draft"
        }).orderId
        edit("add#SalesOrderLines", draftId, {
            lines: [
                {productId: productA, quantity: 1},
                {productId: productB, quantity: 1}
            ]
        })
        const ids = rows("mantle.order.OrderItem", {orderId: draftId}).map(row => row.orderItemSeqId)
        const drafted = [
            edit(MOVE, draftId, toAddress2([ids[1]])).error,
            edit(MOVE, draftId, {orderItemSeqIds: [ids[1]], toOrderPartSeqId: "01"}).error
        ]
        const placed = edit("place#SalesOrder", draftId)
        return {before, shipping, split, after, back, undone, drafted, placed, draftParts: partsOf(draftId)}
    },
    then({before, shipping, split, after, back, undone, drafted, placed, draftParts}) {
        before.parts == "01 Placed 36"
        shipping == "SHIPPING_CALCULATED"
        after.lines.join(" | ") == "ItemDiscount -1, ItemProduct 20, ItemShipping 5 | ItemProduct 12, ItemShipping 5"
        !split.error
        after.parts == "01 Placed 24, 02 Placed 17"
        after.payments == "01 Promised 24, 02 Promised 17"
        n(split.previousTotal) == 36
        n(split.grandTotal) == 41
        !back.error
        n(back.grandTotal) == 36
        undone.parts == "01 Placed 36, 02 Cancelled 0"
        undone.lines == before.lines
        drafted.every(text => !text)
        !placed.error
        draftParts == "01 Placed 14, 02 Cancelled 0"
    }
})
