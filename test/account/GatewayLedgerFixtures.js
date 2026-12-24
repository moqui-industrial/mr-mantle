// The fixtures of the specs that compare what a gateway holds and took with the books: the test gateway with transactions of
// its own (service/mantle/account/PaymentTestGateway.js), payments of sales orders of 20 sent to it, and invoices of 60 paid by
// it from the customer's Billing page. Under the prefix each spec gives; a spec calls setup once.
const orders = ec.resource.script("component://mr-mantle/test/order/SalesOrderEditFixtures.js")
const settlement = ec.resource.script("component://mr-mantle/test/account/AccountingSettlementFixtures.js")
const portals = ec.resource.script("component://mr-mantle/test/account/PortalFixtures.js")
const {find, one, rows, n, code, user, run} = orders
const {portal, access, publicSite, payThrough} = portals
const T = "mantle.account.PaymentTestServices.ledger#",
    P = "mantle.account.PaymentServices.",
    CONFIG = "mantle.account.method.PaymentGatewayConfig",
    PAYMENT = "mantle.account.payment.Payment",
    ANSWER = "mantle.account.method.PaymentGatewayResponse",
    SEND = "mantle.account.method.PaymentGatewaySend",
    ATTEMPT = "mantle.account.payment.PortalPaymentAttempt"
const day = 86400000

// ===== the gateway =====
const gateway = () => ec.resource.script("component://mr-mantle/service/mantle/account/PaymentTestGateway.js")
function changeState(change) {
    const state = gateway().load()
    change(state)
    gateway().save(state)
}
// How each operation answers from here: {authorize: "held", details: "nothing"}; the others do what they are asked.
const answering = (mode = {}) => changeState(state => (state.mode = mode))
const transactions = paymentId => gateway().load().tx.filter(row => row.paymentId === paymentId)
// Its transactions of the payment as "state amount", the oldest first.
const atGateway = paymentId =>
    transactions(paymentId).map(row => row.state + " " + (row.state === "captured" ? row.captured : row.amount))
// The gateway decides or ends the payment's authorizations of a state, or takes the amount of one, or a part of it.
const decide = (paymentId, from, to, captured) =>
    changeState(state =>
        state.tx.filter(row => row.paymentId === paymentId && row.state === from).forEach(row => {
            row.state = to
            if (to === "captured") row.captured = captured ?? row.amount
        })
    )

// ===== the books =====
const paymentOf = paymentId => one(PAYMENT, {paymentId})
const books = paymentId => paymentOf(paymentId).statusId.slice(4) + " " + n(paymentOf(paymentId).amount)
const answers = (paymentId, conditions = {}) => rows(ANSWER, {paymentId, ...conditions})
const refundsOf = paymentId =>
    rows(PAYMENT, {refundForPaymentId: paymentId}).map(row => row.statusId.slice(4) + " " + n(row.amount)).sort()

// A service of the payments as the administrator: its reason code or refusal, "" when there is neither.
function send(service, parameters) {
    const out = run("john.doe", P + service, parameters)
    return code(out) || out.reasonCode || ""
}
const authorize = paymentId => send("authorize#SinglePayment", {paymentId})
const capture = (paymentId, amount) => send("capture#SinglePayment", {paymentId, amount})
const release = paymentId => send("release#SinglePayment", {paymentId})
const update = (paymentId, values) => send("update#Payment", {paymentId, ...values})
// The work in a transaction that fails after it.
function undone(work) {
    try {
        ec.transaction.runRequireNew(null, "Spec", () => {
            work()
            throw new Error("the change fails")
        })
    } catch (error) {
        ec.message.clearErrors()
    }
}
// The jobs that ask the gateways, as if it were time for these payments again, by no user as the scheduler runs them.
function jobs(...paymentIds) {
    const {conditionFactory} = ec.entity
    const again = () => {
        for (const paymentId of paymentIds) {
            find(ANSWER)
                .condition(
                    conditionFactory.makeCondition(
                        conditionFactory.makeCondition("paymentId", "equals", paymentId),
                        "or",
                        conditionFactory.makeCondition("refundPaymentId", "equals", paymentId)
                    )
                )
                .updateAll({lookupDate: null})
            find(ATTEMPT, {paymentId}).updateAll({nextCheckDate: null})
        }
    }
    const job = service => {
        again()
        logout()
        try {
            return ec.service.sync().name(service).requireNewTransaction(true).call() || {}
        } finally {
            login("john.doe")
            ec.artifactExecution.disableAuthz()
        }
    }
    const attemptsJob = "mantle.account.PortalServices.resolve#PortalPayments"
    job(attemptsJob)
    const asked = job(P + "run#PaymentGatewayLookups")
    job(attemptsJob)
    return Array.from(asked.paymentIds || [])
}
// The notices about the payment, the oldest first.
const notices = recordId =>
    rows("moqui.security.user.NotificationMessage", {topic: "PaymentFoundLate", recordId}).map(row => row.titleText)
// The work done some minutes from now.
function later(minutes, work) {
    ec.user.setEffectiveTime(Date.now() + minutes * 60000)
    try {
        return work()
    } finally {
        ec.user.setEffectiveTime(null)
    }
}
// A day passes in which the gateway could not tell.
function aDayLater(paymentId) {
    const back = value => (value == null ? null : new Date(Number(value) - 25 * 3600000))
    for (const row of [...rows(ANSWER, {paymentId}), ...rows(ANSWER, {refundPaymentId: paymentId})])
        find(ANSWER, {paymentGatewayResponseId: row.paymentGatewayResponseId}).updateAll({
            transactionDate: back(row.transactionDate),
            outcomeResolvedDate: back(row.outcomeResolvedDate),
            lookupDate: ec.user.nowTimestamp
        })
    for (const row of rows(SEND, {paymentId}))
        find(SEND, {paymentGatewaySendId: row.paymentGatewaySendId}).updateAll({sentDate: back(row.sentDate)})
}

// Two transactions: the first has the organization, and half a second later wants the payment; the call [service, parameters] starts
// meanwhile. Each one's refusal.
function meets(paymentId, [service, parameters], organizationPartyId) {
    const PARTY = "mantle.party.Party",
        GATEWAY = "mantle.testGateway"
    return parallel(2, (threadNum, args) => {
        login("john.doe")
        // the test gateway's transactions are the thread's
        ec.context.sharedMap[args.GATEWAY] = args.held
        try {
            ec.transaction.runRequireNew(30, "Not done", () => {
                ec.artifactExecution.disableAuthz()
                if (threadNum) {
                    sleep(150)
                    call(args.service, args.parameters)
                    return 1
                }
                ec.entity.find(args.PARTY).condition("partyId", args.organizationPartyId).forNoKeyUpdate(true).one()
                sleep(500)
                ec.entity.find(args.PAYMENT).condition("paymentId", args.paymentId).forUpdate(true).one()
                return 1
            })
        } catch (e) { ec.message.clearErrors(); return String(e.message) }
        return ""
    }, {PARTY, PAYMENT, GATEWAY, held: ec.context.sharedMap[GATEWAY], organizationPartyId, paymentId, service, parameters}, {timeout: 30, transaction: false})
}

function fixtures(prefix) {
    const fx = orders.fixtures(prefix)
    const f = {}
    const LEDGER = prefix + "_LEDGER",
        BARE = prefix + "_BARE"
    function setup() {
        // the gateway's state is the server's, so a spec before may have left it answering another way
        answering()
        fx.setup()
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        const services = {
            authorizeServiceName: T + "PaymentAuthorization",
            captureServiceName: T + "PaymentCapture",
            releaseServiceName: T + "PaymentRelease",
            refundServiceName: T + "PaymentRefund",
            detailsServiceName: T + "PaymentDetails"
        }
        const config = (paymentGatewayConfigId, values) =>
            call("create#" + CONFIG, {
                paymentGatewayConfigId,
                paymentGatewayTypeEnumId: "PgtTest",
                description: paymentGatewayConfigId,
                ...services,
                ...values
            })
        config(LEDGER, {})
        // one that only authorizes and captures
        config(BARE, {releaseServiceName: null, detailsServiceName: null})
        call("update#mantle.account.method.PaymentMethod", {paymentMethodId: fx.state.method, paymentGatewayConfigId: null})
        fx.state.otherMethod = call("create#mantle.account.method.PaymentMethod", {
            paymentMethodTypeEnumId: "PmtCreditCard",
            ownerPartyId: fx.customer,
            description: "Another card",
            fromDate: ec.user.nowTimestamp
        }).paymentMethodId
        const permissions = ["PAYMENT_VIEW", "PAYMENT_EDIT", "RECEIVABLE_VIEW", "SALES_TEAM_VIEW"]
        fx.state.finance = user(prefix + "_FINANCE", permissions, fx.org)
    }
    // the organization of the invoices, with a site its customers pay on
    function setupPortal() {
        Object.assign(f, settlement.fixtures(prefix + "_INV"))
        f.site = publicSite(prefix + "_SITE", f.org, "billing." + prefix.toLowerCase() + ".example.test")
        call("create#mantle.account.method.PaymentGatewayOrganization", {
            organizationPartyId: f.org,
            paymentGatewayConfigId: LEDGER,
            fromDate: 0,
            disabled: "N"
        })
        payThrough(f.org, LEDGER)
    }
    // an order of 20 with one payment for it, promised
    function orderPayment(paymentGatewayConfigId = LEDGER) {
        const orderId = fx.salesOrder([[fx.productA, 4, 5]])
        const {paymentId} = fx.edit("add#SalesOrderPayment", orderId, {paymentMethodId: fx.state.method})
        find(PAYMENT, {paymentId}).updateAll({paymentGatewayConfigId})
        return {orderId, paymentId}
    }
    // an invoice with the token of its customer's link
    function invoice(amount = "60") {
        const invoiceId = settlement.invoice(f, amount)
        login(f.users.ar)
        const {token} = access("create#AccessCapability", {recordType: "Invoice", recordId: invoiceId, scopes: "InvoicePay"})
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        return {invoiceId, token}
    }
    // what the customer's page answers, as the customer
    function asCustomer(operation, input) {
        logout()
        try {
            return portal(operation, {siteId: f.site, ...input})
        } finally {
            login("john.doe")
            ec.artifactExecution.disableAuthz()
        }
    }
    let presses = 0
    const pay = token => {
        const {attempt} = asCustomer("start#InvoicePayment", {token, confirm: true, operationId: prefix + "-pay-" + ++presses})
        return attempt || {}
    }
    const page = token => asCustomer("get#Invoice", {token})
    const organizationOf = paymentId => {
        const {fromPartyId, toPartyId} = paymentOf(paymentId)
        return [f.org, fx.org].find(partyId => [fromPartyId, toPartyId].includes(partyId))
    }
    const actions = paymentId => {
        const out = run("john.doe", P + "get#PaymentGatewayActions", {organizationPartyId: organizationOf(paymentId), paymentId})
        return Object.assign(out, {actionList: Array.from(out.actionList || [])})
    }
    const lookup = paymentId => send("lookup#PaymentGatewayDetails", {organizationPartyId: organizationOf(paymentId), paymentId})
    // what a person found at the gateway, done or notDone, of the payment's open operation
    const record = (paymentId, outcome, referenceNum) =>
        send("record#PaymentGatewayOutcome", {
            organizationPartyId: organizationOf(paymentId),
            paymentId,
            sentDate: Number(actions(paymentId).openOperation?.sentDate || 0),
            outcome,
            referenceNum,
            reason: "Seen at the gateway"
        })
    const invoiceState = invoiceId => {
        const {unpaidTotal} = call("mantle.account.InvoiceServices.get#InvoiceTotal", {invoiceId})
        return n(unpaidTotal)
    }
    return Object.assign({}, fx, {
        f,
        LEDGER,
        BARE,
        setup,
        setupPortal,
        orderPayment,
        invoice,
        pay,
        page,
        actions,
        lookup,
        record,
        unpaid: invoiceState
    })
}

;({
    P,
    PAYMENT,
    ANSWER,
    SEND,
    ATTEMPT,
    day,
    find,
    one,
    rows,
    n,
    code,
    user,
    run,
    gateway,
    changeState,
    answering,
    transactions,
    atGateway,
    decide,
    paymentOf,
    books,
    answers,
    refundsOf,
    send,
    authorize,
    capture,
    release,
    update,
    undone,
    jobs,
    notices,
    later,
    aDayLater,
    meets,
    fixtures
})
