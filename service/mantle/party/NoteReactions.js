// The reactions to a communication event (mantle.forum.ForumReaction, one row for a person and a reaction): a post of the forum
// and a note on a record have the same ones. The forum keeps the counts of a post itself (Forum.js); a note's are its rows.
//
// Not inert: it reads and writes with authorization off. The caller checks that the user may read the event and react to it.
const {find, call} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const REACTION = "mantle.forum.ForumReaction"
const KEYS = ["like", "thanks", "insightful", "agree", "laugh"]

// {communicationEventId: [{reactionKey, partyIds}]}, in the order of KEYS and each reaction's people by when they reacted.
function byEvent(communicationEventIds) {
    const result = {}
    if (!communicationEventIds.length) return result
    for (const row of find(REACTION, {}).condition("communicationEventId", "in", communicationEventIds).orderBy("createdDate,partyId").list()) {
        const list = (result[row.communicationEventId] ??= KEYS.map(reactionKey => ({reactionKey, partyIds: []})))
        list.find(item => item.reactionKey === row.reactionKey)?.partyIds.push(row.partyId)
    }
    for (const id of Object.keys(result)) result[id] = result[id].filter(item => item.partyIds.length)
    return result
}
// The person's reaction is there or not after it: repeating it changes nothing, also when both are asked for at once, as the
// event is locked first.
function set(event, partyId, reactionKey, on) {
    const {communicationEventId} = event
    find("mantle.party.communication.CommunicationEvent", {communicationEventId}).forUpdate(true).one()
    const key = {communicationEventId, partyId, reactionKey}
    if (find(REACTION, key).count() > 0 === on) return
    call((on ? "create#" : "delete#") + REACTION, on
        ? {...key, rootCommEventId: event.rootCommEventId || event.communicationEventId, createdDate: ec.user.nowTimestamp}
        : key)
}

;({KEYS, byEvent, set})
