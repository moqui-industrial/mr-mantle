// One time of a household's chore as a to-do on a person's phone, by CalDAV (CalendarDavServices.xml put#DavObject and delete#DavObject; mr-home
// plan/design-home-auto.md §4.4): Completed is Done, Cancelled is Skip, In process is Start, open again is Undo, and deleted is "I can't this time",
// each by the chores' own services (ChoreActs.js), which say who may. A name, a note or a date is of the one time, by the rule of its row (ChoreAccess.js
// guard).
//
// A phone sends its whole to-do, whatever was changed of it, so what it says is held against what is there, and what is so already is left alone: a snooze
// changes nothing. An answer has a tag only where the to-do is as the phone sent it. With none the to-do gets another tag for this person, so that a phone
// that only compares tags reads it again too, and shows what is so.
//
// With an entity tag that matches a phone knows what is there: what it says is done whole or not at all, and what is refused is a 409. Tasks.org names no tag
// ever, nor does Thunderbird when the person writes over what changed. Tasks.org reads the list first and then sends, and any error ends its sync of the
// whole account, at each try again. So with no tag nothing is refused: what is the person's to do is done, the rest is left, and the answer is a 204 with no
// tag. Nor can it be told whether such a phone knows what happened since: see isBehind and newsOf.
//
// Not inert: whose request it is counts at each call. CC0 plus patent grant.
const {find, one, uncheckedCall, ms, active, pick} = ec.resource.script(
    "component://mr-mantle/service/mantle/ledger/EntityLib.js"
)
const access = ec.resource.script("component://mr-mantle/service/mantle/Access.js")
const keyed = ec.resource.script("component://mr-mantle/service/mantle/ledger/KeyedCreates.js")
const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const chores = ec.resource.script("component://mr-mantle/service/mantle/work/ChoreAccess.js")
const times = ec.resource.script("component://mr-mantle/service/mantle/work/ChoreTimes.js")
const looks = ec.resource.script("component://mr-mantle/service/mantle/work/ChoreLooks.js")
const {tagOf, bare, todoOf, dueOf} = ec.resource.script("component://mr-mantle/service/mantle/work/DavTodos.js")
const {OCCURRENCE, CLOSED} = chores
const WORK = "mantle.work.effort.WorkEffort"
const AUDIT = "moqui.entity.EntityAuditLog"
const [DONE, SKIPPED, PASSED] = ["ChoDone", "ChoSkipped", "ChoPassed"]
// How long what a phone sent is known again, in days
const KEPT = 90
const me = () => ec.user.userAccount?.partyId || null
const isClosed = work => CLOSED.includes(work.statusId)
const act = (verb, workEffortId, more = {}) =>
    uncheckedCall("mantle.work.ChoreServices." + verb + "#ChoreOccurrence", {workEffortId, ...more})

// ===== which to-do =====
// The time of a chore that an object's name is of, as {workEffortId, organizationPartyId}, where the user sees it in its household now: one of their list,
// and one that the list has no more, as it was skipped, its day passed or somebody else has it. Null for every other name, also that of a chore
// they do not see, which is a name like any
function timeOf(objectName) {
    const workEffortId = String(objectName).replace(/\.ics$/, "")
    if (!me() || !chores.isTime(workEffortId)) return null
    const {organizationPartyId} = one(WORK, {workEffortId})
    const isSeen =
        households.isHousehold(organizationPartyId) &&
        access.inHousehold(organizationPartyId, () => chores.seenTask(workEffortId))
    return isSeen ? {workEffortId, organizationPartyId} : null
}
// The user's own rows on the task now, held, as assignees() has everybody's. The last one is that of the tag, as in get#TaskObjectTags
const ownRows = workEffortId =>
    Array.from(
        find(WORK + "Party", {workEffortId, partyId: me()})
            .orderBy("workEffortPartyId")
            .useCache(false)
            .forNoKeyUpdate(true)
            .list()
    ).filter(row => active(row))
// Runs body(held) for a time that timeOf answered, in its household, held: the chore, its task and the time (ChoreTimes.js hold), with own, the user's rows.
// All of it in a transaction of its own, so that nothing is left of what was refused. isListed: it is there for who has it alone. Answers {status} for a
// refusal, else what body does
function holding({workEffortId, organizationPartyId}, {ifMatch, isListed = false}, body) {
    ec.message.pushErrors()
    try {
        const answer = ec.transaction.runRequireNew(null, "Error in a chore on a phone", () =>
            access.inHousehold(organizationPartyId, () => {
                const held = {...times.hold(workEffortId), own: ownRows(workEffortId)}
                if (isListed && (!held.own.length || held.work.statusId === "WeCancelled")) return {status: 404}
                const read = bare(ifMatch)
                const isRead = !!read && read !== "*"
                if (isRead && read !== tagOf(held.work, held.own.at(-1))) return {status: 412}
                return body({...held, isRead})
            })
        )
        // null for who left the household at this moment
        return answer || {status: 404}
    } catch (error) {
        if (ec.message.isFault(error)) throw error
        // by the code alone: the words may name who did it
        ec.logger.info(
            `CalDAV tasks/${workEffortId}: refused, ${error.reason || /\b[A-Z]+(?:_[A-Z]+)+\b/.exec(error.message)?.[0]}`
        )
        return {status: 409}
    } finally {
        ec.message.clearErrors()
        ec.message.popErrors()
    }
}

// ===== put =====
// What put#DavObject does for a time that timeOf answered, with the to-do as it was read: {status, etag}
function put(time, todo, {data, ifMatch, ifNoneMatch}) {
    if (bare(ifNoneMatch) === "*") return {status: 412}
    const {workEffortId} = time
    const {status} = holding(time, {ifMatch}, held => {
        // sent twice, as its answer was lost: what was done about it since stays. Who names the tag knows what is there
        const claimed = keyed.claim({
            receiptKind: "chore",
            operationType: "chore.phone",
            callerKey: ec.resource.digestText(String(data), "sha256"),
            scopeKey: workEffortId,
            expireDate: new Date(ms(ec.user.nowTimestamp) + KEPT * 86400000)
        })
        if (claimed?.earlier && !held.isRead) return {}
        doing(held, todo)
        keyed.complete(claimed, OCCURRENCE, workEffortId)
        return {}
    })
    if (status && (status !== 409 || bare(ifMatch))) return {status, etag: null}
    const {work, own} = heldNow(workEffortId)
    const isSame = !status && isAsSent(work, todo)
    if (!isSame) touch(own)
    return {status: null, etag: isSame ? tagOf(work, own.at(-1)) : null}
}
// The task and the user's rows as they are now, after a transaction of its own changed them; the chore is held first, as everywhere
const heldNow = workEffortId => ({work: times.hold(workEffortId).work, own: ownRows(workEffortId)})
// Gives a to-do another tag for the user, and their list with it, and changes nothing else. A stamp alone is not written: so a field that a task has no use
// for is changed and put back
const touch = own =>
    times.apart(() => {
        for (const {workEffortPartyId, mustRsvp, lastUpdatedStamp} of own) {
            const update = more => uncheckedCall("update#" + WORK + "Party", {workEffortPartyId, ...more})
            update({mustRsvp: mustRsvp === "N" ? null : "N"})
            update({mustRsvp, lastUpdatedStamp: new Date(Math.max(Date.now(), ms(lastUpdatedStamp) + 1))})
        }
    })
function doing(held, todo) {
    const {work, time, own, isRead} = held
    const {workEffortId} = work
    const said = saidOf(todo)
    const wants = {COMPLETED: DONE, CANCELLED: SKIPPED}[said] || null
    const pressedDate = pressedOf(todo, held)
    const close = () => act(wants === DONE ? "complete" : "skip", workEffortId, {pressedDate})
    if (!isClosed(work)) {
        edit(held, todo, {isOpen: !wants})
        if (wants) close()
        // one that the user gave up is not theirs again by what their phone still says of it
        else if (said === "IN-PROCESS" && work.statusId !== "WeInProgress" && own.length)
            act("start", workEffortId, {pressedDate})
        return
    }
    const isBack = !isBehind(held, todo) && (!wants || isOther(time, wants))
    if (isBack) {
        // Undo, to do and never under way, whatever the phone says of how far it is: OpenTasks says In process and 50 percent
        act("reopen", workEffortId)
        edit(held, todo)
        if (wants) close()
        return
    }
    // one that closed as its day passed may take it, and else nothing changes
    if (wants) close()
    // a finished one keeps its name, its note and its date: refused to who knows that it is finished
    if (isRead) edit(held, todo)
}
const saidOf = ({status, completed}) => status || (completed == null ? "NEEDS-ACTION" : "COMPLETED")
// Finished by the user, who says now that it was skipped, or skipped, and says it is done
const isOther = ({outcomeEnumId, closedByPartyId}, wants) =>
    closedByPartyId === me() && [DONE, SKIPPED].includes(outcomeEnumId) && outcomeEnumId !== wants
// Whether a phone that names no tag does not know that the time was closed: somebody else closed it, or the user did after the phone wrote this
const isBehind = ({time, isRead}, {lastModified}) =>
    !isRead && (time.closedByPartyId !== me() || (lastModified != null && ms(lastModified) + 1000 < ms(time.doneDate)))
// When the person pressed it: COMPLETED, and where the phone gives none, as for Cancelled, when it last changed the to-do, unless that is only what it
// was sent. Null for now. The closing of a day that passed is a later change than any press on that day, so there it is held against the making of the time
function pressedOf({completed, lastModified}, {work, time}) {
    const known = time.outcomeEnumId === PASSED ? work.createdDate : work.lastUpdatedStamp
    const pressed = ms(completed) ?? (ms(lastModified) > ms(known) ? ms(lastModified) : null)
    return pressed == null ? null : new Date(pressed)
}
const plain = value =>
    String(value ?? "")
        .replace(/\r\n?/g, "\n")
        .trim()
const minute = value => (value == null ? null : Math.floor(ms(value) / 60000))
// What of a to-do is another than the task has it. No name is no change. A start that only says the due time again, as Reminders of Apple writes it, is
// none. Before it is done how far it is counts too: 100 says nothing of one that is not done
function changesOf(todo, work, {isOpen = false} = {}) {
    const {summary, description, priority, percentComplete, start} = todo
    const due = dueOf(todo)
    const changes = {}
    if (plain(summary) && plain(summary) !== plain(work.workEffortName)) changes.workEffortName = summary
    if (plain(description) !== plain(work.description)) changes.description = description || null
    if (minute(due) !== minute(work.estimatedCompletionDate)) changes.estimatedCompletionDate = due
    if (Number(priority || 0) && Number(priority) !== Number(work.priority || 0)) changes.priority = Number(priority)
    if (minute(start) !== minute(work.estimatedStartDate) && (start == null || minute(start) !== minute(due)))
        changes.estimatedStartDate = start == null ? null : new Date(ms(start))
    const percent = Number(percentComplete || 0)
    if (isOpen && percent !== 100 && percent !== Number(work.percentComplete || 0)) changes.percentComplete = percent || null
    return changes
}
// Writes what a phone says of the name, the note and the date. With no tag that is what the user may change, and not what an old copy says
function edit({work, isRead}, todo, options) {
    const {workEffortId, timeUomId} = work
    const asksLook = !!looks.reasonOf(workEffortId)
    let changes = changesOf(todo, work, options)
    // of one that somebody looks at these are refused, and nothing is said of how far it is
    if (asksLook) changes = pick(changes, ["workEffortName", "description", "estimatedCompletionDate"])
    if (!isRead && Object.keys(changes).length) changes = !asksLook && mayEdit(workEffortId) ? newsOf(changes, work, todo, options) : {}
    if (Object.keys(changes).length)
        uncheckedCall("mantle.work.TaskServices.update#Task", {workEffortId, ...changes, ...(timeUomId ? {timeUomId} : {})})
}
function mayEdit(workEffortId) {
    const {work, time} = times.hold(workEffortId)
    return chores.mayWith(work, {}, time).move
}
// Of the changes that a phone with no tag says, those that are its person's: not of a field that somebody else changed after the phone wrote this. Beside
// a Done, a Skip or an Undo nor one that only says again what the field was before that, as a copy that was not read again does; sent alone (isOpen) it
// is what was edited, and may be a change back. By the log of the task's fields (WorkHistory.js record)
function newsOf(changes, {workEffortId}, {lastModified}, {isOpen = false} = {}) {
    const fields = Object.keys(changes)
    const log = Array.from(
        find(AUDIT, {changedEntityName: WORK, pkPrimaryValue: workEffortId})
            .condition("changedFieldName", "in", fields)
            .orderBy("-changedDate,-auditHistorySeqId")
            .useCache(false)
            .list()
    )
    const isNews = field => {
        const all = log.filter(row => row.changedFieldName === field)
        const at = all.findIndex(row => row.changedByUserId !== ec.user.userId)
        if (at < 0) return true
        const isOld = !isOpen && all.slice(at).some(({oldValueText}) => isValue(field, oldValueText, changes[field]))
        return !isOld && ms(lastModified) > ms(all[at].changedDate)
    }
    return pick(changes, fields.filter(isNews))
}
// Whether a value is that of the log, which keeps the first 4000 characters of a text
const isValue = (field, logged, value) =>
    /Date$/.test(field) ? minute(logged) === minute(value) : plain(logged).slice(0, 3900) === plain(value).slice(0, 3900)
// Whether a time is as the phone sent it, for what a to-do says of it
function isAsSent(work, todo) {
    const now = todoOf(work)
    const said = saidOf(todo)
    const isDone = said === "COMPLETED"
    return (
        now.status === said &&
        !Object.keys(changesOf(todo, work, {isOpen: !isDone})).length &&
        (!isDone || (todo.completed != null && Math.abs(ms(todo.completed) - ms(now.completed)) < 1000))
    )
}

// ===== delete =====
// What delete#DavObject does for such a time: {status}. One that is not in the person's list is not there. Who has it can't this time, who helps takes
// themself off, and a finished one leaves the list of this person alone, who has it again after an Undo (ChoreTimes.js takeBack)
function remove(time, ifMatch) {
    const {workEffortId} = time
    const {status = null} = holding(time, {ifMatch, isListed: true}, ({work, own}) => {
        if (isClosed(work)) times.apart(() => times.take(own, ec.user.nowTimestamp, {statusId: times.OFF_LIST}))
        else act("release", workEffortId)
        return {}
    })
    if (status !== 409 || bare(ifMatch)) return {status}
    touch(heldNow(workEffortId).own)
    return {status: null}
}
;({timeOf, put, remove})
