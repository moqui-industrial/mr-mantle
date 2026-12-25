// Who may change a party's payment methods in a person's call (EntityLib.personCall: a screen, REST, an app's service) of
// PaymentMethodServices: store#PaymentMethodInfo, create#, update# and delete# of a method, the two Mutable updates and
// expunge#PaymentMethod. A Mantle service beneath has checked its own (Accounting's store#CustomerBankAccount, People's
// store#PayrollBankAccount, the shop, the gateways) and passes, and so does a system administrator.
//
// - A bank account is where money is paid (PaymentRuns.js pays a supplier into its newest one), so it asks what
//   store#CustomerBankAccount asks: PAYMENT_EDIT and BANK_RECONCILE, and no employee's account. An internal organization's
//   asks what its bank lines ask: BANK_RECONCILE in that organization (BankReconciliation.js bank).
// - A payroll bank account (purpose PmpPayroll) is payroll's, changed in People: by nobody here, its owner included.
// - A card, or another method a customer pays with, is for who sells to them or collects from them too (cardPermissions). An
//   internal organization's own needs PAYMENT_EDIT in it.
// - The party is one the user reads, with records in one of the user's organizations, or in none yet.
// - One's own methods are one's own to change, but for payroll's.
// - The contact information stored with a method is the party's billing contact; for another purpose the user may change the
//   party (requireBilling, PartyNotes.js requireContactEdit).
// - What finance decides about a method (financeFields: trust, ledger account, gateway profile, balances) needs PAYMENT_EDIT,
//   also of its owner; the bank account of an internal organization is its reconciler's with those. The ledger account of an internal
//   organization's method is an active one it posts to (requireAccount).
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {blank} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {access, active, denied, one, personCall, reasonCode, rows} = lib
const partyNotes = () => ec.resource.script("component://mr-mantle/service/mantle/party/PartyNotes.js")

const METHOD = "mantle.account.method.PaymentMethod"
const BANK = "PmtBankAccount"
const CARD = "PmtCreditCard"
const PAYROLL = "PmpPayroll"
const bankPermissions = ["PAYMENT_EDIT", "BANK_RECONCILE"]
const cardPermissions = ["PAYMENT_EDIT", "RECEIVABLE_EDIT", "CARD_NUMBER_EDIT", "SALES_ORDER_EDIT", "SALES_ACCOUNT_EDIT"]
const financeFields = [
    "trustLevelEnumId",
    "paymentFraudEvidenceId",
    "glAccountId",
    "finAccountId",
    "gatewayCimId",
    "gatewayCustomerId",
    "ledgerBalance",
    "availableBalance",
    "balanceDate",
    "loanPaymentAmount",
    "loanPaymentPeriodUomId"
]
// and the gateway of a card kept there, which its references and its agreement (CardEntries.js) are of
const financeFieldsOf = stored => (stored.gatewayCustomerId ? financeFields.concat("paymentGatewayConfigId") : financeFields)
// what a method is and what it replaced, never changed
const fixedFields = ["paymentMethodTypeEnumId", "originalPaymentMethodId"]

const isInternal = partyId => !!one("mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"})
const employed = partyId =>
    rows("mantle.party.PartyRelationship", {relationshipTypeEnumId: "PrtEmployee", fromPartyId: partyId}).some(
        row => active(row) && isInternal(row.toPartyId)
    )
// Whether one of the user's organizations deals with the party, or no organization does yet (a new customer or supplier).
function dealtWith(party) {
    if (access.scope("ACCOUNTING").all) return true
    const {partyId} = party
    const userOrgIds = Array.from(access.organizations().userOrgIds || [])
    const mine = id => userOrgIds.includes(id)
    if (mine(party.ownerPartyId)) return true
    const profiled = rows("mantle.party.supplier.SupplierProfile", {supplierPartyId: partyId}).map(row => row.organizationPartyId)
    const related = rows("mantle.party.PartyRelationship", {relationshipTypeEnumId: "PrtCustomer", fromPartyId: partyId})
        .filter(row => active(row) && isInternal(row.toPartyId))
        .map(row => row.toPartyId)
    if (profiled.concat(related).some(mine)) return true
    const recorded = ec.resource
        .script("component://mr-mantle/service/mantle/party/PartyMerge.js")
        .organizationsWith(partyId)
    return recorded.some(mine) || !(recorded.length || profiled.length || related.length)
}
// The refusal a check throws, as [reason code, message], or null.
function refusalOf(check) {
    try {
        check()
        return null
    } catch (error) {
        const code = reasonCode(error)
        if (!code) throw error
        return [code, String(error.message).replace(/^[A-Z0-9_]+: /, "")]
    }
}

// Why the user may not change a method of this type and these purposes for the party, as [reason code, message]; null when
// they may.
function refusal(ownerPartyId, typeEnumId, purposeEnumIds = []) {
    if (blank(ownerPartyId)) return ["PARTY_UNAVAILABLE", "Choose whose payment method it is"]
    const partyId = String(ownerPartyId)
    if (access.systemAdmin()) return null
    const bank = typeEnumId === BANK
    if (bank && purposeEnumIds.includes(PAYROLL))
        return ["PAYMENT_METHOD_UNAVAILABLE", "A payroll bank account is changed in People's payroll"]
    if (partyId === ec.user.userAccount?.partyId) return null
    if (isInternal(partyId))
        return refusalOf(() =>
            bank
                ? ec.resource
                      .script("component://mr-mantle/service/mantle/account/BankReconciliation.js")
                      .execute("bank", {organizationPartyId: partyId, need: "reconcile"})
                : ec.resource
                      .script("component://mr-mantle/service/mantle/account/InvoiceWorkflow.js")
                      .execute("organization", {organizationPartyId: partyId, permission: "PAYMENT_EDIT"})
        )
    if (bank && !bankPermissions.every(access.has))
        return ["PERMISSION_DENIED", "Changing a bank account needs " + bankPermissions.join(" and ")]
    if (!bank && !cardPermissions.some(access.has))
        return ["PERMISSION_DENIED", "Changing a payment method needs one of " + cardPermissions.join(", ")]
    let party
    const unread = refusalOf(() => (party = partyNotes().readable(partyId)))
    if (unread) return unread
    if (bank && employed(partyId)) return ["EMPLOYEE_EXCLUDED", "An employee's bank accounts are kept in People"]
    if (!dealtWith(party)) return ["PARTY_UNAVAILABLE", "Party " + partyId + " is not a customer or supplier of your organizations"]
    return null
}

// Whether what finance decides about the party's methods of the type is the user's to change.
const financed = (ownerPartyId, typeEnumId) =>
    access.has("PAYMENT_EDIT") || (typeEnumId === BANK && isInternal(ownerPartyId))
const plain = value => (blank(value) ? "" : String(value))
// The fields given (each one present in the values, an empty one clears it) that are not the caller's to change.
function requireFields(ownerPartyId, typeEnumId, values, stored) {
    if (access.systemAdmin()) return
    const other = fixedFields.find(name => !blank(values[name]) && plain(values[name]) !== plain(stored[name]))
    if (other) denied("PAYMENT_FIELD_RESTRICTED", other + " of a payment method is not changed")
    if (financed(ownerPartyId, typeEnumId)) return
    const finance = financeFieldsOf(stored).find(name => name in values && plain(values[name]) !== plain(stored[name]))
    if (finance) denied("PAYMENT_FIELD_RESTRICTED", "Changing " + finance + " of a payment method needs PAYMENT_EDIT")
}

// The ledger account of an organization's own method, when it is new or another one, is one it posts to, as a posting default's is
// (AccountingPolicy.js account).
function requireAccount(ownerPartyId, values, stored = {}) {
    if (blank(values.glAccountId) || plain(values.glAccountId) === plain(stored.glAccountId) || !isInternal(ownerPartyId)) return
    ec.resource.script("component://mr-mantle/service/mantle/ledger/AccountingPolicy.js").account(ownerPartyId, plain(values.glAccountId))
}

// A person's new method of the party: the type is the service's own, and values are its fields.
function requireCreate(ownerPartyId, typeEnumId, values = {}) {
    if (!personCall()) return
    const refused = refusal(ownerPartyId, typeEnumId, [values.purposeEnumId])
    if (refused) denied(...refused)
    requireFields(String(ownerPartyId), typeEnumId, values, {paymentMethodTypeEnumId: typeEnumId})
    requireAccount(String(ownerPartyId), values)
}
// A person's change (or, with no values, the end) of a stored method. A service of one type names it.
function requireChange(paymentMethodId, values = {}, typeEnumId = null) {
    if (!personCall()) return
    const method = blank(paymentMethodId) ? null : one(METHOD, {paymentMethodId: String(paymentMethodId)})
    if (!method) denied("PAYMENT_METHOD_UNAVAILABLE", "Payment method " + (paymentMethodId || "") + " is not available")
    const bank =
        [typeEnumId, method.paymentMethodTypeEnumId].includes(BANK) ||
        one("mantle.account.method.BankAccount", {paymentMethodId: method.paymentMethodId})
    const type = bank ? BANK : method.paymentMethodTypeEnumId
    const refused = refusal(method.ownerPartyId, type, [method.purposeEnumId, values.purposeEnumId])
    if (refused) denied(...refused)
    requireFields(method.ownerPartyId, type, values, method)
    requireAccount(method.ownerPartyId, values, method)
}
// The purposes store#PaymentMethodInfo keeps the party's address, phone number and email address for.
const billingPurposes = {
    postalContactMechPurposeId: "PostalBilling",
    telecomContactMechPurposeId: "PhoneBilling",
    emailContactMechPurposeId: "EmailBilling"
}
// The right to change a method covers the billing contact; a person's call for another purpose needs the right to change the
// party.
function requireBilling(partyId, values) {
    if (!personCall()) return
    if (Object.entries(billingPurposes).some(([name, purposeId]) => !blank(values[name]) && values[name] !== purposeId))
        partyNotes().requireContactEdit(partyId)
}
// Removing a method and all it replaced from the database is finance's.
function requireExpunge(paymentMethodId) {
    if (!personCall()) return
    requireChange(paymentMethodId)
    if (!access.has("PAYMENT_EDIT")) denied("PERMISSION_DENIED", "Removing a payment method needs PAYMENT_EDIT")
}

// For a page: whether the user may add or change this method of the party (a PaymentMethod row, or the type of a new one).
const mayChange = (ownerPartyId, method) => !refusal(ownerPartyId, method.paymentMethodTypeEnumId, [method.purposeEnumId])
// For a page with what finance decides about the method: whether the user may change that too.
const mayChangeFinance = (ownerPartyId, method) =>
    mayChange(ownerPartyId, method) && financed(ownerPartyId, method.paymentMethodTypeEnumId)
// For a page that lists the party's methods: which kinds the user may add or change, once for them all, and whether a method
// is one of those.
const changeable = ownerPartyId => ({
    card: mayChange(ownerPartyId, {paymentMethodTypeEnumId: CARD}),
    bank: mayChange(ownerPartyId, {paymentMethodTypeEnumId: BANK}),
    payroll: access.systemAdmin()
})
const isAmong = (kinds, method) =>
    method.paymentMethodTypeEnumId !== BANK ? kinds.card : method.purposeEnumId === PAYROLL ? kinds.payroll : kinds.bank

;({requireCreate, requireChange, requireBilling, requireExpunge, mayChange, mayChangeFinance, changeable, isAmong})
