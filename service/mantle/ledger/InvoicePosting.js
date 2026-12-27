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
// After an invoice's repost, of the postings it found, of which it took out some (removed)
function reposted(invoice, removed, postings) {
    const {invoiceId, currencyUomId, invoiceDate} = invoice
    const {requireAgain, tellKept} = ec.resource.script("component://mr-mantle/service/mantle/ledger/BookSides.js")
    const taken = new Set(Array.from(removed, tx => tx.acctgTransId))
    const lines = rows("mantle.account.invoice.InvoiceItem", {invoiceId})
    // an invoice with no lines is not posted
    requireAgain(Array.from(removed).filter(ofInvoice), standingOf(invoiceId), lines.length ? Object.values(books(invoice)) : [])
    const items = lines.filter(item => item.isAdjustment !== "Y")
    const amount = rounding.sumOf(items, rounding.lineDigits(invoiceId, currencyUomId, items)).abs()
    tellKept(Array.from(postings).filter(tx => ofInvoice(tx) && !taken.has(tx.acctgTransId)), "Invoice " + invoiceId,
        {date: invoiceDate, amount, currencyUomId}, rounding.postingTotal)
}
// What an adjustment line comes to, as the invoice's total counts it (InvoiceRounding.js); of nothing it is not posted
const adjustmentTotal = ({invoiceId, currencyUomId}, item) => rounding.lineTotal(item, rounding.lineDigits(invoiceId, currencyUomId))
// After an adjustment's repost, which took some of its postings out (removed): it is in the books that its invoice is in, or in the
// invoice's both where that is in none
function adjustmentReposted(invoice, item, removed, postings) {
    const {requireAgain} = ec.resource.script("component://mr-mantle/service/mantle/ledger/BookSides.js")
    const issued = standingOf(invoice.invoiceId).map(tx => tx.organizationPartyId)
    const expected = Object.values(books(invoice)).filter(partyId => !issued.length || issued.includes(partyId))
    requireAgain(removed, postings, adjustmentTotal(invoice, item).isZero() ? [] : expected)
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
;({reposted, adjustmentTotal, adjustmentReposted, books, posted, standing, result})
