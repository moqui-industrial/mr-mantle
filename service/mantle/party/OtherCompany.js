// What follows from a person's work for another company of ours: a warehouse packs, ships and receives for a sister company, a
// cancelled line leaves a shipment in its name. The order's completion, the invoices and the notices are that company's, which the
// user has no part in: a service that has checked what the user works on (the shipment, the order, the asset) runs them here as
// the system, with all they start in turn. Such records name no user of their own: who the work is for is kept with it (worker),
// as the drafter of an invoice (InvoiceOrganizations.js), as who issued or received stock (userId) and in the reason of a status
// change or a reservation's stock detail (reason). A single write of a record is ScriptLib's uncheckedCall.
// What is of an organization of the user's, or of outside parties only, runs as the user.
const {one, rows, rowsIn, call} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {scope, owns} = ec.resource.script("component://mr-mantle/service/mantle/facility/FacilityScope.js")
const internal = partyId => !!one("mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"})
const WORKER = "OtherCompany.workerUserId"
// PostingGuard.js TAKEN_PAYMENT and GroupPayment.js WORK
const MARKS = ["PaymentMoneyTaken", "GroupPaymentWork"]
// The user the system does this work for; null when a user does it, or the system on its own
const worker = () => (ec.user.userId ? null : ec.context.sharedMap[WORKER] || null)
// Who does the work, for a record that names its user
const userId = () => ec.user.userId || worker()
// What the history of a change made here says of them, as StockOwnership.js issue says it; null where the record names its user
const reason = () => (worker() ? "Changed by user " + worker() : null)
// Whether a user works on deals (for each record the parties it is between) of which one is another company's. An administrator of
// an area is of every company there and of no other in the rest: what follows a warehouse's or an order's work ends in the books, so
// it asks both areas, stock asks the warehouse's (STOCK) and a posting the books' (BOOKS)
const STOCK = ["WAREHOUSE"]
const BOOKS = ["ACCOUNTING"]
function areOthers(deals, areas = [...STOCK, ...BOOKS]) {
    if (!ec.user.userId) return false
    const ours = deals.map(deal => deal.filter(Boolean)).filter(partyIds => partyIds.some(internal))
    return !!ours.length && areas.some(area => {
        const userScope = scope(area)
        return ours.some(partyIds => !partyIds.some(partyId => owns(userScope, partyId)))
    })
}
// Work that is another company's, for a service that has found so itself
function runForOther(work) {
    const workerUserId = userId()
    return ec.artifactExecution.runAsSystem(() => {
        // the shared map of the system's own scope, gone with it
        ec.context.sharedMap[WORKER] = workerUserId
        return work()
    })
}
// The work, for deals
const run = (deals, work, areas) => (areOthers(deals, areas) ? runForOther(work) : work())
function partsOf(orderIds) {
    const parts = rowsIn("mantle.order.OrderPart", "orderId", [...new Set(orderIds.filter(Boolean))])
    return parts.map(part => [part.vendorPartyId, part.customerPartyId])
}
function dealsOfShipment(shipmentId) {
    const shipment = one("mantle.shipment.Shipment", {shipmentId})
    const orderIds = rows("mantle.shipment.ShipmentItemSource", {shipmentId}).map(source => source.orderId)
    return [[shipment?.fromPartyId, shipment?.toPartyId], ...partsOf(orderIds)]
}
// A service for the deals, for an order and for a shipment (with the orders on it): its results
const callFor = (deals, name, parameters) => run(deals, () => call(name, parameters))
const callForOrder = (orderId, name, parameters) => callFor(partsOf([orderId]), name, parameters)
const callForShipment = (shipmentId, name, parameters) => callFor(dealsOfShipment(shipmentId), name, parameters)
// Whether the shipment is another company's, for a service that calls itself again for it once it has checked what the user names: of
// the areas callForShipment asks
const isOthersShipment = shipmentId => areOthers(dealsOfShipment(shipmentId))
// Whether an organization is another company's, for stock work that is done in its name alone
const isOthers = partyId => areOthers([[partyId]], STOCK)
// The same for stock whose movement is posted in its owner's books: another company's by the warehouse or by the books
const isOthersStock = partyId => areOthers([[partyId]])
// Less of a reservation, whose order and asset may each be another company's
function reduceReservation(parameters) {
    const {orderId, assetId} = one("mantle.product.issuance.AssetReservation", {assetReservationId: parameters.assetReservationId})
    const asset = one("mantle.product.asset.Asset", {assetId})
    const deals = [...partsOf([orderId]), [asset?.ownerPartyId]]
    return run(deals, () => call("mantle.product.AssetServices.reduce#AssetReservation", parameters), STOCK)
}
// The invoice of a cancelled shipment
const cancelInvoice = ({invoiceId, fromPartyId, toPartyId}) =>
    run([[fromPartyId, toPartyId]], () =>
        call("update#mantle.account.invoice.Invoice", {invoiceId, statusId: "InvoiceCancelled", statusId_changeReason: reason()}),
        BOOKS
    )
// Work in one company's books for a document that the user may change: each transaction is in one company's, and a document between
// two companies of ours has one in each. What another company's books refuse names it (PostingGuard.js refuse).
function inBooks(organizationPartyId, work) {
    if (!areOthers([[organizationPartyId]], BOOKS)) return work()
    // the marks that the payment's own workflow set for its postings hold there too
    const marks = MARKS.map(mark => [mark, ec.context.sharedMap[mark]]).filter(([, value]) => value)
    return run([[organizationPartyId]], () => {
        for (const [mark, value] of marks) ec.context.sharedMap[mark] = value
        return work()
    }, BOOKS)
}
// Both organizations of a document are locked before the first book of the two is changed, in one order whoever works on it
// (OrganizationSettlements.js), as each posting locks its own. inOrder: transactions of a document, locked so, in that order.
const lockBooks = organizationPartyIds =>
    ec.resource.script("component://mr-mantle/service/mantle/account/OrganizationSettlements.js").lockOrganizations(...organizationPartyIds)
function inOrder(transactions) {
    const organizationPartyIds = [...new Set(Array.from(transactions, tx => tx.organizationPartyId))].sort()
    if (organizationPartyIds.length > 1) lockBooks(organizationPartyIds)
    return organizationPartyIds.flatMap(partyId => Array.from(transactions).filter(tx => tx.organizationPartyId === partyId))
}
// The posting of a document whose two books, from and to, are not both the user's: the service once for each side that waits
// (bookSide), each in its company's name; one that makes no posting refuses the whole. Null when the service posts both itself.
function postSides(name, parameters, books, waiting) {
    if (!books.from || !books.to) return null
    if (waiting.from && waiting.to && books.from !== books.to) lockBooks([books.from, books.to])
    if (!areOthers([[books.from], [books.to]], BOOKS)) return null
    const {requirePosted} = ec.resource.script("component://mr-mantle/service/mantle/ledger/BookSides.js")
    const posted = {}
    for (const bookSide of ["from", "to"]) {
        if (!waiting[bookSide]) continue
        const made = inBooks(books[bookSide], () => call(name, {...parameters, bookSide}))
        requirePosted(made.acctgTransId || made[bookSide + "AcctgTransId"], books[bookSide])
        posted[bookSide] = made
    }
    return posted
}
// The reversal of a document's posting, or the end of one not posted. In another company's books it is posted or the document's change
// is refused, both books alike: the user cannot finish there what an error journal keeps.
const reversePosting = ({acctgTransId, organizationPartyId}, reversalDate = null) =>
    inBooks(organizationPartyId, () => {
        const made = call("mantle.ledger.LedgerServices.post#ReverseAcctgTrans", {
            acctgTransId,
            deleteIfNotPosted: true,
            reviewed: true,
            reversalDate,
            changeReason: reason()
        })
        const original = worker() && one("mantle.ledger.transaction.AcctgTrans", {acctgTransId})
        if (original && !original.reversedByAcctgTransId) {
            const {denied, partyName} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
            denied("REVERSAL_NOT_POSTED", "The posting cannot be reversed in the books of " + partyName(organizationPartyId) +
                ": its accounting has to open the period or correct the accounts first")
        }
        return made
    })
// The postings of a document that its repost takes out and makes again: those in the books the user works in. What stands in another
// company's book is kept, as each book is made from the document alone.
const ownPostings = transactions => Array.from(transactions).filter(tx => !areOthers([[tx.organizationPartyId]], BOOKS))
// A document's posting taken out before it is posted again; in another company's books, where an amount of the document changed or its
// cash is unapplied, the log of the transaction keeps who that was for, as the new one does (LedgerServices.xml create#AcctgTrans)
const removePosting = ({acctgTransId, organizationPartyId}) =>
    inBooks(organizationPartyId, () => {
        if (reason()) call("update#mantle.ledger.transaction.AcctgTrans", {acctgTransId, changeReason: reason()})
        call("mantle.ledger.LedgerServices.unpost#AcctgTrans", {acctgTransId})
        call("mantle.ledger.LedgerServices.delete#AcctgTrans", {acctgTransId})
    })
;({worker, userId, reason, run, runForOther, callFor, callForOrder, callForShipment, isOthers, isOthersStock, isOthersShipment, reduceReservation,
    cancelInvoice, inBooks, inOrder, postSides, reversePosting, ownPostings, removePosting})
