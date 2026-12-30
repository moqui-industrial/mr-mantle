// Who runs a payroll period with PayrollServices (process#TimePeriodPay, process#EmploymentPay, reopen#PayrollPeriod, the approval
// of its invoices, its payments and the amounts they read), which take in all of an employment's time: for a person's call
// (EntityLib.personCall; a Mantle service beneath has been asked, and a job with no user passes) a payroll reader (PAYROLL_VIEW)
// whose People scope has the employer, and an editor (PAYROLL_EDIT) for a change. Another employer's period or employment is a
// missing one. CC0 plus patent grant.
// hemp: mr-mantle:process/ProcessPayrollPeriod
const {one, personCall, denied} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")

// p: timePeriodId; partyRelationshipId of the one employment, or employment as a map; edit for a change
function requireEmployer(p) {
    if (!personCall()) return
    const {capabilities, organizationPartyIds} = ec.resource
        .script("component://mr-mantle/service/mantle/humanres/People.js")
        .scopeOf()
    if (!capabilities.payrollView || (p.edit && !capabilities.payrollEdit))
        denied("PERMISSION_DENIED", p.edit ? "Processing pay needs PAYROLL_VIEW and PAYROLL_EDIT" : "Reading pay needs PAYROLL_VIEW")
    const employers = [one("mantle.party.time.TimePeriod", {timePeriodId: p.timePeriodId})?.partyId]
    const partyRelationshipId = p.employment ? p.employment.partyRelationshipId : p.partyRelationshipId
    if (p.employment) employers.push(p.employment.toPartyId)
    if (p.employment || partyRelationshipId)
        employers.push(partyRelationshipId ? one("mantle.party.PartyRelationship", {partyRelationshipId})?.toPartyId : null)
    if (!employers.every(partyId => organizationPartyIds.includes(partyId)))
        denied("RECORD_UNAVAILABLE", "The pay period or the employment is not available")
}
// A tax statement sums the pay the user finds, which is none without PAYROLL_VIEW (PeopleRecords.js pay): refused then, not a
// statement of zero. A caller that checked its user reads with authorization off.
function requirePayReader() {
    if (ec.user.userId && !ec.artifactExecution.authzDisabled() && !ec.user.hasPermission("PAYROLL_VIEW"))
        denied("PERMISSION_DENIED", "Reading pay needs PAYROLL_VIEW")
}
;({requireEmployer, requirePayReader})
