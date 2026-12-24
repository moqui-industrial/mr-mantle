// Accounting's typed payment-attempt coordinator (AC-02, X9; mr-pass impl-shop P5, F13, F15, F32): each worker selects its
// own purpose, so Billing's job, result and refresh never touch a Shop checkout attempt and Shop's reconciliation never
// touches an invoice attempt; authorize#OrderPayments skips a promised payment whose attempt is unresolved and a declined
// one whose attempt is settled, and authorizes one with none as before, after a hold only one never sent by its present
// method and for its present amount, and none that takes the payments over the order's total, which a part's one payment
// follows (update#OrderPartTotal); a hosted page's pending payment with no reference is looked up, and one with neither still
// has nothing to look up; the Payment hold is placed by the reconciliation (and a failed capture of a Shop payment after
// placement) and released only with PAYMENT_HOLD_RELEASE, a failed capture of any other payment holding nothing.
// Standalone: spec-local organization, customer, store, gateways, orders and payments. Run:
// ./moq test mr-mantle --spec PaymentAttemptPurpose
const T = "mantle.account.PaymentTestServices."
const prefix = "PAPUR"
const ids = {
    org: prefix + "_ORG",
    customer: prefix + "_CUST",
    store: prefix + "_STORE",
    approve: prefix + "_APPROVE",
    decline: prefix + "_DECLINECAP"
}
const state = {}
const sys = (name, parameters) => {
    const out = ec.service.sync().name(name).parameters(parameters).disableAuthz().call() || {}
    if (ec.message.hasError()) {
        const text = ec.message.getErrorsString()
        ec.message.clearErrors()
        throw new Error(text)
    }
    return out
}
const make = (entity, values) => sys("create#" + entity, values)
const one = (entity, fields) => ec.entity.find(entity).condition(fields).disableAuthz().one()
const list = (entity, fields) => Array.from(ec.entity.find(entity).condition(fields).disableAuthz().list())
// a call's refusal text, or "" when it succeeds, in its own transaction
function refusal(name, parameters, asUser) {
    if (!asUser) logout()
    ec.message.pushErrors()
    try {
        ec.service.sync().name(name).parameters(parameters).requireNewTransaction(true).disableAuthz().call()
        return ec.message.hasError() ? ec.message.getErrorsString() : ""
    } catch (error) {
        return String(error.message || error)
    } finally {
        ec.message.clearErrors()
        ec.message.popErrors()
        login("john.doe")
    }
}
const O = "mantle.order.OrderServices."
// an order of one line of the amount
function order(unitAmount) {
    const {orderId} = sys(O + "create#Order", {
        productStoreId: ids.store,
        currencyUomId: "USD",
        vendorPartyId: ids.org,
        customerPartyId: ids.customer
    })
    sys(O + "create#OrderItem", {
        orderId,
        orderPartSeqId: "01",
        itemTypeEnumId: "ItemShipping",
        itemDescription: "Freight",
        quantity: 1,
        unitAmount
    })
    return orderId
}
function payment(fields) {
    return make(
        "mantle.account.payment.Payment",
        Object.assign(
            {
                fromPartyId: ids.customer,
                toPartyId: ids.org,
                amount: "20.00",
                amountUomId: "USD",
                paymentTypeEnumId: "PtInvoicePayment",
                paymentInstrumentEnumId: "PiCreditCard",
                paymentGatewayConfigId: ids.approve,
                statusId: "PmntPromised",
                effectiveDate: ec.user.nowTimestamp
            },
            fields
        )
    ).paymentId
}
const attempt = (paymentId, purposeEnumId, fields) =>
    make(
        "mantle.account.payment.PortalPaymentAttempt",
        Object.assign({paymentId, purposeEnumId, createdDate: ec.user.nowTimestamp}, fields || {})
    )
// a pending authorization answer at the gateway (its lookup, alwaysApprove#PaymentDetails, approves it)
const pendingAuthorization = paymentId =>
    make("mantle.account.method.PaymentGatewayResponse", {
        paymentGatewayConfigId: ids.approve,
        paymentOperationEnumId: "PgoAuthorize",
        paymentId,
        amount: "20.00",
        amountUomId: "USD",
        referenceNum: "TEST-" + paymentId,
        transactionDate: ec.user.nowTimestamp,
        transactionStatus: "Pending",
        resultSuccess: "N",
        resultDeclined: "N",
        resultError: "N",
        resultUnknown: "N"
    })
const status = paymentId => one("mantle.account.payment.Payment", {paymentId}).statusId
const responses = paymentId => list("mantle.account.method.PaymentGatewayResponse", {paymentId})

spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        make("mantle.party.Party", {partyId: ids.org, partyTypeEnumId: "PtyOrganization"})
        make("mantle.party.Organization", {partyId: ids.org, organizationName: "Attempt organization"})
        make("mantle.party.PartyRole", {partyId: ids.org, roleTypeId: "OrgInternal"})
        make("mantle.party.Party", {partyId: ids.customer, partyTypeEnumId: "PtyPerson"})
        make("mantle.party.Person", {partyId: ids.customer, firstName: "Attempt", lastName: "Customer"})
        make("mantle.party.PartyRole", {partyId: ids.customer, roleTypeId: "Customer"})
        make("mantle.product.store.ProductStore", {
            productStoreId: ids.store,
            storeName: "Attempt store",
            organizationPartyId: ids.org,
            defaultCurrencyUomId: "USD",
            requireInventory: "N"
        })
        for (const [id, capture] of [
            [ids.approve, "alwaysApprove"],
            [ids.decline, "alwaysDecline"]
        ])
            make("mantle.account.method.PaymentGatewayConfig", {
                paymentGatewayConfigId: id,
                paymentGatewayTypeEnumId: "PgtTest",
                description: "Attempt gateway " + id,
                authorizeServiceName: T + "alwaysApprove#PaymentAuthorization",
                captureServiceName: T + capture + "#PaymentCapture",
                detailsServiceName: T + "alwaysApprove#PaymentDetails"
            })
        state.methodId = make("mantle.account.method.PaymentMethod", {
            paymentMethodTypeEnumId: "PmtCreditCard",
            ownerPartyId: ids.customer,
            paymentGatewayConfigId: ids.approve,
            fromDate: ec.user.nowTimestamp
        }).paymentMethodId
        ec.artifactExecution.enableAuthz()
    },
    cleanup() {
        login("john.doe")
    }
})

feature("each worker selects its purpose: Billing never refreshes a Shop attempt, Shop never an invoice attempt", {
    when() {
        const shopPayment = payment({paymentRefNum: "TEST-SHOP"})
        attempt(shopPayment, "PapShopCheckout")
        pendingAuthorization(shopPayment)
        const {invoiceId} = make("mantle.account.invoice.Invoice", {
            invoiceTypeEnumId: "InvoiceSales",
            fromPartyId: ids.org,
            toPartyId: ids.customer,
            statusId: "InvoiceInProcess",
            invoiceDate: ec.user.nowTimestamp,
            currencyUomId: "USD"
        })
        sys("mantle.account.InvoiceServices.create#InvoiceItem", {invoiceId, itemTypeEnumId: "ItemShipping", quantity: 1, amount: 20})
        ec.artifactExecution.disableAuthz()
        ec.entity.find("mantle.account.invoice.Invoice").condition({invoiceId}).updateAll({statusId: "InvoiceFinalized"})
        ec.artifactExecution.enableAuthz()
        const invoicePayment = payment({paymentRefNum: "TEST-INVOICE", forInvoiceId: invoiceId})
        attempt(invoicePayment, "PapInvoice")
        pendingAuthorization(invoicePayment)
        // Shop's reconciliation first: the invoice attempt stays as it is
        sys("mantle.order.ShopCheckoutServices.reconcile#Checkouts", {limit: 50})
        const afterShop = {shop: status(shopPayment), invoice: status(invoicePayment)}
        // Billing's job, refresh and result: its own attempt is looked up and captured, the Shop attempt never
        sys("mantle.account.PortalServices.resolve#PortalPayments", {limit: 500})
        const refreshed = sys("mantle.account.PortalServices.refresh#PortalPayment", {input: {paymentId: shopPayment}}).result
        let result
        try {
            result = ec.service
                .sync()
                .throwOnError(true)
                .name("mantle.account.PortalServices.get#PaymentResult")
                .parameters({input: {attemptId: shopPayment, siteId: "NONE", returnKey: "x".repeat(40)}})
                .disableAuthz()
                .call().result
        } catch (error) {
            ec.message.clearErrors()
            result = {errorKind: error.moquiErrorKind}
        }
        return {
            afterShop,
            shop: status(shopPayment),
            invoice: status(invoicePayment),
            refreshed,
            result,
            shopResponses: responses(shopPayment).filter(row => row.paymentOperationEnumId == "PgoTxDetails").length,
            shopAttempt: one("mantle.account.payment.PortalPaymentAttempt", {paymentId: shopPayment})
        }
    },
    then({afterShop, shop, invoice, refreshed, result, shopResponses, shopAttempt}) {
        afterShop.invoice == "PmntPromised"
        invoice == "PmntDelivered"
        shop == "PmntPromised"
        afterShop.shop == "PmntPromised"
        refreshed.statusId == null
        result.errorKind == "NotFound"
        shopResponses == 0
        shopAttempt.settledDate == null
    }
})

feature("authorize#OrderPayments skips a promised payment with an unresolved attempt; one with none is authorized as before", {
    when() {
        const orderId = order(60)
        const held = payment({orderId, orderPartSeqId: "01", paymentMethodId: state.methodId})
        attempt(held, "PapShopCheckout", {orderId})
        const plain = payment({orderId, orderPartSeqId: "01", paymentMethodId: state.methodId})
        // (Shop P7 review) a declined payment whose attempt settled is closed; one with no attempt is authorized as before
        const closed = payment({orderId, orderPartSeqId: "01", paymentMethodId: state.methodId, statusId: "PmntDeclined"})
        attempt(closed, "PapShopRenewal", {orderId, settledDate: ec.user.nowTimestamp, outcome: "declined"})
        const declined = payment({orderId, orderPartSeqId: "01", paymentMethodId: state.methodId, statusId: "PmntDeclined"})
        const out = sys("mantle.account.PaymentServices.authorize#OrderPayments", {orderId})
        return {
            out,
            held: status(held),
            heldResponses: responses(held).length,
            plain: status(plain),
            plainResponses: responses(plain).length,
            closed: status(closed),
            closedResponses: responses(closed).length,
            declined: status(declined)
        }
    },
    then({out, held, heldResponses, plain, plainResponses, closed, closedResponses, declined}) {
        held == "PmntPromised"
        heldResponses == 0
        plain == "PmntAuthorized"
        plainResponses == 1
        out.authFailed == false
        closed == "PmntDeclined"
        closedResponses == 0
        declined == "PmntAuthorized"
    }
})

feature(
    "an order back from a hold authorizes a payment never sent, or changed since: not one authorized, expired, declined or refused",
    {
        when() {
            const refusing = prefix + "_REFUSE"
            make("mantle.account.method.PaymentGatewayConfig", {
                paymentGatewayConfigId: refusing,
                paymentGatewayTypeEnumId: "PgtTest",
                authorizeServiceName: T + "alwaysDecline#PaymentAuthorization"
            })
            const [refusedMethodId, otherMethodId] = [refusing, ids.approve].map(
                paymentGatewayConfigId =>
                    make("mantle.account.method.PaymentMethod", {
                        paymentMethodTypeEnumId: "PmtCreditCard",
                        ownerPartyId: ids.customer,
                        paymentGatewayConfigId,
                        fromDate: ec.user.nowTimestamp
                    }).paymentMethodId
            )
            const orderId = order(1000)
            const paid = (fields = {}) =>
                payment(Object.assign({orderId, orderPartSeqId: "01", paymentMethodId: state.methodId}, fields))
            const answered = (paymentId, values) =>
                make(
                    "mantle.account.method.PaymentGatewayResponse",
                    Object.assign(
                        {
                            paymentId,
                            paymentGatewayConfigId: ids.approve,
                            paymentOperationEnumId: "PgoAuthorize",
                            paymentMethodId: state.methodId,
                            amount: "20.00",
                            transactionDate: ec.user.nowTimestamp
                        },
                        values
                    )
                )
            const payments = {
                authorized: paid(),
                expired: paid(),
                declined: paid({paymentMethodId: refusedMethodId}),
                expiredChanged: paid(),
                declinedChanged: paid({paymentMethodId: refusedMethodId})
            }
            sys(O + "place#Order", {orderId})
            const state1 = () =>
                Object.fromEntries(
                    Object.entries(payments).map(([name, paymentId]) => [
                        name,
                        status(paymentId) + " " + responses(paymentId).length
                    ])
                )
            const placed = state1()
            const {orderHoldReasonId} = sys(O + "hold#Order", {orderId, holdTypeEnumId: "OhtManual", holdComment: "Spec"})
            for (const row of responses(payments.authorized))
                sys("update#mantle.account.method.PaymentGatewayResponse", {
                    paymentGatewayResponseId: row.paymentGatewayResponseId,
                    authorizationExpiresDate: new Date(Number(ec.user.nowTimestamp) - 1000)
                })
            // what the gateway's lookup makes of an authorization that expired there
            const rowsOf = (entity, paymentId) => ec.entity.find(entity).condition({paymentId}).disableAuthz()
            const paymentRow = paymentId => rowsOf("mantle.account.payment.Payment", paymentId)
            for (const paymentId of [payments.expired, payments.expiredChanged]) {
                paymentRow(paymentId).updateAll({
                    statusId: "PmntPromised",
                    paymentRefNum: null,
                    paymentAuthCode: "APPROVAL"
                })
                rowsOf("mantle.account.method.PaymentGatewayResponse", paymentId).updateAll({approvalCode: "APPROVAL"})
            }
            // another card on one that expired and one declined: the authorization's code goes with the card it was given for
            const codeOf = paymentId => one("mantle.account.payment.Payment", {paymentId}).paymentAuthCode || ""
            const codes = [codeOf(payments.expiredChanged)]
            sys("mantle.account.PaymentServices.update#Payment", {
                paymentId: payments.expiredChanged,
                paymentMethodId: otherMethodId
            })
            paymentRow(payments.declinedChanged).updateAll({paymentMethodId: otherMethodId})
            codes.push(codeOf(payments.expiredChanged))
            sys("mantle.account.PaymentServices.update#Payment", {paymentId: payments.expired, comments: "Same card"})
            codes.push(codeOf(payments.expired))
            const more = {promised: paid(), failed: paid(), noFunds: paid(), otherAmount: paid(), imported: paid()}
            Object.assign(payments, more)
            paymentRow(more.imported).updateAll({paymentAuthCode: "THEIRS"})
            answered(more.failed, {resultError: "Y"})
            answered(more.noFunds, {resultSuccess: "N", resultNsf: "Y"})
            answered(more.otherAmount, {resultSuccess: "N", resultNsf: "Y", amount: "25.00"})
            const held = state1()
            sys(O + "release#OrderHold", {orderHoldReasonId, releaseComment: "Spec"})
            return {placed, held, codes, released: state1(), statusId: one("mantle.order.OrderHeader", {orderId}).statusId}
        },
        then({placed, held, codes, released, statusId}) {
            placed ==
                {
                    authorized: "PmntAuthorized 1",
                    expired: "PmntAuthorized 1",
                    declined: "PmntDeclined 1",
                    expiredChanged: "PmntAuthorized 1",
                    declinedChanged: "PmntDeclined 1"
                }
            codes.map(code => !!code) == [true, false, true]
            statusId == "OrderPlaced"
            released.authorized == held.authorized
            released.expired == "PmntPromised 1"
            released.declined == "PmntDeclined 1"
            released.noFunds == "PmntPromised 1"
            released.promised == "PmntAuthorized 1"
            released.failed == "PmntAuthorized 2"
            released.expiredChanged == "PmntAuthorized 2"
            released.declinedChanged == "PmntAuthorized 2"
            released.otherAmount == "PmntAuthorized 2"
            released.imported == "PmntPromised 0"
        }
    }
)

feature("an answer lost at placement or at the release of a hold: neither sends the payment again; one of nothing is not sent", {
    when() {
        const losing = prefix + "_LOSING"
        make("mantle.account.method.PaymentGatewayConfig", {
            paymentGatewayConfigId: losing,
            paymentGatewayTypeEnumId: "PgtTest",
            authorizeServiceName: T + "alwaysConflict#PaymentAuthorization",
            detailsServiceName: T + "alwaysApprove#PaymentDetails"
        })
        const paymentMethodId = make("mantle.account.method.PaymentMethod", {
            paymentMethodTypeEnumId: "PmtCreditCard",
            ownerPartyId: ids.customer,
            paymentGatewayConfigId: losing,
            fromDate: ec.user.nowTimestamp
        }).paymentMethodId
        const gateway = paymentGatewayConfigId =>
            sys("update#mantle.account.method.PaymentMethod", {paymentMethodId, paymentGatewayConfigId})
        const orderId = order(100)
        const statusOf = () => one("mantle.order.OrderHeader", {orderId}).statusId
        const now = paymentId =>
            [
                status(paymentId),
                list("mantle.account.method.PaymentGatewaySend", {paymentId}).length,
                responses(paymentId)
                    .map(row => row.resultUnknown)
                    .join("")
            ].join(" ")
        const first = payment({orderId, orderPartSeqId: "01", paymentMethodId})
        const lost = [refusal(O + "place#Order", {orderId}, true) !== "", statusOf(), now(first)]
        // the gateway would approve it now
        gateway(ids.approve)
        sys(O + "place#Order", {orderId})
        const placed = [statusOf(), now(first)]
        gateway(losing)
        sys("mantle.account.PaymentServices.get#SinglePaymentGatewayDetails", {paymentId: first})
        const {orderHoldReasonId} = sys(O + "hold#Order", {orderId, holdTypeEnumId: "OhtManual", holdComment: "Spec"})
        const second = payment({orderId, orderPartSeqId: "01", paymentMethodId})
        const nothing = payment({orderId, orderPartSeqId: "01", paymentMethodId: state.methodId, amount: 0})
        const release = () => refusal(O + "release#OrderHold", {orderHoldReasonId, releaseComment: "Spec"}, true)
        const heldStill = [release() !== "", statusOf(), now(second)]
        gateway(ids.approve)
        const released = [release(), statusOf(), now(second)]
        return {lost, placed, looked: now(first), heldStill, released, nothing: now(nothing)}
    },
    then({lost, placed, looked, heldStill, released, nothing}) {
        lost == [true, "OrderOpen", "PmntPromised 1 "]
        placed == ["OrderPlaced", "PmntPromised 0 Y"]
        looked.startsWith("PmntAuthorized 0 ")
        heldStill == [true, "OrderHold", "PmntPromised 1 "]
        released == ["", "OrderPlaced", "PmntPromised 0 Y"]
        nothing === "PmntPromised 0 "
    }
})

feature("a part's one payment not sent yet is for what the others leave of its total, and none is sent that takes them over it", {
    when() {
        const orderId = order(30)
        const paid = fields => payment(Object.assign({orderId, orderPartSeqId: "01", paymentMethodId: state.methodId}, fields))
        const now = paymentId => {
            const {statusId, amount} = one("mantle.account.payment.Payment", {paymentId})
            return statusId + " " + Number(String(amount))
        }
        const statusTo = (paymentId, statusId) =>
            ec.entity.find("mantle.account.payment.Payment").condition({paymentId}).disableAuthz().updateAll({statusId})
        const first = paid({amount: 25})
        sys(O + "place#Order", {orderId})
        const hold = () => sys(O + "hold#Order", {orderId, holdTypeEnumId: "OhtManual", holdComment: "Spec"}).orderHoldReasonId
        const release = orderHoldReasonId => sys(O + "release#OrderHold", {orderHoldReasonId, releaseComment: "Spec"})
        const held = hold()
        const second = paid({amount: 5})
        // a refund on its way is no payment of the part
        paid({amount: 3, refundForPaymentId: first, fromPartyId: ids.org, toPartyId: ids.customer, paymentMethodId: null})
        // the total changed to the amount: what the second payment is then
        const priced = unitAmount => {
            sys("update#mantle.order.OrderItem", {orderId, orderItemSeqId: "01", unitAmount})
            return now(second)
        }
        const followed = [priced(50), priced(20), priced(50)]
        // one of the whole order takes them over the total: neither is sent
        const extra = paid({orderPartSeqId: null, amount: 10})
        release(held)
        const over = [first, second, extra].map(now)
        statusTo(extra, "PmntCancelled")
        release(hold())
        const within = [first, second].map(now)
        // one declined follows the total too, and keeps its amount when the others leave nothing
        statusTo(second, "PmntDeclined")
        return {followed, over, within, declined: [priced(45), priced(25)]}
    },
    then({followed, over, within, declined}) {
        followed == ["PmntPromised 25", "PmntPromised 0", "PmntPromised 25"]
        over == ["PmntAuthorized 25", "PmntPromised 25", "PmntPromised 10"]
        within == ["PmntAuthorized 25", "PmntAuthorized 25"]
        declined == ["PmntDeclined 20", "PmntDeclined 20"]
    }
})

feature("a hosted page's pending payment with no reference is looked up; one with neither has nothing to look up", {
    when() {
        const hosted = payment({})
        make("mantle.account.method.PaymentGatewayResponse", {
            paymentGatewayConfigId: ids.approve,
            paymentOperationEnumId: "PgoAuthorize",
            paymentId: hosted,
            amount: "20.00",
            amountUomId: "USD",
            transactionDate: ec.user.nowTimestamp,
            transactionStatus: "HostedPending",
            resultSuccess: "N",
            resultDeclined: "N",
            resultError: "N",
            resultUnknown: "N"
        })
        const bare = payment({})
        ec.message.pushErrors()
        sys("mantle.account.PaymentServices.get#SinglePaymentGatewayDetails", {paymentId: hosted})
        const bareOut = ec.service
            .sync()
            .name("mantle.account.PaymentServices.get#SinglePaymentGatewayDetails")
            .parameters({paymentId: bare})
            .disableAuthz()
            .call()
        const bareMessages = ec.message.getMessagesString?.() || ""
        ec.message.clearErrors()
        ec.message.popErrors()
        return {hosted: status(hosted), bare: status(bare), bareResponses: responses(bare).length, bareOut}
    },
    then({hosted, bare, bareResponses}) {
        hosted == "PmntAuthorized"
        bare == "PmntPromised"
        bareResponses == 0
    }
})

feature(
    "the Payment hold is the reconciliation's to place and PAYMENT_HOLD_RELEASE's to release; a failed capture holds only a Shop payment",
    {
        when() {
            const holdType = one("moqui.basic.Enumeration", {enumId: "OhtPayment"})
            const adminGrant = list("moqui.security.UserGroupPermission", {
                userGroupId: "ADMIN",
                userPermissionId: "PAYMENT_HOLD_RELEASE"
            })
            const placed = () => {
                const orderId = order()
                sys("mantle.order.OrderServices.place#Order", {orderId})
                return orderId
            }
            // placed with no user's permission (as the reconciliation does), refused a release without the permission
            const orderId = placed()
            logout()
            const hold = ec.service
                .sync()
                .name("mantle.order.OrderServices.hold#Order")
                .parameters({orderId, holdTypeEnumId: "OhtPayment", holdComment: "Amount mismatch"})
                .disableAuthz()
                .call()
            login("john.doe")
            const reason = hold.orderHoldReasonId
            const heldStatus = one("mantle.order.OrderHeader", {orderId}).statusId
            const anonymous = refusal("mantle.order.OrderServices.release#OrderHold", {
                orderHoldReasonId: reason,
                releaseComment: "no"
            })
            const released = refusal(
                "mantle.order.OrderServices.release#OrderHold",
                {orderHoldReasonId: reason, releaseComment: "Reconciled"},
                true
            )
            // a Shop payment's capture declined after placement holds its order; another payment's does not
            const captured = withAttempt => {
                const capturedOrderId = placed()
                const paymentId = payment({
                    orderId: capturedOrderId,
                    orderPartSeqId: "01",
                    paymentGatewayConfigId: ids.decline,
                    statusId: "PmntAuthorized",
                    paymentRefNum: "TEST-CAP"
                })
                if (withAttempt)
                    attempt(paymentId, "PapShopCheckout", {orderId: capturedOrderId, settledDate: ec.user.nowTimestamp})
                sys("mantle.account.PaymentServices.capture#SinglePayment", {paymentId})
                return list("mantle.order.OrderHoldReason", {orderId: capturedOrderId}).filter(
                    row => row.holdTypeEnumId == "OhtPayment"
                ).length
            }
            return {
                holdType,
                adminGrant,
                heldStatus,
                anonymous,
                released,
                releasedStatus: one("mantle.order.OrderHeader", {orderId}).statusId,
                shopCaptureHolds: captured(true),
                otherCaptureHolds: captured(false)
            }
        },
        then({holdType, adminGrant, heldStatus, anonymous, released, releasedStatus, shopCaptureHolds, otherCaptureHolds}) {
            holdType.enumCode == "PAYMENT_HOLD_RELEASE"
            adminGrant.length == 1
            heldStatus == "OrderHold"
            anonymous.length > 0
            released == ""
            releasedStatus == "OrderPlaced"
            shopCaptureHolds == 1
            otherCaptureHolds == 0
        }
    }
)

// Shop P5 review (F-SP5-4): the demo store's card gateway serves both paths: a payment with a payment method approved at
// once (Mantle's and Accounting's orders, as TEST_APPROVE), one without waiting at the hosted page and approved by its
// lookup; the lookup answers nothing for any other payment
feature("the hosted-or-approve test gateway approves a payment with a method and hosts one without", {
    when() {
        make("mantle.account.method.PaymentGatewayConfig", {
            paymentGatewayConfigId: prefix + "_EITHER",
            paymentGatewayTypeEnumId: "PgtTest",
            authorizeServiceName: T + "hostedPendingOrApprove#PaymentAuthorization",
            captureServiceName: T + "alwaysApprove#PaymentCapture",
            detailsServiceName: T + "hostedOnlyApprove#PaymentDetails"
        })
        const methodId = make("mantle.account.method.PaymentMethod", {
            paymentMethodTypeEnumId: "PmtCreditCard",
            ownerPartyId: ids.customer
        }).paymentMethodId
        const withMethod = payment({paymentGatewayConfigId: prefix + "_EITHER", paymentMethodId: methodId})
        const hosted = payment({paymentGatewayConfigId: prefix + "_EITHER"})
        const P = "mantle.account.PaymentServices."
        sys(P + "authorize#SinglePayment", {paymentId: withMethod, operationKey: prefix + "-either-1"})
        sys(P + "authorize#SinglePayment", {
            paymentId: hosted,
            operationKey: prefix + "-either-2",
            returnUrl: "https://shop.example.test/Checkout/return?ref=1"
        })
        const waiting = one("mantle.account.payment.Payment", {paymentId: hosted})
        sys(P + "get#SinglePaymentGatewayDetails", {paymentId: withMethod})
        sys(P + "get#SinglePaymentGatewayDetails", {paymentId: hosted})
        return {
            approved: one("mantle.account.payment.Payment", {paymentId: withMethod}),
            lookups: list("mantle.account.method.PaymentGatewayResponse", {
                paymentId: withMethod,
                paymentOperationEnumId: "PgoTxDetails"
            }),
            waiting,
            after: one("mantle.account.payment.Payment", {paymentId: hosted})
        }
    },
    then({approved, lookups, waiting, after}) {
        approved.statusId == "PmntAuthorized"
        lookups.length == 0
        waiting.statusId == "PmntPromised"
        after.statusId == "PmntDelivered"
    }
})
