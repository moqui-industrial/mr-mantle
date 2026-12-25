// A sales quote's status is its own verbs' (SalesQuoteServices.propose#Quote; SalesQuoteIssueServices respond#, withdraw#,
// revise#Quote; MR Upgrade round 2, mr-marble plan/impl-r2-tierb.md): an order of purpose OrpSalesQuote that is not placed is
// placed only by its acceptance and moved only by those verbs, which run their native steps (propose#Order, place#Order,
// update#OrderStatus) inside asQuoteVerb. The generic verbs (OrderServices.update#OrderStatus, place#Order and the order batch's
// apply#OrderBatchItem) ask refusal() and refuse a quote outside it, so a direct call cannot propose a quote without its checks or
// place one without an acceptance. The line, part and header primitives (create#, update#, delete#OrderItem, update#OrderPart, update#OrderHeader,
// add#OrderProductQuantity), cancel# and reject#Order and #OrderPart, the promotion codes and the order changes ask refusalOf() the
// same: a quote's lines are store#QuoteLine's and delete#QuoteLine's, its close Withdraw's and Decline's. The Sales quote modules
// (SalesQuotes.js, SalesQuoteIssues.js, SalesQuoteRequests.js, SalesQuoteTemplates.js, SalesApprovals.js, SalesPortal.js) run each
// operation inside asQuoteModule, so what they call on a quote passes. A quote template (OrpSalesQuoteTemplate) keeps
// update#OrderStatus' own rule. CC0 plus patent grant.
const QUOTE_PURPOSE = "OrpSalesQuote"
const CLAIM = "SalesQuoteVerb"
// a Sales quote module's operation: any quote it acts on (a new one has no id yet)
const ANY = "*"

// Whether the order is a sales quote not yet placed
const unplacedQuote = order => !!order && order.orderPurposeEnumId === QUOTE_PURPOSE && !order.placedDate
// Runs work as a quote verb of the order (its native status steps pass the generic verbs' refusal)
function asQuoteVerb(orderId, work) {
    const shared = ec.context.sharedMap,
        before = shared[CLAIM]
    shared[CLAIM] = String(orderId)
    try {
        return work()
    } finally {
        if (before == null) delete shared[CLAIM]
        else shared[CLAIM] = before
    }
}
// Runs work as an operation of a Sales quote module (every quote it reaches passes the generic verbs' refusal)
const asQuoteModule = work => asQuoteVerb(ANY, work)
const claimed = orderId => [ANY, String(orderId)].includes(ec.context.sharedMap[CLAIM])
// The refusal of a generic verb on an unplaced sales quote outside its own verbs ("QUOTE_VERB_REQUIRED: ..."), or null
function refusal(order) {
    if (!unplacedQuote(order) || claimed(order.orderId)) return null
    return (
        "QUOTE_VERB_REQUIRED: Order " +
        order.orderId +
        " is a quote: it is proposed, sent, accepted (placed as an order), withdrawn or revised by the quote's own verbs"
    )
}

// refusal() of the order by its id (none for a missing one: the verb answers that itself)
function refusalOf(orderId) {
    if (orderId == null || orderId === "" || ec.context.sharedMap[CLAIM] === ANY) return null
    return refusal(ec.entity.find("mantle.order.OrderHeader").condition("orderId", String(orderId)).disableAuthz().one())
}

;({QUOTE_PURPOSE, unplacedQuote, asQuoteVerb, asQuoteModule, refusal, refusalOf})
