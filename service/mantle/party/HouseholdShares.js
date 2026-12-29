// With whom a thing is shared where households are (mr-home plan/design-core-apps.md §6.2, §6.4): a file, a drive, a calendar, a contact book.
// In a household's request, and in any of a thing that a household owns, it is somebody of the household, a guest too, or the household as a
// whole, which is its audience group; the groups of a business are not there. A business's request has no household's group for its own things. A link that opens without an account is given by who
// holds HOUSEHOLD_LINK_SHARE in the household, and asks who they are again. Pickers and services ask here alike. The system's own
// work, with authorization disabled, is not held. CC0 plus patent grant.
const {find, one, rows} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {uncheckedCall} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const access = ec.resource.script("component://mr-mantle/service/mantle/Access.js")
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
    return mayBe() || refuse("Share with somebody of the household, or with all of it")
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

// The answer of MapServices.find#SavedViews, changed in place: a view that is shared goes to everybody who has Maps, so one of somebody in a
// household is there for who lives with them or works where they do, and so are others' for them
function limitSavedViews(results) {
    const shared = Array.from(results.savedViewList || []).filter(view => !view.isOwn)
    if (!shared.length || !households.ids().length) return
    const own = ec.user.userAccount?.partyId || null
    const owners = new Map(
        Array.from(
            find("moqui.maps.MapSavedView")
                .condition(
                    "mapSavedViewId",
                    "in",
                    shared.map(view => view.savedViewId)
                )
                .disableAuthz()
                .list(),
            row => [row.mapSavedViewId, partyOf(row.ownerUserId)]
        )
    )
    // once for each person who shares some
    const isNear = owner => ![own, owner].some(households.wasInOne) || meetElsewhere(own, owner, null)
    const near = new Set(Array.from(new Set(owners.values())).filter(isNear))
    results.savedViewList = Array.from(results.savedViewList).filter(({isOwn, savedViewId}) => isOwn || near.has(owners.get(savedViewId)))
}

// Before one is saved, with an error that stops it: the groups it names now, but those it had
function checkGroups(userGroupIds, kept = []) {
    const isOffered = offered()
    const added = userGroupIds.filter(id => id && !kept.includes(id))
    return added.every(isOffered) || refuse("That group is not available")
}
const groupsOf = ({userGroupId, body}) =>
    [userGroupId, ...Array.from(body?.contactPoints || [], contact => contact.userGroupId)].filter(Boolean)
// save#Definition: the group it is shared with, and those an alert tells
function checkDefinition({definition}) {
    const asked = groupsOf(definition || {})
    if (!asked.length || asked.every(offered())) return
    const stored = definition.id && one("moqui.report.ReportDefinition", {definitionId: definition.id})
    checkGroups(asked, stored ? groupsOf({userGroupId: stored.userGroupId, body: JSON.parse(stored.bodyJson || "{}")}) : [])
}
// create#Schedule and store#Schedule
const checkSchedule = ({userGroupId, recipientGroupIds}) => checkGroups([userGroupId, ...Array.from(recipientGroupIds || [])])

// The households one of which has to let the user give out a link: that of the thing, that in use, or those where they are a child. None
// in a business's request of anybody else.
function linkHouseholds(organizationPartyId) {
    if (organizationPartyId && households.isHousehold(organizationPartyId)) return [organizationPartyId]
    const now = households.mode()
    if (now) return [now.householdPartyId]
    return households
        .membershipsOf(ec.user.userAccount?.partyId)
        .filter(row => row.memberKindEnumId === "HmkChild")
        .map(row => row.organizationPartyId)
}
function mayLink(organizationPartyId = null) {
    const asked = linkHouseholds(organizationPartyId)
    return !asked.length || asked.some(id => access.hasIn(LINK, id))
}
// Whether a link of the thing is to be made, changed or shown now, with an error that says why not. Who has the right is asked who they are,
// when they said so longer ago than a moment.
function givesLink(organizationPartyId = null) {
    if (unheld() || !linkHouseholds(organizationPartyId).length) return true
    if (!mayLink(organizationPartyId)) return refuse("An organizer of the household says who may give out a link")
    return ec.service.sync().name("org.moqui.sso.RecentAuthServices.require#RecentAuth").call()?.recent === true
}
// Whether showing the address of a link waits until the user has said again who they are
const linkWaits = (organizationPartyId = null) =>
    linkHouseholds(organizationPartyId).length > 0 &&
    ec.service.sync().name("org.moqui.sso.RecentAuthServices.check#RecentAuth").call()?.recent !== true

;({
    audience,
    householdOf,
    groupName,
    offered,
    mayShareWith,
    mayLink,
    givesLink,
    linkWaits,
    meetElsewhere,
    isFromElsewhere,
    limitGroups,
    nameLocationGroups,
    limitSavedViews,
    checkDefinition,
    checkSchedule
})
