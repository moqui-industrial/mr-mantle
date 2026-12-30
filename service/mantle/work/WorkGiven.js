// The parts in events and tasks (WorkEffortParty) that do not reach whom they are for, where households are: one that somebody gave by name who is kept from
// them, or whose things are (party/HouseholdReach.js apartFrom). Who gave it is who put them on it, and of one from before that was kept its owner. Asked as
// the work is read, so a part comes back with a trust. Work of a business is as it always was. CC0 plus patent grant.
const {find, rowsIn, unique} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const WORK = "mantle.work.effort.WorkEffort"
const PARTY = "mantle.work.effort.WorkEffortParty"
const FIELDS = "workEffortPartyId,workEffortId,addedByUserId"

// The parts of a person that do not reach them, rows; workEffortId: of one work effort alone
function partsApart(partyId, workEffortId = null) {
    if (!partyId || !households.ids().length) return []
    const {apartFrom} = ec.resource.script("component://mr-mantle/service/mantle/party/HouseholdReach.js")
    const givers = Array.from(apartFrom(partyId))
    if (!givers.length) return []
    const is = ec.entity.conditionFactory
    const userIds = rowsIn("moqui.security.UserAccount", "partyId", givers).map(account => account.userId)
    const none = is.makeCondition("addedByUserId", "is-null", null)
    const giver = userIds.length ? is.makeCondition([none, is.makeCondition("addedByUserId", "in", userIds)], "or") : none
    const parts = Array.from(
        find(PARTY, {partyId, ...(workEffortId ? {workEffortId} : {})})
            .condition(giver)
            .conditionDate("fromDate", "thruDate", ec.user.nowTimestamp)
            .selectField(FIELDS)
            .list()
    )
    const works = new Map(
        rowsIn(WORK, "workEffortId", unique(parts.map(part => part.workEffortId))).map(work => [work.workEffortId, work])
    )
    const isHomes = ({organizationPartyId}) => !organizationPartyId || households.isHousehold(organizationPartyId)
    return parts.filter(({workEffortId: id, addedByUserId}) => {
        const work = works.get(id)
        return !!work && isHomes(work) && work.ownerPartyId !== partyId && (!!addedByUserId || givers.includes(work.ownerPartyId))
    })
}
// The same as a condition map of WorkEffortParty, or none
function without(partyId) {
    const parts = partsApart(partyId).map(part => part.workEffortPartyId)
    return parts.length ? [{workEffortPartyId: parts, _comp: "not-in"}] : []
}
// Of accounts (ids) that a notice of a work effort is for, those who are not on it by such a part alone
function toldOf(workEffortId, userIds) {
    const ids = Array.from(userIds || [])
    if (!ids.length || !households.ids().length) return ids
    const partyOf = new Map(rowsIn("moqui.security.UserAccount", "userId", ids).map(account => [account.userId, account.partyId]))
    return ids.filter(id => !isApart(workEffortId, partyOf.get(id)))
}
function isApart(workEffortId, partyId) {
    const parts = partsApart(partyId, workEffortId)
    if (!parts.length) return false
    const all = find(PARTY, {partyId, workEffortId}).conditionDate("fromDate", "thruDate", ec.user.nowTimestamp).list()
    return Array.from(all).every(row => parts.some(part => part.workEffortPartyId === row.workEffortPartyId))
}
// Somebody (the user) puts a person on work who is on it already: they are on it by the user from now where they had nothing of it
function takeOver(workEffortId, partyId) {
    const {reaches} = ec.resource.script("component://mr-mantle/service/mantle/party/HouseholdReach.js")
    if (!ec.user.userId || !households.ids().length || !reaches(partyId)) return
    for (const {workEffortPartyId} of partsApart(partyId, workEffortId))
        ec.service
            .sync()
            .name("update#" + PARTY)
            .parameters({workEffortPartyId, addedByUserId: ec.user.userId})
            .disableAuthz()
            .call()
}

;({partsApart, without, toldOf, isApart, takeOver})
