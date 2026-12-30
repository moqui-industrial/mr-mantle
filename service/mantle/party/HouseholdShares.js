// With whom a thing is shared where households are (mr-home plan/design-core-apps.md §6.2, §6.4): a file, a drive, a calendar, a contact book.
// In a household's request, and in any of a thing that a household owns, it is somebody of the household, a guest too, or the household as a
// whole, which is its audience group; the groups of a business are not there. A business's request has no household's group for its own things.
// A link that opens without an account is given by who holds HOUSEHOLD_LINK_SHARE in the household, and asks who they are again; so is one into a
// call or a room and to a live location (LinkHousehold.secas.xml). Pickers and services ask here alike. The system's own work, with authorization
// disabled, is not held. CC0 plus patent grant.
const {find, one, rows, text} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {uncheckedCall, ms} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const access = ec.resource.script("component://mr-mantle/service/mantle/Access.js")
const {policyOf} = ec.resource.script("component://framework/service/org/moqui/agent/AccountPolicy.js")
const PROFILE = "mantle.party.HouseholdProfile"
const LINK = "HOUSEHOLD_LINK_SHARE"
const unheld = () => ec.artifactExecution.authzDisabled()
const refuse = words => {
    ec.message.addError(ec.l10n.localize(words))
    return false
}
const partyOf = userId => one("moqui.security.UserAccount", {userId})?.partyId || null

// The group of the household in use, null for a guest, with none and in a business's request
function audience() {
    const now = households.mode()
    return now && households.inside(now)
        ? one(PROFILE, {organizationPartyId: now.householdPartyId})?.audienceUserGroupId || null
        : null
}
// The household that a group is of, or null
const householdOf = userGroupId =>
    (userGroupId && find(PROFILE, {audienceUserGroupId: userGroupId}).disableAuthz().list()[0]?.organizationPartyId) || null
// The name for a group in a list of who something is shared with: a household's, whose own description says none; null for any other
function groupName(userGroupId) {
    const organizationPartyId = householdOf(userGroupId)
    if (!organizationPartyId) return null
    return one("mantle.party.Organization", {partyId: organizationPartyId})?.organizationName || ec.l10n.localize("Household")
}
// Whether a list of user groups to choose from has a group, by one read for the whole list
function offered() {
    if (households.mode()) {
        const ours = audience()
        return userGroupId => !!ours && userGroupId === ours
    }
    const theirs = households.groupIds()
    return userGroupId => !theirs.has(userGroupId)
}
// Whether a thing may be shared with them in this request, with an error that says why not; ownerPartyId: the organization that owns it
function mayShareWith({userId, userGroupId, partyId, emailAddress}, ownerPartyId = null) {
    if (unheld()) return true
    const now = households.mode()
    const isTheirs = households.isHousehold(ownerPartyId)
    if (!now && !isTheirs) return !userGroupId || offered()(userGroupId) || refuse("That group is not available")
    const home = isTheirs ? ownerPartyId : now.householdPartyId
    const isAll = isTheirs || households.inside(now)
    const mayBe = () => {
        if (!home || emailAddress) return false
        if (userGroupId) return isAll && one(PROFILE, {organizationPartyId: home})?.audienceUserGroupId === userGroupId
        if (partyId === home) return isAll
        const party = partyId || partyOf(userId)
        return !!party && households.peopleOf(home, true).includes(party)
    }
    if (!mayBe()) return refuse("Share with somebody of the household, or with all of it")
    return userGroupId || partyId === home || givesTo(partyId || partyOf(userId))
}
const reach = () => ec.resource.script("component://mr-mantle/service/mantle/party/HouseholdReach.js")
// Whether what a child (the user) gives a person by name reaches them (HouseholdReach.js mayGive), with an error that says who decides it. workEffortId: an
// event or a task; one of a business is as it always was
function givesTo(partyId, workEffortId = null) {
    if (unheld() || !ec.user.userId || !households.ids().length) return true
    const organizationPartyId = workEffortId && one("mantle.work.effort.WorkEffort", {workEffortId})?.organizationPartyId
    if (organizationPartyId && !households.isHousehold(organizationPartyId)) return true
    return reach().mayGive(partyId) || refuse("An organizer of the household says who may share with a guest")
}
// What a list of what is shared says beside a person whom what the child (the user) gave them by name does not reach, "" for everything else. giver: who gave it
const shutText = (partyId, giverUserId) =>
    partyId && giverUserId === ec.user.userId && !unheld() && households.ids().length && !reach().mayGive(partyId)
        ? ec.l10n.localize("Does not open for them now")
        : ""
// Of people to share with (rows that name a party), for a list to choose from: for a child those whom it reaches
function giftable(people) {
    const list = Array.from(people || [])
    return ec.user.userId && households.ids().length && reach().isHeldBack()
        ? list.filter(({partyId}) => reach().mayGive(partyId))
        : list
}

// ----- two people beside the household -----
// The businesses that a person works for
function businessesOf(partyId) {
    const businesses = new Set(households.businessIds())
    return partyId
        ? Array.from(uncheckedCall("mantle.party.PartyServices.get#PartyInternalOrgIds", {partyId}).userOrgIds || []).filter(id =>
              businesses.has(id)
          )
        : []
}
const housesOf = partyId => households.membershipsOf(partyId).map(row => row.organizationPartyId)
// Whether two people have a place together beside a household: they work for one business, or are in another household together now
function meetElsewhere(partyId, otherPartyId, organizationPartyId) {
    const shared = (mine, theirs) => mine.some(id => id !== organizationPartyId && theirs.includes(id))
    return shared(housesOf(partyId), housesOf(otherPartyId)) || shared(businessesOf(partyId), businessesOf(otherPartyId))
}
// Whether somebody on a thing of the user's is there from elsewhere, so that it is a thing of that place: of their work, or of another household
// they are both in. Who was in the household in use, or left another one that they were in together, is not from elsewhere.
function isFromElsewhere(userId) {
    const [own, partyId] = [ec.user.userAccount?.partyId, partyOf(userId)]
    const here = households.mode()?.householdPartyId || null
    const ever = id => (id ? rows("mantle.party.HouseholdMember", {partyId: id}).map(row => row.organizationPartyId) : [])
    const theirs = ever(partyId)
    if (here && theirs.includes(here)) return false
    if (meetElsewhere(own, partyId, here)) return true
    return !ever(own).some(id => theirs.includes(id)) && businessesOf(own).length > 0
}

// ----- the groups to share a definition of reports with, or to send one to (ReportHousehold.secas.xml) -----
// The answer of find#ShareGroups and find#ReportRecipients, changed in place: a group that is not offered is refused where it was named
function limitGroups(results, {groupIds}) {
    const isOffered = offered()
    const left = Array.from(results.groups || []).filter(group => !isOffered(group.userGroupId))
    if (!left.length) return
    const ids = left.map(group => group.userGroupId)
    results.groups = Array.from(results.groups).filter(group => !ids.includes(group.userGroupId))
    const named = Array.from(groupIds || []).filter(id => ids.includes(id))
    results.refusedGroupIds = Array.from(new Set([...Array.from(results.refusedGroupIds || []), ...named]))
}
// ----- a location share (MapsHousehold.secas.xml) -----
// The answer of LocationServices.find#ShareGroups, changed in place: a household's own group has the household's name, and among the
// groups to share with there is none that opens an app of a household: the people of every household are in it
function nameLocationGroups(results, {userGroupIdList}) {
    if (!households.ids().length) return
    const isAppGroup = households.opensApp()
    results.groupList = Array.from(results.groupList || [])
        .filter(group => userGroupIdList || !isAppGroup(group.userGroupId))
        .map(({userGroupId, groupName: description}) => ({userGroupId, groupName: groupName(userGroupId) || description}))
}

// What MapServices.find#SavedViews is asked, changed in place: a view that is shared goes to everybody who has Maps, so one of somebody in a
// household is there for who lives with them or works where they do, and so are others' for them. The rest is left out before the service counts
function limitSavedViews(parameters) {
    if (!households.ids().length) return
    const own = ec.user.userAccount?.partyId || null
    const shared = find("moqui.maps.MapSavedView")
        .condition({isShared: "Y"})
        .selectField("ownerUserId")
        .distinct(true)
        .disableAuthz()
        .list()
    const isNear = owner => ![own, owner].some(households.wasInOne) || meetElsewhere(own, owner, null)
    // nor what does not reach the user by name, a name that somebody chose among them
    const apart = own ? reach().apartFrom(own) : new Set()
    const far = Array.from(shared, row => row.ownerUserId).filter(
        userId => userId !== ec.user.userId && (!isNear(partyOf(userId)) || apart.has(partyOf(userId)))
    )
    parameters.exceptOwnerUserIdList = [...Array.from(parameters.exceptOwnerUserIdList || []), ...far]
}

// Before one is saved, with an error that stops it: the groups it names now, but those it had
function checkGroups(userGroupIds, kept = []) {
    const isOffered = offered()
    const added = userGroupIds.filter(id => id && !kept.includes(id))
    return added.every(isOffered) || refuse("That group is not available")
}
const groupsOf = ({userGroupId, body}) =>
    [userGroupId, ...Array.from(body?.contactPoints || [], contact => contact.userGroupId)].filter(Boolean)
// ----- a text block of a mail (CommsHousehold.secas.xml) -----
// The answer of find#EmailTextBlocks, changed in place: one that somebody shares with a group that is not offered here is not there
function limitTextBlocks(results) {
    if (!households.ids().length) return
    const isOffered = offered()
    results.textBlockList = Array.from(results.textBlockList || []).filter(
        ({isOwner, userGroupId}) => isOwner || !userGroupId || isOffered(userGroupId)
    )
}
// Before create#EmailTextBlock and update#EmailTextBlock
function checkTextBlock({emailTextBlockId, userGroupId}) {
    if (!userGroupId || !households.ids().length) return
    checkGroups([userGroupId], emailTextBlockId ? [one("moqui.basic.email.EmailTextBlock", {emailTextBlockId})?.userGroupId] : [])
}
// The answer of get#TextBlockSettings, changed in place: the groups to share with, a household by its name
function nameTextBlockGroups(results) {
    if (!households.ids().length) return
    const isOffered = offered()
    results.groupOptions = Array.from(results.groupOptions || [])
        .filter(({key}) => isOffered(key))
        .map(({key, text}) => ({key, text: groupName(key) || text}))
}
// save#Definition: the group it is shared with, and those an alert tells
function checkDefinition({definition}) {
    const asked = groupsOf(definition || {})
    if (!asked.length || asked.every(offered())) return
    const stored = definition.id && one("moqui.report.ReportDefinition", {definitionId: definition.id})
    checkGroups(asked, stored ? groupsOf({userGroupId: stored.userGroupId, body: JSON.parse(stored.bodyJson || "{}")}) : [])
}
// create#Schedule and store#Schedule
const checkSchedule = ({userGroupId, recipientGroupIds}) => checkGroups([userGroupId, ...Array.from(recipientGroupIds || [])])

// The households one of which has to let the user give out a link: that of the thing, that in use, or those where they are a child, or, for
// somebody from outside, a guest. None in a business's request of anybody else.
function linkHouseholds(organizationPartyId) {
    if (organizationPartyId && households.isHousehold(organizationPartyId)) return [organizationPartyId]
    const now = households.mode()
    if (now) return [now.householdPartyId]
    const held = ec.user.hasPermission("EXTERNAL_USER") ? ["HmkChild", "HmkGuest"] : ["HmkChild"]
    return households
        .membershipsOf(ec.user.userAccount?.partyId)
        .filter(row => held.includes(row.memberKindEnumId))
        .map(row => row.organizationPartyId)
}
// Whether the user may in a household. A child has one policy in every household they are in, which the one that keeps their sign-in sets
// (mr-home plan/design-core-apps.md §4.7, §18): that of their account, by which the framework too refuses a link
function mayLinkIn(organizationPartyId) {
    const isChild = households.membershipOf(organizationPartyId, ec.user.userAccount?.partyId)?.memberKindEnumId === "HmkChild"
    const policy = isChild ? policyOf(ec.user.userId) : null
    return policy ? policy.allowLinks === true && !ec.user.isPermissionWithheld(LINK) : access.hasIn(LINK, organizationPartyId)
}
function mayLink(organizationPartyId = null) {
    const asked = linkHouseholds(organizationPartyId)
    return !asked.length || asked.some(mayLinkIn)
}
// Whether a link of the thing is to be made, changed or shown now, with an error that says why not. Who has the right is asked who they are,
// when they said so longer ago than a moment.
const givesLink = (organizationPartyId = null) => unheld() || asksForLink(organizationPartyId)
function asksForLink(organizationPartyId) {
    if (!linkHouseholds(organizationPartyId).length) return true
    if (!mayLink(organizationPartyId)) return refuse("An organizer of the household says who may give out a link")
    return ec.service.sync().name("org.moqui.sso.RecentAuthServices.require#RecentAuth").call()?.recent === true
}
// Whether showing the address of a link waits until the user has said again who they are
const linkWaits = (organizationPartyId = null) =>
    linkHouseholds(organizationPartyId).length > 0 &&
    ec.service.sync().name("org.moqui.sso.RecentAuthServices.check#RecentAuth").call()?.recent !== true

// ----- a link into a call or a room, or to a live location (LinkHousehold.secas.xml) -----
// The household that a room or the board of a call is of, for who has the room or the board: anybody else gets the service's own answer, as for
// one that is not there
function householdOfCall(chatRoomId, wikiPageId) {
    const {householdOf: ownerOf} = ec.resource.script("component://mr-mantle/service/mantle/record/RecordRoutes.js")
    const ofRoom = ec.resource.script("component://mr-mantle/service/mantle/party/HouseholdComms.js").householdOfRoom(chatRoomId)
    if (ofRoom && uncheckedCall("org.moqui.chat.ChatServices.get#RoomAccess", {chatRoomId}).canRead) return ofRoom
    const ofBoard = wikiPageId && ownerOf("moqui.resource.wiki.WikiPage", wikiPageId)
    const boards = () => ec.resource.script("component://framework/service/org/moqui/call/CallBoards.js")
    return ofBoard && boards().readable(wikiPageId) ? ofBoard : null
}
// Whether nobody is asked: who is in no household, now with no household in use, is held to none
const asksNone = home =>
    !home && !households.mode()?.householdPartyId && !households.membershipsOf(ec.user.userAccount?.partyId).length
// Before one is made, with an error that stops it. The pages of calls call their services with authorization disabled, so who is signed in is
// asked all the same.
function checkLink({chatRoomId = null, wikiPageId = null} = {}) {
    if (!ec.user.userId || !households.ids().length) return
    const home = householdOfCall(chatRoomId, wikiPageId)
    if (!asksNone(home)) asksForLink(home)
}
const isGuestLink = row => text(row?.audienceTypeEnumId) === "LsaLink"
// create#Share and update#Share, by the audience that is asked for, and by a later end for a share that has a guest link
function checkLocationLink({audienceList, addAudienceList, shareId, thruDate}) {
    if (Array.from(audienceList || addAudienceList || []).some(isGuestLink) || isLongerLink(shareId, thruDate)) checkLink()
}
function isLongerLink(shareId, thruDate) {
    const share = shareId && thruDate ? one("moqui.maps.LocationShare", {locationShareId: text(shareId)}) : null
    if (!share || share.ownerUserId !== ec.user.userId || !(ms(thruDate) > ms(share.thruDate))) return false
    return rows("moqui.maps.LocationShareAudience", {locationShareId: share.locationShareId}).some(
        row => !row.revokedDate && isGuestLink(row)
    )
}
// Whom somebody shares a live location with by their name: a share that would not reach them is not made (HouseholdReach.js). A child reads who decides it, and
// anybody else what they read of somebody who is not here. The people of a room are not named, so what goes to a room is asked of a conversation of two alone. The
// same is asked where a position is read and pushed (hideOwners), so a share stops for them as they are kept apart and goes on once they are not.
const LIVE_IN_ROOM = "org.moqui.chat.ChatLocationServices.send#LiveLocation"
const isApart = userId => !!userId && userId !== ec.user.userId && !reach().reaches(partyOf(userId))
const refusePlace = (userIds, words) => (userIds.every(userId => givesTo(partyOf(userId))) ? refuse(words) : false)
// The answer of LocationServices.get#HiddenOwners, changed in place
function hideOwners(results, {userId, ownerUserIdList}) {
    if (!households.ids().length) return
    const apart = reach().apartFrom(partyOf(userId))
    if (apart.size)
        results.hiddenOwnerUserIdList = Array.from(ownerUserIdList || []).filter(ownerId => apart.has(partyOf(ownerId)))
}
function checkPlacePeople({audienceList, addAudienceList}) {
    if (!households.ids().length) return
    if (Array.from(ec.artifactExecution.getStack() || []).some(frame => frame?.name === LIVE_IN_ROOM)) return
    const {execute} = ec.resource.script("component://framework/service/org/moqui/chat/XmppJids.js")
    const named = {
        LsaUser: entry => text(entry.userId),
        LsaXmpp: ({jid}) => {
            const username = execute("usernameOf", {localpart: text(jid).split("@")[0].toLowerCase()}).username
            return username && one("moqui.security.UserAccount", {username})?.userId
        }
    }
    const asked = Array.from(audienceList || addAudienceList || [], entry => named[text(entry?.audienceTypeEnumId)]?.(entry))
    const kept = asked.filter(isApart)
    if (kept.length) refusePlace(kept, "A person to share with was not found")
}
function checkPlaceInRoom({chatRoomId}) {
    if (!chatRoomId || !households.ids().length || one("moqui.chat.ChatRoom", {chatRoomId})?.roomTypeEnumId !== "CrtDirect")
        return
    const members = rows("moqui.chat.ChatRoomMember", {chatRoomId}).filter(row => !row.leftDate)
    const kept = members.map(row => row.userId).filter(isApart)
    if (members.length <= 2 && members.some(row => row.userId === ec.user.userId) && kept.length)
        refusePlace(kept, "Nobody else in this room can see your live location")
}
// The answer of find#InviteLinks, changed in place: who may give out no link is offered none and shown the address of none, of those of others
// too. Who may is shown it when they have said a moment ago who they are; else pathWaits, and get#InviteQr asks and has it.
function limitRoomLinks(results, {chatRoomId}) {
    if (!ec.user.userId || !households.ids().length || !results?.linkList) return
    const home = householdOfCall(chatRoomId, null)
    if (asksNone(home)) return
    const may = mayLink(home)
    if (!may) results.canMake = false
    if (may && !linkWaits(home)) return
    results.linkList = Array.from(results.linkList).map(link => ({...link, path: null, pathWaits: may}))
}
// get#InviteQr, which answers the address too
function checkRoomLink({chatInviteLinkId}) {
    const link = chatInviteLinkId ? one("moqui.chat.ChatInviteLink", {chatInviteLinkId: text(chatInviteLinkId)}) : null
    if (link) checkLink({chatRoomId: link.chatRoomId})
}

;({
    audience,
    householdOf,
    groupName,
    offered,
    mayShareWith,
    givesTo,
    giftable,
    shutText,
    mayLink,
    givesLink,
    linkWaits,
    checkLink,
    checkLocationLink,
    checkPlacePeople,
    checkPlaceInRoom,
    hideOwners,
    businessesOf,
    limitRoomLinks,
    checkRoomLink,
    meetElsewhere,
    isFromElsewhere,
    limitGroups,
    limitTextBlocks,
    checkTextBlock,
    nameTextBlockGroups,
    nameLocationGroups,
    limitSavedViews,
    checkDefinition,
    checkSchedule
})
