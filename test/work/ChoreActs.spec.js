// What a person does with one time of a household's chore (service/mantle/work/ChoreActs.js; mr-home plan/design-home-auto.md §4.3 to §4.5): who may, that the second of two
// people is told who did it, an act sent twice, a Done that comes after its day passed, and Undo and what stands in its way. Who has it is ChoreHands.spec.js's, what goes by
// the clock ChoreMoments.spec.js's, the rule of the next time ChoreTimes.spec.js's, and the table alone Chores.spec.js's. The people are in ChoreActsFixture.js.
// Run: ./moq test mr-mantle --spec ChoreActs
const prefix = "CHA"
const {
    people,
    id,
    system,
    make,
    HOME,
    OTHER,
    AT_WORK,
    chores,
    times,
    C,
    WORK,
    REMINDER,
    OLD,
    DAY,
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
    did,
    doneBy,
    add,
    openOf,
    opened,
    who,
    now,
    how,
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
    .acts({prefix, artifact: "mantle.spec.ChoreActs", call, login, logout})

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

feature("each act is for whom the table names, and who may not see the chore learns nothing", {
    when() {
        const [sams, swap] = session("SAM", () => {
            const workEffortId = openOf(add("Make the bed", daily, "SAM"))
            return [workEffortId, ask("SAM", workEffortId, "WhkSwap", "CAROL").workHelpRequestId]
        })
        const guests = openOf(add("Water the plants", {...daily, ...turns("DAN", "SAM")}))
        const all = (name, workEffortId, household = HOME) =>
            session(
                name,
                () => [
                    ...["start", "skip", "move", "take", "release", "reopen"].map(verb =>
                        doneBy(name, verb, workEffortId, {}, household)
                    ),
                    did(doing(name, C + "ask#ChoreQuestion", {workEffortId, helpKindEnumId: "WhkSwap"}, household)),
                    did(answer(name, swap, true, {}, household)),
                    doneBy(name, "complete", workEffortId, {}, household)
                ],
                household
            )
        return {
            unseen: [
                [...all("DAN", sams), doneBy("DAN", "give", sams, {toPartyId: id("DAN")})],
                all("FINN", sams, OTHER),
                all("BOB", sams, AT_WORK),
                all("john.doe", sams, AT_WORK),
                all("LEO", sams, AT_WORK)
            ].map(codes => new Set(codes)),
            viewer: all("LEE", sams),
            // of somebody else's chore: "I did it" alone
            member: session("CAROL", () => [
                ...["skip", "move", "release"].map(verb => doneBy("CAROL", verb, sams)),
                doneBy("CAROL", "give", sams, {toPartyId: id("BOB")}),
                doneBy("CAROL", "take", sams),
                did(ask("CAROL", sams, "WhkHelp")),
                doneBy("CAROL", "start", sams),
                doneBy("CAROL", "complete", sams)
            ]),
            arranger: session("BOB", () => [
                doneBy("BOB", "release", guests),
                doneBy("BOB", "move", guests, {dueDate: "2049-01-07"}),
                doneBy("BOB", "skip", guests)
            ]),
            left: [how(sams), who(sams)],
            guest: session("DAN", () => {
                const {next, occurrence} = act("DAN", "complete", guests)
                return [occurrence.state, occurrence.doneByName, next.personList.map(each => each.name)]
            }),
            closed:
                (system(() => call("update#mantle.party.HouseholdProfile", {organizationPartyId: HOME, closedDate: NOON})),
                doneBy("BOB", "start", guests)),
            opened: system(() => call("update#mantle.party.HouseholdProfile", {organizationPartyId: HOME, closedDate: null}))
        }
    },
    then({unseen, viewer, member, arranger, left, guest, closed}) {
        unseen.every(codes => codes.size === 1 && codes.has("RECORD_UNAVAILABLE"))
        viewer == [...Array(7).fill("PERMISSION_DENIED"), "RECORD_UNAVAILABLE", "PERMISSION_DENIED"]
        member == [...Array(4).fill("PERMISSION_DENIED"), "SAM Household mode does this", "PERMISSION_DENIED", true, true]
        arranger == ["PERMISSION_DENIED", true, true]
        left == [["WeComplete", "ChoDone", "CAROL", "CAROL", "01-06 12:00"], "SAM"]
        // Bob is not on the chore, so a guest is not told who skipped it
        guest == ["skipped", null, ["SAM Household mode"]]
        closed == "HOUSEHOLD_CLOSED"
    }
})

feature(
    "a Done says who did it, what comes next and until when it is taken back; a second one, and one sent twice, changes nothing",
    {
        when() {
            const dishes = add("Dishes", {...daily, dueTime: "18:00", ...turns("SAM", "CAROL", "BOB")})
            const first = openOf(dishes)
            const key = {operationKey: prefix + "-1"}
            const sent = session("CAROL", () => [
                act("CAROL", "complete", first, {...key, outcomeNote: "Pans too"}),
                act("CAROL", "complete", first, key)
            ])
            const [{occurrence, next}, again] = sent
            const second = act("SAM", "complete", first)
            const skipped = act("SAM", "skip", first)
            // somebody else takes it back, and what was lost on the way arrives once more
            const undone = act("BOB", "reopen", first)
            const late = act("CAROL", "complete", first, key)
            const [nobodys, taken, others] = opened(["Sweep the porch", "Dust", "Rake"].map(name => [name, anyone]))
            const forOthers = session("SAM", () => [
                doneBy("SAM", "complete", taken, {doneByPartyId: id("CAROL")}),
                doneBy("SAM", "complete", taken, {doneByPartyId: id("FINN")}),
                doneBy("SAM", "complete", taken, {doneByPartyId: id("GRAN")}),
                doneBy("SAM", "start", nobodys),
                doneBy("SAM", "start", nobodys)
            ])
            forOthers.push(doneBy("BOB", "start", nobodys))
            return {
                occurrence: [
                    occurrence.state,
                    nameOf(occurrence.doneByPartyId),
                    nameOf(occurrence.turnPartyId),
                    occurrence.outcomeNote,
                    occurrence.may.undo,
                    wall(occurrence.undoThruDate)
                ],
                next: [next.dueDate, next.dueTime, next.isForAnyone, next.personList.map(each => nameOf(each.partyId))],
                again: [again.isChanged, again.alreadyApplied, JSON.stringify(again.occurrence) === JSON.stringify(occurrence)],
                told: [second, skipped].map(did),
                mayUndo: second.occurrence.may.undo,
                undone: [did(undone), undone.occurrence.state, now(dishes)],
                late: [late.alreadyApplied, late.occurrence.state],
                forOthers,
                started: [task(nobodys).statusId, who(nobodys)],
                gran: how(taken),
                // whoever arranges the chores may say it was somebody else
                corrected: [doneBy("BOB", "complete", others, {doneByPartyId: id("CAROL")}), how(others).slice(2, 4)]
            }
        },
        then({occurrence, next, again, told, mayUndo, undone, late, forOthers, started, gran, corrected}) {
            occurrence == ["done", "CAROL", "SAM", "Pans too", true, "01-07 23:59"]
            next == ["2049-01-07", "18:00", false, ["CAROL"]]
            again == [true, true, true]
            told == ["CAROL Household mode did this", "CAROL Household mode did this"]
            mayUndo == false
            undone == [true, "todo", "01-06 18:00 SAM"]
            late == [true, "todo"]
            forOthers.slice(0, 4) == ["PERMISSION_DENIED", "PARTY_UNAVAILABLE", true, true]
            forOthers.slice(4) == ["You have started this already", "Somebody works on this already"]
            started == ["WeInProgress", "SAM"]
            gran == ["WeComplete", "ChoDone", "GRAN", "SAM", "01-06 12:00"]
            corrected == [true, ["CAROL", "BOB"]]
        }
    }
)

feature("when it was pressed counts, and a day that passed takes a Done or a Skip from before it", {
    when() {
        const bins = more => add("Bins", {...daily, passedEnumId: "ChpMovesOn", ...turns("SAM", "BOB"), ...more})
        const [kept, late, skipped, before] = session("BOB", () => [bins({passedEnumId: "ChpStays"}), bins(), bins(), bins()])
        const [keptTime, lateTime, skippedTime, beforeTime] = [kept, late, skipped, before].map(openOf)
        const evening = Date.UTC(2049, 0, 7, 5, 50)
        // of the page that Skip is pressed on. That the day passed meanwhile is no reason to refuse it
        const expectedRevision = Number(time(skippedTime).revision)
        // twenty minutes after midnight; the job has been there at ten past
        at(evening + 20 * 60000)
        job()
        const next = openOf(late)
        at(evening + 30 * 60000)
        const pressedDate = String(evening)
        const sent = session("SAM", () => ({
            kept: doneBy("SAM", "complete", keptTime, {pressedDate}),
            // before the time was made
            early: act("SAM", "complete", beforeTime, {pressedDate: 1}).occurrence.state,
            done: act("SAM", "complete", lateTime, {pressedDate}),
            skip: doneBy("SAM", "skip", skippedTime, {pressedDate, outcomeNote: "Away", expectedRevision}),
            again: doneBy("SAM", "complete", lateTime, {pressedDate}),
            unread: ["start", "complete", "skip"].map(verb => doneBy("SAM", verb, next, {pressedDate: "yesterday"})),
            // before the one before it was done
            after: doneBy("SAM", "complete", next, {pressedDate: 1})
        }))
        // after now, of the one after a time that was closed
        const ahead = [openOf(skipped), openOf(before)]
        const late2 = [
            doneBy("SAM", "complete", ahead[0], {pressedDate: evening + 10 * DAY}),
            doneBy("SAM", "complete", ahead[1], {pressedDate: " "}),
            ...ahead.map(each => how(each)[4])
        ]
        const notInTime = bins()
        const [passed] = [openOf(notInTime)]
        at(evening + 2 * DAY)
        job()
        return {
            kept: [sent.kept, how(keptTime), now(kept)],
            early: [sent.early, Number(time(beforeTime).doneDate) === Number(task(beforeTime).createdDate)],
            done: [
                sent.done.isChanged,
                how(lateTime),
                wall(task(lateTime).actualCompletionDate),
                sent.done.next.workEffortId === next
            ],
            skip: [sent.skip, how(skippedTime), time(skippedTime).outcomeNote],
            again: sent.again,
            unread: sent.unread,
            after: [sent.after, how(next)[4]],
            late2,
            passed: [
                doneBy("SAM", "complete", passed),
                doneBy("BOB", "complete", passed, {pressedDate: evening + 2 * DAY}),
                doneBy("BOB", "reopen", passed),
                how(passed)[1]
            ],
            others: doneBy("BOB", "reopen", lateTime)
        }
    },
    then({kept, early, done, skip, again, unread, after, late2, passed, others}) {
        kept == [true, ["WeComplete", "ChoDone", "SAM", "SAM", "01-06 23:50"], "01-07 00:00 BOB"]
        early == ["done", true]
        done == [true, ["WeComplete", "ChoDone", "SAM", "SAM", "01-06 23:50"], "01-06 23:50", true]
        skip == [true, ["WeCancelled", "ChoSkipped", "SAM", "SAM", "01-06 23:50"], "Away"]
        again == "You have done this already"
        unread == Array(3).fill("DATE_INVALID")
        after == [true, "01-06 23:50"]
        late2 == [true, true, "01-07 00:20", "01-07 00:20"]
        passed == ["The day for this is over", "The day for this is over", "NOTHING_TO_UNDO", "ChoPassed"]
        others == "UNDO_OVER"
    }
})

feature("Undo gives it back to do, until the next day ends or somebody has done something about the next one", {
    when() {
        const soon = () => at(Number(ec.user.nowTimestamp) + 60000)
        const place = (name, thruDate) =>
            system(() =>
                rows("mantle.party.HouseholdMember", {partyId: id(name)})[0]
                    .set("thruDate", thruDate)
                    .update()
            )
        // One done, and what Undo says after something was done about the next one: each in a transaction that is taken back
        const sams = {...daily, ...one("SAM")}
        const [done, before, first, second, theirs, taken, others, helped] = opened([
            ...["Vacuum", "Renamed", "Long ago", "Yesterday"].map(name => [name, sams]),
            ...[turns("CAROL", "SAM"), anyone, turns("SAM", "CAROL"), turns("CAROL", "BOB")].map(people => [
                "Left",
                {...daily, ...people}
            ])
        ])
        const next = act("SAM", "complete", done).next.workEffortId
        soon()
        const said = change => {
            let answer = null
            try {
                ec.transaction.runRequireNew(60, "Taken back", () => {
                    change()
                    answer = times.undoOf(times.hold(done)).reason || "to do"
                    throw new Error("It was only asked")
                })
            } catch (error) {
                if (!answer) throw error
            }
            return answer
        }
        const all = changes => Object.fromEntries(Object.entries(changes).map(([name, change]) => [name, said(change)]))
        const write = fields => () => chores.own(() => call("update#" + WORK, {workEffortId: next, ...fields}))
        const nothing = said(() => null)
        const touched = {
            ...session("SAM", () =>
                all({
                    started: () => act("SAM", "start", next),
                    done: () => act("SAM", "complete", next),
                    moved: () => act("SAM", "move", next, {dueDate: "2049-01-08"}),
                    released: () => act("SAM", "release", next),
                    // a question that was taken back too
                    asked: () => {
                        const {workHelpRequestId} = ask("SAM", next, "WhkHelp")
                        doing("SAM", "mantle.work.HelpServices.withdraw#WorkHelp", {workHelpRequestId})
                    }
                })
            ),
            ...session("BOB", () =>
                all({
                    noted: () => doing("BOB", T + "add#TaskComment", {workEffortId: next, body: "Use the blue one"}),
                    named: () => doing("BOB", T + "update#Task", {workEffortId: next, workEffortName: "Other"}),
                    urgent: () => doing("BOB", T + "update#Task", {workEffortId: next, priority: 1})
                })
            ),
            ...system(() =>
                all({
                    begun: write({percentComplete: 20}),
                    dated: write({actualStartDate: NOON}),
                    // a mail that is older than the closing, linked to it since
                    mailed: () => {
                        const communicationEventId = id("MAIL")
                        make("mantle.party.communication.CommunicationEvent", {communicationEventId, entryDate: NOON - DAY})
                        make(WORK + "CommEvent", {workEffortId: next, communicationEventId})
                    },
                    filed: () => make(WORK + "Content", {workEffortId: next, contentLocation: "dbresource://note.txt"}),
                    reminded: () =>
                        make(REMINDER, {workEffortId: next, partyId: id("SAM"), reminderSeqId: "01", offsetMinutes: 5})
                })
            )
        }
        // the service refuses by the same, and a chore that was changed itself is in step again; the one that it withdrew is not to do
        const [refused, after] = session("SAM", () => {
            doneBy("SAM", "start", next)
            return [doneBy("SAM", "reopen", done), act("SAM", "complete", before).next.workEffortId]
        })
        const {choreId} = time(before)
        const expectedRevision = Number(chore(choreId).revision)
        doing("BOB", C + "store#Chore", {choreId, expectedRevision, choreName: "Renamed later", dueTime: "09:00"})
        const [inStep, withdrawn] = session("SAM", () => [
            [doneBy("SAM", "reopen", before), now(choreId), openOf(choreId) === before, task(before).workEffortName],
            ["start", "complete", "skip", "take"].map(verb => doneBy("SAM", verb, after))
        ])
        // the place of who had it, of who took it and of who has the next one ended: it is for whose turn it is, or for anyone
        session("CAROL", () => [
            act("CAROL", "take", taken),
            act("CAROL", "complete", taken),
            act("CAROL", "complete", theirs),
            act("CAROL", "complete", others)
        ])
        // one that Sam helped with, and did
        answer("SAM", ask("CAROL", helped, "WhkHelp", "SAM").workHelpRequestId)
        doneBy("SAM", "complete", helped)
        place("CAROL", ec.user.nowTimestamp)
        const left = session("BOB", () => [theirs, taken, others, helped].map(each => [doneBy("BOB", "reopen", each), who(each)]))
        place("CAROL", null)
        // for anyone, by who took it and by who did it at once; what was worked on is to do
        const back = session("SAM", () => {
            const [mine, anyones] = ["Mine", "Anyones"].map(name => openOf(add(name, anyone, "SAM")))
            act("SAM", "start", mine)
            return [mine, anyones].map(workEffortId => {
                act("SAM", "complete", workEffortId)
                const had = who(workEffortId)
                const {occurrence, next} = act("SAM", "reopen", workEffortId)
                return [had, occurrence.state, who(workEffortId), next]
            })
        })
        const by = session("SAM", () => [first, second].map(workEffortId => doneBy("SAM", "skip", workEffortId)))
        const notTheirs = doneBy("CAROL", "reopen", first)
        const [old, undone] = session("BOB", () => [
            doneBy("BOB", "reopen", second, {expectedRevision: 1}),
            doneBy("BOB", "reopen", second)
        ])
        const [again, listed] = session("SAM", () => [
            doneBy("SAM", "reopen", second),
            Array.from(doing("SAM", C + "find#MyChores", {}).occurrenceList).find(row => row.workEffortId === first)?.may.undo
        ])
        const twice = [undone, again]
        at(Date.UTC(2049, 0, 8, 6))
        const tooLate = doneBy("SAM", "reopen", first)
        return {nothing, touched, refused, inStep, withdrawn, left, back, by, notTheirs, old, twice, listed, tooLate}
    },
    then({nothing, touched, refused, inStep, withdrawn, left, back, by, notTheirs, old, twice, listed, tooLate}) {
        nothing == "to do"
        Object.keys(touched).length == 13
        Object.entries(touched).filter(([, said]) => said !== "CHANGED_SINCE") == []
        refused == "CHANGED_SINCE"
        inStep == [true, "01-06 09:00 SAM", true, "Renamed later"]
        withdrawn == Array(4).fill("NOT_TO_DO")
        left ==
            [
                [true, "SAM"],
                [true, "anyone"],
                [true, "SAM"],
                [true, "BOB+SAM"]
            ]
        back ==
            [
                ["SAM", "todo", "SAM", null],
                ["SAM", "todo", "anyone", null]
            ]
        by == [true, true]
        notTheirs == "PERMISSION_DENIED"
        old == OLD
        twice == [true, "This is to do already"]
        listed == true
        tooLate == "UNDO_OVER"
    }
})

feature("a Skip from a page that is older than a start closes nothing and says so", {
    when() {
        const [mop] = opened([["Mop later", one("SAM")]])
        const read = Number(time(mop).revision)
        const started = doneBy("SAM", "start", mop)
        const older = act("BOB", "skip", mop, {expectedRevision: read})
        const left = [older.isStale, older.message, task(mop).statusId, time(mop).outcomeEnumId]
        const newer = doneBy("BOB", "skip", mop, {expectedRevision: Number(time(mop).revision)})
        return {started, left, newer, told: doneBy("SAM", "skip", mop, {expectedRevision: read})}
    },
    then({started, left, newer, told}) {
        started == true
        left == [true, OLD, "WeInProgress", null]
        newer == true
        // one that is closed says who closed it, as ever
        told == "BOB Household mode skipped this"
    }
})
