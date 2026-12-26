// The approval of a second person for a single outgoing payment above the organization's amount
// (AccountingPolicy.paymentApprovalAmount, PaymentApprovals.js): off until an amount is set, asked and given on the payment as it
// is, ended by a change of what it is of, for a refund too.
// Run: ./moq test mr-mantle --spec AccountingPaymentApprovals
const helper = () => ec.resource.script("component://mr-mantle/test/account/AccountingPaymentLifecycleFixtures.js")
let f, approver, second
spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        f = helper().fixtures("ACCT_PAPR")
        approver = helper().settlement.user(f, "PAYAPPROVE", ["ACCOUNTING_VIEW", "PAYMENT_RUN_APPROVE"])
        // one who makes payments and may approve those of others
        second = helper().settlement.user(f, "PAYBOTH", ["ACCOUNTING_VIEW", "PAYMENT_VIEW", "PAYMENT_EDIT", "PAYMENT_RUN_APPROVE"])
        ec.resource
            .script("component://mr-mantle/test/ServiceGrants.js")
            .services(second, ["create#PaymentDraft", "store#PaymentDraft"].map(name => "mantle.account.PaymentServices." + name))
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

// the amount above which a payment of the organization needs a second person, set by an administrator
function limit(paymentApprovalAmount) {
    const username = ec.user.username
    login("john.doe")
    helper().call("mantle.ledger.LedgerServices.store#OrganizationSwitches", {
        organizationPartyId: f.org,
        settings: {paymentApprovalAmount},
        changeReason: "Spec amount"
    })
    login(username)
}
const outgoing = amount => helper().draft(f, {cashDirection: "outgoing", amount})
const view = paymentId => helper().detail(f, paymentId)
const deliver = paymentId => helper().confirm(helper().preview(f, paymentId, "deliver"))
const approval = (paymentId, extra = {}) => ({
    organizationPartyId: f.org,
    paymentId,
    approvalVersion: view(paymentId).paymentApproval?.approvalVersion,
    ...extra
})
const payment = paymentId => helper().lib.one("mantle.account.payment.Payment", {paymentId})

feature("a payment above the amount is delivered once a payment approver who did not make it approved it", {
    when() {
        const h = helper()
        login(f.users.treasury)
        const before = outgoing("80"),
            off = view(before)
        limit("50")
        const within = outgoing("50")
        deliver(within)
        const received = h.delivered(f, {amount: "80"})
        const paymentId = outgoing("80"),
            waiting = view(paymentId),
            early = h.rejected("preview#PaymentState", {
                organizationPartyId: f.org,
                paymentId,
                action: "deliver",
                sourceVersion: waiting.sourceVersion,
                referenceNumber: "PAPR-1",
                reason: "Supplier paid"
            })
        const asked = h.native("request#PaymentApproval", {organizationPartyId: f.org, paymentId, comments: "Due today"}),
            byMaker = h.rejected("approve#Payment", approval(paymentId))
        login(approver)
        const toApprove = view(paymentId).paymentApproval,
            notices = h.lib.rows("moqui.security.user.NotificationMessage", {topic: "PaymentApproval", recordId: paymentId}),
            approved = h.native("approve#Payment", approval(paymentId))
        login(f.users.treasury)
        const ready = view(paymentId)
        deliver(paymentId)
        return {off, within, received, waiting, early, asked, byMaker, toApprove, notices, approved, ready, after: view(paymentId), paymentId}
    },
    then({off, within, received, waiting, early, asked, byMaker, toApprove, notices, approved, ready, after, paymentId}) {
        off.paymentApproval == null && off.capabilities.canDeliver == true
        payment(within).statusId == "PmntDelivered" && payment(received).statusId == "PmntDelivered"
        waiting.capabilities.canDeliver == false && waiting.paymentApproval.waiting == true
        waiting.paymentApproval.canAsk == true && waiting.paymentApproval.canApprove == false
        early.includes("APPROVAL_REQUIRED")
        asked.approvalId != null && asked.statusId == "ApvPending" && asked.notifiedCount >= 1
        byMaker.includes("PERMISSION_DENIED")
        toApprove.asked == true && toApprove.canApprove == true && toApprove.canAsk == false
        notices.length == 1
        approved.complete == true && approved.isSelfApproved == "N"
        ready.capabilities.canDeliver == true && ready.paymentApproval.text.startsWith("Approved by")
        after.payment.statusId == "PmntDelivered" && after.paymentApproval.waiting == false
    }
})

feature("who made or changed a payment does not approve it, and a change of it or of its method ends the approval", {
    when() {
        const h = helper()
        limit("50")
        login(second)
        const paymentId = outgoing("90"),
            own = view(paymentId).paymentApproval,
            byMaker = h.rejected("approve#Payment", approval(paymentId))
        login(approver)
        h.native("approve#Payment", approval(paymentId))
        login(second)
        const approved = view(paymentId)
        h.native("store#PaymentDraft", h.request(f, {
            paymentId,
            cashDirection: "outgoing",
            sourceVersion: approved.sourceVersion,
            amount: "95"
        }))
        const changed = view(paymentId)
        // a raised amount that covers the payment lets it go on
        limit("100")
        const covered = view(paymentId)
        limit("50")
        login(approver)
        h.native("approve#Payment", approval(paymentId))
        const again = view(paymentId).paymentApproval
        login("john.doe")
        h.call("update#mantle.account.method.PaymentMethod", {paymentMethodId: f.methodId, currencyUomId: "EUR"})
        const method = view(paymentId).paymentApproval
        h.call("update#mantle.account.method.PaymentMethod", {paymentMethodId: f.methodId, currencyUomId: "USD"})
        return {own, byMaker, approved: approved.paymentApproval, changed: changed.paymentApproval, covered, again, method}
    },
    then({own, byMaker, approved, changed, covered, again, method}) {
        own.canApprove == false && byMaker.includes("SELF_APPROVAL_DENIED")
        approved.waiting == false
        changed.waiting == true && changed.canApprove == false
        covered.paymentApproval == null || covered.paymentApproval.waiting == false
        covered.capabilities.canDeliver == true
        again.waiting == false
        method.waiting == true
    }
})

feature("a refund above the amount waits promised and is delivered and applied once it is approved", {
    when() {
        const h = helper()
        limit("50")
        login(f.users.treasury)
        const paymentId = h.delivered(f, {amount: "70"}),
            review = h.native("preview#PaymentRefund", {
                organizationPartyId: f.org,
                paymentId,
                amount: "70",
                effectiveDate: f.timestamp,
                reason: "Paid twice",
                referenceNumber: "PAPR-R1"
            }),
            refund = h.native("refund#ReviewedPayment", {
                previewId: review.previewId,
                inputHash: review.inputHash,
                operationKey: h.key("papr-")
            }),
            refundPaymentId = refund.refundPaymentId,
            waiting = view(refundPaymentId).paymentApproval
        login(approver)
        h.native("approve#Payment", approval(refundPaymentId))
        login(f.users.treasury)
        const ready = view(refundPaymentId)
        const delivered = h.native("deliver#RefundPayment", {
            organizationPartyId: f.org,
            paymentId: refundPaymentId,
            sourceVersion: ready.sourceVersion
        })
        return {refund, waiting, ready: ready.paymentApproval, delivered, original: view(paymentId), row: payment(refundPaymentId)}
    },
    then({refund, waiting, ready, delivered, original, row}) {
        refund.statusId == "PmntPromised" && refund.reasonCode == "REFUND_AWAITING_APPROVAL"
        waiting.waiting == true && waiting.asked == true && waiting.canDeliverRefund == false
        ready.canDeliverRefund == true
        delivered.statusId == "PmntDelivered" && row.statusId == "PmntDelivered"
        toDecimal(original.totals.unappliedTotal).isZero()
    }
})

feature("a refund that its gateway made is the gateway's, as the payment it gives back is", {
    when() {
        const h = helper(),
            sent = paymentId => ec.resource.script("component://mr-mantle/service/mantle/account/GatewaySends.js").everSent(paymentId)
        limit(null)
        login(f.users.treasury)
        const paymentId = h.delivered(f, {amount: "40"}),
            refundPaymentId = h.delivered(f, {cashDirection: "outgoing", amount: "40"}),
            byHand = [sent(paymentId), sent(refundPaymentId)]
        login("john.doe")
        h.lib.call("create#mantle.account.method.PaymentGatewayResponse", {
            paymentOperationEnumId: "PgoRefund",
            paymentId,
            refundPaymentId,
            amount: "40",
            amountUomId: "USD",
            resultSuccess: "Y",
            transactionDate: ec.user.nowTimestamp
        })
        return {byHand, atGateway: [sent(paymentId), sent(refundPaymentId)]}
    },
    then({byHand, atGateway}) {
        byHand == [false, false]
        atGateway == [true, true]
    }
})
