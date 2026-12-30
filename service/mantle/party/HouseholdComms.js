// What Comms is where households are (mr-home plan/design-core-apps.md §7; CommsHousehold.secas.xml). The apps of a home mount the screens of a business, and
// a page that hides something decides nothing: here the services refuse it, or leave it out. At home there is no public room and none listed for all to ask
// into, no mailbox of a business, and no name of its ring groups, schedules and queues but to who is in them; a mail account is one person's own, and
// its mail is on nobody's record but where they put it. The system's own work, with authorization disabled, is not held to the kind of an account.
// CC0 plus patent grant.
const {find, one, rows, rowsIn, text, unique} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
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
// Whether a user lives here, works for no business of the server and is not of its staff by a group (mantle@household-staff-groups)
function isAtHomeOnly(userId) {
    const partyId = userId ? one("moqui.security.UserAccount", {userId})?.partyId : null
    if (!households.wasInOne(partyId)) return false
    const {businessesOf} = ec.resource.script("component://mr-mantle/service/mantle/party/HouseholdShares.js")
    const isStaff = () =>
        find("moqui.security.UserGroupMember", {userId})
            .condition("userGroupId", "in", households.staffGroups())
            .conditionDate("fromDate", "thruDate", null)
            .list().length > 0
    return !businessesOf(partyId).length && !isStaff()
}
// Whether the request is of a home: "household" in one's request, "person" in any other of who is here only at home, as one from a phone or by a
// socket, which is of no household; null in one of a business
function atHome() {
    if (!ec.user.userId || !households.ids().length) return null
    if (households.mode()) return "household"
    return isAtHomeOnly(ec.user.userId) ? "person" : null
}

// ----- rooms -----
// The answer of ChatServices.check#PublicRooms, changed in place: asked for a public room, and for a private one that is listed for all to ask into
function limitPublicRooms(results, {chatRoomId}) {
    if (atHome() || householdOfRoom(chatRoomId)) results.available = false
}

// ----- mailboxes -----
// Which mailboxes (ContactListServices) are there in this request, by the id: at home none, but for who is here only at home, outside a household's
// request, those that a forum of a business opens to them
function mailboxesHere() {
    const home = atHome()
    if (!home) return () => true
    const isOfForum = contactListId => !!one("mantle.forum.ForumCategory", {contactListId})
    return contactListId => home === "person" && isOfForum(contactListId)
}

// ----- calls -----
const inGroup = (entityName, keyName) => {
    const keys = rows(entityName, {userId: ec.user.userId}).map(row => row[keyName])
    return row => keys.includes(row[keyName])
}
// The answer of CallHandlingServices.get#CallHandling, changed in place: at home the ring groups one is in, and one's own schedules
function limitCallHandling(results) {
    if (!atHome()) return
    results.groupList = Array.from(results.groupList || []).filter(inGroup("moqui.call.RingGroupMember", "ringGroupId"))
    results.scheduleList = Array.from(results.scheduleList || []).filter(schedule => !schedule.shared)
}
// The answer of CallQueueServices.find#TransferQueues, changed in place: at home the queues one takes calls of
function limitQueues(results) {
    if (atHome())
        results.queueList = Array.from(results.queueList || []).filter(inGroup("moqui.call.CallQueueAgent", "callQueueId"))
}
// Before store#CallHandlingRule, whose answer names what the rule sends calls to: at home nobody but whom one may call, and no group or schedule
// that is not offered
function checkCallRule({callHandlingRuleId, targetTypeEnumId, targetId, commsScheduleId}) {
    if (!atHome()) return
    const type =
        targetTypeEnumId || (callHandlingRuleId && one("moqui.call.CallHandlingRule", {callHandlingRuleId})?.targetTypeEnumId)
    const isRefused = () =>
        Array.from(
            ec.service
                .sync()
                .name("org.moqui.chat.ChatServices.get#RefusedUsers")
                .parameters({userIdList: [targetId], hook: "call-target", answerWithAuthzOff: true})
                .call()?.refusedUserIdList || [targetId]
        ).length > 0
    if (targetId && type === "ChtUser" && isRefused()) return refuse("Choose someone else to forward to")
    if (targetId && type === "ChtGroup" && !inGroup("moqui.call.RingGroupMember", "ringGroupId")({ringGroupId: targetId}))
        return refuse("Ring group not found")
    const schedule = commsScheduleId ? one("moqui.call.CommsSchedule", {commsScheduleId}) : null
    if (schedule && !schedule.ownerUserId) refuse("Schedule not found")
}
// Before CallTransferServices.transfer#Call
function checkTransfer({targetType, targetId}) {
    if (targetType === "queue" && atHome() && !inGroup("moqui.call.CallQueueAgent", "callQueueId")({callQueueId: targetId}))
        refuse("Queue not found")
}

// ----- a room of two -----
// The answer of ChatServices.get#RoomsOfTwo, changed in place: a household's own room has the people of the household by its own rule, also while they are two
function keepOwnRooms(results) {
    if (results.roomList?.length && households.ids().length)
        results.roomList = Array.from(results.roomList).filter(({chatRoomId}) => !householdOfRoom(chatRoomId))
}
// The answer of get#RoomAccess, changed in place. A room whose only people are a child who is a guest of a household that theirs does not trust and somebody there,
// a direct one, a private one that a third has left or another that takes in only whom a member adds, stays to be read, and goes on only while they are not kept
// apart (HouseholdReach.js) or once a third person is in it. A public room, one of a record and a household's own go by their own rules
function settleRoom(results) {
    const {room, canPost} = results
    if (!canPost || !room || !households.ids().length) return
    const {roomsOfTwo} = ec.resource.script("component://framework/service/org/moqui/chat/RoomReach.js")
    const userIds = roomsOfTwo([room.chatRoomId]).get(room.chatRoomId) || []
    const people = unique(rowsIn("moqui.security.UserAccount", "userId", userIds).map(account => account.partyId))
    if (people.length !== 2 || people.includes(null) || householdOfRoom(room.chatRoomId)) return
    const {keptApart} = ec.resource.script("component://mr-mantle/service/mantle/party/HouseholdReach.js")
    if (keptApart(people[0]).has(people[1])) results.canPost = false
}

// ----- mail -----
// Before create#EmailAccount and update#EmailAccount in a household's request: no account of several people is made there, and none that puts the mail of
// everybody known here on their records, which a business reads
function checkMailAccount(parameters) {
    if (!households.mode()) return
    const {emailAccountId, accountKindEnumId, recordFilingEnumId} = parameters
    const account = emailAccountId ? one("moqui.basic.email.EmailAccount", {emailAccountId}) : null
    const isShared = account?.accountKindEnumId === "EakShared"
    if (!ec.artifactExecution.authzDisabled() && accountKindEnumId === "EakShared" && !isShared)
        return refuse("A mail account at home is one person's own")
    // one that several people have already is changed as it is at work
    if (isShared && [undefined, null, "", "EakShared"].includes(accountKindEnumId)) return
    if (!account || text(accountKindEnumId) || text(recordFilingEnumId)) parameters.recordFilingEnumId = "ErfLinkedOnly"
}
// Which of an account's mail goes on records by itself as it is filed, by its own choice or kind. None of who is here only at home, also where the
// account is of a time when they were not
function filingOf(account) {
    if (!account || account.accountKindEnumId === "EakInternal") return null
    const isExternal = account.accountKindEnumId === "EakExternal"
    const filing = account.recordFilingEnumId || (isExternal ? "ErfLinkedOnly" : "ErfAllMatches")
    const isOnePersons = account.accountKindEnumId !== "EakShared"
    return filing === "ErfAllMatches" && isOnePersons && households.ids().length && isAtHomeOnly(account.ownerUserId)
        ? "ErfLinkedOnly"
        : filing
}
// The answer of normalize#EmailRule, with an error at home for an action that an application of a business adds: it makes a record of theirs
const OWN_ACTIONS = ["moveToFolder", "addLabel", "markRead", "flag", "forwardTo", "delete", "markSpam", "stopProcessing"]
function checkRuleActions({actionList}) {
    if (Array.from(actionList || []).some(({action}) => !OWN_ACTIONS.includes(action)) && atHome())
        refuse("That action is not available here")
}
// Before add#EmailAccountUser
function checkMailMember() {
    if (households.mode() && !ec.artifactExecution.authzDisabled()) refuse("A mail account at home is one person's own")
}

;({
    householdOfRoom,
    settleRoom,
    keepOwnRooms,
    limitPublicRooms,
    mailboxesHere,
    limitCallHandling,
    limitQueues,
    checkCallRule,
    checkTransfer,
    checkMailAccount,
    filingOf,
    checkRuleActions,
    checkMailMember,
    isAtHomeOnly
})
