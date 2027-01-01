// The tasks of a home (mr-home plan/design-core-apps.md §6.5, HC-TASK). A task of no project has one of two audiences there: Private, owned
// by the person, or Household, owned by the household, which gives it the household's organization. It is chosen as the task is made
// and does not change afterwards. In a request of the household a member or child of it makes, takes, gives, changes and finishes a
// household task, whoever it is given to, and a guest only one that is given to them. Nobody else does, by no rank: not in a
// business's request, not in another household's, not in HOME with none. A household task is given to the household's people alone, by
// party, with an account or without; a private one, in a request of HOME, to nobody but its owner.
//
// WorkAccess.js asks here for the services (requireCreate, takesOwner, get#TaskAccess, delete#WorkEffort), and the rules of the
// entities (OrganizationScope.eecas.xml, WorkPeriods.eecas.xml) hold every other write to the same: a copy, the next one of a repeating
// task, a sub-task, a message made into a task. A household's project and its items go by the rules of projects. A chore is a household's task too, and
// who does what with it is said by ChoreAccess.js alone: it is asked here for such a task, and nobody makes, gives, moves or deletes one as a task.
// Nor is a task made a repair, or a repair a task, but by Maintenance (RepairTasks.js).
//
// Not inert: whose request it is counts at each call. With no household on the server each answer is the one of a business's task.
const {find, one, denied, active, partyName} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const access = () => ec.resource.script("component://mr-mantle/service/mantle/Access.js")
const chores = ec.resource.script("component://mr-mantle/service/mantle/work/ChoreAccess.js")
const repairs = ec.resource.script("component://mr-mantle/service/mantle/work/RepairTasks.js")
const WORK = "mantle.work.effort.WorkEffort"
const PARTY = "mantle.work.effort.WorkEffortParty"
const ORGANIZER = "HOUSEHOLD_ACCESS_MANAGE"
const CARRIED = "HouseholdTasks|carried"
const L = text => ec.l10n.localize(text)
const FIXED = "Who sees a task is chosen when it is made and stays so"
const OUTSIDE = "Choose somebody of the household"
const ONLY_YOURS = "A private task is only yours; make a task of the household to give it to somebody"

const me = () => ec.user.userAccount?.partyId || null
const isTask = row => row?.workEffortTypeEnumId === "WetTask"
function inProject(row) {
    const id = row.rootWorkEffortId
    return !!id && id !== row.workEffortId && one(WORK, {workEffortId: id})?.workEffortTypeEnumId === "WetProject"
}
// The household whose task of no project a row is; null for a private or a business's task, an item of a project and other work
const householdOf = row =>
    isTask(row) && households.isHousehold(row.organizationPartyId) && !inProject(row) ? row.organizationPartyId : null
// A private task as HOME has it: of no organization and no project, in a request of HOME
const isPrivate = row => !!households.mode() && isTask(row) && !row.organizationPartyId && !inProject(row)

const assignment = (workEffortId, partyId) =>
    !!partyId &&
    Array.from(find(PARTY, {workEffortId, partyId, roleTypeId: "Assignee"}).useCache(false).list()).some(
        row => active(row) && !["WeptDeclined", "WeptUnassigned"].includes(row.statusId)
    )
// Whether the user sees a household's task in this request, and changes it (a chore: as mayChange has it)
function allows(row) {
    const now = households.mode()
    if (!now?.householdPartyId || now.householdPartyId !== row.organizationPartyId) return false
    if (chores.isChore(row)) return chores.mayWith(row).sees
    return households.inside(now) || assignment(row.workEffortId, me())
}
const mayChange = row => (chores.isChore(row) ? chores.mayWith(row).works : allows(row))
// Whether the user made a task. The next one of a repeating task has the maker of the first.
function isMaker({workEffortId}) {
    const series = one(WORK + "RecurrenceInstance", {workEffortId})?.seriesWorkEffortId
    const made = Array.from(
        find("moqui.entity.EntityAuditLog", {
            changedEntityName: WORK,
            changedFieldName: "statusId",
            changeOperation: "create",
            pkPrimaryValue: series || workEffortId
        })
            .selectField("changedByUserId")
            .list()
    )
    return made.some(({changedByUserId}) => changedByUserId === ec.user.userId)
}
// Whoever made a household's task, or an organizer, deletes it, and nobody one time of a chore
const mayDelete = row => !chores.isChore(row) && allows(row) && (access().hasIn(ORGANIZER, row.organizationPartyId) || isMaker(row))
// Whether a private task that no owner was written on, as a phone's once were, is the user's own: they made it, for themself
const isOwnUnowned = row => isPrivate(row) && !row.ownerPartyId && assignment(row.workEffortId, me()) && isMaker(row)
const isOfHousehold = (organizationPartyId, partyId) => !!households.membershipOf(organizationPartyId, String(partyId))
// Whether a party is not of the household whose task the row is; false for every other task
function isOutside(row, partyId) {
    const home = householdOf(row)
    return !!home && !isOfHousehold(home, partyId)
}
// Why the user does not put a party on a task (a row); null when they may, and for every other task
function partyRefusal(row, partyId) {
    if (isOutside(row, partyId)) return L(OUTSIDE)
    if (chores.isChore(row) && !chores.isOwn()) return L(chores.ONLY_THERE)
    return isPrivate(row) && ![row.ownerPartyId, me()].includes(String(partyId)) ? L(ONLY_YOURS) : null
}
// The name of a person of the household in use, a guest too, and for its own people that of who left, as what they did keeps it; null for
// anybody else and in every other request
function nameHere(partyId) {
    const now = households.mode()
    const home = now?.householdPartyId
    if (!home || !partyId) return null
    const wasHere = () =>
        find("mantle.party.HouseholdMember", {organizationPartyId: home, partyId: String(partyId)}).disableAuthz().count() > 0
    return isOfHousehold(home, partyId) || (households.inside(now) && wasHere()) ? partyName(partyId, {stored: true}) : null
}
// Who sees a task (a row of a request of HOME), as its pages say it
function seenByText(row) {
    const home = householdOf(row)
    return home ? ec.resource.expand("Everyone in ${householdName} sees it", "", {householdName: partyName(home)}) : L("Only you see it")
}
// Whom a task may be given to in a request of HOME: [{partyId, name}], oneself first. A household's (a row, or a new one with none) to its people, with
// an account or without; a private one, and whatever a guest has, to oneself alone.
function choices(row = null) {
    const now = households.mode()
    const mine = me()
    if (!now || !mine) return []
    const home = now.householdPartyId
    const others = home && households.inside(now) && (!row || householdOf(row) === home) ? households.peopleOf(home, !!row) : []
    return [mine, ...others.filter(partyId => partyId !== mine)]
        .map(partyId => ({partyId, name: partyName(partyId, {stored: true})}))
        .sort((a, b) => Number(b.partyId === mine) - Number(a.partyId === mine) || a.name.localeCompare(b.name))
}
// Why a task (a row) does not get another owner; null when it may, and for every other task
function ownerRefusal(row, ownerPartyId) {
    const owner = ownerPartyId || null
    if (!isTask(row) || owner === (row.ownerPartyId || null) || inProject(row)) return null
    const fixed = householdOf(row) || [owner, row.ownerPartyId].some(households.isHousehold)
    const others = isPrivate(row) && (row.ownerPartyId || owner !== me())
    return fixed || others ? L(FIXED) : null
}
// Why a task (a row) does not go under another; null when it may as far as who sees them goes
const parentRefusal = (row, parent) => (parent && !inProject(row) && householdOf(row) !== householdOf(parent) ? L(FIXED) : null)
// A task the user makes (p: the parameters of its service; organizationPartyId the one it would be of): null when it is no home's, so
// the rules of a business's tasks hold; else {refusal}, null in it when they may make it, under a parent they may change
function making(p, organizationPartyId) {
    const parent = p.parentWorkEffortId ? one(WORK, {workEffortId: String(p.parentWorkEffortId)}) : null
    if (p.rootWorkEffortId || (parent && inProject(parent))) return null
    const home = parent ? householdOf(parent) : households.isHousehold(organizationPartyId) ? String(organizationPartyId) : null
    if ((home || households.mode()) && (chores.isChore(parent) || p.purposeEnumId === chores.PURPOSE))
        return {refusal: "CHORES_ONLY: " + L(chores.ONLY_THERE)}
    if (home && repairs.refusal(p)) return {refusal: repairs.refusal(p)}
    if (home) return {refusal: makingFor(home, parent, p)}
    if (!households.mode() || organizationPartyId || parent?.organizationPartyId) return null
    const others = [p.ownerPartyId, p.assignToPartyId].some(id => id && String(id) !== me())
    return {refusal: others ? "PERMISSION_DENIED: " + L(ONLY_YOURS) : null}
}
function makingFor(home, parent, p) {
    const now = households.mode()
    if (now?.householdPartyId !== home || (parent && !allows(parent)))
        return "PERMISSION_DENIED: " + L("A household's task is made by its people, in their household")
    // a guest is there for what is given to them: more to do under it, and for themself
    if (!households.inside(now) && !(parent && p.assignToPartyId === me()))
        return "PERMISSION_DENIED: " + L("A guest adds only to a task that is given to them")
    if (p.assignToPartyId && !isOfHousehold(home, p.assignToPartyId)) return "PARTY_UNAVAILABLE: " + L(OUTSIDE)
    return null
}
// The rule of a task's row, whatever writes it, after OrganizationScope.js has given it its organization
function guard(row, original) {
    if (!ec.user.userId || !(households.mode() || households.ids().length)) return
    // before its kind is asked, which a write may change too
    if (chores.isChore(row) || (original && chores.isChore(original))) return chores.guard(row, original)
    repairs.guard(row, original)
    if (!isTask(row)) return
    if (original) {
        const joins = !original.organizationPartyId && households.isHousehold(row.organizationPartyId)
        if (joins) denied("AUDIENCE_FIXED", L(FIXED))
        // a household's item taken out of its project is the household's
        const home = householdOf(row)
        if (home && !householdOf(original)) row.ownerPartyId = home
        else if ((original.ownerPartyId || null) !== (row.ownerPartyId || null) && ownerRefusal(original, row.ownerPartyId))
            denied("AUDIENCE_FIXED", L(FIXED))
        return
    }
    const home = householdOf(row)
    if (home) row.ownerPartyId = home
    else if (isPrivate(row) && !row.ownerPartyId) row.ownerPartyId = me()
}
// Who comes from outside to do a repair: a contact that the household shares, named on it and no more (HouseholdRepairs.js CONTRACTOR)
function isCalled(row, {partyId, roleTypeId}) {
    if (roleTypeId !== "Contractor" || !repairs.isRepair(row) || !householdOf(row)) return false
    const party = one("mantle.party.Party", {partyId})
    const {kindsOf} = ec.resource.script("component://mr-mantle/service/mantle/party/HouseholdContacts.js")
    return !!party && party.ownerPartyId === row.organizationPartyId && kindsOf([party]).get(partyId) === "household"
}
// The rule of a person newly on a task, whatever puts them there
function guardParty(part) {
    const {workEffortId, partyId} = part
    if (!ec.user.userId || !households.ids().length) return
    const row = one(WORK, {workEffortId})
    if (isCalled(row, part)) return
    const refusal = ec.context.sharedMap[CARRIED] ? isOutside(row, partyId) && L(OUTSIDE) : partyRefusal(row, partyId)
    if (refusal) denied("PARTY_UNAVAILABLE", refusal)
}
// Runs body, which puts the people of a repeating task on its next one: whoever was on a private one, as a colleague on a task from
// work, is given nothing new
function carrying(body) {
    const shared = ec.context.sharedMap
    const before = shared[CARRIED]
    shared[CARRIED] = true
    try {
        return body()
    } finally {
        shared[CARRIED] = before
    }
}
;({
    householdOf,
    isPrivate,
    allows,
    mayChange,
    isAssigned: assignment,
    mayDelete,
    isOwnUnowned,
    isOutside,
    partyRefusal,
    nameHere,
    seenByText,
    choices,
    ownerRefusal,
    parentRefusal,
    making,
    guard,
    guardParty,
    carrying
})
