// A payment whose gateway took another amount than it is for (mantle.account GatewaySends.js takenThere), until Accounting settles that:
// nothing is authorized, captured or given back for it, and a capture of the amount that was taken records it with nothing sent
// (settleTaken). Standalone: OrderSettlementFixtures, GatewayLedgerFixtures. Run: ./moq test mr-mantle --spec GatewayTakenSettled
const ledger = ec.resource.script("component://mr-mantle/test/account/GatewayLedgerFixtures.js")
const orders = ec.resource.script("component://mr-mantle/test/account/OrderSettlementFixtures.js")
const {P, ANSWER, n, run, code, rows, find, answering, atGateway, decide, books, authorize, capture, release, update} = ledger
const {jobs, notices, aDayLater, paymentOf, gateway} = ledger
const at = orders.settlement("GTS")
const {fx, parted, card, ship, unpaid, alerts} = at
const {state, orderPayment, actions, lookup, record, invoice, pay} = fx

spec({
    setupSpec() {
        at.setup()
        ec.artifactExecution.disableAuthz()
        fx.setupPortal()
    },
    setup() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        answering()
    },
    cleanup: at.cleanup
})

const taken = paymentId => {
    const {takenThere} = actions(paymentId)
    return takenThere ? (takenThere.amount == null ? "untold" : n(takenThere.amount)) : ""
}
// here, at the gateway, and what is not settled
const all = paymentId => [books(paymentId), atGateway(paymentId).join(), taken(paymentId)].join("|")
// what the gateway was asked to do with the payment's money
const sent = paymentId =>
    gateway()
        .load()
        .log.filter(text => /^(authorize|capture|release) /.test(text) && text.split(" ")[2] === paymentId).length
const expire = paymentId =>
    find(ANSWER, {paymentId, paymentOperationEnumId: "PgoAuthorize"}).updateAll({
        authorizationExpiresDate: new Date(Date.now() - 86400000)
    })
// an authorization held at the gateway, recorded as not done by a person, of which somebody then took a part there
function late(amount) {
    const {paymentId} = orderPayment()
    answering({authorize: "held", details: "nothing"})
    authorize(paymentId)
    aDayLater(paymentId)
    answering()
    record(paymentId, "notDone")
    decide(paymentId, "review", "captured", amount)
    jobs(paymentId)
    return paymentId
}
function authorized() {
    const {paymentId} = orderPayment()
    authorize(paymentId)
    return paymentId
}
function takenOf(amount) {
    const paymentId = authorized()
    decide(paymentId, "authorized", "captured", amount)
    lookup(paymentId)
    return paymentId
}

feature("a payment whose gateway took another amount is charged no more; its order ships as with a declined card", {
    when() {
        const shipped = more => {
            const orderId = parted()
            answering({authorize: "lostNot", details: "nothing"})
            const paymentId = card(orderId, 28)
            lookup(paymentId)
            aDayLater(paymentId)
            answering()
            record(paymentId, "notDone")
            // the gateway had it after all, and somebody took a part of it there
            const {idempotencyKey: key} = ledger.answers(paymentId).find(row => row.idempotencyKey)
            const tx = {
                key,
                gw: fx.LEDGER,
                paymentId,
                amount: 28,
                kind: "auth",
                state: "captured",
                captured: 12,
                refunded: 0,
                captures: 1
            }
            ledger.changeState(state => state.tx.push({ref: "G" + state.next++, ...tx}))
            jobs(paymentId)
            const other = more && card(orderId, 28)
            const error = ship(orderId, "01")
            jobs(paymentId)
            return [
                error || "",
                all(paymentId),
                notices(paymentId).length,
                unpaid(orderId),
                other ? books(other) : alerts(orderId)
            ]
        }
        const alone = shipped(false)
        const besides = shipped(true)
        // how much is not told: what the shipment asks for is not what a person says was taken
        const silent = parted()
        const waits = card(silent, 28)
        decide(waits, "authorized", "captured", 12)
        answering({details: "noAmount"})
        capture(waits, 12)
        const untold = [ship(silent, "01") || "", all(waits), unpaid(silent)]
        answering()
        // one whose capture was declined, and whose approval has expired since
        const declined = authorized()
        answering({capture: "decline"})
        capture(declined)
        answering()
        decide(declined, "authorized", "captured", 12)
        lookup(declined)
        expire(declined)
        const before = sent(declined)
        const refused = [authorize(declined), capture(declined), sent(declined) - before, all(declined)]
        // the one door of all of them, a shared payment's too
        const begun = ["authorize", "capture", "release"].map(operation => {
            const out = call(P + "begin#PaymentGatewayOperation", {paymentId: declined, operation})
            return out.blocked ? out.reasonCode : ""
        })
        return {alone, besides, untold, refused, begun, offered: actions(declined).actionList}
    },
    then({alone, besides, untold, refused, begun, offered}) {
        untold == ["", "Authorized 28|captured 12|untold", "28"]
        alone.slice(0, 4) == ["", "Promised 28|captured 12|12", 1, "28"]
        alone[4].includes("paymentTakenThere")
        besides == ["", "Promised 28|captured 12|12", 1, "0", "Delivered 28"]
        refused == ["GATEWAY_TAKEN_OTHER", "GATEWAY_TAKEN_OTHER", 0, "Declined 20|captured 12|12"]
        begun == ["GATEWAY_TAKEN_OTHER", "GATEWAY_TAKEN_OTHER", ""]
        !offered.includes("authorize") && offered.includes("capture")
    }
})

feature("a capture of the amount the gateway took records it, less or more than the payment, and sends nothing", {
    when() {
        const settle = (paymentId, amount) => {
            const before = sent(paymentId)
            return [capture(paymentId, amount), all(paymentId), sent(paymentId) - before].join("|")
        }
        const out = {less: settle(takenOf(12), 12), late: settle(late(12), 12)}
        // more than the payment was lowered to
        const lowered = authorized()
        update(lowered, {amount: 14})
        decide(lowered, "authorized", "captured", 20)
        lookup(lowered)
        out.more = [settle(lowered, 14), settle(lowered, 20)]
        // a capture whose answer was lost: a person may not record that it took all
        const lost = authorized()
        answering({capture: "lostDone"})
        capture(lost)
        answering()
        decide(lost, "captured", "captured", 12)
        lookup(lost)
        aDayLater(lost)
        out.lost = [record(lost, "done"), settle(lost, 12), actions(lost).actionList.includes("refund")]
        // one entered with its reference, with no answer of its gateway
        const entered = authorized()
        find(ANSWER, {paymentId: entered}).deleteAll()
        decide(entered, "authorized", "captured", 12)
        lookup(entered)
        out.entered = [notices(entered).length, settle(entered, 12)]
        // one given up since: a payment of its own
        const cancelled = takenOf(12)
        find(ledger.PAYMENT, {paymentId: cancelled}).updateAll({statusId: "PmntCancelled"})
        const own = () =>
            rows(ledger.PAYMENT, {paymentRefNum: paymentOf(cancelled).paymentRefNum}).filter(p => p.paymentId !== cancelled)
        out.cancelled = [settle(cancelled, 12)]
        // asked about again, it is not taken a second time
        lookup(cancelled)
        jobs(cancelled)
        capture(cancelled, 12)
        out.cancelled.push(
            own()
                .map(p => p.statusId + n(p.amount))
                .join(),
            taken(cancelled),
            notices(cancelled).length
        )
        // a part asked for and not done, then all of it taken
        const whole = authorized()
        answering({capture: "lostNot", details: "nothing"})
        capture(whole, 12)
        aDayLater(whole)
        record(whole, "notDone")
        answering()
        decide(whole, "authorized", "captured")
        lookup(whole)
        out.whole = all(whole)
        // an amount finer than a cent is taken as the cents it comes to
        const fine = authorized()
        update(fine, {amount: "19.995"})
        lookup(fine)
        decide(fine, "authorized", "captured", 20)
        lookup(fine)
        out.fine = [paymentOf(fine).statusId, taken(fine), notices(fine).length]
        return out
    },
    then(r) {
        r.less == "|Delivered 12|captured 12||0"
        r.late == r.less
        r.more == ["GATEWAY_TAKEN_OTHER|Authorized 14|captured 20|20|0", "|Delivered 20|captured 20||0"]
        r.lost == ["GATEWAY_TAKEN_OTHER", "|Delivered 12|captured 12||0", true]
        r.entered == [1, "|Delivered 12|captured 12||0"]
        r.cancelled == ["|Cancelled 20|captured 12||0", "PmntDelivered12", "", 1]
        r.whole == "Delivered 20|captured 20|"
        r.fine == ["PmntDelivered", "", 0]
    }
})

feature("an amount the gateway does not tell is the one a person enters; what it says otherwise by then is not recorded", {
    when() {
        const untold = authorized()
        decide(untold, "authorized", "captured", 12)
        answering({details: "noAmount"})
        const first = capture(untold, 12)
        const seen = all(untold)
        // what ships or a review without an amount does not say how much, and no more was approved than 20
        const refused = [capture(untold), capture(untold, 21), all(untold)]
        const settled = [capture(untold, 12), all(untold)]
        answering()
        // voided there since: nothing is recorded, and nothing sent for the amount that was entered
        const voided = takenOf(12)
        decide(voided, "captured", "voided")
        const before = sent(voided)
        const gone = [capture(voided, 12), taken(voided), sent(voided) - before]
        // given back from here
        const back = takenOf(12)
        decide(back, "captured", "authorized")
        const given = [release(back), all(back), authorize(back), books(back)]
        return {first, seen, refused, settled, gone, given}
    },
    then({first, seen, refused, settled, gone, given}) {
        first == "GATEWAY_TAKEN_OTHER" && seen == "Authorized 20|captured 12|untold"
        refused == ["GATEWAY_TAKEN_OTHER", "GATEWAY_TAKEN_OTHER", seen]
        settled == ["", "Delivered 12|captured 12|"]
        gone == ["GATEWAY_TAKEN_OTHER", "", 0]
        given == ["", "Promised 20|voided 20|", "", "Authorized 20"]
    }
})

feature("Accounting reviews the capture that records it; the customer's page and an ending invoice give nothing back meanwhile", {
    when() {
        const {paymentId} = (() => {
            const made = orderPayment()
            authorize(made.paymentId)
            update(made.paymentId, {amount: 14})
            return made
        })()
        decide(paymentId, "authorized", "captured", 20)
        lookup(paymentId)
        const before = sent(paymentId)
        const review = run("john.doe", P + "preview#PaymentGatewayAction", {
            ...{organizationPartyId: fx.org, paymentId, action: "capture", reason: "Seen at the gateway"}
        })
        const done = run("john.doe", P + "execute#PaymentGatewayAction", {
            ...{previewId: review.previewId, inputHash: review.inputHash, operationKey: "gts-review-1"}
        })
        const reviewed = [n(review.amount), !!review.recordsTaken, done.outcome, all(paymentId), sent(paymentId) - before]
        // a customer's attempt that waits for its capture, of an invoice cancelled since
        const {invoiceId, token} = invoice()
        answering({capture: "error"})
        const {attemptId} = pay(token)
        answering()
        decide(attemptId, "authorized", "captured", 12)
        lookup(attemptId)
        const asked = sent(attemptId)
        jobs(attemptId)
        run("john.doe", "mantle.account.InvoiceServices.cancel#Invoice", {invoiceId})
        jobs(attemptId)
        const sends = ec.resource.script("component://mr-mantle/service/mantle/account/GatewaySends.js")
        let ended = ""
        try {
            sends.releaseToEnd([paymentOf(attemptId)])
        } catch (error) {
            ended = String(error.message)
        }
        return {reviewed, attempt: [all(attemptId), sent(attemptId) - asked], ended}
    },
    then({reviewed, attempt, ended}) {
        reviewed == [20, true, "accepted", "Delivered 20|captured 20|", 0]
        attempt == ["Authorized 60|captured 12|12", 0]
        ended.startsWith("GATEWAY_TAKEN_OTHER")
    }
})

feature("an order's own screen authorizes no such payment, and a shop's order is held when its capture is refused", {
    when() {
        const orderId = fx.salesOrder([[fx.productA, 4, 7]])
        answering({capture: "decline"})
        const paymentId = card(orderId, 28)
        capture(paymentId)
        answering()
        decide(paymentId, "authorized", "captured", 12)
        lookup(paymentId)
        const screen = fx.edit("authorize#SalesOrderPayment", orderId, {
            paymentId,
            lastUpdated: paymentOf(paymentId).lastUpdatedStamp
        })
        const holds = () =>
            rows("mantle.order.OrderHoldReason", {orderId})
                .filter(row => !row.releasedDate)
                .map(row => row.holdTypeEnumId)
                .join()
        const before = holds()
        // as the capture at shipping, of a payment made at the shop's checkout
        call("create#mantle.account.payment.PortalPaymentAttempt", {paymentId, orderId, purposeEnumId: "PapShopCheckout"})
        const refused = capture(paymentId)
        return {screen: code(screen), before, refused, after: holds()}
    },
    then({screen, before, refused, after}) {
        screen == "GATEWAY_TAKEN_OTHER"
        before == "" && refused == "GATEWAY_TAKEN_OTHER" && after == "OhtPayment"
    }
})
