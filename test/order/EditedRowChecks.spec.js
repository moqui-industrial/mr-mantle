// The edit forms' check (EntityLib.asRead; docs/dev/Practices-App-Dev.md): a save that gives the lastUpdatedStamp the form
// read is refused with REVISION_CHANGED once another save changed the row, and one that gives none is not checked.
// Run: ./moq test mr-mantle --spec EditedRowChecks
const PREFIX = "ERC" + String(Date.now()).slice(-8)
const ids = {}
const one = (entity, key) => ec.entity.find(entity).condition(key).disableAuthz().useCache(false).one()
function call(name, parameters) {
    const out = ec.service.sync().name(name).parameters(parameters).disableAuthz().call() || {}
    const errors = ec.message.hasError() ? ec.message.getErrorsString() : ""
    ec.message.clearErrors()
    return Object.assign({errors}, out)
}
function tried(name, parameters) {
    try {
        return call(name, parameters).errors
    } catch (error) {
        ec.message.clearErrors()
        return String(error.message || error)
    }
}
// the row as a first form read it, a second save, then the first form's save with what it read, and one with no stamp
function edits(entity, key, service, first, second) {
    const read = one(entity, key).lastUpdatedStamp
    const other = tried(service, {...key, ...second, lastUpdatedStamp: read})
    const stale = tried(service, {...key, ...first, lastUpdatedStamp: read})
    const kept = one(entity, key)
    const unchecked = tried(service, {...key, ...first})
    return {other, stale, kept, unchecked, after: one(entity, key)}
}

// each edit's refusals: the second save passed, the first form's was refused and changed nothing, one with no stamp passed
const outcome = found => [found.other, found.stale.includes("REVISION_CHANGED"), found.unchecked]

spec({
    setupSpec() {
        login("john.doe")
        ids.rateAmountId = call("create#mantle.humanres.rate.RateAmount", {
            ratePurposeEnumId: "RaprClient",
            rateAmount: "10",
            rateCurrencyUomId: "USD",
            fromDate: ec.user.nowTimestamp
        }).rateAmountId
        ids.glJournalId = call("create#mantle.ledger.transaction.GlJournal", {
            glJournalName: PREFIX,
            organizationPartyId: "ORG_ZIZI_RETAIL",
            isPosted: "N"
        }).glJournalId
        ids.paymentMethodId = call("create#mantle.account.method.PaymentMethod", {
            paymentMethodTypeEnumId: "PmtOther",
            ownerPartyId: "ORG_ZIZI_RETAIL",
            description: PREFIX
        }).paymentMethodId
        ids.acctgTransId = call("create#mantle.ledger.transaction.AcctgTrans", {
            acctgTransTypeEnumId: "AttInternal",
            organizationPartyId: "ORG_ZIZI_RETAIL",
            transactionDate: ec.user.nowTimestamp,
            isPosted: "N",
            amountUomId: "USD"
        }).acctgTransId
        ids.orderId = call("create#mantle.order.OrderHeader", {
            statusId: "OrderPlaced",
            entryDate: ec.user.nowTimestamp,
            currencyUomId: "USD",
            enteredByPartyId: ec.user.userAccount.partyId
        }).orderId
        call("create#mantle.order.OrderPart", {
            orderId: ids.orderId,
            orderPartSeqId: "01",
            statusId: "OrderPlaced",
            vendorPartyId: "ORG_ZIZI_RETAIL",
            customerPartyId: "CustJqp"
        })
        ids.shipmentId = call("create#mantle.shipment.Shipment", {
            shipmentTypeEnumId: "ShpTpSales",
            statusId: "ShipScheduled",
            fromPartyId: "ORG_ZIZI_RETAIL",
            toPartyId: "CustJqp"
        }).shipmentId
        call("create#mantle.shipment.ShipmentRouteSegment", {
            shipmentId: ids.shipmentId,
            shipmentRouteSegmentSeqId: "01",
            originFacilityId: "ZIRET_WH"
        })
        ids.returnId = call("create#mantle.order.return.ReturnHeader", {
            statusId: "ReturnCreated",
            vendorPartyId: "ORG_ZIZI_RETAIL",
            customerPartyId: "CustJqp",
            entryDate: ec.user.nowTimestamp
        }).returnId
        call("create#mantle.order.return.ReturnItem", {
            returnId: ids.returnId,
            returnItemSeqId: "01",
            returnQuantity: 1,
            description: PREFIX
        })
        // a draft purchase order with a line, an RFQ and a purchase agreement with an item, by their own services
        ids.purchaseOrderId = call("mantle.order.PurchaseServices.create#PurchaseOrder", {
            organizationPartyId: "ORG_ZIZI_RETAIL",
            vendorPartyId: "ZiddlemanInc",
            facilityId: "ZIRET_WH",
            operationKey: PREFIX + "-po"
        }).orderId
    },
    cleanupSpec() {
        ec.user.logoutUser()
    }
})

feature("an edit of a row another save changed is refused and changes nothing; one with no stamp is not checked", {
    when() {
        return {
            rate: edits(
                "mantle.humanres.rate.RateAmount",
                {rateAmountId: ids.rateAmountId},
                "mantle.humanres.RateServices.update#RateAmount",
                {rateAmount: "11"},
                {rateAmount: "12"}
            ),
            journal: edits(
                "mantle.ledger.transaction.GlJournal",
                {glJournalId: ids.glJournalId},
                "mantle.ledger.LedgerServices.update#GlJournal",
                {glJournalName: PREFIX + " first"},
                {glJournalName: PREFIX + " second"}
            ),
            method: edits(
                "mantle.account.method.PaymentMethod",
                {paymentMethodId: ids.paymentMethodId},
                "mantle.account.PaymentMethodServices.update#PaymentMethodMutable",
                {description: PREFIX + " first"},
                {description: PREFIX + " second"}
            )
        }
    },
    then({rate, journal, method}) {
        outcome(rate) == ["", true, ""]
        outcome(journal) == ["", true, ""]
        outcome(method) == ["", true, ""]
        rate.kept.rateAmount.compare(12) == 0
        journal.kept.glJournalName == PREFIX + " second"
        method.kept.description == PREFIX + " second"
        rate.after.rateAmount.compare(11) == 0
        journal.after.glJournalName == PREFIX + " first"
        method.after.description == PREFIX + " first"
    }
})


feature("the same for an order's part, a return's item, an unposted transaction and a draft purchase order", {
    when() {
        const part = {orderId: ids.orderId, orderPartSeqId: "01"}
        const item = {returnId: ids.returnId, returnItemSeqId: "01"}
        const trans = {acctgTransId: ids.acctgTransId}
        const purchase = {orderId: ids.purchaseOrderId, orderPartSeqId: "01"}
        const days = count => new Date(Number(ec.user.nowTimestamp) + count * 86400000)
        const read = one("mantle.order.OrderPart", purchase).lastUpdatedStamp
        const update = "mantle.order.PurchaseServices.update#PurchaseOrder"
        const order = {orderId: ids.purchaseOrderId}
        return {
            part: edits(
                "mantle.order.OrderPart",
                part,
                "mantle.order.OrderServices.update#OrderPart",
                {priority: 2},
                {priority: 3}
            ),
            item: edits(
                "mantle.order.return.ReturnItem",
                item,
                "mantle.order.ReturnServices.update#ReturnItem",
                {description: PREFIX + " first"},
                {description: PREFIX + " second"}
            ),
            trans: edits(
                "mantle.ledger.transaction.AcctgTrans",
                trans,
                "mantle.ledger.LedgerServices.update#AcctgTrans",
                {description: PREFIX + " first"},
                {description: PREFIX + " second"}
            ),
            purchase: {
                other: tried(update, {...order, estimatedDeliveryDate: days(5), lastUpdatedStamp: read}),
                stale: tried(update, {...order, estimatedDeliveryDate: days(6), lastUpdatedStamp: read}),
                unchecked: tried(update, {...order, estimatedDeliveryDate: days(7)})
            }
        }
    },
    then(r) {
        outcome(r.part) == ["", true, ""]
        outcome(r.item) == ["", true, ""]
        outcome(r.trans) == ["", true, ""]
        outcome(r.purchase) == ["", true, ""]
        Number(r.part.kept.priority) == 3 && r.item.kept.description == PREFIX + " second"
        r.trans.kept.description == PREFIX + " second"
    }
})

feature("a shipment's form is checked by its shipment and by its route segment", {
    when() {
        const update = "mantle.shipment.ShipmentServices.update#ShipmentAndRouteSegment"
        const key = {shipmentId: ids.shipmentId, shipmentRouteSegmentSeqId: "01"}
        const shipment = one("mantle.shipment.Shipment", {shipmentId: ids.shipmentId}).lastUpdatedStamp
        const segment = one("mantle.shipment.ShipmentRouteSegment", key).lastUpdatedStamp
        const both = {...key, lastUpdatedStamp: shipment, segmentLastUpdatedStamp: segment}
        const other = tried(update, {...both, handlingInstructions: "second", masterTrackingCode: PREFIX})
        const stale = tried(update, {...both, handlingInstructions: "first"})
        const now = one("mantle.shipment.Shipment", {shipmentId: ids.shipmentId}).lastUpdatedStamp
        const staleSegment = tried(update, {...both, lastUpdatedStamp: now, handlingInstructions: "first"})
        return {other, stale, staleSegment, kept: one("mantle.shipment.Shipment", {shipmentId: ids.shipmentId})}
    },
    then({other, stale, staleSegment, kept}) {
        other == ""
        stale.includes("REVISION_CHANGED")
        staleSegment.includes("REVISION_CHANGED")
        kept.handlingInstructions == "second"
    }
})
