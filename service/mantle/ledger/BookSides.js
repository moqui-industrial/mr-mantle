// Which of a document's books, from and to, a posting is made in. A book that has the posting keeps it. A document that stands in
// one of the two only (the other company got its accounting settings later) is completed in the other by a person's own post or
// repost of it, never by what follows from other work on it: a payment unapplied, an invoice whose status goes back to issued.
const {ruleBeneath, personCall, denied, partyName, ms} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
// For post#Invoice and post#Payment, from their own actions: whether the sides that wait are posted, when some posting stands. Asked
// once of a document: a call for one side (bookSide) is of a caller that has decided it, and by then the first side may stand.
const completes = (standing, bookSide) => !!bookSide || !standing.length || !ruleBeneath()
// A side that was to be posted, or posted again, is: else the document's change is refused as a whole.
function requirePosted(isPosted, organizationPartyId) {
    if (!isPosted) denied("BOOK_NOT_POSTED", "The document was not posted in the books of " + partyName(organizationPartyId) +
        "; nothing of the change is kept")
}
// After a repost, as removed: each book it took a posting out of has one again, if it is still one of the document's (expected, the
// organizations it is posted for now: none for one of no amount) and the organization still has accounting settings
function requireAgain(removed, standing, expected) {
    const {postingPreference} = ec.resource.script("component://mr-mantle/service/mantle/ledger/OrganizationPolicies.js")
    const books = transactions => new Set(Array.from(transactions, tx => tx.organizationPartyId))
    const posted = books(standing)
    for (const organizationPartyId of books(removed))
        if (expected.includes(organizationPartyId) && postingPreference(organizationPartyId))
            requirePosted(posted.has(organizationPartyId), organizationPartyId)
}
// After a repost that kept another company's posting of the document: tells whose book has it at another amount, day or currency.
// amountOf: a posting's amount in the document's currency
function tellKept(kept, name, {date, amount, currencyUomId}, amountOf) {
    for (const tx of kept) {
        const agrees = ms(tx.transactionDate) === ms(date) && (tx.originalCurrencyUomId || tx.amountUomId) === currencyUomId &&
            amountOf(tx).eq(ec.l10n.roundCurrency(amount, currencyUomId))
        if (!agrees) ec.message.addMessage(name + " has another amount, date or currency in the books of " + partyName(tx.organizationPartyId) +
            ": it has to be posted again there, by a user of that company", "warning")
    }
}
// What belongs to a document (an application to its payment's cash, an adjustment to its invoice) goes in the books that document is
// in; into the other with the document itself. found: the sides that have the posting; document: the sides the document is in
const follows = (found, document) => ({from: found.from || !document.from, to: found.to || !document.to})
// bookSide is these services' own: a person posts a document in each of its books
function requireWhole(bookSide) {
    if (bookSide && personCall()) denied("BOOK_SIDE_DENIED", "A document is posted in each of its books, not in one that is chosen")
}
;({completes, follows, requireWhole, requirePosted, requireAgain, tellKept})
