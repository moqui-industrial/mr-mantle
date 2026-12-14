// The amount applied is commercial and counted once. Only an issued receivable and an
// approved payable may settle. A shared finalized header alone never approves a bill.
const organizations = ec.resource.script("component://mr-mantle/service/mantle/account/InvoiceOrganizations.js")
const {access, call, denied, one} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const issued = ["InvoiceFinalized", "InvoiceSent", "InvoiceAcked"]
const seller = invoiceId => organizations.forInvoice(invoiceId).some(side => side.direction === "receivable")
const keys = side => ({invoiceId: side.invoiceId, organizationPartyId: side.organizationPartyId, direction: side.direction})
// The organization can issue its own payable credit (a prompt discount or a recovered employee advance).
// A supplier credit received through InvoiceIncoming waits for AP approval like any other supplier document.
const credit = invoiceId => one("mantle.account.invoice.Invoice", {invoiceId})?.invoiceTypeEnumId === "InvoiceCreditMemo"
const issue = (invoiceId, oldStatusId) => seller(invoiceId) || (oldStatusId === "InvoiceInProcess" && credit(invoiceId))
function status(invoiceId) {
    const sides = organizations.forInvoice(invoiceId)
    const ar = sides.find(side => side.direction === "receivable")
    if (ar) return ar.statusId
    const ap = sides.find(side => side.direction === "payable")
    return ap && issued.includes(ap.statusId) && !credit(invoiceId) ? "InvoiceReceived" : ap?.statusId
}
// ---- The buyer's approval a payment needs (R39) ----
// A payable book nobody approved: a supplier's bill, or the buyer's side of a sale between two internal organizations, whose
// shared status is the seller's issue. An organization's own payable credit needs no approval.
const awaitsApproval = book => book.direction === "payable" &&
    (["InvoiceIncoming", "InvoiceReceived"].includes(book.statusId) || (issued.includes(book.statusId) && !credit(book.invoiceId)))
// Whether a payment of the book's invoice can be delivered by the user: approved, or approved by paying it (approveByPayer).
const payable = book => !awaitsApproval(book) || (access.has("INVOICE_APPROVE") &&
    call("mantle.ledger.LedgerServices.find#PartyAcctgPreference", {organizationPartyId: book.organizationPartyId})
        .partyAcctgPreference?.invoiceApprovalRequired !== "Y")
// The seller settling its own invoice as it issues it, from money the customer paid or authorized before. Only a service's own
// code names it, as GroupPayment's steps, so a caller cannot.
const ISSUE = "InvoiceIssueSettlement"
function issuing(invoiceId, action) {
    const context = ec.context.sharedMap
    const before = context[ISSUE]
    context[ISSUE] = invoiceId
    try {
        return action()
    } finally {
        context[ISSUE] = before
    }
}
// The unapproved payable book a payment of the invoice is made in, or null. Between two internal organizations the caller
// names its side (organizationPartyId or direction), else it is the active organization's; with neither it is refused, so the
// side that needs no approval is never assumed, and the seller's is named only by one who works there.
function unapproved({invoiceId, organizationPartyId, direction}) {
    const sides = organizations.forInvoice(invoiceId)
    const ap = sides.find(awaitsApproval)
    const ar = sides.find(side => side.direction === "receivable")
    if (!ap || !ar) return ap || null
    if (ec.context.sharedMap[ISSUE] === invoiceId) return null
    const active = ec.user.getPreference("ACTIVE_ORGANIZATION") || ec.user.context.activeOrgId
    const named = organizationPartyId || direction
    const found = [ap, ar].filter(side => named
        ? (!organizationPartyId || side.organizationPartyId === organizationPartyId) && (!direction || side.direction === direction)
        : side.organizationPartyId === active)
    if (found.length !== 1)
        denied("ORGANIZATION_REQUIRED", "Invoice " + invoiceId + " is between two of your organizations: choose the one this payment is for")
    if (found[0] === ap) return ap
    if (ec.user.userId && !access.systemAdmin() && !access.has("ACCOUNTING_ALL_ORGANIZATIONS") &&
        !Array.from(call("mantle.party.PartyServices.get#PartyOrganizationInfo").userOrgIds || []).includes(ar.organizationPartyId))
        denied("ORGANIZATION_DENIED", "The organization is not available")
    return null
}
function approve(p) {
    const book = unapproved(p)
    if (book) ec.resource.script("component://mr-mantle/service/mantle/account/InvoiceWorkflow.js")
        .execute("approveByPayer", {invoiceId: p.invoiceId, organizationPartyId: book.organizationPartyId})
}
// A payment made for a bill (forInvoiceId) as its money moves. A proposed or promised one waits for no approval, one that names
// no bill is a prepayment, and money coming to the buyer, as a supplier's refund does, pays nothing.
function billOf(paymentId) {
    const payment = one("mantle.account.payment.Payment", {paymentId})
    const invoice = payment?.forInvoiceId && one("mantle.account.invoice.Invoice", {invoiceId: payment.forInvoiceId})
    return invoice && payment.toPartyId !== invoice.toPartyId ? invoice.invoiceId : null
}
function delivering({paymentId, organizationPartyId, direction}) {
    const invoiceId = billOf(paymentId)
    if (invoiceId) approve({invoiceId, organizationPartyId, direction})
}
// The same refusals before a gateway is asked for the money, approving nothing: a charge cannot be undone by a refusal.
function requireChargeable(paymentId) {
    const invoiceId = billOf(paymentId)
    const book = invoiceId && unapproved({invoiceId})
    if (book && !payable(book))
        denied("APPROVAL_REQUIRED", "Bill " + invoiceId + " is not approved: a finance approver must approve it before it is paid")
}
function paid(invoiceId, unpaidTotal, paidDate = null) {
    if (unpaidTotal == null || !toDecimal(unpaidTotal).isZero()) return
    for (const side of organizations.forInvoice(invoiceId)) {
        const receivable = side.direction === "receivable"
        const statusId = receivable ? "InvoicePmtRecvd" : "InvoicePmtSent"
        const ready = receivable ? issued.includes(side.statusId) : side.statusId === "InvoiceApproved" ||
            (side.statusId === "InvoiceFinalized" && credit(invoiceId) && !seller(invoiceId))
        if (!ready && !(side.statusId === statusId && paidDate)) continue
        organizations.set({...keys(side), statusId, paidDate: paidDate || side.paidDate || ec.user.nowTimestamp})
    }
}
// Removing one application must not invoke the unpay service, which removes all applications.
const reopened = invoiceId => invoiceId && organizations.unpay(invoiceId)
function check(invoiceId) {
    const totals = call("mantle.account.InvoiceServices.get#InvoiceTotal", {invoiceId})
    if (toDecimal(totals.invoiceTotal ?? 0).compare(0) < 0) throw new Error("Invoice total cannot be negative (less than zero)")
    paid(invoiceId, totals.unpaidTotal)
}
;({seller, issue, issuing, status, payable, approve, delivering, requireChargeable, paid, reopened, check})
