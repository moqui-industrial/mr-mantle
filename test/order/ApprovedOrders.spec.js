// What a person may change of an approved order by the order services beneath the order page (ApprovedOrders.js), which Marble's
// order screen and the REST API call: a sales order's ship-to, shipping method, facility, terms and lines wait for a proposed
// change, on hold after the approval too, in the order page's words, while how it is handled, the cancel of the whole order and
// of what is left of one part shipped go on; a purchase order follows its buyer's approval gate; who changes an order that waits
// for its approval is one of its authors. SalesOrderEdits has the order page's own edits, SalesOrderChanges an applied proposal,
// DropShip a line moved to a supplier and PurchaseReceipts a purchase remainder, which go on; ApprovedOrderCalls the REST API, an
// approval at the same moment and what works out an order's amounts. Fixtures: SalesOrderEditFixtures.
// Run: ./moq test mr-mantle --spec ApprovedOrders
const lib = ec.resource.script("component://mr-mantle/test/order/SalesOrderEditFixtures.js")
const {O, since, find, one, rows, n, code, run, orderOf, partOf, itemOf, hold} = lib
const fx = lib.fixtures("SAO")
const {org, customer, productA, productB, state, salesOrder, edit} = fx
const supplier = "SAO_SUPPLIER"
const facility = "SAO_FAC"
const facility2 = "SAO_FAC2"
const desk = (service, parameters) => run(state.desk, O + service, parameters)
const approvedOrder = (lines, options) => {
    const orderId = salesOrder(lines, options)
    call(O + "approve#Order", {orderId})
    return orderId
}
// one of a line's units shipped (packed and issued to a shipment that left)
const issue = (orderId, orderItemSeqId, quantity) => {
    const {assetId} = rows("mantle.product.asset.Asset", {productId: productA, ownerPartyId: org})[0]
    call("create#mantle.product.issuance.AssetIssuance", {orderId, orderItemSeqId, assetId, productId: productA, quantity})
}
const authors = orderId =>
    rows("mantle.approval.ApprovalContributor", {recordEntityName: "mantle.order.OrderHeader", recordId: orderId}).map(row =>
        String(row.userId).toLowerCase()
    )
const itemsOf = (orderId, orderPartSeqId) =>
    rows("mantle.order.OrderItem", {orderId, orderPartSeqId}).filter(row => row.productId)
const shipTo = ({postalContactMechId, facilityId, shipmentMethodEnumId}) => ({
    postalContactMechId,
    facilityId,
    shipmentMethodEnumId
})

spec({
    setupSpec() {
        fx.setup()
        ec.artifactExecution.disableAuthz()
        call("create#mantle.facility.Facility", {facilityId: facility2, facilityTypeEnumId: "FcTpWarehouse", ownerPartyId: org})
        call("create#mantle.party.Party", {partyId: supplier, partyTypeEnumId: "PtyOrganization"})
        call("create#mantle.party.Organization", {partyId: supplier, organizationName: "Approved Orders Supplier"})
        call("create#mantle.party.PartyRole", {partyId: supplier, roleTypeId: "Supplier"})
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

feature("an approved sales order keeps its ship-to, method, facility and terms, on hold too, and its handling changes", {
    when() {
        const orderId = salesOrder([[productA, 2, 5]])
        const key = {orderId, orderPartSeqId: "01"}
        const placed = desk("set#OrderPartAddress", {...key, postalContactMechId: state.address2})
        call(O + "approve#Order", {orderId})
        const before = partOf(orderId)
        const same = shipTo(before)
        const contactInfo = {
            postalContactMechId: state.address2,
            address1: "4 Edit Street",
            city: "Springfield",
            postalCode: "11111"
        }
        const addresses = () => rows("mantle.party.contact.PartyContactMech", {partyId: customer}).length
        const addressCount = addresses()
        const refusedAll = () => ({
            address: desk("update#OrderPart", {...key, postalContactMechId: state.address, priority: 2}),
            method: desk("update#OrderPart", {...key, shipmentMethodEnumId: "ShMthNextDay"}),
            shippingCalc: desk("update#OrderPart", {...key, disableShippingCalc: "Y"}),
            taxCalc: desk("update#OrderPart", {...key, disableTaxCalc: "Y"}),
            promotions: desk("update#OrderPart", {...key, disablePromotions: "Y"}),
            shippingInfo: desk("set#OrderBillingShippingInfo", {...key, shippingPostalContactMechId: state.address}),
            combinedMethod: desk("set#OrderBillingShippingInfo", {...key, carrierAndShipmentMethod: "_NA_:ShMthNextDay"}),
            named: desk("set#OrderPartAddress", {...key, postalContactMechId: state.address}),
            byAddress: desk("set#OrderPartAddress", {
                orderId,
                postalContactMechId: state.address,
                replacesContactMechId: state.address2
            }),
            stored: desk("store#OrderPartAddress", {...key, contactInfo}),
            facility: desk("update#OrderPart", {...key, facilityId: facility2}),
            nulls: desk("update#OrderPart", {...key, postalContactMechId: null, facilityId: null, shipmentMethodEnumId: null})
        })
        const approved = refusedAll()
        // what a form posts with a handling field, unchanged, is no change; an address checked by its carrier changes nothing
        const handling = desk("update#OrderPart", {...key, ...same, priority: 2, shippingInstructions: "Ring twice"})
        const sameInfo = desk("set#OrderBillingShippingInfo", {
            ...key,
            shippingPostalContactMechId: state.address2,
            carrierAndShipmentMethod: "_NA_:ShMthGround"
        })
        hold(orderId)
        const held = refusedAll()
        const heldHandling = desk("update#OrderPart", {...key, priority: 3})
        const more = {
            trackingNumber: "SAO-1",
            estimatedPickUpDate: "2031-01-02 00:00:00",
            reservationAutoEnumId: "AsResAutoApproved",
            dontCancelSetDate: "2031-01-03 00:00:00",
            maySplit: "N",
            signatureRequiredEnumId: "PsrIndirect",
            partName: "Front door"
        }
        const moreHandling = desk("update#OrderPart", {...key, ...more})
        const corrected = desk("set#OrderPartAddress", {
            orderId,
            postalContactMechId: state.address,
            replacesContactMechId: state.address2,
            openOnly: true
        })
        return {
            placed,
            same,
            approved,
            handling,
            sameInfo,
            held,
            heldHandling,
            moreHandling,
            moreKept: ["trackingNumber", "maySplit", "partName"].map(name => partOf(orderId)[name]),
            corrected,
            moreAddresses: addresses() - addressCount,
            after: partOf(orderId),
            contactMechId: state.address2
        }
    },
    then(r) {
        r.placed.error === "" && r.same.postalContactMechId === r.contactMechId
        Object.values(r.approved).every(out => code(out) === "ORDER_APPROVED")
        Object.values(r.held).every(out => code(out) === "ORDER_APPROVED")
        r.approved.address.error.includes("; propose a change of it")
        r.approved.stored.error.includes("; propose a change of it")
        r.held.address.error.includes("was approved before its hold; propose a change of it")
        r.approved.facility.error.includes("Warehouse moves it")
        r.moreHandling.error === "" && r.moreKept == ["SAO-1", "N", "Front door"]
        r.handling.error === "" && r.sameInfo.error === "" && r.heldHandling.error === ""
        Array.from(r.corrected.orderPartSeqIds).length === 0 && r.corrected.error === ""
        r.moreAddresses === 0
        shipTo(r.after) == r.same
        n(r.after.priority) === 3 && r.after.shippingInstructions === "Ring twice"
        r.after.disableTaxCalc == null && r.after.telecomContactMechId == null
    }
})

feature("an approved sales order's lines wait for a proposal until some of it ships; the whole order is cancelled as before", {
    when() {
        const lines = [
            [productA, 3, 5],
            [productB, 2, 6]
        ]
        const orderId = approvedOrder(lines, {part2: [[productA, 4, 5]]})
        const other = salesOrder([[productB, 1, 6]])
        const line = {orderId, orderItemSeqId: "01"}
        const part = {orderId, orderPartSeqId: "02"}
        const unshipped = {
            closed: desk("cancel#OrderItem", line),
            // a line sent with the call stands in for none of the ids checked
            otherLine: desk("cancel#OrderItem", {...line, orderItem: itemOf(other, "01")}),
            lowered: desk("update#OrderItem", {...line, quantity: 1}),
            raised: desk("update#OrderProductQuantity", {...line, quantity: 5}),
            added: desk("add#OrderProductQuantity", {orderId, orderPartSeqId: "01", productId: productB, quantity: 1}),
            created: desk("create#OrderItem", {orderId, orderPartSeqId: "01", productId: productB, quantity: 1, unitAmount: 6}),
            promoted: run(state.desk, "mantle.product.PromotionServices.add#OrderPromoCode", {orderId, promoCode: "SAO"}),
            unpromoted: run(state.desk, "mantle.product.PromotionServices.remove#OrderPromoCode", {
                orderId,
                promoCodeId: "SAO"
            }),
            deleted: desk("delete#OrderItem", line),
            merged: desk("merge#OrderItems", {orderId, fromOrderId: other}),
            recalculated: desk("recalc#OrderItemAmount", line),
            part: desk("cancel#OrderPart", part),
            closedPart: desk("apply#OrderBatchItem", {operation: "close", ...part})
        }
        const bulk = (id, partId) =>
            run(state.desk, "mantle.order.OrderBulkServices.change#OrderPartsStatus", {
                toStatusId: "OrderCancelled",
                inputFieldsMap: {orderId: id, orderPartSeqId: partId, orderType: "Sales"}
            })
        unshipped.bulk = bulk(orderId, "02")
        const agentRecalc = run(state.agent, O + "recalc#OrderItemAmount", {orderId: other, orderItemSeqId: "01"})
        const untouched = [n(itemOf(orderId, "01").quantity), partOf(orderId, "02").statusId]
        issue(orderId, "01", 1)
        const remainder = {
            desk: desk("cancel#OrderItem", line),
            line: run(state.sales, O + "cancel#OrderItem", line),
            part: run(state.sales, O + "cancel#OrderPart", part)
        }
        const after = {item: itemOf(orderId, "01"), partStatusId: partOf(orderId, "02").statusId}
        const single = approvedOrder([[productB, 1, 6]])
        const singlePart = desk("cancel#OrderPart", {orderId: single, orderPartSeqId: "01"})
        const whole = approvedOrder([[productB, 1, 6]], {part2: [[productB, 1, 6]]})
        const wholeOrder = desk("cancel#Order", {orderId: whole})
        const together = approvedOrder([[productB, 1, 6]], {part2: [[productB, 1, 6]]})
        const togetherOut = bulk(together, null)
        return {
            unshipped,
            agentRecalc,
            untouched,
            remainder,
            after,
            singlePart,
            wholeOrder,
            togetherOut,
            statuses: [single, whole, together].map(id => orderOf(id).statusId)
        }
    },
    then(r) {
        Object.entries(r.unshipped)
            .filter(([name, out]) => !out.error.includes("ORDER_APPROVED"))
            .map(([name]) => name) == []
        r.unshipped.closed.error.includes("; propose a change of it")
        code(r.agentRecalc) === "PERMISSION_DENIED"
        r.untouched == [3, "OrderApproved"]
        code(r.remainder.desk) === "ORDER_APPROVED"
        r.remainder.line.error === "" && r.remainder.part.error === ""
        n(r.after.item.quantity) === 1 && n(r.after.item.quantityCancelled) === 2
        r.after.partStatusId === "OrderCancelled"
        r.singlePart.error === "" && r.wholeOrder.error === "" && r.togetherOut.error === ""
        r.statuses == ["OrderCancelled", "OrderCancelled", "OrderCancelled"]
    }
})

feature("a person's reject of an approved order's line or part follows the cancel's rule, and that of the whole order goes on", {
    when() {
        const orderId = approvedOrder(
            [
                [productA, 3, 5],
                [productB, 2, 6]
            ],
            {part2: [[productA, 4, 5]]}
        )
        const other = salesOrder([[productB, 1, 6]])
        const line = {orderId, orderItemSeqId: "01"}
        const part = {orderId, orderPartSeqId: "02"}
        const refused = [
            desk("reject#OrderItem", line),
            desk("reject#OrderItem", {...line, orderItem: itemOf(other, "01")}),
            desk("reject#OrderPart", part)
        ]
        const agent = ["reject#Order", "cancel#Order"].map(service => run(state.agent, O + service, {orderId}))
        const untouched = [n(itemOf(orderId, "01").quantity), partOf(orderId, "02").statusId, orderOf(orderId).statusId]
        issue(orderId, "01", 1)
        issue(orderId, itemsOf(orderId, "02")[0].orderItemSeqId, 1)
        const remainder = [
            desk("reject#OrderItem", line),
            run(state.sales, O + "reject#OrderItem", line),
            run(state.sales, O + "reject#OrderPart", part)
        ]
        // the whole order: one shipped in part completes, one not approved is rejected (an approved one has no such status move)
        const shipped = approvedOrder([[productA, 3, 5]], {part2: [[productB, 1, 6]]})
        issue(shipped, "01", 1)
        const placed = salesOrder([[productB, 1, 6]])
        const all = [desk("reject#Order", {orderId: shipped}), desk("reject#Order", {orderId: placed})]
        // a quote not placed is its own verbs'
        find("mantle.order.OrderHeader", {orderId: other}).updateAll({orderPurposeEnumId: "OrpSalesQuote", placedDate: null})
        const quote = ["reject#Order", "cancel#Order"].map(service => desk(service, {orderId: other}).error)
        return {
            refused,
            agent,
            untouched,
            remainder,
            left: [n(itemOf(orderId, "01").quantity), partOf(orderId, "02").statusId],
            all,
            statuses: [shipped, placed].map(id => orderOf(id).statusId),
            quote
        }
    },
    then({refused, agent, untouched, remainder, left, all, statuses, quote}) {
        refused.map(code) == ["ORDER_APPROVED", "ORDER_APPROVED", "ORDER_APPROVED"]
        agent.map(code) == ["PERMISSION_DENIED", "PERMISSION_DENIED"]
        untouched == [3, "OrderApproved", "OrderApproved"]
        code(remainder[0]) === "ORDER_APPROVED" && remainder[1].error === "" && remainder[2].error === ""
        left == [1, "OrderCompleted"]
        all.every(out => out.error === "") && statuses == ["OrderCompleted", "OrderRejected"]
        quote.every(error => error.includes("QUOTE_VERB_REQUIRED"))
    }
})

feature("where someone else approves, a change before it makes its author, and a purchase order changes once the gate is off", {
    when() {
        const salesPolicyId = "SAO_POLICY"
        const inProcessing = () => {
            const orderId = salesOrder([[productA, 2, 5]])
            // as the system: where someone approves no person puts it in processing
            logout()
            ec.artifactExecution.disableAuthz()
            call(O + "update#OrderStatus", {orderId, statusId: "OrderProcessing"})
            login("john.doe")
            ec.artifactExecution.disableAuthz()
            const line = {orderId, orderItemSeqId: "01"}
            const each = [
                edit("store#SalesOrderLine", orderId, {orderItemSeqId: "01", quantity: 3}),
                desk("update#OrderItem", {...line, quantity: 4}),
                desk("update#OrderPart", {orderId, orderPartSeqId: "01", postalContactMechId: state.address2}),
                desk("cancel#OrderItem", {...line, cancelQuantity: 1})
            ].map(out => out.error)
            const proposed = run(state.desk, "mantle.order.OrderChangeServices.propose#OrderChange", {
                orderId,
                orderChangeKindEnumId: "OckShipDate",
                reason: "Spec",
                lines: [{orderItemSeqId: "01", requiredByDate: "2031-03-01T00:00:00Z"}]
            }).error
            hold(orderId)
            return {each, proposed, held: desk("update#OrderItem", {...line, quantity: 5}).error}
        }
        const ungated = inProcessing()
        const orders = ["address", "method", "line", "part"].map(kind => [
            kind,
            salesOrder([[productA, 2, 5]], kind === "part" ? {part2: [[productB, 1, 6]]} : {})
        ])
        call("create#mantle.sales.policy.SalesPolicy", {
            salesPolicyId,
            organizationPartyId: org,
            fromDate: since,
            orderApprovalRequired: "Y"
        })
        const before = orders.map(([, orderId]) => authors(orderId).includes(state.desk))
        const change = {
            address: orderId =>
                desk("set#OrderPartAddress", {orderId, orderPartSeqId: "01", postalContactMechId: state.address2}),
            method: orderId => desk("update#OrderPart", {orderId, orderPartSeqId: "01", facilityId: facility2}),
            line: orderId => desk("cancel#OrderItem", {orderId, orderItemSeqId: "01", cancelQuantity: 1}),
            part: orderId => desk("cancel#OrderPart", {orderId, orderPartSeqId: "02"})
        }
        const errors = orders.map(([kind, orderId]) => change[kind](orderId).error)
        // in processing, which is billed over REST and bought from a supplier before anyone approves it
        const processed = inProcessing()
        const wrote = orders.map(([, orderId]) => authors(orderId).includes(state.desk))

        const purchase = () => {
            const {orderId, orderPartSeqId} = call(O + "create#Order", {
                vendorPartyId: supplier,
                customerPartyId: org,
                currencyUomId: "USD",
                facilityId: facility
            })
            fx.addLines(orderId, orderPartSeqId, [[productA, 5, 2]])
            for (const entity of ["mantle.order.OrderHeader", "mantle.order.OrderPart"])
                find(entity, {orderId}).updateAll({statusId: "OrderApproved"})
            return orderId
        }
        const buyer = (service, parameters) => run("john.doe", O + service, parameters)
        const open = buyer("cancel#OrderItem", {orderId: purchase(), orderItemSeqId: "01", cancelQuantity: 1})
        call("create#mantle.order.purchase.PurchasePolicy", {
            organizationPartyId: org,
            fromDate: since,
            approvalGateEnabled: "Y",
            changeReason: "Spec"
        })
        const orderId = purchase()
        const gated = [
            buyer("cancel#OrderItem", {orderId, orderItemSeqId: "01", cancelQuantity: 1}),
            buyer("update#OrderPart", {orderId, orderPartSeqId: "01", facilityId: facility2}),
            buyer("update#OrderPart", {orderId, orderPartSeqId: "01", priority: 1})
        ]
        return {before, errors, wrote, open, gated, quantity: n(itemOf(orderId, "01").quantity), ungated, processed}
    },
    then({before, errors, wrote, open, gated, quantity, ungated, processed}) {
        ungated == {each: ["", "", "", ""], proposed: "", held: ""}
        processed.each.every(
            error => error.includes("ORDER_NOT_EDITABLE") && error.includes(" is Processing; propose a change of it")
        )
        processed.proposed === ""
        processed.held.includes(" was in processing before its hold; propose a change of it")
        before == [false, false, false, false]
        errors == ["", "", "", ""]
        wrote == [true, true, true, true]
        open.error === ""
        gated.every(out => code(out) === "ORDER_APPROVED" && out.error.includes("change it by a revision"))
        quantity === 5
    }
})
