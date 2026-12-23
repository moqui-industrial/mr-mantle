// Who takes part in a message (a communication event): the party that sent it, its To party and each party with a
// CommunicationEventParty row of it. The message screens (My Account and Party > Messages in mr-marble) open and change only a
// message the user takes part in; reply#CommunicationEvent answers a Message only for one who does, or who reads its mailbox.
const EVENT = "mantle.party.communication.CommunicationEvent"
function takesPart(event, partyId) {
    if (!event || !partyId) return false
    if (event.fromPartyId === partyId || event.toPartyId === partyId) return true
    return (
        ec.entity
            .find(EVENT + "Party")
            .condition({communicationEventId: event.communicationEventId, partyId})
            .count() > 0
    )
}
// A thread by its root: one who takes part in one message of it
function inThread(rootCommEventId, partyId) {
    if (!partyId) return false
    const {conditionFactory} = ec.entity
    const own = ["fromPartyId", "toPartyId"].map(field => conditionFactory.makeCondition(field, "equals", partyId))
    return (
        ec.entity.find(EVENT).condition({rootCommEventId}).condition(conditionFactory.makeCondition(own, "or")).count() > 0 ||
        ec.entity
            .find(EVENT + "PartyAndEvent")
            .condition({rootCommEventId, partyId})
            .count() > 0
    )
}
// That the user takes part in the message, and in the thread, that a request names: an error otherwise
function requireOwn(communicationEventId, rootCommEventId) {
    const partyId = ec.user.userAccount?.partyId
    const own = id => takesPart(ec.entity.find(EVENT).condition("communicationEventId", id).one(), partyId)
    if (communicationEventId && !own(communicationEventId))
        throw new Error(`Message ${communicationEventId} is not one of yours`)
    if (rootCommEventId && !own(rootCommEventId) && !inThread(rootCommEventId, partyId))
        throw new Error(`Message thread ${rootCommEventId} is not one of yours`)
}
;({takesPart, requireOwn})
