// With whom a thing is shared where households are (mr-home plan/design-core-apps.md §6.2, §6.4): a file, a drive, a calendar, a contact book.
// In a household's request, and in any of a thing that a household owns, it is somebody of the household, a guest too, or the household as a
// whole, which is its audience group; the groups of a business are not there. A business's request has no household's group for its own things. A link that opens without an account is given by who
// holds HOUSEHOLD_LINK_SHARE in the household, and asks who they are again. Pickers and services ask here alike. The system's own
// work, with authorization disabled, is not held. CC0 plus patent grant.
const {find, one} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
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

;({audience, householdOf, groupName, offered, mayShareWith, mayLink, givesLink, linkWaits})
