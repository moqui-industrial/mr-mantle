// The same rule for a Request find and a named request. A null organization is intake, not shared data.
// Read the caller's current roles each time: a new request, a queue reassignment or a change of organization
// in the same transaction must take effect. These inputs to authorization cannot themselves depend on the find.
const base = "component://mr-mantle/service/mantle/"
const access = ec.resource.script(base + "Access.js")
const {find} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const current = query => query.conditionDate("fromDate", "thruDate", ec.user.nowTimestamp)
const ids = (query, field) => Array.from(query.useCache(false).selectField(field).distinct(true).list(), row => row[field])

const intakeAreas = {
    PROJECTS: ["RqtBugFix", "RqtNewFeature", "RqtProposal"],
    CUSTOMER_SERVICE: ["RqtSupport", "RqtContact", "RqtPrivacy", "RqtInformation", "RqtWarranty", "RqtOrderChange"],
    WAREHOUSE: ["RqtInventory"],
    MAINTENANCE: ["RqtMaintenance"],
    PURCHASING: ["RqtPurchase", "RqtPurchaseRfq"],
    SALES: ["RqtQuote"]
}

function triageTypes(orgIds) {
    const policy = ec.resource.script(base + "work/ProjectPolicy.js")
    const orgs = policy.execute("organizationsWith", {settingTypeId: "ProjIntake", organizationPartyIdList: orgIds})
    const types = new Set()
    for (const organizationPartyId of orgs.organizationPartyIdList) {
        const settings = ec.service.sync().name("mantle.request.RequestServices.get#IntakeSettings")
            .parameters({organizationPartyId}).disableAuthz().call()?.settings
        for (const type of settings?.triagedTypes || [])
            if (!["RqtHrCase", "RqtPurchaseRfq", "RqtQuote", "RqtMaintenance"].includes(type)) types.add(type)
    }
    return Array.from(types)
}

function rules(orgIds, row = null) {
    // In a find, build the nested EntityFilter map. For a service's one row, evaluate the same comparisons.
    const any = (...parts) => row ? parts.some(Boolean) : {_join: "or", _list: parts}
    const all = (...parts) => row ? parts.every(Boolean) : {_join: "and", _list: parts}
    const eq = (field, value) => {
        if (!row) return {[field]: value}
        return Array.isArray(value) ? value.includes(row[field]) : (row[field] ?? null) === value
    }
    const except = (field, values) => row ? !values.includes(row[field])
        : any(eq(field, null), {_comp: "not-in", [field]: values})
    const id = values => eq("requestId", values)
    const type = values => eq("requestTypeEnumId", values)
    const org = values => eq("organizationPartyId", values)
    const queue = values => eq("requestCategoryId", values)
    const project = values => eq("rootWorkEffortId", values)
    if (!ec.user.userId) return id([])

    const me = ec.user.userAccount?.partyId
    const participants = me ? [me].concat(orgIds || []) : []
    const partyRequests = participants.length ? ids(current(find("mantle.request.RequestParty"))
        .condition("partyId", "in", participants).condition("roleTypeId", "not-equals", "OrgInternal"), "requestId") : []
    const involved = any(eq("filedByPartyId", me ? [me] : []), id(partyRequests))
    const teams = me ? ids(current(find("mantle.party.PartyRelationship"))
        .condition({fromPartyId: me, relationshipTypeEnumId: "PrtServiceTeam"}), "toPartyId") : []
    const queueAccess = ec.resource.script(base + "request/QueueAccess.js")
    const manager = access.has("SUPPORT_CASE_MANAGE") || access.has("SUPPORT_POLICY_EDIT")
    const blocked = [], teamOnly = [], service = [], mine = []
    for (const item of queueAccess.currentQueues()) {
        service.push(item.requestCategoryId)
        const owner = teams.includes(item.responsibleTeamPartyId) &&
            find("mantle.request.RequestCategory").useCache(false).condition("requestCategoryId", item.requestCategoryId).one()?.ownerPartyId
        if (queueAccess.ownsTeam(item, owner)) mine.push(item.requestCategoryId)
        else if (!queueAccess.visible(item, false, manager)) {
            if (queueAccess.visible(item, false, manager, true)) teamOnly.push(item.requestCategoryId)
            else blocked.push(item.requestCategoryId)
        }
    }
    const projects = ec.service.sync().name("mantle.work.ProjectServices.get#VisibleProjectInfo").disableAuthz().call()
    const visible = projects?.allProjects ? (row ? !!row.rootWorkEffortId : {_comp: "is-not-null", rootWorkEffortId: null})
        : project(Array.from(projects?.visibleProjectIds || []))
    const related = any(visible, involved)
    const intake = []
    for (const [area, types] of Object.entries(intakeAreas))
        if (access.areaAdmin(area)) intake.push(...types)
    const triage = [type(triageTypes(projects?.allProjects ? null : Array.from(projects?.orgIds || [])))]
    if (service.length) triage.push(except("requestCategoryId", service))
    const unassigned = all(org(null), any(related, queue(mine), all(project(null), any(type(intake), all(...triage)))))

    // A personal project role may span organizations. Assignment to an organization otherwise ends intake access.
    const assigned = orgIds == null ? (row ? !!row.organizationPartyId : {_comp: "is-not-null", organizationPartyId: null})
        : org(Array.from(orgIds))
    const member = project(Array.from(projects?.memberProjectIds || []))
    // Maintenance reports follow the filer and personal participants even across a service organization.
    // A role held only by one of the user's organizations never substitutes for personal involvement.
    const reports = all(type("RqtMaintenance"), any(eq("filedByPartyId", me ? [me] : []),
        id(me ? ids(current(find("mantle.request.RequestParty")).condition("partyId", me), "requestId") : [])))
    const ordinary = [except("requestTypeEnumId", ["RqtHrCase", "RqtQuote"]),
        any(all(assigned, any(project(null), related)), member, reports, unassigned)]
    if (blocked.length) ordinary.push(except("requestCategoryId", blocked))
    if (teamOnly.length) {
        const myCases = me ? ids(current(find("mantle.request.RequestParty"))
            .condition({partyId: me, roleTypeId: "Assignee"}), "requestId") : []
        ordinary.push(any(except("requestCategoryId", teamOnly), id(myCases)))
    }

    // Only the filer's and handlers' current roles open a confidential case, even for an administrator.
    const people = ec.resource.script(base + "request/PeopleCases.js")
    const hidden = new Set(people.hiddenRequestIds(partyRequests))
    const hr = all(type("RqtHrCase"), id(partyRequests.filter(requestId => !hidden.has(requestId))))
    const sales = ec.resource.script(base + "sales/SalesAccess.js")
    const salesScope = sales.scope()
    const quotes = [type("RqtQuote"), assigned]
    if (!salesScope.capabilities.anyRead) quotes.push(id([]))
    else {
        const assignedIds = sales.assignedQuoteRequestIds(salesScope)
        if (assignedIds != null) quotes.push(id(assignedIds))
        if (salesScope.organizationPartyIds != null) quotes.push(org(salesScope.organizationPartyIds))
    }
    return any(all(...ordinary), hr, all(...quotes))
}

function filterMap(orgIds) {
    return rules(Array.from(orgIds))
}
// What the filter's user may create besides (the filter's write map), since the filter goes by the people a request has and
// a new one has none yet: a confidential case the user files, which names no organization, and a request for a quote that a
// seller files for an organization of theirs.
function writeMap(orgIds) {
    const me = ec.user.userAccount?.partyId
    if (!me) return {requestId: []}
    const filed = [{requestTypeEnumId: "RqtHrCase", filedByPartyId: me, organizationPartyId: null}]
    const user = ec.resource.script(base + "sales/SalesAccess.js").scope()
    if (user.capabilities.anyRead && user.capabilities.quoteEdit)
        filed.push({requestTypeEnumId: "RqtQuote", filedByPartyId: me, organizationPartyId: Array.from(orgIds)
            .filter(id => user.organizationPartyIds == null || user.organizationPartyIds.includes(id))})
    return {_join: "or", _list: filed}
}
function clientMap(scope) {
    // A project client's own filing and contact rules cannot open a confidential case.
    return {_join: "and", _list: [scope, {_join: "or", _list: [
        {requestTypeEnumId: null}, {requestTypeEnumId: "RqtHrCase", _comp: "not-equals"}
    ]}]}
}
function privacyMap(activeOrgId) {
    // Only skip duplicate policy when a companion filter already calls this module's member or client rule.
    // An unrelated audience filter must never replace the privacy check.
    const filters = ec.artifactExecution.getFindFiltersForUser("mantle.request.Request") || []
    const module = "ec.resource.script('" + base + "request/RequestScope.js')."
    if (Array.from(filters).some(filter => ["filterMap", "clientMap"].some(method =>
        String(filter.filterMap || "").startsWith(module + method + "("))))
        return {}
    return rules(activeOrgId ? [activeOrgId] : null)
}
function visible(row) {
    if (!row || !ec.user.userId) return false
    const info = ec.service.sync().name("mantle.party.PartyServices.get#PartyOrganizationInfo").disableAuthz().call()
    if (!info) return false
    const area = Object.keys(intakeAreas).find(key => intakeAreas[key].includes(row.requestTypeEnumId))
    const orgIds = area && access.areaAdmin(area) ? (info.activeOrgId ? [info.activeOrgId] : null) : Array.from(info.filterOrgIds || [])
    if (row.requestTypeEnumId === "RqtMaintenance" && ec.resource.script(base + "work/MaintenanceAccess.js")
        .requestHidden(row, ec.user.userAccount?.partyId)) return false
    return rules(orgIds, row)
}
// Whether Projects triages a request of no project: its organization (one of the user's; any of them for a request of none)
// triages its type there, and it is in no service queue. ironstone.projects' list of requests asks the same in its find.
function projectsTriage(row) {
    const projects = ec.service.sync().name("mantle.work.ProjectServices.get#VisibleProjectInfo").disableAuthz().call()
    const mine = projects?.allProjects ? null : Array.from(projects?.orgIds || [])
    const {organizationPartyId} = row
    if (organizationPartyId && mine && !mine.includes(organizationPartyId)) return false
    if (!triageTypes(organizationPartyId ? [organizationPartyId] : mine).includes(row.requestTypeEnumId)) return false
    const queues = ec.resource.script(base + "request/QueueAccess.js").currentQueues()
    return !Array.from(queues).some(queue => queue.requestCategoryId === row.requestCategoryId)
}
;({filterMap, writeMap, clientMap, privacyMap, visible, projectsTriage})
