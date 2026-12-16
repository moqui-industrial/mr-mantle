// These are shared records. Only the parties on the parent give access to them.
// Organization-specific fields are never copied here.
const {find, denied} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const fields = invoice => ({
    invoiceFromPartyId: invoice.fromPartyId || null,
    invoiceToPartyId: invoice.toPartyId || null,
    invoiceOverrideOrgPartyId: invoice.overrideOrgPartyId || null
})
// Children of the invoice as both sides see it, and those one book keeps to itself with the side that has them by default:
// a hold is on a payable, a message is the issuer's unless the row names the other organization
const SHARED = ["InvoiceItem", "InvoiceParty", "InvoiceDueSchedule", "InvoiceContactMech", "InvoiceItemDetail", "InvoiceItemAssoc"]
const KEPT = ["InvoiceHold", "InvoiceEmailMessage"]
const moved = (invoice, original) =>
    original && ["fromPartyId", "toPartyId", "overrideOrgPartyId"].some(key => invoice[key] !== original[key])
function copy(row, original) {
    if (original && row.invoiceId !== original.invoiceId) denied("INVOICE_FIXED", "Invoice cannot be changed")
    const header = row.invoiceId && find("mantle.account.invoice.Invoice", {invoiceId: row.invoiceId})
        .useCache(false).forNoKeyUpdate(true).one()
    if (!header) denied("INVOICE_UNAVAILABLE", "Choose an available invoice")
    for (const [key, value] of Object.entries(fields(header))) row[key] = value
}
function refresh(invoice, original) {
    if (!moved(invoice, original)) return
    // A customer merge or correction on a draft must also close direct reads through the old endpoint.
    for (const child of SHARED)
        find("mantle.account.invoice." + child, {invoiceId: invoice.invoiceId}).updateAll(fields(invoice))
    const scope = ec.resource.script("component://mr-mantle/service/mantle/record/RecordContent.js").scope(invoice)
    find("mantle.record.RecordContent",{recordEntityName:"mantle.account.invoice.Invoice",recordId:invoice.invoiceId}).updateAll(scope)
}
// The book a private child belongs to: the one it names, else the invoice's only one, else the side given
function book(row, original, preferred) {
    if (original && row.invoiceId !== original.invoiceId) denied("INVOICE_FIXED", "Invoice cannot be changed")
    const books = Array.from(find("mantle.account.invoice.InvoiceOrganization", {invoiceId: row.invoiceId}).useCache(false).list())
        .filter(side => !row.organizationPartyId || side.organizationPartyId === row.organizationPartyId)
    const own = books.find(side => side.direction === (row.direction || preferred)) || (books.length === 1 ? books[0] : null)
    if (!own && row.organizationPartyId) denied("ORGANIZATION_DENIED", "The invoice is not in this organization's books")
    row.organizationPartyId = own?.organizationPartyId || null
    if (preferred === "payable") row.direction = own?.direction || null
}
// Runs once the invoice's books are made again for its corrected parties
function refreshBooks(invoice, original) {
    if (!moved(invoice, original)) return
    matchesFollow(invoice.invoiceId)
    for (const child of KEPT)
        for (const row of find("mantle.account.invoice." + child, {invoiceId: invoice.invoiceId}).useCache(false).list()) {
            row.set("organizationPartyId", null)
            if (child === "InvoiceHold") row.set("direction", null)
            row.update()
        }
}
// A bill's matches follow it to its payable book now (Accounting.md 3.4, InvoiceMatch): an ended one moves with its lines; an
// applied one, whose lines bill another buyer's order lines and receipts, is refused (MATCH_APPLIED) until it is unapplied.
function matchesFollow(invoiceId) {
    const payable = Array.from(
        find("mantle.account.invoice.InvoiceOrganization", {invoiceId, direction: "payable"}).useCache(false).list()
    )
    const matches = Array.from(find("mantle.account.invoice.InvoiceMatch", {invoiceId}).useCache(false).forUpdate(true).list())
    // a bill with no payable book now, or with two, has no book its matches can follow: the move is refused
    if (matches.length && payable.length !== 1)
        denied("MATCH_ORGANIZATION_UNKNOWN", "Bill " + invoiceId + " has matches and no one buyer's book for them to follow")
    const organizationPartyId = payable.length === 1 ? payable[0].organizationPartyId : null
    for (const match of matches) {
        if ((match.organizationPartyId || null) === organizationPartyId) continue
        if (match.statusId === "ImApplied")
            denied("MATCH_APPLIED", "Unapply the match of bill " + invoiceId + " before the bill moves to another buyer")
        match.set("organizationPartyId", organizationPartyId)
        match.update()
        find("mantle.account.invoice.InvoiceMatchLine", {invoiceMatchId: match.invoiceMatchId}).updateAll({organizationPartyId})
    }
}
;({copy, refresh, book, refreshBooks})
