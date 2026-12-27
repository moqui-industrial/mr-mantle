// Whose rates a person reads and changes in a person's call of RateServices create# and update#RateAmount and in Marble's Rates,
// beside who may at all (ProjectBillingServices check#RateAccess and check#Money, EmploymentServices get#PayRateAccess). BOSS's
// Rates (BillingServices find#RateRows, store#Rate, end#Rate) has the same rule in its own words.
//
// - A rate of a project or a task is one of a project or task the user sees.
// - A client billing or worker pay rate of no project is an organization's whose time it applies to: one of the user's.
//   One of no organization applies to every organization's time: all read it, and one who works in every internal organization,
//   or administers every project, changes it.
// - An employee's pay rate is their employer's payroll's: read and set with the payroll permissions by one who works at the
//   employer (reachedEmployers, asked by get#PayRateAccess), on any project, and never one's own. A rate in effect in an
//   employment stays the employer's when it ends (payRates); one that begins later is a contractor's. Of a person with several
//   employers it names the one it is of (payEmployer).
// - A costing rate has its own rule (CostingRates.js).
// A system administrator reads and changes every one; a Mantle service beneath and a call with authorization off pass.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {access, denied, find, one, personCall, rows} = lib
const {blank, uncheckedCall, unique} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")

const EFFORT = "mantle.work.effort.WorkEffort"
const RELATIONSHIP = "mantle.party.PartyRelationship"
const EMPLOYMENT = "mantle.humanres.employment.Employment"
const WORKER = "RaprVendor"
const COST = "RaprCost"
const restricted = ["WevRestricted", "WevConfidential"]
const ask = (name, parameters = {}) => ec.service.sync().name(name).parameters(parameters).call() || {}
const isInternal = partyId => !!one("mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"})
const userOrgIds = () => Array.from(access.organizations().userOrgIds || [])

// Of the employers, those whose employees' pay the user reaches with a payroll permission: the user's own organizations (every
// one with people administrator access), and an outside company, whose people's rates are no payroll of ours.
function reachedEmployers(partyIds) {
    const ids = unique(partyIds)
    if (!ids.length || access.systemAdmin() || access.areaAdmin("PEOPLE")) return new Set(ids)
    const mine = userOrgIds()
    return new Set(ids.filter(id => mine.includes(id) || !isInternal(id)))
}

// What the user works in, asked once for a rate or a list: the projects and tasks they see, and their organizations.
function scopeOf() {
    const seen = ask("mantle.work.ProjectServices.get#VisibleProjectInfo")
    const ids = name => new Set(Array.from(seen[name] || []))
    const mine = userOrgIds()
    let everywhere = null
    return {
        all: !!seen.allProjects,
        projectIds: ids("visibleProjectIds"),
        managedIds: ids("managedProjectIds"),
        restrictedIds: ids("restrictedItemIds"),
        hiddenIds: ids("hiddenItemIds"),
        orgIds: Array.from(seen.orgIds || []),
        // whether the user works in every internal organization, so that a shared rate is no other's
        everywhere: () =>
            (everywhere ??=
                !!seen.allProjects ||
                ec.resource.script("component://mr-mantle/service/mantle/work/ProjectScope.js").isEvery(mine))
    }
}
// Whether the user sees the project or the task a rate is of.
function seesEffort(effort, scope) {
    if (!effort || scope.hiddenIds.has(effort.workEffortId)) return false
    if (scope.all) return true
    if (effort.workEffortTypeEnumId === "WetProject") return scope.projectIds.has(effort.workEffortId)
    if (effort.workEffortTypeEnumId !== "WetTask") return false
    if (!effort.rootWorkEffortId)
        return !!ask("mantle.work.TaskServices.get#TaskAccess", {
            workEffortId: effort.workEffortId,
            need: "check",
            app: "projects"
        }).visible
    return (
        scope.projectIds.has(effort.rootWorkEffortId) &&
        (!restricted.includes(effort.visibilityEnumId) ||
            scope.managedIds.has(effort.rootWorkEffortId) ||
            scope.restrictedIds.has(effort.workEffortId))
    )
}
// Whether the user reads the rate: of what it applies to.
const reads = (rate, scope, effort) =>
    rate.workEffortId
        ? seesEffort(effort, scope)
        : scope.all || !rate.organizationPartyId || scope.orgIds.includes(rate.organizationPartyId)

const passes = () => ec.artifactExecution.authzDisabled() || !personCall() || access.systemAdmin()
// A person's new rate, or their change of a stored one (changed), refused when it is not theirs. employeePay: the rate is an
// employee's pay, which get#PayRateAccess has found the user may set.
function requireRate(rate, {employeePay = false, changed = false} = {}) {
    if (passes() || rate.ratePurposeEnumId === COST || (employeePay && changed)) return
    const scope = scopeOf()
    const effort = rate.workEffortId ? one(EFFORT, {workEffortId: rate.workEffortId}) : null
    if (!reads(rate, scope, effort)) {
        if (changed) denied("RECORD_UNAVAILABLE", "Rate " + rate.rateAmountId + " is not available")
        if (rate.workEffortId) denied("RECORD_UNAVAILABLE", "Project or task " + rate.workEffortId + " is not available")
        denied("ORGANIZATION_DENIED", "Organization " + rate.organizationPartyId + " is not available")
    }
    if (rate.workEffortId || rate.organizationPartyId || employeePay || scope.everywhere()) return
    if (changed)
        denied("PERMISSION_DENIED", "A rate shared by every organization is changed by one who works in every organization")
    denied("ORGANIZATION_REQUIRED", "Choose the organization whose time the rate is for")
}
const isWorker = rate => rate.ratePurposeEnumId === WORKER && !!rate.partyId
// Whose pay the rates (RateAmount rows, or what a new one holds) are, asked once for a list: of a rate of the list, whether it is an
// employee's, whether the user may not read (hidden) or set it (locked), and whether it is their own pay, which another payroll
// editor sets and ends (own), by the time it is in effect (get#PayRateAccess).
function payRates(rates) {
    const keys = new Map(Array.from(rates).map((rate, index) => [rate, String(index)]))
    const entryList = Array.from(keys).filter(([rate]) => isWorker(rate))
        .map(([rate, key]) => ({key, partyId: rate.partyId, date: rate.fromDate, thruDate: rate.thruDate, period: true}))
    const pay = entryList.length ? uncheckedCall("mantle.humanres.EmploymentServices.get#PayRateAccess", {entryList}) || {} : {}
    const among = name => {
        const found = new Set(Array.from(pay[name] || []))
        return rate => {
            // one not asked about is an error, never one the user may read
            if (rate && !keys.has(rate)) throw new Error("payRates: the rate is not one of the list")
            return found.has(keys.get(rate))
        }
    }
    return {employee: among("employeeKeys"), hidden: among("hiddenKeys"), locked: among("lockedKeys"), own: among("ownKeys")}
}
// Whether a person's call is told what the worker of a time entry is paid (partyId, date: the entry's): an employee's pay by who
// reads it on that date (get#PayRateAccess), anyone else's by who manages money. The rate itself is read past the user's filters.
function readsWorkerRate(partyId, date) {
    if (passes()) return true
    const pay = partyId ? ask("mantle.humanres.EmploymentServices.get#PayRateAccess", {entryList: [{key: "worker", partyId, date}]}) : {}
    const has = name => Array.from(pay[name] || []).length > 0
    return has("employeeKeys") ? !has("hiddenKeys") : access.managesMoney()
}
// Whose worker rates (RaprVendor with a person) the user finds, as the maps on a rate any of which finds it, for the organization
// filters (PeopleRecords.js rates; organizationIds: those they hold the user to): get#PayRateAccess's rule, said so that the
// database answers it for each rate. Every rate of who is or was an employee is payroll's at their employer (one of these
// organizations, or an outside company), also one they have as a contractor later, which the services show to who manages money.
// That of anyone else is of who manages money. null for all.
function workerRates(organizationIds) {
    if (access.systemAdmin()) return null
    const employed = where => ({
        _exists: "mantle.party.PartyRelationship",
        _on: {partyId: "fromPartyId"},
        _where: {relationshipTypeEnumId: "PrtEmployee", ...where}
    })
    const found = []
    if (access.managesMoney()) found.push({...employed(), _not: true})
    if (access.has("PAYROLL_VIEW")) {
        const {others} = ec.resource.script("component://mr-mantle/service/mantle/OrganizationScope.js")
        const outside = others(organizationIds)
        found.push(employed(outside.length ? {_list: [{toPartyId: outside, _comp: "not-in"}]} : {}))
    }
    return found
}
// Whether a person's call is told a rate of the purpose on the date: what a worker (partyId) is paid by readsWorkerRate, what a
// client pays, a worker's rate of nobody by name and a costing rate by who Rates shows them to (check#RateAccess).
function readsRate(ratePurposeEnumId, partyId, date) {
    if (passes()) return true
    if (ratePurposeEnumId === WORKER && partyId) return readsWorkerRate(partyId, date)
    const may = ask("mantle.work.ProjectBillingServices.check#RateAccess", {need: "none"})
    return !!(ratePurposeEnumId === COST ? may.cost : ratePurposeEnumId === WORKER ? may.worker : may.client)
}
// The organization of a person's new rate of no project that names none: their only one.
function defaultOrganization() {
    if (passes()) return null
    const {all, orgIds} = scopeOf()
    return !all && orgIds.length === 1 ? orgIds[0] : null
}

// Of a person with several employers in the time of a pay rate, those whose pay the user sets: such a rate names one of them, as a pay
// run takes the newest rate that names its employer or none (PayrollRuns.js). Empty for a person with one employer, whose rate stays
// for the time of every organization.
function payEmployers(rate) {
    const {overlaps} = ec.resource.script("component://mr-mantle/service/mantle/PeriodGuard.js")
    const during = rows(RELATIONSHIP, {fromPartyId: rate.partyId, relationshipTypeEnumId: "PrtEmployee"}).filter(
        row => overlaps(row, rate) && one(EMPLOYMENT, {partyRelationshipId: row.partyRelationshipId})
    )
    const ids = unique(during.map(row => row.toPartyId))
    return ids.length > 1 ? [...reachedEmployers(ids)] : []
}
// The employer of an employee's new pay rate that names none, null for every organization's.
function payEmployer(rate) {
    const employerIds = payEmployers(rate)
    if (employerIds.length > 1) denied("ORGANIZATION_REQUIRED", "Choose the employer whose pay rate it is")
    return employerIds[0] || null
}

// Of the rates (RateAmount rows), those the user reads, each a map with canChange. may: check#RateAccess's answer, by which the
// caller has found the rates' purposes.
function readable(rates, may) {
    const list = Array.from(rates)
    const pay = payRates(list)
    const costing = new Map()
    if (list.some(rate => rate.ratePurposeEnumId === COST))
        for (const row of Array.from(ask("mantle.humanres.RateServices.find#CostingRates", {showEnded: true}).rateList || []))
            costing.set(row.rateAmountId, !!row.canChange)
    const effortIds = unique(list.map(rate => rate.workEffortId).filter(id => !blank(id)))
    const efforts = new Map()
    if (effortIds.length)
        for (const row of Array.from(find(EFFORT).condition("workEffortId", "in", effortIds).list()))
            efforts.set(row.workEffortId, row)
    const scope = scopeOf()
    const canChange = rate => {
        if (rate.ratePurposeEnumId === COST) return costing.get(rate.rateAmountId)
        if (pay.employee(rate)) return !pay.locked(rate) && !pay.own(rate)
        return !!may.client && (!!rate.workEffortId || !!rate.organizationPartyId || scope.everywhere())
    }
    const shown = rate => {
        if (rate.ratePurposeEnumId === COST) return costing.has(rate.rateAmountId)
        const employeePay = pay.employee(rate)
        if (pay.hidden(rate)) return false
        // payroll without money reads the employees' pay, on any project, and no other rate
        return may.payOnly ? employeePay : reads(rate, scope, efforts.get(rate.workEffortId))
    }
    return list.filter(shown).map(rate => Object.assign({}, rate.getMap ? rate.getMap() : rate, {canChange: canChange(rate)}))
}

;({
    reachedEmployers,
    requireRate,
    payRates,
    readsWorkerRate,
    readsRate,
    workerRates,
    defaultOrganization,
    payEmployers,
    payEmployer,
    readable
})
