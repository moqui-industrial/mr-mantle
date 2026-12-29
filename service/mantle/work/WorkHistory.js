// The history of a work item (WorkItems.js): every change of it, with who made it, when, and the old and new value, from the
// entity audit log. The entities log the status, the resolution, the hours, points and parent, and the start and end of the
// rows that hold its people, links, plan items and labels. Its other fields (RECORDED) are logged by record, from the
// WorkItemHistory rule of Work.eecas.xml, and not by the entity: a production schedule, a calendar or a shipment writes the
// same fields of its own work efforts in bulk. A text is kept to its first 4000 characters, as the entity's own rows are.
//
// The changes one save made are one entry: a user's rows of one transaction (changedInTransactionId), however long it took. An
// entry's transactionId is for the code that asks, which gives it to no reader.
//
// The custom fields of an item are logged by the entity, one row a field; an entry names those that the user is told of (WorkCustomFields.js),
// after the item's own.
//
// An entry is made for the current user: a link, parent, project or plan item the user may not open in an app of their own is
// left out of it (WorkItems.js openable), and a change with nothing left to show is no part of the history.
//
// Not inert: what the user may see is asked for each call.
const {find, one, unique, toMillis, blank, enumText} = ec.resource.script(
    "component://framework/service/org/moqui/ScriptLib.js"
)
const {WORK, itemOf, openable} = ec.resource.script("component://mr-mantle/service/mantle/work/WorkItems.js")
const {dateText} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {nameOf: statusName, isHome} = ec.resource.script("component://mr-mantle/service/mantle/work/StatusWords.js")
const {LEAD} = ec.resource.script("component://mr-mantle/service/mantle/work/WorkComponents.js")
const customs = ec.resource.script("component://mr-mantle/service/mantle/work/WorkCustomFields.js")
const {nameHere} = ec.resource.script("component://mr-mantle/service/mantle/work/HouseholdTasks.js")
const AUDIT = "moqui.entity.EntityAuditLog"
const TIME = "mantle.work.time.TimeEntry"
const ASSOC = WORK + "Assoc"
const PARTY = WORK + "Party"
const LABEL = WORK + "CategoryAppl"
const L = text => ec.l10n.localize(text)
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
// logged by record for a change to be taken back (WorkUndo.js), and shown in no entry and told in no notice
const UNSHOWN = ["percentComplete"]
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
// the fields that are read of each entity's rows; a label's are all
const READ = {
    [WORK]: Object.keys(FIELDS),
    [ASSOC]: ["fromDate", "thruDate", "lagDays"],
    [PARTY]: ["partyId", "thruDate", "statusId"]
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
    if (FIELDS[field]?.[1] === "date") return new Date(toMillis(value)).toISOString()
    return String(value).slice(0, TEXT_LIMIT)
}
// The audit rows of a work item's update for the fields its entity does not log, as one change of the log.
function record(workEffortId, before, after) {
    const changes = []
    for (const field of RECORDED.concat(FIRST_VALUE, UNSHOWN)) {
        const [oldValue, newValue] = [before[field], after[field]].map(value => (value == null ? "" : String(value)))
        if (oldValue === newValue || (FIRST_VALUE.includes(field) && oldValue !== "")) continue
        if (FIELDS[field]?.[1] === "date" && toMillis(before[field]) === toMillis(after[field])) continue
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

// What a link is to one of its items: the kind of it and the item at the other end; null for a kind the history has not.
function linkOf(link, workEffortId) {
    const inward = link.toWorkEffortId === workEffortId
    const kind = LINKS[link.workEffortAssocTypeEnumId]?.[inward ? 1 : 0]
    return kind ? {kind, otherId: inward ? link.workEffortId : link.toWorkEffortId} : null
}
const fieldIn = names => ec.entity.conditionFactory.makeCondition("changedFieldName", "in", names)
// The rows of the log of a work item's fields, the custom ones too when there are any.
const ofWorkFields = () => {
    const custom = customs.anyDefined()
        ? ec.entity.conditionFactory.makeCondition("changedFieldName", "like", customs.PREFIX + "%")
        : null
    const own = fieldIn(READ[WORK])
    return custom ? ec.entity.conditionFactory.makeCondition([own, custom], "or") : own
}
// The kinds of rows of the log about the item: a find of each, and what a row of it is about: a field of the item, or a link,
// party or label.
function kindsOf(workEffortId) {
    const links = new Map()
    for (const side of ["workEffortId", "toWorkEffortId"])
        for (const row of find(ASSOC, {[side]: workEffortId})
            .condition("workEffortAssocTypeEnumId", "in", Object.keys(LINKS))
            .list()) {
            const link = linkOf(row, workEffortId)
            if (link) links.set(row.workEffortAssocId, link)
        }
    const parties = new Map(Array.from(find(PARTY, {workEffortId}).list(), row => [row.workEffortPartyId, row]))
    const rowsOf = (entityName, ids) =>
        find(AUDIT, {changedEntityName: entityName})
            .condition("pkPrimaryValue", "in", ids)
            .condition(entityName === WORK ? ofWorkFields() : fieldIn(READ[entityName]))
    return [
        {query: () => rowsOf(WORK, [workEffortId]), about: row => ({field: row.changedFieldName})},
        links.size && {query: () => rowsOf(ASSOC, Array.from(links.keys())), about: row => ({link: links.get(row.pkPrimaryValue)})},
        parties.size && {
            query: () => rowsOf(PARTY, Array.from(parties.keys())),
            about: row => ({party: parties.get(row.pkPrimaryValue)})
        },
        {
            query: () => find(AUDIT, {changedEntityName: LABEL, pkPrimaryValue: workEffortId}),
            about: row => ({label: row.pkSecondaryValue})
        }
    ].filter(Boolean)
}
const itemOfRow = (row, about) => ({row, at: toMillis(row.changedDate), ...about})
// The rows of the kinds before a time, each with what it is about: the newest take of each kind. horizon is the time at and
// below which a kind has more.
function readRows(kinds, end, take) {
    const found = []
    let horizon = null
    for (const {query, about} of kinds) {
        const select = query().orderBy("-changedDate,-auditHistorySeqId").limit(take)
        if (end != null) select.condition("changedDate", "less", new Date(end))
        const rows = Array.from(select.list())
        found.push(...rows.map(row => itemOfRow(row, about(row))))
        if (rows.length === take) horizon = Math.max(horizon ?? 0, toMillis(rows[rows.length - 1].changedDate))
    }
    return {found, horizon}
}
// All rows of the kinds that the transactions wrote.
const rowsIn = (kinds, transactionIds) =>
    kinds.flatMap(({query, about}) =>
        Array.from(query().condition("changedInTransactionId", "in", transactionIds).list(), row => itemOfRow(row, about(row)))
    )
// The rows found with the others of their transactions, which are later or older than what was read.
function wholeSaves(kinds, found) {
    const ids = unique(found.map(({row}) => row.changedInTransactionId))
    return ids.length ? rowsIn(kinds, ids).concat(found.filter(({row}) => blank(row.changedInTransactionId))) : found
}
// The rows of the log of the transactions, from a time on that is not after their first row.
function transactionRows(transactionIds, from, thru) {
    const select = find(AUDIT)
        .condition("changedInTransactionId", "in", transactionIds)
        .condition("changedDate", "greater-equals", new Date(toMillis(from)))
        .condition("changedEntityName", "in", [WORK, ASSOC, PARTY, LABEL])
    if (thru != null) select.condition("changedDate", "less-equals", new Date(toMillis(thru)))
    return Array.from(select.list())
}
// What the transactions changed, from a time on that is not after their first row: each work effort's rows, oldest first.
const changedIn = (transactionIds, from) => byWork(transactionRows(transactionIds, from))
// What the saves that these rows of the log are of changed, each work effort's rows, oldest first. The others of a transaction
// are looked for an hour before and after.
const AROUND = 3600000
function changedBy(found) {
    const ids = unique(found.map(row => row.changedInTransactionId))
    const times = found.map(row => toMillis(row.changedDate))
    const others = ids.length ? transactionRows(ids, Math.min(...times) - AROUND, Math.max(...times) + AROUND) : []
    const rows = new Map(others.concat(found).map(row => [row.auditHistorySeqId, row]))
    return byWork(Array.from(rows.values()))
}
// The transactions, of saves, that logged time.
function loggedTime(saves) {
    const ids = unique(saves.map(({first}) => first.changedInTransactionId))
    if (!ids.length) return new Set()
    const times = saves.map(({at}) => at)
    const rows = find(AUDIT, {changedEntityName: TIME, changedFieldName: "hours"})
        .condition("changedInTransactionId", "in", ids)
        .condition("changedDate", "greater-equals", new Date(Math.min(...times) - AROUND))
        .condition("changedDate", "less-equals", new Date(Math.max(...times) + AROUND))
    return new Set(Array.from(rows.list(), row => row.changedInTransactionId))
}
function byWork(logRows) {
    const isRead = ({changedEntityName: entity, changedFieldName: name}) =>
        !READ[entity] || READ[entity].includes(name) || (entity === WORK && customs.isCustom(name))
    const rows = logRows
        .filter(isRead)
        .map(row => itemOfRow(row))
        .sort(byTime)
    const byId = (entityName, key) => {
        const ids = unique(rows.map(({row}) => (row.changedEntityName === entityName ? row.pkPrimaryValue : null)))
        return new Map(ids.length ? Array.from(find(entityName).condition(key, "in", ids).list(), row => [row[key], row]) : [])
    }
    const links = byId(ASSOC, "workEffortAssocId")
    const parties = byId(PARTY, "workEffortPartyId")
    const items = new Map()
    const put = (workEffortId, item, about) => {
        if (!items.has(workEffortId)) items.set(workEffortId, [])
        items.get(workEffortId).push({...item, ...about})
    }
    for (const item of rows) {
        const {changedEntityName, changedFieldName, pkPrimaryValue, pkSecondaryValue} = item.row
        const link = changedEntityName === ASSOC ? links.get(pkPrimaryValue) : null
        const party = changedEntityName === PARTY ? parties.get(pkPrimaryValue) : null
        if (changedEntityName === WORK) put(pkPrimaryValue, item, {field: changedFieldName})
        else if (changedEntityName === LABEL) put(pkPrimaryValue, item, {label: pkSecondaryValue})
        else if (party) put(party.workEffortId, item, {party})
        else if (link)
            for (const workEffortId of unique([link.workEffortId, link.toWorkEffortId])) {
                const about = linkOf(link, workEffortId)
                if (about) put(workEffortId, item, {link: about})
            }
    }
    return items
}
const byTime = (left, right) =>
    left.at - right.at ||
    String(left.row.auditHistorySeqId).length - String(right.row.auditHistorySeqId).length ||
    String(left.row.auditHistorySeqId).localeCompare(String(right.row.auditHistorySeqId))
// The rows as saves, oldest first: {items, first (its first row), at (its time)}. A row that names no transaction, as one that a
// data load brought, is with the rows of its write (changeId).
function savesOf(found) {
    const saves = new Map()
    for (const item of found.sort(byTime)) {
        const {changedInTransactionId, changeId, auditHistorySeqId, changedByUserId} = item.row
        const key = (changedInTransactionId || changeId || auditHistorySeqId) + "|" + (changedByUserId || "")
        if (saves.has(key)) saves.get(key).items.push(item)
        else saves.set(key, {items: [item], first: item.row, at: item.at})
    }
    return Array.from(saves.values())
}
// Whether the item was made in the save.
const madeIn = items => items.some(({row, field}) => field && row.changeOperation === "create")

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
        // the custom fields that the user is told of, by name, in their order
        customs: () => known("customs", () => new Map(customs.told().map(field => [field.name, field]))),
        // a work effort by its id and name; null for one the user may not see
        work: id =>
            known("work|" + id, () => {
                if (!shown(id)) return null
                const row = one(WORK, {workEffortId: id})
                return row.workEffortTypeEnumId === "WetTask"
                    ? id + (row.workEffortName ? " " + row.workEffortName : "")
                    : row.workEffortName || id
            }),
        // a party under the user's own filters; one they may not see, or another user's private contact, is not named. In a household's
        // request who left it keeps their name
        party: id =>
            known("party|" + id, () => {
                const here = nameHere(id)
                if (here) return here
                const row = ec.entity.find("mantle.party.PartyDetail").condition("partyId", id).one()
                if (!row || (row.privateOwnerUserId && row.privateOwnerUserId !== ec.user.userId)) return L("Someone")
                return row.organizationName || [row.firstName, row.lastName].filter(Boolean).join(" ") || id
            }),
        // who is on a component by default is its lead
        role: id =>
            known("role|" + id, () =>
                L(id === LEAD ? "Lead##Team" : one("mantle.party.RoleType", {roleTypeId: id})?.description || id)
            ),
        label: id =>
            known(
                "label|" + id,
                () => one("mantle.work.effort.WorkEffortCategory", {workEffortCategoryId: id})?.description || id
            ),
        value(kind, value) {
            if (value == null || value === "") return null
            if (kind === "enum") return L(enumText(value))
            if (kind === "status") return statusName(value)
            if (kind === "date") return dateText(Date.parse(String(value)))
            if (kind === "number") return ec.l10n.format(toDecimal(value), "#,##0.##")
            if (kind === "party") return this.party(value)
            return kind === "work" ? this.work(value) : String(value)
        }
    }
}
function fieldChange(field, items, read) {
    const custom = FIELDS[field] ? null : read.customs().get(field)
    const [label, kind] = FIELDS[field] || [custom.label, custom.type === "CftLongText" ? "longText" : "custom"]
    const oldValue = items[0].row.oldValueText ?? null
    const newValue = items[items.length - 1].row.newValueText ?? null
    if (kind === "longText") {
        const clipped = [oldValue, newValue].some(text => String(text ?? "").length >= TEXT_LIMIT)
        if (oldValue === newValue && !clipped) return null
        const diff = ec.resource.textDiff(oldValue ?? "", newValue ?? "", L("Before"), L("After"))
        return {fieldName: field, label: L(label), oldValue, newValue, diffHtml: diff.html, diffStats: diff.stats, clipped}
    }
    if (oldValue === newValue) return null
    const [oldText, newText] = [oldValue, newValue].map(value =>
        custom ? customs.textOf(custom, value) || null : read.value(kind, value)
    )
    if (oldText == null && newText == null) return null
    // two statuses that a home has one word for
    if (kind === "status" && oldText === newText && isHome()) return null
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
function rowChanges(items, read) {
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
    const made = madeIn(save.items)
    const list = []
    const hasCustom = !made && save.items.some(({field}) => customs.isCustom(field))
    const own = made ? ["statusId"] : Object.keys(FIELDS)
    for (const field of hasCustom ? own.concat(Array.from(read.customs().keys())) : own) {
        const items = save.items.filter(item => item.field === field)
        const change = items.length ? fieldChange(field, items, read) : null
        if (change) list.push(change)
    }
    const others = made ? [] : save.items.filter(item => !item.field)
    const rows = rowChanges(others, read)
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
// Whether a save only set the remaining hours, as logging time does.
const onlyRemaining = changeList => changeList.every(change => change.fieldName === "remainingWorkTime")
// The hours that such a save left, as text; null for another save.
const leftBy = changeList => (changeList.length && onlyRemaining(changeList) ? changeList[0].newText : null)
// The rows that log the hours of time entries: one for each transaction that logged or corrected them.
const hoursRows = timeEntryIds =>
    find(AUDIT, {changedEntityName: TIME, changedFieldName: "hours"}).condition("pkPrimaryValue", "in", timeEntryIds)
// The entries without those of only the remaining hours whose transaction logged time on the item: remainingOf has these.
function withoutLogged(workEffortId, list) {
    const saves = list.filter(({transactionId, changeList}) => transactionId && leftBy(changeList) != null)
    if (!saves.length) return list
    const since = new Date(Math.min(...saves.map(({date}) => toMillis(date))) - 60000)
    const times = Array.from(
        find(TIME, {workEffortId}).condition("lastUpdatedStamp", "greater-equals", since).selectField("timeEntryId").list(),
        row => row.timeEntryId
    )
    if (!times.length) return list
    const ids = saves.map(({transactionId}) => transactionId)
    const logged = new Set(
        Array.from(hoursRows(times).condition("changedInTransactionId", "in", ids).list(), row => row.changedInTransactionId)
    )
    return list.filter(entry => !saves.includes(entry) || !logged.has(entry.transactionId))
}
// The remaining hours that were set as time entries of the item were logged, as text, by the entry's id: of a save that changed
// nothing else of the item.
function remainingOf(workEffortId, timeEntryIds) {
    const rows = timeEntryIds.length ? Array.from(hoursRows(timeEntryIds).orderBy("changedDate").list()) : []
    const ids = unique(rows.map(row => row.changedInTransactionId))
    const saves = ids.length ? savesOf(rowsIn(kindsOf(workEffortId), ids)) : []
    const read = reader()
    const left = new Map(saves.map(save => [save.first.changedInTransactionId, leftBy(changesOf(save, read))]))
    return new Map(
        rows.map(row => [row.pkPrimaryValue, left.get(row.changedInTransactionId)]).filter(([, hours]) => hours != null)
    )
}
// The item's history before a time, newest first: at least limit entries when it has them. An entry's date and key are those
// of its first row, and it is whole on the page of that date. withTime is for a list that has the item's time entries too, which
// say what remained as they were logged.
function entries(workEffortId, before, limit, withTime) {
    const end = before == null ? null : toMillis(before)
    const read = reader()
    const kinds = kindsOf(workEffortId)
    for (let take = Math.max(limit, 25) * 4; ; take *= 4) {
        const {found, horizon} = readRows(kinds, end, take)
        const items = end == null && horizon == null ? found : wholeSaves(kinds, found)
        read.ask(workIds(items))
        const list = []
        for (const save of savesOf(items).reverse()) {
            // one that was not read may be newer
            if (horizon != null && save.at <= horizon) break
            const changeList = changesOf(save, read)
            if (!changeList.length) continue
            list.push({
                date: save.first.changedDate,
                auditHistorySeqId: save.first.auditHistorySeqId,
                transactionId: save.first.changedInTransactionId || null,
                authorUserId: save.first.changedByUserId || null,
                changeReason: save.items.map(item => item.row.changeReason).find(reason => !blank(reason)) || null,
                changeList,
                text: changeList.map(change => change.label + ": " + change.text).join("\n")
            })
        }
        const shown = withTime ? withoutLogged(workEffortId, list) : list
        if (horizon == null || shown.length >= limit || take > 20000) return shown
    }
}

;({
    record,
    entries,
    remainingOf,
    onlyRemaining,
    leftBy,
    loggedTime,
    changedIn,
    changedBy,
    savesOf,
    madeIn,
    changesOf,
    wordsOf,
    workIds,
    reader,
    ofWorkFields,
    AUDIT,
    ASSOC,
    PARTY,
    LABEL
})
