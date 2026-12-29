// Help for a child who forgot their password (mr-home plan/design-core-apps.md §4.4; HouseholdServices.xml): an organizer of the
// household that keeps the child's sign-in (HouseholdMember.managesSignIn) has a sign-in code made and hands it over. The code and
// its use are the framework's (org.moqui.impl.UserServices issue#SignInCode, impl/SignInCode.js); whom a household may help is
// said here. A code opens the whole account, so it is refused for one that reaches anything beside households, or whose person is an
// adult in another household, and the organizer is not told what that is: the server's log says it. An open code ends with the
// child's place, with its maker's right to make it, and when the child joins a household as a member (Household.js).
// CC0 plus patent grant.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const {open, memberRow, requireIn, organizers, accountOf, tellWaiting, confirmUser} = ec.resource.script("component://mr-mantle/service/mantle/party/Household.js")
const {closed} = ec.resource.script("component://framework/service/org/moqui/impl/AccountMail.js")
const {yes} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {find, one, rows, ms, denied, uncheckedCall} = lib
const ORGANIZE = "HOUSEHOLD_ACCESS_MANAGE"
const USERS = "org.moqui.impl.UserServices."

// not ended, one that starts later too
const lasting = row => (ms(row.thruDate) ?? Infinity) > ms(ec.user.nowTimestamp)

// What the person is to anybody beside households: an organization they are related to, one that owns their party, a site they
// joined or signed in to (with no userId those they joined)
function businessOf(partyId, userId) {
    const isBusiness = id =>
        !!id &&
        id !== "_NA_" &&
        !households.isHousehold(id) &&
        one("mantle.party.Party", {partyId: id})?.partyTypeEnumId !== "PtyPerson"
    if (isBusiness(one("mantle.party.Party", {partyId})?.ownerPartyId)) return "the owner of their party"
    const related = [
        ["fromPartyId", "toPartyId"],
        ["toPartyId", "fromPartyId"]
    ].some(([own, other]) =>
        rows("mantle.party.PartyRelationship", {[own]: partyId}).some(row => lasting(row) && isBusiness(row[other]))
    )
    if (related) return "a relationship with an organization"
    const joined = rows("mantle.public.PublicSiteParty", {partyId}).some(row => row.statusId !== "PspEnded")
    const signedIn = () => find("moqui.security.public.DelegatedSession", {userId}).condition("siteId", "is-not-null", null).limit(1).list()
    return joined || (userId && signedIn().length) ? "a public site" : null
}
// The account of the child whose sign-in this household keeps, or a refusal
function helped(member) {
    const refuse = why => {
        ec.logger.warn(
            "No sign-in code for household member " + member.householdMemberId + " by user " + ec.user.userId + ": " + why
        )
        denied(
            "SIGN_IN_HELP_UNAVAILABLE",
            "This household cannot make a sign-in code for them. Who runs this server can help them sign in"
        )
    }
    if (member.memberKindEnumId !== "HmkChild") refuse("not a child")
    if (member.managesSignIn !== "Y") refuse("the household did not make their account, or no longer keeps their sign-in")
    const accounts = rows("moqui.security.UserAccount", {partyId: member.partyId}).filter(row => !closed(row))
    if (accounts.length !== 1) refuse(accounts.length + " open accounts")
    const {userId} = accounts[0]
    // held until the code is made: joining a household as a member ends an open code, and holds the account for that
    find("moqui.security.UserAccount", {userId}).forUpdate(true).one()
    // a child or a guest elsewhere is still helped: what those see there is what a household shows to children and guests
    if (rows("mantle.party.HouseholdMember", {partyId: member.partyId, memberKindEnumId: "HmkMember"}).some(lasting))
        refuse("an adult member of another household")
    const group = rows("moqui.security.UserGroupMember", {userId}).find(row => lasting(row) && !households.isHouseholdGroup(row.userGroupId))
    if (group) refuse("the account is in the group " + group.userGroupId)
    const beyond = ec.user.heldBeyond(userId) || businessOf(member.partyId, userId)
    if (beyond) refuse("the account has access beside households: " + beyond)
    return userId
}
// ===== handing it on =====
// The household that keeps a child's sign-in offers that to the child's other households, and an organizer of one of them agrees. Neither is
// told anything of the other but that it is: the child is the child of both.
const OFFER_DAYS = 7
const MEMBER = "mantle.party.HouseholdMember"
const isChild = row => row.memberKindEnumId === "HmkChild"
const childRows = partyId => rows(MEMBER, {partyId, memberKindEnumId: "HmkChild"}).filter(row => lasting(row))
// Whether the offer stands: it was made these days, by who still organizes the household
const offerStands = row =>
    !!row &&
    row.managesSignIn === "Y" &&
    ms(row.signInOfferedDate) > ms(ec.user.nowTimestamp) - OFFER_DAYS * 86400000 &&
    organizers(row.organizationPartyId).includes(row.signInOfferedByUserId)
// What an organizer reads of the help for a child: whether this household gives it, whether the child has another household to hand it to
// (who agreed to that already), whether it is offered, by this household or to it, and whether the child could go by mail without it
function helpOf(member) {
    const isKept = member.managesSignIn === "Y"
    const others = childRows(member.partyId).filter(row => row.householdMemberId !== member.householdMemberId)
    return {
        isKept,
        isElsewhere: isKept && others.length > 0,
        isOffered: isKept && offerStands(member),
        isOfferedHere: !isKept && others.some(offerStands),
        hasEmail: isKept ? !!accountOf(member.partyId)?.emailAddress : null
    }
}
// hand#SignInHelp: the offer, or its end
function handHelp(p) {
    const member = memberOf(p)
    const {householdMemberId, partyId} = member
    if (member.managesSignIn !== "Y" || !isChild(member)) denied("SIGN_IN_HELP_UNAVAILABLE", "Another household helps them sign in")
    if (!yes(p.offer)) {
        uncheckedCall("update#" + MEMBER, {householdMemberId, signInOfferedDate: null, signInOfferedByUserId: null})
        return {}
    }
    const others = childRows(partyId).filter(row => row.householdMemberId !== householdMemberId)
    if (!others.length) denied("NO_OTHER_HOUSEHOLD", "They are in no other household")
    confirmUser()
    uncheckedCall("update#" + MEMBER, {
        householdMemberId,
        signInOfferedDate: ec.user.nowTimestamp,
        signInOfferedByUserId: ec.user.userId
    })
    const memberName = lib.partyName(partyId, {stored: true})
    for (const row of others)
        tellWaiting({organizationPartyId: row.organizationPartyId, householdMemberId: row.householdMemberId, memberName})
    return {}
}
// accept#SignInHelp: from now this household helps the child, and what the other had made for that ends
function acceptHelp(p) {
    const member = memberOf(p)
    const {householdMemberId, partyId} = member
    if (!isChild(member)) denied("SIGN_IN_HELP_UNAVAILABLE", "Only a child is helped to sign in")
    const kept = childRows(partyId).find(row => row.managesSignIn === "Y")
    // held, so that of two who agree at once one is the first
    const keeper = kept ? find(MEMBER, {householdMemberId: kept.householdMemberId}).forUpdate(true).one() : null
    if (!keeper || keeper.householdMemberId === householdMemberId || !lasting(keeper) || !offerStands(keeper))
        denied("OFFER_OVER", "The other household offers that no more")
    confirmUser()
    const ended = {managesSignIn: "N", signInOfferedDate: null, signInOfferedByUserId: null}
    uncheckedCall("update#" + MEMBER, {householdMemberId: keeper.householdMemberId, ...ended})
    uncheckedCall("update#" + MEMBER, {householdMemberId, managesSignIn: "Y"})
    for (const {userId} of rows("moqui.security.UserAccount", {partyId})) uncheckedCall(USERS + "end#SignInCode", {userId})
    return {}
}

// The member an organizer names in their household
function memberOf(p) {
    const {organizationPartyId} = open(p.organizationPartyId)
    requireIn(ORGANIZE, organizationPartyId)
    return memberRow(organizationPartyId, p.householdMemberId)
}

// issue#SignInCode: {username, signInCode, expireDate}, answered this once
function issueCode(p) {
    const userId = helped(memberOf(p))
    confirmUser()
    const {username, signInCode, expireDate} = uncheckedCall(USERS + "issue#SignInCode", {userId})
    return {username, signInCode, expireDate}
}
// end#SignInCode: the code this household made for the child, before its time
function endCode(p) {
    const member = memberOf(p)
    if (member.managesSignIn !== "Y") return {ended: false}
    const accounts = rows("moqui.security.UserAccount", {partyId: member.partyId})
    return {ended: accounts.map(({userId}) => uncheckedCall(USERS + "end#SignInCode", {userId}).ended).includes(true)}
}

;({issueCode, endCode, helpOf, handHelp, acceptHelp, businessOf})
