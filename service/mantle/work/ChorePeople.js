// Whom a person may name and ask about a household's chores (mr-home plan/design-home-auto.md §1.1, §4.3), each rule in one place: the acts and the changes
// refuse by it (ChoreActs.js, Chores.js), and find#ChorePeople and the lists answer by it, so that a page offers nobody whom the service would refuse. A
// refusal here is [code, words], and null where the person may be chosen.
//
// Not inert: whose request it is counts at each call. CC0 plus patent grant.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {text, yes, rowsIn, unique} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {closed: isAccountClosed} = ec.resource.script("component://framework/service/org/moqui/impl/AccountMail.js")
const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const access = ec.resource.script("component://mr-mantle/service/mantle/Access.js")
const chores = ec.resource.script("component://mr-mantle/service/mantle/work/ChoreAccess.js")
const looks = ec.resource.script("component://mr-mantle/service/mantle/work/ChoreLooks.js")
const {HELPS} = ec.resource.script("component://mr-mantle/service/mantle/work/ChoreTimes.js")
const [CHILD, GUEST] = ["HmkChild", "HmkGuest"]
// Who invites a guest holds one of these
const INVITES = ["HOUSEHOLD_MEMBER_MANAGE", "HOUSEHOLD_GUEST_INVITE"]
const TASK = "mantle.work.effort.WorkEffort"
const [ASK_HELP, NOT_HERE] = ["WhkHelp", ["PARTY_UNAVAILABLE", "Choose somebody of the household"]]
// The app of HOME that has the chores, as HouseholdMemberApp names it
const APP_KEY = "Chores"
const PARTY = "mantle.work.effort.WorkEffortParty"
const me = () => ec.user.userAccount?.partyId || null

// The party ids of those of a household who have an account they can sign in with, a Set
function withAccount(partyIds) {
    const accounts = Array.from(rowsIn("moqui.security.UserAccount", "partyId", unique(partyIds)))
    return new Set(accounts.filter(row => !isAccountClosed(row)).map(row => row.partyId))
}

// ===== on a chore =====
// Whether the user, whose rights these are, puts a guest on a chore: who arranges the chores, and who may invite a guest and does chores themself. Chores and
// CHORE_DO come with it (ChorePlaces.js), so nobody gives them to somebody they chose who has not got them
const mayNameGuests = (organizationPartyId, {hasDo, hasEdit}) =>
    hasEdit || (hasDo && INVITES.some(permission => access.hasIn(permission, organizationPartyId)))
// Why a person cannot be put on a chore by the user, whose rights these are: a function of the person's party id
function naming(organizationPartyId, rights) {
    const {hasEdit} = rights
    const mine = me()
    const kindOf = partyId => households.membershipOf(organizationPartyId, partyId)?.memberKindEnumId
    const isChild = kindOf(mine) === CHILD
    const namesGuests = mayNameGuests(organizationPartyId, rights)
    return partyId => {
        if (partyId !== mine && !hasEdit && !(namesGuests && kindOf(partyId) === GUEST))
            return ["PERMISSION_DENIED", "Add it for yourself or for anyone: who arranges the chores names other people"]
        const kind = kindOf(partyId)
        if (!kind) return NOT_HERE
        return partyId !== mine && isChild && kind === CHILD
            ? ["PERMISSION_DENIED", "Add it for anyone, or ask: a child puts no other child on a chore"]
            : null
    }
}

// ===== who is given one time =====
// Why one time of a chore cannot be given to a person by the user, whose rights these are: a function of the person's party id and of who is on the chore. It is
// given to whom they may put on a chore, where that person finds it: with Chores and an account to sign in with, or with no account at all, as who lives with them
// tells them. A guest has it only of a chore that names them already. The household is read once for all of these questions
function receiving(organizationPartyId, rights) {
    const refusal = naming(organizationPartyId, rights)
    const here = households.peopleOf(organizationPartyId, true)
    const members = new Map(here.map(partyId => [partyId, households.membershipOf(organizationPartyId, partyId)]))
    const accounts = Array.from(rowsIn("moqui.security.UserAccount", "partyId", here))
    const signedUp = new Set(accounts.map(row => row.partyId))
    const signsIn = new Set(accounts.filter(row => !isAccountClosed(row)).map(row => row.partyId))
    const memberIds = Array.from(members.values(), row => row.householdMemberId)
    const apps = rowsIn("mantle.party.HouseholdMemberApp", "householdMemberId", memberIds, {appKey: APP_KEY})
    const on = new Set(
        Array.from(apps)
            .filter(row => lib.active(row))
            .map(row => row.householdMemberId)
    )
    const findsIt = partyId => !signedUp.has(partyId) || (signsIn.has(partyId) && on.has(members.get(partyId).householdMemberId))
    const refusals = new Map(here.map(partyId => [partyId, refusal(partyId) || (findsIt(partyId) ? null : NO_CHORES)]))
    return (partyId, namedIds) =>
        !members.has(partyId)
            ? NOT_HERE
            : refusals.get(partyId) ||
              (members.get(partyId).memberKindEnumId === GUEST && !namedIds.includes(partyId) ? NOT_ON_IT : null)
}
const NO_CHORES = ["PARTY_UNAVAILABLE", "Choose somebody who uses Chores, or who has no account"]
const NOT_ON_IT = ["PARTY_UNAVAILABLE", "Choose somebody of the household, or a guest who is on this chore"]

// ===== who did it =====
// Why a person cannot be said by the user to have done a time: a function of the person's party id. It is the user themself, or somebody with no account, who
// cannot say so themself, or by who arranges the chores anybody of the household. knownIds: who is on the chore or has the time, whom also somebody knows
// who does not see all chores. The household is read once for all of these questions
function doing(organizationPartyId, {hasView, hasEdit}) {
    const mine = me()
    const here = households.peopleOf(organizationPartyId, true)
    let signsIn = null
    return (partyId, knownIds) => {
        if (partyId === mine) return null
        if (!here.includes(partyId) || !(hasView || knownIds.includes(partyId))) return NOT_HERE
        if (hasEdit) return null
        signsIn ??= withAccount(here)
        return signsIn.has(partyId)
            ? ["PERMISSION_DENIED", "They say so themself. You may choose somebody who has no account"]
            : null
    }
}
// The others whom the user may name for a time: (knownIds) => party ids. For the times of one list
function doers(organizationPartyId, rights) {
    const refusal = doing(organizationPartyId, rights)
    const others = households.peopleOf(organizationPartyId, true).filter(partyId => partyId !== me())
    return knownIds => others.filter(partyId => !refusal(partyId, knownIds))
}

// ===== find#ChorePeople =====
// The people whom a form or a dialog offers, each list the user first and then by name
function find(p) {
    const organizationPartyId = chores.homeHere()
    if (!organizationPartyId || (text(p.organizationPartyId) && text(p.organizationPartyId) !== organizationPartyId)) missing()
    const rights = chores.rightsIn(organizationPartyId)
    const ids = p.workEffortIdList ? unique(Array.from(p.workEffortIdList, text)).filter(Boolean) : null
    const read = yes(p.isToAsk) ? toAsk : ofTimes
    const found = ids ? read(ids, organizationPartyId, rights) : [ofChore(organizationPartyId, rights)]
    const lists = each => [each.nameIds, each.lookIds, each.askIds, each.doerIds, each.giveIds].filter(Boolean)
    const names = lib.partyNames(unique(found.flatMap(each => lists(each).flat())))
    const listed = (partyIds = []) =>
        partyIds
            .map(partyId => ({partyId, name: names[partyId] || ec.l10n.localize("Somebody"), isMe: partyId === me()}))
            .sort((a, b) => Number(b.isMe) - Number(a.isMe) || a.name.localeCompare(b.name))
    return {
        nameList: ids ? [] : listed(found[0].nameIds),
        lookList: ids ? [] : listed(found[0].lookIds),
        timeList: ids
            ? found.map(({workEffortId, hasOthers, askIds, doerIds, giveIds}) => ({
                  workEffortId,
                  hasOthers,
                  askList: listed(askIds),
                  doerList: listed(doerIds),
                  giveList: listed(giveIds)
              }))
            : []
    }
}
const missing = () => lib.denied("RECORD_UNAVAILABLE", ec.l10n.localize("That chore is not available"))
// Who may be put on a chore, and who may be named to look at the work, which only who arranges the chores says
function ofChore(organizationPartyId, rights) {
    if (!households.inside(households.mode()) || !(rights.hasDo || rights.hasEdit)) return {}
    const refusal = naming(organizationPartyId, rights)
    return {
        nameIds: households.peopleOf(organizationPartyId, true).filter(partyId => !refusal(partyId)),
        lookIds: rights.hasEdit ? looks.mayLookAt(looks.people(organizationPartyId), []) : []
    }
}
// Of each of these times that the user sees: who may be asked for help or a swap with it, for who has it, who may be said to have done it, and to whom it may be given
function ofTimes(workEffortIds, organizationPartyId, rights) {
    const {ofChores} = ec.resource.script("component://mr-mantle/service/mantle/work/ChoreActs.js")
    const {canBeAsked} = ec.resource.script("component://mr-mantle/service/mantle/work/WorkHelp.js")
    const works = workEffortIds.map(chores.seenTask).filter(Boolean)
    const doersOf = doers(organizationPartyId, rights)
    const here = rights.hasEdit ? households.peopleOf(organizationPartyId, true) : []
    const no = rights.hasEdit ? receiving(organizationPartyId, rights) : null
    const assigned = Array.from(rowsIn(PARTY, "workEffortId", workEffortIds)).filter(row => lib.active(row) && chores.isOn(row))
    const found = works.map(work => {
        const {workEffortId} = work
        const may = chores.mayWith(work)
        const assignees = assigned.filter(row => row.workEffortId === workEffortId)
        const assigneeIds = assignees.map(row => row.partyId)
        const {choreId} = lib.one(chores.OCCURRENCE, {workEffortId})
        const namedIds = chores.peopleOf(choreId).map(row => row.partyId)
        const knownIds = [...namedIds, ...assigneeIds]
        // also of one that is done, whose doer who arranges the chores corrects
        const isNamed = may.done || may.ready || rights.hasEdit
        const doerIds = isNamed ? [me(), ...doersOf(knownIds)].filter(Boolean) : []
        // who helps with it may have it alone
        const hasIt = assignees.filter(row => row.expectationEnumId !== HELPS).map(row => row.partyId)
        const giveIds = may.give ? here.filter(partyId => !hasIt.includes(partyId) && !no(partyId, namedIds)) : []
        const asks = may.swap || may.help
        return {work, workEffortId, asks, assigneeIds, knownIds, doerIds, giveIds, hasOthers: false, askIds: []}
    })
    const asking = found.filter(each => each.asks)
    const others = asking.length ? households.peopleOf(organizationPartyId, true) : []
    for (const partyId of others.filter(id => canBeAsked(organizationPartyId, id))) {
        const asked = {organizationPartyId, askedPartyId: partyId, partyId, helpKindEnumId: ASK_HELP}
        const answers = ofChores(
            asking.map(each => each.work),
            asked
        )
        for (const time of asking) {
            if (!answers[time.workEffortId].mayAnswer || time.assigneeIds.includes(partyId)) continue
            time.hasOthers = true
            // a guest is told of nobody but who is on the chore with them, and may ask anyone
            if (rights.hasView || time.knownIds.includes(partyId)) time.askIds.push(partyId)
        }
    }
    return found
}
// The same of those times alone that the user may ask about, and only whom they may ask, for a list that has nothing else of it: all is read at once, whatever the
// number of times and people. Who answers help or a swap is as ofChores() of ChoreActs.js has it
function toAsk(workEffortIds, organizationPartyId, rights) {
    const {askable} = ec.resource.script("component://mr-mantle/service/mantle/work/WorkHelp.js")
    const {heldIn} = ec.resource.script("component://mr-mantle/service/mantle/Access.js")
    const isOurs = work => work.organizationPartyId === organizationPartyId && chores.isChore(work)
    const works = Array.from(rowsIn(TASK, "workEffortId", workEffortIds)).filter(isOurs)
    const ids = works.map(work => work.workEffortId)
    const times = new Map(Array.from(rowsIn(chores.OCCURRENCE, "workEffortId", ids), time => [time.workEffortId, time]))
    const choreIds = unique(Array.from(times.values(), time => time.choreId))
    const named = Array.from(rowsIn(chores.PARTICIPANT, "choreId", choreIds)).filter(row => lib.active(row))
    const assigned = Array.from(rowsIn(TASK + "Party", "workEffortId", ids, {roleTypeId: "Assignee"})).filter(
        row => lib.active(row) && chores.isOn(row)
    )
    const waiting = looks.waitingAmong(works)
    const partyIdsOf = (rows, isOf) => rows.filter(isOf).map(row => row.partyId)
    const asking = works.flatMap(work => {
        const {workEffortId} = work
        const occurrence = times.get(workEffortId)
        const namedIds = partyIdsOf(named, row => row.choreId === occurrence?.choreId)
        const assigneeIds = partyIdsOf(assigned, row => row.workEffortId === workEffortId)
        const look = {isWaiting: waiting.has(workEffortId)}
        const may = chores.may({...chores.valuesOf({work, occurrence, namedIds, assigneeIds, rights, look}), isHere: true})
        return may.swap || may.help ? [{workEffortId, assigneeIds, knownIds: [...namedIds, ...assigneeIds]}] : []
    })
    const others = asking.length ? askable(organizationPartyId) : []
    const userIds = others.flatMap(other => other.userIds)
    const [viewing, working] = ["CHORE_VIEW", "CHORE_DO"].map(name => new Set(heldIn(userIds, name, organizationPartyId)))
    const helping = others.filter(other => other.userIds.some(id => working.has(id)))
    const sees = (other, time) => other.userIds.some(id => viewing.has(id)) || time.knownIds.includes(other.partyId)
    return asking.map(time => {
        const able = helping.filter(other => !time.assigneeIds.includes(other.partyId) && sees(other, time))
        // a guest is told of nobody but who is on the chore with them, as above
        const isTold = ({partyId}) => rights.hasView || time.knownIds.includes(partyId)
        return {
            workEffortId: time.workEffortId,
            hasOthers: able.length > 0,
            askIds: able.filter(isTold).map(({partyId}) => partyId)
        }
    })
}
;({APP_KEY, mayNameGuests, naming, receiving, doing, doers, find})
