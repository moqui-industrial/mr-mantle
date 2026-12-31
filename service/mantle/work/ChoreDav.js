// One time of a household's chore as a to-do on a person's phone, by CalDAV (CalendarDavServices.xml put#DavObject and delete#DavObject; mr-home
// plan/design-home-auto.md §4.4): Completed is Done, Cancelled is Skip, In process is Start, open again is Undo, and deleted is "I can't this time",
// each by the chores' own services (ChoreActs.js), which say who may. A name, a note or a date is of the one time, by the rule of its row (ChoreAccess.js
// guard).
//
// A phone sends its whole to-do, whatever was changed of it, so what it says is held against what is there, and what is so already is left alone: a snooze
// changes nothing. What it says is done whole or not at all, in a transaction of its own, and what is refused is a 409. Some send no entity tag with it
// (Tasks.org never does, Thunderbird when the person writes over what changed), so nothing tells whether they know what happened since: see isBehind.
// An answer has a tag only where the to-do is as the phone sent it; with none it reads it again, and shows what is so.
//
// Not inert: whose request it is counts at each call. CC0 plus patent grant.
const {find, one, uncheckedCall, ms, active} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const access = ec.resource.script("component://mr-mantle/service/mantle/Access.js")
const keyed = ec.resource.script("component://mr-mantle/service/mantle/ledger/KeyedCreates.js")
const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const chores = ec.resource.script("component://mr-mantle/service/mantle/work/ChoreAccess.js")
const times = ec.resource.script("component://mr-mantle/service/mantle/work/ChoreTimes.js")
const processes = ec.resource.script("component://mr-mantle/service/mantle/work/WorkProcesses.js")
const {tagOf, bare, todoOf, dueOf} = ec.resource.script("component://mr-mantle/service/mantle/work/DavTodos.js")
const {OCCURRENCE, CLOSED} = chores
const WORK = "mantle.work.effort.WorkEffort"
const [DONE, SKIPPED] = ["ChoDone", "ChoSkipped"]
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
                // one that asks for a look is only read
                if (processes.managedIds([workEffortId]).length) return {status: 403}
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
    const {status = null} = holding(time, {ifMatch}, held => {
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
    return status ? {status, etag: null} : {status: null, etag: tagFor(workEffortId, todo)}
}
function doing(held, todo) {
    const {work, time, own, isRead} = held
    const {workEffortId} = work
    const said = saidOf(todo)
    const wants = {COMPLETED: DONE, CANCELLED: SKIPPED}[said] || null
    const pressedDate = pressedOf(todo, work)
    const close = () => act(wants === DONE ? "complete" : "skip", workEffortId, {pressedDate})
    if (!isClosed(work)) {
        write(work, changesOf(todo, work, {isOpen: !wants}))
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
        write(work, changesOf(todo, work))
        if (wants) close()
        return
    }
    // one that closed as its day passed may take it, and else nothing changes
    if (wants) close()
    // a finished one keeps its name, its note and its date: refused to who knows that it is finished
    if (isRead) write(work, changesOf(todo, work))
}
const saidOf = ({status, completed}) => status || (completed == null ? "NEEDS-ACTION" : "COMPLETED")
// Finished by the user, who says now that it was skipped, or skipped, and says it is done
const isOther = ({outcomeEnumId, closedByPartyId}, wants) =>
    closedByPartyId === me() && [DONE, SKIPPED].includes(outcomeEnumId) && outcomeEnumId !== wants
// Whether a phone that names no tag does not know that the time was closed: somebody else closed it, or the user did after the phone wrote this
const isBehind = ({time, isRead}, {lastModified}) =>
    !isRead && (time.closedByPartyId !== me() || (lastModified != null && ms(lastModified) + 1000 < ms(time.doneDate)))
// When the person pressed it: COMPLETED, and where the phone gives none, as for Cancelled, when it last changed the to-do, unless that is only what it
// was sent. Null for now
function pressedOf({completed, lastModified}, {lastUpdatedStamp}) {
    const pressed = ms(completed) ?? (ms(lastModified) > ms(lastUpdatedStamp) ? ms(lastModified) : null)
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
function write({workEffortId, timeUomId}, changes) {
    if (Object.keys(changes).length)
        uncheckedCall("mantle.work.TaskServices.update#Task", {workEffortId, ...changes, ...(timeUomId ? {timeUomId} : {})})
}
// The tag of a time that is as the phone sent it; null for one that is not. Read anew, as the change was made in a transaction of its own
function tagFor(workEffortId, todo) {
    const work = find(WORK, {workEffortId}).useCache(false).forNoKeyUpdate(true).one()
    const now = todoOf(work)
    const said = saidOf(todo)
    const isDone = said === "COMPLETED"
    const isSame =
        now.status === said &&
        !Object.keys(changesOf(todo, work, {isOpen: !isDone})).length &&
        (!isDone || (todo.completed != null && Math.abs(ms(todo.completed) - ms(now.completed)) < 1000))
    return isSame ? tagOf(work, ownRows(workEffortId).at(-1)) : null
}

// ===== delete =====
// What delete#DavObject does for such a time: {status}. One that is not in the person's list is not there. Who has it can't this time, who helps takes
// themself off, and a finished one leaves the list of this person alone
const remove = (time, ifMatch) =>
    holding(time, {ifMatch, isListed: true}, ({work, own}) => {
        const {workEffortId} = work
        if (isClosed(work)) times.apart(() => times.take(own, ec.user.nowTimestamp))
        else act("release", workEffortId)
        return {}
    })
;({timeOf, put, remove})
