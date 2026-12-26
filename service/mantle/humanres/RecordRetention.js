// How long the records of applicants and of former employees are kept (mantle.humanres.RecordRetentionServices; ASVS 14.2.7;
// docs/security/Data-Classes.md "Applicants and former employees" says what goes and what stays):
// - purge#Applicants: an application that was refused or withdrawn, past its days from that date, with its interviews, scorecards,
//   offers, letters, files and notes; and the person, when nothing else knows them.
// - purge#PersonnelRecords: what an employer kept of a person beside their pay (reviews, goals, training, qualifications, skills,
//   checklists, letters, files, notes, emergency contacts, the application they were hired by), past its days from the end of their
//   last employment. The employment, its changes, time, leave, pay and tax stay.
// - a hold (PersonnelRecordHold) keeps all of a person's records until somebody ends it.
//
// The days are those of the two jobs, paused and at 0 (off) as shipped. A person who runs a purge cannot give others: the days are
// changed in the job, which the audit log records. Each record or person is a transaction of its own: one that fails is logged and
// left whole for the next run. What another record still needs, or what cannot be told for certain, is kept and counted with why.
// It all runs in the system's scope: a user's organization filters would hide the very rows that keep a record.
// hemp: mr-mantle:process/KeepPersonnelRecords
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const people = ec.resource.script("component://mr-mantle/service/mantle/humanres/People.js")
const files = ec.resource.script("component://mr-mantle/service/mantle/record/RecordContent.js")
const removal = () => ec.resource.script("component://mr-mantle/service/mantle/party/PartyRemoval.js")
const {find, one, uncheckedCall, denied, ms} = lib
const {text, rows, nowMillis: nowMs} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")

const APPLICATION = "mantle.humanres.employment.EmploymentApplication"
const OFFER = "mantle.humanres.recruitment.EmploymentOffer"
const INTERVIEW = "mantle.humanres.recruitment.ApplicationInterview"
const LETTER = "mantle.humanres.employment.EmploymentLetter"
const HOLD = "mantle.humanres.employment.PersonnelRecordHold"
const EMPLOYMENT = "mantle.humanres.employment.Employment"
const RELATIONSHIP = "mantle.party.PartyRelationship"
const REVIEW = "mantle.humanres.ability.PerformanceReview"
const STEP = "mantle.humanres.ability.PerformanceReviewStep"
const TRAINING = "mantle.humanres.ability.PersonTraining"
const QUALIFICATION = "mantle.humanres.ability.PartyQualification"
const GOAL = "mantle.humanres.ability.PersonGoal"
const CHECKLIST = "mantle.humanres.checklist.EmploymentChecklist"
const WORK = "mantle.work.effort.WorkEffort"
const EVENT = "mantle.party.communication.CommunicationEvent"
const EVENT_RECORD = "mantle.party.communication.CommunicationEventRecord"
const DAY = 86400000
const PAGE = 500
const daysOf = value => Math.max(Math.trunc(Number(value) || 0), 0)
const among = (entityName, field, values) =>
    values.length ? Array.from(find(entityName).condition(field, "in", values).useCache(false).list()) : []
const deleteAll = (entityName, conditions) => find(entityName, conditions).deleteAll()

// Why a record is kept, thrown out of its transaction, which it ends with nothing removed.
class Kept extends Error {
    constructor(reason) {
        super("Kept: " + reason)
        this.reason = reason
    }
}
const keep = reason => {
    throw new Kept(reason)
}

// ===== the parts records share =====
// The stored files to delete once the transaction that deleted their rows has committed: only one in the content folders, in the
// folder of its own record.
let gone = []
function dropFile(location, recordId) {
    if (!location) return
    const place = String(location)
    const roots = [
        "dbresource://mantle/content",
        ec.factory.getConfValue("mantle@content-root"),
        ec.factory.getConfValue("mantle@content-large-root")
    ]
    const inRoot = roots.some(root => root && place.startsWith(String(root).replace(/\/+$/, "") + "/"))
    if (!inRoot || !place.includes("/" + recordId + "/") || /\/\.\.?(\/|$)|[\\?#%\x00-\x1f]/.test(place))
        ec.logger.warn("The file " + place + " of the removed record " + recordId + " is not in its folder, and is left")
    else gone.push(place)
}
function deleteGoneFiles() {
    for (const location of gone)
        try {
            const ref = ec.resource.getLocationReference(location)
            if (ref?.getExists()) ref.delete()
        } catch (error) {
            ec.logger.error("The row of " + location + " is removed, the file was not: " + error.message)
        }
}
// A record's attachments. One retained as evidence keeps the record (record/Evidence.js).
function removeFiles(recordEntityName, recordId) {
    for (const row of Array.from(files.find(recordEntityName, recordId, true).forUpdate(true).list())) {
        if (row.isImmutable === "Y" || row.contentUseId || row.importedEvidenceStatus) keep("retained evidence")
        const {contentLocation, recordContentId} = row
        files.remove(row)
        dropFile(contentLocation, recordContentId ? "content_" + recordContentId : recordId)
    }
}
// What was filed on a record: its notes and messages (one filed on another record too only leaves this one; a mail message stays in
// its mailbox), its activities, followers and requests.
function removeFiled(recordEntityName, recordId) {
    const record = {recordEntityName, recordId}
    const eventIds = rows(EVENT_RECORD, record).map(row => row.communicationEventId)
    deleteAll(EVENT_RECORD, record)
    const elsewhere = new Set(among(EVENT_RECORD, "communicationEventId", eventIds).map(row => row.communicationEventId))
    for (const communicationEventId of eventIds.filter(id => !elsewhere.has(id))) {
        for (const field of ["parentCommEventId", "rootCommEventId"])
            for (const reply of rows(EVENT, {[field]: communicationEventId}))
                if (reply.communicationEventId !== communicationEventId)
                    uncheckedCall("update#" + EVENT, {communicationEventId: reply.communicationEventId, [field]: null})
        if (
            files
                .find(EVENT, communicationEventId, true)
                .list()
                .some(row => row.isImmutable === "Y" || row.contentUseId)
        )
            keep("retained evidence")
        uncheckedCall("mantle.party.CommunicationServices.delete#CommunicationEventRows", {communicationEventId})
    }
    const activityIds = rows("mantle.work.effort.WorkEffortRecord", record).map(row => row.workEffortId)
    deleteAll("mantle.work.effort.WorkEffortRecord", record)
    const others = new Set(among("mantle.work.effort.WorkEffortRecord", "workEffortId", activityIds).map(row => row.workEffortId))
    for (const workEffortId of activityIds) if (!others.has(workEffortId) && !workKeeper(workEffortId)) removeWork(workEffortId)
    for (const entityName of [
        "mantle.record.RecordFollower",
        "mantle.request.RequestRecord",
        "mantle.party.communication.EmailMessageRecord"
    ])
        deleteAll(entityName, record)
}
// The forms assigned about a record (a scorecard, an assessment) with their answers, and the answers it names itself.
function removeForms(recordEntityName, recordId, formResponseIds = []) {
    const invitations = rows("mantle.party.FormInvitation", {recordEntityName, recordId})
    const responses = invitations.map(row => row.formResponseId).concat(formResponseIds)
    ec.resource.script("component://mr-mantle/service/mantle/party/FormPublication.js").removeAnswered(
        invitations.map(row => row.formInvitationId),
        people.unique(responses.filter(Boolean))
    )
}
function removeApprovals(recordEntityName, recordId) {
    for (const {approvalId, statusId} of rows("mantle.approval.Approval", {recordEntityName, recordId})) {
        if (statusId === "ApvPending") keep("an approval is waiting")
        deleteAll("mantle.approval.ApprovalDecision", {approvalId})
        for (const {approvalStepId} of rows("mantle.approval.ApprovalStep", {approvalId}))
            for (const entityName of ["ApprovalStepContributor", "ApprovalStepAssignment", "ApprovalStep"])
                deleteAll("mantle.approval." + entityName, {approvalStepId})
        deleteAll("mantle.approval.Approval", {approvalId})
    }
    deleteAll("mantle.approval.ApprovalContributor", {recordEntityName, recordId})
}
const removeRecord = (recordEntityName, recordId) => {
    removeApprovals(recordEntityName, recordId)
    removeFiled(recordEntityName, recordId)
    removeFiles(recordEntityName, recordId)
}
// A work item (an interview's event, a goal, a checklist's task) with the items under it. Its own rows go with it; what another
// record has of it (time worked, a cost, an invoice) keeps it.
const WORK_ROWS = new Set(
    [
        "WorkEffortParty",
        "WorkEffortReminder",
        "WorkEffortFacility",
        "WorkEffortContactMech",
        "WorkEffortAssoc",
        "WorkEffortCommEvent",
        "WorkEffortRecord",
        "WorkEffortSetting",
        "WorkEffortUpdate",
        "WorkEffortCheck",
        "WorkEffortWaiver",
        "WorkEffortStepPolicy",
        "WorkEffortProcessPolicy",
        "WorkEffortRecurrenceInstance",
        "WorkEffortRecurrence",
        "WorkEffortSkillStandard",
        "WorkEffortCategoryAppl",
        "WorkEffortAssetAssign",
        "WikiPageWorkEffort"
    ].map(name => "mantle.work.effort." + name)
)
WORK_ROWS.add("mantle.humanres.checklist.ChecklistStep")
WORK_ROWS.add("mantle.work.calendar.CalendarWorkEffort")
const partsOf = workEffortId => rows(WORK, {parentWorkEffortId: workEffortId}).filter(row => row.workEffortId !== workEffortId)
const heldRows = work => Array.from(work.findRelatedFk([WORK, EVENT]))
function workKeeper(workEffortId) {
    const work = one(WORK, {workEffortId})
    if (!work) return null
    const other = heldRows(work).find(row => !WORK_ROWS.has(row.getEntityName()))
    return other
        ? other.getEntityName()
        : partsOf(workEffortId)
              .map(row => workKeeper(row.workEffortId))
              .find(Boolean) || null
}
function removeWork(workEffortId) {
    const work = one(WORK, {workEffortId})
    if (!work) return
    const keeper = workKeeper(workEffortId)
    if (keeper) keep("work with " + (keeper.endsWith("TimeEntry") ? "time" : "records") + " of its own")
    for (const row of partsOf(workEffortId)) removeWork(row.workEffortId)
    ec.resource.script("component://mr-mantle/service/mantle/work/PrivateNotes.js").removeAll(workEffortId)
    removeForms(WORK, workEffortId)
    removeFiled(WORK, workEffortId)
    removeFiles(WORK, workEffortId)
    for (const row of heldRows(work)) row.delete()
    deleteAll(WORK, {workEffortId})
}
function removeLetters(conditions) {
    for (const {employmentLetterId, contentLocation} of rows(LETTER, conditions)) {
        dropFile(contentLocation, employmentLetterId)
        deleteAll(LETTER, {employmentLetterId})
    }
}
// Whether somebody holds the person's records, an employer of theirs or one they applied to.
const isHeld = partyId => rows(HOLD, {partyId}).some(row => (ms(row.thruDate) ?? Infinity) > nowMs())

// ===== applications =====
const ENDED = ["EaRefused", "EaWithdrawn"]
const offerOpen = offer =>
    ["OfrDraft", "OfrSubmitted", "OfrApproved", "OfrAccepted"].includes(offer.statusId) ||
    (offer.statusId === "OfrIssued" && (ms(offer.expireDate) ?? Infinity) > nowMs())
// The application with all that is its own; what is still under way keeps it.
function removeApplication(application) {
    const {employmentApplicationId} = application
    const offers = rows(OFFER, {employmentApplicationId})
    if (offers.some(offerOpen)) keep("an offer is open")
    const interviews = rows(INTERVIEW, {employmentApplicationId})
    const events = among(
        WORK,
        "workEffortId",
        interviews.map(row => row.workEffortId)
    )
    if (events.some(event => event.statusId !== "WeCancelled" && (ms(event.estimatedStartDate) ?? 0) > nowMs()))
        keep("an interview is to come")
    for (const {employmentOfferId, evidenceLocation} of offers) {
        removeRecord(OFFER, employmentOfferId)
        removeLetters({employmentOfferId})
        dropFile(evidenceLocation, employmentOfferId)
        deleteAll(OFFER, {employmentOfferId})
    }
    removeForms(APPLICATION, employmentApplicationId)
    for (const {workEffortId, callLinkId} of interviews) {
        deleteAll(INTERVIEW, {workEffortId})
        removeWork(workEffortId)
        // the link of its video call and the guests' names; a call that was held has a period of its own (purge_EventRecords_daily)
        if (callLinkId && !rows("moqui.call.CallSession", {callLinkId}).length) {
            deleteAll("moqui.call.CallGuest", {callLinkId})
            deleteAll("moqui.call.CallLink", {callLinkId})
        }
    }
    removeRecord(APPLICATION, employmentApplicationId)
    for (const other of rows(APPLICATION, {duplicateOfApplicationId: employmentApplicationId}))
        uncheckedCall("update#" + APPLICATION, {
            employmentApplicationId: other.employmentApplicationId,
            duplicateOfApplicationId: null
        })
    deleteAll(APPLICATION, {employmentApplicationId})
}
const employmentsOf = partyId => rows(RELATIONSHIP, {fromPartyId: partyId, relationshipTypeEnumId: "PrtEmployee"})
// The person of a removed application, when they were an applicant and nothing else: no login, no relationship, no other role, and
// no record that names them.
function removeApplicant(partyId) {
    const party = partyId && one("mantle.party.Party", {partyId})
    if (!party || party.partyTypeEnumId !== "PtyPerson" || party.privateOwnerUserId) return false
    if (
        rows("moqui.security.UserAccount", {partyId}).length ||
        rows(RELATIONSHIP, {fromPartyId: partyId}).length ||
        rows("mantle.party.PartyRole", {partyId}).some(row => !["Applicant", "_NA_"].includes(row.roleTypeId))
    )
        return false
    return removePerson(party)
}
function removePerson(party) {
    const {partyId} = party
    if (isHeld(partyId)) return false
    // their holds that ended go with them
    const named =
        removal().references(partyId, 1)[0] ||
        removal().foreignRows(party).find(row => row.getEntityName() !== HOLD)?.getEntityName()
    if (named) {
        ec.logger.info("Person " + partyId + " is kept: " + named + " names them")
        return false
    }
    removeFiles("mantle.party.Party", partyId)
    for (const {contentLocation} of rows("mantle.party.PartyContent", {partyId})) dropFile(contentLocation, partyId)
    deleteAll(HOLD, {partyId})
    removal().remove(party, {contacts: true})
    return true
}

// ===== the runs =====
// The days of a purge, 0 (off) when there is none. A user who runs it holds ADMIN_OPERATION_MANAGE and gives the job's own.
function periodOf(job, parameter, given) {
    const days = daysOf(given)
    if (!ec.user.userId) return days
    if (!ec.user.hasPermission("ADMIN_OPERATION_MANAGE"))
        denied("PERMISSION_DENIED", "This purge needs the ADMIN_OPERATION_MANAGE permission")
    const kept = one("moqui.service.job.ServiceJobParameter", {jobName: job, parameterName: parameter})
    if (daysOf(kept?.parameterValue) !== days)
        denied("RETENTION_FIXED", "The days are those of the job " + job + ": change them there")
    return days
}
// Each of what `pages` gives, by `remove` in a transaction of its own, until the time is over. Counts what went, what was kept and
// why, and what failed.
function removeEach(p, what, pages, remove) {
    const until = Date.now() + (Number(p.maxSeconds) || 1500) * 1000
    const out = {removedCount: 0, keptCount: 0, failedCount: 0, keptReasons: {}}
    for (let page = pages(null); page.length; page = page.length < PAGE ? [] : pages(page[page.length - 1]))
        for (const id of page) {
            if (Date.now() > until) return out
            gone = []
            ec.message.pushErrors()
            try {
                ec.transaction.runRequireNew(null, "Removing " + what + " " + id + " failed", () => {
                    remove(id, out)
                    if (ec.message.hasError()) throw new Error(ec.message.getErrorsString())
                })
                out.removedCount++
                deleteGoneFiles()
            } catch (error) {
                const reason = error instanceof Kept ? error.reason : /Kept: ([^\n]+)/.exec(String(error.message))?.[1]
                if (reason) {
                    out.keptCount++
                    out.keptReasons[reason] = (out.keptReasons[reason] || 0) + 1
                } else {
                    out.failedCount++
                    ec.logger.error("Could not remove " + what + " " + id + ", left for the next run: " + error.message)
                }
            } finally {
                ec.message.clearErrors()
                ec.message.popErrors()
            }
        }
    return out
}
function told(what, days, out) {
    const reasons = Object.entries(out.keptReasons).map(([reason, count]) => count + " " + reason)
    ec.logger.info(
        "Removed " +
            out.removedCount +
            " " +
            what +
            " more than " +
            days +
            " days after their end, kept " +
            out.keptCount +
            (reasons.length ? " (" + reasons.join(", ") + ")" : "") +
            ", failed " +
            out.failedCount
    )
    return out
}

function purgeApplicants(p) {
    const days = periodOf("purge_Applicants", "applicantDays", p.applicantDays)
    if (!days) return {removedCount: 0, keptCount: 0, failedCount: 0, personsRemovedCount: 0, keptReasons: {}}
    const cutoff = nowMs() - days * DAY
    return ec.artifactExecution.runAsSystem(() => {
        let persons = 0
        const cf = ec.entity.conditionFactory
        // one whose end was never dated (from an import) comes too, and is kept
        const pages = after => {
            const ended = find(APPLICATION)
                .condition("statusId", "in", ENDED)
                .condition(
                    cf.makeCondition(
                        cf.makeCondition("closedDate", "less", new Date(cutoff)),
                        "or",
                        cf.makeCondition("closedDate", "is-null", null)
                    )
                )
            if (after) ended.condition("employmentApplicationId", "greater", after)
            return Array.from(ended.orderBy("employmentApplicationId").limit(PAGE).list()).map(row => row.employmentApplicationId)
        }
        const out = removeEach(p, "application", pages, employmentApplicationId => {
            const application = find(APPLICATION, {employmentApplicationId}).forUpdate(true).one()
            const closed = ms(application?.closedDate)
            if (!application || !ENDED.includes(application.statusId) || (closed != null && closed >= cutoff))
                keep("changed meanwhile")
            if (closed == null) keep("no date of its end")
            const partyId = application.applyingPartyId
            if (partyId && isHeld(partyId)) keep("a hold")
            // who worked for an employer here when it ended, or does since: their records go with the employment's
            if (partyId && employmentsOf(partyId).some(row => (ms(row.thruDate) ?? Infinity) > closed)) keep("an employee")
            if (rows(OFFER, {employmentApplicationId}).some(offer => offer.statusId === "OfrHired")) keep("an employee")
            removeApplication(application)
            if (removeApplicant(partyId)) persons++
        })
        return Object.assign(told("applications", days, out), {personsRemovedCount: persons})
    })
}

// ===== former employees =====
// What of the person is not finished, or null: it needs their records still.
function unfinished(partyId, partyRelationshipIds) {
    const has = (entityName, conditions, statusIds) => rows(entityName, conditions).some(row => statusIds.includes(row.statusId))
    if (has("mantle.humanres.expense.ExpenseClaim", {partyId}, ["EcsDraft", "EcsReturned", "EcsSubmitted"]))
        return "an open expense claim"
    const approved = rows("mantle.humanres.expense.ExpenseClaim", {partyId, statusId: "EcsApproved"})
    const bills = among(
        "mantle.account.invoice.Invoice",
        "invoiceId",
        approved.map(row => row.invoiceId)
    )
    if (bills.some(row => !["InvoicePmtSent", "InvoiceCancelled", "InvoiceWriteOff"].includes(row.statusId)))
        return "an open expense claim"
    const expense = ec.resource.script("component://mr-mantle/service/mantle/humanres/Expense.js")
    const advances = rows("mantle.humanres.expense.EmployeeAdvance", {partyId})
    if (
        advances.some(
            row =>
                row.statusId === "EasRequested" ||
                (row.statusId === "EasApproved" && expense.advanceMoney(row).outstanding.compare(0) > 0)
        )
    )
        return "an open advance"
    if (has("mantle.humanres.leave.LeaveRequest", {partyId}, ["LrsRequested", "LrsCancelRequested"]))
        return "an open leave request"
    if (has("mantle.humanres.employment.EmploymentChange", {partyId}, ["EchRequested"])) return "an open change of employment"
    if (
        has("mantle.approval.Approval", {subjectPartyId: partyId}, ["ApvPending"]) ||
        has("mantle.approval.Approval", {requestedByPartyId: partyId}, ["ApvPending"])
    )
        return "an approval is waiting"
    if (has(REVIEW, {partyId}, ["PrvInProgress", "PrvApproval", "PrvFinalized"])) return "an open review"
    if (has(TRAINING, {partyId}, ["PtsRequested", "PtsEnrolled"])) return "open training"
    const roots = among(
        WORK,
        "workEffortId",
        rows(CHECKLIST, {partyId}).map(row => row.workEffortId)
    )
    if (roots.some(row => !["WeComplete", "WeClosed", "WeCancelled"].includes(row.statusId))) return "an open checklist"
    const cases = among("mantle.request.PeopleCase", "partyRelationshipId", partyRelationshipIds).map(row => row.requestId)
    if (among("mantle.request.Request", "requestId", cases).some(row => !["ReqCompleted", "ReqCancelled"].includes(row.statusId)))
        return "an open case"
    if (has("mantle.humanres.payroll.Payslip", {partyId}, ["PssPreview"])) return "an unfinished payslip"
    return null
}
function removePersonnel(partyId, cutoff) {
    const employments = employmentsOf(partyId)
    if (employments.some(row => (ms(row.thruDate) ?? Infinity) >= cutoff)) keep("employed here since")
    if (isHeld(partyId)) keep("a hold")
    const partyRelationshipIds = employments.map(row => row.partyRelationshipId)
    const open = unfinished(partyId, partyRelationshipIds)
    if (open) keep(open)

    // the applications that ended while they were employed, the one they were hired by among them; a later one is an applicant's
    const last = Math.max(...employments.map(row => ms(row.thruDate)))
    for (const application of rows(APPLICATION, {applyingPartyId: partyId})) {
        if ((ms(application.closedDate) ?? ms(application.applicationDate) ?? 0) > last) continue
        if (!ENDED.includes(application.statusId) && application.statusId !== "EaHired") keep("an open application")
        removeApplication(application)
    }
    for (const {workEffortId} of rows(GOAL, {partyId})) {
        removeRecord(GOAL, workEffortId)
        deleteAll(GOAL, {workEffortId})
        removeWork(workEffortId)
    }
    for (const {performanceReviewId} of rows(REVIEW, {partyId})) {
        const steps = rows(STEP, {performanceReviewId})
        for (const {performanceReviewStepId, formResponseId} of steps) {
            removeForms(STEP, performanceReviewStepId, [formResponseId])
            deleteAll(STEP, {performanceReviewStepId})
        }
        deleteAll("mantle.humanres.ability.PerformanceNote", {performanceReviewId})
        removeRecord(REVIEW, performanceReviewId)
        deleteAll(REVIEW, {performanceReviewId})
    }
    for (const row of rows(TRAINING, {partyId})) {
        const {personTrainingId} = row
        const results = rows("mantle.humanres.ability.PersonTrainingResult", {personTrainingId})
        removeForms(
            TRAINING,
            personTrainingId,
            results.map(result => result.formResponseId)
        )
        deleteAll("mantle.humanres.ability.PersonTrainingResult", {personTrainingId})
        dropFile(row.certificateHtmlLocation, personTrainingId)
        dropFile(row.certificateLocation, personTrainingId)
        removeRecord(TRAINING, personTrainingId)
        deleteAll(TRAINING, {personTrainingId})
        // the session is the class's; the person's place in it goes
        if (row.workEffortId) deleteAll("mantle.work.effort.WorkEffortParty", {workEffortId: row.workEffortId, partyId})
    }
    deleteAll("mantle.humanres.ability.PartySkillEvaluation", {partyId})
    deleteAll("mantle.humanres.ability.PartySkill", {partyId})
    deleteAll("mantle.humanres.ability.PartyResume", {partyId})
    for (const {partyQualificationId} of rows(QUALIFICATION, {partyId})) {
        removeRecord(QUALIFICATION, partyQualificationId)
        deleteAll(QUALIFICATION, {partyQualificationId})
    }
    for (const {workEffortId} of rows(CHECKLIST, {partyId})) {
        removeRecord(CHECKLIST, workEffortId)
        deleteAll(CHECKLIST, {workEffortId})
        removeWork(workEffortId)
    }
    removeLetters({partyId})
    for (const link of rows(RELATIONSHIP, {fromPartyId: partyId, relationshipTypeEnumId: "PrtEmergencyContact"})) {
        const contact = one("mantle.party.Party", {partyId: link.toPartyId})
        deleteAll(RELATIONSHIP, {partyRelationshipId: link.partyRelationshipId})
        // a contact party is the person's alone (Employees.js emergencyLinks); anyone else stays
        if (contact?.privateOwnerUserId === "_PEOPLE_PRIVATE_" && contact.ownerPartyId === partyId) removePerson(contact)
    }
    for (const partyRelationshipId of partyRelationshipIds) {
        deleteAll("mantle.humanres.employment.EmploymentDraft", {partyRelationshipId})
        removeFiled(EMPLOYMENT, partyRelationshipId)
        removeFiles(EMPLOYMENT, partyRelationshipId)
        // the changes stay with their dates and kinds, which pay is told by; what was written about the person goes
        for (const change of rows("mantle.humanres.employment.EmploymentChange", {partyRelationshipId}))
            if (change.reason || change.withdrawReason)
                uncheckedCall("update#mantle.humanres.employment.EmploymentChange", {
                    employmentChangeId: change.employmentChangeId,
                    reason: null,
                    withdrawReason: null
                })
        if (one(EMPLOYMENT, {partyRelationshipId}))
            uncheckedCall("update#" + EMPLOYMENT, {partyRelationshipId, recordsRemovedDate: ec.user.nowTimestamp})
    }
}
function purgePersonnelRecords(p) {
    const days = periodOf("purge_PersonnelRecords", "personnelDays", p.personnelDays)
    if (!days) return {removedCount: 0, keptCount: 0, failedCount: 0, keptReasons: {}}
    const cutoff = nowMs() - days * DAY
    return ec.artifactExecution.runAsSystem(() => {
        const pages = after => {
            const ended = find("mantle.humanres.employment.EmploymentAndRelationship")
                .condition("relationshipTypeEnumId", "PrtEmployee")
                .condition("thruDate", "less", new Date(cutoff))
                .condition("recordsRemovedDate", null)
            if (after) ended.condition("fromPartyId", "greater", after)
            return Array.from(ended.selectField("fromPartyId").distinct(true).orderBy("fromPartyId").limit(PAGE).list()).map(
                row => row.fromPartyId
            )
        }
        return told(
            "former employees' records",
            days,
            removeEach(p, "the records of person", pages, partyId => removePersonnel(partyId, cutoff))
        )
    })
}

// ===== holds =====
// Who may hold records and end a hold: HR with PEOPLE_HR_EDIT of an employer of the person, and a recruiter with
// PEOPLE_RECRUIT_EDIT for a person who applied to it and never worked for it: an employee's hold, and its reason, are HR's. An
// employer's hold keeps the person's records at every employer.
const mayHold = caps => !!((caps.hrView && caps.hrEdit) || (caps.recruitView && caps.recruitEdit))
function holdScope() {
    const userScope = people.scopeOf()
    if (!mayHold(userScope.capabilities))
        denied("PERMISSION_DENIED", "Holding records needs PEOPLE_HR_EDIT or PEOPLE_RECRUIT_EDIT")
    return userScope
}
// The employers of the caller's scope the person has or had to do with.
function holders(userScope, partyId) {
    const {capabilities: caps} = userScope
    const employedBy = employmentsOf(partyId).map(row => row.toPartyId)
    const employers = caps.hrView && caps.hrEdit ? employedBy : []
    const recruiters =
        caps.recruitView && caps.recruitEdit
            ? rows(APPLICATION, {applyingPartyId: partyId})
                  .map(row => row.organizationPartyId)
                  .filter(id => !employedBy.includes(id))
            : []
    return people.unique(employers.concat(recruiters).filter(id => id && userScope.organizationPartyIds.includes(id)))
}
const personOf = p =>
    text(p.partyId) ||
    (text(p.employmentApplicationId) &&
        one(APPLICATION, {employmentApplicationId: text(p.employmentApplicationId)})?.applyingPartyId) ||
    null
function holdRecords(p) {
    const userScope = holdScope()
    const partyId = personOf(p)
    const found = partyId ? holders(userScope, partyId) : []
    const organizationPartyId = text(p.organizationPartyId) || found[0]
    if (!found.includes(organizationPartyId)) denied("RECORD_UNAVAILABLE", "This person is not available")
    if (partyId === userScope.partyId) denied("OWN_RECORDS", "Another officer holds your own records")
    const reason = text(p.reason)
    if (!reason) denied("REASON_REQUIRED", "Say why the records are held")
    const open = rows(HOLD, {partyId, organizationPartyId}).find(row => (ms(row.thruDate) ?? Infinity) > nowMs())
    if (open) denied("ALREADY_HELD", "This person's records are held already")
    return {
        personnelRecordHoldId: uncheckedCall("create#" + HOLD, {
            partyId,
            organizationPartyId,
            reason: reason.slice(0, 255),
            fromDate: ec.user.nowTimestamp,
            heldByUserId: ec.user.userId
        }).personnelRecordHoldId
    }
}
function endHold(p) {
    const userScope = holdScope()
    const hold = one(HOLD, {personnelRecordHoldId: text(p.personnelRecordHoldId)})
    if (!hold || !holders(userScope, hold.partyId).includes(hold.organizationPartyId))
        denied("RECORD_UNAVAILABLE", "This hold is not available")
    if (hold.partyId === userScope.partyId) denied("OWN_RECORDS", "Another officer holds your own records")
    if (hold.thruDate) denied("ALREADY_ENDED", "This hold has ended")
    uncheckedCall("update#" + HOLD, {
        personnelRecordHoldId: hold.personnelRecordHoldId,
        thruDate: ec.user.nowTimestamp,
        endedByUserId: ec.user.userId
    })
    return {}
}
// For the page of a person or of an application: whether the caller may hold the records, and their employers' hold when there is one.
// Someone who may not is told nothing, so a page need not ask first.
function getHold(p) {
    const userScope = people.scopeOf()
    const partyId = personOf(p)
    const found = partyId && partyId !== userScope.partyId && mayHold(userScope.capabilities) ? holders(userScope, partyId) : []
    if (!found.length) return {mayHold: false, hold: null}
    const hold = rows(HOLD, {partyId}).find(row => !row.thruDate && found.includes(row.organizationPartyId))
    if (!hold) return {mayHold: true, hold: null}
    const user = hold.heldByUserId && one("moqui.security.UserAccount", {userId: hold.heldByUserId})
    return {
        mayHold: true,
        hold: {
            personnelRecordHoldId: hold.personnelRecordHoldId,
            reason: hold.reason,
            fromDate: hold.fromDate,
            organizationName:
                people.organizationNames([hold.organizationPartyId])[hold.organizationPartyId] || hold.organizationPartyId,
            heldByName: user?.userFullName || user?.username || ""
        }
    }
}

;({purgeApplicants, purgePersonnelRecords, holdRecords, endHold, getHold})
