// Which writes of a bank account, its payment method, a payroll adjustment and an approval ask a person for a recent sign-in
// (entity/RecentAuth.eecas.xml; mr-moqui docs/security/Recent-Auth.md, "Money"). A write that changes nothing does not, nor does
// ending a bank account, removing one, its next check number or its balances: a payment run pays the account that stands.
const {find, text, toMillis} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const BANK = "PmtBankAccount"
const unasked = ["lastCheckNumber", "lastUpdatedStamp"]
// what a payment method says of a bank account besides its label and what finance keeps with it: its start too, as the account
// that started last is the one a supplier is paid at (PaymentRuns.js supplierBank)
const methodFields = ["ownerPartyId", "purposeEnumId", "paymentMethodTypeEnumId", "fromDate"]

// an account number is text, whose leading zero counts; an amount is a number, however it is written
function same(name, given, before) {
    if (name.endsWith("Date")) return toMillis(given) === toMillis(before)
    if (text(given) === text(before)) return true
    const amounts = [given, before].filter(value => value != null && text(value) !== "")
    if (amounts.length < 2 || amounts.every(value => typeof value === "string")) return false
    try {
        return toDecimal(given).eq(toDecimal(before))
    } catch (error) {
        return false
    }
}
const changed = (value, original, names) =>
    names.some(name => value.isFieldSet(name) && !same(name, value.get(name), original?.get(name)))
const fieldsOf = value => Object.keys(value.getMap()).filter(name => !unasked.includes(name))

// The status that approves a payment run, a pay run and a pay adjustment. The services that approve one ask by themselves; this is
// for a write of the row by any other way (Tools' Edit). A pay input that is no adjustment is approved as it is made, from hours
// or a salary somebody approved.
const approvals = {
    PaymentRun: ["mantle.account.payment.PaymentRun", "paymentRunId", "PrunApproved"],
    PayrollRun: ["mantle.humanres.payroll.PayrollRun", "payrollRunId", "PrnApproved"],
    PayrollInput: ["mantle.humanres.payroll.PayrollInput", "payrollInputId", "PinApproved"]
}
function approves(entity, value, operation) {
    const [entityName, key, statusId] = approvals[entity]
    if (value.get("statusId") !== statusId) return false
    const before = operation === "create" ? null : find(entityName, {[key]: value.get(key)}).useCache(false).one()
    if (before?.statusId === statusId) return false
    return entity !== "PayrollInput" || [value.get("isAdjustment"), before?.isAdjustment].includes("Y")
}

function asks(entity, value, original, operation) {
    if (approvals[entity]) return approves(entity, value, operation)
    if (entity === "PaymentMethod") {
        if (![value, original].some(row => text(row?.get("paymentMethodTypeEnumId")) === BANK)) return false
        const end = row => toMillis(row?.get("thruDate")) ?? Infinity
        return changed(value, original, methodFields) || (value.isFieldSet("thruDate") && end(value) > end(original))
    }
    return operation !== "update" || changed(value, original, fieldsOf(value))
}

;({asks})
