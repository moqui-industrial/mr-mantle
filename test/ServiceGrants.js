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
;({services, grantEmployment, granted})
