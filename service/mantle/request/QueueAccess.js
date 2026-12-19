// Visibility of a current support queue. The caller checks the case's organization and the requested operation.
// Assignment allows a case outside the agent's regular queues, except on a restricted queue.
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

// A malformed or cross-organization team reference may not open a restricted queue.
function canWork(queue, organizationPartyId, assigneePartyId = null) {
    const partyId = ec.user.userAccount?.partyId
    const teamId = queue?.responsibleTeamPartyId
    const team = !!partyId && ownsTeam(queue, organizationPartyId) &&
        !!lib.find("mantle.party.PartyRelationship", {
            fromPartyId: partyId, toPartyId: teamId, relationshipTypeEnumId: "PrtServiceTeam"
        }).conditionDate("fromDate", "thruDate", ec.user.nowTimestamp).count()
    const manager = lib.access.has("SUPPORT_CASE_MANAGE") || lib.access.has("SUPPORT_POLICY_EDIT")
    return visible(queue, team, manager, !!partyId && partyId === assigneePartyId)
}
;({currentQueues, ownsTeam, visible, canWork})
