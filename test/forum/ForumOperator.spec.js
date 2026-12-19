// The operator of the public sites (forums and Smithy) is the holder of PUBLIC_SITE_OPERATE, not a member of the ADMIN group
// (ForumCore.js isOperator, BootstrapServices start#Mailbox; Big-Reviews1 2.2): a holder outside ADMIN passes the operator
// check, a user without it is refused, and an administrator holds it by seed. Spec-local accounts.
// Run: ./moq test mr-mantle --spec ForumOperator
const operatorId = "SPEC_FOP_OPERATOR",
    plainId = "SPEC_FOP_PLAIN"
const make = (entityName, fields) => ec.entity.makeValue(entityName).setAll(fields).create()
// a call as the user with the services' own authorization off, as a page's call arrives: the operator rule still holds
function errorAs(username, name, parameters) {
    ec.user.internalLoginUser(username)
    const wasDisabled = ec.artifactExecution.disableAuthz()
    try {
        ec.service.sync().name(name).parameters(parameters).call()
        return ec.message.hasError() ? ec.message.getErrorsString() : ""
    } catch (e) {
        return String(e.message || e)
    } finally {
        ec.message.clearErrors()
        if (!wasDisabled) ec.artifactExecution.enableAuthz()
        ec.user.logoutUser()
    }
}
const operatorAs = username => {
    ec.user.internalLoginUser(username)
    try {
        return ec.resource.script("component://mr-mantle/service/mantle/forum/ForumCore.js").isOperator()
    } finally {
        ec.user.logoutUser()
    }
}
spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        make("moqui.security.UserAccount", {userId: operatorId, username: "spec.fop.operator", userFullName: "Spec Operator"})
        make("moqui.security.UserAccount", {userId: plainId, username: "spec.fop.plain", userFullName: "Spec Plain"})
        make("moqui.security.UserGroup", {userGroupId: "SPEC_FOP_GROUP", description: "Spec site operators"})
        make("moqui.security.UserGroupPermission", {
            userGroupPermissionId: "SPEC_FOP_UGP",
            userGroupId: "SPEC_FOP_GROUP",
            userPermissionId: "PUBLIC_SITE_OPERATE",
            fromDate: 0
        })
        make("moqui.security.UserGroupMember", {
            userGroupMemberId: "SPEC_FOP_UGM",
            userGroupId: "SPEC_FOP_GROUP",
            userId: operatorId,
            fromDate: 0
        })
        ec.artifactExecution.enableAuthz()
        ec.user.logoutUser()
    }
})

feature("a holder of PUBLIC_SITE_OPERATE is the sites' operator, an administrator too, a user without it is refused", {
    when() {
        const start = username =>
            errorAs(username, "mantle.forum.BootstrapServices.start#Mailbox", {contactListId: "SPEC_FOP_NO_LIST"})
        return {
            operator: {is: operatorAs("spec.fop.operator"), start: start("spec.fop.operator")},
            admin: {is: operatorAs("john.doe"), start: start("john.doe")},
            plain: {is: operatorAs("spec.fop.plain"), start: start("spec.fop.plain")}
        }
    },
    then({operator, admin, plain}) {
        operator.is === true
        operator.start.includes("Mailbox not found")
        admin.is === true
        admin.start.includes("Mailbox not found")
        plain.is === false
        plain.start.includes("Operator access required")
    }
})
