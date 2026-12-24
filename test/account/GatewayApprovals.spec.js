// What a gateway holds and took of a payment against the books (mantle.account GatewaySends.js), at a gateway with transactions
// of its own: no approval is doubled or forgotten, whoever asks and in whatever order the answers come. Standalone:
// GatewayLedgerFixtures. Run: ./moq test mr-mantle --spec GatewayApprovals
const lib = ec.resource.script("component://mr-mantle/test/account/GatewayLedgerFixtures.js")
const {answering, atGateway, decide, books, authorize, capture, release, update, jobs, paymentOf, run} = lib
const fx = lib.fixtures("GAP")
const {state, orderPayment, invoice, pay, actions, lookup, record, edit} = fx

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

// an authorized payment whose capture was declined
function declinedCapture(paymentGatewayConfigId) {
    const order = orderPayment(paymentGatewayConfigId)
    authorize(order.paymentId)
    answering({capture: "decline"})
    capture(order.paymentId)
    answering()
    return order
}

feature("an approval left by a declined capture is used again for the same amount and card, else released before another", {
    when() {
        const same = declinedCapture(),
            changed = declinedCapture(),
            raised = declinedCapture(),
            stuck = declinedCapture()
        const alerts = run(state.finance, "mantle.order.OrderRecordServices.get#OrderRecord", {orderId: same.orderId})
            .alerts.filter(alert => alert.key === "paymentDeclined")
            .map(alert => alert.text)
        const shown = actions(same.paymentId).actionList
        const again = [authorize(same.paymentId), books(same.paymentId), atGateway(same.paymentId)]
        capture(same.paymentId)
        lib.find(lib.PAYMENT, {paymentId: changed.paymentId}).updateAll({paymentMethodId: state.otherMethod})
        const other = [authorize(changed.paymentId), books(changed.paymentId), atGateway(changed.paymentId)]
        edit("store#SalesOrderLine", raised.orderId, {orderItemSeqId: "01", quantity: 6})
        const promised = books(raised.paymentId)
        lookup(raised.paymentId)
        update(stuck.paymentId, {amount: 12})
        answering({release: "error"})
        const refused = authorize(stuck.paymentId)
        const cancelled = update(stuck.paymentId, {statusId: "PmntCancelled"})
        answering({details: "nothing"})
        const untold = authorize(stuck.paymentId)
        answering()
        const held = atGateway(stuck.paymentId)
        release(stuck.paymentId)
        return {
            alerts,
            shown,
            again,
            taken: [books(same.paymentId), atGateway(same.paymentId)],
            other,
            promised,
            raised: books(raised.paymentId),
            stuck: [refused, cancelled, untold, held],
            released: [books(stuck.paymentId), paymentOf(stuck.paymentId).paymentRefNum, atGateway(stuck.paymentId)]
        }
    },
    then(r) {
        r.alerts.length === 1
        r.alerts[0].includes("may still hold its amount")
        r.shown == ["authorize", "release", "lookup"]
        r.again == ["", "Authorized 20", ["authorized 20"]]
        r.taken == ["Delivered 20", ["captured 20"]]
        r.other == ["", "Authorized 20", ["voided 20", "authorized 20"]]
        r.promised === "Declined 30"
        r.raised === "Authorized 20"
        r.stuck == ["GATEWAY_APPROVAL_STANDS", "GATEWAY_APPROVAL_STANDS", "GATEWAY_APPROVAL_STANDS", ["authorized 20"]]
        r.released == ["Declined 12", null, ["voided 20"]]
    }
})

feature("a gateway that can neither tell nor release: a person settles the approval before the payment is sent again", {
    when() {
        const {paymentId} = declinedCapture(fx.BARE)
        const sent = authorize(paymentId)
        const {actionList, openOperation} = actions(paymentId)
        decide(paymentId, "authorized", "expired")
        const recorded = record(paymentId, "notDone")
        const after = [books(paymentId), paymentOf(paymentId).paymentRefNum]
        return {
            sent,
            shown: [actionList, openOperation.paymentOperationEnumId],
            recorded,
            after,
            again: [authorize(paymentId), books(paymentId), atGateway(paymentId)]
        }
    },
    then(r) {
        r.sent === "GATEWAY_APPROVAL_STANDS"
        r.shown == [["record"], "PgoCapture"]
        r.recorded === ""
        r.after == ["Declined 20", null]
        r.again == ["", "Authorized 20", ["expired 20", "authorized 20"]]
    }
})

feature("no more is captured than the gateway approved, and a lookup says what it holds", {
    when() {
        const {paymentId} = orderPayment()
        authorize(paymentId)
        update(paymentId, {amount: 25})
        const refused = [capture(paymentId), atGateway(paymentId)]
        lookup(paymentId)
        return {refused, told: books(paymentId), taken: [capture(paymentId), books(paymentId), atGateway(paymentId)]}
    },
    then(r) {
        r.refused == ["GATEWAY_APPROVAL_EXCEEDED", ["authorized 20"]]
        r.told === "Authorized 20"
        r.taken == ["", "Delivered 20", ["captured 20"]]
    }
})

feature("an invoice whose card was declined at the capture holds nothing when its customer pays again", {
    when() {
        const {invoiceId, token} = invoice()
        answering({capture: "decline"})
        const first = pay(token)
        const left = atGateway(first.attemptId)
        answering({capture: "decline", release: "error"})
        const other = invoice()
        const stuck = pay(other.token)
        const resumed = pay(other.token)
        const waiting = [stuck.state, resumed.attemptId === stuck.attemptId, atGateway(stuck.attemptId)]
        answering()
        jobs(stuck.attemptId)
        const second = pay(token)
        return {
            first: [first.state, left],
            waiting,
            after: [books(stuck.attemptId), atGateway(stuck.attemptId)],
            second: [second.state, atGateway(second.attemptId), atGateway(first.attemptId)],
            unpaid: [fx.unpaid(invoiceId), fx.unpaid(other.invoiceId)]
        }
    },
    then(r) {
        r.first == ["declined", ["voided 60"]]
        r.waiting == ["pending", true, ["authorized 60"]]
        r.after == ["Declined 60", ["voided 60"]]
        r.second == ["paid", ["captured 60"], ["voided 60"]]
        r.unpaid == [0, 60]
    }
})
