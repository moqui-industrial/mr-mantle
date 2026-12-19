// What an administrator turned off for agents is not held in an agent's run (docs/ai/Assist.md, "Settings"; Big-Reviews1 1.5):
// Mantle's permission rule (service/mantle/Access.js has) asks ec.user.isPermissionWithheld before it passes ADMIN, so an
// administrator's agent is refused what they withheld, while it still holds what they did not, and a holder outside ADMIN is
// refused alike. The agent's narrowing itself is the framework's (crates/moqui-core/src/user/withhold.rs, its tests); here the
// session is narrowed as the host narrows an agent's run (isPermissionWithheld true and hasPermission false for the withheld
// permission). A sign-in by a narrow credential is real here: an access token, signed in by ec.user.loginUserKey with its
// scope, whose credential floor withholds every sealed permission (withhold.rs credential_floor), so an administrator's
// area grants cannot widen organization scope. Neither Mantle's scopes (Sales, Marketing, Maintenance) nor
// systemAdmin() pass on the ADMIN group then (Big-Reviews1 1.5).
// Run: ./moq test mr-mantle --spec AccessWithheld
const access = () => ec.resource.script("component://mr-mantle/service/mantle/Access.js")
const workflow = () => ec.resource.script("component://mr-mantle/service/mantle/account/InvoiceWorkflow.js")
const settle = () => ec.resource.script("component://mr-mantle/test/account/AccountingSettlementFixtures.js")
const WITHHELD = "ACCOUNTING_GL_POST"
const AREAS = ["ACCOUNTING", "COMMERCE", "WAREHOUSE", "MAINTENANCE", "MARKETING", "PEOPLE", "SALES", "PROJECTS"]
let holder, accounting, own
// narrow the session as an agent's run of a user who turned the permissions off is narrowed (WITHHELD by default), or as a
// narrow credential's floor narrows it, until widen()
function narrow(withheld = [WITHHELD], groups = []) {
    own = {
        isPermissionWithheld: ec.user.isPermissionWithheld, hasPermission: ec.user.hasPermission,
        withheldArtifactGroupIds: ec.user.withheldArtifactGroupIds
    }
    ec.user.withheldArtifactGroupIds = () => groups
    ec.user.isPermissionWithheld = permission => withheld.includes(permission)
    ec.user.hasPermission = permission => !withheld.includes(permission) && own.hasPermission.call(ec.user, permission)
}
function widen() {
    if (!own) return
    ec.user.isPermissionWithheld = own.isPermissionWithheld
    ec.user.hasPermission = own.hasPermission
    ec.user.withheldArtifactGroupIds = own.withheldArtifactGroupIds
    own = null
}
spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        const f = settle().fixtures("SPEC_AWH")
        holder = settle().user(f, "POST", [WITHHELD, "ACCOUNTING_VIEW"])
        accounting = ec.resource.script("component://mr-mantle/test/AreaGrants.js").grantArea(holder, "ACCOUNTING")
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

feature("withholding the Accounting root narrows its administrator while retaining ordinary Accounting access", {
    when() {
        login(holder)
        const before = access().areaAdmin("ACCOUNTING")
        const other = access().areaAdmin("SALES")
        narrow([], [accounting.artifactGroupId])
        const withheld = access().areaAdmin("ACCOUNTING")
        const view = access().has("ACCOUNTING_VIEW")
        widen()
        return {before, other, withheld, view, after: access().areaAdmin("ACCOUNTING")}
    },
    then({before, other, withheld, view, after}) {
        before && after
        other === false
        withheld === false
        view === true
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
                areas: AREAS.filter(area => access().areaAdmin(area)),
                view: access().has("SALES_VIEW")
            })
            const before = scopes()
            const sealed = Array.from(UserSecurityChecks.sealedPermissions())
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
                    withheld: ec.user.isPermissionWithheld("INSTANCE_ADMIN")
                })
            } finally {
                ec.message.clearErrors()
                login("john.doe")
            }
            return {before, sealed, signedIn, floored}
        },
        then({before, sealed, signedIn, floored}) {
            before.system && before.sales && before.marketing && before.maintenance
            before.areas == AREAS
            sealed.includes("INSTANCE_ADMIN") && sealed.includes("PUBLIC_SITE_OPERATE")
            signedIn
            floored.userId == "EX_JOHN_DOE"
            floored.withheld === true
            floored.system === false
            floored.sales === false
            floored.marketing === false
            floored.maintenance === false
            floored.areas == []
            // what is not sealed an administrator still holds
            floored.view === true
        }
    }
)
