// An assignment has its own history even when the same person immediately returns to a role.
const PARTY = "mantle.work.effort.WorkEffortParty"
const WORK = "mantle.work.WorkEffortServices."
const merge = "mantle.party.DuplicateServices.merge#Parties"
const now = Date.now()
const scope = (workEffortId, partyId = "WPA_A") => ({workEffortId, partyId, roleTypeId: "Assignee"})
const read = workEffortPartyId => ec.entity.find(PARTY).condition({workEffortPartyId}).one()
function refused(service, fields) {
    try {
        call(service, fields)
        return null
    } catch (err) {
        ec.message.clearErrors()
        return String(err.message)
    }
}

spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        for (const partyId of ["WPA_A", "WPA_B", "WPA_C", "WPA_D", "WPA_E", "WPA_F", "WPA_G", "WPA_H", "WPA_I", "WPA_J"])
            call("create#mantle.party.Party", {partyId, partyTypeEnumId: "PtyPerson"})
        for (const id of ["WPA_CHANGE", "WPA_RACE", "WPA_TRANSFER", "WPA_OVERLAP", "WPA_BACK", "WPA_SHARED", "WPA_ANSWER"])
            call("create#mantle.work.effort.WorkEffort", {
                workEffortId: id,
                workEffortName: id,
                workEffortTypeEnumId: "WetTask",
                statusId: "WeInPlanning"
            })
    },
    setup() {
        ec.artifactExecution.disableAuthz()
        ec.user.setEffectiveTime(now)
    },
    cleanup() {
        ec.user.setEffectiveTime(null)
        ec.artifactExecution.enableAuthz()
    }
})

feature("a handoff and immediate return get distinct IDs, and an expired ID cannot end the replacement", {
    when() {
        const key = scope("WPA_BACK")
        const old = call(WORK + "add#WorkEffortParty", {...key, comments: "before"}).workEffortPartyId
        const replace = WORK + "replace#WorkEffortParty"
        call(replace, {...key, newPartyId: "WPA_B"})
        call(replace, {...key, newPartyId: key.partyId})
        const current = call(WORK + "add#WorkEffortParty", key).workEffortPartyId
        const stale = refused(WORK + "remove#WorkEffortParty", {...key, workEffortPartyId: old})
        const update = WORK + "update#WorkEffortParty"
        const mismatch = refused(update, {...key, workEffortPartyId: current, partyId: "WPA_B", comments: "wrong"})
        call(update, {...key, workEffortPartyId: current, comments: "after"})
        return {old, current, stale, mismatch, before: read(old), after: read(current)}
    },
    then(r) {
        !!r.old && !!r.current && r.old !== r.current
        !!r.stale && r.mismatch.includes("ASSIGNMENT_REQUIRED")
        r.before.comments === "before"
        Number(r.before.thruDate) === now
        r.after.comments === "after"
        r.after.thruDate == null
    }
})

feature("direct writes reject overlaps, party changes and an end before the start", {
    when() {
        const key = scope("WPA_CHANGE")
        const workEffortPartyId = call("create#" + PARTY, {...key, fromDate: now, thruDate: now + 500}).workEffortPartyId
        call("create#" + PARTY, {...key, fromDate: now + 500})
        const overlap = refused("update#" + PARTY, {workEffortPartyId, thruDate: now + 501})
        const transfer = refused("update#" + PARTY, {workEffortPartyId, partyId: "WPA_C"})
        const reversed = refused("create#" + PARTY, {...key, fromDate: now - 100, thruDate: now - 101})
        const duplicate = refused("create#" + PARTY, {...key, fromDate: now + 100})
        return {overlap, transfer, reversed, duplicate, stored: read(workEffortPartyId)}
    },
    then(r) {
        r.overlap.includes("DATED_OVERLAP")
        r.transfer.includes("ASSIGNMENT_MISMATCH")
        r.reversed.includes("VALUE_INVALID")
        r.duplicate.includes("DATED_OVERLAP")
        r.stored.partyId === "WPA_A"
        Number(r.stored.thruDate) === now + 500
    }
})

feature("two concurrent first additions return the same assignment", {
    when() {
        const key = scope("WPA_RACE")
        const ids = parallel(
            2,
            (i, p) => {
                ec.artifactExecution.disableAuthz()
                return call("mantle.work.WorkEffortServices.add#WorkEffortParty", p).workEffortPartyId
            },
            {...key, fromDate: now}
        )
        return {ids, count: ec.entity.find(PARTY).condition(key).count()}
    },
    then(r) {
        !!r.ids[0] && r.ids[0] === r.ids[1]
        r.count === 1
    }
})

feature("party merge keeps past assignment IDs and roles, refusing overlaps without disabling the duplicate", {
    when() {
        const a = call("create#" + PARTY, {
            ...scope("WPA_TRANSFER", "WPA_C"),
            fromDate: now - 100,
            thruDate: now
        }).workEffortPartyId
        const b = call("create#" + PARTY, {...scope("WPA_TRANSFER", "WPA_D"), fromDate: now}).workEffortPartyId
        call(merge, {fromPartyId: "WPA_C", toPartyId: "WPA_D"})
        const c = call("create#" + PARTY, {...scope("WPA_OVERLAP", "WPA_E"), fromDate: now}).workEffortPartyId
        call("create#" + PARTY, {...scope("WPA_OVERLAP", "WPA_F"), fromDate: now + 500})
        const conflict = refused(merge, {fromPartyId: "WPA_E", toPartyId: "WPA_F"})
        return {
            a: read(a),
            b: read(b),
            c: read(c),
            conflict,
            from: ec.entity.find("mantle.party.Party").condition("partyId", "WPA_E").one()
        }
    },
    then(r) {
        r.a.partyId === "WPA_D" && r.b.partyId === "WPA_D"
        Number(r.a.thruDate) === now
        r.conflict.includes("DATED_OVERLAP")
        r.c.partyId === "WPA_E"
        r.from.mergedToPartyId == null
    }
})

// Two duplicates on one task: their shared past stands, and the assignment both still hold is kept once.
feature("party merge keeps a past both duplicates share and folds the assignment both hold", {
    when() {
        const add = (partyId, fromDate, thruDate) =>
            call("create#" + PARTY, {...scope("WPA_SHARED", partyId), fromDate, thruDate}).workEffortPartyId
        const ids = [
            add("WPA_G", now - 500, now - 200),
            add("WPA_H", now - 400, now - 300),
            add("WPA_H", now - 100),
            add("WPA_G", now - 50)
        ]
        const pair = {fromPartyId: "WPA_G", toPartyId: "WPA_H"}
        const preview = call("mantle.party.DuplicateServices.check#PartyMerge", pair)
        const error = refused(merge, pair)
        return {preview, error, rows: ids.map(read)}
    },
    then(r) {
        r.preview.allowed && r.error === null
        r.rows.every(row => row.partyId === "WPA_H")
        r.rows.map(row => Number(row.fromDate)) == [now - 500, now - 400, now - 100, now - 50]
        r.rows.map(row => (row.thruDate == null ? null : Number(row.thruDate))) == [now - 200, now - 300, null, now]
    }
})

// An invitation the two duplicates answered differently is a person's to settle.
feature("the merge preview refuses assignments on one task that differ", {
    when() {
        const add = (partyId, statusId) =>
            call("create#" + PARTY, {...scope("WPA_ANSWER", partyId), statusId, fromDate: now}).workEffortPartyId
        const ids = [add("WPA_I", "WeptDeclined"), add("WPA_J", "WeptAssigned")]
        const pair = {fromPartyId: "WPA_I", toPartyId: "WPA_J"}
        const preview = call("mantle.party.DuplicateServices.check#PartyMerge", pair)
        return {preview, error: refused(merge, pair), rows: ids.map(read)}
    },
    then(r) {
        r.preview.reasonCode === "DATED_OVERLAP" && r.error.includes("DATED_OVERLAP")
        r.rows.map(row => row.partyId) == ["WPA_I", "WPA_J"]
        r.rows.every(row => row.thruDate == null)
    }
})
