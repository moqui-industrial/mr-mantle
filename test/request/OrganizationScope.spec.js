// A request can acquire its service organization after intake. A personal record has no organization.
const WORK = "mantle.work.effort.WorkEffort"
const REQUEST = "mantle.request.Request"
const REQUIREMENT = "mantle.request.requirement.Requirement"
const A = "ORG_SCOPE_ALPHA"
const B = "ORG_SCOPE_BETA"
const PERSON = "ORG_SCOPE_USER"
const owner = (entity, key) => ec.entity.find(entity).condition(key).disableAuthz().one()?.organizationPartyId
function refusal(service, params) {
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
        for (const partyId of [A, B]) {
            call("create#mantle.party.Party", {partyId, partyTypeEnumId: "PtyOrganization"})
            call("create#mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"})
        }
        call("create#mantle.party.Party", {partyId: PERSON, partyTypeEnumId: "PtyPerson"})
        call("create#mantle.facility.Facility", {facilityId: "ORG_SCOPE_FAC", ownerPartyId: A})
        call("create#" + WORK, {workEffortId: "ORG_SCOPE_PROJECT", workEffortTypeEnumId: "WetProject", ownerPartyId: A})
    },
    setup() {
        ec.artifactExecution.disableAuthz()
    }
})

feature("a late case scope can be set once, and the confidential request stays unscoped", {
    when() {
        const req = {requestId: "ORG_SCOPE_REQ"}
        const privateReq = {requestId: "ORG_SCOPE_PRIVATE"}
        call("create#" + REQUEST, {...req, requestTypeEnumId: "RqtSupport", statusId: "ReqDraft"})
        const initial = owner(REQUEST, req)
        call("update#" + REQUEST, {...req, organizationPartyId: A})
        const clear = refusal("update#" + REQUEST, {...req, organizationPartyId: null})
        const move = refusal("update#" + REQUEST, {...req, organizationPartyId: B})
        call("create#" + REQUEST, {...privateReq, requestTypeEnumId: "RqtHrCase", statusId: "ReqDraft"})
        const hidden = refusal("update#" + REQUEST, {...privateReq, organizationPartyId: A})
        return {initial, clear, move, hidden, fixed: owner(REQUEST, req), confidential: owner(REQUEST, privateReq)}
    },
    then({initial, clear, move, hidden, fixed, confidential}) {
        initial == null && fixed == A && confidential == null
        clear.includes("ORGANIZATION_FIXED") && move.includes("ORGANIZATION_FIXED") && hidden.includes("ORGANIZATION_FIXED")
    }
})

feature("the facility and project give their scope once, while a person's own work stays personal", {
    when() {
        const req = {requirementId: "ORG_SCOPE_RQMT"}
        const linked = {requestId: "ORG_SCOPE_LINK"}
        const task = {workEffortId: "ORG_SCOPE_TASK"}
        const personal = {workEffortId: "ORG_SCOPE_PERSONAL"}
        const event = {workEffortId: "ORG_SCOPE_EVENT"}
        const common = {workEffortTypeEnumId: "WetTask", ownerPartyId: PERSON}
        call("create#" + REQUIREMENT, {...req, facilityId: "ORG_SCOPE_FAC"})
        call("create#" + REQUEST, {...linked, rootWorkEffortId: "ORG_SCOPE_PROJECT"})
        call("create#" + WORK, {...task, ...common, rootWorkEffortId: "ORG_SCOPE_PROJECT"})
        call("create#" + WORK, {...personal, ...common})
        call("create#" + WORK, {...event, ownerPartyId: PERSON, workEffortTypeEnumId: "WetEvent"})
        const wrong = refusal("update#" + WORK, {...task, organizationPartyId: B})
        const change = refusal("update#" + REQUIREMENT, {...req, organizationPartyId: B})
        const line = {productionRunLineId: "ORG_SCOPE_LINE"}
        call("create#" + WORK, {workEffortId: "ORG_SCOPE_RUN", ownerPartyId: A, purposeEnumId: "WepProductionRun"})
        call("create#mantle.work.production.ProductionRunLine", {...line, workEffortId: "ORG_SCOPE_RUN"})
        return {
            project: owner(WORK, task),
            linked: owner(REQUEST, linked),
            requirement: owner(REQUIREMENT, req),
            personal: owner(WORK, personal),
            event: owner(WORK, event),
            wrong,
            change,
            line: owner("mantle.work.production.ProductionRunLine", line)
        }
    },
    then(r) {
        r.project == A && r.linked == A && r.requirement == A
        r.personal == null && r.event == null
        r.wrong.includes("ORGANIZATION_FIXED") && r.change.includes("ORGANIZATION_FIXED")
        r.line == A
    }
})

feature("no generic edit can claim personal work, while registering an event adopts it once", {
    when() {
        const event = {workEffortId: "ORG_SCOPE_REGISTER"}
        const task = {workEffortId: "ORG_SCOPE_MINE"}
        const adoption = "mantle.work.registration.RegistrationEvent"
        call("create#" + WORK, {...event, workEffortTypeEnumId: "WetEvent", ownerPartyId: PERSON})
        call("create#" + WORK, {...task, workEffortTypeEnumId: "WetTask", ownerPartyId: PERSON})
        const claim = refusal("update#" + WORK, {...task, organizationPartyId: A})
        const edit = refusal("update#" + WORK, {...event, organizationPartyId: A})
        call("create#" + adoption, {...event, organizationPartyId: B})
        const second = refusal("update#" + adoption, {...event, organizationPartyId: A})
        return {claim, edit, second, eventOwner: owner(WORK, event), taskOwner: owner(WORK, task)}
    },
    then(r) {
        r.claim.includes("ORGANIZATION_FIXED") && r.edit.includes("ORGANIZATION_FIXED") && r.second.includes("ORGANIZATION_FIXED")
        r.eventOwner == B && r.taskOwner == null
    }
})

feature("conflicting organization evidence cannot assign a request or requirement", {
    when() {
        const requestCategoryId = "ORG_SCOPE_CAT"
        call("create#mantle.request.RequestCategory", {requestCategoryId, ownerPartyId: B})
        return {
            project: refusal("create#" + REQUEST, {requestCategoryId, rootWorkEffortId: "ORG_SCOPE_PROJECT"}),
            request: refusal("create#" + REQUEST, {requestCategoryId, facilityId: "ORG_SCOPE_FAC"}),
            requirement: refusal("create#" + REQUIREMENT, {organizationPartyId: B, facilityId: "ORG_SCOPE_FAC"})
        }
    },
    then(r) {
        r.project.includes("ORGANIZATION_FIXED") &&
            r.request.includes("ORGANIZATION_FIXED") &&
            r.requirement.includes("ORGANIZATION_FIXED")
    }
})

feature("a direct caller cannot choose another organization's scope on the generic intake", {
    when() {
        login("joe.developer")
        ec.artifactExecution.disableAuthz()
        try {
            return {
                reason: refusal("mantle.request.RequestServices.create#Request", {
                    organizationPartyId: B,
                    requestName: "Other organization"
                })
            }
        } finally {
            login("john.doe")
        }
    },
    then({reason}) {
        reason.includes("ORGANIZATION_DENIED")
    }
})
