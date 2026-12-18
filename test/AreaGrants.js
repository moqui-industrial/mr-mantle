// A test-only root screen with the same protected grant an area administrator holds. The caller creates the
// user group and signs in as a full administrator. No BOSS component or real application screen is required.
function grantArea(userGroupId, area) {
    const artifactGroupId = "SPEC_AREA_" + ec.user.randomString(18)
    const artifactAuthzId = artifactGroupId
    const artifactName = "component://mr-mantle/screen/" + artifactGroupId + ".xml"
    const create = (entity, parameters) => {
        ec.service.sync().name("create#moqui.security." + entity).parameters(parameters).disableAuthz().call()
        if (ec.message.hasError()) throw new Error(ec.message.getErrorsString())
    }
    create("ArtifactGroup", {artifactGroupId, authorizationArea: area, description: "Spec " + area + " administration"})
    create("ArtifactGroupMember", {artifactGroupId, artifactName, artifactTypeEnumId: "AT_XML_SCREEN", nameIsPattern: "N", inheritAuthz: "Y"})
    create("ArtifactAuthz", {artifactAuthzId, artifactGroupId, userGroupId, authzTypeEnumId: "AUTHZT_ALWAYS", authzActionEnumId: "AUTHZA_ALL"})
    create("ArtifactAuthzFilter", {artifactAuthzId, entityFilterSetId: "MANTLE_ACTIVE_ORG"})
    return {artifactGroupId, artifactAuthzId, artifactName}
}
;({grantArea})
