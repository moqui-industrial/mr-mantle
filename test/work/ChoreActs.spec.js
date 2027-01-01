// What a person does with one time of a household's chore (service/mantle/work/ChoreActs.js; mr-home plan/design-home-auto.md §4.3 to §4.5): who may,
// that the second of two people is told who did it, an act sent twice, a Done that comes after its day passed, Undo and what stands in its way, a
// swap and help, and each person's own reminder. The rule of the next time is ChoreTimes.spec.js's, and the table alone Chores.spec.js's. Bob
// arranges the chores of Jones Household and works at Bob Jones Consulting, Carol and Sam (a child) do them, Lee sees them alone, Dan is a guest,
// Gran has no account, Leo has left, and Finn is of another household. It is Wednesday, January 6, 2049, noon in Chicago, unless a feature says
// another moment: a year far off, as the task of a time is made by the clock of the server, and nothing is pressed before that.
// Run: ./moq test mr-mantle --spec ChoreActs
const prefix = "CHA"
const [HOME, OTHER, BUSINESS] = [prefix + "_HOME", prefix + "_HOME2", prefix + "_BUS"]
// A request of no household, as at work
const AT_WORK = "at work"
const {id, system, make, organization, person, member, allow, as, grant} = ec.resource
    .script("component://mr-mantle/test/party/HouseholdFixture.js")
    .fixture({prefix, artifact: "mantle.spec.ChoreActs", call, login})
const chores = ec.resource.script("component://mr-mantle/service/mantle/work/ChoreAccess.js")
const times = ec.resource.script("component://mr-mantle/service/mantle/work/ChoreTimes.js")
const C = "mantle.work.ChoreServices.",
    T = "mantle.work.TaskServices."
const WORK = "mantle.work.effort.WorkEffort"
const HELP = "mantle.work.effort.WorkHelpRequest"
const REMINDER = WORK + "Reminder"
const MEMBER_APP = "mantle.party.HouseholdMemberApp"
const memberId = name => id(name) + "_" + HOME
// What one is told whose page is older than what somebody did
const OLD = "This changed meanwhile. Look at it again"
const CHICAGO = "America/Chicago"
const [HOUR, DAY] = [3600000, 86400000]
const NOON = Date.UTC(2049, 0, 6, 18)
const rows = (entity, conditions, orderBy = null) =>
    Array.from(ec.entity.find(entity).condition(conditions).orderBy(orderBy).useCache(false).disableAuthz().list())
const nameOf = partyId => (partyId ? partyId.substring(prefix.length + 1) : null)
const chore = choreId => rows(chores.CHORE, {choreId})[0]
const task = workEffortId => rows(WORK, {workEffortId})[0]
const time = workEffortId => rows(chores.OCCURRENCE, {workEffortId})[0]
const at = millis => ec.user.setEffectiveTime(millis)
const wall = value => (value ? ec.l10n.format(value, "MM-dd HH:mm", null, CHICAGO) : null)
const codeOf = error => String(error || "").replace(/^(?:Error: )*([A-Z_]+): [^]*$/, "$1")

// The action as a person in a household, signed in once for all that is done in it
let current = null
function session(name, action, household = HOME) {
    current = name + "|" + household
    try {
        return as(name, household === AT_WORK ? undefined : household, action)
    } finally {
        current = null
    }
}
function doing(name, service, parameters, household = HOME) {
    const run = () => {
        try {
            const out = ec.service.sync().name(service).parameters(parameters).call() || {}
            return ec.message.hasError() ? {error: codeOf(ec.message.getErrorsString().trim())} : out
        } catch (error) {
            return {error: codeOf(error.message)}
        } finally {
            ec.message.clearErrors()
        }
    }
    return current === name + "|" + household ? run() : as(name, household === AT_WORK ? undefined : household, run)
}
const act = (name, verb, workEffortId, more = {}, household = HOME) =>
    doing(name, C + verb + "#ChoreOccurrence", {workEffortId, ...more}, household)
// What became of an act: true, the words for one that changed nothing, or the code of its refusal
const did = ({error, isChanged, message}) => error || isChanged || message
const doneBy = (...given) => did(act(...given))
function add(choreName, more = {}, name = "BOB") {
    const {error, choreId} = doing(name, C + "store#Chore", {choreName, ...more})
    if (error) throw new Error(error)
    return choreId
}
const openOf = choreId =>
    rows(chores.OCCURRENCE + "Detail", {choreId, outcomeEnumId: null})
        .filter(row => !chores.CLOSED.includes(row.statusId))
        .map(row => row.workEffortId)
        .join()
// The open times of new chores, [name, more], added by one person at once
const opened = (list, name = "BOB") => session(name, () => list.map(([choreName, more]) => openOf(add(choreName, more, name))))
const who = workEffortId => chores.assigneesOf(workEffortId).map(nameOf).sort().join("+") || "anyone"
const now = choreId => {
    const workEffortId = openOf(choreId)
    return workEffortId ? [wall(task(workEffortId).estimatedCompletionDate), who(workEffortId)].join(" ") : ""
}
const how = workEffortId => {
    const {outcomeEnumId, doneByPartyId, closedByPartyId, doneDate} = time(workEffortId)
    return [task(workEffortId).statusId, outcomeEnumId, nameOf(doneByPartyId), nameOf(closedByPartyId), wall(doneDate)]
}
const daily = {scheduleEnumId: "ChsDays", rrule: "FREQ=DAILY"}
const anyone = {assignmentEnumId: "ChaAnyone"}
const one = name => ({partyIdList: [id(name)]})
const turns = (...names) => ({assignmentEnumId: "ChaTurns", partyIdList: names.map(id)})
const ask = (name, workEffortId, helpKindEnumId, asked, more = {}) =>
    doing(name, C + "ask#ChoreQuestion", {workEffortId, helpKindEnumId, askedPartyId: asked ? id(asked) : null, ...more})
const answer = (name, workHelpRequestId, isAgreed = true, more = {}, household = HOME) =>
    doing(name, C + "answer#ChoreQuestion", {workHelpRequestId, isAgreed, ...more}, household)
const isOver = workHelpRequestId => !!rows(HELP, {workHelpRequestId})[0].thruDate
function job() {
    logout()
    try {
        ec.service
            .sync()
            .name(C + "run#ChoreAdvance")
            .call()
    } finally {
        login("john.doe")
    }
}

spec({
    setupSpec() {
        at(NOON)
        system(() => {
            organization(HOME, "Jones Household", true)
            organization(OTHER, "Smith Household", true)
            organization(BUSINESS, "Bob Jones Consulting", false)
            for (const partyId of [HOME, OTHER]) {
                make("mantle.party.PartySetting", {partyId, partySettingTypeId: "OrganizationTimeZone", settingValue: CHICAGO})
                make("mantle.party.HouseholdProfile", {organizationPartyId: partyId})
            }
            make("moqui.security.UserGroup", {userGroupId: prefix + "_USERS", description: "Chore users"})
            grant(prefix, prefix + "_USERS", ["MANTLE_USER_ORG", "MANTLE_PRIVATE_CONTACT"])
            person("BOB", BUSINESS, [BUSINESS, HOME])
            for (const name of ["CAROL", "SAM", "LEE"]) person(name, HOME, [HOME])
            person("DAN", "_NA_", [])
            person("LEO", "_NA_", [])
            person("FINN", OTHER, [OTHER])
            make("mantle.party.Party", {partyId: id("GRAN"), partyTypeEnumId: "PtyPerson", ownerPartyId: HOME})
            make("mantle.party.Person", {partyId: id("GRAN"), firstName: "Gran", lastName: "Jones"})
            for (const name of ["BOB", "CAROL", "LEE", "GRAN"]) member(name, HOME, "HmkMember")
            member("SAM", HOME, "HmkChild")
            member("DAN", HOME, "HmkGuest")
            member("FINN", OTHER, "HmkMember")
            for (const [name, permissions] of [
                ["BOB", ["CHORE_VIEW", "CHORE_DO", "CHORE_EDIT"]],
                ["CAROL", ["CHORE_VIEW", "CHORE_DO"]],
                ["SAM", ["CHORE_VIEW", "CHORE_DO"]],
                ["LEE", ["CHORE_VIEW"]],
                ["DAN", ["CHORE_DO"]]
            ])
                for (const permission of permissions) allow(name, HOME, permission)
            allow("FINN", OTHER, "CHORE_EDIT")
            for (const name of ["BOB", "CAROL", "SAM", "LEE", "DAN"])
                make(MEMBER_APP, {householdMemberId: memberId(name), appKey: "Chores", fromDate: 0})
            make("moqui.security.UserGroupMember", {userGroupId: prefix + "_USERS", userId: ec.user.userId, fromDate: 0})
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
