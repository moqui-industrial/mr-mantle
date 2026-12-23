// Who takes part in a message (a communication event): the party that sent it, its To party and each party with a
// CommunicationEventParty row of it. The message screens (My Account and Party > Messages in mr-marble) open and change only a
// message the user takes part in; reply#CommunicationEvent answers a Message only for one who does, or who reads its mailbox; and
// find#PartyCommunicationEvents (a party's timeline) lists the Messages of a person who works for us to those who do.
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
// Whether a person works, or worked, for one of our organizations: an agent, an employee or a member of an internal one, of any date
function worksForUs(partyId) {
    if (!ec.entity.find("mantle.party.Person").condition({partyId}).disableAuthz().count()) return false
    const organizationIds = Array.from(
        ec.entity
            .find("mantle.party.PartyRelationship")
            .condition("fromPartyId", partyId)
            .condition("relationshipTypeEnumId", "in", ["PrtAgent", "PrtEmployee", "PrtMember"])
            .selectField("toPartyId")
            .distinct(true)
            .disableAuthz()
            .list()
    ).map(row => row.toPartyId)
    return (
        organizationIds.length > 0 &&
        ec.entity
            .find("mantle.party.PartyRole")
            .condition("partyId", "in", organizationIds)
            .condition("roleTypeId", "OrgInternal")
            .disableAuthz()
            .count() > 0
    )
}
// the most Messages with several recipients one list asks for by id, the newest
const sharedLimit = 1000
// The condition on a party's events (CommunicationEventPartyAndPurpose) that keeps a person's own correspondence out of what
// others read: of a person who works for us (worksForUs), a Message is listed to a user who takes part in it, or when it was
// filed on the person (their _NA_ row, link#CommunicationEventRecord). Null for a customer or a supplier, whose messages are
// the history everyone who sees them reads, for the person themselves, and for work with no user and authorization off.
function timelineCondition(partyId) {
    const me = ec.user.userAccount?.partyId || null
    if (me === partyId || (!ec.user.userId && ec.artifactExecution.authzDisabled()) || !worksForUs(partyId)) return null
    const {conditionFactory} = ec.entity
    const shown = [
        conditionFactory.makeCondition("communicationEventTypeId", "not-equals", "Message"),
        conditionFactory.makeCondition(
            [
                conditionFactory.makeCondition("recipientPartyId", "equals", partyId),
                conditionFactory.makeCondition("recipientRoleTypeId", "equals", "_NA_")
            ],
            "and"
        )
    ]
    if (me) {
        for (const field of ["fromPartyId", "toPartyId"]) shown.push(conditionFactory.makeCondition(field, "equals", me))
        // the user is one of several recipients: of a Message from or to the person, or of one that has them both
        const ids = find =>
            Array.from(
                find
                    .condition({partyId: me, communicationEventTypeId: "Message"})
                    .selectField(["communicationEventId", "entryDate"])
                    .orderBy("-entryDate")
                    .limit(sharedLimit)
                    .disableAuthz()
                    .list()
            ).map(row => row.communicationEventId)
        const ofPerson = ["fromPartyId", "toPartyId"].map(field => conditionFactory.makeCondition(field, "equals", partyId))
        const shared = new Set(
            ids(
                ec.entity
                    .find(EVENT + "PartyAndEvent")
                    .condition(conditionFactory.makeCondition(ofPerson, "or"))
                    .condition(conditionFactory.makeCondition("fromPartyId", "not-equals", me, true))
                    .condition(conditionFactory.makeCondition("toPartyId", "not-equals", me, true))
            ).concat(ids(ec.entity.find(EVENT + "PartyPair").condition("otherPartyId", partyId)))
        )
        if (shared.size) shown.push(conditionFactory.makeCondition("communicationEventId", "in", Array.from(shared)))
    }
    return conditionFactory.makeCondition(shown, "or")
}
;({takesPart, requireOwn, timelineCondition})
