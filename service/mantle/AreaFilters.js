// Row conditions for grants specific to one application area. Read the current roles for each decision, including
// a change in this transaction. These policy inputs must not be filtered recursively by the find they authorize.
const base = "component://mr-mantle/service/mantle/"
const access = ec.resource.script(base + "Access.js")
const {find} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const current = query => query.conditionDate("fromDate", "thruDate", ec.user.nowTimestamp)
const ids = (query, field) => Array.from(query.useCache(false).selectField(field).distinct(true).list(), row => row[field])
const any = (...parts) => ({_join: "or", _list: parts})
const all = (...parts) => ({_join: "and", _list: parts})
const except = (field, values) => any({[field]: null}, {[field]: values, _comp: "not-in"})
const scope = (entity, organizations) => organizations == null ? find(entity) : find(entity).condition("organizationPartyId", "in", organizations)

function sales(kind) {
    const rules = ec.resource.script(base + "sales/SalesAccess.js")
    const user = rules.scope()
    const caps = user.capabilities
    if (!caps.anyRead) return {[kind === "forecast" ? "internalPartyId" : kind === "opportunity" ? "salesOpportunityId" : "orderId"]: []}
    // The organization's own grant still bounds the rows of a team reader.
    if (caps.teamRead) return {}
    if (kind === "opportunity") return {salesOpportunityId: rules.assignedOpportunityIds(user)}
    if (kind === "forecast") {
        const teams = rules.managedTeams(user.partyId)
        return {internalPartyId: [user.partyId, ...teams, ...teams.flatMap(team => rules.teamMemberIds(team))].filter(Boolean)}
    }
    // Orders and quotes have the same assignments. Preserve the source of an approval, an order the user
    // decided or may change, current quote templates and managed recurrences. These exceptions grant no edit.
    const orders = () => scope("mantle.order.OrderHeader", user.organizationPartyIds)
    const allowed = rules.assignedOrderIds(user)
    const approver = rules.orderApprover(user)
    if (approver || caps.orderChange) {
        const statuses = caps.orderChange ? rules.changeStatuses : ["OrderPlaced", "OrderHold"]
        // A pending purchase order, template or unplaced quote is not a sales order. As in orderOf,
        // the seller must be the seller of every part.
        const cf = ec.entity.conditionFactory
        const decided = approver ? rules.decidedOrderIds() : []
        const pending = cf.makeCondition("statusId", "in", statuses)
        // One row per part with only the columns the rule reads: a busy organization has thousands of open orders, and
        // every checked find of an order asks this.
        const candidates = find("mantle.order.OrderHeaderAndPart").condition(decided.length ?
            cf.makeCondition(pending, "or", cf.makeCondition("orderId", "in", decided)) : pending)
        if (user.organizationPartyIds != null) candidates.condition("orhdOrganizationPartyId", "in", user.organizationPartyIds)
        for (const field of ["orderId", "orderPartSeqId", "orhdOrganizationPartyId", "statusId", "orderPurposeEnumId", "placedDate",
                "vendorPartyId", "customerPartyId"]) candidates.selectField(field)
        const valid = new Map()
        for (const row of candidates.orderBy("orderId,orderPartSeqId").list()) {
            const organizationPartyId = row.orhdOrganizationPartyId
            valid.set(row.orderId, valid.has(row.orderId) ? valid.get(row.orderId) && row.vendorPartyId === organizationPartyId :
                rules.isSalesOrder({organizationPartyId, statusId: row.statusId, orderPurposeEnumId: row.orderPurposeEnumId,
                    placedDate: row.placedDate}, row))
        }
        for (const [id, matches] of valid) if (matches) allowed.push(id)
    }
    if (caps.approve) {
        const asked = ids(find("mantle.approval.Approval")
            .condition({recordEntityName: "mantle.order.OrderHeader", approvalKindEnumId: "SapQuote"}), "recordId")
        for (const id of asked) if (rules.quoteOf(user, id)) allowed.push(id)
    }
    for (const row of orders().condition("orderPurposeEnumId", rules.templatePurpose).selectField("orderId").list())
        if (rules.templateOf(user, row.orderId)) allowed.push(row.orderId)
    if (rules.recurrenceReader(user))
        for (const row of scope("mantle.order.OrderHeaderAndRecurrence", user.organizationPartyIds).selectField("orderId").list())
            if (rules.recurrenceOf(user, row.orderId)) allowed.push(row.orderId)
    // While a keeper copies a checked source, line totals are calculated and the recurrence row is written before
    // the new base has that row. Admit just this base while it is made, never the keeper's other orders.
    const {salesRecurringSourceId, salesRecurringBaseId} = ec.context.sharedMap
    if (caps.recurrenceManage && salesRecurringSourceId && salesRecurringBaseId &&
            orders().condition({orderId: salesRecurringBaseId, parentOrderId: salesRecurringSourceId,
                orderPurposeEnumId: rules.recurringPurpose}).count()) allowed.push(salesRecurringBaseId)
    // An absent optional order has no id. It must not remove its parent from a summary.
    return any({orderId: null}, {orderId: Array.from(new Set(allowed))})
}

// What a seller may create, for the write maps of the filters above: a new row is in no list of assigned ids until the
// service that makes it has assigned it. An order is one the seller enters for an organization of theirs; its parts, items
// and parties are those of such an order while it is open and nobody is assigned to it, so the seller joins no order of
// a colleague by them. An opportunity is one for an organization of theirs.
function salesNew(kind) {
    const rules = ec.resource.script(base + "sales/SalesAccess.js")
    const user = rules.scope()
    const caps = user.capabilities
    const id = kind === "opportunity" ? "salesOpportunityId" : "orderId"
    const may = kind === "opportunity" ? caps.opportunityEdit : caps.quoteEdit || caps.orderEdit
    if (!caps.anyRead || !may || !user.partyId) return {[id]: []}
    const organization = user.organizationPartyIds == null ? {_comp: "is-not-null", organizationPartyId: null}
        : {organizationPartyId: user.organizationPartyIds}
    if (kind === "opportunity") return organization
    if (kind === "order") return all(organization, {enteredByPartyId: user.partyId})
    const entered = ids(scope("mantle.order.OrderHeader", user.organizationPartyIds)
        .condition({enteredByPartyId: user.partyId, statusId: "OrderOpen"}), "orderId")
    if (!entered.length) return {orderId: []}
    const assigned = new Set(ids(find("mantle.order.OrderPartParty").condition("orderId", "in", entered)
        .condition("roleTypeId", "in", [rules.quoteRoles.owner, rules.quoteRoles.team]), "orderId"))
    return all(organization, {orderId: entered.filter(orderId => !assigned.has(orderId))})
}

const maintenance = () => ec.resource.script(base + "work/MaintenanceAccess.js").scope()
function assignedWork(partyId) {
    return partyId ? ids(current(find("mantle.work.effort.WorkEffortParty").condition("partyId", partyId)), "workEffortId") : []
}
function maintenanceWork() {
    const user = maintenance()
    const caps = user.capabilities
    if (!caps.workRead) return {workEffortId: []}
    const tests = []
    if (user.organizationPartyIds != null) tests.push({organizationPartyId: user.organizationPartyIds})
    if (!caps.view) {
        // a technician's: what is assigned to them, and what has no technician and is theirs to take
        const own = assignedWork(user.partyId).concat(ec.resource.script(base + "work/MaintenanceAccess.js").freeWork(user))
        tests.push(any({workEffortId: own}, {rootWorkEffortId: own}))
    }
    return tests.length ? any({workEffortId: null}, all(...tests)) : {}
}

// A maintenance procedure is a template of an organization, not work of the list above: its author creates one, and the
// steps of one, for an organization of theirs.
function procedureNew() {
    const user = maintenance()
    if (!user.capabilities.processEdit) return {workEffortId: []}
    return all({isTemplate: "Y", purposeEnumId: "WepMaintenance"}, user.organizationPartyIds == null
        ? {_comp: "is-not-null", ownerPartyId: null} : {ownerPartyId: user.organizationPartyIds})
}

function reports() {
    const user = maintenance()
    const caps = user.capabilities
    if (caps.view || caps.plan || caps.supervise) return {}
    if (!user.partyId || !(caps.requestViewOwn || caps.assignedView)) return {requestId: []}
    if (!caps.assignedView) return {requestTypeEnumId: "RqtMaintenance", filedByPartyId: user.partyId}
    const related = ids(current(find("mantle.request.RequestParty").condition("partyId", user.partyId)), "requestId")
    const work = assignedWork(user.partyId)
    if (work.length) related.push(...ids(find("mantle.request.RequestWorkEffort").condition("workEffortId", "in", work), "requestId"))
    return all({requestTypeEnumId: "RqtMaintenance"}, any({filedByPartyId: user.partyId}, {requestId: related}))
}

function booking(kind) {
    const user = maintenance()
    const caps = user.capabilities
    const field = kind === "facility" ? "facilityId" : "assetId"
    const broad = caps.policyView || caps.policyEdit || caps.supervise
    if (broad && user.organizationPartyIds == null) return {}
    const assignments = kind === "facility" ? "mantle.facility.FacilityParty" : "mantle.product.asset.AssetPartyAssignment"
    const allowed = (caps.bookingApprove || caps.bookingViewAssigned) && user.partyId
        ? ids(current(find(assignments).condition({partyId: user.partyId, roleTypeId: "BookingApprover"})), field) : []
    if (broad) {
        const resources = ec.resource.script(base + "product/MaintenanceResources.js")
        const facilities = resources.facilityIdsOf(user.organizationPartyIds)
        if (kind === "facility") allowed.push(...facilities)
        else allowed.push(...ids(resources.equipmentFind(user, facilities), field))
    }
    return any({[field]: null}, {[field]: Array.from(new Set(allowed))})
}

const visibleProjects = () =>
    ec.service.sync().name("mantle.work.ProjectServices.get#VisibleProjectInfo").parameters({forFilter: true}).disableAuthz().call()

// Project roles can cross organizations. Keep the project rule and the extra restrictions of individual tasks
// together, so an ordinary project member cannot see a restricted task merely by seeing its parent.
function projects() {
    const info = visibleProjects()
    if (!info || !ec.user.userId || info.isClient) return {workEffortId: []}
    const work = ec.resource.script(base + "work/WorkScope.js")
    const hidden = Array.from(info.hiddenProjectIds || [])
    if (info.allProjects) return hidden.length ? work.notHidden(hidden) : {}
    const visible = Array.from(info.visibleProjectIds || [])
    const organizations = Array.from(info.orgIds || [])
    const cf = ec.entity.conditionFactory
    const inScope = cf.makeCondition("organizationPartyId", "in", organizations, true)
    const standalone = find("mantle.work.effort.WorkEffort").condition("workEffortTypeEnumId", "WetTask")
        .condition("rootWorkEffortId", "is-null", null)
        .condition(cf.makeCondition("purposeEnumId", "not-in", ["WepMaintenance", "WepProductionRun"], true))
    const me = ec.user.userAccount?.partyId
    if (!me) return {workEffortId: []}
    const involved = cf.makeCondition(cf.makeCondition("workEffortId", "in", assignedWork(me)), "or",
        cf.makeCondition("ownerPartyId", "equals", me))
    if (access.areaAdmin("PROJECTS")) standalone.condition(inScope)
    else standalone.condition(ec.user.hasPermission("PROJECT_MANAGE") ? cf.makeCondition(involved, "or",
        cf.makeCondition("organizationPartyId", "in", organizations)) : involved)
    const rows = [
        {workEffortId: visible},
        all({rootWorkEffortId: visible}, work.itemsMap(info)),
        {workEffortId: ids(standalone, "workEffortId")}
    ]
    if (ec.user.hasPermission("PROJECT_MANAGE")) {
        const templates = ids(find("mantle.work.effort.WorkEffort")
            .condition({workEffortTypeEnumId: "WetProject", isTemplate: "Y"}).condition(inScope), "workEffortId")
        rows.push({workEffortId: templates})
    }
    const allowed = hidden.length ? all(any(...rows), work.notHidden(hidden)) : any(...rows)
    return any({workEffortId: null}, allowed)
}

// What project staff may create, for the write map of projects(): new work is in none of its lists yet. As WorkAccess.js
// requireCreate and requireProjectCreate say: an item of a project the user works in, whatever its visibility, and a personal
// task; and for one who manages projects, an item of any project they see, and a project or a task of no project of an
// organization of theirs, but no maintenance work or production run, as in projects().
function projectsNew() {
    const info = visibleProjects()
    const me = ec.user.userAccount?.partyId
    if (!info || !me || info.isClient) return {workEffortId: []}
    const organizations = {organizationPartyId: Array.from(info.orgIds || [])}
    const task = {workEffortTypeEnumId: "WetTask", rootWorkEffortId: null}
    const rows = [
        {rootWorkEffortId: Array.from(new Set([...(info.memberProjectIds || []), ...(info.managedProjectIds || [])]))},
        all({...task, ownerPartyId: me}, any({organizationPartyId: null}, organizations))
    ]
    if (ec.user.hasPermission("PROJECT_MANAGE")) rows.push(
        {rootWorkEffortId: Array.from(info.visibleProjectIds || [])},
        all({workEffortTypeEnumId: "WetProject", rootWorkEffortId: null}, organizations),
        all(task, except("purposeEnumId", ["WepMaintenance", "WepProductionRun"]), organizations)
    )
    return any(...rows)
}

// ProductPrice's direction is determined by the first internal party, testing the vendor first (PricePolicy).
// A user can hold both price grants. Cost rows require separate authority regardless of direction.
function prices(list) {
    const catalog = ec.service.sync().name("mantle.product.ProductServices.get#CatalogOwnerScope").disableAuthz().call()
    const organizations = Array.from(catalog?.ownerPartyIds || [])
    const can = group => access.has(group + "VIEW") || access.has(group + "EDIT")
    const sales = can("PRICE_"), purchases = can("SUPPLIER_PRICE_")
    if (list) {
        const direction = []
        if (sales) direction.push("sales")
        if (purchases) direction.push("purchase")
        return catalog?.systemAdmin ? {} : {organizationPartyId: organizations, direction}
    }
    if (catalog?.systemAdmin) return {}
    const internal = ids(find("mantle.party.PartyRole").condition("roleTypeId", "OrgInternal"), "partyId")
    const own = internal.filter(id => organizations.includes(id))
    const vendor = any({vendorPartyId: own}, {vendorPartyId: null, customerPartyId: null})
    const buyer = all({_comp: "is-not-null", vendorPartyId: null}, {_comp: "not-in", vendorPartyId: internal}, {customerPartyId: own})
    const directions = []
    if (sales) directions.push(vendor)
    if (purchases) directions.push(buyer)
    const allowed = directions.length ? [all(any(...directions), except("priceTypeEnumId", ["PptAverage"]))] : []
    if (["PRODUCT_COST_VIEW", "PRODUCT_COST_ESTIMATE", "PRODUCT_COST_APPROVE", "ACCOUNTING_VIEW", "ACCOUNTING_GL_POST"].some(access.has))
        allowed.push(all({priceTypeEnumId: "PptAverage"}, any(vendor, buyer)))
    return allowed.length ? any(...allowed) : {productPriceId: []}
}

// Staff read a roster by employer, and managers by current report/employer pairs. A worker's own
// published shifts and issued slips remain visible even without a staff role. A reporting line never
// confers payroll access. People.scopeOf also applies the active employment assignment to each line.
function people(kind) {
    const user = ec.resource.script(base + "humanres/People.js").scopeOf()
    const caps = user.capabilities
    const shifts = kind === "shifts"
    const allowed = []
    if (shifts ? caps.hrView : caps.payrollView) allowed.push({organizationPartyId: user.organizationPartyIds})
    if (caps.self && user.partyId) allowed.push({partyId: user.partyId, statusId: shifts ? "ShsPublished" : "PssIssued"})
    if (shifts && caps.team)
        for (const [partyId, organizations] of Object.entries(user.reportLines))
            if (organizations.length) allowed.push({partyId, organizationPartyId: organizations})
    return allowed.length ? any(...allowed) : {partyId: []}
}
;({sales, salesNew, maintenanceWork, procedureNew, reports, booking, projects, projectsNew, prices, people})
