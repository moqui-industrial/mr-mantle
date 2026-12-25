// Which of a document's books, from and to, a posting is made in. A book that has the posting keeps it. A document that stands in
// one of the two only (the other company got its accounting settings later) is completed in the other by a person's own post or
// repost of it, never by what follows from other work on it: a payment unapplied, an invoice whose status goes back to issued.
const {ruleBeneath, personCall, denied} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
// For post#Invoice and post#Payment, from their own actions: whether the sides that wait are posted, when some posting stands
const completes = standing => !standing.length || !ruleBeneath()
// What belongs to a document (an application to its payment's cash, an adjustment to its invoice) goes in the books that document is
// in; into the other with the document itself. found: the sides that have the posting; document: the sides the document is in
const follows = (found, document) => ({from: found.from || !document.from, to: found.to || !document.to})
// bookSide is these services' own: a person posts a document in each of its books
function requireWhole(bookSide) {
    if (bookSide && personCall()) denied("BOOK_SIDE_DENIED", "A document is posted in each of its books, not in one that is chosen")
}
;({completes, follows, requireWhole})
