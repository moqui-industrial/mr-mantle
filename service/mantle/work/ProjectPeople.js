/* The organizations of a project's people: whose manager decides on a person's week (TimesheetServices.get#TimesheetApprovers)
 * and who puts a person on a project (WorkAccess.js). A person's organizations are the internal ones they are an agent, employee
 * or member of, a department or team counting as the organization it is a unit of; one who works for none (a contractor, a
 * supplier's or a client's person) belongs to no organization here, and is managed by the project they work on. CC0 plus patent
 * grant. */
const relationships = (partyId, kinds) =>
    Array.from(
        ec.entity
            .find("mantle.party.PartyRelationship")
            .condition("fromPartyId", partyId)
            .condition("relationshipTypeEnumId", "in", kinds)
            .conditionDate("fromDate", "thruDate", null)
            .useCache(true)
            .disableAuthz()
            .list()
    ).map(row => row.toPartyId)
const internal = partyId =>
    !!ec.entity
        .find("mantle.party.PartyRole")
        .condition({partyId, roleTypeId: "OrgInternal"})
        .useCache(true)
        .disableAuthz()
        .one()
/* an organization and those it is a part of (PrtOrgRollup, child to parent), itself first, at most ten levels */
function lineOf(organizationPartyId) {
    const line = [organizationPartyId]
    while (line.length <= 10) {
        const parent = relationships(line[line.length - 1], ["PrtOrgRollup"])[0]
        if (!parent || line.includes(parent)) break
        line.push(parent)
    }
    return line
}
/* the internal organizations a party works for */
function organizationsOf(partyId) {
    if (!partyId) return []
    const employers = relationships(partyId, ["PrtAgent", "PrtEmployee", "PrtMember"])
    return Array.from(new Set(employers.map(id => lineOf(id).find(internal)).filter(id => id)))
}
/* one is the other or a part of it */
const related = (one, other) => lineOf(one).includes(other) || lineOf(other).includes(one)
const anyRelated = (some, others) => some.some(one => others.some(other => related(one, other)))
/* both parts of one top-level organization, whose people reach each other (PartyReach.js) */
const sameGroup = (one, other) => lineOf(one).pop() === lineOf(other).pop()

/* whether a project's manager decides on a person's whole week: a person of no organization; one who works for the project's
 * organization (project: its row); or one who works for an organization the manager works for. On a project of no organization a
 * manager of none does too. Another organization's person keeps the week to their own organization: this project's managers have
 * the project's own entries alone (TimeServices.check#TimeEntryPerson, find#TimeEntries). */
function managesWeek(partyId, managerPartyId, project) {
    const person = organizationsOf(partyId)
    if (!person.length) return true
    const organizationPartyId = project?.organizationPartyId
    if (organizationPartyId && anyRelated(person, [organizationPartyId])) return true
    const manager = organizationsOf(managerPartyId)
    return manager.length ? anyRelated(person, manager) : !organizationPartyId
}
/* whether one who manages a project may put a party on it, by whom the party works for: a party that works for no organization
 * (a client, a contractor), or a person of the group of organizations the user works for (the project's, for a user who works
 * for none) */
function mayPutOn(partyId, userPartyId, organizationPartyId) {
    const theirs = organizationsOf(partyId)
    const own = organizationsOf(userPartyId)
    const bases = own.length || !organizationPartyId ? own : [organizationPartyId]
    return !theirs.length || !bases.length || theirs.some(one => bases.some(other => sameGroup(one, other)))
}
;({organizationsOf, managesWeek, mayPutOn})
