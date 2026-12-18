// A work center's time for planning and scheduling (design-manufacturing ProductionSchedule and Capacity, §12 M5; impl-manufacturing
// P12): its work hours from its calendar (the WetAvailable work efforts, recurring ones expanded by get#EventInstances), less
// the holidays of its calendar and of its organization (WepHoliday); its offline intervals (the production stops at the
// center, and the outages of the center or of equipment located at it: ResourceUnavailability, actual or planned); its
// parallel slots and efficiency; and the open operations at it with their standard hours. Every interval is epoch millis
// [from, thru). A center with no calendar works around the clock, and that is named as missing data by its callers. A stop
// still open counts until now; an outage still open counts to the end of the range (only Maintenance ends it, F-P11-4). A
// stop or outage takes the whole center for its interval (a line stops with its equipment). The module keeps no state between
// calls: a caller makes a context (forCall) for its caches. A holiday's day starts in the calendar's time zone (Calendar.timeZone,
// else the user's) and a recurring shift expands in its recurrence's zone (else the user's), so a plant's calendar with its
// zone reads alike to users in any zone (F-P12-1). The interval functions and a calendar's work hours less holidays are the
// shared business time module's (BusinessTime.js, impl-customer-service P4, F65), which Customer Service's service levels use.
const standards = ec.resource.script("component://mr-mantle/service/mantle/work/RoutingStandards.js")
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {find, one, rows, ms, dateText} = lib
const policy = ec.resource.script("component://mr-mantle/service/mantle/product/MethodPolicy.js")
const businessTime = ec.resource.script("component://mr-mantle/service/mantle/work/BusinessTime.js")
const {merge, subtract, intersect, length, hoursOf, dayStartIn} = businessTime

const FACILITY = "mantle.facility.Facility"
const CENTER = "mantle.work.production.WorkCenter"
const CAPACITY = "mantle.work.production.WorkCenterCapacity"
const WORK = "mantle.work.effort.WorkEffort",
    RUN_WORK = "mantle.work.production.WorkEffortAndProduction"
const LINE = "mantle.work.production.ProductionRunLine"
const DOWNTIME = "mantle.work.production.ProductionDowntime"
const OUTAGE = "mantle.work.effort.ResourceUnavailability"
// the operations of a released run that still take a center's time
const openStatuses = ["WeApproved", "WeInProgress", "WeOnHold"]
const hourMs = 3600000
const dayMs = 24 * hourMs

const {blank} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const decimal = value => toDecimal(value == null || value === "" ? 0 : value)
const rounded = value => Math.round(value * 100) / 100
const wall = millis => ec.l10n.format(new Date(Number(millis)), "yyyy-MM-dd HH:mm")
const dayOf = millis => ec.l10n.format(new Date(Number(millis)), "yyyy-MM-dd")
const dayStart = day => ms(ec.l10n.parseTimestamp(String(day).slice(0, 10) + " 00:00:00.000", "yyyy-MM-dd HH:mm:ss.SSS"))
const facilityName = facility => (facility ? facility.facilityName || facility.facilityId : "")

// ===== the call's context =====
function forCall() {
    // extraOffline: blocks not recorded yet that a preview counts as offline, by work center
    return {centers: new Map(), calendars: new Map(), offline: new Map(), runs: new Map(), standards: new Map(), outputs: new Map(), extraOffline: {}}
}

// A center: its facility, WorkCenter row, parallel slots in effect at the date (one when none is set) and efficiency.
function centerOf(ctx, facilityId, date = ec.user.nowTimestamp) {
    const key = facilityId + "|" + ms(date)
    if (ctx.centers.has(key)) return ctx.centers.get(key)
    const facility = facilityId ? one(FACILITY, {facilityId}) : null
    const workCenter = facility ? one(CENTER, {facilityId}) : null
    let center = null
    if (facility && workCenter) {
        const slots = rows(CAPACITY, {facilityId})
            .filter(row => row.capacityBasisEnumId === "WccbSlots" && !row.productId && !row.productTypeEnumId)
            .filter(row => lib.active(row, date))
            .map(row => Number(row.parallelSlots || 0))
        center = {
            facilityId,
            facility,
            workCenter,
            facilityName: facilityName(facility),
            organizationPartyId: facility.ownerPartyId,
            parallelSlots: slots.length ? Math.max(1, ...slots) : 1,
            slotsConfigured: slots.length > 0,
            efficiency: workCenter.efficiencyPercent == null ? 100 : decimal(workCenter.efficiencyPercent).toNumber(),
            calendarId: workCenter.calendarId || null,
            // the plant's zone: its calendar's (F-P12-1), else the user's; a recurrence expands in its own zone
            timeZone:
                (workCenter.calendarId && one("mantle.work.calendar.Calendar", {calendarId: workCenter.calendarId})?.timeZone) ||
                null
        }
    }
    ctx.centers.set(key, center)
    return center
}

// The center's work hours from fromMs to thruMs, less holidays: {configured, work, holidays: [{fromMs, thruMs, name}]}, on its
// calendar in the plant's zone with its organization's holidays (BusinessTime.calendarOf).
function calendarOf(ctx, center, fromMs, thruMs) {
    return businessTime.calendarOf(
        ctx,
        {
            key: center.facilityId,
            calendarId: center.calendarId,
            timeZone: center.timeZone,
            organizationPartyId: center.organizationPartyId
        },
        fromMs,
        thruMs
    )
}

// The center's offline intervals overlapping fromMs to thruMs: its production stops (not corrected) and the outages of the
// center or of equipment located at it, each {fromMs, thruMs, kind, reasonText, sourceId, open, awaitingApproval}.
function offlineOf(ctx, center, fromMs, thruMs) {
    const key = center.facilityId + "|" + fromMs + "|" + thruMs
    if (ctx.offline.has(key)) return ctx.offline.get(key)
    const now = ms(ec.user.nowTimestamp)
    const factory = ec.entity.conditionFactory
    const overlapping = query =>
        query
            .condition("fromDate", "less", new Date(thruMs))
            .condition(
                factory.makeCondition(
                    [
                        factory.makeCondition("thruDate", "is-null", null),
                        factory.makeCondition("thruDate", "greater", new Date(fromMs))
                    ],
                    "or"
                )
            )
    const out = []
    for (const stop of Array.from(
        overlapping(find(DOWNTIME).condition("facilityId", center.facilityId))
            .condition("statusId", "not-equals", "PdtCorrected")
            .list()
    )) {
        if (stop.supersededByDowntimeId) continue
        const open = stop.thruDate == null
        const reasons = rows("mantle.work.production.ProductionReason", {
            organizationPartyId: stop.organizationPartyId || "_NA_",
            reasonCode: stop.reasonCode || "_NA_"
        })
        const reason = reasons.find(row => lib.active(row, stop.fromDate)) || reasons[0]
        out.push({
            fromMs: ms(stop.fromDate),
            thruMs: open ? Math.max(now, ms(stop.fromDate)) : ms(stop.thruDate),
            kind: "downtime",
            kindText: stop.plannedStop === "Y" ? "Planned stop" : "Stop",
            reasonText: reason?.reasonName || stop.reasonCode || "Stop",
            description: stop.description || "",
            sourceId: stop.productionDowntimeId,
            open,
            awaitingApproval: stop.approvalRequired === "Y" && !stop.approvedDate
        })
    }
    const assetIds = Array.from(
        find("mantle.product.asset.Asset", {facilityId: center.facilityId}).selectField("assetId").list()
    ).map(row => row.assetId)
    // the center and the facilities above it: a blackout of its plant or building covers it (the one availability read,
    // impl-maintenance P15; design-maintenance §7.1 "facility blocks include descendants")
    const centerAndAbove = [center.facilityId]
    for (let row = center.facility; row?.parentFacilityId && centerAndAbove.length < 12;) {
        if (centerAndAbove.includes(row.parentFacilityId)) break
        centerAndAbove.push(row.parentFacilityId)
        row = one(FACILITY, {facilityId: row.parentFacilityId})
    }
    const resourceConditions = [factory.makeCondition("facilityId", "in", centerAndAbove)]
    if (assetIds.length) resourceConditions.push(factory.makeCondition("assetId", "in", assetIds))
    for (const outage of Array.from(
        // the outages in force: a corrected row is history (impl-maintenance P5)
        overlapping(find(OUTAGE))
            .condition(factory.makeCondition(resourceConditions, "or"))
            .condition("supersededByUnavailabilityId", "is-null", null)
            .list()
    )) {
        // a stop's outage is the stop's interval already when it is the same; an outage still open runs to the range's end
        const open = outage.thruDate == null
        const planned = outage.unavailabilityKindEnumId === "RukPlanned"
        out.push({
            fromMs: ms(outage.fromDate),
            thruMs: open ? Math.max(thruMs, ms(outage.fromDate)) : ms(outage.thruDate),
            kind: planned ? "planned" : "outage",
            kindText: planned ? "Planned offline" : "Out of service",
            reasonText: outage.description || (planned ? "Planned offline" : "Equipment outage"),
            description: outage.assetId ? "Equipment " + outage.assetId : "",
            sourceId: outage.resourceUnavailabilityId,
            assetId: outage.assetId || null,
            open,
            awaitingApproval: false
        })
    }
    for (const extra of ctx.extraOffline[center.facilityId] || [])
        if (extra.fromMs < thruMs && extra.thruMs > fromMs) out.push(extra)
    // only what falls in the range (a stop still open counts until now, so it may end before the range starts)
    const result = out
        .filter(row => row.thruMs > row.fromMs && row.thruMs > fromMs && row.fromMs < thruMs)
        .sort((a, b) => a.fromMs - b.fromMs)
    ctx.offline.set(key, result)
    return result
}
const offlineIntervals = offline => merge(offline.map(row => [row.fromMs, row.thruMs]))

// The time the center can work from fromMs to thruMs: its work hours less its offline intervals.
function freeOf(ctx, center, fromMs, thruMs) {
    const calendar = calendarOf(ctx, center, fromMs, thruMs)
    const offline = offlineOf(ctx, center, fromMs, thruMs)
    return {calendar, offline, free: subtract(intersect(calendar.work, [[fromMs, thruMs]]), offlineIntervals(offline))}
}

// ===== operations =====
const runOf = (ctx, workEffortId) => {
    if (!workEffortId) return null
    if (!ctx.runs.has(workEffortId)) ctx.runs.set(workEffortId, one(RUN_WORK, {workEffortId}))
    return ctx.runs.get(workEffortId)
}
// A released run's operation: its run is a production run with a release date.
const runOfOperation = (ctx, operation) => {
    const run = runOf(ctx, operation.rootWorkEffortId || operation.parentWorkEffortId)
    return run && run.purposeEnumId === "WepProductionRun" && run.productionReleaseDate != null ? run : null
}

// The standard hours of a released operation: its routing operation's standards as of the run's method date, for the run's
// output quantity in the operation's batch unit; machine time where it has any, else labor time.
function operationHours(ctx, operation, run) {
    const date = run.productionMethodDate || run.productionReleaseDate
    const routingOperation = one(RUN_WORK, {workEffortId: operation.routingOperationWorkEffortId || "_NA_"})
    if (!routingOperation) throw new Error("its routing operation is not found")
    const standard = standards.forOperation(routingOperation, date, ctx.standards)
    if (!standard) throw new Error("its routing operation has no released standards on " + dateText(date))
    if (!ctx.outputs.has(run.workEffortId)) {
        const output = rows(LINE, {workEffortId: run.workEffortId, lineRoleEnumId: "PrlrOutput"})[0]
        ctx.outputs.set(run.workEffortId, output || null)
    }
    const output = ctx.outputs.get(run.workEffortId)
    if (!output) throw new Error("its work order has no output line")
    const quantity =
        standard.quantityUomId && output.quantityUomId && standard.quantityUomId !== output.quantityUomId
            ? policy.convert(output.quantity, output.quantityUomId, standard.quantityUomId, date).quantity
            : decimal(output.quantity)
    const batches =
        standard.batchQuantity && decimal(standard.batchQuantity).compare(0) > 0 ? quantity.divide(standard.batchQuantity) : quantity
    const machine = decimal(standard.machineSetupTime).add(decimal(standard.machineRunTime).multiply(batches))
    const labor = decimal(standard.setupTime).add(decimal(standard.runTime).multiply(batches))
    const time = machine.compare(0) > 0 ? machine : labor
    return policy.convert(time, standard.timeUomId || "TF_min", "TF_hr", date).quantity.toNumber()
}
// The open operations at the centers whose estimated dates overlap fromMs to thruMs, and with unscheduled true also those
// with no start date; only a released run's (a draft has none, and anything else at a center is not production work).
function openOperations(ctx, centerIds, fromMs, thruMs, unscheduled = false) {
    if (!centerIds.length) return []
    const factory = ec.entity.conditionFactory
    const dated = factory.makeCondition(
        [
            factory.makeCondition("estimatedStartDate", "less", new Date(thruMs)),
            factory.makeCondition(
                [
                    factory.makeCondition("estimatedCompletionDate", "is-null", null),
                    factory.makeCondition("estimatedCompletionDate", "greater", new Date(fromMs))
                ],
                "or"
            )
        ],
        "and"
    )
    const when = unscheduled
        ? factory.makeCondition([dated, factory.makeCondition("estimatedStartDate", "is-null", null)], "or")
        : dated
    return Array.from(
        find(RUN_WORK)
            .condition("workCenterFacilityId", "in", centerIds)
            .condition("workEffortTypeEnumId", "WetTask")
            .condition("statusId", "in", openStatuses)
            .condition(when)
            .orderBy("estimatedStartDate")
            .limit(2000)
            .list()
    ).filter(operation => runOfOperation(ctx, operation))
}
// An operation's interval: its estimated dates; with no end, its start and its hours.
function intervalOf(operation, hours) {
    const from = ms(operation.estimatedStartDate)
    if (from == null) return null
    let thru = ms(operation.estimatedCompletionDate)
    if (thru == null || thru <= from) thru = from + Math.max(hours || 0, 0) * hourMs
    return thru > from ? [from, thru] : [from, from + 1]
}

// The end of work of the given hours started at startMs on the center: the hours laid over its free time (work hours, not
// offline), at most a year on. With no free time left, null.
function endAfter(ctx, center, startMs, hours) {
    let left = Math.max(0, hours) * hourMs
    if (left === 0) return startMs
    let windowFrom = startMs
    for (let step = 0; step < 12; step++) {
        const windowThru = windowFrom + 31 * dayMs
        for (const [from, thru] of freeOf(ctx, center, windowFrom, windowThru).free) {
            if (thru <= startMs) continue
            const begin = Math.max(from, startMs)
            if (thru - begin >= left) return begin + left
            left -= thru - begin
        }
        windowFrom = windowThru
    }
    return null
}
// The first free moment of the center at or after startMs (within a year), or null.
function nextFree(ctx, center, startMs) {
    let windowFrom = startMs
    for (let step = 0; step < 12; step++) {
        const windowThru = windowFrom + 31 * dayMs
        const free = freeOf(ctx, center, windowFrom, windowThru).free.find(([, thru]) => thru > startMs)
        if (free) return Math.max(free[0], startMs)
        windowFrom = windowThru
    }
    return null
}
// The center's average work hours a day over the week from fromMs (its calendar, less holidays; 24 without one).
function workHoursPerDay(ctx, center, fromMs) {
    const calendar = calendarOf(ctx, center, fromMs, fromMs + 7 * dayMs)
    if (!calendar.configured) return 24
    return hoursOf(intersect(calendar.work, [[fromMs, fromMs + 7 * dayMs]])) / 7
}

;({
    hourMs,
    dayMs,
    openStatuses,
    blank,
    rounded,
    wall,
    dayOf,
    dayStart,
    dayStartIn,
    facilityName,
    merge,
    subtract,
    intersect,
    length,
    hoursOf,
    forCall,
    centerOf,
    calendarOf,
    offlineOf,
    offlineIntervals,
    freeOf,
    runOf,
    runOfOperation,
    operationHours,
    openOperations,
    intervalOf,
    endAfter,
    nextFree,
    workHoursPerDay
})
