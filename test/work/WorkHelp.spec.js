// Somebody of a household asks another for help, a look or a swap (service/mantle/work/WorkHelp.js; mr-home
// plan/impl-home-auto.md, HS-HELP): whom one may ask, who answers and finds it, that the first answer counts, until when who
// was asked reads the record, what ends by itself, and who is told. Bob is in Jones Household and at Bob Jones Consulting,
// Carol, Lee and the child Sam in the household alone, Dan is a guest of it, Finn of another household, Erin of the business.
// The app that asks and the owner of lessons, which not everybody sees, are the spec's (test/service/mantle/helptest).
// Run: ./moq test mr-mantle --spec WorkHelp
const prefix = "WHP"
const HOME = prefix + "_HOME",
    OTHER = prefix + "_HOME2",
    BUSINESS = prefix + "_BUS"
const {id, system, make, organization, person, member, allow, as, grant} = ec.resource
    .script("component://mr-mantle/test/party/HouseholdFixture.js")
    .fixture({prefix, artifact: "mantle.spec.WorkHelp", call, login})
const H = "mantle.work.HelpServices.",
    APP = "mantle.helptest.HelpTestServices."
const HELP = "mantle.work.effort.WorkHelpRequest",
    WORK = "mantle.work.effort.WorkEffort",
    LESSON = "mantle.test.AudienceRecord"
const rows = (entity, conditions) =>
    Array.from(ec.entity.find(entity).condition(conditions).useCache(false).disableAuthz().list())
const nameOf = partyId => (partyId ? partyId.substring(prefix.length + 1) : null)

// The action as a person in a household, or in a request of the business
const being = (name, household, action) => as(name, household === BUSINESS ? undefined : household, action)
// The answer of a service, or {error}
function answerOf(service, parameters) {
    try {
        const out = ec.service.sync().name(service).parameters(parameters).call() || {}
        return ec.message.hasError() ? {error: ec.message.getErrorsString().trim()} : out
    } catch (error) {
        return {error: String(error.message)}
    } finally {
        ec.message.clearErrors()
    }
}
const doing = (name, household, service, parameters) => being(name, household, () => answerOf(service, parameters))
// "" for what was done, else the code of the refusal, or its text where it has none
const code = ({error}) => (error || "").replace(/^(?:Error: )?([A-Z_]+): [^]*$/, "$1")
let count = 0
function makeTask(more = {}) {
    const workEffortId = id("T" + ++count)
    make(WORK, {
        workEffortId,
        workEffortTypeEnumId: "WetTask",
        workEffortName: "Clear the gutters",
        statusId: "WeInPlanning",
        ownerPartyId: HOME,
        organizationPartyId: HOME,
        ...more
    })
    return workEffortId
}
// A task of its own for each question, of those that the setup made
const tasks = []
const task = more => (more ? system(() => makeTask(more)) : tasks.pop())
// A lesson of a learner, with the other helper who may look at it beside the one asked
function lesson(learner, helper) {
    const audienceRecordId = id("L" + ++count)
    const ownerUserId = helper ? id(helper) : null
    const row = {audienceRecordId, organizationPartyId: HOME, ownerPartyId: id(learner), ownerUserId}
    const was = ec.artifactExecution.disableAuthz()
    try {
        make(LESSON, row)
    } finally {
        if (!was) ec.artifactExecution.enableAuthz()
    }
    return audienceRecordId
}
const ask = (name, recordId, helpKindEnumId, asked, more = {}, household = HOME) =>
    doing(name, household, APP + "ask#Question", {recordId, helpKindEnumId, askedPartyId: asked ? id(asked) : null, ...more})
// The ids of what a person asks, all in one sign-in: [recordId, kind, whom, more]
const asksAll = (name, list) =>
    being(name, HOME, () =>
        list.map(([recordId, helpKindEnumId, asked, more = {}]) => {
            const given = {recordId, helpKindEnumId, askedPartyId: asked ? id(asked) : null, ...more}
            const {workHelpRequestId, error} = answerOf(APP + "ask#Question", given)
            if (error) throw new Error(error)
            return workHelpRequestId
        })
    )
const asks = (name, ...given) => asksAll(name, [given])[0]
const answer = (name, workHelpRequestId, isAgreed, more = {}, household = HOME) =>
    doing(name, household, APP + "answer#Question", {workHelpRequestId, isAgreed, ...more})
const end = parameters => doing("BOB", HOME, APP + "end#Question", {recordEntityName: WORK, ...parameters})
const setStatus = (workEffortId, statusId) =>
    doing("BOB", HOME, "mantle.work.TaskServices.set#TaskStatus", {workEffortId, statusId})
const found = (name, conditions = {}, household = HOME) => {
    const out = doing(name, household, H + "find#WorkHelp", conditions)
    if (out.error) throw new Error(out.error)
    return Array.from(out.requestList)
}
const finds = (name, workHelpRequestId, household) =>
    found(name, {}, household).some(row => row.workHelpRequestId === workHelpRequestId)
// What finds a question for a person, in one sign-in
const both = (name, household, workHelpRequestId) =>
    being(name, household, () => {
        const out = ec.service
            .sync()
            .name(H + "find#WorkHelp")
            .parameters({})
            .call()
        const byService = Array.from(out.requestList).some(row => row.workHelpRequestId === workHelpRequestId)
        const byEntity = Array.from(ec.entity.find(HELP).condition({workHelpRequestId}).list()).length > 0
        return [byService && "service", byEntity && "entity"].filter(Boolean).join()
    })
const stored = workHelpRequestId => rows(HELP, {workHelpRequestId})[0]
const isOver = workHelpRequestId => !!stored(workHelpRequestId).thruDate
// Whether a person reads a record as one they were asked about, by the condition an owner puts into its rule
const reads = (name, recordEntityName, key, recordId, household = HOME) =>
    being(name, household, () => {
        const {askedOf} = ec.resource.script("component://mr-mantle/service/mantle/work/WorkHelp.js")
        const {conditionOf} = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
        return (
            ec.entity
                .find(recordEntityName)
                .condition(key, recordId)
                .condition(conditionOf(askedOf(recordEntityName, key)))
                .disableAuthz()
                .count() === 1
        )
    })
const readsLesson = (name, recordId, household) => reads(name, LESSON, "audienceRecordId", recordId, household)
// Who was told of a question, by topic
const told = workHelpRequestId =>
    ["WorkHelpAsked", "WorkHelpAnswered"]
        .flatMap(topic => rows("moqui.security.user.NotificationMessageByUser", {topic}))
        .filter(row => row.userId.startsWith(prefix) && JSON.parse(row.messageJson).workHelpRequestId === workHelpRequestId)
        .map(row => row.topic.substring(8) + " " + nameOf(row.userId))
        .sort()
        .join()

spec({
    setupSpec() {
        system(() => {
            organization(HOME, "Jones Household", true)
            organization(OTHER, "Smith Household", true)
            organization(BUSINESS, "Bob Jones Consulting", false)
            for (const organizationPartyId of [HOME, OTHER]) make("mantle.party.HouseholdProfile", {organizationPartyId})
            make("moqui.security.UserGroup", {userGroupId: prefix + "_USERS", description: "Work help users"})
            make("mantle.party.HouseholdBundle", {
                householdBundleId: prefix + "_GUEST",
                memberKindEnumId: "HmkGuest",
                description: "Guest"
            })
            grant(prefix, prefix + "_USERS", ["MANTLE_USER_ORG", "MANTLE_PRIVATE_CONTACT"])
            person("BOB", BUSINESS, [BUSINESS, HOME])
            for (const name of ["CAROL", "SAM", "LEE", "UNA"]) person(name, HOME, [HOME])
            person("MAX", HOME, [HOME])
            person("DAN", "_NA_", [])
            person("FINN", OTHER, [OTHER])
            person("ERIN", BUSINESS, [BUSINESS])
            make("mantle.party.Party", {partyId: id("GRAN"), partyTypeEnumId: "PtyPerson", ownerPartyId: HOME})
            make("mantle.party.Person", {partyId: id("GRAN"), firstName: "Gran", lastName: "Jones"})
            for (const name of ["BOB", "CAROL", "LEE", "UNA", "MAX", "GRAN"]) member(name, HOME, "HmkMember")
            member("SAM", HOME, "HmkChild")
            member("DAN", HOME, "HmkGuest")
            member("FINN", OTHER, "HmkMember")
            for (const name of ["BOB", "CAROL", "LEE"]) allow(name, HOME, "HOUSEHOLD_ACCESS_MANAGE")
            make("moqui.security.UserGroupMember", {userGroupId: prefix + "_USERS", userId: ec.user.userId, fromDate: 0})
            make("mantle.record.RecordLinkType", {
                recordEntityName: LESSON,
                organizationField: "organizationPartyId",
                helpService: APP + "define#LessonHelpOwner"
            })
            for (let i = 0; i < 32; i++) tasks.push(makeTask())
        })
    },
    cleanupSpec() {
        system(() => call("delete#mantle.record.RecordLinkType", {recordEntityName: LESSON}))
    },
    cleanup() {
        ec.message.clearErrors()
    }
})

feature("a member and a child ask one person who lives there, and nobody else can be asked or asks", {
    when() {
        const recordId = task()
        const [first, second, look] = [task(), task(), task({statusId: "WeComplete"})]
        const business = task({ownerPartyId: BUSINESS, organizationPartyId: BUSINESS})
        const byBob = list =>
            being("BOB", HOME, () =>
                list.map(([key, helpKindEnumId, askedPartyId, recordEntityName = WORK]) =>
                    code(answerOf(APP + "ask#Question", {recordId: key, helpKindEnumId, askedPartyId, recordEntityName}))
                )
            )
        const asked = byBob([
            [first, "WhkHelp", id("CAROL")],
            [second, "WhkHelp", id("SAM")],
            ...["BOB", "DAN", "GRAN", "FINN", "ERIN"].map(name => [recordId, "WhkHelp", id(name)])
        ])
        // whom the owner of the record would let answer, from outside the household
        const outside = code(ask("SAM", lesson("SAM"), "WhkHelp", "FINN", {recordEntityName: LESSON}))
        const asking = [
            ["SAM", HOME],
            ["FINN", OTHER],
            ["BOB", BUSINESS],
            ["ERIN", BUSINESS],
            ["john.doe", BUSINESS]
        ].map(([name, household]) => code(ask(name, recordId, "WhkHelp", "CAROL", {}, household)))
        const things = byBob([
            [id("NONE"), "WhkHelp", id("CAROL")],
            [business, "WhkHelp", id("CAROL")],
            [id("CAROL"), "WhkHelp", id("CAROL"), "mantle.party.Party"],
            [recordId, "WhkOther", id("CAROL")],
            [look, "WhkHelp", id("CAROL")],
            [look, "WhkReview", id("CAROL")]
        ])
        return {asked, outside, asking, things}
    },
    then({asked, outside, asking, things}) {
        outside == "PERSON_UNAVAILABLE"
        asked == ["", "", ...Array(5).fill("PERSON_UNAVAILABLE")]
        asking == ["", ...Array(4).fill("RECORD_UNAVAILABLE")]
        things == [...Array(3).fill("RECORD_UNAVAILABLE"), "KIND_INVALID", "RECORD_CLOSED", ""]
    }
})

feature("a page, a script or REST asks, answers and ends nothing by itself", {
    when() {
        const recordId = task()
        const workHelpRequestId = asks("BOB", recordId, "WhkHelp", "CAROL")
        const recordEntityName = WORK
        return {
            refused: [
                doing("BOB", HOME, H + "request#WorkHelp", {
                    recordEntityName,
                    recordId,
                    helpKindEnumId: "WhkSwap",
                    askedPartyId: id("CAROL")
                }),
                doing("CAROL", HOME, H + "answer#WorkHelp", {workHelpRequestId, recordEntityName, isAgreed: true}),
                doing("BOB", HOME, H + "end#WorkHelp", {workHelpRequestId, recordEntityName})
            ].map(code),
            left: [stored(workHelpRequestId).answeredDate, isOver(workHelpRequestId), rows(HELP, {recordId}).length]
        }
    },
    then({refused, left}) {
        refused == Array(3).fill("OWNER_REQUIRED")
        left == [null, false, 1]
    }
})

feature("a question to one person is found by the two of them, and is answered by the one asked", {
    when() {
        const recordId = task()
        const workHelpRequestId = asks("BOB", recordId, "WhkHelp", "CAROL", {message: "The long ladder"})
        const who = [
            ["BOB", HOME],
            ["CAROL", HOME],
            // an organizer
            ["LEE", HOME],
            ["DAN", HOME],
            ["FINN", OTHER],
            ["BOB", BUSINESS],
            ["john.doe", BUSINESS]
        ]
        // by the service, and by the entity itself under the filters of the user's grant
        const finding = who.map(([name, household]) => both(name, household, workHelpRequestId))
        const [of] = found("CAROL", {recordId})
        const refused = [
            answer("LEE", workHelpRequestId, true),
            answer("CAROL", workHelpRequestId, true, {recordEntityName: LESSON})
        ].map(code)
        const {askedByPartyId} = answer("CAROL", workHelpRequestId, false, {answerText: "On Sunday"})
        const [mine] = found("BOB", {recordId})
        const messages = told(workHelpRequestId)
        // once it is over who asked finds it by the entity alone, and who was asked not at all
        end({workHelpRequestId})
        const over = ["BOB", "CAROL"].map(name => both(name, HOME, workHelpRequestId))
        return {
            finding,
            over,
            open: [nameOf(of.askedByPartyId), of.message, of.isMine, of.isOpen, of.mayAnswer, of.mayWithdraw],
            refused,
            askedBy: nameOf(askedByPartyId),
            answered: [
                mine.isOpen,
                mine.isAgreed,
                mine.answerText,
                nameOf(mine.answeredByPartyId),
                !!mine.answeredDate,
                mine.mayWithdraw
            ],
            told: messages
        }
    },
    then({finding, over, open, refused, askedBy, answered, told}) {
        finding == ["service,entity", "service,entity", ...Array(5).fill("")]
        over == ["entity", ""]
        open == ["BOB", "The long ladder", false, true, true, false]
        refused == ["RECORD_UNAVAILABLE", "RECORD_UNAVAILABLE"]
        askedBy == "BOB"
        answered == [false, false, "On Sunday", "CAROL", true, false]
        told == "Answered BOB,Asked CAROL"
    }
})

feature(
    "a question to anyone is found and answered by whom the owner lets, tells nobody, and needs a record that everybody sees",
    {
        when() {
            const recordId = task()
            const workHelpRequestId = asks("BOB", recordId, "WhkSwap", null)
            const names = ["BOB", "CAROL", "SAM", "DAN"]
            const finding = names.map(name => both(name, HOME, workHelpRequestId))
            const before = told(workHelpRequestId)
            const asker = code(answer("BOB", workHelpRequestId, true))
            const guest = code(answer("DAN", workHelpRequestId, true))
            const child = code(answer("SAM", workHelpRequestId, true))
            return {
                finding,
                before,
                asker,
                guest,
                child,
                after: names.map(name => finds(name, workHelpRequestId)),
                told: told(workHelpRequestId),
                hidden: code(ask("SAM", lesson("SAM"), "WhkHelp", null, {recordEntityName: LESSON}))
            }
        },
        then({finding, before, asker, guest, child, after, told, hidden}) {
            finding == ["service,entity", "service", "service", ""]
            before == ""
            asker == "RECORD_UNAVAILABLE"
            guest == "RECORD_UNAVAILABLE"
            child == ""
            after == [true, false, true, false]
            told == "Answered BOB"
            hidden == "PERSON_REQUIRED"
        }
    }
)

feature("of two who answer at once the first counts, and the second is told who that was", {
    when() {
        const workHelpRequestId = asks("BOB", task(), "WhkHelp", null)
        const answers = parallel(
            2,
            (i, a) => {
                const {as} = ec.resource
                    .script("component://mr-mantle/test/party/HouseholdFixture.js")
                    .fixture({prefix: a.prefix, artifact: "mantle.spec.WorkHelp", call, login})
                return as(a.names[i], a.household, () => {
                    try {
                        ec.service
                            .sync()
                            .name(a.service)
                            .parameters({workHelpRequestId: a.workHelpRequestId, isAgreed: true})
                            .call()
                        return ec.message.hasError() ? ec.message.getErrorsString() : ""
                    } catch (error) {
                        return String(error.message)
                    } finally {
                        ec.message.clearErrors()
                    }
                })
            },
            {prefix, names: ["CAROL", "LEE"], household: HOME, service: APP + "answer#Question", workHelpRequestId},
            {transaction: false}
        )
        const first = nameOf(stored(workHelpRequestId).answeredByPartyId)
        return {answers, first, again: answer(first, workHelpRequestId, false).error, told: told(workHelpRequestId)}
    },
    then({answers, first, again, told}) {
        answers.filter(text => text === "").length == 1
        answers[first === "CAROL" ? 0 : 1] == ""
        answers.find(Boolean).includes("ANSWERED_ALREADY: " + first)
        again.includes("You have answered this already")
        told == "Answered BOB"
    }
})

feature(
    "an asker has one open question of a kind about a record: the same person again is the same one, and another or anyone takes it back",
    {
        when() {
            const recordId = task()
            const first = ask("BOB", recordId, "WhkHelp", "CAROL")
            const same = ask("BOB", recordId, "WhkHelp", "CAROL")
            const swap = ask("BOB", recordId, "WhkSwap", "CAROL")
            const read = () => ["CAROL", "SAM"].map(name => reads(name, WORK, "workEffortId", recordId))
            const before = read()
            end({recordId, helpKindEnumId: "WhkSwap"})
            const other = ask("BOB", recordId, "WhkHelp", "SAM")
            const after = read()
            const late = code(answer("CAROL", first.workHelpRequestId, true))
            const anyone = ask("BOB", recordId, "WhkHelp", null)
            const anyoneAgain = ask("BOB", recordId, "WhkHelp", null)
            const ids = [first, swap, other, anyone].map(out => out.workHelpRequestId)
            return {
                isNew: [first, same, swap, other, anyone, anyoneAgain].map(out => out.isNew),
                isSame: [same.workHelpRequestId === ids[0], anyoneAgain.workHelpRequestId === ids[3]],
                over: ids.map(isOver),
                before,
                after,
                late,
                told: ids.map(told)
            }
        },
        then({isNew, isSame, over, before, after, late, told}) {
            isNew == [true, false, true, true, true, false]
            isSame == [true, true]
            over == [true, true, true, false]
            before == [true, false]
            after == [false, true]
            late == "QUESTION_ENDED"
            told == ["Asked CAROL", "Asked CAROL", "Asked SAM", ""]
        }
    }
)

feature(
    "two who ask the same person about one record have a question each, with their own words, and one ends without the other",
    {
        when() {
            const recordId = task()
            const ids = [
                ["BOB", "The ladder"],
                ["SAM", "The hose"],
                ["LEE", ""]
            ].map(([name, message]) => asks(name, recordId, "WhkHelp", "CAROL", {message}))
            const messages = found("CAROL", {recordId}).map(row => nameOf(row.askedByPartyId) + ": " + (row.message || ""))
            const sams = found("SAM", {recordId}).map(row => row.workHelpRequestId === ids[1])
            // Lee asks somebody else, and what the others asked stands
            ask("LEE", recordId, "WhkHelp", null)
            const replaced = ids.map(isOver)
            const told = ids.map(workHelpRequestId => answer("CAROL", workHelpRequestId, true).error || "").slice(0, 2)
            // Bob gave the thing up: what he asked ends, and nobody else's
            end({recordId, askedByPartyId: id("BOB")})
            const oneOver = [...ids.slice(0, 2).map(isOver), reads("CAROL", WORK, "workEffortId", recordId)]
            const {endedCount} = end({recordId, helpKindEnumId: "WhkHelp", askedPartyId: id("CAROL")})
            return {
                messages: messages.sort(),
                sams,
                replaced,
                told,
                oneOver,
                endedCount,
                reads: reads("CAROL", WORK, "workEffortId", recordId)
            }
        },
        then({messages, sams, replaced, told, oneOver, endedCount, reads}) {
            messages == ["BOB: The ladder", "LEE: ", "SAM: The hose"]
            sams == [true]
            replaced == [false, false, true]
            told == ["", ""]
            oneOver == [true, false, true]
            endedCount == 1
            reads == false
        }
    }
)

feature("a second question to the one who answered the first replaces it, and an owner ends its own kind of record alone", {
    when() {
        const about = {recordEntityName: LESSON}
        const recordId = lesson("SAM")
        const first = asks("SAM", recordId, "WhkReview", "CAROL", about)
        answer("CAROL", first, true, about)
        const second = asks("SAM", recordId, "WhkReview", "CAROL", about)
        const unsaid = !!end({workHelpRequestId: second, recordEntityName: null}).error
        const others = end({workHelpRequestId: second}).endedCount
        const {endedCount} = end({workHelpRequestId: second, ...about})
        return {
            isNew: first !== second,
            unsaid,
            others,
            endedCount,
            reads: readsLesson("CAROL", recordId),
            kept: stored(first).isAgreed
        }
    },
    then({isNew, unsaid, others, endedCount, reads, kept}) {
        isNew == true
        unsaid == true
        others == 0
        endedCount == 1
        reads == false
        kept == "Y"
    }
})

feature("who was asked reads a record that not everybody sees while it stands and after the answer, until its owner ends it", {
    when() {
        const recordId = lesson("SAM", "LEE")
        const about = {recordEntityName: LESSON}
        const read = (...names) => names.map(name => readsLesson(name, recordId))
        const before = read("CAROL")
        const workHelpRequestId = asks("SAM", recordId, "WhkReview", "CAROL", about)
        const open = read("CAROL", "LEE", "BOB")
        const elsewhere = [readsLesson("CAROL", recordId, BUSINESS), readsLesson("FINN", recordId, OTHER)]
        // the other helper, whom the owner admits beside the one asked, and one whom it does not
        const others = [
            code(answer("BOB", workHelpRequestId, true, about)),
            code(answer("LEE", workHelpRequestId, true, {...about, answerText: "Good"}))
        ]
        const answered = read("CAROL", "LEE")
        const {endedCount} = end({...about, recordId, helpKindEnumId: "WhkReview", askedPartyId: id("CAROL")})
        const {isAgreed, answerText, answeredByPartyId} = stored(workHelpRequestId)
        return {
            before,
            open,
            elsewhere,
            others,
            answered,
            endedCount,
            ended: read("CAROL"),
            kept: [isAgreed, answerText, nameOf(answeredByPartyId), isOver(workHelpRequestId)],
            finds: ["SAM", "CAROL"].map(name => finds(name, workHelpRequestId)),
            told: told(workHelpRequestId)
        }
    },
    then({before, open, elsewhere, others, answered, endedCount, ended, kept, finds, told}) {
        before == [false]
        open == [true, false, false]
        elsewhere == [false, false]
        others == ["RECORD_UNAVAILABLE", ""]
        answered == [true, false]
        endedCount == 1
        ended == [false]
        kept == ["Y", "Good", "LEE", true]
        finds == [false, false]
        told == "Answered SAM,Asked CAROL"
    }
})

feature("one's own open question is taken back, and no other", {
    when() {
        const take = (name, workHelpRequestId) => doing(name, HOME, H + "withdraw#WorkHelp", {workHelpRequestId})
        const [open, answered] = asksAll("BOB", [
            [task(), "WhkHelp", "CAROL"],
            [task(), "WhkHelp", "CAROL"]
        ])
        answer("CAROL", answered, true)
        const refused = [code(take("CAROL", open)), code(take("LEE", open)), take("BOB", answered).error]
        const own = [code(take("BOB", open)), code(take("BOB", open))]
        return {refused, own, over: [open, answered].map(isOver), told: told(open), late: code(answer("CAROL", open, true))}
    },
    then({refused, own, over, told, late}) {
        refused.slice(0, 2) == ["RECORD_UNAVAILABLE", "RECORD_UNAVAILABLE"]
        refused[2].includes("ANSWERED_ALREADY: CAROL")
        own == ["", ""]
        over == [true, false]
        told == "Asked CAROL"
        late == "QUESTION_ENDED"
    }
})

feature("help and a swap end as the task closes, answered or not, and a look stays; with the task all of them go", {
    when() {
        const recordId = task()
        const ids = asksAll("BOB", [
            [recordId, "WhkHelp", "CAROL"],
            [recordId, "WhkSwap", "SAM"],
            [recordId, "WhkReview", "CAROL"]
        ])
        answer("CAROL", ids[0], true)
        const before = ids.map(isOver)
        const closed = setStatus(recordId, "WeComplete").error || ""
        const after = ids.map(isOver)
        const kept = stored(ids[0]).isAgreed
        const deleted =
            doing("BOB", HOME, "mantle.work.WorkEffortServices.delete#WorkEffort", {workEffortId: recordId}).error || ""
        return {before, closed, after, kept, deleted, left: rows(HELP, {recordId}).length, told: ids.map(told)}
    },
    then({before, closed, after, kept, deleted, left, told}) {
        before == [false, false, false]
        closed == ""
        after == [true, true, false]
        kept == "Y"
        deleted == ""
        left == 0
        told == ["Answered BOB,Asked CAROL", "Asked SAM", "Asked CAROL"]
    }
})

feature("with a person's place in the household what they asked and were asked ends, and nobody writes to them of it", {
    when() {
        const about = {recordEntityName: LESSON}
        const [theirs, answeredForThem] = asksAll("UNA", [
            [task(), "WhkHelp", "CAROL"],
            [task(), "WhkHelp", "CAROL"]
        ])
        answer("CAROL", answeredForThem, true)
        const recordId = lesson("SAM")
        const [toThem, answeredByThem] = asksAll("SAM", [
            [recordId, "WhkReview", "UNA", about],
            [lesson("SAM"), "WhkHelp", "UNA", about]
        ])
        answer("UNA", answeredByThem, true, about)
        const between = asks("BOB", task(), "WhkHelp", "CAROL")
        const before = readsLesson("UNA", recordId)
        const left =
            doing("UNA", HOME, "mantle.party.HouseholdServices.end#Member", {
                organizationPartyId: HOME,
                householdMemberId: id("UNA") + "_" + HOME
            }).error || ""
        return {
            before,
            left,
            over: [theirs, answeredForThem, toThem, answeredByThem, between].map(isOver),
            kept: stored(answeredByThem).isAgreed,
            late: code(answer("CAROL", theirs, true)),
            asked: code(ask("BOB", task(), "WhkHelp", "UNA"))
        }
    },
    then({before, left, over, kept, late, asked}) {
        before == true
        left == ""
        over == [true, false, true, true, false]
        kept == "Y"
        late == "QUESTION_ENDED"
        asked == "PERSON_UNAVAILABLE"
    }
})

feature("a member who becomes a guest is asked nothing any more, and has asked nothing", {
    when() {
        const about = {recordEntityName: LESSON}
        const recordId = lesson("SAM")
        const ids = [asks("SAM", recordId, "WhkReview", "MAX", about), asks("MAX", task(), "WhkHelp", "CAROL")]
        const before = readsLesson("MAX", recordId)
        const {error} = doing("BOB", HOME, "mantle.party.HouseholdServices.change#MemberKind", {
            organizationPartyId: HOME,
            householdMemberId: id("MAX") + "_" + HOME,
            memberKindEnumId: "HmkGuest",
            householdBundleId: prefix + "_GUEST"
        })
        return {error: error || "", before, over: ids.map(isOver), after: readsLesson("MAX", recordId)}
    },
    then({error, before, over, after}) {
        error == ""
        before == true
        over == [true, true]
        after == false
    }
})

feature("who asked and is out of the household, or sees the record no more, is not told of the answer", {
    when() {
        const about = {recordEntityName: LESSON}
        const recordId = lesson("SAM")
        const workHelpRequestId = asks("SAM", recordId, "WhkReview", "CAROL", about)
        // the lesson is another's now
        system(() => call("update#" + LESSON, {audienceRecordId: recordId, ownerPartyId: id("LEE")}))
        const unseen = code(answer("CAROL", workHelpRequestId, true, about))
        // a guest asks about a task that is theirs, and it is given to somebody else
        const given = task()
        const {workEffortPartyId} = system(() =>
            make(WORK + "Party", {workEffortId: given, partyId: id("DAN"), roleTypeId: "Assignee", fromDate: 0})
        )
        const [byGuest, stillTheirs] = asksAll("DAN", [
            [given, "WhkHelp", "BOB"],
            [given, "WhkSwap", "BOB"]
        ])
        answer("BOB", stillTheirs, true)
        system(() => call("update#" + WORK + "Party", {workEffortPartyId, thruDate: ec.user.nowTimestamp}))
        answer("BOB", byGuest, true)
        return {unseen, told: [workHelpRequestId, stillTheirs, byGuest].map(told)}
    },
    then({unseen, told}) {
        unseen == ""
        told == ["Asked CAROL", "Answered DAN,Asked BOB", "Asked BOB"]
    }
})

feature("a notice names nobody and nothing, and says which kind of question it is", {
    when() {
        const kinds = ["WhkHelp", "WhkReview", "WhkSwap"]
        const ids = asksAll(
            "BOB",
            kinds.map(kind => [task(), kind, "LEE", {message: "Secret"}])
        )
        const notices = rows("moqui.security.user.NotificationMessageByUser", {topic: "WorkHelpAsked", userId: id("LEE")}).filter(
            row => ids.includes(JSON.parse(row.messageJson).workHelpRequestId)
        )
        return {
            titles: notices.map(row => row.titleText).sort(),
            fields: Object.keys(JSON.parse(notices[0].messageJson)).sort().join()
        }
    },
    then({titles, fields}) {
        titles == ["You are asked for help", "You are asked to have a look at something", "You are asked to swap"]
        fields == "helpKindEnumId,organizationPartyId,recordEntityName,recordId,workHelpRequestId"
    }
})

feature("a closed household asks and answers no more", {
    when() {
        const open = asks("BOB", task(), "WhkHelp", "CAROL")
        const recordId = task()
        const profile = closedDate =>
            system(() => call("update#mantle.party.HouseholdProfile", {organizationPartyId: HOME, closedDate}))
        profile(ec.user.nowTimestamp)
        const closed = [code(ask("BOB", recordId, "WhkHelp", "CAROL")), code(answer("CAROL", open, true))]
        profile(null)
        return {closed, answered: stored(open).answeredDate}
    },
    then({closed, answered}) {
        closed == ["HOUSEHOLD_CLOSED", "HOUSEHOLD_CLOSED"]
        answered == null
    }
})

feature("an owner that fails hides its own questions alone, and keeps nobody from finishing a task", {
    when() {
        const owner = (recordEntityName, helpService) =>
            system(() => call("update#mantle.record.RecordLinkType", {recordEntityName, helpService}))
        const recordId = task()
        const ids = asksAll("SAM", [
            [lesson("SAM"), "WhkReview", "CAROL", {recordEntityName: LESSON}],
            [recordId, "WhkReview", "CAROL"],
            [recordId, "WhkHelp", "CAROL"]
        ])
        const listed = () => {
            const shown = found("CAROL").map(row => row.workHelpRequestId)
            return ids.map(workHelpRequestId => shown.includes(workHelpRequestId))
        }
        const before = listed()
        owner(LESSON, APP + "define#NoOwner")
        const failing = listed()
        owner(LESSON, APP + "define#LessonHelpOwner")
        const {helpService} = rows("mantle.record.RecordLinkType", {recordEntityName: WORK})[0]
        owner(WORK, APP + "define#NoOwner")
        const closed = setStatus(recordId, "WeComplete").error || ""
        owner(WORK, helpService)
        return {before, failing, closed, statusId: rows(WORK, {workEffortId: recordId})[0].statusId, over: ids.map(isOver)}
    },
    then({before, failing, closed, statusId, over}) {
        before == [true, true, true]
        failing == [false, true, true]
        closed == ""
        statusId == "WeComplete"
        over == [false, false, true]
    }
})

feature("a merged person has what the other was asked and asked, asks themself nothing, and keeps one open question of a kind", {
    when() {
        const recordId = task()
        const ids = [
            asks("BOB", task(), "WhkHelp", "LEE"),
            asks("SAM", task(), "WhkHelp", "LEE"),
            asks("LEE", task(), "WhkHelp", "CAROL"),
            asks("LEE", recordId, "WhkHelp", "CAROL"),
            asks("SAM", recordId, "WhkHelp", "CAROL")
        ]
        const merge = () =>
            ec.resource.script("component://mr-mantle/service/mantle/work/WorkHelp.js").mergeParties(id("SAM"), id("LEE"))
        system(() => ec.transaction.runRequireNew(null, "The spec's merge failed", merge))
        return {
            merged: ids
                .map(stored)
                .map(row => nameOf(row.askedByPartyId) + " " + nameOf(row.askedPartyId) + (row.thruDate ? " over" : ""))
        }
    },
    then({merged}) {
        merged == ["BOB SAM", "SAM SAM over", "SAM CAROL", "SAM CAROL over", "SAM CAROL"]
    }
})

feature("a task that is closed as it is stored whole ends its questions too", {
    when() {
        const recordId = task()
        const workHelpRequestId = asks("BOB", recordId, "WhkHelp", "CAROL")
        const {error} = doing("BOB", HOME, "store#" + WORK, {workEffortId: recordId, statusId: "WeComplete"})
        return {error: error || "", over: isOver(workHelpRequestId)}
    },
    then({error, over}) {
        error == ""
        over == true
    }
})
