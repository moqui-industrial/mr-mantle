// The card of a payment method at the payment gateway that keeps it (gatewayCimId): removed there when the method ends, by
// delete#PaymentMethod (AccountingPayment.secas.xml), a save of its end date (update#PaymentMethodMutable and
// update#BankAccountMutable) or the last open payment of a method that ended (checkDelete#PaymentPaymentMethods), these two once
// the change is committed (remove#EndedGatewayCard), and before the method's rows go (expunge#PaymentMethod). A card stays while
// another method of it is in use or a payment of any of its methods is open, as an edit makes a new method of the same card; the
// card of one order alone goes by its order (CardEntries.js, which calls remove itself). Each gateway's service clears the
// reference here once the card is gone there; where it fails, it keeps the reference and warns, so that the removal can be asked
// again.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {find, one, rows, active, call, denied} = lib
const {rowsIn} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const METHOD = "mantle.account.method.PaymentMethod"
const PAYMENT = "mantle.account.payment.Payment"
const openPayments = ["PmntProposed", "PmntPromised", "PmntAuthorized", "PmntDeclined"]
const removals = {
    PgtAuthorizeNet: "mantle.ext.account.gateway.AuthorizeNetServices.delete#CustomerPaymentProfile",
    PgtPayTrace: "mantle.ext.account.gateway.PayTraceServices.delete#CustomerPaymentProfile"
}
// The service that removes the card at the method's gateway, or null: the test gateway's own cards, else by the gateway's type.
function removalOf({gatewayCimId, paymentGatewayConfigId}) {
    if (String(gatewayCimId || "").startsWith("TEST-CARD-")) return "mantle.account.PaymentTestServices.remove#TestCard"
    if (!gatewayCimId || !paymentGatewayConfigId) return null
    const gateway = one("mantle.account.method.PaymentGatewayConfig", {paymentGatewayConfigId})
    return removals[gateway?.paymentGatewayTypeEnumId] || null
}
// Whether the card of a method is still needed: by another method that has not ended, none of those that go with it, as the one
// an edit made is, or by an open payment of any method of the card.
function needed({gatewayCimId, gatewayCustomerId, paymentGatewayConfigId}, goingIds) {
    if (!gatewayCimId) return false
    const same = rows(METHOD, {gatewayCimId, gatewayCustomerId, paymentGatewayConfigId})
    if (same.some(row => active(row) && !goingIds.includes(row.paymentMethodId))) return true
    const ids = same.map(row => row.paymentMethodId)
    return find(PAYMENT).condition("paymentMethodId", "in", ids).condition("statusId", "in", openPayments).count() > 0
}
// Removes the card of a method at its gateway. False when the gateway keeps one still.
function remove(paymentMethodId) {
    const method = one(METHOD, {paymentMethodId})
    const service = method && removalOf(method)
    if (!service) return true
    call(service, {paymentMethodId})
    return !one(METHOD, {paymentMethodId})?.gatewayCimId
}
// Whether a method has ended, by its date, and its card is at a gateway and needed no more.
function isOver(paymentMethodId) {
    const method = one(METHOD, {paymentMethodId})
    if (!method?.gatewayCimId || !method.thruDate || lib.ms(method.thruDate) > lib.ms(ec.user.nowTimestamp)) return false
    return !needed(method, [paymentMethodId])
}
// The card of a method that is over removed.
function removeEnded(paymentMethodId) {
    if (isOver(paymentMethodId)) remove(paymentMethodId)
}
// The same right after the change that ended the method is committed, where it is asked again whether it is over: no row waits
// for the gateway's answer, and a change that is rolled back leaves the card.
function removeAfterCommit(paymentMethodId) {
    if (!isOver(paymentMethodId)) return
    const name = "mantle.account.PaymentMethodServices.remove#EndedGatewayCard"
    if (ec.transaction.isTransactionInPlace()) ec.service.special().name(name).parameters({paymentMethodId}).runOnCommit()
    else call(name, {paymentMethodId})
}
// Before the rows of these methods are deleted (expunge#PaymentMethod): their cards are removed at the gateways, and what the gateways
// answered stays on record without the method. Refused, before a gateway is asked, when payments name one of them, and when a
// gateway did not remove a card, which nothing here would know of afterwards.
function removeBeforeExpunge(paymentMethodIds) {
    const ids = Array.from(paymentMethodIds)
    if (["paymentMethodId", "toPaymentMethodId"].some(name => rowsIn(PAYMENT, name, ids).length))
        denied("PAYMENT_METHOD_USED", "Payments name this payment method: end it in place of removing it")
    for (const id of ids)
        if (!needed(one(METHOD, {paymentMethodId: id}) || {}, ids) && !remove(id))
            denied(
                "CARD_NOT_REMOVED",
                "The payment gateway did not remove the card of payment method " +
                    id +
                    ": try again later, or remove it there and clear its reference here"
            )
    find("mantle.account.method.PaymentGatewayResponse")
        .condition("paymentMethodId", "in", ids)
        .updateAll({paymentMethodId: null})
}

;({remove, removeEnded, removeAfterCommit, removeBeforeExpunge})
