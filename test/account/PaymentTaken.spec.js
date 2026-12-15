// The posting guard and a gateway's money: a book day that would refuse the posting is found before the gateway is asked, and money
// already taken is recorded, its refused posting held in the error journal. An ordinary delivery stays under the guard.
const helper = () => ec.resource.script("component://mr-mantle/test/account/AccountingSettlementFixtures.js")
const service = "mantle.account.PaymentServices.", tests = "mantle.account.PaymentTestServices."
const P = "mantle.account.payment.Payment", T = "mantle.ledger.transaction.AcctgTrans"
const call = (name, p) => helper().call(name, p)
const rejected = (name, p) => helper().rejected(name, p)
const one = (entity, key) => helper().lib.one(entity, key)
const rows = (entity, key) => helper().lib.rows(entity, key)
let f, closedDate, month
const admin = () => {
    login("john.doe")
    ec.artifactExecution.disableAuthz()
}
// A gateway's notification and a job run with no user.
const nobody = () => {
    ec.user.logoutUser()
    ec.artifactExecution.disableAuthz()
}
const close = isClosed => call("update#mantle.party.time.TimePeriod", {timePeriodId: month, isClosed})
spec({
    setupSpec() {
        admin()
        f = helper().fixtures("PAY_TAKEN")
        for (const [kind, answer] of [["NONE", "none"], ["OK", "alwaysApprove"]])
            call("create#mantle.account.method.PaymentGatewayConfig", {paymentGatewayConfigId: "TAKEN_" + kind, paymentGatewayTypeEnumId: "PgtTest",
                description: "Taken " + kind, authorizeServiceName: tests + answer + "#PaymentAuthorization",
                captureServiceName: tests + answer + "#PaymentCapture", refundServiceName: tests + answer + "#PaymentRefund",
                detailsServiceName: kind === "OK" ? tests + "alwaysApprove#PaymentDetails" : null})
        closedDate = new Date(Number(f.timestamp) - 40 * 86400000)
        month = Array.from(call("mantle.ledger.LedgerServices.get#OrganizationFiscalTimePeriods", {organizationPartyId: f.org,
            filterDate: closedDate}).timePeriodList).find(row => row.timePeriodTypeId === "FiscalMonth").timePeriodId
    },
    setup() {
        admin()
        close("Y")
    },
    cleanup() {
        admin()
        close("N")
    },
    cleanupSpec() {
        if (f) helper().base.cleanupLocks(f.org)
    }
})
const sources = () => ["receivable", "payable"].map(direction => ({direction, invoiceId: helper().invoice(f, "40", direction)}))
function payment({direction, invoiceId}, kind, extra = {}) {
    return helper().payment(f, "40", direction, {forInvoiceId: invoiceId, paymentInstrumentEnumId: "PiAch", statusId: "PmntAuthorized",
        paymentRefNum: "REF", paymentGatewayConfigId: "TAKEN_" + kind, effectiveDate: closedDate, ...extra})
}
const applied = paymentId => rows(P + "Application", {paymentId}).filter(row => !toDecimal(row.amountApplied ?? 0).isZero()).length
const cash = paymentId => rows(T, {paymentId}).filter(tx => !tx.paymentApplicationId || !tx.acctgTransTypeEnumId.endsWith("Ap"))

feature("a payment dated in a closed month or under a posting lock is refused before its gateway is asked", {
    when() {
        const refusals = sources().flatMap(source => {
            const paymentId = payment(source, "NONE")
            return [rejected(service + "capture#SinglePayment", {paymentId}),
                rejected(service + "preview#PaymentGatewayAction", {organizationPartyId: f.org, paymentId, action: "capture", reason: "Due"})]
        })
        // a refund posts now, under a lock through today
        const refundable = helper().payment(f, "40", "receivable", {paymentGatewayConfigId: "TAKEN_NONE", paymentInstrumentEnumId: "PiAch"})
        const today = payment(sources()[0], "NONE", {effectiveDate: f.timestamp})
        call("create#mantle.ledger.config.AccountingLock", {accountingLockId: "PAY_TAKEN_LOCK", organizationPartyId: f.org, lockScope: "all",
            lockThroughDate: f.day, isHard: "Y", changeReason: "Audit"})
        const locked = [rejected(service + "capture#SinglePayment", {paymentId: today}),
            rejected(service + "refund#SinglePayment", {paymentId: refundable, amount: "10"})]
        one("mantle.ledger.config.AccountingLock", {accountingLockId: "PAY_TAKEN_LOCK"}).delete()
        return {refusals, locked}
    },
    then({refusals, locked}) {
        refusals.length == 4 && refusals.every(text => text.includes("PERIOD_CLOSED"))
        locked.every(text => text.includes("HARD_LOCK"))
    }
})

feature("money a gateway took in a closed month is delivered, its posting held in the error journal until finance posts and applies it", {
    when() {
        const taken = sources().map((source, index) => {
            const paymentId = payment(source, "OK")
            // by a user, and by none
            if (index) nobody()
            call(service + "record#PaymentAuthorized", {paymentId, captured: true, referenceNum: "REF"})
            admin()
            return {...source, paymentId, statusId: one(P, {paymentId}).statusId, applied: applied(paymentId), cash: cash(paymentId)}
        })
        const warnings = ec.message.getMessagesString()
        close("N")
        const after = taken.map(({paymentId, invoiceId, cash: [tx]}) => {
            call("mantle.ledger.LedgerServices.post#AcctgTrans", {acctgTransId: tx.acctgTransId})
            call(service + "apply#InvoicePayment", {paymentId, invoiceId})
            return {isPosted: one(T, {acctgTransId: tx.acctgTransId}).isPosted, applied: applied(paymentId)}
        })
        return {taken, warnings, after}
    },
    then({taken, warnings, after}) {
        taken.every(row => row.statusId == "PmntDelivered" && row.applied == 0 && row.cash.length == 1)
        taken.every(({cash: [tx]}) => tx.isPosted != "Y" && tx.glJournalId != null && tx.postingFailureCode == "PERIOD_CLOSED")
        warnings.includes("PAYMENT_UNPOSTED")
        after.every(row => row.isPosted == "Y" && row.applied == 1)
    }
})

feature("a notification with no user records, posts and applies a customer's payment, and nothing but that payment", {
    when() {
        const [source, other] = [sources()[0], sources()[0]]
        const paymentId = payment(source, "OK", {effectiveDate: f.timestamp}), second = payment(other, "OK", {effectiveDate: f.timestamp})
        call("create#mantle.account.method.PaymentGatewayResponse", {paymentId, paymentGatewayConfigId: "TAKEN_OK",
            paymentOperationEnumId: "PgoCapture", amount: "40", amountUomId: "USD", resultSuccess: "Y", transactionDate: f.timestamp})
        nobody()
        const ordinary = rejected("update#" + P, {paymentId, statusId: "PmntDelivered"})
        call(service + "get#SinglePaymentGatewayDetails", {paymentId})
        // while one payment is recorded as taken, another's posting keeps its check
        const shared = ec.context.sharedMap
        shared.PaymentMoneyTaken = paymentId
        let beside
        try {
            beside = rejected("update#" + P, {paymentId: second, statusId: "PmntDelivered"})
        } finally {
            delete shared.PaymentMoneyTaken
        }
        admin()
        return {ordinary, beside, statusId: one(P, {paymentId}).statusId, posted: cash(paymentId).every(tx => tx.isPosted === "Y"),
            applied: applied(paymentId), paid: one("mantle.account.invoice.InvoiceOrganization",
                {invoiceId: source.invoiceId, organizationPartyId: f.org, direction: "receivable"}).statusId}
    },
    then({ordinary, beside, statusId, posted, applied, paid}) {
        ordinary.includes("Posting organization is not available") && beside.includes("Posting organization is not available")
        statusId == "PmntDelivered" && posted && applied == 1 && paid == "InvoicePmtRecvd"
    }
})

feature("an order's payment is not charged for an issued invoice by a call with no user, whose application could not post", {
    when() {
        const {orderId, orderPartSeqId} = call("mantle.order.OrderServices.create#Order", {vendorPartyId: f.org, customerPartyId: f.customer,
            currencyUomId: "USD"})
        const source = sources()[0]
        // for the order, so it names no invoice: it is applied after its delivery, not with it
        const paymentId = payment(source, "OK", {forInvoiceId: null, orderId, orderPartSeqId, effectiveDate: f.timestamp})
        const apply = {orderId, orderPartSeqId, invoiceId: source.invoiceId}
        const asked = () => rows("mantle.account.method.PaymentGatewayResponse", {paymentId}).length
        nobody()
        const refused = rejected(service + "apply#OrderPaymentsToInvoice", apply)
        admin()
        const before = {statusId: one(P, {paymentId}).statusId, asked: asked(), applied: applied(paymentId)}
        call(service + "apply#OrderPaymentsToInvoice", apply)
        return {refused, before, after: {statusId: one(P, {paymentId}).statusId, applied: applied(paymentId)}}
    },
    then({refused, before, after}) {
        refused.includes("ORGANIZATION_DENIED")
        before.statusId == "PmntAuthorized" && before.asked == 0 && before.applied == 0
        after.statusId == "PmntDelivered" && after.applied == 1
    }
})

feature("an ordinary delivery into a closed month is refused", {
    when() {
        const paymentId = payment(sources()[0], "OK", {paymentGatewayConfigId: null, statusId: "PmntPromised"})
        return {refused: rejected(service + "update#Payment", {paymentId, statusId: "PmntDelivered"}), statusId: one(P, {paymentId}).statusId}
    },
    then({refused, statusId}) {
        refused.includes("PERIOD_CLOSED") && statusId == "PmntPromised"
    }
})
