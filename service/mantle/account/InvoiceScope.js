// These are shared records. Only the parties on the parent give access to them.
// Organization-specific fields are never copied here.
const {find, denied} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const fields = invoice => ({
    invoiceFromPartyId: invoice.fromPartyId || null,
    invoiceToPartyId: invoice.toPartyId || null,
    invoiceOverrideOrgPartyId: invoice.overrideOrgPartyId || null
})
function copy(row, original) {
    if (original && row.invoiceId !== original.invoiceId) denied("INVOICE_FIXED", "Invoice cannot be changed")
    const header = row.invoiceId && find("mantle.account.invoice.Invoice", {invoiceId: row.invoiceId})
        .useCache(false).forNoKeyUpdate(true).one()
    if (!header) denied("INVOICE_UNAVAILABLE", "Choose an available invoice")
    for (const [key, value] of Object.entries(fields(header))) row[key] = value
}
function refresh(invoice, original) {
    if (!original || ["fromPartyId", "toPartyId", "overrideOrgPartyId"].every(key => invoice[key] === original[key])) return
    // A customer merge or correction on a draft must also close direct reads through the old endpoint.
    for (const child of ["InvoiceItem", "InvoiceParty"])
        find("mantle.account.invoice." + child, {invoiceId: invoice.invoiceId}).updateAll(fields(invoice))
    const scope = ec.resource.script("component://mr-mantle/service/mantle/record/RecordContent.js").scope(invoice)
    find("mantle.record.RecordContent",{recordEntityName:"mantle.account.invoice.Invoice",recordId:invoice.invoiceId}).updateAll(scope)
}
;({copy, refresh})
