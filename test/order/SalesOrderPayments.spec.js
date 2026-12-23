// The payments and promotion codes of a sales order edited directly (mantle.order.SalesOrderServices, SalesOrderEdits.js): a payment
// never more than the order's total, never authorized by an edit, a gateway that takes the money at once kept to PAYMENT_EDIT, and
// an answer lost to a database conflict; a store order's promotion code. SalesOrderParts has its parts and its record. Standalone:
// SalesOrderEditFixtures.
// Run: ./moq test mr-mantle --spec SalesOrderPayments
const lib = ec.resource.script("component://mr-mantle/test/order/SalesOrderEditFixtures.js")
const {S, O, find, one, rows, n, code, run, revisionOf} = lib
const fx = lib.fixtures("SOP")
const {customer, productA, state, addLines, shipTo, salesOrder, edit} = fx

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
