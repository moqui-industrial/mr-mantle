// A child who shares something of their own with somebody who has no place in their household yet (mr-home plan/design-core-apps.md §4.8; HouseholdInvitationServices.xml).
// Offered are the people whom the child finds already, as their household and that of the child trust each other (HouseholdReach.js, T3), and nothing says who of them
// lives where. To choose one makes an invitation as a guest, for that one thing: with no link, as it is for that person alone, who finds it on the page of
// their households and agrees or not. It gives no account and nothing else. The place that comes of it names the household that is trusted
// (HouseholdMember.trustedPartyId) and ends as that trust does, unless an organizer keeps the guest. The organizers are told as of any guest who comes in, and end
// the invitation or the place. CC0 plus patent grant.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const household = ec.resource.script("component://mr-mantle/service/mantle/party/Household.js")
const {text, yes: truthy, rowsIn, unique} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {find, one, rows, ms, denied, partyName} = lib
const script = name => ec.resource.script("component://mr-mantle/service/mantle/party/" + name)
const invitations = () => script("HouseholdInvitations.js")
const invited = () => script("HouseholdInvited.js")

const [INVITATION, MEMBER] = ["mantle.party.HouseholdInvitation", "mantle.party.HouseholdMember"]
const [CHILD, GUEST] = ["HmkChild", "HmkGuest"]
const DAY = 86400000
const says = (words, values) => ec.resource.expand(words, "", values)
const nameOf = partyId => partyName(partyId, {stored: true})
const me = () => ec.user.userAccount?.partyId || null

// ===== whom a child may ask =====
// The people of the households that this one and they trust each other, who have no place here: party -> the household that is trusted
function near(organizationPartyId) {
    const trust = households.trust()
    const both = Array.from(trust.trustedBy(organizationPartyId)).filter(id => trust.trustedBy(id).has(organizationPartyId))
    if (!both.length) return new Map()
    const here = new Set(household.current(MEMBER, {organizationPartyId}).map(row => row.partyId))
    const lives = both
        .flatMap(id => household.current(MEMBER, {organizationPartyId: id}))
        .filter(row => households.LIVES_THERE.includes(row.memberKindEnumId) && !here.has(row.partyId))
    return new Map(lives.map(row => [row.partyId, row.organizationPartyId]))
}
// The household in use, where the user lives in it as a child, or null
function homeOfChild() {
    const mode = ec.user.userId ? households.mode() : null
    if (!mode || !households.inside(mode)) return null
    return households.membershipOf(mode.householdPartyId, me())?.memberKindEnumId === CHILD ? mode.householdPartyId : null
}
// Those with an account that is open, [{partyId, userId, name, trustedPartyId}]
function peopleOf(home) {
    const places = near(home)
    const accounts = rowsIn("moqui.security.UserAccount", "partyId", Array.from(places.keys())).filter(household.mayAct)
    return unique(accounts.map(account => account.partyId))
        .map(partyId => {
            const {userId} = accounts.find(account => account.partyId === partyId)
            return {partyId, userId, name: nameOf(partyId), trustedPartyId: places.get(partyId)}
        })
        .sort((a, b) => a.name.localeCompare(b.name))
}
// For a list of whom to share with, by a part of the name: {partyId, userId, name, label}
function offered(term = "") {
    const home = homeOfChild()
    const wanted = text(term).toLowerCase()
    return (home ? peopleOf(home) : [])
        .filter(({name}) => name.toLowerCase().includes(wanted))
        .map(({partyId, userId, name}) => ({partyId, userId, name, label: says("${name} (asked to be a guest first)", {name})}))
}
// Whether one of these is asked first, by their person or their account
const personOf = ({userId, partyId}) => {
    const home = homeOfChild()
    const person = home && peopleOf(home).find(row => (partyId ? row.partyId === partyId : row.userId === userId))
    return person ? {...person, home} : null
}

// ===== the question =====
const own = (entity, conditions) => rows(entity, conditions).filter(row => row.trustedPartyId)
// Why the user may not ask somebody again yet, for seven days after that person or an organizer ended it, or null. What the child took back, and what ended with a
// trust, are none of these
function whyNotAgain({home, partyId, name}, before) {
    const isLately = date => !!date && ms(date) > ms(ec.user.nowTimestamp) - 7 * DAY
    const ended = before.filter(
        row =>
            row.statusId === "HinvRevoked" &&
            isLately(row.revokedDate) &&
            ![null, ec.user.userId].includes(row.revokedByUserId || null)
    )
    const isOwnNo = row => household.accountsOf(partyId).some(account => account.userId === row.revokedByUserId)
    if (ended.some(isOwnNo)) return says("${name} was asked a few days ago and did not agree", {name})
    // the place of somebody who came in so, which an organizer ended with a reason
    const places = rows(MEMBER, {organizationPartyId: home, partyId}).filter(row => row.endReason && isLately(row.thruDate))
    const isMine = place => before.some(row => row.statusId === "HinvAccepted" && ms(row.acceptedDate) <= ms(place.thruDate))
    return ended.length || places.some(isMine)
        ? says("An organizer of the household ended this a few days ago. Ask them before you ask ${name} again", {name})
        : null
}
// Asks such a person in for a thing of the user's and answers a sentence that says so; null for everybody else, with whom it is shared at once. thing: {thingKey
// (HouseholdInvited.js), permissionEnumId, as the service that owns the thing has it, thruDate, mayDownload, showLocation}. More of the same child's goes with the question
// that waits, but once the person agreed and the household that helps them sign in is asked, another thing is another question
function ask({userId, partyId, ...asked}) {
    const person = personOf({userId, partyId})
    if (!person) return null
    const {home, name, trustedPartyId} = person
    household.open(home)
    const [thing] = invited().wanted(home, [asked], true)
    const before = own(INVITATION, {organizationPartyId: home, partyId: person.partyId, inviterUserId: ec.user.userId})
    const why = whyNotAgain(person, before)
    if (why) denied("ALREADY_INVITED", why)
    const inState = state => before.filter(row => invitations().stateOf(row) === state)
    const isAgreed = inState("confirming").some(row => invited().names(row.householdInvitationId, thing))
    if (!isAgreed) {
        const [waiting] = inState("waiting")
        const householdInvitationId = waiting?.householdInvitationId || newQuestion(person)
        invited().add(householdInvitationId, thing)
        if (!waiting) household.tellAsked(home, person.userId, nameOf(me()))
        ec.logger.info(
            "Household invitation " + householdInvitationId + " of a child asks somebody of household " + trustedPartyId
        )
    }
    return says(
        invited().grows(home, thing)
            ? "${name} is asked to be a guest here. It opens for them once they agree, with what is added to it later."
            : "${name} is asked to be a guest here. It opens for them once they agree.",
        {name}
    )
}
function newQuestion({home, partyId, trustedPartyId}) {
    // the first that a person who invites a guest is offered
    const placeIn = row => Number(row.sequenceNum ?? 1e6)
    const [bundle] = rows("mantle.party.HouseholdBundle", {memberKindEnumId: GUEST})
        .filter(row => row.isExtra !== "Y")
        .sort((a, b) => placeIn(a) - placeIn(b))
    if (!bundle) denied("BUNDLE_UNAVAILABLE", "This household has no guests yet")
    return household.make(INVITATION, {
        organizationPartyId: home,
        partyId,
        trustedPartyId,
        memberKindEnumId: GUEST,
        householdBundleId: bundle.householdBundleId,
        statusId: "HinvWaiting",
        inviterUserId: ec.user.userId,
        sentDate: ec.user.nowTimestamp,
        expireDate: new Date(ms(ec.user.nowTimestamp) + 7 * DAY).toISOString(),
        sendCount: 0,
        mailSent: "N"
    }).householdInvitationId
}
// Whether what it was made by is so still: who asked is a child of the household, and who is asked lives in that household, and the two trust each other
function stillAsked({organizationPartyId, partyId, trustedPartyId}, inviter) {
    if (households.membershipOf(organizationPartyId, inviter.partyId)?.memberKindEnumId !== CHILD) return false
    const trust = households.trust()
    const isBoth =
        trust.trustedBy(organizationPartyId).has(trustedPartyId) && trust.trustedBy(trustedPartyId).has(organizationPartyId)
    return isBoth && households.LIVES_THERE.includes(households.membershipOf(trustedPartyId, partyId)?.memberKindEnumId)
}

// ===== who is asked =====
// find#OwnInvitations: what waits for the user's own answer, and what waits for the household that helps them sign in
function findOwn() {
    if (!me()) return {invitationList: []}
    const shown = own(INVITATION, {partyId: me()})
        .map(row => ({row, state: invitations().stateOf(row)}))
        .filter(({row, state}) => state === "confirming" || (state === "waiting" && invitations().stillGiven(row)))
    return {
        invitationList: shown.map(({row, state}) => ({
            householdInvitationId: row.householdInvitationId,
            state,
            householdName: nameOf(row.organizationPartyId),
            inviterName: nameOf(one("moqui.security.UserAccount", {userId: row.inviterUserId})?.partyId),
            thingList: state === "waiting" ? invited().thingsOf(row) : [],
            thingCount: invited().countOf(row.householdInvitationId),
            expireDate: ms(row.expireDate)
        }))
    }
}
// answer#OwnInvitation
function answer({householdInvitationId, agree, thingCount}) {
    const id = text(householdInvitationId)
    const found = id ? one(INVITATION, {householdInvitationId: id}) : null
    if (!found?.trustedPartyId || !me() || found.partyId !== me()) household.missing()
    find("mantle.party.HouseholdProfile", {organizationPartyId: found.organizationPartyId}).forUpdate(true).one()
    const row = find(INVITATION, {householdInvitationId: id}).forUpdate(true).one()
    if (row.statusId !== "HinvWaiting") household.missing()
    if (!truthy(agree)) {
        household.change(INVITATION, {
            householdInvitationId: id,
            statusId: "HinvRevoked",
            revokedDate: ec.user.nowTimestamp,
            revokedByUserId: ec.user.userId
        })
        return {step: "ended"}
    }
    if (invitations().stateOf(row) !== "waiting" || !invitations().stillGiven(row))
        denied("INVITATION_SPENT", "This invitation is no longer valid")
    // they agree to what they read
    if (thingCount != null && Number(thingCount) !== invited().countOf(id))
        denied("INVITATION_CHANGED", "More was shared with you since. Look at it, then answer")
    return {step: invitations().acceptAs(row)}
}

// ===== the place that came of it =====
// As the household trusts that one no more: the places of its guests who came by the trust end, and what waits for an answer
function endWith(organizationPartyId, trustedPartyId) {
    for (const row of rows(INVITATION, {organizationPartyId, trustedPartyId}).filter(row =>
        ["HinvWaiting", "HinvConfirming"].includes(row.statusId)
    ))
        household.change(INVITATION, {
            householdInvitationId: row.householdInvitationId,
            statusId: "HinvRevoked",
            revokedDate: ec.user.nowTimestamp
        })
    for (const member of household.current(MEMBER, {organizationPartyId, trustedPartyId, memberKindEnumId: GUEST}))
        household.endGuest(member)
}
// keep#Guest, by an organizer: the guest stays also when the trust ends
function keep({organizationPartyId, householdMemberId}) {
    const {organizationPartyId: id} = household.open(organizationPartyId)
    household.requireIn("HOUSEHOLD_ACCESS_MANAGE", id)
    const member = household.memberRow(id, householdMemberId)
    if (!member.trustedPartyId) return
    household.confirmUser()
    household.change(MEMBER, {householdMemberId: member.householdMemberId, trustedPartyId: null})
}

;({offered, ask, isAsked: whom => !!personOf(whom), stillAsked, findOwn, answer, endWith, keep})
