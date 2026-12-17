// A credit memo runs in the opposite physical direction, on the same book as its source.
// Stored totals remain positive. Aging, reconciliation and statements present the signed balance.
const credit = row => row.invoiceTypeEnumId === "InvoiceCreditMemo"
const signed = (row, value) => toDecimal(value ?? 0).multiply(credit(row) ? -1 : 1)
const counterparty = (row, payable) => payable !== credit(row) ? row.fromPartyId : row.toPartyId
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
    const memo = is("invoiceTypeEnumId", "InvoiceCreditMemo")
    let q = query.condition("organizationPartyId", organizationPartyId).condition("direction", payable ? "payable" : "receivable")
    // A self-issued payable credit is finalized directly. A received supplier bill still needs approval.
    q = payable
        ? q.condition(any(cf.makeCondition("statusId", "in", bills), both(memo, is("statusId", "InvoiceFinalized"))))
        : q.condition("statusId", "in", statuses)
    if (!partyId) return q
    const ordinary = any(cf.makeCondition("invoiceTypeEnumId", "not-equals", "InvoiceCreditMemo"),
        cf.makeCondition("invoiceTypeEnumId", "is-null", null))
    return q.condition(any(both(memo, is(payable ? "toPartyId" : "fromPartyId", partyId)),
        both(ordinary, is(payable ? "fromPartyId" : "toPartyId", partyId))))
}
;({signed, counterparty, scope, openStatuses, issuedStatuses, postedStatuses})
