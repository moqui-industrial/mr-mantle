// Who may decide a step of an accounting kind of approval (the hook operations approvers and mayDecide of
// mantle.approval.ApprovalServices.define#Kind; plans/archive/Data-Model-Review.md M5): as accounting reads its users, not by the
// organization's staff alone. The approvers of a step are the users of the organization: those whose party is an agent,
// employee or member of it or of the organization it rolls up to (as get#PartyInternalOrgIds reads a user's organizations). A user not
// listed may still decide it when they are an administrator (ADMIN) or hold accounting administrator access, or work for the
// organization (mayDecide), so the notices and the inbox do not go to every all-organizations holder. The engine keeps of
// them those with an enabled account holding the kind's permission who are not self, a contributor or separated. A rule
// naming a user, a group, a person, a manager or a department head is left to the engine's own route (null).
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {find, rows} = lib

const RELATIONSHIP = "mantle.party.PartyRelationship"
const ACCOUNT = "moqui.security.UserAccount"
const WORKS_FOR = ["PrtAgent", "PrtEmployee", "PrtMember"]
const unique = values => Array.from(new Set(values))
const {text} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")

// Whether a step is one this module answers: the kind's default step or a rule of the permission's holders.
const answers = p => p.isDefault === true || p.isDefault === "true" || text(p.approverRoleEnumId) === "AprPermission"

// The organizations whose users are the organization's: itself and those it rolls up to.
function organizationsOf(organizationPartyId) {
    const parents = rows(RELATIONSHIP, {relationshipTypeEnumId: "PrtOrgRollup", fromPartyId: organizationPartyId})
        .filter(row => lib.active(row))
        .map(row => row.toPartyId)
    return unique([organizationPartyId].concat(parents).filter(Boolean))
}
// A household has no approvals: its members are nobody's accounting staff, whatever they may do in a business.
const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
// The users of the organization: the enabled accounts of the parties who work for it now.
function usersOf(organizationPartyId) {
    if (!organizationPartyId || households.isHousehold(organizationPartyId)) return []
    const partyIds = unique(
        Array.from(
            find(RELATIONSHIP)
                .condition("relationshipTypeEnumId", "in", WORKS_FOR)
                .condition("toPartyId", "in", organizationsOf(organizationPartyId))
                .list()
        )
            .filter(row => lib.active(row))
            .map(row => row.fromPartyId)
    )
    if (!partyIds.length) return []
    const now = lib.ms(ec.user.nowTimestamp)
    return Array.from(find(ACCOUNT).condition("partyId", "in", partyIds).list())
        .filter(row => row.disabled !== "Y" && (lib.ms(row.terminateDate) ?? Infinity) > now)
        .map(row => row.userId)
}
// Whether a user may decide a step of the organization they were not listed for: an administrator, a holder of
// accounting administrator access, or a user of the organization.
function mayDecide(userId, organizationPartyId) {
    if (!userId || !organizationPartyId || households.isHousehold(organizationPartyId)) return false
    if (access().areaAdminFor(userId, "ACCOUNTING")) return true
    return worksFor(userId, organizationPartyId)
}
// Whether the user's party works for the organization now (as usersOf reads it), in two reads: the account, its relationships.
function worksFor(userId, organizationPartyId) {
    const account = rows(ACCOUNT, {userId})[0]
    if (!account?.partyId || account.disabled === "Y") return false
    return Array.from(
        find(RELATIONSHIP)
            .condition("relationshipTypeEnumId", "in", WORKS_FOR)
            .condition("fromPartyId", account.partyId)
            .condition("toPartyId", "in", organizationsOf(organizationPartyId))
            .list()
    ).some(row => lib.active(row))
}
const access = () => ec.resource.script("component://mr-mantle/service/mantle/product/ProductAccess.js")
// The users among userIds who hold the kind's permissions as accounting reads a user's (ProductAccess.has: an administrator holds
// every one, a project client none), for the hook operation holdsPermission.
function holdsPermission(p) {
    return {
        heldUserIds: access().heldBy(
            Array.from(p.userIds || []),
            Array.from(p.permissionIds || []),
            Array.from(p.requiredPermissionIds || [])
        )
    }
}
// The answer of an accounting kind's hook to approvers, mayDecide or holdsPermission (define#Kind).
function answer(p) {
    if (p.hookOperation === "holdsPermission") return holdsPermission(p)
    if (!answers(p)) return p.hookOperation === "mayDecide" ? {mayDecide: false} : {candidateUserIds: null}
    if (p.hookOperation === "mayDecide") return {mayDecide: mayDecide(text(p.userId), text(p.organizationPartyId))}
    return {candidateUserIds: usersOf(text(p.organizationPartyId))}
}

;({answer, mayDecide, usersOf, holdsPermission})
