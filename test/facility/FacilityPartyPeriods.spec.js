// Assignment dates are mutable. The facility, role and party remain the match, including during a party merge.
const entity = "mantle.facility.FacilityParty"
const facilityId = "SPEC_FP"
const now = Date.now()
const merge = "mantle.party.DuplicateServices."
const party = name => "SPEC_FP_" + name
const row = facilityPartyId => ec.entity.find(entity).condition({facilityPartyId}).one()
const add = (partyId, roleTypeId, fromDate, thruDate) =>
    call("create#" + entity, {facilityId, partyId, roleTypeId, fromDate, thruDate}).facilityPartyId
const refusal = (name, params) => {
    try {
        call(name, params)
        return ""
    } catch (e) {
        ec.message.clearErrors()
        return String(e.message)
    }
}

spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        call("create#mantle.facility.Facility", {facilityId, facilityName: "Facility party periods"})
        for (const name of ["A", "B", "C", "D", "RACE", "X", "Y"])
            call("create#mantle.party.Party", {partyId: party(name), partyTypeEnumId: "PtyPerson"})
    },
    setup() {
        ec.artifactExecution.disableAuthz()
        ec.user.setEffectiveTime(now)
    },
    cleanup() {
        ec.user.setEffectiveTime(null)
        ec.message.clearErrors()
        ec.artifactExecution.enableAuthz()
    }
})

feature("a correction and adjacent periods keep their roles and both party view identifiers", {
    when() {
        const partyId = party("A")
        const a = add(partyId, "Manager", now - 100, now)
        const b = add(partyId, "Manager", now, now + 100)
        const c = add(partyId, "Customer", now)
        const d = add(partyId, "Manager", now + 200)
        call("update#" + entity, {facilityPartyId: a, fromDate: now - 200})
        const denied = refusal("update#" + entity, {facilityPartyId: b, thruDate: now + 201})
        const direct = refusal("update#" + entity, {facilityPartyId: c, partyId: party("B")})
        const lookup = ec.entity.find("mantle.facility.FacilityAndPartyDetail").condition("facilityPartyPeriodId", b).one()
        const at = n =>
            ec.entity
                .find(entity)
                .condition({facilityId, partyId, roleTypeId: "Manager"})
                .conditionDate("fromDate", "thruDate", now + n)
                .one()?.facilityPartyId ?? null
        return {a, b, c, d, denied, direct, lookup, periods: [-200, 0, 100, 200].map(at)}
    },
    then(r) {
        new Set([r.a, r.b, r.c, r.d]).size === 4
        r.denied.includes("FACILITY_PERIOD_OVERLAP")
        r.direct.includes("FACILITY_PARTY")
        r.lookup.facilityPartyId === "SPEC_FP_A"
        r.lookup.facilityPartyPeriodId === r.b
        r.periods == [r.a, r.b, null, r.d]
    }
})
feature("competing first assignments cannot overlap", {
    when() {
        const key = {facilityId, partyId: party("RACE"), roleTypeId: "Customer"}
        const results = parallel(
            2,
            (i, p) => {
                ec.artifactExecution.disableAuthz()
                try {
                    call("create#mantle.facility.FacilityParty", {...p.key, fromDate: p.now + i})
                    return "saved"
                } catch (e) {
                    ec.message.clearErrors()
                    return String(e.message)
                }
            },
            {key, now},
            {transaction: false}
        )
        return {results, count: ec.entity.find(entity).condition(key).count()}
    },
    then(r) {
        r.results.includes("saved")
        r.results.some(message => message.includes("FACILITY_PERIOD_OVERLAP"))
        r.count === 1
    }
})
feature("a party merge preserves role history and an adjacent scheduled return in place", {
    when() {
        const fromPartyId = party("C")
        const toPartyId = party("D")
        const first = add(fromPartyId, "BookingApprover", now - 100, now)
        const current = add(toPartyId, "BookingApprover", now, now + 100)
        const next = add(fromPartyId, "BookingApprover", now + 100)
        const other = add(fromPartyId, "Manager", now)
        call(merge + "merge#Parties", {toPartyId, fromPartyId})
        return {rows: [first, current, next, other].map(row)}
    },
    then(r) {
        r.rows.every(r => r.partyId === "SPEC_FP_D")
        Number(r.rows[0].thruDate) === now
        Number(r.rows[2].fromDate) === now + 100
        r.rows[3].roleTypeId === "Manager"
    }
})
feature("a future role collision the survivor does not cover blocks both preview and merge", {
    when() {
        const fromPartyId = party("X")
        const toPartyId = party("Y")
        const a = add(fromPartyId, "Manager", now + 200)
        const b = add(toPartyId, "Manager", now, now + 300)
        const check = call(merge + "check#PartyMerge", {fromPartyId, toPartyId})
        const error = refusal(merge + "merge#Parties", {fromPartyId, toPartyId})
        return {owners: [row(a).partyId, row(b).partyId], check, error}
    },
    then(r) {
        r.check.reasonCode === "FACILITY_PERIOD_OVERLAP"
        r.error.includes("FACILITY_PERIOD_OVERLAP")
        r.owners == ["SPEC_FP_X", "SPEC_FP_Y"]
    }
})
