// The day chosen for a payment, its settlement, refund, transfer, confirmation or deposit is a day of the organization, whatever
// the user's zone. The organization is in Honolulu and the user east of it, so the start of the user's day is the day before there.
const transfers = () => ec.resource.script("component://mr-mantle/test/account/AccountingInternalTransferFixtures.js")
const life = () => transfers().lifecycle
const entityLib = () => ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
let f, day, laterDay, earlier
// A receipt and an open invoice of three days before the chosen day
const receipt = (amount = "10") => life().settlement.payment(f, amount, "receivable", {effectiveDate: earlier, toPaymentMethodId: f.methodId})
const invoice = (amount = "10") =>
    life().settlement.invoice(f, amount, "receivable", {invoiceDate: earlier, accountingDate: entityLib().bookDay(null, earlier, f.org)})
const payment = paymentId => life().lib.one("mantle.account.payment.Payment", {paymentId})
const dayOf = stamp => entityLib().bookDay(null, stamp, f.org)
spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        f = transfers().fixtures("PAY_DAYS")
        life().call("store#mantle.party.PartySetting", {
            partyId: f.org, partySettingTypeId: "OrganizationTimeZone", settingValue: "Pacific/Honolulu"
        })
        day = entityLib().addDays(f.day, -5)
        laterDay = entityLib().addDays(day, 1)
        earlier = new Date(Number(f.timestamp) - 8 * 86400000)
    },
    setup() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
    }
})
feature("a payment is drafted, edited, delivered and confirmed on the days chosen", {
    when() {
        const h = life()
        const {paymentId, accountingDateText} = h.native("create#PaymentDraft", h.request(f, {effectiveDate: day}))
        // the form sends back the day it shows
        const shown = h.detail(f, paymentId)
        const edited = h.native("store#PaymentDraft", h.request(f, {
            paymentId, sourceVersion: shown.sourceVersion, effectiveDate: shown.payment.effectiveDateValue, amount: "75"
        })).accountingDateText
        h.confirm(h.preview(f, paymentId, "deliver", {settlementDate: null}))
        const review = h.preview(f, paymentId, "confirm", {settlementDate: laterDay})
        h.confirm(review)
        const {settlementDate} = payment(paymentId)
        return {created: accountingDateText, edited, settled: dayOf(settlementDate),
            posted: [...new Set(h.lib.rows("mantle.ledger.transaction.AcctgTrans", {paymentId}).map(tx => dayOf(tx.transactionDate)))].join()}
    },
    then({created, edited, settled, posted}) {
        created === day && edited === day
        posted === day && settled === laterDay
    }
})
feature("receipts are applied, by choice and automatically, and refunded on the day chosen", {
    when() {
        const h = life(), {settlement} = h
        const source = receipt(), target = invoice()
        const reviewed = settlement.review(
            f, [{sourceKey: settlement.key("payment", source), targetKey: settlement.key("invoice", target), amount: "10"}], [], "receivable",
            {effectiveDate: day, asOfDate: day}
        )
        settlement.confirm(reviewed)
        const [application] = h.lib.rows("mantle.account.payment.PaymentApplication", {paymentId: source})
        const auto = receipt()
        invoice()
        const automatic = h.native("preview#PaymentAutoApplication", {
            organizationPartyId: f.org, paymentId: auto, effectiveDate: day,
            sourceVersion: h.native("find#OpenItems", {...settlement.scope(f), selectedKeyList: [settlement.key("payment", auto)]})
                .sourceVersions[settlement.key("payment", auto)]
        })
        const refund = h.native("preview#PaymentRefund", {
            organizationPartyId: f.org, paymentId: receipt(), amount: "5", effectiveDate: day, reason: "Returned", referenceNumber: "DAY-1"
        })
        return {reviewed: reviewed.accountingDateText, through: reviewed.selectionThroughDateText, automatic: automatic.accountingDateText,
            applied: entityLib().bookDay(application.accountingDate, application.appliedDate, f.org), refunded: refund.accountingDateText}
    },
    then({reviewed, through, automatic, applied, refunded}) {
        reviewed === day && through === day && applied === day
        automatic === day
        refunded === day
    }
})
feature("a transfer and a deposit are of the day chosen, and the methods offered are those of that day", {
    when() {
        const h = life()
        const review = transfers().preview(f, {effectiveDate: day})
        const {paymentId} = transfers().confirm(review, "pay-days-transfer")
        const {paymentDepositId} = h.native("create#DepositSlip", {
            paymentMethodId: f.methodId, paymentIdList: [receipt()], depositDate: day, operationKey: "pay-days-deposit"
        })
        // a method that ended as the chosen day began
        h.lib.one("mantle.account.method.PaymentMethod", {paymentMethodId: f.toMethodId})
            .set("thruDate", entityLib().dayStartOf(day, f.org)).update()
        const offered = effectiveDate => h.native("find#InternalTransferMethods", {
            organizationPartyId: f.org, currencyUomId: "USD", effectiveDate, selectedIdList: [f.toMethodId]
        }).selectedRows.length
        return {previewed: review.accountingDateText, transferred: dayOf(payment(paymentId).effectiveDate),
            deposited: dayOf(h.lib.one("mantle.account.payment.PaymentDeposit", {paymentDepositId}).depositDate),
            before: offered(entityLib().addDays(day, -1)), on: offered(day)}
    },
    then({previewed, transferred, deposited, before, on}) {
        previewed === day && transferred === day && deposited === day
        before === 1 && on === 0
    }
})
feature("a refund that waited for a second person is delivered on the day chosen", {
    when() {
        const h = life()
        const approver = h.settlement.user(f, "APPROVER", ["PAYMENT_VIEW", "PAYMENT_RUN_APPROVE"])
        const limit = paymentApprovalAmount => h.call("mantle.ledger.LedgerServices.store#OrganizationSwitches", {
            organizationPartyId: f.org, settings: {paymentApprovalAmount}, changeReason: "Spec amount"
        })
        limit("1")
        login(f.users.treasury)
        const review = h.native("preview#PaymentRefund", {
            organizationPartyId: f.org, paymentId: receipt(), amount: "5", effectiveDate: day, reason: "Returned", referenceNumber: "DAY-2"
        })
        const {refundPaymentId} = h.native("refund#ReviewedPayment", {
            previewId: review.previewId, inputHash: review.inputHash, operationKey: "pay-days-refund"
        })
        login(approver)
        const {approvalVersion} = h.detail(f, refundPaymentId).paymentApproval
        h.native("approve#Payment", {organizationPartyId: f.org, paymentId: refundPaymentId, approvalVersion})
        login(f.users.treasury)
        h.native("deliver#RefundPayment", {
            organizationPartyId: f.org, paymentId: refundPaymentId, effectiveDate: laterDay,
            sourceVersion: h.detail(f, refundPaymentId).sourceVersion
        })
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        limit("0")
        const {statusId, effectiveDate} = payment(refundPaymentId)
        return {statusId, delivered: dayOf(effectiveDate)}
    },
    then({statusId, delivered}) {
        statusId === "PmntDelivered" && delivered === laterDay
    }
})
feature("a day that does not exist is refused, and a time is the day it is in the organization", {
    when() {
        const h = life()
        const time = entityLib().dayStartOf(laterDay, f.org)
        const created = effectiveDate => h.native("create#PaymentDraft", h.request(f, {effectiveDate})).accountingDateText
        // an emptied date field is now where the service has a default, and refused where the date is required
        const deposit = h.native("create#DepositSlip", {
            paymentMethodId: f.methodId, paymentIdList: [receipt()], depositDate: "", operationKey: "pay-days-empty"
        })
        const fees = h.native("find#InternalTransferFeeAccounts", {organizationPartyId: f.org, effectiveDate: "", selectedIdList: [f.feeAccountId]})
        return {deposited: dayOf(h.lib.one("mantle.account.payment.PaymentDeposit", {paymentDepositId: deposit.paymentDepositId}).depositDate),
            today: entityLib().todayOf(f.org), fees: fees.selectedRows.length,
            empty: ["create#PaymentDraft", "preview#InternalTransfer"].map(name =>
                h.rejected(name, (name.endsWith("Draft") ? h : transfers()).request(f, {effectiveDate: ""}))),
            none: h.rejected("create#PaymentDraft", h.request(f, {effectiveDate: "2026-02-31"})),
            noTransfer: h.rejected("preview#InternalTransfer", transfers().request(f, {effectiveDate: "2026-02-31"})),
            last: created(new Date(Number(time) - 1)), first: created(Number(time)), text: created(ec.l10n.format(time, "yyyy-MM-dd HH:mm:ss"))}
    },
    then({none, noTransfer, last, first, text, deposited, today, fees, empty}) {
        deposited === today && fees === 1
        empty.every(refused => refused)
        none.includes("DATE_INVALID") && noTransfer.includes("DATE_INVALID")
        last === day && first === laterDay && text === laterDay
    }
})
