// What of a household's chores goes by the clock (service/mantle/work/ChoreActs.js, ChoreTimes.js, Chores.js; mr-home plan/design-home-auto.md §4.3 to §4.5): each person's own reminder,
// the next days of a schedule before it is saved, and two people, or one and the job, at the same moment. The people are in ChoreActsFixture.js.
// Run: ./moq test mr-mantle --spec ChoreMoments
const prefix = "CHM"
const {
    people,
    id,
    system,
    make,
    HOME,
    OTHER,
    chores,
    times,
    C,
    WORK,
    HELP,
    REMINDER,
    CHICAGO,
    HOUR,
    NOON,
    rows,
    nameOf,
    chore,
    task,
    time,
    at,
    wall,
    session,
    doing,
    act,
    doneBy,
    add,
    openOf,
    opened,
    now,
    daily,
    anyone,
    one,
    turns,
    ask,
    answer,
    job,
    T
} = ec.resource
    .script("component://mr-mantle/test/work/ChoreActsFixture.js")
    .acts({prefix, artifact: "mantle.spec.ChoreMoments", call, login, logout})

spec({
    setupSpec() {
        people()
    },
    setup() {
        at(NOON)
    },
    cleanup() {
        ec.message.clearErrors()
        at(null)
    }
})

// Calls [service, parameters, person] at the same moment, each in a transaction of its own, a person's in the household. They wait one after the other for a
// third that holds the chore, so the first is first. Answers of each its refusal, or whether it changed anything, and what the job answers as ""
const atOnce = (choreId, calls) =>
    parallel(
        calls.length + 1,
        (threadNum, {choreId, calls, HOME, now}) => {
            ec.user.setEffectiveTime(now)
            const until = test => {
                for (let i = 0; i < 300 && !test(); i++) sleep(10)
                return test()
            }
            const waiting = () => {
                const sql = "SELECT count(DISTINCT pid) FROM pg_locks WHERE NOT granted"
                return Number(ec.entity.runSqlStatement("transactional", sql, 1).records[0][0])
            }
            const [service, parameters, username] = threadNum ? calls[threadNum - 1] : []
            login(username || "john.doe")
            ec.artifactExecution.disableAuthz()
            const held = ec.cache.getCache("mantle.spec.choreActs")
            try {
                if (!service) {
                    let all = false
                    ec.transaction.runRequireNew(30, "Not held", () => {
                        ec.entity.find("mantle.work.chore.Chore").condition({choreId}).forUpdate(true).one()
                        all = until(() => {
                            const count = waiting()
                            held.put(choreId, count + 1)
                            return count >= calls.length
                        })
                    })
                    return all ? "" : "They did not all wait for the chore"
                }
                until(() => Number(held.get(choreId) || 0) >= threadNum)
                if (username) ec.resource.script("component://mr-mantle/service/mantle/Access.js").enterHousehold(HOME)
                else logout()
                return ec.transaction.runRequireNew(30, "Not done", () => {
                    const out = ec.service.sync().name(service).parameters(parameters).disableAuthz().call() || {}
                    if (ec.message.hasError()) throw new Error(ec.message.getErrorsString())
                    return out.message || (out.isChanged === undefined ? "" : String(out.isChanged))
                })
            } catch (error) {
                ec.message.clearErrors()
                return String(error.message).replace(/^[^]*?\b([A-Z]+_[A-Z_]+): [^]*$/, "$1")
            }
        },
        {choreId, calls, HOME, now: Number(ec.user.nowTimestamp)},
        {timeout: 30, transaction: false}
    )

// A merge of Bob, who added a chore and asks about it, into Lee, beside a Done of it that comes after the merge had the chore. The merge is taken back
function beside() {
    at(NOON)
    const choreId = add("Merged", {...daily, ...one("SAM")})
    const workEffortId = openOf(choreId)
    system(() =>
        make(HELP, {
            recordEntityName: WORK,
            recordId: workEffortId,
            helpKindEnumId: "WhkHelp",
            organizationPartyId: HOME,
            askedByPartyId: id("BOB"),
            fromDate: NOON
        })
    )
    const work = (threadNum, {choreId, workEffortId, HOME, now, people}) => {
        ec.user.setEffectiveTime(now)
        const until = test => {
            for (let i = 0; i < 300 && !test(); i++) sleep(10)
        }
        const script = path => ec.resource.script("component://mr-mantle/service/mantle/" + path)
        const held = ec.cache.getCache("mantle.spec.choreActs")
        const [lee, bob, sam] = people
        login(threadNum ? sam : "john.doe")
        ec.artifactExecution.disableAuthz()
        let merged = null
        try {
            if (!threadNum)
                return ec.transaction.runRequireNew(30, "Not merged", () => {
                    script("work/ChorePlaces.js").mergeParties(lee, bob)
                    held.put(choreId, 1)
                    const sql = "SELECT count(DISTINCT pid) FROM pg_locks WHERE NOT granted"
                    until(() => Number(ec.entity.runSqlStatement("transactional", sql, 1).records[0][0]) > 0)
                    script("work/WorkHelp.js").mergeParties(lee, bob)
                    merged = "merged"
                    throw new Error("It was only tried")
                })
            until(() => held.get(choreId))
            script("Access.js").enterHousehold(HOME)
            return ec.transaction.runRequireNew(30, "Not done", () => {
                const service = "mantle.work.ChoreServices.complete#ChoreOccurrence"
                const {isChanged} = ec.service.sync().name(service).parameters({workEffortId}).disableAuthz().call() || {}
                if (ec.message.hasError()) throw new Error(ec.message.getErrorsString())
                return String(isChanged)
            })
        } catch (error) {
            ec.message.clearErrors()
            return merged || String(error.message).slice(0, 200)
        }
    }
    const people = ["LEE", "BOB", "SAM"].map(id)
    const about = {choreId, workEffortId, HOME, now: NOON, people}
    return Array.from(parallel(2, work, about, {timeout: 30, transaction: false}))
}

feature("each person's own reminder goes with the time that they have, and its notice does not name the chore", {
    when() {
        const walk = add("Walk the dog", {...daily, dueTime: "18:00", ...turns("SAM", "BOB")})
        const first = openOf(walk)
        const remind = (name, more) => doing(name, C + "store#ChoreReminder", {choreId: walk, ...more}).error || true
        const of = workEffortId =>
            rows(REMINDER, {workEffortId}, "partyId").map(row =>
                [nameOf(row.partyId), Number(row.offsetMinutes), !!row.sentDate].join(" ")
            )
        const steps = {
            set: [remind("SAM", {reminderMinutes: 30}), remind("BOB", {reminderTime: "07:15"}), of(first)],
            passed: (remind("SAM", {reminderTime: "07:15"}), of(first)),
            moved: (act("SAM", "move", first, {dueDate: "2049-01-08", dueTime: "08:00"}), of(first)),
            byPhone:
                (doing("SAM", T + "update#Task", {workEffortId: first, estimatedCompletionDate: Date.UTC(2049, 0, 8, 21)}),
                of(first))
        }
        const {workHelpRequestId} = ask("SAM", first, "WhkSwap", "BOB")
        answer("BOB", workHelpRequestId)
        steps.swapped = of(first)
        steps.next = of(act("BOB", "complete", first).next.workEffortId)
        // on a day with no time of day, whose start is over by then
        const bed = add("Make the bed", {...daily, ...one("SAM")})
        doing("SAM", C + "store#ChoreReminder", {choreId: bed, reminderTime: "13:00"})
        const send = () => {
            system(() => call("mantle.work.EventServices.send#DueReminders", {}))
            return rows("moqui.security.user.NotificationMessageByUser", {topic: "WorkEffortReminder"})
                .filter(row => row.userId.startsWith(prefix))
                .map(row => [nameOf(row.userId), row.titleText, /bed/i.test(row.messageJson)].join())
        }
        // moved to a moment that is over, with the same time before it
        const [soupTime, catTime, ironTime] = opened([
            ["Soup", {...daily, dueTime: "12:10", firstDueDate: "2049-01-07", ...one("SAM")}],
            ...["Feed the cat", "Iron"].map(name => [name, {...daily, dueTime: "18:00", ...one("SAM")}])
        ])
        // and done before its moment and taken back after it, and one whose moment is as it was when its date is another
        const over = session("SAM", () => {
            const reminded = (workEffortId, more) =>
                doing("SAM", C + "store#ChoreReminder", {choreId: time(workEffortId).choreId, ...more})
            reminded(soupTime, {reminderMinutes: 30})
            const was = of(soupTime)
            act("SAM", "move", soupTime, {dueDate: "2049-01-06"})
            for (const each of [catTime, ironTime]) reminded(each, {reminderTime: "12:30"})
            doneBy("SAM", "complete", catTime)
            return [was, of(soupTime)]
        })
        const sent = [send()]
        at(NOON + HOUR / 2)
        session("SAM", () => {
            act("SAM", "move", ironTime, {dueDate: "2049-01-06", dueTime: "20:00"})
            over.push(of(ironTime))
            doneBy("SAM", "complete", ironTime)
        })
        at(NOON + HOUR)
        doneBy("SAM", "reopen", catTime)
        over.push(of(catTime))
        // what is just due stays for the job to send
        system(() => ec.transaction.runRequireNew(60, "Not settled", () => chores.own(() => times.settle(bed))))
        sent.push(send(), send())
        remind("BOB", {})
        // the household moves east, and the job the due time with it, to a moment that is over
        const zoned = add("Lock up", {...daily, dueTime: "18:00", ...one("SAM")})
        doing("SAM", C + "store#ChoreReminder", {choreId: zoned, reminderMinutes: 30})
        const moveTo = settingValue => {
            system(() =>
                rows("mantle.party.PartySetting", {partyId: HOME, partySettingTypeId: "OrganizationTimeZone"})[0]
                    .set("settingValue", settingValue)
                    .update()
            )
            job()
        }
        moveTo("Europe/Berlin")
        over.push([wall(task(openOf(zoned)).estimatedCompletionDate), ...of(openOf(zoned))])
        moveTo(CHICAGO)
        return {steps, off: of(openOf(walk)), bed: of(openOf(bed)), over, sent}
    },
    then({steps, off, bed, over, sent}) {
        over == [["SAM 30 false"], ["SAM 30 true"], ["SAM 450 false"], ["SAM 330 true"], ["01-06 11:00", "SAM 30 true"]]
        steps ==
            {
                set: [true, true, ["SAM 30 false"]],
                passed: ["SAM 645 true"],
                moved: ["SAM 45 true"],
                byPhone: ["SAM 465 true"],
                swapped: ["BOB 465 false"],
                next: ["BOB 645 false"]
            }
        off == []
        bed == ["SAM -780 true"]
        sent == [[], ["SAM,Reminder: A chore, due today,false"], ["SAM,Reminder: A chore, due today,false"]]
    }
})

feature("the next days of a schedule are told before it is saved, and a chore of which nothing was done can be taken away", {
    when() {
        at(NOON)
        const weekly = {scheduleEnumId: "ChsDays", rrule: "FREQ=WEEKLY;BYDAY=SA"}
        const [plain, started, used] = [
            ["Swept", weekly],
            ["Mopped", weekly],
            ["Dusted", {...weekly, rrule: "FREQ=DAILY"}]
        ].map(given => add(...given))
        act("BOB", "start", openOf(started))
        const dates = (name, p, household = HOME) => {
            const {error, dateList, isFromNext} = doing(name, C + "find#ChoreDates", p, household)
            return error || Array.from(dateList).join() + (isFromNext ? " from next" : "")
        }
        const other = {scheduleEnumId: "ChsDays", rrule: "FREQ=WEEKLY;BYDAY=MO"}
        const told = session("BOB", () => [
            dates("BOB", weekly),
            dates("BOB", {scheduleEnumId: "ChsDays", rrule: "FREQ=MONTHLY;BYMONTHDAY=-1", dateCount: 4}),
            dates("BOB", {
                scheduleEnumId: "ChsAfterDone",
                intervalQuantity: 3,
                intervalUomId: "TF_wk",
                firstDueDate: "2049-01-20"
            }),
            dates("BOB", {scheduleEnumId: "ChsWhenever"}),
            dates("BOB", {scheduleEnumId: "ChsDays", rrule: ""}),
            dates("BOB", {choreId: plain}),
            dates("BOB", {choreId: plain, ...other}),
            dates("BOB", {choreId: started, ...other})
        ])
        const hidden = dates("FINN", {choreId: plain}, OTHER)
        const remove = (name, choreId) =>
            doing(name, C + "delete#Chore", {choreId, expectedRevision: chore(choreId).revision}).error || "gone"
        const [timeOfPlain] = [openOf(plain)]
        const refused = [remove("SAM", plain), remove("DAN", plain)]
        doing("BOB", C + "pause#Chore", {choreId: plain, expectedRevision: chore(plain).revision})
        doing("BOB", C + "resume#Chore", {choreId: plain, expectedRevision: chore(plain).revision})
        const removed = remove("BOB", plain)
        act("BOB", "skip", openOf(used))
        const kept = remove("BOB", used)
        const left = [chores.CHORE, chores.PARTICIPANT, chores.OCCURRENCE].map(entity => rows(entity, {choreId: plain}).length)
        const tasks = [WORK, WORK + "Party"].map(entity => rows(entity, {workEffortId: timeOfPlain}).length)
        return {told, hidden, refused, removed, kept, left, tasks}
    },
    then({told, hidden, refused, removed, kept, left, tasks}) {
        told ==
            [
                "2049-01-09,2049-01-16,2049-01-23",
                "2049-01-31,2049-02-28,2049-03-31,2049-04-30",
                "2049-01-20,2049-02-10,2049-03-03",
                "",
                "SCHEDULE_REQUIRED",
                "2049-01-09,2049-01-16,2049-01-23",
                "2049-01-11,2049-01-18,2049-01-25",
                "2049-01-11,2049-01-18,2049-01-25 from next"
            ]
        hidden == "RECORD_UNAVAILABLE"
        refused == ["PERMISSION_DENIED", "RECORD_UNAVAILABLE"]
        removed == "gone"
        kept == "CHORE_DONE"
        left == [0, 0, 0]
        tasks == [0, 0]
    }
})

feature("two at the same moment: the second finds what the first did, and one time is open", {
    when() {
        const CALL = (verb, name, workEffortId, more = {}) => [C + verb + "#ChoreOccurrence", {workEffortId, ...more}, id(name)]
        const JOB = [C + "run#ChoreAdvance", {}]
        const both = (choreName, callsOf, {before = () => null, later = 0, ...more} = {}) => {
            at(NOON)
            const choreId = add(choreName, {...daily, ...turns("SAM", "BOB"), ...more})
            const first = openOf(choreId)
            const given = before(first)
            at(NOON + later)
            const said = atOnce(choreId, callsOf(first, given))
            return [said.filter(Boolean).join(), time(first).outcomeEnumId, now(choreId)].join("; ")
        }
        const movesOn = {passedEnumId: "ChpMovesOn"}
        const asked = {before: first => ask("SAM", first, "WhkSwap").workHelpRequestId}
        const YES = (workHelpRequestId, name) => [C + "answer#ChoreQuestion", {workHelpRequestId, isAgreed: true}, id(name)]
        return {
            answered: both("Two yes", (first, question) => [YES(question, "CAROL"), YES(question, "BOB")], asked),
            merged: beside(),
            done: both("Done twice", first => [CALL("complete", "SAM", first), CALL("complete", "CAROL", first)]),
            same: both("Sent twice", first => {
                const key = {operationKey: prefix + "-3"}
                return [CALL("complete", "SAM", first, key), CALL("complete", "SAM", first, key)]
            }),
            taken: both("Taken twice", first => [CALL("take", "SAM", first), CALL("take", "CAROL", first)], anyone),
            moved: both("Done and moved", first => [
                CALL("complete", "CAROL", first),
                CALL("move", "SAM", first, {dueDate: "2049-01-10"})
            ]),
            undone: both("Undo and the job", first => [CALL("reopen", "SAM", first), JOB], {
                ...movesOn,
                // the next one has another zone than its chore, for which the job waits for the chore as Undo does
                before: first => {
                    const {workEffortId} = act("SAM", "complete", first).next
                    system(() =>
                        chores.own(() => call("update#" + chores.OCCURRENCE, {workEffortId, timeZone: "America/New_York"}))
                    )
                },
                later: 13 * HOUR
            }),
            swapped: both(
                "Swap and Done",
                (first, workHelpRequestId) => [
                    CALL("complete", "SAM", first),
                    [C + "answer#ChoreQuestion", {workHelpRequestId, isAgreed: true}, id("CAROL")]
                ],
                {before: first => ask("SAM", first, "WhkSwap", "CAROL").workHelpRequestId}
            ),
            swappedFirst: both(
                "Done and swap",
                (first, workHelpRequestId) => [
                    [C + "answer#ChoreQuestion", {workHelpRequestId, isAgreed: true}, id("CAROL")],
                    CALL("complete", "SAM", first)
                ],
                {before: first => ask("SAM", first, "WhkSwap", "CAROL").workHelpRequestId}
            )
        }
    },
    then({answered, merged, done, same, taken, moved, undone, swapped, swappedFirst}) {
        answered == "true,ANSWERED_ALREADY; ; 01-06 00:00 CAROL"
        merged == ["merged", "true"]
        done == "true,SAM Household mode did this; ChoDone; 01-07 00:00 BOB"
        same == "true,true; ChoDone; 01-07 00:00 BOB"
        taken == "true,SAM Household mode does this; ; 01-06 00:00 SAM"
        moved == "true,CAROL Household mode did this; ChoDone; 01-07 00:00 BOB"
        // Wednesday's was not done after all, and its day is over: the job closes it, on that day
        undone == "true; ChoPassed; 01-07 00:00 BOB"
        swapped == "true,QUESTION_ENDED; ChoDone; 01-07 00:00 BOB"
        swappedFirst == "true,true; ChoDone; 01-07 00:00 BOB"
    }
})
