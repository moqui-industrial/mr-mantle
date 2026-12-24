// Money of a sales order that waits, was given back or was paid by another, and what may be charged beside it as an invoice is issued
// (OrderSettlement.js offers); and what the issue of a draft says it charges.
// Standalone: OrderSettlementFixtures.
// Run: ./moq test mr-mantle --spec OrderSettlementWaits
const ledger = ec.resource.script("component://mr-mantle/test/account/GatewayLedgerFixtures.js")
const lib = ec.resource.script("component://mr-mantle/test/order/SalesOrderEditFixtures.js")
const orders = ec.resource.script("component://mr-mantle/test/account/OrderSettlementFixtures.js")
const {O, one, rows, find, n, user, run, orderOf} = lib
const {PAYMENT, P, APPLICATION, INVOICE, I, day} = orders
const at = orders.settlement("OSW")
const {fx, parted, add, promised, arrives, check, card, ship, cancel, invoicesOf, unpaid, free, alerts, past, locked} = at
const {org, productA} = fx

spec({
    setupSpec: at.setup,
    setup() {
        ec.artifactExecution.disableAuthz()
    },
    cleanup: at.cleanup
})

feature("money that waits is not used, and what it covers is charged to no other card", {
    when() {
        const captured = orderId => rows(PAYMENT, {orderId}).flatMap(row => ledger.transactions(row.paymentId)).filter(row => row.captured)
        const told = orderId => [unpaid(orderId), captured(orderId).map(row => row.captured).join("+") || "none"].join("/")
        const journal = paymentId =>
            find("mantle.ledger.transaction.AcctgTrans", {paymentId}).updateAll({isPosted: "N", postingFailureCode: "HARD_LOCK"})
        const takeOff = paymentId =>
            rows(APPLICATION, {paymentId}).forEach(({paymentApplicationId}) =>
                run("john.doe", P + "unapply#PaymentApplication", {paymentApplicationId})
            )
        // the answer of the first card's capture is found in a locked month, so its posting waits
        const late = parted()
        const [first, spare] = [card(late, 42), card(late, 42)]
        ledger.answering({capture: "lostDone", details: "nothing"})
        ship(late, "02")
        // not known yet: the other card is not asked for the next part either
        ship(late, "01")
        const unknown = told(late)
        ledger.answering({})
        locked("all", -1, () => ledger.jobs(first, spare))
        call("mantle.account.PaymentServices.apply#OrderPaymentsToInvoice", {
            ...{orderId: late, orderPartSeqId: "01"},
            invoiceId: invoicesOf(late).find(row => n(row.invoiceTotal) === 28).invoiceId
        })
        const posting = [told(late), ledger.books(first), ledger.books(spare), alerts(late).includes("paymentUnposted")].join(" ")

        // 28 of the first part waits; the other has 28 more than it needs
        const check1 = parted()
        journal(check(check1, 28))
        for (const amount of [14, 28]) card(check1, amount, "02")
        ship(check1, "01")
        const parts = [told(check1)]
        ship(check1, "02")
        parts.push(told(check1))
        // what it does not cover is charged
        const some = parted()
        journal(check(some, 10))
        card(some, 28)
        ship(some, "01")

        const off = parted()
        const taken = check(off, 42)
        card(off, 42)
        ship(off, "01")
        takeOff(taken)
        ship(off, "02")

        const payer = parted()
        const parent = promised(payer, 28)
        find(PAYMENT, {paymentId: parent}).updateAll({fromPartyId: org, statusId: "PmntDelivered"})
        card(payer, 28)
        ship(payer, "01")
        return {unknown, posting, parts: parts.join(" "), some: told(some), off: told(off), payer: told(payer)}
    },
    then({unknown, posting, parts, some, off, payer}) {
        unknown == "14 28/42"
        posting == "14 28/42 Delivered 42 Authorized 42 true"
        parts == "28/none 28 0/14"
        some == "0/28"
        off == "28 14/none"
        payer == "28/none"
    }
})

feature("money a gateway gave back pays no invoice, its record lost or not", {
    when() {
        const refunded = mode => {
            const orderId = parted()
            const paymentId = card(orderId, 42)
            ship(orderId, "01")
            ledger.answering({refund: mode, details: "nothing"})
            run("john.doe", P + "refund#SinglePayment", {paymentId, amount: 14})
            ledger.answering({})
            ship(orderId, "02")
            return unpaid(orderId)
        }
        const voided = parted()
        const paymentId = card(voided, 42)
        ship(voided, "01")
        find("mantle.account.method.PaymentGatewayResponse", {paymentId, paymentOperationEnumId: "PgoAuthorize"}).updateAll({
            voidedThereDate: ec.user.nowTimestamp
        })
        ship(voided, "02")
        return {refunds: ["throwAfter", "lostDone", "ok"].map(refunded).join(", "), voided: unpaid(voided)}
    },
    then({refunds, voided}) {
        refunds == "0 14, 0 14, 0 14" && voided == "0 14"
    }
})

feature("the issue of a draft says what it charges and to which card, and a plain update of it by who may issue it does the same", {
    when() {
        const clerk = user("OSW_RECEIVABLES", ["RECEIVABLE_EDIT", "RECEIVABLE_VIEW", "ACCOUNTING_VIEW"], org)
        const issued = kind => {
            const orderId = parted()
            if (kind === "card") card(orderId, 28)
            if (kind === "check") check(orderId, 28)
            const {invoiceId} = call(I + "create#EntireOrderPartInvoice", {
                ...{orderId, orderPartSeqId: "01"},
                statusId: "InvoiceInProcess"
            })
            const {capabilities, error} = run(clerk, I + "get#InvoiceCapabilities", {invoiceId})
            const {lastUpdatedStamp} = one(INVOICE, {invoiceId})
            const refusal = run(clerk, "update#" + INVOICE, {invoiceId, statusId: "InvoiceFinalized", lastUpdatedStamp}).error
            return [capabilities?.issueChargeText ?? error, refusal, unpaid(orderId)].join("/")
        }
        return {card: issued("card"), check: issued("check"), none: issued("none")}
    },
    then({card, check, none}) {
        card == "This charges $28.00 to the card ending 1111.//0"
        check == "//0" && none == "//28"
    }
})
