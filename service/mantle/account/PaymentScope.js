// A refund or credit application has one audience even if it contributes to two balances.
// Resolve the source before storing any caller-supplied scope. Detached gateway records
// have no document audience and are available only to the gateway operation itself.
const {find, denied, active} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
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
// the link it came by, the one that pays its deductions
const KEPT = {PortalPaymentAttempt: "incoming", Deduction: "outgoing"}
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
// The payment gateways only other organizations use: those it is permitted for (PaymentGatewayOrganization) and those of the
// stores that take payments through it. One that nobody uses yet is anybody's to set up (GatewayConnections.js
// paymentGatewayHidden).
function othersGateways(organizationIds) {
    const own = new Set(Array.from(organizationIds || []))
    const all = (entity, fields) => Array.from(find(entity).selectField(fields).list())
    const stores = new Map(
        all("mantle.product.store.ProductStore", "productStoreId,organizationPartyId").map(row => [row.productStoreId, row])
    )
    const uses = all("mantle.account.method.PaymentGatewayOrganization", "paymentGatewayConfigId,organizationPartyId").concat(
        all("mantle.product.store.ProductStorePaymentGateway", "paymentGatewayConfigId,productStoreId").map(row => ({
            paymentGatewayConfigId: row.paymentGatewayConfigId,
            organizationPartyId: stores.get(row.productStoreId)?.organizationPartyId
        }))
    )
    const mine = new Set(uses.filter(use => own.has(use.organizationPartyId)).map(use => use.paymentGatewayConfigId))
    return Array.from(new Set(uses.map(use => use.paymentGatewayConfigId))).filter(id => id && !mine.has(id)).sort()
}
// Whether a payment of the organization may go through a gateway: by its own binding, current and not disabled, or, with none, by a
// store of it that takes payments through the gateway. One nobody is bound to is no organization's.
function usesGateway(organizationPartyId, paymentGatewayConfigId) {
    const all = (entity, conditions) => Array.from(find(entity, conditions).useCache(false).list())
    const own = all("mantle.account.method.PaymentGatewayOrganization", {organizationPartyId, paymentGatewayConfigId})
    if (own.length) return own.some(row => row.disabled !== "Y" && active(row))
    const stores = all("mantle.product.store.ProductStorePaymentGateway", {paymentGatewayConfigId}).map(row => row.productStoreId)
    return (
        stores.length > 0 &&
        find("mantle.product.store.ProductStore", {organizationPartyId}).condition("productStoreId", "in", stores).count() > 0
    )
}
;({copy, refresh, book, check, othersGateways, usesGateway})
