// The times of a household's chores as they come round (service/mantle/work/ChoreTimes.js; mr-home plan/design-home-auto.md §4.2): the first one, the next one
// after a Done or a Skip by any service, a pause, an end and a Done taken back, a change of the chore and of the date, the job, and two at once. Which day and
// whose turn is ChoreRule.spec.js's. It is Wednesday, January 6, 2027, noon in Chicago, unless a feature says another day.
// Run: ./moq test mr-mantle --spec ChoreTimes
const prefix = "CHT"
const [HOME, SHUT, BUSINESS] = [prefix + "_HOME", prefix + "_SHUT", prefix + "_BUS"]
const {id, system, make, organization, person, member, allow, as, grant} = ec.resource
    .script("component://mr-mantle/test/party/HouseholdFixture.js")
    .fixture({prefix, artifact: "mantle.spec.ChoreTimes", call, login})
const chores = ec.resource.script("component://mr-mantle/service/mantle/work/ChoreAccess.js")
const times = ec.resource.script("component://mr-mantle/service/mantle/work/ChoreTimes.js")
const {calendarDateText} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const C = "mantle.work.ChoreServices.",
    T = "mantle.work.TaskServices."
const WORK = "mantle.work.effort.WorkEffort"
const HELP = WORK.replace("WorkEffort", "WorkHelpRequest")
const CHICAGO = "America/Chicago"
const NOON = Date.UTC(2027, 0, 6, 18)
const HOUR = 3600000
const rows = (entity, conditions, orderBy = null) =>
    Array.from(ec.entity.find(entity).condition(conditions).orderBy(orderBy).useCache(false).disableAuthz().list())
const chore = choreId => rows(chores.CHORE, {choreId})[0]
const nameOf = partyId => (partyId ? partyId.substring(prefix.length + 1) : null)
const task = workEffortId => rows(WORK, {workEffortId})[0]
const occurrence = workEffortId => rows(chores.OCCURRENCE, {workEffortId})[0]
const at = millis => ec.user.setEffectiveTime(millis)
const wall = (value, zone = CHICAGO) => (value ? ec.l10n.format(value, "MM-dd HH:mm", null, zone) : null)
// "" for what was done, else the code of the refusal, or its text where it has none
function doing(name, household, service, parameters) {
    return as(name, household, () => {
        try {
            ec.service.sync().name(service).parameters(parameters).disableAuthz().call()
            return ec.message.hasError() ? ec.message.getErrorsString().trim() : ""
        } catch (error) {
            return String(error.message)
        } finally {
            ec.message.clearErrors()
        }
    }).replace(/^(?:Error: )?([A-Z_]+): [^]*$/, "$1")
}
const did = answer => {
    if (answer) throw new Error(answer)
}
let made = 0
function add(choreName, more = {}, name = "BOB") {
    const operationKey = prefix + ++made
    did(doing(name, HOME, C + "store#Chore", {choreName, operationKey, ...more}))
    return rows(chores.CHORE, {operationKey})[0].choreId
}
const change = (choreId, more, name = "BOB", service = "store#Chore") =>
    doing(name, HOME, C + service, {choreId, expectedRevision: Number(chore(choreId).revision), ...more})
const openOf = choreId =>
    rows(chores.OCCURRENCE + "Detail", {choreId, outcomeEnumId: null})
        .filter(row => !chores.CLOSED.includes(row.statusId))
        .map(row => row.workEffortId)
// The open times of a chore: "due, who has it", with whose turn it is where that is somebody else
const now = choreId =>
    openOf(choreId)
        .map(workEffortId => {
            const who = chores.assigneesOf(workEffortId).map(nameOf).join("+") || "anyone"
            const turn = nameOf(occurrence(workEffortId).turnPartyId)
            return [wall(task(workEffortId).estimatedCompletionDate), who, turn && turn !== who ? "turn of " + turn : ""]
                .filter(Boolean)
                .join(" ")
        })
        .join(" | ")
const set = (name, workEffortId, statusId, household = HOME) =>
    doing(name, household, T + "set#TaskStatus", {workEffortId, statusId})
const done = (name, choreId) => set(name, openOf(choreId)[0], "WeComplete")
const how = workEffortId => {
    const row = occurrence(workEffortId)
    return [
        row.outcomeEnumId,
        nameOf(row.doneByPartyId),
        nameOf(row.closedByPartyId),
        wall(row.doneDate),
        Number(row.coveredCount || 0)
    ]
}
function job() {
    logout()
    try {
        const {movedCount, passedCount, madeCount} = ec.service
            .sync()
            .name(C + "run#ChoreAdvance")
            .call()
        return [movedCount, passedCount, madeCount].map(Number)
    } finally {
        login("john.doe")
    }
}
const takeBack = workEffortId =>
    system(() => ec.transaction.runUseOrBegin(null, "Not taken back", () => times.takeBack(workEffortId)))
const daily = {scheduleEnumId: "ChsDays", rrule: "FREQ=DAILY", dueTime: "08:00"}
const saturdays = {scheduleEnumId: "ChsDays", rrule: "FREQ=WEEKLY;BYDAY=SA"}
const turns = (...names) => ({assignmentEnumId: "ChaTurns", partyIdList: names.map(id)})

spec({
    setupSpec() {
        at(NOON)
        system(() => {
            organization(HOME, "Jones Household", true)
            organization(SHUT, "Closed Household", true)
            organization(BUSINESS, "Bob Jones Consulting", false)
            for (const partyId of [HOME, SHUT])
                make("mantle.party.PartySetting", {partyId, partySettingTypeId: "OrganizationTimeZone", settingValue: CHICAGO})
            make("mantle.party.HouseholdProfile", {organizationPartyId: SHUT, closedDate: 0})
            make("moqui.security.UserGroup", {userGroupId: prefix + "_USERS", description: "Chore users"})
            grant(prefix, prefix + "_USERS", ["MANTLE_USER_ORG", "MANTLE_PRIVATE_CONTACT"])
            person("BOB", BUSINESS, [BUSINESS, HOME])
            for (const name of ["CAROL", "SAM", "LEO"]) person(name, HOME, [HOME])
            person("DAN", "_NA_", [])
            for (const name of ["BOB", "CAROL", "LEO"]) member(name, HOME, "HmkMember")
            member("SAM", HOME, "HmkChild")
            member("DAN", HOME, "HmkGuest")
            for (const [name, permissions] of [
                ["BOB", ["CHORE_VIEW", "CHORE_DO", "CHORE_EDIT"]],
                ["CAROL", ["CHORE_VIEW", "CHORE_DO"]],
                ["SAM", ["CHORE_VIEW", "CHORE_DO"]],
                ["DAN", ["CHORE_DO"]]
            ])
                for (const permission of permissions) allow(name, HOME, permission)
        })
    },
    setup() {
        at(NOON)
    },
    cleanup() {
        ec.message.clearErrors()
        at(null)
    }
})

feature("a new chore has one time to do, and a Done or a Skip by any service of tasks makes the next one", {
    when() {
        const instructions = "Rinse <b>first</b> & dry"
        const dishes = add("Dishes", {...daily, ...turns("SAM", "BOB"), instructions})
        const [first] = openOf(dishes)
        const {workEffortName, description, organizationPartyId, statusFlowId, visibilityEnumId} = task(first)
        const start = [
            now(dishes),
            workEffortName,
            description === instructions,
            nameOf(organizationPartyId),
            statusFlowId,
            visibilityEnumId
        ]
        // a question about it, which ends with it
        system(() =>
            make(HELP, {
                workHelpRequestId: id("HELP"),
                recordEntityName: WORK,
                recordId: first,
                organizationPartyId: HOME,
                helpKindEnumId: "WhkSwap",
                askedByPartyId: id("SAM"),
                askedDate: ec.user.nowTimestamp
            })
        )
        // two days later Bob does what is Sam's
        at(NOON + 48 * HOUR)
        did(set("BOB", first, "WeComplete"))
        const [second] = openOf(dishes)
        const afterDone = [how(first), now(dishes)]
        // a phone writes the row alone, and its request names no household
        did(doing("BOB", undefined, "update#" + WORK, {workEffortId: second, statusId: "WeCancelled"}))
        const freezer = add("Defrost the freezer", {assignmentEnumId: "ChaAnyone"}, "SAM")
        const [waiting] = openOf(freezer)
        did(done("SAM", freezer))
        const last = add("Water the plants", {...daily, rrule: "FREQ=DAILY;COUNT=1"})
        did(done("BOB", last))
        return {
            start,
            afterDone,
            questions: [!!rows(HELP, {recordId: first})[0].thruDate, rows(HELP, {recordId: second}).length],
            afterSkip: [how(second), now(dishes)],
            again: [set("BOB", first, "WeComplete"), openOf(dishes).length],
            whenever: [
                how(waiting)[0],
                now(freezer),
                rows(chores.OCCURRENCE, {choreId: freezer}, "occurrenceKey").map(row => row.occurrenceKey)
            ],
            last: [chore(last).statusId, now(last)]
        }
    },
    then({start, afterDone, questions, afterSkip, again, whenever, last}) {
        start == ["01-06 08:00 SAM", "Dishes", true, "HOME", "WorkEffortChore", "WevWorkGroup"]
        afterDone == [["ChoDone", "BOB", "BOB", "01-08 12:00", 2], "01-09 08:00 BOB"]
        questions == [true, 0]
        afterSkip == [["ChoSkipped", "BOB", "BOB", "01-08 12:00", 0], "01-10 08:00 SAM"]
        again == ["", 1]
        whenever == ["ChoDone", "anyone", ["1", "2"]]
        last == ["ChoreEnded", ""]
    }
})

feature("a pause withdraws what is open, and going on or doing it again opens the same one", {
    when() {
        const bins = add("Bins", {...saturdays, ...turns("SAM", "BOB")})
        const [first] = openOf(bins)
        did(done("SAM", bins))
        const [second] = openOf(bins)
        const taken = takeBack(first)
        const back = [now(bins), how(first), taken.withdrawnWorkEffortId === second, occurrence(second).outcomeEnumId]
        did(done("SAM", bins))
        const again = [openOf(bins).join() === second, now(bins)]
        const refused = {
            sam: change(bins, {}, "SAM", "pause#Chore"),
            guest: change(bins, {}, "DAN", "end#Chore"),
            atWork: doing("BOB", undefined, C + "pause#Chore", {choreId: bins, expectedRevision: 2}),
            oldPage: change(bins, {expectedRevision: 0}, "BOB", "pause#Chore"),
            notPaused: change(bins, {}, "BOB", "resume#Chore")
        }
        did(change(bins, {}, "BOB", "pause#Chore"))
        const paused = [
            chore(bins).statusId,
            now(bins),
            occurrence(second).outcomeEnumId,
            change(bins, {choreName: "The bins"}),
            now(bins)
        ]
        did(change(bins, {}, "BOB", "resume#Chore"))
        const resumed = [openOf(bins).join() === second, now(bins), task(second).workEffortName]
        did(change(bins, {}, "BOB", "end#Chore"))
        const ended = [chore(bins).statusId, now(bins), change(bins, {}, "BOB", "resume#Chore")]
        let undone = ""
        try {
            takeBack(first)
        } catch (error) {
            undone = error.reason
        }
        // the last date of a schedule, taken back
        const once = add("Wash the car", {...daily, rrule: "FREQ=DAILY;COUNT=1"})
        const [only] = openOf(once)
        did(done("BOB", once))
        const over = chore(once).statusId
        takeBack(only)
        const own = add("Make the bed", daily, "SAM")
        return {
            back,
            again,
            refused,
            paused,
            resumed,
            ended,
            undone,
            last: [over, chore(once).statusId, openOf(once).join() === only],
            own: change(own, {}, "SAM", "pause#Chore")
        }
    },
    then({back, again, refused, paused, resumed, ended, undone, last, own}) {
        back == ["01-09 00:00 SAM", [null, null, null, null, 0], true, "ChoWithdrawn"]
        again == [true, "01-16 00:00 BOB"]
        refused ==
            {
                sam: "PERMISSION_DENIED",
                guest: "RECORD_UNAVAILABLE",
                atWork: "RECORD_UNAVAILABLE",
                oldPage: "REVISION_CHANGED",
                notPaused: "CHORE_STATE"
            }
        paused == ["ChorePaused", "", "ChoWithdrawn", "", ""]
        resumed == [true, "01-16 00:00 BOB", "The bins"]
        ended == ["ChoreEnded", "", "CHORE_ENDED"]
        undone == "CHORE_NOT_ACTIVE"
        last == ["ChoreEnded", "ChoreActive", true]
        own == ""
    }
})

feature("a change of the chore or of its people brings the open time in step, one that somebody moved keeps its day", {
    when() {
        const mop = add("Mop", {...saturdays, ...turns("SAM", "BOB")})
        const [open] = openOf(mop)
        const list = away => ({
            participantList: ["SAM", "BOB"].map(name => ({partyId: id(name), awayThruDate: away[name] || null}))
        })
        const away = days => (did(change(mop, list(days), "BOB", "store#ChoreParticipants")), now(mop))
        const steps = {
            samAway: away({SAM: "2027-01-09"}),
            bothAway: away({SAM: "2027-01-09", BOB: "2027-01-10"}),
            back: away({}),
            schedule: (did(change(mop, {rrule: "FREQ=WEEKLY;BYDAY=TH", dueTime: "17:00", choreName: "Mop the hall"})), now(mop)),
            same: [openOf(mop).join() === open, task(open).workEffortName, occurrence(open).occurrenceKey]
        }
        const move = (fields, name = "BOB", household = HOME, service = T + "update#Task") => {
            did(doing(name, household, service, {workEffortId: open, ...fields}))
            const {movedDate, movedTime} = occurrence(open)
            return [calendarDateText(movedDate) || null, movedTime, wall(task(open).estimatedCompletionDate)]
        }
        const date = (month, day, hour) => ({estimatedCompletionDate: new Date(Date.UTC(2027, month - 1, day, hour + 6))})
        const moves = {
            timed: move(date(1, 9, 10)),
            chosenDay: move({dueDay: "2027-01-11"}, "BOB", HOME, T + "set#TaskDates"),
            schedule: (did(change(mop, {rrule: "FREQ=WEEKLY;BYDAY=MO"})), now(mop)),
            byPhone: move(date(1, 12, 17), "BOB", undefined, "update#" + WORK),
            back: move({estimatedCompletionDate: null}, "BOB", undefined, "update#" + WORK)
        }
        // given up for anyone, it stays so as whose turn it is goes away; one who is out of the household has no turn
        const given = add("Sweep the porch", {...saturdays, ...turns("SAM", "BOB")})
        system(() => {
            const [row] = rows(WORK + "Party", {workEffortId: openOf(given)[0]})
            chores.own(() => row.set("thruDate", ec.user.nowTimestamp).update())
        })
        did(change(given, list({SAM: "2027-01-20"}), "BOB", "store#ChoreParticipants"))
        const leaver = add("Rake", {...saturdays, ...turns("LEO", "BOB")})
        const had = now(leaver)
        system(() =>
            rows("mantle.party.HouseholdMember", {partyId: id("LEO")})[0]
                .set("thruDate", ec.user.nowTimestamp)
                .update()
        )
        did(change(leaver, {choreName: "Rake the leaves"}))
        const noDays = {...daily, rrule: "FREQ=DAILY;UNTIL=20270104", firstDueDate: "2027-01-01"}
        return {
            steps,
            moves,
            others: [now(given), had, now(leaver)],
            noDaysLeft: [change(mop, noDays), doing("BOB", HOME, C + "store#Chore", {choreName: "Too late", ...noDays})],
            kept: chore(mop).rrule
        }
    },
    then({steps, moves, others, noDaysLeft, kept}) {
        steps ==
            {
                samAway: "01-09 00:00 BOB",
                bothAway: "01-09 00:00 anyone",
                back: "01-09 00:00 SAM",
                schedule: "01-07 17:00 SAM",
                same: [true, "Mop the hall", "2027-01-07"]
            }
        moves ==
            {
                timed: ["2027-01-09", "10:00", "01-09 10:00"],
                chosenDay: ["2027-01-11", "10:00", "01-11 10:00"],
                schedule: "01-11 10:00 SAM",
                byPhone: ["2027-01-12", null, "01-12 17:00"],
                back: [null, null, "01-07 17:00"]
            }
        others == ["01-09 00:00 anyone turn of SAM", "01-09 00:00 LEO", "01-09 00:00 BOB"]
        noDaysLeft == ["SCHEDULE_OVER", "SCHEDULE_OVER"]
        kept == "FREQ=WEEKLY;BYDAY=MO"
    }
})

feature("the job closes a day that is over, makes what is missing and follows the time zone, each chore on its own", {
    when() {
        const movesOn = {...daily, dueTime: null, passedEnumId: "ChpMovesOn"}
        const cat = add("Feed the cat", {...movesOn, ...turns("SAM", "BOB")})
        const stays = add("Sweep", daily)
        const broken = add("Broken", movesOn)
        const missing = add("Missing", daily)
        const [fed, brokenTime, sweep] = [cat, broken, stays].map(choreId => openOf(choreId)[0])
        const shutChore = id("SHUT_CHORE")
        const spoil = rrule => call("update#" + chores.CHORE, {choreId: broken, rrule})
        system(() => {
            spoil("FREQ=NEVER")
            // one closed past every service, with nothing after it
            const [open] = openOf(missing)
            chores.own(() => task(open).set("statusId", "WeComplete").set("actualCompletionDate", NOON).update())
            make(chores.CHORE, {
                choreId: shutChore,
                organizationPartyId: SHUT,
                choreName: "Shut",
                statusId: "ChoreActive",
                scheduleEnumId: "ChsWhenever",
                assignmentEnumId: "ChaAnyone",
                passedEnumId: "ChpStays",
                revision: 1
            })
        })
        // a rule that cannot be read keeps nobody's Done from standing
        did(done("BOB", broken))
        const zone = settingValue =>
            system(() => {
                call("update#mantle.party.PartySetting", {
                    partyId: HOME,
                    partySettingTypeId: "OrganizationTimeZone",
                    settingValue
                })
                ec.resource.script("component://mr-mantle/service/mantle/party/TimeZones.js").forget()
            })
        const sameDay = [job(), now(missing), now(cat)]
        // ten minutes after midnight, and once more
        at(Date.UTC(2027, 0, 7, 6, 10))
        const overNight = [job(), now(cat), how(fed), now(stays), now(broken), how(brokenTime).slice(0, 3)]
        const twice = job()
        // it stood still for two days; the broken one was put right
        at(NOON + 72 * HOUR)
        system(() => spoil("FREQ=DAILY"))
        const [thursday] = openOf(cat)
        const stoodStill = [job(), now(cat), how(thursday), now(broken)]
        zone("America/Denver")
        const moved = [job(), wall(task(sweep).estimatedCompletionDate, "America/Denver"), occurrence(sweep).timeZone, job()]
        zone(CHICAGO)
        job()
        return {sameDay, overNight, twice, stoodStill, moved, shut: openOf(shutChore)}
    },
    then({sameDay, overNight, twice, stoodStill, moved, shut}) {
        sameDay == [[0, 0, 1], "01-07 08:00 BOB", "01-06 00:00 SAM"]
        overNight ==
            [
                [0, 1, 0],
                "01-07 00:00 BOB",
                ["ChoPassed", null, null, "01-06 23:59", 0],
                "01-06 08:00 BOB",
                "",
                ["ChoDone", "BOB", "BOB"]
            ]
        twice == [0, 0, 0]
        stoodStill == [[0, 1, 1], "01-09 00:00 SAM", ["ChoPassed", null, null, "01-07 23:59", 1], "01-09 00:00 BOB"]
        moved[0][0] > 0
        moved[1] == "01-06 08:00"
        moved[2] == "America/Denver"
        moved[3] == [0, 0, 0]
        shut == []
    }
})

// Calls [service, parameters, person] at the same moment, each in a transaction of its own, a person's in the household: they start as a third transaction holds
// the chore, and it lets go once all of them wait for it. Answers "" for what was done, else its error
const atOnce = (choreId, calls) =>
    parallel(
        calls.length + 1,
        (threadNum, {choreId, calls, HOME, now}) => {
            ec.user.setEffectiveTime(now)
            const waiting = () => {
                const sql = "SELECT count(DISTINCT pid) FROM pg_locks WHERE NOT granted"
                return Number(ec.entity.runSqlStatement("transactional", sql, 1).records[0][0])
            }
            const [service, parameters, username] = threadNum ? calls[threadNum - 1] : []
            login(username || "john.doe")
            ec.artifactExecution.disableAuthz()
            try {
                if (!service) {
                    ec.transaction.runRequireNew(30, "Not held", () => {
                        ec.entity.find("mantle.work.chore.Chore").condition({choreId}).forUpdate(true).one()
                        ec.cache.getCache("mantle.spec.chores").put(choreId, "held")
                        for (let i = 0; i < 300 && waiting() < calls.length; i++) sleep(10)
                    })
                    return ""
                }
                for (let i = 0; i < 300 && !ec.cache.getCache("mantle.spec.chores").get(choreId); i++) sleep(10)
                if (username) ec.resource.script("component://mr-mantle/service/mantle/Access.js").enterHousehold(HOME)
                else logout()
                ec.transaction.runRequireNew(30, "Not done", () => {
                    ec.service.sync().name(service).parameters(parameters).disableAuthz().call()
                    if (ec.message.hasError()) throw new Error(ec.message.getErrorsString())
                })
                return ""
            } catch (error) {
                ec.message.clearErrors()
                return String(error.message)
            }
        },
        {choreId, calls, HOME, now: Number(ec.user.nowTimestamp)},
        {timeout: 30, transaction: false}
    ).slice(1)

feature("two at the same moment make one next time", {
    when() {
        const finish = (choreId, name, service = "update#" + WORK) => [
            service,
            {workEffortId: openOf(choreId)[0], statusId: "WeComplete"},
            id(name)
        ]
        const revision = {expectedRevision: 1}
        const JOB = [C + "run#ChoreAdvance", {}]
        const both = (choreName, callsOf) => {
            const choreId = add(choreName, {...daily, dueTime: null, passedEnumId: "ChpMovesOn"})
            const answers = atOnce(choreId, callsOf(choreId))
            const open = now(choreId)
            const unsaid = rows(chores.OCCURRENCE, {choreId, outcomeEnumId: null}).length
            return {refused: answers.filter(Boolean), open, unsaid}
        }
        const today = {
            done: both("Both done", choreId => [finish(choreId, "BOB"), finish(choreId, "SAM", T + "set#TaskStatus")]),
            changed: both("Done and changed", choreId => [
                finish(choreId, "SAM"),
                [C + "store#Chore", {choreId, ...revision, dueTime: "09:00"}, id("BOB")]
            ]),
            paused: both("Done and paused", choreId => [
                finish(choreId, "SAM"),
                [C + "pause#Chore", {choreId, ...revision}, id("BOB")]
            ])
        }
        // the day after, when each of these is over
        const over = callsOf => choreId => {
            at(NOON + 24 * HOUR)
            return callsOf(choreId)
        }
        const beside = both(
            "Done beside the job",
            over(choreId => [finish(choreId, "SAM"), JOB])
        )
        at(NOON)
        return {
            ...today,
            beside,
            twice: both(
                "The job twice",
                over(() => [JOB, JOB])
            )
        }
    },
    then({done, changed, paused, beside, twice}) {
        done == {refused: [], open: "01-07 00:00 BOB", unsaid: 1}
        changed == {refused: [], open: "01-07 09:00 BOB", unsaid: 1}
        paused == {refused: [], open: "", unsaid: 0}
        // done first it is due tomorrow, passed over first today
        beside.open.replace("01-08", "01-07") == "01-07 00:00 BOB"
        beside.refused == []
        beside.unsaid == 1
        twice == {refused: [], open: "01-07 00:00 BOB", unsaid: 1}
    }
})
