// The amount applied is commercial and counted once. Only an issued receivable and an
// approved payable may settle. A shared finalized header alone never approves a bill.
const organizations = ec.resource.script("component://mr-mantle/service/mantle/account/InvoiceOrganizations.js")
const {call, one} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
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
// The payable book a payment finds not approved: a supplier's bill, or the buyer's side of an internal sale when the payment
// is made in that book. An organization's own payable credit needs no approval.
function unapproved(invoiceId, organizationPartyId, direction) {
    const sides = organizations.forInvoice(invoiceId)
    const ap = sides.find(side => side.direction === "payable")
    if (!ap || (ap.statusId !== "InvoiceReceived" && !(issued.includes(ap.statusId) && !credit(invoiceId)))) return null
    const buying = direction ? direction === "payable" : organizationPartyId === ap.organizationPartyId
    return buying || !sides.some(side => side.direction === "receivable") ? ap : null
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
;({seller, issue, status, unapproved, paid, reopened, check})
