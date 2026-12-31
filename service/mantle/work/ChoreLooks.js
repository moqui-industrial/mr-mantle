// The look at a chore's work before it is done (mr-home plan/design-home-auto.md §4.6): which times ask for one and why, whether one waits for it, and who
// looks. ChoreActs.js has what a person does about it, ChoreTimes.js makes and closes the times, and ChoreAccess.js asks here for its table.
//
// A time asks for a look by a policy of its own, WppChoreLook, which guards it: every generic service of tasks refuses the time (WorkProcesses.js), and the
// services of chores, which write a task themselves, are the only way past it. It has the reason as it was when the time was made, so that what an arranger
// turns on or off holds from the next time on. "Ready to look at" is a question of the kind review about the time (WorkHelp.js), and the time waits while
// that is open.
//
// Nobody looks at their own work: not who had the time at any moment since it was started, a helper too and who gave it up since, not who started it, who
// is said to have done it or who asks. And no work waits for somebody who cannot come: in place of one who is away, has left, may look no more or did the
// work, anybody looks who may.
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
const {CHORE, CLOSED, isOn, peopleOf} = ec.resource.script("component://mr-mantle/service/mantle/work/ChoreAccess.js")
const WORK = "mantle.work.effort.WorkEffort"
const POLICY = WORK + "ProcessPolicy"
const HELP = "mantle.work.effort.WorkHelpRequest"
const [LOOK, REVIEW] = ["WppChoreLook", "WhkReview"]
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
    const sorted = Array.from(rows).sort(
        (a, b) => ms(b.fromDate) - ms(a.fromDate) || (a.workHelpRequestId < b.workHelpRequestId ? 1 : -1)
    )
    return Map.groupBy(sorted, row => row.recordId)
}
const isOpen = question => !question.answeredDate && !question.thruDate
const openIn = questions => (questions || []).find(isOpen) || null
// The open one about a time, for which it waits; null for none
const waitingOf = workEffortId => openIn(questionsOf([workEffortId]).get(workEffortId))

// ===== who looks =====
// The people of a household who may look at the work of others, [partyId], and who sees every chore, a Set. For the times of one answer, as it is read once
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
// The account by which a time that is worked on was started, by the log of its status, as that need not be who has it
function starterUserId(workEffortId) {
    const of = {changedEntityName: WORK, changedFieldName: "statusId", pkPrimaryValue: workEffortId}
    const log = find("moqui.entity.EntityAuditLog", of).orderBy("-changedDate,-auditHistorySeqId").limit(1)
    const [last] = Array.from(log.list())
    return last?.newValueText === "WeInProgress" ? last.changedByUserId : null
}
// Who had a time at any moment since it was started, or has it now. isHeld: read as they are now, by who holds the chore
function hadBy({workEffortId, actualStartDate}, isHeld) {
    const rows = find(WORK + "Party", {workEffortId, roleTypeId: "Assignee"}).useCache(false)
    const since = ms(actualStartDate)
    const isSince = row => active(row) || (since != null && ms(row.thruDate) >= since)
    return Array.from((isHeld ? rows.forNoKeyUpdate(true) : rows).list()).filter(row => isOn(row) && isSince(row))
}
// Who looks at a time {chore, work, time}: {able, here, who}, party ids. able: whoever may; here: those of them who are not away; who: the one that the
// chore names, or in place of one who cannot, whoever is here, or with nobody here whoever may. question: the open one about it. doers: who else did it
function lookersOf(
    {chore, work, time},
    {question = null, doers = [], isHeld = false, about = people(chore.organizationPartyId)} = {}
) {
    const {workEffortId} = work
    const had = hadBy(work, isHeld)
    const starterId = work.statusId === "WeInProgress" ? starterUserId(workEffortId) : null
    const starter = starterId ? one("moqui.security.UserAccount", {userId: starterId})?.partyId : null
    const did = [...had.map(row => row.partyId), starter, ...doers]
    if (question) did.push(question.askedByPartyId, time.doneByPartyId)
    const on = peopleOf(chore.choreId)
    const sees = partyId => about.seeing.has(partyId) || on.some(row => row.partyId === partyId)
    const able = about.accepting.filter(partyId => !did.includes(partyId) && sees(partyId))
    const today = zones.dayIn(ec.user.nowTimestamp, time.timeZone || zones.organizationZone(chore.organizationPartyId))
    const isAway = partyId => on.some(row => row.partyId === partyId && calendarDateText(row.awayThruDate) >= today)
    const here = able.filter(partyId => !isAway(partyId))
    const named = here.filter(partyId => partyId === chore.lookPartyId)
    return {able, here, who: [named, here, able].find(list => list.length) || []}
}
// Whether a person answers a question about a look: the one asked, or whoever looks where it names nobody or somebody who cannot come, and the one whom the
// chore names since
function mayAnswer(partyId, askedPartyId, {able, here, who}, {lookPartyId}) {
    if (!able.includes(partyId)) return false
    if (partyId === askedPartyId) return true
    return who.includes(partyId) && (!askedPartyId || !here.includes(askedPartyId) || partyId === lookPartyId)
}

// ===== the end of its day =====
// Those of the times (rows with their choreId and timeZone) that stay though their day is over: one that waits for a look that somebody can give, and one
// until the end of the day on which a look was last answered or taken back, for the one more thing. A Set of ids
function stayOpen(times, now) {
    const questions = questionsOf(times.map(time => time.workEffortId))
    const stays = time => {
        const {workEffortId, choreId, timeZone} = time
        const about = questions.get(workEffortId)
        if (!about) return false
        const question = openIn(about)
        if (question) {
            const held = {chore: one(CHORE, {choreId}), work: one(WORK, {workEffortId}), time}
            if (lookersOf(held, {question}).able.length) return true
        }
        const today = zones.dayIn(now, timeZone)
        return about.some(row => !isOpen(row) && zones.dayIn(row.answeredDate || row.thruDate, timeZone) >= today)
    }
    return new Set(times.filter(stays).map(time => time.workEffortId))
}

// ===== for the lists =====
// What the times (rows of ChoreOccurrenceDetail of one household) say of a look, by their ids, for those that ask for one: {reason, question, note, who,
// mayLook}. who: party ids; mayLook: whether the user answers the open question; note: the one more thing that was said last, for who asked or has it.
// chores: Map of the chores by id
function lookOf(times, chores, organizationPartyId, partyId) {
    const reasons = reasonsOf(times.map(time => time.workEffortId))
    const asking = times.filter(time => reasons.has(time.workEffortId) && !CLOSED.includes(time.statusId))
    const ids = asking.map(time => time.workEffortId)
    const questions = ids.length ? questionsOf(ids) : new Map()
    const works = new Map(rowsIn(WORK, "workEffortId", ids).map(work => [work.workEffortId, work]))
    const about = ids.length ? people(organizationPartyId) : null
    const found = new Map(
        Array.from(reasons, ([id, reason]) => [id, {reason, question: null, note: null, who: [], mayLook: false}])
    )
    for (const time of asking) {
        const {workEffortId, choreId} = time
        const chore = chores.get(choreId)
        const [last] = questions.get(workEffortId) || []
        const question = openIn(questions.get(workEffortId))
        const lookers = lookersOf({chore, work: works.get(workEffortId), time}, {question, about})
        // what was said before the time was given back to do is over
        const isSaid = !question && !!last?.answeredDate && !last.thruDate && last.isAgreed !== "Y"
        Object.assign(found.get(workEffortId), {
            question,
            who: lookers.who,
            mayLook: !!question && !!partyId && mayAnswer(partyId, question.askedPartyId, lookers, chore),
            note: isSaid ? {text: last.answerText, askedByPartyId: last.askedByPartyId} : null
        })
    }
    return found
}
;({REVIEW, ELSEWHERE, reasonOf, put, waitingOf, people, starterUserId, lookersOf, mayAnswer, stayOpen, lookOf})
