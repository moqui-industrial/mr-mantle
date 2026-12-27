// The People records of a person in a party merge (mantle.party.DuplicateServices merge#Parties): the surviving person gets those of
// the merged one.
// - The preview (party/PartyMerge.js rules, which the merge asks too) runs check. It refuses two records that cannot be one
//   person's, and changes nothing.
// - The merge runs holdApprovals before its moves, move among them, and at its end the function that holdApprovals gave.
// Most rows name the person beside an employment, which is a PartyRelationship and moves with its id. Their party fields move, and
// no amount, date or state of theirs: what was paid, taxed, worked or decided stays the evidence it was, also where the two were
// employed at one time in the past. Two rows that one person has once are joined: a skill, a reminder, the tax details and an open
// week of time. Two holds of one employer stay two, as each has its own reason, and the records are held until both have ended.
// hemp: mr-mantle:process/MergeParties
const {find, one, text, unique} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {ms, denied} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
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
    ["mantle.approval.ApprovalDecision", "decidedByPartyId"],
    ["mantle.approval.ApprovalContributor", "partyId"],
    ["mantle.approval.ApprovalStepContributor", "partyId"],
    ["mantle.approval.ApprovalPolicy", "subjectPartyId", "approverPartyId", "alternatePartyId"]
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
const employmentsOf = conditions => rowsWhere(RELATIONSHIP, {...conditions, relationshipTypeEnumId: "PrtEmployee"})

// ===== the preview =====
// What refuses the merge of the two. The one who merges may have no right to read people's records, so a text names no employer, date
// or amount.
function check(toPartyId, fromPartyId) {
    const parties = [toPartyId, fromPartyId]
    // whether the two have a row each that the test finds in each other's way
    const clash = (found, test) => {
        const [ours, theirs] = parties.map(partyId => found.filter(row => (row.partyId ?? row.fromPartyId) === partyId))
        return theirs.some(their => ours.some(our => test(our, their)))
    }
    const same = (a, b, fields) => fields.every(name => text(a[name]) === text(b[name]))

    const employments = employmentsOf({fromPartyId: parties})
    const recorded = new Set(
        rowsWhere(EMPLOYMENT, {partyRelationshipId: employments.map(row => row.partyRelationshipId)}).map(
            row => row.partyRelationshipId
        )
    )
    if (
        clash(
            employments.filter(row => recorded.has(row.partyRelationshipId)),
            (a, b) => a.toPartyId === b.toPartyId && overlapToCome(a, b)
        )
    )
        denied(
            "EMPLOYMENT_OVERLAP",
            "Both are employed by one employer at one time. End one of the two employments before merging"
        )

    if (payRunOpen(parties, fromPartyId))
        denied(
            "PAY_RUN_OPEN",
            "One of the two is in a pay run that waits for approval or payment. Finish that run before merging"
        )
    const paid = rowsWhere(PAYSLIP, {partyId: parties, statusId: ["PssFinal", "PssIssued"], runKindEnumId: "PrkRegular"})
    if (
        clash(
            paid.filter(row => row.timePeriodId && row.isPreview !== "Y"),
            (a, b) => same(a, b, ["organizationPartyId", "timePeriodId"])
        )
    )
        denied("PAYSLIP_PERIOD", "Both have a payslip of one pay period. Pay history does not change, so the two are not merged")
    const rateFor = [
        "ratePurposeEnumId",
        "rateTypeEnumId",
        "timePeriodUomId",
        "workEffortId",
        "workTypeEnumId",
        "payGradeId",
        "emplPositionClassId",
        "organizationPartyId"
    ]
    if (
        clash(
            rowsWhere(RATE, {partyId: parties}),
            (a, b) => same(a, b, rateFor) && overlapToCome(a, b) && !same(a, b, ["rateAmount", "rateCurrencyUomId"])
        )
    )
        denied("RATE_CONFLICT", "The two have different rates for the same work. End one of the two rates before merging")
    const [ourTax, theirTax] = parties.map(partyId => one(EMPLOYEE, {partyId}))
    if (
        ourTax &&
        theirTax &&
        taxFields.some(name => text(ourTax[name]) && text(theirTax[name]) && !same(ourTax, theirTax, [name]))
    )
        denied("TAX_DETAILS_CONFLICT", "The two have different tax details as an employee. Make them the same before merging")

    if (weeksOf(toPartyId, fromPartyId).conflict)
        denied(
            "TIMESHEET_CONFLICT",
            "Both have time in one week, submitted or approved for one of them and open for the other. " +
                "Submit or return that week before merging"
        )
    if (decidesForOther(parties))
        denied(
            "PEOPLE_LINE_CONFLICT",
            "One of the two is the other's manager or takes part in the other's review. Choose somebody else for that before merging"
        )
    if (sameTraining(parties))
        denied("TRAINING_CONFLICT", "Both are in one training session. Take one of them out of it before merging")
}
// Whether one of the two is paid by a run that is approved or being approved, or the merged one is a payee of its employer: the
// approval is of the run's sources as they are, and a run that is being paid out finds what it made by them. A run still in
// preparation is calculated again, and one of a pay group in preview mode pays nobody.
function payRunOpen(parties, fromPartyId) {
    const states = ["PrnReview", "PrnApproved", "PrnFinalizing"]
    const components = rowsWhere(PAY_TERM, {payeePartyId: fromPartyId}).map(row => row.payrollComponentId)
    const organizationIds = unique(
        rowsWhere("mantle.humanres.payroll.PayrollComponent", {payrollComponentId: components})
            .concat(rowsWhere(PAY_GROUP, {localizationPayeePartyId: fromPartyId}))
            .map(row => row.organizationPartyId)
    )
    const runIds = unique(rowsWhere(RUN_EMPLOYMENT, {partyId: parties}).map(row => row.payrollRunId))
    const open = rowsWhere(RUN, {payrollRunId: runIds, statusId: states}).concat(
        rowsWhere(RUN, {organizationPartyId: organizationIds, statusId: states})
    )
    return open.some(
        ({payrollRunId, payrollGroupId, statusId}) =>
            one(PAY_GROUP, {payrollGroupId})?.liveEnabled === "Y" &&
            (statusId !== "PrnReview" ||
                rowsWhere(APPROVAL, {recordEntityName: RUN, recordId: payrollRunId, statusId: "ApvPending"}).length > 0)
    )
}
// Whether one of the two manages the other from now on, or reviews or is asked about the other in a review that is open: they would
// do so for themselves.
function decidesForOther(parties) {
    const lasts = row => endOf(row) > Math.max(now(), ms(row.fromDate) ?? -Infinity)
    const managed = rowsWhere(RELATIONSHIP, {fromPartyId: parties, toPartyId: parties, relationshipTypeEnumId: "PrtManager"})
        .map(row => ({row, partyId: row.toPartyId, managerPartyId: row.fromPartyId}))
        .concat(rowsWhere(ASSIGNMENT, {partyId: parties, managerPartyId: parties}).map(assigned))
    if (managed.some(({row, partyId, managerPartyId}) => partyId !== managerPartyId && lasts(row))) return true
    const reviews = rowsWhere(REVIEW, {partyId: parties, statusId: ["PrvInProgress", "PrvApproval", "PrvFinalized"]})
    if (reviews.some(row => parties.includes(row.managerPartyId) && row.managerPartyId !== row.partyId)) return true
    const personOf = new Map(reviews.map(row => [row.performanceReviewId, row.partyId]))
    return rowsWhere(STEP, {performanceReviewId: [...personOf.keys()], statusId: "RssWaiting", partyId: parties}).some(
        row => row.partyId !== personOf.get(row.performanceReviewId)
    )
}
const assigned = row => ({row, partyId: row.partyId, managerPartyId: row.managerPartyId})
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
    const rulesWereOff = ec.artifactExecution.disableEntityEca()
    try {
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
    const theirs = rowsWhere(REMINDER, {partyId: fromPartyId})
    for (const their of theirs) {
        const ours = rowsWhere(REMINDER, {partyId: toPartyId, workEffortId: their.workEffortId})
        if (ours.some(our => text(our.offsetMinutes) === text(their.offsetMinutes) && our.methodEnumId === their.methodEnumId)) {
            their.delete()
            continue
        }
        const last = Math.max(0, ...ours.map(our => Number(our.reminderSeqId) || 0))
        const taken = ours.some(our => our.reminderSeqId === their.reminderSeqId)
        rekey(their, {partyId: toPartyId, reminderSeqId: taken ? String(last + 1).padStart(2, "0") : their.reminderSeqId})
    }
    return theirs.length
}
// What a person is taxed by as an employee: check refused two values that differ. The name and the address are the survivor's.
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
function moveTaxDetails(toPartyId, fromPartyId) {
    const their = one(EMPLOYEE, {partyId: fromPartyId})
    if (!their) return 0
    const our = one(EMPLOYEE, {partyId: toPartyId})
    if (our) fill(our, their, Object.keys(their.getMap()))
    else rekey(their, {partyId: toPartyId})
    return 1
}

// The forms a person is asked to answer, or is the subject of, in People: a scorecard, a review, an assessment, an exit
// questionnaire. They have no publication; one that has belongs to the app that mailed its link, and stays with it. Of two
// scorecards of one interview the merged one's is withdrawn, unless it was answered.
function moveForms(toPartyId, fromPartyId) {
    const noLink = {formPublicationId: null}
    const scorecards = partyId => rowsWhere(INVITATION, {...noLink, partyId, recordEntityName: APPLICATION})
    const ours = new Set(
        scorecards(toPartyId)
            .filter(row => row.statusId !== "FinRevoked")
            .map(row => row.contextRecordId)
    )
    for (const their of scorecards(fromPartyId))
        if (their.statusId === "FinSent" && ours.has(their.contextRecordId)) {
            their.set("statusId", "FinRevoked")
            their.update()
        }
    return ["partyId", "contactPartyId"].reduce(
        (count, field) => count + find(INVITATION, {...noLink, [field]: fromPartyId}).updateAll({[field]: toPartyId}),
        0
    )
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
// Moves the records; returns how many. The parties are locked, and check has refused what could not be one person's.
function move(toPartyId, fromPartyId) {
    let count = moveTime(toPartyId, fromPartyId)
    count += moveSkills(toPartyId, fromPartyId)
    count += moveReminders(toPartyId, fromPartyId)
    count += moveTaxDetails(toPartyId, fromPartyId)
    count += moveForms(toPartyId, fromPartyId)
    for (const [entity, ...fields] of MOVED)
        for (const field of fields) count += find(entity, {[field]: fromPartyId}).updateAll({[field]: toPartyId})
    return count
}

;({check, holdApprovals, move})
