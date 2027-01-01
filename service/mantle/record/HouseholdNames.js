// What a notice calls a record of a household that is no task: by its own name, as nobody at home knows a thing by its id. The sender of the notice names it only to who may open
// it (send#RecordNotices). Null for a record of no household, and for one of another kind. CC0 plus patent grant.
const {one} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {boxLabel} = ec.resource.script("component://mr-mantle/service/mantle/product/BelongingAccess.js")
const NAMES = {
    "mantle.request.Request": ["requestId", row => row.requestName],
    "mantle.product.asset.Asset": ["assetId", row => row.assetName],
    "mantle.facility.Facility": ["facilityId", row => row.facilityName],
    "mantle.product.asset.Container": ["containerId", boxLabel]
}
function nameOf(recordEntityName, recordId) {
    if (!Object.hasOwn(NAMES, recordEntityName)) return null
    const {householdOf} = ec.resource.script("component://mr-mantle/service/mantle/record/RecordRoutes.js")
    if (!householdOf(recordEntityName, recordId)) return null
    const [key, name] = NAMES[recordEntityName]
    const row = one(recordEntityName, {[key]: recordId})
    return (row && name(row)) || null
}
;({nameOf})
