/* The lock of a submitted or approved week (the timesheet policy's lock, on by default): TimeServices.check#TimeEntryTimesheet
 * refuses a change of its time, and an operation completed leaves its pieces off it (ProductionShopFloor.js). And the revision of
 * a week, which its approver's decision names (TimesheetServices approve# and return#Timesheet). CC0 plus patent grant. */
const {find, requireRevision} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const SHEET = "mantle.work.time.Timesheet"
const ENTRY = "mantle.work.time.TimeEntry"
const lockOf = partyId =>
    ec.service.sync().name("mantle.work.TimesheetServices.get#TimesheetPolicy").parameters({partyId}).call()?.policy?.lock !== false
// The week is locked until the transaction ends, so that its approval waits for a change of its time under way, and the change
// for the approval.
function isLocked(timesheetId) {
    if (!timesheetId) return false
    const sheet = find(SHEET, {timesheetId}).forUpdate(true).one()
    return ["TmshCompleted", "TmshApproved"].includes(sheet?.statusId) && lockOf(sheet.partyId)
}
// What an approver decides about: whose time, on what, when, how long and of which kind (billable or not). A comment does not
// count, nor what an hour is paid or billed at, which those who manage money still set on a submitted week.
const decidedFields = [
    "timeEntryId",
    "partyId",
    "workEffortId",
    "workTypeEnumId",
    "rateTypeEnumId",
    "fromDate",
    "thruDate",
    "hours",
    "breakHours",
    "pieceCount"
]
// The revision of a week with its entries, each read with decidedFields.
function revisionOf(sheet, entries) {
    const values = (row, fields) => fields.map(field => (row[field] == null ? null : String(row[field])))
    const lines = Array.from(entries, row => values(row, decidedFields)).sort((a, b) => (a[0] < b[0] ? -1 : 1))
    return "v1:" + ec.resource.digestText(JSON.stringify([values(sheet, ["partyId", "fromDate", "thruDate"]), lines]), "sha256")
}
const revisionNow = sheet => revisionOf(sheet, find(ENTRY, {timesheetId: sheet.timesheetId}).list())
// A decision of a submitted week is of the revision that its approver read, and of a week still submitted: the week is locked for
// the decision's transaction. Check the caller's right first.
function requireRead(timesheetId, recordRevision) {
    const sheet = find(SHEET, {timesheetId}).forUpdate(true).one()
    const revision = sheet?.statusId === "TmshCompleted" ? revisionNow(sheet) : null
    requireRevision("This week changed since it was read; open it again", recordRevision, revision)
}
;({isLocked, decidedFields, revisionOf, revisionNow, requireRead})
