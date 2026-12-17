// What an administrator turned off for agents is not held in an agent's run (docs/ai/Assist.md, "Settings"; Big-Reviews1 1.5):
// Mantle's permission rule (service/mantle/Access.js has) asks ec.user.isPermissionWithheld before it passes ADMIN, so an
// administrator's agent is refused what they withheld, while it still holds what they did not, and a holder outside ADMIN is
// refused alike. The agent's narrowing itself is the framework's (crates/moqui-core/src/user/withhold.rs, its tests); here the
// session is narrowed as the host narrows an agent's run (isPermissionWithheld true and hasPermission false for the withheld
// permission). A sign-in by a narrow credential is real here: an access token, signed in by ec.user.loginUserKey with its
// scope, whose credential floor withholds every sealed permission (withhold.rs credential_floor), so an administrator's
// every-organization reach, each sealed, is not held, and neither Mantle's scopes (Sales, Marketing, Maintenance) nor
// systemAdmin() pass on the ADMIN group then (Big-Reviews1 1.5).
// Run: ./moq test mr-mantle --spec AccessWithheld
const access = () => ec.resource.script("component://mr-mantle/service/mantle/Access.js")
const workflow = () => ec.resource.script("component://mr-mantle/service/mantle/account/InvoiceWorkflow.js")
const settle = () => ec.resource.script("component://mr-mantle/test/account/AccountingSettlementFixtures.js")
const WITHHELD = "ACCOUNTING_GL_POST"
// Mantle's sealed every-organization reach (MoquiConf.xml authz), which a narrow credential's floor withholds; Access.js
// reach() reads it from the effective sealed list
const REACH = [
    "ACCOUNTING_ALL_ORGANIZATIONS",
    "COMMERCE_ALL_ORGANIZATIONS",
    "FACILITY_ALL_ORGANIZATIONS",
    "MAINTENANCE_ALL_ORGANIZATIONS",
    "MARKETING_ALL_ORGANIZATIONS",
    "PEOPLE_ALL_ORGANIZATIONS",
    "SALES_ALL_ORGANIZATIONS",
    "PROJECT_ALL_ORGANIZATIONS",
    "PUBLIC_SITE_OPERATE"
]
let holder, own
// narrow the session as an agent's run of a user who turned the permissions off is narrowed (WITHHELD by default), or as a
// narrow credential's floor narrows it, until widen()
function narrow(withheld = [WITHHELD]) {
    own = {isPermissionWithheld: ec.user.isPermissionWithheld, hasPermission: ec.user.hasPermission}
    ec.user.isPermissionWithheld = permission => withheld.includes(permission)
    ec.user.hasPermission = permission => !withheld.includes(permission) && own.hasPermission.call(ec.user, permission)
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

feature(
    "signed in by an access token (a narrow credential: its floor withholds every sealed permission) an administrator's every-organization scopes and systemAdmin() are refused",
    {
        when() {
            ec.user.loginUser("john.doe", "moqui")
            const scopes = () => ({
                system: access().systemAdmin(),
                sales: ec.resource.script("component://mr-mantle/service/mantle/sales/SalesAccess.js").scope().allOrganizations,
                marketing: ec.resource.script("component://mr-mantle/service/mantle/marketing/MarketingAccess.js").scope()
                    .allOrganizations,
                maintenance: ec.resource.script("component://mr-mantle/service/mantle/work/MaintenanceAccess.js").scope()
                    .allOrganizations,
                projects: access().has("PROJECT_ALL_ORGANIZATIONS"),
                view: access().has("SALES_VIEW")
            })
            const before = scopes()
            const reach = Array.from(access().reach())
            const token = ec.service
                .sync()
                .name("org.moqui.impl.UserServices.create#UserAccessToken")
                .parameters({description: "Spec access token"})
                .disableAuthz()
                .call().accessToken
            ec.user.logoutUser()
            const signedIn = ec.user.loginUserKey(token, "git")
            let floored = null
            try {
                floored = Object.assign(scopes(), {
                    userId: ec.user.userId,
                    withheld: ec.user.isPermissionWithheld("SALES_ALL_ORGANIZATIONS")
                })
            } finally {
                ec.message.clearErrors()
                login("john.doe")
            }
            return {before, reach, signedIn, floored}
        },
        then({before, reach, signedIn, floored}) {
            before.system && before.sales && before.marketing && before.maintenance && before.projects
            REACH.every(permission => reach.includes(permission))
            signedIn
            floored.userId == "EX_JOHN_DOE"
            floored.withheld === true
            floored.system === false
            floored.sales === false
            floored.marketing === false
            floored.maintenance === false
            floored.projects === false
            // what is not sealed an administrator still holds
            floored.view === true
        }
    }
)
