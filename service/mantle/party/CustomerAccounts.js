// Whether a user account is a customer's and nobody else's: for a user group that makes its members' accounts ones from outside (EXTERNAL_USER), such as the
// visitors of mr-three's village. Its member then has no Assist, record rooms or drives, so it is given to nobody who works here. One rule, the view
// mantle.party.AccountStanding, for the list of accounts to choose from (choices), the refusal of another one (against), and who is a visitor (isCustomer).
// It says nothing of who may ask: the caller has checked that. The reads are with authorization off.
const {find, rows, text, active, toMillis, nowMillis} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const STANDING = "mantle.party.AccountStanding"
const GRANT = "moqui.security.UserGroupPermission"
const MEMBER = "moqui.security.UserGroupMember"
const OUTSIDE = "EXTERNAL_USER"
// what says that an account is of more than a customer, each empty for a customer's
const MORE = ["otherUserGroupId", "workOrganizationPartyId", "householdPartyId", "internalPartyId"]
const verified = userId => ec.resource.script("component://mr-mantle/service/mantle/public/ConfirmedAddress.js").verified(userId)
const words = (template, values) => ec.resource.expand(template, "", values)

// ----- groups -----
const isForCustomers = userGroupId => rows(GRANT, {userGroupId, userPermissionId: "SITE_CUSTOMER"}).some(row => active(row))
const outsideGroupIds = () =>
    new Set(
        rows(GRANT, {userPermissionId: OUTSIDE})
            .filter(row => active(row))
            .map(row => row.userGroupId)
    )
// Now or later: a period that has not ended
const isOpen = ({thruDate}) => (toMillis(thruDate) ?? Infinity) > nowMillis()

// ----- accounts -----
// The accounts to choose from for such a group, by a part of the name, username or address, first by name: enabled, with an address, and with nothing in MORE,
// so those with a person of their own and those without, as the public site makes one only when it is needed.
function choices(term, limit) {
    const factory = ec.entity.conditionFactory
    const either = (...conditions) => factory.makeCondition(conditions, "or")
    return Array.from(
        find(STANDING, Object.fromEntries(MORE.map(name => [name, null])))
            .condition(either(...["username", "userFullName", "emailAddress"].map(name => factory.makeCondition(name, "contains", term).ignoreCase())))
            .condition(either(...[null, "N"].map(value => factory.makeCondition("disabled", "equals", value))))
            .condition(either(...[null, "N"].map(value => factory.makeCondition("displayAccount", "equals", value))))
            .condition(either(factory.makeCondition("terminateDate", "is-null", null), factory.makeCondition("terminateDate", "greater", ec.user.nowTimestamp)))
            .condition("emailAddress", "is-not-null", null)
            .orderBy("userFullName,userId")
            .limit(limit)
            .list(),
        ({userId, username, userFullName}) => ({userId, username, userFullName, isVerified: verified(userId)})
    )
}
// Why an account is given no group for people from outside, in words for who would give it, or null. userGroupId: that group, a place in which says nothing.
function against(userId, userGroupId = null) {
    const standing = rows(STANDING, {userId: text(userId) || "_NA_"})
    const [account] = standing
    if (!account) return null
    const values = {name: account.userFullName || account.username || account.userId}
    if (account.disabled === "Y" || !isOpen({thruDate: account.terminateDate}))
        return words("The account of ${name} is disabled or has ended, so it is given no group for people from outside", values)
    if (account.displayAccount === "Y" || !account.emailAddress)
        return words("The account ${name} is no customer's: it has no address of a person", values)
    if (standing.some(row => row.workOrganizationPartyId || row.householdPartyId || row.internalPartyId))
        return words(
            "${name} works for an organization here, acts for one or is of a household, now or from a later day: a group for people from outside would take their rights here away",
            values
        )
    const other = standing.map(row => row.otherUserGroupId).find(id => id && id !== userGroupId)
    if (!other) return null
    return words(
        "${name} is in the group ${other}, which is not for customers: a group for people from outside would make the account an outside one everywhere. End that membership first",
        {...values, other}
    )
}
// Whether the account is a customer's now, with a verified address. As the rule above, but that work counts from the day it begins; and of an account
// with a party another group says nothing, as its relationships say where the user works.
function isCustomer(userId) {
    const standing = rows(STANDING, {userId: text(userId) || "_NA_"})
    const is = row =>
        row.disabled !== "Y" &&
        !row.householdPartyId &&
        !row.internalPartyId &&
        !(row.workOrganizationPartyId && active({fromDate: row.workFromDate})) &&
        (!!row.partyId || !row.otherUserGroupId)
    return standing.length > 0 && standing.every(is) && verified(userId)
}

// ----- what the access services are asked (AccountGroups.secas.xml) -----
// Who may not make the change at all is refused by the service itself, and told nothing of the account here.
const mayAsk = (...permissions) => permissions.some(id => ec.user.hasPermission(id))
function refuse(reason) {
    if (reason) ec.message.addError(reason)
}
// A new membership of such a group; a change of one, and its end, are always taken.
function checkMembership({userGroupId, userId, userGroupMemberId}) {
    if (!userGroupMemberId && mayAsk("ADMIN_ACCESS_MANAGE") && outsideGroupIds().has(userGroupId)) refuse(against(userId, userGroupId))
}
// The groups proposed for an account at once
function checkProposal({userId, bundleGroupIdList}) {
    const outside = outsideGroupIds()
    const userGroupId = Array.from(bundleGroupIdList || []).find(id => outside.has(id))
    if (userGroupId && mayAsk("ADMIN_ACCESS_MANAGE", "ADMIN_IDENTITY_MANAGE")) refuse(against(userId, userGroupId))
}
// Why EXTERNAL_USER is not granted to a group, or null: each member who has it from no other group would be somebody from outside everywhere at once.
function againstGrant(userGroupId) {
    const outside = outsideGroupIds()
    if (outside.has(userGroupId)) return null
    const members = new Set(rows(MEMBER, {userGroupId}).filter(isOpen).map(row => row.userId))
    if (!members.size) return null
    const from = find(MEMBER).condition("userId", "in", Array.from(members)).condition("userGroupId", "in", Array.from(outside).concat("_NA_")).list()
    for (const row of Array.from(from)) if (active(row)) members.delete(row.userId)
    return members.size
        ? words(
              "The group has ${count} member(s) whose accounts are not from outside, and EXTERNAL_USER would make them so everywhere: no Assist, record rooms or drives. End their memberships first, or give the permission to a group of its own",
              {count: members.size}
          )
        : null
}
// Whether a list of grants (apply#Grants) adds EXTERNAL_USER, by itself or with a whole bundle
const addsOutside = grantList =>
    Array.from(grantList || []).some(
        ({action, userPermissionId, artifactGroupId, bundleGroupId}) =>
            action !== "end" &&
            (userPermissionId
                ? userPermissionId === OUTSIDE
                : !artifactGroupId && rows("moqui.security.CapabilityBundlePermission", {userGroupId: bundleGroupId || "_NA_", userPermissionId: OUTSIDE}).length > 0)
    )
function checkGrants({userGroupId, grantList}) {
    if (mayAsk("ADMIN_ACCESS_MANAGE") && addsOutside(grantList)) refuse(againstGrant(userGroupId))
}
// The same in the preview of the grants, which shows a refusal beside its change
function previewGrants(results, {userGroupId}) {
    const change = Array.from(results.changeList || []).find(({kind, id, action, allowed, noChange}) => kind === "permission" && id === OUTSIDE && action === "add" && allowed && !noChange)
    const reason = change && againstGrant(userGroupId)
    if (!reason) return
    const refusal = {allowed: false, reasonCode: "MEMBERS_NOT_OUTSIDE", reason}
    results.changeList = Array.from(results.changeList, row => (row === change ? {...row, ...refusal} : row))
    // a change is made whole or not at all
    Object.assign(results, refusal, {summary: ec.l10n.localize("Nothing changes")})
}

;({isForCustomers, outsideGroupIds, choices, against, isCustomer, checkMembership, checkProposal, checkGrants, previewGrants})
