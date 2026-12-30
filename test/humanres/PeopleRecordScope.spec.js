// People's records (employment, pay, leave, time clock, reviews, learning, recruiting, expenses) and rates found under a grant with
// the organization filters: by who reads people's records, of the employers they work for or the one chosen; what a person is paid
// by who reads payroll; an advance by the person it is of; a confidential case by who handles them.
// Run: ./moq test mr-mantle --spec PeopleRecordScope
const prefix = "HRS"
const orgA = prefix + "_ORG_A",
    orgB = prefix + "_ORG_B"
const {system, make, put, keyOf, organization, user, grants, as, idsOf, differences} =
    ec.resource.script("component://mr-mantle/test/party/RecordScopeFixtures.js")(prefix, "People record scope")
const H = "mantle.humanres."
const names = (area, list) => list.split(" ").map(name => H + area + "." + name)
// what names its organization
const own = [
    ...names("ability", "PerformanceReview PersonGoal PersonTraining ReviewCycle ReviewTemplate TrainingClass TrainingSession"),
    ...names("attendance", "AttendanceCorrection AttendanceDay AttendanceImport AttendancePunch KioskBadge"),
    ...names("checklist", "ChecklistTemplate EmploymentChecklist"),
    ...names("employment", "EmploymentAssignment EmploymentChange EmploymentDraft EmploymentLetter PersonnelRecordHold"),
    ...names("leave", "LeaveAllocation LeaveBlockedInterval LeaveLedgerEntry LeavePolicy LeavePolicyAssignment LeaveRequest"),
    ...names("position", "EmplPosition"),
    ...names("recruitment", "ApplicationInterview EmploymentOffer JobOpening"),
    ...names("schedule", "WorkingSchedule")
]
// the same of pay
const paid = names("payroll", "PayrollAssignment PayrollComponent PayrollExchangeBatch PayrollGroup PayrollInput PayrollObligation PayrollRecovery PayrollRun PayrollStructure PayrollTaxProfile")
// a part and the record it is found with
const parts = [
    ["ability.PerformanceReviewStep", "ability.PerformanceReview"],
    ["attendance.AttendanceCorrectionInterval", "attendance.AttendanceCorrection", {intervalSeqId: "01"}],
    ["leave.LeaveRequestSegment", "leave.LeaveRequest", {segmentSeqId: "01"}],
    ["leave.LeaveAccrualRule", "leave.LeavePolicy"],
    ["schedule.WorkingScheduleLine", "schedule.WorkingSchedule"]
]
const paidParts = [
    ["payroll.PayrollComponentTerm", "payroll.PayrollComponent"],
    ["payroll.PayrollRunEmployment", "payroll.PayrollRun"],
    ["rate.PayGradeSalary", "rate.PayGrade"]
]
const users = {}
const suffixes = {[orgA]: "_A", [orgB]: "_B"}
const person = suffix => prefix + suffix + "_EMPLOYEE"
// Each reader with the organization chosen and the employers whose records they find.
const readers = () => [[users.hr, null, [orgA]], [users.other, null, [orgB]], [users.payroll, null, [orgA, orgB]], [users.colleague, null, []],
    [users.admin, orgB, [orgB]]]
// and of pay: HR finds none
const payReaders = () => readers().map(reader => (reader[0] === users.hr || reader[0] === users.other ? [reader[0], null, []] : reader))
const theirs = (entity, organizations) => organizations.map(partyId => prefix + suffixes[partyId])

spec({
    setupSpec() {
        system(() => {
            organization(orgA, "People record scope A")
            organization(orgB, "People record scope B")
            grants()
            for (const [kind, orgs, permissions] of [["hr", [orgA], ["PEOPLE_HR_VIEW"]], ["other", [orgB], ["PEOPLE_HR_VIEW"]],
                ["payroll", [orgA, orgB], ["PAYROLL_VIEW"]], ["money", [orgA, orgB], ["TIME_ENTRY_RATE"]], ["billing", [orgB], ["TIME_ENTRY_RATE"]], ["both", [orgA], ["TIME_ENTRY_RATE", "PAYROLL_VIEW"]],
                ["colleague", [orgA], []], ["handler", [orgA], ["PEOPLE_CASE_HANDLE"]],
                ["wages", [orgA], ["PEOPLE_DIRECTORY_VIEW", "PAYROLL_VIEW"]]])
                users[kind] = user(kind, orgs, permissions, prefix + "_USER_GRANT")
            users.admin = user("admin", [orgA, orgB], ["PEOPLE_HR_VIEW", "PAYROLL_VIEW"], prefix + "_ADMIN_GRANT")
            // of each, the work an interview, a session, a goal or a rate names, and an employee, A's of an employment that has ended
            for (const [partyId, suffix] of Object.entries(suffixes)) {
                put("mantle.work.effort.WorkEffort", {workEffortId: prefix + suffix, workEffortTypeEnumId: "WetProject",
                    workEffortName: "People record scope", organizationPartyId: partyId})
                make("mantle.party.Party", {partyId: person(suffix), partyTypeEnumId: "PtyPerson"})
                make("mantle.party.Person", {partyId: person(suffix), firstName: "Scope", lastName: "Employee" + suffix})
                put("mantle.party.PartyRelationship", {partyRelationshipId: prefix + suffix, fromPartyId: person(suffix), toPartyId: partyId,
                    relationshipTypeEnumId: "PrtEmployee", fromDate: 0, ...(suffix === "_A" ? {thruDate: 86400000} : {})})
                put(H + "employment.Employment", {partyRelationshipId: prefix + suffix})
            }
        })
    }
})

feature("a people's record is found by who reads them, of the employers they work for, and its parts with it; one of pay by who reads payroll", {
    when() {
        system(() => {
            for (const [organizationPartyId, suffix] of Object.entries(suffixes)) {
                const id = prefix + suffix
                const values = {organizationPartyId, partyRelationshipId: id, partyId: person(suffix), fromDate: 0}
                const fill = (entity, more = {}) => {
                    const fields = Array.from(ec.entity.getEntityDefinition(entity).allFieldNames)
                    put(entity, {...Object.fromEntries(Object.entries(values).filter(([field]) => fields.includes(field))), ...more, [keyOf(entity)]: id})
                }
                for (const entity of [...own, ...paid, H + "rate.PayGrade"]) fill(entity)
                for (const [part, whole, more] of [...parts, ...paidParts]) fill(H + part, {[keyOf(H + whole)]: id, ...more})
            }
        })
        return {
            own: differences(own, theirs, readers()),
            parts: differences(parts.map(([part]) => H + part), theirs, readers()),
            pay: differences([...paid, ...paidParts.map(([part]) => H + part)], theirs, payReaders())
        }
    },
    then({own, parts, pay}) {
        own.join("\n") == ""
        parts.join("\n") == ""
        pay.join("\n") == ""
    }
})

feature("an employment and what is known of a person are found by their employer, also after it has ended, and pay by its payroll", {
    when() {
        system(() => {
            make("moqui.basic.Enumeration", {enumId: prefix + "_SKILL", enumTypeId: "SkillType", description: "People record scope"})
            for (const suffix of Object.values(suffixes)) {
                const partyId = person(suffix)
                put(H + "employment.EmploymentPayHistory", {employmentPayHistoryId: prefix + suffix, partyRelationshipId: prefix + suffix, payDate: "2026-01-31"})
                put(H + "ability.PartyQualification", {partyQualificationId: prefix + suffix, partyId})
                put(H + "ability.PartySkill", {partyId, skillTypeEnumId: prefix + "_SKILL"})
                put(H + "employment.Employee", {partyId})
                put(H + "employment.EmploymentSalary", {employmentSalaryId: prefix + suffix, partyRelationshipId: prefix + suffix, fromDate: 0, amount: 5000})
                put(H + "employment.EmploymentBenefit", {employmentBenefitId: prefix + suffix, partyRelationshipId: prefix + suffix, benefitTypeId: "Health", fromDate: 0, cost: 400})
                put(H + "employment.EmploymentChangePay", {employmentChangeId: prefix + suffix, salaryAmount: 5000})
                // a second offer of each employer, with its pay terms
                put(H + "recruitment.EmploymentOffer", {employmentOfferId: prefix + suffix + "_PAY", organizationPartyId: suffix === "_A" ? orgA : orgB, payAmount: 5000})
                // and a letter of them
                put(H + "employment.EmploymentLetter", {employmentLetterId: prefix + suffix + "_PAY", organizationPartyId: suffix === "_A" ? orgA : orgB, includesPay: "Y"})
            }
        })
        const people = (entity, organizations) => organizations.map(partyId => person(suffixes[partyId]))
        // an employee's wage statement is deleted by who reads pay, and is a missing one to HR
        const STATEMENT = "mantle.other.tax.TaxStatement"
        system(() => {
            put("mantle.party.time.TimePeriod", {timePeriodId: prefix, timePeriodTypeId: "FiscalYear", partyId: orgA, fromDate: "2025-01-01", thruDate: "2025-12-31"})
            const {formResponseId} = call("org.moqui.impl.ScreenServices.create#FormResponse", {formId: "UsaIrsW2", responseMap: {}})
            // and a year of the other employer
            put("mantle.party.time.TimePeriod", {timePeriodId: prefix + "_B", timePeriodTypeId: "FiscalYear", partyId: orgB, fromDate: "2025-01-01", thruDate: "2025-12-31"})
            put(STATEMENT, {formResponseId, taxStatementId: prefix, timePeriodId: prefix, organizationPartyId: orgA, partyId: person("_A"), partyRelationshipId: prefix + "_A", formId: "UsaIrsW2"})
        })
        const wages = [users.hr, users.payroll].map(username => {
            as(username, null, () => call("mantle.other.TaxServices.delete#TaxStatement", {taxStatementId: prefix}))
            return ec.entity.find(STATEMENT).condition("taxStatementId", prefix).disableAuthz().count()
        })
        return {
            wages,
            employments: differences([H + "employment.Employment", H + "employment.EmploymentAndRelationship", H + "ability.PartyQualification"],
                theirs, readers()),
            people: differences([H + "ability.PartySkill"], people, readers()),
            pay: differences([H + "employment.EmploymentPayHistory", H + "employment.EmploymentSalary", H + "employment.EmploymentBenefit",
                H + "employment.EmploymentChangePay"],
                theirs, payReaders()),
            tax: differences([H + "employment.Employee"], people, payReaders()),
            // a tax statement is not one of zero for who does not find the pay, nor are the year's records and file of them made
            statement: as(users.hr, null, () =>
                [["get#EmploymentInfo", {partyRelationshipId: prefix + "_A"}], ["create#PeriodWageAndTaxRecords", {}], ["generate#Efw2File", {submitterPartyId: orgA}]]
                    .every(([name, parameters]) => {
                        try {
                            call(H + "PayrollDocumentServices." + name, {timePeriodId: prefix, ...parameters})
                        } catch (e) {
                            ec.message.clearErrors()
                            return /PERMISSION_DENIED: Reading pay/.test(e.message)
                        }
                    })),
            // payroll reads the year's wages of the employers it works for, and answers for another's year as for a missing one
            wageYears: [["_A", prefix], ["_B", prefix + "_B"]]
                .map(([suffix, timePeriodId]) => as(users.wages, null, () => {
                    try {
                        const read = call(H + "PayrollDocumentServices.get#EmploymentInfo", {timePeriodId, partyRelationshipId: prefix + suffix})
                        return read.employeeLastName
                    } catch (e) {
                        ec.message.clearErrors()
                        return String(e.message).match(/RECORD_UNAVAILABLE/)?.[0] || String(e.message)
                    }
                })).join(),
            offers: [users.hr, users.payroll].map(username => as(username, null, () => idsOf(H + "recruitment.EmploymentOffer").join())).join("/"),
            letters: [[users.hr, null], [users.payroll, null], [users.admin, orgB]].map(([username, chosen]) =>
                as(username, chosen, () => idsOf(H + "employment.EmploymentLetter").join())).join("/")
        }
    },
    then({wages, employments, people, pay, tax, statement, wageYears, offers, letters}) {
        wages == [1, 0]
        employments.join("\n") == ""
        people.join("\n") == ""
        pay.join("\n") == ""
        tax.join("\n") == ""
        statement
        wageYears == "Employee_A,RECORD_UNAVAILABLE"
        offers == "HRS_A/HRS_A,HRS_A_PAY,HRS_B,HRS_B_PAY"
        letters == "HRS_A/HRS_A,HRS_A_PAY,HRS_B,HRS_B_PAY/HRS_B,HRS_B_PAY"
    }
})

feature("a payroll adjustment is found of the employer, by its organization or its employment, and one of neither, a tax for one, by all", {
    when() {
        const ADJUSTMENT = H + "employment.PayrollAdjustment",
            DETAIL = H + "employment.PayrollAdjustmentDetail"
        const add = (id, values) => {
            put(ADJUSTMENT, {payrollAdjustmentId: id, itemTypeEnumId: "ItemPayrollTaxes", description: id, payrollPhaseEnumId: "PrphTax",
                rateBasisEnumId: "PrbsGross", fromDate: 0, ...values})
            put(DETAIL, {payrollAdjustmentId: id, detailSeqId: "01", rate: -0.1})
        }
        system(() => {
            for (const [organizationPartyId, suffix] of Object.entries(suffixes)) {
                add(prefix + suffix, {organizationPartyId})
                add(prefix + suffix + "_E", {partyRelationshipId: prefix + suffix})
            }
            add(prefix + "_N", {})
        })
        const adjustments = (entity, organizations) => theirs(entity, organizations).flatMap(id => [id, id + "_E"]).concat(prefix + "_N").sort()
        return {
            found: differences([ADJUSTMENT, DETAIL], adjustments, payReaders()),
            // what payroll of the employer calculates for a gross pay of 1000 by a tax of no organization
            tax: as(users.payroll, null, () => {
                const amounts = Object.fromEntries(["payAmount", "taxablePayAmount", "socialTaxablePayAmount", "medicalTaxablePayAmount"]
                    .map(name => [name, 1000]).concat(["taxableYtdIncome", "socialTaxableYtdIncome", "medicalTaxableYtdIncome"].map(name => [name, 0])))
                const out = call("mantle.humanres.PayrollServices.calculate#PayrollAdjustment", {...amounts, payrollAdjustmentId: prefix + "_N",
                    partyRelationshipId: prefix + "_B", timePeriodTypeId: "PayrollMonth", currencyUomId: "USD", employee: {}, priorAdjustmentList: []})
                return [out.adjustmentApplies, Number(String(out.quantity)) * Number(String(out.amount))].join()
            })
        }
    },
    then({found, tax}) {
        found.join("\n") == ""
        tax == "true,-100"
    }
})

feature("an advance is found by the person it is of, and a confidential case by who handles them", {
    when() {
        const ADVANCE = H + "expense.EmployeeAdvance",
            CASE = "mantle.request.PeopleCase"
        system(() => {
            put(ADVANCE, {employeeAdvanceId: prefix + "_A", organizationPartyId: orgA, partyId: users.colleague})
            put(ADVANCE, {employeeAdvanceId: prefix + "_B", organizationPartyId: orgB, partyId: person("_B")})
            for (const [organizationPartyId, suffix] of Object.entries(suffixes)) {
                put("mantle.request.Request", {requestId: prefix + suffix, requestName: "People record scope"})
                put(CASE, {requestId: prefix + suffix, organizationPartyId})
            }
        })
        const read = (username, entity) => as(username, null, () => idsOf(entity).join())
        return {
            own: read(users.colleague, ADVANCE),
            hr: read(users.hr, ADVANCE),
            handler: read(users.handler, CASE),
            notHandler: read(users.hr, CASE)
        }
    },
    then({own, hr, handler, notHandler}) {
        own == "HRS_A"
        hr == "HRS_A"
        handler == "HRS_A"
        notHandler == ""
    }
})

feature("who works for two employers asks for leave at the one not chosen, and approves a report's there", {
    when() {
        const L = "mantle.humanres.LeaveServices."
        const ids = {}
        system(() => {
            const rights = ["PEOPLE_SELF_SERVICE", "PEOPLE_TEAM_VIEW", "PEOPLE_REQUEST_APPROVE", "PEOPLE_HR_VIEW"]
            users.two = user("two", [orgA, orgB], rights, prefix + "_USER_GRANT")
            users.report = user("report", [orgB], ["PEOPLE_SELF_SERVICE"], prefix + "_USER_GRANT")
            users.lead = user("lead", [orgB], rights, prefix + "_USER_GRANT")
            const employ = (fromPartyId, toPartyId) =>
                call("mantle.humanres.EmploymentServices.create#Employment", {fromPartyId, toPartyId, fromDate: 0}).partyRelationshipId
            employ(users.two, orgA)
            employ(users.lead, orgB)
            ids.two = employ(users.two, orgB)
            ids.report = employ(users.report, orgB)
            for (const [manager, partyId] of [[users.two, users.report], [users.lead, users.two]])
                make("mantle.party.PartyRelationship", {relationshipTypeEnumId: "PrtManager", fromPartyId: manager, toPartyId: partyId, fromDate: 0})
            put(H + "leave.LeavePolicy", {leavePolicyId: prefix + "_LEAVE", organizationPartyId: orgB, policyName: "Leave without a balance",
                leaveTypeEnumId: "PltAnnual", unitEnumId: "LuDays", allocationRequired: "N", fromDate: 0})
            for (const [partyRelationshipId, partyId] of [[ids.two, users.two], [ids.report, users.report]])
                put(H + "leave.LeavePolicyAssignment", {leavePolicyAssignmentId: prefix + "_" + partyRelationshipId, organizationPartyId: orgB,
                    leavePolicyId: prefix + "_LEAVE", leaveTypeEnumId: "PltAnnual", partyRelationshipId, partyId, fromDate: 0})
        })
        const ask = (username, chosen, partyRelationshipId) =>
            as(username, chosen, () => call(L + "submit#Request", {partyRelationshipId, leaveTypeEnumId: "PltAnnual", fromDate: "2027-03-02",
                thruDate: "2027-03-03"}))
        const own = ask(users.two, orgA, ids.two)
        const reported = ask(users.report, orgB, ids.report)
        const approved = as(users.two, orgA, () => call(L + "decide#Request", {leaveRequestId: reported.leaveRequestId, decision: "approve"}))
        return {own: own.statusId, reported: reported.statusId, approved: approved.statusId}
    },
    then({own, reported, approved}) {
        own == "LrsRequested"
        reported == "LrsRequested"
        approved == "LrsApproved"
    }
})

feature("a rate is found in its organization, with its project's, and one of neither by all; what a person is paid by who sees pay", {
    when() {
        const RATE = H + "rate.RateAmount"
        const amount = {ratePurposeEnumId: "RaprClient", rateTypeEnumId: "RatpStandard", timePeriodUomId: "TF_hr", rateAmount: 90,
            rateCurrencyUomId: "USD", fromDate: 0}
        system(() => {
            for (const [organizationPartyId, suffix] of Object.entries(suffixes)) {
                put(RATE, {...amount, rateAmountId: prefix + suffix, organizationPartyId})
                put(RATE, {...amount, rateAmountId: prefix + suffix + "_P", workEffortId: prefix + suffix})
            }
            put(RATE, {...amount, rateAmountId: prefix + "_N"})
        })
        const cases = readers().map(reader => (reader[0] === users.colleague ? [users.colleague, null, [orgA]] : reader))
        const found = differences([RATE], (entity, organizations) => theirs(entity, organizations)
            .flatMap(id => [id, id + "_P"]).concat(prefix + "_N").sort(), cases)
        system(() => {
            // what A's former employee and B's employee are paid, and one nobody has employed
            put(RATE, {...amount, rateAmountId: prefix + "_PAY_C", rateAmount: 40, ratePurposeEnumId: "RaprVendor", partyId: users.colleague})
            for (const suffix of Object.values(suffixes))
                put(RATE, {...amount, rateAmountId: prefix + "_PAY" + suffix, rateAmount: 40, ratePurposeEnumId: "RaprVendor", partyId: person(suffix)})
            put("mantle.work.time.TimeEntry", {timeEntryId: prefix + "_A", partyId: person("_A"), workEffortId: prefix + "_A", hours: 2,
                fromDate: 0, rateAmountId: prefix + "_A_P", vendorRateAmountId: prefix + "_PAY_A"})
        })
        const T = "mantle.work.TimeServices."
        const entryAmount = ratePurposeEnumId => String(Number(String(call(T + "get#TimeEntryAmount",
            {timeEntryId: prefix + "_A", ratePurposeEnumId}).amountTotal)))
        const told = answer => {
            try {
                return answer()
            } catch (e) {
                ec.message.clearErrors()
                return "not told"
            }
        }
        const workerRate = {ratePurposeEnumId: "RaprVendor", rateTypeEnumId: "RatpStandard", rateCurrencyUomId: "USD"}
        return {
            found,
            // what the time is billed at, and what its worker is paid for it
            billed: [users.money, users.colleague].map(username => as(username, null, () => told(() => entryAmount("RaprClient")))).join("/"),
            // the rate of a worker named by their employment, and of the worker of a time entry
            worker: [users.payroll, users.money].map(username => as(username, null, () => [
                () => call(T + "find#RateAmount", {...workerRate, partyRelationshipId: prefix + "_B"}).rateAmountId,
                () => call(T + "find#TimeEntryRateAmount", {...workerRate, timeEntry: ec.entity.find("mantle.work.time.TimeEntry")
                    .condition("timeEntryId", prefix + "_A").disableAuthz().one()}).rateAmountId
            ].map(told).join())).join("/"),
            paid: as(users.payroll, null, () => entryAmount("RaprVendor")),
            // an employee's pay by payroll at their employer, also when they have left, and a contractor's by who manages money
            pay: [users.payroll, users.money, users.both, users.colleague].map(username => as(username, null, () =>
                idsOf(RATE).filter(id => id.startsWith(prefix + "_PAY")).join())).join("/"),
            // Rates: the former employee's rate of then, and the one they have since as a contractor
            leaver: [users.payroll, users.money].map(username => as(username, null, () => {
                const rate = {ratePurposeEnumId: "RaprVendor", partyId: person("_A"), workEffortId: null, organizationPartyId: orgA}
                const rates = [{...rate, rateAmountId: "then", fromDate: 0}, {...rate, rateAmountId: "since", fromDate: 2 * 86400000}]
                const {readable} = ec.resource.script("component://mr-mantle/service/mantle/humanres/RateAccess.js")
                const may = call("mantle.work.ProjectBillingServices.check#RateAccess", {need: "none"})
                return readable(rates, may).map(found => found.rateAmountId).join()
            })).join("/"),
            // one of B alone asks for time on A's project: the project's rate applies
            priced: as(users.billing, null, () => call(T + "find#RateAmount", {ratePurposeEnumId: "RaprClient",
                rateTypeEnumId: "RatpStandard", rateCurrencyUomId: "USD", workEffortId: prefix + "_A"}).rateAmountId)
        }
    },
    then({found, pay, leaver, priced, billed, worker, paid}) {
        found.join("\n") == ""
        pay == "HRS_PAY_A,HRS_PAY_B/HRS_PAY_C/HRS_PAY_A,HRS_PAY_C/"
        leaver == "then/since"
        priced == "HRS_A_P"
        billed == "180/not told"
        worker == "HRS_PAY_B,HRS_PAY_A/not told,not told"
        paid == "80"
    }
})
