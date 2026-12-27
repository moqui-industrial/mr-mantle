// The hook of People's kinds of approval (mantle.humanres.PeopleApprovalServices answer#ApprovalKind, implementing
// mantle.approval.ApprovalServices.define#Kind; the kinds are ApprovalKind rows in entity/humanres/
// ApprovalAndChecklistAndExpenseEntities.xml): for each kind its revision (what a request is bound to), what its notice and lists
// say (never pay or an amount on a lock screen), the parties it keeps from deciding beside the requester, the person and the
// record's contributors, its default step's candidates, and the permissions and words of its steps. The engine is
// mantle/approval/Approvals.js; People's adapter over it is humanres/Approvals.js.
const people = ec.resource.script("component://mr-mantle/service/mantle/humanres/People.js")
const offers = () => ec.resource.script("component://mr-mantle/service/mantle/humanres/Offers.js")
const payRuns = () => ec.resource.script("component://mr-mantle/service/mantle/humanres/PayrollRuns.js")
const engine = () => ec.resource.script("component://mr-mantle/service/mantle/approval/Approvals.js")
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const rounding = ec.resource.script("component://mr-mantle/service/mantle/account/InvoiceRounding.js")
const {find, one, rows} = lib
const ms = lib.ms

const POSITION = "mantle.humanres.position.EmplPosition"
const CHANGE = "mantle.humanres.employment.EmploymentChange"
const LEAVE_REQUEST = "mantle.humanres.leave.LeaveRequest"
const ATTENDANCE_CORRECTION = "mantle.humanres.attendance.AttendanceCorrection"
const EXPENSE_CLAIM = "mantle.humanres.expense.ExpenseClaim"
const EMPLOYEE_ADVANCE = "mantle.humanres.expense.EmployeeAdvance"
const EMPLOYMENT_OFFER = "mantle.humanres.recruitment.EmploymentOffer"
const PERSON_TRAINING = "mantle.humanres.ability.PersonTraining"
const PERFORMANCE_REVIEW = "mantle.humanres.ability.PerformanceReview"
const PAY_TERM = "mantle.humanres.payroll.PayrollComponentTerm"
const PAY_EXAMPLE = "mantle.humanres.payroll.PayrollComponentExample"
const PAY_COMPONENT = "mantle.humanres.payroll.PayrollComponent"
const PAY_STRUCTURE = "mantle.humanres.payroll.PayrollStructure"
const PAY_LINE = "mantle.humanres.payroll.PayrollStructureComponent"
const PAY_INPUT = "mantle.humanres.payroll.PayrollInput"
const PAY_RUN = "mantle.humanres.payroll.PayrollRun"

const unique = people.unique
const stampOf = row => ms(row?.lastUpdatedStamp) ?? 0
const maxStamp = list => String(Math.max(0, ...list.map(stampOf)))
function enumTexts(enumIds) {
    const ids = unique(enumIds.filter(Boolean))
    if (!ids.length) return {}
    return Object.fromEntries(
        Array.from(find("moqui.basic.Enumeration").condition("enumId", "in", ids).list()).map(row => [
            row.enumId,
            row.description || row.enumId
        ])
    )
}
// The words of People's steps: HR's permission holders are its HR officers, a fallback the HR fallback.
const roleTexts = {AprPermission: "HR officer", AprParty: "Named person", AprFallback: "HR fallback"}
// The employer's HR editors: the staff of the employer whose account holds PEOPLE_HR_EDIT.
const hrEditorsOf = (organizationPartyId, at) => engine().holdersOf("PEOPLE_HR_EDIT", organizationPartyId, at)
const holdersOf = (permission, organizationPartyId, at) => engine().holdersOf(permission, organizationPartyId, at)
// The names of a record's employer and department.
function placeOf(row) {
    const names = people.organizationNames([row.organizationPartyId, row.departmentPartyId].filter(Boolean))
    return {
        organizationName: names[row.organizationPartyId] || row.organizationPartyId || "",
        departmentName: row.departmentPartyId ? names[row.departmentPartyId] || "" : ""
    }
}
const personNameOf = partyId => people.personNames([partyId])[partyId] || partyId

// Each kind: its revision when it is not the record's last change, its description, the parties it excludes, its default step's
// candidates and its permissions beyond ApprovalKind's.
const kinds = {
    PakPosition: {
        describe(recordId) {
            const position = one(POSITION, {emplPositionId: recordId})
            if (!position) return {label: "position " + recordId}
            const positionClass = position.emplPositionClassId
                ? one("mantle.humanres.position.EmplPositionClass", {emplPositionClassId: position.emplPositionClassId})
                : null
            const positionName = position.description || positionClass?.title || recordId
            return {
                label: "position " + positionName,
                message: Object.assign({emplPositionId: recordId, positionName}, placeOf(position))
            }
        }
    },
    // a transfer or a separation, bound to the change row and the employment's revision (People.js employmentRevision)
    PakEmploymentChange: {
        revision(recordId) {
            const change = one(CHANGE, {employmentChangeId: recordId})
            if (!change) return "0"
            return String(ms(change.lastUpdatedStamp) ?? 0) + ":" + people.employmentRevision(change.partyRelationshipId)
        },
        describe(recordId) {
            const change = one(CHANGE, {employmentChangeId: recordId})
            if (!change) return {label: "employment change " + recordId}
            const kindText = (enumTexts([change.changeKindEnumId])[change.changeKindEnumId] || "change").toLowerCase()
            const personName = personNameOf(change.partyId)
            const separation = change.changeKindEnumId === "EckSeparation"
            return {
                label: kindText + " of " + personName,
                message: Object.assign(
                    {
                        employmentChangeId: recordId,
                        partyId: change.partyId,
                        changeText: kindText,
                        personName,
                        subjectText: separation ? "an employment's end" : "the " + kindText + " of " + personName
                    },
                    placeOf(change)
                )
            }
        }
    },
    // a pay change, bound to the change row and the employment's salary rows; with no rule the employer's payroll approvers who
    // read payroll decide it; a rule may route a step to a People approver (PEOPLE_REQUEST_APPROVE), who reads only its salary
    PakPayChange: {
        decidePermissionIds: ["PEOPLE_REQUEST_APPROVE"],
        defaultRoleText: "Payroll approver",
        candidates(p, at) {
            const readers = new Set(holdersOf("PAYROLL_VIEW", p.organizationPartyId, at))
            return holdersOf("PAYROLL_APPROVE", p.organizationPartyId, at).filter(partyId => readers.has(partyId))
        },
        revision(recordId) {
            const change = one(CHANGE, {employmentChangeId: recordId})
            if (!change) return "0"
            // the salary asked for is the change's EmploymentChangePay (K5): a change of it is a change of the request
            const pay = one("mantle.humanres.employment.EmploymentChangePay", {employmentChangeId: recordId})
            const salaries = rows("mantle.humanres.employment.EmploymentSalary", {
                partyRelationshipId: change.partyRelationshipId
            })
            return (
                String(ms(change.lastUpdatedStamp) ?? 0) +
                ":" +
                String(ms(pay?.lastUpdatedStamp) ?? 0) +
                ":pay:" +
                maxStamp(salaries)
            )
        },
        describe(recordId) {
            const change = one(CHANGE, {employmentChangeId: recordId})
            if (!change) return {label: "pay change " + recordId}
            const personName = personNameOf(change.partyId)
            return {
                label: "pay change of " + personName,
                message: Object.assign(
                    {
                        employmentChangeId: recordId,
                        partyId: change.partyId,
                        changeText: "pay change",
                        personName,
                        subjectText: "a pay change"
                    },
                    placeOf(change)
                )
            }
        }
    },
    // leave, or the cancellation of approved leave: the person, the days and what they charge; never the type or the reason
    PakLeave: {
        describe(recordId) {
            const request = one(LEAVE_REQUEST, {leaveRequestId: recordId})
            if (!request) return {label: "leave " + recordId}
            const personName = personNameOf(request.partyId)
            const fromDay = lib.calendarDateText(request.fromDay)
            const thruDay = lib.calendarDateText(request.thruDay)
            const datesText = fromDay === thruDay ? fromDay : fromDay + " to " + thruDay
            const unitText = String(enumTexts([request.unitEnumId])[request.unitEnumId] || "").toLowerCase()
            const amount = Math.round(Number(String(request.chargedAmount ?? 0)) * 100) / 100
            const cancellation = request.statusId === "LrsCancelRequested"
            return {
                label: (cancellation ? "cancellation of leave of " : "leave of ") + personName + ", " + datesText,
                message: Object.assign(
                    {
                        leaveRequestId: recordId,
                        partyId: request.partyId,
                        personName,
                        datesText,
                        chargedText: amount + " " + unitText,
                        subjectText:
                            (cancellation ? "the cancellation of leave for " : "leave for ") + personName + " (" + datesText + ")"
                    },
                    placeOf(request)
                )
            }
        }
    },
    // a correction of a day's attendance: the person, the day and the corrected hours; never the reason
    PakAttendance: {
        describe(recordId) {
            const correction = one(ATTENDANCE_CORRECTION, {attendanceCorrectionId: recordId})
            if (!correction) return {label: "attendance correction " + recordId}
            const personName = personNameOf(correction.partyId)
            const dayText = lib.calendarDateText(correction.attendanceDay)
            const minutes = Number(correction.workedMinutes || 0)
            const workedText = Math.floor(minutes / 60) + ":" + String(minutes % 60).padStart(2, "0")
            return {
                label: "attendance of " + personName + ", " + dayText,
                message: Object.assign(
                    {
                        attendanceCorrectionId: recordId,
                        attendanceDayId: correction.attendanceDayId,
                        partyId: correction.partyId,
                        personName,
                        dayText,
                        workedText,
                        subjectText: "the attendance of " + personName + " on " + dayText + " (" + workedText + " h)"
                    },
                    placeOf(correction)
                )
            }
        }
    },
    // an expense claim, bound to its last change and its receipt set; its authors (who made or changed it or its lines) are its
    // contributors and decide it no more than the claimant (SEC-BOS-119). Its title names no amount; its detail shows the total.
    PakExpenseClaim: {
        revision(recordId) {
            const claim = one(EXPENSE_CLAIM, {invoiceId: recordId})
            const revision = String(ms(claim?.lastUpdatedStamp) ?? 0)
            return claim?.receiptRevisionId ? revision + ":" + claim.receiptRevisionId : revision
        },
        describe(recordId) {
            const claim = one(EXPENSE_CLAIM, {invoiceId: recordId})
            if (!claim) return {label: "expense claim " + recordId}
            const personName = personNameOf(claim.partyId)
            const invoice = one("mantle.account.invoice.Invoice", {invoiceId: recordId})
            const currencyUomId = invoice?.currencyUomId || null
            return {
                label: "expense claim " + recordId + " of " + personName,
                message: Object.assign(
                    {
                        invoiceId: recordId,
                        summary: "Claim total",
                        // with all of its currency's decimals: 40.00 in USD, 1200 in JPY
                        amount: toDecimal(invoice?.invoiceTotal ?? 0)
                            .setScale(rounding.digitsOf(currencyUomId), "HALF_UP")
                            .toString(),
                        currencyUomId,
                        partyId: claim.partyId,
                        personName,
                        subjectText: "the expense claim " + recordId + " of " + personName
                    },
                    placeOf(claim)
                )
            }
        }
    },
    // an employee advance: the person, the employer and department; no amount or purpose
    PakAdvance: {
        describe(recordId) {
            const advance = one(EMPLOYEE_ADVANCE, {employeeAdvanceId: recordId})
            if (!advance) return {label: "employee advance " + recordId}
            const personName = personNameOf(advance.partyId)
            return {
                label: "advance " + recordId + " of " + personName,
                message: Object.assign(
                    {
                        employeeAdvanceId: recordId,
                        partyId: advance.partyId,
                        personName,
                        subjectText: "an advance for " + personName
                    },
                    placeOf(advance)
                )
            }
        }
    },
    // an offer of employment; with no rule the employer's HR officers decide it, never who drafted it or changed its terms or pay
    // (its contributors); never pay
    PakOffer: {
        defaultRoleText: "HR officer",
        candidates: (p, at) => hrEditorsOf(p.organizationPartyId, at),
        excluded(recordId) {
            const offer = one(EMPLOYMENT_OFFER, {employmentOfferId: recordId})
            const creator = offer?.createdByUserId ? one("moqui.security.UserAccount", {userId: offer.createdByUserId}) : null
            return creator?.partyId ? [creator.partyId] : []
        },
        describe(recordId) {
            const offer = one(EMPLOYMENT_OFFER, {employmentOfferId: recordId})
            if (!offer) return {label: "offer " + recordId}
            const personName = personNameOf(offer.partyId)
            const position = offer.emplPositionId ? one(POSITION, {emplPositionId: offer.emplPositionId}) : null
            const positionName = position?.description || offer.emplPositionId || ""
            const openingTitle = offers().openingTitleOf(offer)
            return {
                label: "offer of " + (positionName || openingTitle || "a position") + " to " + personName,
                message: Object.assign(
                    {
                        employmentOfferId: recordId,
                        partyId: offer.partyId,
                        personName,
                        positionName,
                        openingTitle,
                        subjectText: "an offer of " + (positionName || openingTitle || "a position")
                    },
                    placeOf(offer)
                )
            }
        }
    },
    // a place in a training session: the person, the course and the session's day; never the reason or a result
    PakTraining: {
        describe(recordId) {
            const enrollment = one(PERSON_TRAINING, {personTrainingId: recordId})
            if (!enrollment) return {label: "training " + recordId}
            const personName = personNameOf(enrollment.partyId)
            const course = one("mantle.humanres.ability.TrainingClass", {trainingClassId: enrollment.trainingClassId})
            const event = one("mantle.work.effort.WorkEffort", {workEffortId: enrollment.workEffortId})
            const courseText = course?.title || enrollment.trainingClassId || ""
            const dayText = event?.estimatedStartDate ? ec.l10n.format(event.estimatedStartDate, "yyyy-MM-dd") : ""
            return {
                label: "training of " + personName + ": " + courseText,
                message: Object.assign(
                    {
                        personTrainingId: recordId,
                        workEffortId: enrollment.workEffortId,
                        partyId: enrollment.partyId,
                        personName,
                        subjectText: "training for " + personName + " (" + courseText + (dayText ? ", " + dayText : "") + ")"
                    },
                    placeOf(enrollment)
                )
            }
        }
    },
    // a review's finalizing; with no rule the employer's HR officers decide it, never its reviewer; the title names the cycle,
    // never the person
    PakReview: {
        defaultRoleText: "HR officer",
        candidates: (p, at) => hrEditorsOf(p.organizationPartyId, at),
        excluded(recordId) {
            const reviewer = one(PERFORMANCE_REVIEW, {performanceReviewId: recordId})?.managerPartyId
            return reviewer ? [reviewer] : []
        },
        describe(recordId) {
            const review = one(PERFORMANCE_REVIEW, {performanceReviewId: recordId})
            if (!review) return {label: "review " + recordId}
            const personName = personNameOf(review.partyId)
            const cycle = one("mantle.humanres.ability.ReviewCycle", {reviewCycleId: review.reviewCycleId})
            const cycleText = cycle?.cycleName || review.reviewCycleId || ""
            return {
                label: "review of " + personName + ": " + cycleText,
                message: Object.assign(
                    {
                        performanceReviewId: recordId,
                        partyId: review.partyId,
                        personName,
                        subjectText: "a review for " + cycleText
                    },
                    placeOf(review)
                )
            }
        }
    },
    // publishing a pay component's draft term, bound to the term and its examples; with no rule the employer's payroll approvers
    // and HR editors are the candidates, and whoever decides reads payroll; never one who drafted it (its contributors)
    PakPayrollConfig: {
        decidePermissionIds: ["PEOPLE_REQUEST_APPROVE"],
        defaultRoleText: "Payroll approver or HR officer",
        candidates: (p, at) =>
            unique(holdersOf("PAYROLL_APPROVE", p.organizationPartyId, at).concat(hrEditorsOf(p.organizationPartyId, at))),
        revision: recordId =>
            maxStamp(
                [one(PAY_TERM, {payrollComponentTermId: recordId})].concat(rows(PAY_EXAMPLE, {payrollComponentTermId: recordId}))
            ),
        describe(recordId) {
            const term = one(PAY_TERM, {payrollComponentTermId: recordId})
            const component = term ? one(PAY_COMPONENT, {payrollComponentId: term.payrollComponentId}) : null
            if (!component) return {label: "pay component term " + recordId}
            const componentText = component.componentCode + " (" + (component.componentName || component.componentCode) + ")"
            const names = people.organizationNames([component.organizationPartyId])
            return {
                label: "pay component " + componentText,
                message: {
                    payrollStructureId: null,
                    payrollComponentId: component.payrollComponentId,
                    payrollComponentTermId: recordId,
                    sourceText: "the pay component " + componentText,
                    subjectText: "publishing the pay component " + componentText,
                    organizationName: names[component.organizationPartyId] || component.organizationPartyId || ""
                }
            }
        }
    },
    // publishing a pay structure's draft lines, the structure kind of PakPayrollConfig's topic and rules: bound to the structure
    // and its lines; its drafters since its last publication are its contributors
    PakPayrollStructure: {
        decidePermissionIds: ["PEOPLE_REQUEST_APPROVE"],
        defaultRoleText: "Payroll approver or HR officer",
        candidates: (p, at) =>
            unique(holdersOf("PAYROLL_APPROVE", p.organizationPartyId, at).concat(hrEditorsOf(p.organizationPartyId, at))),
        revision: recordId =>
            maxStamp([one(PAY_STRUCTURE, {payrollStructureId: recordId})].concat(rows(PAY_LINE, {payrollStructureId: recordId}))),
        contributorsSince: recordId => one(PAY_STRUCTURE, {payrollStructureId: recordId})?.publishedDate || null,
        describe(recordId) {
            const structure = one(PAY_STRUCTURE, {payrollStructureId: recordId})
            if (!structure) return {label: "pay structure " + recordId}
            const structureName = structure.structureName || recordId
            const names = people.organizationNames([structure.organizationPartyId])
            return {
                label: "pay structure " + structureName,
                message: {
                    payrollStructureId: recordId,
                    payrollComponentId: null,
                    sourceText: "the pay structure " + structureName,
                    subjectText: "publishing the pay structure " + structureName,
                    organizationName: names[structure.organizationPartyId] || structure.organizationPartyId || ""
                }
            }
        }
    },
    // a payroll editor's adjustment: its first input, bound to every input of its series; its makers and changers are its
    // contributors; with no rule the payroll approvers decide; the notice names no person and no amount
    PakPayAdjustment: {
        defaultRoleText: "Payroll approver",
        candidates: (p, at) => holdersOf("PAYROLL_APPROVE", p.organizationPartyId, at),
        revision(recordId) {
            const lead = one(PAY_INPUT, {payrollInputId: recordId})
            if (!lead) return "0"
            return maxStamp(lead.seriesInputId ? rows(PAY_INPUT, {seriesInputId: lead.seriesInputId}) : [lead])
        },
        describe(recordId) {
            const lead = one(PAY_INPUT, {payrollInputId: recordId})
            if (!lead) return {label: "pay adjustment " + recordId}
            const names = people.organizationNames([lead.organizationPartyId])
            return {
                label: "pay adjustment " + recordId,
                message: {
                    payrollInputId: recordId,
                    subjectText: "a pay adjustment",
                    organizationName: names[lead.organizationPartyId] || lead.organizationPartyId || ""
                }
            }
        }
    },
    // a calculated pay run, bound to its population, amounts and source revisions (PayrollRuns.js runRevision); its preparers are
    // its contributors, and no one whose own pay it holds decides it; the notice names the group and the period
    PakPayrollRun: {
        defaultRoleText: "Payroll approver",
        candidates: (p, at) => holdersOf("PAYROLL_APPROVE", p.organizationPartyId, at),
        revision: recordId => payRuns().runRevision(recordId),
        excluded(recordId) {
            return Array.from(
                find("mantle.humanres.payroll.PayrollRunEmployment")
                    .condition("payrollRunId", recordId)
                    .condition("statusId", "not-equals", "PruExcluded")
                    .selectField("partyId")
                    .list()
            )
                .map(row => row.partyId)
                .filter(Boolean)
        },
        describe(recordId) {
            const run = one(PAY_RUN, {payrollRunId: recordId})
            if (!run) return {label: "pay run " + recordId}
            const described = payRuns().runLabel(run)
            const names = people.organizationNames([run.organizationPartyId])
            return {
                label: "pay run " + described.groupName + " " + described.periodText,
                message: {
                    payrollRunId: recordId,
                    subjectText: "a pay run",
                    groupName: described.groupName,
                    periodText: described.periodText,
                    organizationName: names[run.organizationPartyId] || run.organizationPartyId || ""
                }
            }
        }
    }
}

// answer#ApprovalKind: one hook operation of a People kind (define#Kind).
function answer(p) {
    const kind = kinds[p.approvalKindEnumId]
    if (!kind) throw new Error("Not a People kind of approval: " + p.approvalKindEnumId)
    const recordId = p.recordId == null ? null : String(p.recordId)
    switch (p.hookOperation) {
        case "kind":
            return {
                decidePermissionIds: kind.decidePermissionIds || [],
                readPermissionIds: [],
                defaultRoleText: kind.defaultRoleText || null,
                roleTexts
            }
        case "revision":
            return kind.revision ? {revision: kind.revision(recordId)} : {}
        case "describe": {
            const described = kind.describe(recordId)
            return {label: described.label, message: described.message || {}}
        }
        case "facts":
            return {
                matchedPolicies: null,
                excludedPartyIds: kind.excluded && recordId ? kind.excluded(recordId) : [],
                contributorsSince: kind.contributorsSince && recordId ? kind.contributorsSince(recordId) : null
            }
        case "candidates":
            return {candidatePartyIds: kind.candidates ? kind.candidates(p, ms(p.at) ?? ms(ec.user.nowTimestamp)) : null}
        case "completed":
            // each People domain acts on the engine's answer in its own decision service
            return {}
    }
    throw new Error("Unknown approval hook operation " + p.hookOperation)
}

;({answer, kinds})
