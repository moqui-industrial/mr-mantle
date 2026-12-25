// The direct edits of a sales order (mantle.order.SalesOrderServices, SalesOrderEdits.js) by the order desk, which has no read of
// Sales: a placed, a processing and a held order's lines, header and delivery changed at the revision read, an old revision
// refused; an approved order, on hold too, and a line on a shipment, billed or returned, refused; another organization's order
// answered as missing and Sales' reads still closed to the desk; the credit check of a raised total; edits and approvals at the
// same moment, and a part shipped or invoiced twice. SalesOrderPayments has its payments, SalesOrderParts its parts. Standalone: SalesOrderEditFixtures.
// Run: ./moq test mr-mantle --spec SalesOrderEdits
const lib = ec.resource.script("component://mr-mantle/test/order/SalesOrderEditFixtures.js")
const {S, O, since, find, one, rows, n, code, user, run, orderOf, partOf, itemOf, revisionOf, reserved, hold, release, race} = lib
const fx = lib.fixtures("SOE")
const {org, customer, otherCustomer, productA, productB, state, salesOrder, edit} = fx
// A person's release of a hold, in Sales or at the desk, or with O the one every app's release goes through.
const releaseAs = (username, orderHoldReasonId, services = S) =>
    run(username, services + (services === S ? "release#SalesOrderHold" : "release#OrderHold"), {
        orderHoldReasonId,
        releaseComment: "Spec"
    })

// an order, or its part, sent as the system does (send#PurchaseOrder's own work)
function sent(key) {
    logout()
    ec.artifactExecution.disableAuthz()
    call("mantle.order.OrderServices.update#OrderStatus", {...key, statusId: "OrderSent"})
    login("john.doe")
    ec.artifactExecution.disableAuthz()
}

spec({
    setupSpec() {
        fx.setup()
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

feature("the order desk edits a placed order's lines at the revision it read, and the second of two edits is refused", {
    when() {
        const orderId = salesOrder([
            [productA, 4, 5],
            [productB, 2, 6]
        ])
        const read = revisionOf(orderId)
        const line = {orderItemSeqId: "01", quantity: 3}
        const refusals = {
            agent: code(edit("store#SalesOrderLine", orderId, line, state.agent)),
            outsider: code(edit("store#SalesOrderLine", orderId, line, state.outsider)),
            noRevision: code(edit("store#SalesOrderLine", orderId, Object.assign({orderRevision: 0}, line))),
            sales: run(state.desk, S + "get#SalesOrder", {orderId}).orderFound,
            list: code(run(state.desk, "mantle.sales.SalesWorkspaceServices.find#SalesOrders", {}))
        }
        const changed = edit("store#SalesOrderLine", orderId, line)
        const second = edit("store#SalesOrderLine", orderId, {orderItemSeqId: "01", quantity: 9, orderRevision: read})
        const after = {item: itemOf(orderId, "01"), reserved: reserved(orderId, "01"), total: orderOf(orderId).grandTotal}
        const notAll = edit("add#SalesOrderLines", orderId, {
            lines: [
                {productId: productA, quantity: 1},
                {productId: "SOE_NONE", quantity: 1}
            ]
        })
        const lineCount = rows("mantle.order.OrderItem", {orderId}).length
        const quick = edit("add#SalesOrderLines", orderId, {
            lines: [
                {productId: productA, quantity: 1},
                {productId: productB, quantity: 2}
            ]
        })
        const [firstId, secondId] = Array.from(quick.orderItemSeqIds || [])
        const added = itemOf(orderId, firstId)
        const addedReserved = reserved(orderId, secondId)
        // a line whose stock reservation is in the stock history is closed, not deleted; a charge is deleted
        const kept = edit("delete#SalesOrderLine", orderId, {orderItemSeqId: firstId})
        const keptClosed = edit("close#SalesOrderLine", orderId, {orderItemSeqId: firstId})
        const charge = edit("store#SalesOrderLine", orderId, {itemTypeEnumId: "ItemShipping", unitAmount: 3})
        const charged = n(orderOf(orderId).grandTotal)
        // with no approval rule of the organization's orders a free line is a sales approver's
        const sample = {productId: productB, freeLine: "Y", overrideReason: "Sample"}
        const free = [state.desk, state.sales].map(username => code(edit("store#SalesOrderLine", orderId, sample, username)))
        const deleted = edit("delete#SalesOrderLine", orderId, {orderItemSeqId: charge.orderItemSeqId})
        const closed = edit("close#SalesOrderLine", orderId, {orderItemSeqId: secondId})
        const closedAgain = edit("close#SalesOrderLine", orderId, {orderItemSeqId: secondId})
        return {
            read,
            refusals,
            changed,
            second,
            after,
            notAll,
            lineCount,
            quick,
            added,
            addedReserved,
            kept,
            keptClosed,
            charge,
            charged,
            free,
            deleted,
            gone: itemOf(orderId, charge.orderItemSeqId || "NONE"),
            closed,
            closedAgain,
            closedItem: itemOf(orderId, secondId),
            closedReserved: reserved(orderId, secondId),
            order: orderOf(orderId),
            audited: rows("moqui.entity.EntityAuditLog", {pkPrimaryValue: orderId, changedFieldName: "orderRevision"}).length,
            told: call("mantle.party.CommunicationServices.get#RecordTimeline", {
                recordEntityName: "mantle.order.OrderHeader",
                recordId: orderId,
                kinds: "changes"
            }).entryList.map(entry => entry.fieldName)
        }
    },
    then(r) {
        r.refusals.agent === "RECORD_UNAVAILABLE"
        r.refusals.outsider === "RECORD_UNAVAILABLE"
        r.refusals.noRevision === "REVISION_CHANGED"
        // the reach is the one order's: nothing of Sales opens
        r.refusals.sales === false
        r.refusals.list === "PERMISSION_DENIED"
        r.changed.error === ""
        r.changed.orderRevision > r.read
        code(r.second) === "REVISION_CHANGED"
        n(r.after.item.quantity) === 3
        // the price agreed stays, not the calculated 7
        n(r.after.item.unitAmount) === 5
        r.after.reserved === 3
        n(r.after.total) === 27
        code(r.notAll) === "PRODUCT_REQUIRED"
        r.notAll.error.includes("Item 2 (SOE_NONE)")
        r.lineCount === 2
        r.quick.error === ""
        n(r.added.unitAmount) === 7
        r.addedReserved === 2
        code(r.kept) === "LINE_RECORDED"
        r.keptClosed.error === ""
        r.charge.error === ""
        r.charged === 27 + 14 + 3
        r.free.join() === "FREE_LINE_DENIED,"
        r.deleted.error === ""
        r.gone == null
        r.closed.error === ""
        code(r.closedAgain) === "NOTHING_TO_CANCEL"
        n(r.closedItem.quantity) === 0
        n(r.closedItem.quantityCancelled) === 2
        r.closedReserved === 0
        n(r.order.grandTotal) === 27
        r.order.statusId === "OrderPlaced"
        // the timeline tells what changed; that the order's revision went up with it stays in the audit log
        r.audited > 5
        r.told.includes("statusId") && !r.told.includes("orderRevision")
    }
})

feature("a product at no price is a sales approver's by every order service, or the desk's where an approval rule will judge it", {
    when() {
        const orderId = salesOrder([[productA, 4, 5]])
        const free = {quantity: 1, unitAmount: 0, requireInventory: false}
        const sample = {orderId, orderPartSeqId: "01", productId: productB, ...free}
        const stored = externalId => ({
            header: {externalId, externalRevision: "1", vendorPartyId: org, customerPartyId: customer, currencyUomId: "USD"},
            items: [{productId: productB, itemTypeEnumId: "ItemProduct", externalItemSeqId: "1", ...free}],
            parties: [],
            notes: []
        })
        const calls = username => [
            code(run(username, O + "create#OrderItem", sample)),
            code(run(username, O + "add#OrderProductQuantity", sample)),
            code(run(username, O + "update#OrderItem", {orderId, orderItemSeqId: "01", unitAmount: 0})),
            code(run(username, "mantle.order.OrderBulkServices.store#Order", stored("SOE-" + username)))
        ]
        const desk = calls(state.desk)
        const sales = calls(state.sales)
        // a charge of a product that becomes the product's line
        const {orderItemSeqId} = call(O + "create#OrderItem", {...sample, itemTypeEnumId: "ItemShipping"})
        const turn = username => run(username, O + "update#OrderItem", {orderId, orderItemSeqId, itemTypeEnumId: "ItemProduct", unitAmount: 0})
        const turned = [state.desk, state.sales].map(username => code(turn(username)))
        // a line at no price keeps it in another change
        const kept = run(state.desk, O + "update#OrderItem", {orderId, orderItemSeqId: "01", unitAmount: 0, quantity: 3}).error
        // a rule of the organization's orders judges it once its approval setting is on
        call("mantle.order.SalesApprovalServices.store#SalesApprovalPolicy", {
            ...{organizationPartyId: org, purposeEnumId: "SapOrder", ruleTypeEnumId: "SarFreeLine"},
            changeReason: "Samples are approved"
        })
        const rule = [run(state.desk, O + "create#OrderItem", sample).error]
        const policy = {organizationPartyId: org, fromDate: since, orderApprovalRequired: "Y"}
        const {salesPolicyId} = call("create#mantle.sales.policy.SalesPolicy", policy)
        rule.push(run(state.desk, O + "create#OrderItem", sample).error)
        call("update#mantle.sales.policy.SalesPolicy", {salesPolicyId, orderApprovalRequired: "N"})
        return {desk, sales, turned, kept, rule, source: itemOf(orderId, "01").priceSource}
    },
    then({desk, sales, turned, kept, rule, source}) {
        desk == Array(4).fill("FREE_LINE_DENIED")
        sales == ["", "", "", ""]
        turned == ["FREE_LINE_DENIED", ""]
        kept == "" && source == "free"
        rule[0].includes("FREE_LINE_DENIED") && rule[1] == ""
    }
})

feature("a product with no price set is on an order at once, and placed or approved once it is priced or by a sales approver", {
    when() {
        call("create#mantle.product.Product", {
            ...{productId: "SOE_NP", productName: "SOE_NP", productTypeEnumId: "PtService"},
            ...{amountUomId: "OTH_ea", ownerPartyId: org}
        })
        const line = {productId: "SOE_NP", quantity: 1, requireInventory: false}
        // an order not placed yet with the line, as the desk adds it
        const draft = service => {
            const {orderId, orderPartSeqId} = call(O + "create#Order", {
                ...{vendorPartyId: org, customerPartyId: customer, currencyUomId: "USD"}
            })
            return [orderId, run(state.desk, O + service, {orderId, orderPartSeqId, ...line})]
        }
        const place = (username, orderId) => run(username, O + "place#Order", {orderId, requireInventory: false}).error
        const [orderId, added] = draft("add#OrderProductQuantity")
        const more = run(state.desk, O + "update#OrderItem", {orderId, orderItemSeqId: "01", quantity: 2})
        const refused = place(state.desk, orderId)
        const priced = run(state.desk, O + "update#OrderItem", {orderId, orderItemSeqId: "01", unitAmount: 8})
        const placed = place(state.desk, orderId)
        const [freeId, created] = draft("create#OrderItem")
        const bySales = place(state.sales, freeId)
        const approver = user("SOE_EDITS_APPROVES", ["SALES_TEAM_VIEW", "SALES_ORDER_EDIT", "ORDER_APPROVE"], org)
        const approved = ["approve#Order", "update#OrderStatus"].map(service =>
            code(run(approver, O + service, {orderId: freeId, statusId: "OrderApproved"}))
        )
        approved.push(code(run("john.doe", O + "update#OrderStatus", {orderId: freeId, statusId: "OrderApproved"})), orderOf(freeId).statusId)
        const errors = [added, more, priced, created].map(out => out.error)
        // of the seller's rules, once its approval setting is on, a discount rule finds nothing on such a line, a free line rule does
        find("mantle.approval.ApprovalPolicy", {organizationPartyId: org}).updateAll({thruDate: since})
        const [{salesPolicyId}] = rows("mantle.sales.policy.SalesPolicy", {organizationPartyId: org})
        call("update#mantle.sales.policy.SalesPolicy", {salesPolicyId, orderApprovalRequired: "Y"})
        const judged = [{ruleTypeEnumId: "SarDiscount", discountPercent: 10}, {ruleTypeEnumId: "SarFreeLine"}].map(rule => {
            call("mantle.order.SalesApprovalServices.store#SalesApprovalPolicy", {
                ...{organizationPartyId: org, purposeEnumId: "SapOrder", changeReason: "Spec"},
                ...rule
            })
            return code({error: place(state.desk, draft("create#OrderItem")[0])})
        })
        call("update#mantle.sales.policy.SalesPolicy", {salesPolicyId, orderApprovalRequired: "N"})
        return {errors, refused, placed, bySales, approved, judged, source: itemOf(freeId, "01").priceSource}
    },
    then({errors, refused, placed, bySales, approved, judged, source}) {
        errors == ["", "", "", ""]
        refused.includes("FREE_LINE_DENIED: Line 01 (SOE_NP) has no price")
        placed == "" && bySales == ""
        source == null
        judged == ["FREE_LINE_DENIED", ""]
        approved == ["FREE_LINE_DENIED", "FREE_LINE_DENIED", "", "OrderApproved"]
    }
})

feature("a processing order takes edits; an approved one takes none, on hold too, and changes only by a proposal", {
    when() {
        const orderId = salesOrder([[productA, 2, 5]])
        call(O + "update#OrderStatus", {orderId, statusId: "OrderProcessing"})
        const processing = edit("store#SalesOrderLine", orderId, {orderItemSeqId: "01", quantity: 3})
        call(O + "approve#Order", {orderId})
        const refusedAll = edits => edits.map(([service, parameters]) => code(edit(service, orderId, parameters)))
        const directEdits = [
            ["cancel#SalesOrder", {reason: "Spec"}],
            ["store#SalesOrderLine", {orderItemSeqId: "01", quantity: 4}],
            ["add#SalesOrderLines", {lines: [{productId: productB, quantity: 1}]}],
            ["delete#SalesOrderLine", {orderItemSeqId: "01"}],
            ["close#SalesOrderLine", {orderItemSeqId: "01"}],
            ["update#SalesOrder", {orderName: "Name"}],
            ["update#SalesOrderPart", {shipBeforeDate: "2030-01-01 00:00:00"}],
            ["add#SalesOrderPayment", {paymentInstrumentEnumId: "PiPersonalCheck"}],
            ["add#SalesOrderPromoCode", {promoCode: "TEST2"}],
            ["cancel#SalesOrderRemainder", {}]
        ]
        const approved = refusedAll(directEdits.slice(0, 2))
        // what is left of an approved order is Sales' to cancel once some of it has shipped; before that it is the whole order
        const remainderRead = () => run(state.sales, S + "get#SalesOrder", {orderId}).can.cancelRemainder
        const unshipped = {can: remainderRead(), refused: code(edit("cancel#SalesOrderRemainder", orderId, {}, state.sales))}
        const {assetId} = rows("mantle.product.asset.Asset", {productId: productA, ownerPartyId: org})[0]
        const issuance = {orderId, orderItemSeqId: "01", assetId, productId: productA, quantity: 1}
        const {assetIssuanceId} = call("create#mantle.product.issuance.AssetIssuance", issuance)
        const partShipped = remainderRead()
        find("mantle.product.issuance.AssetIssuance", {assetIssuanceId}).updateAll({quantity: 0})
        const orderHoldReasonId = hold(orderId)
        const held = refusedAll(directEdits)
        const deskRelease = code(releaseAs(state.desk, orderHoldReasonId))
        const salesRemainder = code(edit("cancel#SalesOrderRemainder", orderId, {}, state.sales))
        const record = run(state.sales, "mantle.order.OrderRecordServices.get#OrderRecord", {orderId})
        const proposed = run(state.agent, "mantle.order.OrderChangeServices.propose#OrderChange", {
            orderId,
            orderChangeKindEnumId: "OckPrice",
            reason: "Agreed",
            lines: [{orderItemSeqId: "01", proposedUnitAmount: 4}]
        })
        // a hold that returns to Sent stands for its approval too
        const returnTo = holdReturnStatusId => find("mantle.order.OrderHeader", {orderId}).updateAll({holdReturnStatusId})
        returnTo("OrderSent")
        const heldSent = code(edit("cancel#SalesOrder", orderId, {reason: "Spec"}))
        returnTo("OrderApproved")
        release(orderHoldReasonId)
        const after = {order: orderOf(orderId), item: itemOf(orderId, "01"), part: partOf(orderId)}
        sent({orderId})
        return {
            processing,
            approved,
            unshipped,
            partShipped,
            held,
            deskRelease,
            salesRemainder,
            record,
            proposed,
            heldSent,
            after,
            sentRemainder: code(edit("cancel#SalesOrderRemainder", orderId))
        }
    },
    then(r) {
        r.processing.error === ""
        r.processing.statusId === "OrderProcessing"
        r.approved.every(value => value === "ORDER_APPROVED")
        r.unshipped == {can: false, refused: "ORDER_APPROVED"}
        r.partShipped === true
        r.held.every(value => value === "ORDER_APPROVED")
        r.deskRelease === "PERMISSION_DENIED"
        r.salesRemainder === "ORDER_APPROVED"
        r.record.order.statusId === "OrderHold"
        r.record.can.edit.reason.includes("was approved before its hold; propose a change")
        r.record.can.cancel.allowed === false
        r.record.can.cancelRemainder.allowed === false
        r.record.can.proposeChange.allowed === true
        r.proposed.error === ""
        r.proposed.outcome === "waiting"
        r.heldSent === "ORDER_APPROVED"
        r.after.order.statusId === "OrderApproved"
        n(r.after.item.quantity) === 3
        r.after.part.shipBeforeDate == null
        r.sentRemainder === "ORDER_APPROVED"
    }
})

feature("an order held before its approval takes edits and goes back to Placed as the desk releases it; what its remainder is", {
    when() {
        const orderId = salesOrder([[productA, 7, 5]])
        call(O + "cancel#OrderItem", {orderId, orderItemSeqId: "01", cancelQuantity: 4})
        const [listed] = Array.from(
            run(state.sales, "mantle.sales.SalesWorkspaceServices.find#SalesOrders", {text: orderId}).orderList || []
        )
        const orderHoldReasonId = hold(orderId)
        // a price agreed is for the unit it was agreed in
        const unknownUnit = code(edit("store#SalesOrderLine", orderId, {orderItemSeqId: "01", quantityUomId: "SOE_NONE"}))
        const unit = edit("store#SalesOrderLine", orderId, {orderItemSeqId: "01", quantityUomId: "OTH_A"})
        const item = itemOf(orderId, "01")
        // the desk releases a Manual hold of an order it may edit, and no other type's; who only sells it or is not its desk does not
        const others = ["OhtCredit", "OhtPayment"].map(holdTypeEnumId =>
            releaseAs(state.desk, call("create#mantle.order.OrderHoldReason", {orderId, holdTypeEnumId}).orderHoldReasonId, O)
        )
        const refused = others.concat([state.sales, state.outsider, state.agent].map(name => releaseAs(name, orderHoldReasonId)))
        for (const holdTypeEnumId of ["OhtCredit", "OhtPayment"])
            find("mantle.order.OrderHoldReason", {orderId, holdTypeEnumId}).deleteAll()
        const releaser = username =>
            run(username, "mantle.order.OrderRecordServices.get#OrderRecord", {orderId}).holds[0].releaserText
        const releaserText = releaser(state.sales)
        const deskRelease = releaseAs(state.desk, orderHoldReasonId)
        const released = orderOf(orderId).statusId
        hold(orderId)
        const remainder = edit("cancel#SalesOrderRemainder", orderId)
        return {
            listed,
            unknownUnit,
            unit,
            item,
            refused: refused.map(code),
            releaserText,
            deskRelease,
            released,
            remainder,
            left: itemOf(orderId, "01"),
            reserved: reserved(orderId, "01")
        }
    },
    then(r) {
        r.listed.shippedText === "0 / 3"
        r.unknownUnit === "UOM_INVALID"
        r.unit.error === ""
        r.unit.statusId === "OrderHold"
        r.item.quantityUomId === "OTH_A"
        n(r.item.quantity) === 3
        n(r.item.unitAmount) === 70
        r.item.priceSource !== "manual"
        r.refused == ["PERMISSION_DENIED", "PERMISSION_DENIED", "PERMISSION_DENIED", "HOLD_UNAVAILABLE", "HOLD_UNAVAILABLE"]
        r.releaserText === "An order approver or the order desk releases it"
        r.deskRelease.error === ""
        r.released === "OrderPlaced"
        r.remainder.error === ""
        r.remainder.cancelledCount === 1
        n(r.left.quantity) === 0
        n(r.left.quantityCancelled) === 7
        r.reserved === 0
    }
})

feature("an order raised over the customer's credit is held for it, placed or processing, and also while it is on another hold", {
    when() {
        call("create#mantle.account.billing.CustomerCreditPolicy", {
            organizationPartyId: org,
            customerPartyId: otherCustomer,
            currencyUomId: "USD",
            creditLimit: 100,
            actionEnumId: "CpaHold",
            fromDate: since
        })
        const processingOrder = () => {
            const orderId = salesOrder([[productA, 2, 5]], {buyer: otherCustomer})
            call(O + "update#OrderStatus", {orderId, statusId: "OrderProcessing"})
            return orderId
        }
        const raise = (orderId, quantity) => edit("store#SalesOrderLine", orderId, {orderItemSeqId: "01", quantity})
        const creditHolds = orderId =>
            rows("mantle.order.OrderHoldReason", {orderId, holdTypeEnumId: "OhtCredit"}).filter(row => !row.releasedDate)
        const orderId = processingOrder()
        const within = raise(orderId, 3)
        const orderHoldReasonId = hold(orderId)
        const over = raise(orderId, 40)
        const holds = creditHolds(orderId)
        release(orderHoldReasonId)
        const second = processingOrder()
        // a placed one: its release covers what the customer owed then, and no more
        const placed = salesOrder([[productA, 2, 5]], {buyer: otherCustomer})
        const placedOver = raise(placed, 3)
        const manager = user("SOE_CREDIT", ["CREDIT_HOLD_RELEASE"], org)
        const released = run(manager, "mantle.account.CreditServices.release#CreditHold", {orderId: placed, reason: "Known"})
        const lowered = raise(placed, 2)
        const raisedTo = raise(placed, 3)
        const raisedPast = raise(placed, 4)
        return {
            placedStatuses: [placedOver, released, lowered, raisedTo, raisedPast].map(row => row.statusId),
            within,
            over,
            holds,
            status: orderOf(orderId).statusId,
            overAgain: raise(second, 3),
            secondHolds: creditHolds(second).length
        }
    },
    then(r) {
        r.within.statusId === "OrderProcessing"
        r.over.error === ""
        r.holds.length === 1
        r.holds[0].returnStatusId === "OrderProcessing"
        r.status === "OrderHold"
        r.overAgain.statusId === "OrderHold"
        r.secondHolds === 1
        r.placedStatuses == ["OrderHold", "OrderPlaced", "OrderPlaced", "OrderPlaced", "OrderHold"]
    }
})

feature("of two changes of an order at the same moment the first is done and the second refused in words, an approval's too", {
    when() {
        const line = (orderId, quantity) => ({
            username: state.desk,
            service: S + "store#SalesOrderLine",
            parameters: {orderId, orderRevision: revisionOf(orderId), orderItemSeqId: "01", quantity}
        })
        const edited = salesOrder([[productA, 2, 5]])
        const editors = race(edited, [line(edited, 3), line(edited, 4)])
        // an edit and an approval, each of them the first once
        const approval = orderId => ({
            username: state.approver,
            service: S + "approve#SalesOrder",
            parameters: {orderId, orderRevision: revisionOf(orderId)}
        })
        const both = inOrder => {
            const orderId = salesOrder([[productA, 2, 5]])
            const errors = race(orderId, inOrder([line(orderId, 3), approval(orderId)]))
            return {errors, statusId: orderOf(orderId).statusId, quantity: n(itemOf(orderId, "01").quantity)}
        }
        // what the database ends all the same is told as a refusal, never in its words
        const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
        const told = message => {
            try {
                return lib.refuseConflict(() => {
                    throw new Error(message)
                })
            } catch (error) {
                return error.message
            }
        }
        return {
            editors,
            quantity: n(itemOf(edited, "01").quantity),
            editFirst: both(calls => calls),
            approvalFirst: both(calls => calls.reverse()),
            deadlock: told("postgres query: deadlock detected"),
            other: told("another error")
        }
    },
    then(r) {
        r.editors[0] === ""
        r.editors[2] === ""
        r.editors[1].includes("REVISION_CHANGED: ")
        r.quantity === 3
        // neither ended by the database: the second waits for the first
        r.editFirst.errors[0] === ""
        r.editFirst.errors[1].includes("REVISION_CHANGED: Order ")
        r.editFirst.statusId === "OrderPlaced"
        r.editFirst.quantity === 3
        r.approvalFirst.errors[0] === ""
        r.approvalFirst.errors[1].includes("REVISION_CHANGED: Order ")
        r.approvalFirst.statusId === "OrderApproved"
        r.approvalFirst.quantity === 2
        r.deadlock.startsWith("REVISION_CHANGED: ")
        r.deadlock.includes("deadlock") === false
        r.other === "another error"
    }
})

feature("of two people who ship or invoice a part at the same moment one does, and the second is told what there is", {
    when() {
        const username = user("SOE_SHIPS", ["SALES_TEAM_VIEW", "SHIPMENT_LOAD_EDIT", "RECEIVABLE_EDIT"], org)
        const orderId = salesOrder([[productA, 2, 5]])
        const calls = service => ["1", "2"].map(tried => ({username, service, parameters: {orderId, orderPartSeqId: "01", operationKey: service.slice(-9) + tried}}))
        const ship = "mantle.shipment.WarehouseTaskServices.create#OutgoingShipment"
        const invoice = "mantle.account.InvoiceServices.create#InvoiceFromSource"
        const tried = () =>
            calls(ship)
                .concat(calls(invoice))
                .map(({service, parameters}) => code(run(username, service, parameters)))
        const early = tried()
        // an order in processing is not approved either
        call(O + "update#OrderStatus", {orderId, statusId: "OrderProcessing"})
        const processing = tried()
        call(O + "approve#Order", {orderId})
        const canOf = () => run(username, "mantle.order.OrderRecordServices.get#OrderRecord", {orderId}).parts[0].can
        const before = canOf()
        // of an order of two parts the one approved before the other is shipped and invoiced, the other is not
        const parted = salesOrder([[productA, 1, 5]], {part2: [[productB, 1, 6]]})
        call(O + "approve#Order", {orderId: parted, orderPartSeqId: "02"})
        const ofPart = (service, orderPartSeqId) =>
            code(
                run(username, service, {orderId: parted, orderPartSeqId, operationKey: service.slice(-9) + "p" + orderPartSeqId})
            )
        const byPart = {
            header: orderOf(parted).statusId,
            can: run(username, "mantle.order.OrderRecordServices.get#OrderRecord", {orderId: parted}).parts.map(
                row => row.can.createInvoice.allowed
            ),
            invoice: [ofPart(invoice, "01"), ofPart(invoice, "02")],
            ship: [ofPart(ship, "01"), ofPart(ship, "02")]
        }
        return {
            early,
            processing,
            byPart,
            before,
            shipped: race(orderId, calls(ship)),
            invoiced: race(orderId, calls(invoice)),
            after: canOf(),
            shipments: rows("mantle.shipment.ShipmentItemSource", {orderId}).length,
            billings: rows("mantle.order.OrderItemBilling", {orderId})
        }
    },
    then(r) {
        r.early == ["NOT_APPROVED", "NOT_APPROVED", "ORDER_STATE_INVALID", "ORDER_STATE_INVALID"]
        r.processing == r.early
        r.byPart ==
            {
                header: "OrderPlaced",
                can: [false, true],
                invoice: ["ORDER_STATE_INVALID", ""],
                ship: ["NOT_APPROVED", ""]
            }
        r.before.createShipment.allowed && r.before.createInvoice.allowed
        r.shipped[0] === ""
        r.shipped[1].includes("NOTHING_TO_SHIP: ")
        r.shipments === 1
        r.invoiced[0] === ""
        r.invoiced[1].includes("SOURCE_ALREADY_INVOICED: This source is already invoiced as " + r.billings[0].invoiceId)
        r.billings.length === 1
        r.after.createShipment.allowed === false && r.after.createShipment.reason === "What is left to ship is on a shipment"
        r.after.createInvoice.reason === "Nothing is left to invoice"
    }
})

feature("a line on a shipment, billed or returned takes no edit, and a part on a shipment keeps its delivery", {
    when() {
        const orderId = salesOrder([
            [productA, 2, 5],
            [productB, 3, 5]
        ])
        call(O + "approve#Order", {orderId})
        const {shipmentId} = call("mantle.shipment.ShipmentServices.create#OrderPartShipment", {orderId, orderPartSeqId: "01"})
        const sourceOf = seq => rows("mantle.shipment.ShipmentItemSource", {orderId, orderItemSeqId: seq})[0]
        // placed with a shipment open: no service takes an approval back, so the statuses are written
        for (const entity of ["mantle.order.OrderHeader", "mantle.order.OrderPart"])
            find(entity, {orderId}).updateAll({statusId: "OrderPlaced"})
        const line = (seq, service = "store#SalesOrderLine") => code(edit(service, orderId, {orderItemSeqId: seq, quantity: 1}))
        const planned = {delete: line("02", "delete#SalesOrderLine")}
        planned.quantity = code(edit("store#SalesOrderLine", orderId, {orderItemSeqId: "02", quantity: 9}))
        planned.price = code(edit("store#SalesOrderLine", orderId, {orderItemSeqId: "02", unitAmount: 1, overrideReason: "Spec"}))
        // its description and required-by date are not what is packed, the quantity sent with them unchanged
        const details = {orderItemSeqId: "02", quantity: "3.0", itemDescription: "Blue", requiredByDate: "2030-03-04 00:00:00"}
        const described = edit("store#SalesOrderLine", orderId, details)
        const lineCan = run(state.sales, "mantle.order.OrderRecordServices.get#OrderRecord", {orderId}).parts[0].lines[1].can
        const describedItem = itemOf(orderId, "02")
        planned.toPack = n(sourceOf("02").quantity)
        planned.delivery = code(edit("update#SalesOrderPart", orderId, {postalContactMechId: state.address2}))
        planned.instructions = edit("update#SalesOrderPart", orderId, {shippingInstructions: "Ring twice"}).error
        const key = {shipmentItemSourceId: sourceOf("02").shipmentItemSourceId}
        call("update#mantle.shipment.ShipmentItemSource", Object.assign({quantityPicked: 1}, key))
        const picked = line("02")
        call("update#mantle.shipment.ShipmentItemSource", Object.assign({quantityPicked: 0}, key))
        const {returnId} = call("create#mantle.order.return.ReturnHeader", {
            statusId: "ReturnRequested",
            customerPartyId: customer,
            vendorPartyId: org
        })
        call("create#mantle.order.return.ReturnItem", {
            returnId,
            returnItemSeqId: "01",
            orderId,
            orderItemSeqId: "02",
            productId: productB,
            returnQuantity: 1,
            statusId: "ReturnRequested"
        })
        const returned = line("02")
        call("update#mantle.order.return.ReturnHeader", {returnId, statusId: "ReturnCancelled"})
        const {assetId} = rows("mantle.product.asset.Asset", {productId: productA, ownerPartyId: org})[0]
        call("create#mantle.product.issuance.AssetIssuance", {
            orderId,
            orderItemSeqId: "01",
            shipmentId,
            assetId,
            productId: productA,
            quantity: 1,
            issuedDate: ec.user.nowTimestamp
        })
        const packed = line("01")
        const cancel = code(edit("cancel#SalesOrder", orderId, {reason: "Spec"}))
        // shipped, before anything of the order is billed
        ec.entity.makeValue("mantle.shipment.Shipment").setAll({shipmentId, statusId: "ShipShipped"})
        ec.entity.find("mantle.shipment.Shipment").condition({shipmentId}).disableAuthz().updateAll({statusId: "ShipShipped"})
        const shipped = line("01")
        const {invoiceId} = call("create#mantle.account.invoice.Invoice", {
            invoiceTypeEnumId: "InvoiceSales",
            fromPartyId: org,
            toPartyId: customer,
            statusId: "InvoiceInProcess",
            currencyUomId: "USD",
            invoiceDate: ec.user.nowTimestamp
        })
        call("create#mantle.order.OrderItemBilling", {orderId, orderItemSeqId: "02", invoiceId, quantity: 1, amount: 5})
        const billed = line("02")
        const billedTerm = code(edit("update#SalesOrder", orderId, {settlementTermId: "Net30"}))
        const billedName = edit("update#SalesOrder", orderId, {orderName: "Named", otherPartyOrderId: "PO 7"}).error
        return {
            described,
            describedItem,
            lineCan,
            planned,
            picked,
            returned,
            packed,
            cancel,
            shipped,
            billed,
            billedTerm,
            billedName,
            part: partOf(orderId)
        }
    },
    then(r) {
        r.planned.delete === "LINE_ON_SHIPMENT"
        r.planned.quantity === "LINE_ON_SHIPMENT"
        r.planned.price === "LINE_ON_SHIPMENT"
        r.described.error === ""
        r.describedItem.itemDescription === "Blue"
        new Date(Number(r.describedItem.requiredByDate)).getFullYear() === 2030
        n(r.describedItem.quantity) === 3
        n(r.describedItem.unitAmount) === 5
        r.lineCan.edit.allowed === false
        r.lineCan.details.allowed === true
        r.planned.toPack === 3
        r.planned.delivery === "PART_ON_SHIPMENT"
        r.planned.instructions === ""
        r.picked === "ACTIVE_PICK"
        r.returned === "ALREADY_RETURNED"
        r.packed === "ACTIVE_PICK"
        r.cancel === "ACTIVE_PICK"
        r.shipped === "ALREADY_SHIPPED"
        r.billed === "PART_BILLED"
        r.billedTerm === "PART_BILLED"
        r.billedName === ""
        r.part.shippingInstructions === "Ring twice"
        r.part.otherPartyOrderId === "PO 7"
    }
})
feature("the home address of a customer who is an employee is no choice for their order, and no edit or proposal takes it", {
    when() {
        const orderId = salesOrder([[productA, 1, 5]])
        const homeId = call("mantle.party.ContactServices.create#PostalAddress", {
            partyId: customer,
            address1: "9 Home Lane",
            city: "Springfield",
            postalCode: "11111",
            countryGeoId: "USA",
            contactMechPurposeId: "PostalHome"
        }).contactMechId
        const listed = () =>
            run(state.desk, S + "get#SalesOrderEditOptions", {orderId}).addressOptions.map(option => option.value)
        const before = listed()
        call("create#mantle.party.PartyRelationship", {
            relationshipTypeEnumId: "PrtEmployee",
            fromPartyId: customer,
            toPartyId: org,
            fromDate: since
        })
        const after = listed()
        const proposed = run(state.agent, "mantle.order.OrderChangeServices.propose#OrderChange", {
            orderId,
            orderChangeKindEnumId: "OckAddress",
            reason: "Asked",
            addressContactMechId: homeId
        })
        return {
            before: before.includes(homeId),
            after: after.includes(homeId),
            others: before.length - after.length,
            edited: code(edit("update#SalesOrderPart", orderId, {postalContactMechId: homeId})),
            proposed: code(proposed)
        }
    },
    then(r) {
        r.before === true
        r.after === false
        r.others === 1
        r.edited === "ADDRESS_INVALID"
        r.proposed === "ADDRESS_INVALID"
    }
})
