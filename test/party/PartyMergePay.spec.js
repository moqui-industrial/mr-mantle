// What a merge of two people pays (humanres/PeopleMerge.js nameEmployments, PayInputs.js ownerOf): each case makes the same two people
// twice, merges one pair, and a pay run of March 2026 of each employer pays both alike. An hour that no payroll paid is paid by none,
// but for the time of one person at their one employer.
// Run: ./moq test mr-mantle --spec PartyMergePay
const P = "PMPY",
    ZONE = "America/Chicago",
    H = "mantle.humanres."
const orgs = {A: P + "_ORG_A", B: P + "_ORG_B", C: P + "_ORG_C"}
const TIME_ENTRY = "mantle.work.time.TimeEntry",
    TIMESHEET = "mantle.work.time.Timesheet",
    PAYROLL = H + "payroll."
const state = {periods: {}}
const make = (entity, values) => call("create#" + entity, values)
const find = (entity, conditions) => ec.entity.find(entity).condition(conditions).useCache(false).disableAuthz()
const one = (entity, conditions) => find(entity, conditions).one()
// a day or a minute in the zone of the pay groups
const at = text =>
    new Date(Number(ec.l10n.parseTimestamp(text.length > 10 ? text : text + " 00:00", "yyyy-MM-dd HH:mm", null, ZONE)))
// a call of a user in a transaction of its own: its answer, with why it was refused as error
function run(username, service, parameters) {
    login(username)
    ec.artifactExecution.disableAuthz()
    try {
        return {...call(service, parameters), error: ""}
    } catch (error) {
        ec.message.clearErrors()
        return {error: String(error.message)}
    } finally {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
    }
}
const store = values => run("john.doe", "mantle.work.TimeServices.store#TimeEntry", values).error
const merge = (fromPartyId, toPartyId) =>
    run("john.doe", "mantle.party.DuplicateServices.merge#Parties", {fromPartyId, toPartyId}).error
function organization(partyId, isInternal = true) {
    make("mantle.party.Party", {partyId, partyTypeEnumId: "PtyOrganization", ownerPartyId: partyId})
    make("mantle.party.Organization", {partyId, organizationName: partyId})
    if (isInternal) make("mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"})
}
function person(name) {
    const partyId = P + "_" + name
    make("mantle.party.Party", {partyId, partyTypeEnumId: "PtyPerson"})
    make("mantle.party.Person", {partyId, firstName: "Pay", lastName: name})
    return partyId
}
function payroll(name, employers) {
    const partyId = person(name)
    for (const org of employers)
        make("mantle.party.PartyRelationship", {
            relationshipTypeEnumId: "PrtAgent",
            fromPartyId: partyId,
            toPartyId: orgs[org],
            toRoleTypeId: "OrgInternal",
            fromDate: 0
        })
    make("moqui.security.UserAccount", {
        userId: partyId,
        username: partyId,
        partyId,
        currentPassword: "16ac58bbfa332c1c55bd98b53e60720bfa90d394",
        passwordHashType: "SHA",
        timeZone: ZONE
    })
    make("moqui.security.UserGroupMember", {userId: partyId, userGroupId: P + "_PAYROLL", fromDate: 0})
    return partyId
}
function employ(partyId, org, from = "2025-01-01", thru = null) {
    const {partyRelationshipId} = make("mantle.party.PartyRelationship", {
        relationshipTypeEnumId: "PrtEmployee",
        fromPartyId: partyId,
        fromRoleTypeId: "Employee",
        toPartyId: orgs[org],
        toRoleTypeId: "OrgInternal",
        fromDate: at(from),
        thruDate: thru && at(thru)
    })
    make(H + "employment.Employment", {partyRelationshipId})
    if (state.periods[org])
        make(PAYROLL + "PayrollAssignment", {
            partyRelationshipId,
            partyId,
            organizationPartyId: orgs[org],
            payrollStructureId: P + "_" + org,
            payrollGroupId: P + "_" + org,
            isPrimary: "Y",
            fromDate: at("2025-01-01")
        })
    return partyRelationshipId
}
const rate = (partyId, rateAmount, more = {}) =>
    make(H + "rate.RateAmount", {
        partyId,
        ratePurposeEnumId: "RaprVendor",
        rateTypeEnumId: "RatpStandard",
        rateAmount,
        rateCurrencyUomId: "USD",
        timePeriodUomId: "TF_hr",
        fromDate: at("2025-01-01"),
        ...more
    })
const times = (start, quantity) => ({
    fromDate: at(start),
    thruDate: new Date(Number(at(start)) + quantity * 3600000),
    hours: quantity
})
const dayAfter = (day, count) => new Date(Date.parse(day + "T00:00:00Z") + count * 86400000).toISOString().slice(0, 10)
// the person's approved week of a day
function week(partyId, day) {
    const monday = dayAfter(day, -((new Date(day + "T00:00:00Z").getUTCDay() + 6) % 7))
    const [made] = Array.from(find(TIMESHEET, {partyId, fromDate: at(monday)}).list())
    const values = {partyId, fromDate: at(monday), thruDate: at(dayAfter(monday, 7)), statusId: "TmshApproved"}
    return (made || make(TIMESHEET, values)).timesheetId
}
function hours(partyId, start, quantity, more = {}) {
    const time = times(start.length > 10 ? start : start + " 09:00", quantity)
    return make(TIME_ENTRY, {partyId, timesheetId: week(partyId, start.slice(0, 10)), ...time, ...more}).timeEntryId
}
// Changes an entry as one does whose weeks are returned for it, and approved again.
function change(timeEntryId, values) {
    const partyIds = [one(TIME_ENTRY, {timeEntryId}).partyId, values.partyId].filter(Boolean)
    const setWeeks = statusId => {
        for (const {timesheetId} of partyIds.flatMap(partyId => Array.from(find(TIMESHEET, {partyId}).list())))
            call("update#" + TIMESHEET, {timesheetId, statusId})
    }
    setWeeks("TmshInProcess")
    const error = store({timeEntryId, ...values})
    if (error) throw new Error(error)
    setWeeks("TmshCompleted")
    setWeeks("TmshApproved")
}
const two = n => [person(n + "A"), person(n + "B")]

// what each makes of a name: the employments to pay ({name: id}), who is merged into whom, and what is done after the merge, with
// the person who has the records then; then the pay of each employment, and of those not merged where that is another
const cases = [
    [
        "an employment that ended on the morning of its last hours",
        n => {
            const [a, b] = two(n)
            const pays = {a: employ(a, "A", "2025-01-01", "2026-03-10 11:00"), b: employ(b, "B")}
            rate(a, 20)
            rate(b, 30)
            hours(a, "2026-03-09", 8)
            hours(a, "2026-03-10 08:00", 3)
            hours(b, "2026-03-24", 6)
            return {pays, merges: [[a, b]]}
        },
        {a: 160, b: 180}
    ],
    [
        "hired after the start of the first shift, and at a midnight of another zone",
        n => {
            const [a, b] = two(n)
            const [c, d] = ["C", "D"].map(name => person(n + name))
            const pays = {
                a: employ(a, "A", "2026-03-02 10:00"),
                b: employ(b, "B"),
                c: employ(c, "A", "2026-03-16 02:00"),
                d: employ(d, "B")
            }
            for (const [i, partyId] of [a, b, c, d].entries()) rate(partyId, [20, 30, 10, 30][i])
            hours(a, "2026-03-02 08:00", 8)
            hours(c, "2026-03-16 01:00", 7)
            for (const partyId of [b, d]) hours(partyId, "2026-03-24", 6)
            return {pays, merges: [[a, b], [c, d]]}
        },
        {a: 160, b: 180, c: 70, d: 180}
    ],
    [
        "a raise that payroll of one of the two employers adds",
        n => {
            const [a, b] = two(n)
            const pays = {a: employ(a, "A"), b: employ(b, "B")}
            rate(a, 20)
            rate(b, 30)
            hours(a, "2026-03-03", 8)
            hours(a, "2026-03-24", 8)
            hours(b, "2026-03-24", 6)
            const raise = partyId =>
                run(state.payrollOfA, H + "RateServices.create#RateAmount", {
                    partyId,
                    ratePurposeEnumId: "RaprVendor",
                    rateAmount: "22",
                    rateCurrencyUomId: "USD",
                    fromDate: at("2026-03-20")
                })
            return {pays, merges: [[a, b]], after: ([ofA]) => (state.raises = (state.raises || []).concat(raise(ofA)))}
        },
        {a: 336, b: 180}
    ],
    [
        "somebody who works for a customer, and hours after the merge",
        n => {
            const [a, b] = two(n)
            const pays = {b: employ(b, "A")}
            make("mantle.party.PartyRelationship", {
                relationshipTypeEnumId: "PrtEmployee",
                fromPartyId: a,
                toPartyId: P + "_CUSTOMER",
                fromDate: at("2025-01-01")
            })
            rate(b, 30)
            hours(b, "2026-03-03", 5)
            return {pays, merges: [[a, b]], after: () => hours(b, "2026-03-24", 6)}
        },
        {b: 330}
    ],
    [
        "a contractor of another organization: by the entry, by its project, on a bill, and one whose day is corrected",
        n => {
            const [a, b] = two(n)
            const c = person(n + "C")
            const pays = {b: employ(b, "A"), c: employ(c, "C")}
            rate(b, 30)
            hours(a, "2026-03-05", 8, {vendorPartyId: orgs.B})
            hours(a, "2026-03-06", 8, {workEffortId: P + "_TASK"})
            hours(a, "2026-03-09", 8, {vendorInvoiceId: P + "_BILL"})
            const corrected = hours(a, "2026-03-10", 8, {vendorPartyId: orgs.B})
            hours(b, "2026-03-24", 6)
            return {
                pays: {b: pays.b},
                // the second merge finds the hours of somebody who is employed now
                merges: [[a, b], [b, c]],
                after: () => change(corrected, times("2026-03-11 09:00", 8))
            }
        },
        {b: 180}
    ],
    [
        "time that names no employer, after an employment by another one ended",
        n => {
            const [a, b] = two(n)
            const pays = {a: employ(a, "A", "2025-01-01", "2026-03-10"), b: employ(b, "B")}
            rate(a, 20)
            rate(b, 30)
            hours(a, "2026-03-09", 8)
            const later = hours(a, "2026-03-12", 4)
            hours(b, "2026-03-24", 6)
            // its hour of the day is no other day
            return {pays, merges: [[a, b]], after: () => change(later, times("2026-03-12 13:00", 4))}
        },
        {a: 160, b: 180}
    ],
    [
        "time of one person at their one employer: after an employment by it ended, for it after one by another, and of who was none's",
        n => {
            const [a, b] = two(n)
            const [c, d, e] = ["C", "D", "E"].map(name => person(n + name))
            const [f, g] = ["F", "G"].map(name => person(n + name))
            const pays = {b: employ(b, "A"), d: employ(d, "B"), g: employ(g, "B")}
            employ(a, "A", "2025-01-01", "2026-03-10")
            employ(c, "A", "2025-01-01", "2026-03-10")
            for (const partyId of [a, b, c, d, g]) rate(partyId, 20, partyId === c ? {organizationPartyId: orgs.A} : {})
            hours(a, "2026-03-12", 4)
            hours(b, "2026-03-24", 6)
            hours(c, "2026-03-12", 4, {vendorPartyId: orgs.B})
            hours(d, "2026-03-24", 6)
            hours(f, "2026-03-12", 4)
            hours(g, "2026-03-24", 6)
            return {pays, merges: [[a, b], [c, d], [f, g]]}
        },
        {b: 200, d: 200, g: 200},
        {b: 120, d: 120, g: 120}
    ],
    [
        "an entry that is moved after the merge",
        n => {
            const [a, b] = two(n)
            const [c, d] = ["C", "D"].map(name => person(n + name))
            const other = person(n + "E")
            const pays = {
                a: employ(a, "A"),
                b: employ(b, "B"),
                c: employ(c, "A", "2025-01-01", "2026-03-10"),
                d: employ(d, "B"),
                e: employ(other, "A")
            }
            const amounts = [20, 30, 20, 30, 10]
            for (const [i, partyId] of [a, b, c, d, other].entries()) rate(partyId, amounts[i])
            const toAnotherDay = hours(a, "2026-03-03", 7)
            const toAnother = hours(a, "2026-03-04", 5)
            const toAfterTheEnd = hours(c, "2026-03-09", 8)
            for (const partyId of [b, d]) hours(partyId, "2026-03-24", 6)
            return {
                pays,
                merges: [[a, b], [c, d]],
                after() {
                    change(toAnotherDay, times("2026-03-05 09:00", 7))
                    change(toAnother, {partyId: other})
                    change(toAfterTheEnd, times("2026-03-12 09:00", 8))
                    state.moved = one(TIME_ENTRY, {timeEntryId: toAnother})
                }
            }
        },
        // the last goes to who employs the person on its new day
        {a: 140, b: 180, d: 420, e: 50},
        {a: 140, b: 180, d: 180, e: 50}
    ]
]

spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        for (const org of Object.values(orgs)) organization(org)
        organization(P + "_CUSTOMER", false)
        make("moqui.security.UserGroup", {userGroupId: P + "_PAYROLL", description: "Merge payroll"})
        for (const userPermissionId of ["PEOPLE_DIRECTORY_VIEW", "PAYROLL_VIEW", "PAYROLL_EDIT"])
            make("moqui.security.UserGroupPermission", {userGroupId: P + "_PAYROLL", userPermissionId, fromDate: 0})
        state.payroll = payroll("PAYROLL", ["A", "B", "C"])
        state.payrollOfA = payroll("PAYROLL_A", ["A"])
        // a project of B, and a bill of a contractor
        make("mantle.work.effort.WorkEffort", {workEffortId: P + "_PROJECT", workEffortTypeEnumId: "WetProject"})
        make("mantle.work.effort.WorkEffortParty", {
            workEffortId: P + "_PROJECT",
            partyId: orgs.B,
            roleTypeId: "Vendor",
            fromDate: at("2025-01-01")
        })
        make("mantle.work.effort.WorkEffort", {
            workEffortId: P + "_TASK",
            rootWorkEffortId: P + "_PROJECT",
            workEffortTypeEnumId: "WetTask"
        })
        make("mantle.account.invoice.Invoice", {invoiceId: P + "_BILL", invoiceTypeEnumId: "InvoiceSales", toPartyId: orgs.A})
        const published = {statusId: "PtsPublished", fromDate: at("2025-01-01")}
        for (const org of ["A", "B"]) {
            const id = P + "_" + org,
                organizationPartyId = orgs[org]
            make(PAYROLL + "PayrollComponent", {
                payrollComponentId: id,
                organizationPartyId,
                componentCode: "HOURLY",
                componentName: "Hourly",
                componentKindEnumId: "PckEarning"
            })
            make(PAYROLL + "PayrollComponentTerm", {
                payrollComponentId: id,
                basisEnumId: "PcbFormula",
                currencyUomId: "USD",
                formula: "workedHours * hourlyRate",
                inputNames: "workedHours,hourlyRate",
                ...published
            })
            make(PAYROLL + "PayrollStructure", {
                payrollStructureId: id,
                organizationPartyId,
                structureName: org,
                currencyUomId: "USD",
                payBasisEnumId: "PpbHourly",
                ...published
            })
            make(PAYROLL + "PayrollStructureComponent", {payrollStructureId: id, payrollComponentId: id, sequenceNum: 1, ...published})
            make(PAYROLL + "PayrollGroup", {
                payrollGroupId: id,
                organizationPartyId,
                groupName: org,
                currencyUomId: "USD",
                timePeriodTypeId: "PayrollMonth",
                firstPeriodFromDay: "2026-03-01",
                periodsPerYear: 12,
                payDateOffsetDays: 0,
                prorationEnumId: "PprCalendarDays",
                timeBasisEnumId: "PtbTimesheets",
                payrollLocalizationId: "PlzDemonstration",
                liveEnabled: "N",
                workweekTimeZone: ZONE,
                fromDate: at("2025-01-01")
            })
            const {timePeriodId} = call("mantle.party.TimeServices.create#TimePeriod", {
                partyId: organizationPartyId,
                timePeriodTypeId: "PayrollMonth",
                fromDate: "2026-03-01",
                thruDate: "2026-03-31"
            })
            make(PAYROLL + "PayrollGroupPeriod", {payrollGroupId: id, timePeriodId, payDay: "2026-03-31"})
            state.periods[org] = timePeriodId
        }
    },
    setup() {
        ec.artifactExecution.disableAuthz()
    },
    cleanup() {
        ec.message.clearErrors()
        ec.artifactExecution.enableAuthz()
    }
})

feature("each employment is paid after a merge as it was before", {
    when() {
        const errors = []
        const made = cases.flatMap(([name, build, pay, unmerged = pay], i) =>
            [false, true].map(isMerged => {
                const {pays, merges, after} = build((isMerged ? "M" : "N") + i + "_")
                if (isMerged) errors.push(...merges.map(([from, to]) => merge(from, to)).filter(Boolean))
                after?.(merges[0].map((partyId, j) => (isMerged ? merges[0][1] : merges[0][j])))
                return {name: name + (isMerged ? ", merged" : ", apart"), pays, pay: isMerged ? pay : unmerged}
            })
        )
        const problems = {}
        const runIds = Object.entries(state.periods).map(([org, timePeriodId]) => {
            const values = {payrollGroupId: P + "_" + org, timePeriodId}
            const prepared = run(state.payroll, H + "PayrollInputServices.prepare#Inputs", values)
            for (const row of Array.from(prepared.rows || []))
                if (row.reasonCode) problems[row.partyRelationshipId] = row.reasonCode + " " + row.message
            const {payrollRunId, error} = run(state.payroll, H + "PayrollRunServices.create#Run", values)
            const calculated = run(state.payroll, H + "PayrollRunServices.calculate#Run", {payrollRunId})
            errors.push(...[prepared.error, error, calculated.error].filter(Boolean))
            return payrollRunId
        })
        const paid = partyRelationshipId => {
            const [unit] = Array.from(
                find(PAYROLL + "PayrollRunEmployment", {partyRelationshipId}).condition("payrollRunId", "in", runIds).list()
            )
            return Number(String(unit?.grossAmount ?? 0))
        }
        const wrong = made.flatMap(({name, pays, pay}) =>
            Object.entries(pay)
                .filter(([who, amount]) => paid(pays[who]) !== amount)
                .map(([who, amount]) => `${name}: ${who} ${paid(pays[who])} for ${amount} ${problems[pays[who]] || ""}`)
        )
        const raises = state.raises.map(
            ({error, rateAmountId}) => error || one(H + "rate.RateAmount", {rateAmountId}).organizationPartyId
        )
        return {errors, wrong, raises, moved: state.moved}
    },
    then({errors, wrong, raises, moved}) {
        errors == []
        wrong == []
        // the rate of somebody with one employer names none
        raises == [null, orgs.A]
        moved.partyRelationshipId == null && moved.isOutsideEmployment == null
    }
})

feature("a pay rate of somebody with several employers names the one it is of", {
    when() {
        const partyId = person("RAISED")
        employ(partyId, "A")
        employ(partyId, "B")
        employ(partyId, "C", "2025-01-01", "2025-06-01")
        const add = more =>
            run(state.payroll, H + "RateServices.create#RateAmount", {
                partyId,
                ratePurposeEnumId: "RaprVendor",
                rateAmount: "22",
                rateCurrencyUomId: "USD",
                fromDate: at("2026-03-20"),
                ...more
            })
        const {rateAmountId} = add({organizationPartyId: orgs.B})
        return {error: add({}).error, named: one(H + "rate.RateAmount", {rateAmountId}).organizationPartyId}
    },
    then({error, named}) {
        error.includes("ORGANIZATION_REQUIRED")
        named == orgs.B
    }
})

feature("a pay rate for two employers in turn does not come to pay at a third", {
    when() {
        const pairOf = (n, employer) => {
            const [a, b] = two(n)
            employ(a, "C", "2025-01-01", "2025-06-01")
            employ(a, "A", "2025-06-01")
            employ(b, employer, "2025-08-01", "2025-12-01")
            rate(a, 20)
            const {reasonCode} = call("mantle.party.DuplicateServices.check#PartyMerge", {fromPartyId: a, toPartyId: b})
            return [reasonCode, merge(a, b)]
        }
        return {third: pairOf("THIRD_", "B"), among: pairOf("AMONG_", "C")}
    },
    then({third, among}) {
        third[0] == "RATE_CONFLICT" && third[1].includes("RATE_CONFLICT")
        among == [null, ""]
    }
})

feature("an entry of either of two approved weeks of one time takes another rate", {
    when() {
        const [a, b] = two("WEEK_")
        const entries = [a, b].map(partyId => hours(partyId, "2026-03-03", 8))
        const weeks = () => entries.map(timeEntryId => one(TIME_ENTRY, {timeEntryId}).timesheetId)
        const before = weeks()
        const errors = [merge(a, b), ...entries.map(timeEntryId => store({timeEntryId, vendorHourRate: "44"}))]
        return {
            errors,
            before,
            after: weeks(),
            rates: entries.map(timeEntryId => Number(String(one(TIME_ENTRY, {timeEntryId}).vendorHourRate))),
            // what is not the rate stays locked
            comment: store({timeEntryId: entries[0], comments: "Later"})
        }
    },
    then({errors, before, after, rates, comment}) {
        errors == ["", "", ""]
        after == before
        rates == [44, 44]
        comment.includes("locked")
    }
})
