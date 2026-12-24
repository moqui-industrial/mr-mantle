// The payments and promotion codes of a sales order edited directly (mantle.order.SalesOrderServices, SalesOrderEdits.js): a payment
// never more than the order's total, never authorized by an edit, a gateway that takes the money at once kept to PAYMENT_EDIT; a store
// order's promotion code. PaymentAnswers has a payment its gateway has not answered, SalesOrderParts the order's parts, SalesOrderRecords
// its record.
// Standalone: SalesOrderEditFixtures.
// Run: ./moq test mr-mantle --spec SalesOrderPayments
const lib = ec.resource.script("component://mr-mantle/test/order/SalesOrderEditFixtures.js")
const {S, O, find, one, rows, n, code, run, revisionOf} = lib
const fx = lib.fixtures("SOPAY")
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
        // two entered side by side, each for the 8 that was unpaid when it was opened
        const opened = {paymentInstrumentEnumId: "PiPersonalCheck", amount: 3, unpaidAmount: 8}
        const beside = [add(opened), add(opened)]
        const counted = paymentsOf().length
        const besideId = beside[0].paymentId
        call("mantle.account.PaymentServices.update#Payment", {paymentId: besideId, statusId: "PmntCancelled"})
        const rest = add({paymentInstrumentEnumId: "PiPersonalCheck", unpaidAmount: "8.00"})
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
        const nextStamp = [changed.lastUpdated, Number(payment().lastUpdatedStamp)].map(String)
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
            paymentGatewayConfigId: "SOPAY_SALE",
            paymentGatewayTypeEnumId: "PgtTest",
            description: "Spec sale",
            authorizeServiceName: "mantle.account.PaymentTestServices.authorizeAndCapture#Payment"
        })
        const gateway = paymentGatewayConfigId =>
            call("update#mantle.account.method.PaymentMethod", {paymentMethodId: state.method, paymentGatewayConfigId})
        gateway("SOPAY_SALE")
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
            beside,
            counted,
            nextStamp,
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
        // the second would have paid 3 twice
        r.beside[0].error === ""
        code(r.beside[1]) === "PAYMENTS_CHANGED"
        r.beside[1].error.includes("$5.00")
        r.counted === 2
        r.nextStamp[0] === r.nextStamp[1]
        r.count === 4
        r.options.paymentMethodOptions.length === 1
        // two cards of one number are told apart by when they expire
        r.options.paymentMethodOptions[0].label.endsWith("ending 1111, expires 12/2030")
        r.optionsText.includes("4111") === false
        r.options.addressOptions.length >= 2
        r.options.addressOptions.some(row => row.value === state.foreignAddress) === false
        r.options.instrumentOptions.length > 1
    }
})

feature(
    "a new card of the payer: by the order's editor, at the store's gateway or the organization's only one; one for this order alone is no other's",
    {
        when() {
            const siteUrl = "http://localhost"
            const orderId = salesOrder([[productA, 2, 5]])
            const otherId = salesOrder([[productA, 1, 5]])
            const optionsOf = (username = state.desk, id = orderId) =>
                run(username, S + "get#SalesOrderCardOptions", {orderId: id, siteUrl})
            const open = (parameters, username = state.desk) =>
                run(username, S + "open#SalesOrderCardEntry", Object.assign({orderId, siteUrl}, parameters))
            const permit = (paymentGatewayConfigId, extra = {}) =>
                call("create#mantle.account.method.PaymentGatewayOrganization", {
                    organizationPartyId: fx.org,
                    paymentGatewayConfigId,
                    fromDate: "2020-01-01T00:00:00Z",
                    ...extra
                })
            const noGateway = [optionsOf(), code(open({keepCard: "Y"}))]
            permit("TEST_APPROVE")
            const options = optionsOf()
            const refused = {
                outsider: [code(optionsOf(state.outsider)), code(open({keepCard: "Y"}, state.outsider))],
                reader: [code(optionsOf(state.reader)), code(open({keepCard: "Y"}, state.reader))],
                missing: code(open({orderId: "SOPAY_NONE", keepCard: "Y"}, state.outsider)),
                consent: code(open({})),
                payer: code(open({partyId: fx.otherCustomer, keepCard: "Y"}))
            }
            permit("TEST_DECLINE")
            const two = optionsOf()
            // the order's store decides, whatever else the organization has
            const productStoreId = "SOPAY_STORE"
            const header = values => find("mantle.order.OrderHeader", {orderId}).updateAll(values)
            call("create#mantle.product.store.ProductStore", {
                productStoreId,
                storeName: "Spec store",
                organizationPartyId: fx.org
            })
            header({productStoreId})
            const atStore = [optionsOf()]
            call("create#mantle.product.store.ProductStorePaymentGateway", {
                productStoreId,
                paymentInstrumentEnumId: "PiCreditCard",
                paymentGatewayConfigId: "TEST_DECLINE"
            })
            atStore.push(optionsOf())
            find("mantle.account.method.PaymentGatewayOrganization", {
                organizationPartyId: fx.org,
                paymentGatewayConfigId: "TEST_DECLINE"
            }).updateAll({disabled: "Y"})
            atStore.push(optionsOf())
            header({productStoreId: null})
            // a card for this order alone, typed at the test gateway's page
            const entry = open({keepCard: "N"})
            const C = "mantle.account.CardEntryServices."
            const key = {paymentCardEntryId: entry.paymentCardEntryId}
            run(state.desk, C + "page#CardEntry", {...key, siteUrl, returnUrl: siteUrl})
            const foreignStatus = code(run(state.outsider, C + "status#CardEntry", {...key, windowState: "returned"}))
            run(state.desk, "mantle.account.PaymentTestServices.add#EnteredTestCard", {...key, choice: "visa"})
            const {paymentMethodId} = run(state.desk, C + "status#CardEntry", {...key, windowState: "returned"})
            const choices = id =>
                Array.from(run(state.desk, S + "get#SalesOrderEditOptions", {orderId: id}).paymentMethodOptions).filter(
                    row => row.value === paymentMethodId
                )
            const choiceTexts = [choices(orderId).map(row => row.label), choices(otherId).length]
            const onOther = edit("add#SalesOrderPayment", otherId, {paymentMethodId})
            const cheque = edit("add#SalesOrderPayment", otherId, {paymentInstrumentEnumId: "PiPersonalCheck"})
            const changedOnOther = edit("update#SalesOrderPayment", otherId, {
                paymentId: cheque.paymentId,
                lastUpdated: cheque.lastUpdated,
                paymentMethodId
            })
            const onThis = edit("add#SalesOrderPayment", orderId, {paymentMethodId})
            // the payments cover the total, and one of them can still be changed: then none can
            const covered = optionsOf().ready
            edit("authorize#SalesOrderPayment", orderId, {paymentId: onThis.paymentId, lastUpdated: onThis.lastUpdated})
            const paid = [optionsOf(), code(open({keepCard: "Y"}))]
            const approvedOrder = salesOrder([[productA, 1, 5]])
            find("mantle.order.OrderPart", {orderId: approvedOrder}).updateAll({statusId: "OrderApproved"})
            find("mantle.order.OrderHeader", {orderId: approvedOrder}).updateAll({statusId: "OrderApproved"})
            const approved = [optionsOf(state.desk, approvedOrder).ready, code(open({orderId: approvedOrder, keepCard: "Y"}))]
            return {
                noGateway,
                options,
                refused,
                two,
                atStore,
                entry,
                foreignStatus,
                paymentMethodId,
                choiceTexts,
                onOther,
                changedOnOther,
                onThis,
                covered,
                paid,
                approved
            }
        },
        then(r) {
            r.noGateway[0].ready === false && r.noGateway[0].reasonText === "There is no payment gateway for cards"
            r.noGateway[1] === "NO_GATEWAY"
            r.options.ready === true && r.options.payerOptions.map(row => row.value).join() === customer
            r.options.payerOptions[0].keepText.includes("Order Edits Customer")
            r.refused.outsider.join() === "RECORD_UNAVAILABLE,RECORD_UNAVAILABLE"
            r.refused.missing === "RECORD_UNAVAILABLE"
            r.refused.reader.join() === "PERMISSION_DENIED,PERMISSION_DENIED"
            r.refused.consent === "CONSENT_REQUIRED"
            r.refused.payer === "PAYER_INVALID"
            r.two.ready === false && r.two.reasonText.includes("no store that says which")
            r.atStore.map(row => row.ready).join() === "false,true,false"
            r.atStore[0].reasonText === "The order's store has no payment gateway for cards"
            r.atStore[1].gatewayName !== r.options.gatewayName
            // what to set up is for one who reads the gateways
            r.atStore[2].reasonText.includes("not fully set up") && r.atStore[2].adminText === ""
            r.entry.error === ""
            r.foreignStatus === "CARD_ENTRY_UNAVAILABLE"
            !!r.paymentMethodId
            r.choiceTexts[0].length === 1 && r.choiceTexts[0][0].endsWith("this order only")
            r.choiceTexts[1] === 0
            code(r.onOther) === "CARD_OF_ONE_ORDER"
            code(r.changedOnOther) === "CARD_OF_ONE_ORDER"
            r.onThis.error === ""
            r.covered === true
            r.paid[0].ready === false && r.paid[1] === "NOTHING_DUE"
            r.approved.join() === "false,ORDER_APPROVED"
        }
    }
)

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
