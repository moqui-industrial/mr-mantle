// The repairs of a household: what was reported there and the work on it, as one thing from the report to the end (mr-home plan/design-home-auto.md §8, §11). Until somebody takes it, it
// is a request (mantle.request.Request of the type RqtMaintenance), and from then a work order (WorkEffort with its MaintenanceWorkOrder) that the request names. Who sees one is said here,
// for its page, the lists, the history of a thing and what names one elsewhere:
//
// - who holds MAINTENANCE_VIEW sees them all, and who plans repairs also what was reported;
// - who reported one sees their report, how it stands and who has it (MAINTENANCE_REQUEST_VIEW_OWN), and not the work;
// - who was given one sees it as long as they have it, also when they lost the right to do repairs since. One that nobody has is seen with MAINTENANCE_VIEW alone.
//
// All is of the household in use, whatever page asks: one of another household, of a business or of nobody is not available, as one that is not there. The record with the files and the
// messages of a repair (recordOf) is its report where it has one, before and after it is taken: so a photo and what was said stay with it, and who reported it reads the answers.
//
// Who writes takes the household's row first, then the report and then the work order (hold, lock). Not inert: whose request it is counts at each call. CC0 plus patent grant.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {find, one, ms, denied} = lib
const {text, unique, rowsIn} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const access = ec.resource.script("component://mr-mantle/service/mantle/Access.js")
const {isRepair, PURPOSE} = ec.resource.script("component://mr-mantle/service/mantle/work/RepairTasks.js")
const {stateOf} = ec.resource.script("component://mr-mantle/service/mantle/work/StatusWords.js")
const REQUEST = "mantle.request.Request"
const WORK = "mantle.work.effort.WorkEffort"
const ORDER = "mantle.work.maintenance.MaintenanceWorkOrder"
const DETAIL = "mantle.work.maintenance.MaintenanceWorkOrderDetail"
const LINK = "mantle.request.RequestWorkEffort"
const ABOUT = "mantle.request.RequestRecord"
const PARTY = "mantle.work.effort.WorkEffortParty"
const ASSET = "mantle.product.asset.Asset"
const FACILITY = "mantle.facility.Facility"
const TYPE = "RqtMaintenance"
// Who comes from outside to do it, which gives them nothing (MaintenanceAccess.js)
const CONTRACTOR = "Contractor"
const ASSIGNEE = "Assignee"
const DONE = ["WeComplete", "WeClosed"]
const ENDED = [...DONE, "WeCancelled"]
const DROPPED = "ReqCancelled"
// The most that a list looks through
const MOST = 5000
const is = () => ec.entity.conditionFactory
const me = () => ec.user.userAccount?.partyId || null
const missing = () => denied("RECORD_UNAVAILABLE", ec.l10n.localize("That is not available"))

// ===== the household and the rights =====
const PERMISSIONS = {
    view: "MAINTENANCE_VIEW",
    viewOwn: "MAINTENANCE_REQUEST_VIEW_OWN",
    report: "MAINTENANCE_REQUEST",
    plan: "MAINTENANCE_PLAN",
    execute: "MAINTENANCE_EXECUTE",
    supervise: "MAINTENANCE_SUPERVISE"
}
// The household in use; organizationPartyId: the one that a page was opened in, which must be it. A guest has none of it
function home(organizationPartyId) {
    const now = households.mode()
    const here = now && households.inside(now) ? now.householdPartyId : null
    if (!here || (text(organizationPartyId) && text(organizationPartyId) !== here)) missing()
    return here
}
const rightsIn = here =>
    Object.fromEntries(Object.entries(PERMISSIONS).map(([name, permission]) => [name, access.hasIn(permission, here)]))
const seesReports = ({view, plan, supervise}) => view || plan || supervise

// ===== one repair =====
const assigneesOf = (workEffortIds, roleTypeId = ASSIGNEE) =>
    workEffortIds.length
        ? Array.from(
              find(PARTY, {roleTypeId})
                  .condition("workEffortId", "in", workEffortIds)
                  .conditionDate("fromDate", "thruDate", ec.user.nowTimestamp)
                  .condition(is().makeCondition("statusId", "not-in", ["WeptDeclined", "WeptUnassigned"], true))
                  .orderBy("fromDate,workEffortPartyId")
                  .useCache(false)
                  .list()
          )
        : []
const isReport = (row, here) => !!row && row.requestTypeEnumId === TYPE && row.organizationPartyId === here
const fresh = (entity, key) => (Object.values(key)[0] ? find(entity, key).useCache(false).one() : null)
function orderOf(workEffortId, here) {
    const work = fresh(WORK, {workEffortId})
    if (!isRepair(work) || work.organizationPartyId !== here || work.isTemplate === "Y") return null
    const order = fresh(ORDER, {workEffortId})
    return order && {work, order}
}
// The work order that a report became, or null: another task of a request is none
function takenAs(requestId, here) {
    for (const {workEffortId} of Array.from(find(LINK, {requestId}).useCache(false).list())) {
        const found = orderOf(workEffortId, here)
        if (found) return found
    }
    return null
}
// The reports of a work order, the first first
const reportsOf = (workEffortId, here) =>
    Array.from(
        rowsIn(
            REQUEST,
            "requestId",
            Array.from(find(LINK, {workEffortId}).useCache(false).list(), row => row.requestId)
        )
    )
        .filter(row => isReport(row, here))
        .sort((a, b) => ms(a.requestDate) - ms(b.requestDate))
// What a repair is of: {entity, id}, or null. The work order says it once there is one
function aboutOf({request, work, order}) {
    if (order?.assetId) return {entity: ASSET, id: order.assetId}
    if (work?.facilityId) return {entity: FACILITY, id: work.facilityId}
    const row =
        request &&
        Array.from(find(ABOUT, {requestId: request.requestId}).condition("recordEntityName", "in", [ASSET, FACILITY]).list())[0]
    return row ? {entity: row.recordEntityName, id: row.recordId} : null
}
// A repair by its report (requestId) or its work order (workEffortId), for who sees it, and refused as not available to anybody else:
// {here, rights, request, work, order, assignees, isWhole (the work is theirs to read too), isGiven (to the user), isReporter}
function read({requestId, workEffortId}, organizationPartyId = null) {
    const here = home(organizationPartyId)
    const rights = rightsIn(here)
    const asked = text(requestId)
    let request = asked ? fresh(REQUEST, {requestId: asked}) : null
    if (asked && !isReport(request, here)) missing()
    const taken = request ? takenAs(request.requestId, here) : orderOf(text(workEffortId), here)
    if (!request && !taken) missing()
    const assignees = taken ? assigneesOf([taken.work.workEffortId]) : []
    const isGiven = assignees.some(row => row.partyId === me())
    const isOwn = row => !!me() && row.filedByPartyId === me()
    if (!request) {
        const reports = reportsOf(taken.work.workEffortId, here)
        request = reports.find(isOwn) && !rights.view ? reports.find(isOwn) : reports[0] || null
    }
    const isReporter = !!request && isOwn(request)
    const isWhole = !!taken && (rights.view || isGiven)
    const isSeen = isWhole || (!!request && ((!taken && seesReports(rights)) || (isReporter && rights.viewOwn)))
    if (!isSeen) missing()
    return {
        here,
        rights,
        request,
        work: taken?.work || null,
        order: taken?.order || null,
        assignees,
        isWhole,
        isGiven,
        isReporter
    }
}
// Whether the user sees it, for a list or a link
function sees(ids) {
    try {
        return !!read(ids)
    } catch (error) {
        if (lib.reasonCode(error)) return false
        throw error
    }
}
// Whether the work is a repair that the user sees and nobody has, nobody from outside either
const isForAnyone = workEffortId =>
    sees({workEffortId}) && ![ASSIGNEE, CONTRACTOR].some(role => assigneesOf([workEffortId], role).length)
const recordOf = ({request, work}) =>
    request ? {recordEntityName: REQUEST, recordId: request.requestId} : {recordEntityName: WORK, recordId: work.workEffortId}
// What the page read: a report until it is taken, and the work order from then, so that a page of the one is not of the other
const revisionOf = ({request, order}) =>
    order ? "w" + Number(order.revision || 0) : "r" + String(ms(request.lastUpdatedStamp) ?? 0)
// toDo, working, waiting, done or skipped
const stateOfRow = ({statusId, requestStatusId}) =>
    statusId ? stateOf(statusId) : requestStatusId === DROPPED ? "skipped" : requestStatusId === "ReqCompleted" ? "done" : "toDo"
const stateOfRepair = ({request, work}) => stateOfRow({statusId: work?.statusId, requestStatusId: request?.statusId})
// How urgent, by the priority of Mantle (1 to 9)
const URGENCY = {now: 2, soon: 5, later: 8}
const urgencyOf = priority => {
    const number = priority == null ? URGENCY.soon : Number(priority)
    return number <= 3 ? "now" : number <= 6 ? "soon" : "later"
}

// ===== for who writes =====
// The household's row, held until the transaction ends. What the user may is read again once it is held
function hold(organizationPartyId) {
    const here = home(organizationPartyId)
    ec.resource.script("component://mr-mantle/service/mantle/party/Household.js").holdHouseholds([here])
    home(here)
    if (fresh("mantle.party.HouseholdProfile", {organizationPartyId: here})?.closedDate)
        denied("HOUSEHOLD_CLOSED", ec.l10n.localize("This household is closed and can only be read"))
    return here
}
// A repair for a change, with the household held: its rows locked and read after that
function lock(ids, organizationPartyId) {
    const here = hold(organizationPartyId)
    // who may not see it waits for nobody
    const first = read(ids, here)
    if (first.request) find(REQUEST, {requestId: first.request.requestId}).forUpdate(true).one()
    if (first.work) find(ORDER, {workEffortId: first.work.workEffortId}).forUpdate(true).one()
    return read(ids, here)
}

// ===== the list =====
const byId = (rows, field) => new Map(Array.from(rows, row => [row[field], row]))
// The reports and work orders of the household that the user sees, each once, with no names, and whether there are more than are looked through: rows of {requestId, workEffortId, name, state, urgency, since, endedAt, ...}
// state: open, done (done or skipped) or all; assetId: of a thing; facilityIds: of places; isMine: given to the user, or reported by them
function all({state = "open", assetId = null, facilityIds = null, isMine = false}, here, rights) {
    const wantsOpen = state !== "done"
    const wantsEnded = state !== "open"
    const myWork = new Set(
        isMine || !rights.view
            ? Array.from(
                  find(PARTY, {partyId: me() || "_NA_", roleTypeId: ASSIGNEE})
                      .conditionDate("fromDate", "thruDate", ec.user.nowTimestamp)
                      .condition(is().makeCondition("statusId", "not-in", ["WeptDeclined", "WeptUnassigned"], true))
                      .selectField("workEffortId")
                      .list(),
                  row => row.workEffortId
              )
            : []
    )
    const reports = Array.from(
        find(REQUEST, {organizationPartyId: here, requestTypeEnumId: TYPE})
            .selectField("requestId,requestName,statusId,priority,requestDate,filedByPartyId,facilityId,lastUpdatedStamp")
            .orderBy("-requestDate,-requestId")
            .useCache(false)
            .limit(MOST)
            .list(),
        row => row.getMap()
    )
    const query = find(DETAIL, {organizationPartyId: here})
        .condition(is().makeCondition("isTemplate", "not-equals", "Y", true))
        .selectField(
            "workEffortId,workEffortName,statusId,priority,assetId,facilityId,holdReasonEnumId,cancelReasonEnumId,outcomeEnumId,maintenanceKindEnumId,actualStartDate,actualCompletionDate,estimatedStartDate,lastUpdatedStamp"
        )
        .orderBy("-workEffortId")
        .useCache(false)
        .limit(MOST)
    if (!wantsEnded) query.condition("statusId", "not-in", ENDED)
    if (!wantsOpen) query.condition("statusId", "in", ENDED)
    if (assetId) query.condition("assetId", assetId)
    if (facilityIds) query.condition("facilityId", "in", facilityIds.length ? facilityIds : [null])
    const orders = Array.from(query.list(), row => row.getMap())
    const links = Array.from(
        find(LINK)
            .condition(
                is().makeConditionExists(REQUEST, {requestId: "requestId"}, {organizationPartyId: here, requestTypeEnumId: TYPE})
            )
            .selectField("requestId,workEffortId")
            .useCache(false)
            .list()
    )
    const ordersById = byId(orders, "workEffortId")
    // of a report that was taken, the work order is the row
    const takenIds = new Set(links.length ? ordersAmong(links.map(row => row.workEffortId)) : [])
    const reportOfWork = new Map()
    const reportById = byId(reports, "requestId")
    const taken = new Map()
    for (const {requestId, workEffortId} of links) {
        if (!takenIds.has(workEffortId) || !reportById.has(requestId)) continue
        taken.set(requestId, workEffortId)
        const earlier = reportOfWork.get(workEffortId)
        const report = reportById.get(requestId)
        // who sees their own report alone has the row by it
        const isBetter =
            !earlier || (!rights.view && earlier.filedByPartyId !== me()) || ms(report.requestDate) < ms(earlier.requestDate)
        if (isBetter) reportOfWork.set(workEffortId, report)
    }
    const isOwn = report => !!report && !!me() && report.filedByPartyId === me()
    const found = []
    for (const order of ordersById.values()) {
        const report = reportOfWork.get(order.workEffortId) || null
        const isGiven = myWork.has(order.workEffortId)
        const isWhole = rights.view || isGiven
        if (!isWhole && !(isOwn(report) && rights.viewOwn)) continue
        if (isMine && !isGiven && !isOwn(report)) continue
        found.push({
            requestId: report?.requestId || null,
            workEffortId: order.workEffortId,
            name: (isWhole && order.workEffortName) || report?.requestName || order.workEffortName || "",
            state: stateOf(order.statusId),
            statusId: order.statusId,
            urgency: urgencyOf(order.priority),
            assetId: order.assetId || null,
            facilityId: order.facilityId || null,
            holdReasonEnumId: order.holdReasonEnumId || null,
            cancelReasonEnumId: order.cancelReasonEnumId || null,
            outcomeEnumId: order.outcomeEnumId || null,
            isService: order.maintenanceKindEnumId !== "MkCorrective",
            since: ms(
                report?.requestDate ??
                    order.actualStartDate ??
                    order.estimatedStartDate ??
                    order.actualCompletionDate ??
                    order.lastUpdatedStamp
            ),
            endedAt: ENDED.includes(order.statusId) ? ms(order.actualCompletionDate ?? order.lastUpdatedStamp) : null
        })
    }
    const aboutThing = assetId
        ? new Set(Array.from(find(ABOUT, {recordEntityName: ASSET, recordId: assetId}).list(), row => row.requestId))
        : null
    const places = facilityIds && new Set(facilityIds)
    for (const report of reports) {
        if (taken.has(report.requestId)) continue
        const isDropped = report.statusId === DROPPED
        const isEnded = isDropped || report.statusId === "ReqCompleted"
        if (isEnded ? !wantsEnded : !wantsOpen) continue
        if (!seesReports(rights) && !(isOwn(report) && rights.viewOwn)) continue
        if (isMine && !isOwn(report)) continue
        if (aboutThing && !aboutThing.has(report.requestId)) continue
        if (places && !places.has(report.facilityId)) continue
        found.push({
            requestId: report.requestId,
            workEffortId: null,
            name: report.requestName || "",
            state: stateOfRow({requestStatusId: report.statusId}),
            statusId: null,
            urgency: urgencyOf(report.priority),
            assetId: null,
            facilityId: report.facilityId || null,
            since: ms(report.requestDate),
            endedAt: isEnded ? ms(report.lastUpdatedStamp) : null
        })
    }
    return {rows: found, isCut: reports.length === MOST || orders.length === MOST}
}
// Those of these work efforts that are work orders
const ordersAmong = ids => Array.from(rowsIn(ORDER, "workEffortId", unique(ids)), row => row.workEffortId)
// What is urgent first where it is open, and then the newest; what has ended by when that was
const inOrder = (a, b) =>
    (a.endedAt == null ? 0 : 1) - (b.endedAt == null ? 0 : 1) ||
    (a.endedAt == null
        ? Number(b.urgency === "now") - Number(a.urgency === "now") || b.since - a.since
        : b.endedAt - a.endedAt) ||
    String(b.requestId || b.workEffortId).localeCompare(String(a.requestId || a.workEffortId))
// find: {repairList (each of all() with what it is of and who has it), count, pageIndex, pageSize, isCut (older ones were not looked through), most}
function list({organizationPartyId, words, pageIndex, pageSize, pageNoLimit, ...asked}) {
    const here = home(organizationPartyId)
    const rights = rightsIn(here)
    const parts = text(words).toLowerCase().split(/\s+/).filter(Boolean)
    const {rows: found, isCut} = all(asked, here, rights)
    const rows = found.filter(({name}) => parts.every(part => name.toLowerCase().includes(part))).sort(inOrder)
    const isWhole = pageNoLimit === true || pageNoLimit === "true"
    const size = isWhole ? Math.max(1, rows.length) : Math.min(1000, Math.max(1, Number(pageSize) || 20))
    const index = isWhole ? 0 : Math.max(0, Number(pageIndex) || 0)
    return {
        repairList: dressed(rows.slice(index * size, (index + 1) * size)),
        count: rows.length,
        pageIndex: index,
        pageSize: size,
        isCut,
        most: MOST,
        rights
    }
}
// Each with the name of the thing and the place that it is of
function placed(rows) {
    const open = rows.filter(row => !row.workEffortId).map(row => row.requestId)
    const about = new Map()
    for (const row of rowsIn(ABOUT, "requestId", open))
        if ([ASSET, FACILITY].includes(row.recordEntityName)) about.set(row.requestId, row)
    const withTarget = rows.map(row => {
        const target = row.workEffortId ? null : about.get(row.requestId)
        return target?.recordEntityName === ASSET ? {...row, assetId: target.recordId} : row
    })
    const things = byId(rowsIn(ASSET, "assetId", unique(withTarget.map(row => row.assetId).filter(Boolean))), "assetId")
    const places = byId(
        rowsIn(FACILITY, "facilityId", unique(withTarget.map(row => row.facilityId).filter(Boolean))),
        "facilityId"
    )
    return withTarget.map(row => ({
        ...row,
        thingName: row.assetId ? things.get(row.assetId)?.assetName || "" : null,
        placeName: row.facilityId ? places.get(row.facilityId)?.facilityName || "" : null
    }))
}
function dressed(rows) {
    const workIds = rows.map(row => row.workEffortId).filter(Boolean)
    const people = new Map()
    for (const row of workIds.length ? [...assigneesOf(workIds), ...assigneesOf(workIds, CONTRACTOR)] : [])
        people.set(row.workEffortId, (people.get(row.workEffortId) || []).concat(row))
    const names = lib.partyNames(
        unique(
            Array.from(people.values())
                .flat()
                .map(row => row.partyId)
        )
    )
    return placed(rows).map(row => {
        const mine = people.get(row.workEffortId) || []
        const named = role => mine.filter(each => each.roleTypeId === role).map(each => names[each.partyId] || "")
        return {
            ...row,
            assigneeNames: named(ASSIGNEE),
            contractorNames: named(CONTRACTOR),
            isMine: mine.some(each => each.roleTypeId === ASSIGNEE && each.partyId === me())
        }
    })
}

// ===== the search =====
// search: those with these words in their name, or in that of the thing or the place that they are of, and the one with this number, as the lists have them: {repairList, hasMore}. What has that
// number or is called so comes first, what is open before what is done, and what was dropped after all else
function search({organizationPartyId, text: words, limit}) {
    const here = home(organizationPartyId)
    const sought = text(words).toLowerCase()
    const size = Math.min(50, Math.max(1, Number(limit) || 5))
    if (!sought) return {repairList: [], hasMore: false}
    const parts = sought.split(/\s+/)
    const number = sought.replace(/^#/, "")
    const has = (...names) => parts.every(part => names.some(name => (name || "").toLowerCase().includes(part)))
    const rankOf = ({requestId, workEffortId, name, thingName, placeName}) => {
        const called = name.toLowerCase()
        if ([requestId, workEffortId].some(id => id && id.toLowerCase() === number)) return 0
        if (called === sought) return 1
        if (called.startsWith(sought)) return 2
        return has(name) ? 3 : has(name, thingName, placeName) ? 4 : null
    }
    const last = row => Number(row.state === "skipped")
    const found = placed(all({state: "all"}, here, rightsIn(here)).rows)
        .map(row => ({...row, rank: rankOf(row)}))
        .filter(row => row.rank != null)
        .sort((a, b) => last(a) - last(b) || a.rank - b.rank || inOrder(a, b))
    return {repairList: found.slice(0, size).map(({rank, ...row}) => row), hasMore: found.length > size}
}

// ===== a person's day =====
const OF_PERSON = "mantle.work.effort.WorkEffortAndParty"
const DAY_FIELDS = "workEffortId,workEffortName,statusId,priority,estimatedStartDate,estimatedCompletionDate"
// What the user has in the household and has not ended, by one find, as the badge asks it at every push: rows of DAY_FIELDS, each once, with isPutOff
function mine(here) {
    const rows = find(OF_PERSON, {
        partyId: me() || "_NA_",
        roleTypeId: ASSIGNEE,
        organizationPartyId: here,
        purposeEnumId: PURPOSE
    })
        .condition("statusId", "not-in", ENDED)
        .condition(is().makeCondition("partyStatusId", "not-in", ["WeptDeclined", "WeptUnassigned"], true))
        .condition(is().makeCondition("isTemplate", "not-equals", "Y", true))
        .conditionDate("fromDate", "thruDate", ec.user.nowTimestamp)
        .selectField(DAY_FIELDS + ",snoozedThruDate")
        .useCache(false)
        .list()
    const found = new Map()
    for (const row of Array.from(rows, each => each.getMap())) {
        const isPutOff = ms(row.snoozedThruDate) > ms(ec.user.nowTimestamp) || !!found.get(row.workEffortId)?.isPutOff
        found.set(row.workEffortId, {...row, isPutOff})
    }
    return Array.from(found.values())
}
// What nobody has and somebody should take: what cannot wait, reported or already work, and the work of a plan whose day has come (before: the end of today). The newest, and no more than a day can show; rows
// as of mine, or {requestId, requestName} of what is only reported. Whether the user may see or take one is not said here: read asks it of each
const MOST_OF_DAY = 30
function unclaimed(here, before) {
    const isUrgent = is().makeCondition("priority", "less-equals", 3)
    const isPlans = [
        is().makeCondition("sourceEnumId", "equals", "MsrcSchedule"),
        is().makeCondition("estimatedStartDate", "less", before)
    ]
    const orders = Array.from(
        find(DETAIL, {organizationPartyId: here})
            .condition(is().makeCondition("isTemplate", "not-equals", "Y", true))
            .condition("statusId", "not-in", ENDED)
            .condition(is().makeCondition([isUrgent, is().makeCondition(isPlans, "and")], "or"))
            .selectField(DAY_FIELDS)
            .orderBy("-workEffortId")
            .useCache(false)
            .limit(MOST)
            .list(),
        row => row.getMap()
    )
    const ids = orders.map(row => row.workEffortId)
    const held = new Set([...assigneesOf(ids), ...assigneesOf(ids, CONTRACTOR)].map(row => row.workEffortId))
    const free = orders.filter(row => !held.has(row.workEffortId)).slice(0, MOST_OF_DAY)
    const later = free.length
        ? find("mantle.work.effort.WorkEffortSnooze", {partyId: me() || "_NA_"})
              .condition(is().makeCondition("snoozedThruDate", "greater", ec.user.nowTimestamp))
              .useCache(false)
              .list()
        : []
    const putOff = new Set(Array.from(later, row => row.workEffortId))
    const reports = Array.from(
        find(REQUEST, {organizationPartyId: here, requestTypeEnumId: TYPE})
            .condition("statusId", "not-in", [DROPPED, "ReqCompleted"])
            .condition(isUrgent)
            .selectField("requestId,requestName")
            .orderBy("-requestDate,-requestId")
            .useCache(false)
            .limit(MOST)
            .list(),
        row => row.getMap()
    )
    const links = Array.from(
        rowsIn(
            LINK,
            "requestId",
            reports.map(row => row.requestId)
        )
    )
    const isOrder = new Set(links.length ? ordersAmong(links.map(row => row.workEffortId)) : [])
    const taken = new Set(links.filter(row => isOrder.has(row.workEffortId)).map(row => row.requestId))
    return [
        ...reports.filter(row => !taken.has(row.requestId)).slice(0, MOST_OF_DAY),
        ...free.map(row => ({...row, isPutOff: putOff.has(row.workEffortId)}))
    ]
}

// ===== who left =====
// The open work of the household that somebody had who does not live there now, a guest neither, and that nobody has: [{workEffortId, name, formerPartyId}]. What a contact still comes for has somebody
function leftBehind(here) {
    const people = households.peopleOf(here)
    const orders = Array.from(
        find(DETAIL, {organizationPartyId: here})
            .condition(is().makeCondition("isTemplate", "not-equals", "Y", true))
            .condition("statusId", "not-in", ENDED)
            .selectField("workEffortId,workEffortName")
            .orderBy("workEffortId")
            .useCache(false)
            .limit(MOST)
            .list()
    )
    const ids = orders.map(row => row.workEffortId)
    const held = new Set([...assigneesOf(ids), ...assigneesOf(ids, CONTRACTOR)].map(row => row.workEffortId))
    const had = new Map()
    for (const row of Array.from(rowsIn(PARTY, "workEffortId", ids)).filter(row => row.roleTypeId === ASSIGNEE)) {
        const last = had.get(row.workEffortId)
        if (!last || (ms(row.thruDate) ?? 0) > (ms(last.thruDate) ?? 0)) had.set(row.workEffortId, row)
    }
    return orders.flatMap(({workEffortId, workEffortName}) => {
        const formerPartyId = had.get(workEffortId)?.partyId
        const isLeft = formerPartyId && !held.has(workEffortId) && !people.includes(formerPartyId)
        return isLeft ? [{workEffortId, name: workEffortName || "", formerPartyId}] : []
    })
}
// Who is on a repair is part of what a page has read, and a step of the work alone counts its revision: whoever ends or starts a part in it calls this
function touch(workEffortId) {
    const row = find(ORDER, {workEffortId}).useCache(false).forUpdate(true).one()
    if (row) lib.uncheckedCall("update#" + ORDER, {workEffortId, revision: Number(row.revision || 0) + 1})
}

// ===== a thing that does not work properly =====
// Of these things those that do not work properly since the last repair that said so: a Map of assetId to the workEffortId that did. It says nothing of who or why, so who sees the thing is told
function brokenSince(assetIds, here) {
    const last = new Map()
    if (!assetIds.length) return last
    const rows = find(DETAIL, {organizationPartyId: here})
        .condition("assetId", "in", assetIds)
        .condition("statusId", "in", DONE)
        .condition("dispositionEnumId", "is-not-null", null)
        .selectField("workEffortId,assetId,dispositionEnumId,actualCompletionDate")
        .orderBy("-actualCompletionDate,-workEffortId")
        .useCache(false)
        .list()
    for (const row of Array.from(rows)) if (!last.has(row.assetId)) last.set(row.assetId, row)
    return new Map(
        Array.from(last.values())
            .filter(row => row.dispositionEnumId === "MdispRestricted")
            .map(row => [row.assetId, row.workEffortId])
    )
}

// ===== files =====
// Whether the user may change the files of a repair's record, and those that somebody else added; null where the record is none of a household's. What was reported gets more from who reported
// it while it is open, and what was done also afterwards, as a bill comes later, from who plans repairs or has it
function filesOf(recordEntityName, recordId) {
    const row = [REQUEST, WORK].includes(recordEntityName)
        ? fresh(recordEntityName, {[recordEntityName === REQUEST ? "requestId" : "workEffortId"]: recordId})
        : null
    const isOne =
        recordEntityName === REQUEST
            ? row?.requestTypeEnumId === TYPE && households.isHousehold(row.organizationPartyId)
            : isRepair(row)
    if (!isOne) return null
    try {
        const repair = read(recordEntityName === REQUEST ? {requestId: recordId} : {workEffortId: recordId})
        const {rights, isGiven, isReporter} = repair
        const isOpen = ["toDo", "working", "waiting"].includes(stateOfRepair(repair))
        const isWorker = rights.plan || rights.supervise || (rights.execute && isGiven)
        return {adds: isWorker || (isReporter && rights.report && isOpen), changesOthers: rights.plan || rights.supervise}
    } catch (error) {
        if (lib.reasonCode(error)) return {adds: false, changesOthers: false}
        throw error
    }
}

;({
    ...{REQUEST, WORK, ORDER, DETAIL, LINK, PARTY, ASSET, FACILITY, TYPE, CONTRACTOR, ASSIGNEE, DONE, ENDED, DROPPED, URGENCY},
    ...{
        home,
        rightsIn,
        read,
        sees,
        isForAnyone,
        recordOf,
        aboutOf,
        revisionOf,
        stateOfRepair,
        urgencyOf,
        assigneesOf,
        reportsOf,
        takenAs
    },
    ...{hold, lock, touch, list, search, mine, unclaimed, leftBehind, brokenSince, filesOf}
})
