// One continuous assignment per work effort, party and role. A merge or placeholder claim
// transfers that same assignment, including its past state and audit identity.
const {find, denied, ms, active} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const periods = ec.resource.script("component://mr-mantle/service/mantle/work/WorkPeriods.js")
const PARTY = "mantle.work.effort.WorkEffortParty"
const rowsOf = () => ec.resource.script("component://mr-mantle/service/mantle/work/WorkRows.js")
const fieldRules = () => ec.resource.script("component://mr-mantle/service/mantle/work/WorkFieldRules.js")
const TRANSFER = "WorkEffortPartyTransfer"

function guard(key, period, original) {
    const transferred = original && original.partyId !== key.partyId
    if (transferred && ec.context.sharedMap[TRANSFER] !== period.workEffortPartyId)
        denied("ASSIGNMENT_MISMATCH", "Only a merge or account claim can transfer an assignment")
    if (!original || transferred) {
        const party = find("mantle.party.Party", {partyId: key.partyId}).forNoKeyUpdate(true).one()
        if (!party || party.mergedToPartyId) denied("PARTY_UNAVAILABLE", "Choose an available party")
    }
    // a home's task is given to its own people
    if (!original) ec.resource.script("component://mr-mantle/service/mantle/work/HouseholdTasks.js").guardParty(key)
    periods.link(PARTY, key, "workEffortPartyId", period, original, {unchanged: ["partyId"]})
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

// The assignments of a work effort that match the fields given, past the user's filters: the callers have answered for the work.
function matching({workEffortId, partyId, roleTypeId, workEffortPartyId, fromDate}) {
    const query = rowsOf().find(PARTY).condition("workEffortId", workEffortId).orderBy("fromDate")
    for (const [name, value] of Object.entries({partyId, roleTypeId, workEffortPartyId, fromDate})) if (value) query.condition(name, value)
    return Array.from(query.list())
}
// An editor may only select an ID that still belongs to the authorized work effort, and to the party and role when given.
function selected(p) {
    periods.lockWork(p.workEffortId)
    const [row] = p.workEffortPartyId ? matching(p) : []
    if (!row) denied("ASSIGNMENT_REQUIRED", "Choose an assignment on this work effort")
    return row
}
// Whether the change opens an ended assignment or lengthens it, which gives its party the work as a new assignment does.
const lengthens = (row, p) => Object.keys(p).includes("thruDate") && (ms(p.thruDate) ?? Infinity) > (ms(row.thruDate) ?? Infinity)
// Why the change (update#WorkEffortParty) is not made of an assignment, by the field rules of the item: it takes on or off an assignee.
function assigneeRefusal(row, p) {
    const {AWAY, assigneeRefusal: refusal} = fieldRules()
    // an end in the future is asked now, as nobody is when it comes
    const isOff = AWAY.includes(p.statusId || row.statusId) || !!(Object.keys(p).includes("thruDate") ? p.thruDate : row.thruDate)
    return refusal(row.workEffortId, row.roleTypeId, ids => (isOff ? ids.filter(id => id !== row.partyId) : ids.concat(row.partyId)))
}
// remove#WorkEffortParty: a scheduled assignment is cancelled at its start only when its ID is given.
function end(p) {
    periods.lockWork(p.workEffortId)
    const now = ec.user.nowTimestamp
    const open = row => (p.workEffortPartyId ? (ms(row.thruDate) ?? Infinity) > Math.max(ms(now), ms(row.fromDate)) : active(row))
    const rows = matching(p).filter(open)
    if (p.workEffortPartyId && !rows.length) throw new Error("Choose a current assignment on this work effort")
    const leaving = rows.filter(row => row.roleTypeId === "Assignee").map(row => row.partyId)
    const refusal = leaving.length
        ? fieldRules().assigneeRefusal(p.workEffortId, "Assignee", ids => ids.filter(id => !leaving.includes(id)))
        : null
    if (refusal) return void ec.message.addError(refusal)
    for (const row of rows) {
        row.set("thruDate", ms(row.fromDate) > ms(now) ? row.fromDate : now)
        rowsOf().save(row)
    }
}
function list(p) {
    const work = find("mantle.work.effort.WorkEffort", {workEffortId: p.workEffortId}).one()
    const {recordSeen} = ec.resource.script("component://mr-mantle/service/mantle/search/SearchScope.js")
    if (!work || work.workEffortTypeEnumId === "WetGoal" || !recordSeen("MantleTask", p.workEffortId))
        denied("RECORD_UNAVAILABLE", "Choose an existing work effort")
    return matching(p).map(row => row.getMap())
}

;({guard, transfer, selected, lengthens, assigneeRefusal, end, list})
