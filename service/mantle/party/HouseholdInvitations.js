// Invitations to a household (mr-home plan/design-core-apps.md §4.3, §12.3; HouseholdInvitationServices.xml). Who adds people to
// a household invites them: a new person, or one who is there already and cannot sign in yet. The link is a token's
// (InvitationTokens.js), mailed by the outbound ledger or shown with its QR code to who invites, and lasts seven days, a child's
// one. Every invitation, new link and showing asks who the user is again.
//
// Its holder reads who invites them, where, as what and with which apps and permissions, and accepts with the account they are signed
// in with, or makes one: the invitation is the leave to make that one account. Whether the inviter may still give all of it is
// asked again then, from the records. A link that was used, ended, ran out, was replaced or never was reads the same, and so does one
// whose inviter may not give it any more. One for a person who is there is for the place they had as it was made: when they left,
// are of another kind or bundle now, or have an account since, it is over, and they are invited again. Nothing here says, to who is
// not signed in or to who invited, that a person has an account on this server.
//
// The sign-in of a child is kept by one household. Its organizer agrees before the child is in another one: until then the
// invitation is HinvConfirming.
//
// One that a child made by sharing something with a person of a household that is trusted (trustedPartyId, TrustedGuests.js) has no link: that person answers it.
//
// A guest is invited to things of who invites (HouseholdInvited.js), which are theirs once they are in, and until a day where one is given.
//
// Who runs the server invites the first organizer of a household that nobody was ever in, and after that nobody.
// Each change locks the household's profile and then the invitation, so of two at once the second sees what the first left.
// CC0 plus patent grant.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const access = ec.resource.script("component://mr-mantle/service/mantle/Access.js")
const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const household = ec.resource.script("component://mr-mantle/service/mantle/party/Household.js")
const invited = ec.resource.script("component://mr-mantle/service/mantle/party/HouseholdInvited.js")
const tokens = ec.resource.script("component://mr-mantle/service/mantle/party/InvitationTokens.js")
const zones = ec.resource.script("component://mr-mantle/service/mantle/party/TimeZones.js")
const {isAddress} = ec.resource.script("component://framework/service/org/moqui/impl/AccountMail.js")
const {text, unique, yes: truthy, refusal} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const trustedGuests = () => ec.resource.script("component://mr-mantle/service/mantle/party/TrustedGuests.js")
const {find, one, rows, ms, active, uncheckedCall, denied} = lib
const {make, change, missing} = household

const INVITATION = "mantle.party.HouseholdInvitation"
const PROFILE = "mantle.party.HouseholdProfile"
const MEMBER = "mantle.party.HouseholdMember"
const ACCOUNT = "moqui.security.UserAccount"
const TEMPLATE = "MANTLE_HOME_INVITATION"
const SOURCE = "MdsrcHouseholdInvitation"
const CHILD = "HmkChild"
const GUEST = "HmkGuest"
const [MEMBERS, ACCESS, INVITE] = ["HOUSEHOLD_MEMBER_MANAGE", "HOUSEHOLD_ACCESS_MANAGE", "HOUSEHOLD_GUEST_INVITE"]
const DAY = 86400000
const daysFor = memberKindEnumId => (memberKindEnumId === CHILD ? 1 : 7)
// how long the other household's organizer has to agree
const CONFIRM_DAYS = 7
// how long who accepted reads what comes next
const DONE_WINDOW = 15 * 60000
const NOT_VALID = "This invitation is no longer valid"
const spent = () => refusal("INVITATION_SPENT", NOT_VALID)

const now = () => ec.user.nowTimestamp
const nowMs = () => ms(now())
const later = days => new Date(nowMs() + days * DAY).toISOString()
const me = () => ec.user.userAccount?.partyId || null
const fullName = row => [row?.firstName, row?.lastName].map(text).filter(Boolean).join(" ")
const nameOf = partyId => lib.partyName(partyId, {stored: true})
const userName = userId => {
    const account = userId ? one(ACCOUNT, {userId}) : null
    return (account?.partyId && nameOf(account.partyId)) || account?.userFullName || account?.username || ""
}
// Who is invited: as who invites wrote it, or the person who is there already
const invitedName = row => fullName(row) || nameOf(row.partyId)

// ===== what an invitation is and gives =====
const states = {HinvWaiting: "waiting", HinvConfirming: "confirming", HinvAccepted: "accepted", HinvRevoked: "ended"}
const OPEN = ["HinvWaiting", "HinvConfirming"]
// The place of who is there without a sign-in, or null: they left, or have an account since
function placeOf(row) {
    if (!row.partyId || row.trustedPartyId) return null
    const member = households.membershipOf(row.organizationPartyId, row.partyId)
    return member && !household.accountsOf(member.partyId).length ? member : null
}
// What it gives now: that of the place, else what the bundle starts a person with
const givesNow = (row, place) => (place ? household.comesWith(place) : household.startsWith(row.householdBundleId))
// Of that, what whoever invites is asked whether they may give. Who organizes the household is not asked for what the place has with an app that is
// on: the app was turned on by who may, or by its own rule. They are for what was given by hand or is of an extra bundle (the money), as who
// chooses where the link goes chooses who gets it. For the same reason who only adds people is asked for all of it, also as it is accepted: a
// place that got more since does not reach, by a link of theirs, somebody they chose.
const askedOf = (row, place, giver) => {
    const given = givesNow(row, place)
    return place && household.organizes(row.organizationPartyId, giver)
        ? household.besideApps(place, given)
        : permissionIds(given)
}
const permissionIds = given => given.permissions.map(permission => permission.userPermissionId)
function householdInUse(organizationPartyId) {
    const profile = households.isHousehold(organizationPartyId) ? one(PROFILE, {organizationPartyId}) : null
    return !!profile && !profile.closedDate
}
// Whether what it was made for is there still, so that it can be accepted or sent again: the bundle, and of a person who is there the
// place with that kind and bundle. Its holder, and an organizer of another household who agrees, were told of those. One to a place that
// would have ended by now is over too.
function stands(row, place = placeOf(row)) {
    const bundle = one("mantle.party.HouseholdBundle", {householdBundleId: row.householdBundleId})
    if (!bundle || bundle.isExtra === "Y" || bundle.memberKindEnumId !== row.memberKindEnumId) return false
    if (row.untilDate && ms(row.untilDate) <= nowMs()) return false
    if (!row.partyId || row.trustedPartyId) return true
    return place?.memberKindEnumId === row.memberKindEnumId && place.householdBundleId === row.householdBundleId
}
const ranOut = row => (ms(row.expireDate) ?? 0) <= nowMs()
function stateOf(row) {
    if (!OPEN.includes(row.statusId)) return states[row.statusId]
    if (!stands(row)) return "ended"
    return ranOut(row) ? "expired" : states[row.statusId]
}
// Whether what it gives may be given now, whoever asks: the household is in use, and who invited has their account and may still give
// each part of it, an organizer's rights and the money above all.
function stillGiven(row) {
    const inviter = row.inviterUserId ? find(ACCOUNT, {userId: row.inviterUserId}).useCache(false).one() : null
    const place = placeOf(row)
    if (!householdInUse(row.organizationPartyId) || !stands(row, place) || !household.mayAct(inviter)) return false
    const giver = {userId: inviter.userId, partyId: inviter.partyId}
    if (row.trustedPartyId) return trustedGuests().stillAsked(row, giver)
    return household.mayPlace(row.organizationPartyId, row.memberKindEnumId, askedOf(row, place, giver), giver)
}
const isOpen = row => !!row && stateOf(row) === "waiting" && stillGiven(row)
// What there is of an invitation for a person who is there without a sign-in, for their page: {state: waiting, confirming or expired,
// works: whether its link does as it is}, or null where there is none, or one that is over, so that they are invited anew
function openFor(organizationPartyId, partyId) {
    const found = rows(INVITATION, {organizationPartyId, partyId})
        .map(row => ({row, state: stateOf(row)}))
        .filter(({state}) => ["waiting", "confirming", "expired"].includes(state))
    const last = found.find(({state}) => state !== "expired") || found[0]
    return last ? {state: last.state, works: last.state === "confirming" || isOpen(last.row)} : null
}

// ===== who may see and change an invitation =====
// Nobody was in the household yet, and the user runs the server
const first = organizationPartyId => access.serverAdmin() && !rows(MEMBER, {organizationPartyId}).length
const mine = row => row.inviterUserId === ec.user.userId
const mayManage = row =>
    first(row.organizationPartyId) ||
    access.hasIn(MEMBERS, row.organizationPartyId) ||
    (row.memberKindEnumId === GUEST && mine(row) && (!!row.trustedPartyId || access.hasIn(INVITE, row.organizationPartyId)))
// An invitation for a change by who may: its household's profile locked, then the row
function forChange(householdInvitationId) {
    const id = text(householdInvitationId)
    const found = id ? one(INVITATION, {householdInvitationId: id}) : null
    if (!found) missing()
    household.open(found.organizationPartyId, true)
    const row = find(INVITATION, {householdInvitationId: id}).forUpdate(true).one()
    if (!mayManage(row)) missing()
    return row
}
// Refuses who may not give what the invitation gives now, and asks who they are again
function requireGiving(row, place) {
    const {organizationPartyId, memberKindEnumId} = row
    const ids = askedOf(row, place)
    if (first(organizationPartyId)) {
        if (!household.mayPlace(organizationPartyId, memberKindEnumId, ids))
            denied("BUNDLE_UNAVAILABLE", "The first person of a household is an organizer")
    } else {
        household.requireAdds(organizationPartyId, memberKindEnumId)
        household.requireGive(organizationPartyId, ids)
    }
    household.confirmUser()
}

// ===== the link =====
const invitationUrl = (token, baseUrl) => tokens.siteRoot(TEMPLATE, baseUrl) + "/h/" + token
const eventOf = row => "HouseholdInvitation:" + row.householdInvitationId + ":" + row.sendCount
// Its mail by the outbound ledger, as a staff invitation's (Invitations.js): queued in this transaction and tried once it commits. The
// caller's right is checked, and the ledger's row is no record of the page that asks: the system writes it, under no grant's filters.
function queueMail(row, baseUrl) {
    const {householdInvitationId, organizationPartyId, emailAddress} = row
    const delivery = {
        eventKey: eventOf(row),
        sourceEnumId: SOURCE,
        recipientPartyId: row.partyId || "_NA_",
        toAddress: emailAddress,
        templateKey: TEMPLATE,
        organizationPartyId,
        transactional: true,
        recordEntityName: INVITATION,
        recordId: householdInvitationId,
        inTransaction: true,
        bodyParameters: {
            householdInvitationId,
            sendCount: Number(row.sendCount),
            baseUrl: tokens.siteRoot(TEMPLATE, baseUrl) || null
        }
    }
    ec.artifactExecution.runAsSystem(() => {
        const {deliveryId} = lib.call("mantle.party.MessageServices.queue#Delivery", delivery)
        ec.service.special().name("mantle.party.MessageServices.attempt#Delivery").parameters({deliveryId}).registerOnCommit()
    })
}
// build#InvitationMessage, at each attempt of the ledger: the token is made here and only its hash kept, so the link of an attempt
// that did not go out works no more. Nothing goes out for one that is not open, or that has a later link.
function buildMessage(p) {
    const delivery = one("mantle.party.MessageDelivery", {messageDeliveryId: p.deliveryId})
    const queued = lib.json(delivery?.parametersJson, {}) || {}
    const householdInvitationId = text(queued.householdInvitationId)
    const row = householdInvitationId ? find(INVITATION, {householdInvitationId}).forUpdate(true).one() : null
    if (!isOpen(row)) return {suppress: "The invitation is not open"}
    if (Number(row.sendCount) !== Number(queued.sendCount)) return {suppress: "The invitation has a later link"}
    const token = tokens.newToken()
    change(INVITATION, {householdInvitationId, tokenHash: tokens.hashOf(token)})
    return {
        toAddress: row.emailAddress,
        storeMessage: false,
        bodyParameters: {
            householdName: nameOf(row.organizationPartyId),
            inviterName: userName(row.inviterUserId),
            invitedName: invitedName(row),
            message: row.message || null,
            lastsDays: daysFor(row.memberKindEnumId),
            invitationUrl: invitationUrl(token, queued.baseUrl)
        }
    }
}
// A new link, which takes the place of the one before, for its whole time. Mailed when it has an address and the server sends mail;
// else who invites has it shown (reveal#Link). Who makes the link is who invites now.
function issue(row, p) {
    const mail = !!row.emailAddress && tokens.canSendMail(TEMPLATE)
    const fields = {
        householdInvitationId: row.householdInvitationId,
        tokenHash: tokens.hashOf(tokens.newToken()),
        statusId: "HinvWaiting",
        inviterUserId: ec.user.userId,
        expireDate: later(daysFor(row.memberKindEnumId)),
        sentDate: now(),
        sendCount: Number(row.sendCount || 0) + 1,
        mailSent: mail ? "Y" : "N",
        linkShownDate: null
    }
    change(INVITATION, fields)
    if (mail) queueMail({...row, ...fields}, p.baseUrl)
    return {
        householdInvitationId: row.householdInvitationId,
        mailSent: mail,
        linkPending: !mail,
        expireDate: ms(fields.expireDate)
    }
}

// ===== the inviter's services =====
// The end of a guest's place that lasts through a day (yyyy-MM-dd) of the household's
function untilOf(organizationPartyId, memberKindEnumId, untilDay) {
    const day = text(untilDay)
    if (!day) return null
    if (memberKindEnumId !== GUEST) denied("GUEST_REQUIRED", "Only the place of a guest has an end")
    const zone = zones.organizationZone(organizationPartyId)
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day < zones.dayIn(nowMs(), zone)) denied("DATE_INVALID", "Give a day from today on")
    return zones.dayStart(lib.addDays(day, 1), zone)
}
function newInvitation(p) {
    const {organizationPartyId} = household.open(p.organizationPartyId, true)
    const operationKey = text(p.operationKey).slice(0, 255) || null
    const earlier = operationKey ? one(INVITATION, {operationKey}) : null
    if (earlier) {
        if (earlier.organizationPartyId !== organizationPartyId || !mine(earlier)) missing()
        const {householdInvitationId} = earlier
        const mailSent = earlier.mailSent === "Y"
        return {householdInvitationId, mailSent, linkPending: !mailSent, expireDate: ms(earlier.expireDate), retried: true}
    }
    const place = text(p.householdMemberId) ? household.memberRow(organizationPartyId, p.householdMemberId) : null
    const memberKindEnumId = place ? place.memberKindEnumId : text(p.memberKindEnumId)
    if (!["HmkMember", CHILD, GUEST].includes(memberKindEnumId))
        denied("KIND_REQUIRED", "Say whether they are a member, a child or a guest")
    if (!first(organizationPartyId)) household.requireAdds(organizationPartyId, memberKindEnumId)
    if (place && household.accountsOf(place.partyId).length) denied("HAS_ACCOUNT", "They have a sign-in already")
    const bundle = household.startingBundle(place ? place.householdBundleId : p.householdBundleId, memberKindEnumId)
    const firstName = place ? null : text(p.firstName)
    if (!place && !firstName) denied("NAME_REQUIRED", "Give their name")
    const emailAddress = text(p.emailAddress) || null
    if (emailAddress && !isAddress(emailAddress)) denied("ADDRESS_INVALID", "Give one email address")
    const same = (a, b) => !!a && text(a).toLowerCase() === text(b).toLowerCase()
    const theirs = rows(INVITATION, {organizationPartyId, statusId: "HinvWaiting"}).filter(
        row => (place && row.partyId === place.partyId) || same(row.emailAddress, emailAddress)
    )
    const waiting = theirs.filter(row => stateOf(row) === "waiting")
    if (waiting.some(mayManage)) denied("ALREADY_INVITED", "They have an invitation already: send that one again")
    if (waiting.length) denied("ALREADY_INVITED", "Somebody else in the household has invited them already")
    const values = {
        organizationPartyId,
        partyId: place?.partyId || null,
        firstName,
        lastName: place ? null : text(p.lastName) || null,
        memberKindEnumId,
        householdBundleId: bundle.householdBundleId,
        emailAddress,
        message: text(p.message).slice(0, 1000) || null,
        untilDate: untilOf(organizationPartyId, memberKindEnumId, p.untilDay)
    }
    if (memberKindEnumId !== GUEST && Array.from(p.thingList || []).length)
        denied("GUEST_REQUIRED", "Only a guest is invited to single things")
    const things = invited.wanted(organizationPartyId, p.thingList)
    requireGiving(values, place)
    // one that is over and cannot be sent again gives way to the new one, and so does one of the same person that ran out
    const givesWay = row => stateOf(row) === "ended" || (place && row.partyId === place.partyId)
    for (const row of theirs) if (givesWay(row)) change(INVITATION, endFields(row, ec.user.userId))
    const {householdInvitationId} = make(INVITATION, {
        ...values,
        statusId: "HinvWaiting",
        inviterUserId: ec.user.userId,
        sendCount: 0,
        operationKey
    })
    for (const thing of things) make(invited.SHARE, {householdInvitationId, ...thing})
    return {...issue({...values, householdInvitationId, sendCount: 0}, p), retried: false}
}
// One that waits, or ran out waiting, is given a new link; nothing else is
function forLink(p) {
    const row = forChange(p.householdInvitationId)
    const place = placeOf(row)
    if (row.trustedPartyId) denied("INVITATION_OVER", "This invitation has no link: who is asked answers it on their own page")
    if (row.statusId !== "HinvWaiting" || !stands(row, place))
        denied("INVITATION_OVER", "This invitation is over: invite them again")
    requireGiving(row, place)
    return row
}
// find#InvitationThings: for who may invite a guest
function findThings(p) {
    const {organizationPartyId} = household.open(p.organizationPartyId)
    household.requireAdds(organizationPartyId, GUEST)
    const keys = Array.from(p.thingKeyList || [])
    return {thingList: keys.length ? invited.chosen(organizationPartyId, keys) : invited.options(organizationPartyId, p.term)}
}
const resendInvitation = p => issue(forLink(p), p)
// The link and its QR code, shown to who may invite. It is a new one: the one before, mailed or shown, works no more, and a mail
// that has not gone out does not go. It ends when the invitation does.
function revealLink(p) {
    const row = forLink(p)
    if (stateOf(row) !== "waiting") denied("INVITATION_OVER", "This invitation ran out: send it again")
    const token = tokens.newToken()
    change(INVITATION, {
        householdInvitationId: row.householdInvitationId,
        tokenHash: tokens.hashOf(token),
        inviterUserId: ec.user.userId,
        sendCount: Number(row.sendCount || 0) + 1,
        mailSent: "N",
        linkShownDate: now()
    })
    ec.logger.info("Household invitation " + row.householdInvitationId + " link shown to user " + ec.user.userId)
    const url = invitationUrl(token, p.baseUrl)
    let qrSvg = null
    try {
        qrSvg = ec.resource.barcodeSvg("QR", url, {})
    } catch (error) {
        // the link stands, and is shown without a code; the message never names it
        ec.logger.error("The QR code of household invitation " + row.householdInvitationId + " was not drawn")
    }
    const thingList = invited.listFor({...row, inviterUserId: ec.user.userId}, "waiting", userName(ec.user.userId))
    return {invitationUrl: url, qrSvg, expireDate: ms(row.expireDate), thingList}
}
const endFields = ({householdInvitationId}, userId) => ({
    householdInvitationId,
    statusId: "HinvRevoked",
    revokedDate: now(),
    revokedByUserId: userId
})
function revokeInvitation(p) {
    const row = forChange(p.householdInvitationId)
    if (row.statusId === "HinvAccepted") denied("INVITATION_OVER", "They have accepted: they are in the household")
    if (row.statusId !== "HinvRevoked") change(INVITATION, endFields(row, ec.user.userId))
    return {}
}
// find#Invitations: those of the household, by who may change them, and the children it keeps the sign-in of whom another household
// invited, for its organizer to agree. Never a token, nor whether somebody has an account.
const confirming = organizationPartyId =>
    rows(INVITATION, {confirmingOrganizationId: organizationPartyId, statusId: "HinvConfirming"}).filter(
        row => stateOf(row) === "confirming" && household.keeperOf(partyOf(row)) === organizationPartyId
    )
const partyOf = row => (row.acceptedUserId ? one(ACCOUNT, {userId: row.acceptedUserId})?.partyId || null : null)
function findInvitations(p) {
    const id = text(p.organizationPartyId)
    if (!id || !households.isHousehold(id)) missing()
    if (!households.membershipOf(id, me()) && !first(id)) missing()
    // each thing is asked of the service that owns it
    const withThings = p.withThings == null || truthy(p.withThings)
    const invitationList = Array.from(
        find(INVITATION, {organizationPartyId: id})
            .condition("statusId", "in", truthy(p.includeEnded) ? Object.keys(states) : OPEN)
            .orderBy("-sentDate,-householdInvitationId")
            .limit(200)
            .list()
    )
        .filter(mayManage)
        .map(row => ({row, state: stateOf(row)}))
        .filter(({state}) => state !== "ended" || truthy(p.includeEnded))
        .map(({row, state}) => {
            return {
                ...lib.pick(row, ["householdInvitationId", "partyId", "memberKindEnumId", "householdBundleId", "emailAddress"]),
                name: invitedName(row),
                state,
                // a child asked them, and it has no link
                isByTrust: !!row.trustedPartyId,
                // who made its link may not give it any more: another organizer makes a new one
                works: state === "waiting" ? stillGiven(row) : state === "confirming",
                inviterName: userName(row.inviterUserId),
                sentDate: ms(row.sentDate),
                expireDate: ms(row.expireDate),
                mailSent: row.mailSent === "Y",
                mailStatusId:
                    row.mailSent === "Y" ? rows("mantle.party.MessageDelivery", {eventKey: eventOf(row)})[0]?.statusId || null : null,
                linkShownDate: ms(row.linkShownDate),
                untilDay: household.lastDayOf(row),
                thingList: withThings ? invited.listFor(row, state, userName(row.inviterUserId)) : null,
                acceptedDate: ms(row.acceptedDate)
            }
        })
    // by this household's own word: that another home of the child trusts that one is not told here
    const trustedHere = households.trust().trustedBy(id)
    const confirmationList = access.hasIn(ACCESS, id)
        ? confirming(id).map(row => ({
              householdInvitationId: row.householdInvitationId,
              partyId: partyOf(row),
              name: nameOf(partyOf(row)),
              householdName: nameOf(row.organizationPartyId),
              isTrusted: trustedHere.has(row.organizationPartyId),
              inviterName: userName(row.inviterUserId),
              memberKindEnumId: row.memberKindEnumId,
              expireDate: ms(row.expireDate)
          }))
        : []
    return {invitationList, confirmationList}
}

// ===== the holder of the link =====
// Who accepted: that account, or the session it was accepted in. Only they are told that it was, and what comes next.
function acceptedHere(row) {
    if (!row.acceptedUserId) return false
    if (ec.user.userId) return ec.user.userId === row.acceptedUserId
    return !!row.acceptVisitId && tokens.currentSession() === row.acceptVisitId
}
function stepOf(row) {
    if (!row) return "spent"
    if (["accepted", "confirming"].includes(stateOf(row)) && acceptedHere(row)) {
        if (row.statusId === "HinvConfirming") return "confirming"
        const since = nowMs() - (ms(row.acceptedDate) ?? 0)
        return since <= DONE_WINDOW ? "done" : "spent"
    }
    return isOpen(row) ? "invitation" : "spent"
}
// The token route's check: every well-formed token is let through, so that the page says the same of each that is not open
const checkToken = p => ({valid: tokens.validToken(p.token), routeContext: null})
// The address the current link went to, when nobody was shown it: who has the link reads the mail of that address
const mailedTo = row => (row.mailSent === "Y" && !row.linkShownDate ? text(row.emailAddress) || null : null)
// What the user's own account would come to, or null for nobody signed in: accept, member (in the household already), noPerson, shared
// (an account of a device), or keeper (the household that keeps their sign-in is asked first)
function signedInAs(organizationPartyId) {
    if (!ec.user.userId) return null
    const {partyId, displayAccount} = one(ACCOUNT, {userId: ec.user.userId})
    if (displayAccount === "Y") return {mode: "shared"}
    if (!partyId) return {mode: "noPerson"}
    if (households.membershipOf(organizationPartyId, partyId)) return {mode: "member"}
    const keeper = household.keeperOf(partyId)
    return keeper && keeper !== organizationPartyId ? {mode: "keeper", keeper, partyId} : {mode: "accept", partyId}
}
function getSummary(p) {
    const row = tokens.byToken(INVITATION, p.token)
    const step = stepOf(row)
    if (step === "spent") return {step, message: NOT_VALID}
    const signedIn = signedInAs(row.organizationPartyId)
    const own = {
        step,
        householdName: nameOf(row.organizationPartyId),
        memberKindEnumId: row.memberKindEnumId,
        signedInName: ec.user.userId ? userName(ec.user.userId) : null
    }
    if (step === "confirming") return {...own, confirmingName: nameOf(row.confirmingOrganizationId)}
    // for who accepted it, who alone comes this far
    if (step === "done")
        return {
            ...own,
            householdPartyId: row.organizationPartyId,
            missedCount: invited.missedOf(row),
            inviterName: userName(row.inviterUserId)
        }
    const given = givesNow(row, placeOf(row))
    const thingList = invited.thingsOf(row)
    return {
        ...own,
        inviterName: userName(row.inviterUserId),
        invitedName: invitedName(row),
        personalMessage: row.message || null,
        isOrganizer: permissionIds(given).includes(ACCESS),
        // one that comes with a thing too
        appKeys: unique([...given.apps, ...thingList].map(each => each.appKey).filter(Boolean)),
        userPermissionIds: permissionIds(given),
        thingList,
        untilDay: household.lastDayOf(row),
        expireDate: ms(row.expireDate),
        emailAddress: mailedTo(row),
        signedInMode: signedIn?.mode || null,
        confirmingName: signedIn?.keeper ? nameOf(signedIn.keeper) : null
    }
}
// The address of a new account: the one the link was mailed to, else as its holder gives it, or none
const addressFor = (row, p) => mailedTo(row) || text(p.emailAddress) || null
// What is missing for a new account, as a refusal, or null
function accountRefusal(row, p) {
    if (!text(p.username)) return refusal("USERNAME_REQUIRED", "Choose a username")
    if (!text(p.newPassword) || String(p.newPassword) !== String(p.newPasswordVerify))
        return refusal("PASSWORD_REQUIRED", "Enter the password twice, the same both times")
    const emailAddress = addressFor(row, p)
    return emailAddress && !isAddress(emailAddress) ? refusal("ADDRESS_INVALID", "Give one email address") : null
}
// The account that the invitation is the leave to make, for the person who is there or a new one of the household's. The server's rules
// for usernames and passwords hold. An address that another account has is left out, and the page says beforehand that it would
// be: who has the link is not told that it has one.
function newAccount(row, place, p) {
    const emailAddress = addressFor(row, p)
    const taken =
        !!emailAddress &&
        find(ACCOUNT)
            .condition(ec.entity.conditionFactory.makeCondition("emailAddress", "equals", emailAddress).ignoreCase())
            .limit(1)
            .list().length > 0
    const partyId = place ? place.partyId : household.newPerson(row.organizationPartyId, row.firstName, row.lastName)
    const {userId} = uncheckedCall("org.moqui.impl.UserServices.create#UserAccount", {
        partyId,
        username: text(p.username),
        userFullName: nameOf(partyId),
        emailAddress: taken ? null : emailAddress,
        newPassword: String(p.newPassword),
        newPasswordVerify: String(p.newPasswordVerify)
    })
    return {userId, partyId}
}
// The person has the place from now, and what it gives was given by who invited
function takeIn(row, place, {userId, partyId}, created) {
    const {organizationPartyId, memberKindEnumId, householdBundleId} = row
    // who was here before and was asked something while they left, by somebody who still saw them here, does not read it now
    if (!households.membershipOf(organizationPartyId, partyId))
        ec.resource
            .script("component://mr-mantle/service/mantle/party/HouseholdLeaving.js")
            .endQuestions(organizationPartyId, partyId)
    // a place whose first account was just made has what waited there by the rule of the account (Household.js accountChanged)
    if (place && created) household.keepSignIn(place)
    else if (place) household.takePlace(place, partyId)
    else household.join({organizationPartyId, partyId, memberKindEnumId, householdBundleId, managesSignIn: created})
    if (row.untilDate) {
        const {householdMemberId} = households.membershipOf(organizationPartyId, partyId)
        change(MEMBER, {householdMemberId, untilDate: row.untilDate})
    }
    if (row.trustedPartyId) {
        const {householdMemberId} = households.membershipOf(organizationPartyId, partyId)
        change(MEMBER, {householdMemberId, trustedPartyId: row.trustedPartyId})
    }
    household.givenBy(organizationPartyId, userId, row.inviterUserId)
    household.startThings(organizationPartyId, userId)
    household.tellJoined(households.membershipOf(organizationPartyId, partyId), row.inviterUserId)
    invited.giveOnCommit(row.householdInvitationId)
}
// accept#Invitation: all of it or nothing. A second one by who accepted answers the first.
function acceptInvitation(p) {
    const found = tokens.byToken(INVITATION, p.token)
    if (!found) return spent()
    // with every household of a person who is there: their first account is of all of them (Household.js holdForAccount)
    const homes = found.partyId ? rows(MEMBER, {partyId: found.partyId}).map(member => member.organizationPartyId) : []
    household.holdHouseholds([found.organizationPartyId, ...homes])
    const row = find(INVITATION, {householdInvitationId: found.householdInvitationId}).forUpdate(true).one()
    // a new link was made while this one waited
    if (!System.secretEquals(row.tokenHash, found.tokenHash)) return spent()
    const step = stepOf(row)
    if (["done", "confirming"].includes(step)) return {applied: true, step, retried: true}
    if (step !== "invitation") return spent()
    const place = placeOf(row)
    const signedIn = signedInAs(row.organizationPartyId)
    if (signedIn?.mode === "shared")
        return refusal("SHARED_ACCOUNT", "This account is a device's: sign out, then open the link again")
    if (signedIn?.mode === "noPerson") return refusal("NO_PERSON", "This account has no person: ask who runs this server")
    if (signedIn?.mode === "member") return refusal("ALREADY_MEMBER", "You are in this household already")
    const created = !signedIn
    const incomplete = created ? accountRefusal(row, p) : null
    if (incomplete) return incomplete
    const account = created ? newAccount(row, place, p) : {userId: ec.user.userId, partyId: signedIn.partyId}
    return {applied: true, step: settle(row, account, {place, created, keeper: signedIn?.keeper || null}), retried: false}
}
// The end of an acceptance: the person is in, or the household that keeps their sign-in is asked. Answers the step
function settle(row, account, {place, created, keeper}) {
    if (!keeper) takeIn(row, place, account, created)
    change(INVITATION, {
        householdInvitationId: row.householdInvitationId,
        statusId: keeper ? "HinvConfirming" : "HinvAccepted",
        // of one that waits for the other household, the invited person stays the one of the place
        ...(keeper ? {expireDate: later(CONFIRM_DAYS), confirmingOrganizationId: keeper} : {partyId: account.partyId}),
        acceptedUserId: account.userId,
        acceptedDate: now(),
        acceptVisitId: tokens.currentSession()
    })
    if (keeper)
        household.tellWaiting({
            organizationPartyId: keeper,
            memberName: nameOf(account.partyId),
            otherName: nameOf(row.organizationPartyId)
        })
    ec.logger.info(
        "Household invitation " + row.householdInvitationId + " accepted by user " + account.userId + (created ? ", a new account" : "")
    )
    return keeper ? "confirming" : "done"
}
// The user's own answer to an open one that has no link (TrustedGuests.js). Who is a guest here since has what it names
function acceptAs(row) {
    const {userId} = ec.user
    const {mode, partyId, keeper = null} = signedInAs(row.organizationPartyId)
    if (["accept", "keeper"].includes(mode)) return settle(row, {userId, partyId}, {place: null, created: false, keeper})
    if (mode !== "member" || households.membershipOf(row.organizationPartyId, me())?.memberKindEnumId !== GUEST)
        denied("INVITATION_SPENT", NOT_VALID)
    change(INVITATION, {householdInvitationId: row.householdInvitationId, statusId: "HinvAccepted", acceptedUserId: userId, acceptedDate: now()})
    invited.giveOnCommit(row.householdInvitationId)
    return "done"
}

// ===== the household that keeps the child's sign-in =====
// confirm#Invitation: its organizer agrees, and the child is in the other household too, or says no, which ends the invitation. What
// the other household gives is its inviter's to give still. With trusts this household trusts that one from then on, which asks who they are before anything changes.
function confirmInvitation(p) {
    const householdInvitationId = text(p.householdInvitationId)
    const organizationPartyId = text(p.organizationPartyId)
    const found = householdInvitationId ? one(INVITATION, {householdInvitationId}) : null
    if (!found || found.confirmingOrganizationId !== organizationPartyId || !households.membershipOf(organizationPartyId, me()))
        missing()
    household.holdHouseholds([organizationPartyId, found.organizationPartyId])
    household.open(organizationPartyId)
    household.requireIn(ACCESS, organizationPartyId)
    const row = find(INVITATION, {householdInvitationId}).forUpdate(true).one()
    const partyId = partyOf(row)
    if (row.statusId !== "HinvConfirming" || ranOut(row) || household.keeperOf(partyId) !== organizationPartyId) missing()
    if (!truthy(p.agree)) {
        change(INVITATION, endFields(row, ec.user.userId))
        return {}
    }
    const account = one(ACCOUNT, {userId: row.acceptedUserId})
    // who was asked in twice, for two things, is a guest by the first
    const isIn = households.membershipOf(row.organizationPartyId, partyId)
    if (!household.mayAct(account) || (isIn && !(row.trustedPartyId && isIn.memberKindEnumId === GUEST)) || !stillGiven(row))
        denied("INVITATION_OVER", "The other household has to invite them again")
    if (truthy(p.trusts))
        ec.resource
            .script("component://mr-mantle/service/mantle/party/TrustedHouseholds.js")
            .add({organizationPartyId, trustedPartyId: row.organizationPartyId})
    if (isIn) invited.giveOnCommit(row.householdInvitationId)
    else takeIn(row, placeOf(row), {userId: account.userId, partyId}, false)
    change(INVITATION, {householdInvitationId, statusId: "HinvAccepted", partyId, confirmedByUserId: ec.user.userId})
    return {}
}

// ===== what ends with an account =====
// end#IssuedAccess (Party.secas.xml): an account was closed, given another address or opened again, or its access revoked. The
// invitations its user made end, as the sign-in codes they made do, and, unless they stay with it, those to its address and those it accepted that wait for
// the other household. Whether all were ended: one that could not be is logged and keeps no other.
function endOfAccount({userId, emailAddress, invitations, endedByUserId}) {
    const factory = ec.entity.conditionFactory
    const theirs = [factory.makeCondition("inviterUserId", "equals", userId)]
    if (invitations !== false) {
        const address = text(emailAddress) || text(one(ACCOUNT, {userId})?.emailAddress)
        theirs.push(factory.makeCondition("acceptedUserId", "equals", userId))
        if (address) theirs.push(factory.makeCondition("emailAddress", "equals", address).ignoreCase())
    }
    let all = true
    for (const row of Array.from(
        find(INVITATION)
            .condition("statusId", "in", OPEN)
            .condition(factory.makeCondition(theirs, "or"))
            .list()
    ))
        try {
            change(INVITATION, endFields(row, text(endedByUserId) || ec.user.userId))
        } catch (error) {
            all = false
            ec.logger.error("Household invitation " + row.householdInvitationId + " was not ended: " + (error?.message || error))
        }
    return all
}

;({
    invitePerson: newInvitation,
    // the last day of a guest who is there already (HouseholdGuests.js)
    untilOf,
    findThings,
    findInvitations,
    resendInvitation,
    revealLink,
    revokeInvitation,
    confirmInvitation,
    buildMessage,
    checkToken,
    getSummary,
    acceptInvitation,
    acceptAs,
    stateOf,
    stillGiven,
    endOfAccount,
    openFor,
    confirming
})
