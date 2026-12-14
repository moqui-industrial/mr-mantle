// A message filed both on a case and on a project is visible only at their intersection.
// Each caller still checks the ordinary rules of its own surface. A checkedRequestId is a
// case already authorized by SupportPortal, including a guest's case link.
const {find, one, rows, active} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const notes = ec.resource.script("component://mr-mantle/service/mantle/record/RecordNotes.js")
const REQUEST = "mantle.request.Request"
const WORK = "mantle.work.effort.WorkEffort"
const CLIENT = ["Customer", "CustomerBillTo", "ClientManager", "ClientBilling"]
const CONTACT = ["PrtContact", "PrtEmployee", "PrtRepresentative"]
const EVENT = "mantle.party.communication.CommunicationEvent"

function onCase(event, request, partyId, checkedRequestId) {
    const {requestId, organizationPartyId} = request
    if (requestId !== checkedRequestId) {
        if (request.senderVerified === "N" || partyId !== ec.user.userAccount?.partyId) return false
        try {
            ec.resource
                .script("component://mr-mantle/service/mantle/party/ExternalAccess.js")
                .check({scope: "CaseView", recordType: "Request", recordId: requestId, organizationPartyId})
        } catch (_) {
            return false
        }
    }
    const knowledge = ec.resource.script("component://mr-mantle/service/mantle/request/Knowledge.js")
    const side = new Set(
        rows("mantle.request.RequestParty", {requestId})
            .filter(row => ["Customer", "Reporter"].includes(row.roleTypeId) && active(row) && !knowledge.isStaff(row.partyId))
            .map(row => row.partyId)
    )
    if (side.has(event.fromPartyId)) return true
    if (!side.has(event.toPartyId)) return false
    return (
        !event.emailMessageId ||
        one("moqui.basic.email.EmailMessage", {emailMessageId: event.emailMessageId})?.statusId === "ES_SENT"
    )
}
function onProject(event, workEffortId, partyId, candidates) {
    if (!find(WORK + "Setting", {workEffortId, settingTypeEnumId: "WstClientSignIn", settingValue: "Y"}).count()) return false
    const clients = rows(WORK + "Party", {workEffortId})
        .filter(row => CLIENT.includes(row.roleTypeId) && candidates.has(row.partyId) && active(row))
        .map(row => row.partyId)
    if (!clients.length) return false
    const side = new Set([partyId, ...clients])
    for (const id of clients) {
        for (const row of rows("mantle.party.PartyRelationship", {toPartyId: id}))
            if (CONTACT.includes(row.relationshipTypeEnumId) && active(row)) side.add(row.fromPartyId)
    }
    return (
        side.has(event.fromPartyId) ||
        side.has(event.toPartyId) ||
        rows(EVENT + "Party", {communicationEventId: event.communicationEventId}).some(row => side.has(row.partyId))
    )
}
function matches(event, partyId, checkedRequestId) {
    const requestIds = new Set(checkedRequestId ? [checkedRequestId] : [])
    const workIds = new Set()
    const cases = []
    const projects = new Set()
    for (const communicationEventId of new Set([event.communicationEventId, event.rootCommEventId].filter(Boolean))) {
        const key = {communicationEventId}
        for (const link of rows(REQUEST + "CommEvent", key)) requestIds.add(link.requestId)
        for (const link of rows(WORK + "CommEvent", key)) workIds.add(link.workEffortId)
        for (const update of rows(WORK + "Update", key)) {
            if (!notes.external(update)) return false
            workIds.add(update.workEffortId)
        }
        for (const link of rows(EVENT + "Record", key)) {
            if (link.recordEntityName === WORK) workIds.add(link.recordId)
            if (link.recordEntityName === REQUEST) requestIds.add(link.recordId)
        }
    }
    for (const requestId of requestIds) {
        const request = one(REQUEST, {requestId})
        if (!request || request.requestTypeEnumId === "RqtHrCase") return false
        if (request.rootWorkEffortId) workIds.add(request.rootWorkEffortId)
        if (one("mantle.request.support.CaseProfile", {requestId})) cases.push(request)
    }
    if (!cases.length || !workIds.size) return true
    for (const workEffortId of workIds) {
        const work = one(WORK, {workEffortId})
        if (!work || work.isTemplate === "Y") return false
        if (work.workEffortTypeEnumId === "WetTask" && !["WevAllUsers", "WevGeneral"].includes(work.visibilityEnumId)) return false
        const project = work.rootWorkEffortId ? one(WORK, {workEffortId: work.rootWorkEffortId}) : work
        if (!project || project.isTemplate === "Y") return false
        if (project.workEffortTypeEnumId === "WetProject") {
            if (!["WetProject", "WetTask", "WetMilestone", "WetRelease"].includes(work.workEffortTypeEnumId)) return false
            projects.add(project.workEffortId)
        }
    }
    if (!projects.size) return true
    if (!partyId || partyId !== ec.user.userAccount?.partyId || !ec.user.hasPermission("PROJECT_CLIENT")) return false
    if (["CeCancelled", "CeBounced", "CeInProgress", "CeReady"].includes(event.statusId)) return false
    if (!cases.every(request => onCase(event, request, partyId, checkedRequestId))) return false
    const candidates = new Set([partyId])
    for (const row of rows("mantle.party.PartyRelationship", {fromPartyId: partyId}))
        if (CONTACT.includes(row.relationshipTypeEnumId) && active(row)) candidates.add(row.toPartyId)
    return Array.from(projects).every(id => onProject(event, id, partyId, candidates))
}
function allows(event, partyId, checkedRequestId = null) {
    if (!notes.external(event)) return false
    // Both parents must be found even when one of them is outside the viewer's filtered rows.
    const disabled = ec.artifactExecution.disableAuthz()
    try {
        return matches(event, partyId, checkedRequestId)
    } finally {
        if (!disabled) ec.artifactExecution.enableAuthz()
    }
}
;({allows})
