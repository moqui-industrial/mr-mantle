const {find} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const schedule = ec.resource.script("component://mr-mantle/service/mantle/PeriodGuard.js")
function guard(parentEntity, parentKey, entity, key, id, row, original) {
    schedule.guard(parentEntity, parentKey, entity, key, id, row, original, id === "emplPositionClassSkillId")
}
function parameters(adjCalcServiceId, payTimestamp) {
    return find("mantle.humanres.employment.PayrollAdjCalcParameter", {adjCalcServiceId}).useCache(false)
        .conditionDate("fromDate", "thruDate", Number(payTimestamp)).list()
}
;({guard, parameters})
