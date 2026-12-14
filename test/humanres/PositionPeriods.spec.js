// A role, class membership or requirement can end and return. The interval is independent of its ID.
const position = "mantle.humanres.position."
const seat = position + "EmplPositionParty"
const member = position + "EmplPositionClassParty"
const requirement = position + "EmplPositionClassSkill"
const partyId = "POS_PERIOD_PERSON"
const emplPositionClassId = "POS_PERIOD_CLASS"
const start = Date.now()
const day = 86400000
function refused(service, params) {
    try {
        call(service, params)
        return ""
    } catch (error) {
        ec.message.clearErrors()
        return String(error.message)
    }
}

spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        for (const id of [partyId, "POS_PERIOD_OTHER"])
            call("create#mantle.party.Party", {partyId: id, partyTypeEnumId: "PtyPerson"})
        for (const id of [emplPositionClassId, "POS_PERIOD_SECOND"])
            call("create#" + position + "EmplPositionClass", {emplPositionClassId: id, title: id})
        call("create#" + position + "EmplPosition", {emplPositionId: "POS_PERIOD_SEAT", emplPositionClassId})
        call("create#moqui.basic.Enumeration", {enumId: "POS_PERIOD_SKILL", enumTypeId: "SkillType"})
    },
    setup() {
        ec.artifactExecution.disableAuthz()
    },
    cleanup() {
        ec.user.setEffectiveTime(null)
        ec.artifactExecution.enableAuthz()
    }
})

feature("one employee at a time occupies a seat while different managers can serve together", {
    when() {
        const holding = {emplPositionId: "POS_PERIOD_SEAT", partyId, fromDate: start, roleTypeId: "Employee"}
        const first = call("create#" + seat, {...holding, thruDate: start + day}).emplPositionPartyId
        const other = {...holding, partyId: "POS_PERIOD_OTHER"}
        const clash = refused("create#" + seat, other)
        const second = call("create#" + seat, {...other, fromDate: start + day}).emplPositionPartyId
        const extension = refused("update#" + seat, {emplPositionPartyId: first, thruDate: start + day + 1})
        for (const row of [holding, other]) call("create#" + seat, {...row, roleTypeId: "Manager"})
        const repeat = refused("create#" + seat, {...holding, roleTypeId: "Manager"})
        return {first, second, clash, extension, repeat}
    },
    then(r) {
        !!r.first && !!r.second && r.first !== r.second
        r.clash.includes("DATED_OVERLAP")
        r.extension.includes("DATED_OVERLAP")
        r.repeat.includes("DATED_OVERLAP")
    }
})

feature("class choices follow the period in effect, including a return after a gap", {
    when() {
        const key = {partyId, emplPositionClassId}
        const old = call("create#" + member, {...key, fromDate: start, thruDate: start + day}).emplPositionClassPartyId
        const next = call("create#" + member, {...key, fromDate: start + 2 * day}).emplPositionClassPartyId
        const clash = refused("update#" + member, {emplPositionClassPartyId: next, fromDate: start + day - 1})
        const choices = [0, 1, 2].map(offset => {
            ec.user.setEffectiveTime(start + day * offset)
            return call("mantle.humanres.PositionServices.get#PartyEmployersAndPositionClasses", {partyId}).emplPositionClassIdList
        })
        return {old, next, clash, choices}
    },
    then(r) {
        !!r.old && !!r.next && r.old !== r.next
        r.clash.includes("DATED_OVERLAP")
        r.choices == [[emplPositionClassId], [], [emplPositionClassId]]
    }
})

feature("an undated Java requirement is open from the beginning only within its class", {
    when() {
        const key = {emplPositionClassId, skillTypeEnumId: "POS_PERIOD_SKILL"}
        const first = call("create#" + requirement, key).emplPositionClassSkillId
        const clash = refused("create#" + requirement, {...key, fromDate: start - day})
        const other = call("create#" + requirement, {...key, emplPositionClassId: "POS_PERIOD_SECOND"}).emplPositionClassSkillId
        call("update#" + requirement, {emplPositionClassSkillId: first, thruDate: start})
        const cancelled = call("create#" + requirement, {...key, fromDate: start, thruDate: start}).emplPositionClassSkillId
        const next = call("create#" + requirement, {...key, fromDate: start}).emplPositionClassSkillId
        const old = ec.entity.find(requirement).condition({emplPositionClassSkillId: first}).one()
        return {first, other, next, cancelled, clash, old}
    },
    then(r) {
        !!r.first && !!r.other && !!r.next && !!r.cancelled
        r.first !== r.other && r.next !== r.cancelled
        r.clash.includes("DATED_OVERLAP")
        r.old.fromDate == null && Number(r.old.thruDate) === start
    }
})
