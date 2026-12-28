// Mantle's domain permissions, independent of any application: who holds a permission, and who administers the system.
// Disabling artifact authz does not bypass these checks. Every Mantle and application check of a permission asks has(), never
// the ADMIN group beside hasPermission, so what an administrator turned off for agents holds there too (Big-Reviews1 1.5).
// service/mantle/product/ProductAccess.js, its old place, answers with this.
// System-wide authority still requires an unrestricted credential. Area access is attached to the root grant.
// In a household's request (party/Households.js) nobody has more than their own scoped grants there: a permission is a current
// OrganizationPermission of the household in use, and ADMIN, an area's administration and the permissions of groups count for
// nothing. A business's request is answered as it was before there were households.
const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
// The household in use, or null: in a business's request, and in HOME with no household
const household = () => households.mode()?.householdPartyId || null
const reach = () => ["PUBLIC_SITE_OPERATE", "INSTANCE_ADMIN"]
const adminMember = () => !!ec.user.userId && ec.user.isInGroup("ADMIN")
const systemAdmin = () => !households.mode() && serverAdmin()
// Whether the user runs the server, in any request: for what is the server's own, as a new household, never for a record of one
function serverAdmin() {
    return adminMember() && !ec.user.isPermissionWithheld("INSTANCE_ADMIN") &&
        !Array.from(ec.user.withheldArtifactGroupIds() || []).length && !reach().some(permission => ec.user.isPermissionWithheld(permission))
}
// A permission as the domain reads it: an administrator holds every one, except one they turned off for agents in an
// agent's run or a narrow credential's floor withholds (ec.user.isPermissionWithheld, docs/ai/Assist.md), which no one
// holds then; a project client holds none.
function has(permission) {
    if (households.mode())
        return (
            !!ec.user.userId &&
            !ec.user.isPermissionWithheld(permission) &&
            scopedHolders([ec.user.userId], [permission], [], household()).length > 0
        )
    return (
        !!ec.user.userId &&
        !ec.user.isPermissionWithheld(permission) &&
        (adminMember() ||
            (!ec.user.hasPermission("PROJECT_CLIENT") && permission !== "ADMIN" && ec.user.hasPermission(permission)))
    )
}
// A permission as a service reads it that asks ec.user.hasPermission itself, not has(): in a business's request that answer, as it
// was; in a household's the scoped grant. A service a HOME screen calls asks this in its place.
const holds = permission => (households.mode() ? has(permission) : ec.user.hasPermission(permission))
// Whether a user is a business's client contact, who sees only the projects shared with them. It says what they are to a
// business, so it does not count in a household's request.
const projectClient = () => !households.mode() && ec.user.hasPermission("PROJECT_CLIENT")
// Of userIds, those with a current scoped grant in a household: of one of any, and of every one of all
function scopedHolders(userIds, any = [], all = [], organizationPartyId = null) {
    const wanted = Array.from(new Set(any.concat(all).filter(Boolean)))
    if (!organizationPartyId || !userIds.length || !wanted.length) return []
    const held = new Map()
    for (const row of Array.from(
        ec.entity
            .find("mantle.party.OrganizationPermission")
            .condition({organizationPartyId})
            .condition("userId", "in", userIds)
            .condition("userPermissionId", "in", wanted)
            .conditionDate("fromDate", "thruDate", ec.user.nowTimestamp)
            .useCache(false)
            .disableAuthz()
            .list()
    )) {
        if (!held.has(row.userId)) held.set(row.userId, new Set())
        held.get(row.userId).add(row.userPermissionId)
    }
    return userIds.filter(userId => {
        const mine = held.get(userId)
        return !!mine && (!any.length || any.some(id => mine.has(id))) && all.every(id => mine.has(id))
    })
}
// Whether the user holds a permission in the organization of a record: a household's by a scoped grant there, whatever page or
// service asks; a business's by has() for who works for it, or for a system administrator, and never in a household's request.
// False for no organization.
function hasIn(permission, organizationPartyId) {
    if (!ec.user.userId || !organizationPartyId) return false
    if (households.isHousehold(organizationPartyId))
        return (
            !ec.user.isPermissionWithheld(permission) &&
            scopedHolders([ec.user.userId], [permission], [], organizationPartyId).length > 0
        )
    if (households.mode() || !has(permission)) return false
    return systemAdmin() || Array.from(organizations().userOrgIds || []).includes(organizationPartyId)
}
// Whether the user changes an organization's own record: its name, address, map location and settings. A household's by the scoped
// permission of who organizes it; a business's by ADMIN_SETTINGS_MANAGE, beside what the asker checks of whose organization it is.
const managesSettings = organizationPartyId =>
    households.isHousehold(organizationPartyId)
        ? hasIn("HOUSEHOLD_SETTINGS_MANAGE", organizationPartyId)
        : has("ADMIN_SETTINGS_MANAGE")
// The users among userIds who hold a permission in an organization, as hasIn reads it for the user. A business's counts nobody in
// a household's request.
function heldIn(userIds, permission, organizationPartyId) {
    const ids = Array.from(new Set(Array.from(userIds || []).map(String).filter(Boolean)))
    if (!ids.length || !organizationPartyId) return []
    if (households.isHousehold(organizationPartyId)) return scopedHolders(ids, [permission], [], organizationPartyId)
    if (households.mode()) return []
    const holders = heldBy(ids, [permission])
    if (!holders.length) return []
    const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
    const administrators = new Set(
        Array.from(
            lib.find("moqui.security.UserGroupMember", {userGroupId: "ADMIN"}).condition("userId", "in", holders).list()
        )
            .filter(row => lib.active(row))
            .map(row => row.userId)
    )
    return holders.filter(userId => {
        if (administrators.has(userId)) return true
        const partyId = lib.one("moqui.security.UserAccount", {userId})?.partyId
        return (
            !!partyId &&
            Array.from(
                lib.call("mantle.party.PartyServices.get#PartyInternalOrgIds", {partyId}).userOrgIds || []
            ).includes(organizationPartyId)
        )
    })
}
// Whether the user manages money (Big-Reviews1 2.3: check#Money's rule, here for the services that read it inline): a holder
// of TIME_ENTRY_RATE (ADMIN's by seed), never a project client.
function managesMoney() {
    return !households.mode() && !!ec.user.userId && !ec.user.hasPermission("PROJECT_CLIENT") && ec.user.hasPermission("TIME_ENTRY_RATE")
}
// The money of a work effort: the cost and value of its time and its client budget
const workMoney = ["actualCost", "actualClientCost", "totalClientCostAllowed"]
// A work effort's fields (a map of them) as the user may read them: without its money for who does not manage money
function workFields(work) {
    if (work && !managesMoney()) for (const field of workMoney) delete work[field]
    return work
}
// The users among userIds who hold a permission as has() reads it for the user, for users other than the caller (an approval
// step's deciders, mantle.approval's hook holdsPermission): an administrator (an active member of ADMIN) holds every one; anyone
// else holds those of a group they are an active member of (ALL_USERS for all), and a project client holds none. any: the user
// holds one of these; all: and every one of these.
function heldBy(userIds, any = [], all = []) {
    const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
    const ids = Array.from(new Set((userIds || []).map(String).filter(Boolean)))
    if (!ids.length) return []
    if (households.mode()) return scopedHolders(ids, any, all, household())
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
// Only an active-only grant on an application's registered root carries every-organization reach. A dual
// binding (for example a personal spreadsheet) is member-scoped. Check the actual screen decision too.
function areaAdmin(area = null) {
    if (households.mode()) return false
    if (!ec.user.userId || ec.user.hasPermission("PROJECT_CLIENT") || ec.user.isPermissionWithheld("INSTANCE_ADMIN")) return false
    if (systemAdmin()) return true
    const guard = ec.resource.script("component://framework/service/org/moqui/admin/GrantGuard.js")
    const withheld = new Set(ec.user.withheldArtifactGroupIds() || [])
    const groups = Array.from(ec.user.getUserGroupIdSet() || [])
    for (const row of guard.protectedRows(groups, area)) {
        if (!row.authorizationArea || row.authzServiceName || row.applyCond || withheld.has(row.artifactGroupId) ||
            row.authzActionEnumId !== "AUTHZA_ALL") continue
        const screens = ec.entity.find("moqui.security.ArtifactGroupMember")
            .condition({artifactGroupId: row.artifactGroupId, artifactTypeEnumId: "AT_XML_SCREEN"}).disableAuthz().list()
        for (const screen of Array.from(screens)) {
            if (screen.nameIsPattern === "Y" || screen.filterMap) continue
            if (ec.artifactExecution.isPermittedOwn(screen.artifactName, "AT_XML_SCREEN", "AUTHZA_VIEW", row.artifactAuthzId)) return true
        }
    }
    return false
}
// Approval candidate selection for another user. Only unconditional always grants of that root qualify.
// Check the current session instead for the acting user, including credential restrictions.
function areaAdminFor(userId, area) {
    if (userId === ec.user.userId) return areaAdmin(area)
    if (!userId || households.mode()) return false
    const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
    const groups = lib.rows("moqui.security.UserGroupMember", {userId}).filter(row => lib.active(row)).map(row => row.userGroupId)
    if (groups.includes("ADMIN")) return true
    if (lib.rows("moqui.security.UserGroupPermission", {userPermissionId: "PROJECT_CLIENT"})
            .some(row => groups.includes(row.userGroupId) && lib.active(row))) return false
    const guard = ec.resource.script("component://framework/service/org/moqui/admin/GrantGuard.js")
    return guard.protectedRows(groups, area).some(row => !row.authzServiceName && !row.applyCond &&
        row.authzTypeEnumId === "AUTHZT_ALWAYS" && row.authzActionEnumId === "AUTHZA_ALL" &&
        lib.rows("moqui.security.ArtifactGroupMember", {artifactGroupId: row.artifactGroupId, artifactTypeEnumId: "AT_XML_SCREEN"})
            .some(member => member.nameIsPattern !== "Y" && !member.filterMap))
}
// The user's own party when it is of an organization that is neither theirs nor the active one (get#PartyOrganizationInfo's
// answer), or has no owner, else null: the Party filters name it beside the owners (filterOwnPartyId in the user context), so a
// user always finds their own name, contact details and settings. In a household's request it is the people of the household and
// the user: a business or another household may own a member's party, and the household still finds its own people. A guest, and
// who is in no household, finds themself.
function ownPartyApart({filterOrgIds, activeOrgId}) {
    const partyId = ec.user.userAccount?.partyId
    if (!partyId) return null
    const mode = households.mode()
    if (mode)
        return households.inside(mode)
            ? Array.from(new Set([partyId].concat(households.peopleOf(mode.householdPartyId, true)))).sort()
            : partyId
    const owner = ec.entity.find("mantle.party.Party").condition({partyId}).useCache(true).disableAuthz().one()?.ownerPartyId
    const found = owner === "_NA_" || (Array.from(filterOrgIds || []).includes(owner) && (!activeOrgId || activeOrgId === owner))
    return found ? null : partyId
}
// The membership input to authorization is always the signed-in user's. Never forward a caller's partyId.
function organizations() {
    const info = ec.service.sync().name("mantle.party.PartyServices.get#PartyOrganizationInfo").disableAuthz().call() || {}
    // A direct service call has no enclosing screen to populate the filter context. Do not reuse stale
    // membership after a change in the same request. Queued calls already pinned the selection.
    const ctx = ec.user.context
    const ids = Array.from(info.filterOrgIds || [])
    const activeOrgId = info.activeOrgId || null
    if (!ctx.filterFacilityIds || !ctx.thirdPartyFacilityIds || !ctx.activeFacilityIds ||
            (ctx.activeOrgId || null) !== activeOrgId ||
            JSON.stringify(Array.from(ctx.filterOrgIds || [])) !== JSON.stringify(ids))
        ec.resource.script("component://mr-mantle/service/mantle/facility/FacilityScope.js").setupFacilityFilters(ids, activeOrgId)
    ctx.filterOrgIds = ids
    ctx.userOrgIds = Array.from(info.userOrgIds || [])
    ctx.activeOrgId = activeOrgId
    ctx.filterOwnPartyId = ownPartyApart(info)
    return info
}
// A selection in another area must never change this area's record defaults.
function scope(area) {
    const info = organizations()
    const all = areaAdmin(area)
    const active = all || Array.from(info.userOrgIds || []).includes(info.activeOrgId) ? info.activeOrgId || null : null
    return {active, all, ids: all ? (active ? [active] : null) : Array.from(info.filterOrgIds || [])}
}
// Whether the organizations are all the internal ones there are, but for disabled ones, so that what every organization shares is
// no other's. A household is not counted: it keeps nothing in common with a business. In its request nothing is every one's.
const isEvery = orgIds => {
    if (households.mode()) return false
    const homes = households.ids()
    if (homes.length && !orgIds.length) return false
    return Array.from(ec.entity.find("mantle.party.PartyRole").condition("roleTypeId", "OrgInternal").useCache(false).disableAuthz().list())
        .filter(row => !orgIds.includes(row.partyId) && !homes.includes(row.partyId))
        .every(({partyId}) =>
            ec.entity.find("mantle.party.Party").condition({partyId}).useCache(false).disableAuthz().one()?.disabled === "Y")
}
// Whether the user changes what every organization shares in an area (a vocabulary, a status or a label with no owner), beside who
// may at all: an administrator of the area limited to no organization, or one whose organizations are all there are.
function changesShared(area) {
    const {ids} = scope(area)
    return ids == null || isEvery(ids)
}
// Whether the user hands over what another person manages for an organization, by the permission for it: of one they work for, or
// of any for an administrator limited to none. A department's or a team's is its employer's (humanres/UnitEmployers.js). Another
// organization's is its own operator's to hand over; that of a party that belongs to no internal organization, an administrator's
// limited to none.
function handsOver(permission, organizationPartyId) {
    if (!has(permission)) return false
    const {ids} = scope("ADMIN")
    if (ids == null || ids.includes(organizationPartyId)) return true
    const {employerOf} = ec.resource.script("component://mr-mantle/service/mantle/humanres/UnitEmployers.js")
    return ids.includes(employerOf(organizationPartyId, Number(ec.user.nowTimestamp)))
}
// The names of the user context by which the entity filters find the records of the user's organizations, with the mode's own
const FILTER_NAMES = ["userOrgIds", "filterOrgIds", "activeOrgId", "filterOwnPartyId", "filterFacilityIds",
    "thirdPartyFacilityIds", "activeFacilityIds", "commerceStoreIds", "queuedActiveOrgId", households.KEY]
// Put the request in a household of the user (none for HOME with no household) and fill the organization filters by it. False,
// with nothing changed, when they are not in it.
function enterHousehold(organizationPartyId) {
    if (!households.enter(organizationPartyId)) return false
    organizations()
    return true
}
// body() in a household of the user, as a list over all their households or a provider asks it, and the request as it was after,
// an error too. null when they are not in it.
const inHousehold = (organizationPartyId, body) => apart(() => (enterHousehold(organizationPartyId) ? body() : null))
// body() as a business's request, out of a household's, and the request as it was after: where a page of HOME asks what a record of the
// person's work is to them in their business. A business's request goes on as it is.
function inBusiness(body) {
    if (!households.mode()) return body()
    return apart(() => {
        ec.user.context.remove(households.KEY)
        organizations()
        return body()
    })
}
// body(), and the names the filters read by put back after it
function apart(body) {
    const context = ec.user.context
    // a name that was not set is taken out again: "no filters yet" is another answer than none
    const kept = FILTER_NAMES.map(name => [name, name in context, context[name]])
    try {
        return body()
    } finally {
        for (const [name, was, value] of kept)
            if (was) context[name] = value
            else context.remove(name)
    }
}
;({household, holds, hasIn, heldIn, managesSettings, projectClient, enterHousehold, inHousehold, inBusiness, scope, isEvery, changesShared, handsOver, organizations, ownPartyApart, systemAdmin, serverAdmin, scopedHolders, has, managesMoney, workMoney, workFields, heldBy, reach, areaAdmin, areaAdminFor})
