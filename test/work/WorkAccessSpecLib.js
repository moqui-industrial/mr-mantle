// What the specs of who may change work and time share (WorkTaskAccess, WorkTimeAccess, WorkItemAccess): internal organizations,
// their employees with a user account, a service's refusal, and a body run as a user with authorization on; and, for the first two,
// a Work group project with its people. A spec has a prefix of its own, so they share no records.
const dayMillis = 86400000
function errorOf(name, params) {
    try {
        call(name, params)
    } catch (e) {
        ec.message.clearErrors()
        return String(e.message)
    }
    return null
}
const we = id => ec.entity.find("mantle.work.effort.WorkEffort").condition("workEffortId", id).one()
// as the user, authorization on, with Mantle's work services granted as an app would grant them
function as(username, run) {
    ec.user.internalLoginUser(username)
    ec.artifactExecution.enableAuthz()
    try {
        return run()
    } finally {
        ec.artifactExecution.disableAuthz()
        ec.user.internalLoginUser("john.doe")
    }
}
const errorOfAs = (username, name, params) => as(username, () => errorOf(name, params))
function organization(partyId, organizationName) {
    call("create#mantle.party.Party", {partyId, partyTypeEnumId: "PtyOrganization", ownerPartyId: "_NA_"})
    call("create#mantle.party.Organization", {partyId, organizationName})
    call("create#mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"})
}
// An employee of the organization: {userId, partyId}.
function employee(username, firstName, organizationPartyId) {
    const partyId = call("mantle.party.PartyServices.create#Person", {firstName, lastName: "Access"}).partyId
    const {userId} = call("mantle.party.PartyServices.create#PartyUserAccount", {
        partyId,
        emailAddress: `${username}@example.com`,
        username,
        newPassword: "Lantern-quartz-41!",
        newPasswordVerify: "Lantern-quartz-41!"
    })
    call("create#mantle.party.PartyRelationship", {
        relationshipTypeEnumId: "PrtEmployee",
        fromPartyId: partyId,
        fromRoleTypeId: "Employee",
        toPartyId: organizationPartyId,
        toRoleTypeId: "OrgInternal",
        fromDate: Number(ec.user.nowTimestamp) - dayMillis
    })
    return {userId, partyId}
}
// The project PREFIXWG of PREFIX_ORG, for its Work group, with two tasks, and its people: Mia on it; Nate, Pat and Quinn
// employees not on it, Nate and Quinn holding the project and money permissions; Olga of PREFIX_ORG2, holding them too. The
// user and party ids by first name: {users, parties}.
function accessProject(prefix) {
    const users = {}
    const parties = {}
    organization(prefix + "_ORG", "Task Access Works")
    organization(prefix + "_ORG2", "Task Access Other")
    for (const first of ["Mia", "Nate", "Pat", "Quinn", "Olga"]) {
        const made = employee(`${prefix}.${first}`.toLowerCase(), first, prefix + (first === "Olga" ? "_ORG2" : "_ORG"))
        users[first] = made.userId
        parties[first] = made.partyId
    }
    const rootWorkEffortId = prefix + "WG"
    call("mantle.work.ProjectServices.create#Project", {
        workEffortId: rootWorkEffortId,
        workEffortName: "Task access project",
        visibilityEnumId: "WevWorkGroup",
        ownerPartyId: prefix + "_ORG",
        statusId: "WeInProgress",
        assignToPartyId: parties.Mia,
        assignRoleTypeId: "Worker"
    })
    for (const [number, workEffortName] of [
        [1, "First task"],
        [2, "Second task"]
    ])
        call("mantle.work.TaskServices.create#Task", {
            rootWorkEffortId,
            workEffortId: `${rootWorkEffortId}-${number}`,
            workEffortName,
            statusId: "WeInPlanning"
        })
    const groupOf = (userGroupId, description, firsts, permissions = []) => {
        call("create#moqui.security.UserGroup", {userGroupId, description})
        for (const userPermissionId of permissions)
            call("create#moqui.security.UserGroupPermission", {userGroupId, userPermissionId, fromDate: 0})
        for (const first of firsts)
            call("create#moqui.security.UserGroupMember", {userGroupId, userId: users[first], fromDate: 0})
    }
    const permissions = ["PROJECT_VIEW_ALL", "PROJECT_MANAGE", "TIMESHEET_APPROVE", "TIME_ENTRY_RATE"]
    groupOf(prefix + "_MANAGERS", "Spec project managers", ["Nate", "Quinn", "Olga"], permissions)
    // Mantle's work services, as an app grants them
    groupOf(prefix + "_CALLERS", "Spec work service callers", Object.keys(users))
    call("create#moqui.security.ArtifactGroup", {artifactGroupId: prefix + "_SERVICES", description: "Spec work services"})
    call("create#moqui.security.ArtifactGroupMember", {
        artifactGroupId: prefix + "_SERVICES",
        artifactName: "mantle\\.work\\..*",
        artifactTypeEnumId: "AT_SERVICE",
        nameIsPattern: "Y",
        inheritAuthz: "Y"
    })
    call("create#moqui.security.ArtifactAuthz", {
        artifactAuthzId: prefix + "_AUTHZ",
        userGroupId: prefix + "_CALLERS",
        artifactGroupId: prefix + "_SERVICES",
        authzTypeEnumId: "AUTHZT_ALWAYS",
        authzActionEnumId: "AUTHZA_ALL"
    })
    return {users, parties}
}

;({errorOf, we, as, errorOfAs, organization, employee, accessProject})
