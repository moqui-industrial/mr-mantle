// A standalone spec has no application screen. Install only the named service entry points
// for the fixture group so a later worker or schedule can recheck them as the same user.
function services(userGroupId, names, filters = ["MANTLE_USER_ORG"]) {
    const artifactGroupId = "SPEC_OP_" + ec.user.randomString(18)
    const make = (name, fields) => {
        const row = ec.entity.makeValue("moqui.security." + name)
        row.setFields(fields, true, null, null)
        row.create()
    }
    make("ArtifactGroup", {artifactGroupId, description: "Spec services for " + userGroupId})
    for (const artifactName of names)
        make("ArtifactGroupMember", {artifactGroupId, artifactName, artifactTypeEnumId: "AT_SERVICE", nameIsPattern: "N", inheritAuthz: "Y"})
    make("ArtifactAuthz", {artifactGroupId, artifactAuthzId: artifactGroupId, userGroupId,
        authzTypeEnumId: "AUTHZT_ALLOW", authzActionEnumId: "AUTHZA_ALL"})
    for (const entityFilterSetId of filters)
        make("ArtifactAuthzFilter", {artifactAuthzId: artifactGroupId, entityFilterSetId})
}

// An app of the spec's own that opens work items (RecordLinkScreen), held by a new group of the id: for a spec that runs
// without one of the real apps.
function workItemScreen(userGroupId, filters = ["MANTLE_USER_ORG"]) {
    const screenLocation = "component://mr-mantle/test/work/" + userGroupId + ".xml"
    const make = (entity, fields) => ec.service.sync().name("create#" + entity).parameters(fields).disableAuthz().call()
    make("mantle.record.RecordLinkScreen", {recordEntityName: "mantle.work.effort.WorkEffort", screenLocation, sequenceNum: 90})
    make("moqui.security.UserGroup", {userGroupId, description: "Spec work item screen"})
    make("moqui.security.ArtifactGroup", {artifactGroupId: userGroupId, description: "Spec work item screen"})
    make("moqui.security.ArtifactGroupMember", {artifactGroupId: userGroupId, artifactName: screenLocation, artifactTypeEnumId: "AT_XML_SCREEN",
        nameIsPattern: "N", inheritAuthz: "Y"})
    make("moqui.security.ArtifactAuthz", {artifactAuthzId: userGroupId, userGroupId, artifactGroupId: userGroupId,
        authzTypeEnumId: "AUTHZT_ALLOW", authzActionEnumId: "AUTHZA_ALL"})
    for (const entityFilterSetId of filters)
        make("moqui.security.ArtifactAuthzFilter", {artifactAuthzId: userGroupId, entityFilterSetId})
}

// PeopleChecklists.secas.xml checks the initiating hire, change or decision before running any checklist.
function grantEmployment(userGroupId, permissions) {
    const actions = []
    if (permissions.includes("PEOPLE_HR_EDIT")) actions.push("hire#Employee")
    if (permissions.includes("PEOPLE_HR_EDIT") || permissions.includes("PAYROLL_EDIT")) actions.push("apply#EmploymentChange")
    if (permissions.includes("PEOPLE_REQUEST_APPROVE") || permissions.includes("PAYROLL_APPROVE"))
        actions.push("decide#EmploymentChange", "approve#EmploymentChange")
    if (actions.length) services(userGroupId, actions.map(action => "mantle.humanres.PeopleServices." + action))
}
// Runs action as the user with artifact authorization on and the writes held to the entity filters, whatever the conf says: the
// user has what their groups' grants give, services()'s among them, with those grants' filters.
function granted(username, action, password) {
    if (password) login(username, password)
    else login(username)
    ec.artifactExecution.enableAuthz()
    // an application's screens fill what the filters read of the user; a service called by itself has none
    ec.resource.script("component://mr-mantle/service/mantle/Access.js").organizations()
    try {
        return withConf("artifact-execution-facade/artifact-execution[AT_ENTITY]@write-filters", "refuse", action)
    } finally {
        ec.artifactExecution.disableAuthz()
    }
}
// One call of a service as granted runs it, in a transaction of its own, for a spec whose other calls have authorization off:
// its results with error, its errors in one text. The caller is signed in as the administrator again after it. An area
// administrator's app holds them to the active organization (filters MANTLE_ACTIVE_ORG), not to those they work for.
function held(username, service, parameters, filters) {
    login("john.doe")
    ec.artifactExecution.disableAuthz()
    const {userId} = ec.entity.find("moqui.security.UserAccount").condition({username}).disableAuthz().one()
    const userGroupId = "SPEC_HELD_" + ec.user.randomString(12)
    const make = (entity, fields) => ec.service.sync().name("create#moqui.security." + entity).parameters(fields).disableAuthz().call()
    ec.transaction.runRequireNew(null, "The grant of the held call was not made", () => {
        make("UserGroup", {userGroupId, description: "Spec held call"})
        make("UserGroupMember", {userGroupId, userId, fromDate: 0})
        services(userGroupId, [service], filters)
    })
    ec.message.pushErrors()
    try {
        const out = granted(username, () => ec.service.sync().name(service).parameters(parameters).requireNewTransaction(true).call()) || {}
        return Object.assign({}, out, {error: ec.message.hasError() ? ec.message.getErrorsString() : ""})
    } catch (error) {
        return {error: String(error.message || error)}
    } finally {
        ec.message.clearErrors()
        ec.message.popErrors()
        login("john.doe")
        ec.artifactExecution.disableAuthz()
    }
}
;({services, workItemScreen, grantEmployment, granted, held})
