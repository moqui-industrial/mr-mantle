// Whom a person may name and ask about a household's chores (mr-home plan/design-home-auto.md §1.1, §4.3), each rule in one place: the acts and the changes
// refuse by it (ChoreActs.js, Chores.js), and find#ChorePeople and the lists answer by it, so that a page offers nobody whom the service would refuse. A
// refusal here is [code, words], and null where the person may be chosen.
//
// Not inert: whose request it is counts at each call. CC0 plus patent grant.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {text, rowsIn, unique} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {closed: isAccountClosed} = ec.resource.script("component://framework/service/org/moqui/impl/AccountMail.js")
const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const chores = ec.resource.script("component://mr-mantle/service/mantle/work/ChoreAccess.js")
const looks = ec.resource.script("component://mr-mantle/service/mantle/work/ChoreLooks.js")
const CHILD = "HmkChild"
const [ASK_HELP, NOT_HERE] = ["WhkHelp", ["PARTY_UNAVAILABLE", "Choose somebody of the household"]]
const me = () => ec.user.userAccount?.partyId || null

// The party ids of those of a household who have an account they can sign in with, a Set
function withAccount(partyIds) {
    const accounts = Array.from(rowsIn("moqui.security.UserAccount", "partyId", unique(partyIds)))
    return new Set(accounts.filter(row => !isAccountClosed(row)).map(row => row.partyId))
}

// ===== on a chore =====
// Why a person cannot be put on a chore by the user, whose rights these are: a function of the person's party id
function naming(organizationPartyId, {hasEdit}) {
    const mine = me()
    const kindOf = partyId => households.membershipOf(organizationPartyId, partyId)?.memberKindEnumId
    const isChild = kindOf(mine) === CHILD
    return partyId => {
        if (partyId !== mine && !hasEdit)
            return ["PERMISSION_DENIED", "Add it for yourself or for anyone: who arranges the chores names other people"]
        const kind = kindOf(partyId)
        if (!kind) return NOT_HERE
        return partyId !== mine && isChild && kind === CHILD
            ? ["PERMISSION_DENIED", "Add it for anyone, or ask: a child puts no other child on a chore"]
            : null
    }
}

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
    const found = ids ? ofTimes(ids, organizationPartyId, rights) : [ofChore(organizationPartyId, rights)]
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
    const no = naming(organizationPartyId, rights)
    const named = rights.hasEdit ? households.peopleOf(organizationPartyId, true).filter(partyId => !no(partyId)) : []
    const times = works.map(work => {
        const {workEffortId} = work
        const may = chores.mayWith(work)
        const assigneeIds = chores.assigneesOf(workEffortId)
        const {choreId} = lib.one(chores.OCCURRENCE, {workEffortId})
        const knownIds = [...chores.peopleOf(choreId).map(row => row.partyId), ...assigneeIds]
        // also of one that is done, whose doer who arranges the chores corrects
        const isNamed = may.done || may.ready || rights.hasEdit
        const doerIds = isNamed ? [me(), ...doersOf(knownIds)].filter(Boolean) : []
        const giveIds = may.give ? named.filter(partyId => !assigneeIds.includes(partyId)) : []
        const asks = may.swap || may.help
        return {work, workEffortId, asks, assigneeIds, knownIds, doerIds, giveIds, hasOthers: false, askIds: []}
    })
    const asking = times.filter(each => each.asks)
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
    return times
}
;({naming, doing, doers, find})
