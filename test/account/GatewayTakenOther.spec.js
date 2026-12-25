// Money a person took at the gateway itself (mantle.account GatewaySends.js takenOther): the books never say that more was taken than the
// gateway did. The same amount is recorded; another one is not, nor one the gateway does not tell where nobody asked for it: that is
// told, for Accounting to settle. Standalone: GatewayLedgerFixtures. Run: ./moq test mr-mantle --spec GatewayTakenOther
const lib = ec.resource.script("component://mr-mantle/test/account/GatewayLedgerFixtures.js")
const {P, n, run, answering, atGateway, decide, books, authorize, capture, jobs, notices, aDayLater, transactions} = lib
const fx = lib.fixtures("GTO")
const {state, orderPayment, actions, lookup, record} = fx

spec({
    setupSpec: fx.setup,
    setup() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        answering()
    },
    cleanup() {
        ec.message.clearErrors()
        login("john.doe")
    }
})

// an order's payment of 20, authorized
function authorized() {
    const made = orderPayment()
    authorize(made.paymentId)
    return made
}
const taken = paymentId => {
    const {takenThere} = actions(paymentId)
    return takenThere ? (takenThere.amount == null ? "untold" : n(takenThere.amount)) : ""
}
const alertOf = orderId =>
    run(state.finance, "mantle.order.OrderRecordServices.get#OrderRecord", {orderId}).alerts.find(
        row => row.key === "paymentTakenThere"
    )?.text || ""
const warnings = work => {
    ec.message.clearAll()
    work()
    const text = ec.message.getMessagesString()
    ec.message.clearAll()
    return text
}

feature("a look-up records what was taken by hand when it is the payment's amount, and tells of any other", {
    when() {
        const [same, less, more] = [authorized(), authorized(), authorized()]
        decide(same.paymentId, "authorized", "captured")
        decide(less.paymentId, "authorized", "captured", 12)
        decide(more.paymentId, "authorized", "captured", 25)
        for (const {paymentId} of [same, less, less, more]) lookup(paymentId)
        const seen = [same, less, more].map(({paymentId}) =>
            [books(paymentId), taken(paymentId), notices(paymentId).length].join("|")
        )
        const alert = alertOf(less.orderId)
        // the job that asks for all of them says no more than a person's look-up
        call(P + "poll#PaymentGatewayDetails", {statusIds: ["PmntAuthorized"]})
        const polled = books(less.paymentId)
        const untold = authorized()
        decide(untold.paymentId, "authorized", "captured")
        answering({details: "noAmount"})
        const warned = warnings(() => call(P + "get#SinglePaymentGatewayDetails", {paymentId: untold.paymentId}))
        answering()
        // a capture of all of it is refused, and one of the amount that was taken records that
        const whole = [capture(less.paymentId), books(less.paymentId)]
        const part = [capture(less.paymentId, 12), books(less.paymentId), taken(less.paymentId), alertOf(less.orderId)]
        return {seen, alert, polled, warned, untold: books(untold.paymentId), whole, part, sent: atGateway(less.paymentId)}
    },
    then({seen, alert, polled, warned, untold, whole, part, sent}) {
        seen == ["Delivered 20||0", "Authorized 20|12|1", "Authorized 20|25|1"]
        alert.includes("another amount") && alert.endsWith(": $12.00")
        polled == "Authorized 20"
        untold == "Delivered 20" && warned.includes("did not say how much")
        whole == ["GATEWAY_TAKEN_OTHER", "Authorized 20"]
        part == ["", "Delivered 12", "", ""] && sent == ["captured 12"]
    }
})

feature("a capture or an authorization without its answer is recorded at what was sent, or not at all", {
    when() {
        const story = work => {
            const {paymentId} = orderPayment()
            work(paymentId)
            return paymentId
        }
        const takeOther = paymentId => decide(paymentId, "captured", "captured", 12)
        const answers = {
            // a capture of all, of which 12 was taken, and of 12
            whole: story(paymentId => {
                authorize(paymentId)
                answering({capture: "lostDone"})
                capture(paymentId)
                takeOther(paymentId)
            }),
            part: story(paymentId => {
                authorize(paymentId)
                answering({capture: "lostDone"})
                capture(paymentId, 12)
            }),
            // an approval nobody heard of, and taken there
            approval: story(paymentId => {
                answering({authorize: "lostDone"})
                authorize(paymentId)
                decide(paymentId, "authorized", "captured", 12)
            })
        }
        answering()
        const told = Object.entries(answers).map(([name, paymentId]) => {
            lookup(paymentId)
            return [name, books(paymentId), taken(paymentId)].join(" ")
        })
        // one that stands after a declined capture is not used again
        const standing = story(paymentId => {
            authorize(paymentId)
            answering({capture: "decline"})
            capture(paymentId)
            answering()
            decide(paymentId, "authorized", "captured", 12)
        })
        const again = [authorize(standing), books(standing), taken(standing), transactions(standing).length]
        // one a person recorded as not done
        const late = story(paymentId => {
            answering({authorize: "held", details: "nothing"})
            authorize(paymentId)
            aDayLater(paymentId)
            answering()
            record(paymentId, "notDone")
            decide(paymentId, "review", "captured", 12)
        })
        jobs(late)
        jobs(late)
        return {told, again, late: [books(late), notices(late).length, notices(late)[0]?.includes("$12.00")]}
    },
    then({told, again, late}) {
        told == ["whole Authorized 20 12", "part Delivered 12 ", "approval Promised 20 12"]
        again == ["GATEWAY_APPROVAL_STANDS", "Declined 20", 12, 1]
        late == ["Declined 20", 1, true]
    }
})
