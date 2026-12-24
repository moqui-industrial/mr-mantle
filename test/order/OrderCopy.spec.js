// What a copy of an order has (OrderServices.xml clone#Order, OrderCopy.js) through clone#SalesOrder and clone#Order itself: an order
// cancelled or rejected as a whole comes back as it was ordered, any other without what is cancelled whole; and whether an order
// has a remainder to cancel; what a copy leaves out as the original's own; and a copied line of a product that is not sold any more.
// The copy of a cancelled purchase order: PurchaseOrders. Standalone: SalesOrderEditFixtures.
// Run: ./moq test mr-mantle --spec OrderCopy
const lib = ec.resource.script("component://mr-mantle/test/order/SalesOrderEditFixtures.js")
const {S, O, rows, n, run, orderOf, partOf, itemOf, revisionOf} = lib
const fx = lib.fixtures("OCP")
const {org, customer, productA, productB, state, salesOrder, edit} = fx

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

// a line under another (a discount), counted once or with its parent's quantity
const under = (orderId, parentItemSeqId, quantity, unitAmount) =>
    call(O + "create#OrderItem", {
        orderId,
        orderPartSeqId: itemOf(orderId, parentItemSeqId).orderPartSeqId,
        parentItemSeqId,
        itemTypeEnumId: "ItemDiscount",
        itemDescription: "Agreed",
        quantity,
        unitAmount
    }).orderItemSeqId
const cancelLine = (orderId, orderItemSeqId, cancelQuantity) =>
    call(O + "cancel#OrderItem", {orderId, orderItemSeqId, cancelQuantity, checkCancelPart: false})
const linesOf = orderId =>
    rows("mantle.order.OrderItem", {orderId})
        .sort((a, b) => a.orderItemSeqId.localeCompare(b.orderItemSeqId))
        .map(row => [row.orderPartSeqId, n(row.quantity), n(row.unitAmount), n(row.quantityCancelled)].join(" "))
const totalOf = orderId => n(orderOf(orderId).grandTotal)

feature("a cancelled or rejected order is copied as it was ordered, its lines cancelled in steps too, and its copy is placed", {
    when() {
        const orderId = salesOrder([
            [productA, 3, 10],
            [productB, 2, 5]
        ])
        // prorated by the cancels: 10.00 for 3, 6.67 for 2, 3.33 or 3.34 for 1
        under(orderId, "01", 1, -10)
        under(orderId, "02", 2, -1)
        call("create#mantle.account.payment.Payment", {
            orderId,
            orderPartSeqId: "01",
            paymentTypeEnumId: "PtInvoicePayment",
            paymentInstrumentEnumId: "PiPersonalCheck",
            statusId: "PmntPromised",
            fromPartyId: customer,
            toPartyId: org,
            amount: 28,
            amountUomId: "USD"
        })
        const ordered = {lines: linesOf(orderId), total: totalOf(orderId)}
        cancelLine(orderId, "01", 1)
        cancelLine(orderId, "01", 1)
        const cancelled = edit("cancel#SalesOrder", orderId, {reason: "Spec"}, state.sales)
        const source = {statusId: orderOf(orderId).statusId, total: totalOf(orderId)}
        const copy = run(state.sales, S + "clone#SalesOrder", {orderId})
        const drafted = {lines: linesOf(copy.orderId), total: totalOf(copy.orderId)}
        const placed = run(state.sales, S + "place#SalesOrder", {
            orderId: copy.orderId,
            orderRevision: revisionOf(copy.orderId)
        })
        const plain = call(O + "clone#Order", {baseOrderId: orderId}).orderId
        const rejected = salesOrder([[productA, 4, 5]])
        call(O + "reject#Order", {orderId: rejected})
        const again = call(O + "clone#Order", {baseOrderId: rejected}).orderId
        return {
            ordered,
            cancelled,
            source,
            copy,
            drafted,
            placed,
            placedAs: [orderOf(copy.orderId).statusId, totalOf(copy.orderId)],
            untouched: linesOf(orderId),
            plain: {
                lines: linesOf(plain),
                payments: rows("mantle.account.payment.Payment", {orderId: plain}).map(row => n(row.amount))
            },
            again: {lines: linesOf(again), total: totalOf(again)}
        }
    },
    then(r) {
        r.ordered == {lines: ["01 3 10 0", "01 2 5 0", "01 1 -10 0", "01 2 -1 0"], total: 28}
        r.cancelled.error === ""
        r.source == {statusId: "OrderCancelled", total: 0}
        r.copy.error === ""
        r.drafted == r.ordered
        r.placed.error === ""
        r.placedAs == ["OrderPlaced", 28]
        r.untouched[0] === "01 0 10 3"
        // the plain copy takes the product lines alone
        r.plain == {lines: r.ordered.lines.slice(0, 2), payments: [40]}
        r.again == {lines: ["01 4 5 0"], total: 20}
    }
})

feature("a line put back after a cancel is copied once: what is ordered again no longer counts as cancelled", {
    when() {
        const orderId = salesOrder([
            [productA, 5, 10],
            [productB, 5, 1]
        ])
        const quantityTo = (orderItemSeqId, quantity) => edit("store#SalesOrderLine", orderId, {orderItemSeqId, quantity}).error
        cancelLine(orderId, "01", 5)
        cancelLine(orderId, "02", 4)
        const errors = [quantityTo("01", 5), quantityTo("02", 3)]
        const partly = linesOf(orderId)
        errors.push(quantityTo("02", 6))
        const back = linesOf(orderId)
        errors.push(edit("cancel#SalesOrder", orderId, {reason: "Spec"}, state.sales).error)
        const copy = run(state.sales, S + "clone#SalesOrder", {orderId})
        return {errors, partly, back, copied: linesOf(copy.orderId)}
    },
    then({errors, partly, back, copied}) {
        errors == ["", "", "", ""]
        partly == ["01 5 10 0", "01 3 1 2"]
        back == ["01 5 10 0", "01 6 1 0"]
        copied == back
    }
})

feature(
    "a copy of a live order leaves out what is cancelled whole: a line with its discount, a part; what is left can be cancelled",
    {
        when() {
            const orderId = salesOrder(
                [
                    [productA, 10, 5],
                    [productB, 2, 6]
                ],
                {part2: [[productB, 1, 6]]}
            )
            under(orderId, "02", 1, -4)
            under(orderId, "01", 1, -2)
            const remainder = () => run(state.sales, S + "get#SalesOrder", {orderId}).can.cancelRemainder
            cancelLine(orderId, "02")
            call(O + "cancel#OrderPart", {orderId, orderPartSeqId: "02"})
            cancelLine(orderId, "01", 5)
            const half = remainder()
            const copy = run(state.sales, S + "clone#SalesOrder", {orderId})
            const parts = rows("mantle.order.OrderPart", {orderId: copy.orderId}).map(row => row.orderPartSeqId)
            const addresses = rows("mantle.order.OrderPartContactMech", {orderId: copy.orderId}).map(row => row.orderPartSeqId)
            const lines = rows("mantle.order.OrderItem", {orderId: copy.orderId})
            cancelLine(orderId, "01")
            return {
                half,
                copy,
                parts,
                addresses,
                lines: linesOf(copy.orderId),
                parent: lines.find(row => row.itemTypeEnumId === "ItemDiscount")?.parentItemSeqId,
                total: totalOf(copy.orderId),
                open: orderOf(orderId).statusId,
                none: remainder()
            }
        },
        then(r) {
            r.half === true
            r.copy.error === ""
            r.parts == ["01"]
            r.addresses.every(partSeqId => partSeqId === "01")
            r.lines == ["01 5 5 0", "01 1 -1 0"]
            r.parent === "01"
            r.total === 24
            r.open === "OrderPlaced"
            r.none === false
        }
    }
)

feature("a copy takes nothing that is the original's own, and is entered by who copies it, now", {
    when() {
        const orderId = salesOrder([[productA, 1, 5]])
        const own = {
            externalId: "SHOP-1",
            displayId: "D-1",
            originId: "WEB",
            originUrl: "https://shop.example/1",
            terminalId: "TILL-1",
            marketingVisitorKeyHash: "visitor",
            enteredByPartyId: customer,
            entryDate: "2001-02-03T00:00:00Z"
        }
        const ownPart = {
            trackingNumber: "TRACK-1",
            acknowledgedRevision: 1,
            acknowledgementNote: "Agreed",
            isNewCustomer: "Y",
            otherPartyOrderId: "THEIR-PO"
        }
        call("update#mantle.order.OrderHeader", {orderId, ...own})
        call("update#mantle.order.OrderPart", {orderId, orderPartSeqId: "01", ...ownPart})
        const copyOf = (service, parameters) => {
            const copy = run(state.sales, service, parameters)
            const header = orderOf(copy.orderId)
            const part = partOf(copy.orderId)
            return {
                error: copy.error,
                kept: Object.keys(own).filter(name => header[name] != null),
                keptPart: Object.keys(ownPart).filter(name => part[name] != null),
                enteredBy: header.enteredByPartyId,
                now: Date.now() - Number(String(header.entryDate)) < 3600000,
                parentOrderId: header.parentOrderId
            }
        }
        return {
            orderId,
            bySales: copyOf(S + "clone#SalesOrder", {orderId}),
            plain: copyOf(O + "clone#Order", {baseOrderId: orderId}),
            given: orderOf(run(state.sales, O + "clone#Order", {baseOrderId: orderId, externalId: "SHOP-2"}).orderId).externalId
        }
    },
    then({orderId, bySales, plain, given}) {
        const copied = {
            error: "",
            kept: ["enteredByPartyId", "entryDate"],
            enteredBy: "OCP_SALES",
            now: true,
            parentOrderId: orderId
        }
        bySales == {...copied, keptPart: []}
        // the plain copy keeps the customer's reference
        plain == {...copied, keptPart: ["otherPartyOrderId"]}
        given == "SHOP-2"
    }
})

feature("an order whose product is not sold any more is copied and says so, and is placed by nobody until the line is gone", {
    when() {
        const ended = "OCP_ENDED"
        call("create#mantle.product.Product", {
            productId: ended,
            productName: "Ended",
            productTypeEnumId: "PtService",
            ownerPartyId: org
        })
        const orderId = salesOrder([
            [productA, 1, 5],
            [ended, 1, 5]
        ])
        call("update#mantle.product.Product", {productId: ended, salesDiscontinuationDate: "2001-01-01T00:00:00Z"})
        const copy = run(state.sales, S + "clone#SalesOrder", {orderId})
        const parameters = () => ({orderId: copy.orderId, orderRevision: revisionOf(copy.orderId)})
        const newLine = run(state.sales, S + "store#SalesOrderLine", {...parameters(), productId: ended, quantity: 1})
        const record = () => run(state.sales, "mantle.order.OrderRecordServices.get#OrderRecord", {orderId: copy.orderId})
        const shown = record()
        const refused = [
            run(state.sales, S + "place#SalesOrder", parameters()),
            run(state.sales, O + "place#Order", {orderId: copy.orderId})
        ].map(out => out.error.trim())
        const removed = edit("delete#SalesOrderLine", copy.orderId, {orderItemSeqId: "02"}, state.sales)
        const placed = run(state.sales, S + "place#SalesOrder", parameters())
        return {
            copy,
            newLine: newLine.error,
            refused,
            lines: shown.parts?.[0].lines.map(line => line.unsoldText),
            alerts: shown.alerts?.filter(alert => alert.key === "unsold").map(alert => alert.text),
            place: shown.can?.place,
            removed,
            placed,
            statusId: orderOf(copy.orderId).statusId
        }
    },
    then(r) {
        const reason = "Discontinued product has no remaining stock"
        r.copy.error == ""
        r.newLine.includes(reason)
        r.refused.every(text => text.includes("PRODUCT_NOT_USABLE: Line 02, OCP_ENDED: " + reason))
        r.lines == ["", reason]
        r.alerts == ["Line 02, Ended: " + reason]
        r.place.allowed == false
        r.removed.error == ""
        r.placed.error == ""
        r.statusId == "OrderPlaced"
    }
})
