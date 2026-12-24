// A credit can reverse the commercial parties while keeping the source invoice's books.
// Match postings to the actual party on the invoice, using the assigned book for an override.
const organizations = ec.resource.script("component://mr-mantle/service/mantle/account/InvoiceOrganizations.js")
function books(invoice) {
    const sides = organizations.forInvoice(invoice.invoiceId)
    const from = sides.find(row => row.organizationPartyId === invoice.fromPartyId)
    const to = sides.find(row => row.organizationPartyId === invoice.toPartyId && row !== from)
    if (!invoice.overrideOrgPartyId || sides.length !== 1 || from || to)
        return {from: from?.organizationPartyId, to: to?.organizationPartyId}
    const side = sides[0]
    const reversed = invoice.invoiceTypeEnumId === "InvoiceCreditMemo"
    return (side.direction === "receivable") !== reversed ? {from: side.organizationPartyId} : {to: side.organizationPartyId}
}
// Which of an invoice's two books have one of its postings
const posted = (transactions, from, to) => {
    const books = new Set(Array.from(transactions, ({organizationPartyId}) => organizationPartyId))
    return {from: books.has(from), to: books.has(to)}
}
function result(invoiceId, from, to) {
    for (const row of organizations.forInvoice(invoiceId)) {
        const {organizationPartyId, direction} = row
        const posted = organizationPartyId === from || organizationPartyId === to
        const acctgTransResultEnumId = posted ? "AtrSuccess" : "AtrNoAcctgPreference"
        if (row.acctgTransResultEnumId !== acctgTransResultEnumId)
            organizations.set({invoiceId, organizationPartyId, direction, acctgTransResultEnumId})
    }
}
;({books, posted, result})
