/* The lock of a submitted or approved week (the timesheet policy's lock, on by default): TimeServices.check#TimeEntryTimesheet
 * refuses a change of its time, and an operation completed leaves its pieces off it (ProductionShopFloor.js). CC0 plus patent
 * grant. */
const lockOf = partyId =>
    ec.service.sync().name("mantle.work.TimesheetServices.get#TimesheetPolicy").parameters({partyId}).call()?.policy?.lock !== false
function isLocked(timesheetId) {
    if (!timesheetId) return false
    const sheet = ec.entity.find("mantle.work.time.Timesheet").condition("timesheetId", timesheetId).disableAuthz().one()
    return ["TmshCompleted", "TmshApproved"].includes(sheet?.statusId) && lockOf(sheet.partyId)
}
;({isLocked})
