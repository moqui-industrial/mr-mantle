/* The organizations of a project's people: whose manager decides on a person's week (TimesheetServices.get#TimesheetApprovers)
 * and who puts a person on a project (WorkAccess.js). A person's organizations are the internal ones they are an agent, employee
 * or member of, a department or team counting as the organization it is a unit of; one who works for none (a contractor, a
 * supplier's or a client's person) belongs to no organization here, and is managed by the project they work on. CC0 plus patent
 * grant. */
const {toMillis} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
// the relationships of one who works for an organization
const WORKS_FOR = ["PrtAgent", "PrtEmployee", "PrtMember"]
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
    const employers = relationships(partyId, WORKS_FOR)
    return Array.from(new Set(employers.map(id => lineOf(id).find(internal)).filter(id => id)))
}
/* the internal organization of each week of a party (Timesheet.organizationPartyId), (fromDate, thruDate) => its id, with the
 * party's relationships read once: their employer's in that week, else that of other work for an organization, of two the one
 * begun last (in a week with a change of employer the later one's); null for a party that worked for none (a contractor) */
function weekOrganizations(partyId) {
    const worked = Array.from(
        ec.entity
            .find("mantle.party.PartyRelationship")
            .condition("fromPartyId", partyId)
            .condition("relationshipTypeEnumId", "in", WORKS_FOR)
            .orderBy("-fromDate,toPartyId")
            .disableAuthz()
            .list()
    )
    return (fromDate, thruDate) => {
        const [from, thru] = [fromDate, thruDate].map(value => toMillis(value || ec.user.nowTimestamp))
        const during = worked.filter(row => toMillis(row.fromDate) < thru && (!row.thruDate || toMillis(row.thruDate) > from))
        const organization = employee =>
            during
                .filter(row => (row.relationshipTypeEnumId === "PrtEmployee") === employee)
                .map(row => lineOf(row.toPartyId).find(internal))
                .find(id => id)
        return organization(true) || organization(false) || null
    }
}
const weekOrganization = (partyId, fromDate, thruDate) => weekOrganizations(partyId)(fromDate, thruDate)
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
/* whether one of the projects (their rows) is of an organization the person works for no part of, whose managers then have only the
 * project's own entries: with no other approver such a week goes to the person's line managers */
function onOthersProject(partyId, projects) {
    const person = organizationsOf(partyId)
    return person.length > 0 && projects.some(row => row.organizationPartyId && !anyRelated(person, [row.organizationPartyId]))
}
/* one of the first in the group of one of the others */
const anyInGroup = (some, others) => some.some(one => others.some(other => sameGroup(one, other)))
/* whether one who manages a project may put a party on it, by whom the party works for: a party that works for no organization
 * (a client, a contractor), or a person of the group of organizations the user works for (the project's, for a user who works
 * for none) */
function mayPutOn(partyId, userPartyId, organizationPartyId) {
    const theirs = organizationsOf(partyId)
    const own = organizationsOf(userPartyId)
    const bases = own.length || !organizationPartyId ? own : [organizationPartyId]
    return !theirs.length || !bases.length || anyInGroup(theirs, bases)
}
/* the organizations of projects (their ids) */
function organizationsOfProjects(workEffortIds) {
    const ids = Array.from(workEffortIds || [])
    if (!ids.length) return []
    const rows = ec.entity
        .find("mantle.work.effort.WorkEffort")
        .condition("workEffortId", "in", ids)
        .condition("organizationPartyId", "is-not-null", null)
        .selectField("organizationPartyId")
        .distinct(true)
        .disableAuthz()
        .list()
    return Array.from(rows, row => row.organizationPartyId)
}
/* of the persons given (those who keep time, or hold a skill or a role), the ones a look-up of people for projects offers the
 * user: one who works for an organization when it is in the group of the user's own (as mayPutOn), or for a user who works for
 * none, of the project's (organizationPartyId), and with no project named, of the organization they selected or of the projects
 * they manage; one who works for none (a contractor), unless the open projects they are on are other organizations' alone and
 * the user sees none of them. Every one for an administrator of all projects, in a call with no user and with authorization
 * off, so it is asked before its caller turns authorization off. */
function offered(partyIds, organizationPartyId) {
    const people = Array.from(partyIds || [], String)
    if (!people.length || !ec.user.userId || ec.artifactExecution.authzDisabled()) return people
    const info = ec.service.sync().name("mantle.work.ProjectServices.get#VisibleProjectInfo").call() || {}
    if (info.allProjects) return people
    const self = ec.user.userAccount?.partyId || null
    const employers = new Map(people.map(id => [id, organizationsOf(id)]))
    const none = people.filter(id => !employers.get(id).length)
    const visible = new Set(Array.from(info.visibleProjectIds || []))
    const own = new Set(Array.from(info.orgIds || []))
    const theirs = new Set()
    const reached = new Set()
    if (none.length)
        for (const row of ec.entity
            .find("mantle.work.effort.WorkEffortAndParty")
            .condition("partyId", "in", none)
            .condition("workEffortTypeEnumId", "WetProject")
            .condition("statusId", "not-in", ["WeClosed", "WeCancelled"])
            .conditionDate("fromDate", "thruDate", null)
            .disableAuthz()
            .list()) {
            theirs.add(row.partyId)
            if (visible.has(row.workEffortId) || (row.organizationPartyId && own.has(row.organizationPartyId))) reached.add(row.partyId)
        }
    const contractors = new Set(none.filter(id => reached.has(id) || !theirs.has(id)))
    let bases = organizationsOf(self)
    if (!bases.length)
        bases = organizationPartyId ? [organizationPartyId] : [...own, ...organizationsOfProjects(info.managedProjectIds)]
    return people.filter(id => id === self || contractors.has(id) || anyInGroup(employers.get(id), bases))
}
;({WORKS_FOR, organizationsOf, weekOrganization, weekOrganizations, managesWeek, onOthersProject, mayPutOn, offered})
