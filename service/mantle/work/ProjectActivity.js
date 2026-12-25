// What moved in a project (get#ProjectActivity), newest first: the changes of the project and its items (WorkHistory.js: one save
// of one item is one entry), the comments and status updates on them, the commits linked to them and the time logged on them.
//
// Each source is one find joined to the project's items, before a time and cut at a number of rows, so an old page costs what the
// first one costs. What the user may not see is left out in the find: an entry less, and never a count of what is hidden. A
// private note has no row that joins it to its item (PrivateNotes.js), so nothing here can tell of one.
//
// Not inert: what the user may see is asked for each call.
const {find, one, unique, toMillis, blank} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const history = ec.resource.script("component://mr-mantle/service/mantle/work/WorkHistory.js")
const {WORK} = ec.resource.script("component://mr-mantle/service/mantle/work/WorkItems.js")
const KINDS = ["change", "comment", "update", "commit", "time"]
// what a client reads: the status of what is shared with it, and the updates posted for it
const CLIENT_KINDS = ["change", "update"]
const RESTRICTED = ["WevRestricted", "WevConfidential"]
const EXTERNAL = ["RecExternal", "RecPublic"]
const TEXT_LIMIT = 160
// a project's own hours are the sums of its items', whose changes are told
const SUMS = ["estimatedWorkTime", "remainingWorkTime"]
const L = (text, values) => (values ? ec.resource.expand(text, "", values) : ec.l10n.localize(text))
const make = (name, operator, value) => ec.entity.conditionFactory.makeCondition(name, operator, value)
const all = conditions => ec.entity.conditionFactory.makeCondition(conditions.filter(Boolean), "and")
const any = conditions => ec.entity.conditionFactory.makeCondition(conditions.filter(Boolean), "or")

// The project and what of it the user sees, by the names of its fields in a view; without a prefix, those of the entity.
function itemsOf(projectId, seen) {
    const manages = seen.allProjects || Array.from(seen.managedProjectIds || []).includes(projectId)
    const [own, hidden] = [seen.restrictedItemIds, seen.hiddenItemIds].map(ids => Array.from(ids || []))
    return (prefix = "") => {
        const name = field => (prefix ? prefix + field[0].toUpperCase() + field.slice(1) : field)
        const [id, visibility, type] = ["workEffortId", "visibilityEnumId", "workEffortTypeEnumId"].map(name)
        const shared = Array.from(seen.itemVisibilityIds || [])
        return any([
            make(id, "equals", projectId),
            all([
                make(name("rootWorkEffortId"), "equals", projectId),
                !manages &&
                    any([
                        make(visibility, "is-null", null),
                        make(visibility, "not-in", RESTRICTED),
                        own.length && make(id, "in", own)
                    ]),
                hidden.length && make(id, "not-in", hidden),
                seen.isClient &&
                    any([
                        make(type, "in", ["WetMilestone", "WetRelease"]),
                        all([make(type, "equals", "WetTask"), make(visibility, "in", shared)])
                    ])
            ])
        ])
    }
}

// The names of users and parties, as the activity's author.
function namer() {
    const named = new Map()
    const known = (key, read) => {
        if (!named.has(key)) named.set(key, read())
        return named.get(key)
    }
    return {
        user: id => {
            if (!id) return ""
            const account = known("user|" + id, () => one("moqui.security.UserAccount", {userId: id}))
            return account?.userFullName || account?.username || id
        },
        party: id =>
            !id
                ? ""
                : known("party|" + id, () => {
                      const row = one("mantle.party.PartyDetail", {partyId: id})
                      return row?.organizationName || [row?.firstName, row?.lastName].filter(Boolean).join(" ") || id
                  })
    }
}
const plainText = body => {
    const plain = StringUtilities.stripTags(String(body || ""), " ")
        .replace(/\s+/g, " ")
        .trim()
    return plain.length > TEXT_LIMIT ? plain.slice(0, TEXT_LIMIT - 3) + "..." : plain
}

// The rows of a find before a time, the newest take of them, and the time at and below which it has more.
function newest(select, dateField, end, take) {
    select.orderBy("-" + dateField).limit(take)
    if (end != null) select.condition(dateField, "less", new Date(end))
    const rows = Array.from(select.list())
    return {rows, horizon: rows.length === take ? toMillis(rows[take - 1][dateField]) : null}
}

/* The changes: the newest rows of the log of each kind, then the others of their saves. A save is dated by its first row. */
function changes({projectId, items, end, take, client, userIds, withTime}, names) {
    if (userIds && !userIds.length) return {entries: [], horizon: null}
    const {ofWorkFields, ASSOC, PARTY, LABEL} = history
    const parts = [
        () => {
            const fields = client ? make("changedFieldName", "in", ["statusId"]) : ofWorkFields()
            const notSums = any([make("itemWorkEffortId", "not-equals", projectId), make("changedFieldName", "not-in", SUMS)])
            const work = all([make("changedEntityName", "equals", WORK), fields, notSums])
            return find(WORK + "Change")
                .condition(client ? work : any([work, make("changedEntityName", "equals", LABEL)]))
                .condition(items("item"))
        },
        () => find(PARTY + "Change", {changedEntityName: PARTY}).condition(items("item")),
        () => find(ASSOC + "Change", {changedEntityName: ASSOC}).condition(any([items("item"), items("toItem")]))
    ]
    const found = []
    let horizon = null
    for (const part of client ? parts.slice(0, 1) : parts) {
        const select = part()
        if (userIds) select.condition("changedByUserId", "in", userIds)
        const read = newest(select, "changedDate", end, take)
        found.push(...read.rows)
        if (read.horizon != null) horizon = Math.max(horizon ?? 0, read.horizon)
    }
    if (!found.length) return {entries: [], horizon}
    const byItem = history.changedBy(found)
    const seen = new Map(
        Array.from(find(WORK).condition("workEffortId", "in", Array.from(byItem.keys())).condition(items()).list(), row => [
            row.workEffortId,
            row
        ])
    )
    const saves = Array.from(byItem)
        .filter(([workEffortId]) => seen.has(workEffortId))
        .flatMap(([workEffortId, rows]) => history.savesOf(rows).map(save => ({...save, workEffortId})))
        .filter(
            ({at, first}) =>
                (horizon == null || at > horizon) &&
                (end == null || at < end) &&
                (!userIds || userIds.includes(first.changedByUserId))
        )
    const read = history.reader()
    read.ask(history.workIds(saves.flatMap(({items: rows}) => rows)))
    const told = saves.map(save => {
        const made = history.madeIn(save.items)
        const list = history
            .changesOf(save, read)
            .filter(({fieldName}) => save.workEffortId !== projectId || !SUMS.includes(fieldName))
            .filter(({fieldName}) => !client || (fieldName === "statusId" && !made))
        return {...save, made: made && !client, list}
    })
    const logged = withTime ? history.loggedTime(told.filter(({list}) => history.leftBy(list) != null)) : new Set()
    const entries = told
        .filter(({list, first}) => list.length && !(history.leftBy(list) != null && logged.has(first.changedInTransactionId)))
        .map(({workEffortId, first, at, made, list}) => ({
            kind: "change",
            date: at,
            workEffortId,
            workEffortName: seen.get(workEffortId).workEffortName || workEffortId,
            workEffortTypeEnumId: seen.get(workEffortId).workEffortTypeEnumId,
            title: made
                ? L("Added")
                : list.length === 1
                  ? list[0].label + ": " + list[0].text
                  : list.map(({label}) => label).join(", "),
            text: made || list.length === 1 ? "" : list.map(({label, text}) => label + ": " + text).join("; "),
            changeList: list,
            userId: first.changedByUserId || null,
            authorName: names.user(first.changedByUserId),
            key: "change-" + first.auditHistorySeqId
        }))
    return {entries, horizon}
}
// Those of the messages that are also filed on a People case or a support case where the user does not read them.
function hiddenOf(ids) {
    const rules = ["PeopleCases", "CaseNotes"].map(name =>
        ec.resource.script(`component://mr-mantle/service/mantle/request/${name}.js`)
    )
    const hidden = new Set()
    for (let at = 0; at < ids.length; at += 1000)
        for (const {hiddenEventIds} of rules) for (const id of hiddenEventIds(ids.slice(at, at + 1000))) hidden.add(id)
    return hidden
}
/* The comments and messages, or the status updates; of an event that is on several of the items one entry. */
function events({projectId, items, end, take, client, partyId}, names, isUpdate) {
    const select = ec.entity
        .find(WORK + "ItemCommEvent")
        .condition(items("item"))
        .condition("communicationEventTypeId", isUpdate ? "equals" : "not-equals", "StatusUpdate")
        .condition(any([make("statusId", "is-null", null), make("statusId", "not-equals", "CeCancelled")]))
    if (partyId) select.condition("fromPartyId", partyId)
    if (client) select.condition("audienceEnumId", "in", EXTERNAL)
    const {rows, horizon} = newest(select, "entryDate", end, take)
    const forClient = row =>
        Array.from(find(WORK + "Update", {workEffortId: projectId, communicationEventId: row.communicationEventId}).list()).some(
            update => EXTERNAL.includes(update.audienceEnumId)
        ) &&
        ec.resource
            .script("component://mr-mantle/service/mantle/request/CaseAudience.js")
            .allows(row, ec.user.userAccount?.partyId)
    const hidden = hiddenOf(rows.map(row => row.communicationEventId))
    const told = new Map()
    for (const row of rows) {
        const {communicationEventId: id} = row
        if (!told.has(id) && !hidden.has(id) && (!client || forClient(row))) told.set(id, row)
    }
    const entries = Array.from(told.values(), row => ({
        kind: isUpdate ? "update" : "comment",
        date: toMillis(row.entryDate),
        workEffortId: row.itemWorkEffortId,
        workEffortName: row.itemWorkEffortName || row.itemWorkEffortId,
        workEffortTypeEnumId: row.itemWorkEffortTypeEnumId,
        title: isUpdate ? row.subject || L("Status update") : L(row.communicationEventTypeId === "Comment" ? "Note" : "Message"),
        text: plainText(row.body),
        userId: null,
        authorName: names.party(row.fromPartyId),
        communicationEventId: row.communicationEventId,
        key: "comm-" + row.communicationEventId
    }))
    return {entries, horizon}
}
function commits({items, end, take, partyId, userIds, emails}) {
    const select = find(WORK + "ItemGitCommit")
        .condition("commitDate", "is-not-null", null)
        .condition(items("item"))
    if (partyId) {
        if (!emails.length) return {entries: [], horizon: null}
        select.condition(
            any(emails.map(email => ec.entity.conditionFactory.makeCondition("authorEmail", "equals", email, false, true)))
        )
    }
    const {rows, horizon} = newest(select, "commitDate", end, take)
    const entries = rows.map(row => ({
        kind: "commit",
        date: toMillis(row.commitDate),
        workEffortId: row.itemWorkEffortId,
        workEffortName: row.itemWorkEffortName || row.itemWorkEffortId,
        workEffortTypeEnumId: row.itemWorkEffortTypeEnumId,
        title: L("Commit ${commit} in ${repositoryId}", {
            commit: String(row.commitId).slice(0, 8),
            repositoryId: row.repositoryId
        }),
        text: row.summary || "",
        userId: null,
        authorName: row.authorName || "",
        commitId: row.commitId,
        repositoryId: row.repositoryId,
        key: "commit-" + row.repositoryId + "/" + row.commitId + "/" + row.itemWorkEffortId
    }))
    return {entries, horizon}
}
/* The time that the user may see (find#TimeEntries) on the items they may, by when it was worked. */
function time({projectId, items, end, take, partyId}) {
    const pageSize = Math.min(take, 500)
    const {rowList} = ec.service
        .sync()
        .name("mantle.work.TimeServices.find#TimeEntries")
        .parameters({
            rootWorkEffortId: projectId,
            partyId: partyId || null,
            thruDate: end == null ? null : new Date(end),
            pageSize
        })
        .call()
    const rows = Array.from(rowList || [])
    const ids = unique(rows.map(row => row.workEffortId))
    const seen = new Set(
        ids.length
            ? Array.from(find(WORK).condition("workEffortId", "in", ids).condition(items()).list(), row => row.workEffortId)
            : []
    )
    const entries = rows
        .filter(row => row.fromDate != null && seen.has(row.workEffortId))
        .map(row => ({
            kind: "time",
            date: toMillis(row.fromDate),
            workEffortId: row.workEffortId,
            workEffortName: row.workEffortName || row.workEffortId,
            workEffortTypeEnumId: row.workEffortTypeEnumId,
            title:
                row.running && !Number(row.hours)
                    ? L("Timer running")
                    : L("${hours} h", {hours: ec.l10n.format(toDecimal(row.hours || 0), "#,##0.##")}),
            text: plainText(row.comments),
            userId: null,
            authorName: row.personName || "",
            timeEntryId: row.timeEntryId,
            key: "time-" + row.timeEntryId
        }))
    return {entries, horizon: rows.length === pageSize ? toMillis(rows[rows.length - 1].fromDate) : null}
}

/* The entries before a time, limit of them and those of the last one's time: {activityList, hasMore, nextBefore, failedSources}. */
function activity({projectId, kinds, partyId, before, limit}) {
    const seen = ec.service.sync().name("mantle.work.ProjectServices.get#VisibleProjectInfo").call() || {}
    const asked = kinds
        ? String(kinds)
              .split(",")
              .map(kind => kind.trim())
              .filter(Boolean)
        : KINDS
    const wanted = (seen.isClient ? CLIENT_KINDS : KINDS).filter(kind => asked.includes(kind))
    const accounts = partyId ? Array.from(find("moqui.security.UserAccount", {partyId}).list()) : []
    const search = {
        projectId,
        items: itemsOf(projectId, seen),
        end: before == null ? null : toMillis(before),
        client: !!seen.isClient,
        partyId,
        userIds: partyId ? accounts.map(account => account.userId) : null,
        emails: unique(accounts.map(account => account.emailAddress)),
        withTime: wanted.includes("time")
    }
    const names = namer()
    const sources = {
        change: read => changes(read, names),
        comment: read => events(read, names, false),
        update: read => events(read, names, true),
        commit: commits,
        time
    }
    const failedSources = []
    for (let take = (limit + 1) * 4; ; take *= 4) {
        const last = take > 20000
        const list = []
        let horizon = null
        for (const kind of wanted) {
            if (failedSources.includes(kind)) continue
            try {
                const found = sources[kind]({...search, take})
                if (ec.message.hasError()) throw new Error(ec.message.getErrorsString())
                list.push(...found.entries)
                if (found.horizon != null) horizon = Math.max(horizon ?? 0, found.horizon)
            } catch (error) {
                ec.message.clearErrors()
                failedSources.push(kind)
                ec.logger.error(
                    `Activity of project ${projectId}: the ${kind} source failed and is left out: ${error?.message ?? error}`
                )
            }
        }
        // what is at or below the horizon may have others beside it that were not read
        const whole = horizon == null ? list : list.filter(({date}) => date > horizon)
        if (whole.length <= limit && horizon != null && !last) continue
        whole.sort((left, right) => right.date - left.date || left.key.localeCompare(right.key))
        let size = Math.min(limit, whole.length)
        while (size && size < whole.length && whole[size].date === whole[size - 1].date) size++
        // a page that ends where the reading did: the next one starts with what is at the horizon
        const next =
            whole.length > size
                ? whole[size - 1].date
                : horizon == null
                  ? null
                  : Math.min(horizon + 1, (search.end ?? Infinity) - 1)
        return {
            activityList: whole.slice(0, size),
            hasMore: next != null,
            nextBefore: next == null ? null : new Date(next),
            failedSources
        }
    }
}

;({KINDS, activity})
