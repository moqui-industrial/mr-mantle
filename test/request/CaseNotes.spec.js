// Who reads the internal notes of a support case with no app registered that has the case's page (request/CaseNotes.js): who works
// support cases and may work this one, and who handles it without that permission: a current member of the queue's service team and the
// current assignee, in a restricted queue the team alone. A colleague of the organization reads what was said with the customer; a
// note's mention reaches who may read it. A request that is no case shows its notes as before. A message of the case that is also on a
// project is in the project's activity for who reads it on the case. Standalone: spec-local organization, queues, users and requests,
// artifact authorization disabled (the rules are the services' own checks).
// Run: ./moq test mr-mantle --spec CaseNotes
const prefix = "SCN"
const org = prefix + "_ORG",
    team = prefix + "_TEAM",
    queue = prefix + "_QUEUE",
    otherTeam = prefix + "_TEAM2",
    otherQueue = prefix + "_QUEUE2",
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
const notes = () => ec.resource.script("component://mr-mantle/service/mantle/record/RecordNotes.js")
function write(username, requestId, body, audienceEnumId) {
    return as(username, () =>
        ec.resource
            .script("component://mr-mantle/service/mantle/record/RecordNotes.js")
            .create(REQUEST, requestId, {body, audienceEnumId})
    )
}
// the case's notes that the user reads, whatever shows them
const reads = username => {
    const ids = [events.internal, events.shared]
    const hidden = as(username, () =>
        ec.resource.script("component://mr-mantle/service/mantle/request/CaseNotes.js").hiddenEventIds(ids)
    )
    return ids.filter(id => !hidden.includes(id))
}
// the case assigned to the person from now on, as the case services write it
function assign(partyId) {
    const now = ec.user.nowTimestamp
    ec.resource.script("component://mr-mantle/service/mantle/request/SupportCases.js").withAssigneeWrite(supportCase, () => {
        for (const row of ec.entity
            .find("mantle.request.RequestParty")
            .condition({requestId: supportCase, roleTypeId: "Assignee"})
            .conditionDate("fromDate", "thruDate", now)
            .list()) {
            row.set("thruDate", now)
            row.update()
        }
        if (partyId) make("mantle.request.RequestParty", {requestId: supportCase, partyId, roleTypeId: "Assignee", fromDate: now})
    })
}
const setQueue = values => call("update#mantle.request.support.ServiceQueue", {serviceQueueId: queue, ...values})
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
        for (const partyId of [team, otherTeam]) {
            make("mantle.party.Party", {partyId, partyTypeEnumId: "PtyOrganization", ownerPartyId: org})
            make("mantle.party.Organization", {partyId, organizationName: "Case Notes Team " + partyId})
        }
        user("AGENT", ["SUPPORT_CASE_EDIT"])
        user("AGENT2", ["SUPPORT_CASE_EDIT"])
        for (const kind of ["COLLEAGUE", "MEMBER", "MEMBER2"]) user(kind, [])
        for (const [kind, toPartyId] of [
            ["AGENT", team],
            ["MEMBER", team],
            ["MEMBER2", otherTeam]
        ])
            make("mantle.party.PartyRelationship", {
                partyRelationshipId: prefix + "_" + kind,
                relationshipTypeEnumId: "PrtServiceTeam",
                fromPartyId: prefix + "_" + kind,
                toPartyId,
                fromDate: since
            })
        for (const [requestCategoryId, responsibleTeamPartyId] of [
            [queue, team],
            [otherQueue, otherTeam]
        ]) {
            make("mantle.request.RequestCategory", {requestCategoryId, ownerPartyId: org, description: "Case notes queue"})
            make("mantle.request.support.ServiceQueue", {
                serviceQueueId: requestCategoryId,
                requestCategoryId,
                responsibleTeamPartyId,
                visibilityEnumId: "SqvTeam",
                fromDate: since
            })
        }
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

feature("mail received from an address of no known party is the customer's side of the case, and mail to one is not", {
    when() {
        const mail = (statusId, address) => {
            const {emailMessageId} = make("moqui.basic.email.EmailMessage", {statusId, subject: "Case notes mail", ...address})
            const communicationEventId = call("mantle.party.CommunicationServices.findOrCreate#EmailCommunicationEvent", {
                emailMessageId
            }).communicationEventId
            make("mantle.request.RequestCommEvent", {requestId: supportCase, communicationEventId})
            return communicationEventId
        }
        const received = mail("ES_RECEIVED", {fromAddress: "case-notes-unknown@example.invalid", toAddresses: "case-notes@example.invalid"})
        const sent = mail("ES_SENT", {fromAddress: "case-notes@example.invalid", toAddresses: "case-notes-unknown@example.invalid"})
        const hidden = as(prefix + "_COLLEAGUE", () =>
            ec.resource.script("component://mr-mantle/service/mantle/request/CaseNotes.js").hiddenEventIds([received, sent])
        )
        for (const communicationEventId of [received, sent])
            call("delete#mantle.request.RequestCommEvent", {requestId: supportCase, communicationEventId})
        return {hidden, sent}
    },
    then({hidden, sent}) {
        hidden == [sent]
    }
})

feature("a note of a case that is also on a task is listed there, and searched by the task, only where it is read on the case", {
    when() {
        const workEffortId = make(WORK, {
            workEffortTypeEnumId: "WetTask",
            workEffortName: "Case notes task",
            statusId: "WeInProgress"
        }).workEffortId
        for (const communicationEventId of [events.internal, events.shared, events.plain])
            make(WORK + "CommEvent", {workEffortId, communicationEventId})
        const listed = kind =>
            as(prefix + "_" + kind, () => notes().visibleList(WORK, workEffortId).map(row => row.communicationEventId).sort())
        const [document] = Array.from(ec.entity.getDataDocuments("MantleTask", {workEffortId}))
        return {
            agent: listed("AGENT"),
            colleague: listed("COLLEAGUE"),
            indexed: Array.from(document.communicationEvents, event => event.communicationEventId).sort()
        }
    },
    then({agent, colleague, indexed}) {
        agent == [events.internal, events.shared, events.plain].sort()
        colleague == [events.shared, events.plain].sort()
        indexed == [events.shared, events.plain].sort()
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

feature("a member of the queue's service team reads the case's notes without a support permission, as long as they are one", {
    when() {
        const member = timeline(prefix + "_MEMBER", supportCase)
        const setEnd = thruDate => call("update#mantle.party.PartyRelationship", {partyRelationshipId: prefix + "_MEMBER", thruDate})
        setEnd(ec.user.nowTimestamp)
        const after = reads(prefix + "_MEMBER")
        setEnd(null)
        return {member, after}
    },
    then({member, after}) {
        member == [events.internal, events.shared].sort()
        after == [events.shared]
    }
})

feature("the person a case is assigned to reads its notes, until it is somebody else's", {
    when() {
        assign(prefix + "_COLLEAGUE")
        const assignee = timeline(prefix + "_COLLEAGUE", supportCase)
        assign(prefix + "_AGENT")
        return {assignee, after: reads(prefix + "_COLLEAGUE")}
    },
    then({assignee, after}) {
        assignee == [events.internal, events.shared].sort()
        after == [events.shared]
    }
})

feature("in a restricted queue the team reads the notes, whoever the case is assigned to", {
    when() {
        assign(prefix + "_COLLEAGUE")
        setQueue({visibilityEnumId: "SqvRestricted"})
        const found = {member: reads(prefix + "_MEMBER"), assignee: reads(prefix + "_COLLEAGUE")}
        setQueue({visibilityEnumId: "SqvTeam"})
        assign(null)
        return found
    },
    then({member, assignee}) {
        member == [events.internal, events.shared]
        assignee == [events.shared]
    }
})

feature("a case moved to another queue is read by that queue's team", {
    when() {
        const move = requestCategoryId => call("update#" + REQUEST, {requestId: supportCase, requestCategoryId})
        move(otherQueue)
        const found = {before: reads(prefix + "_MEMBER"), now: reads(prefix + "_MEMBER2")}
        move(queue)
        return found
    },
    then({before, now}) {
        before == [events.shared]
        now == [events.internal, events.shared]
    }
})

feature("an agent outside the team reads the notes of a queue that is open to the organization", {
    when() {
        const ofTeam = timeline(prefix + "_AGENT2", supportCase)
        as("john.doe", () => setQueue({visibilityEnumId: "SqvOrganization"}))
        return {ofTeam, ofOrganization: timeline(prefix + "_AGENT2", supportCase)}
    },
    then({ofTeam, ofOrganization}) {
        ofTeam == [events.shared]
        ofOrganization == [events.internal, events.shared].sort()
    }
})
