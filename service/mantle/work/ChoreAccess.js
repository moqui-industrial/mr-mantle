// Who may do what with a chore of a household (mr-home plan/design-home-auto.md §1.1, §4.3), for whoever asks: the services of chores, the rule of a
// household's tasks (HouseholdTasks.js) and CalDAV. An occurrence of a chore is a task of the purpose WepChore. Its state and its date change by the
// table here, whatever service writes them; its people, its schedule and its kind, that there is one and that there is none any more are the chores'
// services' own, which write within own(). With no household on the server no task is a chore.
//
// Not inert: whose request it is counts at each call. CC0 plus patent grant.
const {find, one, denied, active} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const access = () => ec.resource.script("component://mr-mantle/service/mantle/Access.js")
const times = () => ec.resource.script("component://mr-mantle/service/mantle/work/ChoreTimes.js")
const looks = () => ec.resource.script("component://mr-mantle/service/mantle/work/ChoreLooks.js")
const WORK = "mantle.work.effort.WorkEffort"
const CHORE = "mantle.work.chore.Chore"
const PARTICIPANT = "mantle.work.chore.ChoreParticipant"
const OCCURRENCE = "mantle.work.chore.ChoreOccurrence"
const PURPOSE = "WepChore"
const FLOW = "WorkEffortChore"
const CLOSED = ["WeComplete", "WeClosed", "WeCancelled"]
const OWN = "ChoreAccess|own"
const L = text => ec.l10n.localize(text)
const ONLY_THERE = "A chore is changed in Chores"

const me = () => ec.user.userAccount?.partyId || null

// ===== the table =====
// What a person may do with one occurrence, as {sees, works, start, done, ready, look, take, move, skip, give, swap, help, release, undo}, each true or false. It
// is asked with plain values and reads nothing:
//   isHere         the person is of the chore's household, as who asks counts it: the request is that household's (a page, a service), or they are in it
//                  now whatever the request is (a phone)
//   isNamed        they are on the chore
//   isAssignee     they have this occurrence now: it was given to them, they took it, or they help with it
//   hasView, hasDo, hasEdit   they hold CHORE_VIEW, CHORE_DO, CHORE_EDIT in that household (Access.js hasIn)
//   isForAnyone    nobody has the occurrence now
//   isOpen         it is to do or somebody is working on it
//   isWithdrawn    it was closed by Undo or a pause, and not by a person's Done or Skip
//   isPassed       it was closed because its day passed
//   isPressedInTime   what is asked was pressed before that, and only comes now
//   isCloser       they closed it, whoever did it
//   isUndoTime     it may still be taken back: nobody has done anything with the next one, and the day after has not ended
//   asksLook       somebody looks at the work before it is done (ChoreLooks.js): "Ready to look at" is there in place of Done, once it is started
//   isStarted      somebody is working on it
//   isWaiting      it is said to be ready, and waits for the look
//   mayLook        they may give that look, as ChoreLooks.js has it
//   isAlone        nobody else could look at it once they have a part in it
// A guest has no CHORE_VIEW, so what they do is with the chores that name them.
function may({
    isHere,
    isNamed,
    isAssignee,
    hasView,
    hasDo,
    hasEdit,
    isForAnyone,
    isOpen,
    isWithdrawn,
    isPassed,
    isPressedInTime,
    isCloser,
    isUndoTime,
    asksLook,
    isStarted,
    isWaiting,
    mayLook,
    isAlone
}) {
    const sees = !!isHere && !!(hasView || isNamed || isAssignee)
    const does = sees && !!(isAssignee || hasDo)
    const arranges = sees && !!(isAssignee || hasEdit)
    const closes = !!isOpen || (!!isPassed && !!isPressedInTime)
    const has = sees && !!isAssignee && !!isOpen
    return {
        sees,
        // anything at all
        works: does || arranges,
        start: does && !!isOpen && !isAlone,
        // of somebody else's it is "I did it"
        done: does && closes && !asksLook,
        ready: does && !!isOpen && !!asksLook && !!isStarted && !isWaiting && !isAlone,
        look: sees && !!isOpen && !!isWaiting && !!mayLook,
        take: sees && !!hasDo && !!isForAnyone && !!isOpen,
        move: arranges && !!isOpen,
        skip: arranges && closes,
        // to somebody else, this time alone
        give: sees && !!hasEdit && !!isOpen && !isWaiting,
        // what is ready to look at needs neither
        swap: has && !isWaiting,
        help: has && !isWaiting,
        release: has,
        undo: sees && !isOpen && !isPassed && !isWithdrawn && !!isUndoTime && !!(isCloser || hasEdit)
    }
}

// ===== its values =====
const isChore = row => row?.purposeEnumId === PURPOSE && households.isHousehold(row.organizationPartyId)
// The occurrence row of a task, by its id; null for a task that is no chore. Asked at every change of any task, so by its purpose first, of the task that
// the change reads anyway
const timeOf = workEffortId =>
    households.ids().length && one(WORK, {workEffortId})?.purposeEnumId === PURPOSE ? one(OCCURRENCE, {workEffortId}) : null
const isTime = workEffortId => !!timeOf(workEffortId)
const rightsIn = organizationPartyId => {
    const holds = permission => access().hasIn(permission, organizationPartyId)
    return {hasView: holds("CHORE_VIEW"), hasDo: holds("CHORE_DO"), hasEdit: holds("CHORE_EDIT")}
}
// Rows of a chore's or a task's people that are in effect, in their order
const current = (entity, conditions) =>
    Array.from(find(entity, conditions).orderBy("sequenceNum,fromDate").useCache(false).list()).filter(row => active(row))
const peopleOf = choreId => (choreId ? current(PARTICIPANT, {choreId}) : [])
const isOn = row => row.roleTypeId === "Assignee" && !["WeptDeclined", "WeptUnassigned"].includes(row.statusId)
const assigneesOf = workEffortId =>
    Array.from(
        find(WORK + "Party", {workEffortId, roleTypeId: "Assignee"})
            .orderBy("fromDate")
            .useCache(false)
            .list()
    )
        .filter(row => active(row) && isOn(row))
        .map(row => row.partyId)
// What the values of an occurrence are for the user. work: the task; occurrence: its row, null for none; namedIds and assigneeIds: the people on the
// chore and those who have this one; rights: as rightsIn answers; look: {asksLook, isWaiting, mayLook, isAlone}, none for one that asks for none. The three that
// nothing here knows are the asker's own: isHere, isPressedInTime, isUndoTime
function valuesOf({work, occurrence, namedIds, assigneeIds, rights, look = {}}) {
    const mine = me()
    return {
        ...rights,
        ...look,
        isStarted: work.statusId === "WeInProgress",
        isNamed: !!mine && namedIds.includes(mine),
        isAssignee: !!mine && assigneeIds.includes(mine),
        isForAnyone: !assigneeIds.length,
        isOpen: !CLOSED.includes(work.statusId),
        isWithdrawn: occurrence?.outcomeEnumId === "ChoWithdrawn",
        isPassed: occurrence?.outcomeEnumId === "ChoPassed",
        isCloser: !!mine && occurrence?.closedByPartyId === mine
    }
}
// The same of a look, for one task, without who gives it, which the lists, a start and the question ask for themselves (ChoreLooks.js lookersOf)
function lookAt({workEffortId, statusId}) {
    const asksLook = !!looks().reasonOf(workEffortId)
    return {asksLook, isWaiting: asksLook && statusId === "WeInProgress" && !!looks().waitingOf(workEffortId)}
}
// The household whose request it is; null in a business's and in HOME with none
const homeHere = () => households.mode()?.householdPartyId || null
// The table for the user and one task that is a chore (a row). asked: the values that are the asker's own; isHere is by the request unless given.
// occurrence: its row, where the asker holds it
function mayWith(work, asked = {}, occurrence = one(OCCURRENCE, {workEffortId: work.workEffortId})) {
    const values = valuesOf({
        work,
        occurrence,
        namedIds: peopleOf(occurrence?.choreId).map(row => row.partyId),
        assigneeIds: assigneesOf(work.workEffortId),
        rights: rightsIn(work.organizationPartyId),
        look: lookAt(work)
    })
    return may({...values, isHere: homeHere() === work.organizationPartyId, ...asked})
}
// The task of a chore that the user sees in this request; null for any other. It is read past their filters, which find everything of the household
// for its people and for a guest nothing but what they have themself
function seenTask(workEffortId) {
    const row = homeHere() ? one(WORK, {workEffortId}) : null
    return row && isChore(row) && mayWith(row).sees ? row : null
}
// Whether a task is a chore to do that the user sees and nobody has
function isForAnyone(workEffortId) {
    const row = seenTask(workEffortId)
    return !!row && !CLOSED.includes(row.statusId) && !assigneesOf(workEffortId).length
}
// The tasks (ids) of a household's chores that a person is on, whoever has them
function namedTasks(partyId, organizationPartyId) {
    const on = Array.from(find(PARTICIPANT, {partyId}).useCache(false).list()).filter(row => active(row))
    if (!on.length) return []
    const choreIds = on.map(row => row.choreId)
    const times = find(OCCURRENCE + "Detail", {organizationPartyId})
        .condition("choreId", "in", choreIds)
        .selectField("workEffortId")
    return Array.from(times.useCache(false).list(), row => row.workEffortId)
}
// Whether the user sees a chore (its row) in this request: any of the household's, or one they are on or have a time of to do
function sees(chore) {
    if (homeHere() !== chore.organizationPartyId) return false
    return rightsIn(chore.organizationPartyId).hasView || isOnIt(chore.choreId)
}
// The chore (its row) that the user sees in this request, read past their filters as seenTask() reads a time; null for any other
function seenChore(choreId) {
    const row = choreId ? one(CHORE, {choreId}) : null
    return row && sees(row) ? row : null
}
function isOnIt(choreId) {
    const mine = me()
    if (!mine) return false
    if (peopleOf(choreId).some(row => row.partyId === mine)) return true
    const times = Array.from(find(OCCURRENCE, {choreId, outcomeEnumId: null}).useCache(false).list())
    return times.some(row => assigneesOf(row.workEffortId).includes(mine))
}

// ===== every other writer of the task =====
const isOwn = () => !!ec.context.sharedMap[OWN]
// Runs body as the work of the chores' services: they have asked who may, and write a chore's task whole
function own(body) {
    const shared = ec.context.sharedMap
    const before = shared[OWN]
    shared[OWN] = true
    try {
        return body()
    } finally {
        shared[OWN] = before
    }
}
// What any other service changes of a chore's task: this, and WITH_STATUS
const GIVEN = ["workEffortName", "description", "priority", "estimatedStartDate", "estimatedCompletionDate"]
// What a change of the status writes with it, or a rule of the entity after it, when the field was empty and the chore is closed
// already, or under way for its start
const WITH_STATUS = ["statusId", "resolutionEnumId", "percentComplete", "actualStartDate", "actualCompletionDate"]
const MOVES = {WeInPlanning: "start", WeInProgress: "start", WeComplete: "done", WeCancelled: "skip"}
const plain = value => String((value instanceof Date ? value.getTime() : value) ?? "")
// The services of tasks write the unit of its hours with everything they store, which says nothing of a chore
const UNSAID = ["lastUpdatedStamp", "timeUomId"]
function changedFields(row, original) {
    const [now, before] = [row.getMap(), original.getMap()]
    return Object.keys(now).filter(field => !UNSAID.includes(field) && plain(now[field]) !== plain(before[field]))
}
// The rule of a chore's task as it is written by any other service, by an entity's own service or by a phone (HouseholdTasks.js guard). Who writes is
// asked by whether they are in the household now: the service has asked for its request, and a phone's request names none. What closing one means for
// the chore follows by the rule of the task's service (ChoreTimes.js closed); a date is kept on the occurrence here, before the row is written.
function guard(row, original) {
    if (isOwn()) return
    if (!original || !isChore(original)) denied("CHORES_ONLY", L(ONLY_THERE))
    const changed = changedFields(row, original)
    if (!changed.length) return
    if (!changed.every(field => GIVEN.includes(field) || WITH_STATUS.includes(field))) denied("CHORES_ONLY", L(ONLY_THERE))
    // the chore before the task, as every change of its times has it; whoever waited here for another finds it changed
    const held = times().hold(row.workEffortId)
    if (held?.work.statusId !== original.statusId)
        denied("REVISION_CHANGED", L("Somebody changed this at the same moment; open it again"))
    const closed = CLOSED.includes(original.statusId)
    if (changed.includes("statusId") && closed) denied("NOT_UNDONE_HERE", L("This is taken back where it was done"))
    const can = mayWith(original, {isHere: !!households.membershipOf(original.organizationPartyId, me())})
    // one that somebody looks at is changed by the chores' services alone, as every service of tasks says by its policy (WorkProcesses.js)
    if (can.sees && looks().reasonOf(row.workEffortId)) denied("MANAGED_WORK", L(looks().ELSEWHERE))
    const isStatus = changed.includes("statusId")
    const isAfter = field => closed || (field === "actualStartDate" && original.statusId === "WeInProgress")
    const follows = field => WITH_STATUS.includes(field) && (isStatus || (!plain(original[field]) && isAfter(field)))
    // a name, a note or a date is changed for this one time, as Move is, and so is what was written of its start or its end
    const needs = new Set(changed.map(field => (follows(field) ? "works" : "move")))
    if (isStatus) needs.add(MOVES[row.statusId])
    if (Array.from(needs).some(need => !can[need]))
        denied("PERMISSION_DENIED", L("That is for who has the chore, or for who arranges the chores"))
    if (closed) return
    const move = changed.includes("estimatedCompletionDate") ? times().moved(row, held) : null
    times().write(held.time, move || {})
    if (move) times().remind(held.chore, row.workEffortId, {wasDue: original.estimatedCompletionDate})
}
;({
    CHORE,
    PARTICIPANT,
    OCCURRENCE,
    PURPOSE,
    FLOW,
    CLOSED,
    ONLY_THERE,
    may,
    mayWith,
    valuesOf,
    rightsIn,
    isChore,
    isTime,
    timeOf,
    isOn,
    homeHere,
    peopleOf,
    assigneesOf,
    sees,
    seenChore,
    seenTask,
    isForAnyone,
    namedTasks,
    own,
    isOwn,
    guard
})
