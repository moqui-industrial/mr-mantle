// The organization filters' rules for the parts of a request and for customer service's settings (relationship@filter-through on
// their entities; MANTLE_USER_ORG and MANTLE_ACTIVE_ORG): what each person of two organizations finds. A part is found by those
// who find its request: a restricted queue's by its team, a confidential case's by its people, a customer's by the customer too, a
// request of no organization by whom RequestScope.js says; a relation of two cases by who finds both; a setting by its
// organization's people, a saved reply of no organization by its owner and the group it is shared with. Then what a person writes
// under them: a part of a request they see, a request given away, a confidential case filed and given a second handler.
// Standalone: spec-local organizations, people, grants and records. Run: ./moq test mr-mantle --spec RequestFilters
const orgA = "RQF_ORG_A",
    orgB = "RQF_ORG_B",
    since = "2001-01-01T00:00:00Z"
// the artifact a find runs under, authorized by the spec's grants with their filter sets
const artifact = "mantle.spec.RequestFilters"
const REQUESTS = "mantle.request.RequestServices.",
    REQUEST = "mantle.request.Request",
    PARTY = "mantle.request.RequestParty",
    SUPPORT = "mantle.request.support."
const CASES = "mantle.request.SupportCaseServices."
const grants = ec.resource.script("component://mr-mantle/test/ServiceGrants.js")
const make = (entity, values) => call("create#" + entity, values)

function party(partyId, organization, fields = {}) {
    make("mantle.party.Party", {partyId, partyTypeEnumId: organization ? "PtyOrganization" : "PtyPerson", ...fields})
    if (organization) make("mantle.party.Organization", {partyId, organizationName: partyId})
    else make("mantle.party.Person", {partyId, firstName: "Request filter", lastName: partyId})
}
const relation = (fromPartyId, toPartyId, relationshipTypeEnumId, fields = {}) =>
    make("mantle.party.PartyRelationship", {fromPartyId, toPartyId, relationshipTypeEnumId, fromDate: since, ...fields})
// a person with an account: of the organizations, in a grant's group and one of their own holding the permissions
function person(id, organizationPartyIds, grantGroupId, permissions = []) {
    party(id, false)
    for (const toPartyId of organizationPartyIds) relation(id, toPartyId, "PrtAgent", {toRoleTypeId: "OrgInternal"})
    make("moqui.security.UserGroup", {userGroupId: id, description: "Request filters " + id})
    for (const userPermissionId of permissions)
        make("moqui.security.UserGroupPermission", {userGroupId: id, userPermissionId, fromDate: since})
    make("moqui.security.UserAccount", {
        userId: id,
        username: id,
        partyId: id,
        currentPassword: "16ac58bbfa332c1c55bd98b53e60720bfa90d394",
        passwordHashType: "SHA"
    })
    for (const userGroupId of [id, grantGroupId]) make("moqui.security.UserGroupMember", {userId: id, userGroupId, fromDate: since})
}
function grant(groupId, authzTypeEnumId, entityFilterSetId) {
    make("moqui.security.UserGroup", {userGroupId: groupId, description: "Request filters grant"})
    make("moqui.security.ArtifactAuthz", {
        artifactAuthzId: groupId,
        userGroupId: groupId,
        artifactGroupId: "RQF_ARTIFACT",
        authzTypeEnumId,
        authzActionEnumId: "AUTHZA_ALL"
    })
    make("moqui.security.ArtifactAuthzFilter", {artifactAuthzId: groupId, entityFilterSetId})
}
// a request that is done, with a line, its people and a case profile
function request(requestId, fields, people = []) {
    make(REQUEST, {requestId, requestName: requestId, requestTypeEnumId: "RqtSupport", statusId: "ReqCompleted", ...fields})
    make("mantle.request.RequestItem", {requestId, requestItemSeqId: "01", description: requestId})
    for (const [partyId, roleTypeId] of people) make(PARTY, {requestId, partyId, roleTypeId, fromDate: since})
    make(SUPPORT + "CaseProfile", {requestId})
}
const relate = (caseRelationId, fromRequestId, toRequestId) => {
    make(SUPPORT + "CaseRelation", {caseRelationId, fromRequestId, toRequestId, relationTypeEnumId: "CrtSplit"})
    make(SUPPORT + "CaseRelationItem", {caseRelationId, caseRelationItemSeqId: "001", toRequestId, itemTypeEnumId: "CriRecord"})
}
function reply(emailTextBlockId, organizationPartyId, ownerUserId, userGroupId = null) {
    make("moqui.basic.email.EmailTextBlock", {emailTextBlockId, ownerUserId, userGroupId, title: emailTextBlockId})
    make(SUPPORT + "SavedReply", {emailTextBlockId, organizationPartyId})
    make(SUPPORT + "SavedReplyAction", {savedReplyActionId: emailTextBlockId, emailTextBlockId, actionEnumId: "SraAssignSelf"})
}

// What the user reads or does under the spec's artifact, with authorization on and their organizations in the user context, as an
// application's root puts them there.
function under(username, activeOrganizationPartyId, action) {
    login(username)
    ec.user.setPreference("ACTIVE_ORGANIZATION", activeOrganizationPartyId)
    ec.artifactExecution.disableAuthz()
    call("mantle.party.PartyServices.setup#UserOrganizationInfo", {})
    ec.artifactExecution.enableAuthz()
    ec.artifactExecution.push(artifact, "AT_OTHER", "AUTHZA_VIEW", true)
    try {
        return action()
    } finally {
        ec.artifactExecution.pop()
        ec.user.setPreference("ACTIVE_ORGANIZATION", null)
        for (const name of ["userOrgIds", "filterOrgIds", "activeOrgId"]) ec.user.context.remove(name)
        login("john.doe")
    }
}
const idsOf = (entity, field) =>
    Array.from(new Set(Array.from(ec.entity.find(entity).condition(field, "like", "RQF_%").list(), row => row[field].substring(4))))
        .sort()
        .join(" ")
const found = (username, activeOrganizationPartyId = null) =>
    under(username, activeOrganizationPartyId, () => ({
        requests: idsOf(REQUEST, "requestId"),
        lines: idsOf("mantle.request.RequestItem", "requestId"),
        profiles: idsOf(SUPPORT + "CaseProfile", "requestId"),
        people: idsOf(PARTY, "requestId"),
        relations: idsOf(SUPPORT + "CaseRelation", "caseRelationId"),
        relationItems: idsOf(SUPPORT + "CaseRelationItem", "caseRelationId"),
        types: idsOf(SUPPORT + "ServiceRequestType", "serviceRequestTypeId"),
        rules: idsOf(SUPPORT + "ServiceAssignmentRule", "assignmentRuleId"),
        conditions: idsOf(SUPPORT + "ServiceAssignmentCondition", "assignmentRuleId"),
        replies: idsOf(SUPPORT + "SavedReply", "emailTextBlockId"),
        replyActions: idsOf(SUPPORT + "SavedReplyAction", "emailTextBlockId")
    }))
// a service as a user granted it with the filters, in a transaction of its own, so what follows its commit runs too
const as = (username, name, parameters) =>
    grants.granted(username, () => {
        const out = ec.service.sync().name(name).parameters(parameters).requireNewTransaction(true).call() || {}
        const problem = ec.message.hasError() ? ec.message.getErrorsString() : null
        ec.message.clearErrors()
        return {...out, problem}
    })
const peopleOf = requestId =>
    Array.from(ec.entity.find(PARTY).condition("requestId", requestId).conditionDate("fromDate", "thruDate", null).disableAuthz().list())
        .map(row => row.roleTypeId + " " + row.partyId.substring(4))
        .sort()
        .join(", ")

spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        try {
            for (const id of [orgA, orgB]) {
                party(id, true, {ownerPartyId: id})
                make("mantle.party.PartyRole", {partyId: id, roleTypeId: "OrgInternal"})
            }
            make("moqui.security.ArtifactGroup", {artifactGroupId: "RQF_ARTIFACT", description: "Request filters spec"})
            make("moqui.security.ArtifactGroupMember", {
                artifactGroupId: "RQF_ARTIFACT",
                artifactName: artifact,
                artifactTypeEnumId: "AT_OTHER",
                nameIsPattern: "N",
                inheritAuthz: "Y"
            })
            grant("RQF_USER_GRANT", "AUTHZT_ALLOW", "MANTLE_USER_ORG")
            grant("RQF_ACTIVE_GRANT", "AUTHZT_ALWAYS", "MANTLE_ACTIVE_ORG")
            // Ann and Tea of A, Tea in the team of A's restricted queue; Bob and Ben of B; a customer of A, of no organization of
            // ours; one of both; Eva, an employee of A who files a case, and Hal and Hope who handle A's
            person("RQF_ANN", [orgA], "RQF_USER_GRANT")
            person("RQF_TEA", [orgA], "RQF_USER_GRANT")
            person("RQF_BOB", [orgB], "RQF_USER_GRANT", ["PROJECT_MANAGE"])
            person("RQF_BEN", [orgB], "RQF_USER_GRANT")
            person("RQF_CUS", [], "RQF_USER_GRANT")
            person("RQF_DUO", [orgA, orgB], "RQF_ACTIVE_GRANT")
            for (const [id, permission] of [
                ["RQF_EVA", "PEOPLE_SELF_SERVICE"],
                ["RQF_HAL", "PEOPLE_CASE_HANDLE"],
                ["RQF_HOPE", "PEOPLE_CASE_HANDLE"]
            ]) {
                person(id, [], "RQF_USER_GRANT", [permission])
                call("mantle.humanres.EmploymentServices.create#Employment", {fromPartyId: id, toPartyId: orgA, fromDate: since})
            }
            make("mantle.party.PartySetting", {partyId: orgA, partySettingTypeId: "PeopleCaseIntake", settingValue: "RQF_HAL"})
            // a restricted queue of A, and one of B whose requests only its team and their assignee see
            for (const [letter, ownerPartyId, visibilityEnumId] of [["A", orgA, "SqvRestricted"], ["B", orgB, "SqvTeam"]]) {
                party("RQF_TEAM_" + letter, true, {ownerPartyId})
                make("mantle.request.RequestCategory", {
                    requestCategoryId: "RQF_Q" + letter,
                    description: "Request filters " + letter,
                    ownerPartyId
                })
                make(SUPPORT + "ServiceQueue", {
                    serviceQueueId: "RQF_Q" + letter,
                    requestCategoryId: "RQF_Q" + letter,
                    responsibleTeamPartyId: "RQF_TEAM_" + letter,
                    visibilityEnumId,
                    fromDate: since
                })
                // settings of each organization
                make(SUPPORT + "ServiceRequestType", {
                    serviceRequestTypeId: "RQF_" + letter,
                    organizationPartyId: ownerPartyId,
                    requestTypeEnumId: "RqtSupport"
                })
                make(SUPPORT + "ServiceAssignmentRule", {assignmentRuleId: "RQF_" + letter, organizationPartyId: ownerPartyId})
                make(SUPPORT + "ServiceAssignmentCondition", {assignmentRuleId: "RQF_" + letter, assignmentConditionSeqId: "01"})
            }
            // the restricted queue the team had before, which has ended
            make("mantle.request.RequestCategory", {requestCategoryId: "RQF_QE", description: "Ended", ownerPartyId: orgA})
            make(SUPPORT + "ServiceQueue", {
                serviceQueueId: "RQF_QE",
                requestCategoryId: "RQF_QE",
                responsibleTeamPartyId: "RQF_TEAM_A",
                visibilityEnumId: "SqvRestricted",
                fromDate: since,
                thruDate: "2002-01-01T00:00:00Z"
            })
            relation("RQF_TEA", "RQF_TEAM_A", "PrtServiceTeam")
            request("RQF_A1", {organizationPartyId: orgA}, [["RQF_CUS", "Customer"]])
            request("RQF_A2", {organizationPartyId: orgA}, [["RQF_ANN", "Assignee"]])
            request("RQF_AR", {organizationPartyId: orgA, requestCategoryId: "RQF_QA"}, [["RQF_ANN", "Reporter"]])
            request("RQF_AE", {organizationPartyId: orgA, requestCategoryId: "RQF_QE"}, [["RQF_ANN", "Assignee"]])
            request("RQF_B1", {organizationPartyId: orgB}, [["RQF_BEN", "Assignee"]])
            // nobody's yet: Bob's own, which no one of A has a part in
            request("RQF_NEW", {filedByPartyId: "RQF_BOB"}, [["RQF_BOB", "Reporter"]])
            // a customer's, which no organization has taken yet
            request("RQF_CN", {}, [["RQF_CUS", "Customer"]])
            relate("RQF_A1A2", "RQF_A1", "RQF_A2")
            relate("RQF_A1AR", "RQF_A1", "RQF_AR")
            // a reply of A, one of nobody's organization that Ann shares with Bob's group, and one only Ann's
            reply("RQF_ORG", orgA, "RQF_TEA")
            reply("RQF_SHARED", null, "RQF_ANN", "RQF_BOB")
            reply("RQF_OWN", null, "RQF_ANN")
            // B's request in the queue of a team Bob is not in, open, his and Tea's, which he gives to Ben
            make(REQUEST, {
                requestId: "RQF_BQ",
                requestName: "Given away",
                requestTypeEnumId: "RqtSupport",
                statusId: "ReqSubmitted",
                organizationPartyId: orgB,
                requestCategoryId: "RQF_QB"
            })
            for (const [partyId, fromDate] of [["RQF_BOB", since], ["RQF_TEA", "2002-01-01T00:00:00Z"]])
                make(PARTY, {requestId: "RQF_BQ", partyId, roleTypeId: "Assignee", fromDate})
            // customer service of A: Sam works its open queue and is in no team, Tea its restricted one
            person("RQF_SAM", [orgA], "RQF_USER_GRANT", ["SUPPORT_CASE_EDIT"])
            make("mantle.request.RequestCategory", {requestCategoryId: "RQF_QO", description: "Open", ownerPartyId: orgA})
            make(SUPPORT + "ServiceQueue", {
                serviceQueueId: "RQF_QO",
                requestCategoryId: "RQF_QO",
                visibilityEnumId: "SqvOrganization",
                fromDate: since
            })
            // a queue of Tea's team that takes warranty claims and privacy requests alone
            make("mantle.request.RequestCategory", {requestCategoryId: "RQH_QT", description: "Typed", ownerPartyId: orgA})
            make(SUPPORT + "ServiceQueue", {
                serviceQueueId: "RQH_QT",
                requestCategoryId: "RQH_QT",
                responsibleTeamPartyId: "RQF_TEAM_A",
                visibilityEnumId: "SqvTeam",
                offeredTypeEnumIds: "RqtWarranty,RqtPrivacy",
                fromDate: since
            })
            for (const requestTypeEnumId of ["RqtWarranty", "RqtPrivacy"])
                make(SUPPORT + "ServiceRequestType", {
                    serviceRequestTypeId: "RQH_" + requestTypeEnumId,
                    organizationPartyId: orgA,
                    requestTypeEnumId,
                    serviceEnabled: "Y",
                    fromDate: since
                })
            make(SUPPORT + "ServicePolicy", {
                servicePolicyId: "RQF_A",
                organizationPartyId: orgA,
                defaultCategoryId: "RQF_QO",
                fromDate: since
            })
            make("mantle.party.PartyRole", {partyId: "RQF_CUS", roleTypeId: "Customer"})
            for (const requestId of ["RQH_SPLIT", "RQH_ENDED"]) {
                make(REQUEST, {
                    requestId,
                    requestName: requestId,
                    requestTypeEnumId: "RqtSupport",
                    statusId: requestId === "RQH_SPLIT" ? "ReqSubmitted" : "ReqCancelled",
                    organizationPartyId: orgA,
                    requestCategoryId: "RQF_QO"
                })
                make(PARTY, {requestId, partyId: "RQF_CUS", roleTypeId: "Customer", fromDate: since})
            }
            // the case rule makes the open one a case; the ended one was a case
            call(CASES + "ensure#CaseProfile", {requestId: "RQH_SPLIT"})
            make(SUPPORT + "CaseProfile", {requestId: "RQH_ENDED", servicePolicyId: "RQF_A"})
            make("mantle.request.RequestRecord", {
                requestId: "RQH_SPLIT",
                recordEntityName: REQUEST,
                recordId: "RQF_A1"
            })
            grants.services("RQF_SAM", ["split#Case", "create#FollowUpCase", "get#CaseLineage"].map(name => CASES + name))
            grants.services("RQF_BOB", [REQUESTS + "replace#RequestParty"])
            grants.services("RQF_EVA", [REQUESTS + "create#PeopleCase"])
            grants.services("RQF_HAL", ["get#PeopleCase", "assign#PeopleCaseHandler"].map(name => REQUESTS + name))
        } finally {
            ec.artifactExecution.enableAuthz()
        }
    },
    cleanup() {
        login("john.doe")
    }
})

feature("the parts of a request are found by those who find the request: a restricted queue's its team, an ended one's its assignee", {
    when() {
        return {ann: found("RQF_ANN"), tea: found("RQF_TEA"), ben: found("RQF_BEN")}
    },
    then({ann, tea, ben}) {
        ann.requests == "A1 A2 AE"
        ann.lines == "A1 A2 AE"
        ann.profiles == "A1 A2 AE"
        ann.people == "A1 A2 AE"
        ann.relations == "A1A2"
        ann.relationItems == "A1A2"
        tea.requests == "A1 A2 AR"
        tea.lines == "A1 A2 AR"
        tea.people == "A1 A2 AR"
        tea.relations == "A1A2 A1AR"
        tea.relationItems == "A1A2 A1AR"
        ben.requests == "B1"
        ben.lines == "B1"
        ben.people == "B1"
        ben.relations == ""
    }
})

feature("a customer finds the parts of their own request, and who filed one of no organization finds its parts", {
    when() {
        return {customer: found("RQF_CUS"), bob: found("RQF_BOB")}
    },
    then({customer, bob}) {
        customer.requests == "CN"
        customer.lines == "CN"
        customer.people == "CN"
        customer.profiles == "CN"
        customer.types == ""
        customer.rules == ""
        bob.requests == "B1 BQ NEW"
        bob.lines == "B1 NEW"
        bob.people == "B1 BQ NEW"
    }
})

feature("customer service's settings are found by their organization's people, a reply of no organization by whom it is for", {
    when() {
        return {ann: found("RQF_ANN"), tea: found("RQF_TEA"), bob: found("RQF_BOB"), ben: found("RQF_BEN")}
    },
    then({ann, tea, bob, ben}) {
        ann.types == "A"
        ann.rules == "A"
        ann.conditions == "A"
        ann.replies == "ORG OWN SHARED"
        ann.replyActions == "ORG OWN SHARED"
        tea.replies == "ORG"
        bob.types == "B"
        bob.conditions == "B"
        bob.replies == "SHARED"
        bob.replyActions == "SHARED"
        ben.replies == ""
    }
})

feature("with an organization selected the settings are that organization's", {
    when() {
        return {a: found("RQF_DUO", orgA), b: found("RQF_DUO", orgB)}
    },
    then({a, b}) {
        a.types == "A"
        a.conditions == "A"
        a.replies == "ORG"
        b.types == "B"
        b.conditions == "B"
        b.replies == ""
    }
})

feature("a person adds a line and a person to a request they see", {
    when() {
        const problem = under("RQF_ANN", null, () => {
            for (const [entity, fields] of [
                ["mantle.request.RequestItem", {requestItemSeqId: "02", description: "Ann's"}],
                [PARTY, {partyId: "RQF_TEA", roleTypeId: "Reporter", fromDate: since}]
            ])
                ec.service.sync().name("create#" + entity).parameters({requestId: "RQF_A1", ...fields}).call()
            const text = ec.message.hasError() ? ec.message.getErrorsString() : null
            ec.message.clearErrors()
            return text
        })
        return {problem, people: peopleOf("RQF_A1")}
    },
    then({problem, people}) {
        problem == null
        people == "Customer CUS, Reporter TEA"
    }
})

feature("who sees a request only as one of its assignees gives it to another", {
    when() {
        const {problem} = as("RQF_BOB", REQUESTS + "replace#RequestParty", {
            requestId: "RQF_BQ",
            roleTypeId: "Assignee",
            newPartyId: "RQF_BEN"
        })
        return {problem, people: peopleOf("RQF_BQ"), requests: found("RQF_BEN").requests}
    },
    then({problem, people, requests}) {
        problem == null
        people == "Assignee BEN"
        requests == "B1 BQ"
    }
})

feature("an employee files a confidential case, its handler adds another, and its people alone find it and its parts", {
    when() {
        const filed = as("RQF_EVA", REQUESTS + "create#PeopleCase", {subject: "Request filters: a late shift", details: "Loud"})
        const {requestId} = filed
        const expectedRevision = as("RQF_HAL", REQUESTS + "get#PeopleCase", {requestId}).peopleCase?.revision
        const added = as("RQF_HAL", REQUESTS + "assign#PeopleCaseHandler", {requestId, partyId: "RQF_HOPE", expectedRevision})
        const parts = username =>
            under(username, null, () => ec.entity.find(PARTY).condition("requestId", requestId).count())
        return {
            filed: filed.problem,
            added: added.problem,
            people: peopleOf(requestId),
            counts: ["RQF_EVA", "RQF_HAL", "RQF_HOPE", "RQF_ANN", "RQF_BOB"].map(parts).join(" ")
        }
    },
    then({filed, added, people, counts}) {
        filed == null
        added == null
        people == "Assignee HAL, Assignee HOPE, Reporter EVA"
        counts == "3 3 3 0 0"
    }
})

feature("an agent hands a part of a case, and a follow-up, to a restricted queue whose team they are not in", {
    when() {
        const split = as("RQF_SAM", CASES + "split#Case", {
            requestId: "RQH_SPLIT",
            requestName: "A second question",
            requestCategoryId: "RQF_QA",
            recordKeys: [REQUEST + "|RQF_A1"],
            operationKey: "RQF-SPLIT"
        })
        const followUp = as("RQF_SAM", CASES + "create#FollowUpCase", {requestId: "RQH_ENDED", requestCategoryId: "RQF_QA"})
        const {lineage} = as("RQF_SAM", CASES + "get#CaseLineage", {requestId: "RQH_SPLIT"})
        const made = [split.requestId, followUp.requestId]
        const finds = username =>
            under(username, null, () => ec.entity.find(REQUEST).condition("requestId", "in", made).count())
        return {
            split,
            followUp,
            relation: lineage.relations[0],
            queues: made.map(requestId => ec.entity.find(REQUEST).condition({requestId}).disableAuthz().one()?.requestCategoryId),
            people: peopleOf(split.requestId),
            records: Array.from(
                ec.entity.find("mantle.request.RequestRecord").condition("requestId", split.requestId).disableAuthz().list(),
                row => row.recordId
            ),
            profiles: ec.entity.find(SUPPORT + "CaseProfile").condition("requestId", "in", made).disableAuthz().count(),
            tea: finds("RQF_TEA"),
            sam: finds("RQF_SAM")
        }
    },
    then({split, followUp, relation, queues, people, records, profiles, tea, sam}) {
        split.problem == null
        split.canOpen == false
        split.queueName == "Request filters A"
        followUp.problem == null
        followUp.canOpen == false
        queues.join(" ") == "RQF_QA RQF_QA"
        people == "Customer CUS, Reporter SAM"
        records.join(" ") == "RQF_A1"
        profiles == 2
        tea == 2
        sam == 0
        relation.otherRequestId == split.requestId
        relation.canOpen == false
        relation.otherName == ""
        relation.otherQueueName == "Request filters A"
    }
})

feature("a follow-up into a queue that does not take the case's type is of the type the agent chooses", {
    when() {
        const followUp = parameters =>
            as("RQF_SAM", CASES + "create#FollowUpCase", {requestId: "RQH_ENDED", requestCategoryId: "RQH_QT", ...parameters})
        const made = followUp({requestTypeEnumId: "RqtPrivacy"})
        return {
            unasked: followUp({}),
            other: followUp({requestTypeEnumId: "RqtSupport"}),
            made,
            request: ec.entity.find(REQUEST).condition({requestId: made.requestId}).disableAuthz().one()
        }
    },
    then({unasked, other, made, request}) {
        unasked.requestId == null
        unasked.problem.includes("The queue Typed does not take the type of the case: choose one of its types")
        other.requestId == null
        other.problem.includes("The queue Typed does not take this type")
        made.problem == null
        made.queueName == "Typed"
        request.requestTypeEnumId == "RqtPrivacy"
        request.requestCategoryId == "RQH_QT"
    }
})

feature("the assignee of a part is somebody of a queue the agent works; another queue assigns it itself", {
    when() {
        const split = (requestCategoryId, assigneePartyId) =>
            as("RQF_SAM", CASES + "split#Case", {
                requestId: "RQH_SPLIT",
                requestName: "Assigned",
                requestCategoryId,
                assigneePartyId,
                operationKey: "RQH-" + requestCategoryId
            })
        const own = split("RQF_QO", "RQF_SAM")
        return {own, people: peopleOf(own.requestId), other: split("RQF_QA", "RQF_TEA")}
    },
    then({own, people, other}) {
        own.problem == null
        people.includes("Assignee SAM")
        other.requestId == null
        other.problem.includes("The queue Request filters A assigns the case itself")
    }
})

feature("an agent who splits a case into a queue they work opens the new case", {
    when() {
        const split = as("RQF_SAM", CASES + "split#Case", {
            requestId: "RQH_SPLIT",
            requestName: "A third question",
            operationKey: "RQF-SPLIT2"
        })
        const {lineage} = as("RQF_SAM", CASES + "get#CaseLineage", {requestId: "RQH_SPLIT"})
        return {split, relation: lineage.relations.find(row => row.otherRequestId === split.requestId)}
    },
    then({split, relation}) {
        split.problem == null
        split.canOpen == true
        split.queueName == "Open"
        relation.canOpen == true
        relation.otherName == "A third question"
    }
})

// each find of a request asks this rule: with the ids of a person's requests in it, every one of them took longer for each
// request they had ever had a part in, and a list of requests with their links as long again for each of its rows
feature("the rule of the requests a person finds is no longer for the many they had a part in", {
    when() {
        const asked = () =>
            under("RQF_ANN", null, () => ({
                rule: JSON.stringify(
                    ec.resource.script("component://mr-mantle/service/mantle/request/RequestScope.js").filterMap([orgA])
                ).length,
                found: ec.entity.find(REQUEST).condition("requestId", "like", "RQX\\_%").count()
            }))
        const before = asked()
        ec.artifactExecution.disableAuthz()
        try {
            for (let i = 0; i < 20; i++) {
                make(REQUEST, {requestId: "RQX_" + i, requestTypeEnumId: "RqtSupport", statusId: "ReqCompleted"})
                make(PARTY, {requestId: "RQX_" + i, partyId: "RQF_ANN", roleTypeId: "Reporter", fromDate: since})
            }
            // a part that has ended, and one that has not begun
            for (const [requestId, period] of [
                ["RQX_1", {thruDate: "2002-01-01T00:00:00Z"}],
                ["RQX_2", {fromDate: new Date(Date.now() + 86400000)}]
            ])
                ec.entity.find(PARTY).condition("requestId", requestId).updateAll(period)
        } finally {
            ec.artifactExecution.enableAuthz()
        }
        return {before, after: asked(), others: under("RQF_TEA", null, () => ec.entity.find(REQUEST).condition("requestId", "RQX_0").count())}
    },
    then({before, after, others}) {
        before.found == 0
        after.found == 18
        after.rule == before.rule
        others == 0
    }
})
