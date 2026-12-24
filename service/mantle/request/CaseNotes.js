// The internal notes and messages of a support case (a Request with a CaseProfile): outside the case's own page they are read only by
// the people who may open the case and by those who handle it, whatever else shows the request (its card in Commons, Marble's request
// page, a project, the search, a notice). Internal is what is not for the customer (RecordNotes.js external), as Commerce leaves them
// out (StoreOperations.js); mail received from an address of no known party is the customer's side (withCustomer), whatever audience
// it was filed with. The others read the rest and are not told that something is left out.
//
// Who may open a case is the rule of the app that has its page: each registers its own (ServiceRegister, type SupportCaseAccess, a
// service of the interface SupportCaseServices.check#CaseAccess), as MR BOSS does for Customer Service. With none registered it is who
// works support cases and may work this one (QueueAccess.js). Who handles a case needs no permission: a current member of its queue's
// service team and the person it is assigned to now, but in a restricted queue the team alone. That is for reading these notes only,
// not for opening, changing or answering the case. A person's own note, a message they take part in and a post of a mailbox they read
// stay theirs. A call with no user (a job) reads all, as before.
const {find, access} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {unique} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const REQUEST = "mantle.request.Request"
const PROFILE = "mantle.request.support.CaseProfile"
const EVENT = "mantle.party.communication.CommunicationEvent"
const REGISTER = "SupportCaseAccess"
const recordNotes = () => ec.resource.script("component://mr-mantle/service/mantle/record/RecordNotes.js")

// The support cases that the events, or the roots of their threads, are filed on: {communicationEventId: [requestId]}.
function supportCases(communicationEventIds) {
    const filedOn = ec.resource
        .script("component://mr-mantle/service/mantle/request/PeopleCases.js")
        .filedRequests(communicationEventIds)
    const requestIds = unique(Object.values(filedOn).flat())
    if (!requestIds.length) return {}
    const cases = new Set(
        Array.from(find(PROFILE).condition("requestId", "in", requestIds).selectField("requestId").list(), row => row.requestId)
    )
    return Object.fromEntries(
        Object.entries(filedOn)
            .map(([id, ids]) => [id, ids.filter(requestId => cases.has(requestId))])
            .filter(([, ids]) => ids.length)
    )
}
const queueAccess = () => ec.resource.script("component://mr-mantle/service/mantle/request/QueueAccess.js")
const queueOf = request => queueAccess().currentQueues().find(row => row.requestCategoryId === request.requestCategoryId)
const assignees = requestId =>
    find("mantle.request.RequestParty", {requestId, roleTypeId: "Assignee"})
        .conditionDate("fromDate", "thruDate", ec.user.nowTimestamp)
// Mantle's own answer, for a server without an app that has the case's page.
function mayWork(requestId) {
    if (!["SUPPORT_CASE_EDIT", "SUPPORT_CASE_MANAGE", "SUPPORT_POLICY_EDIT"].some(permission => access.has(permission))) return false
    const request = find(REQUEST, {requestId}).one()
    const facilityScope = ec.resource.script("component://mr-mantle/service/mantle/facility/FacilityScope.js")
    if (!request || !facilityScope.owns(facilityScope.requestScope(), request.organizationPartyId)) return false
    const assignee = assignees(requestId).limit(1).list()[0]
    return queueAccess().canWork(queueOf(request), request.organizationPartyId, assignee?.partyId || null, request.requestCategoryId)
}
// Whether the user handles the support case now: a member of its queue's service team, or its assignee (QueueAccess.js handles).
function handles(requestId) {
    const partyId = ec.user.userAccount?.partyId
    const request = partyId && find(REQUEST, {requestId}).one()
    if (!request) return false
    const assigned = assignees(requestId).condition("partyId", partyId).count() > 0
    return queueAccess().handles(queueOf(request), request.organizationPartyId, assigned)
}
// Whether the user may open the support case. An app whose rule fails is logged and does not open it.
function mayOpen(requestId) {
    if (!ec.user.userId) return false
    const registered = Array.from(
        find("moqui.service.ServiceRegister", {serviceTypeEnumId: REGISTER}).useCache(true).list()
    )
    if (!registered.length) return mayWork(requestId)
    return registered.some(row => {
        ec.message.pushErrors()
        try {
            const out = ec.service.sync().name(row.serviceName).parameters({requestId}).call()
            if (ec.message.hasError()) throw new Error(ec.message.getErrorsString())
            return out?.mayOpen === true
        } catch (error) {
            ec.logger.error(row.serviceRegisterId + ": access to case " + requestId + " could not be checked: " + (error?.message || error))
            return false
        } finally {
            ec.message.clearErrors()
            ec.message.popErrors()
        }
    })
}
// The events (rows) that are with the customer: those for them, and the mail received from an address of no known party.
function withCustomer(events) {
    const {external} = recordNotes()
    const unknown = events.filter(event => !external(event) && event.emailMessageId && !event.fromPartyId && event.audienceEnumId !== "RecPrivate")
    const received = new Set(
        unknown.length
            ? Array.from(
                  find("moqui.basic.email.EmailMessage")
                      .condition("emailMessageId", "in", unknown.map(event => event.emailMessageId))
                      .condition("statusId", "in", ["ES_RECEIVED", "ES_VIEWED"])
                      .selectField("emailMessageId")
                      .list(),
                  row => row.emailMessageId
              )
            : []
    )
    return events.filter(event => external(event) || (!event.fromPartyId && received.has(event.emailMessageId)))
}
// The internal events among the ids that are filed on a support case.
function internalEvents(communicationEventIds, filedOn = supportCases(communicationEventIds)) {
    const ids = Object.keys(filedOn)
    if (!ids.length) return []
    const events = Array.from(
        find(EVENT)
            .condition("communicationEventId", "in", ids)
            .selectField([
                "communicationEventId", "audienceEnumId", "noteUserId", "fromPartyId", "toPartyId", "contactListId", "emailMessageId"
            ])
            .list()
    )
    const shared = new Set(withCustomer(events))
    return events.filter(event => !shared.has(event))
}
const onCase = communicationEventIds => internalEvents(communicationEventIds).length > 0
const anyOnCase = communicationEventIds => Object.keys(supportCases(communicationEventIds)).length > 0
// Those of the ids the user does not read.
function hiddenEventIds(communicationEventIds) {
    if (!ec.user.userId) return []
    const filedOn = supportCases(communicationEventIds)
    const {author} = recordNotes()
    const partyId = ec.user.userAccount?.partyId || null
    let events = internalEvents(communicationEventIds, filedOn).filter(
        event => !author(event) && !(partyId && [event.fromPartyId, event.toPartyId].includes(partyId))
    )
    if (!events.length) return []
    const open = new Map()
    const opens = requestId => (open.has(requestId) ? open : open.set(requestId, handles(requestId) || mayOpen(requestId))).get(requestId)
    events = events.filter(event => !filedOn[event.communicationEventId].some(opens))
    if (!events.length || !partyId) return events.map(event => event.communicationEventId)
    const received = new Set(
        Array.from(
            find(EVENT + "Party", {partyId})
                .condition("communicationEventId", "in", events.map(event => event.communicationEventId))
                .condition("roleTypeId", "not-equals", "_NA_")
                .selectField("communicationEventId")
                .list(),
            row => row.communicationEventId
        )
    )
    const readable = events.some(event => event.contactListId)
        ? Array.from(
              ec.service.sync().name("mantle.marketing.ContactListServices.get#UserMailboxAccess").parameters({partyId}).call()
                  ?.readableContactListIds || []
          )
        : []
    return events
        .filter(event => !received.has(event.communicationEventId) && !readable.includes(event.contactListId))
        .map(event => event.communicationEventId)
}
// The search document of a request or a task without the internal notes and messages of support cases, nor what is filed on a
// confidential case (PeopleCases.js): who finds the record by its text may not be who reads them. Null when the document stays as it is.
function documentData(document) {
    const events = Array.from(document?.communicationEvents || [])
    if (!events.length) return null
    const ids = events.map(event => event.communicationEventId)
    const confidential = ec.resource.script("component://mr-mantle/service/mantle/request/PeopleCases.js").caseEvents(ids)
    const left = new Set(internalEvents(ids).map(event => event.communicationEventId))
    const kept = events.filter(event => !left.has(event.communicationEventId) && !confidential[event.communicationEventId])
    return kept.length < events.length ? {...document, communicationEvents: kept} : null
}
// Indexes the request again, and the tasks that its notes and messages are also on, as it has become a case: their documents may have
// been made before. A failure is logged and undoes nothing.
function indexAgain(requestId) {
    try {
        if (!ec.search.isAvailable()) return
        const eventIds = Array.from(
            find("mantle.request.RequestCommEvent", {requestId}).selectField("communicationEventId").list(),
            row => row.communicationEventId
        )
        // the document as it was indexed had no note to leave out
        if (!eventIds.length) return
        const tasks = Array.from(
            find("mantle.work.effort.WorkEffortCommEvent")
                .condition("communicationEventId", "in", eventIds)
                .selectField("workEffortId")
                .distinct(true)
                .list(),
            row => row.workEffortId
        )
        const documents = [
            ...ec.entity.getDataDocuments("MantleRequest", {requestId}),
            ...tasks.flatMap(workEffortId => Array.from(ec.entity.getDataDocuments("MantleTask", {workEffortId})))
        ]
        if (documents.length) ec.search.indexDocuments(documents)
    } catch (error) {
        ec.message.clearErrors()
        ec.logger.error("Case " + requestId + ": its search document was not made again: " + (error?.message || error))
    }
}
;({anyOnCase, onCase, withCustomer, hiddenEventIds, documentData, indexAgain})
