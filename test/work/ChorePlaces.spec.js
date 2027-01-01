// The chores of a household as its people come and go (service/mantle/work/ChorePlaces.js; mr-home plan/design-home-auto.md §1.1, §11): somebody who leaves has no turn any more,
// also while a chore is given or done, a person without an account gets one, a member who becomes a guest keeps theirs, and a chore is found by its name. Bob organizes Jones
// Household and arranges its chores, Carol, Leo and May do chores, Ruth has no Chores, Sam and Tim are children. Gran has no account, and a place at the Lake Household too,
// where Kit lives. Erin and Pat are of no household, and Wes works with Bob at Bob Jones Consulting. How a guest gets a chore is in ChoreGuests.spec.js.
// Run: ./moq test mr-mantle --spec ChorePlaces
const prefix = "CHP"
const {
    HOME,
    WORKS,
    LAKE,
    organizations,
    id,
    system,
    make,
    person,
    allow,
    Household,
    chores,
    times,
    C,
    S,
    MEMBER,
    AT_WORK,
    rows,
    open,
    nameOf,
    by,
    said,
    add,
    chore,
    revised,
    people,
    on,
    who,
    time,
    now,
    act,
    place,
    has,
    turn,
    joins,
    daily,
    one,
    turns,
    anyone,
    written,
    job
} = ec.resource
    .script("component://mr-mantle/test/work/ChorePlacesFixture.js")
    .places({prefix, artifact: "mantle.spec.ChorePlaces", call, login, logout, signedInAgo})
const WORK = "mantle.work.effort.WorkEffort"
const HELP = "mantle.work.effort.WorkHelpRequest"
const task = workEffortId => rows(WORK, {workEffortId})[0]
const leaves = name =>
    said(
        by("BOB", S + "end#Member", {
            organizationPartyId: HOME,
            householdMemberId: place(name).householdMemberId,
            endReason: "Moved"
        })
    )

spec({
    setupSpec() {
        system(() => {
            organizations()
            for (const name of ["BOB", "WES"]) person(name, WORKS, [WORKS])
            for (const name of ["CAROL", "RUTH", "SAM", "TIM", "LEO", "MAY"]) person(name, HOME, [])
            for (const name of ["ERIN", "PAT", "KIT"]) person(name, "_NA_", [])
            make("mantle.party.Party", {partyId: id("GRAN"), partyTypeEnumId: "PtyPerson", ownerPartyId: HOME})
            make("mantle.party.Person", {partyId: id("GRAN"), firstName: "Gran", lastName: "Jones"})
            joins("BOB", "Member", "ORGANIZER")
            joins("RUTH", "Member", "PLAIN")
            for (const name of ["CAROL", "LEO", "MAY", "GRAN"]) joins(name, "Member", "MEMBER")
            for (const name of ["SAM", "TIM"]) joins(name, "Child", "CHILD")
            joins("KIT", "Child", "CHILD", LAKE)
            joins("GRAN", "Member", "MEMBER", LAKE)
            // nobody else may look at the work of the others
            allow("LEO", HOME, "CHORE_ACCEPT")
        })
    }
})

feature(
    "who leaves has no turn, reminder, look or question of a chore any more, what they did stays, and coming back brings nothing back",
    {
        when() {
            const round = add("Wash the dishes", {...daily, ...turns("SAM", "LEO", "TIM")})
            const [sams, leosTime] = ["SAM", "LEO"].map(name => {
                const workEffortId = times.openOf(round)
                act(name, "complete", workEffortId)
                return workEffortId
            })
            // whose turn it is when they go, one that they took, one that they began and asked about, and one whose work they look at
            act("BOB", "reopen", leosTime)
            const lawn = add("Mow the lawn", {...daily, dueTime: "23:00", ...one("LEO")})
            by("LEO", C + "store#ChoreReminder", {choreId: lawn, reminderMinutes: 60, reminderMethodEnumId: "WermNotification"})
            const bin = add("Empty the bin", anyone)
            act("LEO", "take", times.openOf(bin))
            const fence = add("Paint the fence", {...daily, ...turns("LEO", "SAM")})
            act("LEO", "start", times.openOf(fence))
            by("LEO", C + "ask#ChoreQuestion", {
                workEffortId: times.openOf(fence),
                helpKindEnumId: "WhkSwap",
                askedPartyId: id("CAROL")
            })
            const oven = add("Clean the oven", {
                ...one("SAM"),
                lookRequired: "Y",
                lookReason: "Is it off?",
                lookPartyId: id("LEO")
            })
            act("SAM", "start", times.openOf(oven))
            const look = by("SAM", C + "ask#ChoreQuestion", {
                workEffortId: times.openOf(oven),
                helpKindEnumId: "WhkReview"
            }).workHelpRequestId
            const snow = add("Shovel the snow", one("LEO"))
            revised("BOB", "end#Chore", snow)
            const mine = [round, lawn, bin, fence, oven]
            const state = () => ({
                chores: mine.map(choreId => [on(choreId), now(choreId)].join("; ")),
                reminders: rows(WORK + "Reminder", {partyId: id("LEO")}).filter(row => times.openOf(lawn) === row.workEffortId)
                    .length,
                questions: mine.flatMap(choreId => open(rows(HELP, {recordId: times.openOf(choreId)}))).length
            })
            // one that they had by a swap, one that somebody gave them, and one for anyone that they gave back long before
            const [desk, socks, shelf] = [
                add("Tidy the desk", {...daily, ...one("SAM")}),
                add("Sort the socks", {...daily, ...one("SAM")}),
                add("Dust the shelf", anyone)
            ]
            const {workHelpRequestId} = by("SAM", C + "ask#ChoreQuestion", {
                workEffortId: times.openOf(desk),
                helpKindEnumId: "WhkSwap",
                askedPartyId: id("LEO")
            })
            by("LEO", C + "answer#ChoreQuestion", {workHelpRequestId, isAgreed: true})
            act("BOB", "give", times.openOf(socks), {toPartyId: id("LEO")})
            for (const verb of ["take", "release"]) act("LEO", verb, times.openOf(shelf))
            const had = [desk, socks, shelf].map(now)
            const notices = () =>
                ["SAM", "CAROL"]
                    .map(name => rows("moqui.security.user.NotificationMessageUser", {userId: id(name)}).length)
                    .join()
            const noticed = notices()
            const before = state()
            const openIds = mine.map(times.openOf).join()
            const left = leaves("LEO")
            const after = state()
            const needs = name => {
                const {choreList, error} = by(name, C + "find#UnassignedChores", {organizationPartyId: HOME})
                return error || Array.from(choreList, row => [row.choreName, row.formerName].join()).join("; ")
            }
            const told = {
                had,
                back: [desk, socks, shelf].map(now),
                isQuiet: noticed === notices(),
                needs: ["BOB", "CAROL"].map(needs),
                isSame: openIds === mine.map(times.openOf).join(),
                fence: task(times.openOf(fence)).statusId,
                looks: [
                    chore(oven).lookPartyId,
                    rows(HELP, {workHelpRequestId: look})[0].askedPartyId,
                    act("SAM", "skip", times.openOf(oven))
                ],
                turns: chore(fence).assignmentEnumId,
                did: [time(leosTime), time(sams)].map(row => nameOf(row.doneByPartyId)),
                snow: [chore(snow).statusId, on(snow)]
            }
            // somebody is put on it, and the one who was away is a member again
            revised("BOB", "store#ChoreParticipants", lawn, people(["SAM"]))
            system(() => joins("LEO", "Member", "MEMBER"))
            return {before, left, after, told, again: state(), needed: needs("BOB"), has: has("LEO")}
        },
        then({before, left, after, told, again, needed, has}) {
            before.chores ==
                ["SAM,LEO,TIM; LEO of LEO", "LEO; LEO of LEO", "; LEO of null", "LEO,SAM; LEO of LEO", "SAM; SAM of SAM"]
            before.reminders == 1
            before.questions == 2
            left == "yes"
            after.chores == ["SAM,TIM; TIM of TIM", "; nobody of null", "; nobody of null", "SAM; SAM of SAM", "SAM; SAM of SAM"]
            after.reminders == 0
            // the look that they alone could give is asked of anyone, and the work can be skipped
            after.questions == 1
            told ==
                {
                    had: ["LEO of SAM", "LEO of SAM", "nobody of null"],
                    // the swap goes back to whose turn it is
                    back: ["SAM of SAM", "nobody of SAM", "nobody of null"],
                    isQuiet: true,
                    needs: [
                        "Empty the bin,LEO Household mode; Mow the lawn,LEO Household mode; Sort the socks,LEO Household mode",
                        "PERMISSION_DENIED"
                    ],
                    isSame: true,
                    fence: "WeInPlanning",
                    looks: [null, null, "yes"],
                    turns: "ChaOne",
                    did: [null, "SAM"],
                    snow: ["ChoreEnded", ""]
                }
            again.chores == ["SAM,TIM; TIM of TIM", "SAM; SAM of SAM", "; nobody of null", "SAM; SAM of SAM", "SAM; SAM of SAM"]
            // nobody has taken them, and who had them is here again and was not given them back
            needed == "Empty the bin,LEO Household mode; Sort the socks,LEO Household mode"
            has == "on does"
        }
    }
)

feature(
    "with an account of their own a person has the turns, the looks and the past of the place that was made for them, in that household alone",
    {
        when() {
            system(() => ["ERIN", "CAROL"].map(name => allow(name, HOME, "CHORE_ACCEPT")))
            // of the same person at another household nothing changes
            const boat = by("KIT", C + "store#Chore", {choreName: "Bail the boat", ...daily}, LAKE).choreId
            written(() => {
                const [kits] = rows(chores.PARTICIPANT, {choreId: boat})
                call("update#" + chores.PARTICIPANT, {...kits.getMap(), thruDate: Date.now()})
                make(chores.PARTICIPANT, {choreId: boat, partyId: id("GRAN"), fromDate: Date.now(), sequenceNum: 1})
                times.settle(boat)
            })
            const garden = add("Weed the beds", {...daily, ...turns("SAM", "GRAN")})
            const sams = times.openOf(garden)
            act("SAM", "complete", sams)
            const grans = times.openOf(garden)
            act("BOB", "complete", grans, {doneByPartyId: id("GRAN")})
            act("SAM", "complete", times.openOf(garden))
            const taken = add("Shake the rugs", anyone)
            act("BOB", "give", times.openOf(taken), {toPartyId: id("GRAN")})
            // Gran was said to have done this one, which was given back to do and is ready to look at
            const windows = add("Clean the windows", {...turns("SAM", "GRAN"), lookRequired: "Y", lookReason: "Are they dry?"})
            const window = times.openOf(windows)
            system(() =>
                chores.own(() => {
                    for (const name of ["GRAN", "SAM"])
                        call("update#" + chores.OCCURRENCE, {workEffortId: window, doneByPartyId: id(name)})
                    call("update#" + chores.OCCURRENCE, {workEffortId: window, doneByPartyId: null})
                })
            )
            act("SAM", "start", window)
            const question = by("SAM", C + "ask#ChoreQuestion", {
                workEffortId: window,
                helpKindEnumId: "WhkReview"
            }).workHelpRequestId
            const state = () => [
                [on(garden), now(garden), who(grans), nameOf(time(grans).doneByPartyId)].join("; "),
                [on(taken), now(taken)].join("; "),
                on(windows),
                [on(boat), now(boat)].join("; ")
            ]
            const before = state()
            const member = place("GRAN")
            system(() => ec.transaction.runRequireNew(null, null, () => Household().takePlace(member, id("ERIN"))))
            const looks = ["ERIN", "CAROL"].map(name =>
                said(by(name, C + "answer#ChoreQuestion", {workHelpRequestId: question, isAgreed: true}))
            )
            const left = [chores.PARTICIPANT, WORK + "Party"].map(entity => rows(entity, {partyId: id("GRAN")}).length)
            return {before, after: state(), looks, left, has: has("ERIN"), found: by("ERIN", C + "find#MyChores").error || ""}
        },
        then({before, after, looks, left, has, found}) {
            before == ["SAM,GRAN; GRAN of GRAN; GRAN; GRAN", "; GRAN of null", "SAM,GRAN", "GRAN; GRAN of GRAN"]
            after == ["SAM,ERIN; ERIN of ERIN; ERIN; ERIN", "; ERIN of null", "SAM,ERIN", "GRAN; GRAN of GRAN"]
            // who was said to have done it does not look at it, whoever they are now
            looks == ["PERMISSION_DENIED", "yes"]
            // those of the other household
            left == [1, 1]
            has == "on does"
            found == ""
        }
    }
)

feature(
    "a member who becomes a guest keeps the chores and with them the app, but not one that was turned off, and the other way",
    {
        when() {
            const choreId = add("Polish the shoes", turns("MAY", "SAM"))
            const change = (kind, bundle) =>
                said(
                    by("BOB", S + "change#MemberKind", {
                        organizationPartyId: HOME,
                        householdMemberId: place("MAY").householdMemberId,
                        memberKindEnumId: "Hmk" + kind,
                        householdBundleId: prefix + "_" + bundle
                    })
                )
            const guest = [change("Guest", "GUEST"), on(choreId), has("MAY")]
            const member = [change("Member", "PLAIN"), on(choreId), has("MAY")]
            const off = [turn("MAY", false), change("Guest", "GUEST"), on(choreId), has("MAY")]
            // the next chore is a thing that is given
            add("Fold the towels", one("MAY"))
            const next = has("MAY")
            // the last day of a guest
            const {householdMemberId} = place("MAY")
            system(() => call("update#" + MEMBER, {householdMemberId, untilDate: Date.now() - 1000}))
            job(S + "end#PastGuests")
            const ended = [!place("MAY"), on(choreId), now(choreId), has("MAY")]
            return {guest, member, off, next, ended}
        },
        then({guest, member, off, next, ended}) {
            guest == ["yes", "MAY,SAM", "on does"]
            member == ["yes", "MAY,SAM", "on does"]
            off == ["yes", "yes", "MAY,SAM", "off"]
            next == "on does"
            ended == [true, "SAM", "SAM of SAM", "off"]
        }
    }
)

feature("a chore is found by who has Chores in the household's own request, no more of them than were asked for", {
    when() {
        add("Bake 100% bread", one("SAM"))
        add("Bake a cake", one("TIM"))
        const found = (name, text, home) => {
            const {choreList, error} = by(name, C + "search#Chores", {text}, home)
            return error || Array.from(choreList, row => row.choreName).join()
        }
        const some = by("BOB", C + "search#Chores", {text: "bake", limit: 1})
        return {
            found: ["SAM", "RUTH"].map(name => found(name, "BAKE")),
            words: [found("BOB", "100%"), found("BOB", "")],
            work: found("WES", "bake", AT_WORK),
            some: [some.choreList.length, some.hasMore]
        }
    },
    then(it) {
        it.found == ["Bake 100% bread,Bake a cake", ""]
        it.words == ["Bake 100% bread", ""]
        it.work == "RECORD_UNAVAILABLE"
        it.some == [1, true]
    }
})

feature(
    "what is given to somebody, or taken or swapped by them, as their place ends is not theirs afterwards, and the job lets go of one that is",
    {
        when() {
            const work = (threadNum, {first, second, key, HOME}) => {
                const until = (test, tries) => {
                    for (let i = 0; i < tries && !test(); i++) sleep(10)
                }
                const sql = "SELECT count(DISTINCT pid) FROM pg_locks WHERE NOT granted"
                const waiting = () => Number(ec.entity.runSqlStatement("transactional", sql, 1).records[0][0])
                const done = ec.cache.getCache("mantle.spec.choreGiven")
                const [username, service, parameters] = threadNum ? second : first
                if (threadNum) until(() => done.get(key), 500)
                login(username)
                ec.artifactExecution.disableAuthz()
                try {
                    ec.resource.script("component://mr-mantle/service/mantle/Access.js").enterHousehold(HOME)
                    signedInAgo(0)
                    return ec.transaction.runRequireNew(30, "Not done", () => {
                        ec.service.sync().name(service).parameters(parameters).disableAuthz().call()
                        if (ec.message.hasError()) throw new Error(ec.message.getErrorsString())
                        if (threadNum) return true
                        // done and not committed, until the other waits for it or is through
                        done.put(key, 1)
                        until(() => waiting() > 0, 100)
                        return true
                    })
                } catch (error) {
                    return String(error.message).slice(0, 200)
                } finally {
                    // what follows the commit of one whose place has ended by then is not for here
                    ec.message.clearErrors()
                }
            }
            const joined = name => {
                system(() => {
                    person(name, HOME, [])
                    joins(name, "Member", "MEMBER")
                })
                return place(name).householdMemberId
            }
            const given = (choreName, name, more, callOf) => {
                const householdMemberId = joined(name)
                const choreId = add(choreName, {...daily, ...more})
                const first = callOf(times.openOf(choreId))
                const second = [id("BOB"), S + "end#Member", {organizationPartyId: HOME, householdMemberId, endReason: "Moved"}]
                const about = {first, second, key: choreName, HOME}
                const came = Array.from(parallel(2, work, about, {timeout: 30, transaction: false}))
                return [came.join(), !!place(name), now(choreId)].join("; ")
            }
            const give = given("Iron the shirts", "UMA", one("SAM"), workEffortId => [
                id("BOB"),
                C + "give#ChoreOccurrence",
                {workEffortId, toPartyId: id("UMA")}
            ])
            const take = given("Iron the sheets", "VIC", anyone, workEffortId => [
                id("VIC"),
                C + "take#ChoreOccurrence",
                {workEffortId}
            ])
            const start = given("Iron the towels", "XAN", anyone, workEffortId => [
                id("XAN"),
                C + "start#ChoreOccurrence",
                {workEffortId}
            ])
            const swap = given("Iron the socks", "ZOE", one("SAM"), workEffortId => {
                const question = {workEffortId, helpKindEnumId: "WhkSwap", askedPartyId: id("ZOE")}
                const {workHelpRequestId} = by("SAM", C + "ask#ChoreQuestion", question)
                return [id("ZOE"), C + "answer#ChoreQuestion", {workHelpRequestId, isAgreed: true}]
            })
            // one of somebody who is gone, and one that they help with, as if neither had been held
            const householdMemberId = joined("YUL")
            const [late, helped] = [
                add("Press the shirts", {...daily, ...one("SAM")}),
                add("Press the sheets", {...daily, ...one("SAM")})
            ]
            written(() => {
                const openId = times.openOf(late)
                times.take(times.assignees(openId), ec.user.nowTimestamp)
                times.give(openId, id("YUL"))
                times.give(times.openOf(helped), id("YUL"), {expectationEnumId: times.HELPS})
                call("update#" + MEMBER, {householdMemberId, thruDate: ec.user.nowTimestamp})
            })
            const before = [late, helped].map(now)
            job()
            const needs = Array.from(
                by("BOB", C + "find#UnassignedChores", {organizationPartyId: HOME}).choreList,
                row => row.choreName
            ).filter(choreName => /^(Iron|Press)/.test(choreName))
            return {give, take, start, swap, before, after: [late, helped].map(now), needs}
        },
        then(it) {
            it.give == "true,true; false; nobody of SAM"
            it.take == "true,true; false; nobody of null"
            it.start == "true,true; false; nobody of null"
            it.swap == "true,true; false; SAM of SAM"
            it.before == ["YUL of SAM", "SAM+YUL of SAM"]
            it.after == ["nobody of SAM", "SAM of SAM"]
            it.needs == ["Iron the sheets", "Iron the shirts", "Iron the towels", "Press the shirts"]
        }
    }
)

feature("who leaves, or takes a place, while the chore is done: both come through, and the next one has the next time", {
    when() {
        const work = (threadNum, {choreId, calls, HOME}) => {
            const until = test => {
                for (let i = 0; i < 300 && !test(); i++) sleep(10)
                return test()
            }
            const sql = "SELECT count(DISTINCT pid) FROM pg_locks WHERE NOT granted"
            const waiting = () => Number(ec.entity.runSqlStatement("transactional", sql, 1).records[0][0])
            const script = path => ec.resource.script("component://mr-mantle/service/mantle/" + path)
            const held = ec.cache.getCache("mantle.spec.chorePlaces")
            const [username, service, parameters] = threadNum ? calls[threadNum - 1] : ["john.doe"]
            login(username)
            ec.artifactExecution.disableAuthz()
            try {
                if (!threadNum)
                    return ec.transaction.runRequireNew(30, "Not held", () => {
                        script("work/ChoreTimes.js").holdChore(choreId)
                        held.put(choreId, 1)
                        return until(() => waiting() >= calls.length)
                    })
                until(() => held.get(choreId))
                if (username !== "john.doe") script("Access.js").enterHousehold(HOME)
                signedInAgo(0)
                return ec.transaction.runRequireNew(30, "Not done", () => {
                    if (service === "takePlace") script("party/Household.js").takePlace(...parameters)
                    else ec.service.sync().name(service).parameters(parameters).disableAuthz().call()
                    if (ec.message.hasError()) throw new Error(ec.message.getErrorsString())
                    return true
                })
            } catch (error) {
                ec.message.clearErrors()
                return String(error.message).slice(0, 200)
            }
        }
        const both = (choreName, name, callOf) => {
            system(() => {
                make("mantle.party.Party", {partyId: id(name), partyTypeEnumId: "PtyPerson", ownerPartyId: HOME})
                make("mantle.party.Person", {partyId: id(name), firstName: name, lastName: "Jones"})
                joins(name, "Member", "MEMBER")
            })
            const choreId = add(choreName, {...daily, ...turns("TIM", name)})
            const first = times.openOf(choreId)
            const done = [id("TIM"), C + "complete#ChoreOccurrence", {workEffortId: first}]
            const about = {choreId, HOME, calls: [done, callOf(place(name))]}
            const came = Array.from(parallel(3, work, about, {timeout: 30, transaction: false}))
            return [came.join(), time(first).outcomeEnumId, on(choreId), now(choreId)].join("; ")
        }
        const left = both("Dust the shelves", "IDA", ({householdMemberId}) => [
            id("BOB"),
            S + "end#Member",
            {organizationPartyId: HOME, householdMemberId, endReason: "Moved"}
        ])
        return {left, taken: both("Dust the lamps", "ROY", member => ["john.doe", "takePlace", [member.getMap(), id("PAT")]])}
    },
    then({left, taken}) {
        left == "true,true,true; ChoDone; TIM; TIM of TIM"
        taken == "true,true,true; ChoDone; TIM,PAT; PAT of PAT"
    }
})
