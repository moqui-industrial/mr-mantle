// A household, its people and what each may do there (mr-home plan/design-core-apps.md §3.5, §4; HouseholdServices.xml). The one
// writer of HouseholdProfile, HouseholdMember, HouseholdMemberApp and OrganizationPermission. Every change is asked for in the
// household it is of (Access.js hasIn), whatever page or service calls, and a household or a member the caller is not to know is
// refused as one that does not exist. Each change locks the household's profile first, so that of two at once the second sees what
// the first left: a household keeps an organizer. Rows end with a date and are never deleted. CC0 plus patent grant.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const access = ec.resource.script("component://mr-mantle/service/mantle/Access.js")
const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const {closed} = ec.resource.script("component://framework/service/org/moqui/impl/AccountMail.js")
const {text, yes} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {find, one, rows, active, uncheckedCall, denied} = lib

const PROFILE = "mantle.party.HouseholdProfile"
const MEMBER = "mantle.party.HouseholdMember"
const APP = "mantle.party.HouseholdMemberApp"
const PERMISSION = "mantle.party.OrganizationPermission"
const BUNDLE = "mantle.party.HouseholdBundle"
const INVITATION = "mantle.party.HouseholdInvitation"
const ACCOUNT = "moqui.security.UserAccount"
const [VIEW, MEMBERS, ACCESS, INVITE] = [
    "HOUSEHOLD_VIEW",
    "HOUSEHOLD_MEMBER_MANAGE",
    "HOUSEHOLD_ACCESS_MANAGE",
    "HOUSEHOLD_GUEST_INVITE"
]
const GUEST = "HmkGuest"
const CHILD = "HmkChild"
const now = () => ec.user.nowTimestamp
const me = () => ec.user.userAccount?.partyId || null
// Its other parts, which read this one
const things = () => ec.resource.script("component://mr-mantle/service/mantle/party/HouseholdThings.js")
const settings = () => ec.resource.script("component://mr-mantle/service/mantle/party/HouseholdSettings.js")
const leaving = () => ec.resource.script("component://mr-mantle/service/mantle/party/HouseholdLeaving.js")

// ===== reading =====
const current = (entity, conditions) =>
    Array.from(find(entity, conditions).conditionDate("fromDate", "thruDate", now()).useCache(false).orderByKey().list())
const missing = () => denied("RECORD_UNAVAILABLE", "That is not available")
const accountsOf = partyId => rows(ACCOUNT, {partyId})
// not closed: a lock after failed sign-ins ends by itself, ends no session, and takes nothing from whose account it is
const mayAct = account => !closed(account)
// the one they sign in with: a closed one only where there is no other
function accountOf(partyId) {
    const accounts = accountsOf(partyId)
    return accounts.find(mayAct) || accounts[0] || null
}
// The accounts of a household's current people, but for guests, who organize it: hold its access permission, not closed
function organizers(organizationPartyId) {
    const accounts = households
        .peopleOf(organizationPartyId)
        .map(accountOf)
        .filter(mayAct)
        .map(account => account.userId)
    return access.scopedHolders(accounts, [ACCESS], [], organizationPartyId)
}
function requireIn(permission, organizationPartyId) {
    if (!access.hasIn(permission, organizationPartyId))
        denied("PERMISSION_DENIED", "An organizer of the household does that, or gives you leave to")
}
// Nobody was ever in the household: who runs the server made it and invites its first organizer
const isNew = organizationPartyId => !rows(MEMBER, {organizationPartyId}).length
// The household for a change, its profile locked: one the user is in now, and not closed. forFirst: also one nobody was ever in, for
// who runs the server.
function open(organizationPartyId, forFirst = false) {
    const id = text(organizationPartyId)
    if (!id || !households.isHousehold(id)) missing()
    if (!households.membershipOf(id, me()) && !(forFirst && access.serverAdmin() && isNew(id))) missing()
    const profile = find(PROFILE, {organizationPartyId: id}).forUpdate(true).one()
    if (!profile) missing()
    if (profile.closedDate) householdClosed()
    return profile
}
const householdClosed = () => denied("HOUSEHOLD_CLOSED", "This household is closed and can only be read")
// A current member's row of the household
function memberRow(organizationPartyId, householdMemberId) {
    const row = text(householdMemberId) ? one(MEMBER, {householdMemberId: text(householdMemberId)}) : null
    if (!row || row.organizationPartyId !== organizationPartyId || !active(row)) missing()
    return row
}

// ===== bundles =====
const bundleOf = householdBundleId => (householdBundleId ? one(BUNDLE, {householdBundleId}) : null)
// A starting bundle for a person of a kind
function startingBundle(householdBundleId, memberKindEnumId) {
    const bundle = bundleOf(text(householdBundleId))
    if (!bundle || bundle.isExtra === "Y" || bundle.memberKindEnumId !== memberKindEnumId)
        denied("BUNDLE_UNAVAILABLE", "Choose what they start with")
    return bundle
}
const listed = (kind, householdBundleId) =>
    householdBundleId ? rows("mantle.party.HouseholdBundle" + kind, {householdBundleId}) : []
// The permissions (or apps) that a person of a bundle starts with, and those an organizer may add: of that bundle, and for a
// permission of the extra bundles of their kind (who looks after the money)
function choices(kind, field, bundle) {
    const own = listed(kind, bundle?.householdBundleId)
    const extra = bundle ? rows(BUNDLE, {memberKindEnumId: bundle.memberKindEnumId, isExtra: "Y"}) : []
    const extras = extra.flatMap(row => listed(kind, row.householdBundleId)).map(row => row[field])
    return {
        starts: own.filter(row => row.isOptional !== "Y").map(row => row[field]),
        optional: own.filter(row => row.isOptional === "Y").map(row => row[field]),
        extras
    }
}
const mayHave = ({starts, optional, extras}, id) => starts.includes(id) || optional.includes(id) || extras.includes(id)
// Whether a person of a bundle may have an app, or a permission: what an organizer added stays with a change of kind only then
function allows(householdBundleId) {
    const bundle = bundleOf(householdBundleId)
    const [apps, permissions] = [choices("App", "appKey", bundle), choices("Permission", "userPermissionId", bundle)]
    return {app: appKey => mayHave(apps, appKey), permission: userPermissionId => mayHave(permissions, userPermissionId)}
}
// The permissions whose giving asks for a recent sign-in: an organizer's, and those of the extra bundles (the money)
const asksWho = (householdBundleId, userPermissionId) =>
    userPermissionId === ACCESS || choices("Permission", "userPermissionId", bundleOf(householdBundleId)).extras.includes(userPermissionId)
const sealed = () => new Set(Array.from(UserSecurityChecks.sealedPermissions() || []))
// Who gives something: the user, or as an invitation is accepted who invited, whose rights then are read from the records
const user = () => ({userId: ec.user.userId, partyId: me()})
const holdsIn = (permission, organizationPartyId, {userId}) =>
    userId === ec.user.userId
        ? access.hasIn(permission, organizationPartyId)
        : access.heldIn([userId], permission, organizationPartyId).length > 0
// Whether somebody may give a permission in the household: one they hold; who organizes it also one that their own bundle starts with, which they
// may turn on for themself, so that a household from before the permission goes on inviting; or one of an extra bundle (the money) that
// nobody holds, whose holder an organizer names. Themself only as the first there ever was, or as the household's only adult: with
// another adult there, an organizer does not get to the money by ending who looks after it.
function mayGive(organizationPartyId, userPermissionId, self, giver = user()) {
    if (holdsIn(userPermissionId, organizationPartyId, giver)) return true
    const mine = households.membershipOf(organizationPartyId, giver.partyId)
    const own = choices("Permission", "userPermissionId", bundleOf(mine?.householdBundleId))
    const isExtra = own.extras.includes(userPermissionId)
    const isTheirs = self || (!isExtra && holdsIn(ACCESS, organizationPartyId, giver))
    if (isTheirs && own.starts.includes(userPermissionId)) return true
    if (!isExtra) return false
    const granted = {organizationPartyId, userPermissionId}
    if (current(PERMISSION, granted).length) return false
    if (!self || !rows(PERMISSION, granted).length) return true
    const adults = current(MEMBER, {organizationPartyId, memberKindEnumId: "HmkMember"})
    return adults.length === 1 && adults[0].partyId === giver.partyId
}
function requireGive(organizationPartyId, userPermissionIds, self = false) {
    if (userPermissionIds.some(id => !mayGive(organizationPartyId, id, self)))
        denied("PERMISSION_DENIED", "Only a person who may do that themselves gives it to another")
}
// Whether somebody adds people of a kind: a guest also with the permission for guests alone
const addsPeople = (organizationPartyId, memberKindEnumId, giver = user()) =>
    holdsIn(MEMBERS, organizationPartyId, giver) ||
    (memberKindEnumId === GUEST && holdsIn(INVITE, organizationPartyId, giver))
const requireAdds = (organizationPartyId, memberKindEnumId) =>
    addsPeople(organizationPartyId, memberKindEnumId) || requireIn(MEMBERS, organizationPartyId)
// The same of who invited, as the invitation is accepted, or of the user: whether they may give a place of the kind with these
// permissions now. Nobody in the household yet, who runs the server gives the place of its first organizer, and nothing else.
function mayPlace(organizationPartyId, memberKindEnumId, userPermissionIds, giver = user()) {
    if (isNew(organizationPartyId)) {
        const runsServer =
            giver.userId === ec.user.userId
                ? access.serverAdmin()
                : rows("moqui.security.UserGroupMember", {userId: giver.userId, userGroupId: "ADMIN"}).some(row => active(row))
        return runsServer && memberKindEnumId === "HmkMember" && userPermissionIds.includes(ACCESS)
    }
    return (
        !!households.membershipOf(organizationPartyId, giver.partyId) &&
        addsPeople(organizationPartyId, memberKindEnumId, giver) &&
        userPermissionIds.every(id => mayGive(organizationPartyId, id, false, giver))
    )
}
// Asks who the user is again, when they said so longer ago than a moment
function confirmUser() {
    const out = ec.service.sync().name("org.moqui.sso.RecentAuthServices.require#RecentAuth").call()
    if (out?.recent !== true) throw lib.errorsError()
}
// Making an organizer, or one who looks after the money, does
function confirmGive({householdBundleId}, userPermissionIds) {
    if (userPermissionIds.some(id => asksWho(householdBundleId, id))) confirmUser()
}

// ===== writing =====
// The services have checked the user's right in the household; the page's organization filters are a business's or another's.
const make = (entity, values) => uncheckedCall("create#" + entity, values)
const change = (entity, values) => uncheckedCall("update#" + entity, values)
// Give an account of a member a permission in the household; the row keeps whose account it was.
function grant({organizationPartyId, partyId}, userId, userPermissionId, householdBundleId = null) {
    if (current(PERMISSION, {organizationPartyId, userId, userPermissionId}).length) return
    make(PERMISSION, {
        organizationPartyId,
        userId,
        partyId,
        userPermissionId,
        householdBundleId,
        fromDate: now(),
        grantedByUserId: ec.user.userId
    })
}
// withAccount: the account goes to another person, and nothing is taken from this one. A row that ended so already keeps its end and is
// taken from the person now (waiting).
function endGrant(row, withAccount = false) {
    const {organizationPermissionId} = row
    const ended = {organizationPermissionId, endedByUserId: ec.user.userId, endedWithAccount: withAccount ? "Y" : "N"}
    if (!active(row)) return change(PERMISSION, ended)
    change(PERMISSION, {...ended, thruDate: now()})
    if (row.userPermissionId !== ACCESS) return
    // who organizes no more helps no child sign in: the codes they made here end too
    for (const child of current(MEMBER, {organizationPartyId: row.organizationPartyId, managesSignIn: "Y"}))
        endSignInCodes(child.partyId, row.userId)
}
// The open sign-in codes of a person's accounts, or those that one user made (HouseholdSignIn.js)
function endSignInCodes(partyId, issuedByUserId = null) {
    for (const {userId} of accountsOf(partyId))
        uncheckedCall("org.moqui.impl.UserServices.end#SignInCode", {userId, issuedByUserId})
}
const endApp = row => change(APP, {householdMemberAppId: row.householdMemberAppId, thruDate: now()})
// The rows of what the person of a member has had there since they came in, by any account
const hadBy = ({organizationPartyId, partyId, fromDate}) =>
    rows(PERMISSION, {organizationPartyId, partyId}).filter(row => lib.ms(row.fromDate) >= lib.ms(fromDate))
// Of those, what the person has: one row of each permission, the last one, which is open or ended only as the account became another's
function kept(had) {
    const never = sealed()
    // one that is open, else the one that ended last, one that was taken before one that was not
    const until = row => (active(row) ? Infinity : lib.ms(row.thruDate))
    const stays = row => active(row) || row.endedWithAccount === "Y"
    const last = new Map()
    for (const row of had.sort((a, b) => until(b) - until(a) || stays(a) - stays(b)))
        if (!last.has(row.userPermissionId)) last.set(row.userPermissionId, row)
    return Array.from(last.values()).filter(row => stays(row) && !never.has(row.userPermissionId))
}
// What a person may do is each of their accounts', a closed one's too: it may be opened again, and one made after it takes over what
// it has (followPerson). While they have no account it is what the next one gets, which an organizer sees and takes as any other.
function grantsOf(member) {
    const {organizationPartyId, partyId} = member
    const accounts = accountsOf(partyId)
    if (!accounts.length) return kept(hadBy(member))
    return accounts.flatMap(({userId}) => current(PERMISSION, {organizationPartyId, userId}))
}
const appsOf = householdMemberId => current(APP, {householdMemberId})

// The household as one target of the shares there are (a drive, a file, a calendar, a contact book, a place): a group of the accounts
// of its members and children, that holds no permission and no grant. Its description names no household: administrators
// of the server list groups.
function audienceGroup(organizationPartyId) {
    const kept = one(PROFILE, {organizationPartyId})?.audienceUserGroupId
    if (kept) return kept
    const {userGroupId} = make("moqui.security.UserGroup", {
        description: "People of a household",
        groupTypeEnumId: "UgtHousehold"
    })
    change(PROFILE, {organizationPartyId, audienceUserGroupId: userGroupId})
    return userGroupId
}
const seats = (userGroupId, userId) => current("moqui.security.UserGroupMember", {userGroupId, userId})
function takeSeat(member, userId) {
    if (member.memberKindEnumId === GUEST) return
    const userGroupId = audienceGroup(member.organizationPartyId)
    if (!seats(userGroupId, userId).length)
        make("moqui.security.UserGroupMember", {userGroupId, userId, fromDate: now(), byHousehold: "Y"})
}
function leaveSeats(organizationPartyId, userIds) {
    if (!userIds.length) return
    const userGroupId = audienceGroup(organizationPartyId)
    for (const row of userIds.flatMap(userId => seats(userGroupId, userId)))
        change("moqui.security.UserGroupMember", {userGroupMemberId: row.userGroupMemberId, thruDate: now()})
    things().leave(organizationPartyId, userIds)
}
const leaveSeat = (organizationPartyId, partyId) =>
    leaveSeats(
        organizationPartyId,
        accountsOf(partyId).map(row => row.userId)
    )

// What a bundle starts a person with: {apps: [{appKey, isAdjustment}], permissions: [{userPermissionId, householdBundleId}]}
function startsWith(householdBundleId) {
    const bundle = bundleOf(householdBundleId)
    const never = sealed()
    return {
        apps: choices("App", "appKey", bundle).starts.map(appKey => ({appKey, isAdjustment: "N"})),
        permissions: choices("Permission", "userPermissionId", bundle)
            .starts.filter(id => !never.has(id))
            .map(userPermissionId => ({userPermissionId, householdBundleId}))
    }
}
// What a person who is here has, and what their first account gets: the apps that are on, and the permissions that wait for it, else
// those of the bundle
function comesWith(member) {
    const had = hadBy(member)
    const {permissions} = startsWith(member.householdBundleId)
    return {apps: appsOf(member.householdMemberId), permissions: had.length ? kept(had) : permissions}
}
// An account of a member starts with its seat in the audience group and the permissions
function startAccount(member, userId, permissions = startsWith(member.householdBundleId).permissions) {
    takeSeat(member, userId)
    for (const row of permissions) grant(member, userId, row.userPermissionId, row.householdBundleId)
}
// What a member starts with, of their bundle or as given: the apps, and the permissions once they have an account. What they have
// already stays.
function start(member, given = startsWith(member.householdBundleId)) {
    const on = appsOf(member.householdMemberId).map(row => row.appKey)
    for (const {appKey, isAdjustment} of given.apps)
        if (!on.includes(appKey)) make(APP, {householdMemberId: member.householdMemberId, appKey, fromDate: now(), isAdjustment})
    for (const {userId} of accountsOf(member.partyId)) startAccount(member, userId, given.permissions)
}
// An account of a person who is in the household already, one that is theirs again too: its seat, and what the person has there, each
// with its bundle or as an organizer gave it. That is what an account of theirs has now, a closed one's too, and what ended only as
// their account became another's. What was taken from the person does not come back with it, and what somebody else had by the account
// does not come along. Where the person has had nothing there by an account, it starts as one of theirs would have.
function followPerson(member, userId) {
    startAccount(member, userId, comesWith(member).permissions)
}
// An account became a person's or another's, whoever wrote it (entity/Households.eecas.xml): what it had by the person before ends in
// their households, and in the households the person is in now it has what the person has. The apps are the person's. In a merge of
// two parties it stays the same person's, and mergeParties brings the accounts in step once all have moved.
function accountChanged({userId, partyId, formerPartyId}) {
    if (partyId && formerPartyId && one("mantle.party.Party", {partyId: formerPartyId})?.mergedToPartyId === partyId) return
    if (formerPartyId)
        for (const organizationPartyId of new Set(rows(MEMBER, {partyId: formerPartyId}).map(row => row.organizationPartyId))) {
            for (const row of current(PERMISSION, {organizationPartyId, userId})) endGrant(row, true)
            leaveSeats(organizationPartyId, [userId])
        }
    if (!partyId) return
    for (const member of current(MEMBER, {partyId})) {
        followPerson(member, userId)
        things().settle(member.organizationPartyId)
    }
}
// A seat in a household's audience group that somebody ended by hand while the person is in the household: it is had by being there
function seatChanged({userGroupId, userId}) {
    const profile = rows(PROFILE, {audienceUserGroupId: userGroupId})[0]
    const partyId = profile && find(ACCOUNT, {userId}).useCache(false).one()?.partyId
    const member = partyId && households.membershipOf(profile.organizationPartyId, partyId)
    if (member) takeSeat(member, userId)
}

// ===== two parties that are one person (DuplicateServices merge#Parties) =====
// Refuses the merge of two who both have a place in one household: which of the two stays is an organizer's to say. Whoever may not
// know of it reads what is said to one who may not merge them.
function checkMerge(toPartyId, fromPartyId, told) {
    const homes = partyId =>
        rows(MEMBER, {partyId})
            .filter(row => (lib.ms(row.thruDate) ?? Infinity) > lib.ms(now()))
            .map(row => row.organizationPartyId)
    const theirs = homes(fromPartyId)
    if (!homes(toPartyId).some(id => theirs.includes(id))) return
    if (!told) denied("PERMISSION_DENIED", "You may not merge these parties")
    denied("HOUSEHOLD_PLACE_CONFLICT", "Both have a place in one household: an organizer ends one of them there first")
}
// Every place of the merged party in a household, the ended ones too, and what it was chosen to read become the kept one's as they are,
// with their apps. Called before the accounts and relationships move; the function answered, called after, gives each account
// of the person what the person has.
function mergeParties(toPartyId, fromPartyId) {
    const places = rows(MEMBER, {partyId: fromPartyId})
    // as every change of a household holds it, in one order
    for (const organizationPartyId of Array.from(new Set(places.map(row => row.organizationPartyId))).sort())
        find(PROFILE, {organizationPartyId}).forUpdate(true).one()
    for (const {householdMemberId} of places) change(MEMBER, {householdMemberId, partyId: toPartyId})
    for (const {organizationPermissionId} of rows(PERMISSION, {partyId: fromPartyId}))
        change(PERMISSION, {organizationPermissionId, partyId: toPartyId})
    const waiting = ["HinvWaiting", "HinvConfirming"]
    for (const {householdInvitationId} of rows(INVITATION, {partyId: fromPartyId}).filter(row => waiting.includes(row.statusId)))
        change(INVITATION, {householdInvitationId, partyId: toPartyId})
    ec.resource.script("component://mr-mantle/service/mantle/party/Audience.js").mergeChosen(toPartyId, fromPartyId)
    ec.resource.script("component://mr-mantle/service/mantle/work/WorkHelp.js").mergeParties(toPartyId, fromPartyId)
    return () => {
        // two children with a sign-in kept by two households: one keeps it, as join has it
        const keeps = current(MEMBER, {partyId: toPartyId, managesSignIn: "Y"})
        for (const {householdMemberId} of keeps.slice(1)) change(MEMBER, {householdMemberId, managesSignIn: "N"})
        for (const member of current(MEMBER, {partyId: toPartyId})) {
            // the account of an adult in any household is nobody else's to open
            if (member.memberKindEnumId === "HmkMember") endSignInCodes(toPartyId)
            for (const {userId} of accountsOf(toPartyId)) followPerson(member, userId)
            things().settle(member.organizationPartyId)
        }
    }
}
// The relationship by which Mantle's filters, calendars and reach read that a member or child belongs to the household
function relate(organizationPartyId, partyId) {
    const conditions = {fromPartyId: partyId, toPartyId: organizationPartyId, relationshipTypeEnumId: "PrtMember"}
    const row = current("mantle.party.PartyRelationship", conditions)[0]
    if (row) return row.partyRelationshipId
    return make("mantle.party.PartyRelationship", {...conditions, toRoleTypeId: "OrgInternal", fromDate: now()})
        .partyRelationshipId
}
function endRelation(partyRelationshipId) {
    const row = partyRelationshipId ? one("mantle.party.PartyRelationship", {partyRelationshipId}) : null
    if (row && active(row)) change("mantle.party.PartyRelationship", {partyRelationshipId, thruDate: now()})
}
// The household that keeps a person's sign-in, or null
const keeperOf = partyId => current(MEMBER, {partyId, managesSignIn: "Y"})[0]?.organizationPartyId || null
// A person in the household from now: the row, the relationship, what their bundle starts them with. The caller has checked who may
// add them and that they agreed (a new person, oneself, or an accepted invitation). managesSignIn: this household made the account
// of the child and helps them sign in, as one household at a time does (HouseholdSignIn.js). given: what they start with in place of
// the bundle's.
function join({organizationPartyId, partyId, memberKindEnumId, householdBundleId, managesSignIn, given}) {
    if (households.membershipOf(organizationPartyId, partyId)) denied("ALREADY_MEMBER", "They are in this household already")
    const helps = managesSignIn && memberKindEnumId === CHILD && !keeperOf(partyId)
    const {householdMemberId} = make(MEMBER, {
        organizationPartyId,
        partyId,
        memberKindEnumId,
        householdBundleId,
        partyRelationshipId: memberKindEnumId === GUEST ? null : relate(organizationPartyId, partyId),
        managesSignIn: helps ? "Y" : "N",
        fromDate: now()
    })
    const member = one(MEMBER, {householdMemberId})
    // the account of an adult in any household is nobody else's to open, whoever helped them as a child
    if (memberKindEnumId === "HmkMember") endSignInCodes(partyId)
    start(member, given)
    things().settle(organizationPartyId)
    return member
}
// The first organizer is in: the household's things are made as them, once this is committed (HouseholdThings.js). Again with a later
// organizer while one is missing.
function startThings(organizationPartyId, userId) {
    if (one(PROFILE, {organizationPartyId}).setUpDate || !organizers(organizationPartyId).includes(userId)) return
    ec.service
        .special()
        .name("mantle.party.HouseholdServices.start#SharedThings")
        .parameters({organizationPartyId, userId})
        .runOnCommit()
}

// ===== an accepted invitation (HouseholdInvitations.js, which has checked it) =====
// A child who was here without a sign-in has the account that an invitation of this household made
function keepSignIn({householdMemberId, partyId, memberKindEnumId}) {
    if (memberKindEnumId === CHILD && !keeperOf(partyId)) change(MEMBER, {householdMemberId, managesSignIn: "Y"})
}
// Somebody who has an account of their own takes the place that was made for them without one: they are one person. They have what
// waited there, and are chosen for what was shared with it. The person made for the place is out of use, and stays where a record names it.
function takePlace(member, toPartyId) {
    const {organizationPartyId, partyId, memberKindEnumId, householdBundleId} = member
    const given = comesWith(member)
    finish(member, null)
    endRelation(member.partyRelationshipId)
    const next = join({organizationPartyId, partyId: toPartyId, memberKindEnumId, householdBundleId, given})
    ec.resource.script("component://mr-mantle/service/mantle/party/Audience.js").mergeChosen(toPartyId, partyId, organizationPartyId)
    leaving().handTasks(organizationPartyId, partyId, toPartyId)
    const help = ec.resource.script("component://mr-mantle/service/mantle/work/WorkHelp.js")
    help.mergeParties(toPartyId, partyId, organizationPartyId)
    const party = one("mantle.party.Party", {partyId})
    if (party.ownerPartyId === organizationPartyId && !current(MEMBER, {partyId}).length)
        change("mantle.party.Party", {partyId, disabled: "Y"})
    return next
}
// What an account has in the household from an invitation was given by who invited, not by who accepted it
function givenBy(organizationPartyId, userId, inviterUserId) {
    for (const {organizationPermissionId} of current(PERMISSION, {organizationPartyId, userId}))
        change(PERMISSION, {organizationPermissionId, grantedByUserId: inviterUserId})
}

// ===== notices, in the application and as each person's own settings for them say =====
const placeOf = ({organizationPartyId, householdMemberId}) => ({
    organizationPartyId,
    householdMemberId,
    householdName: lib.partyName(organizationPartyId, {stored: true})
})
function send(topic, userIds, message, title = null) {
    const to = Array.from(new Set(userIds)).filter(Boolean)
    if (!to.length) return
    const notice = ec.makeNotificationMessage().topic(topic).userIds(to).message(message)
    if (title) notice.title(title)
    notice.send()
}
// Every change of what a person may use or do is told to them, by the name of who made it. Their own change is not told. The page has
// what it was; the notice does not say, as others may see it on a screen. Of one whose place ended it says why: they have no
// page of the household to read it on. A title says more, where the person is to know what it means (mr-home ChildAccount.js); more: what else
// it names.
function tell(member, endReason = null, title = null, more = {}) {
    if (member.partyId === me()) return
    const userIds = accountsOf(member.partyId).filter(mayAct).map(row => row.userId)
    const changedByName = lib.partyName(me(), {stored: true}) || ec.user.username
    const message = {...placeOf(member), changedByName, endReason, ...more}
    send(
        "HouseholdAccessChanged",
        userIds,
        message,
        endReason ? "${changedByName} ended your place in ${householdName}: ${endReason} (What you shared with one person by name stays until you end it)" : title
    )
}
// Somebody accepted an invitation and is in: told to who invited them and to the organizers
function tellJoined(member, inviterUserId) {
    const own = accountsOf(member.partyId).map(row => row.userId)
    const inviter = inviterUserId && mayAct(one(ACCOUNT, {userId: inviterUserId})) ? [inviterUserId] : []
    const userIds = organizers(member.organizationPartyId).concat(inviter)
    const memberName = lib.partyName(member.partyId, {stored: true})
    send(
        "HouseholdJoined",
        userIds.filter(id => !own.includes(id)),
        {...placeOf(member), memberName}
    )
}
// Whom the household trusts was changed: told to its other organizers. The page of its settings has which
function tellTrust(organizationPartyId) {
    const changedByName = lib.partyName(me(), {stored: true}) || ec.user.username
    send(
        "HouseholdAccessChanged",
        organizers(organizationPartyId).filter(userId => userId !== ec.user.userId),
        {...placeOf({organizationPartyId, householdMemberId: null}), changedByName},
        "${changedByName} changed which households ${householdName} trusts"
    )
}
// Whom the children write to first was changed: told to its other organizers, as whom it trusts is
function tellWriting(organizationPartyId) {
    const changedByName = lib.partyName(me(), {stored: true}) || ec.user.username
    send(
        "HouseholdAccessChanged",
        organizers(organizationPartyId).filter(userId => userId !== ec.user.userId),
        {...placeOf({organizationPartyId, householdMemberId: null}), changedByName},
        "${changedByName} changed whom the children of ${householdName} write to first"
    )
}
// Something waits for an answer of a household's organizers: a child it helps to sign in is invited elsewhere, or another household offers
// it that help (householdMemberId, whose page has the answer)
function tellWaiting({organizationPartyId, householdMemberId = null, memberName, otherName = null}) {
    send(
        "HouseholdInvitation",
        organizers(organizationPartyId),
        {...placeOf({organizationPartyId, householdMemberId}), memberName, otherName},
        householdMemberId && "You are asked to help ${memberName} sign in from now on"
    )
}
// A child asks somebody of a household that theirs trusts to be a guest (TrustedGuests.js): told to that person, whose own page of households has it (isAsked)
function tellAsked(organizationPartyId, userId, memberName) {
    send(
        "HouseholdInvitation",
        [userId],
        {...placeOf({organizationPartyId, householdMemberId: null}), memberName, otherName: null, isAsked: true},
        "${memberName} asks you to be a guest of ${householdName}: say whether you agree"
    )
}

// ===== the services =====
// create#Household: by who runs the server, who may organize it themself or invite who does
function createHousehold(p) {
    if (!access.serverAdmin()) denied("PERMISSION_DENIED", "The server's administrator sets up a household")
    const organizationName = text(p.householdName)
    if (!organizationName) denied("NAME_REQUIRED", "Name the household")
    const organize = yes(p.organizeSelf)
    if (organize && !me()) denied("NO_PERSON", "This account has no person to organize the household")
    const bundle = organize ? startingBundle(p.householdBundleId, "HmkMember") : null
    const starts = organize ? choices("Permission", "userPermissionId", bundle).starts : []
    if (organize && !starts.includes(ACCESS)) denied("BUNDLE_UNAVAILABLE", "The first person of a household is an organizer")
    if (organize) confirmGive(bundle, starts)
    const {partyId} = make("mantle.party.Party", {partyTypeEnumId: "PtyOrganization"})
    change("mantle.party.Party", {partyId, ownerPartyId: partyId})
    make("mantle.party.Organization", {partyId, organizationName})
    for (const roleTypeId of ["OrgInternal", "OrgHousehold"]) make("mantle.party.PartyRole", {partyId, roleTypeId})
    make(PROFILE, {organizationPartyId: partyId})
    const given = ["timeZone", "locale", "unitSystemEnumId"].filter(name => text(p[name]))
    settings().writeSettings(partyId, Object.fromEntries(given.map(name => [name, p[name]])))
    const member = organize
        ? join({
              organizationPartyId: partyId,
              partyId: me(),
              memberKindEnumId: "HmkMember",
              householdBundleId: bundle.householdBundleId
          })
        : null
    if (member) startThings(partyId, ec.user.userId)
    return {organizationPartyId: partyId, householdMemberId: member?.householdMemberId || null}
}

// The household's own: with no owner every business of the server would find a child by name
function newPerson(organizationPartyId, firstName, lastName) {
    const {partyId} = make("mantle.party.Party", {partyTypeEnumId: "PtyPerson", ownerPartyId: organizationPartyId})
    make("mantle.party.Person", {partyId, firstName, lastName})
    return partyId
}
// add#Member: a new person with no sign-in yet. Someone the server knows already comes in by an invitation they accept.
function addMember(p) {
    const {organizationPartyId} = open(p.organizationPartyId)
    const memberKindEnumId = text(p.memberKindEnumId)
    if (!["HmkMember", CHILD, GUEST].includes(memberKindEnumId))
        denied("KIND_REQUIRED", "Say whether they are a member, a child or a guest")
    requireAdds(organizationPartyId, memberKindEnumId)
    const bundle = startingBundle(p.householdBundleId, memberKindEnumId)
    const starts = choices("Permission", "userPermissionId", bundle).starts
    requireGive(organizationPartyId, starts)
    confirmGive(bundle, starts)
    const firstName = text(p.firstName)
    if (!firstName) denied("NAME_REQUIRED", "Give their name")
    const partyId = newPerson(organizationPartyId, firstName, text(p.lastName))
    const member = join({organizationPartyId, partyId, memberKindEnumId, householdBundleId: bundle.householdBundleId})
    return {householdMemberId: member.householdMemberId, partyId}
}
// rename#Member: the name of a person with no account, whom the household owns; who has one changes their own
function renameMember(p) {
    const {organizationPartyId} = open(p.organizationPartyId)
    const {partyId, memberKindEnumId} = memberRow(organizationPartyId, p.householdMemberId)
    requireAdds(organizationPartyId, memberKindEnumId)
    if (accountsOf(partyId).length || one("mantle.party.Party", {partyId})?.ownerPartyId !== organizationPartyId)
        denied("NAME_IS_THEIRS", "They change their own name")
    const firstName = text(p.firstName)
    if (!firstName) denied("NAME_REQUIRED", "Give their name")
    change("mantle.party.Person", {partyId, firstName, lastName: text(p.lastName)})
    return {}
}

// Refuses a change that leaves the household with nobody who may organize it
function keepOrganizer(organizationPartyId, before) {
    if (before.length && !organizers(organizationPartyId).length) lastOrganizer()
}
const lastOrganizer = () => denied("LAST_ORGANIZER", "Make someone else an organizer first: a household always has one")
function finish(member, endReason) {
    for (const row of appsOf(member.householdMemberId)) endApp(row)
    for (const row of grantsOf(member)) endGrant(row)
    change(MEMBER, {
        householdMemberId: member.householdMemberId,
        thruDate: now(),
        endReason,
        endedByUserId: ec.user.userId,
        managesSignIn: "N"
    })
}
// Who is no child of the household any more is not helped by it to sign in: with managesSignIn a code that is open ends
function endSignInHelp(member) {
    if (member.managesSignIn === "Y") endSignInCodes(member.partyId)
}

// change#MemberKind: a child to a member, a member to an organizer or back. The old row ends and a new one starts with its bundle;
// what an organizer had added or turned on stays where the new bundle allows it.
function changeKind(p) {
    const {organizationPartyId} = open(p.organizationPartyId)
    const member = memberRow(organizationPartyId, p.householdMemberId)
    const memberKindEnumId = text(p.memberKindEnumId) || member.memberKindEnumId
    const bundle = startingBundle(p.householdBundleId, memberKindEnumId)
    if (bundle.householdBundleId === member.householdBundleId) return {householdMemberId: member.householdMemberId}
    requireIn(ACCESS, organizationPartyId)
    const permissions = choices("Permission", "userPermissionId", bundle)
    const held = grantsOf(member)
    const added = permissions.starts.filter(id => !held.some(row => row.userPermissionId === id))
    requireGive(organizationPartyId, added, member.partyId === me())
    confirmGive(bundle, added)
    const before = organizers(organizationPartyId)
    const keptGrants = held
        .filter(row => !row.householdBundleId && mayHave(permissions, row.userPermissionId))
        .map(row => row.userPermissionId)
    const apps = choices("App", "appKey", bundle)
    const keptApps = appsOf(member.householdMemberId)
        .filter(row => row.isAdjustment === "Y" && mayHave(apps, row.appKey))
        .map(row => row.appKey)
    finish(member, null)
    if (memberKindEnumId !== CHILD) endSignInHelp(member)
    if (memberKindEnumId === GUEST) {
        endRelation(member.partyRelationshipId)
        leaveSeat(organizationPartyId, member.partyId)
        // asked as one who lives here, by an owner that may not ask a guest
        leaving().endQuestions(organizationPartyId, member.partyId)
    }
    const next = join({
        organizationPartyId,
        partyId: member.partyId,
        memberKindEnumId,
        householdBundleId: bundle.householdBundleId,
        managesSignIn: member.managesSignIn === "Y"
    })
    if (member.managesSignIn === "Y" && memberKindEnumId !== CHILD) leaving().passSignIn(member, memberKindEnumId === "HmkMember")
    for (const {userId} of accountsOf(member.partyId)) for (const id of keptGrants) grant(next, userId, id)
    const on = appsOf(next.householdMemberId).map(row => row.appKey)
    for (const appKey of keptApps)
        if (!on.includes(appKey))
            make(APP, {householdMemberId: next.householdMemberId, appKey, fromDate: now(), isAdjustment: "Y"})
    // what they let the others see is their own, and stays as they had it
    const {showsBirthday, showsContact} = member
    if (showsBirthday || showsContact) change(MEMBER, {householdMemberId: next.householdMemberId, showsBirthday, showsContact})
    keepOrganizer(organizationPartyId, before)
    things().settle(organizationPartyId)
    tell(next)
    return {householdMemberId: next.householdMemberId}
}

const childStays = () => denied("PERMISSION_DENIED", "An organizer ends a child's place in the household")
// What end#Member refuses somebody who leaves by themself, for an application that asks before it copies anything of theirs. Answers their row
function checkLeave(organizationPartyId) {
    const member = ownRow(organizationPartyId)
    if (one(PROFILE, {organizationPartyId})?.closedDate) householdClosed()
    if (member.memberKindEnumId === CHILD) childStays()
    const own = accountsOf(member.partyId).map(row => row.userId)
    const organizing = organizers(organizationPartyId)
    if (organizing.length && organizing.every(userId => own.includes(userId))) lastOrganizer()
    return member
}
// end#Member: oneself, or an organizer another. A child is ended by an organizer.
function endMember(p) {
    const {organizationPartyId} = open(p.organizationPartyId)
    const member = memberRow(organizationPartyId, p.householdMemberId)
    const self = member.partyId === me()
    const before = organizers(organizationPartyId)
    const endReason = text(p.endReason)
    if (self && member.memberKindEnumId === CHILD) childStays()
    if (!self) {
        // also one whose account is closed or another's for a time
        const organizes = grantsOf(member).some(row => row.userPermissionId === ACCESS)
        requireIn(organizes ? ACCESS : MEMBERS, organizationPartyId)
        if (!endReason) denied("REASON_REQUIRED", "Say why: they are shown the reason")
    }
    endPlace(member, endReason, () => {
        // the rest of the request of who left is HOME's with no household, and so is the work that waits for its commit
        if (self && access.household() === organizationPartyId) access.enterHousehold(null)
    })
    keepOrganizer(organizationPartyId, before)
    tell(member, endReason)
    return {}
}
// All that ends with a place: the row, the apps and permissions, and what the person and the household had of each other. left() is called
// once the place itself is over
function endPlace(member, endReason, left = () => {}) {
    const {organizationPartyId, partyId} = member
    finish(member, endReason)
    left()
    endSignInHelp(member)
    if (member.managesSignIn === "Y") leaving().passSignIn(member)
    endRelation(member.partyRelationshipId)
    leaveSeat(organizationPartyId, partyId)
    things().endSharedBy(
        organizationPartyId,
        partyId,
        accountsOf(partyId).map(row => row.userId),
        member.memberKindEnumId === GUEST
    )
    ec.resource.script("component://mr-mantle/service/mantle/party/Audience.js").endChosen(organizationPartyId, partyId)
    leaving().unassign(organizationPartyId, partyId)
    leaving().endQuestions(organizationPartyId, partyId)
}
// The place of a guest that ends by itself, which nobody says of another
function endGuest(member) {
    endPlace(member, null)
    if (ec.message.hasError()) throw lib.errorsError()
    const place = placeOf(member)
    const userIds = accountsOf(member.partyId)
        .filter(mayAct)
        .map(row => row.userId)
    const message = {...place, changedByName: place.householdName, endReason: null}
    send("HouseholdAccessChanged", userIds, message, "Your time as a guest of ${householdName} is over")
}
// end#PastGuests, a job: the places of guests whose last day is over (untilDate) end as when an organizer ends them. One that fails is
// logged and keeps no other. Out: endedCount
function endPastGuests() {
    const isPast = ec.entity.conditionFactory.makeCondition("untilDate", "less-equals", now())
    const due = Array.from(
        find(MEMBER, {memberKindEnumId: GUEST}).condition(isPast).conditionDate("fromDate", "thruDate", now()).list()
    )
    let endedCount = 0
    for (const {householdMemberId, organizationPartyId} of due) {
        ec.message.pushErrors()
        try {
            ec.transaction.runRequireNew(null, "Error ending the place of a guest", () => {
                find(PROFILE, {organizationPartyId}).forUpdate(true).one()
                const member = one(MEMBER, {householdMemberId})
                if (!active(member)) return
                endGuest(member)
                endedCount++
            })
        } catch (error) {
            const place = householdMemberId + " in household " + organizationPartyId
            ec.logger.error("The place of guest " + place + " did not end: " + (error?.message || error))
        } finally {
            ec.message.clearErrors()
            ec.message.popErrors()
        }
    }
    return {endedCount}
}

// The last day (yyyy-MM-dd) of a guest whose place or invitation has an end, in the household's time zone, or null
function lastDayOf({untilDate, organizationPartyId}) {
    const zones = ec.resource.script("component://mr-mantle/service/mantle/party/TimeZones.js")
    return untilDate ? zones.dayIn(lib.ms(untilDate) - 1, zones.organizationZone(organizationPartyId)) : null
}

// The changes asked for, [{<field>, on}], each once, those that change something: has(id, on) says how it is now
function asked(list, field, has) {
    const wanted = new Map(Array.from(list || [], item => [text(item[field]), yes(item.on)]).filter(([id]) => id))
    const ids = on =>
        Array.from(wanted.entries())
            .filter(([id, value]) => value === on && has(id, on) !== on)
            .map(([id]) => id)
    return {on: ids(true), off: ids(false)}
}
// store#MemberPermissions: an organizer gives or takes single capabilities, beside the bundle. One's own only by giving it up, or
// back to what one's bundle has.
function storePermissions(p) {
    const {organizationPartyId} = open(p.organizationPartyId)
    const member = memberRow(organizationPartyId, p.householdMemberId)
    const self = member.partyId === me()
    const held = grantsOf(member)
    const accounts = accountsOf(member.partyId)
    // on once each of their accounts has it, off once none has; without an account, by what waits for the next one
    const changes = asked(p.permissionList, "userPermissionId", (id, on) => {
        const by = held.filter(row => row.userPermissionId === id).map(row => row.userId)
        return by.length > 0 && (!on || accounts.every(({userId}) => by.includes(userId)))
    })
    if (!changes.on.length && !changes.off.length) return {}
    if (changes.on.length || !self) requireIn(ACCESS, organizationPartyId)
    const bundle = bundleOf(member.householdBundleId)
    const permissions = choices("Permission", "userPermissionId", bundle)
    const never = sealed()
    if (changes.on.length && !accounts.length) denied("NO_ACCOUNT", "Give them a sign-in first")
    if (changes.on.some(id => never.has(id) || !mayHave(permissions, id)))
        denied("PERMISSION_UNAVAILABLE", "That is not given to a person of this kind")
    requireGive(organizationPartyId, changes.on, self)
    if (!self && changes.off.some(id => permissions.extras.includes(id) && !access.hasIn(id, organizationPartyId)))
        denied("PERMISSION_DENIED", "Only a person who may do that themselves takes it from another")
    if (self && changes.on.some(id => permissions.optional.includes(id)))
        denied("PERMISSION_DENIED", "Another organizer gives you more than you started with")
    confirmGive(bundle, changes.on)
    const before = organizers(organizationPartyId)
    for (const id of changes.on)
        for (const {userId} of accounts)
            grant(member, userId, id, permissions.starts.includes(id) ? member.householdBundleId : null)
    for (const row of held) if (changes.off.includes(row.userPermissionId)) endGrant(row)
    keepOrganizer(organizationPartyId, before)
    things().settle(organizationPartyId)
    if (!yes(p.callerTells)) tell(member)
    return {}
}
// store#MemberApps: an organizer turns apps on or off for a person; what the app keeps stays. For oneself one that the bundle does not
// start with is another organizer's to turn on, as a permission is, while there is another.
function storeApps(p) {
    const {organizationPartyId} = open(p.organizationPartyId)
    const member = memberRow(organizationPartyId, p.householdMemberId)
    const on = appsOf(member.householdMemberId)
    const changes = asked(p.appList, "appKey", key => on.some(row => row.appKey === key))
    if (!changes.on.length && !changes.off.length) return {}
    requireIn(ACCESS, organizationPartyId)
    const apps = choices("App", "appKey", bundleOf(member.householdBundleId))
    if (changes.on.some(key => !mayHave(apps, key))) denied("APP_UNAVAILABLE", "That app is not for a person of this kind")
    const beyond = changes.on.some(key => !apps.starts.includes(key))
    if (member.partyId === me() && beyond && organizers(organizationPartyId).length > 1)
        denied("PERMISSION_DENIED", "Another organizer gives you more than you started with")
    for (const appKey of changes.on)
        make(APP, {
            householdMemberId: member.householdMemberId,
            appKey,
            fromDate: now(),
            isAdjustment: apps.starts.includes(appKey) ? "N" : "Y"
        })
    for (const row of on) if (changes.off.includes(row.appKey)) endApp(row)
    tell(member)
    return {}
}

// find#Members and get#Member: who is here, for those who see the household's people. Never what a person keeps private, nor when
// or where they signed in.
function shown(member, organizing) {
    const account = accountOf(member.partyId)
    return {
        ...lib.pick(member, [
            "householdMemberId",
            "organizationPartyId",
            "partyId",
            "memberKindEnumId",
            "householdBundleId",
            "managesSignIn",
            "fromDate"
        ]),
        untilDay: lastDayOf(member),
        // a guest whom a child asked in, who stays as long as the household trusts theirs
        isByTrust: !!member.trustedPartyId,
        name: lib.partyName(member.partyId),
        isOrganizer: !!account && organizing.includes(account.userId),
        hasAccount: !!account,
        isSelf: member.partyId === me()
    }
}
function reading(organizationPartyId) {
    const id = text(organizationPartyId)
    const mine = id && households.isHousehold(id) ? households.membershipOf(id, me()) : null
    if (!mine) missing()
    return {id, mine}
}
// The user's own place there
function ownRow(organizationPartyId) {
    const row = households.membershipOf(organizationPartyId, me())
    if (!row) missing()
    return row
}
// Who invited each guest, by the guest's party
function invitersOf(organizationPartyId) {
    const accepted = rows(INVITATION, {organizationPartyId, memberKindEnumId: GUEST, statusId: "HinvAccepted"})
    const inviters = {}
    for (const row of accepted.sort((a, b) => lib.ms(a.acceptedDate) - lib.ms(b.acceptedDate))) {
        const inviter = one(ACCOUNT, {userId: row.inviterUserId})
        inviters[row.partyId] = inviter?.partyId ? lib.partyName(inviter.partyId, {stored: true}) : null
    }
    return inviters
}
function findMembers(p) {
    const {id} = reading(p.organizationPartyId)
    requireIn(VIEW, id)
    const organizing = organizers(id)
    const members = current(MEMBER, {organizationPartyId: id})
    const inviters = members.some(row => row.memberKindEnumId === GUEST) ? invitersOf(id) : {}
    return {
        memberList: members
            .map(row => ({
                ...shown(row, organizing),
                invitedByName: (row.memberKindEnumId === GUEST && inviters[row.partyId]) || null
            }))
            .sort((a, b) => a.name.localeCompare(b.name))
    }
}
// One person, with what they let the others see of them, and with their apps and capabilities for an organizer and for themself. Of a
// child an organizer also reads what there is of the help to sign in (HouseholdSignIn.js).
function getMember(p) {
    const {id, mine} = reading(p.organizationPartyId)
    const member = text(p.householdMemberId) ? memberRow(id, p.householdMemberId) : mine
    const self = member.partyId === me()
    if (!self) requireIn(VIEW, id)
    const out = {
        member: shown(member, organizers(id)),
        about: settings().aboutOf(member, self),
        appList: [],
        permissionList: [],
        signInHelp: null
    }
    const organizes = access.hasIn(ACCESS, id)
    if (!self && !organizes) return out
    if (organizes && member.memberKindEnumId === CHILD)
        out.signInHelp = ec.resource.script("component://mr-mantle/service/mantle/party/HouseholdSignIn.js").helpOf(member)
    const bundle = bundleOf(member.householdBundleId)
    const state = (kind, field, ids) => {
        const {starts, optional, extras} = choices(kind, field, bundle)
        return Array.from(new Set(starts.concat(optional, extras, ids))).map(key => ({
            [field]: key,
            on: ids.includes(key),
            fromBundle: starts.includes(key)
        }))
    }
    out.appList = state(
        "App",
        "appKey",
        appsOf(member.householdMemberId).map(row => row.appKey)
    )
    out.permissionList = state(
        "Permission",
        "userPermissionId",
        grantsOf(member).map(row => row.userPermissionId)
    )
    return out
}

;({
    createHousehold,
    addMember,
    renameMember,
    changeKind,
    checkLeave,
    endMember,
    endPastGuests,
    lastDayOf,
    storePermissions,
    storeApps,
    findMembers,
    getMember,
    join,
    start,
    accountChanged,
    seatChanged,
    checkMerge,
    mergeParties,
    organizers,
    open,
    isNew,
    reading,
    memberRow,
    ownRow,
    requireIn,
    startThings,
    tell,
    tellTrust,
    tellWriting,
    tellJoined,
    tellWaiting,
    tellAsked,
    endGuest,
    // of one account of a person, closed or not (HouseholdSignIn.js)
    accountOf,
    // for the invitations (HouseholdInvitations.js)
    missing,
    current,
    make,
    change,
    mayAct,
    accountsOf,
    startingBundle,
    startsWith,
    comesWith,
    allows,
    asksWho,
    requireAdds,
    requireGive,
    mayPlace,
    confirmUser,
    newPerson,
    keeperOf,
    keepSignIn,
    takePlace,
    givenBy
})
