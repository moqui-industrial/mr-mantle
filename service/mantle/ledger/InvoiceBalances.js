// A credit runs in the opposite physical direction, on the same book as its source: a credit memo, and a return's
// (InvoiceReturn) whose book has it that way round: a customer's on our receivables. On our payables it is what we owe the
// customer, no credit. Stored totals remain positive. Aging, reconciliation and statements present the signed balance.
// Takes an invoice with its book (organizationPartyId, direction).
const isCredit = row =>
    row.invoiceTypeEnumId === "InvoiceCreditMemo" ||
    (row.invoiceTypeEnumId === "InvoiceReturn" &&
        !!row.organizationPartyId &&
        (row.direction === "receivable" ? row.toPartyId : row.fromPartyId) === row.organizationPartyId)
// The same as a condition of a find with the book: the credits, or with false every other invoice.
function creditCondition(credits = true) {
    const cf = ec.entity.conditionFactory
    const is = (field, value) => cf.makeCondition(field, "equals", value)
    const any = (...conditions) => cf.makeCondition(conditions, "or")
    const all = (...conditions) => cf.makeCondition(conditions, "and")
    const organizationAt = operator =>
        any(
            all(is("direction", "receivable"), cf.makeConditionToField("toPartyId", operator, "organizationPartyId")),
            all(is("direction", "payable"), cf.makeConditionToField("fromPartyId", operator, "organizationPartyId"))
        )
    const isReturn = is("invoiceTypeEnumId", "InvoiceReturn")
    if (credits) return any(is("invoiceTypeEnumId", "InvoiceCreditMemo"), all(isReturn, organizationAt("equals")))
    return any(
        cf.makeCondition("invoiceTypeEnumId", "is-null", null),
        cf.makeCondition("invoiceTypeEnumId", "not-in", ["InvoiceCreditMemo", "InvoiceReturn"]),
        all(isReturn, organizationAt("not-equals"))
    )
}
const signed = (row, value) => toDecimal(value ?? 0).multiply(isCredit(row) ? -1 : 1)
const counterparty = (row, payable) => payable !== isCredit(row) ? row.fromPartyId : row.toPartyId
// A receivable invoice's status sets (Big-Reviews1 3.4, R-B1-9), one each of three meanings: open, issued to the customer and
// not yet paid or written off (collections, credit, settlement); issued, one the customer has (open or paid: portals, a copy
// sent); posted, every one the books count (issued or written off: the aging, sales and tax reports; a written-off
// invoice was a sale, its loss is the write-off). A bill's statuses are its own (bills).
const openStatuses = ["InvoiceFinalized", "InvoiceSent", "InvoiceAcked"]
const issuedStatuses = [...openStatuses, "InvoicePmtRecvd"]
const postedStatuses = [...issuedStatuses, "InvoiceWriteOff"]
const statuses = postedStatuses
const bills = ["InvoiceApproved", "InvoicePmtSent", "InvoiceBilledThrough"]

function scope(query, organizationPartyId, payable, partyId = null) {
    const cf = ec.entity.conditionFactory
    const is = (field, value) => cf.makeCondition(field, "equals", value)
    const any = (...conditions) => cf.makeCondition(conditions, "or")
    const both = (...conditions) => cf.makeCondition(conditions, "and")
    const credit = creditCondition()
    let q = query.condition("organizationPartyId", organizationPartyId).condition("direction", payable ? "payable" : "receivable")
    // A self-issued payable credit is finalized directly. A received supplier bill still needs approval.
    q = payable
        ? q.condition(any(cf.makeCondition("statusId", "in", bills), both(credit, is("statusId", "InvoiceFinalized"))))
        : q.condition("statusId", "in", statuses)
    if (!partyId) return q
    return q.condition(any(both(credit, is(payable ? "toPartyId" : "fromPartyId", partyId)),
        both(creditCondition(false), is(payable ? "fromPartyId" : "toPartyId", partyId))))
}
;({isCredit, creditCondition, signed, counterparty, scope, openStatuses, issuedStatuses, postedStatuses})
