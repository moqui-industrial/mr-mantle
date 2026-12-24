// Manual refunds through Mantle's create#RefundPayment: get#PaymentRefundSummary, preview#PaymentRefund and
// refund#ReviewedPayment, the cumulative refund cap with pending refunds counted, and the funding application a
// completed refund keeps.
const helper = () => ec.resource.script("component://mr-mantle/test/account/AccountingPaymentLifecycleFixtures.js")
let f
spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        f = helper().fixtures("ACCT_RFD")
        const tests = "mantle.account.PaymentTestServices."
        // a gateway that answers, one whose answer is lost, and one of those that cannot be asked
        for (const [id, answer, details] of [
            ["ACCT_RFD_GW", "alwaysApprove", "alwaysApprove#PaymentDetails"],
            ["ACCT_RFD_LOST", "alwaysUnknown", "alwaysApprove#PaymentDetails"],
            ["ACCT_RFD_ASK", "alwaysUnknown", null]
        ])
            helper().call("create#mantle.account.method.PaymentGatewayConfig", {
                paymentGatewayConfigId: id,
                paymentGatewayTypeEnumId: "PgtTest",
                description: id,
                refundServiceName: tests + answer + "#PaymentRefund",
                detailsServiceName: details && tests + details
            })
    },
    setup() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
    },
    cleanup() {
        login("john.doe")
    },
    cleanupSpec() {
        login("john.doe")
        if (f?.org) helper().settlement.base.cleanupLocks(f.org)
    }
})

// A delivered customer receipt of 60, posted through the payment lifecycle.
function receipt() {
    return helper().delivered(f, {paymentInstrumentEnumId: "PiOther"})
}
function review(paymentId, extra = {}) {
    return helper().native(
        "preview#PaymentRefund",
        Object.assign(
            {
                organizationPartyId: f.org,
                paymentId,
                amount: "20",
                effectiveDate: f.timestamp,
                reason: "Return unused cash",
                referenceNumber: "RFD-1"
            },
            extra
        )
    )
}
function confirm(preview, operationKey = helper().key("rfd-")) {
    return helper().native("refund#ReviewedPayment", {
        previewId: preview.previewId,
        inputHash: preview.inputHash,
        operationKey
    })
}
const payment = paymentId => helper().lib.one("mantle.account.payment.Payment", {paymentId})
const summary = paymentId => helper().native("get#PaymentRefundSummary", {organizationPartyId: f.org, paymentId})

feature("treasury refunds part of a receipt on its own book day; a retry with the same key answers the first result", {
    when() {
        const h = helper()
        login(f.users.treasury)
        const paymentId = receipt(),
            before = summary(paymentId),
            preview = review(paymentId),
            operationKey = h.key("rfd-first-"),
            first = confirm(preview, operationKey),
            retry = confirm(preview, operationKey),
            refund = payment(first.refundPaymentId),
            applications = h.lib.rows("mantle.account.payment.PaymentApplication", {
                paymentId: first.refundPaymentId,
                toPaymentId: paymentId
            }),
            reopened = h.native("get#PaymentRefundPreview", {organizationPartyId: f.org, previewId: preview.previewId})
        return {before, preview, first, retry, refund, applications, reopened, after: summary(paymentId)}
    },
    then({before, preview, first, retry, refund, applications, reopened, after}) {
        before.canRefund == true
        toDecimal(before.refundSummary.refundableAmount).eq(60)
        preview.canApply == true
        toDecimal(preview.amount).eq(20)
        preview.organizationMethod.paymentMethodId == f.methodId
        preview.organizationMethod.accountNumber == null
        first.statusId == "PmntDelivered"
        first.acctgTransIds.length > 0
        first.accountingDateText == f.day
        retry.alreadyApplied == true
        retry.refundPaymentId == first.refundPaymentId
        refund.paymentTypeEnumId == "PtRefund"
        refund.refundForPaymentId == first.paymentId
        refund.paymentMethodId == f.methodId
        refund.paymentRefNum == "RFD-1"
        refund.comments == "Return unused cash"
        ec.l10n.format(refund.effectiveDate, "yyyy-MM-dd") == f.day
        applications.length == 1 && toDecimal(applications[0].amountApplied).eq(20)
        reopened.status == "complete"
        reopened.results.refundPaymentId == first.refundPaymentId
        toDecimal(after.refundSummary.completedRefundAmount).eq(20)
        toDecimal(after.refundSummary.refundableAmount).eq(40)
    }
})

feature("the refund cap counts completed and pending refunds and keeps to the unapplied cash", {
    when() {
        const h = helper()
        login(f.users.treasury)
        const paymentId = receipt()
        confirm(review(paymentId, {amount: "15"}))
        // a pending refund, not yet applied, holds its amount
        h.native("create#RefundPayment", {paymentId, amount: "30", statusId: "PmntPromised"})
        const held = summary(paymentId).refundSummary,
            overPreview = h.rejected("preview#PaymentRefund", {
                organizationPartyId: f.org,
                paymentId,
                amount: "16",
                effectiveDate: f.timestamp,
                reason: "Over the cap"
            }),
            overCreate = h.rejected("create#RefundPayment", {paymentId, amount: "16", statusId: "PmntPromised"}),
            finer = h.rejected("preview#PaymentRefund", {
                organizationPartyId: f.org,
                paymentId,
                amount: "0.005",
                effectiveDate: f.timestamp,
                reason: "Finer than the currency"
            })
        return {held, overPreview, overCreate, finer}
    },
    then({held, overPreview, overCreate, finer}) {
        toDecimal(held.completedRefundAmount).eq(15)
        toDecimal(held.pendingRefundAmount).eq(30)
        toDecimal(held.unappliedTotal).eq(45)
        toDecimal(held.refundableAmount).eq(15)
        overPreview.includes("REFUND_AMOUNT_INVALID")
        overCreate.includes("greater than refundable amount")
        finer.includes("REFUND_AMOUNT_INVALID")
    }
})

feature("a promised refund's amount is changed within what is left of its payment, by who may edit payments", {
    when() {
        const h = helper()
        login(f.users.treasury)
        const paymentId = receipt()
        const {paymentId: refundPaymentId} = h.native("create#RefundPayment", {paymentId, amount: "30", statusId: "PmntPromised"})
        h.native("update#Payment", {paymentId: refundPaymentId, amount: "45"})
        return {refund: payment(refundPaymentId), after: summary(paymentId).refundSummary}
    },
    then({refund, after}) {
        toDecimal(refund.amount).eq(45) && refund.statusId == "PmntPromised"
        toDecimal(after.pendingRefundAmount).eq(45)
        toDecimal(after.refundableAmount).eq(15)
    }
})

feature("a review is stale after the refunds change, owned by its user, and refused to receivables users", {
    when() {
        const h = helper()
        login(f.users.treasury)
        const paymentId = receipt(),
            preview = review(paymentId)
        h.native("create#RefundPayment", {paymentId, amount: "5", statusId: "PmntPromised"})
        const stale = h.rejected("refund#ReviewedPayment", {
            previewId: preview.previewId,
            inputHash: preview.inputHash,
            operationKey: h.key("rfd-stale-")
        })
        const current = review(paymentId)
        login(f.users.ar)
        const arSummary = summary(paymentId),
            arPreview = h.rejected("preview#PaymentRefund", {
                organizationPartyId: f.org,
                paymentId,
                amount: "5",
                effectiveDate: f.timestamp,
                reason: "Not mine"
            }),
            arConfirm = h.rejected("refund#ReviewedPayment", {
                previewId: current.previewId,
                inputHash: current.inputHash,
                operationKey: h.key("rfd-ar-")
            })
        return {
            stale,
            arSummary,
            arPreview,
            arConfirm,
            refunds: h.count("mantle.account.payment.Payment", {refundForPaymentId: paymentId})
        }
    },
    then({stale, arSummary, arPreview, arConfirm, refunds}) {
        stale.includes("STALE_PREVIEW")
        arSummary.canRefund == false
        arSummary.reasonCode == "PERMISSION_DENIED"
        arPreview.includes("PERMISSION_DENIED")
        arConfirm.includes("REFUND_PREVIEW_UNAVAILABLE")
        refunds == 1
    }
})

feature("a completed refund keeps its application to the original until the refund itself is voided", {
    when() {
        const h = helper()
        login(f.users.treasury)
        const paymentId = receipt(),
            refunded = confirm(review(paymentId, {amount: "25"})),
            unapplyRefused = h.rejected("unapply#PaymentApplication", {paymentApplicationId: refunded.paymentApplicationId})
        login("john.doe")
        h.call("update#mantle.account.payment.Payment", {paymentId: refunded.refundPaymentId, statusId: "PmntVoid"})
        const application = h.lib.one("mantle.account.payment.PaymentApplication", {
            paymentApplicationId: refunded.paymentApplicationId
        })
        return {unapplyRefused, application, after: summary(paymentId).refundSummary}
    },
    then({unapplyRefused, application, after}) {
        unapplyRefused.includes("REFUND_FUNDING_IMMUTABLE")
        application == null || toDecimal(application.amountApplied ?? 0).eq(0)
        toDecimal(after.completedRefundAmount).eq(0)
        toDecimal(after.refundableAmount).eq(60)
    }
})

// An internal transfer is the organization paying itself: create#RefundPayment refuses to refund it (REFUND_UNAVAILABLE, as
// get#PaymentRefundSummary answers), and makes no payment.
feature("an internal transfer is not refunded", {
    when() {
        const h = helper()
        const transfer = h.call("create#mantle.account.payment.Payment", {
            paymentTypeEnumId: "PtInternalTransfer",
            statusId: "PmntDelivered",
            fromPartyId: f.org,
            toPartyId: f.org,
            paymentMethodId: f.methodId,
            amount: "40",
            amountUomId: "USD",
            effectiveDate: f.timestamp
        }).paymentId
        login(f.users.treasury)
        const refused = h.rejected("create#RefundPayment", {paymentId: transfer, amount: "10", statusId: "PmntPromised"})
        return {refused, refunds: h.count("mantle.account.payment.Payment", {refundForPaymentId: transfer})}
    },
    then({refused, refunds}) {
        refused.includes("REFUND_UNAVAILABLE")
        refunds == 0
    }
})

// Work done in a transaction that then ends for another reason: what it recorded is gone, not what the gateway did.
function undone(work) {
    try {
        ec.transaction.runRequireNew(null, "Spec", () => {
            work()
            throw new Error("ended for another reason")
        })
    } catch (error) {
        ec.message.clearErrors()
        if (!String(error.message).includes("another reason")) throw error
    }
}
const P = "mantle.account.payment.Payment", R = "mantle.account.method.PaymentGatewayResponse", SVC = "mantle.account.PaymentServices."

feature("a gateway refund whose change was rolled back: pressed again, the 6 it gave back are recorded once and never sent again", {
    when() {
        const h = helper(), {lib} = h
        login(f.users.treasury)
        const received = (paymentGatewayConfigId, extra = {}) => {
            const paymentId = receipt()
            lib.find(P, {paymentId}).updateAll({paymentGatewayConfigId, ...extra})
            return paymentId
        }
        const refund = paymentId => call(SVC + "refund#SinglePayment", {paymentId, amount: "6"})
        const now = paymentId => {
            const {completedRefundAmount, pendingRefundAmount, refundableAmount} = summary(paymentId).refundSummary
            return [
                [completedRefundAmount, pendingRefundAmount, refundableAmount].map(amount => toDecimal(amount).toNumber()).join(" "),
                lib.rows(P, {refundForPaymentId: paymentId}).map(row => row.statusId),
                lib.rows(R, {paymentId, paymentOperationEnumId: "PgoRefund"}).map(row => row.reasonCode + " " + !!row.refundPaymentId)
            ]
        }
        // the gateway answered: the next press is answered with it, for the same amount only
        const answered = received("ACCT_RFD_GW")
        undone(() => refund(answered))
        const kept = now(answered)
        const again = refund(answered)
        const taken = now(answered)
        refund(answered)
        const second = now(answered)[0]
        // an order's refund, whose own refund payment went with the change
        const {orderId} = h.call("create#mantle.order.OrderHeader", {orderName: "Refund", currencyUomId: "USD"})
        const ordered = received("ACCT_RFD_GW", {orderId})
        const orderRefund = () =>
            call(SVC + "refund#OrderPayment", {paymentId: ordered, amount: "6", reason: "Less to ship", operationKey: "rfd-order-1"})
        undone(orderRefund)
        const orderAgain = orderRefund()
        // the answer was lost too: it counts, stops another, and the lookup finds it
        const lost = received("ACCT_RFD_LOST", {orderId})
        undone(() => refund(lost))
        const lostNow = now(lost)
        const refused = h.rejected("refund#OrderPayment", {paymentId: lost, amount: "5", reason: "More", operationKey: "rfd-order-2"})
        const blocked = refund(lost).reasonCode
        const unknown = now(lost)
        call(SVC + "lookup#PaymentGatewayDetails", {organizationPartyId: f.org, paymentId: lost})
        const found = now(lost)
        // the same for a refund with a payment of its own, looked up on it
        const own = received("ACCT_RFD_LOST")
        const {paymentId: refundPaymentId} = h.native("create#RefundPayment", {paymentId: own, amount: "6", statusId: "PmntPromised"})
        undone(() => call(SVC + "refund#SinglePayment", {paymentId: own, refundPaymentId}))
        const ownActions = call(SVC + "get#PaymentGatewayActions", {organizationPartyId: f.org, paymentId: refundPaymentId}).actionList
        call(SVC + "lookup#PaymentGatewayDetails", {organizationPartyId: f.org, paymentId: refundPaymentId})
        // the same where a person says what the gateway did
        const asked = received("ACCT_RFD_ASK")
        undone(() => refund(asked))
        const {openOperation, actionList} = call(SVC + "get#PaymentGatewayActions", {organizationPartyId: f.org, paymentId: asked})
        const outcome = {organizationPartyId: f.org, paymentId: asked, sentDate: openOperation.sentDate, outcome: "done",
            reason: "Seen at the gateway"}
        const nameless = h.rejected(SVC + "record#PaymentGatewayOutcome", outcome)
        call(SVC + "record#PaymentGatewayOutcome", {...outcome, referenceNum: "SEEN-1"})
        return {kept, again: !!again.refundPaymentId, taken, second, orderAgain: [orderAgain.resultCode, now(ordered)], lostNow, refused, blocked,
            nameless, unknown, found, own: [Array.from(ownActions), now(own)], actionList: Array.from(actionList), asked: now(asked)}
    },
    then(r) {
        const done = reason => ["6 0 54", ["PmntDelivered"], [reason + " true"]]
        r.kept == ["0 6 54", [], []]
        r.again
        r.taken == done("ANSWER_KEPT")
        r.second == "12 0 48"
        r.orderAgain == ["REFUNDED", done("ANSWER_KEPT")]
        r.nameless.includes("GATEWAY_REFERENCE_REQUIRED")
        r.lostNow == ["0 6 54", [], []]
        r.refused.includes("GATEWAY_OUTCOME_UNKNOWN")
        r.blocked == "GATEWAY_OUTCOME_UNKNOWN"
        r.unknown == ["0 6 54", ["PmntPromised"], ["ANSWER_LOST true"]]
        r.found == done("ANSWER_LOST")
        r.own == [["lookup"], done("ANSWER_LOST")]
        r.actionList == ["record"]
        r.asked == done("ANSWER_LOST")
    }
})
