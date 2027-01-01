// The chores of a household as they are written (ChoreServices.xml; mr-home plan/design-home-auto.md §4.1, §4.8, §10.3): what a chore is, its people and
// each person's own reminder. A person with CHORE_EDIT changes any of the household; one with CHORE_DO adds a chore for themself or for anyone, and
// changes one that only they are on, with guests or without, or one for anyone or for guests that they added. A guest adds and changes none, and sets a reminder of their own. Each is asked of
// the household whose request it is, whatever page asks. ChoreTimes.js makes the open time of a chore and what follows it, and ChoreFinds.js reads them.
//
// Not inert: whose request it is counts at each call. CC0 plus patent grant.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {find, one, uncheckedCall, denied, given} = lib
const {text, textOrNull, unique, yes} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const access = ec.resource.script("component://mr-mantle/service/mantle/Access.js")
const zones = ec.resource.script("component://mr-mantle/service/mantle/party/TimeZones.js")
const chores = ec.resource.script("component://mr-mantle/service/mantle/work/ChoreAccess.js")
const times = ec.resource.script("component://mr-mantle/service/mantle/work/ChoreTimes.js")
const rule = ec.resource.script("component://mr-mantle/service/mantle/work/ChoreRule.js")
const looks = ec.resource.script("component://mr-mantle/service/mantle/work/ChoreLooks.js")
const people = ec.resource.script("component://mr-mantle/service/mantle/work/ChorePeople.js")
const guests = ec.resource.script("component://mr-mantle/service/mantle/work/ChoreGuests.js")
const belongings = () => ec.resource.script("component://mr-mantle/service/mantle/product/BelongingAccess.js")
const household = () => ec.resource.script("component://mr-mantle/service/mantle/party/Household.js")
const {CHORE, PARTICIPANT, rightsIn, peopleOf} = chores
const {zoneOf} = times
const RESOURCES = "MAINTENANCE_RESOURCE_VIEW"
const PEOPLE = 50
const L = value => ec.l10n.localize(value)
const refuse = (reason, message) => denied(reason, L(message))
const missing = () => refuse("RECORD_UNAVAILABLE", "That chore is not available")
const me = () => ec.user.userAccount?.partyId || null

// ===== the household and the right =====
// The household in use; organizationPartyId: the one that a form was opened in, which must be it
function home(organizationPartyId) {
    const here = chores.homeHere()
    if (!here || (text(organizationPartyId) && text(organizationPartyId) !== here)) missing()
    return here
}
// The household for a change
function openHome(organizationPartyId) {
    const here = home(organizationPartyId)
    if (one("mantle.party.HouseholdProfile", {organizationPartyId: here})?.closedDate)
        refuse("HOUSEHOLD_CLOSED", "This household is closed and can only be read")
    return here
}
// The same, held until the transaction ends. Every change of a chore and of who is on it holds it before the chore, as Chores comes to a guest and goes with them
// (ChoreGuests.js), and so does what may give somebody a time (ChoreActs.js coming). What else a person does with one time holds the chore alone
function holdHome(organizationPartyId) {
    const here = openHome(organizationPartyId)
    household().holdHouseholds([here])
    return here
}
// A chore that the user sees in this request
function seen(choreId, organizationPartyId) {
    const row = text(choreId) ? one(CHORE, {choreId: text(choreId)}) : null
    if (!row || row.organizationPartyId !== home(organizationPartyId) || !chores.sees(row)) missing()
    return row
}
// Whether somebody with these rights changes a chore (its row) whose people are these (ids). A guest may be named on one for anyone, which says no more than that they
// find it. One that only they and guests are on is theirs, whoever added it, and one that they added for guests alone; another member on it closes it to them
function mayEdit(row, partyIds, rights) {
    const {hasDo, hasEdit} = rights
    if (!households.mode() || !households.inside(households.mode())) return false
    if (hasEdit) return true
    const mine = me()
    if (!hasDo || !mine) return false
    const isMaker = row.createdByPartyId === mine
    if (isForAnyone(row) || !partyIds.length) return isMaker
    const others = partyIds.filter(id => id !== mine)
    return (isMaker || others.length < partyIds.length) && others.every(partyId => isGuest(row.organizationPartyId, partyId))
}
const isGuest = (organizationPartyId, partyId) =>
    households.membershipOf(organizationPartyId, partyId)?.memberKindEnumId === "HmkGuest"
const isForAnyone = ({assignmentEnumId}) => assignmentEnumId === "ChaAnyone"
const idsOn = choreId => peopleOf(choreId).map(row => row.partyId)
function requireEdit(row, rights) {
    if (!mayEdit(row, idsOn(row.choreId), rights))
        refuse("PERMISSION_DENIED", "Somebody else is on this chore: who arranges the chores changes it")
}
// Those on a chore and those who have its open time (ids)
function aroundOf(choreId) {
    const openId = times.openOf(choreId)
    return unique([...idsOn(choreId), ...(openId ? chores.assigneesOf(openId) : [])])
}
// Whom a chore names now and did not before (ids)
const newlyOn = (choreId, before) => idsOn(choreId).filter(id => !before.includes(id))
// The chore for a change of what it is, locked, as it was read by the user
function forChange(p) {
    const organizationPartyId = holdHome(p.organizationPartyId)
    const {choreId, choreName} = seen(p.choreId, organizationPartyId)
    const row = lib.lockRevision(CHORE, {choreId}, p.expectedRevision, choreName, chore => String(chore.revision))
    if (row.statusId === "ChoreEnded") refuse("CHORE_ENDED", "This chore has ended")
    return {row, rights: rightsIn(organizationPartyId)}
}

// ===== what a chore is =====
const FIELDS = [
    "choreName",
    "instructions",
    "facilityId",
    "assetId",
    "scheduleEnumId",
    "rrule",
    "intervalQuantity",
    "intervalUomId",
    "firstDueDate",
    "dueTime",
    "timeZone",
    "assignmentEnumId",
    "passedEnumId",
    "helpNote",
    "lookRequired",
    "lookReason",
    "lookPartyId"
]
const LOOK = ["lookRequired", "lookReason", "lookPartyId"]
const UNITS = ["TF_day", "TF_wk", "TF_mon", "TF_yr"]
const isTime = value => /^([01]\d|2[0-3]):[0-5]\d$/.test(value)
function dayOf(value, message) {
    const day = lib.calendarDateText(textOrNull(value))
    if (day && (!/^\d{4}-\d{2}-\d{2}$/.test(day) || lib.addDays(day, 0) !== day)) refuse("DATE_INVALID", message)
    return day || null
}
function timeOf(value) {
    const time = textOrNull(value)
    if (time && !isTime(time)) refuse("TIME_INVALID", "Give the time of day as hours and minutes")
    return time
}
function choice(value, enumTypeId, otherwise) {
    const enumId = textOrNull(value) || otherwise
    if (find("moqui.basic.Enumeration", {enumId}).useCache(true).one()?.enumTypeId !== enumTypeId)
        refuse("CHOICE_UNAVAILABLE", "Choose one of those offered")
    return enumId
}
// The place and the thing: of the household, chosen by who sees what it has. Those that a chore has already stay for anybody who changes it
function checkResources(values, row, organizationPartyId) {
    const kinds = [
        [
            ...["facilityId", "mantle.facility.Facility", "Choose a place of the household"],
            place => place.ownerPartyId === organizationPartyId && belongings().isOpen(place)
        ],
        // no stock, which Kitchen keeps, and nothing that is no longer the household's
        [
            ...["assetId", "mantle.product.asset.Asset", "Choose a thing of the household"],
            thing => belongings().isThing(thing, organizationPartyId) && !belongings().isGone(thing)
        ]
    ]
    for (const [field, entity, message, isFit] of kinds) {
        if (!values[field] || values[field] === row?.[field]) continue
        const found = access.hasIn(RESOURCES, organizationPartyId) ? one(entity, {[field]: values[field]}) : null
        if (!found || !isFit(found)) refuse("RECORD_UNAVAILABLE", message)
    }
}
// The rule of certain days: an RFC 5545 one that gives a day, with the time of day beside it. Its end is a day too
function ruleOf(value, {firstDueDate, zone}) {
    const written = text(value)
        .replace(/^RRULE:/i, "")
        .toUpperCase()
    if (!written) refuse("SCHEDULE_REQUIRED", "Say on which days it comes round")
    const bad = () => refuse("SCHEDULE_INVALID", "That is not a schedule of days")
    // as text it would name a part that is asked for below in another way
    const parts = written.split(";").map(part => part.split("=")[0])
    if (
        written.length > 255 ||
        /\s/.test(written) ||
        new Set(parts).size !== parts.length ||
        !/(^|;)FREQ=(DAILY|WEEKLY|MONTHLY|YEARLY)(;|$)/.test(written) ||
        /(^|;)BY(HOUR|MINUTE|SECOND)=/.test(written)
    )
        bad()
    const rrule = written.replace(
        /((?:^|;)UNTIL=)(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)(?=;|$)/,
        (_, name, ...given) => {
            const [y, m, d, hh, mm, ss, utc] = given
            const day = utc ? zones.dayIn(Date.parse(`${y}-${m}-${d}T${hh}:${mm}:${ss}Z`), zone) : y + m + d
            return name + day.replace(/-/g, "")
        }
    )
    let first = null
    try {
        const schedule = {rrule, firstDueDate}
        first = rule.startOf(schedule)
        // the whole of it is read too, with its interval, its number and its end
        if (first) [first] = rule.daysOf(schedule, first, first)
    } catch (error) {
        ec.logger.info("The schedule " + rrule + " of a chore was refused: " + (error?.message || error))
        first = null
    }
    if (!first) bad()
    return rrule
}
// The fields of when it comes round, with those of the other kinds of schedule empty
function scheduleOf(values, organizationPartyId) {
    const scheduleEnumId = choice(values.scheduleEnumId, "ChoreSchedule", "ChsWhenever")
    const none = {rrule: null, intervalQuantity: null, intervalUomId: null, firstDueDate: null, dueTime: null}
    // with no date there is none that passes
    if (scheduleEnumId === "ChsWhenever") return {scheduleEnumId, ...none, passedEnumId: "ChpStays"}
    const zone = zoneOf({...values, organizationPartyId})
    const firstDueDate = dayOf(values.firstDueDate, "Give the first day as a date") || zones.dayIn(ec.user.nowTimestamp, zone)
    const dueTime = timeOf(values.dueTime)
    const when = {
        ...none,
        scheduleEnumId,
        firstDueDate,
        dueTime,
        passedEnumId: choice(values.passedEnumId, "ChorePassed", "ChpStays")
    }
    if (scheduleEnumId === "ChsDays") return {...when, rrule: ruleOf(values.rrule, {firstDueDate, zone})}
    const intervalQuantity = Number(text(values.intervalQuantity))
    if (
        !Number.isInteger(intervalQuantity) ||
        intervalQuantity < 1 ||
        intervalQuantity > 999 ||
        !UNITS.includes(values.intervalUomId)
    )
        refuse("SCHEDULE_INVALID", "Say how many days, weeks, months or years after it was last done")
    return {...when, intervalQuantity, intervalUomId: values.intervalUomId}
}
// Whether somebody looks at the work: set, changed and taken off by who arranges the chores, always with a reason that the person reads. before: who was on it
function lookOf(values, row, {hasEdit}, organizationPartyId, partyIds, before = []) {
    const isAsked = yes(values.lookRequired)
    const look = isAsked
        ? {lookRequired: "Y", lookReason: textOrNull(values.lookReason), lookPartyId: textOrNull(values.lookPartyId)}
        : {lookRequired: "N", lookReason: null, lookPartyId: null}
    const isSame = LOOK.every(field => look[field] === (row?.[field] || (field === "lookRequired" ? "N" : null)))
    if (!isSame && !hasEdit) refuse("PERMISSION_DENIED", "Who arranges the chores says whether somebody looks at the work")
    if (isAsked && !look.lookReason) refuse("REASON_REQUIRED", "Say why somebody looks at the work")
    requireOther(look.lookPartyId, partyIds)
    if (look.lookPartyId && look.lookPartyId !== row?.lookPartyId) requireMayLook(look.lookPartyId, organizationPartyId, partyIds)
    if (isAsked && !(isSame && isSamePeople(partyIds, before))) requireLookers(organizationPartyId, partyIds)
    return look
}
function requireMayLook(partyId, organizationPartyId, partyIds) {
    if (!looks.mayLookAt(looks.people(organizationPartyId), partyIds).includes(partyId))
        refuse("PARTY_UNAVAILABLE", "Choose somebody who may look over the work of others and sees this chore")
}
// Who looks at the work (none: null) is not the only one who does it
function requireOther(lookPartyId, partyIds) {
    if (lookPartyId && partyIds.length === 1 && partyIds[0] === lookPartyId)
        refuse("PARTY_UNAVAILABLE", "Choose somebody other than who does it to look at the work")
}
const isSamePeople = (partyIds, before) => partyIds.length === before.length && partyIds.every(id => before.includes(id))
// For each of those who do it there is somebody else who may look at it, or it would wait for nobody
function requireLookers(organizationPartyId, partyIds) {
    const may = looks.mayLookAt(looks.people(organizationPartyId), partyIds)
    if (!may.length || (may.length === 1 && partyIds.includes(may[0])))
        refuse("LOOK_NOBODY", "Nobody else here may look at what one of them does: choose other people, or leave the look out")
}
// The fields of a chore as p has them, those that p does not name as the row has them
function definition(p, row, organizationPartyId) {
    const values = Object.fromEntries(FIELDS.map(field => [field, given(p, field) ? p[field] : row ? row[field] : null]))
    const words = {
        choreName: textOrNull(values.choreName),
        instructions: textOrNull(values.instructions),
        helpNote: textOrNull(values.helpNote),
        facilityId: textOrNull(values.facilityId),
        assetId: textOrNull(values.assetId),
        timeZone: textOrNull(values.timeZone)
    }
    if (!words.choreName) refuse("NAME_REQUIRED", "Give the chore a name")
    if ([words.choreName, words.helpNote, textOrNull(values.lookReason)].some(value => value && value.length > 255))
        refuse("TEXT_TOO_LONG", "That text is too long")
    if (words.timeZone && !zones.isZone(words.timeZone)) refuse("TIME_ZONE_REQUIRED", "Choose a time zone")
    checkResources(words, row, organizationPartyId)
    return {
        values,
        fields: {
            ...words,
            ...scheduleOf({...values, ...words}, organizationPartyId),
            assignmentEnumId: choice(values.assignmentEnumId, "ChoreAssignment", "ChaOne")
        }
    }
}

// ===== its people =====
// Who is on it, in their order: what a change asks for (null: as it is), as its kind of assignment and the person's rights allow. row: the chore as it was, null for a
// new one. One that is for anyone and stays so keeps the guests who are named on it
function peopleFor(asked, assignmentEnumId, {row, on = [], rights, organizationPartyId}) {
    const partyIds = chosenFor(asked, assignmentEnumId, {row, on, rights, organizationPartyId})
    if (row) requireKept(row, on, partyIds, rights)
    return partyIds
}
// Whom a change may not leave out: a guest, unless the user may take one off it (ChorePeople.js); and the last of the household by who does not arrange the chores, as one that
// somebody else added is not theirs to leave to guests alone
function requireKept({organizationPartyId, createdByPartyId}, before, partyIds, rights) {
    const isOfGuest = partyId => isGuest(organizationPartyId, partyId)
    if (!people.mayTakeOff(organizationPartyId, rights) && before.some(id => !partyIds.includes(id) && isOfGuest(id)))
        refuse("PERMISSION_DENIED", "Who arranges the chores, or does them and may invite guests, takes a guest off one")
    if (!rights.hasEdit && createdByPartyId !== me() && partyIds.length && partyIds.every(isOfGuest))
        refuse("PERMISSION_DENIED", "Somebody else added this chore: stay on it, or ask who arranges the chores")
}
function chosenFor(asked, assignmentEnumId, {row, on, rights, organizationPartyId}) {
    const wasForAnyone = !!row && isForAnyone(row)
    if (assignmentEnumId === "ChaAnyone") return wasForAnyone ? on : []
    // a new one, and one that was for anyone, has nobody to go on with
    const before = row && !wasForAnyone ? on : null
    const mine = me()
    const partyIds = asked ? unique(Array.from(asked, text)) : before || [mine]
    if (partyIds.length > PEOPLE) refuse("PEOPLE_TOO_MANY", "That is more people than a chore has")
    if (assignmentEnumId === "ChaOne" && partyIds.length !== 1) refuse("PEOPLE_REQUIRED", "Choose the one person who does it")
    if (assignmentEnumId === "ChaTurns" && partyIds.length < 2)
        refuse("PEOPLE_REQUIRED", "Choose at least two people to take turns")
    // who is on it stays: of a chore that somebody changes who does not arrange the chores these are guests
    const refusal = people.naming(organizationPartyId, rights)
    for (const partyId of partyIds.filter(id => !(before || []).includes(id))) {
        const no = refusal(partyId)
        if (no) refuse(...no)
    }
    return partyIds
}
// Writes the people of a chore in this order. awayBy: Map of the last day away by party, for those it has
function storePeople(choreId, partyIds, awayBy = new Map()) {
    const now = ec.user.nowTimestamp
    const rows = new Map(peopleOf(choreId).map(row => [row.partyId, row]))
    for (const [partyId, row] of rows)
        if (!partyIds.includes(partyId))
            uncheckedCall("update#" + PARTICIPANT, {choreId, partyId, fromDate: row.fromDate, thruDate: now})
    partyIds.forEach((partyId, at) => {
        const row = rows.get(partyId)
        const fields = {choreId, partyId, sequenceNum: at + 1}
        if (awayBy.has(partyId)) fields.awayThruDate = awayBy.get(partyId)
        uncheckedCall((row ? "update#" : "create#") + PARTICIPANT, {...fields, fromDate: row?.fromDate || now})
    })
}
// After a chore or its people are written: its open time is made or brought in step (ChoreTimes.js settle). before: the chore as it was, where it may
// have changed
function stored(choreId, before = null) {
    if (times.apart(() => times.settle(choreId, {before}).isEnded)) refuse("SCHEDULE_OVER", "That schedule has no day left")
    return answerOf(choreId)
}
const answerOf = choreId => ({choreId, revision: Number(one(CHORE, {choreId}).revision)})

// ===== the services =====
// store#Chore
function store(p) {
    return text(p.choreId) ? change(p) : create(p)
}
function create(p) {
    const organizationPartyId = holdHome(p.organizationPartyId)
    const rights = rightsIn(organizationPartyId)
    const mine = me()
    if (!households.inside(households.mode()) || !(rights.hasDo || rights.hasEdit))
        refuse("PERMISSION_DENIED", "An organizer of the household gives leave to add chores")
    const operationKey = text(p.operationKey).slice(0, 255) || null
    const earlier = operationKey ? one(CHORE, {operationKey}) : null
    if (earlier) {
        if (earlier.organizationPartyId !== organizationPartyId || earlier.createdByPartyId !== mine) missing()
        return {...answerOf(earlier.choreId), alreadyApplied: true}
    }
    const {values, fields} = definition(p, null, organizationPartyId)
    const partyIds = peopleFor(p.partyIdList, fields.assignmentEnumId, {row: null, rights, organizationPartyId})
    const {choreId} = uncheckedCall("create#" + CHORE, {
        ...fields,
        ...lookOf(values, null, rights, organizationPartyId, partyIds),
        organizationPartyId,
        statusId: "ChoreActive",
        createdByPartyId: mine,
        createdDate: ec.user.nowTimestamp,
        revision: 1,
        operationKey
    })
    storePeople(choreId, partyIds)
    const out = stored(choreId)
    guests.settle(organizationPartyId, [], partyIds, {given: partyIds})
    return out
}
function change(p) {
    const {row, rights} = forChange(p)
    const {choreId, organizationPartyId} = row
    requireEdit(row, rights)
    const {values, fields} = definition(p, row, organizationPartyId)
    const before = idsOn(choreId)
    const had = aroundOf(choreId)
    const asked = given(p, "partyIdList") ? p.partyIdList || [] : null
    const partyIds = peopleFor(asked, fields.assignmentEnumId, {row, on: before, rights, organizationPartyId})
    uncheckedCall("update#" + CHORE, {
        choreId,
        ...fields,
        ...lookOf(values, row, rights, organizationPartyId, partyIds, before),
        revision: Number(row.revision) + 1
    })
    storePeople(choreId, partyIds)
    const out = stored(choreId, row)
    guests.settle(organizationPartyId, had, aroundOf(choreId), {given: newlyOn(choreId, before)})
    return out
}
// store#ChoreParticipants: the order of those who take turns, and who is away. Somebody on the chore who does not arrange it says when they are away
// themself, and nothing else
function storeParticipants(p) {
    const {row, rights} = forChange(p)
    const {choreId, organizationPartyId} = row
    const before = peopleOf(choreId)
    const asked = Array.from(p.participantList || [], ({partyId, awayThruDate}) => ({
        partyId: text(partyId),
        awayThruDate: dayOf(awayThruDate, "Give the last day away as a date")
    }))
    const awayBy = new Map(asked.map(each => [each.partyId, each.awayThruDate]))
    const ids = before.map(each => each.partyId)
    const had = aroundOf(choreId)
    if (mayEdit(row, ids, rights)) {
        const named = asked.map(each => each.partyId)
        const partyIds = peopleFor(named, row.assignmentEnumId, {row, on: ids, rights, organizationPartyId})
        requireOther(row.lookPartyId, partyIds)
        if (yes(row.lookRequired) && !isSamePeople(partyIds, ids)) requireLookers(organizationPartyId, partyIds)
        storePeople(choreId, partyIds, awayBy)
    } else {
        const mine = me()
        const [own] = asked
        if (asked.length !== 1 || own.partyId !== mine || !ids.includes(mine))
            refuse("PERMISSION_DENIED", "Who arranges the chores changes the order. You may say when you are away")
        storePeople(choreId, ids, awayBy)
    }
    uncheckedCall("update#" + CHORE, {choreId, revision: Number(row.revision) + 1})
    const out = stored(choreId)
    guests.settle(organizationPartyId, had, aroundOf(choreId), {given: newlyOn(choreId, ids)})
    return out
}
// pause#Chore, resume#Chore, end#Chore, by who changes it. The open time of one that is paused or has ended is withdrawn, as if it had not been. One that goes
// on has its next time from today on; one that ended does not go on
const STATE_NOW = {ChoreActive: "This chore is not paused", ChorePaused: "This chore is paused already"}
function changeState(p, statusId, from) {
    const {row, rights} = forChange(p)
    const {choreId, organizationPartyId} = row
    requireEdit(row, rights)
    if (!from.includes(row.statusId)) refuse("CHORE_STATE", STATE_NOW[row.statusId])
    const had = aroundOf(choreId)
    if (statusId !== "ChoreActive") times.apart(() => times.withdrawOpen(choreId))
    uncheckedCall("update#" + CHORE, {choreId, statusId, revision: Number(row.revision) + 1})
    const out = stored(choreId)
    guests.settle(organizationPartyId, had, statusId === "ChoreEnded" ? [] : idsOn(choreId))
    return out
}
const pause = p => changeState(p, "ChorePaused", ["ChoreActive"])
const resume = p => changeState(p, "ChoreActive", ["ChorePaused"])
const end = p => changeState(p, "ChoreEnded", ["ChoreActive", "ChorePaused"])
// delete#Chore: one of which nothing was ever done, with its files, by who changes it. Any other is ended, and keeps its history
function remove(p) {
    const organizationPartyId = holdHome(p.organizationPartyId)
    const {choreId, choreName} = seen(p.choreId, organizationPartyId)
    const row = lib.lockRevision(CHORE, {choreId}, p.expectedRevision, choreName, chore => String(chore.revision))
    requireEdit(row, rightsIn(organizationPartyId))
    if (!isUnused(choreId)) refuse("CHORE_DONE", "This chore was done before, or skipped: end it, and its history stays")
    const had = aroundOf(choreId)
    times.apart(() => {
        if (!times.remove(choreId)) refuse("CHORE_IN_USE", "Somebody has added something to this chore: end it instead")
        for (const file of Array.from(files().find(CHORE, choreId, true).list())) files().remove(file)
        for (const each of Array.from(find(PARTICIPANT, {choreId}).useCache(false).list())) each.delete()
        uncheckedCall("delete#" + CHORE, {choreId})
    })
    guests.settle(organizationPartyId, had, [])
    return {choreId}
}
const files = () => ec.resource.script("component://mr-mantle/service/mantle/record/RecordContent.js")
// create#ChoreContent
function addFile({choreId, contentTypeEnumId, description, contentFile}) {
    const row = seen(choreId, openHome())
    if (!editable({recordId: row.choreId})) refuse("PERMISSION_DENIED", "Who changes the chore adds files to it")
    if (!contentFile) refuse("FILE_REQUIRED", "Choose a file to add")
    return files().create(CHORE, row.choreId, {contentTypeEnumId, description, contentFile})
}
const isUnused = choreId => !times.closedOf(choreId).count()
// find#ChoreDates: the next days of a schedule as a form has it, for a chore (choreId) or a new one, checked as store#Chore checks it
const DATES = ["scheduleEnumId", "rrule", "intervalQuantity", "intervalUomId", "firstDueDate", "dueTime", "timeZone"]
function findDates(p) {
    const row = text(p.choreId) ? seen(p.choreId, p.organizationPartyId) : null
    const organizationPartyId = home(p.organizationPartyId)
    const values = Object.fromEntries([...DATES, "facilityId"].map(field => [field, given(p, field) ? p[field] : row?.[field]]))
    const fields = {...scheduleOf(values, organizationPartyId), timeZone: textOrNull(values.timeZone)}
    const chore = {...fields, facilityId: values.facilityId || null, organizationPartyId, choreId: row?.choreId || null}
    const count = Math.min(12, Math.max(1, Number(text(p.dateCount)) || 3))
    const {days, isFromNext} = times.ahead(chore, row, count)
    return {dateList: days, isFromNext}
}
// store#ChoreReminder: the user's own, which nobody sets for another and nobody else is told of
function storeReminder(p) {
    const {choreId, dueTime} = seen(p.choreId, openHome(p.organizationPartyId))
    const own = peopleOf(choreId).find(row => row.partyId === me())
    if (!own) refuse("NOT_ON_CHORE", "You are not on this chore")
    const minutes = textOrNull(p.reminderMinutes)
    const reminderTime = timeOf(p.reminderTime)
    if (minutes && reminderTime) refuse("REMINDER_INVALID", "Give a time of day, or how long before")
    if (minutes && !dueTime) refuse("REMINDER_INVALID", "This chore has no time of day: give the time of the reminder")
    if (minutes && !(/^\d{1,5}$/.test(minutes) && Number(minutes) <= 10080))
        refuse("REMINDER_INVALID", "A reminder is at most a week before")
    const isSet = !!minutes || !!reminderTime
    uncheckedCall("update#" + PARTICIPANT, {
        choreId,
        partyId: own.partyId,
        fromDate: own.fromDate,
        reminderMinutes: minutes ? Number(minutes) : null,
        reminderTime,
        reminderMethodEnumId: isSet ? choice(p.reminderMethodEnumId, "WorkEffortReminderMethod", "WermNotification") : null
    })
    times.apart(() => times.remindOpen(choreId))
    return {choreId}
}
// The rules of the chore's record link (RecordLinkType), each an answer and no error
const visible = ({recordId}) => !!chores.seenChore(text(recordId))
const editable = ({recordId}) => {
    const row = chores.seenChore(text(recordId))
    return !!row && mayEdit(row, idsOn(row.choreId), rightsIn(row.organizationPartyId))
}
;({
    store,
    storeParticipants,
    storeReminder,
    pause,
    resume,
    end,
    remove,
    findDates,
    addFile,
    storePeople,
    idsOn,
    aroundOf,
    holdHome,
    visible,
    editable,
    home,
    openHome,
    dayOf,
    timeOf,
    mayEdit,
    zoneOf,
    RESOURCES
})
