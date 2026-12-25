// Who may see and change another person's time and a project's money through Mantle (mr-marble plan/MR-Upgrade.md §6.1 and
// §6.14): check#Money, check#RateAccess and create#ProjectInvoice moved here from IronStone; another person's timer is read and
// stopped by a timesheet approver of their organization (get#TimerAccess), who also clocks them in and records their time; the
// line policy, the rates and the timesheets of an entry. New spec, no Groovy original.
// Run: ./moq test mr-mantle --spec WorkTimeAccess
const effectiveTime = Date.now()
const {errorOf, as, errorOfAs, accessProject} = ec.resource.script("component://mr-mantle/test/work/WorkAccessSpecLib.js")
let users, parties
const made = {}

spec({
    stepwise: true,
    setupSpec() {
        login("john.doe")
        ec.user.setEffectiveTime(effectiveTime)
        ec.artifactExecution.disableAuthz()
        ;({users, parties} = accessProject("WTT"))
        call("mantle.work.WorkEffortServices.replace#WorkEffortParty", {
            workEffortId: "WTTWG",
            roleTypeId: "ProjectManager",
            newPartyId: parties.Nate
        })
    },
    setup() {
        ec.artifactExecution.disableAuthz()
    },
    cleanup() {
        ec.artifactExecution.enableAuthz()
        login("john.doe")
    }
})

feature(
    "another person's timer: a timesheet approver of their organization stops it; a colleague without it and another organization's approver are refused",
    {
        when() {
            const timeEntryId = as(
                "wtt.mia",
                () => call("mantle.work.TimesheetServices.start#Timer", {workEffortId: "WTTWG-1"}).timeEntryId
            )
            const canAct = first =>
                as(
                    `wtt.${first.toLowerCase()}`,
                    () => call("mantle.work.TimesheetServices.get#TimerAccess", {partyId: parties.Mia}).canAct
                )
            const read = first =>
                as(
                    `wtt.${first.toLowerCase()}`,
                    () => call("mantle.work.TimesheetServices.get#Timer", {partyId: parties.Mia}).timer
                )
            const pat = errorOfAs("wtt.pat", "mantle.work.TimesheetServices.stop#Timer", {timeEntryId})
            const olga = errorOfAs("wtt.olga", "mantle.work.TimesheetServices.stop#Timer", {timeEntryId})
            const patRead = read("Pat"),
                nateRead = read("Nate")
            // Quinn holds TIMESHEET_APPROVE, approves no week of Mia's: only under the policy any (SEC-BOS-97)
            const quinnProject = canAct("Quinn")
            call("mantle.work.ProjectPolicyServices.store#ProjectSetting", {
                organizationPartyId: "WTT_ORG",
                settingTypeId: "ProjTimesheetPolicy",
                setting: {ap: "any"}
            })
            const quinnAny = canAct("Quinn")
            const nate = errorOfAs("wtt.nate", "mantle.work.TimesheetServices.stop#Timer", {timeEntryId})
            const entry = ec.entity.find("mantle.work.time.TimeEntry").condition("timeEntryId", timeEntryId).one()
            return {
                timeEntryId,
                quinnProject,
                quinnAny,
                nateCan: canAct("Nate"),
                patCan: canAct("Pat"),
                olgaCan: canAct("Olga"),
                pat,
                olga,
                patRead,
                nateRead,
                nate,
                entry
            }
        },
        then({timeEntryId, quinnProject, quinnAny, nateCan, patCan, olgaCan, pat, olga, patRead, nateRead, nate, entry}) {
            timeEntryId != null
            quinnProject == false
            quinnAny == true
            nateCan == true
            patCan == false
            olgaCan == false
            pat.includes("That timer is not yours")
            olga.includes("That timer is not yours")
            patRead == null
            nateRead.timeEntryId == timeEntryId
            nate == null
            // stopped within a minute of its start: discarded
            entry == null
        }
    }
)

feature(
    "a project's money: check#Money and check#RateAccess for a holder of TIME_ENTRY_RATE; create#ProjectInvoice refused to one without it",
    {
        when() {
            const money = first =>
                as(
                    `wtt.${first.toLowerCase()}`,
                    () => call("mantle.work.ProjectBillingServices.check#Money", {need: "none"}).managesMoney
                )
            const rates = as("wtt.nate", () => call("mantle.work.ProjectBillingServices.check#RateAccess", {need: "none"}))
            const patRates = errorOfAs("wtt.pat", "mantle.work.ProjectBillingServices.check#RateAccess", {})
            const patInvoice = errorOfAs("wtt.mia", "mantle.work.ProjectBillingServices.create#ProjectInvoice", {
                workEffortId: "WTTWG"
            })
            const nateInvoice = errorOfAs("wtt.nate", "mantle.work.ProjectBillingServices.create#ProjectInvoice", {
                workEffortId: "WTTWG"
            })
            return {nate: money("Nate"), pat: money("Pat"), rates, patRates, patInvoice, nateInvoice}
        },
        then({nate, pat, rates, patRates, patInvoice, nateInvoice}) {
            nate == true
            pat == false
            rates.client == true
            rates.worker == true
            patRates.includes("Rates are for those who manage money or payroll")
            patInvoice.includes("Only those who manage money see billing")
            // past the money and project checks: nothing to bill
            nateInvoice.includes("The project has no billable time to invoice")
        }
    }
)

feature(
    "another person's time: clocked in or recorded by a timesheet approver of their organization; a colleague without it and another organization's approver are refused",
    {
        when() {
            const CLOCK = "mantle.work.TimeServices.create#TimeEntryClockIn",
                STORE = "mantle.work.TimeServices.store#TimeEntry"
            const past = effectiveTime - 2 * 3600000
            const forMia = {partyId: parties.Mia, workEffortId: "WTTWG-1", fromDate: past, hours: 1}
            const miaEntries = () =>
                ec.entity.find("mantle.work.time.TimeEntry").condition("partyId", parties.Mia).useCache(false).count()
            const patClock = errorOfAs("wtt.pat", CLOCK, {partyId: parties.Mia, workEffortId: "WTTWG-1"})
            const olgaClock = errorOfAs("wtt.olga", CLOCK, {partyId: parties.Mia, workEffortId: "WTTWG-1"})
            const patStore = errorOfAs("wtt.pat", STORE, forMia)
            const olgaStore = errorOfAs("wtt.olga", STORE, forMia)
            // and through Mantle's own time services a person calls (a Marble form, REST)
            const patTaskTime = errorOfAs("wtt.pat", "mantle.work.TaskServices.add#TaskTime", forMia)
            const patPartyTime = errorOfAs("wtt.pat", "mantle.work.TimeServices.store#WorkEffortPartyTime", forMia)
            const refusedEntries = miaEntries()
            const nateStore = as("wtt.nate", () => call(STORE, forMia).timeEntryId)
            // Mia's entry is not changed by Pat, nor Pat's own moved onto Mia
            const patChange = errorOfAs("wtt.pat", STORE, {timeEntryId: nateStore, hours: 2})
            const patOwn = as("wtt.pat", () => call(STORE, {fromDate: past, hours: 1}).timeEntryId)
            const patMove = errorOfAs("wtt.pat", STORE, {timeEntryId: patOwn, partyId: parties.Mia})
            const patDelete = errorOfAs("wtt.pat", "mantle.work.TimeServices.delete#TimeEntry", {timeEntryId: nateStore})
            const nateClock = as("wtt.nate", () => call(CLOCK, {partyId: parties.Mia}).timeEntryId)
            const entry = id => ec.entity.find("mantle.work.time.TimeEntry").condition("timeEntryId", id).useCache(false).one()
            made.miaClock = nateClock
            return {
                patTaskTime,
                patPartyTime,
                patClock,
                olgaClock,
                patStore,
                olgaStore,
                refusedEntries,
                patChange,
                patMove,
                patDelete,
                nateStore: entry(nateStore),
                patOwn: entry(patOwn),
                nateClock: entry(nateClock)
            }
        },
        then({
            patTaskTime,
            patPartyTime,
            patClock,
            olgaClock,
            patStore,
            olgaStore,
            refusedEntries,
            patChange,
            patMove,
            patDelete,
            nateStore,
            patOwn,
            nateClock
        }) {
            patTaskTime.includes("PERMISSION_DENIED")
            patPartyTime.includes("PERMISSION_DENIED")
            patClock.includes("PERMISSION_DENIED")
            olgaClock.includes("PERMISSION_DENIED")
            patStore.includes("PERMISSION_DENIED")
            olgaStore.includes("PERMISSION_DENIED")
            refusedEntries == 0
            patChange.includes("PERMISSION_DENIED")
            patMove.includes("PERMISSION_DENIED")
            patDelete.includes("PERMISSION_DENIED")
            nateStore.partyId == parties.Mia
            Number(String(nateStore.hours)) == 1
            patOwn.partyId == parties.Pat
            nateClock.partyId == parties.Mia
            nateClock.thruDate == null
        }
    }
)

feature("one running time entry a person: a second clock-in is refused naming the running one; the badge scan closes it first", {
    when() {
        const CLOCK = "mantle.work.TimeServices.create#TimeEntryClockIn"
        const open = () =>
            Array.from(
                ec.entity
                    .find("mantle.work.time.TimeEntry")
                    .condition("partyId", parties.Mia)
                    .condition("thruDate", "is-null", null)
                    .condition("fromDate", "is-not-null", null)
                    .useCache(false)
                    .list()
            ).map(row => row.timeEntryId)
        const mia = errorOfAs("wtt.mia", CLOCK, {workEffortId: "WTTWG-2"})
        const nate = errorOfAs("wtt.nate", CLOCK, {partyId: parties.Mia})
        const afterRefused = open()
        call("create#mantle.party.PartyBadge", {
            partyBadgeId: "WTT_BADGE_MIA",
            partyId: parties.Mia,
            organizationPartyId: "WTT_ORG",
            fromDate: 0
        })
        const scan = call("mantle.party.PartyServices.scan#PartyBadge", {
            scanValue: "WTT_BADGE_MIA",
            scanPurposeEnumId: "PbspClockIn"
        })
        const afterScan = open()
        // a badge clock by a person: one who may record its person's time, on work that person is on or sees
        const SCAN = "mantle.party.PartyServices.scan#PartyBadge"
        call("create#moqui.security.ArtifactGroupMember", {
            artifactGroupId: "WTT_SERVICES",
            artifactName: SCAN,
            artifactTypeEnumId: "AT_SERVICE",
            inheritAuthz: "Y"
        })
        call("mantle.work.ProjectServices.create#Project", {
            workEffortId: "WTTOTHER",
            workEffortName: "Time access of the other",
            visibilityEnumId: "WevWorkGroup",
            ownerPartyId: "WTT_ORG2",
            statusId: "WeInProgress"
        })
        const clock = {scanValue: "WTT_BADGE_MIA", scanPurposeEnumId: "PbspClockIn"}
        const badge = {
            pat: errorOfAs("wtt.pat", SCAN, clock),
            otherWork: errorOf(SCAN, {...clock, workEffortId: "WTTOTHER"}),
            kept: open(),
            nate: as("wtt.nate", () => call(SCAN, {...clock, workEffortId: "WTTWG-2"}).timeEntryId)
        }
        return {mia, nate, afterRefused, scan, afterScan, badge, last: open()}
    },
    then({mia, nate, afterRefused, scan, afterScan, badge, last}) {
        badge.pat.includes("PERMISSION_DENIED")
        badge.otherWork.includes("RECORD_UNAVAILABLE")
        badge.kept == [scan.timeEntryId]
        badge.nate != null && last == [badge.nate]
        mia.includes("TIMER_RUNNING") && mia.includes(made.miaClock)
        nate.includes("TIMER_RUNNING")
        afterRefused == [made.miaClock]
        scan.closedTimeEntryId == made.miaClock
        afterScan == [scan.timeEntryId]
    }
})

feature("a paid break's child entry and a deletion with its child entries ask whose each entry is", {
    when() {
        const STORE = "mantle.work.TimeServices.store#TimeEntry"
        const past = effectiveTime - 6 * 3600000
        const entry = id => ec.entity.find("mantle.work.time.TimeEntry").condition("timeEntryId", id).useCache(false).one()
        const miaEntry = () => call(STORE, {partyId: parties.Mia, workEffortId: "WTTWG-1", fromDate: past, hours: 1}).timeEntryId
        // Mia's entry named as the child of Pat's own paid break, on a task of a project every user sees
        const target = miaEntry()
        call("mantle.work.ProjectServices.create#Project", {
            workEffortId: "WTTGEN",
            workEffortName: "Time access for everyone",
            visibilityEnumId: "WevGeneral",
            ownerPartyId: "WTT_ORG",
            statusId: "WeInProgress"
        })
        const openTask = call("mantle.work.TaskServices.create#Task", {rootWorkEffortId: "WTTGEN", workEffortName: "Open task"}).workEffortId
        const adopt = errorOfAs("wtt.pat", "mantle.work.TimeServices.store#WorkEffortPartyTime", {
            workEffortId: openTask,
            partyId: parties.Pat,
            fromDate: past,
            hours: 1,
            paidBreakHours: 1,
            childTimeEntryId: target
        })
        // Mia's entry under Pat's own, deleted with its child entries
        const patEntry = as("wtt.pat", () => call(STORE, {fromDate: past, hours: 1}).timeEntryId)
        const child = miaEntry()
        call("update#mantle.work.time.TimeEntry", {timeEntryId: child, parentEntryId: patEntry})
        const cascade = errorOfAs("wtt.pat", "mantle.work.TimeServices.delete#TimeEntry", {
            timeEntryId: patEntry,
            deleteChildTimeEntries: true
        })
        return {adopt, adopted: entry(target), cascade, child: entry(child), patEntry: entry(patEntry)}
    },
    then({adopt, adopted, cascade, child, patEntry}) {
        adopt.includes("PERMISSION_DENIED")
        adopted.partyId == parties.Mia
        adopted.parentEntryId == null
        cascade.includes("PERMISSION_DENIED")
        child.partyId == parties.Mia
        patEntry != null
    }
})

feature(
    "under the line policy a manager of the entry's project changes it, a holder of TIME_ENTRY_RATE of the person's organization its rate alone; one who is neither is refused",
    {
        when() {
            const STORE = "mantle.work.TimeServices.store#TimeEntry"
            const past = effectiveTime - 8 * 3600000
            call("mantle.work.ProjectPolicyServices.store#ProjectSetting", {
                organizationPartyId: "WTT_ORG",
                settingTypeId: "ProjTimesheetPolicy",
                setting: {ap: "line"}
            })
            // Quinn is Mia's line manager, so Nate, who manages the project, approves none of her weeks
            call("create#mantle.party.PartyRelationship", {
                relationshipTypeEnumId: "PrtManager",
                fromPartyId: parties.Quinn,
                toPartyId: parties.Mia,
                fromDate: 0
            })
            const timeEntryId = call(STORE, {partyId: parties.Mia, workEffortId: "WTTWG-1", fromDate: past, hours: 1}).timeEntryId
            const nateApproves = as(
                "wtt.nate",
                () => call("mantle.work.TimesheetServices.get#TimesheetAccess", {partyId: parties.Mia}).isApprover
            )
            const nate = errorOfAs("wtt.nate", STORE, {timeEntryId, hours: 2})
            const patHours = errorOfAs("wtt.pat", STORE, {timeEntryId, hours: 3})
            const patRateWithout = errorOfAs("wtt.pat", STORE, {timeEntryId, rateTypeEnumId: "RatpNoCharge"})
            call("create#moqui.security.UserGroup", {userGroupId: "WTT_RATES", description: "Spec rate keepers"})
            call("create#moqui.security.UserGroupPermission", {
                userGroupId: "WTT_RATES",
                userPermissionId: "TIME_ENTRY_RATE",
                fromDate: 0
            })
            const {userGroupMemberId} = call("create#moqui.security.UserGroupMember", {
                userGroupId: "WTT_RATES",
                userId: users.Pat,
                fromDate: 0
            })
            const patRate = errorOfAs("wtt.pat", STORE, {timeEntryId, rateTypeEnumId: "RatpNoCharge"})
            const patRateAndHours = errorOfAs("wtt.pat", STORE, {timeEntryId, rateTypeEnumId: "RatpStandard", hours: 3})
            call("delete#moqui.security.UserGroupMember", {userGroupMemberId})
            const olgaRate = errorOfAs("wtt.olga", STORE, {timeEntryId, rateTypeEnumId: "RatpStandard"})
            const quinn = errorOfAs("wtt.quinn", STORE, {
                timeEntryId,
                rateTypeEnumId: "RatpNoCharge",
                comments: "Seen by the line manager"
            })
            const entry = ec.entity.find("mantle.work.time.TimeEntry").condition("timeEntryId", timeEntryId).useCache(false).one()
            return {nateApproves, nate, patHours, patRateWithout, patRate, patRateAndHours, olgaRate, quinn, entry}
        },
        then({nateApproves, nate, patHours, patRateWithout, patRate, patRateAndHours, olgaRate, quinn, entry}) {
            nateApproves == false
            nate == null
            patHours.includes("PERMISSION_DENIED")
            patRateWithout.includes("PERMISSION_DENIED")
            patRate == null
            patRateAndHours.includes("PERMISSION_DENIED")
            olgaRate.includes("PERMISSION_DENIED")
            quinn == null
            Number(String(entry.hours)) == 2
            entry.rateTypeEnumId == "RatpNoCharge"
            entry.comments == "Seen by the line manager"
        }
    }
)

feature(
    "a project's manager records only the time of the project's people; a rate change carries nothing else; an edit naming no rate type keeps it",
    {
        when() {
            const STORE = "mantle.work.TimeServices.store#TimeEntry",
                CLOCK = "mantle.work.TimeServices.create#TimeEntryClockIn"
            const past = effectiveTime - 10 * 3600000
            const entry = id => ec.entity.find("mantle.work.time.TimeEntry").condition("timeEntryId", id).useCache(false).one()
            const countOf = partyId =>
                ec.entity.find("mantle.work.time.TimeEntry").condition("partyId", partyId).useCache(false).count()
            const before = {olga: countOf(parties.Olga), pat: countOf(parties.Pat)}
            // Nate manages the project: Mia is on it, Pat (his organization) and Olga (another) are not
            const nateForOlga = errorOfAs("wtt.nate", STORE, {
                partyId: parties.Olga,
                workEffortId: "WTTWG-1",
                fromDate: past,
                hours: 8
            })
            const nateForPat = errorOfAs("wtt.nate", STORE, {
                partyId: parties.Pat,
                workEffortId: "WTTWG-1",
                fromDate: past,
                hours: 8
            })
            const nateClocksPat = errorOfAs("wtt.nate", CLOCK, {partyId: parties.Pat, workEffortId: "WTTWG-1"})
            const nateForMia = as(
                "wtt.nate",
                () =>
                    call(STORE, {
                        partyId: parties.Mia,
                        workEffortId: "WTTWG-1",
                        fromDate: past,
                        hours: 1,
                        rateTypeEnumId: "RatpNoCharge"
                    }).timeEntryId
            )
            // a holder of TIME_ENTRY_RATE: the rate with another timesheet or the task's hours is no change of the rate alone; an
            // entry's invoice is the billing's to set, so one named here is not taken
            const patSheet = ec.entity
                .find("mantle.work.time.TimeEntry")
                .condition("partyId", parties.Pat)
                .condition("timesheetId", "is-not-null", null)
                .useCache(false)
                .list()[0].timesheetId
            const {userGroupMemberId} = call("create#moqui.security.UserGroupMember", {
                userGroupId: "WTT_RATES",
                userId: users.Pat,
                fromDate: 0
            })
            const rateAndInvoice = errorOfAs("wtt.pat", STORE, {
                timeEntryId: nateForMia,
                rateTypeEnumId: "RatpNoCharge",
                invoiceId: "WTT_NO_INVOICE"
            })
            const rateAndSheet = errorOfAs("wtt.pat", STORE, {
                timeEntryId: nateForMia,
                rateTypeEnumId: "RatpNoCharge",
                timesheetId: patSheet
            })
            const rateAndTask = errorOfAs("wtt.pat", STORE, {
                timeEntryId: nateForMia,
                rateTypeEnumId: "RatpNoCharge",
                remainingWorkTime: 1
            })
            call("delete#moqui.security.UserGroupMember", {userGroupMemberId})
            // the manager moves it and the line manager comments: neither names the rate type, which stays no charge
            const moved = errorOfAs("wtt.nate", STORE, {timeEntryId: nateForMia, workEffortId: "WTTWG-2"})
            const commented = errorOfAs("wtt.quinn", STORE, {timeEntryId: nateForMia, comments: "Moved to the timer bar"})
            const after = {olga: countOf(parties.Olga), pat: countOf(parties.Pat)}
            return {
                nateForOlga,
                nateForPat,
                nateClocksPat,
                rateAndInvoice,
                rateAndSheet,
                rateAndTask,
                moved,
                commented,
                before,
                after,
                miaEntry: entry(nateForMia),
                patSheet
            }
        },
        then({
            nateForOlga,
            nateForPat,
            nateClocksPat,
            rateAndInvoice,
            rateAndSheet,
            rateAndTask,
            moved,
            commented,
            before,
            after,
            miaEntry,
            patSheet
        }) {
            nateForOlga.includes("PERMISSION_DENIED")
            nateForPat.includes("PERMISSION_DENIED")
            nateClocksPat.includes("PERMISSION_DENIED")
            after.olga == before.olga && after.pat == before.pat
            rateAndInvoice == null
            rateAndSheet.includes("PERMISSION_DENIED")
            rateAndTask.includes("PERMISSION_DENIED")
            miaEntry.invoiceId == null
            miaEntry.timesheetId != patSheet
            moved == null
            commented == null
            miaEntry.workEffortId == "WTTWG-2"
            miaEntry.rateTypeEnumId == "RatpNoCharge"
        }
    }
)

feature("an entry goes only on its own person's timesheet: one who may record the time is refused another person's", {
    when() {
        const STORE = "mantle.work.TimeServices.store#TimeEntry"
        const past = effectiveTime - 12 * 3600000
        const sheetOf = partyId =>
            ec.entity
                .find("mantle.work.time.TimeEntry")
                .condition("partyId", partyId)
                .condition("timesheetId", "is-not-null", null)
                .useCache(false)
                .list()[0].timesheetId
        const patSheet = sheetOf(parties.Pat),
            miaSheet = sheetOf(parties.Mia)
        const nateNew = errorOfAs("wtt.nate", STORE, {
            partyId: parties.Mia,
            workEffortId: "WTTWG-1",
            fromDate: past,
            hours: 1,
            timesheetId: patSheet
        })
        const miaOwn = as("wtt.mia", () => call(STORE, {workEffortId: "WTTWG-1", fromDate: past, hours: 1}).timeEntryId)
        const miaMove = errorOfAs("wtt.mia", STORE, {timeEntryId: miaOwn, timesheetId: patSheet})
        const miaKeeps = errorOfAs("wtt.mia", STORE, {timeEntryId: miaOwn, timesheetId: miaSheet, comments: "On my own week"})
        const onPat = ec.entity
            .find("mantle.work.time.TimeEntry")
            .condition("partyId", parties.Mia)
            .condition("timesheetId", patSheet)
            .useCache(false)
            .count()
        return {nateNew, miaMove, miaKeeps, onPat}
    },
    then({nateNew, miaMove, miaKeeps, onPat}) {
        nateNew.includes("TIMESHEET_OTHER_PERSON")
        miaMove.includes("TIMESHEET_OTHER_PERSON")
        miaKeeps == null
        onPat == 0
    }
})

feature(
    "money is never a client's: a user holding TIME_ENTRY_RATE and PROJECT_CLIENT sees no money in Mantle's reads (check#Money), one holding the rate alone does",
    {
        when() {
            call("create#moqui.security.UserGroup", {userGroupId: "WTT_CLIENTS", description: "Spec client contacts"})
            call("create#moqui.security.UserGroupPermission", {
                userGroupId: "WTT_CLIENTS",
                userPermissionId: "PROJECT_CLIENT",
                fromDate: 0
            })
            const {userGroupMemberId} = call("create#moqui.security.UserGroupMember", {
                userGroupId: "WTT_CLIENTS",
                userId: users.Quinn,
                fromDate: 0
            })
            const reads = first =>
                as(`wtt.${first.toLowerCase()}`, () => ({
                    money: !!call("mantle.work.ProjectBillingServices.check#Money", {need: "none"}).managesMoney,
                    report: !!call("mantle.work.ProjectReportServices.get#ReportScope", {}).moneyShown,
                    rates: !!call("mantle.work.TimeServices.find#TimeEntries", {withRates: true, pageSize: 1}).ratesShown,
                    summary: errorOf("mantle.work.ProjectServices.get#ProjectMoneySummary", {workEffortId: "WTTWG"})
                }))
            const quinn = reads("Quinn"),
                nate = reads("Nate")
            call("delete#moqui.security.UserGroupMember", {userGroupMemberId})
            return {quinn, nate}
        },
        then({quinn, nate}) {
            quinn.money == false
            quinn.report == false
            quinn.rates == false
            String(quinn.summary).includes("manage money")
            nate.money == true
            nate.report == true
            nate.rates == true
            !String(nate.summary).includes("manage money")
        }
    }
)

feature("time entries' rates are found again for a person or a work item, by one who manages money and keeps their rates", {
    when() {
        const ENTRIES = "mantle.work.TimeServices.resetAndGet#TimeEntryRates",
            PROJECT = "mantle.work.TimeServices.resetAndGet#ProjectTimeEntryRates"
        const mia = {partyId: parties.Mia, workEffortId: "WTTWG-1"}
        const reset = (first, name, params) => errorOfAs(`wtt.${first}`, name, params)
        return {
            entries: reset("nate", ENTRIES, mia),
            project: reset("nate", PROJECT, {rootWorkEffortId: "WTTWG"}),
            unlimited: reset("nate", ENTRIES, {}),
            member: reset("mia", ENTRIES, mia),
            otherEntries: reset("olga", ENTRIES, mia),
            otherProject: reset("olga", PROJECT, {rootWorkEffortId: "WTTWG"})
        }
    },
    then({entries, project, unlimited, member, otherEntries, otherProject}) {
        entries == null
        project == null
        unlimited.includes("Choose a person or a work item")
        member.includes("manage money")
        otherEntries.includes("PERMISSION_DENIED")
        otherProject != null
    }
})

feature("a person's time goes on work they see: their project's, an open project's, their own task or none", {
    when() {
        const STORE = "mantle.work.TimeServices.store#TimeEntry"
        const at = hours => effectiveTime - hours * 3600000
        const open = call("mantle.work.TaskServices.create#Task", {rootWorkEffortId: "WTTGEN", workEffortName: "For everyone"}).workEffortId
        const own = call("mantle.work.TaskServices.create#Task", {workEffortName: "Pat's own work", ownerPartyId: parties.Pat}).workEffortId
        return {
            onOpen: errorOfAs("wtt.pat", STORE, {workEffortId: open, fromDate: at(30), hours: 1}),
            onOwn: errorOfAs("wtt.pat", "mantle.work.TaskServices.add#TaskTime", {workEffortId: own, fromDate: at(29), hours: 1}),
            onNone: errorOfAs("wtt.pat", STORE, {fromDate: at(28), hours: 1}),
            member: errorOfAs("wtt.mia", STORE, {workEffortId: "WTTWG-1", fromDate: at(30), hours: 1}),
            outside: errorOfAs("wtt.pat", STORE, {workEffortId: "WTTWG-1", fromDate: at(27), hours: 1})
        }
    },
    then({onOpen, onOwn, onNone, member, outside}) {
        onOpen == null
        onOwn == null
        onNone == null
        member == null
        outside.includes("Work item WTTWG-1 is not available")
    }
})

feature("the work of a bulk time entry is stored by its organizer, and in a project by one who manages it", {
    when() {
        const STORE = "mantle.work.TimeServices.store#TimeEntryWorkEffort"
        const bulk = {actualStartDate: effectiveTime - 40 * 3600000, clientPartyId: "WTT_ORG"}
        const row = id => ec.entity.find("mantle.work.effort.WorkEffort").condition("workEffortId", id).one()
        const mia = as("wtt.mia", () => {
            const {workEffortId} = call(STORE, {...bulk, workEffortName: "Mia's shift", actualWorkDuration: 6})
            call(STORE, {...bulk, workEffortId, actualWorkDuration: 7})
            return workEffortId
        })
        const nate = as("wtt.nate", () =>
            call(STORE, {...bulk, workEffortName: "Crew shift", actualWorkDuration: 5, rootWorkEffortId: "WTTWG"})
        ).workEffortId
        return {own: row(mia), crew: row(nate)}
    },
    then({own, crew}) {
        own.ownerPartyId == parties.Mia
        String(own.actualWorkDuration) == "7"
        crew.rootWorkEffortId == "WTTWG"
        crew.organizationPartyId == "WTT_ORG"
    }
})

feature("time that names no person is changed and deleted by one who manages its project", {
    when() {
        const entry = () => ec.entity.find("mantle.work.time.TimeEntry").condition("timeEntryId", "WTT_CREW").one()
        call("create#mantle.work.time.TimeEntry", {
            timeEntryId: "WTT_CREW",
            workEffortId: "WTTWG-1",
            fromDate: effectiveTime - 6 * 3600000,
            thruDate: effectiveTime - 4 * 3600000,
            hours: 2
        })
        const TIME = "mantle.work.TimeServices."
        const changed = errorOfAs("wtt.nate", TIME + "store#TimeEntry", {timeEntryId: "WTT_CREW", comments: "Crew of three"})
        const comments = entry().comments
        const deleted = errorOfAs("wtt.nate", TIME + "delete#TimeEntry", {timeEntryId: "WTT_CREW"})
        return {changed, comments, deleted, left: entry()}
    },
    then({changed, comments, deleted, left}) {
        changed == null
        comments == "Crew of three"
        deleted == null
        left == null
    }
})
