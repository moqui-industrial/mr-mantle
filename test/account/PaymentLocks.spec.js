// Money of a payment recorded while its organization is busy (service/mantle/order/OrderLocks.js, the one order of locks): whatever
// takes a payment's row and may take, give back or find its money has the payment's organization first, so an operation of the
// organization that then wants the payment, as an invoice does, waits for no one who waits for it. Only an organization whose postings
// are guarded is locked. Run: ./moq test mr-mantle --spec PaymentLocks
const lib = ec.resource.script("component://mr-mantle/test/account/GatewayLedgerFixtures.js")
const {P, PAYMENT, one, rows, books, answering, authorize, capture, undone, decide} = lib
const PARTY = "mantle.party.Party",
    GATEWAY = "mantle.testGateway"
const fx = lib.fixtures("PAYLOCK")

const guarded = postingGuardEnabled =>
    ec.service.sync().name("mantle.ledger.LedgerServices.store#OrganizationSwitches").throwOnError(true)
        .parameters({organizationPartyId: fx.org, settings: {postingGuardEnabled}, changeReason: "Spec"}).call()
spec({
    setupSpec() {
        fx.setup()
        fx.setupPortal()
    },
    setup() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        answering()
    },
    cleanup() {
        login("john.doe")
    }
})

// Two transactions: the first has the organization, and after wait ms wants the payment; the call [service, parameters] starts meanwhile.
// Each one's refusal.
function meets(paymentId, [service, parameters], organizationPartyId) {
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
const authorized = () => {
    const {paymentId} = fx.orderPayment()
    authorize(paymentId)
    return paymentId
}
const taken = () => {
    const paymentId = authorized()
    capture(paymentId)
    return paymentId
}
const single = (operation, paymentId, more = {}) => [P + operation + "#SinglePayment", {paymentId, ...more}]
const lookup = paymentId => [P + "get#SinglePaymentGatewayDetails", {paymentId}]

feature("a payment is captured, refunded or looked up while its organization is busy and then wants the payment: both are done", {
    when() {
        guarded("Y")
        const captured = authorized(), refunded = taken(), lost = authorized(), unknown = authorized(), reviewed = authorized()
        // the gateway took the money, and the change that asked it failed; and its answer never came
        undone(() => call(...single("capture", lost)))
        answering({capture: "lostDone"})
        capture(unknown)
        answering()
        const {previewId, inputHash} = call(P + "preview#PaymentGatewayAction", {organizationPartyId: fx.org, paymentId: reviewed, action: "capture", reason: "Due"})
        const calls = {
            captured: [captured, single("capture", captured)],
            refunded: [refunded, single("refund", refunded, {amount: 5})],
            lost: [lost, lookup(lost)],
            unknown: [unknown, lookup(unknown)],
            reviewed: [reviewed, [P + "execute#PaymentGatewayAction", {previewId, inputHash, operationKey: "paylock-1"}]]
        }
        return {done: Object.fromEntries(Object.entries(calls).map(([name, [paymentId, wanted]]) =>
            [name, [...meets(paymentId, wanted, fx.org), books(paymentId), ...lib.refundsOf(paymentId)]]))}
    },
    then({done}) {
        done == {
            captured: ["", "", "Delivered 20"],
            refunded: ["", "", "Delivered 20", "Delivered 5"],
            lost: ["", "", "Delivered 20"],
            unknown: ["", "", "Delivered 20"],
            reviewed: ["", "", "Delivered 20"]
        }
    }
})
feature("a card its customer paid with on the Billing page is captured while the organization is busy and then wants the payment", {
    when() {
        const organizationPartyId = fx.f.org
        ec.service.sync().name("mantle.ledger.LedgerServices.store#OrganizationSwitches").throwOnError(true)
            .parameters({organizationPartyId, settings: {postingGuardEnabled: "Y"}, changeReason: "Spec"}).call()
        const {token} = fx.invoice()
        answering({authorize: "held"})
        const {attemptId, state} = fx.pay(token)
        answering()
        decide(attemptId, "review", "authorized")
        const errors = meets(attemptId, ["mantle.account.PortalServices.refresh#PortalPayment", {input: {paymentId: attemptId}}], organizationPartyId)
        return {state, errors, after: books(attemptId)}
    },
    then({state, errors, after}) {
        state == "pending"
        errors == ["", ""]
        after == "Delivered 60"
    }
})
feature("money received or given back is recorded by hand while the organization is busy and then wants the payment", {
    when() {
        guarded("Y")
        const cash = authorized(), returned = taken()
        lib.find(PAYMENT, {paymentId: cash}).updateAll({statusId: "PmntPromised", paymentGatewayConfigId: null, paymentRefNum: null})
        const received = [P + "update#Payment", {paymentId: cash, statusId: "PmntDelivered", effectiveDate: ec.user.nowTimestamp}]
        const refund = [P + "create#RefundPayment", {paymentId: returned, amount: 5, statusId: "PmntDelivered", effectiveDate: ec.user.nowTimestamp}]
        return {
            received: [...meets(cash, received, fx.org), books(cash)],
            refunded: [...meets(returned, refund, fx.org), ...lib.refundsOf(returned)]
        }
    },
    then({received, refunded}) {
        received == ["", "", "Delivered 20"]
        refunded == ["", "", "Delivered 5"]
    }
})
feature("an organization whose postings are not guarded is waited for by no capture and no invoice", {
    when() {
        guarded("N")
        const paymentId = authorized()
        const whole = fx.orderPayment()
        const calls = [single("capture", paymentId), ["mantle.account.InvoiceServices.create#EntireOrderPartInvoice", {orderId: whole.orderId, orderPartSeqId: "01"}]]
        // the first keeps the organization until the others are done, at most some seconds; it tells whether they were by then
        return {told: [...parallel(calls.length + 1, (threadNum, args) => {
            // by no user, as a rule or a job runs them: a person's invoice is an operation of the organization
            logout()
            ec.context.sharedMap[args.GATEWAY] = args.held
            ec.artifactExecution.disableAuthz()
            const find = (entity, key) => ec.entity.find(entity).condition(key).useCache(false)
            try {
                return ec.transaction.runRequireNew(30, "Not done", () => {
                    if (threadNum) {
                        sleep(150)
                        call(...args.calls[threadNum - 1])
                        return ""
                    }
                    find(args.PARTY, {partyId: args.org}).forNoKeyUpdate(true).one()
                    const both = () => find(args.PAYMENT, {paymentId: args.paymentId}).one().statusId === "PmntDelivered" &&
                        find("mantle.order.OrderItemBilling", {orderId: args.orderId}).count() > 0
                    for (let i = 0; i < 60 && !both(); i++) sleep(100)
                    return both() ? "" : "they waited"
                })
            } catch (e) { ec.message.clearErrors(); return String(e.message) }
        }, {calls, PARTY, PAYMENT, GATEWAY, held: ec.context.sharedMap[GATEWAY], org: fx.org, paymentId, orderId: whole.orderId}, {timeout: 40, transaction: false})]}
    },
    then({told}) {
        told == ["", "", ""]
    }
})
