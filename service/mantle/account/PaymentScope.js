// A refund or credit application has one audience even if it contributes to two balances.
// Resolve the source before storing any caller-supplied scope. Detached gateway records
// have no document audience and are available only to the gateway operation itself.
const {find, denied} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const fields = source => ({
    scopeFromPartyId: source?.fromPartyId || null,
    scopeToPartyId: source?.toPartyId || null,
    scopeOverrideOrgPartyId: source?.overrideOrgPartyId || null
})
function copy(row, original) {
    if (original && ["paymentId", "invoiceId", "toPaymentId", "toInvoiceId"].some(k =>
        (row.paymentApplicationId || original[k]) && (original[k] || null) !== (row[k] || null)))
        denied("SETTLEMENT_FIXED", "Reverse the original settlement before changing its document")
    const payment = !!row.paymentId
    let header
    if (payment || row.invoiceId) {
        const query = payment ? find("mantle.account.payment.Payment", {paymentId: row.paymentId}) :
            find("mantle.account.invoice.Invoice", {invoiceId: row.invoiceId})
        header = query.useCache(false).forNoKeyUpdate(true).one()
        if (!header) denied("DOCUMENT_UNAVAILABLE", "Choose an available payment or invoice")
    }
    if (row.paymentApplicationId && (header?.isGroupPayment === "Y" || row.sellerOrderId || row.sellerOrganizationPartyId))
        ec.resource.script("component://mr-mantle/service/mantle/account/GroupPayment.js").guardApplication(row, original)
    for (const [key, value] of Object.entries(fields(header))) row[key] = value
}
// What one book keeps of a payment, with the way that book's money moves: between two organizations the one that collects has
// the link it came by and its fraud evidence, the one that pays its budget and deductions
const KEPT = {PortalPaymentAttempt: "incoming", PaymentFraudEvidence: "incoming", PaymentBudgetAllocation: "outgoing", Deduction: "outgoing"}
function bookOf(paymentId, legRole) {
    if (!paymentId) return null
    const books = Array.from(find("mantle.account.payment.PaymentOrganization", {paymentId}).useCache(false).list())
    const organizations = [...new Set(books.map(row => row.organizationPartyId))]
    return organizations.length === 1 ? organizations[0] : books.find(row => row.legRole === legRole)?.organizationPartyId || null
}
function book(row, legRole) {
    row.organizationPartyId = bookOf(row.paymentId, legRole)
}
// A check is written on its account owner's book
function check(row) {
    const owner = find("mantle.account.method.PaymentMethod", {paymentMethodId: row.paymentMethodId}).one()?.ownerPartyId
    const internal = owner && find("mantle.party.PartyRole", {partyId: owner, roleTypeId: "OrgInternal"}).one()
    row.organizationPartyId = internal ? owner : null
}
// The authorized parent edit can remove the caller from the old audience. Update only
// its own dependents, including those no longer visible through the caller's filter.
function refresh(row, original) {
    if (!original || ["fromPartyId", "toPartyId", "overrideOrgPartyId"].every(k => row[k] === original[k])) return
    if (!row.paymentId) {
        find("mantle.account.payment.PaymentApplication", {invoiceId: row.invoiceId}).condition("paymentId", "is-null", null)
            .updateAll(fields(row))
        return
    }
    find("mantle.record.RecordContent", {recordEntityName: "mantle.account.payment.Payment", recordId: row.paymentId})
        .updateAll(ec.resource.script("component://mr-mantle/service/mantle/record/RecordContent.js").scope(row))
    for (const entity of ["payment.PaymentApplication", "method.PaymentGatewayResponse"])
        find("mantle.account." + entity, {paymentId: row.paymentId}).updateAll(fields(row))
    for (const [entity, legRole] of Object.entries(KEPT))
        find("mantle.account.payment." + entity, {paymentId: row.paymentId})
            .updateAll({organizationPartyId: bookOf(row.paymentId, legRole)})
}
;({copy, refresh, book, check})
