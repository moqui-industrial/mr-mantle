// Money a gateway took is refunded, not cancelled (mantle.account GatewaySends.js requireMoneyBack), by every way a person ends
// or sets back a payment, and an authorized payment is released at its gateway before it ends with its invoice.
// Standalone: GatewayLedgerFixtures. Run: ./moq test mr-mantle --spec GatewayMoneyTaken
const lib = ec.resource.script("component://mr-mantle/test/account/GatewayLedgerFixtures.js")
const settlement = ec.resource.script("component://mr-mantle/test/account/AccountingSettlementFixtures.js")
const {find, one, rows, run, code, answering, atGateway, decide, books, authorize, capture, jobs, notices, update, refundsOf, P} =
    lib
const fx = lib.fixtures("GMT")
const {f, orderPayment, invoice, pay, actions, lookup} = fx
const I = "mantle.account.InvoiceServices."
const TAKEN = "GATEWAY_MONEY_TAKEN"
let finance

spec({
    setupSpec() {
        fx.setup()
        fx.setupPortal()
        const invoices = ["RECEIVABLE_VIEW", "RECEIVABLE_EDIT", "ACCOUNTING_POSTED_EDIT"]
        finance = settlement.user(f, "MONEY", ["PAYMENT_VIEW", "PAYMENT_EDIT", ...invoices])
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

const statusOf = invoiceId => one("mantle.account.invoice.Invoice", {invoiceId}).statusId.slice(7)
const stampOf = (entity, key) => one(entity, key).lastUpdatedStamp
// an invoice of 60 its customer paid by card, or whose payment only is authorized
function paidInvoice(answers = {}) {
    const {invoiceId, token} = invoice()
    answering(answers)
    const {attemptId: paymentId} = pay(token)
    answering()
    return {invoiceId, paymentId}
}
const cancelInvoice = (invoiceId, user = finance) =>
    run(user, I + "change#InvoiceState", {
        invoiceId,
        organizationPartyId: f.org,
        action: "cancelWithPayments",
        lastUpdatedStamp: stampOf("mantle.account.invoice.Invoice", {invoiceId}),
        changeReason: "Billed in error"
    })
const detail = paymentId => run(finance, P + "get#PaymentFinanceDetail", {organizationPartyId: f.org, paymentId})
const reviewVoid = paymentId =>
    run(finance, P + "preview#PaymentState", {
        organizationPartyId: f.org,
        paymentId,
        sourceVersion: detail(paymentId).sourceVersion,
        action: "void",
        reason: "Entered in error"
    })
const offered = ({invoiceId, paymentId}) => [
    detail(paymentId).capabilities.canVoid,
    run(finance, I + "get#InvoiceCapabilities", {invoiceId}).capabilities.canCancelWithPayments
]

feature("no one cancels, voids or sets back a payment whose money its gateway took, by any door", {
    when() {
        const {invoiceId, paymentId} = paidInvoice()
        const now = () => [books(paymentId), fx.unpaid(invoiceId), atGateway(paymentId)]
        const before = now()
        const doors = {
            reviewed: code(reviewVoid(paymentId)),
            void: code(run(finance, P + "void#Payment", {paymentId})),
            invoice: code(cancelInvoice(invoiceId)),
            payment: code(
                run(finance, P + "cancel#PaymentWithInvoices", {
                    organizationPartyId: f.org,
                    paymentId,
                    lastUpdatedStamp: stampOf(lib.PAYMENT, {paymentId}),
                    changeReason: "Billed in error"
                })
            ),
            plain: [P + "cancel#PaymentAndInvoices", I + "cancel#InvoiceAndPayments"].map(service =>
                code(run("john.doe", service, {paymentId, invoiceId}))
            ),
            administrator: ["PmntCancelled", "PmntVoid", "PmntPromised"].map(statusId => update(paymentId, {statusId}))
        }
        const words = run(finance, P + "void#Payment", {paymentId}).error
        return {before, after: now(), doors: Object.values(doors).flat(), words, offered: offered({invoiceId, paymentId})}
    },
    then(r) {
        r.before == ["Delivered 60", 0, ["captured 60"]]
        r.after == r.before
        r.doors == Array(9).fill(TAKEN)
        r.words.includes("refund it, do not cancel it") && r.words.includes("record a refund with its reference")
        r.offered == [false, false]
    }
})

feature("a refund made at the gateway is recorded by hand with its reference, and the invoice then ends without its payment", {
    when() {
        const {invoiceId, paymentId} = paidInvoice()
        const [application] = rows("mantle.account.payment.PaymentApplication", {paymentId})
        const off = code(run(finance, P + "unapply#PaymentApplication", {paymentApplicationId: application.paymentApplicationId}))
        const stillTaken = code(cancelInvoice(invoiceId))
        const review = run(finance, P + "preview#PaymentRefund", {
            organizationPartyId: f.org,
            paymentId,
            amount: "60",
            effectiveDate: ec.user.nowTimestamp,
            reason: "Given back at the gateway's console",
            referenceNumber: "CONSOLE-1",
            organizationPaymentMethodId: call("create#mantle.account.method.PaymentMethod", {
                paymentMethodTypeEnumId: "PmtOther",
                ownerPartyId: f.org,
                description: "The gateway's account",
                fromDate: 0
            }).paymentMethodId
        })
        const refunded = run(finance, P + "refund#ReviewedPayment", {
            previewId: review.previewId,
            inputHash: review.inputHash,
            operationKey: "gmt-refund"
        })
        const cancelled = code(cancelInvoice(invoiceId))
        // it stays with its refund
        const voided = [detail(paymentId).capabilities.canVoid, code(run(finance, P + "void#Payment", {paymentId}))]
        return {
            off,
            voided,
            stillTaken,
            review: code(review),
            refunded: [refunded.reasonCode, refundsOf(paymentId)],
            cancelled,
            after: [statusOf(invoiceId), books(paymentId)]
        }
    },
    then(r) {
        r.off === ""
        r.stillTaken === TAKEN
        r.review === ""
        r.refunded == ["REFUND_COMPLETED", ["Delivered 60"]]
        r.cancelled === ""
        r.after == ["Cancelled", "Delivered 60"]
        r.voided == [false, "REFUND_FUNDING_IMMUTABLE"]
    }
})

feature("an authorized payment is released at the gateway before it ends with its invoice, or nothing is cancelled", {
    when() {
        const story = release => {
            const {invoiceId, paymentId} = paidInvoice({capture: "error"})
            const before = books(paymentId)
            answering({release})
            const out = cancelInvoice(invoiceId)
            answering()
            const first = [code(out), out.error || "", statusOf(invoiceId), books(paymentId)]
            jobs(paymentId)
            return {before, first, after: [books(paymentId), atGateway(paymentId)]}
        }
        return {released: story("ok"), declined: story("error"), lost: story("lostDone")}
    },
    then({released, declined, lost}) {
        ;[released, declined, lost].every(row => row.before === "Authorized 60")
        released.first == ["", "", "Cancelled", "Cancelled 60"]
        released.after == ["Cancelled 60", ["voided 60"]]
        declined.first[0] === "GATEWAY_APPROVAL_STANDS"
        declined.first[1].includes("did not release it, so nothing is cancelled: error")
        declined.first.slice(2) == ["Finalized", "Authorized 60"]
        lost.first[0] === "GATEWAY_OUTCOME_UNKNOWN"
        lost.first.slice(2) == ["Finalized", "Authorized 60"]
        lost.after[1] == ["voided 60"]
    }
})

// the cancel has the invoice and its organization locked (OrderLocks.js), and the release is in a transaction of its own
feature("an authorized payment with a refused capture left unrecorded is released with its invoice, without waiting for the cancel", {
    when() {
        const guard = postingGuardEnabled => call("mantle.ledger.LedgerServices.store#OrganizationSwitches",
            {organizationPartyId: f.org, settings: {postingGuardEnabled}, changeReason: "Spec"})
        const cancelled = postingGuardEnabled => {
            const {invoiceId, paymentId} = paidInvoice({capture: "error"})
            answering({capture: "decline"})
            lib.undone(() => call(P + "capture#SinglePayment", {paymentId}))
            answering()
            const left = rows(lib.SEND, {paymentId}).length
            guard(postingGuardEnabled)
            try {
                const out = cancelInvoice(invoiceId)
                return [left, code(out), statusOf(invoiceId), books(paymentId), atGateway(paymentId).join()]
            } finally {
                guard("N")
            }
        }
        return {open: cancelled("N"), guarded: cancelled("Y")}
    },
    then({open, guarded}) {
        // a declined payment stays so
        open == [1, "", "Cancelled", "Declined 60", "voided 60"]
        guarded == open
    }
})

// Two transactions: the first has the payment for some time, as a capture has it, and then captures it; the work of the second starts
// meanwhile. Each one's refusal and seconds.
const besideCapture = (paymentId, second, wait = 3000) =>
    parallel(2, (threadNum, args) => {
        login(threadNum ? args.user : "john.doe")
        const started = Date.now()
        let refused = ""
        try {
            ec.transaction.runRequireNew(30, "Not done", () => {
                if (!threadNum) {
                    ec.artifactExecution.disableAuthz()
                    ec.entity.find("mantle.account.payment.Payment").condition("paymentId", args.paymentId).forUpdate(true).one()
                    sleep(args.wait)
                    return call(args.capture, {paymentId: args.paymentId})
                }
                sleep(300)
                if (args.held) {
                    // as a cancel has its invoice already when its payment is taken
                    ec.artifactExecution.disableAuthz()
                    ec.entity.find("mantle.account.invoice.Invoice").condition("invoiceId", args.held).forNoKeyUpdate(true).one()
                    return ec.resource.script("component://mr-mantle/service/mantle/account/GatewaySends.js").lockToEnd([args.paymentId])
                }
                if (args.unchecked) ec.artifactExecution.disableAuthz()
                return call(args.service, args.parameters)
            })
        } catch (e) { refused = String(e.message); ec.message.clearErrors() }
        return [refused, (Date.now() - started) / 1000]
    }, {paymentId, wait, capture: P + "capture#SinglePayment", ...second}, {timeout: 40, transaction: false})
const cancelOf = invoiceId => ({user: finance, unchecked: true, service: I + "change#InvoiceState", parameters: {invoiceId,
    organizationPartyId: f.org, action: "cancelWithPayments", changeReason: "Billed in error",
    lastUpdatedStamp: stampOf("mantle.account.invoice.Invoice", {invoiceId})}})
function cancelledBeside(second, wait) {
    const {invoiceId, paymentId} = paidInvoice({capture: "error"})
    const [captured, cancelled] = besideCapture(paymentId, second(invoiceId, paymentId), wait)
    return {
        captured: captured[0],
        refused: (/PAYMENT_BUSY(?=: .*Try again)|GATEWAY_[A-Z_]+/.exec(cancelled[0]) || [cancelled[0]])[0],
        fast: cancelled[1] < 8 && captured[1] < 10,
        end: [statusOf(invoiceId), books(paymentId), atGateway(paymentId).join()]
    }
}
const keepsCapture = ({captured, refused, fast, end}) =>
    captured === "" && refused === "PAYMENT_BUSY" && fast && end.join() === "Finalized,Delivered 60,captured 60"
feature("a cancel pressed while its invoice's card is being captured is refused in a few seconds, and the capture is kept", {
    when() {
        // the second has its invoice already when the payment is taken
        return {pressed: cancelledBeside(cancelOf), locked: cancelledBeside(held => ({user: "john.doe", held})),
            taken: cancelledBeside(cancelOf, 1200)}
    },
    then({pressed, locked, taken}) {
        keepsCapture(pressed)
        keepsCapture(locked)
        // it waited until the capture was done
        [taken.captured, taken.refused] == ["", TAKEN]
    }
})
// each locks the organization before the invoice (OrderLocks.js finance)
feature("a plain cancel waits for a finance operation that has the organization and then wants the payment, not each for the other", {
    when() {
        const met = second => {
            const {invoiceId, paymentId} = paidInvoice({capture: "error"})
            // released before, so that only the cancel's own locks meet the other's
            lib.release(paymentId)
            const refused = lib.meets(paymentId, second(invoiceId, paymentId), f.org)
            return [...refused, statusOf(invoiceId), books(paymentId), atGateway(paymentId).join()]
        }
        return {
            invoice: met(invoiceId => [I + "cancel#InvoiceAndPayments", {invoiceId}]),
            payment: met((_, paymentId) => [P + "cancel#PaymentAndInvoices", {paymentId}])
        }
    },
    then({invoice, payment}) {
        invoice == ["", "", "Cancelled", "Cancelled 60", "voided 60"]
        payment == invoice
    }
})
feature("the plain cancels of an invoice with its payments and of a payment with its invoices are refused beside a capture too", {
    when() {
        const plain = (service, parameters) => ({user: "john.doe", unchecked: true, service, parameters})
        return {
            invoice: cancelledBeside(invoiceId => plain(I + "cancel#InvoiceAndPayments", {invoiceId})),
            payment: cancelledBeside((_, paymentId) => plain(P + "cancel#PaymentAndInvoices", {paymentId}))
        }
    },
    then({invoice, payment}) {
        keepsCapture(invoice)
        keepsCapture(payment)
    }
})

feature("a payment approved again once a cancel released it does not end with its invoice", {
    when() {
        const {invoiceId, paymentId} = paidInvoice({capture: "error"})
        const sends = ec.resource.script("component://mr-mantle/service/mantle/account/GatewaySends.js")
        const state = {}
        const ends = () => {
            try {
                ec.transaction.runRequireNew(null, "Spec", () => sends.lockToEnd([paymentId]))
                return ""
            } catch (error) {
                ec.message.clearErrors()
                return String(error.message).split(":")[0]
            }
        }
        state.approved = ends()
        lib.release(paymentId)
        state.released = ends()
        authorize(paymentId)
        state.again = ends()
        capture(paymentId)
        state.taken = ends()
        return {...state, invoice: statusOf(invoiceId)}
    },
    then({approved, released, again, taken, invoice}) {
        [approved, released, again, taken] == ["GATEWAY_APPROVAL_STANDS", "", "GATEWAY_APPROVAL_STANDS", TAKEN]
        invoice == "Finalized"
    }
})

feature("money taken by a capture that a wait for its invoice ended is found by the look-up", {
    when() {
        const {invoiceId, paymentId} = paidInvoice({capture: "error"})
        const [captured] = parallel(2, (threadNum, args) => {
            login("john.doe")
            try {
                ec.transaction.runRequireNew(threadNum ? 30 : 3, "Not done", () => {
                    ec.artifactExecution.disableAuthz()
                    if (!threadNum) {
                        sleep(300)
                        return call(args.capture, {paymentId: args.paymentId})
                    }
                    ec.entity.find("mantle.account.invoice.Invoice").condition("invoiceId", args.invoiceId).forUpdate(true).one()
                    sleep(6000)
                    return 1
                })
            } catch (e) { ec.message.clearErrors(); return String(e.message) }
            return ""
        }, {invoiceId, paymentId, capture: P + "capture#SinglePayment"}, {timeout: 40, transaction: false})
        const state = () => [books(paymentId), atGateway(paymentId).join(), fx.unpaid(invoiceId)]
        const undone = state()
        const cancel = code(cancelInvoice(invoiceId))
        lookup(paymentId)
        return {failed: captured !== "", undone, cancel, found: state(), after: code(cancelInvoice(invoiceId))}
    },
    then({failed, undone, cancel, found, after}) {
        failed == true
        undone == ["Authorized 60", "captured 60", 60]
        cancel == "GATEWAY_OUTCOME_UNKNOWN"
        found == ["Delivered 60", "captured 60", 0]
        after == TAKEN
    }
})

feature("a payment made by hand is cancelled with its invoice, and the invoice's card is released with it", {
    when() {
        const {invoiceId, paymentId: card} = paidInvoice({capture: "error"})
        const paymentId = settlement.payment(f, "5", "receivable", {forInvoiceId: invoiceId, statusId: "PmntPromised"})
        const out = run(finance, P + "cancel#PaymentWithInvoices", {
            organizationPartyId: f.org,
            paymentId,
            lastUpdatedStamp: stampOf(lib.PAYMENT, {paymentId}),
            changeReason: "Billed in error"
        })
        return {refused: code(out), end: [statusOf(invoiceId), books(paymentId), books(card), atGateway(card).join()]}
    },
    then({refused, end}) {
        refused == ""
        end == ["Cancelled", "Cancelled 5", "Cancelled 60", "voided 60"]
    }
})

feature("of two approved payments the one released stays released when the other is not, and the cancel goes on from there", {
    when() {
        const {invoiceId, paymentId} = paidInvoice({capture: "error"})
        const second = settlement.payment(f, "5", "receivable", {
            forInvoiceId: invoiceId,
            statusId: "PmntPromised",
            paymentInstrumentEnumId: "PiCreditCard",
            paymentGatewayConfigId: fx.LEDGER
        })
        lib.authorize(second)
        // the later one has expired there
        const [first, last] = [paymentId, second].sort()
        lib.decide(last, "authorized", "expired")
        const press = () => {
            const out = cancelInvoice(invoiceId)
            return [code(out), (out.error || "").includes("did release payment " + first), statusOf(invoiceId)]
        }
        const state = () => [first, last].map(id => books(id).split(" ")[0])
        const pressed = [press(), state(), press()]
        lookup(last)
        return {pressed, looked: state(), again: press(), ended: state(), there: atGateway(first).map(text => text.split(" ")[0])}
    },
    then(r) {
        r.pressed[0] == ["GATEWAY_APPROVAL_STANDS", true, "Finalized"]
        r.pressed[1] == ["Promised", "Authorized"]
        r.pressed[2] == ["GATEWAY_APPROVAL_STANDS", false, "Finalized"]
        r.looked == ["Promised", "Promised"]
        r.again == ["", false, "Cancelled"]
        r.ended == ["Cancelled", "Cancelled"]
        r.there == ["voided"]
    }
})

feature("a payment no gateway took is voided as before, one the gateway voided is void, and a refund it made stays", {
    when() {
        const {invoiceId} = invoice()
        const byHand = settlement.payment(f, "60", "receivable", {forInvoiceId: invoiceId})
        const reviewed = reviewVoid(byHand)
        const voided = run(finance, P + "change#PaymentState", {
            previewId: reviewed.previewId,
            inputHash: reviewed.inputHash,
            operationKey: "gmt-void"
        })
        const hand = [code(reviewed), code(voided), books(byHand), fx.unpaid(invoiceId)]
        // voided at the gateway's console, found by a lookup, though a refund that failed still waits
        const there = paidInvoice()
        call(P + "create#RefundPayment", {paymentId: there.paymentId, amount: 5, statusId: "PmntPromised"})
        lib.decide(there.paymentId, "captured", "voided")
        lookup(there.paymentId)
        const found = [books(there.paymentId), fx.unpaid(there.invoiceId), notices(there.paymentId).length]
        // given back by a refund of here, which the gateway did as a void
        const {paymentId} = orderPayment()
        lib.authorize(paymentId)
        capture(paymentId)
        lib.send("refund#SinglePayment", {paymentId, amount: 20})
        lib.decide(paymentId, "captured", "voided")
        lookup(paymentId)
        const [refund] = rows(lib.PAYMENT, {refundForPaymentId: paymentId})
        const refundEnds = [
            update(refund.paymentId, {statusId: "PmntVoid"}),
            code(run("john.doe", P + "void#Payment", {paymentId: refund.paymentId}))
        ]
        return {hand, found, own: [books(paymentId), refundsOf(paymentId)], refundEnds}
    },
    then(r) {
        r.hand == ["", "", "Void 60", 60]
        r.found == ["Void 60", 60, 1]
        r.own == ["Delivered 20", ["Delivered 20"]]
        r.refundEnds == [TAKEN, TAKEN]
    }
})

feature(
    "a payment the bank confirmed, voided at the gateway, is told once, on the payment and its order, unless a refund says why",
    {
        when() {
            // as the gateway's own notice has it asked
            const lookup = paymentId => call(P + "get#SinglePaymentGatewayDetails", {paymentId})
            const paid = () => {
                const {orderId, paymentId} = orderPayment()
                authorize(paymentId)
                capture(paymentId)
                return {orderId, paymentId}
            }
            const told = ({orderId, paymentId}) => {
                const {alerts} = run(fx.state.finance, "mantle.order.OrderRecordServices.get#OrderRecord", {orderId})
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
            find("mantle.account.payment.Payment", {paymentId: voided.paymentId}).updateAll({statusId: "PmntConfirmed"})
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
            call(P + "refund#SinglePayment", {paymentId: refunded.paymentId})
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
            r.status === "Confirmed 20"
            r.cleared == ["", 0, 1]
            r.refunded == ["", 0, 0]
            r.reached === "preparing"
        }
    }
)
