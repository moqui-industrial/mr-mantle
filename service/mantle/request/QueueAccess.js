// Visibility of a current support queue. The caller checks the case's organization and the requested operation.
// Assignment allows a case outside the agent's regular queues, except on a restricted queue. The cases left in a queue that has
// ended are their assignee's and the organization's service managers', but in a queue that was restricted its assignee's alone.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
function currentQueues() {
    const seen = new Set()
    return Array.from(
        lib.find("mantle.request.support.ServiceQueue")
            .condition("fromDate", "is-not-null", null)
            .conditionDate("fromDate", "thruDate", ec.user.nowTimestamp)
            .orderBy("-fromDate")
            .list()
    ).filter(row => !seen.has(row.requestCategoryId) && seen.add(row.requestCategoryId))
}

// The queues that have ended and are open to a service manager of their organization: the last row of each, not a restricted one.
function endedQueues() {
    const seen = new Set(currentQueues().map(row => row.requestCategoryId))
    return Array.from(
        lib.find("mantle.request.support.ServiceQueue")
            .condition("fromDate", "is-not-null", null)
            .condition("thruDate", "less-equals", ec.user.nowTimestamp)
            .orderBy("-fromDate")
            .list()
    )
        .filter(row => !seen.has(row.requestCategoryId) && seen.add(row.requestCategoryId))
        .filter(row => row.visibilityEnumId !== "SqvRestricted")
}

// A user's teams can span organizations. A queue may only name a team of its own organization.
function ownsTeam(queue, organizationPartyId) {
    const teamId = queue?.responsibleTeamPartyId
    return !!organizationPartyId && !!teamId &&
        lib.one("mantle.party.Party", {partyId: teamId})?.ownerPartyId === organizationPartyId
}

function visible(queue, team, manager, assigned = false) {
    if (team) return true
    if (queue?.visibilityEnumId === "SqvRestricted") return false
    return assigned || queue?.visibilityEnumId === "SqvOrganization" || (queue?.visibilityEnumId === "SqvTeam" && manager)
}

// Whether the user is now a member of the queue's service team.
// A malformed or cross-organization team reference may not open a restricted queue.
function inTeam(queue, organizationPartyId) {
    const partyId = ec.user.userAccount?.partyId
    return !!partyId && ownsTeam(queue, organizationPartyId) &&
        !!lib.find("mantle.party.PartyRelationship", {
            fromPartyId: partyId, toPartyId: queue.responsibleTeamPartyId, relationshipTypeEnumId: "PrtServiceTeam"
        }).conditionDate("fromDate", "thruDate", ec.user.nowTimestamp).count()
}
// Whether a case of the queue is the user's own work: their team's, or assigned to them where the queue is not restricted. The
// queue being open to the organization and a manager's rights do not count.
const handles = (queue, organizationPartyId, assigned) =>
    inTeam(queue, organizationPartyId) || (assigned && queue?.visibilityEnumId !== "SqvRestricted")

// requestCategoryId: the category of a case, for one whose queue has ended (queue is then empty)
function canWork(queue, organizationPartyId, assigneePartyId = null, requestCategoryId = null) {
    const partyId = ec.user.userAccount?.partyId
    const team = inTeam(queue, organizationPartyId)
    const manager = lib.access.has("SUPPORT_CASE_MANAGE") || lib.access.has("SUPPORT_POLICY_EDIT")
    if (!queue && requestCategoryId && manager && endedQueues().some(row => row.requestCategoryId === requestCategoryId)) return true
    return visible(queue, team, manager, !!partyId && partyId === assigneePartyId)
}
;({currentQueues, endedQueues, ownsTeam, visible, handles, canWork})
