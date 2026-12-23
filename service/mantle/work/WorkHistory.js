// The history of a work item (WorkItems.js): every change of it, with who made it, when, and the old and new value, from the
// entity audit log. The entities log the status, the resolution, the hours, points and parent, and the start and end of the
// rows that hold its people, links, plan items and labels. Its other fields (RECORDED) are logged by record, from the
// WorkItemHistory rule of Work.eecas.xml, and not by the entity: a production schedule, a calendar or a shipment writes the
// same fields of its own work efforts in bulk. A text is kept to its first 4000 characters, as the entity's own rows are.
//
// The changes one save made are one entry. The log does not say which save a row is of, so the rows of one user in one
// session that follow each other without a pause of two seconds are taken for one.
//
// An entry is made for the current user: a link, parent, project or plan item the user may not open in an app of their own is
// left out of it (WorkItems.js openable), and a change with nothing left to show is no part of the history.
//
// Not inert: what the user may see is asked for each call.
const {find, one, toMillis, blank, enumText, statusText} = ec.resource.script(
    "component://framework/service/org/moqui/ScriptLib.js"
)
const {WORK, itemOf, openable} = ec.resource.script("component://mr-mantle/service/mantle/work/WorkItems.js")
const {dateText} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const AUDIT = "moqui.entity.EntityAuditLog"
const ASSOC = WORK + "Assoc"
const PARTY = WORK + "Party"
const LABEL = WORK + "CategoryAppl"
const L = text => ec.l10n.localize(text)
const SAVE_GAP = 2000
const TEXT_LIMIT = 4000

// The fields of a work item in the order an entry has them: [label, kind of value]
const FIELDS = {
    workEffortName: ["Title", "text"],
    description: ["Description", "longText"],
    purposeEnumId: ["Type", "enum"],
    statusId: ["Status", "status"],
    resolutionEnumId: ["Resolution", "enum"],
    priority: ["Priority", "text"],
    visibilityEnumId: ["Visibility", "enum"],
    estimatedStartDate: ["Starts", "date"],
    estimatedCompletionDate: ["Due", "date"],
    estimatedWorkTime: ["Estimate", "number"],
    remainingWorkTime: ["Remaining", "number"],
    estimatedPoints: ["Points", "number"],
    totalTimeAllowed: ["Hours budget", "number"],
    organizationPartyId: ["Organization", "party"],
    rootWorkEffortId: ["Project", "work"],
    parentWorkEffortId: ["Under", "work"]
}
// logged by record: every change of the first, and of the second only a first value, which their enable-audit-log leaves out
const RECORDED = [
    "workEffortName",
    "description",
    "purposeEnumId",
    "priority",
    "visibilityEnumId",
    "estimatedStartDate",
    "estimatedCompletionDate",
    "rootWorkEffortId"
]
const FIRST_VALUE = ["resolutionEnumId", "parentWorkEffortId"]
// a link by its type: [field and label with the item as workEffortId, field and label with it as toWorkEffortId]
const LINKS = {
    WeatDependsOn: [
        ["blockedBy", "Blocked by"],
        ["blocks", "Blocks"]
    ],
    WeatDuplicates: [
        ["duplicates", "Duplicates"],
        ["duplicatedBy", "Duplicated by"]
    ],
    WeatRelatesTo: [
        ["relatesTo", "Relates to"],
        ["relatesTo", "Relates to"]
    ],
    WeatCausedBy: [
        ["causedBy", "Caused by"],
        ["causes", "Causes"]
    ],
    WeatClone: [
        ["clones", "Clones"],
        ["clonedBy", "Cloned by"]
    ],
    WeatBasedOn: [
        ["basedOn", "Based on"],
        ["basisOf", "Basis of"]
    ],
    WeatIndependentOf: [
        ["independentOf", "Independent of"],
        ["independentOf", "Independent of"]
    ],
    WeatMilestone: [null, ["milestone", "Milestone"]],
    WeatRelease: [null, ["release", "Release"]],
    WeatSprint: [null, ["sprint", "Sprint"]],
    WeatComponent: [null, ["component", "Component"]]
}
// what an item has several of: its links but the plan items, its people and its labels
const ROW_LISTS = new RegExp(
    "^(party:.*|label|" +
        Object.keys(LINKS)
            .filter(type => LINKS[type][0])
            .flatMap(type => LINKS[type].map(([name]) => name))
            .join("|") +
        ")$"
)

// ===== writing =====

function auditText(field, value) {
    if (value == null || value === "") return null
    if (FIELDS[field][1] === "date") return new Date(toMillis(value)).toISOString()
    return String(value).slice(0, TEXT_LIMIT)
}
// The audit rows of a work item's update for the fields its entity does not log, as one change of the log.
function record(workEffortId, before, after) {
    const changes = []
    for (const field of RECORDED.concat(FIRST_VALUE)) {
        const [oldValue, newValue] = [before[field], after[field]].map(value => (value == null ? "" : String(value)))
        if (oldValue === newValue || (FIRST_VALUE.includes(field) && oldValue !== "")) continue
        if (FIELDS[field][1] === "date" && toMillis(before[field]) === toMillis(after[field])) continue
        changes.push(field)
    }
    if (!changes.length || !itemOf(workEffortId)) return
    const changedDate = ec.user.nowTimestamp
    let changeId = null
    for (const field of changes) {
        const auditHistorySeqId = ec.entity.sequencedIdPrimary(AUDIT)
        if (!changeId) changeId = auditHistorySeqId
        ec.service
            .sync()
            .name("create#" + AUDIT)
            .parameters({
                auditHistorySeqId,
                changeId,
                changeOperation: "update",
                changedEntityName: WORK,
                changedFieldName: field,
                pkPrimaryValue: workEffortId,
                oldValueText: auditText(field, before[field]),
                newValueText: auditText(field, after[field]),
                changedDate,
                changedByUserId: ec.user.userId || null,
                changedInVisitId: ec.user.visitId || null
            })
            .disableAuthz()
            .call()
    }
}

// ===== reading =====

// The rows of the log about the item, each with what it is about: {row, at, field} for a field of the item, or {row, at, link,
// party or label}. The newest take rows of each kind up to a time; horizon is the time below which a kind has more.
function readRows(workEffortId, upTo, take) {
    const found = []
    let horizon = null
    const read = (query, about) => {
        if (upTo != null) query.condition("changedDate", "less", new Date(upTo))
        const rows = Array.from(query.orderBy("-changedDate,-auditHistorySeqId").limit(take).list())
        for (const row of rows) {
            const item = about(row)
            if (item) found.push({row, at: toMillis(row.changedDate), ...item})
        }
        if (rows.length === take) horizon = Math.max(horizon ?? 0, toMillis(rows[rows.length - 1].changedDate))
    }
    read(
        find(AUDIT, {changedEntityName: WORK, pkPrimaryValue: workEffortId}).condition(
            "changedFieldName",
            "in",
            Object.keys(FIELDS)
        ),
        row => ({field: row.changedFieldName})
    )
    const links = new Map()
    for (const side of ["workEffortId", "toWorkEffortId"])
        for (const link of find(ASSOC, {[side]: workEffortId})
            .condition("workEffortAssocTypeEnumId", "in", Object.keys(LINKS))
            .list()) {
            const inward = side === "toWorkEffortId"
            const kind = LINKS[link.workEffortAssocTypeEnumId][inward ? 1 : 0]
            if (kind) links.set(link.workEffortAssocId, {kind, otherId: inward ? link.workEffortId : link.toWorkEffortId, link})
        }
    if (links.size)
        read(
            find(AUDIT, {changedEntityName: ASSOC})
                .condition("pkPrimaryValue", "in", Array.from(links.keys()))
                .condition("changedFieldName", "in", ["fromDate", "thruDate", "lagDays"]),
            row => ({link: links.get(row.pkPrimaryValue)})
        )
    const parties = new Map(Array.from(find(PARTY, {workEffortId}).list(), row => [row.workEffortPartyId, row]))
    if (parties.size)
        read(
            find(AUDIT, {changedEntityName: PARTY})
                .condition("pkPrimaryValue", "in", Array.from(parties.keys()))
                .condition("changedFieldName", "in", ["partyId", "thruDate", "statusId"]),
            row => ({party: parties.get(row.pkPrimaryValue)})
        )
    read(find(AUDIT, {changedEntityName: LABEL, pkPrimaryValue: workEffortId}), row => ({label: row.pkSecondaryValue}))
    return {found, horizon}
}
const byTime = (left, right) =>
    left.at - right.at ||
    String(left.row.auditHistorySeqId).length - String(right.row.auditHistorySeqId).length ||
    String(left.row.auditHistorySeqId).localeCompare(String(right.row.auditHistorySeqId))
// The rows as saves, oldest first: {items, first (its first row), at (its time)}. A field changed again within the time of one
// save was changed by the next one: they part where the longest pause between the two changes is, never within one write
// (the rows of a changeId).
function savesOf(found) {
    const saves = []
    const open = new Map()
    const keyOf = ({row}) => [row.changedEntityName, row.pkPrimaryValue, row.pkSecondaryValue, row.changedFieldName].join("|")
    const start = (who, items) => {
        const save = {items, first: items[0].row, at: items[0].at}
        saves.push(save)
        open.set(who, save)
    }
    for (const item of found.sort(byTime)) {
        const who = (item.row.changedByUserId || "") + "|" + (item.row.changedInVisitId || "")
        const items = open.get(who)?.items
        if (!items || item.at - items[items.length - 1].at > SAVE_GAP) {
            start(who, [item])
            continue
        }
        const before = items.findLastIndex(other => keyOf(other) === keyOf(item))
        items.push(item)
        if (before < 0) continue
        const pause = i => (items[i].row.changeId === items[i - 1].row.changeId ? -1 : items[i].at - items[i - 1].at)
        let at = before + 1
        for (let i = at + 1; i < items.length; i++) if (pause(i) >= pause(at)) at = i
        start(who, items.splice(at))
    }
    return saves.sort((left, right) => byTime(left.items[0], right.items[0]))
}

// ===== an entry, for the current user =====

// The work efforts that the rows name.
const workIds = found =>
    found.flatMap(({row, field, link}) =>
        link ? [link.otherId] : FIELDS[field]?.[1] === "work" ? [row.oldValueText, row.newValueText] : []
    )
// What names things to the current user. visible says of a work effort's id whether the user may be told of it, where the user
// is asked for in a scope of their own already (WorkNotices.js); without it they are asked for in one, for all the ids that ask
// is given at once.
function reader(visible) {
    const asked = new Map()
    const ask = ids => {
        const more = ids.filter(id => !blank(id) && !asked.has(id))
        const open = more.length ? openable(more) : null
        for (const id of more) asked.set(id, open.has(id))
    }
    const shown =
        visible ||
        (id => {
            ask([id])
            return asked.get(id)
        })
    const named = new Map()
    const known = (key, make) => {
        if (!named.has(key)) named.set(key, make())
        return named.get(key)
    }
    return {
        ask,
        // a work effort by its id and name; null for one the user may not see
        work: id =>
            known("work|" + id, () => {
                if (!shown(id)) return null
                const row = one(WORK, {workEffortId: id})
                return row.workEffortTypeEnumId === "WetTask"
                    ? id + (row.workEffortName ? " " + row.workEffortName : "")
                    : row.workEffortName || id
            }),
        // a party under the user's own filters; one they may not see, or another user's private contact, is not named
        party: id =>
            known("party|" + id, () => {
                const row = ec.entity.find("mantle.party.PartyDetail").condition("partyId", id).one()
                if (!row || (row.privateOwnerUserId && row.privateOwnerUserId !== ec.user.userId)) return L("Someone")
                return row.organizationName || [row.firstName, row.lastName].filter(Boolean).join(" ") || id
            }),
        role: id => known("role|" + id, () => L(one("mantle.party.RoleType", {roleTypeId: id})?.description || id)),
        label: id =>
            known(
                "label|" + id,
                () => one("mantle.work.effort.WorkEffortCategory", {workEffortCategoryId: id})?.description || id
            ),
        value(kind, value) {
            if (value == null || value === "") return null
            if (kind === "enum") return L(enumText(value))
            if (kind === "status") return L(statusText(value))
            if (kind === "date") return dateText(Date.parse(String(value)))
            if (kind === "number") return ec.l10n.format(toDecimal(value), "#,##0.##")
            if (kind === "party") return this.party(value)
            return kind === "work" ? this.work(value) : String(value)
        }
    }
}
function fieldChange(field, items, read) {
    const [label, kind] = FIELDS[field]
    const oldValue = items[0].row.oldValueText ?? null
    const newValue = items[items.length - 1].row.newValueText ?? null
    if (kind === "longText") {
        const clipped = [oldValue, newValue].some(text => String(text ?? "").length >= TEXT_LIMIT)
        if (oldValue === newValue && !clipped) return null
        const diff = ec.resource.textDiff(oldValue ?? "", newValue ?? "", L("Before"), L("After"))
        return {fieldName: field, label: L(label), oldValue, newValue, diffHtml: diff.html, diffStats: diff.stats, clipped}
    }
    if (oldValue === newValue) return null
    const [oldText, newText] = [read.value(kind, oldValue), read.value(kind, newValue)]
    if (oldText == null && newText == null) return null
    return {
        fieldName: field,
        label: L(label),
        oldValue: oldText == null ? null : oldValue,
        newValue: newText == null ? null : newValue,
        oldText,
        newText
    }
}
// The rows of the people, links or labels of a save as one change a kind: who or what was taken off and put on.
function rowChanges(items, read, made) {
    const kinds = new Map()
    const kindOf = (fieldName, label) => {
        if (!kinds.has(fieldName)) kinds.set(fieldName, {fieldName, label, off: new Map(), on: new Map()})
        return kinds.get(fieldName)
    }
    // put on and taken off again in one save is no change, and the other way round
    const put = (kind, side, id, text) => {
        const other = side === "on" ? kind.off : kind.on
        if (!other.delete(id)) kind[side].set(id, text)
    }
    for (const {row, link, party, label} of items) {
        const isNew = row.changeOperation === "create"
        if (isNew && made) continue
        const ends = row.changedFieldName === "thruDate" && !isNew
        if (link) {
            const text = read.work(link.otherId)
            if (text == null) continue
            const kind = kindOf(link.kind[0], L(link.kind[1]))
            if (row.changedFieldName === "lagDays") {
                if (isNew) continue
                const lag = days =>
                    text + " (" + ec.resource.expand("${days} days", "", {days: read.value("number", days) || "0"}) + ")"
                kind.off.set(link.otherId, lag(row.oldValueText))
                kind.on.set(link.otherId, lag(row.newValueText))
            } else if (row.changedFieldName === "fromDate" && isNew) put(kind, "on", link.otherId, text)
            else if (ends) put(kind, row.newValueText ? "off" : "on", link.otherId, text)
        } else if (party) {
            const kind = kindOf("party:" + party.roleTypeId, read.role(party.roleTypeId))
            if (row.changedFieldName === "partyId") {
                if (row.oldValueText) put(kind, "off", row.oldValueText, read.party(row.oldValueText))
                put(kind, "on", row.newValueText, read.party(row.newValueText))
            } else if (ends) put(kind, row.newValueText ? "off" : "on", party.partyId, read.party(party.partyId))
            else if (row.changedFieldName === "statusId" && !isNew) {
                const away = ["WeptDeclined", "WeptUnassigned"]
                if (away.includes(row.newValueText) !== away.includes(row.oldValueText))
                    put(kind, away.includes(row.newValueText) ? "off" : "on", party.partyId, read.party(party.partyId))
            }
        } else if (label) put(kindOf("label", L("Label")), row.newValueText ? "on" : "off", label, read.label(label))
    }
    const joined = (map, part) => (map.size ? Array.from(part === "ids" ? map.keys() : map.values()).join(", ") : null)
    return Array.from(kinds.values())
        .filter(kind => kind.off.size || kind.on.size)
        .map(kind => ({
            fieldName: kind.fieldName,
            label: kind.label,
            oldValue: joined(kind.off, "ids"),
            newValue: joined(kind.on, "ids"),
            oldText: joined(kind.off),
            newText: joined(kind.on)
        }))
}
// What a save changed, as the current user may read it. What the item was made with is no change of it, but its status.
function changesOf(save, read = reader()) {
    const own = save.items.filter(item => item.field)
    const made = own.some(item => item.row.changeOperation === "create")
    const list = []
    for (const field of Object.keys(FIELDS)) {
        const items = own.filter(
            item =>
                item.field === field &&
                (field === "statusId" || (item.row.changeOperation !== "create" && !(made && item.row.oldValueText == null)))
        )
        const change = items.length ? fieldChange(field, items, read) : null
        if (change) list.push(change)
    }
    const rows = rowChanges(
        save.items.filter(item => !item.field),
        read,
        made
    )
    return list.concat(rows).map(change => ({...change, text: wordsOf(change)}))
}
// A change in words, without its label: Old → New; Set to New; Added Ann; Removed Ben; Changed (+3 −1).
function wordsOf(change) {
    if (change.diffStats) return L("Changed") + " (+" + change.diffStats.insertions + " −" + change.diffStats.deletions + ")"
    const {oldText, newText} = change
    if (oldText == null)
        return ec.resource.expand(ROW_LISTS.test(change.fieldName) ? "Added ${newText}" : "Set to ${newText}", "", {newText})
    if (newText == null && ROW_LISTS.test(change.fieldName)) return ec.resource.expand("Removed ${oldText}", "", {oldText})
    return oldText + " → " + (newText ?? "–")
}
// The item's history before a time, newest first: at least limit entries when it has them. An entry's date and key are those
// of its first row, so a page that ends inside a save starts the next one after it.
function entries(workEffortId, before, limit) {
    const end = before == null ? null : toMillis(before)
    const upTo = end == null ? null : end + 5 * SAVE_GAP
    const read = reader()
    for (let take = Math.max(limit, 25) * 4; ; take *= 4) {
        const {found, horizon} = readRows(workEffortId, upTo, take)
        read.ask(workIds(found))
        const saves = savesOf(found)
        const list = []
        for (const save of saves.reverse()) {
            if (end != null && save.at >= end) continue
            // its older rows may be past what was read
            if (horizon != null && save.at <= horizon + SAVE_GAP) break
            const changeList = changesOf(save, read)
            if (!changeList.length) continue
            list.push({
                date: save.first.changedDate,
                auditHistorySeqId: save.first.auditHistorySeqId,
                authorUserId: save.first.changedByUserId || null,
                changeReason: save.items.map(item => item.row.changeReason).find(reason => !blank(reason)) || null,
                changeList,
                text: changeList.map(change => change.label + ": " + change.text).join("\n")
            })
        }
        if (horizon == null || list.length >= limit || take > 20000) return list
    }
}

;({record, entries, readRows, savesOf, changesOf, reader, AUDIT, ASSOC, PARTY, LABEL, SAVE_GAP})
