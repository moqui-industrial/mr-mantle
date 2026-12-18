// The method specs' second approver (plans/archive/Data-Model-Review.md M5; plans/archive/data-model-review/Work.md 3, the method release): who
// wrote a BOM's or a routing's draft since its last release does not release it (WakBomRelease, WakRoutingRelease), so a spec
// that writes a method as one user releases it as another, an administrator made once for the run (not a self-approval rule).
// release(name, parameters) calls the release service as that user, authorization off (the service's own rules apply), and
// signs the caller in again; it answers the service's result and throws its refusal.
const USERNAME = "spec.method.releaser"
const USER_ID = "SPEC_METHOD_RELEASER"

function releaser() {
    const back = ec.user.username || "john.doe"
    const was = ec.artifactExecution.disableAuthz()
    try {
        if (ec.entity.find("moqui.security.UserAccount").condition("userId", USER_ID).one()) return USER_ID
        // The caller can be the restricted author of the draft. Only the fixture administrator
        // may create another administrator, even with artifact checks disabled.
        if (back !== "john.doe") login("john.doe")
        ec.service
            .sync()
            .name("create#moqui.security.UserAccount")
            .parameters({
                userId: USER_ID,
                username: USERNAME,
                userFullName: "Spec Method Releaser",
                currentPassword: "16ac58bbfa332c1c55bd98b53e60720bfa90d394",
                passwordHashType: "SHA",
                timeZone: ec.user.userAccount?.timeZone || "America/Chicago"
            })
            .call()
        ec.service
            .sync()
            .name("create#moqui.security.UserGroupMember")
            .parameters({userGroupMemberId: USER_ID, userId: USER_ID, userGroupId: "ADMIN", fromDate: "2000-01-01 00:00:00"})
            .call()
        return USER_ID
    } finally {
        if (ec.user.username !== back) login(back)
        if (!was) ec.artifactExecution.enableAuthz()
    }
}
function release(name, parameters) {
    releaser()
    const back = ec.user.username || "john.doe"
    login(USERNAME)
    const was = ec.artifactExecution.disableAuthz()
    try {
        const out = ec.service.sync().name(name).parameters(parameters).call() || {}
        if (ec.message.hasError()) {
            const text = ec.message.getErrorsString()
            ec.message.clearErrors()
            throw new Error(text)
        }
        return out
    } finally {
        login(back)
        // the caller's authorization as it was
        if (was) ec.artifactExecution.disableAuthz()
        else ec.artifactExecution.enableAuthz()
    }
}

;({release, releaser, USER_ID, USERNAME})
