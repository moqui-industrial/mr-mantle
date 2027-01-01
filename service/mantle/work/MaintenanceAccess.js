// Maintenance's scope (IronStone Maintenance design §1.1, §13.3; impl-maintenance P1, §2): the one module the maintenance
// services call to learn what the caller may do and where, before they read or write a work order, a step, a template, a
// piece of equipment or a facility. No entity filter covers WorkEffort, Asset or AssetMaintenance (impl-maintenance F2), so
// every maintenance read and write is checked here and not by a filter.
//
// - Capabilities come from the maintenance, work process, resource booking and resource policy permissions (permissions,
//   data/15-seed-initial/Operations.xml) and FACILITY_EDIT, never a group name, a calling screen or a supplied app root. Broad work
//   view, assigned-work view and own-request view are separate; a write permission alone reads nothing (reads).
// - The caller's organizations are their own (get#PartyOrganizationInfo over get#PartyInternalOrgIds, as FacilityScope.js reads
//   them), narrowed to the active one when it is theirs; every organization (organizationPartyIds null) for a system
//   administrator or a holder of maintenance administrator access, which reads nothing by itself; none for a caller who reads
//   nothing. warehouse administrator access, the facility and stock scope's widening, does not widen Maintenance's (the user's
//   call, impl-maintenance P1 review).
// - A facility's organization is its owner, else its nearest owning ancestor (parentFacilityId); an asset's is its owner when
//   that is an internal organization, else its facility's (equipment in the organization's custody); a work order's root is
//   the WorkEffort's rootWorkEffortId (or itself), and its service organization the root's organizationPartyId.
// - Assignment is a current WorkEffortParty row of the caller's party on the root, or on the step or the root for a step.
// - Work to take: an open work order with no technician is there to be taken by the technicians of its organization, and one
//   given to a team by that team's members (freeWork). A technician with the assigned view reads it as their own, but in a household
//   (a child there has what somebody gave them), so that they know what they take, and may note it as any reader of a record may; the services that work on it ask for the assignment,
//   which take#MaintenanceWorkOrder gives them.
// - Refusals carry reason codes (EntityLib.js denied): a record that does not exist and one outside the scope alike
//   RECORD_UNAVAILABLE, an organization outside it ORGANIZATION_DENIED, a missing permission PERMISSION_DENIED, an unassigned
//   technician NOT_ASSIGNED.
//
// Later phases extend the tables (permissions, reads) and call the functions; this module grants nothing by itself.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {find, one, denied} = lib
const access = lib.access
const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const {heldIn} = ec.resource.script("component://mr-mantle/service/mantle/Access.js")
const {closed} = ec.resource.script("component://framework/service/org/moqui/impl/AccountMail.js")

// a facility tree deeper than this is taken to be a cycle
const facilityDepth = 12

// ===== capabilities =====
const permissions = {
    view: "MAINTENANCE_VIEW",
    assignedView: "MAINTENANCE_ASSIGNED_VIEW",
    request: "MAINTENANCE_REQUEST",
    requestViewOwn: "MAINTENANCE_REQUEST_VIEW_OWN",
    plan: "MAINTENANCE_PLAN",
    execute: "MAINTENANCE_EXECUTE",
    supervise: "MAINTENANCE_SUPERVISE",
    costView: "MAINTENANCE_COST_VIEW",
    resourceView: "MAINTENANCE_RESOURCE_VIEW",
    resourceEdit: "MAINTENANCE_RESOURCE_EDIT",
    settingsEdit: "MAINTENANCE_SETTINGS_EDIT",
    import: "MAINTENANCE_IMPORT",
    processView: "WORK_PROCESS_VIEW",
    processEdit: "WORK_PROCESS_EDIT",
    processApprove: "WORK_PROCESS_APPROVE",
    bookingViewAssigned: "RESOURCE_BOOKING_VIEW_ASSIGNED",
    bookingApprove: "RESOURCE_BOOKING_APPROVE",
    policyView: "RESOURCE_POLICY_VIEW",
    policyEdit: "RESOURCE_POLICY_EDIT",
    facilityEdit: "FACILITY_EDIT"
}
// The derived reads, each from view permissions only: maintenance work (broad or assigned), equipment and facilities, and
// anything of Maintenance at all (an organization's scope). The requester's own-request view is Commons' intake, not a read
// of Maintenance's organizations.
const reads = {
    workRead: ["view", "assignedView"],
    resourceRead: ["view", "assignedView", "resourceView"],
    anyRead: ["view", "assignedView", "resourceView", "processView", "bookingViewAssigned", "policyView"]
}
function capabilities() {
    const found = {}
    for (const [name, permission] of Object.entries(permissions)) found[name] = access.has(permission)
    found.allOrganizations = access.areaAdmin("MAINTENANCE")
    for (const [name, from] of Object.entries(reads)) found[name] = from.some(capability => found[capability])
    return found
}

// ===== scope =====
// The caller's own organizations (as FacilityScope.js reads them, without its warehouse administrator access widening): those they
// belong to, narrowed to the active one when it is theirs; an active organization they do not belong to is set aside.
function ownOrganizations() {
    const info = ec.user.userId ? access.organizations() : {}
    const memberPartyIds = Array.from(info.userOrgIds || [])
    const filtered = Array.from(info.filterOrgIds || []).filter(partyId => memberPartyIds.includes(partyId))
    return {
        selection: info.activeOrgId || null,
        activeOrganizationPartyId: memberPartyIds.includes(info.activeOrgId) ? info.activeOrgId : null,
        organizationPartyIds: filtered.length ? filtered : memberPartyIds
    }
}
// The caller's capabilities, party and organizations (organizationPartyIds null: every organization).
function scope() {
    const caps = capabilities()
    const own = caps.anyRead ? ownOrganizations() : null
    const all = !!own && caps.allOrganizations
    return {
        capabilities: caps,
        partyId: ec.user.userAccount?.partyId || null,
        allOrganizations: all,
        activeOrganizationPartyId: all ? own.selection : own?.activeOrganizationPartyId || null,
        organizationPartyIds: all ? (own.selection ? [own.selection] : null) : own?.organizationPartyIds || []
    }
}
// The organizations a requester reports for and follows reports of (impl-maintenance P4, F78): their own, as ownOrganizations
// reads them, for a holder of MAINTENANCE_REQUEST or MAINTENANCE_REQUEST_VIEW_OWN, whose own-request view is not a read of
// Maintenance (scope() gives them none); none for anyone else.
function requesterOrganizations() {
    const caps = capabilities()
    if (!ec.user.userId || !(caps.request || caps.requestViewOwn)) return []
    return ownOrganizations().organizationPartyIds
}
// Whether the scope covers an organization.
function covers(userScope, partyId) {
    if (!partyId) return false
    // every organization is every business
    return userScope.organizationPartyIds == null ? !households.foreign(partyId) : userScope.organizationPartyIds.includes(partyId)
}
// A find past the filters, of the scope's organizations: every business's for every organization, and of the job of plans, which has the
// system's scope, every one's
function ofScope(userScope, query, field = "organizationPartyId") {
    if (userScope.organizationPartyIds != null)
        return query.condition(field, "in", Array.from(userScope.organizationPartyIds).concat(["_NA_"]))
    if (userScope.system) return query
    return households.ofBusinesses(query, field)
}
function requireCapability(userScope, capability) {
    if (!Object.hasOwn(userScope.capabilities, capability)) throw new Error("Unknown maintenance capability " + capability)
    if (!userScope.capabilities[capability]) denied("PERMISSION_DENIED", "Maintenance " + capability + " is required")
}
function requireOrganization(userScope, partyId) {
    if (!covers(userScope, partyId)) denied("ORGANIZATION_DENIED", "Organization " + (partyId || "") + " is not available")
    return partyId
}

// ===== the organization's people =====
// Who belongs to an organization now, a Set of party ids (of partyIds alone when given): the one rule of Maintenance, whoever is given
// work, told of it or counted. They work for a business, as an employee or an agent, and live in a household, as a member (Household.js
// relate): its guests have no such relationship, and a business's members are none of its people.
function peopleOf(organizationPartyId, partyIds = null) {
    if (!organizationPartyId || partyIds?.length === 0) return new Set()
    const query = find("mantle.party.PartyRelationship")
        .condition("toPartyId", organizationPartyId)
        .condition(
            "relationshipTypeEnumId",
            "in",
            households.isHousehold(organizationPartyId) ? ["PrtMember"] : ["PrtEmployee", "PrtAgent"]
        )
        .conditionDate("fromDate", "thruDate", ec.user.nowTimestamp)
        .selectField("fromPartyId")
    if (partyIds) query.condition("fromPartyId", "in", ids(partyIds))
    return new Set(Array.from(query.list(), row => row.fromPartyId))
}
function requireMember(organizationPartyId, partyId) {
    if (one("mantle.party.Person", {partyId}) && peopleOf(organizationPartyId, [partyId]).size) return partyId
    if (households.isHousehold(organizationPartyId))
        denied("ASSIGNEE_UNAVAILABLE", ec.l10n.localize("Choose somebody who lives in this household"))
    return denied("ASSIGNEE_UNAVAILABLE", "Person " + partyId + " does not work for the organization")
}
// Those of its people who may be given its work, a Set of party ids. In a household who may do it there and see what they were given, as
// requireWork asks: for a child that is a choice, and who is told of work that they cannot open could do nothing with it. In a business
// any of its people, as ever.
function assigneesOf(organizationPartyId) {
    if (!households.isHousehold(organizationPartyId)) return peopleOf(organizationPartyId)
    const may = permission => holders(organizationPartyId, permission).map(row => row.partyId)
    const seeing = [permissions.view, permissions.assignedView].flatMap(may)
    return new Set(may(permissions.execute).filter(partyId => seeing.includes(partyId)))
}
function requireAssignee(organizationPartyId, partyId) {
    requireMember(organizationPartyId, partyId)
    if (households.isHousehold(organizationPartyId) && !assigneesOf(organizationPartyId).has(partyId))
        denied(
            "ASSIGNEE_UNAVAILABLE",
            ec.resource.expand("${personName} may not do repairs here; who organizes the household can allow it", "", {
                personName: lib.partyName(partyId, {stored: true})
            })
        )
    return partyId
}
// The accounts of the organization's people who hold a permission there, for who is told of its work: through a user group for a
// business, by a grant in the household itself for a household (Access.js heldIn). Those who can sign in alone.
function holders(organizationPartyId, permission) {
    if (!organizationPartyId) return []
    const accountsBy = (field, values) =>
        values.length ? Array.from(find("moqui.security.UserAccount").condition(field, "in", values).list()) : []
    if (households.isHousehold(organizationPartyId)) {
        const accounts = accountsBy("partyId", Array.from(peopleOf(organizationPartyId))).filter(row => !closed(row))
        const held = heldIn(
            accounts.map(row => row.userId),
            permission,
            organizationPartyId
        )
        return accounts.filter(row => held.includes(row.userId))
    }
    const groupIds = Array.from(find("moqui.security.UserGroupPermission", {userPermissionId: permission}).list())
        .filter(row => lib.active(row))
        .map(row => row.userGroupId)
    if (!groupIds.length) return []
    const userIds = Array.from(find("moqui.security.UserGroupMember").condition("userGroupId", "in", groupIds).list())
        .filter(row => lib.active(row))
        .map(row => row.userId)
    const accounts = accountsBy("userId", ids(userIds)).filter(row => row.partyId && row.disabled !== "Y")
    const people = peopleOf(
        organizationPartyId,
        accounts.map(row => row.partyId)
    )
    return accounts.filter(row => people.has(row.partyId))
}
const unavailable = (kind, id) => denied("RECORD_UNAVAILABLE", kind + " " + (id || "") + " is not available")

// ===== record organizations =====
// A facility's organization: its owner, else the nearest owning ancestor's; null for a missing facility or one no ancestor owns.
function facilityOrganization(facilityId) {
    const seen = new Set()
    let id = facilityId
    for (let depth = 0; id && !seen.has(id) && depth < facilityDepth; depth++) {
        seen.add(id)
        const facility = one("mantle.facility.Facility", {facilityId: id})
        if (!facility) return null
        if (facility.ownerPartyId) return facility.ownerPartyId
        id = facility.parentFacilityId
    }
    return null
}
const isInternal = partyId => !!partyId && !!one("mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"})
// An asset's organization: its internal owner, else the organization of the facility that holds it.
function assetOrganization(assetId) {
    const asset = assetId ? one("mantle.product.asset.Asset", {assetId}) : null
    if (!asset) return null
    if (isInternal(asset.ownerPartyId)) return asset.ownerPartyId
    return asset.facilityId ? facilityOrganization(asset.facilityId) : null
}
// The root of a work effort (itself when it has none), or null when it does not exist.
function rootOf(workEffortId) {
    const workEffort = workEffortId ? one("mantle.work.effort.WorkEffort", {workEffortId}) : null
    if (!workEffort) return null
    const rootId = workEffort.rootWorkEffortId || workEffort.workEffortId
    return rootId === workEffort.workEffortId ? workEffort : one("mantle.work.effort.WorkEffort", {workEffortId: rootId})
}
// The service organization recorded on the root.
function rootOrganization(workEffortId) {
    const root = rootOf(workEffortId)
    if (!root) return null
    return root.organizationPartyId || null
}

// ===== assignment =====
function assignedTo(workEffortIds, partyId) {
    const ids = workEffortIds.filter(Boolean)
    if (!partyId || !ids.length) return false
    const query = find("mantle.work.effort.WorkEffortParty")
        .condition("workEffortId", "in", ids)
        .condition("partyId", partyId)
        .conditionDate("fromDate", "thruDate", ec.user.nowTimestamp)
    // who comes from outside to do a household's repair is named on it, and no more (HouseholdRepairs.js); they are all of one root
    if (households.isHousehold(one("mantle.work.effort.WorkEffort", {workEffortId: ids[0]})?.organizationPartyId))
        query.condition(ec.entity.conditionFactory.makeCondition("roleTypeId", "not-equals", "Contractor", true))
    return query.count() > 0
}
// The caller's assignment to a work effort: to its root (root), or to the step itself or its root (step).
function assignment(userScope, workEffortId) {
    const workEffort = workEffortId ? one("mantle.work.effort.WorkEffort", {workEffortId}) : null
    if (!workEffort) return {root: false, step: false}
    const rootId = workEffort.rootWorkEffortId || workEffort.workEffortId
    const root = assignedTo([rootId], userScope.partyId)
    return {root, step: root || (rootId !== workEffort.workEffortId && assignedTo([workEffort.workEffortId], userScope.partyId))}
}

// ===== work to take =====
const openStatuses = ["WeInPlanning", "WeApproved", "WeInProgress", "WeOnHold"]
// Of some work orders (all of the caller's organizations when none are given), those a technician may take, by id: open, of
// their organizations, with no technician now, and, where a team has the work, of a team they are a member of now.
// workEffortIds: the roots asked about, or null.
const freeLimit = 2000
function freeWork(userScope, workEffortIds = null) {
    if (!userScope.capabilities.execute || !userScope.partyId || workEffortIds?.length === 0) return []
    // in a household who does not see all repairs sees what somebody gave them, and nothing that waits for anybody
    if (households.mode() && !userScope.capabilities.view) return []
    const orders = ofScope(
        userScope,
        find("mantle.work.maintenance.MaintenanceWorkOrderDetail").condition("statusId", "in", openStatuses)
    )
    if (workEffortIds) orders.condition("workEffortId", "in", workEffortIds)
    const open = Array.from(orders.selectField("workEffortId").orderBy("workEffortId").limit(freeLimit).list()).map(
        row => row.workEffortId
    )
    if (!open.length) return []
    const now = ec.user.nowTimestamp
    const parties = Array.from(
        find("mantle.work.effort.WorkEffortParty")
            .condition("workEffortId", "in", open)
            .condition("roleTypeId", "in", ["Assignee", "OrgTeam"])
            .conditionDate("fromDate", "thruDate", now)
            .condition(ec.entity.conditionFactory.makeCondition("statusId", "not-in", ["WeptDeclined", "WeptUnassigned"], true))
            .selectField("workEffortId,partyId,roleTypeId")
            .list()
    )
    const taken = new Set(parties.filter(row => row.roleTypeId === "Assignee").map(row => row.workEffortId))
    const teams = parties.filter(row => row.roleTypeId === "OrgTeam" && !taken.has(row.workEffortId))
    const own = new Set(
        teams.length
            ? Array.from(
                  find("mantle.party.PartyRelationship", {
                      fromPartyId: userScope.partyId,
                      relationshipTypeEnumId: "PrtMember",
                      toRoleTypeId: "OrgTeam"
                  })
                      .condition("toPartyId", "in", ids(teams.map(row => row.partyId)))
                      .conditionDate("fromDate", "thruDate", now)
                      .selectField("toPartyId")
                      .list()
              ).map(row => row.toPartyId)
            : []
    )
    const others = new Set(teams.filter(row => !own.has(row.partyId)).map(row => row.workEffortId))
    return open.filter(workEffortId => !taken.has(workEffortId) && !others.has(workEffortId))
}

// ===== record checks =====
// Each refuses a missing record and one outside the scope alike, and answers the record's organization.
function requireFacility(userScope, facilityId) {
    if (!userScope.capabilities.resourceRead) denied("PERMISSION_DENIED", "Maintenance resource view is required")
    const organizationPartyId = facilityOrganization(facilityId)
    if (!covers(userScope, organizationPartyId)) unavailable("Facility", facilityId)
    return {facilityId, organizationPartyId}
}
function requireAsset(userScope, assetId) {
    if (!userScope.capabilities.resourceRead) denied("PERMISSION_DENIED", "Maintenance resource view is required")
    const organizationPartyId = assetOrganization(assetId)
    if (!covers(userScope, organizationPartyId)) unavailable("Asset", assetId)
    return {assetId, organizationPartyId}
}
// A work effort the caller may read: a root or step of their service organizations with MAINTENANCE_VIEW, or one assigned to
// them with MAINTENANCE_ASSIGNED_VIEW or there for them to take (NOT_ASSIGNED when it is in scope but neither).
function requireWork(userScope, workEffortId) {
    if (!userScope.capabilities.workRead) denied("PERMISSION_DENIED", "Maintenance work view is required")
    const organizationPartyId = rootOrganization(workEffortId)
    if (!covers(userScope, organizationPartyId)) unavailable("Work", workEffortId)
    const rootWorkEffortId = rootOf(workEffortId).workEffortId
    if (
        !userScope.capabilities.view &&
        !assignment(userScope, workEffortId).step &&
        !freeWork(userScope, [rootWorkEffortId]).length
    )
        denied("NOT_ASSIGNED", "Work " + workEffortId + " is not assigned to you")
    return {workEffortId, rootWorkEffortId, organizationPartyId}
}
// Whether a work effort is managed maintenance work the caller may not reach outside Maintenance (impl-maintenance F69; the
// record check of get#RecordLinkInfo and search#Universal, in every app): its root has a MaintenanceWorkOrder row and the caller
// is neither a current party of the root or of the work effort itself nor admitted by requireWork. An organization role alone
// does not open it. Ordinary work, and a missing work effort, answer false (their own rules apply).
const workHidden = (workEffortId, partyId) => hiddenWork([workEffortId], partyId).length > 0
// The same of a list: the ids of those work efforts, with one read of the work and one of the work orders for all of them
function hiddenWork(workEffortIds, partyId) {
    const asked = ids(workEffortIds)
    if (!asked.length || !ec.entity.isEntityDefined("mantle.work.maintenance.MaintenanceWorkOrder")) return []
    const rows = Array.from(find("mantle.work.effort.WorkEffort").condition("workEffortId", "in", asked).list())
    const rootId = row => row.rootWorkEffortId || row.workEffortId
    const roots = ids(rows.map(rootId))
    if (!roots.length) return []
    const orders = find("mantle.work.maintenance.MaintenanceWorkOrder").condition("workEffortId", "in", roots).selectField("workEffortId")
    const managed = new Set(Array.from(orders.list(), row => row.workEffortId))
    const reached = row => {
        if (assignedTo(ids([rootId(row), row.workEffortId]), partyId)) return true
        try {
            requireWork(scope(), row.workEffortId)
            return true
        } catch (error) {
            return false
        }
    }
    return rows.filter(row => managed.has(rootId(row)) && !reached(row)).map(row => row.workEffortId)
}
// Whether a reported maintenance problem is hidden from the caller outside Maintenance (impl-maintenance P4 review; design §3
// Requests "States": a reporter sees their own request, not other reports; §1.1 own-request view is its own permission; the record
// check of get#RecordLinkInfo and search#Universal, in every app): a Request of type RqtMaintenance that Maintenance's intake made
// (a report or a mail; no AssetMaintenance of Manufacturing's is linked to it) is reached by its filer, a current party of it in
// person (its Reporter, Assignee or a Watcher), a maintenance planner, supervisor or reader of its organization, or one Maintenance
// admits to its work order (workHidden); its organization's other members do not reach it through its organization or its
// facility. Manufacturing's production request (an AssetMaintenance linked, ProductionDowntime.js requestMaintenance) keeps its
// owner's rule, and any other request, or a missing one, answers false (their own rules apply).
function requestHidden(request, partyId) {
    if (!request || request.requestTypeEnumId !== "RqtMaintenance") return false
    // a household's by its own rule, which also who reported it has to meet: without Home & Auto they read none of it
    if (households.isHousehold(request.organizationPartyId))
        return !ec.resource
            .script("component://mr-mantle/service/mantle/work/HouseholdRepairs.js")
            .sees({requestId: request.requestId})
    if (partyId && request.filedByPartyId === partyId) return false
    const requestId = request.requestId
    const now = ec.user.nowTimestamp
    if (
        find("mantle.request.RequestRecord", {requestId, recordEntityName: "mantle.product.maintenance.AssetMaintenance"}).count() >
        0
    )
        return false
    if (partyId && find("mantle.request.RequestParty", {requestId, partyId}).conditionDate("fromDate", "thruDate", now).count() > 0)
        return false
    const userScope = scope()
    const caps = userScope.capabilities
    if (caps.plan || caps.supervise || caps.view) {
        if (covers(userScope, request.organizationPartyId)) return false
    }
    const workIds = Array.from(find("mantle.request.RequestWorkEffort", {requestId}).list()).map(row => row.workEffortId)
    const managed = workIds.length
        ? Array.from(find("mantle.work.maintenance.MaintenanceWorkOrder").condition("workEffortId", "in", workIds).list()).map(
              row => row.workEffortId
          )
        : []
    return !managed.some(workEffortId => !workHidden(workEffortId, partyId))
}
const ids = list => Array.from(new Set(list.filter(Boolean)))
// A work order's status in Maintenance's words, sentence case as its filter, chips, board cards and history say them (the shared
// WorkEffort descriptions, In Planning and On Hold, are Projects' and Marble's), localized as the descriptions are; any other
// status (an asset's, an asset maintenance's) is its description. workStatusLabels(): the localized words by status, the work
// order board's column-labels (a ${} column-labels map is taken as given, not localized).
const workStatusTexts = {
    WeInPlanning: "In planning",
    WeApproved: "Approved",
    WeInProgress: "In progress",
    WeOnHold: "On hold",
    WeInReview: "In review",
    WeInTesting: "In testing",
    WeComplete: "Complete",
    WeClosed: "Closed",
    WeCancelled: "Cancelled"
}
const workStatusText = statusId =>
    !statusId
        ? ""
        : workStatusTexts[statusId]
          ? ec.l10n.localize(workStatusTexts[statusId])
          : one("moqui.basic.StatusItem", {statusId})?.description || statusId
// Of the projects given (ids), those the user sees, as Projects has it (WorkAccess.js). Maintenance is charged to a project by who
// sees it, and names it to them alone; to another it is its id.
const seenProjects = projectIds =>
    ec.resource.script("component://mr-mantle/service/mantle/work/WorkAccess.js").seenByUser(projectIds.filter(id => id))
const projectName = projectId =>
    (seenProjects([projectId]).size && one("mantle.work.effort.WorkEffort", {workEffortId: projectId})?.workEffortName) || projectId || ""
const workStatusLabels = () =>
    Object.fromEntries(Object.entries(workStatusTexts).map(([statusId, text]) => [statusId, ec.l10n.localize(text)]))

;({
    permissions,
    reads,
    capabilities,
    scope,
    ownOrganizations,
    requesterOrganizations,
    covers,
    ofScope,
    requireCapability,
    requireOrganization,
    peopleOf,
    requireMember,
    assigneesOf,
    requireAssignee,
    holders,
    facilityOrganization,
    assetOrganization,
    rootOf,
    rootOrganization,
    assignment,
    freeWork,
    requireFacility,
    requireAsset,
    requireWork,
    workHidden,
    hiddenWork,
    requestHidden,
    seenProjects,
    projectName,
    denied,
    workStatusText,
    workStatusTexts,
    workStatusLabels,
    reasonCode: lib.reasonCode
})
