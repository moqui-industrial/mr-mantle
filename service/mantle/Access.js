// Mantle's domain permissions, independent of any application: who holds a permission, and who administers the system.
// Disabling artifact authz does not bypass these checks. Every Mantle and application check of a permission asks has(), never
// the ADMIN group beside hasPermission, so what an administrator turned off for agents holds there too (Big-Reviews1 1.5).
// service/mantle/product/ProductAccess.js, its old place, answers with this.
// Mantle's sealed every-organization reach (MoquiConf.xml user-facade authz), which a narrow credential's floor withholds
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
const adminMember = () => !!ec.user.userId && ec.user.isInGroup("ADMIN")
// The system administrator, where a check means the whole system and no permission names it: a member of ADMIN whose
// every-organization reach this session holds (Big-Reviews1 1.5). A sign-in by a narrow credential (an app password, an
// access token: its floor withholds every sealed permission) is not one, nor an agent's run of an administrator who turned
// any of that reach off for agents. A check of every organization in one domain asks that domain's *_ALL_ORGANIZATIONS
// through has() instead.
function systemAdmin() {
    return adminMember() && !REACH.some(permission => ec.user.isPermissionWithheld(permission))
}
// A permission as the domain reads it: an administrator holds every one, except one they turned off for agents in an
// agent's run or a narrow credential's floor withholds (ec.user.isPermissionWithheld, docs/ai/Assist.md), which no one
// holds then; a project client holds none.
function has(permission) {
    return (
        !!ec.user.userId &&
        !ec.user.isPermissionWithheld(permission) &&
        (adminMember() ||
            (!ec.user.hasPermission("PROJECT_CLIENT") && permission !== "ADMIN" && ec.user.hasPermission(permission)))
    )
}
// Whether the user manages money (Big-Reviews1 2.3: check#Money's rule, here for the services that read it inline): a holder
// of TIME_ENTRY_RATE (ADMIN's by seed), never a project client.
function managesMoney() {
    return !!ec.user.userId && !ec.user.hasPermission("PROJECT_CLIENT") && ec.user.hasPermission("TIME_ENTRY_RATE")
}
// The users among userIds who hold a permission as has() reads it for the user, for users other than the caller (an approval
// step's deciders, mantle.approval's hook holdsPermission): an administrator (an active member of ADMIN) holds every one; anyone
// else holds those of a group they are an active member of (ALL_USERS for all), and a project client holds none. any: the user
// holds one of these; all: and every one of these.
function heldBy(userIds, any = [], all = []) {
    const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
    const ids = Array.from(new Set((userIds || []).map(String).filter(Boolean)))
    if (!ids.length) return []
    // each user's active groups (ALL_USERS for every one), in one read
    const groupsOf = new Map(ids.map(userId => [userId, new Set(["ALL_USERS"])]))
    for (const row of Array.from(lib.find("moqui.security.UserGroupMember").condition("userId", "in", ids).list()))
        if (lib.active(row)) groupsOf.get(row.userId)?.add(row.userGroupId)
    // the groups holding each permission now, in one read
    const wanted = Array.from(new Set(any.concat(all, ["PROJECT_CLIENT"]).filter(Boolean)))
    const holdersOf = new Map(wanted.map(permission => [permission, new Set()]))
    for (const row of Array.from(
        lib.find("moqui.security.UserGroupPermission").condition("userPermissionId", "in", wanted).list()
    ))
        if (lib.active(row)) holdersOf.get(row.userPermissionId)?.add(row.userGroupId)
    const holds = (groups, permission) => {
        for (const groupId of holdersOf.get(permission) || []) if (groups.has(groupId)) return true
        return false
    }
    return ids.filter(userId => {
        const groups = groupsOf.get(userId)
        if (groups.has("ADMIN")) return true
        if (holds(groups, "PROJECT_CLIENT")) return false
        return (
            (!any.length || any.some(permission => holds(groups, permission))) &&
            all.every(permission => holds(groups, permission))
        )
    })
}
;({systemAdmin, has, managesMoney, heldBy})
