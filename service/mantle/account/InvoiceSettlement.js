// The amount applied is commercial and counted once. Only an issued receivable and an
// approved payable may settle. A shared finalized header alone never approves a bill.
const organizations = ec.resource.script("component://mr-mantle/service/mantle/account/InvoiceOrganizations.js")
const {access, call, denied, errorsError, find, lockOrganization, map, one, withCallersLocks} =
    ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
// issued and not yet paid (InvoiceBalances openStatuses)
const balances = ec.resource.script("component://mr-mantle/service/mantle/ledger/InvoiceBalances.js")
const issued = balances.openStatuses
const seller = invoiceId => organizations.forInvoice(invoiceId).some(side => side.direction === "receivable")
const keys = side => ({invoiceId: side.invoiceId, organizationPartyId: side.organizationPartyId, direction: side.direction})
// The organization can issue its own payable credit (a prompt discount or a recovered employee advance).
// A supplier credit received through InvoiceIncoming waits for AP approval like any other supplier document.
const credit = book => balances.isCredit({...map(one("mantle.account.invoice.Invoice", {invoiceId: book.invoiceId})), ...keys(book)})
const issue = (invoiceId, oldStatusId) =>
    seller(invoiceId) || (oldStatusId === "InvoiceInProcess" && organizations.forInvoice(invoiceId).some(credit))
function status(invoiceId) {
    const sides = organizations.forInvoice(invoiceId)
    const ar = sides.find(side => side.direction === "receivable")
    if (ar) return ar.statusId
    const ap = sides.find(side => side.direction === "payable")
    return ap && issued.includes(ap.statusId) && !credit(ap) ? "InvoiceReceived" : ap?.statusId
}
// ---- The buyer's approval a payment needs (R39) ----
// Money about to move may be refused; money that has already moved is always recorded.
// A payable book nobody approved: a supplier's bill, or the buyer's side of a sale between two internal organizations, whose
// shared status is the seller's, a draft too. An organization's own payable credit needs no approval.
const awaitsApproval = book => book.direction === "payable" &&
    (["InvoiceIncoming", "InvoiceReceived"].includes(book.statusId) ||
        (issued.includes(book.statusId) && !credit(book)) ||
        (book.statusId === "InvoiceInProcess" && seller(book.invoiceId) && !credit(book)))
// Whether a payment of the book's invoice can be delivered by the user: approved, or approved by paying it (approveByPayer).
const accountingPolicy = organizationPartyId =>
    call("mantle.ledger.LedgerServices.find#AccountingPolicy", {organizationPartyId}).accountingPolicy
// A payer approves only where no approval is required of the bill: no rule of the kind applies (its amount band, the
// organization's rules) and no default step (invoiceApprovalRequired) does; else its approvers decide it first.
const payable = book => !awaitsApproval(book) || (access.has("INVOICE_APPROVE") &&
    !ec.resource.script("component://mr-mantle/service/mantle/account/InvoiceApprovals.js").approvalRequired(book))
// What a service's own code is doing, while it does it: named in the shared context, as GroupPayment's steps, so a caller
// cannot name it.
// - ISSUE: the seller settles its own invoice as it issues it, from money the customer paid or authorized before
// - RETURN: a return pays out its own credit, which it approves next (respond#ReturnItems)
// - TAKEN: a payment whose money a gateway has already moved is recorded; CHECKED: its bill's approval was checked before
// - BILL: the payments of one bill, whose approval was checked, are asked of their gateways
const ISSUE = "InvoiceIssueSettlement", RETURN = "ReturnCreditSettlement", BILL = "BillApprovalChecked"
const CHECKED = "PaymentChargeChecked"
// - LOCKED: the organizations that a payment's transaction has locked for it, with nothing changed in their books yet; BUSY: the
//   payment whose organizations its transaction may have changed before (organizationsFree)
const LOCKED = "PaymentOrganizationsLocked", BUSY = "PaymentOrganizationsBusy"
// - ASKED: {paymentId, invoiceId, version, refused} of a trial made before the payment's organizations were locked
const ASKED = "PaymentBillAsked"
const guard = ec.resource.script("component://mr-mantle/service/mantle/ledger/PostingGuard.js")
const TAKEN = guard.TAKEN_PAYMENT
const doing = (key, id) => ec.context.sharedMap[key] === id
function within(key, id, action) {
    const context = ec.context.sharedMap
    const before = context[key]
    context[key] = id
    try {
        return action()
    } finally {
        context[key] = before
    }
}
// With no user it answers yes: a job's cash is recorded as taken. What posts on its own (an application) asks postsFor.
function worksFor(organizationPartyId) {
    if (!ec.user.userId) return true
    const {ids} = access.scope("ACCOUNTING")
    return !ids || ids.includes(organizationPartyId)
}
const postsFor = organizationPartyId => accountingPolicy(organizationPartyId)?.postingGuardEnabled !== "Y" ||
    (!!ec.user.userId && worksFor(organizationPartyId))
const portal = (payment, organizationPartyId) => doing(guard.PORTAL_PAYMENT, payment.paymentId) && payment.toPartyId === organizationPartyId
// A buyer's user who makes or issues the seller's invoice settles nothing as the seller.
function issuing(invoiceId, action) {
    const ar = organizations.forInvoice(invoiceId).find(side => side.direction === "receivable")
    return ar && worksFor(ar.organizationPartyId) ? within(ISSUE, invoiceId, action) : action()
}
// Whether the running work is that settlement: who may issue the invoice may have its payments taken
const isIssuing = () => !!ec.context.sharedMap[ISSUE]
const returning = (invoiceId, action) => within(RETURN, invoiceId, action)
// The side of an invoice between two internal organizations a payment is made in: the caller names it (organizationPartyId or
// direction), else it is the active organization's; null when neither tells it.
function sideOf(sides, {organizationPartyId, direction}) {
    const home = ec.resource.script("component://mr-mantle/service/mantle/Access.js").household()
    const active = home || ec.resource.script("component://mr-mantle/service/mantle/party/QueuedContext.js").selection() || ec.user.context.activeOrgId
    const named = organizationPartyId || direction
    const found = sides.filter(side => named
        ? (!organizationPartyId || side.organizationPartyId === organizationPartyId) && (!direction || side.direction === direction)
        : side.organizationPartyId === active)
    return found.length === 1 ? found[0] : null
}
// The unapproved payable book a payment of the invoice is made in, or null. Between two internal organizations a payment whose
// side nothing tells is refused, so the side that needs no approval is never assumed, and the seller's is named only by one
// who works there.
function unapproved({invoiceId, organizationPartyId, direction}) {
    const sides = organizations.forInvoice(invoiceId)
    const ap = sides.find(awaitsApproval)
    const ar = sides.find(side => side.direction === "receivable")
    if (!ap || !ar) return ap || null
    if (doing(ISSUE, invoiceId)) return null
    const found = sideOf([ap, ar], {organizationPartyId, direction})
    if (!found)
        denied("ORGANIZATION_REQUIRED", "Invoice " + invoiceId + " is between two of your organizations: choose the one this payment is for")
    if (found === ap) return ap
    if (!worksFor(ar.organizationPartyId)) denied("ORGANIZATION_DENIED", "The organization is not available")
    return null
}
// Whether a payment's check may finalize a draft it is for: an invoice between two internal organizations is issued by its
// seller, never by its buyer's payment.
function finalizes(p) {
    const sides = organizations.forInvoice(p.invoiceId)
    const ar = sides.find(side => side.direction === "receivable")
    return !ar || sides.length < 2 || (sideOf(sides, p) === ar && worksFor(ar.organizationPartyId))
}
const approveByPayer = (book, invoiceId) => ec.resource.script("component://mr-mantle/service/mantle/account/InvoiceWorkflow.js")
    .execute("approveByPayer", {invoiceId, organizationPartyId: book.organizationPartyId})
function approve(p) {
    const book = unapproved(p)
    if (book) approveByPayer(book, p.invoiceId)
}
// Why a payment cannot approve the book now, as an error, or null: its whole approval, with the posting and the budget, run in a
// transaction of its own that is always rolled back. An invoice this transaction made or changed cannot be read there, so it
// is approved first; this transaction may hold the payment, whose writes keep a key lock of its invoice, so what an approval
// locks of an invoice is for no key update. Its organizations, which it locked for the payment (LOCKED), are not locked again.
// Any other lock this transaction holds would hold the trial forever, so it waits a few seconds and is refused (BILL_BUSY; a
// capture answers it without an error, busyOrChargeable, so its transaction keeps the earlier charge).
const lockWaits = ec.resource.script("component://mr-mantle/service/mantle/ledger/LockWaits.js")
const PARTY = "mantle.party.Party", INVOICE = "mantle.account.invoice.Invoice"
function busy(invoiceId) {
    const text = "Bill " + invoiceId + " cannot be approved now: its records are being changed. Try again, and pay one bill to a transaction"
    return Object.assign(new Error("BILL_BUSY: " + text), {reason: "BILL_BUSY", moquiRefusal: true})
}
// Before a transaction locks the organizations of a payment (GatewaySends.js organizationsFirst): where the payment is for a bill
// nobody approved, whether this transaction has one of them already. It posted to it before then, as for a bill it paid; the bill's
// trial cannot tell what it would find, so the payment's gateway is not asked (BILL_BUSY). One that another transaction has is waited for,
// and locked here, in the order of their ids.
function organizationsFree(paymentId, organizationPartyIds) {
    const ids = organizationPartyIds.join(" ")
    // where the trial's postings could not name an organization this transaction has, the trial comes first
    const first = lockWaits.lockStopsChildren(PARTY)
    // asked already for this payment, as by a capture that authorizes first
    const asked = doing(LOCKED, ids) && (!first || ec.context.sharedMap[ASKED]?.paymentId === paymentId)
    if (!ids || asked || doing(BUSY, paymentId)) return
    ec.context.sharedMap[BUSY] = null
    ec.context.sharedMap[ASKED] = null
    const invoiceId = billOf(paymentId)
    const book = invoiceId && !doing(BILL, invoiceId) && organizations.forInvoice(invoiceId).find(awaitsApproval)
    if (!book) return
    const has = partyId => !lockWaits.free(PARTY, partyId) && !!lockWaits.lockNow(PARTY, partyId)
    let own = first && organizationPartyIds.some(has)
    if (first && !own)
        ec.context.sharedMap[ASKED] = {paymentId, invoiceId, version: versionOf(book, invoiceId), refused: refusal(book, invoiceId, [])}
    own = own || organizationPartyIds.some(partyId => {
        if (!first && has(partyId)) return true
        lockOrganization(partyId)
        return false
    })
    ec.context.sharedMap[LOCKED] = own ? null : ids
    ec.context.sharedMap[BUSY] = own ? paymentId : null
}
function versionOf(book, invoiceId) {
    const row = one("mantle.account.invoice.Invoice", {invoiceId})
    return row && JSON.stringify([row.statusId, Number(row.lastUpdatedStamp),
        organizations.side(invoiceId, book.organizationPartyId, "payable")?.statusId])
}
function refusal(book, invoiceId, locked) {
    const version = () => versionOf(book, invoiceId)
    const current = version()
    const asBusy = error => (lockWaits.timedOut(error) ? busy(invoiceId) : error)
    const trial = () => lockWaits.tried(INVOICE, invoiceId, "Checked the approval of bill " + invoiceId, () => {
        try {
            if (version() !== current)
                denied("APPROVAL_REQUIRED", "Bill " + invoiceId + " is not approved: it was just changed, so approve it before it is paid")
            // a trial of the whole approval, its record in the one approval model too (whose lock of the invoice is for no key
            // update, so it does not wait for this transaction's own key lock of it); the rollback undoes it
            withCallersLocks(locked, () => approveByPayer(book, invoiceId))
            return null
        } catch (error) {
            return asBusy(error)
        }
    })
    // where the bill itself is waited for before the trial, as on MySQL, that ends here
    try {
        return trial()
    } catch (error) {
        return asBusy(error)
    }
}
// A payment made for a bill (forInvoiceId) as its money moves, between the bill's own parties. A proposed or promised one waits
// for no approval, and one that names no bill, or another party's, is a prepayment.
function billOf(paymentId) {
    const payment = one("mantle.account.payment.Payment", {paymentId})
    const invoice = payment?.forInvoiceId && one("mantle.account.invoice.Invoice", {invoiceId: payment.forInvoiceId})
    return invoice && payment.fromPartyId === invoice.toPartyId &&
        (payment.toPartyId === invoice.fromPartyId || payment.isGroupPayment === "Y") ? invoice.invoiceId : null
}
// Before a payment whose money has not moved is taken off the bill it is made for, or made for another: what its delivery for the
// bill asks of the approval holds, so the payment of a bill nobody approved goes by the bill's approvers first.
function requireReleasable(payment) {
    const invoiceId = ["PmntDelivered", "PmntConfirmed"].includes(payment.statusId) ? null : billOf(payment.paymentId)
    const book = invoiceId && organizations.forInvoice(invoiceId).find(awaitsApproval)
    if (book && !payable(book))
        denied("APPROVAL_REQUIRED", "Bill " + invoiceId + " is not approved: its payment is taken off it once it is approved")
}
// The payment's delivery. Money already taken is recorded whatever the bill's state: a bill nobody approved keeps its payment
// waiting, unapplied (waits), and its approval applies it. A charge checked before its gateway was asked (CHECKED) approves
// its bill, unless something changed since.
function delivering({paymentId, organizationPartyId, direction}) {
    const invoiceId = billOf(paymentId)
    if (!invoiceId || doing(RETURN, invoiceId)) return
    const bill = {invoiceId, organizationPartyId, direction}
    if (!doing(TAKEN, paymentId)) return approve(bill)
    if (!doing(CHECKED, paymentId)) return
    try {
        approve(bill)
    } catch (error) {
        // a check that refuses has changed nothing; a service that failed has ended this transaction
        if (ec.message.hasError() || ec.transaction.status !== 0) throw error
        ec.logger.warn("Payment " + paymentId + " does not approve bill " + invoiceId + ": " + error.message)
    }
}
// Why a delivered payment stays unapplied, or null: until its bill is approved, or, for money already taken, until its own posting,
// refused on its book day, is posted from the error journal.
function waits({paymentId, organizationPartyId, direction}) {
    const invoiceId = billOf(paymentId)
    if (!invoiceId || doing(RETURN, invoiceId)) return null
    const unapprovedBill = "PAYMENT_UNAPPROVED: Payment " + paymentId + " waits: bill " + invoiceId + " is not approved"
    if (doing(TAKEN, paymentId) || issued.includes(status(invoiceId)))
        try {
            if (unapproved({invoiceId, organizationPartyId, direction})) return unapprovedBill
        } catch (_) {
            return unapprovedBill
        }
    return doing(TAKEN, paymentId) && guard.cashFindings(paymentId, {invoiceId}).length ? unposted(paymentId, invoiceId) : null
}
const unposted = (paymentId, invoiceId) => "PAYMENT_UNPOSTED: Payment " + paymentId + " waits: its posting is in the error journal. Post it, " +
    "then apply it to " + (invoiceId ? "invoice " + invoiceId : "the order's invoices")
// Why an invoice's issue or approval, or of no invoice given any, leaves a delivered payment unapplied, or null: its own posting is still
// in the error journal,
// or, at the buyer's approval of a sale between two internal organizations, the application would post in the book of an
// organization the approver does not work in.
function leaves(paymentId, invoiceId) {
    const held = find("mantle.ledger.transaction.AcctgTrans", {paymentId})
        .condition("acctgTransTypeEnumId", "in", guard.cashTypes)
        .condition("isPosted", "not-equals", "Y")
        .condition("postingFailureCode", "is-not-null", null)
        .count()
    if (held) return unposted(paymentId, invoiceId)
    if (!invoiceId) return null
    const sides = organizations.forInvoice(invoiceId)
    if (sides.length < 2 || doing(ISSUE, invoiceId)) return null
    return sides.some(side => !postsFor(side.organizationPartyId)) ? "PAYMENT_WAITS: Payment " + paymentId + " waits: a user of both organizations applies it to invoice " +
        invoiceId : null
}
// A service, or an action, that records what a gateway has done with a payment's money: its delivery, and what that applies.
const recording = (paymentId, action) => {
    // its posting changes their books
    ec.context.sharedMap[LOCKED] = null
    return within(TAKEN, paymentId, action)
}
function taken(service, parameters) {
    const out = recording(parameters.paymentId, () => ec.service.sync().name(service).parameters(parameters).call())
    if (ec.message.hasError()) throw errorsError()
    return out
}
// The same for the charge a service has just asked for, after requireChargeable.
const charged = (service, parameters) => within(CHECKED, parameters.paymentId, () => taken(service, parameters))
// Before a gateway is asked for a bill's money (a payment's own bill, or the invoice named): the side it is paid in and all its
// approval would refuse, approving nothing, as no refusal undoes a charge.
function requireSide(p) {
    const invoiceId = p.invoiceId || billOf(p.paymentId)
    return invoiceId ? unapproved({...p, invoiceId}) : null
}
function requireChargeable(p) {
    const book = requireSide(p)
    if (p.paymentId) requireCash(p)
    if (!book || doing(BILL, book.invoiceId)) return
    if (p.paymentId && doing(BUSY, p.paymentId)) {
        ec.context.sharedMap[BUSY] = null
        throw busy(book.invoiceId)
    }
    const locked = (p.paymentId && ec.context.sharedMap[LOCKED]) || ""
    const asked = p.paymentId && ec.context.sharedMap[ASKED]
    const known = !!asked && asked.paymentId === p.paymentId && asked.invoiceId === book.invoiceId && asked.version === versionOf(book, book.invoiceId)
    const refused = known ? asked.refused : refusal(book, book.invoiceId, locked.split(" "))
    if (!refused) return
    // the next try asks again
    ec.context.sharedMap[ASKED] = null
    throw refused
}
// A payment's own cash posting: its book day, open and not locked in each organization whose cash moves, and a user who works
// there, as the posting would ask after the charge. at is the time of a payment not made yet (a refund).
function requireCash({paymentId, at}) {
    const findings = guard.cashFindings(paymentId, {at, invoiceId: at ? null : billOf(paymentId)})
    if (findings.length) denied(findings[0].code, findings.map(row => row.message).join("; "))
    const payment = one("mantle.account.payment.Payment", {paymentId})
    const legs = ec.resource.script("component://mr-mantle/service/mantle/account/PaymentOrganizations.js").legs(paymentId)
    for (const {organizationPartyId} of legs)
        if (accountingPolicy(organizationPartyId)?.postingGuardEnabled === "Y" && !worksFor(organizationPartyId) &&
            !portal(payment, organizationPartyId))
            denied("ORGANIZATION_DENIED", "The organization is not available")
}
// Before a payment is charged to be applied to an invoice it does not name: its application posts after the delivery, as the
// caller's own, so the posting guard must take the caller in each of the payment's books. One made for the invoice is applied
// with its delivery.
function requireApplicable(paymentId, invoiceId) {
    if (billOf(paymentId) === invoiceId) return
    const payment = one("mantle.account.payment.Payment", {paymentId})
    const books = ec.resource.script("component://mr-mantle/service/mantle/account/PaymentOrganizations.js").forPayment(paymentId)
    if (books.some(({organizationPartyId}) => !postsFor(organizationPartyId) && !portal(payment, organizationPartyId)))
        denied("ORGANIZATION_DENIED", "The organization is not available")
}
// An order's bill that nothing can be applied to yet, so its payments are neither checked nor charged: a supplier's bill nobody
// approved, whose approval applies its delivered payments, or another organization's draft.
function incoming({invoiceId, organizationPartyId, direction}) {
    const sides = organizations.forInvoice(invoiceId)
    const ar = sides.find(side => side.direction === "receivable")
    if (!sides.some(awaitsApproval)) return false
    if (!ar) return true
    if (ar.statusId !== "InvoiceInProcess" || doing(ISSUE, invoiceId)) return false
    return sideOf(sides, {organizationPartyId, direction}) !== ar || !worksFor(ar.organizationPartyId)
}
// requireChargeable for one capture of several in a transaction: a bill whose approval waits on a lock this transaction holds
// (BILL_BUSY: a bill it captured before) answers that refusal's text in place of throwing it, so the transaction goes on with
// the record of every earlier charge, and this payment's gateway is not asked. Any other refusal throws.
function busyOrChargeable(p) {
    try {
        requireChargeable(p)
        return null
    } catch (error) {
        if (error?.reason === "BILL_BUSY" || /^BILL_BUSY:/.test(String(error?.message))) return String(error.message)
        throw error
    }
}
// An action that asks gateways for several payments of one invoice, which it checks once, before the action locks it.
function checked(p, action) {
    requireChargeable(p)
    return within(BILL, p.invoiceId, action)
}
function paid(invoiceId, unpaidTotal, paidDate = null) {
    if (unpaidTotal == null || !toDecimal(unpaidTotal).isZero()) return
    // the system's own application of an order's money says what set it off
    const because = ec.resource.script("component://mr-mantle/service/mantle/account/OrderSettlement.js").because()
    for (const side of organizations.forInvoice(invoiceId)) {
        const receivable = side.direction === "receivable"
        const statusId = receivable ? "InvoicePmtRecvd" : "InvoicePmtSent"
        const ready = receivable ? issued.includes(side.statusId) : side.statusId === "InvoiceApproved" ||
            (side.statusId === "InvoiceFinalized" && credit(side) && !seller(invoiceId))
        if (!ready && !(side.statusId === statusId && paidDate)) continue
        organizations.set({...keys(side), statusId, paidDate: paidDate || side.paidDate || ec.user.nowTimestamp,
            ...(because ? {statusId_changeReason: because} : {})})
    }
}
// Removing one application must not invoke the unpay service, which removes all applications.
const reopened = invoiceId => invoiceId && organizations.unpay(invoiceId)
function check(invoiceId) {
    const totals = call("mantle.account.InvoiceServices.get#InvoiceTotal", {invoiceId})
    if (toDecimal(totals.invoiceTotal ?? 0).compare(0) < 0) throw new Error("Invoice total cannot be negative (less than zero)")
    paid(invoiceId, totals.unpaidTotal)
}
;({seller, issue, issuing, isIssuing, returning, status, payable, finalizes, approve, delivering, waits, leaves, recording, taken, charged, requireSide,
    requireCash, requireApplicable, requireReleasable, requireChargeable, busyOrChargeable, organizationsFree, incoming, checked, paid, reopened, check})
