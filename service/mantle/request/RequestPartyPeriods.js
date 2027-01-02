// A merge moves the same assignment, including its history. A normal change of assignee
// ends a period and starts another, even if that person held the role earlier.
const {find, denied, ms, active} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const periods = ec.resource.script("component://mr-mantle/service/mantle/PeriodGuard.js")
const PARTY = "mantle.request.RequestParty"
const REQUEST = "mantle.request.Request"
const TRANSFER = "RequestPartyTransfer"

function guard(key, period, original) {
    const transferred = original && original.partyId !== key.partyId
    if (transferred && ec.context.sharedMap[TRANSFER] !== period.requestPartyId)
        denied("ASSIGNMENT_MISMATCH", "Only a party merge can transfer an assignment")
    if (!original || transferred) {
        const party = find("mantle.party.Party", {partyId: key.partyId}).forNoKeyUpdate(true).one()
        if (!party || party.mergedToPartyId) denied("PARTY_UNAVAILABLE", "Choose an available party")
    }
    periods.guard(REQUEST, {requestId: key.requestId}, PARTY, key, "requestPartyId", period, original, {unchanged: ["partyId"]})
}

// The preview and the merge (write, folding) keep the shared past, fold a current duplicate of the same role and refuse
// any other current or future overlap (PeriodGuard.mergePeriods). A return after a gap keeps both periods.
function checkMerge(toPartyId, fromPartyId, write = false) {
    const rows = Array.from(find(PARTY).condition("partyId", "in", [toPartyId, fromPartyId]).orderBy("fromDate").list())
    // A generic party merge must never transfer access to a confidential filing.
    const moved = rows.filter(row => row.partyId === fromPartyId).map(row => row.requestId)
    const people = ec.resource.script("component://mr-mantle/service/mantle/request/PeopleCases.js")
    if (people.caseIds(moved).length) denied("DEPENDENCY_UNAVAILABLE", "A protected record prevents this merge")
    const refuse = () => denied("REQUEST_PERIOD_OVERLAP", "Resolve conflicting request assignments before merging")
    return periods.mergePeriods(rows, toPartyId, fromPartyId, row => JSON.stringify([row.requestId, row.roleTypeId]),
        () => true, refuse, write)
}

function transfer(row, partyId) {
    const shared = ec.context.sharedMap
    const before = shared[TRANSFER]
    shared[TRANSFER] = row.requestPartyId
    const move = () => {
        row.set("partyId", partyId)
        row.update()
    }
    try {
        if (row.roleTypeId === "Assignee")
            ec.resource
                .script("component://mr-mantle/service/mantle/request/SupportCases.js")
                .withAssigneeWrite(row.requestId, move)
        else move()
    } finally {
        shared[TRANSFER] = before
    }
}

function lock(requestId) {
    const parent = ec.entity.find(REQUEST).condition({requestId}).useCache(false).forNoKeyUpdate(true).one()
    if (!parent || parent.requestTypeEnumId === "RqtHrCase") denied("RECORD_UNAVAILABLE", "Choose an available request")
}
// The ID must identify the role on the same request and party the caller was allowed to edit.
function selected({requestPartyId, requestId, partyId, roleTypeId, endNow, thruDate, clearThruDate, receiveNotifications}) {
    requireChange(requestId, roleTypeId)
    lock(requestId)
    const row = ec.entity
        .find(PARTY)
        .condition("requestPartyId", requestPartyId)
        .condition("requestId", requestId)
        .condition("partyId", partyId)
        .condition("roleTypeId", roleTypeId)
        .useCache(false)
        .one()
    if (!row || (endNow && !active(row))) denied("ASSIGNMENT_MISMATCH", "Choose an assignment on this request")
    const changes = {requestPartyId}
    if (endNow) changes.thruDate = ec.user.nowTimestamp
    else if (clearThruDate) changes.thruDate = null
    else if (thruDate != null) changes.thruDate = thruDate
    if (receiveNotifications != null) changes.receiveNotifications = receiveNotifications
    return changes
}

// The REST item and list (find#RequestParties, update# and end#RequestPartyPeriod) check themselves that the caller sees the request.
function visible(requestId) {
    if (!ec.resource.script("component://mr-mantle/service/mantle/search/SearchScope.js").recordSeen("MantleRequest", requestId))
        denied("RECORD_UNAVAILABLE", "Choose an available request")
}
// Seeing a request is not the right to change it. A support case has its own rule, and so has an organization's purchase request
// (PurchaseRequests.js requirePeople: its requester or a buyer). Another one is changed as Projects' triage changes it: in its
// project by one who may work there (get#ProjectAccess), and with no project by ADMIN or a holder of PROJECT_MANAGE in its
// organization, the rule of a task of no project (WorkAccess.js), or by any of them while it has none yet (intake). With
// authorization off the caller decided. newPartyId: the one party the role is to have (replace#RequestParty), no change where it has
// it already. Each service here asks this, and a page does before it adds a party.
function requireChange(requestId, roleTypeId, newPartyId = null) {
    if (newPartyId) {
        const holders = Array.from(find(PARTY, {requestId, roleTypeId}).list()).filter(row => active(row))
        if (holders.length && holders.every(row => row.partyId === newPartyId)) return
    }
    const {isCase} = ec.resource
        .script("component://mr-mantle/service/mantle/request/SupportCases.js")
        .execute("checkChange", {requestId})
    if (isCase || !ec.user.userId) return
    const purchase = ec.resource.script("component://mr-mantle/service/mantle/request/PurchaseRequests.js")
    if (purchase.governs(requestId)) return purchase.requirePeople({requestId, roleTypeId})
    if (ec.artifactExecution.authzDisabled()) return
    const request = find(REQUEST, {requestId}).one()
    if (!request) denied("RECORD_UNAVAILABLE", "Choose an available request")
    const {rootWorkEffortId, organizationPartyId} = request
    const work = ec.resource.script("component://mr-mantle/service/mantle/work/WorkAccess.js")
    const allowed = rootWorkEffortId
        ? ec.service
              .sync()
              .name("mantle.work.ProjectServices.get#ProjectAccess")
              .parameters({workEffortId: rootWorkEffortId, need: "none"})
              .call()?.canUpdate
        : organizationPartyId
          ? work.managesUnprojected(organizationPartyId)
          : work.managesProjects()
    if (!allowed) denied("PERMISSION_DENIED", "You may not change the parties of request " + requestId)
}
function list({requestId, partyId, roleTypeId, requestPartyId, fromDate}) {
    visible(requestId)
    const query = ec.entity.find(PARTY).condition("requestId", requestId).orderBy("fromDate").useCache(false)
    for (const [name, value] of Object.entries({partyId, roleTypeId, requestPartyId, fromDate})) if (value) query.condition(name, value)
    return Array.from(query.list()).map(row => row.getMap())
}
function editable({requestId, requestPartyId}) {
    visible(requestId)
    // each a condition of its own, since one() with the whole key leaves out a map's other fields
    const read = () =>
        ec.entity.find(PARTY).condition("requestId", requestId).condition("requestPartyId", requestPartyId).useCache(false).one()
    requireChange(requestId, read()?.roleTypeId)
    lock(requestId)
    const row = read()
    if (!row) denied("ASSIGNMENT_MISMATCH", "Choose an assignment on this request")
    return row
}
function change(p) {
    const row = editable(p)
    if (Object.keys(p).includes("thruDate")) row.set("thruDate", p.thruDate || null)
    if (p.receiveNotifications != null) row.set("receiveNotifications", p.receiveNotifications)
    row.update()
}
function end(p) {
    const row = editable(p)
    const now = ec.user.nowTimestamp
    if ((ms(row.thruDate) ?? Infinity) <= Math.max(ms(now), ms(row.fromDate))) return
    row.set("thruDate", ms(row.fromDate) > ms(now) ? row.fromDate : now)
    row.update()
}

// A role replacement ends current assignments and respects any scheduled successor.
// Repeating the same selection does not create an assignment for the case volume report.
function replace({requestId, roleTypeId, newPartyId}) {
    // the party before the request, as a party merge locks them
    periods.lockParties(newPartyId)
    lock(requestId)
    const at = ec.user.nowTimestamp
    const held = ec.entity.find(PARTY).condition({requestId, roleTypeId}).orderBy("fromDate").useCache(false).list()
    let kept = null
    let thruDate = null
    for (const row of held) {
        if (!active(row, at)) {
            if (ms(row.fromDate) > ms(at) && (ms(row.thruDate) ?? Infinity) > ms(row.fromDate) && !thruDate)
                thruDate = row.fromDate
            continue
        }
        if (row.partyId === newPartyId) kept = row.requestPartyId
        else {
            // lock found the request for the user, who may no longer find it once their own role among these has ended
            ec.service
                .sync()
                .name("update#" + PARTY)
                .parameters({requestPartyId: row.requestPartyId, thruDate: at})
                .disableAuthz()
                .throwOnError(true)
                .call()
        }
    }
    if (kept) return kept
    const added = ec.service
        .sync()
        .name("create#" + PARTY)
        .parameters({requestId, roleTypeId, partyId: newPartyId, fromDate: at, thruDate})
        .disableAuthz()
        .call()
    return added?.requestPartyId
}

;({guard, checkMerge, transfer, requireChange, selected, replace, list, change, end})
