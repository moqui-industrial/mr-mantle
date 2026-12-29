// The closing rules of a work item (WorkItems.js), whatever completes or cancels it: it is not completed while a sub-item or an
// item that blocks it is open, nor cancelled while a sub-item is, and completing it completes its duplicates. Work.eecas.xml
// holds every write to them (guard, closeDuplicates); set#TaskStatus, CalDAV and a commit's keyword ask first (refusal), for
// an answer in place of an error. The duplicates are completed after the item, each in a transaction of its own, so no
// transaction holds an item and its duplicate, and two that duplicate each other may be completed at once. Those of the items
// of a bulk action or an import (together) are completed at its end, so an item it completes itself is not first completed as
// another's duplicate.
//
// A refusal names an item to those who may open it, and tells staff the number of the others. One outside the organization (a
// client contact, an account of a public tracker) is told neither names nor numbers, only that other work is open; so is a
// change with no user, whose answer is in the log.
//
// Not inert: what the user may see is asked for each call.
const {find, blank, unique} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {denied} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {WORK, DONE, itemsOf, itemOf, ownAccess, nameOf, refOf} = ec.resource.script(
    "component://mr-mantle/service/mantle/work/WorkItems.js"
)
const notices = ec.resource.script("component://mr-mantle/service/mantle/work/WorkNotices.js")
const ASSOC = WORK + "Assoc"
const COMPLETED = "WorkClosing|completed"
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
    const {staff, access} = ownAccess(
        below.concat(blockers).map(row => row.workEffortId),
        item
    )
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
        {workEffortId: refOf(item), reasons: reasons.join("; ")}
    )
}
// Of many items those that may not be completed yet, as refusal says of one: for a list that shows what may be done now, with a find for each
// level of sub-items and none for each item.
function heldOf(workEffortIds) {
    const ids = unique(workEffortIds).map(String)
    const held = new Set()
    if (!ids.length) return held
    const seen = new Set()
    // the items of the list that each work effort of a level is under
    let level = new Map(ids.map(id => [id, [id]]))
    while (level.size) {
        const rows = Array.from(
            find(WORK).condition("parentWorkEffortId", "in", Array.from(level.keys())).selectField("workEffortId,parentWorkEffortId").list()
        )
        const items = itemsOf(rows.map(row => row.workEffortId))
        const below = new Map()
        for (const {workEffortId, parentWorkEffortId} of rows) {
            if (!items.has(workEffortId)) continue
            const above = level.get(parentWorkEffortId).filter(id => id !== workEffortId && !seen.has(id + "|" + workEffortId))
            for (const id of above) seen.add(id + "|" + workEffortId)
            if (!DONE.includes(items.get(workEffortId).statusId)) for (const id of above) held.add(id)
            if (above.length) below.set(workEffortId, above)
        }
        level = below
    }
    const blocks = Array.from(
        find(ASSOC, {workEffortAssocTypeEnumId: "WeatDependsOn"})
            .condition("workEffortId", "in", ids)
            .conditionDate("fromDate", "thruDate", ec.user.nowTimestamp)
            .selectField("workEffortId,toWorkEffortId")
            .list()
    )
    if (!blocks.length) return held
    const open = Array.from(
        find(WORK)
            .condition("workEffortId", "in", unique(blocks.map(row => row.toWorkEffortId)))
            .selectField("workEffortId,statusId")
            .list()
    )
        .filter(row => !DONE.includes(row.statusId))
        .map(row => row.workEffortId)
    for (const {workEffortId, toWorkEffortId} of blocks) if (open.includes(toWorkEffortId)) held.add(workEffortId)
    return held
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
// The open duplicates of an item.
const openDuplicates = workEffortId =>
    Array.from(itemsOf(linked("WeatDuplicates", "toWorkEffortId", workEffortId, "workEffortId")).values()).filter(
        row => !DONE.includes(row.statusId)
    )
const afterCommit = item =>
    ec.service.special().name("mantle.work.TaskServices.complete#Duplicates").parameters(item).runOnCommit()
// The open duplicates of an item just completed are completed as soon as its transaction has committed (completeDuplicates),
// or in together once its body is done.
function closeDuplicates(workEffortId, resolutionEnumId) {
    if (!itemOf(workEffortId) || !openDuplicates(workEffortId).length) return
    const completed = ec.context.sharedMap[COMPLETED]
    if (completed) ec.context.sharedMap[COMPLETED] = completed.concat([{workEffortId, resolutionEnumId}])
    else afterCommit({workEffortId, resolutionEnumId})
}
// Completes the duplicates of the items completed in together so far: now for one that is committed, else once the transaction
// in place is. One that fails is logged, and the others go on.
function settle() {
    while (ec.context.sharedMap[COMPLETED].length) {
        const items = Array.from(ec.context.sharedMap[COMPLETED])
        ec.context.sharedMap[COMPLETED] = []
        for (const item of items)
            try {
                const isComplete = () => COMPLETE.includes(itemOf(item.workEffortId)?.statusId)
                if (ec.transaction.runRequireNew(null, "A completed work item was not read", isComplete))
                    completeDuplicates(item.workEffortId, item.resolutionEnumId)
                else if (isComplete()) afterCommit(item)
            } catch (error) {
                ec.logger.error("The duplicates of work item " + item.workEffortId + " were not completed: " + error)
            }
    }
}
// Runs body, a change of several items that may complete them, whether in a transaction or each in its own: what it changes, the
// duplicates of the items it completes too, is told in one notice a user (WorkNotices.js together).
function together(body) {
    if (ec.context.sharedMap[COMPLETED]) return body()
    return notices.together(() => {
        ec.context.sharedMap[COMPLETED] = []
        try {
            return body()
        } finally {
            try {
                settle()
            } finally {
                ec.context.sharedMap[COMPLETED] = null
            }
        }
    })
}
// Completes a duplicate in a transaction of its own; why it stays open, null when it is complete.
function complete(workEffortId, resolutionEnumId) {
    ec.message.pushErrors()
    try {
        ec.service
            .sync()
            .name("mantle.work.TaskServices.set#TaskStatus")
            .parameters({workEffortId, statusId: "WeComplete", resolutionEnumId})
            .requireNewTransaction(true)
            .disableAuthz()
            .call()
        return ec.message.hasError() ? ec.message.getErrorsString().trim() : null
    } catch (error) {
        return String(error.message || error)
    } finally {
        ec.message.clearErrors()
        ec.message.popErrors()
    }
}
// The work of complete#Duplicates: completes the open duplicates of a completed item, with its resolution, each in a
// transaction of its own by the service a user's completion runs, so its rules hold for each and one they refuse stops neither
// the item nor the others. That one stays open, as does one the user may not change or that repeats, and who may see it is
// told so; one outside the organization is told nothing. A change with no user has nobody's rights: it completes those of the
// item's own project. What it changes, the duplicates of each too, is told in one notice a user.
function completeDuplicates(workEffortId, resolutionEnumId) {
    const item = itemOf(workEffortId)
    const duplicates = new Map((item ? openDuplicates(workEffortId) : []).map(row => [row.workEffortId, row]))
    if (!duplicates.size) return
    const {staff, access} = ownAccess(duplicates.keys(), item)
    const project = row => row.rootWorkEffortId || null
    const mayChange = row =>
        ec.user.userId ? !!access[row.workEffortId]?.canUpdate : !!project(item) && project(row) === project(item)
    together(() => {
        for (const id of order(duplicates.keys())) {
            const row = duplicates.get(id)
            // completed meanwhile, as a duplicate of one completed here
            if (DONE.includes(itemOf(id)?.statusId)) continue
            const held = !mayChange(row)
                ? L("you may not change it")
                : repeats(id)
                  ? L("it repeats, and completing it makes the next one")
                  : complete(id, resolutionEnumId)
            settle()
            if (held) ec.logger.info("Work item " + id + ", a duplicate of " + workEffortId + ", stays open: " + held)
            if (!staff || !access[id]?.visible) continue
            const values = {name: nameOf(row), workEffortId, reason: held}
            ec.message.addMessage(
                held
                    ? L("${name}, a duplicate of ${workEffortId}, stays open: ${reason}", values)
                    : L("${name}, a duplicate of ${workEffortId}, is complete too", values)
            )
        }
    })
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

;({refusal, heldOf, guard, closeDuplicates, completeDuplicates, together, order, completes, cancels})
