// Membership, assignments and later changes at a facility never transfer an existing record.
const {find, one, call, denied, personCall} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const WORK = "mantle.work.effort.WorkEffort"
const REQUEST = "mantle.request.Request"
const REQUIREMENT = "mantle.request.requirement.Requirement"
const ADOPT_EVENT = "adoptRegistrationEvent"
const TASK_ORGANIZATION = "WorkTaskOrganization"
const internal = id =>
    id && id !== "_NA_" && one("mantle.party.PartyRole", {partyId: id, roleTypeId: "OrgInternal"}) ? id : null
function facilityOwner(facilityId) {
    if (!facilityId) return null
    const access = ec.resource.script("component://mr-mantle/service/mantle/facility/FacilityScope.js")
    return internal(access.facilityOrganization(facilityId))
}
const refused = () => denied("ORGANIZATION_FIXED", "The organization's scope cannot be changed")

function assign(row, original, entity, id, ...sources) {
    const explicit = row.organizationPartyId
    const candidates = new Set([explicit, ...sources].filter(Boolean))
    if (candidates.size > 1) refused()
    if (original?.organizationPartyId) {
        if (explicit !== original.organizationPartyId) refused()
        return
    }
    const [organizationPartyId] = candidates
    if (!organizationPartyId) return
    if (explicit && !internal(explicit)) denied("ORGANIZATION_INVALID", "Choose an internal organization")
    if (original) {
        // The row may have been claimed by another intake since this update first read it.
        const locked = find(entity, {[id]: row[id]})
            .useCache(false)
            .forUpdate(true)
            .one()
        if (locked?.organizationPartyId && locked.organizationPartyId !== organizationPartyId) refused()
    }
    if (!explicit) row.organizationPartyId = organizationPartyId
}

// Generic request creation must not accept an arbitrary organization supplied by the caller.
// The specialized Mantle entry points check their own scope, including authenticated portals.
function checkRequestOwner(organizationPartyId) {
    if (!organizationPartyId || !personCall()) return
    const scope = ec.resource.script("component://mr-mantle/service/mantle/facility/FacilityScope.js")
    if (!scope.owns(scope.requestScope(), organizationPartyId)) denied("ORGANIZATION_DENIED", "Choose an available organization")
}
function request(row, original) {
    if (row.requestTypeEnumId === "RqtHrCase" || original?.requestTypeEnumId === "RqtHrCase") {
        if (row.organizationPartyId || (original && row.requestTypeEnumId !== original.requestTypeEnumId)) refused()
        return
    }
    const changed = key => !original?.organizationPartyId || original[key] !== row[key]
    const category =
        row.requestCategoryId && changed("requestCategoryId")
            ? internal(one("mantle.request.RequestCategory", {requestCategoryId: row.requestCategoryId})?.ownerPartyId)
            : null
    const project =
        row.rootWorkEffortId && changed("rootWorkEffortId")
            ? one(WORK, {workEffortId: row.rootWorkEffortId})?.organizationPartyId
            : null
    const facility = changed("facilityId") ? facilityOwner(row.facilityId) : null
    const store =
        row.productStoreId && changed("productStoreId")
            ? internal(one("mantle.product.store.ProductStore", {productStoreId: row.productStoreId})?.organizationPartyId)
            : null
    assign(row, original, REQUEST, "requestId", category, project, facility, store)
}
// An order change is its order's seller's: its request takes that organization, or is refused when it has another.
function orderChange(row, original) {
    if (!row.orderId || original?.orderId === row.orderId) return
    const owner = one("mantle.order.OrderHeader", {orderId: row.orderId})?.organizationPartyId
    const current = one(REQUEST, {requestId: row.requestId})?.organizationPartyId
    if (!owner || owner === current) return
    if (current) refused()
    call("update#" + REQUEST, {requestId: row.requestId, organizationPartyId: owner})
}
function requirement(row, original) {
    const facility =
        !original?.organizationPartyId || original.facilityId !== row.facilityId ? facilityOwner(row.facilityId) : null
    assign(row, original, REQUIREMENT, "requirementId", facility)
}
// What a new work effort of no parent takes its organization from (work below): its owner, when an internal organization;
// its facility's (FacilityScope.facilityOrganization), for a maintenance task, a production run, or a task or a shipment load
// with no owner
function workSources(row) {
    const owner = internal(row.ownerPartyId)
    const facility =
        row.purposeEnumId === "WepMaintenance" ||
        row.purposeEnumId === "WepProductionRun" ||
        (!row.ownerPartyId && (row.workEffortTypeEnumId === "WetTask" || /^WepShipment/.test(row.purposeEnumId || "")))
            ? facilityOwner(row.facilityId)
            : null
    return {owner, facility}
}
// The organization a new work effort of no parent is in, as work assigns it: the one named, else its owner's or its
// facility's (workSources); null for none. With a parent it is the parent's, which work reads itself.
function newWorkOrganization(row) {
    if (row.organizationPartyId) return String(row.organizationPartyId)
    const {owner, facility} = workSources(row)
    return owner || facility || null
}
function work(row, original) {
    if (
        original &&
        original.rootWorkEffortId === row.rootWorkEffortId &&
        original.parentWorkEffortId === row.parentWorkEffortId &&
        original.organizationPartyId === row.organizationPartyId
    )
        return
    // assign may lock the task, and its issue is locked before it when the task is written with a project
    if (original) ec.resource.script("component://mr-mantle/service/mantle/smithy/ConfidentialTask.js").beforeWrite(row)
    const parents = new Set([row.rootWorkEffortId, row.parentWorkEffortId].filter(id => id && row.workEffortId !== id))
    if (parents.size) {
        const scopes = new Set(Array.from(parents, workEffortId => one(WORK, {workEffortId})?.organizationPartyId || null))
        const [derived] = scopes
        if (scopes.size > 1 || (row.organizationPartyId && row.organizationPartyId !== derived)) refused()
        assign(row, original, WORK, "workEffortId", derived)
        return
    }
    if (original) {
        if (
            row.organizationPartyId !== original.organizationPartyId &&
            !(original.workEffortTypeEnumId === "WetEvent" && ec.context.sharedMap[ADOPT_EVENT] === row.workEffortId)
        )
            refused()
        assign(row, original, WORK, "workEffortId")
        return
    }
    const {owner, facility} = workSources(row)
    // a task made for a record of an organization, by the service that has checked it (WorkAccess.js forOrganization), once
    const shared = ec.context.sharedMap
    if (!owner && !facility && !row.organizationPartyId && row.workEffortTypeEnumId === "WetTask" && shared[TASK_ORGANIZATION]) {
        const record = internal(shared[TASK_ORGANIZATION])
        shared[TASK_ORGANIZATION] = null
        assign(row, original, WORK, "workEffortId", record)
        return
    }
    if (!owner && !facility && ["WetEvent", "WetTask"].includes(row.workEffortTypeEnumId) && row.organizationPartyId) refused()
    assign(row, original, WORK, "workEffortId", owner, facility)
}

// Only adoption by the registration service turns a personal calendar event into an organization event.
function registration(row, original) {
    if (original) {
        if (row.organizationPartyId !== original.organizationPartyId) refused()
        return
    }
    const {workEffortId, organizationPartyId} = row
    const event = find(WORK, {workEffortId}).forNoKeyUpdate(true).one()
    if (!event || event.workEffortTypeEnumId !== "WetEvent" || !organizationPartyId) refused()
    if (event.organizationPartyId) {
        if (event.organizationPartyId !== organizationPartyId) refused()
        return
    }
    const shared = ec.context.sharedMap
    const before = shared[ADOPT_EVENT]
    shared[ADOPT_EVENT] = workEffortId
    try {
        event.set("organizationPartyId", organizationPartyId)
        event.update()
    } finally {
        shared[ADOPT_EVENT] = before
    }
}
// The parents whose children follow them to another organization: a bill's match moves with the bill to its new payable
// book (InvoiceScope.js matchesFollow), and its lines with it. Any other child keeps the organization it was made in.
const FOLLOW_PARENT = ["mantle.account.invoice.InvoiceMatch"]
function inherit(row, original, parent, key) {
    if (original) {
        if (row[key] !== original[key]) refused()
        if (row.organizationPartyId === original.organizationPartyId) return
        if (
            !FOLLOW_PARENT.includes(parent) ||
            row.organizationPartyId !== (one(parent, {[key]: row[key]})?.organizationPartyId || null)
        )
            refused()
        return
    }
    // a row with no parent keeps the organization it was given; one with a parent takes the parent's
    if (!row[key]) return
    const owner = one(parent, {[key]: row[key]})?.organizationPartyId
    if (row.organizationPartyId && row.organizationPartyId !== owner) refused()
    if (owner) row.organizationPartyId = owner
}
// Whether rows are loaded: by no user or with authorization off (the command line, a component's data, a database load), by an
// administrator limited to no organization (the data page) or by an account of no person (a sync partner). A load brings a week
// before its person's employment, or with one corrected since.
function loading() {
    if (!ec.user.userId || ec.artifactExecution.authzDisabled() || !ec.user.userAccount?.partyId) return true
    return ec.resource.script("component://mr-mantle/service/mantle/work/ProjectScope.js").scope().all
}
// A person's week is the organization's they worked for in it (ProjectPeople.weekOrganization): set as it is made, or later on
// one that has none (TimesheetServices.fill#TimesheetOrganizations), and then it stays. A load keeps the one it names.
function timesheet(row, original) {
    if (original && row.organizationPartyId === original.organizationPartyId) return
    if (original?.organizationPartyId) refused()
    if (row.organizationPartyId && loading()) return
    const people = ec.resource.script("component://mr-mantle/service/mantle/work/ProjectPeople.js")
    const organizationPartyId = row.partyId ? people.weekOrganization(row.partyId, row.fromDate, row.thruDate) : null
    if (row.organizationPartyId && row.organizationPartyId !== organizationPartyId) refused()
    row.organizationPartyId = organizationPartyId
}

// The internal organizations but these: whose own records a filter hides among those of the parties every organization deals
// with.
function others(organizationIds) {
    const own = new Set(Array.from(organizationIds || []))
    const roles = find("mantle.party.PartyRole", {roleTypeId: "OrgInternal"}).useCache(true).list()
    return Array.from(roles, role => role.partyId).filter(partyId => !own.has(partyId)).sort()
}
// The entity filters' map of that, by the field that names the owner. A not-in list finds no empty field, so a record with no owner
// is found by who has every organization, which has nothing to leave out; a household beside a business does not change that.
function notOthers(field, organizationIds) {
    const hidden = others(organizationIds)
    const map = {[field]: hidden, _comp: "not-in"}
    const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
    const onlyHouseholds = hidden.length > 0 && !households.mode() && hidden.every(households.isHousehold)
    return onlyHouseholds ? {_join: "or", _list: [{[field]: null}, map]} : map
}

;({request, orderChange, requirement, work, newWorkOrganization, registration, inherit, internal, checkRequestOwner, timesheet,
    others, notOthers})
