// Role periods survive a handoff, a return to the same party, and a permitted duplicate merge.
const ROLE = "mantle.request.RequestParty"
const REQUIREMENT = "mantle.request.requirement.RequirementParty"
const SERVICE = "mantle.request.RequestServices."
const DUPLICATE = "mantle.party.DuplicateServices."
const at = Date.now()
const read = requestPartyId => ec.entity.find(ROLE).condition({requestPartyId}).one()
const key = (requestId, partyId) => ({requestId, partyId, roleTypeId: "Assignee"})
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
        for (const partyId of ["RP_A", "RP_B", "RP_C", "RP_D", "RP_E", "RP_F", "RP_G"])
            call("create#mantle.party.Party", {partyId, partyTypeEnumId: "PtyPerson"})
        for (const requestId of ["RP_CHANGE", "RP_OTHER", "RP_TRANSFER", "RP_CLASH", "RP_PRIVATE", "RP_RACE"])
            call("create#mantle.request.Request", {
                requestId,
                requestTypeEnumId: requestId === "RP_PRIVATE" ? "RqtHrCase" : "RqtBugFix",
                statusId: "ReqDraft",
                requestName: requestId
            })
        call("create#mantle.request.requirement.Requirement", {requirementId: "RP_REQ", requirementTypeEnumId: "RqTpProduct"})
    },
    setup() {
        ec.artifactExecution.disableAuthz()
        ec.user.setEffectiveTime(at)
    },
    cleanup() {
        ec.user.setEffectiveTime(null)
        ec.artifactExecution.enableAuthz()
    }
})

feature("a handoff back to the first person retains three periods and respects the next scheduled role", {
    when() {
        const requestId = "RP_CHANGE"
        const replace = newPartyId =>
            call(SERVICE + "replace#RequestParty", {requestId, roleTypeId: "Assignee", newPartyId}).requestPartyId
        const future = call("create#" + ROLE, {...key(requestId, "RP_B"), fromDate: at + 1000}).requestPartyId
        const first = replace("RP_A")
        const repeated = replace("RP_A")
        ec.user.setEffectiveTime(at + 100)
        const middle = replace("RP_B")
        ec.user.setEffectiveTime(at + 200)
        const back = replace("RP_A")
        const params = {...key(requestId, "RP_A"), requestPartyId: back}
        call(SERVICE + "update#RequestParty", {...params, receiveNotifications: "Y"})
        const wrongRequest = refused(SERVICE + "update#RequestParty", {...params, requestId: "RP_OTHER", endNow: true})
        const wrongParty = refused(SERVICE + "update#RequestParty", {...params, partyId: "RP_B", endNow: true})
        const stale = refused(SERVICE + "update#RequestParty", {...params, requestPartyId: first, endNow: true})
        const overlapping = refused("update#" + ROLE, {requestPartyId: first, thruDate: at + 201})
        const corrected = at + 101
        call("update#" + ROLE, {requestPartyId: middle, fromDate: corrected})
        return {
            first,
            repeated,
            middle,
            back,
            wrongRequest,
            wrongParty,
            stale,
            overlapping,
            rows: [first, middle, back, future].map(read)
        }
    },
    then(r) {
        !!r.first && r.first === r.repeated && r.first !== r.back
        r.wrongRequest.includes("ASSIGNMENT_MISMATCH") && r.wrongParty.includes("ASSIGNMENT_MISMATCH")
        r.stale.includes("ASSIGNMENT_MISMATCH") && r.overlapping.includes("DATED_OVERLAP")
        r.rows.map(row => row.partyId) == ["RP_A", "RP_B", "RP_A", "RP_B"]
        r.rows.map(row => Number(row.fromDate)) == [at, at + 101, at + 200, at + 1000]
        r.rows.slice(0, 3).map(row => Number(row.thruDate)) == [at + 100, at + 200, at + 1000]
        r.rows[2].receiveNotifications === "Y"
    }
})

feature("two concurrent first replacements of a role with the same party create one assignment", {
    when() {
        const params = {requestId: "RP_RACE", roleTypeId: "Assignee", newPartyId: "RP_A"}
        const ids = parallel(
            2,
            (i, p) => {
                ec.artifactExecution.disableAuthz()
                return call("mantle.request.RequestServices.replace#RequestParty", p).requestPartyId
            },
            params
        )
        return {ids, count: ec.entity.find(ROLE).condition(key("RP_RACE", "RP_A")).count()}
    },
    then(r) {
        !!r.ids[0] && r.ids[0] === r.ids[1] && r.count === 1
    }
})

feature("a requirement supplier can return after an end and cannot extend into the new period", {
    when() {
        const supplier = {requirementId: "RP_REQ", partyId: "RP_A", roleTypeId: "Supplier"}
        const old = call("create#" + REQUIREMENT, {...supplier, fromDate: at - 500, thruDate: at}).requirementPartyId
        const next = call("create#" + REQUIREMENT, {...supplier, fromDate: at + 500}).requirementPartyId
        const clash = refused("update#" + REQUIREMENT, {requirementPartyId: old, thruDate: at + 501})
        call("update#" + REQUIREMENT, {requirementPartyId: next, fromDate: at})
        const saved = ec.entity.find(REQUIREMENT).condition({requirementPartyId: next}).one()
        return {old, next, clash, saved}
    },
    then(r) {
        !!r.old && !!r.next && r.old !== r.next
        r.clash.includes("DATED_OVERLAP")
        Number(r.saved.fromDate) === at
    }
})

feature("merge and preview accept disjoint histories, refuse overlaps and protect confidential filings", {
    when() {
        const old = call("create#" + ROLE, {...key("RP_TRANSFER", "RP_C"), fromDate: at - 200, thruDate: at}).requestPartyId
        const back = call("create#" + ROLE, {...key("RP_TRANSFER", "RP_D"), fromDate: at + 100}).requestPartyId
        const merge = (fromPartyId, toPartyId) => {
            const params = {fromPartyId, toPartyId}
            const preview = call(DUPLICATE + "check#PartyMerge", params)
            const error = refused(DUPLICATE + "merge#Parties", params)
            return {preview, error}
        }
        const moved = merge("RP_C", "RP_D")
        const still = call("create#" + ROLE, {...key("RP_CLASH", "RP_E"), fromDate: at}).requestPartyId
        call("create#" + ROLE, {...key("RP_CLASH", "RP_F"), fromDate: at + 10})
        const blocked = merge("RP_E", "RP_F")
        const reporter = call("create#" + ROLE, {...key("RP_PRIVATE", "RP_G"), roleTypeId: "Reporter"}).requestPartyId
        const protectedRole = merge("RP_G", "RP_F")
        return {moved, old: read(old), back: read(back), blocked, still: read(still), protectedRole, reporter: read(reporter)}
    },
    then(r) {
        r.moved.preview.allowed && !r.moved.error
        r.old.partyId === "RP_D" && r.back.partyId === "RP_D" && Number(r.old.thruDate) === at
        r.blocked.preview.reasonCode === "REQUEST_PERIOD_OVERLAP" && r.blocked.error.includes("REQUEST_PERIOD_OVERLAP")
        r.still.partyId === "RP_E"
        r.protectedRole.preview.reasonCode === "DEPENDENCY_UNAVAILABLE" &&
            r.protectedRole.error.includes("DEPENDENCY_UNAVAILABLE")
        !JSON.stringify(r.protectedRole).includes("RP_PRIVATE")
        r.reporter.partyId === "RP_G"
    }
})
