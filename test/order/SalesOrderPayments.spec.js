// The payments, promotion codes and parts of a sales order edited directly (mantle.order.SalesOrderServices, SalesOrderEdits.js): a
// payment never more than the order's total, never authorized by an edit, and a gateway that takes the money at once kept to
// PAYMENT_EDIT; a store order's promotion code; a second part's line and delivery, and a part approved, on hold too, that takes no
// edit and comes back from every hold as it was. Also a new order of the order desk, the order record (OrderRecords.js) of an order
// of two parts, and a proposed change approved and applied in one step (OrderChanges.js propose). Standalone:
// SalesOrderEditFixtures.
// Run: ./moq test mr-mantle --spec SalesOrderPayments
const lib = ec.resource.script("component://mr-mantle/test/order/SalesOrderEditFixtures.js")
const {S, O, since, find, one, rows, n, code, run, orderOf, partOf, itemOf, revisionOf, hold, release} = lib
const fx = lib.fixtures("SOP")
const {org, otherOrg, customer, productA, productB, state, addLines, shipTo, salesOrder, edit} = fx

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

feature("payments: within the order's total, by its payer's method, authorized only when asked, a capture for PAYMENT_EDIT", {
    when() {
        const orderId = salesOrder([[productA, 4, 5]])
        const paymentsOf = () => rows("mantle.account.payment.Payment", {orderId})
        const add = parameters => edit("add#SalesOrderPayment", orderId, parameters)
        const foreign = add({paymentMethodId: state.foreignMethod})
        const over = add({paymentMethodId: state.method, amount: 21})
        const added = add({paymentMethodId: state.method, amount: 12, operationKey: "sop-pay-1"})
        const repeated = add({paymentMethodId: state.method, amount: 12, operationKey: "sop-pay-1"})
        const rest = add({paymentInstrumentEnumId: "PiPersonalCheck"})
        const nothing = add({paymentInstrumentEnumId: "PiPersonalCheck"})
        const paymentId = added.paymentId
        const payment = () => one("mantle.account.payment.Payment", {paymentId})
        const lastUpdated = payment().lastUpdatedStamp
        const change = parameters =>
            edit(
                "update#SalesOrderPayment",
                orderId,
                Object.assign({paymentId, lastUpdated: payment().lastUpdatedStamp}, parameters)
            )
        const changed = change({amount: 11})
        const stale = change({amount: 10, lastUpdated})
        const tooMuch = change({amount: 13})
        // an edit of the order leaves the payments as they are
        const revision = revisionOf(orderId)
        const line = edit("store#SalesOrderLine", orderId, {orderItemSeqId: "01", quantity: 5})
        const untouched = payment()
        const authorize = (id = paymentId, extra = {}) =>
            edit(
                "authorize#SalesOrderPayment",
                orderId,
                Object.assign(
                    {paymentId: id, lastUpdated: one("mantle.account.payment.Payment", {paymentId: id}).lastUpdatedStamp},
                    extra
                )
            )
        const noMethod = authorize(rest.paymentId)
        // a gateway that authorizes and captures in one call: the money taken, which is PAYMENT_EDIT's
        call("create#mantle.account.method.PaymentGatewayConfig", {
            paymentGatewayConfigId: "SOP_SALE",
            paymentGatewayTypeEnumId: "PgtTest",
            description: "Spec sale",
            authorizeServiceName: "mantle.account.PaymentTestServices.authorizeAndCapture#Payment"
        })
        const gateway = paymentGatewayConfigId =>
            call("update#mantle.account.method.PaymentMethod", {paymentMethodId: state.method, paymentGatewayConfigId})
        gateway("SOP_SALE")
        const sale = authorize()
        gateway("TEST_DECLINE")
        const declined = authorize()
        gateway("TEST_APPROVE")
        // a declined payment replaced by another does not come back over the order's total
        const instead = add({paymentInstrumentEnumId: "PiPersonalCheck"})
        const overTotal = authorize()
        const insteadKey = {paymentId: instead.paymentId}
        const less = change(
            Object.assign(
                {amount: 6, lastUpdated: one("mantle.account.payment.Payment", insteadKey).lastUpdatedStamp},
                insteadKey
            )
        )
        // the customer's payment page, or the checkout of several orders, has its own say
        call("create#mantle.account.payment.PortalPaymentAttempt", {paymentId, settledDate: ec.user.nowTimestamp})
        const attempt = authorize()
        call("delete#mantle.account.payment.PortalPaymentAttempt", {paymentId})
        const script = name => ec.resource.script("component://mr-mantle/service/mantle/order/" + name)
        const group = script("SalesOrderEdits.js").refusals.authorizePayment(
            script("OrderFacts.js").factsOf(orderId),
            Object.assign({}, payment().getMap(), {isGroupPayment: "Y"})
        ).code
        const otherId = salesOrder([[productA, 1, 5]])
        const otherOrder = code(authorize(paymentId, {orderId: otherId, orderRevision: revisionOf(otherId)}))
        const authorized = authorize(paymentId, {operationKey: "sop-auth-1"})
        const again = authorize()
        const replayed = authorize(paymentId, {operationKey: "sop-auth-1", orderRevision: 0, lastUpdated})
        const sent = rows("mantle.account.method.PaymentGatewayResponse", {paymentId, resultSuccess: "Y"}).length
        const options = run(state.desk, S + "get#SalesOrderEditOptions", {orderId})
        // expired at the gateway: promised again, and the page says so
        find("mantle.account.payment.Payment", {paymentId}).updateAll({statusId: "PmntPromised"})
        const alertsNow = () => run(state.sales, "mantle.order.OrderRecordServices.get#OrderRecord", {orderId}).alerts
        const alerts = alertsNow()
        // its amount another one than was authorized
        find("mantle.account.payment.Payment", {paymentId}).updateAll({amount: 13})
        const overTotalAlerts = alertsNow().filter(alert => alert.key.startsWith("payment"))
        return {
            lapsed: alerts.filter(alert => alert.paymentId === paymentId).map(alert => [alert.key, alert.action]),
            overAlerts: overTotalAlerts.map(alert => [alert.key, alert.action]),
            foreign,
            over,
            added,
            repeated,
            rest,
            restAmount: one("mantle.account.payment.Payment", {paymentId: rest.paymentId}).amount,
            nothing,
            changed,
            stale,
            tooMuch,
            line,
            revision,
            untouched,
            noMethod,
            sale,
            declined,
            instead,
            overTotal,
            less,
            attempt,
            group,
            otherOrder,
            authorized,
            again,
            replayed,
            sent,
            count: paymentsOf().length,
            optionsText: JSON.stringify(options),
            options
        }
    },
    then(r) {
        code(r.foreign) !== ""
        code(r.over) === "PAYMENT_EXCEEDS_ORDER"
        r.added.error === ""
        r.repeated.paymentId === r.added.paymentId
        n(r.restAmount) === 8
        code(r.nothing) === "NOTHING_DUE"
        r.changed.error === ""
        code(r.stale) === "REVISION_CHANGED"
        code(r.tooMuch) === "PAYMENT_EXCEEDS_ORDER"
        r.line.error === ""
        n(r.untouched.amount) === 11
        r.untouched.statusId === "PmntPromised"
        code(r.noMethod) === "PAYMENT_METHOD_REQUIRED"
        code(r.sale) === "CAPTURE_DENIED"
        r.declined.outcome === "declined"
        r.instead.error === ""
        code(r.overTotal) === "PAYMENT_EXCEEDS_ORDER"
        r.less.error === ""
        code(r.attempt) === "PAYMENT_ATTEMPT"
        r.group === "GROUP_PAYMENT"
        r.otherOrder === "PAYMENT_UNAVAILABLE"
        r.authorized.outcome === "authorized"
        r.authorized.paymentStatusId === "PmntAuthorized"
        code(r.again) === "PAYMENT_NOT_EDITABLE"
        r.replayed.error === ""
        r.replayed.outcome === "authorized"
        r.sent === 1
        r.lapsed == [["paymentLapsed", "authorize"]]
        r.overAlerts ==
            [
                ["paymentChanged", null],
                ["paymentDifference", "changePayment"]
            ]
        r.count === 3
        r.options.paymentMethodOptions.length === 1
        r.options.paymentMethodOptions[0].label.endsWith("1111")
        r.optionsText.includes("4111") === false
        r.options.addressOptions.length >= 2
        r.options.addressOptions.some(row => row.value === state.foreignAddress) === false
        r.options.instrumentOptions.length > 1
    }
})

feature("an answer lost to a database conflict: nothing more is sent until the gateway is asked for its details", {
    when() {
        const T = "mantle.account.PaymentTestServices."
        call("create#mantle.account.method.PaymentGatewayConfig", {
            paymentGatewayConfigId: "SOP_CONFLICT",
            paymentGatewayTypeEnumId: "PgtTest",
            description: "Spec conflict",
            authorizeServiceName: T + "alwaysConflict#PaymentAuthorization",
            detailsServiceName: T + "alwaysApprove#PaymentDetails"
        })
        const orderId = salesOrder([[productA, 1, 5]])
        const {paymentId} = edit("add#SalesOrderPayment", orderId, {paymentMethodId: state.method})
        const payment = () => one("mantle.account.payment.Payment", {paymentId})
        const gateway = paymentGatewayConfigId =>
            call("update#mantle.account.method.PaymentMethod", {paymentMethodId: state.method, paymentGatewayConfigId})
        const authorize = () => edit("authorize#SalesOrderPayment", orderId, {paymentId, lastUpdated: payment().lastUpdatedStamp})
        const answers = () => rows("mantle.account.method.PaymentGatewayResponse", {paymentId})
        gateway("SOP_CONFLICT")
        const lost = authorize()
        // recorded once the transaction is rolled back, on a thread of its own
        for (let waited = 0; waited < 5000 && !answers().length; waited += 20) sleep(20)
        const recorded = answers()
        const again = authorize()
        const {payments} = run(state.sales, "mantle.order.OrderRecordServices.get#OrderRecord", {orderId})
        call("mantle.account.PaymentServices.get#SinglePaymentGatewayDetails", {paymentId})
        gateway("TEST_APPROVE")
        return {lost, recorded, again, shown: payments[0].gatewayText, found: payment()}
    },
    then(r) {
        code(r.lost) === "GATEWAY_OUTCOME_UNKNOWN"
        r.lost.error.includes("look at the payment's gateway details before you try again")
        r.lost.error.includes("deadlock") === false
        r.recorded.map(row => row.resultUnknown + row.paymentOperationEnumId) == ["YPgoAuthorize"]
        !!r.recorded[0].idempotencyKey
        r.again.outcome === "pending"
        r.shown.startsWith("No answer yet")
        r.found.statusId === "PmntAuthorized"
        r.found.paymentRefNum === "TEST-" + r.recorded[0].idempotencyKey.slice(0, 12)
    }
})

feature("a promotion code of a store's order, added and removed; a wrong one, and one on an order of no store, refused", {
    when() {
        const {orderId, orderPartSeqId} = call(O + "create#Order", {
            productStoreId: "POPC_DEFAULT",
            vendorPartyId: "ORG_ZIZI_RETAIL",
            customerPartyId: customer,
            currencyUomId: "USD"
        })
        addLines(orderId, orderPartSeqId, [["DEMO_1_1", 2, null]])
        shipTo(orderId, orderPartSeqId)
        call(O + "place#Order", {orderId})
        const discount = () => rows("mantle.order.OrderItem", {orderId, itemTypeEnumId: "ItemDiscount"}).length
        const before = discount()
        const store = (service, parameters) => edit(service, orderId, parameters, state.storeDesk)
        const wrong = store("add#SalesOrderPromoCode", {promoCode: "NO-SUCH-CODE"})
        const added = store("add#SalesOrderPromoCode", {promoCode: "TEST2"})
        const withCode = discount()
        const shipping = store("store#SalesOrderLine", {itemTypeEnumId: "ItemShipping", unitAmount: 1})
        const removed = store("remove#SalesOrderPromoCode", {promoCodeId: added.promoCodeId})
        const without = discount()
        const plainId = salesOrder([[productA, 1, 5]])
        const noStore = edit("add#SalesOrderPromoCode", plainId, {promoCode: "TEST2"})
        find("mantle.order.OrderItem", {orderId: plainId, orderItemSeqId: "01"}).updateAll({isPromo: "Y"})
        const promotion = edit("store#SalesOrderLine", plainId, {orderItemSeqId: "01", quantity: 2})
        // its payment by the store's gateway, the key kept with the gateway's answer
        const paid = store("add#SalesOrderPayment", {paymentMethodId: state.method, amount: 1})
        const authorize = () =>
            store("authorize#SalesOrderPayment", {
                paymentId: paid.paymentId,
                lastUpdated: one("mantle.account.payment.Payment", {paymentId: paid.paymentId}).lastUpdatedStamp,
                operationKey: "sop-store-auth-1"
            })
        return {
            before,
            wrong,
            added,
            withCode,
            promotion,
            shipping,
            removed,
            without,
            noStore,
            authorized: [authorize(), authorize()],
            sent: rows("mantle.account.method.PaymentGatewayResponse", {operationKey: "sop-store-auth-1"}).length
        }
    },
    then(r) {
        code(r.wrong) === "PROMO_CODE_REFUSED"
        r.added.error === ""
        r.withCode > r.before
        code(r.promotion) === "PROMOTION_LINE"
        code(r.shipping) === "SHIPPING_CALCULATED"
        r.removed.error === ""
        r.without === r.before
        r.authorized.map(out => out.outcome) == ["authorized", "authorized"]
        r.sent === 1
        code(r.noStore) === "PROMO_STORE_ONLY"
    }
})

feature("the second part of an order takes its own line and delivery, to its customer's addresses alone, a part approved none", {
    when() {
        const orderId = salesOrder([[productA, 1, 5]], {part2: [[productB, 1, 6]]})
        const newLine = {productId: productA, quantity: 2, unitAmount: 4, overrideReason: "Agreed"}
        const noPart = edit("store#SalesOrderLine", orderId, newLine)
        const stored = edit("store#SalesOrderLine", orderId, Object.assign({orderPartSeqId: "02"}, newLine))
        const foreign = edit("update#SalesOrderPart", orderId, {orderPartSeqId: "02", postalContactMechId: state.foreignAddress})
        const dates = edit("update#SalesOrderPart", orderId, {
            orderPartSeqId: "02",
            shipAfterDate: "2030-02-02 00:00:00",
            shipBeforeDate: "2030-01-01 00:00:00"
        })
        const moved = edit("update#SalesOrderPart", orderId, {
            orderPartSeqId: "02",
            postalContactMechId: state.address2,
            carrierAndShipmentMethod: "_NA_:ShMthNextDay",
            shipBeforeDate: "2030-01-01 00:00:00",
            isGift: "Y",
            giftMessage: "Enjoy"
        })
        const read = revisionOf(orderId)
        const typed = edit("update#SalesOrderPart", orderId, {
            orderPartSeqId: "02",
            address: {address1: "9 New Road", city: "Shelbyville", postalCode: "22222", countryGeoId: "USA"}
        })
        const typedTo = one("mantle.party.contact.PostalAddress", {contactMechId: partOf(orderId, "02").postalContactMechId})
        const phone = edit("update#SalesOrderPart", orderId, {orderPartSeqId: "02", telecomContactMechId: state.foreignPhone})
        const [part1, part2] = [partOf(orderId, "01"), partOf(orderId, "02")]
        // the first part approved on its own, then held on its own, then with the whole order
        call(O + "approve#Order", {orderId, orderPartSeqId: "01"})
        const change = (orderItemSeqId, quantity) => edit("store#SalesOrderLine", orderId, {orderItemSeqId, quantity})
        const tried = (quantity, others = []) => ({
            statusId: orderOf(orderId).statusId,
            refused: [change("01", quantity), edit("cancel#SalesOrderRemainder", orderId), ...others.map(call => call())].map(
                code
            ),
            other: change(stored.orderItemSeqId, quantity).error
        })
        const partApproved = tried(3)
        const partHold = hold(orderId, "01")
        const partHeld = tried(4)
        release(partHold)
        const statuses = () =>
            [orderOf(orderId), partOf(orderId, "01"), partOf(orderId, "02")].map(row => row.statusId.slice(5)).join(" ")
        const partReleased = statuses()
        const wholeHold = hold(orderId)
        const wholeHeld = tried(5, [
            () => edit("update#SalesOrderPart", orderId, {orderPartSeqId: "01", shipBeforeDate: "2030-01-01 00:00:00"}),
            () => edit("add#SalesOrderPayment", orderId, {orderPartSeqId: "01", paymentInstrumentEnumId: "PiPersonalCheck"}),
            () => edit("cancel#SalesOrder", orderId, {reason: "Spec"})
        ])
        // each part back to its own status, in whatever order the holds open together are released
        const releasing = ids =>
            ids.map(id => {
                release(id)
                return statuses()
            })
        const returns = () =>
            [orderOf(orderId), partOf(orderId, "01"), partOf(orderId, "02")].map(row => row.holdReturnStatusId || "").join(" ")
        const kept = returns()
        // no save of the order or a part writes it
        for (const [noun, key] of [["Header"], ["Part", {orderPartSeqId: "01"}]])
            call(O + "update#Order" + noun, Object.assign({orderId, holdReturnStatusId: "OrderProcessing"}, key))
        const saved = returns()
        const wholeReleased = releasing([wholeHold])
        const cleared = returns()
        const stillApproved = tried(5)
        const wholeFirst = releasing([hold(orderId), hold(orderId, "02")])
        const partFirst = releasing([hold(orderId, "01"), hold(orderId)])
        const eachPart = releasing([hold(orderId, "02"), hold(orderId, "01")])
        // a hold of no stored status returns to its reason's, and to Placed when that has none either
        const forget = (returnStatusId, orderHoldReasonId = hold(orderId)) => {
            for (const entity of ["OrderHeader", "OrderPart"])
                find("mantle.order." + entity, {orderId}).updateAll({holdReturnStatusId: null})
            find("mantle.order.OrderHoldReason", {orderHoldReasonId}).updateAll({returnStatusId})
            return releasing([orderHoldReasonId])[0]
        }
        const byReason = forget("OrderProcessing")
        const unknown = forget(null)
        // what a part became on hold stays
        const lastHold = hold(orderId)
        call(O + "cancel#OrderPart", {orderId, orderPartSeqId: "02"})
        const cancelled = releasing([lastHold])
        return {
            returns: [kept, saved, cleared],
            wholeReleased,
            stillApproved,
            wholeFirst,
            partFirst,
            eachPart,
            byReason,
            unknown,
            cancelled,
            phone,
            partApproved,
            partHeld,
            partReleased,
            wholeHeld,
            noPart,
            stored,
            item: itemOf(orderId, stored.orderItemSeqId),
            foreign,
            dates,
            moved,
            read,
            typed,
            typedTo,
            part1,
            part2
        }
    },
    then(r) {
        code(r.noPart) === "PART_REQUIRED"
        r.stored.error === ""
        r.item.orderPartSeqId === "02"
        n(r.item.unitAmount) === 4
        n(r.part2.partTotal) === 14
        code(r.foreign) === "ADDRESS_INVALID"
        code(r.dates) === "DATE_INVALID"
        r.moved.error === ""
        r.typed.error === ""
        r.typed.orderRevision > r.read
        r.typedTo.address1 === "9 New Road"
        r.part2.shipmentMethodEnumId === "ShMthNextDay"
        r.part2.giftMessage === "Enjoy"
        r.part1.postalContactMechId === state.address
        r.part1.shipmentMethodEnumId === "ShMthGround"
        code(r.phone) === "PHONE_INVALID"
        r.partApproved.statusId === "OrderPlaced"
        r.wholeHeld.statusId === "OrderHold"
        r.partApproved.refused.every(value => value === "PART_NOT_EDITABLE")
        r.partHeld.refused.every(value => value === "PART_NOT_EDITABLE")
        r.wholeHeld.refused.every(value => value === "PART_NOT_EDITABLE")
        r.partApproved.other === ""
        r.partHeld.other === ""
        r.partReleased === "Placed Approved Placed"
        r.wholeHeld.other === ""
        r.returns == ["OrderPlaced OrderApproved OrderPlaced", "OrderPlaced OrderApproved OrderPlaced", "  "]
        r.wholeReleased == ["Placed Approved Placed"]
        r.stillApproved.refused.every(value => value === "PART_NOT_EDITABLE")
        r.stillApproved.other === ""
        r.wholeFirst == ["Placed Approved Hold", "Placed Approved Placed"]
        r.partFirst == ["Hold Hold Hold", "Placed Approved Placed"]
        r.eachPart == ["Placed Hold Placed", "Placed Approved Placed"]
        r.byReason === "Processing Processing Processing"
        r.unknown === "Placed Placed Placed"
        r.cancelled == ["Placed Placed Cancelled"]
    }
})

feature("the order desk takes a new order for its own organization, and none for another", {
    when() {
        const create = parameters => run(state.desk, S + "create#SalesOrder", Object.assign({currencyUomId: "USD"}, parameters))
        const foreign = create({customerPartyId: customer, organizationPartyId: otherOrg})
        const created = create({customerPartyId: customer, organizationPartyId: org})
        const {orderId} = created
        const line = edit("store#SalesOrderLine", orderId, {productId: productA, quantity: 2})
        const delivered = edit("update#SalesOrderPart", orderId, {postalContactMechId: state.address})
        const placed = edit("place#SalesOrder", orderId)
        const held = edit("hold#SalesOrder", orderId, {holdTypeEnumId: "OhtChange", holdComment: "Asked to wait"})
        const released = run(state.desk, S + "release#SalesOrderHold", {
            orderHoldReasonId: held.orderHoldReasonId,
            releaseComment: "Go on"
        })
        return {foreign, created, line, delivered, placed, held, released, order: orderOf(orderId)}
    },
    then(r) {
        code(r.foreign) === "ORGANIZATION_DENIED"
        r.created.error === ""
        r.line.error === ""
        r.delivered.error === ""
        r.placed.error === ""
        r.placed.outcome === "placed"
        r.held.error === ""
        r.held.outcome === "held"
        r.released.error === ""
        r.order.statusId === "OrderPlaced"
        n(r.order.grandTotal) === 14
    }
})

feature("the order record has every part with its lines, totals, holds, payments and what may be done, and why not", {
    when() {
        const orderId = salesOrder([[productA, 4, 5]], {part2: [[productB, 2, 6]]})
        edit("store#SalesOrderLine", orderId, {orderItemSeqId: "01", unitAmount: 4.5, overrideReason: "Agreed on the phone"})
        edit("add#SalesOrderPayment", orderId, {orderPartSeqId: "01", paymentMethodId: state.method, amount: 10})
        const record = (username, parameters = {}) =>
            run(username, "mantle.order.OrderRecordServices.get#OrderRecord", Object.assign({orderId}, parameters))
        const sales = record(state.sales)
        const totals = call(O + "get#OrderTotals", {orderId})
        hold(orderId)
        call(O + "hold#Order", {orderId, holdTypeEnumId: "OhtChange", holdComment: "Asked to wait"})
        const held = record(state.sales)
        for (const row of rows("mantle.order.OrderHoldReason", {orderId}))
            call("mantle.order.OrderServices.release#OrderHold", {
                orderHoldReasonId: row.orderHoldReasonId,
                releaseComment: "Spec"
            })
        call(O + "approve#Order", {orderId})
        const approved = record(state.sales)
        return {
            sales,
            totals,
            held,
            approved,
            reader: record(state.reader),
            desk: record(state.desk),
            agent: record(state.agent),
            commerce: record(state.sales, {appRoot: "Commerce"})
        }
    },
    then(r) {
        r.sales.error === ""
        r.sales.orderFound === true
        r.sales.parts.length === 2
        r.sales.parts[1].lines[0].productId === productB
        r.sales.parts[1].shipTo.text.includes("1 Edit Street")
        r.sales.parts[0].methodText === "Ground Parcel"
        r.sales.totals.grandText === ec.l10n.formatCurrency(r.totals.orderTotal ?? r.totals.grandTotal, "USD")
        r.sales.totals.productText === ec.l10n.formatCurrency(r.totals.productTotal, "USD")
        // the line's price with its source and its change, and its stock
        r.sales.parts[0].lines[0].priceSourceText === "Entered price"
        r.sales.parts[0].lines[0].priceReason === "Agreed on the phone"
        r.sales.parts[0].lines[0].priceHistory[0].fromText.includes("5.00")
        r.sales.parts[0].lines[0].reservedText === "4"
        r.sales.parts[0].lines[0].reservations[0].locationSeqId === "PICK1"
        r.sales.payments[0].methodText.endsWith("1111")
        r.sales.payments[0].can.authorize.allowed === true
        r.sales.alerts.some(row => row.key === "paymentDifference" && row.under && row.differenceText.includes("20.00"))
        r.sales.can.edit.allowed === true
        r.sales.parts[0].lines[0].can.delete.reason.includes("close it instead")
        r.sales.parts[0].can.createShipment.shown === false
        // two holds open: each in the alerts, a Manual one for its approver
        r.held.holds.length === 2
        r.held.alerts.filter(row => row.key === "hold").length === 2
        r.held.can.edit.allowed === true
        r.approved.can.edit.shown === true
        r.approved.can.edit.allowed === false
        r.approved.can.edit.reason.includes("propose a change")
        r.approved.parts[0].lines[0].can.edit.allowed === false
        r.approved.can.proposeChange.allowed === true
        // a reader sees the order without its payments and changes nothing; the desk's reach is no read of Sales
        r.reader.orderFound === true
        r.reader.payments.length === 0
        r.reader.can.edit.shown === false
        r.desk.orderFound === false
        r.agent.orderFound === false
        code(r.commerce) === "PERMISSION_DENIED"
    }
})

feature(
    "a proposed change is approved and applied in one step only where the service policy and the user's permissions allow it",
    {
        when() {
            const orderId = salesOrder([[productA, 4, 5]])
            call(O + "approve#Order", {orderId})
            const propose = (username, unitAmount, extra) =>
                run(
                    username,
                    "mantle.order.OrderChangeServices.propose#OrderChange",
                    Object.assign(
                        {
                            orderId,
                            orderChangeKindEnumId: "OckPrice",
                            reason: "Agreed",
                            lines: [{orderItemSeqId: "01", proposedUnitAmount: unitAmount}],
                            expectedOrderRevision: revisionOf(orderId),
                            applyNow: true
                        },
                        extra
                    )
                )
            const priceNow = () => n(itemOf(orderId, "01").unitAmount)
            const noPolicy = propose(state.sales, 4)
            const afterNoPolicy = priceNow()
            call("create#mantle.request.support.ServicePolicy", {
                organizationPartyId: org,
                orderChangeSelfApproval: "Y",
                fromDate: since
            })
            const agent = propose(state.agent, 4)
            const outsider = propose(state.outsider, 4)
            const noRevision = propose(state.sales, 4, {expectedOrderRevision: null})
            const stale = propose(state.sales, 4, {expectedOrderRevision: 1})
            const beforeApplied = priceNow()
            const applied = propose(state.sales, 4)
            return {
                noPolicy,
                afterNoPolicy,
                agent,
                outsider,
                noRevision,
                stale,
                beforeApplied,
                applied,
                price: priceNow(),
                request: one("mantle.request.Request", {requestId: applied.requestId}),
                waiting: one("mantle.request.Request", {requestId: agent.requestId})
            }
        },
        then(r) {
            r.noPolicy.error === ""
            r.noPolicy.outcome === "waiting"
            r.noPolicy.reason !== ""
            r.afterNoPolicy === 5
            r.agent.error === ""
            r.agent.outcome === "waiting"
            r.agent.reason.includes("SALES_APPROVE")
            r.waiting.statusId === "ReqSubmitted"
            code(r.outsider) === "PERMISSION_DENIED"
            code(r.noRevision) === "REVISION_REQUIRED"
            code(r.stale) === "STALE_ORDER"
            r.beforeApplied === 5
            r.applied.error === ""
            r.applied.outcome === "applied"
            r.price === 4
            r.request.statusId === "ReqCompleted"
        }
    }
)
