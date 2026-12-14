// Parameter values and wage bands can return after a gap. Neither date is an edit key.
const hr = "mantle.humanres.employment."
const at = day => Date.UTC(2024, 0, day)
spec({
    setupSpec() { login("john.doe") },
    setup() { ec.artifactExecution.disableAuthz() },
    cleanup() { ec.artifactExecution.enableAuthz() }
})
function overlapping(entity, fields) {
    try {
        call("create#" + entity, fields)
        return null
    } catch (error) {
        ec.message.clearErrors()
        return String(error.message)
    }
}
feature("successive minimum wage tables apply by pay date with gaps and exclusive ends", {
    when() {
        const entity = hr + "PayrollGarnishMinWage"
        const scope = {stateOrCountryGeoId: "USA_UT", timePeriodTypeId: "PayrollWeek"}
        const wage = fromDate => ec.entity.find(entity).condition(scope).conditionDate("fromDate", "thruDate", fromDate).one()
        const old = call("create#" + entity, {...scope, minimumWage: 10, fromDate: at(1), thruDate: at(5)})
        const next = call("create#" + entity, {...scope, minimumWage: 12, fromDate: at(6)})
        const error = overlapping(entity, {...scope, fromDate: at(5), thruDate: at(7)})
        const gap = wage(at(5))
        call("update#" + entity, {payrollGarnishMinWageId: next.payrollGarnishMinWageId, fromDate: at(5)})
        return {old, next, gap, error, before: wage(at(4)), after: wage(at(5))}
    },
    then(r) {
        r.old.payrollGarnishMinWageId != r.next.payrollGarnishMinWageId
        r.gap == null
        r.error.includes("DATED_OVERLAP")
        r.before.minimumWage.toNumber() == 10
        r.after.minimumWage.toNumber() == 12
        r.next.payrollGarnishMinWageId == r.after.payrollGarnishMinWageId
    }
})
feature("payroll parameters retain independent histories by service and parameter name", {
    when() {
        const entity = hr + "PayrollAdjCalcParameter"
        const key = {adjCalcServiceId: "SPEC_ADJ_PERIOD", parameterName: "test"}
        call("create#moqui.service.ServiceRegister", {serviceRegisterId: "SPEC_ADJ_REGISTER", serviceTypeEnumId: "PayrollAdjustmentCalc"})
        call("create#" + hr + "PayrollAdjCalcService", {adjCalcServiceId: key.adjCalcServiceId, serviceRegisterId: "SPEC_ADJ_REGISTER"})
        const first = call("create#" + entity, {...key, fromDate: at(1), thruDate: at(5), parameterValue: "1"})
        const second = call("create#" + entity, {...key, fromDate: at(5), parameterValue: "2"})
        call("create#" + entity, {...key, parameterName: "other", fromDate: at(1)})
        const periods = ec.resource.script("component://mr-mantle/service/mantle/humanres/PeoplePeriods.js")
        const value = day => Array.from(periods.parameters(key.adjCalcServiceId, String(at(day))))
            .filter(row => row.parameterName === "test").map(row => row.parameterValue).join()
        return {first, second, before: value(4), after: value(5), error: overlapping(entity, {...key, fromDate: at(2)})}
    },
    then(r) {
        r.before === "1"
        r.after === "2"
        r.first.payrollAdjCalcParameterId != r.second.payrollAdjCalcParameterId
        r.error.includes("DATED_OVERLAP")
    }
})
