// Which tasks are the repairs and the care of a household (mr-home plan/design-home-auto.md §8, §11), and that Maintenance's services alone make one
// of a task or a task of one. A repair is a task of the purpose WepMaintenance that is a household's: the lists of tasks leave it out (WorkScope.js) and
// it opens as no task (record/RecordRoutes.js), so a task that became one by any other service would be nowhere. The rule is the entity's
// (HouseholdTasks.js guard), for a service, a phone, a copy and REST alike. A business's work of this purpose has no such rule.
//
// Not inert: own() counts for what its body calls. CC0 plus patent grant.
const {denied} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const PURPOSE = "WepMaintenance"
const OWN = "RepairTasks|own"
const ONLY_THERE = "A repair is made and changed in Home & Auto"

const isRepair = row =>
    row?.purposeEnumId === PURPOSE && row.workEffortTypeEnumId === "WetTask" && !!households.isHousehold(row.organizationPartyId)
// Runs body as the work of Maintenance's services, which have asked who may
function own(body) {
    const shared = ec.context.sharedMap
    const before = shared[OWN]
    shared[OWN] = true
    try {
        return body()
    } finally {
        shared[OWN] = before
    }
}
// Why a task is not made with these values as a household's; null when it may be as far as this rule goes
const refusal = ({purposeEnumId}) =>
    purposeEnumId === PURPOSE && !ec.context.sharedMap[OWN] ? "REPAIRS_ONLY: " + ec.l10n.localize(ONLY_THERE) : null
// A row of WorkEffort as it is written: a repair before and after, or neither
function guard(row, original) {
    if (ec.context.sharedMap[OWN] || isRepair(row) === isRepair(original)) return
    denied("REPAIRS_ONLY", ec.l10n.localize(ONLY_THERE))
}
;({PURPOSE, isRepair, own, refusal, guard})
