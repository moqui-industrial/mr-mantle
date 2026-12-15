// A bank line belongs to the account owner. One transfer produces two independent matches,
// even if both accounts and the two postings belong to the same organization.
const {find, one, denied} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const books = () => ec.resource.script("component://mr-mantle/service/mantle/account/PaymentOrganizations.js")
const LEG = "mantle.account.payment.PaymentLeg"
const mismatch = () => denied("PAYMENT_MISMATCH", "Choose a delivered payment of the bank account for the line's amount")
// A captured movement has been received, also while the rest of its payment is not captured
const moved = (leg, payment) =>
    ["PmntDelivered", "PmntConfirmed"].includes(payment.statusId) ||
    (!!leg.paymentGatewayResponseId && ["PmntPromised", "PmntAuthorized"].includes(payment.statusId))
// The same as a condition on PaymentLegAndPayment
function movedCondition() {
    const cf = ec.entity.conditionFactory
    const status = (...ids) => cf.makeCondition("statusId", "in", ids)
    return cf.makeCondition([
        status("PmntDelivered", "PmntConfirmed"),
        cf.makeCondition([cf.makeCondition("paymentGatewayResponseId", "is-not-null", null), status("PmntPromised", "PmntAuthorized")], "and")
    ], "or")
}
const role = line => toDecimal(line.transAmount ?? 0).compare(0) < 0 ? "outgoing" : "incoming"

function owner(row, original) {
    const method = one("mantle.account.method.PaymentMethod", {paymentMethodId: row.paymentMethodId})
    const organizationPartyId = method?.ownerPartyId
    if (!organizationPartyId || (row.organizationPartyId && row.organizationPartyId !== organizationPartyId) ||
        (original?.organizationPartyId && original.organizationPartyId !== organizationPartyId))
        denied("BANK_OWNER_MISMATCH", "The statement belongs to its bank account owner")
    if (row.paymentLegId || row.paymentId) {
        const leg = row.paymentLegId && one(LEG, {paymentLegId: row.paymentLegId})
        if (!leg || leg.paymentId !== row.paymentId || leg.organizationPartyId !== organizationPartyId ||
            leg.legRole !== role(row) || leg.paymentMethodId !== row.paymentMethodId) mismatch()
    }
    return organizationPartyId
}

function match(line, paymentId, paymentLegId, acctgTransId) {
    const payment = find("mantle.account.payment.Payment", {paymentId}).forUpdate(true).one()
    const amount = toDecimal(line.transAmount ?? 0).abs()
    const bank = one("mantle.account.method.PaymentMethod", {paymentMethodId: line.paymentMethodId})
    const same = (value, currency) => value != null && amount.compare(value) === 0 &&
        (!bank.currencyUomId || currency === bank.currencyUomId)
    // the payment's original amount is all of it, so no one capture of it
    const fits = leg => line.transAmount == null || same(leg.amount, leg.amountUomId) ||
        (!leg.paymentGatewayResponseId && same(payment.originalCurrencyAmount, payment.originalCurrencyUomId))
    const legs = !payment ? [] : books().legs(paymentId).filter(leg => leg.organizationPartyId === line.organizationPartyId &&
        leg.legRole === role(line) && leg.paymentMethodId === line.paymentMethodId && !leg.paymentDepositId && moved(leg, payment) &&
        (!paymentLegId || leg.paymentLegId === paymentLegId) && fits(leg))
    // Of several captures of one amount, the posting named or the one this line has tells which; else the first still open
    const leg = legs.find(row => acctgTransId && row.acctgTransId === acctgTransId) ||
        legs.find(row => row.paymentLegId === line.paymentLegId) ||
        legs.find(row => !row.reconcileStatusId || row.reconcileStatusId === "PmtrNot") || legs[0]
    if (!leg) mismatch()
    if (acctgTransId && acctgTransId !== leg.acctgTransId)
        denied("ENTRY_MISMATCH", "The transaction is not the bank account's payment posting")
    return leg
}

// The movement of a receipt a deposit slip takes: the payment's, or the capture named
function receipt(payment, organizationPartyId, paymentLegId = null) {
    const legs = books().legs(payment.paymentId).filter(leg => leg.organizationPartyId === organizationPartyId &&
        leg.legRole === "incoming" && (paymentLegId ? leg.paymentLegId === paymentLegId : !leg.paymentGatewayResponseId))
    return legs.length === 1 && moved(legs[0], payment) ? legs[0] : null
}

function reconcile(paymentLegId, reconcileStatusId) {
    if (!paymentLegId) mismatch()
    books().setLeg({paymentLegId, reconcileStatusId})
}

function deposit(line, paymentDepositId, reconcileStatusId) {
    const legs = Array.from(find(LEG, {paymentDepositId}).orderBy("paymentId").list())
    if (!legs.length || legs.some(leg => leg.paymentMethodId !== line.paymentMethodId ||
        leg.organizationPartyId !== line.organizationPartyId || leg.legRole !== "incoming"))
        denied("DEPOSIT_UNAVAILABLE", "All receipts must be incoming legs of this bank account")
    for (const leg of legs) reconcile(leg.paymentLegId, reconcileStatusId)
}
;({owner, movedCondition, match, receipt, reconcile, deposit})
