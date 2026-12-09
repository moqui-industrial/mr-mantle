// A sales quote not yet placed moves only by its own verbs (SalesQuoteGuard.js; mr-marble plan/impl-r2-tierb.md, MR Upgrade round
// 2): place#Order, update#OrderStatus (as propose#Order calls it) and the order batch's apply#OrderBatchItem refuse it
// (QUOTE_VERB_REQUIRED), while a placed one is an order to them; approve#Order refuses an order in a status the flow does not
// approve from. The quote's own verbs still place and propose it (SalesQuoteIssue, SalesQuoteResponse, SalesPortal).
// Standalone: spec-local organizations and orders, as the administrator.
const prefix = "SQGRD"
const org = prefix + "_ORG"
const customer = prefix + "_CUST"
const QUOTE = prefix + "_QT"
const OPEN = prefix + "_SO"
const S = "mantle.order.OrderServices."

const call = (name, parameters) => ec.service.sync().name(name).parameters(parameters).disableAuthz().call() || {}
// a call in its own transaction, with the error it gave ("" when none)
function attempt(service, parameters) {
    ec.message.pushErrors()
    try {
        const out = ec.service.sync().name(service).parameters(parameters).requireNewTransaction(true).disableAuthz().call() || {}
        return Object.assign({}, out, {error: ec.message.hasError() ? ec.message.getErrorsString() : ""})
    } catch (error) {
        return {error: String(error.message || error)}
    } finally {
        ec.message.clearErrors()
        ec.message.popErrors()
    }
}
const status = orderId => ec.entity.find("mantle.order.OrderHeader").condition("orderId", orderId).disableAuthz().one().statusId
function order(orderId, orderPurposeEnumId) {
    call("create#mantle.order.OrderHeader", {
        orderId,
        orderPurposeEnumId,
        statusId: "OrderOpen",
        currencyUomId: "USD",
        entryDate: ec.user.nowTimestamp
    })
    call("create#mantle.order.OrderPart", {
        orderId,
        orderPartSeqId: "01",
        statusId: "OrderOpen",
        vendorPartyId: org,
        customerPartyId: customer
    })
}

spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        for (const [partyId, roleTypeId] of [
            [org, "OrgInternal"],
            [customer, "Customer"]
        ]) {
            call("create#mantle.party.Party", {partyId, partyTypeEnumId: "PtyOrganization"})
            call("create#mantle.party.Organization", {partyId, organizationName: partyId})
            call("create#mantle.party.PartyRole", {partyId, roleTypeId})
        }
        order(QUOTE, "OrpSalesQuote")
        order(OPEN, "OrpSalesOrder")
    }
})

feature(
    "a quote not yet placed is refused by place#Order, update#OrderStatus and the order batch; approve#Order refuses a draft",
    {
        when() {
            return {
                place: attempt(S + "place#Order", {orderId: QUOTE}),
                propose: attempt(S + "propose#Order", {orderId: QUOTE}),
                batch: attempt(S + "apply#OrderBatchItem", {operation: "close", orderId: QUOTE}),
                quoteStatus: status(QUOTE),
                approveDraft: attempt(S + "approve#Order", {orderId: OPEN}),
                openStatus: status(OPEN)
            }
        },
        then({place, propose, batch, quoteStatus, approveDraft, openStatus}) {
            place.error.includes("QUOTE_VERB_REQUIRED") && propose.error.includes("QUOTE_VERB_REQUIRED")
            batch.error.includes("QUOTE_VERB_REQUIRED")
            quoteStatus == "OrderOpen"
            approveDraft.error.includes("STATUS_INVALID") && openStatus == "OrderOpen"
        }
    }
)
