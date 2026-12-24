// Who reads the internal notes of a support case with no app registered that has the case's page (request/CaseNotes.js): who works
// support cases and may work this one. A colleague of the organization reads what was said with the customer; a note's mention reaches who
// may read it. A request that is no case shows its notes as before. A message of the case that is also on a project is in the project's
// activity for who reads it on the case. Standalone: spec-local organization, queue, users and requests,
// artifact authorization disabled (the rules are the services' own checks).
// Run: ./moq test mr-mantle --spec CaseNotes
const prefix = "SCN"
const org = prefix + "_ORG",
    team = prefix + "_TEAM",
    queue = prefix + "_QUEUE",
    supportCase = prefix + "_CASE",
    plain = prefix + "_PLAIN",
    project = prefix + "_PROJECT",
    since = "2000-01-01T00:00:00Z"
const REQUEST = "mantle.request.Request",
    REGISTER = "moqui.service.ServiceRegister",
    WORK = "mantle.work.effort.WorkEffort"
const make = (entity, values) => call("create#" + entity, values)
let registered = []

function as(username, action) {
    login(username)
    const was = ec.artifactExecution.disableAuthz()
    try {
        return action()
    } finally {
        ec.message.clearErrors()
        if (!was) ec.artifactExecution.enableAuthz()
        login("john.doe")
    }
}
function user(kind, permissions) {
    const id = prefix + "_" + kind
    make("moqui.security.UserGroup", {userGroupId: id, description: "Case notes " + kind})
    for (const userPermissionId of permissions)
        make("moqui.security.UserGroupPermission", {userGroupId: id, userPermissionId, fromDate: since})
    make("mantle.party.Party", {partyId: id, partyTypeEnumId: "PtyPerson"})
    make("mantle.party.Person", {partyId: id, firstName: "Case notes", lastName: kind})
    make("mantle.party.PartyRelationship", {
        relationshipTypeEnumId: "PrtAgent",
        fromPartyId: id,
        toPartyId: org,
        toRoleTypeId: "OrgInternal",
        fromDate: since
    })
    make("moqui.security.UserAccount", {
        userId: id,
        username: id,
        partyId: id,
        currentPassword: "16ac58bbfa332c1c55bd98b53e60720bfa90d394",
        passwordHashType: "SHA"
    })
    make("moqui.security.UserGroupMember", {userId: id, userGroupId: id, fromDate: since})
    return id
}
const events = {}
function write(username, requestId, body, audienceEnumId) {
    return as(username, () =>
        ec.resource
            .script("component://mr-mantle/service/mantle/record/RecordNotes.js")
            .create(REQUEST, requestId, {body, audienceEnumId})
    )
}
const timeline = (username, recordId) =>
    as(username, () =>
        Array.from(
            call("mantle.party.CommunicationServices.get#RecordTimeline", {recordEntityName: REQUEST, recordId, kinds: "notes"}).entryList
        )
            .map(entry => entry.communicationEventId)
            .sort()
    )

spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        // an app's own rule set aside, so Mantle's answers
        registered = Array.from(ec.entity.find(REGISTER).condition("serviceTypeEnumId", "SupportCaseAccess").list(), row => row.getMap())
        for (const {serviceRegisterId} of registered) call("delete#" + REGISTER, {serviceRegisterId})
        make("mantle.party.Party", {partyId: org, partyTypeEnumId: "PtyOrganization"})
        make("mantle.party.Organization", {partyId: org, organizationName: "Case Notes Org"})
        make("mantle.party.PartyRole", {partyId: org, roleTypeId: "OrgInternal"})
        make("mantle.party.Party", {partyId: team, partyTypeEnumId: "PtyOrganization", ownerPartyId: org})
        make("mantle.party.Organization", {partyId: team, organizationName: "Case Notes Team"})
        user("AGENT", ["SUPPORT_CASE_EDIT"])
        user("AGENT2", ["SUPPORT_CASE_EDIT"])
        user("COLLEAGUE", [])
        make("mantle.party.PartyRelationship", {
            relationshipTypeEnumId: "PrtServiceTeam",
            fromPartyId: prefix + "_AGENT",
            toPartyId: team,
            fromDate: since
        })
        make("mantle.request.RequestCategory", {requestCategoryId: queue, ownerPartyId: org, description: "Case notes queue"})
        make("mantle.request.support.ServiceQueue", {
            serviceQueueId: queue,
            requestCategoryId: queue,
            responsibleTeamPartyId: team,
            visibilityEnumId: "SqvTeam",
            fromDate: since
        })
        for (const requestId of [supportCase, plain])
            make(REQUEST, {
                requestId,
                requestName: "Case notes " + requestId,
                requestTypeEnumId: "RqtSupport",
                statusId: "ReqSubmitted",
                organizationPartyId: org,
                requestCategoryId: requestId === supportCase ? queue : null
            })
        if (!ec.entity.find("mantle.request.support.CaseProfile").condition({requestId: supportCase}).count())
            make("mantle.request.support.CaseProfile", {requestId: supportCase, intakeCategoryId: queue})
        events.internal = write(prefix + "_AGENT", supportCase, "For the team", "RecInternal")
        events.shared = write(prefix + "_AGENT", supportCase, "For the customer", "RecExternal")
        events.plain = write(prefix + "_AGENT", plain, "A request's note", "RecInternal")
        // a project of the organization, with messages of both requests filed on it
        make(WORK, {
            workEffortId: project,
            workEffortTypeEnumId: "WetProject",
            workEffortName: "Case notes project",
            statusId: "WeInProgress",
            visibilityEnumId: "WevWorkGroup",
            organizationPartyId: org
        })
        for (const kind of ["AGENT", "COLLEAGUE"])
            make(WORK + "Party", {
                workEffortId: project,
                partyId: prefix + "_" + kind,
                roleTypeId: "Programmer",
                statusId: "WeptAssigned",
                fromDate: since
            })
        for (const communicationEventId of [events.internal, events.shared, events.plain])
            make(WORK + "CommEvent", {workEffortId: project, communicationEventId})
    },
    cleanupSpec() {
        ec.artifactExecution.disableAuthz()
        for (const row of registered) call("store#" + REGISTER, row)
        ec.message.clearErrors()
        ec.artifactExecution.enableAuthz()
        login("john.doe")
    }
})

feature("a case's notes are read by who works it, and by a colleague those for the customer", {
    when: () => ({agent: timeline(prefix + "_AGENT", supportCase), colleague: timeline(prefix + "_COLLEAGUE", supportCase)}),
    then({agent, colleague}) {
        agent == [events.internal, events.shared].sort()
        colleague == [events.shared]
    }
})

feature("a request that is no case shows its notes to the colleague", {
    when: () => ({found: timeline(prefix + "_COLLEAGUE", plain)}),
    then({found}) {
        found == [events.plain]
    }
})

feature("a project's activity has the case's message for who works the case, and a whole page of the others for a colleague", {
    when() {
        const activity = (kind, pageSize) =>
            as(prefix + "_" + kind, () => call("mantle.work.ProjectServices.get#ProjectActivity", {workEffortId: project, kinds: "comment", pageSize}))
        const idsOf = out => Array.from(out.activityList, entry => entry.communicationEventId).sort()
        const agent = activity("AGENT", 20),
            colleague = activity("COLLEAGUE", 2)
        return {
            agent: idsOf(agent),
            colleague: idsOf(colleague),
            more: colleague.hasMore,
            failed: Array.from(agent.failedSources).concat(Array.from(colleague.failedSources))
        }
    },
    then({agent, colleague, more, failed}) {
        agent == [events.internal, events.shared, events.plain].sort()
        colleague == [events.shared, events.plain].sort()
        more == false
        failed == []
    }
})

feature("an agent outside the team reads the notes of a queue that is open to the organization", {
    when() {
        const ofTeam = timeline(prefix + "_AGENT2", supportCase)
        as("john.doe", () =>
            call("update#mantle.request.support.ServiceQueue", {serviceQueueId: queue, visibilityEnumId: "SqvOrganization"})
        )
        return {ofTeam, ofOrganization: timeline(prefix + "_AGENT2", supportCase)}
    },
    then({ofTeam, ofOrganization}) {
        ofTeam == [events.shared]
        ofOrganization == [events.internal, events.shared].sort()
    }
})
