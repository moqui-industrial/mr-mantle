// What a person has as an employee, a manager, an approver or a payee, in a merge (humanres/PeopleMerge.js): each record that names
// the merged person names the survivor and is otherwise as it was, two that one person has once are joined, a request goes on waiting
// and is never decided by who it is about, and two records that cannot be one person's refuse the preview and the merge alike.
// Run: ./moq test mr-mantle --spec PartyMergePeople
const H = "mantle.humanres."
const org = "PMPL_ORG",
    other = "PMPL_OTHER",
    third = "PMPL_THIRD"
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
// a person who works for the employer and has an account that may decide requests
function decider(partyId) {
    employ(partyId)
    make("moqui.security.UserAccount", {
        userId: partyId,
        username: partyId,
        partyId,
        currentPassword: "16ac58bbfa332c1c55bd98b53e60720bfa90d394",
        passwordHashType: "SHA"
    })
    make("moqui.security.UserGroupMember", {userId: partyId, userGroupId: "PMPL_DECIDERS", fromDate: 0})
    return partyId
}
const LEAVE = H + "leave.LeaveRequest",
    APPROVAL = "mantle.approval.Approval"
const leaveRule = values =>
    make("mantle.approval.ApprovalPolicy", {
        organizationPartyId: org,
        approvalKindEnumId: "PakLeave",
        sequenceNum: 1,
        approverRoleEnumId: "AprParty",
        fromDate: 0,
        ...values
    })
// leave of the person that waits for a decision
function askLeave(partyId, partyRelationshipId) {
    const {leaveRequestId} = make(LEAVE, {
        partyRelationshipId,
        partyId,
        organizationPartyId: org,
        statusId: "LrsRequested",
        fromDay: "2027-03-01",
        thruDay: "2027-03-02"
    })
    const {approvalId} = ec.transaction.runRequireNew(null, "", () =>
        ec.resource.script("component://mr-mantle/service/mantle/approval/Approvals.js").request({
            approvalKindEnumId: "PakLeave",
            recordId: leaveRequestId,
            organizationPartyId: org,
            subjectPartyId: partyId
        })
    )
    return {leaveRequestId, approvalId}
}
// the decision of a user of the request as it is now: why it was refused, or nothing
function decide(username, approvalId) {
    const {recordRevision} = one(APPROVAL, {approvalId})
    login(username)
    ec.artifactExecution.disableAuthz()
    try {
        return refused(H + "PeopleApprovalServices.record#Decision", {approvalId, recordRevision})
    } finally {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
    }
}
const unread = userId => rows("moqui.security.user.NotificationMessageUser", {userId, viewedDate: null}).length

spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        for (const partyId of [org, other, third]) {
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
            "mantle.work.effort.WorkEffortAllocation",
            "mantle.party.PartyBadge",
            "mantle.other.tax.TaxStatement"
        ])
        const elsewhere = ["organizationPartyId", "departmentPartyId", "teamPartyId"]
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
        make(EMPLOYEE, {
            partyId: fromPartyId,
            taxFederalAllowances: 2,
            taxYtdPriorIncome: 1200.5,
            taxName: "Theirs",
            taxLastName: "Theirs"
        })
        make(EMPLOYEE, {partyId: toPartyId, taxFederalAllowances: 2, taxStateAllowances: 1, taxLastName: "Ours"})
        // where the survivor's row has no name, it is the merged one's
        const named = pair("NAME")
        make(EMPLOYEE, {partyId: named.fromPartyId, taxName: "Given", taxLastName: "Family"})
        make(EMPLOYEE, {partyId: named.toPartyId, taxStateAllowances: 1})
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
        const error = merge(parties) + merge(named)
        const names = [toPartyId, named.toPartyId].map(partyId => {
            const {taxName, taxLastName} = one(EMPLOYEE, {partyId})
            return (taxName ?? "") + "," + taxLastName
        })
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
            names,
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
    then({error, toPartyId, ours, paid, changedSince, names, skills, reminders, tax, sheets, left}) {
        error == ""
        skills == "A43,B3,C1"
        reminders == "01:10,02:0,03:60"
        tax == "2,1,1200.5"
        names == [",Ours", "Given,Family"]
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
        const ask = (partyId, contextRecordId, values = {}) =>
            make(FORM, {
                partyId,
                organizationPartyId: org,
                contextRecordEntityName: "mantle.work.effort.WorkEffort",
                contextRecordId,
                recordEntityName: APPLICATION,
                recordId: employmentApplicationId,
                invitationKey: "interview:" + contextRecordId + ":" + partyId,
                statusId: "FinSent",
                ...values
            }).formInvitationId
        ask(fromPartyId, "PMPL_FIRST")
        ask(toPartyId, "PMPL_FIRST")
        ask(fromPartyId, "PMPL_SECOND")
        // answered by the merged one: the survivor's is not asked for any more
        ask(fromPartyId, "PMPL_THIRD", {statusId: "FinResponded"})
        ask(toPartyId, "PMPL_THIRD")
        // a form about the person that somebody else answers, and one whose mailed link opens for the merged one alone
        const about = ask(applyingPartyId, "PMPL_FOURTH", {contactPartyId: fromPartyId})
        const {formPublicationId} = make("mantle.party.FormPublication", {organizationPartyId: org})
        const mailed = ask(fromPartyId, "PMPL_FIFTH", {formPublicationId})
        const error = merge({fromPartyId, toPartyId})
        const open = rows(FORM, {partyId: toPartyId, statusId: "FinSent"}).map(row => row.contextRecordId)
        return {
            error,
            open: open.sort().join(),
            isAboutKept: one(FORM, {formInvitationId: about}).contactPartyId === toPartyId,
            isOnlyMailedLeft:
                rows(FORM, {partyId: fromPartyId})
                    .map(row => row.formInvitationId)
                    .join() === mailed
        }
    },
    then({error, open, isAboutKept, isOnlyMailedLeft}) {
        error == ""
        open == "PMPL_FIRST,PMPL_SECOND"
        isAboutKept && isOnlyMailedLeft
    }
})

feature("leave that waits for a decision goes on waiting, for somebody else than the survivor it is about now", {
    when() {
        const {fromPartyId, toPartyId} = pair("WAIT")
        const alternate = decider(person("PMPL_WAIT_ALTERNATE"))
        // the survivor decides the leave of all others, as somebody who works for the employer by another relationship
        make("moqui.security.UserAccount", {
            userId: toPartyId,
            username: toPartyId,
            partyId: toPartyId,
            currentPassword: "16ac58bbfa332c1c55bd98b53e60720bfa90d394",
            passwordHashType: "SHA"
        })
        make("moqui.security.UserGroupMember", {userId: toPartyId, userGroupId: "PMPL_DECIDERS", fromDate: 0})
        make("mantle.party.PartyRelationship", {
            relationshipTypeEnumId: "PrtAgent",
            fromPartyId: toPartyId,
            toPartyId: org,
            toRoleTypeId: "OrgInternal",
            fromDate: 0
        })
        leaveRule({approverPartyId: toPartyId, alternatePartyId: alternate})
        const employment = employ(fromPartyId)
        const {approvalId} = askLeave(fromPartyId, employment)
        // the days of another request changed after it was asked for: nobody was asked for those, before the merge or after
        const stale = askLeave(fromPartyId, employment)
        call("update#" + LEAVE, {leaveRequestId: stale.leaveRequestId, thruDay: "2027-03-09"})
        const revision = () => one(APPROVAL, {approvalId: stale.approvalId}).recordRevision
        const staleBefore = revision()
        const error = merge({fromPartyId, toPartyId})
        const waiting = one(APPROVAL, {approvalId})
        return {
            error,
            waiting,
            toPartyId,
            isStaleAsItWas: revision() === staleBefore,
            own: decide(toPartyId, approvalId),
            decided: decide(alternate, approvalId),
            after: one(APPROVAL, {approvalId}).statusId
        }
    },
    then({error, waiting, toPartyId, isStaleAsItWas, own, decided, after}) {
        error == ""
        waiting.statusId == "ApvPending" && waiting.subjectPartyId == toPartyId
        isStaleAsItWas
        own.includes("SELF_APPROVAL")
        decided == ""
        after == "ApvApproved"
    }
})

feature("a step decided by a rule for the merged person stays decided, and who decides now is told", {
    when() {
        const {fromPartyId, toPartyId} = pair("RULE")
        const [first, second] = ["FIRST", "SECOND"].map(name => decider(person("PMPL_RULE_" + name)))
        leaveRule({subjectPartyId: fromPartyId, approverPartyId: first})
        leaveRule({subjectPartyId: fromPartyId, approverPartyId: second, sequenceNum: 2})
        // the leave of a colleague is the merged one's to decide, who has no account: it waits for nobody, then for the survivor
        const colleague = person("PMPL_RULE_COLLEAGUE")
        leaveRule({subjectPartyId: colleague, approverPartyId: fromPartyId})
        askLeave(colleague, employ(colleague))
        make("moqui.security.UserAccount", {
            userId: toPartyId,
            username: toPartyId,
            partyId: toPartyId,
            currentPassword: "16ac58bbfa332c1c55bd98b53e60720bfa90d394",
            passwordHashType: "SHA"
        })
        make("moqui.security.UserGroupMember", {userId: toPartyId, userGroupId: "PMPL_DECIDERS", fromDate: 0})
        const {approvalId} = askLeave(fromPartyId, employ(fromPartyId))
        const decidedFirst = decide(first, approvalId)
        const toldBefore = [first, second, toPartyId].map(unread)
        const error = merge({fromPartyId, toPartyId})
        return {
            errors: [decidedFirst, error],
            toldBefore,
            told: [first, second, toPartyId].map(unread),
            decidedSecond: decide(second, approvalId),
            after: one(APPROVAL, {approvalId}).statusId
        }
    },
    then({errors, toldBefore, told, decidedSecond, after}) {
        errors == ["", ""]
        toldBefore == [0, 1, 0]
        told == [0, 1, 1]
        decidedSecond == ""
        after == "ApvApproved"
    }
})

feature("an hour and a pay rate of two people employed at one time say of which employment they are", {
    when() {
        const {fromPartyId, toPartyId} = pair("TWO")
        const ENTRY = "mantle.work.time.TimeEntry",
            RATE = H + "rate.RateAmount"
        const theirs = employ(fromPartyId, {toPartyId: other, fromDate: now - 100 * day})
        const ours = employ(toPartyId)
        const second = employ(toPartyId, {toPartyId: third, fromDate: now - 50 * day})
        const hour = (partyId, days, values = {}) =>
            make(ENTRY, {partyId, hours: 8, fromDate: now - days * day, ...values}).timeEntryId
        const hours = [
            hour(fromPartyId, 30),
            hour(toPartyId, 70),
            hour(toPartyId, 30, {vendorPartyId: third}),
            // of two employments of one person nothing tells which, and before the other one was employed there is one alone
            hour(toPartyId, 30),
            hour(toPartyId, 200)
        ]
        const rate = (partyId, rateAmount, values = {}) =>
            make(RATE, {partyId, rateAmount, ratePurposeEnumId: "RaprVendor", timePeriodUomId: "TF_hr", ...values}).rateAmountId
        const rates = [
            rate(fromPartyId, 30, {fromDate: now - 90 * day}),
            rate(toPartyId, 40, {fromDate: now - 900 * day, thruDate: now - 60 * day}),
            rate(fromPartyId, 90, {fromDate: now - 90 * day, ratePurposeEnumId: "RaprClient"})
        ]
        const error = merge({fromPartyId, toPartyId})
        return {
            error,
            hours: hours.map(timeEntryId => one(ENTRY, {timeEntryId}).partyRelationshipId),
            wanted: [theirs, ours, second, null, null],
            employers: rates.map(rateAmountId => one(RATE, {rateAmountId}).organizationPartyId)
        }
    },
    then({error, hours, wanted, employers}) {
        error == ""
        hours == wanted
        employers == [other, org, null]
    }
})

feature("of two weeks of one time that stay two, each is read by itself, and the one still open is the one to work on", {
    when() {
        const {fromPartyId, toPartyId} = pair("WEEKS")
        const SHEET = "mantle.work.time.Timesheet",
            FOLLOWER = "mantle.record.RecordFollower",
            T = "mantle.work.TimesheetServices."
        const {weekStartDay} = call(T + "get#PartyTimesheet", {partyId: toPartyId, date: "2026-03-04", make: false})
        const range = call(T + "get#WeekRange", {date: weekStartDay})
        const sheet = (partyId, statusId, hours, weeksLater = 0) => {
            const [fromDate, thruDate] = [range.fromDate, range.thruDate].map(date => Number(date) + weeksLater * 7 * day)
            const {timesheetId} = make(SHEET, {partyId, statusId, fromDate, thruDate})
            const start = fromDate + 2.5 * day
            if (hours)
                make("mantle.work.time.TimeEntry", {
                    partyId,
                    timesheetId,
                    hours,
                    fromDate: start,
                    thruDate: start + (hours * day) / 24
                })
            return timesheetId
        }
        const sheets = [sheet(fromPartyId, "TmshApproved", 8), sheet(toPartyId, "TmshApproved", 6)]
        // an open week with nothing on it goes, beside a closed one of the same dates, which gets who followed it
        const closed = sheet(fromPartyId, "TmshApproved", 7, 1)
        const empty = sheet(toPartyId, "TmshInProcess", 0, 1)
        make(FOLLOWER, {recordEntityName: SHEET, recordId: empty, userId: ec.user.userId})
        const error = merge({fromPartyId, toPartyId})
        const read = sheets.map(timesheetId => call(T + "get#TimesheetSummary", {timesheetId}).summary.hours)
        const found = sheets.map(timesheetId => {
            call("update#" + SHEET, {timesheetId, statusId: "TmshInProcess"})
            const open = call(T + "get#PartyTimesheet", {partyId: toPartyId, date: weekStartDay, make: false}).timesheetId
            call("update#" + SHEET, {timesheetId, statusId: "TmshCompleted"})
            return open
        })
        return {
            error,
            read,
            sheets,
            found,
            isEmptyGone: !one(SHEET, {timesheetId: empty}),
            followed: rows(FOLLOWER, {recordEntityName: SHEET, userId: ec.user.userId}).some(row => row.recordId === closed)
        }
    },
    then({error, read, sheets, found, isEmptyGone, followed}) {
        error == ""
        read == [8, 6]
        found == sheets
        isEmptyGone && followed
    }
})

feature("who takes cases, stands in for an agent or is under a hold is the survivor", {
    when() {
        const {fromPartyId, toPartyId} = pair("OTHER")
        const SETTING = "mantle.party.PartySetting",
            PARTICIPATION = "mantle.request.support.ServiceTeamParticipation",
            HOLD = H + "employment.PersonnelRecordHold"
        const agentPartyId = person("PMPL_AGENT")
        const setting = {partyId: org, partySettingTypeId: "PeopleCaseIntake"}
        make(SETTING, {...setting, settingValue: agentPartyId + "," + fromPartyId + "," + toPartyId})
        const [own, stood] = [
            [fromPartyId, toPartyId],
            [agentPartyId, fromPartyId]
        ].map(([partyId, substitutePartyId]) => make(PARTICIPATION, {partyId, substitutePartyId}).serviceTeamParticipationId)
        for (const partyId of [fromPartyId, toPartyId]) make(HOLD, {partyId, organizationPartyId: org, reason: partyId})
        const error = merge({fromPartyId, toPartyId})
        const agent = serviceTeamParticipationId => {
            const {partyId, substitutePartyId} = one(PARTICIPATION, {serviceTeamParticipationId})
            return [partyId, substitutePartyId]
        }
        return {
            error,
            toPartyId,
            agentPartyId,
            intake: one(SETTING, setting).settingValue,
            own: agent(own),
            stood: agent(stood),
            holds: rows(HOLD, {partyId: toPartyId}).length
        }
    },
    then({error, toPartyId, agentPartyId, intake, own, stood, holds}) {
        error == ""
        intake == agentPartyId + "," + toPartyId
        // nobody stands in for themselves
        own == [toPartyId, null]
        stood == [agentPartyId, toPartyId]
        holds == 2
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
            make(H + "payroll.PayrollRunEmployment", {payrollRunId, partyId, partyRelationshipId: employ(partyId)})
            return payrollRunId
        }
        // somebody paid what an employer holds back from pay, with a run of the employer being paid
        const payee = partyId => {
            const {payrollComponentId} = make(H + "payroll.PayrollComponent", {organizationPartyId: third})
            make(H + "payroll.PayrollComponentTerm", {payrollComponentId, payeePartyId: partyId})
            const {payrollGroupId} = make(H + "payroll.PayrollGroup", {organizationPartyId: third, liveEnabled: "Y"})
            make(H + "payroll.PayrollRun", {organizationPartyId: third, payrollGroupId, statusId: "PrnApproved"})
        }
        const payRate = (partyId, rateAmount, more = {}) => rate(partyId, rateAmount, {ratePurposeEnumId: "RaprVendor", ...more})
        const taxNumber = (partyId, idValue, more = {}) =>
            make("mantle.party.PartyIdentification", {partyId, partyIdTypeEnumId: "PtidSsn", idValue, ...more})
        const payAccount = (partyId, thruDate = null) =>
            make("mantle.account.method.PaymentMethod", {
                ownerPartyId: partyId,
                paymentMethodTypeEnumId: "PmtBankAccount",
                purposeEnumId: "PmpPayroll",
                fromDate: 0,
                thruDate
            })
        const rule = (subjectPartyId, approverPartyId, more = {}) => leaveRule({subjectPartyId, approverPartyId, ...more})
        const session = "PMPL_SESSION",
            trained = "PMPL_TRAINED"
        const review = (partyId, answeredBy) => {
            const {performanceReviewId} = make(H + "ability.PerformanceReview", {
                partyId,
                organizationPartyId: org,
                statusId: "PrvInProgress"
            })
            make(H + "ability.PerformanceReviewStep", {performanceReviewId, partyId: answeredBy, statusId: "RssWaiting"})
        }
        for (const workEffortId of [session, trained]) {
            make("mantle.work.effort.WorkEffort", {workEffortId, workEffortTypeEnumId: "WetEvent"})
            make(H + "ability.TrainingSession", {workEffortId, organizationPartyId: org})
        }
        const cases = [
            ["EMPLOYMENT_OVERLAP", "both work for one employer", p => both(p, id => employ(id))],
            [null, "worked for it at one time", p => both(p, (id, i) => employ(id, {thruDate: now - (i + 1) * 100 * day}))],
            [null, "work for two employers", p => both(p, (id, i) => employ(id, {toPartyId: i ? org : other}))],
            ["PAYSLIP_PERIOD", "both were paid for one period", p => both(p, id => slip(id))],
            [
                null,
                "a payslip that its correction took back",
                p => {
                    const {payslipId} = slip(p.fromPartyId, {grossAmount: 100, netAmount: 80})
                    const back = {runKindEnumId: "PrkCorrection", correctsPayslipId: payslipId}
                    slip(p.fromPartyId, {...back, grossAmount: -100, netAmount: -80})
                    slip(p.toPartyId, {grossAmount: 100, netAmount: 80})
                }
            ],
            [
                null,
                "hired again within the period",
                p =>
                    both(p, (id, i) =>
                        slip(id, {partyRelationshipId: employ(id, i ? {fromDate: now - 9 * day} : {thruDate: now - 20 * day})})
                    )
            ],
            [null, "paid by two employers", p => both(p, (id, i) => slip(id, {organizationPartyId: i ? org : other}))],
            ["RATE_CONFLICT", "two rates", p => both(p, (id, i) => rate(id, 30 + i))],
            [null, "one rate twice", p => both(p, id => rate(id, 30))],
            [
                "RATE_CONFLICT",
                "a pay rate that ended",
                p => both(p, (id, i) => payRate(id, 30 + i, i ? {} : {thruDate: now - day}))
            ],
            [
                "RATE_CONFLICT",
                "one pay rate says that it is an hour's",
                p => both(p, (id, i) => payRate(id, 30 + i, i ? {timePeriodUomId: "TF_hr"} : {}))
            ],
            [null, "a client's rate that ended", p => both(p, (id, i) => rate(id, 30 + i, i ? {} : {thruDate: now - day}))],
            [
                "TAX_DETAILS_CONFLICT",
                "two numbers of allowances",
                p => both(p, (partyId, i) => make(H + "employment.Employee", {partyId, taxFederalAllowances: i}))
            ],
            ["TAX_DETAILS_CONFLICT", "two tax numbers", p => both(p, (id, i) => taxNumber(id, "123-45-678" + i))],
            [null, "one tax number, written twice", p => both(p, (id, i) => taxNumber(id, i ? "123-45-6789" : "123456789"))],
            [
                null,
                "a tax number that expired",
                p => both(p, (id, i) => taxNumber(id, "123-45-678" + i, i ? {} : {expireDate: "2020-01-01"}))
            ],
            ["PAY_ACCOUNT_CONFLICT", "two bank accounts for pay", p => both(p, id => payAccount(id))],
            [null, "one bank account for pay that ended", p => both(p, (id, i) => payAccount(id, i ? null : now - day))],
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
            ["PAY_RUN_OPEN", "a run being paid", p => payRun(p.fromPartyId, "Y", "PrnApproved")],
            [null, "a contact with nothing, into one in a run being paid", p => payRun(p.toPartyId, "Y", "PrnApproved")],
            [
                "PAY_RUN_OPEN",
                "a pay rate, into one in a run being paid",
                p => {
                    payRun(p.toPartyId, "Y", "PrnApproved")
                    payRate(p.fromPartyId, 30)
                }
            ],
            [
                "PAY_RUN_OPEN",
                "a run that waits for approval",
                p =>
                    make(APPROVAL, {
                        approvalKindEnumId: "PakPayrollRun",
                        recordEntityName: H + "payroll.PayrollRun",
                        recordId: payRun(p.fromPartyId, "Y", "PrnReview"),
                        organizationPartyId: org,
                        statusId: "ApvPending"
                    })
            ],
            ["PAY_RUN_OPEN", "the payee of a run being paid", p => payee(p.fromPartyId)],
            [null, "a contact, into the payee of a run being paid", p => payee(p.toPartyId)],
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
            [
                "PEOPLE_LINE_CONFLICT",
                "one is the other's manager by their relationship",
                p =>
                    make("mantle.party.PartyRelationship", {
                        relationshipTypeEnumId: "PrtManager",
                        fromPartyId: p.toPartyId,
                        fromRoleTypeId: "Manager",
                        toPartyId: p.fromPartyId,
                        toRoleTypeId: "Employee",
                        fromDate: now - 9 * day
                    })
            ],
            [
                "PEOPLE_LINE_CONFLICT",
                "one reviews the other",
                p =>
                    make(H + "ability.PerformanceReview", {
                        partyId: p.fromPartyId,
                        managerPartyId: p.toPartyId,
                        organizationPartyId: org,
                        statusId: "PrvInProgress"
                    })
            ],
            ["PEOPLE_LINE_CONFLICT", "a rule has one decide for the other", p => rule(p.fromPartyId, p.toPartyId)],
            ["APPROVAL_RULE_CONFLICT", "a rule of each for one step", p => both(p, id => rule(id, "PMPL_RULE_FIRST"))],
            [null, "a rule of each for two steps", p => both(p, (id, i) => rule(id, "PMPL_RULE_FIRST", {sequenceNum: i + 1}))],
            ["PEOPLE_LINE_CONFLICT", "one is asked about the other", p => review(p.toPartyId, p.fromPartyId)],
            [null, "somebody answers for themselves", p => review(p.fromPartyId, p.fromPartyId)],
            [
                "TRAINING_CONFLICT",
                "both in one session",
                p =>
                    both(p, partyId =>
                        make(H + "ability.PersonTraining", {partyId, workEffortId: session, statusId: "PtsEnrolled"})
                    )
            ],
            [
                "TRAINING_CONFLICT",
                "one trains the other",
                p => {
                    call("update#" + H + "ability.TrainingSession", {workEffortId: trained, trainerPartyId: p.toPartyId})
                    make(H + "ability.PersonTraining", {partyId: p.fromPartyId, workEffortId: trained, statusId: "PtsEnrolled"})
                }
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
        // a request of a run with no period cannot be read: none is left for the lists of the specs after this one
        find(APPROVAL, {recordEntityName: H + "payroll.PayrollRun", organizationPartyId: org}).deleteAll()
        return {wrong}
    },
    then({wrong}) {
        wrong == []
    }
})

feature("a department is not merged, nor what an employer holds back from pay into the employer itself", {
    when() {
        const organization = partyId => {
            make("mantle.party.Party", {partyId, partyTypeEnumId: "PtyOrganization"})
            make("mantle.party.Organization", {partyId, organizationName: partyId})
            return partyId
        }
        const [union, department, kept] = ["PMPL_UNION", "PMPL_DEPARTMENT", "PMPL_KEPT"].map(organization)
        const {payrollComponentId} = make(H + "payroll.PayrollComponent", {organizationPartyId: other})
        make(H + "payroll.PayrollComponentTerm", {payrollComponentId, payeePartyId: union})
        make("mantle.party.PartyRole", {partyId: department, roleTypeId: "OrgDepartment"})
        return {
            codes: [
                {fromPartyId: union, toPartyId: other},
                {fromPartyId: department, toPartyId: kept},
                {fromPartyId: union, toPartyId: kept}
            ].map(parties => preview(parties) ?? null)
        }
    },
    then({codes}) {
        codes == ["PAYEE_INVALID", "DEPARTMENT_PARTY", null]
    }
})

feature("HR merges somebody it employs, and payroll whom it pays what is held back from pay, with no right to change contacts", {
    when() {
        const staff = (name, toPartyId, permissions) => {
            const id = person("PMPL_" + name)
            employ(id, {toPartyId})
            make("moqui.security.UserGroup", {userGroupId: id, description: name})
            for (const userPermissionId of permissions)
                make("moqui.security.UserGroupPermission", {userGroupId: id, userPermissionId, fromDate: 0})
            make("moqui.security.UserAccount", {
                userId: id,
                username: id,
                partyId: id,
                currentPassword: "16ac58bbfa332c1c55bd98b53e60720bfa90d394",
                passwordHashType: "SHA"
            })
            for (const userGroupId of [id, "PMPL_GRANT"])
                make("moqui.security.UserGroupMember", {userId: id, userGroupId, fromDate: 0})
            return id
        }
        // the services themselves, as an app's screens give them
        const grant = "PMPL_GRANT"
        make("moqui.security.UserGroup", {userGroupId: grant, description: "Merge services"})
        make("moqui.security.ArtifactGroup", {artifactGroupId: grant, description: "Merge services"})
        make("moqui.security.ArtifactGroupMember", {
            artifactGroupId: grant,
            artifactName: "mantle.party.DuplicateServices.*",
            nameIsPattern: "Y",
            artifactTypeEnumId: "AT_SERVICE",
            inheritAuthz: "Y"
        })
        make("moqui.security.ArtifactAuthz", {
            artifactAuthzId: grant,
            userGroupId: grant,
            artifactGroupId: grant,
            authzTypeEnumId: "AUTHZT_ALLOW",
            authzActionEnumId: "AUTHZA_ALL"
        })
        const hr = staff("HR", org, ["PEOPLE_HR_VIEW", "PEOPLE_HR_EDIT"])
        const payroll = staff("PAYROLL", other, ["PEOPLE_DIRECTORY_VIEW", "PAYROLL_CONFIGURE"])
        const [left, paid, both] = [pair("LEFT"), pair("PAID"), pair("BOTH")]
        // two of the employer's people: one who left and was hired again as somebody else
        employ(left.fromPartyId, {thruDate: now - 100 * day})
        employ(left.toPartyId, {fromDate: now - 50 * day})
        // HR reads why two of its people are not merged
        for (const partyId of [both.fromPartyId, both.toPartyId]) employ(partyId)
        const {payrollComponentId} = make(H + "payroll.PayrollComponent", {organizationPartyId: other})
        make(H + "payroll.PayrollComponentTerm", {payrollComponentId, payeePartyId: paid.fromPartyId})
        const as = (username, action) => {
            login(username)
            ec.artifactExecution.enableAuthz()
            try {
                return action()
            } finally {
                login("john.doe")
                ec.artifactExecution.disableAuthz()
            }
        }
        const asked = parties => call("mantle.party.DuplicateServices.check#PartyMerge", parties)
        const check = parties => asked(parties).admittedBy
        return {
            admitted: [as(hr, () => check(left)), as(payroll, () => check(paid))],
            reason: as(hr, () => asked(both).reasonCode),
            error: as(hr, () => merge(left)),
            left,
            mergedInto: one("mantle.party.Party", {partyId: left.fromPartyId}).mergedToPartyId
        }
    },
    then({admitted, reason, error, left, mergedInto}) {
        admitted == ["people", "people"]
        reason == "EMPLOYMENT_OVERLAP"
        error == ""
        mergedInto == left.toPartyId
    }
})
