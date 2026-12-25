// A credit can reverse the commercial parties while keeping the source invoice's books.
// Match postings to the actual party on the invoice, using the assigned book for an override.
const {rows} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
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
const rounding = ec.resource.script("component://mr-mantle/service/mantle/account/InvoiceRounding.js")
const ofInvoice = tx => rounding.invoiceTransTypes.includes(tx.acctgTransTypeEnumId)
const standingOf = invoiceId => rows("mantle.ledger.transaction.AcctgTrans", {invoiceId})
    .filter(tx => ofInvoice(tx) && !tx.reversedByAcctgTransId && !tx.reverseOfAcctgTransId)
// Which of the two books the invoice itself is in, whatever its adjustments
const standing = (invoiceId, from, to) => posted(standingOf(invoiceId), from, to)
// After an invoice's repost, which took some of its postings out (removed)
function reposted({invoiceId}, removed) {
    const {requireAgain} = ec.resource.script("component://mr-mantle/service/mantle/ledger/BookSides.js")
    requireAgain(Array.from(removed).filter(ofInvoice), standingOf(invoiceId))
}
// Keeps with each organization's side of the invoice whether its book has it, in another company's name for that company's side
function result(invoiceId, from, to) {
    const otherCompany = ec.resource.script("component://mr-mantle/service/mantle/party/OtherCompany.js")
    for (const row of organizations.forInvoice(invoiceId)) {
        const {organizationPartyId, direction} = row
        const posted = organizationPartyId === from || organizationPartyId === to
        const acctgTransResultEnumId = posted ? "AtrSuccess" : "AtrNoAcctgPreference"
        if (row.acctgTransResultEnumId !== acctgTransResultEnumId)
            otherCompany.inBooks(organizationPartyId, () =>
                organizations.set({invoiceId, organizationPartyId, direction, acctgTransResultEnumId}))
    }
}
;({reposted, books, posted, standing, result})
