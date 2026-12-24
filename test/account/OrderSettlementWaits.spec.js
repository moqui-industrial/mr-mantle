// Money of a sales order that waits, was given back or was paid by another, and what may be charged beside it as an invoice is issued
// (OrderSettlement.js offers); what the daily job takes up; and what the issue of a draft says it charges.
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

        // in another currency nothing says how much of the invoice it pays
        const euros = parted()
        const foreign = promised(euros, 5)
        find(PAYMENT, {paymentId: foreign}).updateAll({amountUomId: "EUR", statusId: "PmntDelivered"})
        card(euros, 42)
        ship(euros, "01")
        const currency = [told(euros), alerts(euros).includes("paymentOtherCurrency")].join(" ")
        return {
            ...{unknown, posting, parts: parts.join(" "), some: told(some), off: told(off), payer: told(payer)},
            currency
        }
    },
    then({unknown, posting, parts, some, off, payer, currency}) {
        unknown == "14 28/42"
        posting == "14 28/42 Delivered 42 Authorized 42 true"
        parts == "28/none 28 0/14"
        some == "0/28"
        off == "28 14/none"
        payer == "28/none"
        currency == "28/none true"
    }
})

feature(
    "what a stopped server left is settled by the daily job, and by the posting of a payment that waited; the history says why",
    {
        when() {
            const reasonsOf = orderId =>
                invoicesOf(orderId).flatMap(({invoiceId}) =>
                    rows("moqui.entity.EntityAuditLog", {
                        changedEntityName: "mantle.account.invoice.InvoiceOrganization",
                        pkPrimaryValue: invoiceId,
                        newValueText: "InvoicePmtRecvd"
                    }).map(row => row.changeReason)
                )
            // paid at the last: nothing runs after the commit, as when the server stops
            const lost = parted()
            ship(lost, "01")
            const paymentId = promised(lost, 28)
            const {amount} = one(PAYMENT, {paymentId})
            find(PAYMENT, {paymentId}).updateAll({
                statusId: "PmntDelivered",
                effectiveDate: ec.user.nowTimestamp,
                unappliedTotal: amount
            })
            const before = unpaid(lost)
            const job = call(P + "settle#WaitingOrderPayments", {})
            const swept = [before, unpaid(lost), job.orderIds.includes(lost), job.failed].join("/")
            const again = call(P + "settle#WaitingOrderPayments", {}).orderIds.length

        // a capture found in a closed month is posted later
        const waited = parted()
        const late = card(waited, 28)
        ledger.answering({capture: "lostDone", details: "nothing"})
        ship(waited, "01")
        ledger.answering({})
        locked("all", -1, () => ledger.jobs(late))
        const [entry] = rows("mantle.ledger.transaction.AcctgTrans", {paymentId: late})
        const held = [entry?.isPosted, entry?.postingFailureCode, unpaid(waited)].join("/")
        run("john.doe", "mantle.ledger.LedgerServices.post#AcctgTrans", {acctgTransId: entry.acctgTransId})
        return {
            ...{swept, again, held, late, posted: unpaid(waited)},
            jobReason: reasonsOf(lost).join(),
            postedReason: reasonsOf(waited).join()
        }
    },
    then({swept, again, held, late, posted, jobReason, postedReason}) {
        swept == "28/0/true/0" && again == 0
        held == "N/HARD_LOCK/28" && posted == "0"
        jobReason == "Settled by the daily job"
        postedReason == "Payment " + late + " was posted, by user EX_JOHN_DOE"
    }
})

feature("a line of a completed part that never shipped does not hold the part's money", {
    when() {
        // the second part's 28 pays the first part's 28: at once where the second is completed with nothing shipped, else but for its 14
        const [completed, open] = [parted(), parted()]
        for (const orderId of [completed, open]) check(orderId, 28, "02")
        call(O + "complete#OrderPart", {orderId: completed, orderPartSeqId: "02"})
        ship(completed, "01")
        ship(open, "01")
        // but no card is charged by it: the line may yet be billed
        const carded = parted()
        const paymentId = card(carded, 14, "02")
        call(O + "complete#OrderPart", {orderId: carded, orderPartSeqId: "02"})
        ship(carded, "01")
        return {told: [unpaid(completed), unpaid(open), unpaid(carded), ledger.books(paymentId)].join(", ")}
    },
    then({told}) {
        told == "0, 14, 28, Authorized 14"
    }
})

feature(
    "a payment made for an invoice pays that one alone, and one a person took off an invoice stays off until a person applies it",
    {
        when() {
            // the first part's invoice is a draft, the second's issued
            const orderId = parted()
            ship(orderId, "02")
            const {invoiceId} = call(I + "create#EntireOrderPartInvoice", {
                orderId,
                orderPartSeqId: "01",
                statusId: "InvoiceInProcess"
            })
            const named = promised(orderId, 42)
            find(PAYMENT, {paymentId: named}).updateAll({forInvoiceId: invoiceId})
            arrives(named)
            const waiting = unpaid(orderId)
            const {lastUpdatedStamp} = one(INVOICE, {invoiceId})
            call("update#" + INVOICE, {invoiceId, statusId: "InvoiceFinalized", lastUpdatedStamp})
            // taken off by hand, and the next shipment's
            const other = parted()
            const taken = check(other, 28, "01")
            ship(other, "01")
            const [{paymentApplicationId, invoiceId: first}] = rows(APPLICATION, {paymentId: taken})
            run("john.doe", P + "unapply#PaymentApplication", {paymentApplicationId})
            ship(other, "02")
            const off = [unpaid(other), free(taken)].join("/")
            run("john.doe", P + "apply#InvoicePayment", {paymentId: taken, invoiceId: first, amount: 20})
            check(other, 1, "02")
            // part of it on another order's invoice: what is left of it stays off
            const [split, elsewhere] = [parted(), parted()]
            const partly = check(split, 28, "01")
            ship(split, "01")
            const [application] = rows(APPLICATION, {paymentId: partly})
            run("john.doe", P + "unapply#PaymentApplication", {paymentApplicationId: application.paymentApplicationId})
            ship(elsewhere, "02")
            run("john.doe", P + "apply#InvoicePayment", {
                ...{paymentId: partly, amount: 10},
                invoiceId: invoicesOf(elsewhere)[0].invoiceId
            })
            ship(split, "02")
            const stays = [unpaid(split), free(partly)].join("/")
            return {waiting, issued: unpaid(orderId), off, again: [unpaid(other), free(taken)].join("/"), stays}
        },
        then({waiting, issued, off, again, stays}) {
            waiting == "14 28" && issued == "0 0"
            off == "28 14/28"
            // applied again it is the order's to settle: what is left of it goes on
            again == "0 13/0"
            stays == "28 14/18"
        }
    }
)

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
