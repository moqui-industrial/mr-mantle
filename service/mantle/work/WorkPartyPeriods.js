// One continuous assignment per work effort, party and role. A merge or placeholder claim
// transfers that same assignment, including its past state and audit identity.
const {find, denied} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const periods = ec.resource.script("component://mr-mantle/service/mantle/work/WorkPeriods.js")
const PARTY = "mantle.work.effort.WorkEffortParty"
const TRANSFER = "WorkEffortPartyTransfer"

function guard(key, period, original) {
    const transferred = original && original.partyId !== key.partyId
    if (transferred && ec.context.sharedMap[TRANSFER] !== period.workEffortPartyId)
        denied("ASSIGNMENT_MISMATCH", "Only a merge or account claim can transfer an assignment")
    if (!original || transferred) {
        const party = find("mantle.party.Party", {partyId: key.partyId}).forNoKeyUpdate(true).one()
        if (!party || party.mergedToPartyId) denied("PARTY_UNAVAILABLE", "Choose an available party")
    }
    periods.lockWork(key.workEffortId)
    if (original && find(PARTY, {workEffortPartyId: period.workEffortPartyId}).one()?.partyId !== original.partyId)
        denied("STALE_REVISION", "The assignment changed. Reload before saving")
    periods.guard(PARTY, key, "workEffortPartyId", period, original)
}

function transfer(row, partyId) {
    const shared = ec.context.sharedMap
    const before = shared[TRANSFER]
    shared[TRANSFER] = row.workEffortPartyId
    try {
        row.set("partyId", partyId)
        row.update()
    } finally {
        shared[TRANSFER] = before
    }
}

// An editor may only select an ID that still belongs to the authorized work effort, party and role.
function selected({workEffortId, partyId, roleTypeId, workEffortPartyId}) {
    periods.lockWork(workEffortId)
    const row = ec.entity.find(PARTY).condition("workEffortPartyId", workEffortPartyId)
        .condition("workEffortId", workEffortId).condition("partyId", partyId).condition("roleTypeId", roleTypeId).one()
    if (!row) denied("ASSIGNMENT_REQUIRED", "Choose an assignment on this work effort")
}

;({guard, transfer, selected})
