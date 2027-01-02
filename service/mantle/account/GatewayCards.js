// The card of a payment method at the payment gateway that keeps it (gatewayCimId): removed there when the method ends, by
// delete#PaymentMethod (AccountingPayment.secas.xml), a save of its end date (update#PaymentMethodMutable and
// update#BankAccountMutable) or the last open payment of a method that ended (checkDelete#PaymentPaymentMethods), and before the
// method's rows go (expunge#PaymentMethod). Each gateway's service clears the reference here once the card is gone there; where it
// fails, it keeps the reference and warns, so that the removal can be asked again.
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
// Whether another method that has not ended, none of those that go with it, is of the same card, as the one an edit made is.
const inUseElsewhere = ({gatewayCimId, gatewayCustomerId, paymentGatewayConfigId}, goingIds) =>
    !!gatewayCimId &&
    rows(METHOD, {gatewayCimId, gatewayCustomerId, paymentGatewayConfigId}).some(
        row => active(row) && !goingIds.includes(row.paymentMethodId)
    )
// Removes the card of a method at its gateway. False when the gateway keeps one still.
function remove(paymentMethodId) {
    const method = one(METHOD, {paymentMethodId})
    const service = method && removalOf(method)
    if (!service) return true
    call(service, {paymentMethodId})
    return !one(METHOD, {paymentMethodId})?.gatewayCimId
}
// The same for a method that has ended by its date, unless a payment of it is still open or a newer method is of its card.
function removeEnded(paymentMethodId) {
    const method = one(METHOD, {paymentMethodId})
    if (!method?.gatewayCimId || !method.thruDate || lib.ms(method.thruDate) > lib.ms(ec.user.nowTimestamp)) return
    const open = find(PAYMENT, {paymentMethodId}).condition("statusId", "in", openPayments).count()
    if (!open && !inUseElsewhere(method, [paymentMethodId])) remove(paymentMethodId)
}
// Before the rows of these methods are deleted (expunge#PaymentMethod): their cards are removed at the gateways, and what the gateways
// answered stays on record without the method. Refused, before a gateway is asked, when payments name one of them, and when a
// gateway did not remove a card, which nothing here would know of afterwards.
function removeBeforeExpunge(paymentMethodIds) {
    const ids = Array.from(paymentMethodIds)
    if (["paymentMethodId", "toPaymentMethodId"].some(name => rowsIn(PAYMENT, name, ids).length))
        denied("PAYMENT_METHOD_USED", "Payments name this payment method: end it in place of removing it")
    for (const id of ids)
        if (!inUseElsewhere(one(METHOD, {paymentMethodId: id}) || {}, ids) && !remove(id))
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

;({remove, removeEnded, removeBeforeExpunge})
