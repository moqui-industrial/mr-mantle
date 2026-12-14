const {find} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
// A Java class skill was undated: its missing start means it already applied at any earlier time.
const schedule = ec.resource.script("component://mr-mantle/service/mantle/PeriodGuard.js")
function guard(parentEntity, parentKey, entity, key, id, row, original, partyId) {
    schedule.guard(parentEntity, parentKey, entity, key, id, row, original, {openStart: id === "emplPositionClassSkillId", partyId})
}
function parameters(adjCalcServiceId, payTimestamp) {
    return find("mantle.humanres.employment.PayrollAdjCalcParameter", {adjCalcServiceId}).useCache(false)
        .conditionDate("fromDate", "thruDate", Number(payTimestamp)).list()
}
;({guard, parameters})
