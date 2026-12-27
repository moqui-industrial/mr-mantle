// The People records of a person in a party merge (mantle.party.DuplicateServices merge#Parties): the surviving person gets those of
// the merged one.
// - The preview (party/PartyMerge.js, which the merge asks too) runs requireRights, then check. The first refuses who may not merge
//   such records, before the second says anything of them; that refuses two that cannot be one person's. Neither changes anything.
// - The merge runs holdApprovals and nameEmployments before its moves, move among them, and at its end the function that
//   holdApprovals gave. Once it is committed, routeAgain.
// Most rows name the person beside an employment, which is a PartyRelationship and moves with its id. Their party fields move, and
// no amount, date or state of theirs: what was paid, taxed, worked or decided stays the evidence it was, also where the two were
// employed at one time in the past. Two rows that one person has once are joined: a skill, a reminder, the tax details and an open
// week of time. Two holds of one employer stay two, as each has its own reason, and the records are held until both have ended.
// Pay finds the employment of an hour and of a rate by the person. For the time in which the other one was employed the merge writes it
// on them (nameEmployments), or on an hour that it was done outside an employment, so that each employment is paid its own hours at its
// own rate, and an hour that no payroll paid is paid by none.
// hemp: mr-mantle:process/MergeParties
const {find, one, text, unique} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {ms, denied, reasonCode} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const script = path => ec.resource.script("component://mr-mantle/service/mantle/" + path)
const {overlaps} = script("PeriodGuard.js")

const RELATIONSHIP = "mantle.party.PartyRelationship"
const EMPLOYMENT = "mantle.humanres.employment.Employment"
const ASSIGNMENT = "mantle.humanres.employment.EmploymentAssignment"
const CHANGE = "mantle.humanres.employment.EmploymentChange"
const EMPLOYEE = "mantle.humanres.employment.Employee"
const REVIEW = "mantle.humanres.ability.PerformanceReview"
const STEP = "mantle.humanres.ability.PerformanceReviewStep"
const TRAINING = "mantle.humanres.ability.PersonTraining"
const SESSION = "mantle.humanres.ability.TrainingSession"
const SKILL = "mantle.humanres.ability.PartySkill"
const RATE = "mantle.humanres.rate.RateAmount"
const PAYSLIP = "mantle.humanres.payroll.Payslip"
const RUN = "mantle.humanres.payroll.PayrollRun"
const RUN_EMPLOYMENT = "mantle.humanres.payroll.PayrollRunEmployment"
const PAY_GROUP = "mantle.humanres.payroll.PayrollGroup"
const PAY_TERM = "mantle.humanres.payroll.PayrollComponentTerm"
const INPUT_SOURCE = "mantle.humanres.payroll.PayrollInputSource"
const TIMESHEET = "mantle.work.time.Timesheet"
const TIME_ENTRY = "mantle.work.time.TimeEntry"
const REMINDER = "mantle.work.effort.WorkEffortReminder"
const APPROVAL = "mantle.approval.Approval"
const DECISION = "mantle.approval.ApprovalDecision"
const CONTRIBUTOR = "mantle.approval.ApprovalContributor"
const POLICY = "mantle.approval.ApprovalPolicy"
const PARTICIPATION = "mantle.request.support.ServiceTeamParticipation"
const MESSAGE_RECORD = "mantle.party.communication.CommunicationEventRecord"
const FOLLOWER = "mantle.record.RecordFollower"
const INVITATION = "mantle.party.FormInvitation"
const APPLICATION = "mantle.humanres.employment.EmploymentApplication"

// The rows whose party fields move as they are, with the fields. Time entries, and the rows with the person in their key, have a
// part of their own below.
const MOVED = [
    [ASSIGNMENT, "partyId", "managerPartyId"],
    [CHANGE, "partyId", "managerPartyId"],
    ["mantle.humanres.employment.EmploymentLeave", "approverPartyId"],
    ["mantle.humanres.employment.EmploymentLetter", "partyId"],
    ["mantle.humanres.employment.PersonnelRecordHold", "partyId"],
    [APPLICATION, "applyingPartyId", "referredByPartyId", "approverPartyId"],
    ["mantle.humanres.recruitment.EmploymentOffer", "partyId", "managerPartyId"],
    ["mantle.humanres.recruitment.JobOpening", "ownerPartyId"],
    ["mantle.humanres.checklist.EmploymentChecklist", "partyId"],
    ["mantle.humanres.checklist.ChecklistStep", "assigneePartyId"],
    ["mantle.humanres.leave.LeavePolicyAssignment", "partyId"],
    ["mantle.humanres.leave.LeaveAllocation", "partyId"],
    ["mantle.humanres.leave.LeaveLedgerEntry", "partyId"],
    ["mantle.humanres.leave.LeaveRequest", "partyId"],
    ["mantle.humanres.attendance.AttendanceDay", "partyId"],
    ["mantle.humanres.attendance.AttendancePunch", "partyId"],
    ["mantle.humanres.attendance.AttendanceCorrection", "partyId"],
    ["mantle.humanres.attendance.AttendanceImportRow", "partyId"],
    ["mantle.humanres.attendance.KioskBadge", "partyId"],
    ["mantle.humanres.schedule.ShiftAssignment", "partyId"],
    [TIMESHEET, "partyId"],
    ["mantle.humanres.expense.ExpenseClaim", "partyId"],
    ["mantle.humanres.expense.EmployeeAdvance", "partyId"],
    [REVIEW, "partyId", "managerPartyId"],
    [STEP, "partyId", "requestedByPartyId"],
    ["mantle.humanres.ability.PerformanceNote", "partyId", "authorPartyId"],
    ["mantle.humanres.ability.PersonGoal", "partyId"],
    [TRAINING, "partyId"],
    ["mantle.humanres.ability.PersonTrainingResult", "assessorPartyId"],
    [SESSION, "trainerPartyId"],
    ["mantle.humanres.ability.PartySkillEvaluation", "partyId", "assessorPartyId"],
    ["mantle.humanres.ability.PartyQualification", "partyId"],
    ["mantle.humanres.ability.PartyResume", "partyId"],
    [RATE, "partyId"],
    ["mantle.humanres.payroll.PayrollAssignment", "partyId"],
    ["mantle.humanres.payroll.PayrollTaxProfile", "partyId"],
    ["mantle.humanres.payroll.PayrollInput", "partyId"],
    [RUN_EMPLOYMENT, "partyId"],
    [PAYSLIP, "partyId"],
    ["mantle.humanres.payroll.PayrollObligation", "partyId", "payeePartyId"],
    ["mantle.humanres.payroll.PayrollRecovery", "partyId"],
    ["mantle.humanres.payroll.PayrollExchangeRow", "partyId"],
    // who is paid what is held back from somebody's pay
    [PAY_TERM, "payeePartyId"],
    [PAY_GROUP, "localizationPayeePartyId"],
    ["mantle.humanres.employment.PayrollAdjustment", "payeePartyId"],
    ["mantle.humanres.employment.EmploymentPayDetail", "payeePartyId"],
    ["mantle.other.tax.TaxStatement", "partyId"],
    ["mantle.party.PartyBadge", "partyId"],
    // who a request is about, asked and decided, so that nobody decides their own, and the rules that name who decides
    [APPROVAL, "subjectPartyId", "requestedByPartyId"],
    [DECISION, "decidedByPartyId"],
    [CONTRIBUTOR, "partyId"],
    ["mantle.approval.ApprovalStepContributor", "partyId"],
    [POLICY, "subjectPartyId", "approverPartyId", "alternatePartyId"],
    // the time planned for a person on a project, and how an agent takes the cases of a service team
    ["mantle.work.effort.WorkEffortAllocation", "partyId"],
    [PARTICIPATION, "partyId", "substitutePartyId"]
]

// The rows that match, in the order of their key: a list matches each of its values, and an empty one no row.
const rowsWhere = (entity, conditions) => {
    const single = Object.entries(conditions).filter(([, value]) => !Array.isArray(value))
    const lists = Object.entries(conditions).filter(([, value]) => Array.isArray(value))
    if (lists.some(([, values]) => !values.length)) return []
    const query = lists.reduce(
        (found, [name, values]) => found.condition(name, "in", values),
        find(entity, Object.fromEntries(single))
    )
    return Array.from(query.orderByKey().list())
}
const now = () => ms(ec.user.nowTimestamp)
const endOf = row => ms(row.thruDate) ?? Infinity
// Whether two periods share time from now on: what they shared before is the past of one person, and stands.
const overlapToCome = (a, b) => overlaps(a, b) && Math.min(endOf(a), endOf(b)) > now()
const same = (a, b, fields) => fields.every(name => text(a[name]) === text(b[name]))
const employmentsOf = conditions => rowsWhere(RELATIONSHIP, {...conditions, relationshipTypeEnumId: "PrtEmployee"})
// Those that People has, of the relationships as an employee: a contact who works for a customer has one too, and no Employment.
function recorded(employments) {
    const ids = rowsWhere(EMPLOYMENT, {partyRelationshipId: employments.map(row => row.partyRelationshipId)})
    const known = new Set(ids.map(row => row.partyRelationshipId))
    return employments.filter(row => known.has(row.partyRelationshipId))
}

// ===== the employment of a rate and of an hour =====
// A rate that a pay run pays by (PayrollRuns.js): the person's own, for no project. Of those in effect that name the run's employer
// or none, the run takes the newest of the unit, whatever its type.
const paysBy = rate => rate.ratePurposeEnumId === "RaprVendor" && !rate.workEffortId
// The employer a pay rate is of: the one it names; else, where the other person has another employer, the only one its person had in
// its time, which nameEmployments writes on it. Null when that does not tell.
function employerOf(rate, employments) {
    if (rate.organizationPartyId) return rate.organizationPartyId
    const ids = unique(
        employments.filter(row => row.fromPartyId === rate.partyId && overlaps(row, rate)).map(row => row.toPartyId)
    )
    const another = employments.some(row => row.fromPartyId !== rate.partyId && row.toPartyId !== ids[0])
    return ids.length === 1 && another ? ids[0] : null
}
// Whether a pay rate that names no employer covered several of its person's, so that it cannot name one, and would pay at an employer
// of the other person that is none of them.
function paysAtThird(rate, employments) {
    if (rate.organizationPartyId) return false
    const during = employments.filter(row => overlaps(row, rate))
    const ids = unique(during.filter(row => row.fromPartyId === rate.partyId).map(row => row.toPartyId))
    return ids.length > 1 && during.some(row => row.fromPartyId !== rate.partyId && !ids.includes(row.toPartyId))
}
// Before the relationships move, so that nobody is paid otherwise after the merge: writes on each hour of a day on which the other
// person was employed whose it is (hourOf), and on each pay rate its employer (employerOf).
function nameEmployments(toPartyId, fromPartyId) {
    const parties = [toPartyId, fromPartyId]
    const employments = recorded(employmentsOf({fromPartyId: parties}))
    if (parties.every(partyId => employments.some(row => row.fromPartyId === partyId)))
        for (const rate of rowsWhere(RATE, {partyId: parties, organizationPartyId: null}).filter(paysBy)) {
            const organizationPartyId = employerOf(rate, employments)
            if (!organizationPartyId) continue
            rate.set("organizationPartyId", organizationPartyId)
            rate.update()
        }
    const day = 86400000
    const openAt = (row, at) => (ms(row.fromDate) ?? -Infinity) <= at && endOf(row) > at
    const days = script("humanres/PayInputs.js").employmentDays(employments)
    const rulesWereOff = ec.artifactExecution.disableEntityEca()
    try {
        for (const partyId of parties) {
            const own = employments.filter(row => row.fromPartyId === partyId)
            const others = employments.filter(row => row.fromPartyId !== partyId)
            if (!others.length) continue
            for (const entry of rowsWhere(TIME_ENTRY, {partyId, partyRelationshipId: null, isOutsideEmployment: null})) {
                const at = ms(entry.fromDate)
                // a day either way, as payroll reads the day in its group's zone
                if (at == null || !others.some(row => [at - day, at, at + day].some(time => openAt(row, time)))) continue
                const written = hourOf(entry, own, others, days)
                if (!written) continue
                for (const [name, value] of Object.entries(written)) entry.set(name, value)
                entry.update()
            }
        }
    } finally {
        if (!rulesWereOff) ec.artifactExecution.enableEntityEca()
    }
}
// What to write on an hour of one person, the other being employed that day, or null to leave it to who employs them then:
// - payroll paid it by an employment of its own person: that one, unless it does not tell between two;
// - no payroll paid it. It is on a worker's bill, or for somebody who does not employ the other: outside an employment. It is for an
//   employer of the other: left, as that one owes it. It says nothing: the employment of its person nearest in time, where that is of
//   an employer that does not employ the other then; else left, as it is one person's time at their one employer.
function hourOf(entry, own, others, {openOn}) {
    const {isOutside, payersOf} = script("humanres/PayInputs.js")
    const at = ms(entry.fromDate)
    const open = own.filter(row => openOn(row, at))
    if (open.length) {
        const mine = open.length > 1 ? open.filter(row => row.toPartyId === entry.vendorPartyId) : open
        return mine.length === 1 ? {partyRelationshipId: mine[0].partyRelationshipId} : null
    }
    const employerIds = others.filter(row => openOn(row, at)).map(row => row.toPartyId)
    if (!employerIds.length) return null
    if (isOutside(entry, employerIds)) return {isOutsideEmployment: "Y"}
    if (payersOf(entry).length) return null
    const away = row => Math.max((ms(row.fromDate) ?? -Infinity) - at, at - endOf(row), 0)
    const [nearest] = own.filter(row => endOf(row) > (ms(row.fromDate) ?? -Infinity)).sort((a, b) => away(a) - away(b))
    return nearest && !employerIds.includes(nearest.toPartyId) ? {partyRelationshipId: nearest.partyRelationshipId} : null
}

// ===== who may =====
// Whose the merge is by what the merged party brings: HR's, the records of an employee, of a former one too; payroll's, what an
// employer holds back from pay and pays them. The user needs that right at each of those employers. What the kept one has is not asked
// for here, as nothing of it moves.
const isEmployer = partyId => !!one("mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"})
const employersOf = partyId => unique(employmentsOf({fromPartyId: partyId}).map(row => row.toPartyId)).filter(isEmployer)
function rightsMissing(employerIds, payerIds) {
    if (!employerIds.length && !payerIds.length) return null
    const {capabilities, organizationPartyIds} = script("humanres/People.js").scopeOf()
    const isOutside = id => !organizationPartyIds.includes(id)
    if (employerIds.length && (!capabilities.hrView || !capabilities.hrEdit || employerIds.some(isOutside))) return "hr"
    return payerIds.length && (!capabilities.payrollConfigure || payerIds.some(isOutside)) ? "payroll" : null
}
function requireRights(fromPartyId) {
    const missing = rightsMissing(employersOf(fromPartyId), payeeAt(fromPartyId))
    if (missing === "hr")
        denied("PEOPLE_RIGHTS", "The contact to be merged has records as an employee. HR of their employer merges the two")
    if (missing)
        denied(
            "PEOPLE_RIGHTS",
            "The one to be merged is paid what is held back from pay. Payroll of that employer merges the two"
        )
}
// Whether those rights alone admit the user to the merge, with no right to change contacts: into a party that is no employer, and, for
// somebody employed, employed by none that the user does not work for.
function admits(toPartyId, fromPartyId) {
    const employerIds = employersOf(fromPartyId),
        payerIds = payeeAt(fromPartyId)
    if ((!employerIds.length && !payerIds.length) || isEmployer(toPartyId)) return false
    if (rightsMissing(employerIds, payerIds)) return false
    const {organizationPartyIds} = script("humanres/People.js").scopeOf()
    return employersOf(toPartyId).every(id => organizationPartyIds.includes(id))
}

// ===== the preview =====
// What refuses the merge of the two: its reason for HR of each employer of the one kept, and for the system. Anyone else, such as a
// contact administrator who merges a mere contact into an employee, is told whose the merge is and nothing of pay, reviews or lines.
function check(toPartyId, fromPartyId, isSystem = false) {
    try {
        conflicts(toPartyId, fromPartyId)
    } catch (error) {
        if (isSystem || !reasonCode(error) || rightsMissing(employersOf(toPartyId), []) !== "hr") throw error
        denied(
            "PEOPLE_RIGHTS",
            "The contact to keep has records as an employee that the other's do not go with. HR of their employer can see why, and merges the two"
        )
    }
}
// Throws the first reason found. A text names no employer, date or amount.
function conflicts(toPartyId, fromPartyId) {
    const parties = [toPartyId, fromPartyId]
    // whether the two have a row each that the test finds in each other's way
    const clash = (found, test, field = "partyId") => {
        const [ours, theirs] = parties.map(partyId => found.filter(row => row[field] === partyId))
        return theirs.some(their => ours.some(our => test(our, their)))
    }
    const employments = recorded(employmentsOf({fromPartyId: parties}))
    if (clash(employments, (a, b) => a.toPartyId === b.toPartyId && overlapToCome(a, b), "fromPartyId"))
        denied(
            "EMPLOYMENT_OVERLAP",
            "Both are employed by one employer at one time. End one of the two employments before merging"
        )

    const employerIds = payeeAt(fromPartyId)
    if (employerIds.includes(toPartyId)) denied("PAYEE_INVALID", "The employer is not its own payee")
    const rates = rowsWhere(RATE, {partyId: parties})
    const brings = employments.concat(rates.filter(paysBy)).some(row => (row.partyId ?? row.fromPartyId) === fromPartyId)
    if (brings && payRunOpen({partyRelationshipId: employments.map(row => row.partyRelationshipId)}))
        denied(
            "PAY_RUN_OPEN",
            "One of the two is in a pay run that waits for approval or payment. Finish that run before merging"
        )
    if (payRunOpen({organizationPartyId: employerIds}))
        denied(
            "PAY_RUN_OPEN",
            "The one merged is paid from an employer's pay runs, and one of them waits for approval or payment. " +
                "Finish that run before merging"
        )
    if (paidTwice(parties, employments, clash))
        denied("PAYSLIP_PERIOD", "Both have a payslip of one pay period. Pay history does not change, so the two are not merged")
    if (clash(rates, (a, b) => ratesTogether(a, b, employments) && !same(a, b, ["rateAmount", "rateCurrencyUomId"])))
        denied("RATE_CONFLICT", "The two have different rates at one time. End one where the other begins before merging")
    if (rates.filter(paysBy).some(rate => paysAtThird(rate, employments)))
        denied(
            "RATE_CONFLICT",
            "A pay rate of one of the two is for more than one employer, and the other works for another one. " +
                "End it where that employment begins, and add one for each employer before merging"
        )
    const [ourTax, theirTax] = parties.map(partyId => one(EMPLOYEE, {partyId}))
    if (
        ourTax &&
        theirTax &&
        taxFields.some(name => text(ourTax[name]) && text(theirTax[name]) && !same(ourTax, theirTax, [name]))
    )
        denied(
            "TAX_DETAILS_CONFLICT",
            "The two have different tax details as an employee. Ask a system administrator to make them the same before merging"
        )
    const [ourNumbers, theirNumbers] = parties.map(taxNumbers)
    if (ourNumbers.length && theirNumbers.length && !ourNumbers.some(number => theirNumbers.includes(number)))
        denied("TAX_DETAILS_CONFLICT", "The two have different tax numbers. Correct or expire the wrong one before merging")
    const payAccounts = rowsWhere("mantle.account.method.PaymentMethod", {
        ownerPartyId: parties,
        paymentMethodTypeEnumId: "PmtBankAccount",
        purposeEnumId: "PmpPayroll"
    }).filter(row => endOf(row) > now())
    if (clash(payAccounts, () => true, "ownerPartyId"))
        denied("PAY_ACCOUNT_CONFLICT", "Both have a bank account for their pay. End one of the two before merging")

    if (weeksOf(toPartyId, fromPartyId).conflict)
        denied(
            "TIMESHEET_CONFLICT",
            "Both have time in one week, submitted or approved for one of them and open for the other. " +
                "Submit or return that week before merging"
        )
    if (decidesForOther(parties))
        denied(
            "PEOPLE_LINE_CONFLICT",
            "One of the two is the other's manager, takes part in the other's review or is named to decide the other's requests. " +
                "Choose somebody else for that before merging"
        )
    if (approvedForOther(parties))
        denied(
            "PEOPLE_LINE_CONFLICT",
            "One of the two approved a request or a pay run of the other that is not finished. " +
                "Finish it, or have it asked for again, before merging"
        )
    const sameStep = (a, b) =>
        same(a, b, ["organizationPartyId", "approvalKindEnumId", "departmentPartyId"]) &&
        Number(a.sequenceNum ?? 1) === Number(b.sequenceNum ?? 1) &&
        overlapToCome(a, b)
    if (clash(rowsWhere(POLICY, {subjectPartyId: parties}), sameStep, "subjectPartyId"))
        denied(
            "APPROVAL_RULE_CONFLICT",
            "Each of the two has an approval rule of their own for the same step. End one of the two rules before merging"
        )
    if (sameTraining(parties))
        denied("TRAINING_CONFLICT", "Both are in one training session. Take one of them out of it before merging")
}
// The employers whose pay runs pay the party what they hold back from pay.
function payeeAt(partyId) {
    const components = rowsWhere(PAY_TERM, {payeePartyId: partyId}).map(row => row.payrollComponentId)
    return unique(
        rowsWhere("mantle.humanres.payroll.PayrollComponent", {payrollComponentId: components})
            .concat(rowsWhere(PAY_GROUP, {localizationPayeePartyId: partyId}))
            .map(row => row.organizationPartyId)
    )
}
// Whether a run of the employments, or of the organizations, is approved or being approved: the approval is of the run's sources as
// they are, and a run that is being paid out finds what it made by them. A run still in preparation is calculated again, and one of a
// pay group in preview mode pays nobody.
function payRunOpen({partyRelationshipId, organizationPartyId}) {
    const runs = partyRelationshipId
        ? {payrollRunId: unique(rowsWhere(RUN_EMPLOYMENT, {partyRelationshipId}).map(row => row.payrollRunId))}
        : {organizationPartyId}
    return rowsWhere(RUN, {...runs, statusId: ["PrnReview", "PrnApproved", "PrnFinalizing"]}).some(
        ({payrollRunId, payrollGroupId, statusId}) =>
            one(PAY_GROUP, {payrollGroupId})?.liveEnabled === "Y" &&
            (statusId !== "PrnReview" ||
                rowsWhere(APPROVAL, {recordEntityName: RUN, recordId: payrollRunId, statusId: "ApvPending"}).length > 0)
    )
}
// Whether one employer paid both for one period. Two slips that one person can have do not count: one that its corrections took back
// whole paid nothing, and of two employments that follow each other, of somebody hired again, each has its own.
function paidTwice(parties, employments, clash) {
    const issued = {statusId: ["PssFinal", "PssIssued"]}
    const slips = rowsWhere(PAYSLIP, {...issued, partyId: parties, runKindEnumId: "PrkRegular"}).filter(
        row => row.timePeriodId && row.isPreview !== "Y"
    )
    const corrections = rowsWhere(PAYSLIP, {...issued, correctsPayslipId: slips.map(row => row.payslipId)})
    const takenBack = slip => {
        const own = corrections.filter(row => row.correctsPayslipId === slip.payslipId)
        const left = name => [slip, ...own].reduce((sum, row) => sum.add(row[name] ?? 0), toDecimal(0))
        return own.length > 0 && left("grossAmount").isZero() && left("netAmount").isZero()
    }
    const employmentOf = slip => employments.find(row => row.partyRelationshipId === slip.partyRelationshipId)
    const inTurn = (a, b) => !!employmentOf(a) && !!employmentOf(b) && !overlaps(employmentOf(a), employmentOf(b))
    return clash(
        slips.filter(row => !takenBack(row)),
        (a, b) => same(a, b, ["organizationPartyId", "timePeriodId"]) && !inTurn(a, b)
    )
}
// Whether two rates would stand for one thing: two pay rates by what a pay run chooses by, at any time, as time of the past may not be
// paid yet; two others, such as what a client pays, by all they are for, from now on.
function ratesTogether(a, b, employments) {
    if (paysBy(a) && paysBy(b)) {
        // a run reads a rate with no unit as one of an hour
        const [ours, theirs] = [a, b].map(rate => [text(rate.timePeriodUomId) || "TF_hr", employerOf(rate, employments)])
        return ours[0] === theirs[0] && (!ours[1] || !theirs[1] || ours[1] === theirs[1]) && overlaps(a, b)
    }
    const scope = ["ratePurposeEnumId", "rateTypeEnumId", "timePeriodUomId", "workEffortId", "workTypeEnumId", "payGradeId"]
    return same(a, b, [...scope, "emplPositionClassId", "organizationPartyId"]) && overlapToCome(a, b)
}
// The tax numbers of a person that count now, as their digits. The one who merges need not be one who may read them, and is told
// none.
const taxNumbers = partyId =>
    rowsWhere("mantle.party.PartyIdentification", {partyId, partyIdTypeEnumId: "PtidSsn"})
        .filter(row => (ms(row.expireDate) ?? Infinity) > now() && !row.isUnreadable("idValue"))
        .map(row => text(row.idValue).replace(/\D/g, ""))
        .filter(Boolean)
// Whether one of the two manages the other from now on, is named by a rule to decide the other's requests, or reviews or is asked
// about the other in a review that is open: they would do so for themselves.
function decidesForOther(parties) {
    const lasts = row => endOf(row) > Math.max(now(), ms(row.fromDate) ?? -Infinity)
    const managed = rowsWhere(RELATIONSHIP, {fromPartyId: parties, toPartyId: parties, relationshipTypeEnumId: "PrtManager"})
        .map(row => ({row, partyId: row.toPartyId, managerPartyId: row.fromPartyId}))
        .concat(rowsWhere(ASSIGNMENT, {partyId: parties, managerPartyId: parties}).map(assigned))
    if (managed.some(({row, partyId, managerPartyId}) => partyId !== managerPartyId && lasts(row))) return true
    // as the rules' own page refuses it (humanres/Approvals.js validatePolicy)
    const names = row => [row.approverPartyId, row.alternatePartyId].filter(id => parties.includes(id))
    const rules = rowsWhere(POLICY, {subjectPartyId: parties}).filter(lasts)
    if (rules.some(row => names(row).some(id => id !== row.subjectPartyId))) return true
    const reviews = rowsWhere(REVIEW, {partyId: parties, statusId: ["PrvInProgress", "PrvApproval", "PrvFinalized"]})
    if (reviews.some(row => parties.includes(row.managerPartyId) && row.managerPartyId !== row.partyId)) return true
    const personOf = new Map(reviews.map(row => [row.performanceReviewId, row.partyId]))
    return rowsWhere(STEP, {performanceReviewId: [...personOf.keys()], statusId: "RssWaiting", partyId: parties}).some(
        row => row.partyId !== personOf.get(row.performanceReviewId)
    )
}
const assigned = row => ({row, partyId: row.partyId, managerPartyId: row.managerPartyId})
// Whether one of the two approved what is about the other, or what the other asked for or prepared, and it is not finished: a request
// that waits for another approval, or a pay run that is not paid. The approval would be one's own.
function approvedForOther(parties) {
    const prepared = rowsWhere(CONTRIBUTOR, {partyId: parties, recordEntityName: RUN})
    const states = ["PrnReview", "PrnApproved", "PrnFinalizing"]
    const runs = rowsWhere(RUN, {payrollRunId: unique(prepared.map(row => row.recordId)), statusId: states})
    const requests = ["subjectPartyId", "requestedByPartyId"]
        .flatMap(name => rowsWhere(APPROVAL, {[name]: parties, statusId: "ApvPending"}))
        .concat(
            rowsWhere(APPROVAL, {
                recordEntityName: RUN,
                recordId: runs.map(row => row.payrollRunId),
                statusId: ["ApvPending", "ApvApproved"]
            })
        )
    const byId = new Map(requests.map(row => [row.approvalId, row]))
    const decisions = {approvalId: [...byId.keys()], decidedByPartyId: parties, decisionEnumId: "AdrApproved"}
    return rowsWhere(DECISION, decisions).some(({approvalId, decidedByPartyId}) => {
        const {recordId, subjectPartyId, requestedByPartyId} = byId.get(approvalId)
        const authors = prepared.filter(row => row.recordId === recordId).map(row => row.partyId)
        return [subjectPartyId, requestedByPartyId, ...authors].some(id => parties.includes(id) && id !== decidedByPartyId)
    })
}
// Whether both have a place in one session that is not over for one of them, or one trains the other.
function sameTraining(parties) {
    const places = rowsWhere(TRAINING, {partyId: parties, statusId: ["PtsRequested", "PtsEnrolled", "PtsCompleted"]})
    const live = places.filter(row => row.workEffortId && row.statusId !== "PtsCompleted")
    const trainers = new Map(
        rowsWhere(SESSION, {workEffortId: unique(live.map(row => row.workEffortId))}).map(row => [
            row.workEffortId,
            row.trainerPartyId
        ])
    )
    return live.some(
        row =>
            places.some(other => other.workEffortId === row.workEffortId && other.partyId !== row.partyId) ||
            (parties.includes(trainers.get(row.workEffortId)) && trainers.get(row.workEffortId) !== row.partyId)
    )
}

// ===== time =====
// A person has one timesheet a week, which their week page and a new entry find by its dates. For the weeks both have:
// - join: both open, [theirs, ours]: the time of theirs goes on ours, and theirs is removed;
// - empty: open with no time on it, beside one that is submitted or approved, [open, closed]: it is removed;
// - conflict: open with time, beside one that is submitted or approved, which is somebody's to settle;
// - both submitted or approved: they stay as they were approved.
// A week starts at midnight where it was made, so two starts within half a day are one week.
function weeksOf(toPartyId, fromPartyId) {
    const found = {join: [], empty: [], conflict: false}
    const theirs = rowsWhere(TIMESHEET, {partyId: fromPartyId})
    if (!theirs.length) return found
    const closed = sheet => ["TmshCompleted", "TmshApproved"].includes(sheet.statusId)
    const ours = rowsWhere(TIMESHEET, {partyId: toPartyId})
    for (const their of theirs) {
        const our = ours.find(sheet => Math.abs((ms(sheet.fromDate) ?? 0) - (ms(their.fromDate) ?? 0)) < 43200000)
        if (!our || (closed(our) && closed(their))) continue
        if (!closed(our) && !closed(their)) {
            found.join.push([their, our])
            continue
        }
        const [open, other] = closed(our) ? [their, our] : [our, their]
        if (find(TIME_ENTRY, {timesheetId: open.timesheetId}).count()) found.conflict = true
        else found.empty.push([open, other])
    }
    return found
}
// The merged person's time, with the weeks above. Hours, rates and dates stay, so the sums on the work stay too, and no rule on a
// time entry is run for it. A pay input keeps what an entry was when it was taken, the person and the week among it: that goes along,
// or the next preparation would take a paid hour for a changed one.
function moveTime(toPartyId, fromPartyId) {
    const {join, empty} = weeksOf(toPartyId, fromPartyId)
    const weekOf = new Map(join.map(([their, our]) => [their.timesheetId, our.timesheetId]))
    const {entryRevision} = script("humanres/PayInputs.js")
    const revisions = new Map()
    // whom the work was for, and a contractor who is paid by themselves
    find(TIMESHEET, {clientPartyId: fromPartyId}).updateAll({clientPartyId: toPartyId})
    const rulesWereOff = ec.artifactExecution.disableEntityEca()
    try {
        for (const field of ["clientPartyId", "vendorPartyId"])
            find(TIME_ENTRY, {[field]: fromPartyId}).updateAll({[field]: toPartyId})
        for (const entry of rowsWhere(TIME_ENTRY, {partyId: fromPartyId})) {
            const before = entryRevision(entry)
            entry.set("partyId", toPartyId)
            if (weekOf.has(entry.timesheetId)) entry.set("timesheetId", weekOf.get(entry.timesheetId))
            entry.update()
            revisions.set(entry.timeEntryId, [before, entryRevision(entry)])
        }
    } finally {
        if (!rulesWereOff) ec.artifactExecution.enableEntityEca()
    }
    const entryIds = [...revisions.keys()]
    for (let i = 0; i < entryIds.length; i += 1000)
        for (const source of rowsWhere(INPUT_SOURCE, {recordEntityName: TIME_ENTRY, recordId: entryIds.slice(i, i + 1000)})) {
            const [before, after] = revisions.get(source.recordId)
            if (source.recordRevision !== before) continue
            source.set("recordRevision", after)
            source.update()
        }
    for (const [their, our] of join) {
        // why a week was returned
        if (their.comments && !our.comments) {
            our.set("comments", their.comments)
            our.update()
        }
        joinWeek(their, our)
    }
    // the closed week of the same dates stands for an empty one
    for (const [sheet, closed] of empty) joinWeek(sheet, closed)
    return revisions.size
}
// Removes a week for another of the same dates, which gets what was said on it and who follows it.
function joinWeek(sheet, kept) {
    const from = {recordEntityName: TIMESHEET, recordId: sheet.timesheetId}
    const to = {recordId: kept.timesheetId}
    for (const row of rowsWhere(MESSAGE_RECORD, from)) rekeyOrDrop(row, {communicationEventId: row.communicationEventId}, to)
    for (const row of rowsWhere(FOLLOWER, from)) rekeyOrDrop(row, {userId: row.userId}, to)
    sheet.delete()
}
function rekeyOrDrop(row, key, to) {
    if (one(row.getEntityName(), {...key, recordEntityName: TIMESHEET, ...to})) row.delete()
    else rekey(row, to)
}

// ===== the rows with the person in their key =====
// The merged row becomes the survivor's.
function rekey(row, values) {
    const moved = row.cloneValue()
    for (const [name, value] of Object.entries(values)) moved.set(name, value)
    row.delete()
    moved.create()
}
// Fills what ours does not say with what theirs does, and removes theirs.
function fill(our, their, names) {
    for (const name of names) if (our.get(name) == null && their.get(name) != null) our.set(name, their.get(name))
    our.update()
    their.delete()
}
// A skill both have: the level by the rule of Development.js storeSkill, an evaluation over what the person declared, then the later
// one. The evaluations themselves all move.
function moveSkills(toPartyId, fromPartyId) {
    const theirs = rowsWhere(SKILL, {partyId: fromPartyId})
    for (const their of theirs) {
        const our = one(SKILL, {partyId: toPartyId, skillTypeEnumId: their.skillTypeEnumId})
        if (!our) {
            rekey(their, {partyId: toPartyId})
            continue
        }
        const declared = row => row.sourceEnumId === "SksSelfDeclared"
        const later = (ms(their.evaluatedDate) ?? 0) > (ms(our.evaluatedDate) ?? 0)
        if (their.skillLevel != null && (declared(our) === declared(their) ? later : declared(our)))
            for (const name of ["skillLevel", "sourceEnumId", "partySkillEvaluationId", "evaluatedDate"])
                our.set(name, their.get(name))
        fill(our, their, ["skillLevel", "rating", "startedUsingDate", "yearsExperience"])
    }
    return theirs.length
}
// The reminders of an event or a task both are in: one at the same time by the same way is kept once, another gets the next number.
function moveReminders(toPartyId, fromPartyId) {
    for (const their of rowsWhere(REMINDER, {partyId: fromPartyId})) {
        const ours = rowsWhere(REMINDER, {partyId: toPartyId, workEffortId: their.workEffortId})
        if (ours.some(our => text(our.offsetMinutes) === text(their.offsetMinutes) && our.methodEnumId === their.methodEnumId)) {
            their.delete()
            continue
        }
        const last = Math.max(0, ...ours.map(our => Number(our.reminderSeqId) || 0))
        const taken = ours.some(our => our.reminderSeqId === their.reminderSeqId)
        rekey(their, {partyId: toPartyId, reminderSeqId: taken ? String(last + 1).padStart(2, "0") : their.reminderSeqId})
    }
}
// What a person is taxed by as an employee: check refused two values that differ.
const taxFields = [
    "taxFormId",
    "taxClassificationEnumId",
    "taxExemptPayeeCode",
    "taxExemptFatcaCode",
    "taxAccountNumbers",
    "taxFederalStatusEnumId",
    "taxStateStatusEnumId",
    "taxYtdPriorIncome",
    "taxFederalAllowances",
    "taxStateAllowances"
]
// The name on tax papers is one value: the merged one's only where the survivor's row has none of it, never a part of each.
const taxNameFields = ["taxName", "taxMiddleName", "taxLastName", "taxNameSuffix", "taxBusinessName"]
function moveTaxDetails(toPartyId, fromPartyId) {
    const their = one(EMPLOYEE, {partyId: fromPartyId})
    if (!their) return 0
    const our = one(EMPLOYEE, {partyId: toPartyId})
    if (our) {
        const named = taxNameFields.some(name => text(our.get(name)))
        fill(
            our,
            their,
            Object.keys(their.getMap()).filter(name => !(named && taxNameFields.includes(name)))
        )
    } else rekey(their, {partyId: toPartyId})
    return 1
}

// The forms a person is asked to answer, or is the subject of, in People: a scorecard, a review, an assessment, an exit
// questionnaire. They have no publication; one that has belongs to the app that mailed its link, and stays with it. Of two
// scorecards of one interview an open one is withdrawn, the merged one's when both are; two that were answered stay.
function moveForms(toPartyId, fromPartyId) {
    const noLink = {formPublicationId: null}
    const scorecards = partyId =>
        rowsWhere(INVITATION, {...noLink, partyId, recordEntityName: APPLICATION}).filter(row => row.statusId !== "FinRevoked")
    const ours = scorecards(toPartyId)
    for (const their of scorecards(fromPartyId)) {
        const our = ours.find(row => row.contextRecordId === their.contextRecordId)
        const open = our && [their, our].find(row => row.statusId === "FinSent")
        if (!open) continue
        open.set("statusId", "FinRevoked")
        open.update()
    }
    return ["partyId", "contactPartyId"].reduce(
        (count, field) => count + find(INVITATION, {...noLink, [field]: fromPartyId}).updateAll({[field]: toPartyId}),
        0
    )
}

// Who takes an employer's confidential cases (request/PeopleCases.js intakeHandlers): party ids in a setting of the employer.
function moveIntake(toPartyId, fromPartyId) {
    let count = 0
    for (const setting of rowsWhere("mantle.party.PartySetting", {partySettingTypeId: "PeopleCaseIntake"})) {
        const ids = text(setting.settingValue)
            .split(",")
            .map(id => id.trim())
        if (!ids.includes(fromPartyId)) continue
        setting.set("settingValue", unique(ids.map(id => (id === fromPartyId ? toPartyId : id))).join(","))
        setting.update()
        count++
    }
    return count
}

// ===== the merge =====
// The requests that wait for a decision on a record that the merge moves, or on a change of an employment that it touches (the
// merged person's, and those they are the manager of). The merge changes who a record names and nothing that was asked, so the function
// returned binds each to its record as it is then (approval/Approvals.js holdWaiting).
function holdApprovals(fromPartyId) {
    const employmentIds = new Set(
        employmentsOf({fromPartyId})
            .concat(rowsWhere(ASSIGNMENT, {managerPartyId: fromPartyId}))
            .map(row => row.partyRelationshipId)
    )
    const waiting = MOVED.flatMap(([entity, ...fields]) => {
        const pending = rowsWhere(APPROVAL, {recordEntityName: entity, statusId: "ApvPending"})
        if (!pending.length) return []
        const [key] = Array.from(ec.entity.getEntityDefinition(entity).getPkFieldNames())
        const touched = new Set(
            rowsWhere(entity, {[key]: unique(pending.map(approval => approval.recordId))})
                .filter(
                    row =>
                        fields.some(name => row[name] === fromPartyId) ||
                        (entity === CHANGE && employmentIds.has(row.partyRelationshipId))
                )
                .map(row => row[key])
        )
        return pending.filter(approval => touched.has(approval.recordId))
    })
    return script("approval/Approvals.js").holdWaiting(waiting)
}
// Moves the records. Returns how many there were of what a person has as an employee, a manager, an approver or a payee: a reminder,
// or who a client's work was for, is none of it. The parties are locked, and check has refused what could not be one person's.
function move(toPartyId, fromPartyId) {
    moveReminders(toPartyId, fromPartyId)
    let count = moveTime(toPartyId, fromPartyId)
    count += moveSkills(toPartyId, fromPartyId)
    count += moveTaxDetails(toPartyId, fromPartyId)
    count += moveForms(toPartyId, fromPartyId)
    count += moveIntake(toPartyId, fromPartyId)
    for (const [entity, ...fields] of MOVED)
        for (const field of fields) count += find(entity, {[field]: fromPartyId}).updateAll({[field]: toPartyId})
    // nobody stands in for themselves (request/Assignment.js)
    for (const row of rowsWhere(PARTICIPATION, {partyId: toPartyId, substitutePartyId: toPartyId})) {
        if (endOf(row) <= now()) continue
        row.set("substitutePartyId", null)
        row.update()
    }
    return count
}
// Once a merge that moved something is committed (PeopleApprovalServices reroute#MergedParty): who decides may be another now, by a
// rule or a reporting line of either, so the requests that wait at the survivor's employers and under a rule that names them are routed
// again and their approvers told. Each organization has a transaction of its own, as a separation's (Employment.js), so one whose
// requests cannot be read keeps its route, is logged, and stops neither the others nor the merge.
function routeAgain(toPartyId) {
    const rules = ["subjectPartyId", "approverPartyId", "alternatePartyId"].flatMap(name =>
        rowsWhere(POLICY, {[name]: toPartyId})
    )
    const organizationIds = employmentsOf({fromPartyId: toPartyId})
        .map(row => row.toPartyId)
        .concat(rules.map(row => row.organizationPartyId))
    for (const organizationPartyId of unique(organizationIds).filter(Boolean)) {
        const told = "The requests of " + organizationPartyId + " were not routed again after the merge into " + toPartyId
        ec.message.pushErrors()
        try {
            ec.transaction.runRequireNew(null, told, () => script("approval/Approvals.js").reroute(organizationPartyId))
        } catch (error) {
            ec.logger.error(told + ": " + error.message)
        } finally {
            ec.message.clearErrors()
            ec.message.popErrors()
        }
    }
}

;({admits, requireRights, check, holdApprovals, nameEmployments, move, routeAgain})
