// A payment of a sales order whose gateway had answered when the change that sent it failed (mantle.account GatewaySends.js): it is
// not sent a second time, and the answer is taken by the next try or by a lookup. Standalone: SalesOrderEditFixtures.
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
const gateways = {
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
        const [again, looked, declined] = ["PHD_APPROVED", "PHD_APPROVED", "PHD_DECLINED"].map(lost)
        const kept = [again, declined].map(({paymentId}) => {
            const [row] = rows(SEND, {paymentId})
            return [row?.resultSuccess, row?.resultDeclined, row?.referenceNum].join()
        })
        const nothingYet = [now(again), sent(again)]
        // the second try answers what the first one got
        const second = authorize(again, "PHD_APPROVED").outcome
        const offered = actions(looked)
        const {error} = lookup(looked)
        // a refusal holds nothing: the payment can change, and be sent again
        const free = code(run("john.doe", P + "update#Payment", {paymentId: declined.paymentId, amount: 12}))
        const resent = authorize(declined, "TEST_APPROVE").outcome
        // on the customer's payment page the refusal is unknown until its lookup records it
        const page = lost("PHD_DECLINED")
        const attempts = ec.resource.script("component://mr-mantle/service/mantle/account/PaymentAttempts.js")
        const pageStates = [attempts.stateOf(paymentOf(page.paymentId)), attempts.stateOf(attempts.lookup(page.paymentId))]
        return {
            kept,
            nothingYet,
            second,
            offered,
            error,
            free,
            resent,
            pageStates,
            after: [again, looked, declined].map(order => [
                now(order),
                sent(order),
                paymentOf(order.paymentId).paymentRefNum,
                rows(SEND, {paymentId: order.paymentId}).length
            ])
        }
    },
    then({kept, nothingYet, second, offered, error, free, resent, pageStates, after}) {
        kept == ["Y,N,TEST", "N,Y,TEST"]
        nothingYet == ["PmntPromised 20", 0]
        second === "authorized"
        offered === "lookup GATEWAY_OUTCOME_UNKNOWN"
        error === ""
        free === ""
        resent === "authorized"
        pageStates == ["unknown", "declined"]
        after ==
            [
                ["PmntAuthorized 20", 1, "TEST", 0],
                ["PmntAuthorized 20", 1, "TEST", 0],
                ["PmntAuthorized 12", 2, "TEST", 0]
            ]
    }
})
