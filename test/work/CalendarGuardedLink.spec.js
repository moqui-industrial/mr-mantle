// A published calendar (mantle.work.CalendarServices share#Calendar with publish) of a guarded account, such as a child's
// (mr-moqui docs/ai/Guarded-Accounts.md): its link works without an account, so the account gives one out only where its
// policy allows it, and shares with a person as before. The other kinds of links are in framework GuardedPolicy.spec.js.
// Run: ./moq test mr-mantle --spec CalendarGuardedLink
const SAM = "CAL_GUARD_SAM"
const BOB = "CAL_GUARD_BOB"
const GROUP = "CAL_GUARD_GROUP"
const CAL = "mantle.work.CalendarServices"

function sys(run) {
    const wasDisabled = ec.artifactExecution.disableAuthz()
    try {
        return run()
    } finally {
        if (!wasDisabled) ec.artifactExecution.enableAuthz()
    }
}
const make = (entityName, fields) => ec.entity.makeValue(entityName).setFields(fields, true, null, null).createOrUpdate()
const remove = (entityName, conditions) => ec.entity.find(entityName).condition(conditions).deleteAll()
const username = userId => userId.toLowerCase().replace(/_/g, ".")
function clean() {
    for (const name of ["UserGroupMember", "UserGroupPermission", "UserGroup"]) remove("moqui.security." + name, {userGroupId: GROUP})
    remove("moqui.agent.AgentUserPolicy", {userId: SAM})
}
/** A service as userId, with their results and their errors as text. */
function as(userId, name, parameters) {
    ec.user.internalLoginUser(username(userId))
    let out = {}
    let thrown = ""
    try {
        out = sys(() => call(name, parameters)) || {}
    } catch (err) {
        thrown = String(err.message || err)
    }
    const errors = thrown + (ec.message.hasError() ? ec.message.errorsString : "")
    ec.message.clearErrors()
    return Object.assign({errors}, out)
}

spec({
    setupSpec() {
        sys(() => {
            clean()
            for (const userId of [SAM, BOB]) {
                make("mantle.party.Party", {partyId: userId, partyTypeEnumId: "PtyPerson"})
                make("mantle.party.Person", {partyId: userId, firstName: userId.slice(10), lastName: "Guarded"})
                make("moqui.security.UserAccount", {userId, username: username(userId), userFullName: userId, partyId: userId, disabled: "N"})
            }
            const fromDate = new Date(Date.now() - 60000)
            make("moqui.security.UserGroup", {userGroupId: GROUP, description: "Guarded calendar spec"})
            make("moqui.security.UserGroupPermission", {userGroupId: GROUP, userPermissionId: "GUARDED_ACCOUNT", fromDate})
            make("moqui.security.UserGroupMember", {userGroupId: GROUP, userId: SAM, fromDate})
        })
    },
    cleanupSpec() {
        sys(clean)
        login("john.doe")
    }
})

feature("a guarded account publishes a calendar only where that is allowed, and shares it with a person as before", {
    when() {
        const {calendarId} = as(SAM, `${CAL}.create#Calendar`, {calendarName: "Sam's week"})
        const publish = () => as(SAM, `${CAL}.share#Calendar`, {calendarId, publish: true, permissionEnumId: "CalpView"})
        const refused = publish()
        const withBob = as(SAM, `${CAL}.share#Calendar`, {calendarId, userId: BOB, permissionEnumId: "CalpView"})
        as(BOB, "org.moqui.agent.AccountPolicyServices.store#AccountPolicy", {userId: SAM, allowLinks: true})
        return {refused, withBob, allowed: publish()}
    },
    then({refused, withBob, allowed}) {
        refused.errors.includes("Whoever looks after it can allow that")
        refused.publishToken == null
        withBob.errors == ""
        allowed.errors == ""
        allowed.publishToken.length == 40
    }
})
