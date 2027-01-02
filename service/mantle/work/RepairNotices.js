// What the people of a household are told of its repairs and care (mr-home plan/design-home-auto.md §1.3, §8.1): a problem that somebody
// reported, work that somebody gave them, took over or finished, and planned care that is due. Each has a topic of its own (data/10-seed/HouseholdRepairs.xml) and
// none of a business's (RequestTriage, MaintenanceWork, MaintenanceDue): who is in both reads and turns off each where it belongs. The link
// of each topic is the application's (NotificationTopicLink), by recordEntityName and recordId. Who did it is not told of it. What a title
// names is in the message and never in the title's own text, as it is what people wrote. A notice that fails is logged, and what it tells
// of stays. CC0 plus patent grant.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const maintenanceAccess = ec.resource.script("component://mr-mantle/service/mantle/work/MaintenanceAccess.js")
const {closed} = ec.resource.script("component://framework/service/org/moqui/impl/AccountMail.js")
const {rowsIn} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {one} = lib
const REQUEST = "mantle.request.Request"
const WORK = "mantle.work.effort.WorkEffort"

const me = () => ec.user.userAccount?.partyId || null
const nameOf = partyId => (partyId ? lib.partyName(partyId, {stored: true}) : "")
// Told to these accounts but for those of whoever does it, and to nobody who listens to all of a topic. Out: the users told
function send(topic, accounts, recordEntityName, recordId, message, title) {
    const userIds = accounts.filter(row => row.userId !== ec.user.userId && row.partyId !== me()).map(row => row.userId)
    if (!userIds.length) return []
    try {
        const notice = ec
            .makeNotificationMessage()
            .topic(topic)
            .userIds(userIds)
            .directOnly(true)
            .message({recordEntityName, recordId, ...message})
            .title(title)
        if (recordId) notice.record(recordEntityName, recordId)
        notice.send()
        return userIds
    } catch (error) {
        ec.logger.error(`The notice ${topic} of ${recordEntityName} ${recordId} was not sent: ${error?.message ?? error}`)
        return []
    }
}
// A problem that was reported, to who plans the household's repairs. targetName: the thing or place, null for none
function reported(request, targetName) {
    const {requestId, organizationPartyId} = request
    const message = {
        organizationPartyId,
        personName: nameOf(request.filedByPartyId),
        problemName: request.requestName || "",
        targetName: targetName || ""
    }
    return send(
        "HouseholdProblemReported",
        maintenanceAccess.holders(organizationPartyId, "MAINTENANCE_PLAN").filter(row => row.partyId !== request.filedByPartyId),
        REQUEST,
        requestId,
        message,
        targetName
            ? "${personName} reported a problem with ${targetName}: ${problemName}"
            : "${personName} reported a problem: ${problemName}"
    )
}
// A repair or planned care (its work order's row of WorkEffort) that somebody gave to these people
function given(work, targetName, partyIds) {
    const accounts = Array.from(rowsIn("moqui.security.UserAccount", "partyId", partyIds)).filter(row => !closed(row))
    return send(
        "HouseholdRepairGiven",
        accounts,
        WORK,
        work.workEffortId,
        {
            organizationPartyId: work.organizationPartyId,
            personName: nameOf(me()),
            workName: work.workEffortName || targetName,
            targetName
        },
        "${personName} gave you this to do: ${workName} (${targetName})"
    )
}
// A repair or care that somebody else has now, to who had it: to who still sees it with its name and its link, and to anybody else with neither
function passedOn(work, targetName, partyIds, newPartyId) {
    const {organizationPartyId, workEffortId} = work
    const accounts = Array.from(rowsIn("moqui.security.UserAccount", "partyId", partyIds)).filter(row => !closed(row))
    const seeing = new Set(maintenanceAccess.holders(organizationPartyId, "MAINTENANCE_VIEW").map(row => row.userId))
    const named = {organizationPartyId, personName: nameOf(newPartyId), workName: work.workEffortName || targetName, targetName}
    return [
        ...send(
            "HouseholdRepairGiven",
            accounts.filter(row => seeing.has(row.userId)),
            WORK,
            workEffortId,
            named,
            "${personName} has this now instead of you: ${workName} (${targetName})"
        ),
        ...send(
            "HouseholdRepairGiven",
            accounts.filter(row => !seeing.has(row.userId)),
            null,
            null,
            {organizationPartyId},
            "Somebody else has a repair now that was given to you"
        )
    ]
}
// A repair or care that somebody else finished, however it went, or dropped, to who has it
function ended(work, targetName, partyIds, title) {
    const accounts = Array.from(rowsIn("moqui.security.UserAccount", "partyId", partyIds)).filter(row => !closed(row))
    return send(
        "HouseholdRepairGiven",
        accounts,
        WORK,
        work.workEffortId,
        {
            organizationPartyId: work.organizationPartyId,
            personName: nameOf(me()),
            workName: work.workEffortName || targetName,
            targetName
        },
        title
    )
}
const finished = (work, targetName, partyIds) =>
    ended(work, targetName, partyIds, "${personName} finished this for you: ${workName} (${targetName})")
const dropped = (work, targetName, partyIds) =>
    ended(work, targetName, partyIds, "${personName} dropped this, and you need not do it: ${workName} (${targetName})")
// Planned care that is due, to who plans the household's repairs
function due(organizationPartyId, workEffortId, targetName) {
    const workName = one(WORK, {workEffortId})?.workEffortName || targetName
    return send(
        "HouseholdCareDue",
        maintenanceAccess.holders(organizationPartyId, "MAINTENANCE_PLAN"),
        WORK,
        workEffortId,
        {organizationPartyId, workName, targetName},
        "It is time for this: ${workName} (${targetName})"
    )
}

;({reported, given, passedOn, finished, dropped, due})
