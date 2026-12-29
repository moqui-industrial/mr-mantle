// The wiki spaces that a request of HOME knows (mr-home plan/design-core-apps.md §6.5): the household's own, for its members and children, and the notes of the
// person who asks. A space of a business, of another household or that everybody on the server may read is not there for it, whatever right the
// person has to it at work, an administrator's too. A chat room's pages are left to the room's own rule. A business's request is as the framework
// answers it. WikiHousehold.secas.xml asks here for every service of the wiki, and the services of BOSS's Knowledge for the pages they show. CC0 plus patent grant.
const {find, one} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")

const notes = () => "NOTES_" + ec.user.userId
// The space of the household in use, null for a guest, with none and in a business's request
function shared() {
    const now = households.mode()
    if (!now || !households.inside(now)) return null
    return one("mantle.party.HouseholdProfile", {organizationPartyId: now.householdPartyId})?.wikiSpaceId || null
}
// Whether the request is a home's, whose pages are of these two spaces alone
const isHome = () => !!households.mode()
const knows = wikiSpaceId => !isHome() || (!!wikiSpaceId && [shared(), notes()].includes(wikiSpaceId))
// Whether the pages are in the menu of HOME: for who has a household's, and as long as nothing says which household the menu is for
const inMenu = () => !isHome() || !!shared()
const roomSpaces = wikiSpaceIds =>
    wikiSpaceIds.length
        ? Array.from(
              find("moqui.chat.ChatRoom").condition("wikiSpaceId", "in", wikiSpaceIds).selectField("wikiSpaceId").disableAuthz().list(),
              row => row.wikiSpaceId
          )
        : []
const asksForSelf = userId => !userId || userId === ec.user.userId
// The answer of get#WikiPageAccess and of get#WikiViewScope (results, changed in place) as the request may know it
function limitAccess(results, userId) {
    if (!isHome() || !asksForSelf(userId) || !results.canView || knows(results.wikiSpaceId)) return
    if (!roomSpaces([results.wikiSpaceId]).length) results.canView = results.canUpdate = results.canDelete = results.canAdmin = false
}
function limitScope(results, userId) {
    if (!isHome() || !asksForSelf(userId)) return
    const ids = Array.from(results.viewSpaceIdList || [])
    const others = ids.filter(id => !knows(id))
    const rooms = new Set(roomSpaces(others))
    results.viewSpaceIdList = ids.filter(id => rooms.has(id) || !others.includes(id))
}
// Whether the boards of a space are offered beside one's own (WikiServices.check#BoardSpace, results changed in place): at home those of the
// household in use and of the rooms of its people, at work those of no household. A room that no household is known of is a business's where the
// person works for one here, where every user may read it, or by its record. Who may open a board is get#WikiPageAccess' to say, not this
function limitBoards(results, {wikiSpaceId}) {
    if (!households.ids().length) return
    const home = find("mantle.party.HouseholdProfile", {wikiSpaceId}).disableAuthz().list()[0]
    const room = home ? null : find("moqui.chat.ChatRoom", {wikiSpaceId}).disableAuthz().list()[0]
    if (room) results.offered = isHome() ? isAtHome(room) : placeOf(room).suite !== "home"
    else results.offered = isHome() ? knows(wikiSpaceId) : !home
}
const placeOf = room => ec.resource.script("component://framework/service/org/moqui/ui/CommsLinks.js").roomPlace(room.chatRoomId)
function isAtHome(room) {
    const {suite, pageParameters} = placeOf(room)
    const [now, theirs] = [households.mode().householdPartyId, pageParameters?.householdPartyId]
    if (suite) return suite === "home" && (!theirs || theirs === now)
    if (room.recordEntityName || room.visibilityEnumId === "CrvUsers" || room.roomTypeEnumId === "CrtPublic") return false
    const {businessesOf} = ec.resource.script("component://mr-mantle/service/mantle/party/HouseholdShares.js")
    return !businessesOf(ec.user.userAccount?.partyId).length
}
// With an error, and true, in a request of HOME: for what a household's pages have no part in, the review and publishing of pages and spaces of one's own
function refused() {
    if (!isHome()) return false
    ec.message.addError(ec.l10n.localize("The pages of a household have no such part"))
    return true
}
;({isHome, inMenu, shared, notes, knows, limitAccess, limitScope, limitBoards, refused})
