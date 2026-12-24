// What the specs of the organization filters share: organizations, users with the grants of the general sets, rows as they are stored, and
// what a user finds under those grants. prefix starts every id of the spec, name its descriptions.
const scopeFixtures = (prefix, name) => {
    const artifact = "mantle.spec." + prefix
    function system(action) {
        login("john.doe")
        const was = ec.artifactExecution.disableAuthz()
        try {
            return action()
        } finally {
            if (!was) ec.artifactExecution.enableAuthz()
        }
    }
    const make = (entity, values) => call("create#" + entity, values)
    // a row as it is stored, without the rules that write others beside it
    function put(entity, values) {
        const was = ec.artifactExecution.disableEntityEca()
        try {
            ec.entity.makeValue(entity).setAll(values).create()
        } finally {
            if (!was) ec.artifactExecution.enableEntityEca()
        }
    }
    const keyOf = entity => Array.from(ec.entity.getEntityDefinition(entity).pkFieldNames)[0]
    function organization(partyId, organizationName) {
        make("mantle.party.Party", {partyId, partyTypeEnumId: "PtyOrganization"})
        make("mantle.party.Organization", {partyId, organizationName})
        make("mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"})
    }
    function user(kind, organizationPartyIds, permissions, grantGroupId) {
        const id = prefix + "_" + kind.toUpperCase()
        make("mantle.party.Party", {partyId: id, partyTypeEnumId: "PtyPerson"})
        make("mantle.party.Person", {partyId: id, firstName: name, lastName: kind})
        for (const toPartyId of organizationPartyIds)
            make("mantle.party.PartyRelationship", {fromPartyId: id, toPartyId, relationshipTypeEnumId: "PrtAgent",
                toRoleTypeId: "OrgInternal", fromDate: 0})
        make("moqui.security.UserGroup", {userGroupId: id, description: name + " " + kind})
        for (const userPermissionId of permissions)
            make("moqui.security.UserGroupPermission", {userGroupId: id, userPermissionId, fromDate: 0})
        make("moqui.security.UserAccount", {userId: id, username: id, partyId: id,
            currentPassword: "16ac58bbfa332c1c55bd98b53e60720bfa90d394", passwordHashType: "SHA"})
        for (const userGroupId of [id, grantGroupId]) make("moqui.security.UserGroupMember", {userId: id, userGroupId, fromDate: 0})
        return id
    }
    function grant(groupId, authzTypeEnumId, entityFilterSetId) {
        make("moqui.security.UserGroup", {userGroupId: groupId, description: name + " grant"})
        make("moqui.security.ArtifactAuthz", {artifactAuthzId: groupId, userGroupId: groupId, artifactGroupId: prefix + "_ARTIFACT",
            authzTypeEnumId, authzActionEnumId: "AUTHZA_ALL"})
        make("moqui.security.ArtifactAuthzFilter", {artifactAuthzId: groupId, entityFilterSetId})
    }
    // What the action reads or writes as the user, under the spec's artifact, with their organizations and the one chosen.
    function as(username, activeOrganizationPartyId, action) {
        login(username)
        ec.user.setPreference("ACTIVE_ORGANIZATION", activeOrganizationPartyId)
        const was = ec.artifactExecution.disableAuthz()
        call("mantle.party.PartyServices.setup#UserOrganizationInfo", {})
        ec.artifactExecution.enableAuthz()
        ec.artifactExecution.push(artifact, "AT_OTHER", "AUTHZA_ALL", true)
        try {
            return action()
        } finally {
            ec.artifactExecution.pop()
            if (was) ec.artifactExecution.disableAuthz()
            ec.user.setPreference("ACTIVE_ORGANIZATION", null)
            for (const name of ["userOrgIds", "filterOrgIds", "activeOrgId"]) ec.user.context.remove(name)
            login("john.doe")
        }
    }
    const idsOf = (entity, field = keyOf(entity)) =>
        Array.from(ec.entity.find(entity).condition(field, "like", prefix + "%").orderBy(field).list()).map(row => row[field])
    // What a reader finds of the entities, beside what they should.
    function differences(entities, expectedOf, cases) {
        const found = []
        for (const [username, active, organizations] of cases)
            as(username, active, () => {
                for (const entity of entities) {
                    const ids = idsOf(entity).join()
                    const expected = expectedOf(entity, organizations).join()
                    if (ids !== expected) found.push([username, entity, ids, expected].join(" "))
                }
            })
        return found
    }
    // The artifact the user reads and writes under, and the general sets' grants on it.
    function grants() {
        make("moqui.security.ArtifactGroup", {artifactGroupId: prefix + "_ARTIFACT", description: name + " spec"})
        make("moqui.security.ArtifactGroupMember", {artifactGroupId: prefix + "_ARTIFACT", artifactName: artifact,
            artifactTypeEnumId: "AT_OTHER", nameIsPattern: "N", inheritAuthz: "Y"})
        grant(prefix + "_USER_GRANT", "AUTHZT_ALLOW", "MANTLE_USER_ORG")
        grant(prefix + "_ADMIN_GRANT", "AUTHZT_ALWAYS", "MANTLE_ACTIVE_ORG")
    }
    return {system, make, put, keyOf, organization, user, grant, grants, as, idsOf, differences}
}
scopeFixtures
