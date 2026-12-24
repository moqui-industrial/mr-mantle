// A service called as a person calls it, for the specs of what asks for a recent sign-in (mr-moqui
// docs/security/Recent-Auth.md, "Money"): with authorization on, by a user who signed in so many minutes ago and holds a grant of
// that service. Work with authorization off, as the rest of these specs do theirs, is never asked.
const grants = ec.resource.script("component://mr-mantle/test/ServiceGrants.js")
const make = (name, fields) => ec.service.sync().name("create#moqui.security." + name).parameters(fields).disableAuthz().call()

function as(username, minutes, service, parameters = {}) {
    login("john.doe")
    ec.artifactExecution.disableAuthz()
    const {userId} = ec.entity.find("moqui.security.UserAccount").condition({username}).disableAuthz().one()
    const userGroupId = ("RA_" + userId).slice(0, 40)
    if (!ec.entity.find("moqui.security.UserGroup").condition({userGroupId}).disableAuthz().one()) {
        make("UserGroup", {userGroupId, description: "Spec calls of " + userId})
        make("UserGroupMember", {userGroupId, userId, fromDate: 0})
    }
    grants.services(userGroupId, [service], [])
    try {
        return grants.granted(username, () => {
            signedInAgo(minutes)
            ec.message.pushErrors()
            try {
                const out = ec.service.sync().name(service).parameters(parameters).requireNewTransaction(true).call() || {}
                return Object.assign({}, out, {error: ec.message.hasError() ? ec.message.getErrorsString() : ""})
            } catch (error) {
                return {error: String(error.message || error)}
            } finally {
                ec.message.clearErrors()
                ec.message.popErrors()
            }
        })
    } finally {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
    }
}
// whether the call was refused for want of a recent sign-in
const asked = out => out.error.includes("Confirm it is you")

;({as, asked})
