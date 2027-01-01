// What a person does with one time of a household's chore (ChoreServices.xml; mr-home plan/design-home-auto.md §4.3): starts, does, skips, moves, takes
// and gives it up, takes a Done or a Skip back, and asks and answers a question about it. ChoreAccess.js says who may and ChoreTimes.js writes the times.
//
// Each act is asked in the household whose request it is; a service with no such request, as a phone's, enters it (Access.js inHousehold). It holds the chore,
// its task and the time (ChoreTimes.js hold) before it looks what is there, and before them the household where it may give somebody a time (coming), so of two at once the second finds what the first did. It is told that, as
// "Noah did this", with no error and nothing changed. So is one from a page that is older than what somebody did, where it says the revision it read. A page may send an act again that it kept without a network: by its operation key it is done once,
// and answered as the first time. Who may not see the chore learns nothing, not that there is one.
//
// Not inert: whose request it is counts at each call. CC0 plus patent grant.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {find, one, rows, uncheckedCall, denied, ms} = lib
const {text, textOrNull, yes} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {closed: isAccountClosed} = ec.resource.script("component://framework/service/org/moqui/impl/AccountMail.js")
const receipts = ec.resource.script("component://framework/service/org/moqui/OperationReceipt.js")
const keyed = ec.resource.script("component://mr-mantle/service/mantle/ledger/KeyedCreates.js")
const help = ec.resource.script("component://mr-mantle/service/mantle/work/WorkHelp.js")
const access = ec.resource.script("component://mr-mantle/service/mantle/Access.js")
const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const zones = ec.resource.script("component://mr-mantle/service/mantle/party/TimeZones.js")
const chores = ec.resource.script("component://mr-mantle/service/mantle/work/ChoreAccess.js")
const times = ec.resource.script("component://mr-mantle/service/mantle/work/ChoreTimes.js")
const rule = ec.resource.script("component://mr-mantle/service/mantle/work/ChoreRule.js")
const definitions = ec.resource.script("component://mr-mantle/service/mantle/work/Chores.js")
const looks = ec.resource.script("component://mr-mantle/service/mantle/work/ChoreLooks.js")
const people = ec.resource.script("component://mr-mantle/service/mantle/work/ChorePeople.js")
const finds = ec.resource.script("component://mr-mantle/service/mantle/work/ChoreFinds.js")
const guests = ec.resource.script("component://mr-mantle/service/mantle/work/ChoreGuests.js")
const {OCCURRENCE, CLOSED, rightsIn, mayWith} = chores
const {HELPS} = times
const WORK = "mantle.work.effort.WorkEffort"
const HELP = "mantle.work.effort.WorkHelpRequest"
const HELP_SERVICES = "mantle.work.HelpServices."
const [DONE, SKIPPED, PASSED, WITHDRAWN] = ["ChoDone", "ChoSkipped", "ChoPassed", "ChoWithdrawn"]
const [ASK_HELP, ASK_SWAP, ASK_LOOK] = ["WhkHelp", "WhkSwap", looks.REVIEW]
// How long the key of an act is kept, in days
const KEPT = 90
const says = (words, values = {}) => ec.resource.expand(words, "", values)
const refuse = (reason, words, values) => denied(reason, says(words, values))
const missing = () => refuse("RECORD_UNAVAILABLE", "That chore is not available")
const me = () => ec.user.userAccount?.partyId || null
const isClosed = work => CLOSED.includes(work.statusId)

// ===== an act =====
// The claim of an act by the user's own key. scopeKey: what the key is of beside the act
const requestOf = (verb, {operationKey}, scopeKey) => ({
    receiptKind: "chore",
    operationType: "chore." + verb,
    callerKey: text(operationKey).slice(0, 255) || null,
    scopeKey,
    expireDate: new Date(ms(ec.user.nowTimestamp) + KEPT * 86400000)
})
// An act by which a time may come to somebody: the household is held before the chore, as who ends a place holds it, and what they may is read after that, so that nobody
// has a time whose place ends at the same moment
const coming = act => p => {
    const organizationPartyId = definitions.holdHome(p.organizationPartyId)
    if (!households.membershipOf(organizationPartyId, me())) missing()
    return act(p)
}
const isSent = request => !!(request.callerKey && request.scopeKey && receipts.previous(request))
// The time of a chore that p names, held, for body(held), which writes and answers whether it changed anything, or a map with that as isChanged and what
// else the service answers. scopeKey: what the operation key is of beside the act, the time itself where none is given
function acting(verb, p, body, scopeKey = text(p.workEffortId)) {
    definitions.openHome(p.organizationPartyId)
    const workEffortId = text(p.workEffortId)
    const request = requestOf(verb, p, scopeKey)
    // before anything is held. One who gave a chore up, and sees it no more, may ask again whether they did
    if (!chores.seenTask(workEffortId) && !isSent(request)) missing()
    const held = times.hold(workEffortId)
    if (!held) missing()
    const claimed = keyed.claim(request)
    if (claimed?.earlier)
        return answerOf(verb, p, held, {...JSON.parse(claimed.earlier.resultJson || "{}"), alreadyApplied: true})
    if (!chores.seenTask(workEffortId)) missing()
    const out = body(held)
    const result = typeof out === "object" ? {isChanged: true, ...out} : {isChanged: out !== false}
    keyed.complete(claimed, OCCURRENCE, workEffortId, result)
    return answerOf(verb, p, held, {...result, alreadyApplied: false})
}
// What a page needs with no second call: the time as find#ChoreOccurrences has it, with who did it and until when it can be taken back, and the open
// one after it. Nothing of what they do not see: a guest who has this time alone, or who gave it up
function answerOf(verb, p, {chore, work}, result) {
    const {workEffortId} = work
    const out = {...result, workEffortId, message: null, occurrence: null, next: null}
    if (!chores.seenTask(workEffortId)) return out
    const openId = times.openOf(chore.choreId)
    const nextId = openId && openId !== workEffortId && chores.seenTask(openId) ? openId : null
    const found = finds.timesById([workEffortId, nextId].filter(Boolean), chore.organizationPartyId)
    out.occurrence = found.get(workEffortId)
    out.next = found.get(nextId) || null
    if (!result.isChanged) out.message = (result.isStale ? olderText : messageOf)(verb, out.occurrence, p)
    return out
}
// What a person is told whose act changed nothing. Somebody whom they may not know of is not named
function messageOf(verb, {workEffortId, state, doneByPartyId, doneByName: personName, personList, isMine, isReady}, {toPartyId}) {
    const by = (mine, theirs, anybodys) =>
        doneByPartyId === me() && doneByPartyId ? says(mine) : personName ? says(theirs, {personName}) : says(anybodys)
    if (verb === "correct") return null
    if (state === "done") return by("You have done this already", "${personName} did this", "This is done already")
    if (state === "skipped") return by("You have skipped this already", "${personName} skipped this", "This was skipped already")
    if (state === "passed") return says("The day for this is over")
    if (verb === "reopen") return says("This is to do already")
    if (isReady && ["start", "ask"].includes(verb)) return says("This waits for a look already")
    if (verb === "ask") return says("There is one more thing to do first")
    if (verb === "start")
        return says(isStarter(workEffortId) ? "You have started this already" : "Somebody works on this already")
    if (verb === "give") {
        const {isMe, name} = personList.find(row => row.partyId === text(toPartyId)) || {}
        return isMe ? says("You have this already") : name ? says("${personName} has this already", {personName: name}) : null
    }
    if (verb !== "take") return null
    if (isMine) return says("You have this already")
    return personList.length ? says("${personName} does this", {personName: personList[0].name}) : null
}
// What a person is told whose page was older than what somebody did, and who changed nothing by it: of a time that two give at once, who has it
function olderText(verb, {workEffortId, personList}) {
    if (verb !== "give") return says("This changed meanwhile. Look at it again")
    const holder = times.assignees(workEffortId).find(row => !isHelp(row))
    const {isMe, name: personName} = personList.find(row => row.partyId === holder?.partyId) || {}
    if (isMe) return says("This changed meanwhile: you have it now")
    return personName
        ? says("This changed meanwhile: ${personName} has it now", {personName})
        : says("This changed meanwhile: anyone can do it now")
}
const isStarter = workEffortId => looks.starterUserId(workEffortId) === ec.user.userId
// For an act on what is closed already: false, so that who may do something with it is told what became of it. One that was withdrawn nobody did, so
// that a Done on it is not lost without a word
function toldOf({work, time}) {
    if (time.outcomeEnumId === WITHDRAWN)
        refuse("NOT_TO_DO", "This is not to do any more: the one before it was taken back, or the chore is paused or has ended")
    if (!mayWith(work, {}, time).works) refuse("PERMISSION_DENIED", "That is for who does the chores here")
    return false
}
const OF_ARRANGERS = "That is for who has the chore, or for who arranges the chores"
// Whether somebody has changed the time since the page read it, where it says the revision. Such an act changes nothing (OLDER), and is told so
const isOlder = ({expectedRevision}, {revision}) => ![String(revision), ""].includes(text(expectedRevision))
const OLDER = {isChanged: false, isStale: true}

// ===== start, done, skip =====
// When the person pressed it, as p.pressedDate says: {pressed, isInTime}. It is held between the making of the time, or the closing of the one before
// it where that is later, and now; now when empty. isInTime: of one whose day passed, whether it was pressed before that
function pressOf({pressedDate}, {chore, work, time}, now) {
    const given = ms(text(pressedDate instanceof Date ? pressedDate.getTime() : pressedDate))
    const isGiven = given != null
    if (isGiven && isNaN(new Date(given))) refuse("DATE_INVALID", "When this was pressed cannot be read as a time")
    const isPassed = time.outcomeEnumId === PASSED
    const [last] = isPassed ? [] : Array.from(times.closedOf(chore.choreId).limit(1).list())
    const madeDate = new Date(Math.max(ms(work.createdDate) ?? 0, ms(last && times.closedAt(last)) ?? 0))
    const pressed = rule.pressedAt({pressedDate: isGiven ? new Date(given) : null, madeDate, now})
    // the last second of the day is of the day
    return {pressed, isInTime: isPassed && isGiven && ms(pressed) < ms(time.doneDate) + 1000}
}
// start#ChoreOccurrence. What nobody has is theirs from then on
const start = coming(p =>
    acting("start", p, held => {
        const {work, time} = held
        const {workEffortId} = work
        const now = ec.user.nowTimestamp
        const {pressed} = pressOf(p, held, now)
        if (isClosed(work)) return toldOf(held)
        const can = mayWith(work, {}, time)
        if (!can.start) refuse("PERMISSION_DENIED", "That is for who does the chores here")
        if (work.statusId === "WeInProgress") return false
        // said before the work, and not after it
        const alone = looks.reasonOf(workEffortId) ? looks.aloneOf(looks.lookersOf(held, {isHeld: true}), me()) : null
        if (alone) refuse("LOOK_NOBODY", alone)
        chores.own(() => {
            if (can.take) times.give(workEffortId, me(), {fromDate: now})
            times.write(time, {})
            times.writeTask(workEffortId, {statusId: "WeInProgress", actualStartDate: pressed})
        })
        if (can.take) reminded(held)
        return true
    })
)
// complete# and skip#ChoreOccurrence. What closing it means for the chore follows by the rule of the task's service (ChoreTimes.js closed), which reads
// what is written here first. The task is written here and not by set#TaskStatus, which knows no moment but now, no way from a day that passed to a Done,
// and refuses work that has a service of its own
function close(verb, p, outcomeEnumId) {
    const isDone = outcomeEnumId === DONE
    return acting(verb, p, held => {
        const {work, time} = held
        const {workEffortId} = work
        const {pressed, isInTime} = pressOf(p, held, ec.user.nowTimestamp)
        const can = mayWith(work, {isPressedInTime: isInTime}, time)
        const isForLook = isDone && !!looks.reasonOf(workEffortId)
        // a day that passed takes no Done that nobody has looked at
        if (isClosed(work) && (!isInTime || isForLook)) return toldOf(held)
        if (isForLook && can.works)
            refuse("LOOK_REQUIRED", "Somebody looks at this before it is done: start it, and say that it is ready to look at")
        if (!(isDone ? can.done : can.skip))
            refuse("PERMISSION_DENIED", isDone ? "That is for who does the chores here" : OF_ARRANGERS)
        // a Skip would set aside a start or a Ready that came after the page, and Undo brings neither back. That the day passed meanwhile sets nothing aside
        if (!isDone && !isClosed(work) && isOlder(p, time)) return OLDER
        const doneByPartyId = isDone ? doerOf(p, held) : me()
        const how = {outcomeEnumId, doneByPartyId, closedByPartyId: me(), doneDate: pressed, outcomeNote: noteOf(p)}
        if (isDone) finish(held, how)
        else
            chores.own(() => {
                times.write(time, how)
                if (!isClosed(work)) times.writeTask(workEffortId, {statusId: "WeCancelled", resolutionEnumId: "WerWontComplete"})
            })
        return true
    })
}
// Writes a time as done, how it was before its task
const finish = ({work, time}, how) =>
    chores.own(() => {
        const {workEffortId} = work
        times.write(time, {...how, outcomeEnumId: DONE})
        times.giveDoer(workEffortId, how)
        times.writeTask(workEffortId, {
            statusId: "WeComplete",
            resolutionEnumId: "WerCompleted",
            actualCompletionDate: how.doneDate
        })
    })
const complete = p => close("complete", p, DONE)
const skip = p => close("skip", p, SKIPPED)
function noteOf({outcomeNote}) {
    const note = textOrNull(outcomeNote)
    if (note && note.length > 255) refuse("TEXT_TOO_LONG", "That text is too long")
    return note
}
// Who did it: the one who presses it, or whom they choose (ChorePeople.js doing)
function doerOf(p, {chore, work}) {
    const {organizationPartyId, choreId} = chore
    const partyId = text(p.doneByPartyId) || me()
    if (partyId === me()) return partyId
    const knownIds = [...chores.peopleOf(choreId).map(row => row.partyId), ...chores.assigneesOf(work.workEffortId)]
    const no = people.doing(organizationPartyId, rightsIn(organizationPartyId))(partyId, knownIds)
    if (no) refuse(...no)
    return partyId
}
const accountsOf = partyId => rows("moqui.security.UserAccount", {partyId}).filter(account => !isAccountClosed(account))

// ===== move, take, release, give =====
const reminded = ({chore, work}) => times.remind(chore, work.workEffortId)
// move#ChoreOccurrence: this one time alone. With no day and no time of day it is back where the schedule had it
const move = p =>
    acting("move", p, held => {
        const {chore, work, time} = held
        if (isClosed(work)) return toldOf(held)
        if (!mayWith(work, {}, time).move) refuse("PERMISSION_DENIED", OF_ARRANGERS)
        if (isOlder(p, time)) return OLDER
        const about = times.around(chore, ec.user.nowTimestamp)
        const scheduledDay = lib.calendarDateText(time.scheduledDate) || null
        const dueTime = definitions.timeOf(p.dueTime)
        const day = definitions.dayOf(p.dueDate, "Give the day as a date") || (dueTime ? scheduledDay : null)
        if (dueTime && !day) refuse("DATE_REQUIRED", "Give the day too")
        if (day && day < about.today && day !== scheduledDay) refuse("DATE_PASSED", "Choose today or a day after it")
        const to = rule.movedTo({day, time: dueTime, scheduledDay, dueTime: chore.dueTime})
        times.apart(() => {
            times.write(time, to)
            times.putDue(chore, work.workEffortId, about)
            times.remind(chore, work.workEffortId, {wasDue: work.estimatedCompletionDate})
        })
        return true
    })
// take#ChoreOccurrence: what nobody has
const take = coming(p =>
    acting("take", p, held => {
        const {work, time} = held
        if (isClosed(work)) return toldOf(held)
        const can = mayWith(work, {}, time)
        if (!can.take) {
            if (!can.start) refuse("PERMISSION_DENIED", "That is for who does the chores here")
            return false
        }
        if (isOlder(p, time)) return OLDER
        chores.own(() => {
            times.give(work.workEffortId, me(), {fromDate: ec.user.nowTimestamp})
            times.write(time, {})
        })
        reminded(held)
        return true
    })
)
// release#ChoreOccurrence, "I can't this time": anyone may take it then, and nobody has it, who helped neither. Who only helps takes themself off alone.
// Whose turn it was stays as it is
const release = p =>
    acting("release", p, held => {
        const {work, time} = held
        if (isClosed(work)) return toldOf(held)
        if (!mayWith(work, {}, time).release) refuse("PERMISSION_DENIED", "That is for who has the chore")
        const mine = me()
        times.apart(() => times.giveUp(held, mine))
        return true
    })
// give#ChoreOccurrence: somebody else has this one time, in place of who had it and who helped, by who arranges the chores. The turns and the chore's own people
// stay as they are, and what was asked about it ends, as by a swap. Chores comes with it to a guest who is on the chore and has it off
const give = coming(p =>
    acting("give", p, held => {
        const {chore, work, time} = held
        const {workEffortId} = work
        const {organizationPartyId} = chore
        const toPartyId = text(p.toPartyId)
        if (isClosed(work)) return toldOf(held)
        const rights = rightsIn(organizationPartyId)
        if (!rights.hasEdit) refuse("PERMISSION_DENIED", "Who arranges the chores gives one to somebody else")
        if (!mayWith(work, {}, time).give)
            refuse("LOOK_WAITS", "This waits for a look. Who said that it is ready can take that back")
        const namedIds = chores.peopleOf(chore.choreId).map(row => row.partyId)
        const no = people.receiving(organizationPartyId, rights)(toPartyId, namedIds)
        if (no) refuse(...no)
        const all = times.assignees(workEffortId)
        if (all.some(row => row.partyId === toPartyId && !isHelp(row))) return false
        if (isOlder(p, time)) return OLDER
        const now = ec.user.nowTimestamp
        times.apart(() => {
            times.take(all, now)
            times.give(workEffortId, toPartyId, {fromDate: now})
            times.endQuestions(workEffortId, () => true)
            times.write(time, {})
            toDo(work)
            reminded(held)
        })
        guests.settle(organizationPartyId, [], [], {given: [toPartyId]})
        return true
    })
)
const isHelp = row => row.expectationEnumId === HELPS
// Who had it worked on it, and who has it now has not begun
const toDo = ({workEffortId, statusId}) =>
    statusId === "WeInProgress" && times.writeTask(workEffortId, {statusId: "WeInPlanning", actualStartDate: null})

// ===== undo =====
// reopen#ChoreOccurrence, by who closed it or who arranges the chores. With the chore or the time that it brings back to a guest comes Chores, if no organizer had turned it off (ChoreGuests.js)
const reopen = coming(p =>
    acting("reopen", p, held => {
        const {chore, work, time} = held
        if (!isClosed(work)) {
            if (!mayWith(work, {}, time).works)
                refuse("PERMISSION_DENIED", "Who closed it, or who arranges the chores, takes it back")
            return false
        }
        // the next one is held too, so that nobody does anything with it meanwhile
        const openId = times.openOf(chore.choreId)
        if (openId) times.hold(openId)
        const {reason, words} = times.undoOf(held)
        if (reason === "NOTHING_TO_UNDO") refuse(reason, words)
        if (time.closedByPartyId !== me() && !rightsIn(chore.organizationPartyId).hasEdit)
            refuse("PERMISSION_DENIED", "Who closed it, or who arranges the chores, takes it back")
        if (reason) refuse(reason, words)
        if (!mayWith(work, {isUndoTime: true}, time).undo) missing()
        if (isOlder(p, time)) return OLDER
        const {choreId, organizationPartyId} = chore
        const had = chore.statusId === "ChoreEnded" ? [] : definitions.aroundOf(choreId)
        times.apart(() => times.takeBack(work.workEffortId))
        const has = definitions.aroundOf(choreId)
        guests.settle(organizationPartyId, had, has, {back: has.filter(id => !had.includes(id))})
        return true
    })
)

// correct#ChoreOccurrence: who did one that is done, by who arranges the chores. Nothing else of it changes: whose turn it was, when it was done and who closed
// it stay, and nobody is told
const correct = p =>
    acting("correct", p, held => {
        const {chore, work, time} = held
        const {workEffortId} = work
        if (!rightsIn(chore.organizationPartyId).hasEdit)
            refuse("PERMISSION_DENIED", "Who arranges the chores corrects who did one")
        if (time.outcomeEnumId !== DONE) refuse("NOT_DONE", "This one is not done")
        if (isOlder(p, time)) return OLDER
        const doneByPartyId = doerOf(p, held)
        if (doneByPartyId === time.doneByPartyId) return false
        if (doneByPartyId === time.lookedByPartyId)
            refuse("PARTY_UNAVAILABLE", "They looked at this one, and nobody looks at their own work")
        times.apart(() => {
            times.write(time, {doneByPartyId})
            // who has it only for having done it
            const did = times.assignees(workEffortId).filter(row => row.expectationEnumId === times.DID)
            times.take(did, ec.user.nowTimestamp)
            if (did.length) times.giveDoer(workEffortId, {doneByPartyId})
        })
        return true
    })

// ===== questions =====
// define#TaskHelpOwner for the times of chores (WorkHelp.js ofTasks), rows of tasks of the household asked: a swap and help are answered by who does
// chores and sees this one, as a guest does whom it names, and a look by whom ChoreLooks.js admits. Every kind ends with the time, a look too, as one that
// was skipped needs none. A look goes on to anyone when the one asked leaves, so that what is done does not wait for them
function ofChores(works, {organizationPartyId, askedPartyId, partyId, helpKindEnumId}) {
    const userIds = partyId === me() ? null : accountsOf(partyId).map(account => account.userId)
    const holds = permission =>
        userIds
            ? access.heldIn(userIds, permission, organizationPartyId).length > 0
            : access.hasIn(permission, organizationPartyId)
    const isHere = !!households.membershipOf(organizationPartyId, partyId)
    const [hasView, hasDo] = isHere ? ["CHORE_VIEW", "CHORE_DO"].map(holds) : [false, false]
    const isLook = helpKindEnumId === ASK_LOOK
    const isAsked = [ASK_HELP, ASK_SWAP].includes(helpKindEnumId) && (!askedPartyId || askedPartyId === partyId)
    const about = isLook && isHere ? looks.people(organizationPartyId) : null
    const looksAt = work => {
        const time = one(OCCURRENCE, {workEffortId: work.workEffortId})
        const chore = one(chores.CHORE, {choreId: time.choreId})
        return looks.mayAnswer(partyId, askedPartyId, looks.lookersOf({chore, work, time}, {about}), chore)
    }
    const isOnIt = workEffortId =>
        chores.assigneesOf(workEffortId).includes(partyId) ||
        chores.peopleOf(one(OCCURRENCE, {workEffortId})?.choreId).some(row => row.partyId === partyId)
    return Object.fromEntries(
        works.map(work => {
            const {workEffortId} = work
            const seesRecord = isHere && (hasView || isOnIt(workEffortId))
            const mayAnswer = seesRecord && (isLook ? looksAt(work) : hasDo && isAsked)
            return [
                workEffortId,
                {everyMember: true, seesRecord, mayAnswer, endsWithRecord: true, ...(isLook ? {goesOn: true} : {})}
            ]
        })
    )
}
// ask#ChoreQuestion: who has it asks one person or anyone, and it stays theirs until somebody says yes. Who did it asks for a look
const ask = p =>
    acting("ask", p, held => {
        const {work, time} = held
        const {workEffortId} = work
        const [helpKindEnumId, askedPartyId] = [text(p.helpKindEnumId), text(p.askedPartyId) || null]
        if (helpKindEnumId === ASK_LOOK) return askLook(p, held)
        if (![ASK_HELP, ASK_SWAP].includes(helpKindEnumId)) refuse("KIND_INVALID", "Ask for help, a look or a swap")
        if (isClosed(work)) refuse("RECORD_CLOSED", "This is finished already")
        const can = mayWith(work, {}, time)
        if (can.release && looks.waitingOf(workEffortId))
            refuse("LOOK_WAITS", "This waits for a look. Who said that it is ready can take that back")
        if (!(helpKindEnumId === ASK_SWAP ? can.swap : can.help)) refuse("PERMISSION_DENIED", "Who has the chore asks about it")
        if (askedPartyId && askedPartyId !== me() && chores.assigneesOf(workEffortId).includes(askedPartyId))
            refuse("PERSON_UNAVAILABLE", "They do this with you already: choose somebody else")
        return request(p, work, askedPartyId)
    })
function request({helpKindEnumId, message}, {organizationPartyId, workEffortId}, askedPartyId) {
    const {workHelpRequestId, isNew} = uncheckedCall(HELP_SERVICES + "request#WorkHelp", {
        organizationPartyId,
        recordEntityName: WORK,
        recordId: workEffortId,
        helpKindEnumId: text(helpKindEnumId),
        askedPartyId,
        message: textOrNull(message)
    })
    return {workHelpRequestId, isNew}
}
// "Ready to look at", in place of Done, by whoever may say Done: the one whom the chore names is asked, or anyone who may look. Who did it and when it was
// ready are kept on the time until the look, as it need not be who says it, nor now. Whoever said it says it again to ask somebody else, to say who did it, or
// with isForAnyone to open it to anyone who may look: the question stays, so that the one it named finds it as before
function askLook(p, held) {
    const {chore, work, time} = held
    const {workEffortId} = work
    const {pressed} = pressOf(p, held, ec.user.nowTimestamp)
    if (isClosed(work)) return toldOf(held)
    if (!looks.reasonOf(workEffortId)) refuse("KIND_INVALID", "Nobody looks at this one: say that it is done")
    if (!mayWith(work, {}, time).start) refuse("PERMISSION_DENIED", "That is for who does the chores here")
    if (work.statusId !== "WeInProgress") refuse("NOT_STARTED", "Start it first, and say this when it is ready")
    const mine = me()
    const questions = looks.questionsAbout(workEffortId, true)
    const open = looks.openIn(questions)
    const unchanged = {isChanged: false, isNew: false}
    // somebody else said so already
    if (open && open.askedByPartyId !== mine) return unchanged
    // answered meanwhile there is nothing to open, and it is not ready again by that. And one that waited for a network, and was pressed before
    // somebody said that there is one more thing
    const answered = Math.max(0, ...questions.map(row => ms(row.answeredDate) ?? 0))
    if (!open && (yes(p.isForAnyone) || ms(pressed) < answered)) return unchanged
    const doneByPartyId = doerOf({doneByPartyId: text(p.doneByPartyId) || (open && time.doneByPartyId)}, held)
    const lookers = looks.lookersOf(held, {questions, doers: [mine, doneByPartyId], isHeld: true})
    const {who} = lookers
    if (!who.length) refuse("LOOK_NOBODY", looks.aloneOf(lookers, mine))
    const chosenId = text(p.askedPartyId)
    if (chosenId && !who.includes(chosenId)) refuse("PERSON_UNAVAILABLE", "Choose somebody who may look at this")
    // the one named is asked by name, unless that does not reach them: then they find it among what is asked of anyone
    const isNamed = who.includes(chore.lookPartyId) && help.canBeAsked(chore.organizationPartyId, chore.lookPartyId)
    // said again with nobody chosen it stays with whom it was asked of, while they can come
    const isKept = !!open && (!open.askedPartyId || who.includes(open.askedPartyId))
    const byDefault = isKept ? open.askedPartyId || null : isNamed ? chore.lookPartyId : null
    const askedPartyId = open && yes(p.isForAnyone) ? null : chosenId || byDefault
    if (open && (!askedPartyId || askedPartyId === open.askedPartyId)) {
        const [isOpened, isOther] = [!!open.askedPartyId && !askedPartyId, doneByPartyId !== time.doneByPartyId]
        if (isOther) chores.own(() => times.write(time, {doneByPartyId}))
        if (isOpened) help.openToAnyone(open)
        return {isChanged: isOpened || isOther, isNew: false, workHelpRequestId: open.workHelpRequestId}
    }
    // the work is done: nobody is asked for help or a swap any more, and the one more thing of before is over
    times.endQuestions(workEffortId, row => (row.helpKindEnumId === ASK_LOOK ? !!row.answeredDate : !row.answeredDate))
    const doneDate = open ? time.doneDate : new Date(Math.max(ms(pressed), ms(work.actualStartDate) ?? 0))
    chores.own(() => times.write(time, {doneByPartyId, doneDate}))
    return request(p, work, askedPartyId)
}
// answer#ChoreQuestion: a yes to a swap gives the time to who says it, and one to help puts them beside who has it. The turns stay as they are. A look that
// is good closes the time as done by who did it, and one more thing leaves it with them
const answer = coming(p => {
    const workHelpRequestId = text(p.workHelpRequestId)
    const question = workHelpRequestId ? one(HELP, {workHelpRequestId}) : null
    const workEffortId = question?.recordEntityName === WORK ? question.recordId : null
    const isLook = question?.helpKindEnumId === ASK_LOOK
    const seen = workEffortId ? chores.seenTask(workEffortId) : null
    const work = question?.askedByPartyId !== me() ? seen : null
    const about = {...question?.getMap(), partyId: me()}
    const mayAnswer = !!work && ofChores([work], about)[workEffortId].mayAnswer
    // one who said yes and gave it up since, and sees it no more, may ask again whether they did
    if (!mayAnswer && !isSent(requestOf("answer", p, workHelpRequestId))) {
        if (seen && isLook) refuse("PERMISSION_DENIED", NOT_THEIRS)
        missing()
    }
    return acting(
        "answer",
        {...p, workEffortId},
        held => {
            // as it is now that the chore is held, and not as it was read before
            const now = find(HELP, {workHelpRequestId}).useCache(false).forUpdate(true).one()
            if (!now) missing()
            const {answeredDate, thruDate, askedByPartyId} = now
            // one that was answered or ended says so itself, and by whom
            const isOpen = !answeredDate && !thruDate
            if (isOpen && isLook) {
                const lookers = looks.lookersOf(held, {isHeld: true})
                if (!looks.mayAnswer(me(), now.askedPartyId, lookers, held.chore)) refuse("PERMISSION_DENIED", NOT_THEIRS)
                if (!yes(p.isAgreed) && !textOrNull(p.answerText)) refuse("TEXT_REQUIRED", "Say what the one more thing is")
            } else if (isOpen && !chores.assigneesOf(workEffortId).includes(askedByPartyId))
                refuse("QUESTION_ENDED", "Who asked does not have this any more")
            const {isAgreed, helpKindEnumId} = uncheckedCall(HELP_SERVICES + "answer#WorkHelp", {
                workHelpRequestId,
                recordEntityName: WORK,
                isAgreed: yes(p.isAgreed),
                answerText: textOrNull(p.answerText)
            })
            if (isLook) looked(held, now, isAgreed)
            else if (isAgreed) agreed(held, {workHelpRequestId, askedByPartyId, isSwap: helpKindEnumId === ASK_SWAP})
            return {isAgreed: !!isAgreed, helpKindEnumId}
        },
        workHelpRequestId
    )
})
const NOT_THEIRS = "Somebody else who may look over the work of others answers this, and not who did it"
function looked(held, {askedByPartyId, fromDate}, isAgreed) {
    const {time} = held
    if (!isAgreed) return chores.own(() => times.write(time, {doneByPartyId: null, doneDate: null}))
    const mine = me()
    finish(held, {
        doneByPartyId: time.doneByPartyId || askedByPartyId,
        closedByPartyId: mine,
        doneDate: time.doneDate || fromDate,
        lookedByPartyId: mine,
        lookedDate: ec.user.nowTimestamp
    })
}
function agreed(held, {workHelpRequestId, askedByPartyId, isSwap}) {
    const {work, time} = held
    const {workEffortId} = work
    const mine = me()
    const now = ec.user.nowTimestamp
    times.apart(() => {
        const all = times.assignees(workEffortId)
        const [theirs, own] = [askedByPartyId, mine].map(partyId => all.filter(row => row.partyId === partyId))
        if (isSwap) {
            // in the asker's place, which may be that of who helps; who helped them has it now
            const isPlaceOfHelper = theirs.every(isHelp)
            times.take(isPlaceOfHelper ? theirs : [...theirs, ...own], now)
            if (!isPlaceOfHelper || !own.length)
                times.give(workEffortId, mine, {fromDate: now, expectationEnumId: isPlaceOfHelper ? HELPS : null})
            // what was asked before was asked by who had it, or of who had it. This one stays, for who asked to read the answer
            times.endQuestions(workEffortId, row => row.workHelpRequestId !== workHelpRequestId)
            if (!isPlaceOfHelper) toDo(work)
        } else if (!own.length) times.give(workEffortId, mine, {fromDate: now, expectationEnumId: HELPS})
        times.write(time, {})
        reminded(held)
    })
}
;({start, complete, skip, move, take, release, give, reopen, correct, ask, answer, ofChores})
