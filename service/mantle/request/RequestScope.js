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

// A request in the project of a repository's confidential issues is its Owners', as those issues' tasks are, while there is such an issue
// (work/WorkScope.js issueProjects), whatever else would show it. One who sees no project at all still finds what they filed or
// have a part in there, but where such a task is given to them. A map asks the database whether there is an issue, of a request in such
// a project alone, and does not go by it itself: it would change as an issue is made (work/WorkScope.js notHidden).
const REPOSITORY = "mantle.smithy.SmithyRepository"
const ISSUE = "mantle.smithy.SmithyIssue"
const withoutIssue = {_exists: REPOSITORY, _on: {rootWorkEffortId: "confidentialWorkEffortId"}, _not: true,
    _where: {_exists: ISSUE, _on: {repositoryId: "repositoryId"}, _where: {confidential: "Y"}}}
function ownersOnlyProjects(projects) {
    // a client contact, and one of no party, find requests by other rules
    if (!projects?.userPartyId || projects.isClient) return []
    const hidden = ec.resource.script(base + "work/WorkScope.js").issueProjects()?.hidden || []
    if (!hidden.length || projects.allProjects || projects.visibleProjectIds?.length) return hidden
    const given = Array.from(projects.restrictedItemIds || [])
    const repositoryIds = given.length ? ids(find(ISSUE, {confidential: "Y"}).condition("workEffortId", "in", given), "repositoryId") : []
    if (!repositoryIds.length) return []
    const theirs = ids(find(REPOSITORY).condition("repositoryId", "in", repositoryIds), "confidentialWorkEffortId")
    return hidden.filter(id => theirs.includes(id))
}
// Those of the projects that have an issue, for one request and for a script's own find
function withIssue(projectIds) {
    if (!projectIds.length) return []
    const repos = Array.from(find(REPOSITORY).useCache(false).condition("confidentialWorkEffortId", "in", projectIds)
        .selectField("repositoryId,confidentialWorkEffortId").list())
    const having = ids(find(ISSUE, {confidential: "Y"}).condition("repositoryId", "in", repos.map(repo => repo.repositoryId)), "repositoryId")
    return repos.filter(repo => having.includes(repo.repositoryId)).map(repo => repo.confidentialWorkEffortId)
}

// A person's requests grow for as long as they work: which of them have a part of a party is asked of the database with the
// find, never read as a list of ids. Only a script's own find has no such condition, and takes the ids of its one type.
// anyProjectType: that type, for one whose work with a request of their organizations does not ask that they are on its project.
function rules(orgIds, row = null, anyProjectType = null) {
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
    const partQuery = (entityName, partyIds, role) => {
        const query = current(find(entityName)).useCache(false).condition("partyId", "in", partyIds)
        return role ? query.condition(conditionOf(role)) : query
    }
    // the requests with a current part of one of the parties, in the role a map gives
    const part = (partyIds, role = null) => {
        if (!partyIds.length) return id([])
        if (row) return partQuery("mantle.request.RequestParty", partyIds, role).condition("requestId", row.requestId).count() > 0
        if (anyProjectType)
            return id(ids(partQuery("mantle.request.RequestAndParty", partyIds, role).condition("requestTypeEnumId", anyProjectType), "requestId"))
        const now = ec.user.nowTimestamp
        const held = [{partyId: partyIds}, any({fromDate: null}, {fromDate: now, _comp: "less-equals"}),
            any({thruDate: null}, {thruDate: now, _comp: "greater"})]
        return {_exists: "mantle.request.RequestParty", _on: {requestId: "requestId"}, _where: all(...held, ...(role ? [role] : []))}
    }

    const me = ec.user.userAccount?.partyId
    const participants = me ? [me].concat(orgIds || []) : []
    const outside = {roleTypeId: "OrgInternal", _comp: "not-equals"}
    const involved = any(eq("filedByPartyId", me ? [me] : []), part(participants, outside))
    const teams = me ? ids(current(find("mantle.party.PartyRelationship"))
        .condition({fromPartyId: me, relationshipTypeEnumId: "PrtServiceTeam"}), "toPartyId") : []
    const queueAccess = ec.resource.script(base + "request/QueueAccess.js")
    const manager = access.has("SUPPORT_CASE_MANAGE") || access.has("SUPPORT_POLICY_EDIT")
    const blocked = [], teamOnly = [], service = [], mine = []
    const queues = queueAccess.currentQueues()
    for (const item of queues) {
        service.push(item.requestCategoryId)
        const owner = teams.includes(item.responsibleTeamPartyId) &&
            find("mantle.request.RequestCategory").useCache(false).condition("requestCategoryId", item.requestCategoryId).one()?.ownerPartyId
        if (queueAccess.ownsTeam(item, owner)) mine.push(item.requestCategoryId)
        else if (!queueAccess.visible(item, false, manager)) {
            if (queueAccess.visible(item, false, manager, true)) teamOnly.push(item.requestCategoryId)
            else blocked.push(item.requestCategoryId)
        }
    }
    // a restricted queue that has ended: its requests are their assignee's alone
    for (const {requestCategoryId, queue: current} of queueAccess.restrictedQueues(queues))
        if (!current) {
            service.push(requestCategoryId)
            teamOnly.push(requestCategoryId)
        }
    const projects = ec.service.sync().name("mantle.work.ProjectServices.get#VisibleProjectInfo").parameters({forFilter: true})
        .disableAuthz().call()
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
        part(me ? [me] : [])))
    const ordinary = [except("requestTypeEnumId", ["RqtHrCase", "RqtQuote"]),
        any(anyProjectType ? assigned : all(assigned, any(project(null), related)), member, reports, unassigned)]
    const ownersOnly = ownersOnlyProjects(projects).filter(id => !row || id === row.rootWorkEffortId)
    if (ownersOnly.length)
        ordinary.push(row || anyProjectType ? except("rootWorkEffortId", withIssue(ownersOnly))
            : any(except("rootWorkEffortId", ownersOnly), withoutIssue))
    if (blocked.length) ordinary.push(except("requestCategoryId", blocked))
    if (teamOnly.length)
        ordinary.push(any(except("requestCategoryId", teamOnly), part(me ? [me] : [], {roleTypeId: "Assignee"})))

    // Only the filer's and handlers' current roles open a confidential case, even for an administrator.
    const people = ec.resource.script(base + "request/PeopleCases.js")
    const cases = !participants.length || (row && row.requestTypeEnumId !== people.CASE_TYPE) ? []
        : ids(partQuery("mantle.request.RequestAndParty", participants, outside)
            .condition({requestTypeEnumId: people.CASE_TYPE, ...(row ? {requestId: row.requestId} : {})}), "requestId")
    const hidden = new Set(people.hiddenRequestIds(cases))
    const hr = all(type(people.CASE_TYPE), id(cases.filter(requestId => !hidden.has(requestId))))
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
// The organizations whose requests of a type the user finds: for the administrator of its area the active one, or every one
// (null) with none active. Undefined when the user's organizations are not known, for a caller to refuse.
function organizationsOf(requestTypeEnumId) {
    const info = ec.service.sync().name("mantle.party.PartyServices.get#PartyOrganizationInfo").disableAuthz().call()
    if (!info) return undefined
    const area = Object.keys(intakeAreas).find(key => intakeAreas[key].includes(requestTypeEnumId))
    return area && access.areaAdmin(area) ? (info.activeOrgId ? [info.activeOrgId] : null) : Array.from(info.filterOrgIds || [])
}
// A rule's map as the condition of a find. The entity filters make their own of it.
function conditionOf({_join = "and", _list = [], _comp, ...fields}) {
    const factory = ec.entity.conditionFactory
    const parts = Object.entries(fields).map(([field, value]) =>
        factory.makeCondition(field, _comp || (value === null ? "is-null" : Array.isArray(value) ? "in" : "equals"), value))
    return factory.makeCondition(parts.concat(_list.map(conditionOf)), _join)
}
// The rule for the requests of a type whatever project they are for, for a find without the user's filters. The caller checks
// that the user's work with the type does not ask for the project (Purchasing's buyers and approvers).
function anyProjectCondition(requestTypeEnumId) {
    const orgIds = organizationsOf(requestTypeEnumId)
    return conditionOf(orgIds === undefined ? {requestId: []} : rules(orgIds, null, requestTypeEnumId))
}
function visible(row) {
    if (!row || !ec.user.userId) return false
    const orgIds = organizationsOf(row.requestTypeEnumId)
    if (orgIds === undefined) return false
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
    return !ec.resource.script(base + "request/QueueAccess.js").serviceQueueIds().includes(row.requestCategoryId)
}
;({filterMap, writeMap, clientMap, privacyMap, anyProjectCondition, visible, projectsTriage})
