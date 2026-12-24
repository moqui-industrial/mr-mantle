/* Who leads a component of a project: its party in the role Default Assignee, one at a time, whom a new item of the component is
 * assigned to when no one is chosen. Those who manage the project choose them (create#Component, update#Milestone leadPartyId)
 * of those who work on it. CC0 plus patent grant. */
const PARTY = "mantle.work.effort.WorkEffortParty"
const LEAD = "DefaultAssignee"
// the roles on a project of those who do not work on it
const OUTSIDE = ["Customer", "CustomerBillTo", "ClientManager", "ClientBilling", "Vendor", "VendorBillFrom", "Watcher"]
const AWAY = ["WeptDeclined", "WeptUnassigned"]
const current = fields =>
    Array.from(
        Object.entries(fields)
            .reduce(
                (find, [name, value]) => find.condition(name, Array.isArray(value) ? "in" : "equals", value),
                ec.entity.find(PARTY)
            )
            .conditionDate("fromDate", "thruDate", null)
            .orderBy("fromDate")
            .disableAuthz()
            .list()
    ).filter(row => !AWAY.includes(row.statusId))
/* Whether the party has a role on the project now that is of those who work on it. */
const worksOn = (projectId, partyId) =>
    current({workEffortId: projectId, partyId}).some(({roleTypeId}) => !OUTSIDE.includes(roleTypeId))
/* The leads of components, a map of the component's id to the party's. */
const leads = componentIds =>
    new Map(
        componentIds.length
            ? current({workEffortId: componentIds, roleTypeId: LEAD}).map(({workEffortId, partyId}) => [workEffortId, partyId])
            : []
    )
/* The lead of a component who works on its project still, else null. */
function leadOf(componentId) {
    const partyId = leads([componentId]).get(componentId)
    const {rootWorkEffortId} =
        ec.entity.find("mantle.work.effort.WorkEffort").condition("workEffortId", componentId).disableAuthz().one() || {}
    return partyId && worksOn(rootWorkEffortId, partyId) ? partyId : null
}
/* Makes the party the component's lead, or with none leaves it without one; false, with an error, when the user may not, or for a
 * party that does not work on the project. */
function setLead(componentId, projectId, partyId) {
    const {requireProject} = ec.resource.script("component://mr-mantle/service/mantle/work/WorkAccess.js")
    if (!requireProject(projectId, "manage")) return false
    if ((leads([componentId]).get(componentId) || null) === (partyId || null)) return true
    if (partyId && !worksOn(projectId, partyId)) {
        ec.message.addError(
            ec.resource.expand("${partyId} does not work on project ${projectId}: a component's lead is one who does", "", {
                partyId,
                projectId
            })
        )
        return false
    }
    if (partyId)
        ec.service
            .sync()
            .name("mantle.work.WorkEffortServices.replace#WorkEffortParty")
            .parameters({workEffortId: componentId, roleTypeId: LEAD, newPartyId: partyId, statusId: "WeptAssigned"})
            .call()
    else
        ec.resource
            .script("component://mr-mantle/service/mantle/work/WorkPartyPeriods.js")
            .end({workEffortId: componentId, roleTypeId: LEAD})
    return !ec.message.hasError()
}

;({LEAD, OUTSIDE, worksOn, leads, leadOf, setLead})
