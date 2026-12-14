// A credit memo runs in the opposite physical direction, on the same book as its source.
// Stored totals remain positive. Aging, reconciliation and statements present the signed balance.
const credit = row => row.invoiceTypeEnumId === "InvoiceCreditMemo"
const signed = (row, value) => toDecimal(value ?? 0).multiply(credit(row) ? -1 : 1)
const counterparty = (row, payable) => payable !== credit(row) ? row.fromPartyId : row.toPartyId
const statuses = ["InvoiceFinalized", "InvoiceSent", "InvoiceAcked", "InvoicePmtRecvd", "InvoiceWriteOff"]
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
;({signed, counterparty, scope})
