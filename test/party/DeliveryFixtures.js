// The standalone test templates use one body screen. A spec's service fixture does not grant
// screen access, and queue workers must authorize the service they run again as the sender.
function grant(userGroupId, service = null) {
    const artifactGroupId = "SPEC_MAIL_" + ec.user.randomString(18)
    const create = (kind, fields) => {
        const value = ec.entity.makeValue("moqui.security." + kind)
        value.setFields({artifactGroupId, ...fields}, true, null, null)
        value.create()
    }
    create("ArtifactGroup", {description: "Spec message delivery"})
    create("ArtifactGroupMember", {
        artifactName: service || "component://framework/screen/ScreenRenderEmail.xml",
        artifactTypeEnumId: service ? "AT_SERVICE" : "AT_XML_SCREEN",
        nameIsPattern: "N", inheritAuthz: service ? "Y" : "N"
    })
    create("ArtifactAuthz", {artifactAuthzId: artifactGroupId, userGroupId,
        authzTypeEnumId: "AUTHZT_ALLOW", authzActionEnumId: service ? "AUTHZA_ALL" : "AUTHZA_VIEW"})
    return artifactGroupId
}
// Authorization checks are cached for the login that created the grant. Refresh the
// operator before the first delivery, including those made during setup itself.
function grantAdminTemplate() {
    const id = grant("ADMIN")
    login("john.doe")
    return id
}
function remove(artifactGroupId) {
    if (!artifactGroupId) return
    for (const kind of ["ArtifactAuthz", "ArtifactGroupMember", "ArtifactGroup"])
        ec.entity.find("moqui.security." + kind).condition("artifactGroupId", artifactGroupId).disableAuthz().deleteAll()
}
;({grant, grantAdminTemplate, remove})
