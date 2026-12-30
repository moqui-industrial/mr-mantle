// Work requirements and the work that meets them (WorkRequirementFulfillment, restored from Data-Model-Review R25 on the
// forum's advice): a Requirement of type RqTpWork records a need (a periodic test of a piece of equipment to a standard, a
// product's certification test, a project's feature) and a WorkEffort the doing of it, linked as the work that implements,
// fixes, tests, deploys or delivers it. mantle.request.WorkRequirementServices calls this module.
//
// A work requirement is of one subject, which decides who reads and changes it and what work may meet it:
// - equipment (assetId): Maintenance's scope (MaintenanceAccess.js). Read by a maintenance resource reader of the asset's
//   organization; changed and linked by a planner or supervisor (MAINTENANCE_PLAN, MAINTENANCE_SUPERVISE); met by a maintenance
//   work order (the root of a MaintenanceWorkOrder) of the same organization.
// - a product (productId): Manufacturing's quality. Read by a production or quality reader; changed and linked by
//   PRODUCTION_SUPERVISE, QUALITY_INSPECT or QUALITY_VERIFY, in the user's organizations (FacilityScope.js); met by a production
//   run of the requirement's organization (Production.js runOf).
// - a project (rootWorkEffortId): Projects' access (get#ProjectAccess, get#TaskAccess with app projects). Read by those who see
//   the project, but not by its client's contacts, whom a requirement and its work are not shared with; changed by those who
//   work in it (canUpdate); met by a work item of the project the user may change. A linked work item the reader may not open
//   (a restricted or confidential one) is only counted (hiddenWorkCount).
//
// The requirement's status follows its work (settle): when every linked work effort is done (Complete or Closed; a Cancelled
// one counts as neither, and at least one must be done) an Approved or Ordered requirement is Fulfilled, and a Fulfilled one
// whose work is no longer all done (a link added, a work effort reopened) is Approved again. A requirement of another type
// is left alone (supply planning's are its own, through RequirementSupply).
//
// Refusals carry reason codes (EntityLib.js denied): RECORD_UNAVAILABLE for a record missing or out of the scope alike,
// PERMISSION_DENIED, SUBJECT_REQUIRED, DESCRIPTION_REQUIRED, TYPE_INVALID, REQUIREMENT_REJECTED, WORK_INVALID (work that
// cannot meet the requirement's subject) and WORK_OTHER_ORGANIZATION (work of another organization or project).
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const facilityScope = ec.resource.script("component://mr-mantle/service/mantle/facility/FacilityScope.js")
const maintenance = ec.resource.script("component://mr-mantle/service/mantle/work/MaintenanceAccess.js")
const {find, one, rows, call, uncheckedCall, denied, access, dateText} = lib
const {blank, statusText, enumText} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const production = () => ec.resource.script("component://mr-mantle/service/mantle/work/Production.js")

const REQUIREMENT = "mantle.request.requirement.Requirement",
    LINK = "mantle.request.requirement.WorkRequirementFulfillment",
    WORK = "mantle.work.effort.WorkEffort",
    WORK_ORDER = "mantle.work.maintenance.MaintenanceWorkOrder",
    LINE = "mantle.work.production.ProductionRunLine",
    ASSET = "mantle.product.asset.Asset",
    PRODUCT = "mantle.product.Product"
const workType = "RqTpWork"
const fulfilled = "RqmtStFulfilled",
    rejected = "RqmtStRejected",
    approved = "RqmtStApproved"
const fulfillableStatuses = [approved, "RqmtStOrdered"]
const doneStatuses = ["WeComplete", "WeClosed"]
const cancelledStatus = "WeCancelled"
const fulfillmentTypes = ["WrfImplements", "WrfFixes", "WrfTests", "WrfDeploys", "WrfDelivers"]
const productionReaders = [
    "PRODUCTION_VIEW",
    "PRODUCTION_OPERATE",
    "PRODUCTION_SUPERVISE",
    "QUALITY_INSPECT",
    "QUALITY_VERIFY",
    "QUALITY_DISPOSE"
]
const productionWriters = ["PRODUCTION_SUPERVISE", "QUALITY_INSPECT", "QUALITY_VERIFY"]
const listLimit = 200

const str = value => (blank(value) ? null : String(value).trim())
const unavailable = (kind, id) => denied("RECORD_UNAVAILABLE", kind + " " + (id || "") + " is not available")
function requireAny(permissions) {
    if (!ec.user.userId) denied("PERMISSION_DENIED", "A signed-in user is required")
    if (!permissions.some(access.has)) denied("PERMISSION_DENIED", permissions.join(" or ") + " is required")
}
const may = check => {
    try {
        check()
        return true
    } catch (error) {
        if (!error.moquiRefusal) throw error
        return false
    }
}
const projectAccess = workEffortId => call("mantle.work.ProjectServices.get#ProjectAccess", {workEffortId, need: "none"}) || {}
const taskAccess = workEffortId =>
    call("mantle.work.TaskServices.get#TaskAccess", {workEffortId, need: "check", app: "projects"}) || {}

// ===== the subjects =====
// Who may change a requirement is its subject's rule (write below), and a project's team may be of several companies while the
// requirement is the project's organization's: once the subject has answered, it and its links to work are written past the
// filters of the user's grant.
// Each subject kind reads its record (read), checks a change (write; answering the new requirement's organization) and checks
// a work effort that would meet a requirement of it (work), answering the work effort.
const kinds = {
    equipment: {
        field: "assetId",
        read(assetId) {
            return maintenance.requireAsset(maintenance.scope(), assetId).organizationPartyId
        },
        write(assetId) {
            const userScope = maintenance.scope()
            const organizationPartyId = maintenance.requireAsset(userScope, assetId).organizationPartyId
            if (!userScope.capabilities.plan && !userScope.capabilities.supervise)
                denied("PERMISSION_DENIED", "Maintenance planning or supervision is required")
            return organizationPartyId
        },
        work(workEffortId, change) {
            const userScope = maintenance.scope()
            const found = maintenance.requireWork(userScope, workEffortId)
            if (found.rootWorkEffortId !== workEffortId || !one(WORK_ORDER, {workEffortId}))
                denied("WORK_INVALID", "Work " + workEffortId + " is not a maintenance work order")
            if (change && !userScope.capabilities.plan && !userScope.capabilities.supervise)
                denied("PERMISSION_DENIED", "Maintenance planning or supervision is required")
            return Object.assign(one(WORK, {workEffortId}).getMap(), {organizationPartyId: found.organizationPartyId})
        }
    },
    product: {
        field: "productId",
        read(productId, organizationPartyId) {
            requireAny(productionReaders)
            if (!one(PRODUCT, {productId})) unavailable("Product", productId)
            if (organizationPartyId && !facilityScope.owns(facilityScope.scope("MANUFACTURING"), organizationPartyId))
                unavailable("Product", productId)
            return organizationPartyId || null
        },
        // the product's owner when it is the user's, else the organization named, else the user's own one
        write(productId, organizationPartyId) {
            requireAny(productionWriters)
            const product = one(PRODUCT, {productId})
            if (!product) unavailable("Product", productId)
            const userScope = facilityScope.scope("MANUFACTURING")
            const chosen =
                str(organizationPartyId) ||
                (facilityScope.owns(userScope, product.ownerPartyId) ? product.ownerPartyId : null) ||
                facilityScope.defaultOrganization(userScope)
            if (!chosen || !facilityScope.owns(userScope, chosen))
                denied("ORGANIZATION_DENIED", "Organization " + (chosen || "") + " is not available")
            return chosen
        },
        work(workEffortId, change) {
            requireAny(change ? productionWriters : productionReaders)
            const work = one(WORK, {workEffortId})
            if (!work || work.purposeEnumId !== "WepProductionRun")
                denied("WORK_INVALID", "Work " + (workEffortId || "") + " is not a production run")
            const run = production().runOf(facilityScope.scope("MANUFACTURING"), workEffortId)
            return run.getMap()
        }
    },
    project: {
        field: "rootWorkEffortId",
        read(rootWorkEffortId) {
            const found = projectAccess(rootWorkEffortId)
            if (!found.canView) unavailable("Project", rootWorkEffortId)
            if (found.isClient) denied("PERMISSION_DENIED", "A project's requirements are its team's")
            return found.project.organizationPartyId || found.project.ownerPartyId || null
        },
        write(rootWorkEffortId) {
            const found = projectAccess(rootWorkEffortId)
            if (!found.canView) unavailable("Project", rootWorkEffortId)
            if (!found.canUpdate) denied("PERMISSION_DENIED", "You are not on project " + rootWorkEffortId)
            return found.project.organizationPartyId || found.project.ownerPartyId || null
        },
        work(workEffortId, change) {
            const found = taskAccess(workEffortId)
            if (!found.found || !found.visible) unavailable("Work item", workEffortId)
            if (change && !found.canUpdate) denied("PERMISSION_DENIED", "You may not change work item " + workEffortId)
            return Object.assign({}, found.workEffort)
        }
    }
}
const kindNames = Object.keys(kinds)
function kindOf(requirement) {
    const name = kindNames.find(kind => !blank(requirement[kinds[kind].field]))
    if (!name) throw new Error("Work requirement " + requirement.requirementId + " has no subject")
    return name
}
// The one subject named among the parameters: {kind, id}; SUBJECT_REQUIRED for none or more than one.
function subjectOf(p) {
    const named = kindNames.filter(kind => !blank(p[kinds[kind].field]))
    if (named.length !== 1) denied("SUBJECT_REQUIRED", "Name one piece of equipment, product or project")
    return {kind: named[0], id: String(p[kinds[named[0]].field])}
}
// A work requirement, locked when asked; another type, or none, is not available.
function requirementOf(requirementId, lock = false) {
    const requirement = blank(requirementId) ? null : find(REQUIREMENT, {requirementId}).forUpdate(lock).one()
    if (!requirement || requirement.requirementTypeEnumId !== workType) unavailable("Requirement", requirementId)
    return requirement
}
function checkWrite(requirement) {
    const kind = kindOf(requirement)
    const subjectId = requirement[kinds[kind].field]
    if (kind === "product") {
        requireAny(productionWriters)
        if (!facilityScope.owns(facilityScope.scope("MANUFACTURING"), requirement.organizationPartyId))
            unavailable("Requirement", requirement.requirementId)
        return kind
    }
    const organizationPartyId = kinds[kind].write(subjectId)
    // equipment moved to another organization: its requirement stays with the organization it was written for
    if (kind === "equipment" && organizationPartyId !== requirement.organizationPartyId)
        unavailable("Requirement", requirement.requirementId)
    return kind
}
// The work effort that is to meet the requirement, checked for its subject; of the requirement's organization (and project).
function workFor(requirement, kind, workEffortId, change) {
    const work = kinds[kind].work(workEffortId, change)
    if (kind === "project") {
        if (work.rootWorkEffortId !== requirement.rootWorkEffortId)
            denied("WORK_OTHER_ORGANIZATION", "Work item " + workEffortId + " is not of project " + requirement.rootWorkEffortId)
    } else if (work.organizationPartyId !== requirement.organizationPartyId) {
        denied("WORK_OTHER_ORGANIZATION", "Work " + workEffortId + " is of another organization")
    }
    return work
}

// ===== status from the work =====
// Fulfilled when every linked work effort not cancelled is done, at least one; Approved again when a Fulfilled one's is not.
function settle(requirementId) {
    const requirement = find(REQUIREMENT, {requirementId}).forUpdate(true).one()
    if (!requirement || requirement.requirementTypeEnumId !== workType) return null
    const workIds = rows(LINK, {requirementId}).map(link => link.workEffortId)
    const statuses = workIds.length
        ? Array.from(find(WORK).condition("workEffortId", "in", workIds).selectField("statusId").list()).map(row => row.statusId)
        : []
    const live = statuses.filter(statusId => statusId !== cancelledStatus)
    const allDone = live.length > 0 && live.every(statusId => doneStatuses.includes(statusId))
    let statusId = requirement.statusId
    if (allDone && fulfillableStatuses.includes(statusId)) statusId = fulfilled
    else if (!allDone && statusId === fulfilled) statusId = approved
    if (statusId !== requirement.statusId) uncheckedCall("update#" + REQUIREMENT, {requirementId, statusId})
    return statusId
}
// Each requirement a work effort meets, after the work effort's status changed (entity/Work.eecas.xml): one at a time, a failure
// logged and the rest settled.
function fromWork(p) {
    const changedList = []
    for (const link of rows(LINK, {workEffortId: p.workEffortId})) {
        ec.message.pushErrors()
        try {
            const before = one(REQUIREMENT, {requirementId: link.requirementId})?.statusId
            const after = settle(link.requirementId)
            if (after && after !== before) changedList.push({requirementId: link.requirementId, statusId: after})
        } catch (error) {
            ec.logger.error("Requirement " + link.requirementId + " was not settled from work " + p.workEffortId + ": " + error)
        } finally {
            ec.message.clearErrors()
            ec.message.popErrors()
        }
    }
    return {changedList}
}

// ===== store#WorkRequirement =====
function store(p) {
    const requirementId = str(p.requirementId)
    const description = str(p.description)
    if (requirementId) {
        const requirement = requirementOf(requirementId, true)
        checkWrite(requirement)
        const fields = {requirementId}
        // a field not given (null) is kept; an empty one clears it
        if (p.description != null) {
            if (!description) denied("DESCRIPTION_REQUIRED", "Describe the requirement")
            fields.description = description
        }
        for (const name of ["reason", "useCase", "requiredByDate"]) if (p[name] != null) fields[name] = p[name] || null
        if (p.statusId === rejected && requirement.statusId !== rejected) fields.statusId = rejected
        else if (!blank(p.statusId) && p.statusId !== requirement.statusId)
            denied("STATUS_INVALID", "A requirement is withdrawn here; its work decides when it is fulfilled")
        uncheckedCall("update#" + REQUIREMENT, fields)
        return {requirementId, statusId: fields.statusId || requirement.statusId}
    }
    const subject = subjectOf(p)
    if (!description) denied("DESCRIPTION_REQUIRED", "Describe the requirement")
    const organizationPartyId = kinds[subject.kind].write(subject.id, p.organizationPartyId)
    const asset = subject.kind === "equipment" ? one(ASSET, {assetId: subject.id}) : null
    const created = uncheckedCall("create#" + REQUIREMENT, {
        requirementTypeEnumId: workType,
        statusId: approved,
        organizationPartyId,
        [kinds[subject.kind].field]: subject.id,
        facilityId: asset?.facilityId || null,
        description,
        reason: str(p.reason),
        useCase: str(p.useCase),
        requiredByDate: p.requiredByDate || null,
        requirementStartDate: ec.user.nowTimestamp
    })
    return {requirementId: created.requirementId, statusId: approved}
}

// ===== link# and unlink#WorkRequirementFulfillment =====
function link(p) {
    const requirement = requirementOf(p.requirementId, true)
    const kind = checkWrite(requirement)
    if (requirement.statusId === rejected)
        denied("REQUIREMENT_REJECTED", "Requirement " + requirement.requirementId + " was withdrawn")
    const fulfillmentTypeEnumId = str(p.fulfillmentTypeEnumId)
    if (!fulfillmentTypes.includes(fulfillmentTypeEnumId))
        denied("TYPE_INVALID", "Choose how the work meets the requirement: " + fulfillmentTypes.map(enumText).join(", "))
    const work = workFor(requirement, kind, str(p.workEffortId), true)
    const key = {requirementId: requirement.requirementId, workEffortId: work.workEffortId}
    const existing = one(LINK, key)
    if (existing) {
        if (existing.fulfillmentTypeEnumId !== fulfillmentTypeEnumId)
            uncheckedCall("update#" + LINK, Object.assign({fulfillmentTypeEnumId}, key))
    } else {
        uncheckedCall(
            "create#" + LINK,
            Object.assign({fulfillmentTypeEnumId, linkedByUserId: ec.user.userId, linkedDate: ec.user.nowTimestamp}, key)
        )
    }
    return Object.assign({statusId: settle(requirement.requirementId)}, key)
}
function unlink(p) {
    const requirement = requirementOf(p.requirementId, true)
    const kind = checkWrite(requirement)
    const key = {requirementId: requirement.requirementId, workEffortId: str(p.workEffortId)}
    if (!key.workEffortId || !one(LINK, key)) unavailable("Link to work", p.workEffortId)
    workFor(requirement, kind, key.workEffortId, true)
    uncheckedCall("delete#" + LINK, key)
    return Object.assign({statusId: settle(requirement.requirementId)}, key)
}

// ===== find#WorkRequirements =====
// The work effort's subject kind: a maintenance work order, a production run or a project's work item.
function workKindOf(work) {
    if (!work) return null
    if (one(WORK_ORDER, {workEffortId: work.workEffortId})) return "equipment"
    if (work.purposeEnumId === "WepProductionRun") return "product"
    if (work.workEffortTypeEnumId === "WetTask" && work.rootWorkEffortId) return "project"
    return null
}
// How a work effort meets a requirement by default: a preventive work order tests, a corrective one fixes; a production run
// tests; a work item by its purpose.
function defaultTypeOf(kind, work) {
    if (kind === "equipment")
        return one(WORK_ORDER, {workEffortId: work.workEffortId})?.maintenanceKindEnumId === "MkPreventive"
            ? "WrfTests"
            : "WrfFixes"
    if (kind === "product") return "WrfTests"
    return (
        {WepFix: "WrfFixes", WepFeatureTest: "WrfTests", WepDeployment: "WrfDeploys", WepDocument: "WrfDelivers"}[
            work.purposeEnumId
        ] || "WrfImplements"
    )
}
const workStatus = (kind, statusId) => (kind === "equipment" ? maintenance.workStatusText(statusId) : statusText(statusId))
// Whether the reader may see a work item of a project, for many of them: the rule of a find of tasks (get#VisibleProjectInfo)
// decides most, and get#TaskAccess, which reads each one's own parties and shares, the rest.
function workItemShown() {
    const info = call("mantle.work.ProjectServices.get#VisibleProjectInfo", {}) || {}
    const ids = name => new Set(Array.from(info[name] || []).map(String))
    const projects = ids("visibleProjectIds"),
        managed = ids("managedProjectIds"),
        own = ids("restrictedItemIds"),
        hidden = ids("hiddenItemIds")
    return ({workEffortId, rootWorkEffortId, visibilityEnumId}) =>
        !hidden.has(workEffortId) &&
        (!!info.allProjects ||
            (projects.has(rootWorkEffortId) &&
                (!["WevRestricted", "WevConfidential"].includes(visibilityEnumId) ||
                    managed.has(rootWorkEffortId) ||
                    own.has(workEffortId))) ||
            taskAccess(workEffortId).visible === true)
}
// The rows of requirements with their links, names and texts, in one read of each kind of record.
function requirementRows(requirements, kind, forWorkEffortId) {
    const ids = requirements.map(row => row.requirementId)
    const links = ids.length ? Array.from(find(LINK).condition("requirementId", "in", ids).list()) : []
    const workIds = Array.from(new Set(links.map(row => row.workEffortId)))
    const works = {}
    if (workIds.length)
        for (const row of find(WORK).condition("workEffortId", "in", workIds).list()) works[row.workEffortId] = row
    const shown = kind === "project" && workIds.length ? workItemShown() : () => true
    const hiddenIds = new Set(workIds.filter(id => works[id] && !shown(works[id])))
    const assetIds = requirements.map(row => row.assetId).filter(Boolean)
    const assets = {}
    if (assetIds.length) for (const row of find(ASSET).condition("assetId", "in", assetIds).list()) assets[row.assetId] = row
    const productIds = requirements.map(row => row.productId).filter(Boolean)
    const products = {}
    if (productIds.length)
        for (const row of find(PRODUCT).condition("productId", "in", productIds).list()) products[row.productId] = row
    return requirements.map(requirement => {
        const linked = links.filter(row => row.requirementId === requirement.requirementId)
        const own = linked.filter(row => !hiddenIds.has(row.workEffortId))
        const hiddenWorkCount = linked.length - own.length
        const linkRows = own.map(row => {
            const work = works[row.workEffortId]
            return {
                workEffortId: row.workEffortId,
                workEffortName: work?.workEffortName || row.workEffortId,
                statusId: work?.statusId || null,
                statusText: work ? workStatus(kind, work.statusId) : "",
                done: !!work && doneStatuses.includes(work.statusId),
                fulfillmentTypeEnumId: row.fulfillmentTypeEnumId,
                fulfillmentTypeText: enumText(row.fulfillmentTypeEnumId),
                linkedDateText: dateText(row.linkedDate)
            }
        })
        const forThis = forWorkEffortId ? own.find(row => row.workEffortId === forWorkEffortId) : null
        const asset = assets[requirement.assetId]
        const product = products[requirement.productId]
        return {
            requirementId: requirement.requirementId,
            description: requirement.description || "",
            reason: requirement.reason || "",
            useCase: requirement.useCase || "",
            statusId: requirement.statusId,
            statusText: statusText(requirement.statusId),
            requiredByDate: requirement.requiredByDate,
            requiredByDateText: dateText(requirement.requiredByDate),
            assetId: requirement.assetId || null,
            assetName: asset ? asset.assetName || asset.assetId : "",
            productId: requirement.productId || null,
            productName: product ? product.productName || product.productId : "",
            rootWorkEffortId: requirement.rootWorkEffortId || null,
            linkList: linkRows,
            hiddenWorkCount,
            workText: linkRows
                .map(row => row.workEffortName + " (" + row.fulfillmentTypeText + ", " + row.statusText + ")")
                .concat(hiddenWorkCount ? [hiddenWorkCount + (linkRows.length ? " more" : "") + " not shown to you"] : [])
                .join("; "),
            doneCount: linkRows.filter(row => row.done).length,
            fulfillmentTypeEnumId: forThis?.fulfillmentTypeEnumId || null,
            fulfillmentTypeText: forThis ? enumText(forThis.fulfillmentTypeEnumId) : ""
        }
    })
}
const workRequirements = () => find(REQUIREMENT, {requirementTypeEnumId: workType})
// Requirements that a work effort may still be linked to: of its subject, not withdrawn, not linked to it yet.
function candidatesFor(kind, work, organizationPartyId, linkedIds) {
    let found = []
    if (kind === "equipment") {
        const assetId = one(WORK_ORDER, {workEffortId: work.workEffortId})?.assetId
        const own = assetId
            ? Array.from(workRequirements().condition({assetId}).condition("statusId", "not-equals", rejected).list())
            : []
        const others = Array.from(
            workRequirements()
                .condition({organizationPartyId})
                .condition("assetId", "is-not-null", null)
                .condition("statusId", "not-equals", rejected)
                .orderBy("requiredByDate")
                .limit(listLimit)
                .list()
        ).filter(row => row.assetId !== assetId)
        found = own.concat(others)
    } else if (kind === "product") {
        const productIds = Array.from(
            find(LINE, {workEffortId: work.workEffortId, lineRoleEnumId: "PrlrOutput"}).selectField("productId").list()
        )
            .map(row => row.productId)
            .filter(Boolean)
        found = productIds.length
            ? Array.from(
                  workRequirements()
                      .condition({organizationPartyId})
                      .condition("productId", "in", productIds)
                      .condition("statusId", "not-equals", rejected)
                      .orderBy("requiredByDate")
                      .limit(listLimit)
                      .list()
              )
            : []
    } else {
        found = Array.from(
            workRequirements()
                .condition({rootWorkEffortId: work.rootWorkEffortId})
                .condition("statusId", "not-equals", rejected)
                .orderBy("requiredByDate")
                .limit(listLimit)
                .list()
        )
    }
    return found
        .filter(row => !linkedIds.includes(row.requirementId))
        .slice(0, listLimit)
        .map(row => {
            const on = row.assetId ? one(ASSET, {assetId: row.assetId}) : null
            return {
                requirementId: row.requirementId,
                label:
                    row.requirementId +
                    " " +
                    (row.description || "") +
                    (on && kind === "equipment" ? " · " + (on.assetName || on.assetId) : "") +
                    (row.statusId === fulfilled ? " · " + statusText(fulfilled) : "")
            }
        })
}
const typeOptions = () => fulfillmentTypes.map(enumId => ({enumId, description: enumText(enumId)}))
// The subjects a new requirement may be of, each {key: field:id, text}: the subject itself, or for a work effort its equipment, its
// output products or its project.
function subjectOptions(kind, subjectId, work) {
    if (kind === "equipment") {
        const assetId = work ? one(WORK_ORDER, {workEffortId: work.workEffortId})?.assetId : subjectId
        const asset = assetId ? one(ASSET, {assetId}) : null
        return asset ? [{key: "assetId:" + asset.assetId, text: asset.assetName || asset.assetId}] : []
    }
    if (kind === "product") {
        const productIds = work
            ? Array.from(
                  new Set(rows(LINE, {workEffortId: work.workEffortId, lineRoleEnumId: "PrlrOutput"}).map(row => row.productId))
              )
            : [subjectId]
        return productIds
            .filter(Boolean)
            .map(productId => ({key: "productId:" + productId, text: one(PRODUCT, {productId})?.productName || productId}))
    }
    const rootWorkEffortId = work ? work.rootWorkEffortId : subjectId
    const project = rootWorkEffortId ? one(WORK, {workEffortId: rootWorkEffortId}) : null
    return project
        ? [{key: "rootWorkEffortId:" + project.workEffortId, text: project.workEffortName || project.workEffortId}]
        : []
}
function findRequirements(p) {
    if (!blank(p.workEffortId)) {
        const work = one(WORK, {workEffortId: p.workEffortId})
        const kind = workKindOf(work)
        if (!kind) unavailable("Work", p.workEffortId)
        const checked = kinds[kind].work(work.workEffortId, false)
        const organizationPartyId =
            kind === "project" ? kinds.project.read(work.rootWorkEffortId) : checked.organizationPartyId || null
        const linkedIds = rows(LINK, {workEffortId: work.workEffortId}).map(row => row.requirementId)
        const requirements = linkedIds.length
            ? Array.from(
                  workRequirements().condition("requirementId", "in", linkedIds).orderBy("requiredByDate").limit(listLimit).list()
              )
            : []
        const mayLink = may(() => kinds[kind].work(work.workEffortId, true))
        return {
            subjectKind: kind,
            requirementList: requirementRows(requirements, kind, work.workEffortId),
            candidateList: mayLink ? candidatesFor(kind, work, organizationPartyId, linkedIds) : [],
            defaultTypeEnumId: defaultTypeOf(kind, work),
            typeOptions: typeOptions(),
            subjectOptions: mayLink ? subjectOptions(kind, null, work) : [],
            maySave: false,
            mayLink
        }
    }
    const subject = subjectOf(p)
    let query = workRequirements().condition(kinds[subject.kind].field, subject.id)
    if (subject.kind === "product") {
        kinds.product.read(subject.id)
        const userScope = facilityScope.scope("MANUFACTURING")
        if (userScope.organizationPartyIds) query = query.condition("organizationPartyId", "in", userScope.organizationPartyIds)
    } else {
        const organizationPartyId = kinds[subject.kind].read(subject.id)
        if (subject.kind === "equipment") query = query.condition({organizationPartyId})
    }
    const requirements = Array.from(query.orderBy(["statusId", "requiredByDate", "requirementId"]).limit(listLimit).list())
    const maySave = may(() => kinds[subject.kind].write(subject.id))
    return {
        subjectKind: subject.kind,
        requirementList: requirementRows(requirements, subject.kind, null),
        candidateList: [],
        defaultTypeEnumId: null,
        typeOptions: typeOptions(),
        subjectOptions: maySave ? subjectOptions(subject.kind, subject.id, null) : [],
        maySave,
        mayLink: maySave
    }
}

const operations = {store, link, unlink, findRequirements, fromWork, settle}
;({
    execute(op, parameters) {
        if (!operations[op]) throw new Error("Unknown work requirement operation " + op)
        return operations[op](parameters)
    }
})
