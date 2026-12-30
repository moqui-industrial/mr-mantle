// Business time (impl-customer-service P4, F13, F65; mantle.work.CalendarServices get#BusinessTimeDue, get#BusinessTimeElapsed,
// store#WorkingHours, get#WorkingHours; BusinessTime.js): a team's working hours on its schedule calendar, stored by its
// manager and refused to someone else; minutes due across a weekend and the organization's holiday (an all-day WepHoliday it
// owns), to the minute in the schedule's zone and across the daylight saving changes; elapsed minutes less a pause; around
// the clock with no hours; and hours changed from a date leaving the days before as they were. Standalone: spec-local
// parties and users, the clock pinned to Friday 6 Nov 2026 16:30 in Chicago. Run: ./moq test mr-mantle --spec BusinessTime
const prefix = "BTS"
const org = prefix + "_ORG",
    otherOrg = prefix + "_OTHER_ORG",
    team = prefix + "_TEAM",
    zone = "America/Chicago",
    since = "2000-01-01T00:00:00Z"
const C = "mantle.work.CalendarServices."
// Chicago is UTC-6 in November: a wall time there as a Date (summer time, UTC-5, with daylight)
const chicago = (day, clock, offset = "-06:00") => new Date(Date.parse(day + "T" + clock + ":00" + offset))
const daylight = (day, clock) => chicago(day, clock, "-05:00")
const friday = chicago("2026-11-06", "16:30")
// a timestamp a service answers as epoch millis
const at = value => (value == null ? null : /^-?\d+$/.test(String(value)) ? Number(value) : Date.parse(String(value)))
const state = {}

function run(username, service, parameters) {
    login(username)
    ec.message.pushErrors()
    try {
        const out = ec.service.sync().name(service).parameters(parameters).requireNewTransaction(true).call() || {}
        return Object.assign({}, out, {error: ec.message.hasError() ? ec.message.getErrorsString() : ""})
    } catch (error) {
        return {error: String(error.message || error)}
    } finally {
        ec.message.clearErrors()
        ec.message.popErrors()
        login("john.doe")
    }
}
const code = out => (/([A-Z][A-Z0-9_]+):/.exec(out.error || "") || [])[1] || (out.error ? "ERROR" : "")
function person(id, managesTeam) {
    call("create#mantle.party.Party", {partyId: id, partyTypeEnumId: "PtyPerson"})
    call("create#mantle.party.Person", {partyId: id, firstName: "Hours", lastName: id})
    if (managesTeam)
        call("create#mantle.party.PartyRelationship", {
            relationshipTypeEnumId: "PrtMember",
            fromPartyId: id,
            fromRoleTypeId: "Manager",
            toPartyId: team,
            fromDate: since
        })
    call("create#moqui.security.UserAccount", {
        userId: id,
        username: id,
        partyId: id,
        currentPassword: "16ac58bbfa332c1c55bd98b53e60720bfa90d394",
        passwordHashType: "SHA",
        timeZone: zone
    })
    return id
}
const due = (minutes, startDate = friday, organizationPartyId = org) =>
    call(C + "get#BusinessTimeDue", {partyId: team, organizationPartyId, startDate, minutes})

spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        for (const [partyId, name, owner] of [
            [org, "Hours Spec Org", "_NA_"],
            [otherOrg, "Hours Spec Other Org", "_NA_"],
            [team, "Hours Spec Team", org]
        ]) {
            call("create#mantle.party.Party", {partyId, partyTypeEnumId: "PtyOrganization", ownerPartyId: owner})
            call("create#mantle.party.Organization", {partyId, organizationName: name})
        }
        call("create#mantle.party.PartyRole", {partyId: org, roleTypeId: "OrgInternal"})
        // the Monday after is the organization's holiday
        call("create#mantle.work.effort.WorkEffort", {
            workEffortTypeEnumId: "WetEvent",
            purposeEnumId: "WepHoliday",
            workEffortName: "Spec holiday",
            ownerPartyId: org,
            allDayStart: "2026-11-09"
        })
        state.manager = person(prefix + "_MANAGER", true)
        state.outsider = person(prefix + "_OUTSIDER", false)
        ec.user.setEffectiveTime(friday.getTime())
    },
    setup() {
        ec.artifactExecution.disableAuthz()
    },
    cleanup() {
        ec.artifactExecution.enableAuthz()
        login("john.doe")
    }
})

feature("a team's manager stores its working hours on its schedule calendar; someone else is refused", {
    when() {
        const hours = {partyId: team, workDays: "1,2,3,4,5", workStart: "09:00", workEnd: "17:00", timeZone: zone}
        const refused = run(state.outsider, C + "store#WorkingHours", hours)
        const stored = run(state.manager, C + "store#WorkingHours", hours)
        state.calendarId = stored.calendarId
        return {
            refused,
            stored,
            read: call(C + "get#WorkingHours", {partyId: team}),
            backwards: run(state.manager, C + "store#WorkingHours", Object.assign({}, hours, {workStart: "18:00"}))
        }
    },
    then({refused, stored, read, backwards}) {
        code(refused) == "PERMISSION_DENIED"
        stored.error == ""
        stored.calendarId != null
        read.text == "Mon-Fri 09:00-17:00 (America/Chicago)"
        code(backwards) == "HOURS_INVALID"
    }
})

feature("business minutes skip the weekend and the organization's holiday, to the minute in the schedule's zone", {
    when() {
        return {
            // Friday 16:30-17:00, then Tuesday from 9:00 (Monday is the holiday)
            tuesday: due(240),
            // another organization has no holiday: Monday
            monday: due(240, friday, otherOrg),
            elapsed: call(C + "get#BusinessTimeElapsed", {
                partyId: team,
                organizationPartyId: org,
                fromDate: friday,
                thruDate: chicago("2026-11-10", "12:30")
            }),
            paused: call(C + "get#BusinessTimeElapsed", {
                partyId: team,
                organizationPartyId: org,
                fromDate: friday,
                thruDate: chicago("2026-11-10", "12:30"),
                pauseList: [{fromDate: chicago("2026-11-10", "09:00"), thruDate: chicago("2026-11-10", "10:00")}]
            }),
            clock: call(C + "get#BusinessTimeDue", {organizationPartyId: org, startDate: friday, minutes: 240}),
            // across the daylight saving changes the hours keep their wall time: Friday 30 Oct 16:30 (summer time) to Monday
            // 2 Nov 12:30 (standard), and Friday 12 Mar 2027 16:30 (standard) to Monday 15 Mar 12:30 (summer)
            fallBack: due(240, daylight("2026-10-30", "16:30")),
            fallElapsed: call(C + "get#BusinessTimeElapsed", {
                partyId: team,
                organizationPartyId: org,
                fromDate: daylight("2026-10-30", "16:30"),
                thruDate: chicago("2026-11-02", "12:30")
            }),
            springForward: due(240, chicago("2027-03-12", "16:30"))
        }
    },
    then({tuesday, monday, elapsed, paused, clock, fallBack, fallElapsed, springForward}) {
        tuesday.configured == true
        at(tuesday.dueDate) == chicago("2026-11-10", "12:30").getTime()
        at(monday.dueDate) == chicago("2026-11-09", "12:30").getTime()
        elapsed.minutes == 240
        paused.minutes == 180
        // no schedule: around the clock
        clock.configured == false
        at(clock.dueDate) == chicago("2026-11-06", "20:30").getTime()
        at(fallBack.dueDate) == chicago("2026-11-02", "12:30").getTime()
        fallElapsed.minutes == 240
        at(springForward.dueDate) == daylight("2027-03-15", "12:30").getTime()
    }
})

feature("hours changed from a date leave the days before as they were", {
    when() {
        const changed = run(state.manager, C + "store#WorkingHours", {
            partyId: team,
            workDays: [1, 2, 3, 4, 5],
            workStart: "10:00",
            workEnd: "16:00",
            fromDate: chicago("2026-11-16", "00:00")
        })
        return {
            changed,
            // Thursday the 12th keeps 9:00-17:00
            thursday: call(C + "get#BusinessTimeElapsed", {
                partyId: team,
                organizationPartyId: org,
                fromDate: chicago("2026-11-12", "00:00"),
                thruDate: chicago("2026-11-13", "00:00")
            }),
            // from Friday the 13th 16:30: half an hour that day, then Monday the 16th from 10:00
            later: due(60, chicago("2026-11-13", "16:30")),
            now: call(C + "get#WorkingHours", {partyId: team})
        }
    },
    then({changed, thursday, later, now}) {
        changed.error == ""
        changed.calendarId == state.calendarId
        thursday.minutes == 480
        at(later.dueDate) == chicago("2026-11-16", "10:30").getTime()
        now.workStart == "09:00"
    }
})

feature(
    "a support calendar that names a People holiday calendar stops on its holiday, as every reader of that day does; one that names none runs as before (Big-Reviews1 3.8)",
    {
        when() {
            // People's holiday calendar of the organization, with Thursday 26 Nov 2026 and Monday 9 Nov (the organization's own
            // holiday too, whose name comes first), and another organization's calendar
            const holidays = prefix + "_HOLIDAYS",
                foreignHolidays = prefix + "_OTHER_HOLIDAYS"
            for (const [workEffortCategoryId, ownerPartyId] of [
                [holidays, org],
                [foreignHolidays, otherOrg]
            ])
                call("create#mantle.work.effort.WorkEffortCategory", {
                    workEffortCategoryId,
                    categoryTypeEnumId: "WcatHoliday",
                    description: "Spec People holidays",
                    ownerPartyId
                })
            state.holidays = holidays
            for (const [workEffortName, allDayStart] of [
                ["Spec People day", "2026-11-26"],
                ["Spec People Monday", "2026-11-09"]
            ]) {
                const holiday = call("create#mantle.work.effort.WorkEffort", {
                    workEffortTypeEnumId: "WetEvent",
                    purposeEnumId: "WepHoliday",
                    workEffortName,
                    allDayStart
                })
                call("create#mantle.work.effort.WorkEffortCategoryAppl", {
                    workEffortId: holiday.workEffortId,
                    workEffortCategoryId: holidays
                })
            }
            // Wednesday 15:30, on the 10:00-16:00 hours from the 16th: half an hour then, the rest the next working day
            const wednesday = chicago("2026-11-25", "15:30")
            const name = (username, holidayCategoryId) =>
                run(username, C + "store#CalendarHolidays", {calendarId: state.calendarId, holidayCategoryId})
            const out = {before: due(60, wednesday)}
            out.refused = name(state.outsider, holidays)
            out.foreign = name(state.manager, foreignHolidays)
            out.named = name(state.manager, holidays)
            out.after = due(60, wednesday)
            out.hours = call(C + "get#WorkingHours", {partyId: team})
            // the production clock's read (a work center's calendar, ProductionCalendar.js) and People's (leave, shifts, capacity)
            const time = ec.resource.script("component://mr-mantle/service/mantle/work/BusinessTime.js")
            const thursday = [chicago("2026-11-26", "00:00").getTime(), chicago("2026-11-27", "00:00").getTime()]
            const production = time.calendarOf(
                time.forCall(),
                {key: "production", calendarId: state.calendarId, timeZone: zone, organizationPartyId: org},
                thursday[0],
                thursday[1]
            )
            out.productionHolidays = production.holidays.map(row => row.name).join(",")
            out.productionHours = time.hoursOf(time.intersect(production.work, [thursday]))
            out.people = ec.resource.script("component://mr-mantle/service/mantle/humanres/Schedules.js").holidaysFor({
                organizationPartyId: org,
                holidayCategoryIds: [holidays],
                days: ["2026-11-09", "2026-11-25", "2026-11-26"]
            })
            out.cleared = name(state.manager, "")
            out.again = due(60, wednesday)
            return out
        },
        then({before, refused, foreign, named, after, hours, productionHolidays, productionHours, people, cleared, again}) {
            at(before.dueDate) == chicago("2026-11-26", "10:30").getTime()
            code(refused) == "PERMISSION_DENIED"
            code(foreign) == "CALENDAR_UNAVAILABLE"
            named.error == ""
            at(after.dueDate) == chicago("2026-11-27", "10:30").getTime()
            hours.holidayCategoryId == prefix + "_HOLIDAYS"
            productionHolidays == "Spec People day"
            productionHours == 0
            // the employer's own holiday first, then the calendar's
            people["2026-11-09"] == "Spec holiday"
            people["2026-11-26"] == "Spec People day"
            people["2026-11-25"] == null
            cleared.error == ""
            at(again.dueDate) == chicago("2026-11-26", "10:30").getTime()
        }
    }
)

feature(
    "a team with no working hours that names a People holiday calendar still runs around the clock, less its holidays; a save that leaves the holiday calendar out keeps it (Big-Reviews1 3.8)",
    {
        when() {
            const night = prefix + "_NIGHT_TEAM"
            call("create#mantle.party.Party", {partyId: night, partyTypeEnumId: "PtyOrganization", ownerPartyId: org})
            call("create#mantle.party.Organization", {partyId: night, organizationName: "Hours Spec Night Team"})
            call("create#mantle.party.PartyRelationship", {
                relationshipTypeEnumId: "PrtMember",
                fromPartyId: state.manager,
                fromRoleTypeId: "Manager",
                toPartyId: night,
                fromDate: since
            })
            const named = run(state.manager, C + "store#CalendarHolidays", {partyId: night, holidayCategoryId: state.holidays})
            const kept = run(state.manager, C + "store#CalendarHolidays", {partyId: night})
            return {
                named,
                kept,
                hours: call(C + "get#WorkingHours", {partyId: night}),
                // Wednesday 23:00 and two hours: one that day, Thursday the holiday, one from Friday's start
                due: call(C + "get#BusinessTimeDue", {
                    partyId: night,
                    organizationPartyId: org,
                    timeZone: zone,
                    startDate: chicago("2026-11-25", "23:00"),
                    minutes: 120
                })
            }
        },
        then({named, kept, hours, due}) {
            named.error == ""
            named.calendarId != null
            kept.error == ""
            kept.holidayCategoryId == state.holidays
            hours.configured == false
            hours.holidayCategoryId == state.holidays
            due.configured == false
            at(due.dueDate) == chicago("2026-11-27", "01:00").getTime()
        }
    }
)

// a work center's production calendar takes its holiday calendar from Manufacturing's own resource right (METHOD_RESOURCES,
// for a center of the user's organizations; the owner's call of Dec 17 on 3.8), not only from WORKING_HOURS_EDIT; a user with
// neither right is refused (Big-Reviews1 small faults 10)
feature(
    "a resource administrator of the work center's organization names its calendar's holidays, never the organization's own working-hours calendar; a user with neither right is refused",
    {
        when() {
            // the organization's working-hours calendar (its oldest resource calendar, scheduleCalendarId: its business clock),
            // which a second line uses as store#WorkCenter allows, and the first line's own calendar
            const calendar = (calendarName, createdDate) =>
                call("create#mantle.work.calendar.Calendar", {
                    calendarName,
                    calendarKindEnumId: "CalkResource",
                    ownerPartyId: org,
                    timeZone: zone,
                    createdDate
                }).calendarId
            const clockId = calendar("Spec organization working hours", since)
            const calendarId = calendar("Spec line calendar", friday)
            for (const [facilityId, centerCalendarId] of [
                [prefix + "_LINE", calendarId],
                [prefix + "_CLOCK_LINE", clockId]
            ]) {
                call("create#mantle.facility.Facility", {facilityId, facilityName: "Spec " + facilityId, ownerPartyId: org})
                call("create#mantle.work.production.WorkCenter", {facilityId, calendarId: centerCalendarId})
            }
            const resources = person(prefix + "_RESOURCES", false)
            call("create#mantle.party.PartyRelationship", {
                relationshipTypeEnumId: "PrtEmployee",
                fromPartyId: resources,
                fromRoleTypeId: "Employee",
                toPartyId: org,
                toRoleTypeId: "OrgInternal",
                fromDate: since
            })
            call("create#moqui.security.UserGroup", {
                userGroupId: prefix + "_RESOURCES",
                description: "Spec resource administrators"
            })
            call("create#moqui.security.UserGroupPermission", {
                userGroupId: prefix + "_RESOURCES",
                userPermissionId: "METHOD_RESOURCES",
                fromDate: since
            })
            call("create#moqui.security.UserGroupMember", {
                userGroupId: prefix + "_RESOURCES",
                userId: resources,
                fromDate: since
            })
            const name = (username, id = calendarId) =>
                run(username, C + "store#CalendarHolidays", {calendarId: id, holidayCategoryId: state.holidays})
            return {
                refused: name(state.outsider),
                named: name(resources),
                calendar: call(C + "get#WorkingHours", {calendarId}),
                clock: name(resources, clockId),
                clockHours: call(C + "get#WorkingHours", {calendarId: clockId})
            }
        },
        then({refused, named, calendar, clock, clockHours}) {
            code(refused) == "PERMISSION_DENIED"
            named.error == ""
            calendar.holidayCategoryId == state.holidays
            // the organization's business clock stays WORKING_HOURS_EDIT's, though a work center uses it
            code(clock) == "PERMISSION_DENIED"
            clockHours.holidayCategoryId == null
        }
    }
)

feature(
    "an administrator of Manufacturing with the resource right names the holidays of any organization's work center calendar",
    {
        when() {
            const {calendarId} = call("create#mantle.work.calendar.Calendar", {
                calendarName: "Spec second line calendar",
                calendarKindEnumId: "CalkResource",
                ownerPartyId: org,
                timeZone: zone
            })
            const facilityId = prefix + "_LINE_2"
            call("create#mantle.facility.Facility", {facilityId, facilityName: "Spec second line", ownerPartyId: org})
            call("create#mantle.work.production.WorkCenter", {facilityId, calendarId})
            const administrator = (id, area) => {
                const userId = person(prefix + id, false)
                call("create#moqui.security.UserGroup", {userGroupId: userId, description: "Spec administrator of " + area})
                call("create#moqui.security.UserGroupPermission", {
                    userGroupId: userId,
                    userPermissionId: "METHOD_RESOURCES",
                    fromDate: since
                })
                call("create#moqui.security.UserGroupMember", {userGroupId: userId, userId, fromDate: since})
                ec.resource.script("component://mr-mantle/test/AreaGrants.js").grantArea(userId, area)
                return userId
            }
            const name = username =>
                ec.resource
                    .script("component://mr-mantle/test/ServiceGrants.js")
                    .held(username, C + "store#CalendarHolidays", {calendarId, holidayCategoryId: state.holidays}, [
                        "MANTLE_ACTIVE_ORG"
                    ])
            const byWarehouse = name(administrator("_WH_ADMIN", "WAREHOUSE"))
            const byManufacturing = name(administrator("_MFG_ADMIN", "MANUFACTURING"))
            return {byWarehouse, byManufacturing, calendar: call(C + "get#WorkingHours", {calendarId})}
        },
        then({byWarehouse, byManufacturing, calendar}) {
            code(byWarehouse) == "PERMISSION_DENIED"
            byManufacturing.error == ""
            calendar.holidayCategoryId == state.holidays
        }
    }
)

// WORKING_HOURS_EDIT is Customer Service's: with it, its administrator keeps the hours of any organization, one of another area
// those of the organization they work for
feature(
    "an administrator of Customer Service with the working-hours permission sets any organization's hours, one of Warehouse their own organization's",
    {
        when() {
            call("create#mantle.party.PartyRole", {partyId: otherOrg, roleTypeId: "OrgInternal"})
            const administrator = (id, area) => {
                const userId = person(prefix + id, false)
                call("create#mantle.party.PartyRelationship", {
                    relationshipTypeEnumId: "PrtEmployee",
                    fromPartyId: userId,
                    fromRoleTypeId: "Employee",
                    toPartyId: otherOrg,
                    toRoleTypeId: "OrgInternal",
                    fromDate: since
                })
                call("create#moqui.security.UserGroup", {userGroupId: userId, description: "Spec administrator of " + area})
                call("create#moqui.security.UserGroupPermission", {
                    userGroupId: userId,
                    userPermissionId: "WORKING_HOURS_EDIT",
                    fromDate: since
                })
                call("create#moqui.security.UserGroupMember", {userGroupId: userId, userId, fromDate: since})
                ec.resource.script("component://mr-mantle/test/AreaGrants.js").grantArea(userId, area)
                return userId
            }
            const store = (username, partyId, workEnd) =>
                ec.resource
                    .script("component://mr-mantle/test/ServiceGrants.js")
                    .held(username, C + "store#WorkingHours", {partyId, workStart: "08:00", workEnd, timeZone: zone}, [
                        "MANTLE_ACTIVE_ORG"
                    ])
            const byWarehouse = administrator("_HOURS_WH", "WAREHOUSE")
            const byService = administrator("_HOURS_CS", "CUSTOMER_SERVICE")
            // a team is its organization's; a person of no organization has hours of their own alone
            const outside = person(prefix + "_HOURS_OUTSIDE", false)
            return {
                serviceTeam: store(byService, team, "16:30"),
                servicePerson: store(byService, outside, "16:30"),
                serviceSelf: store(byService, byService, "14:00"),
                warehouseOther: store(byWarehouse, org, "15:00"),
                warehouseOwn: store(byWarehouse, otherOrg, "15:30"),
                serviceOther: store(byService, org, "16:00"),
                orgHours: call(C + "get#WorkingHours", {partyId: org}),
                ownHours: call(C + "get#WorkingHours", {partyId: otherOrg})
            }
        },
        then({warehouseOther, warehouseOwn, serviceOther, serviceTeam, servicePerson, serviceSelf, orgHours, ownHours}) {
            code(warehouseOther) == "PERMISSION_DENIED"
            warehouseOwn.error == ""
            serviceOther.error == "" && serviceTeam.error == "" && serviceSelf.error == ""
            code(servicePerson) == "PERMISSION_DENIED"
            orgHours.text.includes("08:00-16:00")
            ownHours.text.includes("08:00-15:30")
        }
    }
)
