// The hand-overs of one organization's own things of a person (UlkHandOver; mantle.party.IdentityServices.read#LeaverResources): of a
// fixed term that ends while the person works on for another organization, which hands on the employer's own things and touches no
// access, and is made for nothing old, nor when there is nothing; and of a third organization that owns something of a leaver, whose own
// operators are told of it once, for each account, also when its owner could not be asked at first. The owner asked is a stand-in for
// the app's, over real calendars. Standalone (LeaverThingsFixtures). A separation's own things are EmploymentLeaverThings'.
// Run: ./moq test mr-mantle --spec LeaverHandOvers
const prefix = "LHOV_SPEC"
const {
    S,
    state,
    as,
    rows,
    one,
    organization,
    person,
    member,
    leaver,
    leaves,
    endAccess,
    hireAt,
    accountOf,
    endOf,
    runDueJob,
    setTerm,
    toldOf,
    day,
    OPERATION,
    waits,
    setupOwners,
    withOwners,
    nowMs,
    calendar,
    stepsOf,
    things,
    handOn,
    termText,
    operationsAt,
    statusOf,
    worksOn
} = ec.resource.script("component://mr-mantle/test/party/LeaverThingsFixtures.js")({prefix, tag: "lhov", title: "Hand Over Spec"})
// a third organization, with an operator and staff of its own
const third = {}

spec({
    setupSpec() {
        setupOwners()
        third.orgC = organization("C", "Hand Over Spec C")
        third.operator = person("Third", [third.orgC], "lhov.third", "PrtAgent")
        for (const name of ["_OPERATORS", "_OWNERS"]) member(prefix + name, third.operator.userId)
        third.heir = person("Thirdheir", [third.orgC], "lhov.thirdheir")
    },
    cleanupSpec() {
        ec.message.clearErrors()
        ec.artifactExecution.disableAuthz()
        login("john.doe")
    }
})

feature("a fixed term that ends while the person works on elsewhere hands on the employer's own things, and touches no access", {
    when() {
        const who = worksOn("Worker", nowMs() - day)
        calendar(who, "Worker own")
        const ofA = calendar(who, "Worker A", state.orgA)
        calendar(who, "Worker B", state.orgB)
        const access = () => [accountOf(who, "Worker"), endOf(who)].join()
        const out = {before: access()}
        runDueJob([who])
        const [operationId] = operationsAt(who, state.orgA)
        out.made = [
            one(OPERATION, {userLifecycleOperationId: operationId}).kindEnumId,
            stepsOf(operationId).length,
            things(operationId)
        ].join()
        out.hr = termText(who)
        // the next day
        runDueJob([who])
        out.told = toldOf(operationId).join()
        // the days that pass do not read the notice for who was told of it
        out.unread = rows("moqui.security.user.NotificationMessage", {topic: "IdentityOperatorRequest"})
            .filter(row => JSON.parse(row.messageJson).operationId === operationId)
            .flatMap(row => rows("moqui.security.user.NotificationMessageUser", {notificationMessageId: row.notificationMessageId}))
            .every(row => !row.viewedDate)
        const {error} = handOn(operationId, "Worker A")
        out.handed = [error, things(operationId), statusOf(operationId), termText(who)].join("|")
        out.manages = rows("mantle.work.calendar.CalendarShare", {calendarId: ofA, thruDate: null})
            .map(row => row.userId)
            .join()
        runDueJob([who])
        out.operations = rows(OPERATION, {userId: who.userId}).length
        out.after = access()
        return out
    },
    then(out) {
        out.before.startsWith("enabled app ssh 1")
        out.made === "UlkHandOver,1,Worker A:Waiting"
        out.hr === waits
        out.told === "Things of a leaver to hand on Hand Over Spec A"
        out.unread === true
        out.handed === "|Worker A:Done|Completed|"
        out.manages === state.heir.userId
        out.operations === 1
        out.after === out.before
    }
})

feature(
    "a hand-over is made for no old term and for nothing to hand on, and ends when the term goes on or the person is hired again",
    {
        when() {
            const out = {}
            const old = worksOn("Old", nowMs() - 100 * day)
            calendar(old, "Old A", state.orgA)
            const nothing = worksOn("Nothing", nowMs() - day)
            calendar(nothing, "Nothing own")
            runDueJob([old, nothing])
            out.none = [old, nothing].map(who => rows(OPERATION, {userId: who.userId}).length + termText(who)).join()

            const extended = worksOn("Goes", nowMs() - day)
            calendar(extended, "Goes A", state.orgA)
            runDueJob([extended])
            const newEnd = nowMs() + 5 * day
            setTerm(extended, newEnd)
            runDueJob([extended])
            const [first] = operationsAt(extended, state.orgA)
            out.extended = [statusOf(first), things(first), termText(extended)].join("|")
            runDueJob([extended], newEnd)
            out.newEnd = operationsAt(extended, state.orgA).map(things).join("|")

            const back = worksOn("Hired", nowMs() - day)
            calendar(back, "Hired A", state.orgA)
            runDueJob([back])
            hireAt(back, state.orgA, ec.user.nowTimestamp)
            runDueJob([back])
            out.back = operationsAt(back, state.orgA)
                .map(id => [statusOf(id), things(id), toldOf(id).length].join())
                .join("|")
            return out
        },
        then(out) {
            out.none === "0,0"
            out.extended === "Withdrawn|Goes A:Skipped|"
            out.newEnd === "Goes A:Skipped|Goes A:Waiting"
            out.back === "Completed,Hired A:Skipped,1"
        }
    }
)

feature("the operators of a third organization are told once that something of theirs waits, and read nothing of the employer", {
    when() {
        const out = {}
        const who = leaver("Leaves", nowMs() - day, "Y")
        calendar(who, "Leaves own")
        calendar(who, "Leaves C", third.orgC)
        const operationId = endAccess(who.changeId, state.hr.username).operationId
        runDueJob([who])
        runDueJob([who])
        const [theirs, ...more] = operationsAt(who, third.orgC)
        out.employer = things(operationId)
        out.theirs = [things(theirs), more.length].join()
        out.told = [toldOf(theirs, third.operator.userId).join(), toldOf(theirs).length].join("|")
        const read = as(third.operator.username, S + "get#Lifecycle", {operationId: theirs})
        const text = JSON.stringify(read)
        out.read = [read.error, read.operation.reason, text.includes("Hand Over Spec A"), text.includes(operationId)].join("|")
        // while they work for an organization of the instance again it stays with them
        hireAt(who, state.orgB, ec.user.nowTimestamp)
        runDueJob([who])
        out.worksAgain = [things(theirs), stepsOf(theirs)[0].reason].join("|")

        const gone = leaver("Gone", nowMs() - day, "Y")
        calendar(gone, "Gone C", third.orgC)
        endAccess(gone.changeId, state.hr.username)
        const [handed] = operationsAt(gone, third.orgC)
        const {error} = handOn(handed, "Gone C", third.operator.username, third.heir)
        runDueJob([gone])
        out.handed = [
            error,
            operationsAt(gone, third.orgC)
                .map(id => things(id) + statusOf(id))
                .join()
        ].join("|")

        // one who works on for another organization does not leave
        const stays = leaver("Stays", nowMs() - day, "Y", [state.orgB])
        calendar(stays, "Stays C", third.orgC)
        endAccess(stays.changeId, state.hr.username)
        out.stays = operationsAt(stays, third.orgC).length
        return out
    },
    then(out) {
        out.employer.startsWith("Leaves own:Waiting")
        !out.employer.includes("Leaves C")
        out.theirs === "Leaves C:Waiting,0"
        out.told === "Things of a leaver to hand on Hand Over Spec C|0"
        out.read === "|The person leaves|false|false"
        out.worksAgain === "Leaves C:Skipped|The person works on: it stays with them"
        out.handed === "|Gone C:DoneCompleted"
        out.stays === 0
    }
})

feature("each account of a leaver has its own hand-over to a third organization, made once its lookup gets an answer", {
    when() {
        const out = {}
        const who = leaver("Twice", nowMs() - day, "Y")
        const username = "lhov.twice.second"
        const second = {
            userId: call("mantle.party.PartyServices.create#PartyUserAccount", {
                partyId: who.partyId,
                username,
                emailAddress: username + "@example.com"
            }).userId
        }
        calendar(who, "First C", third.orgC)
        calendar(second, "Second C", third.orgC)
        const theirs = () => [who, second].map(account => operationsAt(account, third.orgC).map(things).join("|")).join()
        // the owner cannot be asked for them at first, the next day the lookup fails, and the day after its answer is lost
        withOwners("find#UnansweredThird", () => endAccess(who.changeId, state.hr.username))
        out.unanswered = theirs()
        withOwners("find#BrokenThird", () => runDueJob([who]))
        out.broken = theirs()
        withOwners("find#LostThird", () => runDueJob([who]))
        out.lost = theirs()
        runDueJob([who])
        runDueJob([who])
        out.made = theirs()
        const operations = [who, second].flatMap(account => operationsAt(account, third.orgC))
        out.told = operations.map(id => toldOf(id, third.operator.userId).length).join()
        return out
    },
    then(out) {
        out.unanswered === ","
        out.broken === ","
        out.lost === ","
        out.made === "First C:Waiting,Second C:Waiting"
        out.told === "1,1"
    }
})
