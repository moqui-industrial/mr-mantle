// Who may list and change a request's and a work effort's dated parties by their IDs (find#RequestParties, update# and
// end#RequestPartyPeriod, find#WorkEffortParties, update# and remove#WorkEffortParty), which REST offers: the record must be one
// the user sees, and a request that is no support case is changed by one who may work in its project, or with no project by a
// holder of PROJECT_MANAGE in its organization. Each user runs with authorization on, under a grant of these services with the
// user organization filter, as a REST grant would have it.
const REQUEST_PARTY = "mantle.request.RequestParty"
const WORK_PARTY = "mantle.work.effort.WorkEffortParty"
const R = "mantle.request.RequestServices."
const W = "mantle.work.WorkEffortServices."
const make = (entity, values) => call("create#" + entity, values)
const ids = {}
const now = Date.now()

function organization(partyId) {
    make("mantle.party.Party", {partyId, partyTypeEnumId: "PtyOrganization", ownerPartyId: partyId})
    make("mantle.party.Organization", {partyId, organizationName: partyId})
    make("mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"})
}
function user(id, organizationPartyId, permissions = []) {
    make("mantle.party.Party", {partyId: id, partyTypeEnumId: "PtyPerson"})
    make("mantle.party.PartyRelationship", {
        fromPartyId: id,
        toPartyId: organizationPartyId,
        relationshipTypeEnumId: "PrtAgent",
        toRoleTypeId: "OrgInternal",
        fromDate: 0
    })
    make("moqui.security.UserGroup", {userGroupId: id, description: id})
    for (const userPermissionId of permissions)
        make("moqui.security.UserGroupPermission", {userGroupId: id, userPermissionId, fromDate: 0})
    make("moqui.security.UserAccount", {
        userId: id,
        username: id,
        partyId: id,
        currentPassword: "16ac58bbfa332c1c55bd98b53e60720bfa90d394",
        passwordHashType: "SHA"
    })
    for (const userGroupId of [id, "RPA_CALLERS"]) make("moqui.security.UserGroupMember", {userId: id, userGroupId, fromDate: 0})
}
// the service's answer as the user with authorization on, or its refusal as {error}
function as(username, name, parameters) {
    login(username)
    call("mantle.party.PartyServices.setup#UserOrganizationInfo", {})
    ec.artifactExecution.enableAuthz()
    try {
        const out = ec.service.sync().name(name).parameters(parameters).call() || {}
        return ec.message.hasError() ? {error: ec.message.getErrorsString()} : out
    } catch (error) {
        return {error: String(error.message)}
    } finally {
        ec.message.clearErrors()
        for (const field of ["userOrgIds", "filterOrgIds", "activeOrgId"]) delete ec.user.context[field]
        login("john.doe")
        ec.artifactExecution.disableAuthz()
    }
}
const row = (entity, key, id) => ec.entity.find(entity).condition(key, id).useCache(false).one()

spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        organization("RPA_ORG_A")
        organization("RPA_ORG_B")
        make("moqui.security.UserGroup", {userGroupId: "RPA_CALLERS", description: "Role period callers"})
        make("moqui.security.ArtifactGroup", {artifactGroupId: "RPA_CALLERS", description: "Role period services"})
        for (const artifactName of ["mantle\\.request\\.RequestServices\\..*", "mantle\\.work\\.WorkEffortServices\\..*"])
            make("moqui.security.ArtifactGroupMember", {
                artifactGroupId: "RPA_CALLERS",
                artifactTypeEnumId: "AT_SERVICE",
                artifactName,
                nameIsPattern: "Y",
                inheritAuthz: "Y"
            })
        make("moqui.security.ArtifactAuthz", {
            artifactAuthzId: "RPA_CALLERS",
            userGroupId: "RPA_CALLERS",
            artifactGroupId: "RPA_CALLERS",
            authzTypeEnumId: "AUTHZT_ALLOW",
            authzActionEnumId: "AUTHZA_ALL"
        })
        make("moqui.security.ArtifactAuthzFilter", {artifactAuthzId: "RPA_CALLERS", entityFilterSetId: "MANTLE_USER_ORG"})
        user("RPA_OUTSIDER", "RPA_ORG_A", ["PROJECT_MANAGE"])
        user("RPA_VIEWER", "RPA_ORG_B")
        user("RPA_MANAGER", "RPA_ORG_B", ["PROJECT_MANAGE"])
        user("RPA_MEMBER", "RPA_ORG_B")
        make("mantle.party.Party", {partyId: "RPA_WHO", partyTypeEnumId: "PtyPerson"})
        const work = (workEffortId, fields) =>
            make("mantle.work.effort.WorkEffort", {
                workEffortId,
                workEffortName: workEffortId,
                statusId: "WeInProgress",
                ownerPartyId: "RPA_ORG_B",
                organizationPartyId: "RPA_ORG_B",
                visibilityEnumId: "WevGeneral",
                ...fields
            })
        work("RPA_PROJECT", {workEffortTypeEnumId: "WetProject"})
        work("RPA_TASK", {workEffortTypeEnumId: "WetTask", rootWorkEffortId: "RPA_PROJECT"})
        work("RPA_TIME", {workEffortTypeEnumId: "WetTimeOff"})
        for (const [requestId, rootWorkEffortId] of [
            ["RPA_PLAIN", null],
            ["RPA_PLANNED", "RPA_PROJECT"]
        ]) {
            make("mantle.request.Request", {
                requestId,
                requestName: requestId,
                requestTypeEnumId: "RqtBugFix",
                statusId: "ReqSubmitted",
                organizationPartyId: "RPA_ORG_B",
                rootWorkEffortId
            })
            ids[requestId] = make(REQUEST_PARTY, {
                requestId,
                partyId: "RPA_WHO",
                roleTypeId: "Reporter",
                fromDate: now - 5000
            }).requestPartyId
        }
        for (const workEffortId of ["RPA_PROJECT", "RPA_TASK", "RPA_TIME"])
            ids[workEffortId] = make(WORK_PARTY, {
                workEffortId,
                partyId: "RPA_WHO",
                roleTypeId: "Assignee",
                fromDate: now - 5000
            }).workEffortPartyId
        make(WORK_PARTY, {workEffortId: "RPA_PROJECT", partyId: "RPA_MEMBER", roleTypeId: "Programmer", fromDate: now - 5000})
    },
    setup() {
        ec.artifactExecution.disableAuthz()
    },
    cleanup() {
        login("john.doe")
        ec.artifactExecution.enableAuthz()
    }
})

feature("another organization's request and work are not available, whatever the user may do in their own", {
    when() {
        const answers = []
        for (const requestId of ["RPA_PLAIN", "RPA_PLANNED"]) {
            const key = {requestId, requestPartyId: ids[requestId]}
            answers.push(as("RPA_OUTSIDER", R + "find#RequestParties", {requestId}))
            answers.push(as("RPA_OUTSIDER", R + "update#RequestPartyPeriod", {...key, receiveNotifications: "Y"}))
            answers.push(as("RPA_OUTSIDER", R + "end#RequestPartyPeriod", key))
        }
        for (const workEffortId of ["RPA_PROJECT", "RPA_TASK", "RPA_TIME"])
            answers.push(as("RPA_OUTSIDER", W + "find#WorkEffortParties", {workEffortId}))
        const run = {workEffortId: "RPA_TIME", workEffortPartyId: ids.RPA_TIME}
        answers.push(as("RPA_OUTSIDER", W + "update#WorkEffortParty", {...run, comments: "mine"}))
        answers.push(as("RPA_OUTSIDER", W + "remove#WorkEffortParty", run))
        return {
            answers,
            stored: ["RPA_PLAIN", "RPA_PLANNED"]
                .map(id => row(REQUEST_PARTY, "requestPartyId", ids[id]))
                .concat(row(WORK_PARTY, "workEffortPartyId", ids.RPA_TIME))
        }
    },
    then({answers, stored}) {
        answers.filter(answer => !String(answer.error).includes("RECORD_UNAVAILABLE")) == []
        stored.every(found => found.thruDate == null && found.receiveNotifications == null && found.comments == null)
    }
})

feature("one who sees a request may not change it without the right to: its project's member or its organization's manager", {
    when() {
        const key = requestId => ({requestId, requestPartyId: ids[requestId]})
        const seen = ["RPA_PLAIN", "RPA_PLANNED"].map(
            requestId => as("RPA_VIEWER", R + "find#RequestParties", {requestId}).partyList?.length
        )
        const refused = ["RPA_PLAIN", "RPA_PLANNED"].flatMap(requestId => [
            as("RPA_VIEWER", R + "update#RequestPartyPeriod", {...key(requestId), receiveNotifications: "Y"}).error,
            as("RPA_VIEWER", R + "end#RequestPartyPeriod", key(requestId)).error
        ])
        // a member of the project has no say over a request outside it
        refused.push(as("RPA_MEMBER", R + "end#RequestPartyPeriod", key("RPA_PLAIN")).error)
        // the service of the older pages asks the same
        const named = {...key("RPA_PLAIN"), partyId: "RPA_WHO", roleTypeId: "Reporter", receiveNotifications: "N"}
        refused.push(as("RPA_VIEWER", R + "update#RequestParty", named).error)
        const kept = ["RPA_PLAIN", "RPA_PLANNED"].map(id => row(REQUEST_PARTY, "requestPartyId", ids[id]).thruDate ?? null)
        const member =
            as("RPA_MEMBER", R + "update#RequestPartyPeriod", {...key("RPA_PLANNED"), receiveNotifications: "Y"}).error ?? null
        const older = as("RPA_MANAGER", R + "update#RequestParty", named).error ?? null
        const manager = as("RPA_MANAGER", R + "end#RequestPartyPeriod", key("RPA_PLAIN")).error ?? null
        return {
            seen,
            refused,
            kept,
            member,
            manager,
            older,
            notified: row(REQUEST_PARTY, "requestPartyId", ids.RPA_PLANNED).receiveNotifications,
            ended: row(REQUEST_PARTY, "requestPartyId", ids.RPA_PLAIN).thruDate
        }
    },
    then(r) {
        r.seen == [1, 1]
        r.refused.filter(error => !String(error).includes("PERMISSION_DENIED")) == []
        r.kept == [null, null]
        r.member === null && r.notified === "Y"
        r.manager === null && r.ended != null
        r.older === null
    }
})

feature("the parties of the organization's own project, task and time off are listed by their old fields", {
    when() {
        const list = (workEffortId, fields) => as("RPA_VIEWER", W + "find#WorkEffortParties", {workEffortId, ...fields})
        return {
            all: ["RPA_PROJECT", "RPA_TASK", "RPA_TIME"].map(id => list(id).partyList?.map(found => found.partyId)),
            one: list("RPA_PROJECT", {partyId: "RPA_WHO", roleTypeId: "Assignee"}).partyList?.map(
                found => found.workEffortPartyId
            )
        }
    },
    then({all, one}) {
        all.map(ids => Array.from(ids).sort()) == [["RPA_MEMBER", "RPA_WHO"], ["RPA_WHO"], ["RPA_WHO"]]
        one == [ids.RPA_PROJECT]
    }
})
