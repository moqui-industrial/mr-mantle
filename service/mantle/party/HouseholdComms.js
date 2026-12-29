// What Comms is where households are (mr-home plan/design-core-apps.md §7; CommsHousehold.secas.xml). A household has no public room: such a room is every
// user's of the server, so none is found, read or made in its request, and its own room is never one. A mail account at home is one person's own, and its
// mail is on nobody's record but where they put it. The system's own work, with authorization disabled, is not held to the kind of an account.
// CC0 plus patent grant.
const {find, one, text} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const refuse = words => ec.message.addError(ec.l10n.localize(words))

// The household a chat room is of: its own room, or the room of one of its records. Null for any other. It asks nobody's right
function householdOfRoom(chatRoomId) {
    if (!chatRoomId || !households.ids().length) return null
    const {householdOf} = ec.resource.script("component://mr-mantle/service/mantle/record/RecordRoutes.js")
    const own = householdOf("moqui.chat.ChatRoom", chatRoomId)
    if (own) return own
    const room = find("moqui.chat.ChatRoom", {chatRoomId})
        .selectField("recordEntityName,recordId")
        .useCache(true)
        .disableAuthz()
        .one()
    return (room?.recordEntityName && householdOf(room.recordEntityName, room.recordId)) || null
}
// Whether a user lives here and works for no business of the server
function isAtHomeOnly(userId) {
    const partyId = userId ? one("moqui.security.UserAccount", {userId})?.partyId : null
    if (!households.wasInOne(partyId)) return false
    const {businessesOf} = ec.resource.script("component://mr-mantle/service/mantle/party/HouseholdShares.js")
    return !businessesOf(partyId).length
}
// The answer of ChatServices.check#PublicRooms, changed in place. Who has a place at home alone has no public room in any request: one from a
// phone or by a socket is of no household
function limitPublicRooms(results, {chatRoomId}) {
    if (!households.ids().length) return
    const isHome = households.mode() || (!ec.user.isInGroup("ADMIN") && isAtHomeOnly(ec.user.userId))
    if (isHome || householdOfRoom(chatRoomId)) results.available = false
}

// Before create#EmailAccount and update#EmailAccount: no account of several people is made in a household's request, and none that puts the mail of everybody
// known here on their records, which a business reads; nor, whoever makes it, for who is here only at home
function checkMailAccount(parameters) {
    const {emailAccountId, accountKindEnumId, recordFilingEnumId} = parameters
    const account = emailAccountId ? one("moqui.basic.email.EmailAccount", {emailAccountId}) : null
    if (
        households.mode() &&
        !ec.artifactExecution.authzDisabled() &&
        accountKindEnumId === "EakShared" &&
        account?.accountKindEnumId !== "EakShared"
    )
        return refuse("A mail account at home is one person's own")
    // one that several people have already is changed as it is at work
    if (account?.accountKindEnumId === "EakShared" && [undefined, null, "", "EakShared"].includes(accountKindEnumId)) return
    const isChosen = !account || text(accountKindEnumId) || text(recordFilingEnumId)
    const ownerUserId = account ? account.ownerUserId : text(parameters.ownerUserId) || ec.user.userId
    if (isChosen && (households.mode() || isAtHomeOnly(ownerUserId))) parameters.recordFilingEnumId = "ErfLinkedOnly"
}
// Before add#EmailAccountUser
function checkMailMember() {
    if (households.mode() && !ec.artifactExecution.authzDisabled()) refuse("A mail account at home is one person's own")
}

;({householdOfRoom, limitPublicRooms, checkMailAccount, checkMailMember})
