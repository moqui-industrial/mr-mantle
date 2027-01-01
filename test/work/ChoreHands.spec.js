// Who has one time of a household's chore (service/mantle/work/ChoreActs.js, ChorePeople.js; mr-home plan/design-home-auto.md §4.3, §4.4): it is moved, taken, given up, given to
// somebody else and swapped, somebody helps with it, and a page offers whom the services take. The people are in ChoreActsFixture.js.
// Run: ./moq test mr-mantle --spec ChoreHands
const prefix = "CHH"
const {
    people,
    id,
    system,
    make,
    as,
    HOME,
    OTHER,
    chores,
    C,
    WORK,
    MEMBER_APP,
    memberId,
    OLD,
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
    isOver
} = ec.resource
    .script("component://mr-mantle/test/work/ChoreActsFixture.js")
    .acts({prefix, artifact: "mantle.spec.ChoreHands", call, login, logout})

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

feature("one time is moved, taken and given up, and the schedule and the turns stay", {
    when() {
        const mop = add("Mop", {...daily, rrule: "FREQ=WEEKLY;BYDAY=SA", dueTime: "09:00", ...turns("SAM", "BOB")})
        const first = openOf(mop)
        const read = Number(time(first).revision)
        const move = (name, more) => {
            const out = act(name, "move", first, more)
            return out.error || wall(task(first).estimatedCompletionDate)
        }
        const moves = session("SAM", () => [
            move("SAM", {dueDate: "2049-01-11"}),
            move("SAM", {dueDate: "2049-01-12", dueTime: "17:30"}),
            // of an older page, which changes nothing and says so
            move("SAM", {dueDate: "2049-01-13", expectedRevision: read}),
            move("SAM", {dueDate: "2049-01-05"}),
            move("SAM", {dueDate: "2049-01-10", dueTime: "9"}),
            move("SAM", {})
        ])
        const older = doneBy("SAM", "move", first, {dueDate: "2049-01-13", expectedRevision: read})
        const freezer = openOf(add("Defrost", anyone))
        const undated = session("BOB", () => [
            doneBy("BOB", "move", freezer, {dueTime: "10:00"}),
            act("BOB", "move", freezer, {dueDate: "2049-01-07"}).occurrence.dueDate
        ])
        const swap = ask("SAM", first, "WhkSwap", "BOB").workHelpRequestId
        const key = {operationKey: prefix + "-2"}
        doneBy("SAM", "start", first)
        const givenUp = [
            doneBy("SAM", "release", first, key),
            who(first),
            task(first).statusId,
            nameOf(time(first).turnPartyId),
            isOver(swap)
        ]
        const taken = [
            doneBy("CAROL", "take", first),
            doneBy("CAROL", "take", first),
            doneBy("BOB", "take", first),
            act("SAM", "release", first, key).alreadyApplied,
            who(first)
        ]
        // Sam's turn is used, whoever does it
        const after = act("CAROL", "complete", first).next
        // a guest who gives it up sees it no more, and may still ask whether they did
        const guests = openOf(add("Walk the dog", {...daily, ...turns("SAM", "BOB")}))
        const {workHelpRequestId} = ask("SAM", guests, "WhkSwap")
        system(() => make(chores.PARTICIPANT, {choreId: time(guests).choreId, partyId: id("DAN"), fromDate: 0, sequenceNum: 9}))
        const yes = {operationKey: prefix + "-4"}
        const guest = [did(answer("DAN", workHelpRequestId, true, yes)), who(guests)]
        system(() => rows(chores.PARTICIPANT, {partyId: id("DAN"), choreId: time(guests).choreId})[0].delete())
        guest.push(
            ...session("DAN", () => {
                // theirs is this time alone, and not the one after it
                const {occurrence, next} = act("DAN", "complete", guests)
                doneBy("DAN", "reopen", guests)
                const out = act("DAN", "release", guests, key)
                const again = answer("DAN", workHelpRequestId, true, yes)
                return [
                    occurrence.state,
                    next,
                    out.isChanged,
                    out.occurrence,
                    act("DAN", "release", guests, key).alreadyApplied,
                    doneBy("DAN", "take", guests),
                    did(answer("DAN", workHelpRequestId, true)),
                    [again.isAgreed, again.isChanged, again.alreadyApplied, again.message, again.occurrence, again.next]
                ]
            })
        )
        return {
            moves,
            older,
            undated,
            givenUp,
            taken,
            after: [after.dueDate, after.personList.map(each => nameOf(each.partyId))],
            guest
        }
    },
    then({moves, older, undated, givenUp, taken, after, guest}) {
        moves == ["01-11 09:00", "01-12 17:30", "01-12 17:30", "DATE_PASSED", "TIME_INVALID", "01-09 09:00"]
        older == OLD
        undated == ["DATE_REQUIRED", "2049-01-07"]
        givenUp == [true, "anyone", "WeInPlanning", "SAM", true]
        taken == [true, "You have this already", "CAROL Household mode does this", true, "CAROL"]
        after == ["2049-01-16", ["BOB"]]
        guest.slice(0, 4) == [true, "DAN", "done", null]
        guest.slice(4, 9) == [true, null, true, "RECORD_UNAVAILABLE", "RECORD_UNAVAILABLE"]
        guest[9] == [true, true, true, null, null, null]
    }
})

feature("who arranges the chores gives one time to somebody else, and the schedule and the turns stay", {
    when() {
        const mop = add("Mop given", {...daily, ...turns("SAM", "CAROL", "DAN")})
        const first = openOf(mop)
        const [swap, helps] = session("SAM", () => [ask("SAM", first, "WhkSwap"), ask("SAM", first, "WhkHelp", "CAROL")])
        answer("CAROL", helps.workHelpRequestId)
        doneBy("SAM", "start", first)
        const both = who(first)
        const key = {toPartyId: id("DAN"), expectedRevision: Number(time(first).revision), operationKey: prefix + "-GIVE"}
        const given = session("BOB", () => [
            doneBy("BOB", "give", first, {toPartyId: id("SAM")}),
            doneBy("BOB", "give", first, key),
            act("BOB", "give", first, key).alreadyApplied
        ])
        const after = [who(first), task(first).statusId, nameOf(time(first).turnPartyId), isOver(swap.workHelpRequestId)]
        act("DAN", "complete", first)
        return {
            both,
            given,
            after,
            next: now(mop),
            late: doneBy("BOB", "give", first, {toPartyId: id("SAM")})
        }
    },
    then({both, given, after, next, late}) {
        both == "CAROL+SAM"
        given == ["SAM Household mode has this already", true, true]
        after == ["DAN", "WeInPlanning", "SAM", true]
        // whose turn is next is as it was
        next == "01-07 00:00 CAROL"
        late == "DAN Household mode did this"
    }
})

feature("one is given to who finds it in Chores or has no account, as the list of the page has it", {
    when() {
        const [plain, dans, helped] = opened([
            ["Mop plain", one("SAM")],
            ["Mop of two", turns("SAM", "DAN")],
            ["Mop helped", one("SAM")]
        ])
        answer("CAROL", ask("SAM", helped, "WhkHelp", "CAROL").workHelpRequestId)
        const all = ["CAROL", "DAN", "FINN", "GRAN", "LEE", "LEO", "SAM"]
        // whom the list offers, and whom the service takes of everybody, each from Bob
        const taken = workEffortId =>
            session("BOB", () => {
                const {timeList} = doing("BOB", C + "find#ChorePeople", {workEffortIdList: [workEffortId]})
                const [{giveList}] = Array.from(timeList)
                const takes = name => {
                    const out = doneBy("BOB", "give", workEffortId, {toPartyId: id(name)})
                    doneBy("BOB", "give", workEffortId, {toPartyId: id("BOB")})
                    return out === true
                }
                return [Array.from(giveList, row => nameOf(row.partyId)).join(), all.filter(takes).join()]
            })
        const open = taken(plain)
        const named = taken(dans)
        const change = (entity, conditions, field, value) => system(() => rows(entity, conditions)[0].set(field, value).update())
        const app = ["LEE", "DAN"].map(name => ({householdMemberId: memberId(name), appKey: "Chores"}))
        for (const conditions of app) change(MEMBER_APP, conditions, "thruDate", NOON - HOUR)
        const without = taken(dans)
        at(NOON + 1000)
        for (const conditions of app) change(MEMBER_APP, conditions, "thruDate", null)
        change("moqui.security.UserAccount", {userId: id("LEE")}, "disabled", "Y")
        const disabled = taken(plain)
        change("moqui.security.UserAccount", {userId: id("LEE")}, "disabled", "N")
        // who helps with it may have it alone, and who has it already is not offered
        const ofHelped = session("BOB", () => {
            const {timeList} = doing("BOB", C + "find#ChorePeople", {workEffortIdList: [helped]})
            return Array.from(Array.from(timeList)[0].giveList, row => nameOf(row.partyId)).join()
        })
        return {
            open,
            named,
            without,
            disabled,
            ofHelped,
            alone: [doneBy("BOB", "give", helped, {toPartyId: id("CAROL")}), who(helped)]
        }
    },
    then({open, named, without, disabled, ofHelped, alone}) {
        // who has it, Sam at first and then Bob, is in no list
        open == ["BOB,CAROL,GRAN,LEE", "CAROL,GRAN,LEE,SAM"]
        named == ["BOB,CAROL,DAN,GRAN,LEE", "CAROL,DAN,GRAN,LEE,SAM"]
        without == ["CAROL,GRAN,SAM", "CAROL,GRAN,SAM"]
        disabled == ["CAROL,GRAN,SAM", "CAROL,GRAN,SAM"]
        ofHelped == "BOB,CAROL,GRAN,LEE"
        alone == [true, "CAROL"]
    }
})

feature("of two who give one at once the second is told who has it, and nothing is undone", {
    when() {
        const [mop] = opened([["Mop twice", one("SAM")]])
        const read = Number(time(mop).revision)
        const give = (to, more) => doneBy("BOB", "give", mop, {toPartyId: id(to), ...more})
        const older = {expectedRevision: read}
        const told = session("BOB", () => [
            give("GRAN", older),
            give("CAROL", older),
            who(mop),
            // what they wanted is so already
            give("GRAN", older),
            give("BOB"),
            give("BOB"),
            give("CAROL", older),
            doneBy("BOB", "release", mop),
            give("CAROL", older),
            who(mop)
        ])
        return {told}
    },
    then({told}) {
        told.slice(0, 3) == [true, "This changed meanwhile: Gran Jones has it now", "GRAN"]
        told.slice(3, 6) == ["Gran Jones has this already", true, "You have this already"]
        told.slice(6) ==
            ["This changed meanwhile: you have it now", true, "This changed meanwhile: anyone can do it now", "anyone"]
    }
})

feature("a yes to a swap gives the time on, and one to help puts two on it", {
    when() {
        const [task1, vacuum, gone] = opened([
            ["Dishes", {...daily, ...turns("SAM", "BOB")}],
            ["Vacuum", {...daily, ...turns("SAM", "BOB")}],
            ["Rake", {...daily, ...one("SAM")}]
        ])
        const asked = session("SAM", () => [
            ...["LEE", "DAN", "GRAN", "FINN"].map(name => ask("SAM", task1, "WhkHelp", name).error),
            ask("SAM", task1, "WhkReview", "BOB").error,
            ask("SAM", task1, "WhkHelp", "CAROL", {message: "The pans"}).workHelpRequestId,
            ask("SAM", task1, "WhkSwap").workHelpRequestId
        ])
        const [toHelp, toSwap] = asked.splice(-2)
        const early = [answer("BOB", toHelp), answer("LEE", toSwap), answer("SAM", toSwap)].map(did)
        const helped = [did(answer("CAROL", toHelp)), who(task1), nameOf(time(task1).turnPartyId)]
        const already = ask("SAM", task1, "WhkHelp", "CAROL").error
        const helpers = ask("CAROL", task1, "WhkHelp", "BOB").workHelpRequestId
        const no = ask("SAM", task1, "WhkHelp", "BOB").workHelpRequestId
        const refused = answer("BOB", no, false, {answerText: "I am out"})
        const swapped = answer("BOB", toSwap)
        const now1 = [who(task1), nameOf(time(task1).turnPartyId)]
        const over = [toHelp, helpers, no, toSwap].map(isOver)
        const second = answer("CAROL", toSwap).error
        // who helps swaps their place alone, and takes themself off alone
        const place = ask("CAROL", task1, "WhkSwap").workHelpRequestId
        const helperSwap = [did(answer("SAM", place)), who(task1)]
        const helperOff = [doneBy("SAM", "release", task1), who(task1)]
        const helpAgain = ask("BOB", task1, "WhkHelp", "SAM").workHelpRequestId
        answer("SAM", helpAgain)
        const [released, nobodys, closedAsk] = session("BOB", () => [
            doneBy("BOB", "release", task1),
            who(task1),
            (act("BOB", "complete", task1), ask("BOB", task1, "WhkSwap").error)
        ])
        const allOff = [released, nobodys]
        // the turn goes to somebody else, with what its person asked
        const {choreId} = time(vacuum)
        const [stale] = session("SAM", () => [
            ask("SAM", vacuum, "WhkSwap", "CAROL").workHelpRequestId,
            doing("SAM", C + "store#ChoreParticipants", {
                choreId,
                expectedRevision: Number(chore(choreId).revision),
                participantList: [{partyId: id("SAM"), awayThruDate: "2049-01-20"}]
            })
        ])
        const awaySwap = [who(vacuum), isOver(stale), did(answer("CAROL", stale))]
        // the assignment ended by itself, the question not
        const left = ask("SAM", gone, "WhkSwap", "CAROL").workHelpRequestId
        system(() =>
            chores.own(() =>
                rows(WORK + "Party", {workEffortId: gone})[0]
                    .set("thruDate", NOON)
                    .update()
            )
        )
        const goneSwap = did(answer("CAROL", left))
        // a plain task asks and answers as it did
        const plain = system(
            () =>
                call("create#" + WORK, {
                    workEffortTypeEnumId: "WetTask",
                    workEffortName: "Plain",
                    statusId: "WeInPlanning",
                    ownerPartyId: HOME,
                    organizationPartyId: HOME
                }).workEffortId
        )
        const ofTask = partyId =>
            as("BOB", HOME, () =>
                ec.resource.script("component://mr-mantle/service/mantle/work/WorkHelp.js").ofTasks({
                    recordIds: [plain, vacuum],
                    organizationPartyId: HOME,
                    helpKindEnumId: "WhkHelp",
                    partyId: id(partyId)
                })
            ).answers
        const lee = ofTask("LEE")
        return {
            asked,
            early,
            helped,
            already,
            no: [refused.isAgreed, refused.isChanged],
            swapped: [swapped.isAgreed, swapped.occurrence.isMine],
            now1,
            over,
            second,
            helperOff,
            allOff,
            helperSwap,
            closedAsk,
            awaySwap,
            goneSwap,
            lee: [lee[plain], lee[vacuum]]
        }
    },
    then({
        asked,
        early,
        helped,
        already,
        no,
        swapped,
        now1,
        over,
        second,
        helperOff,
        allOff,
        helperSwap,
        closedAsk,
        awaySwap,
        goneSwap,
        lee
    }) {
        asked == [...Array(4).fill("PERSON_UNAVAILABLE"), "KIND_INVALID"]
        early == Array(3).fill("RECORD_UNAVAILABLE")
        helped == [true, "CAROL+SAM", "SAM"]
        already == "PERSON_UNAVAILABLE"
        no == [false, true]
        swapped == [true, true]
        now1 == ["BOB+CAROL", "SAM"]
        over == [true, true, true, false]
        second == "ANSWERED_ALREADY"
        helperOff == [true, "BOB"]
        allOff == [true, "anyone"]
        helperSwap == [true, "BOB+SAM"]
        closedAsk == "RECORD_CLOSED"
        awaySwap == ["BOB", true, "QUESTION_ENDED"]
        goneSwap == "QUESTION_ENDED"
        lee ==
            [
                {everyMember: true, mayAnswer: true, seesRecord: true},
                {everyMember: true, mayAnswer: false, seesRecord: true, endsWithRecord: true}
            ]
    }
})

feature("a page offers whom the services take: on a chore, to ask, and as who did it; and who did one is corrected", {
    when() {
        at(NOON)
        const [mine, sams] = [add("Dishes offered", one("BOB")), add("Walk offered", {...daily, ...one("SAM")})]
        const guests = add("Plants offered", one("DAN"))
        const [bobs, samsTime, guestTime] = [mine, sams, guests].map(openOf)
        const names = list => (list ? Array.from(list, row => nameOf(row.partyId)).join() : null)
        const people = (name, workEffortId, household = HOME) =>
            session(
                name,
                () => {
                    const workEffortIdList = workEffortId ? [workEffortId] : null
                    const {nameList, lookList, timeList} = doing(name, C + "find#ChorePeople", {workEffortIdList}, household)
                    return workEffortId
                        ? Array.from(timeList).flatMap(({askList, doerList, giveList}) =>
                              [askList, doerList, giveList].map(names)
                          )
                        : [nameList, lookList].map(names)
                },
                household
            )
        const offered = {
            bob: people("BOB"),
            sam: people("SAM"),
            guest: people("DAN"),
            finn: people("FINN", undefined, OTHER).slice(0, 1),
            asBob: people("BOB", bobs),
            asSam: people("SAM", samsTime),
            // of somebody else's nobody is asked
            samOfBob: people("SAM", bobs),
            asGuest: people("DAN", guestTime),
            hidden: [people("DAN", samsTime), people("FINN", samsTime, OTHER)]
        }
        // whom each may ask, as the page of a chore and as a day, which reads them at once
        const asking = isToAsk =>
            ["BOB", "SAM", "DAN"].map(name =>
                session(name, () =>
                    Array.from(
                        doing(name, C + "find#ChorePeople", {workEffortIdList: [bobs, samsTime, guestTime], isToAsk}).timeList
                    )
                        .filter(time => time.hasOthers)
                        .map(time => [time.workEffortId, names(time.askList)].join(": "))
                        .join()
                )
            )
        const asked = {each: asking(false), once: asking(true)}
        const shown = session("SAM", () =>
            Array.from(
                doing("SAM", C + "find#ChoreOccurrences", {workEffortIdList: [samsTime, bobs]}).occurrenceList,
                row => row.mayNameDoer
            )
        )
        const alone = session("DAN", () =>
            Array.from(
                doing("DAN", C + "find#ChoreOccurrences", {workEffortIdList: [guestTime, samsTime]}).occurrenceList,
                row => [row.workEffortId === guestTime, row.mayNameDoer]
            )
        )
        const early = doneBy("BOB", "correct", samsTime, {doneByPartyId: id("SAM")})
        act("SAM", "complete", samsTime)
        const correct = (name, doer) => doneBy(name, "correct", samsTime, {doneByPartyId: id(doer)})
        const refused = [correct("SAM", "GRAN"), correct("BOB", "FINN"), correct("BOB", "SAM")]
        const corrected = correct("BOB", "GRAN")
        const [bins] = opened([["Bins offered", one("SAM")]])
        act("SAM", "complete", bins, {doneByPartyId: id("GRAN")})
        // what somebody closed today is theirs to take back, whoever did it
        const closed = ["SAM", "BOB"].map(name =>
            session(name, () => {
                const {occurrenceList} = doing(name, C + "find#MyChores", {})
                const found = Array.from(occurrenceList).find(row => row.workEffortId === bins)
                return found ? [found.section, nameOf(found.doneByPartyId), found.may.undo] : null
            })
        )
        return {
            offered,
            asked,
            shown,
            alone,
            early,
            refused,
            corrected,
            closed,
            how: how(samsTime),
            who: who(samsTime),
            next: now(sams)
        }
    },
    then({offered, asked, shown, alone, early, refused, corrected, closed, how, who, next}) {
        offered.bob == ["BOB,CAROL,DAN,GRAN,LEE,SAM", ""]
        offered.sam == ["SAM", ""]
        offered.guest == ["", ""]
        offered.finn == ["FINN"]
        offered.asBob == ["CAROL,SAM", "BOB,CAROL,DAN,GRAN,LEE,SAM", "CAROL,GRAN,LEE,SAM"]
        offered.asSam == ["BOB,CAROL", "SAM,GRAN", ""]
        offered.samOfBob == ["", "SAM,GRAN", ""]
        offered.asGuest == ["", "DAN", ""]
        offered.hidden == [[], []]
        asked.each.every(Boolean) == true
        asked.once == asked.each
        shown == [true, true]
        alone == [[true, false]]
        early == "NOT_DONE"
        refused == ["PERMISSION_DENIED", "PARTY_UNAVAILABLE", null]
        corrected == true
        closed == [["done", "GRAN", true], null]
        how == ["WeComplete", "ChoDone", "GRAN", "SAM", "01-06 12:00"]
        who == "SAM"
        next == "01-07 00:00 SAM"
    }
})
