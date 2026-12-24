// A payment of a sales order that its gateway has not answered (mantle.account GatewaySends.js): it keeps the amount and the method it
// was sent with and is not sent again, whatever is changed around it, until the gateway is asked or, where that is not possible,
// Accounting records what it did. Standalone: SalesOrderEditFixtures.
// Run: ./moq test mr-mantle --spec PaymentAnswers
const lib = ec.resource.script("component://mr-mantle/test/order/SalesOrderEditFixtures.js")
const {S, find, one, rows, n, code, user, run} = lib
const fx = lib.fixtures("PAN")
const {org, customer, productA, state, salesOrder, edit} = fx

const T = "mantle.account.PaymentTestServices.",
    P = "mantle.account.PaymentServices.",
    PAYMENT = "mantle.account.payment.Payment",
    ATTEMPT = "mantle.account.payment.PortalPaymentAttempt"
const gateways = {
    PAN_CONFLICT: ["alwaysConflict", "alwaysApprove#PaymentDetails"],
    PAN_TIMEOUT: ["alwaysUnknown", "alwaysApprove#PaymentDetails"],
    PAN_PENDING: ["alwaysPending", "alwaysApprove#PaymentDetails"],
    PAN_NO_LOOKUP: ["alwaysConflict", null],
    PAN_UNSENT: ["unsent", null],
    PAN_KEPT: ["alwaysApprove", "alwaysApprove#PaymentDetails"],
    PAN_SILENT: ["silent#PaymentOperation", null],
    PAN_HALF: ["alwaysApprove", null, "silent#PaymentOperation"]
}
const paymentOf = paymentId => one(PAYMENT, {paymentId})
const now = paymentId => paymentOf(paymentId).statusId + " " + n(paymentOf(paymentId).amount)
const sends = paymentId => rows("mantle.account.method.PaymentGatewaySend", {paymentId})
const answers = paymentId => rows("mantle.account.method.PaymentGatewayResponse", {paymentId})
const useGateway = paymentGatewayConfigId =>
    call("update#mantle.account.method.PaymentMethod", {paymentMethodId: state.method, paymentGatewayConfigId})
// an order of 20 with one payment for it
function paidOrder() {
    const orderId = salesOrder([[productA, 4, 5]])
    return {orderId, paymentId: edit("add#SalesOrderPayment", orderId, {paymentMethodId: state.method}).paymentId}
}
const onPayment = (service, {orderId, paymentId}, parameters) =>
    edit(service, orderId, Object.assign({paymentId, lastUpdated: paymentOf(paymentId).lastUpdatedStamp}, parameters))
const authorize = (order, gateway) => {
    if (gateway) useGateway(gateway)
    return onPayment("authorize#SalesOrderPayment", order)
}
const quantity = ({orderId}, value) => edit("store#SalesOrderLine", orderId, {orderItemSeqId: "01", quantity: value})
const alertOf = ({orderId, paymentId}, username, key = "paymentUnknown") =>
    run(username, "mantle.order.OrderRecordServices.get#OrderRecord", {orderId}).alerts.find(
        alert => alert.key === key && (!alert.paymentId || alert.paymentId === paymentId)
    )

spec({
    setupSpec() {
        fx.setup()
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        for (const [paymentGatewayConfigId, [authorization, details, capture]] of Object.entries(gateways))
            call("create#mantle.account.method.PaymentGatewayConfig", {
                paymentGatewayConfigId,
                paymentGatewayTypeEnumId: "PgtTest",
                description: paymentGatewayConfigId,
                authorizeServiceName: T + (authorization.includes("#") ? authorization : authorization + "#PaymentAuthorization"),
                captureServiceName: capture && T + capture,
                detailsServiceName: details && T + details
            })
        state.otherMethod = call("create#mantle.account.method.PaymentMethod", {
            paymentMethodTypeEnumId: "PmtCreditCard",
            ownerPartyId: customer,
            description: "Another card",
            fromDate: ec.user.nowTimestamp
        }).paymentMethodId
        // Sales with and without the payments' authority
        state.finance = user("PAN_FINANCE", ["PAYMENT_VIEW", "PAYMENT_EDIT", "RECEIVABLE_VIEW", "SALES_TEAM_VIEW"], org)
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

feature("an answer lost with the change that sent it: the payment stays as it was sent until the gateway is asked", {
    when() {
        const order = paidOrder()
        const {paymentId} = order
        const lost = authorize(order, "PAN_CONFLICT")
        const sent = sends(paymentId)
        const recorded = answers(paymentId).length
        // sent again by nobody, though its gateway would approve it now
        const again = authorize(order, "TEST_APPROVE")
        const direct = run("john.doe", P + "authorize#SinglePayment", {paymentId})
        const raised = quantity(order, 6)
        const afterRaise = now(paymentId)
        const byHand = onPayment("update#SalesOrderPayment", order, {amount: 5})
        // the other ways to change it, end it or send it
        const {invoiceId} = call("create#mantle.account.invoice.Invoice", {
            invoiceTypeEnumId: "InvoiceSales",
            statusId: "InvoiceInProcess",
            fromPartyId: org,
            toPartyId: customer,
            currencyUomId: "USD"
        })
        find(PAYMENT, {paymentId}).updateAll({forInvoiceId: invoiceId})
        const elsewhere = [
            [P + "update#Payment", {paymentId, amount: 5}],
            [P + "update#Payment", {paymentId, statusId: "PmntCancelled"}],
            [
                "mantle.order.OrderServices.set#OrderBillingShippingInfo",
                {orderId: order.orderId, orderPartSeqId: "01", paymentId, paymentMethodId: state.otherMethod}
            ],
            [P + "send#PromisedPayment", {paymentId, invoiceId}],
            [P + "cancel#PaymentAndInvoices", {paymentId}],
            ["mantle.account.InvoiceServices.cancel#InvoiceAndPayments", {invoiceId}]
        ].map(([service, parameters]) => code(run("john.doe", service, parameters)))
        const shown = run(state.sales, "mantle.order.OrderRecordServices.get#OrderRecord", {orderId: order.orderId}).payments[0]
        const alerts = {
            sales: alertOf(order, state.sales),
            finance: alertOf(order, state.finance),
            less: alertOf(order, state.sales, "paymentDifference")
        }
        useGateway("PAN_CONFLICT")
        const looked = run(state.finance, P + "lookup#PaymentGatewayDetails", {organizationPartyId: org, paymentId})
        return {
            lost,
            sent,
            recorded,
            again,
            direct,
            raised,
            afterRaise,
            byHand,
            elsewhere,
            shown,
            alerts,
            looked,
            found: now(paymentId),
            reference: paymentOf(paymentId).paymentRefNum,
            left: sends(paymentId).length,
            history: answers(paymentId)
                .map(row => row.paymentOperationEnumId + (row.outcomeResolvedDate ? " told" : ""))
                .sort(),
            alertAfter: alertOf(order, state.sales)
        }
    },
    then(r) {
        code(r.lost) === "GATEWAY_OUTCOME_UNKNOWN"
        r.lost.error.includes("deadlock") === false
        r.sent.map(row => [row.paymentOperationEnumId, n(row.amount), !!row.idempotencyKey]) == [["PgoAuthorize", 20, true]]
        r.recorded === 0
        code(r.again) === "GATEWAY_OUTCOME_UNKNOWN"
        r.direct.reasonCode === "GATEWAY_OUTCOME_UNKNOWN"
        r.raised.error === ""
        r.afterRaise === "PmntPromised 20"
        code(r.byHand) === "GATEWAY_OUTCOME_UNKNOWN"
        r.elsewhere == Array(6).fill("GATEWAY_OUTCOME_UNKNOWN")
        r.shown.gatewayText.startsWith("No answer yet")
        r.shown.can.change.reason.includes("the answer is not known")
        r.alerts.sales.level === "warning"
        r.alerts.sales.action === null
        r.alerts.finance.action === "lookup"
        r.alerts.less.differenceText === "$10.00"
        r.looked.error === ""
        r.found === "PmntAuthorized 20"
        r.reference === "TEST-" + r.sent[0].idempotencyKey.slice(0, 12)
        r.left === 0
        r.history == ["PgoAuthorize told", "PgoTxDetails"]
        r.alertAfter == null
    }
})

feature(
    "a timeout, an answer still to come and the customer's open payment page: neither an edit nor a person changes the amount",
    {
        when() {
            const tried = work => {
                const order = paidOrder()
                work(order)
                return [
                    quantity(order, 6).error,
                    now(order.paymentId),
                    code(onPayment("update#SalesOrderPayment", order, {amount: 5})),
                    code(authorize(order, "TEST_APPROVE")),
                    now(order.paymentId)
                ]
            }
            const page = order => call("create#" + ATTEMPT, {paymentId: order.paymentId, createdDate: ec.user.nowTimestamp})
            let pageOrder
            const out = {
                timeout: tried(order => authorize(order, "PAN_TIMEOUT")),
                pending: tried(order => authorize(order, "PAN_PENDING")),
                page: tried(order => page((pageOrder = order)))
            }
            // one the customer left without paying follows the order again
            call("update#" + ATTEMPT, {paymentId: pageOrder.paymentId, settledDate: ec.user.nowTimestamp})
            quantity(pageOrder, 7)
            const answered = paidOrder()
            const approved = authorize(answered, "TEST_APPROVE")
            const declined = authorize(paidOrder(), "TEST_DECLINE")
            return {
                ...out,
                left: now(pageOrder.paymentId),
                approved: [approved.outcome, sends(answered.paymentId).length, answers(answered.paymentId).length],
                declined: [declined.outcome, sends(declined.paymentId).length]
            }
        },
        then({timeout, pending, page, left, approved, declined}) {
            const kept = reasonCode => ["", "PmntPromised 20", reasonCode, reasonCode, "PmntPromised 20"]
            timeout == kept("GATEWAY_OUTCOME_UNKNOWN")
            pending == kept("GATEWAY_OUTCOME_PENDING")
            page == kept("PAYMENT_ATTEMPT")
            left === "PmntPromised 35"
            approved == ["authorized", 0, 1]
            declined == ["declined", 0]
        }
    }
)

feature("a gateway with no lookup: Accounting records what it did, with a reason; nothing sent leaves nothing to record", {
    when() {
        const done = paidOrder(),
            notDone = paidOrder(),
            unsent = paidOrder()
        const lost = [done, notDone].map(order => code(authorize(order, "PAN_NO_LOOKUP")))
        const record = (order, parameters, username = state.finance) =>
            run(
                username,
                P + "record#PaymentGatewayOutcome",
                Object.assign(
                    {
                        organizationPartyId: org,
                        paymentId: order.paymentId,
                        sentDate: Number(sends(order.paymentId)[0]?.sentDate || 0),
                        outcome: "done",
                        referenceNum: "REF-1",
                        approvalCode: "A1",
                        reason: "Seen at the gateway"
                    },
                    parameters
                )
            )
        const refused = {
            sales: code(record(done, {}, state.sales)),
            outsider: code(record(done, {}, state.outsider)),
            reason: code(record(done, {reason: " "})),
            reference: code(record(done, {referenceNum: ""})),
            outcome: code(record(done, {outcome: "maybe"})),
            another: code(record(done, {sentDate: 1000})),
            lookup: code(
                run(state.finance, P + "lookup#PaymentGatewayDetails", {organizationPartyId: org, paymentId: done.paymentId})
            )
        }
        const still = now(done.paymentId)
        const alert = alertOf(done, state.finance)
        const recorded = [record(done, {})]
        // the reference is that payment's own
        refused.used = code(record(notDone, {}))
        recorded.push(record(notDone, {outcome: "notDone", referenceNum: ""}))
        const after = [now(done.paymentId), now(notDone.paymentId)]
        const twice = code(record(done, {}))
        const {paymentRefNum} = paymentOf(done.paymentId)
        const story = answers(done.paymentId).find(row => row.paymentOperationEnumId === "PgoTxDetails").reasonMessage
        const again = authorize(notDone, "TEST_APPROVE").outcome
        const nothing = authorize(unsent, "PAN_UNSENT")
        const nothingLeft = sends(unsent.paymentId).length + answers(unsent.paymentId).length
        const later = authorize(unsent, "TEST_APPROVE").outcome
        return {lost, refused, still, alert, recorded, after, twice, paymentRefNum, story, again, nothing, nothingLeft, later}
    },
    then(r) {
        r.lost == ["GATEWAY_OUTCOME_UNKNOWN", "GATEWAY_OUTCOME_UNKNOWN"]
        r.refused.sales !== ""
        r.refused.outsider !== ""
        r.refused.reason === "PAYMENT_REASON_REQUIRED"
        r.refused.reference === "GATEWAY_REFERENCE_REQUIRED"
        r.refused.outcome === "GATEWAY_OUTCOME_INVALID"
        r.refused.used === "GATEWAY_REFERENCE_USED"
        r.refused.another === "STALE_REVISION"
        r.refused.lookup === "GATEWAY_ACTION_UNAVAILABLE"
        r.still === "PmntPromised 20"
        r.alert.action === "recordOutcome"
        r.recorded.map(out => out.error) == ["", ""]
        r.after == ["PmntAuthorized 20", "PmntPromised 20"]
        // what is open now is its capture, which this gateway has no service for either
        r.twice === "STALE_REVISION"
        r.paymentRefNum === "REF-1"
        r.story === "pan_finance: Seen at the gateway"
        r.again === "authorized"
        r.nothing.error.includes("before it was sent")
        code(r.nothing) !== "GATEWAY_OUTCOME_UNKNOWN"
        r.nothingLeft === 0
        r.later === "authorized"
    }
})

// work done in a transaction that then ends for another reason: what it recorded is gone, not what the gateway did
const undone = work => {
    try {
        ec.transaction.runRequireNew(null, "Spec", () => {
            work()
            throw new Error("ended for another reason")
        })
    } catch (error) {
        // alwaysConflict's own end
        if (!/another reason|deadlock detected/.test(String(error.message))) throw error
        ec.message.clearErrors()
    }
}

feature("a capture and a void whose change was rolled back: pressed again, the gateway's answer is taken and nothing is sent", {
    when() {
        const tried = (service, operation) => {
            const order = paidOrder(),
                {paymentId} = order
            authorize(order, "TEST_APPROVE")
            undone(() => call(P + service, {paymentId}))
            const before = [now(paymentId), sends(paymentId).map(row => row.paymentOperationEnumId + " " + row.resultSuccess)]
            const again = run("john.doe", P + service, {paymentId})
            return [
                ...before,
                again.error,
                !!again.paymentGatewayResponseId,
                now(paymentId),
                paymentOf(paymentId).paymentRefNum || "",
                sends(paymentId).length,
                answers(paymentId)
                    .filter(row => row.paymentOperationEnumId === operation)
                    .map(row => row.reasonCode)
            ]
        }
        return {
            capture: tried("capture#SinglePayment", "PgoCapture"),
            release: tried("release#SinglePayment", "PgoRelease")
        }
    },
    then({capture, release}) {
        capture == ["PmntAuthorized 20", ["PgoCapture Y"], "", true, "PmntDelivered 20", "TEST", 0, ["ANSWER_KEPT"]]
        release == ["PmntAuthorized 20", ["PgoRelease Y"], "", true, "PmntPromised 20", "", 0, ["ANSWER_KEPT"]]
    }
})

feature("a payment is authorized once: pressed again its approval answers, until it expires; a proposed one is promised first", {
    when() {
        const direct = ({paymentId}) => run("john.doe", P + "authorize#SinglePayment", {paymentId})
        const count = ({paymentId}) => answers(paymentId).filter(row => row.paymentOperationEnumId === "PgoAuthorize").length
        const order = paidOrder()
        authorize(order, "TEST_APPROVE")
        const [first] = answers(order.paymentId)
        const again = direct(order)
        const once = count(order)
        call("update#mantle.account.method.PaymentGatewayResponse", {
            paymentGatewayResponseId: first.paymentGatewayResponseId,
            authorizationExpiresDate: new Date(100000)
        })
        direct(order)
        const proposed = () => {
            const made = paidOrder()
            ec.entity.find(PAYMENT).condition({paymentId: made.paymentId}).updateAll({statusId: "PmntProposed"})
            return made
        }
        const made = proposed(),
            undoneOne = proposed()
        const sent = direct(made)
        undone(() => call(P + "authorize#SinglePayment", {paymentId: undoneOne.paymentId}))
        const between = now(undoneOne.paymentId)
        const retried = direct(undoneOne)
        return {
            again: [again.error, again.paymentGatewayResponseId === first.paymentGatewayResponseId, once, count(order)],
            proposed: [sent.error, now(made.paymentId)],
            undone: [between, retried.error, now(undoneOne.paymentId), count(undoneOne)]
        }
    },
    then(r) {
        r.again == ["", true, 1, 2]
        r.proposed == ["", "PmntAuthorized 20"]
        r.undone == ["PmntProposed 20", "", "PmntAuthorized 20", 1]
    }
})

feature("an approval is taken for what was sent: the payment becomes so; one in another currency or too old is not taken, but asked for", {
    when() {
        const john = (service, parameters) => run("john.doe", P + service, parameters)
        // sent with other values in a change that then fails
        const sentAs = (gateway, values) => {
            const order = paidOrder(),
                {paymentId} = order
            undone(() => {
                call(P + "update#Payment", {paymentId, ...values})
                call(P + "authorize#SinglePayment", {paymentId, paymentGatewayConfigId: gateway})
            })
            return order
        }
        useGateway(null)
        const other = {amount: 12, paymentMethodId: state.otherMethod}
        const kept = sentAs("PAN_KEPT", other),
            lost = sentAs("PAN_CONFLICT", other)
        const before = [now(kept.paymentId), now(lost.paymentId)]
        const repeat = john("authorize#SinglePayment", {paymentId: kept.paymentId})
        john("get#SinglePaymentGatewayDetails", {paymentId: lost.paymentId})
        const taken = [kept, lost].map(order => [
            now(order.paymentId),
            paymentOf(order.paymentId).paymentMethodId === state.otherMethod,
            answers(order.paymentId).filter(row => row.paymentOperationEnumId === "PgoAuthorize").length,
            !!alertOf(order, state.finance, "paymentDifference")
        ])
        const old = sentAs("PAN_KEPT", {})
        ec.entity
            .find("mantle.account.method.PaymentGatewaySend")
            .condition({paymentId: old.paymentId})
            .updateAll({sentDate: new Date(Date.now() - 8 * 86400000)})
        const pressed = john("authorize#SinglePayment", {paymentId: old.paymentId}).reasonCode
        const waiting = now(old.paymentId)
        john("get#SinglePaymentGatewayDetails", {paymentId: old.paymentId})
        const foreign = sentAs("PAN_KEPT", {})
        ec.entity.find(PAYMENT).condition({paymentId: foreign.paymentId}).updateAll({amountUomId: "EUR"})
        const {paymentId} = foreign
        const refused = [john("authorize#SinglePayment", {paymentId}).reasonCode]
        john("get#SinglePaymentGatewayDetails", {paymentId})
        ec.entity.find("mantle.account.method.PaymentGatewayResponse").condition({paymentId}).updateAll({
            lookupDate: new Date(Date.now() + 2 * 86400000)
        })
        const parameters = {organizationPartyId: org, paymentId}
        const {openOperation} = run(state.finance, P + "get#PaymentGatewayActions", parameters)
        const recorded = {...parameters, sentDate: Number(openOperation?.sentDate || 0), outcome: "done", reason: "Seen"}
        refused.push(code(run(state.finance, P + "record#PaymentGatewayOutcome", recorded)), now(paymentId))
        return {before, repeat: repeat.error, taken, old: [pressed, waiting, now(old.paymentId)], refused}
    },
    then(r) {
        r.before == ["PmntPromised 20", "PmntPromised 20"]
        r.repeat === ""
        r.taken == [
            ["PmntAuthorized 12", true, 1, true],
            ["PmntAuthorized 12", true, 1, true]
        ]
        r.old == ["GATEWAY_OUTCOME_UNKNOWN", "PmntPromised 20", "PmntAuthorized 20"]
        r.refused == ["GATEWAY_OUTCOME_UNKNOWN", "GATEWAY_CURRENCY_CHANGED", "PmntPromised 20"]
    }
})

feature("an adapter that answers nothing: the outcome is unknown, never another payment's answer", {
    when() {
        const other = paidOrder(),
            silent = paidOrder(),
            half = paidOrder()
        // the same card, approved a moment ago
        authorize(other, "TEST_APPROVE")
        const asked = authorize(silent, "PAN_SILENT")
        authorize(half, "PAN_HALF")
        const captured = run("john.doe", P + "capture#SinglePayment", {paymentId: half.paymentId})
        const again = run("john.doe", P + "capture#SinglePayment", {paymentId: half.paymentId})
        return {
            asked: [code(asked), asked.outcome],
            authorization: [now(silent.paymentId), paymentOf(silent.paymentId).paymentRefNum || ""],
            alert: !!alertOf(silent, state.finance),
            captured: [captured.error, captured.paymentGatewayResponse?.resultUnknown, now(half.paymentId)],
            again: again.reasonCode
        }
    },
    then(r) {
        r.asked == ["", "pending"]
        r.authorization == ["PmntPromised 20", ""]
        r.alert === true
        r.captured == ["", "Y", "PmntAuthorized 20"]
        r.again === "GATEWAY_OUTCOME_UNKNOWN"
    }
})
