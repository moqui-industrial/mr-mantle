// The questions of a household about its work: help, a look at it, a swap (HelpServices.xml; mr-home plan/impl-home-auto.md,
// HS-HELP). One record for every app that asks somebody, WorkHelpRequest, on a task or another registered record. The app that
// owns the record has checked who asks, and does what a yes means, in the transaction of the call; here is who is asked, who
// answers, who finds it, who is told, and until when it stands.
//
// What only the owner knows it answers itself, by the service that its kind of record names (RecordLinkType.helpService, which
// implements define#WorkHelpOwner). A plain task of the household has ofTasks below, which asks the chores of theirs. A record
// that its owner says nothing of is as one that is not there.
//
// A household's questions are there in its own request alone, for who has a place in it now, read past the cache. Nobody else
// is told of one, an organizer neither, nor how many there are. Each change locks the record first and then the question, as a
// change of the record's status does.
//
// Not inert: whose request it is counts at each call. CC0 plus patent grant.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {rowsIn, text, unique, uncheckedProbe} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {closed} = ec.resource.script("component://framework/service/org/moqui/impl/AccountMail.js")
const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const {find, one, rows, uncheckedCall, denied} = lib
const HELP = "mantle.work.effort.WorkHelpRequest"
const WORK = "mantle.work.effort.WorkEffort"
const REVIEW = "WhkReview"
const KINDS = ["WhkHelp", REVIEW, "WhkSwap"]
const GUEST = "HmkGuest"
const DONE = ["WeComplete", "WeClosed", "WeCancelled"]
const [ASKED, ANSWERED] = ["WorkHelpAsked", "WorkHelpAnswered"]
// The most that a list of questions has, the newest
const LISTED = 500
// A notice names nobody and nothing, as a lock screen shows it and whoever reads the records of notices: the page has it
const ASKED_TITLES = {
    WhkHelp: "You are asked for help",
    WhkReview: "You are asked to have a look at something",
    WhkSwap: "You are asked to swap"
}

const me = () => ec.user.userAccount?.partyId || null
const L = (words, values = {}) => ec.resource.expand(words, "", values)
const missing = () => denied("RECORD_UNAVAILABLE", L("That is not available"))
const nameOf = partyId => (partyId ? lib.partyName(partyId, {stored: true}) : null)
const accountsOf = partyId => rows("moqui.security.UserAccount", {partyId}).filter(account => !closed(account))
// The user's place in the household in use, where that is the one a question is of; null in every other request
function placeIn(organizationPartyId) {
    const inUse = households.mode()?.householdPartyId
    return inUse && inUse === organizationPartyId ? households.membershipOf(organizationPartyId, me()) : null
}
function requireChangeable(organizationPartyId) {
    if (!placeIn(organizationPartyId)) missing()
    if (one("mantle.party.HouseholdProfile", {organizationPartyId})?.closedDate)
        denied("HOUSEHOLD_CLOSED", L("This household is closed and can only be read"))
}

// ===== the owner of a kind of record =====
const helpServiceOf = recordEntityName => {
    const type = recordEntityName
        ? find("mantle.record.RecordLinkType", {recordEntityName: String(recordEntityName)})
              .useCache(true)
              .one()
        : null
    return type && type.disabled !== "Y" ? type.helpService || null : null
}
// What the owner says of records for a kind of question, by id: {everyMember, mayAnswer, seesRecord, endsWithRecord, goesOn}
// (define#WorkHelpOwner). partyId: the person it is about, askedPartyId: whom the question names. A record it leaves out is not
// there
function ownerAnswers(
    {recordEntityName, recordIds, helpKindEnumId, organizationPartyId, askedPartyId = null, partyId = me()},
    run = uncheckedCall
) {
    const service = helpServiceOf(recordEntityName)
    if (!service || !recordIds.length) return {}
    const asked = {recordEntityName, recordIds, helpKindEnumId, organizationPartyId, askedPartyId, partyId}
    return run(service, asked).answers || {}
}
const ownerAnswer = (row, partyId) =>
    ownerAnswers({...pickOf(row), recordIds: [row.recordId], askedPartyId: row.askedPartyId || null, partyId})[row.recordId] ||
    null
const pickOf = ({recordEntityName, helpKindEnumId, organizationPartyId}) => ({
    recordEntityName,
    helpKindEnumId,
    organizationPartyId
})
// The same for a list or a rule, where an owner that fails is logged and the others count
function ownerAnswersOrNone(about) {
    try {
        return ownerAnswers(about, uncheckedProbe)
    } catch (error) {
        ec.logger.error(
            `The owner of ${about.recordEntityName} does not answer for its questions (${about.helpKindEnumId}): ${error?.message ?? error}`
        )
        return {}
    }
}
// Whether questions of a kind end as the record closes: help and a swap do and a look does not, unless the owner says otherwise
const endsWithRecord = (answer, helpKindEnumId) => answer?.endsWithRecord ?? helpKindEnumId !== REVIEW

// define#TaskHelpOwner: the owner's answers for a plain task of the household, one of no project that everybody in it sees
// (HouseholdTasks.js). Its members and children are asked and answer; a guest, who sees a task only as it is given to them,
// does neither, and may ask. One time of a chore is a task too, and answers by its own rule (ChoreActs.js ofChores). Any other
// that has a service of its own (managed work) is not one, and an item of a project neither: their apps answer for them
function ofTasks(asked) {
    const {recordIds, organizationPartyId, askedPartyId, partyId} = asked
    const tasks = ec.resource.script("component://mr-mantle/service/mantle/work/HouseholdTasks.js")
    const {ownServicePurposes} = ec.resource.script("component://mr-mantle/service/mantle/work/WorkScope.js")
    const {managedIds} = ec.resource.script("component://mr-mantle/service/mantle/work/WorkProcesses.js")
    const ids = unique(Array.from(recordIds || [], String))
    const [purposes, managed] = [ownServicePurposes(), managedIds(ids)]
    const isPlain = row =>
        tasks.householdOf(row) === organizationPartyId &&
        !purposes.includes(row.purposeEnumId) &&
        !managed.includes(row.workEffortId)
    const place = households.membershipOf(organizationPartyId, partyId)
    const livesHere = !!place && place.memberKindEnumId !== GUEST
    const works = rowsIn(WORK, "workEffortId", ids)
    const {isChore} = ec.resource.script("component://mr-mantle/service/mantle/work/ChoreAccess.js")
    const chores = works.filter(row => isChore(row) && row.organizationPartyId === organizationPartyId)
    const answers = chores.length
        ? ec.resource.script("component://mr-mantle/service/mantle/work/ChoreActs.js").ofChores(chores, asked)
        : {}
    for (const row of works.filter(isPlain))
        answers[row.workEffortId] = {
            everyMember: true,
            mayAnswer: livesHere && (!askedPartyId || askedPartyId === partyId),
            seesRecord: livesHere || (!!place && tasks.isAssigned(row.workEffortId, partyId))
        }
    return {answers}
}

// ===== a question =====
const current = conditions => find(HELP, {...conditions, thruDate: null}).useCache(false)
// The record's own row until the end of the transaction, so that of two questions about it, or a question and its closing, the
// second sees the first. One time of a chore is held after its chore, as everywhere (ChoreTimes.js hold), which asks for one by
// the task's purpose, so that nothing of chores is read for a plain task
function lockRecord({recordEntityName, recordId}) {
    if (recordEntityName === WORK)
        ec.resource.script("component://mr-mantle/service/mantle/work/ChoreTimes.js").holdChoreOf(recordId)
    const [key] = Array.from(ec.entity.getEntityDefinition(recordEntityName).pkFieldNames)
    return find(recordEntityName, {[key]: recordId})
        .useCache(false)
        .forNoKeyUpdate(true)
        .one()
}
// The question as it is now, held with its record
function hold(row) {
    lockRecord(row)
    return find(HELP, {workHelpRequestId: row.workHelpRequestId}).useCache(false).forUpdate(true).one()
}
const finish = ({workHelpRequestId}) => uncheckedCall("update#" + HELP, {workHelpRequestId, thruDate: ec.user.nowTimestamp})
const answeredText = ({answeredByPartyId}) =>
    answeredByPartyId === me()
        ? L("You have answered this already")
        : L("${personName} has answered this already", {personName: nameOf(answeredByPartyId)})
const answeredAlready = row => denied("ANSWERED_ALREADY", answeredText(row))

// Told to one person and nobody else, not even who listens to all of the topic. The link is the application's, by these ids
// (NotificationTopicLink)
function tell(topic, partyId, row, title = null) {
    const userIds = accountsOf(partyId).map(account => account.userId)
    if (!userIds.length) return
    const {workHelpRequestId, organizationPartyId, helpKindEnumId, recordEntityName, recordId} = row
    const message = {workHelpRequestId, organizationPartyId, helpKindEnumId, recordEntityName, recordId}
    const notice = ec.makeNotificationMessage().topic(topic).userIds(userIds).directOnly(true).message(message)
    if (title) notice.title(title)
    notice.record(recordEntityName, recordId).send()
}
// Whether who asked still has a place there and sees the record, for the notice of the answer
function stillSees(row, partyId) {
    const place = households.membershipOf(row.organizationPartyId, partyId)
    const answer = place && ownerAnswer(row, partyId)
    return !!answer && (answer.seesRecord === true || (answer.everyMember === true && place.memberKindEnumId !== GUEST))
}

// request#WorkHelp. The caller has checked that the user may ask this of the record
function request(p) {
    const organizationPartyId = text(p.organizationPartyId) || households.mode()?.householdPartyId || null
    requireChangeable(organizationPartyId)
    const [recordEntityName, recordId, helpKindEnumId] = [p.recordEntityName, p.recordId, p.helpKindEnumId].map(text)
    if (!KINDS.includes(helpKindEnumId)) denied("KIND_INVALID", L("Ask for help, a look or a swap"))
    const askedPartyId = text(p.askedPartyId) || null
    const asked = {recordEntityName, recordId, helpKindEnumId, organizationPartyId, askedPartyId}
    const answer = ownerAnswer(asked, askedPartyId || me())
    if (!answer) missing()
    if (!askedPartyId && answer.everyMember !== true)
        denied("PERSON_REQUIRED", L("Choose whom to ask, as not everybody here sees this"))
    if (askedPartyId && !(canBeAsked(organizationPartyId, askedPartyId) && answer.mayAnswer === true))
        denied("PERSON_UNAVAILABLE", L("Choose somebody else of the household who can answer this"))
    const record = lockRecord(asked)
    if (!record) missing()
    if (recordEntityName === WORK && DONE.includes(record.statusId) && endsWithRecord(answer, helpKindEnumId))
        denied("RECORD_CLOSED", L("This is finished already"))
    // each asker has one open question of a kind about a record, and knows of nobody else's
    const own = Array.from(current({recordEntityName, recordId, helpKindEnumId, askedByPartyId: me()}).forUpdate(true).list())
    const isSame = row => (row.askedPartyId || null) === askedPartyId && row.organizationPartyId === organizationPartyId
    const open = own.find(row => !row.answeredDate)
    if (open && isSame(open)) return {workHelpRequestId: open.workHelpRequestId, isNew: false}
    // with one that the same person answered, by which they would read the record on after this one is ended
    for (const row of own) if (!row.answeredDate || isSame(row)) finish(row)
    const {workHelpRequestId} = uncheckedCall("create#" + HELP, {
        ...asked,
        askedByPartyId: me(),
        message: text(p.message) || null,
        fromDate: ec.user.nowTimestamp
    })
    if (askedPartyId) tell(ASKED, askedPartyId, {...asked, workHelpRequestId}, ASKED_TITLES[helpKindEnumId])
    return {workHelpRequestId, isNew: true}
}
// Somebody else who has a place in the household, signs in, and whom what the user gives by name reaches (HouseholdReach.js)
function canBeAsked(organizationPartyId, partyId) {
    const {reaches} = ec.resource.script("component://mr-mantle/service/mantle/party/HouseholdReach.js")
    return (
        partyId !== me() &&
        !!households.membershipOf(organizationPartyId, partyId) &&
        accountsOf(partyId).length > 0 &&
        reaches(partyId)
    )
}
// The same for everybody of a household at once, [{partyId, userIds}] with their open accounts. Two who live in one household reach each other by every rule of
// HouseholdReach.js, which is asked for the others
function askable(organizationPartyId) {
    const {reaches} = ec.resource.script("component://mr-mantle/service/mantle/party/HouseholdReach.js")
    const living = households.peopleOf(organizationPartyId)
    const isNear = partyId => living.includes(partyId) && living.includes(me())
    const others = unique(households.peopleOf(organizationPartyId, true)).filter(partyId => partyId !== me())
    const accounts = rowsIn("moqui.security.UserAccount", "partyId", others).filter(account => !closed(account))
    const withUsers = Map.groupBy(accounts, account => account.partyId)
    return others
        .filter(partyId => withUsers.has(partyId) && (isNear(partyId) || reaches(partyId)))
        .map(partyId => ({partyId, userIds: withUsers.get(partyId).map(account => account.userId)}))
}

// answer#WorkHelp. The first answer counts; whoever comes second is told who gave it
function answer(p) {
    const before = one(HELP, {workHelpRequestId: text(p.workHelpRequestId)})
    if (!before || before.recordEntityName !== text(p.recordEntityName) || before.askedByPartyId === me()) missing()
    requireChangeable(before.organizationPartyId)
    if (ownerAnswer(before, me())?.mayAnswer !== true) missing()
    const row = hold(before)
    if (!row) missing()
    if (row.answeredDate) answeredAlready(row)
    if (row.thruDate) denied("QUESTION_ENDED", L("This is not asked any more"))
    const isAgreed = p.isAgreed === true || p.isAgreed === "true" || p.isAgreed === "Y"
    uncheckedCall("update#" + HELP, {
        workHelpRequestId: row.workHelpRequestId,
        isAgreed: isAgreed ? "Y" : "N",
        answerText: text(p.answerText) || null,
        answeredByPartyId: me(),
        answeredDate: ec.user.nowTimestamp
    })
    // before the caller does what a yes means, after which who asked may have the thing no more
    if (stillSees(row, row.askedByPartyId)) tell(ANSWERED, row.askedByPartyId, row)
    const {recordId, helpKindEnumId, organizationPartyId, askedByPartyId, askedPartyId} = row
    return {isAgreed, recordId, helpKindEnumId, organizationPartyId, askedByPartyId, askedPartyId: askedPartyId || null}
}

// withdraw#WorkHelp: one's own question that nobody has answered
function withdraw(p) {
    const before = one(HELP, {workHelpRequestId: text(p.workHelpRequestId)})
    if (!before || before.askedByPartyId !== me() || !placeIn(before.organizationPartyId)) missing()
    const row = hold(before)
    if (!row || row.thruDate) return {}
    if (row.answeredDate) answeredAlready(row)
    finish(row)
    return {}
}

// end#WorkHelp: by the owner of recordEntityName, whoever asked, answered or not: one by its id, or of a record all that are of
// the kind, by the person and to the person, where these are given
function end(p) {
    const workHelpRequestId = text(p.workHelpRequestId)
    const [recordEntityName, recordId] = [p.recordEntityName, p.recordId].map(text)
    if (!recordEntityName || !(workHelpRequestId || recordId)) denied("RECORD_REQUIRED", "Name the question or its record")
    const given = {
        workHelpRequestId,
        recordEntityName,
        recordId,
        helpKindEnumId: text(p.helpKindEnumId),
        askedByPartyId: text(p.askedByPartyId),
        askedPartyId: text(p.askedPartyId)
    }
    return {endedCount: endAll(Object.fromEntries(Object.entries(given).filter(([, value]) => value)))}
}
function endAll(conditions, isOver = () => true) {
    const standing = Array.from(current(conditions).orderBy("recordEntityName,recordId,workHelpRequestId").list()).filter(isOver)
    let endedCount = 0
    for (const before of standing) {
        const row = hold(before)
        // answered meanwhile, it may be one that stays
        if (!row || row.thruDate || !isOver(row)) continue
        finish(row)
        endedCount++
    }
    return endedCount
}

// ===== what ends questions beside the services =====
// A task was completed, closed or cancelled (WorkEffort.secas.xml, WorkAccess.js writeStatus): what ends with it does, whoever
// asked, answered or not. An owner's service that fails is logged and keeps nobody from finishing the task, and help and a swap
// end; an error of the database, as in the writes that wait for the commit, fails the change of the task. A Done that is taken
// back (WorkUndo.js) does not bring a question back: what was asked was over for everybody who read so, and is asked again
function taskClosed(workEffortId) {
    if (!households.ids().length) return
    ec.message.pushErrors()
    try {
        endWithTask(workEffortId)
    } catch (error) {
        ec.logger.error(`The questions about task ${workEffortId} did not end as it closed: ${error?.message ?? error}`)
    } finally {
        ec.message.clearErrors()
        ec.message.popErrors()
    }
}
function endWithTask(workEffortId) {
    const about = {recordEntityName: WORK, recordId: workEffortId}
    const standing = Array.from(current(about).list())
    for (const helpKindEnumId of unique(standing.map(row => row.helpKindEnumId))) {
        const {organizationPartyId} = standing.find(row => row.helpKindEnumId === helpKindEnumId)
        const answers = ownerAnswersOrNone({
            recordEntityName: WORK,
            recordIds: [workEffortId],
            helpKindEnumId,
            organizationPartyId
        })
        if (endsWithRecord(answers[workEffortId], helpKindEnumId)) endAll({...about, helpKindEnumId})
    }
}
// Whether a record was asked about, and that it is deleted, with what was said of it
const isAskedAbout = (recordEntityName, recordId) => find(HELP, {recordEntityName, recordId}).count() > 0
function remove(recordEntityName, recordId) {
    for (const row of find(HELP, {recordEntityName, recordId}).useCache(false).list())
        uncheckedCall("delete#" + HELP, {workHelpRequestId: row.workHelpRequestId})
}
// A person's place in the household ended (party/HouseholdLeaving.js): what they asked and nobody has answered, and what they
// were asked, answered too, so that they read nothing by it when they come back. A look that nobody has given yet goes on to
// anyone, where its owner says so
function endOfPerson(organizationPartyId, partyId) {
    endAll({organizationPartyId, askedByPartyId: partyId}, row => !row.answeredDate)
    const looks = current({organizationPartyId, askedPartyId: partyId, helpKindEnumId: REVIEW, answeredDate: null})
    for (const before of Array.from(looks.orderBy("recordEntityName,recordId,workHelpRequestId").list())) handOn(before)
    endAll({organizationPartyId, askedPartyId: partyId})
}
function handOn(before) {
    const {recordId, askedPartyId, askedByPartyId: partyId} = before
    const answer = ownerAnswersOrNone({...pickOf(before), recordIds: [recordId], partyId})[recordId]
    if (answer?.goesOn !== true || answer.everyMember !== true) return
    const row = hold(before)
    if (!row || row.thruDate || row.answeredDate || row.askedPartyId !== askedPartyId) return
    openToAnyone(row)
}
// A question to one person is asked of anyone from now on, as its owner has it, who holds the record. The one it named finds it still, where they may answer
const openToAnyone = ({workHelpRequestId}) => uncheckedCall("update#" + HELP, {workHelpRequestId, askedPartyId: null})
// Two parties are one person, everywhere or in one household (party/Household.js mergeParties, takePlace). The records are locked
// before their questions, as everywhere, in one order, so that of a task that closes and this one waits for the other
function mergeParties(toPartyId, fromPartyId, organizationPartyId = null) {
    const is = ec.entity.conditionFactory
    const fields = ["askedByPartyId", "askedPartyId", "answeredByPartyId"]
    const query = find(HELP, organizationPartyId ? {organizationPartyId} : {}).condition(
        is.makeCondition(
            fields.map(field => is.makeCondition(field, "equals", fromPartyId)),
            "or"
        )
    )
    for (const before of Array.from(query.orderBy("recordEntityName,recordId,workHelpRequestId").useCache(false).list())) {
        const row = hold(before)
        if (!row) continue
        const named = Object.fromEntries(fields.filter(field => row[field] === fromPartyId).map(field => [field, toPartyId]))
        const {workHelpRequestId, recordEntityName, recordId, helpKindEnumId} = row
        const after = {askedByPartyId: row.askedByPartyId, askedPartyId: row.askedPartyId, ...named}
        // nobody asks themself, and of two open questions of one asker the kept party's stays
        const about = {recordEntityName, recordId, helpKindEnumId, askedByPartyId: toPartyId, answeredDate: null}
        const isTwice = named.askedByPartyId && !row.answeredDate && current(about).count() > 0
        if (!row.thruDate && (isTwice || after.askedByPartyId === after.askedPartyId)) finish(row)
        uncheckedCall("update#" + HELP, {workHelpRequestId, ...named})
    }
}

// ===== finding =====
// find#WorkHelp: the questions that stand in the household in use, for the user: their own, those to them, and of those to
// anyone the open ones that the owner lets them answer and those they have answered. No question of anybody else, and no number
// of them
function findHelp(p) {
    const organizationPartyId = text(p.organizationPartyId) || households.mode()?.householdPartyId || null
    if (!placeIn(organizationPartyId)) return {requestList: []}
    const is = ec.entity.conditionFactory
    const mine = me()
    const query = current({organizationPartyId}).condition(
        is.makeCondition(
            [
                is.makeCondition("askedByPartyId", "equals", mine),
                is.makeCondition("askedPartyId", "equals", mine),
                is.makeCondition("askedPartyId", "is-null", null)
            ],
            "or"
        )
    )
    for (const field of ["recordEntityName", "recordId", "helpKindEnumId"])
        if (text(p[field])) query.condition(field, text(p[field]))
    const found = Array.from(query.orderBy("-fromDate,-workHelpRequestId").limit(LISTED).list())
    const others = found.filter(row => row.askedByPartyId !== mine)
    const mayAnswer = answerable(others)
    const isShown = row => {
        if (row.askedByPartyId === mine) return true
        if (!mayAnswer.has(row.workHelpRequestId)) return false
        if (row.askedPartyId) return true
        return row.answeredDate ? row.answeredByPartyId === mine : mayAnswer.get(row.workHelpRequestId)
    }
    const shown = found.filter(isShown)
    const names = Object.fromEntries(
        unique(shown.flatMap(row => [row.askedByPartyId, row.askedPartyId, row.answeredByPartyId]).filter(Boolean)).map(id => [
            id,
            nameOf(id)
        ])
    )
    const named = partyId => (partyId ? names[partyId] : null)
    return {
        requestList: shown.map(row => {
            const isOpen = !row.answeredDate
            const isMine = row.askedByPartyId === mine
            return {
                workHelpRequestId: row.workHelpRequestId,
                recordEntityName: row.recordEntityName,
                recordId: row.recordId,
                helpKindEnumId: row.helpKindEnumId,
                message: row.message || null,
                fromDate: row.fromDate,
                isMine,
                isForAnyone: !row.askedPartyId,
                askedByPartyId: row.askedByPartyId,
                askedByName: named(row.askedByPartyId),
                askedPartyId: row.askedPartyId || null,
                askedName: named(row.askedPartyId),
                isOpen,
                isAgreed: isOpen ? null : row.isAgreed === "Y",
                answerText: row.answerText || null,
                answeredByPartyId: row.answeredByPartyId || null,
                answeredByName: named(row.answeredByPartyId),
                answeredDate: row.answeredDate || null,
                mayAnswer: isOpen && !isMine && mayAnswer.get(row.workHelpRequestId) === true,
                mayWithdraw: isOpen && isMine
            }
        })
    }
}
// Of questions of others, by id whether the user may answer; one whose record its owner does not know has none. Asked once for
// each kind of record and question
function answerable(list) {
    const found = new Map()
    const groups = Map.groupBy(list, row => JSON.stringify([pickOf(row), row.askedPartyId || null]))
    for (const [key, some] of groups) {
        const [kind, askedPartyId] = JSON.parse(key)
        const answers = ownerAnswersOrNone({...kind, askedPartyId, recordIds: unique(some.map(row => row.recordId))})
        for (const row of some)
            if (answers[row.recordId]) found.set(row.workHelpRequestId, answers[row.recordId].mayAnswer === true)
    }
    return found
}

// The filter of the entity (data/10-seed/01OrganizationFilterSets.xml): in the household in use the user's own questions and
// those that stand to them
function ownRows() {
    const mine = me() || []
    return {
        organizationPartyId: households.mode()?.householdPartyId || [],
        _list: [{_join: "or", _list: [{askedByPartyId: mine}, {_list: [{askedPartyId: mine}, {thruDate: null}]}]}]
    }
}
// The records of an entity that the user was asked about, and may read for it: while the question stands, answered or not, in
// the household in use. A map for an entity filter, or by Households.js conditionOf the condition of a find; field: what the
// owner's entity calls its key. An owner puts it into its own rule, and may ask for more. It gives no right to change anything
function askedOf(recordEntityName, field) {
    return {
        _exists: HELP,
        _on: {[field]: "recordId"},
        _where: {
            recordEntityName,
            organizationPartyId: households.mode()?.householdPartyId || [],
            askedPartyId: me() || [],
            thruDate: null
        }
    }
}

// request#, answer# and end#WorkHelp are for the service of the app that owns the record (EntityLib.js mantleBeneath)
function requireOwner() {
    if (!lib.mantleBeneath()) denied("OWNER_REQUIRED", "This is asked, answered and ended through the app that has the record")
}

;({
    requireOwner,
    canBeAsked,
    askable,
    openToAnyone,
    request,
    answer,
    withdraw,
    end,
    findHelp,
    ofTasks,
    taskClosed,
    isAskedAbout,
    remove,
    endOfPerson,
    mergeParties,
    ownRows,
    askedOf
})
