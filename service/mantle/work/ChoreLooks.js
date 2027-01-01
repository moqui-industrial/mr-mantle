// The look at a chore's work before it is done (mr-home plan/design-home-auto.md §4.6): which times ask for one and why, whether one waits for it, and who
// looks. ChoreActs.js has what a person does about it, ChoreTimes.js makes and closes the times, and ChoreAccess.js asks here for its table.
//
// A time asks for a look by a policy of its own, WppChoreLook, which guards it: every generic service of tasks refuses the time (WorkProcesses.js), and the
// services of chores, which write a task themselves, are the only way past it. It has the reason as it was when the time was made, so that what an arranger
// turns on or off holds from the next time on. "Ready to look at" is a question of the kind review about the time (WorkHelp.js), and the time waits while
// that is open.
//
// Nobody looks at their own work: who had the time at any moment since it was first started, a helper too and who gave it up since, who started it, who
// said that it was ready and who was said to have done it, each through one more thing, a Ready that was taken back and a swap, until the time is closed. Undo
// begins anew. And no work waits for somebody who cannot come: in place of one who is away, has left, may look no more or did the work, anybody looks who may,
// and who asked may open the look to anybody at any moment.
//
// Not inert: whose request it is counts at each call. CC0 plus patent grant.
const {find, one, uncheckedCall, active, ms, calendarDateText} = ec.resource.script(
    "component://mr-mantle/service/mantle/ledger/EntityLib.js"
)
const {rowsIn, unique, yes} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {closed: isAccountClosed} = ec.resource.script("component://framework/service/org/moqui/impl/AccountMail.js")
const access = ec.resource.script("component://mr-mantle/service/mantle/Access.js")
const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const zones = ec.resource.script("component://mr-mantle/service/mantle/party/TimeZones.js")
const {OCCURRENCE, CLOSED, isOn, peopleOf} = ec.resource.script("component://mr-mantle/service/mantle/work/ChoreAccess.js")
const WORK = "mantle.work.effort.WorkEffort"
const POLICY = WORK + "ProcessPolicy"
const HELP = "mantle.work.effort.WorkHelpRequest"
const LOG = "moqui.entity.EntityAuditLog"
const [LOOK, REVIEW] = ["WppChoreLook", "WhkReview"]
const STARTED = "WeInProgress"
// What every other service of tasks says to who sees the chore
const ELSEWHERE = "Somebody looks at this chore before it is done. Start it and say that it is ready in Chores"

// ===== which times ask for a look =====
// The reasons of those of the times that ask for one, by their ids
function reasonsOf(workEffortIds) {
    const rows = rowsIn(POLICY, "workEffortId", unique(workEffortIds), {processPolicyEnumId: LOOK, guardsExecution: "Y"})
    return new Map(rows.filter(row => active(row)).map(row => [row.workEffortId, row.comments]))
}
const reasonOf = workEffortId => reasonsOf([workEffortId]).get(workEffortId) || null
// Gives a time that is made (isNew), or opened again as the next one, what its chore asks for now
function put(workEffortId, {lookRequired, lookReason}, now, isNew = false) {
    const row = isNew ? null : one(POLICY, {workEffortId})
    if (yes(lookRequired))
        uncheckedCall((row ? "update#" : "create#") + POLICY, {
            workEffortId,
            fromDate: now,
            thruDate: null,
            processPolicyEnumId: LOOK,
            guardsExecution: "Y",
            comments: lookReason
        })
    else if (row && active(row)) uncheckedCall("update#" + POLICY, {workEffortId, thruDate: now})
}

// ===== the question =====
// Those about the times, the newest first, by the time; ended ones too
function questionsOf(workEffortIds) {
    const rows = rowsIn(HELP, "recordId", unique(workEffortIds), {recordEntityName: WORK, helpKindEnumId: REVIEW})
    return Map.groupBy(newestFirst(rows), row => row.recordId)
}
// The same of one time, as they are now where its chore is held
function questionsAbout(workEffortId, isHeld = false) {
    const query = find(HELP, {recordId: workEffortId, recordEntityName: WORK, helpKindEnumId: REVIEW}).useCache(false)
    return newestFirst((isHeld ? query.forNoKeyUpdate(true) : query).list())
}
const newestFirst = rows =>
    Array.from(rows).sort((a, b) => ms(b.fromDate) - ms(a.fromDate) || (a.workHelpRequestId < b.workHelpRequestId ? 1 : -1))
const isOpen = question => !question.answeredDate && !question.thruDate
const openIn = questions => (questions || []).find(isOpen) || null
// The open one about a time, for which it waits; null for none
const waitingOf = workEffortId => openIn(questionsAbout(workEffortId))

// What the table of ChoreAccess.js asks of a look, without who gives it, for some tasks (rows) read at once: workEffortId => {asksLook, isWaiting}
function looksAt(works) {
    const reasons = reasonsOf(works.map(row => row.workEffortId))
    const started = works.filter(row => row.statusId === STARTED && reasons.has(row.workEffortId)).map(row => row.workEffortId)
    const questions = started.length ? questionsOf(started) : new Map()
    return id => ({asksLook: reasons.has(id), isWaiting: !!openIn(questions.get(id))})
}

// ===== who looks =====
// The people of a household who may look at the work of others, [partyId], and who sees every chore, a Set. For the times of one answer, as it is read once.
// Of these, mayLookAt() has those who may look at a chore that these people (onIds) are on: a guest sees no other
function people(organizationPartyId) {
    const partyIds = households.peopleOf(organizationPartyId, true)
    const accounts = Array.from(rowsIn("moqui.security.UserAccount", "partyId", partyIds)).filter(row => !isAccountClosed(row))
    const held = permission => {
        const userIds = access.heldIn(
            accounts.map(row => row.userId),
            permission,
            organizationPartyId
        )
        return unique(accounts.filter(row => userIds.includes(row.userId)).map(row => row.partyId))
    }
    return {accepting: held("CHORE_ACCEPT"), seeing: new Set(held("CHORE_VIEW"))}
}
const mayLookAt = ({accepting, seeing}, onIds) => accepting.filter(partyId => seeing.has(partyId) || onIds.includes(partyId))
// What the log says of a time since it was made, opened again or taken back, the last first: its starts, and who was said to have done it, whose name the time
// itself has only until the next one is said
function roundOf(workEffortId) {
    const log = find(LOG, {pkPrimaryValue: workEffortId})
        .condition("changedEntityName", "in", [WORK, OCCURRENCE])
        .condition("changedFieldName", "in", ["statusId", "doneByPartyId"])
        .orderBy("-changedDate,-auditHistorySeqId")
    const rows = Array.from(log.useCache(false).list())
    const isStatus = row => row.changedFieldName === "statusId"
    const end = rows.findIndex(row => isStatus(row) && CLOSED.includes(row.oldValueText))
    const all = end < 0 ? rows : rows.slice(0, end)
    return {
        status: all.find(isStatus),
        starts: all.filter(row => isStatus(row) && row.newValueText === STARTED),
        doerIds: all.filter(row => !isStatus(row) && row.newValueText).map(row => row.newValueText)
    }
}
// The account by which a time that is worked on was started, as that need not be who has it
function starterUserId(workEffortId) {
    const {status} = roundOf(workEffortId)
    return status?.newValueText === STARTED ? status.changedByUserId : null
}
// Who had a time at any moment from since on, or has it now. isHeld: read as they are now, by who holds the chore
function hadBy(workEffortId, since, isHeld) {
    const rows = find(WORK + "Party", {workEffortId, roleTypeId: "Assignee"}).useCache(false)
    const isSince = row => active(row) || (since != null && ms(row.thruDate) >= since)
    return Array.from((isHeld ? rows.forNoKeyUpdate(true) : rows).list()).filter(row => isOn(row) && isSince(row))
}
// Who looks at a time {chore, work, time}: {may, able, here, who, isBegun}, party ids. may: whoever may look at this chore; able: those of them who had no part
// in the work; here: those of these who are not away; who: the one that the chore names, or in place of one who cannot, whoever is here, or with nobody here
// whoever is able. isBegun: somebody has worked on it. questions: all that were asked about it, the newest first; doers: who else did it
function lookersOf(
    {chore, work, time},
    {
        isHeld = false,
        questions = questionsAbout(work.workEffortId, isHeld),
        doers = [],
        about = people(chore.organizationPartyId)
    } = {}
) {
    const {workEffortId} = work
    const {starts, doerIds} = roundOf(workEffortId)
    const since = starts.length ? ms(starts[starts.length - 1].changedDate) : ms(work.actualStartDate)
    const starters = rowsIn("moqui.security.UserAccount", "userId", unique(starts.map(row => row.changedByUserId)))
    const asked = since == null ? [] : questions.filter(row => ms(row.fromDate) >= since)
    const did = [
        ...[...hadBy(workEffortId, since, isHeld), ...starters].map(row => row.partyId),
        ...[...asked.map(row => row.askedByPartyId), ...doerIds, ...doers]
    ]
    const on = peopleOf(chore.choreId)
    const may = mayLookAt(
        about,
        on.map(row => row.partyId)
    )
    const able = may.filter(partyId => !did.includes(partyId))
    const today = zones.dayIn(ec.user.nowTimestamp, time.timeZone || zones.organizationZone(chore.organizationPartyId))
    const isAway = partyId => on.some(row => row.partyId === partyId && calendarDateText(row.awayThruDate) >= today)
    const here = able.filter(partyId => !isAway(partyId))
    const named = here.filter(partyId => partyId === chore.lookPartyId)
    return {may, able, here, who: [named, here, able].find(list => list.length) || [], isBegun: since != null}
}
// Whether a person answers a question about a look: the one asked, whom the chore names since, and whoever is able where it names nobody or somebody who
// cannot come
const mayAnswer = (partyId, askedPartyId, {able, here}, {lookPartyId}) =>
    able.includes(partyId) && ([askedPartyId, lookPartyId].includes(partyId) || !here.includes(askedPartyId))
// Why a person does not begin with a time, nor say that it is ready: nobody else could look at it then. In words that say what can be done, for whoever
// reads them; null where somebody could
function aloneOf({may, able, isBegun}, partyId) {
    if (able.some(each => each !== partyId)) return null
    return !isBegun && may.includes(partyId)
        ? "If you do this, nobody else here can look at it. Somebody else can do it, or it can be skipped this time"
        : "Nobody here who had no part in this can look at it now. It can be skipped this time, by who has it or who arranges the chores"
}

// ===== the end of its day =====
// Whether a time {chore, work, time} stays though its day is over: one that waits for a look that somebody can give, and one until the end of the day on
// which a look was last answered or taken back, for the one more thing
function staysOpen(held, now) {
    const {timeZone} = held.time
    const questions = questionsAbout(held.work.workEffortId)
    if (openIn(questions) && lookersOf(held, {questions}).able.length) return true
    const today = zones.dayIn(now, timeZone)
    return questions.some(row => !isOpen(row) && zones.dayIn(row.answeredDate || row.thruDate, timeZone) >= today)
}

// ===== for the lists =====
// What the times (rows of ChoreOccurrenceDetail of one household) say of a look, by their ids, for those that ask for one: {reason, question, note, who,
// mayLook, alone}. who: party ids, of one that waits those who answer it; mayLook: whether the user does; alone: aloneOf() for the user; note: the one more
// thing that was said last, for who asked or has it. chores: Map of the chores by id
function lookOf(times, chores, organizationPartyId, partyId) {
    const reasons = reasonsOf(times.map(time => time.workEffortId))
    const asking = times.filter(time => reasons.has(time.workEffortId) && !CLOSED.includes(time.statusId))
    const ids = asking.map(time => time.workEffortId)
    const questions = ids.length ? questionsOf(ids) : new Map()
    const works = new Map(rowsIn(WORK, "workEffortId", ids).map(work => [work.workEffortId, work]))
    const about = ids.length ? people(organizationPartyId) : null
    const found = new Map(
        Array.from(reasons, ([id, reason]) => [id, {reason, question: null, note: null, who: [], mayLook: false, alone: null}])
    )
    for (const time of asking) {
        const {workEffortId, choreId} = time
        const chore = chores.get(choreId)
        const asked = questions.get(workEffortId) || []
        const [last] = asked
        const question = openIn(asked)
        const lookers = lookersOf({chore, work: works.get(workEffortId), time}, {questions: asked, about})
        const answers = question ? lookers.here.filter(each => mayAnswer(each, question.askedPartyId, lookers, chore)) : []
        // what was said before the time was given back to do is over
        const isSaid = !question && !!last?.answeredDate && !last.thruDate && last.isAgreed !== "Y"
        Object.assign(found.get(workEffortId), {
            question,
            who: answers.length ? answers : lookers.who,
            alone: partyId ? aloneOf(lookers, partyId) : null,
            mayLook: !!question && !!partyId && mayAnswer(partyId, question.askedPartyId, lookers, chore),
            note: isSaid ? {text: last.answerText, askedByPartyId: last.askedByPartyId} : null
        })
    }
    return found
}
;({
    REVIEW,
    ELSEWHERE,
    reasonOf,
    put,
    questionsAbout,
    openIn,
    waitingOf,
    looksAt,
    people,
    mayLookAt,
    starterUserId,
    lookersOf,
    mayAnswer,
    aloneOf,
    staysOpen,
    lookOf
})
