// How an invoice's lines round (mr-moqui plans/Big-Reviews1.md 3.6): each line, quantity × amount, half up to the digits
// of the invoice's currency (two for USD and EUR, three for KWD, none for JPY), as its order's lines (get#OrderItemTotal)
// and its GL item entries are, and the total is the sum of the rounded lines. get#InvoiceTotal, the print's totals
// (get#InvoicePrintInfo) and Marble's line totals read it.
//
// An invoice posted at two digits before lines rounded by the currency (the lines were rounded to two in every currency,
// and an invoice imported from Moqui Java was too) keeps those two digits: its posted receivable or payable is the
// two-digit sum, and a total recomputed at three or none would no longer be it. Such an invoice is known by its posting:
// the debits of its unreversed invoice transaction equal the two-digit sum of its lines and not the currency's sum. A
// currency of two digits has none, and costs no read. find#PrecisionReviewRecords (CurrencyServices) lists them.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {find} = lib
// the transaction types of an invoice's own posting (InvoiceAutoPostServices post#Invoice), not of an adjustment
const invoiceTransTypes = [
    "AttSalesInvoice",
    "AttVendRtnInvoice",
    "AttPurchaseInvoice",
    "AttCustRtnInvoice",
    "AttCreditMemo",
    "AttVendCreditMemo",
    "AttPayrollInvoice",
    "AttTaxInvoice",
    "AttGarnishmentInvoice",
    "AttCommissionInvoice"
]
// the digits a currency rounds to (its Uom's, else ISO 4217's, as ec.l10n.roundCurrency)
const digitsOf = currencyUomId => ec.l10n.roundCurrency(toDecimal("0.123456789"), currencyUomId || null).scale()
// a line's total at the digits given: quantity (one when none) by amount, half up
const lineTotal = (item, digits) =>
    toDecimal(item.quantity != null ? item.quantity : 1)
        .multiply(toDecimal(item.amount != null ? item.amount : 0))
        .setScale(digits, "HALF_UP")
const sumOf = (items, digits) => items.reduce((sum, item) => sum.add(lineTotal(item, digits)), toDecimal(0))
// the debits of the invoice's unreversed posting, or null when it has none
function postedTotal(invoiceId) {
    const trans = Array.from(
        find("mantle.ledger.transaction.AcctgTrans")
            .condition("invoiceId", invoiceId)
            .condition("acctgTransTypeEnumId", "in", invoiceTransTypes)
            .condition("reversedByAcctgTransId", "is-null", null)
            .condition("reverseOfAcctgTransId", "is-null", null)
            .selectField("acctgTransId")
            .orderBy("acctgTransId")
            .limit(1)
            .list()
    )[0]
    if (!trans) return null
    return Array.from(
        find("mantle.ledger.transaction.AcctgTransEntry", {acctgTransId: trans.acctgTransId, debitCreditFlag: "D"}).list()
    ).reduce((sum, entry) => sum.add(toDecimal(entry.amount ?? 0)), toDecimal(0))
}
// The digits the invoice's lines round to: its currency's, or two for one posted at two digits before (see above).
function lineDigits(invoiceId, currencyUomId, items) {
    const digits = digitsOf(currencyUomId)
    if (digits === 2 || !invoiceId) return digits
    const posted = postedTotal(invoiceId)
    if (posted == null) return digits
    const lines = Array.from(items || find("mantle.account.invoice.InvoiceItem", {invoiceId}).list()).filter(
        item => item.isAdjustment !== "Y"
    )
    const legacy = sumOf(lines, 2)
    return posted.eq(legacy) && !posted.eq(sumOf(lines, digits)) ? 2 : digits
}
// find#PrecisionReviewRecords: in each currency whose digits are not two, the invoices with a posting (their stored and
// recomputed totals, the digits their lines keep) and the orders whose stored grand total is not their lines' total by the
// currency; at most reviewLimit of each, newest first.
const reviewLimit = 1000
function review() {
    const currencyUomIds = Array.from(find("moqui.basic.Uom", {uomTypeEnumId: "UT_CURRENCY_MEASURE"}).selectField("uomId").list())
        .map(row => row.uomId)
        .filter(uomId => digitsOf(uomId) !== 2)
        .sort()
    if (!currencyUomIds.length) return {currencyUomIds, invoiceRows: [], orderRows: [], truncated: false}
    let truncated = false
    const invoiceIds = Array.from(
        find("mantle.ledger.transaction.AcctgTrans")
            .condition("acctgTransTypeEnumId", "in", invoiceTransTypes)
            .condition("amountUomId", "in", currencyUomIds)
            .condition("invoiceId", "is-not-null", null)
            .selectField("invoiceId")
            .distinct(true)
            .orderBy("-invoiceId")
            .limit(reviewLimit + 1)
            .list()
    ).map(row => row.invoiceId)
    if (invoiceIds.length > reviewLimit) truncated = true
    const invoiceRows = []
    for (const invoiceId of invoiceIds.slice(0, reviewLimit)) {
        const invoice = find("mantle.account.invoice.Invoice", {invoiceId}).one()
        if (!invoice) continue
        const items = Array.from(find("mantle.account.invoice.InvoiceItem", {invoiceId}).list())
        const digits = lineDigits(invoiceId, invoice.currencyUomId, items)
        const recomputedTotal = sumOf(items, digits)
        invoiceRows.push({
            invoiceId,
            currencyUomId: invoice.currencyUomId,
            statusId: invoice.statusId,
            invoiceTotal: invoice.invoiceTotal,
            recomputedTotal,
            postedTotal: postedTotal(invoiceId),
            lineDigits: digits,
            differs: invoice.invoiceTotal == null || !toDecimal(invoice.invoiceTotal).eq(recomputedTotal)
        })
    }
    const orderRows = []
    const orders = Array.from(
        find("mantle.order.OrderHeader")
            .condition("currencyUomId", "in", currencyUomIds)
            .selectField("orderId,currencyUomId,statusId,grandTotal")
            .orderBy("-orderId")
            .limit(reviewLimit * 5)
            .list()
    )
    for (const order of orders) {
        const linesTotal = toDecimal(lib.call("mantle.order.OrderServices.get#OrderTotals", {orderId: order.orderId}).grandTotal)
        if (order.grandTotal != null && toDecimal(order.grandTotal).eq(linesTotal)) continue
        if (orderRows.length >= reviewLimit) {
            truncated = true
            break
        }
        orderRows.push({
            orderId: order.orderId,
            currencyUomId: order.currencyUomId,
            statusId: order.statusId,
            grandTotal: order.grandTotal,
            linesTotal
        })
    }
    if (orders.length >= reviewLimit * 5) truncated = true
    return {currencyUomIds, invoiceRows, orderRows, truncated}
}
;({digitsOf, lineTotal, sumOf, lineDigits, postedTotal, invoiceTransTypes, review})
