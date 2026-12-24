// A payment of a sales order that its gateway still decides (held for its review), and one whose answer was known when the change that
// sent it failed (mantle.account GatewaySends.js): neither is sent a second time, and each has a way out, by the gateway's lookup, by
// its poll job or by a person's record of what the gateway did. Standalone: SalesOrderEditFixtures.
// Run: ./moq test mr-mantle --spec PaymentHeld
const lib = ec.resource.script("component://mr-mantle/test/order/SalesOrderEditFixtures.js")
const {find, one, rows, n, code, user, run} = lib
const fx = lib.fixtures("PHD")
const {org, productA, state, salesOrder, edit} = fx

const T = "mantle.account.PaymentTestServices.",
    P = "mantle.account.PaymentServices.",
    PAYMENT = "mantle.account.payment.Payment",
    SEND = "mantle.account.method.PaymentGatewaySend",
    ANSWER = "mantle.account.method.PaymentGatewayResponse"
const hour = 3600000
const gateways = {
    PHD_HELD: ["alwaysPending", "alwaysPending#PaymentDetails"],
    PHD_HELD_APPROVED: ["alwaysPending", "alwaysApprove#PaymentDetails"],
    PHD_HELD_NO_LOOKUP: ["alwaysPending", null],
    PHD_LOST: ["alwaysConflict", "alwaysPending#PaymentDetails"],
    PHD_LOST_BROKEN: ["alwaysConflict", "missing#PaymentDetails"],
    PHD_REVIEW: ["alwaysPending", null],
    PHD_APPROVED: ["alwaysApprove", null],
    PHD_DECLINED: ["alwaysDecline", null]
}
const paymentOf = paymentId => one(PAYMENT, {paymentId})
const now = ({paymentId}) => paymentOf(paymentId).statusId + " " + n(paymentOf(paymentId).amount)
const answers = ({paymentId}, conditions = {}) => rows(ANSWER, {paymentId, ...conditions})
const sent = order => answers(order, {paymentOperationEnumId: "PgoAuthorize"}).length
const useGateway = paymentGatewayConfigId =>
    call("update#mantle.account.method.PaymentMethod", {paymentMethodId: state.method, paymentGatewayConfigId})
// an order of 20 with one payment for it, sent to a gateway when one is named
function paidOrder(gateway) {
    const orderId = salesOrder([[productA, 4, 5]])
    const order = {orderId, paymentId: edit("add#SalesOrderPayment", orderId, {paymentMethodId: state.method}).paymentId}
    if (gateway) authorize(order, gateway)
    return order
}
function authorize({orderId, paymentId}, gateway) {
    useGateway(gateway)
    return edit("authorize#SalesOrderPayment", orderId, {paymentId, lastUpdated: paymentOf(paymentId).lastUpdatedStamp})
}
const onGateway = (service, {paymentId}, parameters) =>
    run(state.finance, P + service, Object.assign({organizationPartyId: org, paymentId}, parameters))
const actions = order => {
    const {actionList, reasonCode} = onGateway("get#PaymentGatewayActions", order)
    return Array.from(actionList || []).join() + " " + (reasonCode || "")
}
const lookup = order => onGateway("lookup#PaymentGatewayDetails", order)
const record = (order, parameters) =>
    onGateway(
        "record#PaymentGatewayOutcome",
        order,
        Object.assign(
            {
                sentDate: Number(onGateway("get#PaymentGatewayActions", order).openOperation?.sentDate || 0),
                outcome: "done",
                reason: "Seen at the gateway"
            },
            parameters
        )
    )
const alertsOf = ({orderId}, username = state.finance) =>
    run(username, "mantle.order.OrderRecordServices.get#OrderRecord", {orderId})
        .alerts.filter(alert => String(alert.key).startsWith("payment"))
        .map(alert => alert.key + (alert.action ? " " + alert.action : ""))
        .join()
// as if the payment had been sent some hours earlier
function sentBefore({paymentId}, hours) {
    const date = new Date(Date.now() - hours * hour)
    find(SEND, {paymentId}).updateAll({sentDate: date})
    find(ANSWER, {paymentId, paymentOperationEnumId: "PgoAuthorize"}).updateAll({transactionDate: date})
}

spec({
    setupSpec() {
        fx.setup()
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        for (const [paymentGatewayConfigId, [authorization, details]] of Object.entries(gateways))
            call("create#mantle.account.method.PaymentGatewayConfig", {
                paymentGatewayConfigId,
                paymentGatewayTypeEnumId: "PgtTest",
                description: paymentGatewayConfigId,
                authorizeServiceName: T + authorization + "#PaymentAuthorization",
                detailsServiceName: details && T + details
            })
        state.finance = user("PHD_FINANCE", ["PAYMENT_VIEW", "PAYMENT_EDIT", "RECEIVABLE_VIEW", "SALES_TEAM_VIEW"], org)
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

feature("a payment held for its gateway's review is looked up by a person or the poll job, and shown on its order until then", {
    when() {
        const order = paidOrder("PHD_HELD_APPROVED"),
            polled = paidOrder("PHD_HELD_APPROVED"),
            page = paidOrder("PHD_HELD_APPROVED")
        call("create#mantle.account.payment.PortalPaymentAttempt", {
            paymentId: page.paymentId,
            createdDate: ec.user.nowTimestamp
        })
        const before = {
            actions: actions(order),
            alert: alertsOf(order),
            reader: alertsOf(order, state.sales),
            cancel: code(run("john.doe", P + "update#Payment", {paymentId: order.paymentId, statusId: "PmntCancelled"}))
        }
        const cancelled = edit("cancel#SalesOrder", order.orderId, {reason: "Spec"}, state.sales).error
        const after = {cancelled, payment: now(order), alert: alertsOf(order)}
        const looked = lookup(order)
        call(P + "poll#PaymentGatewayDetails", {statusIds: ["PmntAuthorized"]})
        return {
            before,
            after,
            looked,
            found: [now(order), alertsOf(order)],
            polled: now(polled),
            page: [now(page), alertsOf(page)]
        }
    },
    then({before, after, looked, found, polled, page}) {
        before ==
            {
                actions: "lookup GATEWAY_OUTCOME_PENDING",
                alert: "paymentHeld lookup",
                reader: "paymentHeld",
                cancel: "GATEWAY_OUTCOME_PENDING"
            }
        after == {cancelled: "", payment: "PmntPromised 20", alert: "paymentHeld lookup"}
        looked.error === ""
        found == ["PmntAuthorized 20", "paymentLeft"]
        polled === "PmntAuthorized 20"
        // a customer's open payment page has a job of its own
        page == ["PmntPromised 20", ""]
    }
})

feature("only a decision of the gateway ends its review: a lookup that finds it pending does not, a person's record does", {
    when() {
        // declined, then sent again and held
        const again = paidOrder("PHD_DECLINED")
        authorize(again, "PHD_HELD")
        call(P + "get#SinglePaymentGatewayDetails", {paymentId: again.paymentId})
        const third = code(authorize(again, "TEST_APPROVE"))
        const approved = paidOrder("PHD_HELD_NO_LOOKUP"),
            refused = paidOrder("PHD_HELD_NO_LOOKUP")
        const offered = [actions(approved), alertsOf(approved)]
        const errors = [record(approved), record(refused, {outcome: "notDone"})].map(out => out.error)
        const recorded = [now(approved), paymentOf(approved.paymentId).paymentRefNum, now(refused)]
        return {
            third,
            held: [now(again), sent(again), actions(again), paymentOf(again.paymentId).paymentGatewayConfigId],
            offered,
            errors,
            recorded,
            later: authorize(refused, "TEST_APPROVE").outcome
        }
    },
    then({third, held, offered, errors, recorded, later}) {
        third === "GATEWAY_OUTCOME_PENDING"
        held == ["PmntDeclined 20", 2, "lookup GATEWAY_OUTCOME_PENDING", "PHD_HELD"]
        offered == ["record GATEWAY_OUTCOME_PENDING", "paymentHeld recordOutcome"]
        errors == ["", ""]
        recorded == ["PmntAuthorized 20", "TEST-PENDING", "PmntDeclined 20"]
        later === "authorized"
    }
})

feature("approved after a person recorded it as not done: the job takes it, or shows what to release when it was sent again", {
    when() {
        const [waits, again, longAgo] = ["PHD_REVIEW", "PHD_REVIEW", "PHD_REVIEW"].map(paidOrder)
        for (const order of [waits, again, longAgo]) record(order, {outcome: "notDone"})
        const story = answers(waits, {reasonCode: "RECORDED_BY_HAND"})[0]?.reasonMessage
        authorize(again, "TEST_APPROVE")
        const details = noun =>
            call("update#mantle.account.method.PaymentGatewayConfig", {
                paymentGatewayConfigId: "PHD_REVIEW",
                detailsServiceName: T + noun
            })
        const noLookup = actions(waits)
        details("alwaysApprove#PaymentDetails")
        find(ANSWER, {paymentId: longAgo.paymentId, paymentOperationEnumId: "PgoAuthorize"}).updateAll({
            outcomeResolvedDate: new Date(Date.now() - 31 * 24 * hour)
        })
        const offered = [waits, longAgo].map(actions)
        for (const order of [waits, again, longAgo]) sentBefore(order, 1)
        const job = () => Array.from(call(P + "run#PaymentGatewayLookups").paymentIds)
        const askedOf = ids => [waits, again, longAgo].map(({paymentId}) => ids.includes(paymentId))
        const asked = [job(), job()].map(askedOf)
        const shown = order => [now(order), paymentOf(order.paymentId).paymentRefNum.slice(0, 5), sent(order), alertsOf(order)]
        const after = [...[waits, again].map(shown), now(longAgo)]
        const {alerts} = run(state.finance, "mantle.order.OrderRecordServices.get#OrderRecord", {orderId: again.orderId})
        const reference = alerts.find(alert => alert.key === "paymentApprovedLater")?.text.includes("TEST-")
        // released there
        details("notFound#PaymentDetails")
        const errors = [lookup(again).error, alertsOf(again)]
        return {story, noLookup, offered, asked, after, reference, errors}
    },
    then(r) {
        r.story === "phd_finance: Seen at the gateway"
        r.noLookup === "authorize "
        r.offered == ["authorize,lookup ", "authorize "]
        // the second run is too soon to ask again
        r.asked == [
            [true, true, false],
            [false, false, false]
        ]
        r.after == [
            ["PmntAuthorized 20", "TEST-", 1, ""],
            ["PmntAuthorized 20", "TEST", 2, "paymentApprovedLater lookup"],
            "PmntDeclined 20"
        ]
        r.reference
        r.errors == ["", ""]
    }
})

feature("a lookup that cannot tell a day after the send: what the gateway did may be recorded by hand beside it", {
    when() {
        const out = {}
        for (const gateway of ["PHD_HELD", "PHD_LOST", "PHD_LOST_BROKEN"]) {
            const order = paidOrder(gateway)
            const steps = []
            // asked at once, then a day later without and with another try
            lookup(order)
            steps.push(actions(order), code(record(order, {referenceNum: "REF-2"})))
            sentBefore(order, 25)
            find(ANSWER, {paymentId: order.paymentId}).updateAll({lookupDate: null})
            steps.push(actions(order))
            lookup(order)
            steps.push(actions(order), alertsOf(order), record(order, {referenceNum: "REF-2"}).error, now(order), sent(order))
            out[gateway] = steps
        }
        return out
    },
    then({PHD_HELD, PHD_LOST, PHD_LOST_BROKEN}) {
        const steps = (reason, alert) => [
            "lookup " + reason,
            "GATEWAY_ACTION_UNAVAILABLE",
            "lookup " + reason,
            "lookup,record " + reason,
            alert + " lookup",
            "",
            "PmntAuthorized 20",
            1
        ]
        PHD_HELD == steps("GATEWAY_OUTCOME_PENDING", "paymentHeld")
        PHD_LOST == steps("GATEWAY_OUTCOME_UNKNOWN", "paymentUnknown")
        PHD_LOST_BROKEN == steps("GATEWAY_OUTCOME_UNKNOWN", "paymentUnknown")
    }
})

feature("a change that fails after the gateway answered: the answer is kept, so nothing is sent twice or asked for again", {
    when() {
        // sent in a transaction that then fails for another reason
        const lost = gateway => {
            const order = paidOrder()
            useGateway(gateway)
            try {
                ec.transaction.runRequireNew(null, "Spec", () => {
                    call(P + "authorize#SinglePayment", {paymentId: order.paymentId})
                    throw new Error("a later change failed")
                })
            } catch (error) {
                if (!String(error.message).includes("a later change failed")) throw error
            }
            ec.message.clearErrors()
            return order
        }
        const [again, looked, declined, held] = ["PHD_APPROVED", "PHD_APPROVED", "PHD_DECLINED", "PHD_HELD_NO_LOOKUP"].map(lost)
        const kept = [again, declined, held].map(({paymentId}) => {
            const [row] = rows(SEND, {paymentId})
            return [row?.resultSuccess, row?.resultDeclined, row?.referenceNum].join()
        })
        const nothingYet = [now(again), sent(again)]
        // the second try answers what the first one got
        const second = authorize(again, "PHD_APPROVED").outcome
        const offered = actions(looked)
        const errors = [lookup(looked).error]
        // a refusal holds nothing: the payment can change, and be sent again
        const free = code(run("john.doe", P + "update#Payment", {paymentId: declined.paymentId, amount: 12}))
        const resent = authorize(declined, "TEST_APPROVE").outcome
        errors.push(record(held).error)
        // on the customer's payment page the refusal is unknown until its lookup records it
        const page = lost("PHD_DECLINED")
        const attempts = ec.resource.script("component://mr-mantle/service/mantle/account/PaymentAttempts.js")
        const pageStates = [attempts.stateOf(paymentOf(page.paymentId)), attempts.stateOf(attempts.lookup(page.paymentId))]
        return {
            kept,
            nothingYet,
            second,
            offered,
            errors,
            free,
            resent,
            pageStates,
            after: [again, looked, declined, held].map(order => [
                now(order),
                sent(order),
                paymentOf(order.paymentId).paymentRefNum,
                rows(SEND, {paymentId: order.paymentId}).length
            ])
        }
    },
    then({kept, nothingYet, second, offered, errors, free, resent, pageStates, after}) {
        kept == ["Y,N,TEST", "N,Y,TEST", "N,N,TEST-PENDING"]
        nothingYet == ["PmntPromised 20", 0]
        second === "authorized"
        offered === "lookup GATEWAY_OUTCOME_UNKNOWN"
        errors == ["", ""]
        free === ""
        resent === "authorized"
        pageStates == ["unknown", "declined"]
        after ==
            [
                ["PmntAuthorized 20", 1, "TEST", 0],
                ["PmntAuthorized 20", 1, "TEST", 0],
                ["PmntAuthorized 12", 2, "TEST", 0],
                ["PmntAuthorized 20", 1, "TEST-PENDING", 0]
            ]
    }
})
