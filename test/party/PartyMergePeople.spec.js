// What a person has as an employee, a manager, an approver or a payee, in a merge (humanres/PeopleMerge.js): each record that names
// the merged person names the survivor and is otherwise as it was, two that one person has once are joined, a request goes on waiting
// and is never decided by who it is about, and two records that cannot be one person's refuse the preview and the merge alike.
// Run: ./moq test mr-mantle --spec PartyMergePeople
const H = "mantle.humanres."
const org = "PMPL_ORG",
    other = "PMPL_OTHER"
const day = 86400000
const now = Date.now()
const make = (entity, values) => call("create#" + entity, values)
const find = (entity, conditions) => ec.entity.find(entity).condition(conditions).useCache(false).disableAuthz()
const rows = (entity, conditions) => Array.from(find(entity, conditions).orderByKey().list())
const one = (entity, conditions) => find(entity, conditions).one()
function refused(service, parameters) {
    try {
        call(service, parameters)
        return ""
    } catch (error) {
        ec.message.clearErrors()
        return String(error.message)
    }
}
const preview = parties => call("mantle.party.DuplicateServices.check#PartyMerge", parties).reasonCode
const merge = parties => refused("mantle.party.DuplicateServices.merge#Parties", parties)
function person(partyId) {
    make("mantle.party.Party", {partyId, partyTypeEnumId: "PtyPerson"})
    make("mantle.party.Person", {partyId, firstName: "Merge", lastName: partyId})
    return partyId
}
// two duplicates, the first merged into the second
const pair = name => ({fromPartyId: person("PMPL_" + name + "_A"), toPartyId: person("PMPL_" + name + "_B")})
function employ(partyId, values = {}) {
    const {partyRelationshipId} = make("mantle.party.PartyRelationship", {
        relationshipTypeEnumId: "PrtEmployee",
        fromPartyId: partyId,
        fromRoleTypeId: "Employee",
        toPartyId: org,
        toRoleTypeId: "OrgInternal",
        fromDate: now - 900 * day,
        ...values
    })
    make(H + "employment.Employment", {partyRelationshipId})
    return partyRelationshipId
}
// an account of a person who may decide requests
function decider(partyId) {
    make("moqui.security.UserAccount", {
        userId: partyId,
        username: partyId,
        partyId,
        currentPassword: "16ac58bbfa332c1c55bd98b53e60720bfa90d394",
        passwordHashType: "SHA"
    })
    make("moqui.security.UserGroupMember", {userId: partyId, userGroupId: "PMPL_DECIDERS", fromDate: 0})
}

spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        for (const partyId of [org, other]) {
            make("mantle.party.Party", {partyId, partyTypeEnumId: "PtyOrganization", ownerPartyId: partyId})
            make("mantle.party.Organization", {partyId, organizationName: partyId})
            make("mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"})
        }
        make("moqui.security.UserGroup", {userGroupId: "PMPL_DECIDERS", description: "Merge deciders"})
        make("moqui.security.UserGroupPermission", {
            userGroupId: "PMPL_DECIDERS",
            userPermissionId: "PEOPLE_REQUEST_APPROVE",
            fromDate: 0
        })
        // the parents of the rows that have one in their key
        make("mantle.approval.ApprovalStep", {approvalStepId: "PMPL_KEY"})
        make(H + "attendance.AttendanceImport", {attendanceImportId: "PMPL_KEY"})
        make(H + "payroll.PayrollExchangeBatch", {payrollExchangeBatchId: "PMPL_KEY"})
        make("mantle.work.effort.WorkEffort", {workEffortId: "PMPL_KEY", workEffortTypeEnumId: "WetTask"})
        make("mantle.party.time.TimePeriod", {
            timePeriodId: "PMPL_YEAR",
            timePeriodTypeId: "FiscalYear",
            partyId: org,
            fromDate: "2026-01-01",
            thruDate: "2026-12-31"
        })
    },
    setup() {
        ec.artifactExecution.disableAuthz()
    },
    cleanup() {
        ec.message.clearErrors()
        ec.artifactExecution.enableAuthz()
    }
})

feature("each record of People, time and approvals that names the merged person names the survivor, otherwise unchanged", {
    when() {
        const parties = pair("ALL")
        const {fromPartyId, toPartyId} = parties
        // The fields that name a person, from the entities, so that a new one is decided on. An organization's and a unit's name none,
        // the holders of a position and a class are the first merge spec's (PartyMergePeriods), and what has the person in its key is
        // the next feature's.
        const names = Array.from(ec.entity.getAllEntityNames("mantle\\.(humanres|approval)\\..*", false)).concat([
            "mantle.work.time.Timesheet",
            "mantle.work.time.TimeEntry",
            "mantle.party.PartyBadge",
            "mantle.other.tax.TaxStatement"
        ])
        const elsewhere = ["organizationPartyId", "departmentPartyId", "teamPartyId", "clientPartyId", "vendorPartyId"]
        const lines = names
            .map(entity => ({entity, definition: ec.entity.getEntityDefinition(entity)}))
            .filter(({entity, definition}) => !definition.isViewEntity && !/\.EmplPosition(Class)?Party$/.test(entity))
            .map(({entity, definition}) => {
                const keys = Array.from(definition.getPkFieldNames())
                const fields = Array.from(definition.getAllFieldNames())
                return {
                    entity,
                    keys,
                    fields: fields.filter(name => /(^p|P)artyId$/.test(name) && ![...keys, ...elsewhere].includes(name))
                }
            })
            .filter(line => line.fields.length)
        const partyRelationshipId = employ(fromPartyId)
        const evidence = {
            [H + "payroll.Payslip"]: {
                organizationPartyId: org,
                timePeriodId: "PMPL_YEAR",
                runKindEnumId: "PrkRegular",
                statusId: "PssIssued",
                payDay: "2026-01-31",
                grossAmount: 5000.25,
                netAmount: 3900.1,
                issuedDate: now - 300 * day
            },
            [H + "rate.RateAmount"]: {rateAmount: 41.5, fromDate: now - 800 * day, thruDate: now - 400 * day},
            [H + "leave.LeaveLedgerEntry"]: {amount: 12.5},
            [H + "employment.EmploymentPayDetail"]: make(H + "employment.EmploymentPayHistory", {
                partyRelationshipId,
                payDate: "2026-02-27"
            }),
            [H + "employment.EmploymentLeave"]: {partyRelationshipId, fromDate: "2026-03-02"},
            "mantle.work.time.TimeEntry": {hours: 7.5, fromDate: now - 40 * day},
            "mantle.other.tax.TaxStatement": {timePeriodId: "PMPL_YEAR", reportedAmount: 61000.75}
        }
        for (const line of lines) {
            const values = Object.fromEntries(line.fields.map(name => [name, fromPartyId]))
            // a key of several fields, or of the work it is about, has no number of its own
            const key =
                line.keys.length > 1 || line.keys[0] === "workEffortId"
                    ? Object.fromEntries(line.keys.map(name => [name, "PMPL_KEY"]))
                    : {}
            const made = make(line.entity, {...values, ...(evidence[line.entity] || {}), ...key})
            line.id = Object.fromEntries(line.keys.map(name => [name, key[name] ?? made[name]]))
            line.before = one(line.entity, line.id).getMap()
        }
        const error = merge(parties)
        const left = [],
            changed = []
        for (const {entity, id, fields, before} of lines) {
            const after = one(entity, id).getMap()
            for (const [name, value] of Object.entries(before)) {
                if (name === "lastUpdatedStamp") continue
                if (fields.includes(name)) {
                    if (after[name] !== toPartyId) left.push(entity + "." + name)
                } else if (String(after[name]) !== String(value)) changed.push(entity + "." + name)
            }
        }
        return {error, count: lines.length, left, changed}
    },
    then({error, count, left, changed}) {
        error == ""
        count > 45
        left == []
        changed == []
    }
})

feature("a skill, a reminder, the tax details and an open week that both have are one, and a paid hour stays paid", {
    when() {
        const parties = pair("JOIN")
        const {fromPartyId, toPartyId} = parties
        const SKILL = H + "ability.PartySkill",
            REMINDER = "mantle.work.effort.WorkEffortReminder",
            EMPLOYEE = H + "employment.Employee",
            SHEET = "mantle.work.time.Timesheet",
            ENTRY = "mantle.work.time.TimeEntry",
            SOURCE = H + "payroll.PayrollInputSource"
        for (const skill of ["A", "B", "C"])
            make("moqui.basic.Enumeration", {enumId: "PMPL_SKILL_" + skill, enumTypeId: "SkillType", description: skill})
        const skill = (partyId, name, skillLevel, sourceEnumId, days, more = {}) =>
            make(SKILL, {
                partyId,
                skillTypeEnumId: "PMPL_SKILL_" + name,
                skillLevel,
                sourceEnumId,
                evaluatedDate: now - days * day,
                ...more
            })
        // an evaluation stands over a later self-declaration; of two evaluations the later one
        skill(fromPartyId, "A", 4, "SksEvaluated", 90)
        skill(toPartyId, "A", 2, "SksSelfDeclared", 10, {yearsExperience: 3})
        skill(fromPartyId, "B", 5, "SksEvaluated", 90)
        skill(toPartyId, "B", 3, "SksEvaluated", 10)
        skill(fromPartyId, "C", 1, "SksSelfDeclared", 10)
        const workEffortId = "PMPL_EVENT"
        make("mantle.work.effort.WorkEffort", {workEffortId, workEffortTypeEnumId: "WetEvent"})
        for (const [partyId, reminderSeqId, offsetMinutes] of [
            [fromPartyId, "01", 10],
            [fromPartyId, "02", 60],
            [toPartyId, "01", 10],
            [toPartyId, "02", 0]
        ])
            make(REMINDER, {workEffortId, partyId, reminderSeqId, offsetMinutes, methodEnumId: "WermNotification"})
        make(EMPLOYEE, {partyId: fromPartyId, taxFederalAllowances: 2, taxYtdPriorIncome: 1200.5})
        make(EMPLOYEE, {partyId: toPartyId, taxFederalAllowances: 2, taxStateAllowances: 1})
        const week = {fromDate: now - 5 * day, thruDate: now + 2 * day, statusId: "TmshInProcess"}
        const theirs = make(SHEET, {...week, partyId: fromPartyId, comments: "Add the missing day"}).timesheetId
        const ours = make(SHEET, {...week, partyId: toPartyId}).timesheetId
        const {entryRevision} = ec.resource.script("component://mr-mantle/service/mantle/humanres/PayInputs.js")
        const entries = [8, 6].map(hours => {
            const {timeEntryId} = make(ENTRY, {
                partyId: fromPartyId,
                timesheetId: theirs,
                hours,
                vendorHourRate: 30.25,
                fromDate: now - 4 * day
            })
            const {payrollInputId} = make(H + "payroll.PayrollInput", {partyId: fromPartyId, organizationPartyId: org})
            const recordRevision = hours === 8 ? entryRevision(one(ENTRY, {timeEntryId})) : "changed since"
            make(SOURCE, {payrollInputId, recordEntityName: ENTRY, recordId: timeEntryId, recordRevision})
            return timeEntryId
        })
        const error = merge(parties)
        const [paid, changedSince] = entries.map(timeEntryId => {
            const entry = one(ENTRY, {timeEntryId})
            const [source] = rows(SOURCE, {recordEntityName: ENTRY, recordId: timeEntryId})
            return {entry, current: source.recordRevision === entryRevision(entry)}
        })
        const tax = one(EMPLOYEE, {partyId: toPartyId})
        return {
            error,
            toPartyId,
            ours,
            paid,
            changedSince,
            skills: rows(SKILL, {partyId: toPartyId})
                .map(row => row.skillTypeEnumId.slice(-1) + row.skillLevel + (row.yearsExperience ?? ""))
                .join(),
            reminders: rows(REMINDER, {partyId: toPartyId})
                .map(row => row.reminderSeqId + ":" + row.offsetMinutes)
                .join(),
            tax: [tax.taxFederalAllowances, tax.taxStateAllowances, tax.taxYtdPriorIncome.toNumber()].join(),
            sheets: rows(SHEET, {partyId: toPartyId})
                .map(row => row.timesheetId + ":" + row.comments)
                .join(),
            left: [SKILL, REMINDER, EMPLOYEE, SHEET, ENTRY].reduce(
                (sum, entity) => sum + rows(entity, {partyId: fromPartyId}).length,
                0
            )
        }
    },
    then({error, toPartyId, ours, paid, changedSince, skills, reminders, tax, sheets, left}) {
        error == ""
        skills == "A43,B3,C1"
        reminders == "01:10,02:0,03:60"
        tax == "2,1,1200.5"
        sheets == ours + ":Add the missing day"
        paid.entry.partyId == toPartyId && paid.entry.timesheetId == ours
        paid.entry.hours.toNumber() == 8 && paid.entry.vendorHourRate.toNumber() == 30.25
        paid.current
        // an hour that had changed since it was taken still shows it
        !changedSince.current
        left == 0
    }
})

feature("the scorecards an interviewer still has to answer are the survivor's, one for an interview that both were on", {
    when() {
        const {fromPartyId, toPartyId} = pair("PANEL")
        const FORM = "mantle.party.FormInvitation",
            APPLICATION = H + "employment.EmploymentApplication"
        const applyingPartyId = person("PMPL_PANEL_APPLICANT")
        const {employmentApplicationId} = make(APPLICATION, {applyingPartyId, organizationPartyId: org})
        for (const [partyId, contextRecordId] of [
            [fromPartyId, "PMPL_FIRST"],
            [toPartyId, "PMPL_FIRST"],
            [fromPartyId, "PMPL_SECOND"]
        ])
            make(FORM, {
                partyId,
                organizationPartyId: org,
                contextRecordEntityName: "mantle.work.effort.WorkEffort",
                contextRecordId,
                recordEntityName: APPLICATION,
                recordId: employmentApplicationId,
                invitationKey: "interview:" + contextRecordId + ":" + partyId,
                statusId: "FinSent"
            })
        const error = merge({fromPartyId, toPartyId})
        const open = rows(FORM, {partyId: toPartyId, statusId: "FinSent"}).map(row => row.contextRecordId)
        return {error, open: open.sort().join(), left: rows(FORM, {partyId: fromPartyId}).length}
    },
    then({error, open, left}) {
        error == ""
        open == "PMPL_FIRST,PMPL_SECOND"
        left == 0
    }
})

feature("leave that waits for a decision goes on waiting, for somebody else than the survivor it is about now", {
    when() {
        const {fromPartyId, toPartyId} = pair("WAIT")
        const alternate = person("PMPL_WAIT_ALTERNATE")
        const REQUEST = H + "leave.LeaveRequest"
        const approvals = ec.resource.script("component://mr-mantle/service/mantle/approval/Approvals.js")
        make("mantle.party.PartyRelationship", {
            relationshipTypeEnumId: "PrtAgent",
            fromPartyId: toPartyId,
            toPartyId: org,
            toRoleTypeId: "OrgInternal",
            fromDate: 0
        })
        employ(alternate)
        for (const partyId of [toPartyId, alternate]) decider(partyId)
        // the survivor is the one who decides the leave of all others
        make("mantle.approval.ApprovalPolicy", {
            organizationPartyId: org,
            approvalKindEnumId: "PakLeave",
            sequenceNum: 1,
            approverRoleEnumId: "AprParty",
            approverPartyId: toPartyId,
            alternatePartyId: alternate,
            fromDate: 0
        })
        const {leaveRequestId} = make(REQUEST, {
            partyRelationshipId: employ(fromPartyId),
            partyId: fromPartyId,
            organizationPartyId: org,
            statusId: "LrsRequested",
            fromDay: "2027-03-01",
            thruDay: "2027-03-02"
        })
        const {approvalId} = ec.transaction.runRequireNew(null, "", () =>
            approvals.request({
                approvalKindEnumId: "PakLeave",
                recordId: leaveRequestId,
                organizationPartyId: org,
                subjectPartyId: fromPartyId
            })
        )
        const error = merge({fromPartyId, toPartyId})
        const read = () => one("mantle.approval.Approval", {approvalId})
        const waiting = read()
        const decide = username => {
            login(username)
            ec.artifactExecution.disableAuthz()
            try {
                return refused(H + "PeopleApprovalServices.record#Decision", {approvalId, recordRevision: waiting.recordRevision})
            } finally {
                login("john.doe")
                ec.artifactExecution.disableAuthz()
            }
        }
        const own = decide(toPartyId)
        return {error, waiting, toPartyId, own, decided: decide(alternate), after: read().statusId}
    },
    then({error, waiting, toPartyId, own, decided, after}) {
        error == ""
        waiting.statusId == "ApvPending" && waiting.subjectPartyId == toPartyId
        own.includes("SELF_APPROVAL")
        decided == ""
        after == "ApvApproved"
    }
})

feature("two records that cannot be one person's refuse the preview and the merge, and what one person can have does not", {
    when() {
        const both = ({fromPartyId, toPartyId}, act) => [fromPartyId, toPartyId].map(act)
        const slip = (partyId, more = {}) =>
            make(H + "payroll.Payslip", {
                partyId,
                organizationPartyId: org,
                timePeriodId: "PMPL_YEAR",
                runKindEnumId: "PrkRegular",
                statusId: "PssIssued",
                ...more
            })
        const rate = (partyId, rateAmount, more = {}) =>
            make(H + "rate.RateAmount", {partyId, rateAmount, rateTypeEnumId: "RatpStandard", fromDate: now - 90 * day, ...more})
        const week = (partyId, statusId, hours) => {
            const {timesheetId} = make("mantle.work.time.Timesheet", {
                partyId,
                statusId,
                fromDate: now - 12 * day,
                thruDate: now - 5 * day
            })
            if (hours) make("mantle.work.time.TimeEntry", {partyId, timesheetId, hours, fromDate: now - 11 * day})
        }
        const payRun = (partyId, liveEnabled, statusId) => {
            const {payrollGroupId} = make(H + "payroll.PayrollGroup", {organizationPartyId: org, groupName: partyId, liveEnabled})
            const {payrollRunId} = make(H + "payroll.PayrollRun", {organizationPartyId: org, payrollGroupId, statusId})
            make(H + "payroll.PayrollRunEmployment", {payrollRunId, partyId})
        }
        const review = (partyId, answeredBy) => {
            const {performanceReviewId} = make(H + "ability.PerformanceReview", {
                partyId,
                organizationPartyId: org,
                statusId: "PrvInProgress"
            })
            make(H + "ability.PerformanceReviewStep", {performanceReviewId, partyId: answeredBy, statusId: "RssWaiting"})
        }
        const session = "PMPL_SESSION"
        make("mantle.work.effort.WorkEffort", {workEffortId: session, workEffortTypeEnumId: "WetEvent"})
        make(H + "ability.TrainingSession", {workEffortId: session, organizationPartyId: org})
        const cases = [
            ["EMPLOYMENT_OVERLAP", "both work for one employer", p => both(p, id => employ(id))],
            [null, "worked for it at one time", p => both(p, (id, i) => employ(id, {thruDate: now - (i + 1) * 100 * day}))],
            [null, "work for two employers", p => both(p, (id, i) => employ(id, {toPartyId: i ? org : other}))],
            ["PAYSLIP_PERIOD", "both were paid for one period", p => both(p, id => slip(id))],
            [null, "paid by two employers", p => both(p, (id, i) => slip(id, {organizationPartyId: i ? org : other}))],
            ["RATE_CONFLICT", "two rates", p => both(p, (id, i) => rate(id, 30 + i))],
            [null, "one rate twice", p => both(p, id => rate(id, 30))],
            [null, "a rate that ended", p => both(p, (id, i) => rate(id, 30 + i, i ? {} : {thruDate: now - day}))],
            [
                "TAX_DETAILS_CONFLICT",
                "two numbers of allowances",
                p => both(p, (partyId, i) => make(H + "employment.Employee", {partyId, taxFederalAllowances: i}))
            ],
            [
                "TIMESHEET_CONFLICT",
                "a week approved and open",
                p => both(p, (id, i) => week(id, i ? "TmshInProcess" : "TmshApproved", 8))
            ],
            [
                null,
                "a week approved and empty",
                p => both(p, (id, i) => week(id, i ? "TmshInProcess" : "TmshApproved", i ? 0 : 8))
            ],
            [null, "a week approved twice", p => both(p, id => week(id, "TmshApproved", 8))],
            ["PAY_RUN_OPEN", "a run being paid", p => payRun(p.toPartyId, "Y", "PrnApproved")],
            [null, "a run nobody was asked to approve", p => payRun(p.fromPartyId, "Y", "PrnReview")],
            [null, "a run that pays nobody", p => payRun(p.fromPartyId, "N", "PrnApproved")],
            [
                "PEOPLE_LINE_CONFLICT",
                "one manages the other",
                p =>
                    make(H + "employment.EmploymentAssignment", {
                        partyId: p.fromPartyId,
                        managerPartyId: p.toPartyId,
                        organizationPartyId: org,
                        fromDate: now - 9 * day
                    })
            ],
            ["PEOPLE_LINE_CONFLICT", "one is asked about the other", p => review(p.toPartyId, p.fromPartyId)],
            [null, "somebody answers for themselves", p => review(p.fromPartyId, p.fromPartyId)],
            [
                "TRAINING_CONFLICT",
                "both in one session",
                p =>
                    both(p, partyId =>
                        make(H + "ability.PersonTraining", {partyId, workEffortId: session, statusId: "PtsEnrolled"})
                    )
            ]
        ]
        const wrong = cases
            .map(([code, name, set], i) => {
                const parties = pair("CASE" + i)
                set(parties)
                const told = preview(parties)
                const error = merge(parties)
                const {mergedToPartyId} = one("mantle.party.Party", {partyId: parties.fromPartyId})
                const right = code
                    ? told === code && error.includes(code) && !mergedToPartyId
                    : told == null && error === "" && mergedToPartyId === parties.toPartyId
                return right ? null : name + ": " + told + " " + error
            })
            .filter(Boolean)
        return {wrong}
    },
    then({wrong}) {
        wrong == []
    }
})
