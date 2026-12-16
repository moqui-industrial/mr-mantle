// What an administrator turned off for agents is not held in an agent's run (docs/ai/Assist.md, "Settings"; Big-Reviews1 1.5):
// Mantle's permission rule (service/mantle/Access.js has) asks ec.user.isPermissionWithheld before it passes ADMIN, so an
// administrator's agent is refused what they withheld, while it still holds what they did not, and a holder outside ADMIN is
// refused alike. The narrowing itself is the framework's (crates/moqui-core/src/user/withhold.rs, its tests); here the
// session is narrowed as the host narrows it (isPermissionWithheld true and hasPermission false for the withheld permission).
// Run: ./moq test mr-mantle --spec AccessWithheld
const access = () => ec.resource.script("component://mr-mantle/service/mantle/Access.js")
const workflow = () => ec.resource.script("component://mr-mantle/service/mantle/account/InvoiceWorkflow.js")
const settle = () => ec.resource.script("component://mr-mantle/test/account/AccountingSettlementFixtures.js")
const WITHHELD = "ACCOUNTING_GL_POST"
let holder, own
// narrow the session as an agent's run of a user who turned WITHHELD off is narrowed, until the returned undo
function narrow() {
    own = {isPermissionWithheld: ec.user.isPermissionWithheld, hasPermission: ec.user.hasPermission}
    ec.user.isPermissionWithheld = permission => permission === WITHHELD
    ec.user.hasPermission = permission => permission !== WITHHELD && own.hasPermission.call(ec.user, permission)
}
function widen() {
    if (!own) return
    ec.user.isPermissionWithheld = own.isPermissionWithheld
    ec.user.hasPermission = own.hasPermission
    own = null
}
spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        const f = settle().fixtures("SPEC_AWH")
        holder = settle().user(f, "POST", [WITHHELD, "ACCOUNTING_VIEW"])
    },
    cleanup() {
        widen()
        login("john.doe")
    }
})

feature("an administrator's withheld permission is refused, the others still held; a holder's alike", {
    when() {
        login("john.doe")
        const admin = ec.user.isInGroup("ADMIN")
        const before = access().has(WITHHELD)
        narrow()
        const adminNarrowed = {
            has: access().has(WITHHELD),
            other: access().has("ACCOUNTING_VIEW"),
            read: workflow().execute("permissions", {permissions: [WITHHELD, "ACCOUNTING_VIEW"]})
        }
        widen()
        login(holder)
        const holderBefore = access().has(WITHHELD)
        narrow()
        const holderNarrowed = {has: access().has(WITHHELD), other: access().has("ACCOUNTING_VIEW")}
        widen()
        return {admin, before, adminNarrowed, holderBefore, holderNarrowed}
    },
    then({admin, before, adminNarrowed, holderBefore, holderNarrowed}) {
        admin
        before
        adminNarrowed.has === false
        adminNarrowed.other === true
        adminNarrowed.read[WITHHELD] === false
        adminNarrowed.read.ACCOUNTING_VIEW === true
        holderBefore
        holderNarrowed.has === false
        holderNarrowed.other === true
    }
})
