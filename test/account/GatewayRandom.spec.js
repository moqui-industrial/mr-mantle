// Random sequences of what users, customers, jobs and a gateway that loses, holds and declines answers do with a payment, each
// from its own seed. After each the gateway's transactions are compared with the books: every amount it holds or took is on a
// payment, or told to be settled there, and nothing is charged twice. A failure gives the seed and the steps.
const lib = ec.resource.script("component://mr-mantle/test/account/GatewayLedgerFixtures.js")
const {PAYMENT, ATTEMPT, SEND, one, rows, n, run, code, changeState, answering, transactions, paymentOf, books, update} = lib
const {undone, jobs, aDayLater} = lib
const fx = lib.fixtures("GWX")
const {pay, page, actions, lookup, record} = fx
const SEEDS = [74, 75, 76, 88, 7051],
    STEPS = 14

let seed = 1
function random(limit) {
    seed = (seed * 1103515245 + 12345) % 2147483648
    return Math.floor((seed / 2147483648) * limit)
}
const pick = list => list[random(list.length)]
const sends = () => ec.resource.script("component://mr-mantle/service/mantle/account/GatewaySends.js")

const losses = ["lostDone", "lostNot", "throwAfter", "throwBefore", "silent", "dup", "error"]
const answersOf = {
    authorize: ["ok", "ok", "decline", "held", "held", "lostHeld", ...losses],
    capture: ["ok", "ok", "decline", "decline", ...losses],
    release: ["ok", "ok", "decline", ...losses],
    refund: ["ok", "ok", "decline", ...losses]
}
const paid = row => ["PmntDelivered", "PmntConfirmed"].includes(row.statusId)
// The payments of a story: that of an order, or every attempt for an invoice.
const paymentsOf = story =>
    story.invoiceId ? rows(ATTEMPT, {invoiceId: story.invoiceId}).map(row => row.paymentId) : [story.paymentId]
const current = story => story.paymentId || paymentsOf(story).pop()
// The payments with the reference of a transaction, which is its gateway's own.
const paymentsWith = ({ref, gw}) => rows(PAYMENT, {paymentRefNum: ref, paymentGatewayConfigId: gw})
const refundsOf = paymentId => rows(PAYMENT, {refundForPaymentId: paymentId}).map(row => row.paymentId)
// The payment, or a refund of it, that an answer is looked up or recorded for.
const asked = story => pick([current(story), ...refundsOf(current(story))])

// The outcome of the open operation of the payment, or of a refund, recorded by a person: what the gateway did, or by mistake
// that it did not, or that it released an approval. A gateway that cannot be asked is not asked about a mistake either.
function recorded(paymentId, mistakes) {
    const {openOperation, actionList} = actions(paymentId)
    if (!openOperation || !actionList.includes("record")) return "not offered"
    const {paymentOperationEnumId: operation, paymentGatewayConfigId} = openOperation
    const mistaken = mistakes && paymentGatewayConfigId === fx.LEDGER && random(3) === 0
    const all = transactions(paymentOf(paymentId).refundForPaymentId || paymentId)
    const last = all.filter(row => row.kind === (operation === "PgoRefund" ? "refund" : "auth")).pop()
    const doneStates = {PgoAuthorize: "authorized", PgoCapture: "captured", PgoRelease: "voided", PgoRefund: "refunded"}
    const others = last ? paymentsWith(last).filter(row => row.paymentId !== paymentId) : []
    const own = ["PgoCapture", "PgoRelease"].includes(operation) || !others.length
    // one the gateway still holds for review is waited for
    if (paymentGatewayConfigId === fx.BARE && last?.state === "review") return "waits"
    let done = last?.state === doneStates[operation] && own
    if (mistaken) done = operation === "PgoRelease"
    // an approval nothing can be done with here is released at the gateway first
    if (openOperation.authorized && !done && last)
        changeState(state => state.tx.filter(row => row.ref === last.ref).forEach(row => (row.state = "voided")))
    return [operation, done, record(paymentId, done ? "done" : "notDone", done ? last?.ref : null)]
}

// The gateway moves its last transaction of the story that is in one of the states to the next.
const decided = (story, next) =>
    changeState(state => {
        const row = state.tx.filter(tx => tx.kind === "auth" && paymentsOf(story).includes(tx.paymentId) && next[tx.state]).pop()
        if (!row) return
        row.state = next[row.state]
        if (row.state === "captured") Object.assign(row, {captured: row.amount, captures: 1})
    })

// ===== the steps =====
const steps = {
    // an operation of the payment, one of four in a change that fails after it
    send(story, operation = pick(["authorize", "capture", "capture", "release", "refund"])) {
        const paymentId = current(story)
        const answer = pick(answersOf[operation])
        const amount = operation === "capture" ? pick([null, null, null, 5, 100]) : null
        const refund = () => {
            const promised = call(lib.P + "create#RefundPayment", {paymentId, amount: 6, statusId: "PmntPromised"})
            call(lib.P + "refund#SinglePayment", {paymentId, refundPaymentId: promised.paymentId, amount: 6})
        }
        const work = operation === "refund" ? refund : () => call(lib.P + operation + "#SinglePayment", {paymentId, amount})
        answering({[operation]: answer})
        const fails = random(4) === 0
        let result = "undone"
        if (fails) undone(work)
        else if (operation === "refund") {
            result = "done"
            try {
                ec.transaction.runRequireNew(null, "Spec", work)
            } catch (error) {
                result = "refused"
            }
            ec.message.clearErrors()
        } else result = lib.send(operation + "#SinglePayment", {paymentId, amount})
        answering()
        return [operation, amount, answer, result]
    },
    look(story) {
        answering({details: pick(["ok", "ok", "fail", "nothing"])})
        const result = lookup(asked(story))
        answering()
        return result
    },
    job(story) {
        answering({details: pick(["ok", "ok", "fail"])})
        jobs(...paymentsOf(story))
        answering()
    },
    day(story) {
        paymentsOf(story).forEach(aDayLater)
    },
    byHand: story => recorded(asked(story), true),
    // the gateway decides what it holds for review, or ends an approval
    gateway: story => decided(story, {review: pick(["authorized", "authorized", "declined"]), authorized: "expired"}),
    // held, recorded as not done a day later, then approved or taken there, and looked up: a mistake only a look up finds
    heldAfterAll(story) {
        const paymentId = current(story)
        if (paymentOf(paymentId).paymentGatewayConfigId === fx.BARE) return "cannot be asked"
        answering({authorize: pick(["held", "lostHeld"]), details: "nothing"})
        const sent = lib.authorize(paymentId)
        aDayLater(paymentId)
        lookup(paymentId)
        const out = record(paymentId, "notDone")
        answering()
        decided(story, {review: pick(["authorized", "captured"])})
        return [sent, out, lookup(paymentId)]
    },
    change(story) {
        const values = pick([
            {amount: 12},
            {amount: 25},
            {paymentMethodId: fx.state.otherMethod},
            {paymentRefNum: "OTHER"},
            {paymentGatewayConfigId: fx.BARE},
            {statusId: "PmntCancelled"},
            {statusId: "PmntVoid"}
        ])
        return [JSON.stringify(values), update(current(story), values)]
    },
    // the invoice cancelled with its payments, or the payment of an order
    cancel(story) {
        answering({release: pick(answersOf.release)})
        const {invoiceId} = story
        const out = invoiceId
            ? run("john.doe", "mantle.account.InvoiceServices.cancel#InvoiceAndPayments", {invoiceId})
            : run("john.doe", lib.P + "cancel#PaymentAndInvoices", {paymentId: current(story)})
        answering()
        return code(out) || out.error || "cancelled"
    },
    customer(story) {
        if (!story.token) return null
        answering({authorize: pick(answersOf.authorize), capture: pick(answersOf.capture), release: pick(answersOf.release)})
        const result = random(3) ? pay(story.token).state : (page(story.token), "looked")
        answering()
        return result
    }
}
const often = {send: 4, look: 1, job: 1, day: 1, byHand: 2, gateway: 1, heldAfterAll: 1, change: 1, cancel: 1, customer: 2}
const order = Object.entries(often).flatMap(([name, times]) => Array(times).fill(name))

// ===== the comparison =====
// What of a payment the books do not show as the gateway has it.
function differences(paymentId) {
    const payment = paymentOf(paymentId),
        all = transactions(paymentId),
        told = Array.from(sends().approvedLater(payment)),
        found = []
    const isTold = ({ref}) => told.some(row => row.referenceNum === ref)
    const captured = all.filter(row => row.kind === "auth" && row.state === "captured")
    if (captured.length > 1 || captured.some(row => row.captures > 1)) found.push("charged twice")
    for (const row of all.filter(tx => tx.kind === "auth" && tx.state === "authorized")) {
        const isIts = payment.statusId === "PmntAuthorized" && payment.paymentRefNum === row.ref
        const shown = isIts && n(payment.amount) <= row.amount
        if (!shown && !isTold(row)) found.push("holds " + row.ref + " " + row.amount)
    }
    for (const row of captured) {
        const shown = paymentsWith(row).filter(one => paid(one) && !one.refundForPaymentId)
        if (shown.length > 1) found.push("booked twice " + row.ref)
        if (!shown.some(one => n(one.amount) === row.captured)) found.push("took " + row.ref + " " + row.captured)
    }
    if (paid(payment) && !captured.some(row => row.ref === payment.paymentRefNum)) found.push("shown as paid, not taken")
    // an approval that expired at a gateway that cannot be asked is found out by its capture, which is refused
    const holds = row => row.state === "authorized" || (row.state === "expired" && row.gw === fx.BARE)
    if (payment.statusId === "PmntAuthorized" && !all.some(row => row.ref === payment.paymentRefNum && holds(row)))
        found.push("shown as authorized, not held")
    const total = list => list.reduce((sum, row) => sum + n(row.amount), 0)
    const back = all.filter(row => row.kind === "refund" && !isTold(row))
    const refunds = rows(PAYMENT, {refundForPaymentId: paymentId})
    if (total(back) !== total(refunds.filter(paid)))
        found.push("gave back " + total(back) + " of " + refunds.map(row => books(row.paymentId)))
    if (total(back) > total(captured)) found.push("gave back more than it took")
    if (sends().unanswered(payment)) found.push("still waits: " + sends().unanswered(payment).reasonCode)
    if (rows(SEND, {paymentId}).length) found.push("a send is left")
    return found
}
// One sequence and what it left different, with its steps.
function play(number) {
    seed = number * 7919
    const story = number % 3 === 0 ? fx.invoice() : fx.orderPayment()
    if (story.token) pay(story.token)
    const trace = []
    for (let i = 0; i < STEPS; i++) {
        const name = pick(order)
        let result
        try {
            result = steps[name](story)
        } catch (error) {
            result = "THROWN " + String(error.message).slice(0, 200)
            ec.message.clearErrors()
        }
        trace.push([name, result, paymentsOf(story).map(books), paymentsOf(story).flatMap(lib.atGateway)].map(String).join(" | "))
    }
    // the gateway decides what it still held and answers what it is asked, by the jobs and a person's lookups; a person
    // records what cannot be asked
    answering()
    changeState(state => state.tx.filter(row => row.state === "review").forEach(row => (row.state = "authorized")))
    for (let i = 0; i < 3; i++)
        for (const paymentId of paymentsOf(story)) {
            const refunds = refundsOf(paymentId)
            jobs(paymentId, ...refunds)
            for (const id of [paymentId, ...refunds.filter(id => paymentOf(id).statusId === "PmntPromised")]) {
                lookup(id)
                aDayLater(id)
                recorded(id, false)
            }
        }
    const found = paymentsOf(story).flatMap(differences)
    const wrong = trace.filter(line => line.includes("THROWN"))
    return found.length || wrong.length ? ["seed " + number, ...found, ...trace].join("\n") : null
}

spec({
    setupSpec() {
        fx.setup()
        fx.setupPortal()
    },
    setup() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
    },
    cleanup() {
        ec.message.clearErrors()
        login("john.doe")
    }
})

feature("whatever is done with a payment, in any order, the books end as the gateway has it", {
    when() {
        const failures = SEEDS.map(play).filter(Boolean)
        failures.forEach(text => ec.logger.warn("GATEWAY RANDOM " + text))
        return {failures}
    },
    then({failures}) {
        failures == []
    }
})
