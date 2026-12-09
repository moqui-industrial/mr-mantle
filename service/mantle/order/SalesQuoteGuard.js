// A sales quote's status is its own verbs' (SalesQuoteServices.propose#Quote; SalesQuoteIssueServices respond#, withdraw#,
// revise#Quote; MR Upgrade round 2, mr-marble plan/impl-r2-tierb.md): an order of purpose OrpSalesQuote that is not placed is
// placed only by its acceptance and moved only by those verbs, which run their native steps (propose#Order, place#Order,
// update#OrderStatus) inside asQuoteVerb. The generic verbs (OrderServices.update#OrderStatus, place#Order and the order batch's
// apply#OrderBatchItem) ask refusal() and refuse a quote outside it, so a direct call cannot propose a quote without its checks or
// place one without an acceptance. A quote template (OrpSalesQuoteTemplate) keeps update#OrderStatus' own rule. CC0 plus patent
// grant.
const QUOTE_PURPOSE = "OrpSalesQuote"
const CLAIM = "SalesQuoteVerb"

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
// The refusal of a generic verb on an unplaced sales quote outside its own verbs ("QUOTE_VERB_REQUIRED: ..."), or null
function refusal(order) {
    if (!unplacedQuote(order) || ec.context.sharedMap[CLAIM] === String(order.orderId)) return null
    return (
        "QUOTE_VERB_REQUIRED: Order " +
        order.orderId +
        " is a quote: it is proposed, sent, accepted (placed as an order), withdrawn or revised by the quote's own verbs"
    )
}

;({QUOTE_PURPOSE, unplacedQuote, asQuoteVerb, refusal})
