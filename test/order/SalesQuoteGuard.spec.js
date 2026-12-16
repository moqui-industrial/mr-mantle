// A sales quote not yet placed moves only by its own verbs (SalesQuoteGuard.js; mr-marble plan/impl-r2-tierb.md, MR Upgrade round
// 2): place#Order, update#OrderStatus (as propose#Order calls it) and the order batch's apply#OrderBatchItem refuse it
// (QUOTE_VERB_REQUIRED), while a placed one is an order to them; approve#Order refuses an order in a status the flow does not
// approve from; the line, part, cancel and promotion code primitives and the order changes refuse it too, while withdraw#Quote and
// a declined respond#Quote still close a proposed quote and end its issue. The quote's own verbs still place, propose and edit
// it (SalesQuoteIssue, SalesQuoteResponse, SalesQuoteDrafts, SalesPortal).
// Standalone: spec-local organizations and orders, as the administrator.
const prefix = "SQGRD"
const org = prefix + "_ORG"
const customer = prefix + "_CUST"
const QUOTE = prefix + "_QT"
const OPEN = prefix + "_SO"
const WITHDRAWN = prefix + "_QW"
const DECLINED = prefix + "_QD"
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
function order(orderId, orderPurposeEnumId, statusId = "OrderOpen") {
    call("create#mantle.order.OrderHeader", {
        orderId,
        orderPurposeEnumId,
        statusId,
        currencyUomId: "USD",
        entryDate: ec.user.nowTimestamp
    })
    call("create#mantle.order.OrderPart", {
        orderId,
        orderPartSeqId: "01",
        statusId,
        vendorPartyId: org,
        validThruDate: new Date(Date.now() + 10 * 86400000),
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
        // two proposed quotes, each with its issue standing at its revision (as send#Quote leaves it)
        for (const orderId of [WITHDRAWN, DECLINED]) {
            order(orderId, "OrpSalesQuote", "OrderProposed")
            const revision = ec.entity
                .find("mantle.order.OrderHeader")
                .condition("orderId", orderId)
                .disableAuthz()
                .one().orderRevision
            call("create#mantle.sales.quote.SalesQuoteIssue", {
                salesQuoteIssueId: orderId,
                orderId,
                orderPartSeqId: "01",
                orderRevision: revision ?? 1,
                organizationPartyId: org,
                customerPartyId: customer,
                issuedDate: new Date(Date.now() - 60000),
                validFromDate: new Date(Date.now() - 60000),
                validThruDate: new Date(Date.now() + 10 * 86400000),
                issuedByUserId: ec.user.userId
            })
        }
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

feature("a quote's lines, part, codes, changes and close are refused by the primitives; withdraw and decline end its issue", {
    when() {
        const revision = orderId =>
            ec.entity.find("mantle.order.OrderHeader").condition("orderId", orderId).disableAuthz().one().orderRevision
        const issue = issueId =>
            ec.entity.find("mantle.sales.quote.SalesQuoteIssue").condition("salesQuoteIssueId", issueId).disableAuthz().one()
        return {
            cancel: attempt(S + "cancel#Order", {orderId: WITHDRAWN}),
            cancelPart: attempt(S + "cancel#OrderPart", {orderId: WITHDRAWN, orderPartSeqId: "01"}),
            item: attempt(S + "create#OrderItem", {
                orderId: QUOTE,
                orderPartSeqId: "01",
                itemTypeEnumId: "ItemShipping",
                quantity: 1,
                unitAmount: 5
            }),
            part: attempt(S + "update#OrderPart", {orderId: QUOTE, orderPartSeqId: "01", priority: 3}),
            added: attempt(S + "add#OrderProductQuantity", {
                orderId: QUOTE,
                orderPartSeqId: "01",
                productId: "DEMO_1_1",
                quantity: 1
            }),
            code: attempt("mantle.product.PromotionServices.add#OrderPromoCode", {orderId: QUOTE, promoCode: "NONE"}),
            change: attempt("mantle.order.OrderChangeServices.save#OrderChange", {
                orderId: QUOTE,
                orderChangeKindEnumId: "OckQuantity",
                reason: "Spec",
                lines: []
            }),
            afterCancel: status(WITHDRAWN),
            withdraw: attempt("mantle.order.SalesQuoteIssueServices.withdraw#Quote", {
                orderId: WITHDRAWN,
                orderRevision: revision(WITHDRAWN) ?? 1,
                reason: "Spec withdrawn"
            }),
            decline: attempt("mantle.order.SalesQuoteIssueServices.respond#Quote", {
                orderId: DECLINED,
                responseType: "decline",
                reason: "Spec declined",
                operationKey: "sqgrd-decline"
            }),
            withdrawn: status(WITHDRAWN),
            declined: status(DECLINED),
            withdrawnIssue: issue(WITHDRAWN),
            declinedIssue: issue(DECLINED)
        }
    },
    then({
        cancel,
        cancelPart,
        item,
        part,
        added,
        code,
        change,
        afterCancel,
        withdraw,
        decline,
        withdrawn,
        declined,
        withdrawnIssue,
        declinedIssue
    }) {
        cancel.error.includes("QUOTE_VERB_REQUIRED") &&
            cancelPart.error.includes("QUOTE_VERB_REQUIRED") &&
            afterCancel == "OrderProposed"
        item.error.includes("QUOTE_VERB_REQUIRED") &&
            part.error.includes("QUOTE_VERB_REQUIRED") &&
            added.error.includes("QUOTE_VERB_REQUIRED")
        code.error.includes("QUOTE_VERB_REQUIRED")
        change.error.includes("QUOTE_VERB_REQUIRED")
        withdraw.error == "" && withdrawn == "OrderCancelled" && withdrawnIssue.endedDate != null
        decline.error == "" && declined == "OrderCancelled" && declinedIssue.endedDate != null
    }
})
