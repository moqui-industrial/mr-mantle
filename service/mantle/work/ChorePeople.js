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
const reach = () => ec.resource.script("component://mr-mantle/service/mantle/party/HouseholdReach.js")
const TASK = "mantle.work.effort.WorkEffort"
const NOT_HERE = ["PARTY_UNAVAILABLE", "Choose somebody of the household"]
// The app of HOME that has the chores, as HouseholdMemberApp names it
const APP_KEY = "Chores"
const me = () => ec.user.userAccount?.partyId || null

// The party ids of those of a household who have an account they can sign in with, a Set
function withAccount(partyIds) {
    const accounts = Array.from(rowsIn("moqui.security.UserAccount", "partyId", unique(partyIds)))
    return new Set(accounts.filter(row => !isAccountClosed(row)).map(row => row.partyId))
}

// ===== on a chore =====
// Whether the user, whose rights these are, puts a guest on a chore that they change (Chores.js mayEdit): who arranges the chores or may invite a guest, and does
// chores themself. Chores and CHORE_DO come with it (ChoreGuests.js), and nobody gives what they have not got
const mayNameGuests = (organizationPartyId, {hasDo, hasEdit}) =>
    hasDo && (hasEdit || INVITES.some(permission => access.hasIn(permission, organizationPartyId)))
// To take one off gives them nothing, so who arranges the chores need not do any
const mayTakeOff = (organizationPartyId, rights) => rights.hasEdit || mayNameGuests(organizationPartyId, rights)
const NOT_BY_YOU = ["PERMISSION_DENIED", "Who does chores, and arranges them or may invite guests, puts a guest on one"]
// Whether somebody is a child: by their place here or in any other household, or by an account that is guarded as a child's (party/HouseholdReach.js). A child who comes as
// a guest is one by the other two alone
const isChild = partyId =>
    households.membershipsOf(partyId).some(row => row.memberKindEnumId === CHILD) || reach().guardedOf([partyId]).size > 0
// Why a person cannot be put on a chore by the user, whose rights these are: a function of the person's party id
function naming(organizationPartyId, rights) {
    const {hasEdit} = rights
    const mine = me()
    const kindOf = partyId => households.membershipOf(organizationPartyId, partyId)?.memberKindEnumId
    let isByChild = null
    const namesGuests = mayNameGuests(organizationPartyId, rights)
    return partyId => {
        const kind = kindOf(partyId)
        const isOther = partyId !== mine
        if (isOther && kind === GUEST && !namesGuests) return NOT_BY_YOU
        if (isOther && kind !== GUEST && !hasEdit)
            return ["PERMISSION_DENIED", "Add it for yourself or for anyone: who arranges the chores names other people"]
        if (!kind) return NOT_HERE
        return isOther && (isByChild ??= isChild(mine)) && isChild(partyId)
            ? ["PERMISSION_DENIED", "Add it for anyone, or ask: a child puts no other child on a chore"]
            : null
    }
}

// ===== who is given one time =====
// Why one time of a chore cannot be given to a person by the user, whose rights these are: a function of the person's party id and of who is on the chore. It is
// given to whom they may put on a chore, where that person finds it: with Chores and an account to sign in with, or with no account at all, as who lives with them
// tells them. A guest has it only of a chore that names them already, and Chores comes with it where it is off for them, from who does chores (ChoreGuests.js). The household is read once for all of these questions
function receiving(organizationPartyId, rights) {
    // a guest who has Chores is given nothing but the time, by who arranges them; comes() asks more where it is off
    const refusal = naming(organizationPartyId, {...rights, hasDo: rights.hasDo || rights.hasEdit})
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
    const bundleIds = unique(Array.from(members.values(), row => row.householdBundleId).filter(Boolean))
    const having = Array.from(rowsIn("mantle.party.HouseholdBundleApp", "householdBundleId", bundleIds, {appKey: APP_KEY}))
    const comes = ({memberKindEnumId, householdBundleId}) =>
        rights.hasDo && memberKindEnumId === GUEST && having.some(row => row.householdBundleId === householdBundleId)
    const usesIt = member => on.has(member.householdMemberId) || comes(member)
    const findsIt = partyId => !signedUp.has(partyId) || (signsIn.has(partyId) && usesIt(members.get(partyId)))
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
    const found = ids ? ofTimes(ids, organizationPartyId, rights, yes(p.isToAsk)) : [ofChore(organizationPartyId, rights)]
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
// Of each of these times that the user sees: who may be asked for help or a swap with it, for who has it, who may be said to have done it, and to whom it may be
// given; isToAsk: of those alone that they may ask about, and only whom they may ask. All is read at once, whatever the number of times and people
function ofTimes(workEffortIds, organizationPartyId, rights, isToAsk) {
    const times = seenTimes(workEffortIds, organizationPartyId, rights)
    const isAsking = ({may}) => may.swap || may.help
    const asking = times.filter(isAsking)
    const askedOf = asking.length ? asked(organizationPartyId, rights) : null
    const namedOf = isToAsk ? () => ({}) : namedFor(organizationPartyId, rights)
    return (isToAsk ? asking : times).map(time => ({
        workEffortId: time.workEffortId,
        ...(isAsking(time) ? askedOf(time) : {hasOthers: false, askIds: []}),
        ...namedOf(time)
    }))
}
// The times that the user sees, in the order given: {workEffortId, assignees, assigneeIds, namedIds, may}, as mayWith() of ChoreAccess.js has each
function seenTimes(workEffortIds, organizationPartyId, rights) {
    const isOurs = work => work?.organizationPartyId === organizationPartyId && chores.isChore(work)
    const byId = new Map(Array.from(rowsIn(TASK, "workEffortId", workEffortIds), work => [work.workEffortId, work]))
    const works = workEffortIds.map(id => byId.get(id)).filter(isOurs)
    const ids = works.map(work => work.workEffortId)
    const occurrences = new Map(Array.from(rowsIn(chores.OCCURRENCE, "workEffortId", ids), row => [row.workEffortId, row]))
    const choreIds = unique(Array.from(occurrences.values(), row => row.choreId))
    const named = Map.groupBy(Array.from(rowsIn(chores.PARTICIPANT, "choreId", choreIds)).filter(isActive), row => row.choreId)
    const people = Array.from(rowsIn(TASK + "Party", "workEffortId", ids, {roleTypeId: "Assignee"}))
    const assigned = Map.groupBy(
        people.filter(row => isActive(row) && chores.isOn(row)),
        row => row.workEffortId
    )
    const lookAt = looks.looksAt(works)
    const partyIds = rows => rows.map(row => row.partyId)
    return works
        .map(work => {
            const {workEffortId} = work
            const occurrence = occurrences.get(workEffortId)
            const assignees = assigned.get(workEffortId) || []
            const assigneeIds = partyIds(assignees)
            const namedIds = partyIds(named.get(occurrence?.choreId) || [])
            const values = chores.valuesOf({work, occurrence, namedIds, assigneeIds, rights, look: lookAt(workEffortId)})
            return {workEffortId, assignees, assigneeIds, namedIds, may: chores.may({...values, isHere: true})}
        })
        .filter(({may}) => may.sees)
}
const isActive = row => lib.active(row)
// Whom the user may ask about a time of theirs: time => {hasOthers, askIds}. Who answers help or a swap is as ofChores() of ChoreActs.js has it
function asked(organizationPartyId, {hasView}) {
    const {askable} = ec.resource.script("component://mr-mantle/service/mantle/work/WorkHelp.js")
    const {heldIn} = ec.resource.script("component://mr-mantle/service/mantle/Access.js")
    const others = askable(organizationPartyId)
    const userIds = others.flatMap(other => other.userIds)
    const [viewing, working] = ["CHORE_VIEW", "CHORE_DO"].map(name => new Set(heldIn(userIds, name, organizationPartyId)))
    const helping = others.filter(other => other.userIds.some(id => working.has(id)))
    return ({namedIds, assigneeIds}) => {
        const sees = other => other.userIds.some(id => viewing.has(id)) || namedIds.includes(other.partyId)
        const ableIds = helping.filter(other => !assigneeIds.includes(other.partyId) && sees(other)).map(other => other.partyId)
        // a guest is told of nobody but who is on the chore with them, and may ask anyone
        return {hasOthers: ableIds.length > 0, askIds: ableIds.filter(partyId => hasView || namedIds.includes(partyId))}
    }
}
// Whom the user may say to have done a time, and to whom they may give it: time => {doerIds, giveIds}
function namedFor(organizationPartyId, rights) {
    const doersOf = doers(organizationPartyId, rights)
    const here = rights.hasEdit ? households.peopleOf(organizationPartyId, true) : []
    const no = rights.hasEdit ? receiving(organizationPartyId, rights) : null
    return ({assignees, assigneeIds, namedIds, may}) => {
        // also of one that is done, whose doer who arranges the chores corrects
        const isNamed = may.done || may.ready || rights.hasEdit
        // who helps with it may have it alone
        const hasIt = assignees.filter(row => row.expectationEnumId !== HELPS).map(row => row.partyId)
        return {
            doerIds: isNamed ? [me(), ...doersOf([...namedIds, ...assigneeIds])].filter(Boolean) : [],
            giveIds: may.give ? here.filter(partyId => !hasIt.includes(partyId) && !no(partyId, namedIds)) : []
        }
    }
}
;({APP_KEY, NOT_BY_YOU, mayNameGuests, mayTakeOff, naming, receiving, doing, doers, find})
