// IronStone Projects time, second part, in mantle.work.TimeServices, TimesheetServices and ProjectServices (design-projects.md §8
// TimeEntries and ImportTime, §12 TimeSettings, §1.4 and §15 Today and Time in Chatter; impl-projects.md P6b): the work types an
// organization offers (get#, store#WorkTypes), the time entries a user may see (find#TimeEntries: the person, the managers of the
// project, the person's line managers; rates only for those who manage money; the totals), the Time entries CSV import
// (import#TimeEntryCsv: the preview, each row on its own with the bad ones named, hours rounded and stacked, rows logged already
// skipped), the Projects today-source (get#ProjectTodayItems: the running timer, a week to submit, a request to triage) and the time
// logged on a work item in its record timeline (get#TimeEntryTimeline). New spec, no Groovy original.
// In a Work group project of its own (TEM: john.doe its manager, joe.developer a programmer, bob.developer a quality analyst), in the
// weeks of February 1 and 8, 2027.
const TS = "mantle.work.TimesheetServices"
const TIME = "mantle.work.TimeServices"
const PROJECT = "mantle.work.ProjectServices"
const TASK = "mantle.work.TaskServices"
const at = (day, hour, minute) =>
    Number(
        String(
            ec.l10n.parseTimestamp(
                `2027-02-${String(day).padStart(2, "0")} ${String(hour).padStart(2, "0")}:${String(minute || 0).padStart(2, "0")}:00.000`,
                "yyyy-MM-dd HH:mm:ss.SSS"
            )
        )
    )
const made = {}
// the password of the users the spec makes
const PASSWORD = "Lantern-quartz-41!"

spec({
    stepwise: true,
    setupSpec() {
        login("john.doe")
        ec.user.setEffectiveTime(at(10, 9))
        ec.artifactExecution.disableAuthz()
        try {
            const manager = ec.entity
                .find("mantle.party.PartyRelationship")
                .condition({relationshipTypeEnumId: "PrtManager", fromPartyId: "ORG_ZIZI_BD", toPartyId: "ORG_ZIZI_JD"})
                .conditionDate("fromDate", "thruDate", null)
                .one()
            if (!manager)
                made.managerRelationshipId = call("create#mantle.party.PartyRelationship", {
                    relationshipTypeEnumId: "PrtManager",
                    fromPartyId: "ORG_ZIZI_BD",
                    fromRoleTypeId: "Manager",
                    toPartyId: "ORG_ZIZI_JD",
                    toRoleTypeId: "Employee",
                    fromDate: at(1, 0)
                }).partyRelationshipId
        } finally {
            ec.artifactExecution.enableAuthz()
        }
    },
    setup() {
        ec.artifactExecution.disableAuthz()
    },
    cleanup() {
        ec.artifactExecution.enableAuthz()
        login("john.doe")
        ec.user.setEffectiveTime(made.now || at(10, 9))
    },
    cleanupSpec() {
        ec.artifactExecution.disableAuthz()
        try {
            if (made.org)
                call("mantle.work.ProjectPolicyServices.store#ProjectSetting", {
                    organizationPartyId: made.org,
                    settingTypeId: "ProjWorkTypes",
                    settingValue: made.oldTypes ?? "{}"
                })
            for (const workEffortId of ["TEM", "TEMPVT"]) {
                const project = one("mantle.work.effort.WorkEffort", {workEffortId})
                if (project) {
                    project.statusId = "WeCancelled"
                    project.update()
                }
            }
            if (made.managerRelationshipId)
                call("delete#mantle.party.PartyRelationship", {partyRelationshipId: made.managerRelationshipId})
        } finally {
            ec.artifactExecution.enableAuthz()
        }
        ec.user.setEffectiveTime(null)
    }
})

function errorOf(name, params) {
    try {
        call(name, params)
    } catch (e) {
        const thrown = String(e.message)
        ec.message.clearErrors()
        return thrown
    }
    const errors = ec.message.hasError() ? ec.message.getErrorsString() : null
    ec.message.clearErrors()
    return errors
}
function as(username, run, password) {
    login(username, password)
    ec.user.setEffectiveTime(made.now || at(10, 9))
    try {
        return run()
    } finally {
        login("john.doe")
        ec.user.setEffectiveTime(made.now || at(10, 9))
    }
}
const setNow = millis => {
    made.now = millis
    ec.user.setEffectiveTime(millis)
}
const one = (entityName, fields) => ec.entity.find(entityName).condition(fields).one()
const entry = fields =>
    call(`${TIME}.store#TimeEntry`, Object.assign({partyId: "ORG_ZIZI_JD", rateTypeEnumId: "RatpStandard"}, fields)).timeEntryId
const find = (who, parameters) =>
    as(who, () => call(`${TIME}.find#TimeEntries`, Object.assign({rootWorkEffortId: "TEM", pageNoLimit: true}, parameters || {})))

feature("a project to log on, and the work types: the services types by default, then the organization's own order", {
    when() {
        call(`${PROJECT}.create#Project`, {
            workEffortId: "TEM",
            workEffortName: "Time entries walk",
            visibilityEnumId: "WevWorkGroup"
        })
        for (const [partyId, roleTypeId] of [
            ["EX_JOHN_DOE", "ProjectManager"],
            ["ORG_ZIZI_JD", "Programmer"],
            ["ORG_ZIZI_BD", "QualityAnalyst"]
        ])
            call("create#mantle.work.effort.WorkEffortParty", {
                workEffortId: "TEM",
                partyId,
                roleTypeId,
                fromDate: at(1, 0),
                statusId: "WeptAssigned"
            })
        made.task1 = call(`${TASK}.create#Task`, {
            rootWorkEffortId: "TEM",
            workEffortName: "Ledger",
            estimatedWorkTime: 10,
            remainingWorkTime: 10
        }).workEffortId
        made.task2 = call(`${TASK}.create#Task`, {rootWorkEffortId: "TEM", workEffortName: "Import"}).workEffortId
        call(`${PROJECT}.create#Project`, {
            workEffortId: "TEMPVT",
            workEffortName: "Private import target",
            visibilityEnumId: "WevWorkGroup"
        })
        made.privateTask = call(`${TASK}.create#Task`, {
            rootWorkEffortId: "TEMPVT",
            workEffortName: "Not shared with the importer"
        }).workEffortId
        made.org = call(`${TS}.get#WorkTypes`, {partyId: "EX_JOHN_DOE"}).organizationPartyId
        made.oldTypes = made.org
            ? (call("mantle.work.ProjectPolicyServices.get#ProjectSetting", {organizationPartyId: made.org, settingTypeId: "ProjWorkTypes"}).settingValue ?? null)
            : null
        if (made.org)
            call("mantle.work.ProjectPolicyServices.store#ProjectSetting", {organizationPartyId: made.org, settingTypeId: "ProjWorkTypes", setting: {}})
        const defaults = call(`${TS}.get#WorkTypes`, {organizationPartyId: made.org})
        const stored = call(`${TS}.store#WorkTypes`, {organizationPartyId: made.org, offered: "WktpTesting,WktpDevelopment"})
        const after = call(`${TS}.get#WorkTypes`, {organizationPartyId: made.org})
        const unknown = errorOf(`${TS}.store#WorkTypes`, {organizationPartyId: made.org, offered: "WktpTesting,NotAType"})
        return {defaults, stored, after, unknown}
    },
    then({defaults, stored, after, unknown}) {
        made.org != null
        defaults.isSet == false
        defaults.offeredList.map(type => type.enumId) ==
            [
                "WktpDevelopment",
                "WktpDesign",
                "WktpTesting",
                "WktpMeeting",
                "WktpSupport",
                "WktpProjectMgmt",
                "WktpConsulting",
                "WktpTravel"
            ]
        defaults.typeList.some(type => type.enumId === "WktpGeneralLabor" && !type.offered)
        JSON.parse(stored.settingValue).offered == "WktpTesting,WktpDevelopment"
        after.offeredList.map(type => type.enumId) == ["WktpTesting", "WktpDevelopment"]
        after.typeList[0].enumId == "WktpTesting" && after.typeList[0].sequence == 1
        unknown.includes("Not a work type: NotAType")
    }
})

feature(
    "the time entries a user sees: their own, the project's for its manager, a report's for the line manager; rates only for money",
    {
        when() {
            made.joe1 = entry({
                workEffortId: made.task1,
                fromDate: at(1, 9),
                thruDate: at(1, 12),
                hours: 3,
                workTypeEnumId: "WktpDevelopment",
                comments: "Ledger first",
                clientHourRate: 120
            })
            made.joe2 = entry({
                workEffortId: made.task2,
                fromDate: at(2, 9),
                thruDate: at(2, 10),
                hours: 1,
                rateTypeEnumId: "RatpNoCharge",
                comments: "Import look"
            })
            made.bob1 = entry({
                partyId: "ORG_ZIZI_BD",
                workEffortId: made.task1,
                fromDate: at(2, 13),
                thruDate: at(2, 15),
                hours: 2,
                comments: "Ledger tests"
            })
            made.joeNone = entry({
                workEffortId: null,
                fromDate: at(3, 9),
                thruDate: at(3, 10),
                hours: 1,
                comments: "Not on an item"
            })
            const joe = find("joe.developer", {withRates: true, withTotals: true})
            const joeAll = as("joe.developer", () =>
                call(`${TIME}.find#TimeEntries`, {pageNoLimit: true, fromDate: at(1, 0), thruDate: at(8, 0)})
            )
            const bob = find("bob.developer")
            const john = find("john.doe", {withRates: true, withTotals: true})
            const billable = find("john.doe", {billable: "N"})
            const byItem = find("john.doe", {workEffortId: made.task1, orderByField: "hours"})
            const paged = find("john.doe", {pageNoLimit: false, pageSize: 1, pageIndex: 1})
            const text = find("john.doe", {text: "ledger"})
            // an item kept to its people and the project's managers, which joe and his manager bob are not
            const seenAs = visibilityEnumId => call("update#mantle.work.effort.WorkEffort", {workEffortId: made.task2, visibilityEnumId})
            const was = one("mantle.work.effort.WorkEffort", {workEffortId: made.task2}).visibilityEnumId
            seenAs("WevRestricted")
            const look = username => {
                const out = find(username, {withTotals: true})
                const {itemHidden, workEffortName, comments, hours} = out.rowList.find(row => row.timeEntryId === made.joe2)
                const {name, estimate} = out.totals.byItem.find(item => item.workEffortId === made.task2)
                return [itemHidden, workEffortName, comments, hours, name, estimate == null, find(username, {text: "import"}).rowCount]
            }
            const kept = {bob: look("bob.developer"), joe: look("joe.developer"), john: look("john.doe")}
            seenAs(was)
            return {joe, joeAll, bob, john, billable, byItem, paged, text, kept, task2: one("mantle.work.effort.WorkEffort", {workEffortId: made.task2})}
        },
        then({joe, joeAll, bob, john, billable, byItem, paged, text, kept, task2}) {
            kept.bob == [true, "", "", 1, "", true, 0]
            kept.joe == [true, "", "Import look", 1, "", true, 1]
            kept.john == [false, task2.workEffortName, "Import look", 1, task2.workEffortName, task2.estimatedWorkTime == null, 1]
            // joe: his own, no rates even when asked
            joe.rowCount == 2 && joe.ratesShown == false && !("clientHourRate" in joe.rowList[0])
            joe.totals.hours == 4 && joe.totals.billableHours == 3 && joe.totals.nonBillableHours == 1
            // his entry on no work item is his too
            joeAll.rowList.some(row => row.timeEntryId === made.joeNone && row.workEffortId == null)
            // bob: his own, and joe's through this spec's line-manager relationship
            bob.rowCount == 3
            // john.doe: the project's manager, with the rates
            john.rowCount == 3 && john.ratesShown == true
            john.rowList.find(row => row.timeEntryId === made.joe1).clientAmount == 360
            john.totals.byPerson.length == 2 && john.totals.byItem.find(item => item.workEffortId === made.task1).estimate == 10
            john.totals.byWorkType.some(type => type.workTypeEnumId === "WktpDevelopment" && type.hours == 3)
            john.rowList[0].timeEntryId == made.bob1
            billable.rowList.map(row => row.timeEntryId) == [made.joe2]
            byItem.rowList.map(row => row.timeEntryId) == [made.bob1, made.joe1]
            paged.rowList.length == 1 &&
                paged.pageIndex == 1 &&
                paged.pageMaxIndex == 2 &&
                paged.rowList[0].timeEntryId == made.joe2
            text.rowCount == 2
        }
    }
)

feature(
    "the Time entries CSV: a preview plans each row, the import makes the good ones and names the bad ones; again, they are skipped",
    {
        when() {
            const csv =
                "Date;Email;Work item;Duration;Start;End;Activity;Billable;Description\n" +
                `2027-02-03;joe.developer;${made.task1};1:30;;;Development;yes;CSV ledger\n` +
                `2027-02-03;joe.developer;${made.task1};0.4;;;;no;CSV small\n` +
                `2027-02-03;;${made.task2};;14:00;15:15;Unknown type;;CSV default person\n` +
                `2027-02-04;nobody.here;${made.task1};1;;;;;Nobody\n` +
                `02/04/2027;joe.developer;${made.task1};1;;;;;A US date\n` +
                `2027-02-04;joe.developer;${made.privateTask};1;;;;;Not on the project\n` +
                `2027-02-04;joe.developer;${made.task1};25;;;;;Too long\n` +
                `2027-02-04;bob.developer;${made.task1};1;;;;;Bob's\n`
            const preview = as("joe.developer", () => call(`${TIME}.import#TimeEntryCsv`, {fileText: csv, preview: true}))
            const imported = as("joe.developer", () => call(`${TIME}.import#TimeEntryCsv`, {fileText: csv}))
            const again = as("joe.developer", () => call(`${TIME}.import#TimeEntryCsv`, {fileText: csv}))
            const byComment = comments => one("mantle.work.time.TimeEntry", {comments})
            return {
                preview,
                imported,
                again,
                ledger: byComment("CSV ledger"),
                small: byComment("CSV small"),
                stacked: byComment("CSV default person")
            }
        },
        then({preview, imported, again, ledger, small, stacked}) {
            preview.rowCount == 8
            preview.columnMapping.date == "Date" &&
                preview.columnMapping.person == "Email" &&
                preview.columnMapping.hours == "Duration"
            preview.columnMapping.workType == "Activity" && preview.columnMapping.comment == "Description"
            preview.counts.create == 3 && preview.counts.fail == 5
            preview.previewList[1].warnings.some(warning => warning.includes("rounded to 0.5 h"))
            preview.previewList[2].warnings.some(warning => warning.includes("No work type Unknown type"))
            imported.createdCount == 3 && imported.failedCount == 5 && imported.skippedCount == 0
            imported.hoursImported == 3.25
            imported.failureList.map(failure => failure.rowNumber) == [5, 6, 7, 8, 9]
            imported.failureList[0].error.includes("No person nobody.here")
            imported.failureList[1].error.includes("is not yyyy-MM-dd")
            imported.failureList[2].error.includes(made.privateTask + " is not available")
            imported.failureList[3].error.includes("at most 24")
            imported.failureList[4].error.includes("You may not log time for Bob Developer")
            imported.failureList[0].values.Email == "nobody.here"
            Number(String(ledger.hours)) == 1.5 && ledger.workTypeEnumId == "WktpDevelopment" && ledger.partyId == "ORG_ZIZI_JD"
            Number(String(small.hours)) == 0.5 && small.rateTypeEnumId == "RatpNoCharge"
            // the hours-only rows of a day stack from 9:00; a row with start and end keeps its times
            // (in joe's time zone: 9:00, 10:30 and 14:00)
            Number(String(small.fromDate)) - Number(String(ledger.fromDate)) == 1.5 * 3600000
            Number(String(stacked.fromDate)) - Number(String(ledger.fromDate)) == 5 * 3600000 &&
                Number(String(stacked.hours)) == 1.25 &&
                stacked.partyId == "ORG_ZIZI_JD"
            stacked.timesheetId != null
            again.createdCount == 0 && again.skippedCount == 3 && again.failedCount == 5
        }
    }
)

feature("the Projects today-source: joe's running timer and a week to submit; john.doe's new request to triage", {
    when() {
        // Friday of the week of February 1, the week's last working day
        setNow(at(5, 15))
        as("joe.developer", () => call(`${TS}.start#Timer`, {workEffortId: made.task1}))
        setNow(at(5, 16))
        made.requestId = call("mantle.request.RequestServices.create#Request", {
            requestName: "TEM triage",
            requestTypeEnumId: "RqtSupport",
            rootWorkEffortId: "TEM",
            statusId: "ReqSubmitted"
        }).requestId
        const joe = as("joe.developer", () => call(`${PROJECT}.get#ProjectTodayItems`, {}))
        const john = call(`${PROJECT}.get#ProjectTodayItems`, {})
        // the next Wednesday: last week still open is overdue
        as("joe.developer", () => call(`${TS}.stop#Timer`, {}))
        setNow(at(10, 9))
        const later = as("joe.developer", () => call(`${PROJECT}.get#ProjectTodayItems`, {}))
        return {joe, john, later}
    },
    then({joe, john, later}) {
        joe.label == "Projects"
        joe.items.find(item => item.kind === "timer").record.recordId == made.task1
        joe.items.find(item => item.kind === "timer").timeEntryId != null
        joe.items.some(
            item =>
                item.kind === "timesheet" &&
                item.weekStart === "2027-02-01" &&
                item.overdue === false &&
                item.record.recordEntityName === "mantle.work.time.Timesheet"
        )
        !joe.items.some(item => item.kind === "triage")
        john.items.some(item => item.kind === "triage" && item.requestId === made.requestId && item.record.recordId === "TEM")
        later.items.some(item => item.kind === "timesheet" && item.weekStart === "2027-02-01" && item.overdue === true)
        !later.items.some(item => item.kind === "timer")
    }
})

feature(
    "the time logged on a work item is in its record timeline, as kind time, without rates; a find of other kinds leaves it out",
    {
        when() {
            const all = as("joe.developer", () =>
                call("mantle.party.CommunicationServices.get#RecordTimeline", {
                    recordEntityName: "mantle.work.effort.WorkEffort",
                    recordId: made.task1
                })
            )
            const notes = as("joe.developer", () =>
                call("mantle.party.CommunicationServices.get#RecordTimeline", {
                    recordEntityName: "mantle.work.effort.WorkEffort",
                    recordId: made.task1,
                    kinds: ["notes"]
                })
            )
            const direct = call(`${TIME}.get#TimeEntryTimeline`, {
                recordEntityName: "mantle.work.effort.WorkEffort",
                recordId: made.task1,
                limit: 2
            })
            const party = call(`${TIME}.get#TimeEntryTimeline`, {recordEntityName: "mantle.party.Party", recordId: "ORG_ZIZI_JD"})
            return {all, notes, direct, party}
        },
        then({all, notes, direct, party}) {
            all.entryList.some(
                one =>
                    one.kind === "time" &&
                    one.body === "Ledger first" &&
                    one.authorPartyId === "ORG_ZIZI_JD" &&
                    one.title.startsWith("3 h")
            )
            all.entryList.filter(one => one.kind === "time").every(one => !("clientHourRate" in one))
            !notes.entryList.some(one => one.kind === "time")
            direct.entryList.length == 2
            party.entryList.length == 0
        }
    }
)

// an employee's pay (Y2): the worker rate of the time of a person with a current employment (PrtEmployee) is read with
// PAYROLL_VIEW and set with PAYROLL_EDIT; TIME_ENTRY_RATE alone keeps the client rates and a contractor's worker rate
feature(
    "pay rates: TIME_ENTRY_RATE alone sees a contractor's worker rate, not an employee's; PAYROLL_VIEW sees both; an employee's set only with PAYROLL_EDIT",
    {
        when() {
            // two managers of the project who manage money, one of them also payroll at the employer; an employee and a contractor who
            // log on it
            const groups = {TEM_RATES: ["TIME_ENTRY_RATE"], TEM_PAYROLL: ["TIME_ENTRY_RATE", "PAYROLL_VIEW", "PAYROLL_EDIT"]}
            for (const [userGroupId, permissions] of Object.entries(groups)) {
                call("create#moqui.security.UserGroup", {userGroupId, description: `Time entries ${userGroupId}`})
                for (const userPermissionId of permissions)
                    call("create#moqui.security.UserGroupPermission", {userGroupId, userPermissionId, fromDate: 0})
            }
            for (const [username, firstName, userGroupId] of [
                ["tem.rates", "Rhea", "TEM_RATES"],
                ["tem.payroll", "Paul", "TEM_PAYROLL"]
            ]) {
                const partyId = call("mantle.party.PartyServices.create#Person", {firstName, lastName: "Timeentries"}).partyId
                const userId = call("mantle.party.PartyServices.create#PartyUserAccount", {
                    partyId,
                    emailAddress: `${username}@example.com`,
                    username,
                    newPassword: PASSWORD,
                    newPasswordVerify: PASSWORD,
                    timeZone: "America/Chicago"
                }).userId
                call("create#moqui.security.UserGroupMember", {userGroupId, userId, fromDate: 0})
                call("create#mantle.work.effort.WorkEffortParty", {
                    workEffortId: "TEM",
                    partyId,
                    roleTypeId: "ProjectManager",
                    fromDate: at(1, 0),
                    statusId: "WeptAssigned"
                })
                if (userGroupId === "TEM_PAYROLL")
                    call("create#mantle.party.PartyRelationship", {
                        relationshipTypeEnumId: "PrtEmployee",
                        fromPartyId: partyId,
                        fromRoleTypeId: "Employee",
                        toPartyId: "ORG_ZIZI_SERVICES",
                        toRoleTypeId: "OrgInternal",
                        fromDate: at(1, 0)
                    })
            }
            made.employee = call("mantle.party.PartyServices.create#Person", {firstName: "Erin", lastName: "Employee"}).partyId
            made.contractor = call("mantle.party.PartyServices.create#Person", {
                firstName: "Cole",
                lastName: "Contractor"
            }).partyId
            call("create#mantle.party.PartyRelationship", {
                relationshipTypeEnumId: "PrtEmployee",
                fromPartyId: made.employee,
                fromRoleTypeId: "Employee",
                toPartyId: "ORG_ZIZI_SERVICES",
                toRoleTypeId: "OrgInternal",
                fromDate: at(1, 0)
            })
            made.empEntry = entry({
                partyId: made.employee,
                workEffortId: made.task1,
                fromDate: at(4, 9),
                thruDate: at(4, 11),
                hours: 2,
                clientHourRate: 100,
                vendorHourRate: 40
            })
            made.conEntry = entry({
                partyId: made.contractor,
                workEffortId: made.task1,
                fromDate: at(4, 13),
                thruDate: at(4, 14),
                hours: 1,
                clientHourRate: 100,
                vendorHourRate: 60
            })
            const ids = {withRates: true, timeEntryIds: [made.empEntry, made.conEntry]}
            const rowOf = (out, id) => out.rowList.find(row => row.timeEntryId === id)
            const rates = as(
                "tem.rates",
                () => call(`${TIME}.find#TimeEntries`, Object.assign({rootWorkEffortId: "TEM", pageNoLimit: true}, ids)),
                PASSWORD
            )
            const payroll = as(
                "tem.payroll",
                () => call(`${TIME}.find#TimeEntries`, Object.assign({rootWorkEffortId: "TEM", pageNoLimit: true}, ids)),
                PASSWORD
            )
            const stored = id => one("mantle.work.time.TimeEntry", {timeEntryId: id})
            // the same change refused without PAYROLL_EDIT and taken with it
            const refused = as(
                "tem.rates",
                () =>
                    errorOf(`${TIME}.store#TimeEntry`, {timeEntryId: made.empEntry, partyId: made.employee, vendorHourRate: 45}),
                PASSWORD
            )
            const afterRefused = Number(String(stored(made.empEntry).vendorHourRate))
            const vendorRateId = as(
                "tem.rates",
                () =>
                    errorOf(`${TIME}.store#TimeEntry`, {
                        timeEntryId: made.empEntry,
                        partyId: made.employee,
                        vendorRateAmountId: "NO_SUCH_RATE"
                    }),
                PASSWORD
            )
            // a client rate change by TIME_ENTRY_RATE keeps the employee's worker rate it does not see
            const clientChange = as(
                "tem.rates",
                () =>
                    errorOf(`${TIME}.store#TimeEntry`, {
                        timeEntryId: made.empEntry,
                        partyId: made.employee,
                        clientHourRate: 110,
                        vendorHourRate: null
                    }),
                PASSWORD
            )
            const afterClient = stored(made.empEntry)
            const contractorChange = as(
                "tem.rates",
                () =>
                    errorOf(`${TIME}.store#TimeEntry`, {
                        timeEntryId: made.conEntry,
                        partyId: made.contractor,
                        vendorHourRate: 65
                    }),
                PASSWORD
            )
            const payrollChange = as(
                "tem.payroll",
                () =>
                    errorOf(`${TIME}.store#TimeEntry`, {timeEntryId: made.empEntry, partyId: made.employee, vendorHourRate: 45}),
                PASSWORD
            )
            return {
                emp: rowOf(rates, made.empEntry),
                con: rowOf(rates, made.conEntry),
                payEmp: rowOf(payroll, made.empEntry),
                payCon: rowOf(payroll, made.conEntry),
                refused,
                afterRefused,
                vendorRateId,
                clientChange,
                afterClient,
                contractorChange,
                contractorRate: Number(String(stored(made.conEntry).vendorHourRate)),
                payrollChange,
                payrollRate: Number(String(stored(made.empEntry).vendorHourRate))
            }
        },
        then({
            emp,
            con,
            payEmp,
            payCon,
            refused,
            afterRefused,
            vendorRateId,
            clientChange,
            afterClient,
            contractorChange,
            contractorRate,
            payrollChange,
            payrollRate
        }) {
            // TIME_ENTRY_RATE alone: the client rate of both, the contractor's worker rate, not the employee's
            emp.clientHourRate == 100 && emp.clientAmount == 200
            emp.vendorHourRate == null && emp.vendorAmount == null && emp.vendorRateShown == false
            con.vendorHourRate == 60 && con.vendorAmount == 60 && con.vendorRateShown == true
            // PAYROLL_VIEW: both
            payEmp.vendorHourRate == 40 && payEmp.vendorAmount == 80 && payEmp.vendorRateShown == true
            payCon.vendorHourRate == 60
            // the employee's worker rate set without PAYROLL_EDIT: refused, as it was
            refused.includes("only payroll (PAYROLL_EDIT) sets it")
            afterRefused == 40
            vendorRateId.includes("only payroll (PAYROLL_EDIT) sets it")
            clientChange == null
            Number(String(afterClient.clientHourRate)) == 110 && Number(String(afterClient.vendorHourRate)) == 40
            contractorChange == null && contractorRate == 65
            payrollChange == null && payrollRate == 45
        }
    }
)

feature("the cost of a narrowed find is left out where an employee's pay is in it; a contractor's and a whole project's stay", {
    when() {
        const cost = (user, parameters) =>
            as(user, () => call(`${TIME}.find#TimeEntries`, Object.assign({rootWorkEffortId: "TEM", withRates: true, withTotals: true}, parameters)).totals, PASSWORD)
        return {
            employee: cost("tem.rates", {partyId: made.employee}),
            contractor: cost("tem.rates", {partyId: made.contractor}),
            project: cost("tem.rates", {}),
            payroll: cost("tem.payroll", {partyId: made.employee})
        }
    },
    then({employee, contractor, project, payroll}) {
        employee.vendorAmount == null && employee.vendorAmountHidden == true
        employee.hours == 2 && employee.clientAmount == 220
        contractor.vendorAmount == 65 && contractor.vendorAmountHidden == false
        project.vendorAmount > 155 && project.vendorAmountHidden == false
        payroll.vendorAmount == 90 && payroll.vendorAmountHidden == false
    }
})

// an employee's pay stays hidden after the employment ends: the worker rate of an entry from when the person was an employee
feature(
    "an ex-employee's past entry keeps its worker rate hidden from TIME_ENTRY_RATE alone, and refuses one set; a contractor's is shown",
    {
        when() {
            made.exEmployee = call("mantle.party.PartyServices.create#Person", {
                firstName: "Ezra",
                lastName: "Formeremployee"
            }).partyId
            // employed from February 1 until the 8th; now is the 10th
            call("create#mantle.party.PartyRelationship", {
                relationshipTypeEnumId: "PrtEmployee",
                fromPartyId: made.exEmployee,
                fromRoleTypeId: "Employee",
                toPartyId: "ORG_ZIZI_SERVICES",
                toRoleTypeId: "OrgInternal",
                fromDate: at(1, 0),
                thruDate: at(8, 0)
            })
            made.exEntry = entry({
                partyId: made.exEmployee,
                workEffortId: made.task1,
                fromDate: at(4, 15),
                thruDate: at(4, 16),
                hours: 1,
                clientHourRate: 100,
                vendorHourRate: 30
            })
            const ids = {rootWorkEffortId: "TEM", pageNoLimit: true, withRates: true, timeEntryIds: [made.exEntry, made.conEntry]}
            const rowOf = (out, id) => out.rowList.find(row => row.timeEntryId === id)
            const rates = as("tem.rates", () => call(`${TIME}.find#TimeEntries`, ids), PASSWORD)
            const payroll = as("tem.payroll", () => call(`${TIME}.find#TimeEntries`, ids), PASSWORD)
            const refused = as(
                "tem.rates",
                () =>
                    errorOf(`${TIME}.store#TimeEntry`, {timeEntryId: made.exEntry, partyId: made.exEmployee, vendorHourRate: 35}),
                PASSWORD
            )
            return {
                ex: rowOf(rates, made.exEntry),
                con: rowOf(rates, made.conEntry),
                payEx: rowOf(payroll, made.exEntry),
                refused,
                stored: Number(String(one("mantle.work.time.TimeEntry", {timeEntryId: made.exEntry}).vendorHourRate))
            }
        },
        then({ex, con, payEx, refused, stored}) {
            ex.clientHourRate == 100
            ex.vendorHourRate == null && ex.vendorAmount == null && ex.vendorRateShown == false
            con.vendorHourRate == 65 && con.vendorRateShown == true
            payEx.vendorHourRate == 30 && payEx.vendorRateShown == true
            refused.includes("only payroll (PAYROLL_EDIT) sets it")
            stored == 30
        }
    }
)

// a person's worker pay rate (RaprVendor) is pay when the person is an employee: Mantle's create# and update#RateAmount need
// PAYROLL_EDIT for it; a contractor's is TIME_ENTRY_RATE's
feature("an employee's worker pay rate is created and changed only with PAYROLL_EDIT; a contractor's without it", {
    when() {
        const rate = partyId => ({
            ratePurposeEnumId: "RaprVendor",
            rateTypeEnumId: "RatpStandard",
            partyId,
            rateAmount: 41,
            rateCurrencyUomId: "USD",
            fromDate: at(1, 0)
        })
        const refused = as(
            "tem.rates",
            () => errorOf("mantle.humanres.RateServices.create#RateAmount", rate(made.employee)),
            PASSWORD
        )
        const created = as(
            "tem.payroll",
            () => call("mantle.humanres.RateServices.create#RateAmount", rate(made.employee)),
            PASSWORD
        ).rateAmountId
        const updateRefused = as(
            "tem.rates",
            () => errorOf("mantle.humanres.RateServices.update#RateAmount", {rateAmountId: created, rateAmount: 43}),
            PASSWORD
        )
        const updated = as(
            "tem.payroll",
            () => errorOf("mantle.humanres.RateServices.update#RateAmount", {rateAmountId: created, rateAmount: 43}),
            PASSWORD
        )
        const contractor = as(
            "tem.rates",
            () => call("mantle.humanres.RateServices.create#RateAmount", rate(made.contractor)),
            PASSWORD
        ).rateAmountId
        return {
            refused,
            created,
            updateRefused,
            updated,
            amount: Number(String(one("mantle.humanres.rate.RateAmount", {rateAmountId: created}).rateAmount)),
            contractor
        }
    },
    then({refused, created, updateRefused, updated, amount, contractor}) {
        refused.includes("only payroll (PAYROLL_EDIT) sets it")
        created != null
        updateRefused.includes("only payroll (PAYROLL_EDIT) sets it")
        updated == null && amount == 43
        contractor != null
    }
})

// a clock-in takes the work and its rate type; its rates are found when it ends, from the rates. One who does not manage money
// gets the rates found for the entry, one who does may set them
feature("a time entry's rates are found from the rates unless one who manages money sets them; a clock-in has none until it ends", {
    when() {
        const rate = (partyId, rateAmount) =>
            call("mantle.humanres.RateServices.create#RateAmount", {
                ratePurposeEnumId: "RaprClient",
                rateTypeEnumId: "RatpStandard",
                partyId,
                rateAmount,
                rateCurrencyUomId: "USD",
                fromDate: at(1, 0)
            }).rateAmountId
        const person = call("mantle.party.PartyServices.create#Person", {firstName: "Tess", lastName: "Timekeeper"}).partyId
        call("mantle.party.PartyServices.create#PartyUserAccount", {
            partyId: person,
            emailAddress: "tem.tess@example.com",
            username: "tem.tess",
            newPassword: PASSWORD,
            newPasswordVerify: PASSWORD
        })
        call("create#mantle.work.effort.WorkEffortParty", {workEffortId: "TEM", partyId: person, roleTypeId: "Programmer", fromDate: at(1, 0)})
        const own = rate(person, 120)
        const other = rate(made.contractor, 45)
        const stored = timeEntryId => one("mantle.work.time.TimeEntry", {timeEntryId})
        const work = {partyId: person, workEffortId: made.task1}
        const byPerson = as(
            "tem.tess",
            () => entry({...work, fromDate: at(9, 13), thruDate: at(9, 14), hours: 1, rateAmountId: other, clientHourRateIncrement: 5}),
            PASSWORD
        )
        const byMoney = as(
            "tem.rates",
            () => entry({...work, fromDate: at(9, 14), thruDate: at(9, 15), hours: 1, clientHourRate: 90}),
            PASSWORD
        )
        const clocked = as(
            "tem.tess",
            () => call(`${TIME}.create#TimeEntryClockIn`, {...work, fromDate: at(10, 8), rateTypeEnumId: "RatpStandard"}).timeEntryId,
            PASSWORD
        )
        const running = stored(clocked).getMap()
        as("tem.tess", () => call(`${TIME}.store#TimeEntry`, {timeEntryId: clocked, thruDate: at(10, 9)}), PASSWORD)
        // another change of an entry leaves its rates as found, or as given by hand
        call(`${TIME}.get#TimeEntryRate`, {timeEntryId: clocked})
        const found = stored(clocked).getMap()
        const comment = timeEntryId =>
            as("tem.rates", () => call(`${TIME}.store#TimeEntry`, {timeEntryId, comments: "Reviewed"}), PASSWORD)
        const given = stored(byPerson).getMap()
        comment(clocked)
        comment(byMoney)
        return {own, found, byPerson: given, byMoney: stored(byMoney), running, ended: stored(clocked)}
    },
    then({own, found, byPerson, byMoney, running, ended}) {
        Number(String(found.clientHourRate)) == 120 && ended.comments == "Reviewed" && byMoney.comments == "Reviewed"
        Number(String(ended.clientHourRate)) == 120
        byPerson.rateAmountId == own && byPerson.hasModifiedRates == "N"
        Number(String(byMoney.clientHourRate)) == 90 && byMoney.hasModifiedRates == "Y"
        running.rateTypeEnumId == "RatpStandard" && running.clientHourRate == null && running.invoiceId == null
        ended.rateAmountId == own && ended.hasModifiedRates == "N"
    }
})

// R:B2-6: line approval reads the live reporting lines (PeopleServices.get#LineManagers over People.js linesOf), never a
// PrtManager row alone. Rena is employed by Line A (internal, its policy line approval) and Line B; Max managed her at both,
// was replaced at A by an assignment naming Mia, and keeps the line at B: he no longer approves her week, Mia does. Bea, a member
// of A employed only by B, is managed by Max at B: he does not approve her week under A's policy. A row by hand from Nora, who is
// employed by no one, to Remy, an employee of A, is no line. A row whose report is employed by no one (an agent of A with a
// manager by hand, as an install with no employment records) still counts.
feature("under the line policy a manager replaced at the policy's employer and kept at another no longer approves", {
    when() {
        const org = organizationName => call("mantle.party.PartyServices.create#Organization", {organizationName}).partyId
        const person = firstName => call("mantle.party.PartyServices.create#Person", {firstName, lastName: "Lines"}).partyId
        const relate = (fromPartyId, relationshipTypeEnumId, toPartyId, toRoleTypeId) =>
            call("create#mantle.party.PartyRelationship", {
                fromPartyId,
                relationshipTypeEnumId,
                toPartyId,
                toRoleTypeId,
                fromDate: at(1, 0)
            }).partyRelationshipId
        const orgA = org("Line A"),
            orgB = org("Line B")
        call("create#mantle.party.PartyRole", {partyId: orgA, roleTypeId: "OrgInternal"})
        call(`${TS}.store#TimesheetPolicy`, {organizationPartyId: orgA, approvers: "line"})
        const rena = person("Rena"),
            max = person("Max"),
            mia = person("Mia"),
            ada = person("Ada"),
            ned = person("Ned"),
            bea = person("Bea"),
            remy = person("Remy"),
            nora = person("Nora")
        const renaAtA = relate(rena, "PrtEmployee", orgA, "OrgEmployer")
        relate(rena, "PrtEmployee", orgB, "OrgEmployer")
        relate(max, "PrtEmployee", orgA, "OrgEmployer")
        relate(max, "PrtEmployee", orgB, "OrgEmployer")
        relate(mia, "PrtEmployee", orgA, "OrgEmployer")
        relate(max, "PrtManager", rena, "Employee")
        relate(mia, "PrtManager", rena, "Employee")
        call("create#mantle.humanres.employment.Employment", {partyRelationshipId: renaAtA})
        call("create#mantle.humanres.employment.EmploymentAssignment", {
            partyRelationshipId: renaAtA,
            partyId: rena,
            organizationPartyId: orgA,
            isPrimary: "Y",
            managerPartyId: mia,
            fromDate: at(1, 0)
        })
        relate(bea, "PrtMember", orgA, "OrgInternal")
        relate(bea, "PrtEmployee", orgB, "OrgEmployer")
        relate(max, "PrtManager", bea, "Employee")
        relate(remy, "PrtEmployee", orgA, "OrgEmployer")
        relate(nora, "PrtManager", remy, "Employee")
        // Ada, an agent of A employed by no one, and her manager Ned by hand
        relate(ada, "PrtAgent", orgA, "OrgInternal")
        relate(ned, "PrtManager", ada, "Employee")
        const approvers = partyId =>
            Array.from(
                call(`${TS}.get#TimesheetApprovers`, {partyId, fromDate: at(8, 0), thruDate: at(15, 0)}).approverPartyIds || []
            )
        return {rena: approvers(rena), bea: approvers(bea), remy: approvers(remy), ada: approvers(ada), max, mia, ned}
    },
    then({rena, bea, remy, ada, max, mia, ned}) {
        rena == [mia]
        !rena.includes(max)
        bea == []
        remy == []
        ada == [ned]
    }
})

// Under the project policy a week on another organization's project alone, whose manager has only the project's own entries, goes to
// the person's line manager; a project manager of the person's own organization still comes first.
feature("under the project policy a week on another organization's project goes to the person's line manager", {
    when() {
        const internal = organizationName => {
            const {partyId} = call("mantle.party.PartyServices.create#Organization", {organizationName})
            call("create#mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"})
            return partyId
        }
        const own = internal("Week Own"),
            other = internal("Week Other")
        const relate = (fromPartyId, relationshipTypeEnumId, toPartyId, toRoleTypeId) =>
            call("create#mantle.party.PartyRelationship", {
                fromPartyId,
                relationshipTypeEnumId,
                toPartyId,
                toRoleTypeId,
                fromDate: at(1, 0)
            })
        const person = (firstName, organizationPartyId) => {
            const {partyId} = call("mantle.party.PartyServices.create#Person", {firstName, lastName: "Weeks"})
            relate(partyId, "PrtEmployee", organizationPartyId, "OrgEmployer")
            return partyId
        }
        const lena = person("Lena", own),
            lars = person("Lars", own),
            omar = person("Omar", other),
            pia = person("Pia", own)
        relate(lars, "PrtManager", lena, "Employee")
        const project = (organizationPartyId, managerPartyId) => {
            const {workEffortId} = call("create#mantle.work.effort.WorkEffort", {
                workEffortTypeEnumId: "WetProject",
                workEffortName: "Weeks",
                statusId: "WeInProgress",
                organizationPartyId,
                ownerPartyId: organizationPartyId
            })
            const on = (partyId, roleTypeId) =>
                call("create#mantle.work.effort.WorkEffortParty", {workEffortId, partyId, roleTypeId, fromDate: at(1, 0)})
            on(managerPartyId, "ProjectManager")
            on(lena, "Worker")
            return workEffortId
        }
        const approvers = () =>
            Array.from(
                call(`${TS}.get#TimesheetApprovers`, {partyId: lena, fromDate: at(8, 0), thruDate: at(15, 0)}).approverPartyIds || []
            )
        project(other, omar)
        const lent = approvers()
        project(own, pia)
        return {lent, both: approvers(), lars, pia}
    },
    then({lent, both, lars, pia}) {
        lent == [lars]
        both == [pia]
    }
})
