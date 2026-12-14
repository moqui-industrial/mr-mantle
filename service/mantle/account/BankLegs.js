// A bank line belongs to the account owner. One transfer produces two independent matches,
// even if both accounts and the two postings belong to the same organization.
const {find, one, denied} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const books = () => ec.resource.script("component://mr-mantle/service/mantle/account/PaymentOrganizations.js")
const LEG = "mantle.account.payment.PaymentLeg"
const mismatch = () => denied("PAYMENT_MISMATCH", "Choose a delivered payment of the bank account for the line's amount")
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
    const leg = books().leg(paymentId, line.organizationPartyId, role(line))
    if (!payment || !leg || leg.paymentMethodId !== line.paymentMethodId || leg.paymentDepositId ||
        (paymentLegId && leg.paymentLegId !== paymentLegId) ||
        !["PmntDelivered", "PmntConfirmed"].includes(payment.statusId)) mismatch()
    const amount = toDecimal(line.transAmount ?? 0).abs()
    const bank = one("mantle.account.method.PaymentMethod", {paymentMethodId: line.paymentMethodId})
    const same = (value, currency) => value != null && amount.compare(value) === 0 &&
        (!bank.currencyUomId || currency === bank.currencyUomId)
    if (line.transAmount != null && !same(leg.amount, leg.amountUomId) &&
        !same(payment.originalCurrencyAmount, payment.originalCurrencyUomId)) mismatch()
    if (acctgTransId && acctgTransId !== leg.acctgTransId)
        denied("ENTRY_MISMATCH", "The transaction is not the bank account's payment posting")
    return leg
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
;({owner, match, reconcile, deposit})
