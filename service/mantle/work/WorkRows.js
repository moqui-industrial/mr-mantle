// The rows of a work effort for a service that has answered for it by a check of its own: an event by its people and its calendars
// (EventServices.check#EventAccess, CalendarServices.check#CalendarAccess), other work by WorkAccess.js. The filters of the user's
// grant (WorkScope.js) know neither a calendar's shares and editors nor what a service admits step by step, so these rows are read
// and written past them, in the smallest block: only the rows of the work or the calendar checked, never the whole service, whose
// nested services check their own. CC0.
const lib = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
// A client contact (PROJECT_CLIENT) reads work by the filters of its own set always: a calendar's rules are
// for a company's people.
const isClient = () => !!ec.user.userId && ec.resource.script("component://mr-mantle/service/mantle/Access.js").projectClient()
// Of the parts in work never one of the user's own that does not reach them (WorkGiven.js)
const PARTS = ["mantle.work.effort.WorkEffortParty", "mantle.work.effort.WorkEffortAndParty"]
function find(entity) {
    const found = isClient() ? ec.entity.find(entity) : lib.find(entity)
    const partyId = PARTS.includes(entity) && ec.user.userId ? ec.user.userAccount?.partyId : null
    if (!partyId) return found
    const {partsApart} = ec.resource.script("component://mr-mantle/service/mantle/work/WorkGiven.js")
    const apart = partsApart(partyId).map(part => part.workEffortPartyId)
    const is = ec.entity.conditionFactory
    const none = is.makeCondition("workEffortPartyId", "is-null", null)
    return apart.length ? found.condition(is.makeCondition(none, "or", is.makeCondition("workEffortPartyId", "not-in", apart))) : found
}
// The kinds of work a calendar shows
const isEventType = typeId => ["WetEvent", "WetTimeOff", "WetAvailable"].includes(typeId)
// The smallest block that writes them
function past(action) {
    const wasDisabled = ec.artifactExecution.disableAuthz()
    try {
        return action()
    } finally {
        if (!wasDisabled) ec.artifactExecution.enableAuthz()
    }
}
const save = row => past(() => row.update())
const remove = row => past(() => row.delete())
;({find, past, save, remove, isEventType})
