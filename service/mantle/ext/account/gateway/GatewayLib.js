// This software is in the public domain under CC0 1.0 Universal plus a
// Grant of Patent License.
//
// To the extent possible under law, the author(s) have dedicated all
// copyright and related and neighboring rights to this software to the
// public domain worldwide. This software is distributed without any
// warranty.
//
// You should have received a copy of the CC0 Public Domain Dedication
// along with this software (see the LICENSE.md file). If not, see
// <http://creativecommons.org/publicdomain/zero/1.0/>.

// What the external card gateway adapters share (plan/payments-shipping-edi.md P1 Authorize.Net, P2 PayTrace), on the
// contract of mantle.account.PaymentServices.authorize#Payment: the response record with every result flag, the refusal
// of an operation that is not sent, amounts in the provider's decimal form, the original transaction of a payment, the
// lost response and its grace period, the address of a payment method, and the browser token endpoints (the payer or
// treasury check, the lock and recheck, begin#PaymentGatewayOperation before any profile is made, the payer's consent to
// keep the card, and the state a page shows). Nothing here logs a request, an answer, a token or a credential.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {one, find, call, uncheckedCall} = lib
const P = "mantle.account.payment.Payment",
    PM = "mantle.account.method.PaymentMethod",
    R = "mantle.account.method.PaymentGatewayResponse"
const FLAGS = [
    "resultSuccess",
    "resultDeclined",
    "resultError",
    "resultUnknown",
    "resultNsf",
    "resultBadExpire",
    "resultBadCardNumber"
]
const REFUSED_FLAGS = ["resultDeclined", "resultNsf", "resultBadExpire", "resultBadCardNumber"]

const clip = (text, length = 255) => (text == null ? null : String(text).slice(0, length))

// ---- Responses ----

// One PaymentGatewayResponse for this call, with every result flag set (N unless given). base: {gw, payment,
// operationEnumId, idempotencyKey, amount, refundPaymentId, paymentMethodId}. Written past the filters of the user's grant,
// once the calling service has answered for the payment or method: an answer on a card profile has no payment, so no organization.
function record(base, fields) {
    const values = {
        paymentGatewayConfigId: base.gw.id,
        paymentOperationEnumId: base.operationEnumId,
        paymentId: base.payment?.paymentId,
        paymentMethodId: base.paymentMethodId || base.payment?.paymentMethodId,
        amount: base.amount,
        amountUomId: base.payment?.amountUomId,
        transactionDate: ec.user.nowTimestamp,
        idempotencyKey: base.idempotencyKey,
        refundPaymentId: base.refundPaymentId
    }
    for (const flag of FLAGS) values[flag] = "N"
    Object.assign(values, fields)
    values.reasonMessage = clip(values.reasonMessage)
    return uncheckedCall("create#" + R, values).paymentGatewayResponseId
}
// A response that stays when the caller's transaction does not.
const recordApart = (base, fields) =>
    ec.transaction.runRequireNew(null, "Error recording a gateway's answer", () => record(base, fields))
// Not sent: the gateway or the payment cannot be used for this operation (resultError, safe to send again once fixed).
function refuse(base, reasonCode, message) {
    ec.logger.warn(
        base.gw.label + " " + base.operationEnumId + " of payment " + base.payment?.paymentId + " not sent: " + reasonCode
    )
    return {paymentGatewayResponseId: record(base, {resultError: "Y", reasonCode, reasonMessage: message})}
}
const response = paymentGatewayResponseId => paymentGatewayResponseId && one(R, {paymentGatewayResponseId})

// The common start of a payment operation: the payment, the gateway and the base of its response; problem says why it
// cannot be sent. Nothing is sent before the adapter says sending(), so an error until then leaves no lost answer
// (GatewaySends.js).
const sends = () => ec.resource.script("component://mr-mantle/service/mantle/account/GatewaySends.js")
const sending = () => sends().say("sent")
const cardEntries = () => ec.resource.script("component://mr-mantle/service/mantle/account/CardEntries.js")
function start(p, gatewayOf, operationEnumId, amount) {
    sends().say("preparing")
    const gw = gatewayOf(p.paymentGatewayConfigId)
    const payment = one(P, {paymentId: p.paymentId})
    const base = {
        gw,
        payment,
        operationEnumId,
        idempotencyKey: p.idempotencyKey,
        amount: amount ?? payment?.amount,
        refundPaymentId: p.refundPaymentId
    }
    const problem = !payment ? "Payment " + p.paymentId + " not found" : gw.problem
    return {payment, gw, base, problem}
}

// ---- Amounts and payments ----

// An amount in the provider's decimal form, rounded to its currency: null (refused) when it is not positive, finer than
// the currency or than the places the provider takes.
function providerAmount(value, currencyUomId, maxScale = 2) {
    if (value == null || !currencyUomId) return null
    const amount = toDecimal(value)
    const rounded = ec.l10n.roundCurrency(amount, currencyUomId)
    if (!rounded.eq(amount) || rounded.scale() > maxScale || rounded.compare(0) <= 0) return null
    return rounded
}
function describe(payment) {
    return clip("Payment " + payment.paymentId + (payment.orderId ? " order " + payment.orderId : ""), 255)
}
const isRefund = payment => payment.paymentTypeEnumId === "PtRefund" || !!payment.refundForPaymentId
// The original authorization's transaction id: the payment's reference, else its approved authorization response's.
function authorizedTransaction(payment) {
    if (payment.paymentRefNum) return payment.paymentRefNum
    const approved = Array.from(
        find(R, {paymentId: payment.paymentId, resultSuccess: "Y"})
            .condition("paymentOperationEnumId", "in", ["PgoAuthorize", "PgoAuthAndCapture"])
            .orderBy("-transactionDate")
            .limit(1)
            .list()
    )
    return approved.length ? approved[0].referenceNum : null
}
// Other refund payments of an original that still count (all but a cancelled, void or declined one, and this one).
function otherRefundCount(payment, refundPaymentId) {
    let others = find(P, {refundForPaymentId: payment.paymentId}).condition("statusId", "not-in", [
        "PmntCancelled",
        "PmntVoid",
        "PmntDeclined"
    ])
    if (refundPaymentId) others = others.condition("paymentId", "not-equals", refundPaymentId)
    return others.count()
}
// What a void of the payment's transaction means for it: its authorization is void; one that was never recorded as approved, such
// as one voided in the gateway's review, is declined; a captured payment was refunded before settlement and stays with its refund.
const voidedStatus = payment =>
    payment.statusId === "PmntAuthorized"
        ? "PmntVoid"
        : ["PmntPromised", "PmntDeclined"].includes(payment.statusId)
          ? "PmntDeclined"
          : null
// The transaction status of the payment's last PgoTxDetails response: a details lookup records a change only.
function lastDetailsStatus(paymentId) {
    const last = Array.from(
        find(R, {paymentId, paymentOperationEnumId: "PgoTxDetails"})
            .orderBy("-transactionDate")
            .orderBy("-paymentGatewayResponseId")
            .limit(1)
            .list()
    )[0]
    return last?.transactionStatus || null
}

// ---- Lost answers ----

// The latest unknown response of an idempotency key, the one a lookup resolves.
function lostResponse(idempotencyKey) {
    return Array.from(find(R, {idempotencyKey, resultUnknown: "Y"}).orderBy("-transactionDate").limit(1).list())[0] || null
}
// Whether a lost request is old enough that a provider with no transaction for it has none: younger, it may still be
// processing it, and the outcome stays unknown.
function pastGrace(lost, graceSeconds) {
    const age = lost ? Number(ec.user.nowTimestamp) - Number(lost.transactionDate) : Infinity
    return age >= Number(graceSeconds) * 1000
}

// ---- Payment methods ----

// The billing name and address of a payment method, as Mantle has them (the provider maps them to its fields).
function billingContact(method, partyId) {
    const person = partyId && one("mantle.party.Person", {partyId})
    const address =
        method?.postalContactMechId && one("mantle.party.contact.PostalAddress", {contactMechId: method.postalContactMechId})
    const state = address?.stateProvinceGeoId && one("moqui.basic.Geo", {geoId: address.stateProvinceGeoId})
    const country = address?.countryGeoId && one("moqui.basic.Geo", {geoId: address.countryGeoId})
    return {
        person: !!person,
        firstName: method?.firstNameOnAccount || person?.firstName || null,
        lastName: method?.lastNameOnAccount || person?.lastName || null,
        company: method?.companyNameOnAccount || null,
        address1: address?.address1 || null,
        address2: address?.address2 || null,
        city: address?.city || null,
        stateCode: state?.geoCodeAlpha2 || state?.geoCodeAlpha3 || address?.stateProvinceGeoId || null,
        postalCode: address?.postalCode || null,
        postalCodeExt: address?.postalCodeExt || null,
        countryGeoId: address?.countryGeoId || null,
        countryAlpha2: country?.geoCodeAlpha2 || null
    }
}
// The new credit card method of a stored profile: the provider references and the masked card only, with its expiry (MM/yyyy)
// when the provider tells it.
function createCardMethod(partyId, references, last4, creditCardTypeEnumId, expireDate) {
    const paymentMethodId = call(
        "create#" + PM,
        Object.assign(
            {
                paymentMethodTypeEnumId: "PmtCreditCard",
                ownerPartyId: partyId,
                description: last4 ? "Card ending " + last4 : "Card",
                fromDate: ec.user.nowTimestamp
            },
            references
        )
    ).paymentMethodId
    call("create#mantle.account.method.CreditCard", {
        paymentMethodId,
        cardNumber: last4 ? "XXXX" + last4 : null,
        creditCardTypeEnumId: creditCardTypeEnumId || null,
        expireDate: expireDate || null
    })
    return paymentMethodId
}
// The party's current method of a card the gateway has already, null when there is none. An ended method whose card is still there
// gives its reference up, so removing it again does not take the card from a new method.
function keptMethod(partyId, paymentGatewayConfigId, references) {
    const methods = lib.rows(PM, Object.assign({ownerPartyId: partyId, paymentGatewayConfigId}, references))
    for (const {paymentMethodId} of methods.filter(method => !lib.active(method)))
        call("update#" + PM, {paymentMethodId, gatewayCimId: null})
    return methods.find(method => lib.active(method)) || null
}
// Whether a card at the gateway has a payment method here, whosever.
const isKept = (paymentGatewayConfigId, {gatewayCustomerId, gatewayCimId}) =>
    find(PM, {paymentGatewayConfigId, gatewayCustomerId, gatewayCimId}).count() > 0
// Holds a customer's own record at a gateway until the transaction ends, so a card in it that a payment, the customer's page and the job
// find at once becomes one payment method. Take it once the gateway has answered, never over a request to it.
const CUSTOMER = "mantle.account.method.PaymentGatewayCustomer"
function lockCustomer(partyId, paymentGatewayConfigId) {
    const key = {partyId, paymentGatewayConfigId}
    if (!find(CUSTOMER, key).count())
        try {
            ec.transaction.runRequireNew(null, "Error keeping a customer of a gateway", () => call("create#" + CUSTOMER, key))
        } catch (error) {
            // another made it at the same moment, or it cannot be made and the lock below says so
            ec.message.clearErrors()
        }
    if (!find(CUSTOMER, key).forUpdate(true).one())
        throw new Error("CUSTOMER_NOT_LOCKED: The cards of customer " + partyId + " are not kept now")
}
const underLock = (partyId, paymentGatewayConfigId, work) =>
    ec.transaction.runRequireNew(null, "Error keeping a card", () => {
        lockCustomer(partyId, paymentGatewayConfigId)
        return work()
    })
const newMethod = (partyId, paymentGatewayConfigId, card) =>
    createCardMethod(
        partyId,
        {paymentGatewayConfigId, gatewayCimId: card.gatewayCimId, gatewayCustomerId: card.gatewayCustomerId},
        card.lastFour,
        card.creditCardTypeEnumId,
        card.expireDate
    )
// The payment method of a card in the customer's own record, made now when there is none: {paymentMethodId, before}, before true when
// there was one. It stays, whatever becomes of the caller's transaction, as the card does at the gateway.
const keepCard = (partyId, paymentGatewayConfigId, card) =>
    underLock(partyId, paymentGatewayConfigId, () => {
        const {gatewayCimId, gatewayCustomerId} = card
        const kept = keptMethod(partyId, paymentGatewayConfigId, {gatewayCimId, gatewayCustomerId})
        return kept
            ? {paymentMethodId: kept.paymentMethodId, before: true}
            : {paymentMethodId: newMethod(partyId, paymentGatewayConfigId, card), before: false}
    })
// The cards of a customer's own record at the gateway that have no payment method yet, kept as the customer's: how many.
function keepOwnCards(partyId, paymentGatewayConfigId, cards) {
    if (cards.every(card => isKept(paymentGatewayConfigId, card))) return 0
    return underLock(partyId, paymentGatewayConfigId, () => {
        const added = cards.filter(card => !isKept(paymentGatewayConfigId, card))
        for (const card of added) newMethod(partyId, paymentGatewayConfigId, card)
        return added.length
    })
}
// The end of a store of a card that has no profile: what was tried stays on record, whatever becomes of the caller's transaction.
// lost says that the answer is not known, so the gateway may have the card.
function notStored(base, message, lost, fields = {}) {
    const values = Object.assign({reasonMessage: message}, lost ? {resultUnknown: "Y"} : {resultError: "Y"}, fields)
    recordApart(base, values)
    const error = new Error("PROFILE_NOT_STORED: " + clip(message, 200))
    error.lost = lost
    throw error
}
const last4Of = masked =>
    String(masked || "")
        .replace(/\D/g, "")
        .slice(-4)

// ---- Browser tokenization ----

// The payer, or a user with treasury authority over the organization paid, may pay this payment in a browser; the
// payment chooses the organization, gateway, amount and currency. Only a promised or declined payment of a gateway that
// gatewayOf accepts, whose payment method (if any) is of the same gateway, so the token cannot go to another one.
function browserPayment(paymentId, lock, gatewayOf) {
    // a sale takes the money: the organization it is posted to before it (OrderLocks.js)
    if (paymentId && lock) ec.resource.script("component://mr-mantle/service/mantle/account/GatewaySends.js").organizationsFirst(paymentId, "authorize")
    const payment = paymentId && find(P, {paymentId}).forUpdate(!!lock).one()
    if (!payment) throw new Error("PAYMENT_NOT_FOUND: The payment is not available")
    const partyId = ec.user.userAccount?.partyId
    const payer = !!partyId && partyId === payment.fromPartyId
    if (!payer) call("mantle.account.PaymentServices.check#PaymentGatewayAccess", {organizationPartyId: payment.toPartyId})
    const gw = gatewayOf(payment.paymentGatewayConfigId)
    if (gw.problem) throw new Error("GATEWAY_NOT_AVAILABLE: The payment is not taken by " + gw.label)
    const method = payment.paymentMethodId && one(PM, {paymentMethodId: payment.paymentMethodId})
    if (method?.paymentGatewayConfigId && method.paymentGatewayConfigId !== gw.id)
        throw new Error("METHOD_OTHER_GATEWAY: The payment's payment method belongs to another gateway")
    if (!["PmntPromised", "PmntDeclined"].includes(payment.statusId))
        throw new Error("PAYMENT_NOT_OPEN: The payment is not waiting for a card")
    return {payment, gw, payer}
}
// The state a page shows for an authorization's answer.
function stateOf(out) {
    const row = response(out.paymentGatewayResponseId)
    if (!row)
        return out.reasonCode === "GATEWAY_OUTCOME_UNKNOWN"
            ? "unknown"
            : out.reasonCode === "GATEWAY_OUTCOME_PENDING"
              ? "pending"
              : "error"
    if (row.resultSuccess === "Y") return "approved"
    if (row.resultUnknown === "Y") return "unknown"
    if (REFUSED_FLAGS.some(flag => row[flag] === "Y")) return "declined"
    return row.resultError === "Y" ? "error" : "pending"
}
// The browser's operation id, checked: 8 to 40 letters, digits, - or _.
function operationIdOf(value) {
    const operationId = value ? String(value) : null
    if (operationId && !/^[A-Za-z0-9_-]{8,40}$/.test(operationId))
        throw new Error("OPERATION_INVALID: Reload the page and try again")
    return operationId
}
// submit#BrowserPaymentToken of a gateway: authorize the payment with the browser's single-use token. With the payer's
// consent to keep the card (savePaymentMethod; only the payer's own), first make a reusable profile from it and authorize
// with the profile; one made here whose card is then declined is deleted again and its method expired. The payment is locked
// and checked again, and a replay, a pending or an unknown earlier authorization sends nothing and makes no profile. The
// state is the gateway response's; a page shows it but does not decide it.
// A card whose answer from the gateway is lost, or whose method is rolled back, is looked for later (CardEntries.js payerCard).
//   s: {paymentId, gatewayOf, operationPrefix, operationId, paymentToken, savePaymentMethod, storeProfile(token, payment,
//       gw, entryLabel) -> {paymentMethodId, before: whether the payer had it before}, deleteProfile(paymentMethodId)}
function submitBrowserToken(s) {
    const asked = s.savePaymentMethod === true || s.savePaymentMethod === "true"
    // which cards the payer has there is read before the payment is locked, as others may wait for it
    const seen = asked ? browserPayment(s.paymentId, false, s.gatewayOf) : null
    const known = seen?.payer
        ? cardEntries().knownReferences({paymentGatewayConfigId: seen.gw.id, partyId: seen.payment.fromPartyId})
        : null
    const {payment, gw, payer} = browserPayment(s.paymentId, true, s.gatewayOf)
    const operationId = operationIdOf(s.operationId)
    const operationKey = operationId ? s.operationPrefix + "-" + payment.paymentId + "-" + operationId : null
    const authorize = token =>
        call("mantle.account.PaymentServices.authorize#SinglePayment", {
            paymentId: payment.paymentId,
            paymentGatewayConfigId: gw.id,
            operationKey,
            paymentToken: token
        })
    const answer = out => {
        const after = one(P, {paymentId: payment.paymentId})
        return {
            paymentId: payment.paymentId,
            state: stateOf(out),
            statusId: after.statusId,
            paymentMethodId: after.paymentMethodId || null
        }
    }
    const begun = call("mantle.account.PaymentServices.begin#PaymentGatewayOperation", {
        paymentId: payment.paymentId,
        operation: "authorize",
        operationKey,
        amount: payment.amount
    })
    // a replay answers the first response; a pending or unknown one sends nothing; neither makes a profile
    if (begun.replay || begun.blocked) return answer(authorize(null))
    if (!payer || !asked) return answer(authorize(s.paymentToken))
    const stored = cardEntries().payerCard(payment, gw.id, known, entryLabel =>
        s.storeProfile(s.paymentToken, payment, gw, entryLabel)
    )
    call("update#" + P, {paymentId: payment.paymentId, paymentMethodId: stored.paymentMethodId})
    const result = answer(authorize(null))
    if (["declined", "error"].includes(result.state) && stored.paymentMethodId !== payment.paymentMethodId) {
        // a card that was not accepted is not kept: its new profile goes, and the payment has its method of before. One the payer had
        // already, which other payments may name, stays
        if (!stored.before) {
            s.deleteProfile(stored.paymentMethodId)
            call("update#" + PM, {paymentMethodId: stored.paymentMethodId, thruDate: ec.user.nowTimestamp})
        }
        call("update#" + P, {paymentId: payment.paymentId, paymentMethodId: payment.paymentMethodId || null})
        result.paymentMethodId = payment.paymentMethodId || null
    }
    return result
}

// ---- The adapter's entry point ----

// Run one of an adapter's operations. The browser operations check the payer or treasury authority themselves; the rest
// are internal to the gateway, which its service definitions restrict.
function dispatch(label, operations, op, input) {
    if (!operations[op]) throw new Error("Unknown " + label + " operation " + op)
    const was = ec.artifactExecution.disableAuthz()
    try {
        return operations[op](input || {})
    } finally {
        if (!was) ec.artifactExecution.enableAuthz()
    }
}

;({
    clip,
    record,
    recordApart,
    refuse,
    response,
    start,
    sending,
    providerAmount,
    describe,
    isRefund,
    authorizedTransaction,
    otherRefundCount,
    voidedStatus,
    lastDetailsStatus,
    lostResponse,
    pastGrace,
    billingContact,
    createCardMethod,
    keptMethod,
    isKept,
    lockCustomer,
    keepCard,
    keepOwnCards,
    notStored,
    last4Of,
    browserPayment,
    stateOf,
    operationIdOf,
    submitBrowserToken,
    dispatch
})
