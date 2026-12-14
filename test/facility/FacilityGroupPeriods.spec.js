// Group membership is one period per facility and group, editable by id.
const entity = "mantle.facility.FacilityGroupMember"
const facilityId = "SPEC_FGM"
const pair = {facilityId, facilityGroupId: "SPEC_FGM_FIRST"}
const now = Date.now()

spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        call("create#mantle.facility.Facility", {facilityId, facilityName: "Group periods"})
        for (const facilityGroupId of [pair.facilityGroupId, "SPEC_FGM_OTHER", "SPEC_FGM_RACE"])
            call("create#mantle.facility.FacilityGroup", {facilityGroupId})
    },
    setup() {
        ec.artifactExecution.disableAuthz()
        ec.user.setEffectiveTime(now)
    },
    cleanup() {
        ec.user.setEffectiveTime(null)
        ec.artifactExecution.enableAuthz()
    },
    cleanupSpec() {
        ec.artifactExecution.disableAuthz()
        ec.entity.find(entity).condition({facilityId}).deleteAll()
        ec.entity.find("mantle.facility.FacilityGroup").condition("facilityGroupId", "in",
            [pair.facilityGroupId, "SPEC_FGM_OTHER", "SPEC_FGM_RACE"]).deleteAll()
        ec.entity.find("mantle.facility.Facility").condition({facilityId}).deleteAll()
        ec.artifactExecution.enableAuthz()
    }
})

feature("a correction, a touching period and a return keep both relationship directions", {
    when() {
        const add = fields => call("create#" + entity, {...pair, ...fields}).facilityGroupMemberId
        const first = add({sequenceNum: 4, thruDate: now + 1000})
        const next = add({fromDate: now + 1000, thruDate: now + 2000})
        const last = add({fromDate: now + 3000})
        const other = add({facilityGroupId: "SPEC_FGM_OTHER", fromDate: now})
        const at = ms => ec.entity.find(entity).condition(pair).conditionDate("fromDate", "thruDate", ms).one()?.facilityGroupMemberId
        const implicit = at(now - 1)
        call("update#" + entity, {facilityGroupMemberId: first, fromDate: now - 500})
        const refuse = fields => {
            try {
                call("update#" + entity, {facilityGroupMemberId: next, ...fields})
                return ""
            } catch (e) {
                ec.message.clearErrors()
                return String(e.message)
            }
        }
        const conflict = refuse({thruDate: now + 3001})
        const reversed = refuse({thruDate: now + 999})
        const facility = ec.entity.find("mantle.facility.Facility").condition({facilityId}).one()
        const group = ec.entity.find("mantle.facility.FacilityGroup").condition({facilityGroupId: pair.facilityGroupId}).one()
        return {first, next, last, other, implicit, conflict, reversed,
            timeline: [-500, 0, 1000, 2000, 3000].map(delta => at(now + delta) ?? null),
            groups: facility.findRelated("groups", null, ["fromDate"], false, false),
            members: group.findRelated("members", null, ["fromDate"], false, false)}
    },
    then(r) {
        r.first && r.next && r.last && r.other
        new Set([r.first, r.next, r.last, r.other]).size == 4
        r.implicit == null
        r.conflict.includes("FACILITY_PERIOD_OVERLAP")
        r.reversed.includes("FACILITY_PERIOD_DATES")
        r.timeline == [r.first, r.first, r.next, null, r.last]
        r.groups.some(row => row.facilityGroupMemberId == r.other)
        r.members.map(row => row.facilityGroupMemberId) == [r.first, r.next, r.last]
        r.members[0].sequenceNum == 4
    }
})

feature("concurrent first inserts with different dates cannot establish overlapping memberships", {
    when() {
        const scope = {facilityId, facilityGroupId: "SPEC_FGM_RACE"}
        const results = parallel(2, (i, p) => {
            ec.artifactExecution.disableAuthz()
            try {
                call("create#mantle.facility.FacilityGroupMember", {...p.scope, fromDate: p.now + i})
                return "written"
            } catch (e) {
                ec.message.clearErrors()
                return String(e.message)
            }
        }, {scope, now}, {transaction: false})
        return {results, count: ec.entity.find(entity).condition(scope).count()}
    },
    then(r) {
        r.results.includes("written")
        r.results.some(message => message.includes("FACILITY_PERIOD_OVERLAP"))
        r.count == 1
    }
})
