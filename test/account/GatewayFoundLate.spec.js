// What a gateway did after a person recorded otherwise, or for a payment that was not saved (mantle.account GatewaySends.js
// askNotDone, unsaved), at a gateway with transactions of its own: nothing it holds, took or gave back is forgotten.
// Standalone: GatewayLedgerFixtures. Run: ./moq test mr-mantle --spec GatewayFoundLate
const lib = ec.resource.script("component://mr-mantle/test/account/GatewayLedgerFixtures.js")
const {find, rows, run, answering, atGateway, decide, books, authorize, capture, release, jobs, notices, aDayLater, paymentOf} = lib
const fx = lib.fixtures("GFL")
const {state, orderPayment, invoice, pay, page, actions, lookup, record} = fx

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
        ec.message.clearErrors()
        login("john.doe")
    }
})

// an answer of the operation (held or lost) that a person records as not done
function notDone(paymentId, mode, operate = authorize) {
    answering({[operate.name]: mode, details: "nothing"})
    operate(paymentId)
    aDayLater(paymentId)
    answering()
    return record(paymentId, "notDone")
}
const lateAt = paymentId =>
    Array.from(actions(paymentId).approvedLater || []).map(row => row.referenceNum + " " + lib.n(row.amount))

feature("each authorization recorded as not done is asked about: one approved after another was sent is told until it ends", {
    when() {
        const {orderId, paymentId} = orderPayment()
        const recorded = [notDone(paymentId, "held"), notDone(paymentId, "held")]
        authorize(paymentId)
        const [first, second] = lib.transactions(paymentId).map(row => row.ref)
        lib.changeState(gateway => gateway.tx.filter(row => row.ref === first).forEach(row => (row.state = "authorized")))
        jobs(paymentId)
        const {alerts} = run(state.finance, "mantle.order.OrderRecordServices.get#OrderRecord", {orderId})
        const found = [books(paymentId), lateAt(paymentId), alerts.some(row => row.text.includes(first)), notices(paymentId)]
        decide(paymentId, "review", "authorized")
        const paid = capture(paymentId)
        jobs(paymentId)
        const both = lateAt(paymentId)
        // released there, whatever has become of the payment
        lib.changeState(gateway => gateway.tx.filter(row => row.ref === first).forEach(row => (row.state = "voided")))
        lookup(paymentId)
        const ended = lateAt(paymentId)
        return {recorded, first, second, found, paid, both, ended, told: notices(paymentId).length}
    },
    then(r) {
        r.recorded == ["", ""]
        r.found[0] === "Authorized 20"
        r.found[1] == [r.first + " 20"]
        r.found[2]
        r.found[3].length === 1
        r.found[3][0].includes("$20.00") && r.found[3][0].includes(r.first) && r.found[3][0].includes("release it there")
        r.both.toSorted() == [r.first + " 20", r.second + " 20"].toSorted()
        r.ended == [r.second + " 20"]
        r.told === 2
    }
})

feature("an invoice payment approved after it was given up is captured, or released once the invoice is paid another way", {
    when() {
        const story = mode => {
            const {invoiceId, token} = invoice()
            answering({authorize: mode, details: "nothing"})
            const {attemptId} = pay(token)
            aDayLater(attemptId)
            answering()
            record(attemptId, "notDone")
            lib.later(10, () => jobs(attemptId))
            const {attempt} = page(token)
            return {invoiceId, token, attemptId, ended: [books(attemptId), attempt?.state || "none"]}
        }
        const [owing, held, lost] = [story("held"), story("held"), story("lostHeld")]
        const again = [held, lost].map(({token}) => pay(token).state)
        for (const {attemptId} of [owing, held, lost]) decide(attemptId, "review", "authorized")
        jobs(owing.attemptId, held.attemptId, lost.attemptId)
        return {
            ended: [owing, held, lost].map(row => row.ended),
            again,
            after: [owing, held, lost].map(({attemptId}) => [books(attemptId), atGateway(attemptId)]),
            unpaid: [owing, held, lost].map(({invoiceId}) => fx.unpaid(invoiceId))
        }
    },
    then(r) {
        r.ended.map(row => row[0]) == ["Declined 60", "Declined 60", "Declined 60"]
        r.again == ["paid", "paid"]
        r.after[0] == ["Delivered 60", ["captured 60"]]
        r.after.slice(1).every(([shown, there]) => /^(Promised|Cancelled) 60$/.test(shown) && there[0] === "voided 60")
        r.unpaid == [0, 0, 0]
    }
})

feature("money the gateway took late is the customer's credit, told to finance, whatever became of its payment", {
    when() {
        // paid again; given up
        const {invoiceId, token} = invoice()
        answering({authorize: "held"})
        const {attemptId} = pay(token)
        aDayLater(attemptId)
        lookup(attemptId)
        record(attemptId, "notDone")
        answering()
        pay(token)
        const ended = orderPayment()
        notDone(ended.paymentId, "lostHeld")
        const cancelled = lib.update(ended.paymentId, {statusId: "PmntCancelled"})
        for (const paymentId of [attemptId, ended.paymentId]) decide(paymentId, "review", "captured")
        jobs(attemptId, ended.paymentId)
        jobs(attemptId, ended.paymentId)
        const [reference] = lib.transactions(ended.paymentId).map(row => row.ref)
        const made = rows(lib.PAYMENT, {paymentRefNum: reference, paymentGatewayConfigId: fx.LEDGER})
        const listed = run(state.finance, lib.P + "find#Payments", {
            organizationPartyId: fx.org,
            queue: "unapplied",
            partyId: fx.customer
        })
        return {
            cancelled,
            paid: [books(attemptId), notices(attemptId).length, fx.unpaid(invoiceId)],
            old: books(ended.paymentId),
            made: made.map(row => [books(row.paymentId), row.fromPartyId === fx.customer, row.orderId, notices(row.paymentId).length]),
            listed: listed.error || Array.from(listed.rows).some(row => row.paymentId === made[0]?.paymentId)
        }
    },
    then(r) {
        r.cancelled === ""
        r.paid == ["Delivered 60", 1, 0]
        r.old === "Cancelled 20"
        r.made == [["Delivered 20", true, null, 1]]
        r.listed === true
    }
})

feature("a refund recorded as not done and a release recorded as done are asked about too", {
    when() {
        const refunded = orderPayment()
        authorize(refunded.paymentId)
        capture(refunded.paymentId)
        answering({refund: "lostDone", details: "nothing"})
        lib.send("refund#SinglePayment", {paymentId: refunded.paymentId, amount: 5})
        const {refundPaymentId} = lib.answers(refunded.paymentId, {paymentOperationEnumId: "PgoRefund"})[0]
        aDayLater(refundPaymentId)
        lookup(refundPaymentId)
        const recorded = [record(refundPaymentId, "notDone"), lib.refundsOf(refunded.paymentId)]
        const released = orderPayment()
        authorize(released.paymentId)
        answering({release: "lostNot", details: "nothing"})
        release(released.paymentId)
        aDayLater(released.paymentId)
        lookup(released.paymentId)
        recorded.push(record(released.paymentId, "done"), books(released.paymentId))
        answering()
        jobs(refunded.paymentId, refundPaymentId, released.paymentId)
        return {
            recorded,
            refunds: lib.refundsOf(refunded.paymentId),
            told: rows("moqui.security.user.NotificationMessage", {topic: "PaymentFoundLate", recordId: refunded.paymentId}).length,
            stands: [books(released.paymentId), !!paymentOf(released.paymentId).paymentRefNum],
            taken: [capture(released.paymentId), atGateway(released.paymentId)]
        }
    },
    then(r) {
        r.recorded == ["", ["Cancelled 5"], "", "Promised 20"]
        r.refunds == ["Cancelled 5", "Delivered 5"]
        r.told === 1
        r.stands == ["Authorized 20", true]
        r.taken == ["", ["captured 20"]]
    }
})

feature("a gateway that fails on what was recorded as not done holds up no other answer, and old rows no newer ones", {
    when() {
        const {paymentId} = orderPayment()
        notDone(paymentId, "held")
        answering({authorize: "lostDone"})
        authorize(paymentId)
        // asked long ago, and at a gateway that cannot be asked
        const none = orderPayment(fx.BARE)
        answering({authorize: "lostDone"})
        authorize(none.paymentId)
        const other = orderPayment()
        authorize(other.paymentId)
        answering()
        const [first] = lib.transactions(paymentId)
        lib.changeState(gateway => (gateway.failRefs = [first.ref]))
        find(lib.ANSWER, {paymentId: other.paymentId}).updateAll({lookupDate: new Date(Date.now() - lib.day * 3)})
        // the lost answer about storing a card names no payment to ask about
        call("create#" + lib.ANSWER, {
            paymentGatewayConfigId: fx.LEDGER,
            paymentOperationEnumId: "PgoStoreCim",
            transactionDate: new Date(Date.now() - lib.day),
            resultUnknown: "Y"
        })
        const limited = () => Array.from(call(lib.P + "run#PaymentGatewayLookups", {limit: 1}).paymentIds)
        const asked = [limited(), limited(), limited()].flat()
        lookup(paymentId)
        return {
            asked: [paymentId, other.paymentId, none.paymentId, null].map(id => asked.includes(id)),
            books: [books(paymentId), books(other.paymentId)]
        }
    },
    then(r) {
        r.asked == [true, true, false, false]
        r.books == ["Authorized 20", "Authorized 20"]
    }
})

feature("a send whose payment was never saved is told once and then dropped; one the gateway refused is dropped", {
    when() {
        const send = mode => {
            answering({authorize: mode})
            let paymentId
            lib.undone(() => {
                paymentId = call(lib.P + "create#Payment", {
                    fromPartyId: fx.customer,
                    toPartyId: fx.org,
                    amount: 35,
                    amountUomId: "USD",
                    paymentInstrumentEnumId: "PiCreditCard",
                    paymentGatewayConfigId: fx.LEDGER
                }).paymentId
                call(lib.P + "authorize#SinglePayment", {paymentId})
            })
            find(lib.SEND, {paymentId}).updateAll({sentDate: new Date(Date.now() - 600000)})
            return paymentId
        }
        const [approved, declined] = [send("ok"), send("decline")]
        const left = () => [approved, declined].map(paymentId => rows(lib.SEND, {paymentId}).length)
        // both are listed until the job has told of them, and only for the organization they are of
        const listed = (organizationPartyId = fx.org, paymentId = null) =>
            Array.from(run("john.doe", lib.P + "find#OpenPaymentGatewaySends", {organizationPartyId, paymentId}).rows).filter(
                row => [approved, declined].includes(row.paymentId) || (row.paymentId === null && lib.n(row.amount) === 35)
            )
        const open = [listed().map(row => row.outcome), listed(fx.otherOrg).length, listed(fx.org, approved).length]
        jobs()
        const first = left()
        jobs()
        const [{ref}] = lib.transactions(approved)
        const told = notices(approved)
        find(lib.SEND, {paymentId: approved}).updateAll({sentDate: new Date(Date.now() - 31 * lib.day)})
        jobs()
        return {open, first, told, ref, last: left()}
    },
    then(r) {
        r.open == [["accepted", "declined"], 0, 1]
        r.first == [1, 0]
        r.told.length === 1
        r.told[0].includes("$35.00") && r.told[0].includes(r.ref)
        r.last == [0, 0]
    }
})

feature("a payment taken here and voided at the gateway is told once, on the payment and its order, unless a refund says why", {
    when() {
        const paid = () => {
            const {orderId, paymentId} = orderPayment()
            authorize(paymentId)
            capture(paymentId)
            return {orderId, paymentId}
        }
        const told = ({orderId, paymentId}) => {
            const {alerts} = run(state.finance, "mantle.order.OrderRecordServices.get#OrderRecord", {orderId})
            return [
                actions(paymentId).voidedThere?.referenceNum || "",
                alerts.filter(row => row.key === "paymentVoidedThere").length,
                notices(paymentId).length
            ]
        }
        const voided = paid()
        const {ref} = lib.transactions(voided.paymentId)[0]
        lookup(voided.paymentId)
        const before = told(voided)
        decide(voided.paymentId, "captured", "voided")
        lookup(voided.paymentId)
        lookup(voided.paymentId)
        const found = told(voided)
        const status = books(voided.paymentId)
        decide(voided.paymentId, "voided", "captured")
        lookup(voided.paymentId)
        const cleared = told(voided)
        // a refund before settlement is a void there
        const refunded = paid()
        call(lib.P + "refund#SinglePayment", {paymentId: refunded.paymentId})
        decide(refunded.paymentId, "captured", "voided")
        lookup(refunded.paymentId)
        // an adapter is preparing from before it reads its settings
        const {sharedMap} = ec.context
        sharedMap["mantle.gatewaySend"] = "sent"
        try {
            ec.resource.script("component://mr-mantle/service/mantle/ext/account/gateway/GatewayLib.js").start({}, () => {
                throw new Error("settings")
            })
        } catch (error) {}
        const reached = sharedMap["mantle.gatewaySend"]
        delete sharedMap["mantle.gatewaySend"]
        return {ref, before, found, status, cleared, refunded: told(refunded), reached}
    },
    then(r) {
        r.before == ["", 0, 0]
        r.found == [r.ref, 1, 1]
        r.status === "Delivered 20"
        r.cleared == ["", 0, 1]
        r.refunded == ["", 0, 0]
        r.reached === "preparing"
    }
})
