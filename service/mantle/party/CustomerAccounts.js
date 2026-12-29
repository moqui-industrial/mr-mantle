// Whether a user account is a customer's and nobody else's: for a user group that makes its members' accounts ones from outside (EXTERNAL_USER), such as the
// visitors of mr-three's village. Its member then has no Assist, record rooms or drives, so it is given to nobody who works here. One rule, the view
// mantle.party.AccountStanding, for the list of accounts to choose from (choices), the refusal of another one (against), and who is a visitor (isCustomer).
// It stands where a membership or the permission is written, whatever writes it (AccountGroups.eecas.xml). The reads are with authorization off.
const {find, rows, text, active, toMillis, nowMillis} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {refused} = ec.resource.script("component://framework/service/org/moqui/Refusals.js")
const STANDING = "mantle.party.AccountStanding"
const GRANT = "moqui.security.UserGroupPermission"
const MEMBER = "moqui.security.UserGroupMember"
const OUTSIDE = "EXTERNAL_USER"
// what says that an account is of more than a customer, each empty for a customer's
const MORE = ["otherUserGroupId", "workOrganizationPartyId", "householdPartyId", "internalPartyId"]
const verified = userId => ec.resource.script("component://mr-mantle/service/mantle/public/ConfirmedAddress.js").verified(userId)
const words = (template, values) => ec.resource.expand(template, "", values)

// ----- groups -----
const holds = (userGroupId, userPermissionId) => rows(GRANT, {userGroupId, userPermissionId}).some(row => active(row))
const isForCustomers = userGroupId => holds(userGroupId, "SITE_CUSTOMER")
// Now or later: a period that has not ended
const isOpen = ({thruDate}) => (toMillis(thruDate) ?? Infinity) > nowMillis()
// The groups for people from outside: those that make somebody one now, or (counts: isOpen), for who may be put into one, those that will on a later day too
const outsideGroupIds = (counts = active) =>
    new Set(
        rows(GRANT, {userPermissionId: OUTSIDE})
            .filter(row => counts(row))
            .map(row => row.userGroupId)
    )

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
// The rows of accounts in the view, by account
function standings(userIds) {
    const byUser = new Map()
    if (userIds.length)
        for (const row of Array.from(find(STANDING).condition("userId", "in", userIds).list())) byUser.set(row.userId, [...(byUser.get(row.userId) || []), row])
    return byUser
}
// Those of the accounts that are from outside now, by a membership of a group in outside
const fromOutside = (userIds, outside) =>
    new Set(
        userIds.length && outside.size
            ? Array.from(find(MEMBER).condition("userId", "in", userIds).condition("userGroupId", "in", Array.from(outside)).list())
                  .filter(row => active(row))
                  .map(row => row.userId)
            : []
    )
const isShut = ({disabled, terminateDate}) => disabled === "Y" || !isOpen({thruDate: terminateDate})
// Why an account with these rows is given no group for people from outside, in words for who would give it, or null. userGroupId: that group, a place in which
// says nothing. Who is from outside already has nothing more to lose by a household or another group, so only work is asked of them.
function reasonAgainst(standing, userGroupId, isOutside) {
    const [account] = standing
    const values = {name: account.userFullName || account.username || account.userId}
    if (isShut(account))
        return words("The account of ${name} is disabled, has ended, or its address is not verified yet, so it is given no group for people from outside", values)
    if (account.displayAccount === "Y") return words("The account ${name} is a display's and no customer's", values)
    if (standing.some(row => row.workOrganizationPartyId || row.internalPartyId || (row.householdPartyId && !isOutside)))
        return words(
            "${name} works for an organization here, acts for one or is of a household, now or from a later day: a group for people from outside would take their rights here away",
            values
        )
    const other = !isOutside && standing.map(row => row.otherUserGroupId).find(id => id && id !== userGroupId)
    if (!other) return null
    return words(
        "${name} is in the group ${other}, which is not for customers: a group for people from outside would make the account an outside one everywhere. End that membership first",
        {...values, other}
    )
}
function against(userId, userGroupId = null) {
    const id = text(userId)
    const standing = id && standings([id]).get(id)
    return standing ? reasonAgainst(standing, userGroupId, fromOutside([id], outsideGroupIds()).has(id)) : null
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

// ----- where a membership or the permission is written (AccountGroups.eecas.xml) -----
const tells = () => ec.user.hasPermission("ADMIN_ACCESS_MANAGE") || ec.user.hasPermission("ADMIN_IDENTITY_MANAGE")
// A single sign-on, whose provider names the group: they lose what a group from outside closes, and not their way in. Nobody is signed in then, but where
// somebody confirms who they are, or signs in again.
const isSignOn = () => !ec.user.userId || Array.from(ec.artifactExecution.getStackArray() || []).some(({name}) => name === "org.moqui.sso.AuthServices.handle#Callback")
// The value a write leaves in a field
const after = (value, original, name) => (original && !value.isFieldGiven(name) ? original[name] : value[name])
// Whether a write begins a period: a new row, or one that had ended and goes on. A change of one that goes on, and its end, are always taken.
const begins = (value, original) => isOpen({thruDate: after(value, original, "thruDate")}) && !(original && isOpen(original))
// Before a membership is written. That of a household (byHousehold) is a rule of its own: its guests are from outside by their place in it.
function checkMember(value, original) {
    const [userGroupId, userId] = ["userGroupId", "userId"].map(name => after(value, original, name))
    const isOther = original && (original.userGroupId !== userGroupId || original.userId !== userId)
    if (after(value, original, "byHousehold") === "Y" || !(begins(value, original) || isOther) || !outsideGroupIds(isOpen).has(userGroupId)) return
    const reason = against(userId, userGroupId)
    if (!reason) return
    if (isSignOn()) return ec.logger.warn("User " + userId + " is given the group " + userGroupId + " by a sign-on, or with nobody signed in: " + reason)
    throw refused(tells() ? reason : ec.l10n.localize("This account is given no group for people from outside. Who manages access can say why"))
}
// Before Admin gives a membership (AccountGroups.secas.xml): the same reason as a message, as an error thrown at the row has "Error: " before it once for each
// script that it goes through. The row is held to the rule with it and without. Who may not give the group has the service's own answer.
function tellMember({userGroupId, userId}) {
    if (!ec.user.hasPermission("ADMIN_ACCESS_MANAGE") || !outsideGroupIds(isOpen).has(userGroupId) || rows(MEMBER, {userGroupId, userId}).some(isOpen)) return
    if (!ec.service.sync().name("org.moqui.admin.AccessServices.check#GrantProposal").parameters({bundleGroupIdList: [userGroupId]}).call()?.allowed) return
    const reason = against(userId, userGroupId)
    if (reason) ec.message.addError(reason)
}
// Before a permission of a group is written
function checkPermission(value, original) {
    if (after(value, original, "userPermissionId") !== OUTSIDE || !begins(value, original)) return
    const reason = againstGrant(after(value, original, "userGroupId"))
    if (reason) throw refused(reason)
}
// Why EXTERNAL_USER is not granted to a group, or null: a member who is no customer, and has it from no other group, would be somebody from outside everywhere
// at once. An account that is disabled or has ended is of nobody who loses anything. Of an account without a party nothing but its groups says who it is of, so a
// group that is marked neither for customers nor for clients makes it one of ours.
function againstGrant(userGroupId) {
    const outside = outsideGroupIds()
    const members = Array.from(new Set(rows(MEMBER, {userGroupId}).filter(isOpen).map(row => row.userId)))
    const already = fromOutside(members, outside)
    const isMarked = isForCustomers(userGroupId) || holds(userGroupId, "PROJECT_CLIENT")
    const count = Array.from(standings(members.filter(id => !already.has(id))).values()).filter(
        standing => !isShut(standing[0]) && ((!isMarked && !standing[0].partyId) || reasonAgainst(standing, userGroupId, false))
    ).length
    return count
        ? words(
              "The group has ${count} member(s) who work here or are no customers, and EXTERNAL_USER would make their accounts outside ones everywhere: no Assist, record rooms or drives. End their memberships first, or give the permission to a group of its own",
              {count}
          )
        : null
}
// Why a group is not given with what makes somebody one of ours (a hire, an invitation, a new account of staff or of a display), or null
function againstStaff(userGroupIds) {
    const outside = outsideGroupIds(isOpen)
    const userGroupId = Array.from(userGroupIds || []).find(id => outside.has(id))
    return userGroupId ? words("${userGroupId} is a group for people from outside, and is given to nobody who works here", {userGroupId}) : null
}

// ----- who is from outside and comes to work here -----
// Tells who hires or invites them, or gives them a group of ours, that they stay from outside: the memberships are not ended by it, as it may be no right of
// theirs. Nothing to the person themselves, who accepts an invitation.
function tellStillOutside(userIds) {
    const outside = outsideGroupIds()
    for (const userId of userIds.filter(id => id && ec.user.userId && id !== ec.user.userId)) {
        const held = rows(MEMBER, {userId}).filter(row => active(row) && row.byHousehold !== "Y" && outside.has(row.userGroupId))
        if (!held.length) continue
        const [account] = rows("moqui.security.UserAccount", {userId})
        const message = words(
            "The account of ${name} is in ${groups}, for people from outside, and stays an outside one: no Assist, record rooms or drives. An administrator ends that membership in Admin, Access, Groups",
            {name: account?.userFullName || account?.username || userId, groups: held.map(row => row.userGroupId).join(", ")}
        )
        if (!String(ec.message.messagesString || "").includes(message)) ec.message.addMessage(message, "warning")
    }
}
// After a relationship by which somebody works for or acts for an organization of ours is made
const WORK = ["PrtAgent", "PrtEmployee", "PrtMember", "PrtRepresentative"]
function hired({relationshipTypeEnumId, fromPartyId, toPartyId, thruDate}) {
    if (!WORK.includes(relationshipTypeEnumId) || !fromPartyId || !isOpen({thruDate})) return
    const accounts = rows("moqui.security.UserAccount", {partyId: fromPartyId})
    if (accounts.length && rows("mantle.party.PartyRole", {partyId: toPartyId, roleTypeId: "OrgInternal"}).length) tellStillOutside(accounts.map(row => row.userId))
}
// After a membership is made: of a group that is neither for customers nor from outside
function joined({userGroupId, userId, thruDate, byHousehold}) {
    if (byHousehold === "Y" || userGroupId === "ALL_USERS" || !isOpen({thruDate})) return
    if (!outsideGroupIds(isOpen).has(userGroupId) && !isForCustomers(userGroupId)) tellStillOutside([userId])
}

// In the preview of a group's grants (AccountGroups.secas.xml), which shows a refusal beside its change
function previewGrants(results, {userGroupId}) {
    const change = Array.from(results.changeList || []).find(({kind, id, action, allowed, noChange}) => kind === "permission" && id === OUTSIDE && action === "add" && allowed && !noChange)
    const reason = change && againstGrant(userGroupId)
    if (!reason) return
    const answer = {allowed: false, reasonCode: "MEMBERS_NOT_OUTSIDE", reason}
    results.changeList = Array.from(results.changeList, row => (row === change ? {...row, ...answer} : row))
    // a change is made whole or not at all
    Object.assign(results, answer, {summary: ec.l10n.localize("Nothing changes")})
}

;({isForCustomers, isOpen, outsideGroupIds, choices, against, isCustomer, againstStaff, tellStillOutside, checkMember, tellMember, checkPermission, hired, joined, previewGrants})
