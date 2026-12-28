// Households, their people and a grant with the organization filters, for the specs of HOME's scope (HouseholdMode,
// HouseholdAdminView). Made for one spec by its prefix, its user of the grant and the spec's own call and login. CC0.
const Access = () => ec.resource.script("component://mr-mantle/service/mantle/Access.js")
const P = "mantle.party.PartyServices."
function fixture({prefix, artifact, call, login}) {
    const id = name => prefix + "_" + name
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
    function organization(partyId, name, household) {
        make("mantle.party.Party", {partyId, partyTypeEnumId: "PtyOrganization", ownerPartyId: partyId})
        make("mantle.party.Organization", {partyId, organizationName: name})
        for (const roleTypeId of household ? ["OrgInternal", "OrgHousehold"] : ["OrgInternal"])
            make("mantle.party.PartyRole", {partyId, roleTypeId})
    }
    // a person with an account: whose party it is, the organizations they work for or are a member of, their groups
    function person(name, ownerPartyId, organizationPartyIds, groups = []) {
        const partyId = id(name)
        make("mantle.party.Party", {partyId, partyTypeEnumId: "PtyPerson", ownerPartyId})
        make("mantle.party.Person", {partyId, firstName: name, lastName: "Household mode"})
        for (const toPartyId of organizationPartyIds)
            make("mantle.party.PartyRelationship", {
                fromPartyId: partyId,
                toPartyId,
                relationshipTypeEnumId: "PrtMember",
                toRoleTypeId: "OrgInternal",
                fromDate: 0
            })
        make("moqui.security.UserAccount", {
            userId: partyId,
            username: partyId,
            partyId,
            currentPassword: "16ac58bbfa332c1c55bd98b53e60720bfa90d394",
            passwordHashType: "SHA"
        })
        for (const userGroupId of [prefix + "_USERS"].concat(groups))
            make("moqui.security.UserGroupMember", {userId: partyId, userGroupId, fromDate: 0})
    }
    const member = (name, organizationPartyId, memberKindEnumId) =>
        make("mantle.party.HouseholdMember", {
            householdMemberId: id(name) + "_" + organizationPartyId,
            organizationPartyId,
            partyId: id(name),
            memberKindEnumId,
            fromDate: 0
        })
    const allow = (name, organizationPartyId, userPermissionId, more = {}) =>
        make("mantle.party.OrganizationPermission", {
            organizationPartyId,
            userId: id(name),
            userPermissionId,
            fromDate: 0,
            ...more
        })

    // The action as the user under the spec's grant and its filters, in a household (null for HOME with none) or, with none given, in
    // a business's request.
    function as(name, household, action) {
        login(name === "john.doe" ? name : id(name))
        const was = ec.artifactExecution.disableAuthz()
        if (household === undefined) call(P + "setup#UserOrganizationInfo", {})
        else if (!Access().enterHousehold(household)) throw new Error(name + " is not in " + household)
        ec.artifactExecution.enableAuthz()
        ec.artifactExecution.push(artifact, "AT_OTHER", "AUTHZA_ALL", true)
        try {
            return action()
        } finally {
            ec.artifactExecution.pop()
            if (was) ec.artifactExecution.disableAuthz()
            for (const key of ["userOrgIds", "filterOrgIds", "activeOrgId", "filterOwnPartyId", "scopeMode"])
                ec.user.context.remove(key)
            login("john.doe")
        }
    }
    // The grant of the artifact, to a group with the filter sets named
    function grant(artifactAuthzId, userGroupId, entityFilterSetIds, authzTypeEnumId = "AUTHZT_ALLOW") {
        if (!ec.entity.find("moqui.security.ArtifactGroup").condition("artifactGroupId", id("ARTIFACT")).disableAuthz().one()) {
            make("moqui.security.ArtifactGroup", {artifactGroupId: id("ARTIFACT"), description: prefix + " spec"})
            make("moqui.security.ArtifactGroupMember", {
                artifactGroupId: id("ARTIFACT"),
                artifactName: artifact,
                artifactTypeEnumId: "AT_OTHER",
                inheritAuthz: "Y"
            })
        }
        make("moqui.security.ArtifactAuthz", {
            artifactAuthzId,
            userGroupId,
            artifactGroupId: id("ARTIFACT"),
            authzTypeEnumId,
            authzActionEnumId: "AUTHZA_ALL"
        })
        for (const entityFilterSetId of entityFilterSetIds)
            make("moqui.security.ArtifactAuthzFilter", {artifactAuthzId, entityFilterSetId})
    }
    return {id, system, make, organization, person, member, allow, as, grant}
}
;({fixture})
