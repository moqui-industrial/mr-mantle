// The closing rules of a work item (WorkItems.js), whatever completes or cancels it: it is not completed while a sub-item or an
// item that blocks it is open, nor cancelled while a sub-item is, and completing it completes its duplicates. Work.eecas.xml
// holds every write to them (guard, closeDuplicates); set#TaskStatus, CalDAV and a commit's keyword ask first (refusal), for
// an answer in place of an error.
//
// A refusal names an item to those who may open it, and tells staff the number of the others. One outside the organization (a
// client contact, an account of a public tracker) is told neither names nor numbers, only that other work is open; so is a
// change with no user, whose answer is in the log.
//
// Not inert: what the user may see is asked for each call.
const {find, blank, statusText} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {denied} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {WORK, DONE, itemsOf, itemOf, ownAccess, nameOf} = ec.resource.script(
    "component://mr-mantle/service/mantle/work/WorkItems.js"
)
const ASSOC = WORK + "Assoc"
const COMPLETE = ["WeComplete", "WeClosed"]
const NAMED = 5
const L = (text, values) => ec.resource.expand(text, "", values || {})
const completes = (from, to) => COMPLETE.includes(to) && !COMPLETE.includes(from)
const cancels = (from, to) => to === "WeCancelled" && from !== to
// the ids at the other end of an item's links of a type that are in effect
const linked = (type, field, workEffortId, other) =>
    Array.from(
        find(ASSOC, {[field]: workEffortId, workEffortAssocTypeEnumId: type})
            .conditionDate("fromDate", "thruDate", ec.user.nowTimestamp)
            .list(),
        row => row[other]
    )

// The open sub-items, at any depth: one under a done sub-item counts too.
function openBelow(workEffortId) {
    const open = []
    const seen = new Set([workEffortId])
    let level = [workEffortId]
    while (level.length) {
        const ids = Array.from(
            find(WORK).condition("parentWorkEffortId", "in", level).selectField("workEffortId").orderBy("sequenceNum").list(),
            row => row.workEffortId
        ).filter(id => !seen.has(id))
        for (const id of ids) seen.add(id)
        const items = itemsOf(ids)
        level = ids.filter(id => items.has(id))
        open.push(...level.map(id => items.get(id)).filter(row => !DONE.includes(row.statusId)))
    }
    return open
}
function openBlockers(workEffortId) {
    const ids = linked("WeatDependsOn", "workEffortId", workEffortId, "toWorkEffortId")
    return ids.length
        ? Array.from(find(WORK).condition("workEffortId", "in", ids).orderBy("workEffortId").list()).filter(
              row => !DONE.includes(row.statusId)
          )
        : []
}
// The items by key and name, and only the number of those the user may not see.
function listed(rows, access) {
    const shown = rows.filter(row => access[row.workEffortId]?.visible)
    const parts = shown.slice(0, NAMED).map(nameOf)
    if (shown.length > NAMED) parts.push(L("${count} more", {count: shown.length - NAMED}))
    if (rows.length > shown.length) parts.push(L("${count} you may not see", {count: rows.length - shown.length}))
    return parts.join(", ")
}
// Why the work item may not go to a status, as a message for the user; null when it may, and for work that is no work item.
function refusal(workEffortId, statusId, fromStatusId) {
    const item = itemOf(workEffortId)
    const from = fromStatusId === undefined ? item?.statusId : fromStatusId
    if (!item || (!completes(from, statusId) && !cancels(from, statusId))) return null
    const below = openBelow(workEffortId)
    const blockers = statusId === "WeCancelled" ? [] : openBlockers(workEffortId)
    if (!below.length && !blockers.length) return null
    const {staff, access} = ownAccess(below.concat(blockers).map(row => row.workEffortId))
    if (!staff)
        return L(
            statusId === "WeCancelled"
                ? "It cannot be cancelled yet: other work under it is still open"
                : "It cannot be completed yet: other work on it is still open"
        )
    const reasons = []
    if (below.length) reasons.push(L("open sub-items: ${items}", {items: listed(below, access)}))
    if (blockers.length) reasons.push(L("blocked by: ${items}", {items: listed(blockers, access)}))
    return L(
        statusId === "WeCancelled"
            ? "${workEffortId} cannot be cancelled yet; ${reasons}"
            : "${workEffortId} cannot be completed yet; ${reasons}",
        {workEffortId, reasons: reasons.join("; ")}
    )
}
// Refuses a write that closes a work item against the rules.
function guard(workEffortId, fromStatusId, statusId) {
    const message = refusal(workEffortId, statusId, fromStatusId)
    if (message) denied("OPEN_WORK", message)
}
// Whether a task repeats: it, or the series it was made for, has a rule.
function repeats(workEffortId) {
    const link = find(WORK + "RecurrenceInstance", {workEffortId}).one()
    return [workEffortId, link?.seriesWorkEffortId].some(
        id => id && !blank(find(WORK + "Recurrence", {workEffortId: id}).one()?.rrule)
    )
}
// Why a duplicate stays open when its item is completed, null when it is completed too.
function heldOpen(row, canUpdate) {
    const id = row.workEffortId
    if (!canUpdate) return L("you may not change it")
    if (repeats(id)) return L("it repeats, and completing it makes the next one")
    if (!find("moqui.basic.StatusFlowTransition", {statusId: row.statusId, toStatusId: "WeComplete"}).count())
        return L("it does not go from ${status} to Complete", {status: L(statusText(row.statusId))})
    return refusal(id, "WeComplete")
}
// Completes the open duplicates of an item just completed, with its resolution, by the service every completion runs, so its
// rules hold for them too. One the user may not change, that repeats, or that the closing rules hold open stays open, and who
// may see it is told so. A change with no user has nobody's rights: it completes those of the item's own project.
function closeDuplicates(workEffortId, resolutionEnumId) {
    const item = itemOf(workEffortId)
    if (!item) return
    const duplicates = Array.from(
        itemsOf(linked("WeatDuplicates", "toWorkEffortId", workEffortId, "workEffortId")).values()
    ).filter(row => !DONE.includes(row.statusId))
    if (!duplicates.length) return
    const {staff, access} = ownAccess(duplicates.map(row => row.workEffortId))
    const project = row => row.rootWorkEffortId || null
    // one outside the organization is told once, of what they may see, with neither names nor numbers
    const told = new Set()
    const tell = (row, named, general) => {
        if (access[row.workEffortId]?.visible) told.add(staff ? named : general)
    }
    for (const row of duplicates) {
        const id = row.workEffortId
        const held = heldOpen(row, ec.user.userId ? !!access[id]?.canUpdate : !!project(item) && project(row) === project(item))
        if (held) {
            ec.logger.info("Work item " + id + ", a duplicate of " + workEffortId + ", stays open: " + held)
            tell(
                row,
                L("Its duplicate ${name} stays open: ${reason}", {name: nameOf(row), reason: held}),
                L("Other work marked as a duplicate of it stays open")
            )
            continue
        }
        ec.service
            .sync()
            .name("update#" + WORK)
            .parameters({workEffortId: id, statusId: "WeComplete", resolutionEnumId, actualCompletionDate: ec.user.nowTimestamp})
            .disableAuthz()
            .call()
        if (ec.message.hasError()) return
        tell(
            row,
            L("Its duplicate ${name} is complete too", {name: nameOf(row)}),
            L("Work marked as a duplicate of it is complete too")
        )
    }
    for (const message of told) ec.message.addMessage(message)
}
// The ids in the order a bulk change closes them: a sub-item before those it is under, a blocker before what it blocks.
function order(workEffortIds) {
    const ids = Array.from(new Set(workEffortIds))
    const chosen = new Set(ids)
    const before = new Map(ids.map(id => [id, []]))
    const parents = new Map()
    const parentOf = id => {
        if (!parents.has(id)) parents.set(id, find(WORK, {workEffortId: id}).one()?.parentWorkEffortId || null)
        return parents.get(id)
    }
    for (const id of ids) {
        const seen = new Set([id])
        for (let above = parentOf(id); above && !seen.has(above); above = parentOf(above)) {
            seen.add(above)
            if (chosen.has(above)) before.get(above).push(id)
        }
        before.get(id).push(...linked("WeatDependsOn", "workEffortId", id, "toWorkEffortId").filter(other => chosen.has(other)))
    }
    const out = []
    const placed = new Set()
    const place = id => {
        if (placed.has(id)) return
        placed.add(id)
        before.get(id).forEach(place)
        out.push(id)
    }
    ids.forEach(place)
    return out
}

;({refusal, guard, closeDuplicates, order, completes, cancels})
