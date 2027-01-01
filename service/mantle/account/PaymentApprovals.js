// A second person for a single outgoing payment above an amount: AccountingPolicy.paymentApprovalAmount of the organization that
// pays, in its base currency (none: off, no payment needs one; 0: every one does). Such a payment is delivered once a payment
// approver who neither made nor changed it approved it as it is (kind AakPayment on the one approval model, its hook
// InvoiceApprovalServices answer#ApprovalKind, asked and decided as a payment run's: InvoiceApprovals.js). One place refuses the
// delivery, the SecondPersonForPayment rule on update#Payment (AccountingPayment.secas.xml), whoever delivers it and by whatever
// service, a system administrator too; the services beside it (a check's number, a check's print, the ACH file, a refund) ask
// first, to refuse early or to leave the payment promised and ask for its approval.
//
// The amount is compared at today's rate; with no rate the payment needs the approval. Raising or clearing the amount lets a waiting
// payment go on only when the new amount covers it; an approval given holds whatever the amount becomes. The approval is of the
// amount, currency, type, parties, instrument and the two methods as they are: a change of any ends it (version), as does taking a
// delivered payment back. Who made or changed the payment is read from its audit log.
//
// Not held to the amount (leftOut), as what moves the money was approved, stays with the organizations or has moved already: a
// payment run's payment while it pays what the run was approved for (byRun), payroll's of a pay period's own services, a transfer
// between the organization's own accounts, a settlement between two organizations, a credit to a balance the organization keeps for
// the payee, a payment recorded from a bank's line and one a gateway has made (a refund to the method the money came from). A
// transfer's fee is held to it: one above the amount is no part of the transfer (requireFeeWithin). Payments each within the amount
// are not added up.
// hemp: mr-mantle:process/ApprovePayment
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const policy = ec.resource.script("component://mr-mantle/service/mantle/ledger/AccountingPolicy.js")
const {one, rows, call, denied} = lib
const {statusText} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const P = "mantle.account.payment.Payment"
const KIND = "AakPayment"
const APPROVAL = "mantle.approval.Approval"
const PERMISSION = "PAYMENT_RUN_APPROVE"
const open = ["PmntProposed", "PmntPromised", "PmntAuthorized"]
const delivered = ["PmntDelivered", "PmntConfirmed"]
// what an approval is of, and whose change makes a user one of the payment's authors
const approvedFields = [
    "amount",
    "amountUomId",
    "paymentTypeEnumId",
    "fromPartyId",
    "toPartyId",
    "paymentInstrumentEnumId",
    "paymentMethodId",
    "toPaymentMethodId"
]
const engine = () => ec.resource.script("component://mr-mantle/service/mantle/approval/Approvals.js")
const approvals = () => ec.resource.script("component://mr-mantle/service/mantle/account/InvoiceApprovals.js")
const workflow = () => ec.resource.script("component://mr-mantle/service/mantle/account/PaymentWorkflow.js")
const internal = partyId => !!partyId && !!one("mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"})
// the stored row of a payment given by its id or as another read of it (a book's projection)
const paymentOf = payment => {
    const paymentId = typeof payment === "string" ? payment : payment?.paymentId
    return paymentId ? one(P, {paymentId}) : null
}
// Whether a service with this name, or name prefix, runs or is beneath the running one.
const beneath = prefix =>
    Array.from(ec.artifactExecution.getStackArray() || []).some(
        frame => frame.typeEnumId === "AT_SERVICE" && String(frame.name).startsWith(prefix)
    )

// ===== which payments =====
// The organization whose money a payment takes out, or null (money received).
const payerOf = payment =>
    ec.resource
        .script("component://mr-mantle/service/mantle/account/PaymentOrganizations.js")
        .forPayment(payment.paymentId)
        .find(row => row.legRole === "outgoing")?.organizationPartyId || null
// Whether a payment is one its payment run was approved for: to the supplier and into the bank account of every bill it pays (a check
// run's have none), in the run's currency and for no more than the bills' amounts. One changed since, as when its bank file was
// cancelled and it is open again, is held to the amount as any other.
function byRun(payment) {
    const items = rows("mantle.account.payment.PaymentRunItem", {paymentId: payment.paymentId})
    const run = items.length && one("mantle.account.payment.PaymentRun", {paymentRunId: items[0].paymentRunId})
    const paid = items.reduce((sum, row) => sum.add(row.paymentAmount ?? 0), toDecimal(0))
    return (
        !!run &&
        items.every(
            row =>
                row.supplierPartyId === payment.toPartyId &&
                (row.toPaymentMethodId || null) === (payment.toPaymentMethodId || null)
        ) &&
        run.currencyUomId === payment.amountUomId &&
        toDecimal(payment.amount).compare(paid) <= 0
    )
}
function leftOut(payment, organizationPartyId) {
    const {paymentId, fromPartyId, toPartyId} = payment
    if (fromPartyId === toPartyId) return true
    if (payment.paymentTypeEnumId === "PtOrgSettlement" && internal(toPartyId)) return true
    if (byRun(payment)) return true
    if (payment.paymentInstrumentEnumId === "PiFinancialAccount" && payment.finAccountId) {
        const account = one("mantle.account.financial.FinancialAccount", {finAccountId: payment.finAccountId})
        if (account?.organizationPartyId === organizationPartyId && account.ownerPartyId === toPartyId) return true
    }
    if (ec.context.sharedMap[ec.resource.script("component://mr-mantle/service/mantle/ledger/PostingGuard.js").TAKEN_PAYMENT] === paymentId)
        return true
    if (beneath("mantle.account.ReconciliationServices.create#TransPayment")) return true
    return (
        beneath("mantle.humanres.PayrollServices.") &&
        ec.resource.script("component://mr-mantle/service/mantle/account/PayrollOrigin.js").isPayrollPayment(payment)
    )
}
// An amount in the organization's base currency at today's rate, or null with no rate.
function inBase(payment, organizationPartyId) {
    const base = policy.preference(organizationPartyId).baseCurrencyUomId
    const amount = toDecimal(payment.amount)
    if (!payment.amountUomId || payment.amountUomId === base) return amount
    const found = ec.resource
        .script("component://mr-mantle/service/mantle/ledger/Currencies.js")
        .rateOn(payment.amountUomId, base, policy.todayOf(organizationPartyId))
    return found ? amount.multiply(toDecimal(found.rate)) : null
}
// What an organization asks for a payment of this amount and currency ({organizationPartyId, limit}), or null: it is within the amount.
function above(payment, organizationPartyId) {
    const limit = organizationPartyId ? policy.accountingPolicy(organizationPartyId).paymentApprovalAmount : null
    if (limit == null) return null
    const amount = inBase(payment, organizationPartyId)
    return amount && amount.compare(toDecimal(limit)) <= 0 ? null : {organizationPartyId, limit: toDecimal(limit)}
}
// What asks for the approval of a payment ({organizationPartyId, limit}), or null: nothing does.
function requirement(payment) {
    if (!payment || payment.amount == null || toDecimal(payment.amount).compare(0) <= 0) return null
    const organizationPartyId = payerOf(payment)
    const need = above(payment, organizationPartyId)
    return need && !leftOut(payment, organizationPartyId) ? need : null
}
const approvedNow = (payment, need) => engine().holds(KIND, payment.paymentId, need.organizationPartyId).holds
function unapproved(payment) {
    const need = requirement(payment)
    return need && !approvedNow(payment, need) ? need : null
}
// Whether a payment not delivered yet needs an approval and has none that holds. Answers what asks for it, or null.
function waits(given) {
    const payment = paymentOf(given)
    return payment && open.includes(payment.statusId) ? unapproved(payment) : null
}
const amountText = (amount, currencyUomId) => ec.l10n.formatCurrency(amount, currencyUomId)
const limitText = need => amountText(need.limit, policy.preference(need.organizationPartyId).baseCurrencyUomId)
const requireApproved = payment => refuse(payment, waits(payment))
function refuse(payment, need) {
    if (need)
        denied(
            "APPROVAL_REQUIRED",
            "Payment " +
                payment.paymentId +
                " of " +
                amountText(payment.amount, payment.amountUomId) +
                " is above " +
                limitText(need) +
                ", so a payment approver who did not make or change it approves it first. Keep it promised and ask for its approval"
        )
}
// The fee of a transfer between the organization's own accounts, before the transfer is made (get#InternalTransferPlan): both are
// delivered at once, so a fee above the amount, which waits for its approval, does not go with the transfer.
function requireFeeWithin({organizationPartyId, amount, amountUomId}) {
    const need = above({amount, amountUomId}, organizationPartyId)
    if (need)
        denied(
            "TRANSFER_FEE_NEEDS_APPROVAL",
            "The fee of " +
                amountText(amount, amountUomId) +
                " is above " +
                limitText(need) +
                ", so another person approves it first. Transfer without the fee, and record the fee as a payment of its own or from the" +
                " bank's statement line"
        )
}
// The status of a payment changed (SecondPersonForPayment): a delivery needs its approval; one that is over ends a request still
// waiting; one taken back needs a new approval for its next delivery.
function statusChanged({paymentId, statusId, oldStatusId}) {
    const payment = paymentOf(paymentId)
    if (!payment) return
    const was = delivered.includes(oldStatusId)
    if (delivered.includes(statusId) && !was) refuse(payment, unapproved(payment))
    const back = was && !delivered.includes(statusId)
    if (!back && open.includes(statusId)) return
    if (rows(APPROVAL, {approvalKindEnumId: KIND, recordId: paymentId}).some(row => ["ApvPending", "ApvApproved"].includes(row.statusId)))
        engine().recordChanged(KIND, paymentId, {
            always: true,
            voidApproved: back,
            reason: back ? "The payment was taken back" : "The payment is " + statusText(statusId).toLowerCase()
        })
}

// ===== what is approved, and by whom not =====
// The version an approval is of, which the approver read.
function version(payment) {
    const methods = [payment.paymentMethodId, payment.toPaymentMethodId].map(paymentMethodId => {
        const method = paymentMethodId ? one("mantle.account.method.PaymentMethod", {paymentMethodId}) : null
        return method ? workflow().methodVersion(method) : null
    })
    const values = approvedFields.map(field => (field === "amount" ? toDecimal(payment.amount ?? 0).toNumber() : payment[field] || null))
    return lib.hash({values, methods})
}
// The users who made the payment or changed what its approval is of.
const authorsOf = paymentId => [
    ...new Set(
        rows("moqui.entity.EntityAuditLog", {changedEntityName: P, pkPrimaryValue: paymentId})
            .filter(row =>
                row.changedFieldName === "statusId" ? row.oldValueText == null : approvedFields.includes(row.changedFieldName)
            )
            .map(row => row.changedByUserId)
            .filter(Boolean)
    )
]
const facts = (payment, need) => ({
    approvalKindEnumId: KIND,
    recordId: payment.paymentId,
    organizationPartyId: need.organizationPartyId,
    amount: payment.amount,
    currencyUomId: payment.amountUomId
})
const selfAllowed = organizationPartyId => policy.preference(organizationPartyId).allowAccountingSelfApproval === "Y"

// ===== asking and approving =====
// Ask for the approval of a payment: its approvers are notified. The caller checked who may.
const ask = (payment, need, p = {}) =>
    engine().request(Object.assign(facts(payment, need), {operationKey: p.operationKey, justification: p.comments}))
// A refund a service of ours is about to deliver: true when it stays promised instead, its approval asked for.
function asksFirst(paymentId) {
    const payment = paymentOf(paymentId)
    const need = waits(payment)
    if (need) ask(payment, need)
    return !!need
}
// The payment locked, of the organization that pays it, read or changed by the user, and what asks for its approval.
function scoped(p, write) {
    const scope = workflow().paymentScope({paymentId: p.paymentId, organizationPartyId: p.organizationPartyId}, write, true)
    const payment = paymentOf(scope.record)
    if (!open.includes(payment.statusId))
        denied("PAYMENT_STATE_INVALID", "Payment " + payment.paymentId + " is " + statusText(payment.statusId).toLowerCase())
    const need = requirement(payment)
    if (!need || need.organizationPartyId !== scope.organizationPartyId)
        denied("APPROVAL_NOT_NEEDED", "Payment " + payment.paymentId + " needs no approval here")
    return {payment, need}
}
function request(p) {
    const {payment, need} = scoped(p, true)
    if (approvedNow(payment, need)) denied("ALREADY_APPROVED", "Payment " + payment.paymentId + " is approved")
    const asked = ask(payment, need, p)
    const told = new Set((asked.steps || []).filter(step => !step.done).flatMap(step => Array.from(step.approverPartyIds || [])))
    return {approvalId: asked.approvalId, statusId: asked.statusId, notifiedCount: told.size}
}
function approve(p) {
    if (!lib.access.has(PERMISSION)) denied("PERMISSION_DENIED", PERMISSION + " is required to approve a payment")
    const {payment, need} = scoped(p, false)
    if (String(p.approvalVersion || "") !== version(payment))
        denied("STALE_REVISION", "The payment changed; read it again before approving it")
    const author = authorsOf(payment.paymentId).includes(ec.user.userId)
    if (author && !selfAllowed(need.organizationPartyId))
        denied("SELF_APPROVAL_DENIED", "You made or changed this payment; another payment approver must approve it")
    const decided = approvals().decideRecord(facts(payment, need), {recordEntityName: P})
    return {approvalId: decided.approvalId, complete: decided.complete, isSelfApproved: author ? "Y" : "N"}
}
const sentToGateway = paymentId =>
    ec.resource.script("component://mr-mantle/service/mantle/account/GatewaySends.js").everSent(paymentId)
// Deliver a refund that waited for its approval, made by hand and not through a gateway: change#PaymentState does not move a refund.
function deliverRefund(p) {
    const {record, organizationPartyId} = workflow().paymentScope(p, true, true)
    const {paymentId} = record
    if (!record.refundForPaymentId || !open.includes(record.statusId) || !rows(APPROVAL, {approvalKindEnumId: KIND, recordId: paymentId}).length)
        denied("PAYMENT_STATE_INVALID", "Payment " + paymentId + " is not a refund that waited for an approval")
    if (sentToGateway(paymentId))
        denied("GATEWAY_PAYMENT_MANAGED", "Use the gateway for this refund")
    if (workflow().paymentVersion(record) !== String(p.sourceVersion || "")) denied("STALE_REVISION", "The refund changed; read it again")
    requireApproved(record)
    ec.resource.script("component://mr-mantle/service/mantle/account/InvoiceWorkflowLib.js").requireRefundLeft(record, record.amount)
    call("update#" + P, {
        paymentId,
        organizationPartyId,
        statusId: "PmntDelivered",
        effectiveDate: lib.momentOf(p.effectiveDate, organizationPartyId) || ec.user.nowTimestamp,
        paymentRefNum: String(p.referenceNumber || "").trim() || record.paymentRefNum || null
    })
    // one made for a return's credit is applied to it by its delivery
    if (!record.forInvoiceId) call("mantle.account.PaymentServices.apply#RefundPayment", {paymentId})
    return {paymentId, statusId: paymentOf(paymentId).statusId}
}

// ===== what a payment's page shows =====
// The approval of a payment as the organization that pays it reads it, or null when none was asked and none is needed: whether the
// payment waits, its text, the version to approve, and what the user may do.
function summary(given, organizationPartyId) {
    const payment = paymentOf(given)
    if (!payment || payerOf(payment) !== organizationPartyId) return null
    const isOpen = open.includes(payment.statusId)
    const need = isOpen ? requirement(payment) : null
    const last = engine().summary(KIND, payment.paymentId, organizationPartyId)
    if (!need && !last) return null
    const holds = !!need && approvedNow(payment, need)
    const waiting = !!need && !holds
    const asked = waiting && last?.statusId === "ApvPending"
    const approved = !waiting ? approvals().lastApproved(KIND, P, payment.paymentId, organizationPartyId) : null
    const byName = approved?.approvedByUserId ? userName(approved.approvedByUserId) : null
    // a request waiting says who may decide it (its requester does not); before one the authors are kept from it
    const mayDecide =
        lib.access.has(PERMISSION) &&
        (asked ? last.canDecide : selfAllowed(organizationPartyId) || !authorsOf(payment.paymentId).includes(ec.user.userId))
    const text = waiting
        ? "Above " + limitText(need) + ": " + (asked ? "waits for another person's approval" : "another person approves it before it is delivered")
        : approved?.statusId === "ApvApproved"
          ? "Approved by " + byName + " on " + lib.dateText(approved.approvedDate) + (approved.isSelfApproved === "Y" ? " (self-approved)" : "")
          : null
    if (!text) return null
    return {
        text,
        waiting,
        asked,
        approvalVersion: waiting ? version(payment) : null,
        canAsk: waiting && !asked && lib.access.has("PAYMENT_EDIT"),
        canApprove: waiting && mayDecide,
        canDeliverRefund:
            isOpen && !waiting && !!last && !!payment.refundForPaymentId && lib.access.has("PAYMENT_EDIT") && !sentToGateway(payment.paymentId)
    }
}
function userName(userId) {
    const account = one("moqui.security.UserAccount", {userId})
    return (account?.partyId && lib.partyNames([account.partyId])[account.partyId]) || account?.userFullName || account?.username || userId
}
// The ids of a list's payments that wait for an approval.
const waitingIds = payments => Array.from(payments || []).filter(row => waits(row)).map(row => row.paymentId)
const operations = {request, approve, deliverRefund}
function execute(op, context) {
    if (!operations[op]) throw new Error("Unknown payment approval operation " + op)
    const result = operations[op](context)
    ec.context.putAll(result)
    return result
}
;({execute, KIND, PERMISSION, paymentOf, payerOf, version, authorsOf, waits, waitingIds, requireApproved, requireFeeWithin, asksFirst, statusChanged, summary})
