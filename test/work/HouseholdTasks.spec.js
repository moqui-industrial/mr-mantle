// The tasks of a home (service/mantle/work/HouseholdTasks.js, WorkUndo.js; mr-home plan/design-core-apps.md §6.5): who makes, takes, gives,
// changes, finishes and deletes a household's task of no project, that who sees a task stays as it was made, that it is given to the
// household's people alone, and the user's own last change of status taken back. Bob is in Jones Household and at Bob Jones Consulting,
// Carol in the household alone, Sam a child of it, Gran a member with no account and Dan a guest; Finn is of another household.
// Run: ./moq test mr-mantle --spec HouseholdTasks
const prefix = "HTK"
const HOME = prefix + "_HOME",
    OTHER = prefix + "_HOME2",
    BUSINESS = prefix + "_BUS"
const {id, system, make, organization, person, member, allow, as, grant} = ec.resource
    .script("component://mr-mantle/test/party/HouseholdFixture.js")
    .fixture({prefix, artifact: "mantle.spec.HouseholdTasks", call, login})
const T = "mantle.work.TaskServices.",
    W = "mantle.work.WorkEffortServices."
const WORK = "mantle.work.effort.WorkEffort",
    PARTY = WORK + "Party"
const day = 86400000
const rows = (entity, conditions) =>
    Array.from(ec.entity.find(entity).condition(conditions).useCache(false).disableAuthz().list())
const stored = workEffortId => rows(WORK, {workEffortId})[0] || null
const nameOf = partyId => (partyId ? partyId.substring(prefix.length + 1) : null)
const assignees = workEffortId =>
    rows(PARTY, {workEffortId, roleTypeId: "Assignee"})
        .filter(row => !row.thruDate)
        .map(row => nameOf(row.partyId))
        .sort()
        .join()

// A service called by a person in a household (undefined: in a business's request), and its answer or {error}
function doing(name, household, service, parameters) {
    return as(name, household, () => {
        try {
            const out = ec.service.sync().name(service).parameters(parameters).call() || {}
            return ec.message.hasError() ? {error: ec.message.getErrorsString().trim()} : out
        } catch (error) {
            return {error: String(error.message)}
        } finally {
            ec.message.clearErrors()
        }
    })
}
// "" for what was done, else the code of the refusal, or its text where it has none
const refusal = (...given) => (doing(...given).error || "").replace(/^(?:Error: )?([A-Z_]+): [^]*$/, "$1")
const text = (...given) => (doing(...given).error || "").replace(/^(?:Error: )?[A-Z_]+: /, "")
const task = (name, household, workEffortName, more = {}) =>
    doing(name, household, T + "create#SimpleTask", {workEffortName, ownerPartyId: HOME, ...more})
const made = (...given) => {
    const {workEffortId, error} = task(...given)
    if (error) throw new Error(error)
    return workEffortId
}
const may = (name, household, workEffortId) =>
    as(name, household, () => {
        const out = ec.service
            .sync()
            .name(T + "get#TaskAccess")
            .parameters({workEffortId, need: "check", app: "projects"})
            .call()
        return [out.visible && "sees", out.canUpdate && "changes", out.canDelete && "deletes"].filter(Boolean).join()
    })
// What a person's phone does by CalDAV: a request of its own, whose grant has no filters
const phone = (name, service, parameters) =>
    as(name, undefined, () => {
        const was = ec.artifactExecution.disableAuthz()
        try {
            return ec.service
                .sync()
                .name("mantle.work.CalendarDavServices." + service)
                .parameters({collectionId: "tasks", ...parameters})
                .call()
        } finally {
            if (!was) ec.artifactExecution.enableAuthz()
        }
    })
const todo = (uid, summary, status, percent) =>
    ["BEGIN:VCALENDAR", "VERSION:2.0", "BEGIN:VTODO", "UID:" + uid, "SUMMARY:" + summary, "STATUS:" + status]
        .concat("PERCENT-COMPLETE:" + percent, "END:VTODO", "END:VCALENDAR", "")
        .join("\r\n")
const link = (workEffortId, toWorkEffortId, workEffortAssocTypeEnumId) =>
    system(() => make(WORK + "Assoc", {workEffortId, toWorkEffortId, workEffortAssocTypeEnumId, fromDate: 0}))
const undo = (name, household, workEffortId) => refusal(name, household, T + "undo#TaskStatus", {workEffortId})
const setStatus = (name, household, workEffortId, statusId) =>
    doing(name, household, T + "set#TaskStatus", {workEffortId, statusId})

spec({
    setupSpec() {
        system(() => {
            organization(HOME, "Jones Household", true)
            organization(OTHER, "Smith Household", true)
            organization(BUSINESS, "Bob Jones Consulting", false)
            make("moqui.security.UserGroup", {userGroupId: prefix + "_USERS", description: "Household task users"})
            make("moqui.security.UserGroup", {
                userGroupId: prefix + "_MANAGERS",
                description: "Household task managers of projects"
            })
            make("moqui.security.UserGroupPermission", {
                userGroupId: prefix + "_MANAGERS",
                userPermissionId: "PROJECT_MANAGE",
                fromDate: 0
            })
            grant(prefix, prefix + "_USERS", ["MANTLE_USER_ORG", "MANTLE_PRIVATE_CONTACT"])
            person("BOB", BUSINESS, [BUSINESS, HOME], [prefix + "_MANAGERS"])
            person("CAROL", HOME, [HOME])
            person("SAM", HOME, [HOME])
            person("LEE", HOME, [HOME])
            person("DAN", "_NA_", [])
            person("FINN", OTHER, [OTHER])
            person("ERIN", BUSINESS, [BUSINESS])
            make("mantle.party.Party", {partyId: id("GRAN"), partyTypeEnumId: "PtyPerson", ownerPartyId: HOME})
            make("mantle.party.Person", {partyId: id("GRAN"), firstName: "Gran", lastName: "Jones"})
            for (const name of ["BOB", "CAROL", "GRAN", "LEE"]) member(name, HOME, "HmkMember")
            member("SAM", HOME, "HmkChild")
            member("DAN", HOME, "HmkGuest")
            member("FINN", OTHER, "HmkMember")
            allow("CAROL", HOME, "HOUSEHOLD_ACCESS_MANAGE")
            // the administrator of the server has the grant too
            make("moqui.security.UserGroupMember", {userGroupId: prefix + "_USERS", userId: ec.user.userId, fromDate: 0})
        })
    },
    cleanup() {
        ec.message.clearErrors()
    }
})

feature("a member and a child make a task of the household; a guest, another household, a business and an administrator do not", {
    when() {
        const answers = [
            ["BOB", HOME],
            ["SAM", HOME],
            ["DAN", HOME],
            ["FINN", OTHER],
            ["CAROL", null],
            ["BOB", undefined],
            ["john.doe", undefined]
        ].map(([name, household]) => {
            const {workEffortId, error} = task(name, household, "Sweep")
            const row = workEffortId && stored(workEffortId)
            return row ? [nameOf(row.ownerPartyId), nameOf(row.organizationPartyId)].join() : error.split(":")[0]
        })
        return {answers}
    },
    then({answers}) {
        answers == ["HOME,HOME", "HOME,HOME", ...Array(5).fill("PERMISSION_DENIED")]
    }
})

feature("a task with no owner named is private: only the person's own, and given to nobody else", {
    when() {
        const {workEffortId} = doing("CAROL", HOME, T + "create#SimpleTask", {workEffortName: "Present for Sam"})
        const {ownerPartyId, organizationPartyId} = stored(workEffortId)
        return {
            owner: [nameOf(ownerPartyId), organizationPartyId ?? null],
            seen: ["CAROL", "BOB", "SAM"].map(name => may(name, HOME, workEffortId)),
            given: refusal("CAROL", HOME, W + "add#WorkEffortParty", {workEffortId, partyId: id("SAM"), roleTypeId: "Assignee"}),
            taken: refusal("CAROL", HOME, W + "add#WorkEffortParty", {
                workEffortId,
                partyId: id("CAROL"),
                roleTypeId: "Assignee"
            }),
            madeFor: refusal("CAROL", HOME, T + "create#SimpleTask", {workEffortName: "Read", assignToPartyId: id("SAM")})
        }
    },
    then({owner, seen, given, taken, madeFor}) {
        owner == ["CAROL", null]
        seen == ["sees,changes,deletes", "", ""]
        given == "PARTY_UNAVAILABLE"
        taken == ""
        madeFor == "PERMISSION_DENIED"
    }
})

feature("a household's task is given to its people, by party, and changed by any of them; a guest changes one that names them", {
    when() {
        const workEffortId = made("BOB", HOME, "Shopping", {assignToPartyId: id("GRAN")})
        const add = (name, household, whom) =>
            refusal(name, household, W + "add#WorkEffortParty", {workEffortId, partyId: id(whom), roleTypeId: "Assignee"})
        const before = may("DAN", HOME, workEffortId)
        // whatever writes it: the row itself, as Mantle's own services do
        const row = system(() => {
            try {
                make(PARTY, {workEffortId, partyId: id("ERIN"), roleTypeId: "Assignee", fromDate: ec.user.nowTimestamp})
                return ""
            } catch (error) {
                return String(error.message).includes("PARTY_UNAVAILABLE") ? "PARTY_UNAVAILABLE" : String(error.message)
            } finally {
                ec.message.clearErrors()
            }
        })
        const given = {
            colleague: add("BOB", HOME, "ERIN"),
            neighbor: add("CAROL", HOME, "FINN"),
            atWork: add("BOB", undefined, "SAM"),
            child: add("SAM", HOME, "SAM"),
            guest: add("CAROL", HOME, "DAN")
        }
        return {
            given: {...given, row},
            on: assignees(workEffortId),
            madeForColleague: refusal("BOB", HOME, T + "create#SimpleTask", {
                workEffortName: "Report",
                ownerPartyId: HOME,
                assignToPartyId: id("ERIN")
            }),
            may: {
                maker: may("BOB", HOME, workEffortId),
                organizer: may("CAROL", HOME, workEffortId),
                child: may("SAM", HOME, workEffortId),
                guest: [before, may("DAN", HOME, workEffortId)],
                elsewhere: [
                    ["BOB", undefined],
                    ["CAROL", undefined],
                    ["CAROL", null],
                    ["FINN", OTHER],
                    ["ERIN", undefined],
                    ["john.doe", undefined]
                ].map(([name, household]) => may(name, household, workEffortId))
            },
            // what may name work to a person, as a list to choose from
            named: [
                ["SAM", HOME],
                ["BOB", undefined],
                ["john.doe", undefined]
            ].map(([name, household]) =>
                as(
                    name,
                    household,
                    () =>
                        ec.resource.script("component://mr-mantle/service/mantle/work/WorkAccess.js").seenByUser([workEffortId])
                            .size
                )
            ),
            renamed: refusal("SAM", HOME, T + "update#Task", {workEffortId, workEffortName: "Shopping for Sunday"}),
            finished: refusal("DAN", HOME, T + "set#TaskStatus", {workEffortId, statusId: "WeComplete"}),
            byWork: text("BOB", undefined, T + "set#TaskStatus", {workEffortId, statusId: "WeInProgress"}),
            missing: text("BOB", undefined, T + "set#TaskStatus", {workEffortId: "HTK_NO_TASK", statusId: "WeInProgress"}),
            workEffortId
        }
    },
    then({given, on, madeForColleague, may, named, renamed, finished, byWork, missing, workEffortId}) {
        given ==
            {
                colleague: "PARTY_UNAVAILABLE",
                neighbor: "PARTY_UNAVAILABLE",
                atWork: "PERMISSION_DENIED",
                child: "",
                guest: "",
                row: "PARTY_UNAVAILABLE"
            }
        on == "DAN,GRAN,SAM"
        madeForColleague == "PARTY_UNAVAILABLE"
        may ==
            {
                maker: "sees,changes,deletes",
                organizer: "sees,changes,deletes",
                child: "sees,changes",
                guest: ["", "sees,changes"],
                elsewhere: ["", "", "", "", "", ""]
            }
        named == [1, 0, 0]
        renamed == ""
        finished == ""
        // as one that is not there
        byWork.replace(workEffortId, "HTK_NO_TASK") == missing
        missing != ""
    }
})

feature("who sees a task stays as it was made: its owner, a parent of the other audience, a sub-task and a copy", {
    when() {
        const shared = made("BOB", HOME, "Garden")
        const own = made("BOB", HOME, "Letter", {ownerPartyId: id("BOB")})
        const under = made("SAM", HOME, "Water the beans", {parentWorkEffortId: shared, ownerPartyId: null})
        // a guest's copy is a task they make: for themself, under one that names them
        const copyByGuest = (baseWorkEffortId, copyParty) =>
            refusal("DAN", HOME, W + "clone#WorkEffort", {baseWorkEffortId, workEffortName: "Again", copyParty})
        const named = made("BOB", HOME, "Hedge", {assignToPartyId: id("DAN")})
        const part = made("BOB", HOME, "Cut the hedge", {parentWorkEffortId: named, assignToPartyId: id("DAN")})
        const guest = [copyByGuest(named, true), copyByGuest(part, false), copyByGuest(part, true)]
        const {workEffortId: copy, error} = doing("CAROL", HOME, W + "clone#WorkEffort", {
            baseWorkEffortId: shared,
            workEffortName: "Garden again",
            copyParty: true
        })
        const change = (service, workEffortId, values) => refusal("BOB", HOME, service, {workEffortId, ...values})
        return {
            error,
            guest,
            refused: [
                change(T + "update#Task", shared, {ownerPartyId: id("BOB")}),
                change(W + "update#WorkEffort", shared, {ownerPartyId: id("CAROL")}),
                change(T + "update#Task", own, {ownerPartyId: HOME}),
                change(T + "update#Task", own, {ownerPartyId: id("SAM")}),
                change(T + "update#Task", own, {parentWorkEffortId: shared}),
                change(T + "move#Task", own, {parentWorkEffortId: shared}),
                refusal("BOB", undefined, T + "update#Task", {workEffortId: own, ownerPartyId: HOME})
            ],
            still: [shared, own, under, copy].map(workEffortId => nameOf(stored(workEffortId)?.ownerPartyId))
        }
    },
    then({error, guest, refused, still}) {
        error == null
        guest == ["PERMISSION_DENIED", "PERMISSION_DENIED", ""]
        refused == Array(7).fill("AUDIENCE_FIXED")
        still == ["HOME", "BOB", "HOME", "HOME"]
    }
})

feature("a private task made of a chat message is the person's own, and is made for nobody else", {
    when() {
        const {chatRoomId, eventSeq} = as("CAROL", HOME, () => {
            const was = ec.artifactExecution.disableAuthz()
            try {
                const CHAT = "org.moqui.chat.ChatServices."
                const {chatRoomId} = call(CHAT + "create#Room", {roomTypeEnumId: "CrtDirect", memberUserIdList: [id("BOB")]})
                return {chatRoomId, eventSeq: call(CHAT + "send#Message", {chatRoomId, body: "<p>Call the plumber</p>"}).eventSeq}
            } finally {
                if (!was) ec.artifactExecution.enableAuthz()
            }
        })
        const make = more =>
            doing("CAROL", HOME, "mantle.party.CommunicationServices.create#RecordFromChatMessage", {
                chatRoomId,
                eventSeq,
                recordKind: "task",
                ...more
            })
        const {workEffortId, error} = make({})
        return {
            error,
            owner: nameOf(stored(workEffortId)?.ownerPartyId),
            on: assignees(workEffortId),
            forAnother: make({assignToPartyId: id("BOB")}).error
        }
    },
    then({error, owner, on, forAnother}) {
        error == null
        owner == "CAROL"
        on == "CAROL"
        forAnother.includes("A private task is only yours")
    }
})

feature(
    "a household's task is not done over an open sub-item, which its people are told by name; its duplicate is done with it",
    {
        when() {
            const workEffortId = made("BOB", HOME, "Clean the kitchen", {assignToPartyId: id("DAN")})
            const part = made("BOB", HOME, "Clean the oven", {parentWorkEffortId: workEffortId})
            const finish = (name, id) =>
                doing(name, HOME, T + "set#TaskStatus", {workEffortId: id, statusId: "WeComplete"}).error || ""
            const refusals = {member: finish("CAROL", workEffortId), guest: finish("DAN", workEffortId)}
            setStatus("CAROL", HOME, part, "WeComplete")
            const again = made("SAM", HOME, "Kitchen")
            link(again, workEffortId, "WeatDuplicates")
            refusals.after = finish("CAROL", workEffortId)
            // private ones, of who has HOME alone
            const [own, ownAgain] = ["Tax papers", "Taxes"].map(name => made("CAROL", HOME, name, {ownerPartyId: id("CAROL")}))
            link(ownAgain, own, "WeatDuplicates")
            finish("CAROL", own)
            return {refusals, part, statuses: [again, ownAgain].map(id => stored(id).statusId)}
        },
        then({refusals, part, statuses}) {
            refusals.member.includes(": Clean the oven")
            !refusals.member.includes(part)
            refusals.guest.includes("other work on it is still open")
            !refusals.guest.includes("Clean the oven")
            refusals.after == ""
            statuses == ["WeComplete", "WeComplete"]
        }
    }
)

feature("a guest adds a task for themself under one that names them, and no other", {
    when() {
        const parentWorkEffortId = made("CAROL", HOME, "Paint the fence", {assignToPartyId: id("DAN")})
        const add = (name, more) =>
            refusal(name, HOME, T + "create#SimpleTask", {workEffortName: "Buy paint", parentWorkEffortId, ...more})
        const other = made("CAROL", HOME, "Fix the gate")
        return {
            own: add("DAN", {assignToPartyId: id("DAN")}),
            forNobody: add("DAN", {}),
            elsewhere: add("DAN", {assignToPartyId: id("DAN"), parentWorkEffortId: other})
        }
    },
    then({own, forNobody, elsewhere}) {
        own == ""
        forNobody == "PERMISSION_DENIED"
        elsewhere == "PERMISSION_DENIED"
    }
})

feature("a task made for a request of the household is the household's, and not a guest's to make", {
    when() {
        const requestId = id("REQUEST")
        system(() =>
            make("mantle.request.Request", {
                requestId,
                requestName: "A new lamp",
                requestTypeEnumId: "RqtSupport",
                statusId: "ReqSubmitted",
                organizationPartyId: HOME
            })
        )
        const add = name => doing(name, HOME, T + "create#SimpleTask", {workEffortName: "Choose a lamp", requestId})
        const {workEffortId, error} = add("BOB")
        return {error, owner: nameOf(stored(workEffortId)?.ownerPartyId), guest: !!add("DAN").error}
    },
    then({error, owner, guest}) {
        error == null
        owner == "HOME"
        guest == true
    }
})

feature("a household's task is deleted by who made it or an organizer", {
    when() {
        const [first, second] = ["Old list", "Older list"].map(name => made("SAM", HOME, name))
        const remove = (name, workEffortId) =>
            refusal(name, HOME, W + "delete#WorkEffort", {workEffortId, deleteWorkEffortParties: true})
        return {
            answers: [remove("BOB", first), remove("SAM", first), remove("CAROL", second)],
            left: [first, second].filter(stored).length
        }
    },
    then({answers, left}) {
        answers == ["PERMISSION_DENIED", "", ""]
        left == 0
    }
})

feature("a refused move is said in the words of who asks: a home's, and a business's", {
    when() {
        const shared = made("BOB", HOME, "Dishes")
        const own = made("BOB", undefined, "Invoice", {ownerPartyId: id("BOB")})
        return Object.fromEntries(
            [
                ["home", HOME, shared],
                ["work", undefined, own]
            ].map(([key, household, workEffortId]) => {
                setStatus("BOB", household, workEffortId, "WeComplete")
                return [key, text("BOB", household, T + "set#TaskStatus", {workEffortId, statusId: "WeOnHold"})]
            })
        )
    },
    then({home, work}) {
        home.includes("from Done to Waiting")
        work.includes("from Complete to On Hold")
    }
})

feature("the user's own change of a status is taken back with what it wrote, once, and not after somebody else's change", {
    when() {
        const undo = (name, workEffortId, household) => refusal(name, household, T + "undo#TaskStatus", {workEffortId})
        const state = workEffortId => {
            const {statusId, resolutionEnumId, actualStartDate, actualCompletionDate} = stored(workEffortId)
            return [statusId, resolutionEnumId, !!actualStartDate, !!actualCompletionDate]
        }
        const first = made("BOB", HOME, "Laundry")
        for (const statusId of ["WeInProgress", "WeOnHold"]) setStatus("BOB", HOME, first, statusId)
        setStatus("BOB", HOME, first, "WeComplete")
        const done = state(first)
        const answers = {
            anothers: undo("CAROL", first, HOME),
            elsewhere: text("BOB", undefined, T + "undo#TaskStatus", {workEffortId: first}).includes("not available"),
            own: undo("BOB", first, HOME)
        }
        const back = state(first)
        answers.twice = undo("BOB", first, HOME)

        const begun = made("BOB", HOME, "Ironing")
        setStatus("BOB", HOME, begun, "WeInProgress")
        undo("BOB", begun, HOME)

        // opened again by mistake: finished as before
        const opened = made("SAM", HOME, "Homework bag")
        setStatus("SAM", HOME, opened, "WeComplete")
        setStatus("SAM", HOME, opened, "WeInProgress")
        undo("SAM", opened, HOME)

        const changed = made("BOB", HOME, "Recycling")
        setStatus("BOB", HOME, changed, "WeComplete")
        doing("CAROL", HOME, T + "update#Task", {workEffortId: changed, priority: 1})
        answers.changedSince = undo("BOB", changed, HOME)

        const late = made("BOB", HOME, "Post")
        setStatus("BOB", HOME, late, "WeComplete")
        // eleven minutes later
        ec.user.setEffectiveTime(Date.now() + 11 * 60000)
        try {
            answers.late = undo("BOB", late, HOME)
        } finally {
            ec.user.setEffectiveTime(null)
        }

        const work = made("BOB", undefined, "Quote", {ownerPartyId: id("BOB")})
        setStatus("BOB", undefined, work, "WeComplete")
        answers.atWork = undo("BOB", work, undefined)
        return {done, back, answers, begun: state(begun), opened: state(opened), atWork: state(work)}
    },
    then({done, back, answers, begun, opened, atWork}) {
        done == ["WeComplete", "WerCompleted", true, true]
        back == ["WeOnHold", "WerUnresolved", true, false]
        answers ==
            {
                anothers: "NOTHING_TO_UNDO",
                elsewhere: true,
                own: "",
                twice: "NOTHING_TO_UNDO",
                changedSince: "CHANGED_SINCE",
                late: "NOTHING_TO_UNDO",
                atWork: ""
            }
        begun == ["WeInPlanning", "WerUnresolved", false, false]
        opened == ["WeComplete", "WerCompleted", false, true]
        atWork == ["WeInPlanning", "WerUnresolved", false, false]
    }
})

feature(
    "a repeating task: the next one has the people who are still of the household, goes when the last is taken back, and stays once touched",
    {
        when() {
            const workEffortId = made("BOB", HOME, "Bins out", {
                assignToPartyId: id("SAM"),
                estimatedCompletionDate: Number(ec.user.nowTimestamp) + day
            })
            doing("BOB", HOME, W + "add#WorkEffortParty", {workEffortId, partyId: id("LEE"), roleTypeId: "Assignee"})
            doing("BOB", HOME, T + "set#TaskRecurrence", {workEffortId, rrule: "FREQ=WEEKLY"})
            // Lee has left, and an assignment that was not ended is no way back
            system(() =>
                call("update#mantle.party.HouseholdMember", {
                    householdMemberId: id("LEE") + "_" + HOME,
                    thruDate: ec.user.nowTimestamp
                })
            )
            const nextOnes = () =>
                rows(WORK + "RecurrenceInstance", {seriesWorkEffortId: workEffortId}).map(row => row.workEffortId)
            const finish = () => setStatus("SAM", HOME, workEffortId, "WeComplete")
            const undo = () => doing("SAM", HOME, T + "undo#TaskStatus", {workEffortId})
            finish()
            const [first] = nextOnes()
            const next = {of: nameOf(stored(first).ownerPartyId), on: assignees(first)}
            const removed = undo()
            const gone = {count: nextOnes().length, row: stored(first), people: rows(PARTY, {workEffortId: first}).length}
            finish()
            const [second] = nextOnes()
            doing("SAM", HOME, T + "update#Task", {workEffortId: second, workEffortName: "Bins and bottles out"})
            const kept = undo()
            return {next, removed, gone, kept, second, count: nextOnes().length, statusId: stored(workEffortId).statusId}
        },
        then({next, removed, gone, kept, second, count, statusId}) {
            next == {of: "HOME", on: "SAM"}
            removed.nextWorkEffortId == null
            gone == {count: 0, row: null, people: 0}
            kept.nextWorkEffortId == second
            count == 1
            statusId == "WeInPlanning"
        }
    }
)

feature("the next one of a repeating task that somebody asked for help with stays as the last is taken back", {
    when() {
        const workEffortId = made("SAM", HOME, "Water the plants", {
            assignToPartyId: id("SAM"),
            estimatedCompletionDate: Number(ec.user.nowTimestamp) + day
        })
        doing("SAM", HOME, T + "set#TaskRecurrence", {workEffortId, rrule: "FREQ=WEEKLY"})
        setStatus("SAM", HOME, workEffortId, "WeComplete")
        const next = rows(WORK + "RecurrenceInstance", {seriesWorkEffortId: workEffortId})[0].workEffortId
        system(() =>
            make("mantle.work.effort.WorkHelpRequest", {
                organizationPartyId: HOME,
                recordEntityName: WORK,
                recordId: next,
                helpKindEnumId: "WhkHelp",
                askedByPartyId: id("CAROL")
            })
        )
        const {nextWorkEffortId} = doing("SAM", HOME, T + "undo#TaskStatus", {workEffortId})
        return {next, nextWorkEffortId, isThere: !!stored(next)}
    },
    then({next, nextWorkEffortId, isThere}) {
        nextWorkEffortId == next
        isThere == true
    }
})

feature(
    "what the change of a status wrote with it is taken back: the percent and a request that followed; duplicates stay done",
    {
        when() {
            const percentOf = workEffortId => {
                const percent = stored(workEffortId).percentComplete
                return percent == null ? null : Number(String(percent))
            }
            const percent = (workEffortId, percentComplete) =>
                doing("CAROL", HOME, T + "update#Task", {workEffortId, percentComplete})
            const workEffortId = made("BOB", HOME, "Paint the hall", {assignToPartyId: id("CAROL")})
            const again = made("BOB", HOME, "Hall")
            link(again, workEffortId, "WeatDuplicates")
            percent(workEffortId, 50)
            const {status} = phone("CAROL", "put#DavObject", {
                objectName: workEffortId + ".ics",
                data: todo("mantle-task-" + workEffortId, "Paint the hall", "COMPLETED", 100)
            })
            const done = [status ?? null, stored(workEffortId).statusId, percentOf(workEffortId)]
            const answer = undo("CAROL", HOME, workEffortId)
            const back = [stored(workEffortId).statusId, percentOf(workEffortId), stored(again).statusId]
            // a percent that the change did not write
            const kept = made("CAROL", HOME, "Hang the lamp")
            percent(kept, 100)
            setStatus("CAROL", HOME, kept, "WeCancelled")
            undo("CAROL", HOME, kept)

            const requestId = id("FOLLOWS")
            const project = "HTKP"
            const followed = system(() => {
                call("mantle.work.ProjectServices.create#Project", {workEffortId: project, workEffortName: "Requests followed"})
                call("mantle.work.ProjectServices.store#ProjectSetting", {workEffortId: project, settingTypeEnumId: "WstRequestFromWork", settingValue: "Y"})
                const {workEffortId: item} = call(T + "create#Task", {workEffortName: "Answer it", rootWorkEffortId: project})
                make("mantle.request.Request", {
                    requestId,
                    requestName: "A question",
                    requestTypeEnumId: "RqtSupport",
                    statusId: "ReqSubmitted",
                    rootWorkEffortId: project
                })
                make("mantle.request.RequestWorkEffort", {requestId, workEffortId: item})
                const statusOf = () => rows("mantle.request.Request", {requestId})[0].statusId
                call(T + "set#TaskStatus", {workEffortId: item, statusId: "WeInProgress"})
                const moved = statusOf()
                call(T + "undo#TaskStatus", {workEffortId: item})
                return [moved, statusOf()]
            })
            return {done, answer, back, kept: [stored(kept).statusId, percentOf(kept)], followed}
        },
        then({done, answer, back, kept, followed}) {
            done == [null, "WeComplete", 100]
            answer == ""
            back == ["WeInPlanning", 50, "WeComplete"]
            kept == ["WeInPlanning", 100]
            followed == ["ReqInProgress", "ReqSubmitted"]
        }
    }
)

feature("work with a service of its own and managed work are not taken back as a task", {
    when() {
        const picking = made("BOB", HOME, "Of its own service", {purposeEnumId: "WepPickAssembly"})
        setStatus("BOB", HOME, picking, "WeComplete")
        const managed = made("BOB", HOME, "Of a process")
        setStatus("BOB", HOME, managed, "WeComplete")
        system(() =>
            make(WORK + "ProcessPolicy", {
                workEffortId: managed,
                fromDate: 0,
                processPolicyEnumId: "WppMaintenanceProcedure",
                guardsExecution: "Y"
            })
        )
        return {answers: [picking, managed].map(workEffortId => undo("BOB", HOME, workEffortId))}
    },
    then({answers}) {
        answers == ["NOT_UNDONE_HERE", "MANAGED_WORK"]
    }
})

feature("a phone: a new to-do is the person's own, and a household's task taken off the list stays for the others", {
    when() {
        const uid = "htk-phone-1"
        const made1 = phone("CAROL", "put#DavObject", {
            objectName: uid + ".ics",
            data: todo(uid, "Buy stamps", "NEEDS-ACTION", 0)
        })
        const [own] = rows(WORK, {universalId: uid})
        // one of before phones named an owner
        const old = made("CAROL", HOME, "Buy envelopes", {ownerPartyId: id("CAROL"), assignToPartyId: id("CAROL")})
        system(() => call("update#" + WORK, {workEffortId: old, ownerPartyId: null}))
        const shared = made("BOB", HOME, "Wash the car", {assignToPartyId: id("CAROL")})
        doing("BOB", HOME, W + "add#WorkEffortParty", {workEffortId: shared, partyId: id("SAM"), roleTypeId: "Assignee"})
        const taken = phone("CAROL", "delete#DavObject", {objectName: shared + ".ics"})
        return {
            created: made1.created,
            owner: nameOf(own.ownerPartyId),
            may: [own.workEffortId, old].map(workEffortId => may("CAROL", HOME, workEffortId)),
            taken: taken.status ?? null,
            on: assignees(shared)
        }
    },
    then({created, owner, may, taken, on}) {
        created == true
        owner == "CAROL"
        may == ["sees,changes,deletes", "sees,changes,deletes"]
        taken == null
        on == "SAM"
    }
})

feature("the next one of a person's own repeating task keeps a colleague who was on it at work, also when it is done at home", {
    when() {
        const workEffortId = made("BOB", undefined, "Weekly report", {
            ownerPartyId: id("BOB"),
            assignToPartyId: id("BOB"),
            estimatedCompletionDate: Number(ec.user.nowTimestamp) + day
        })
        doing("BOB", undefined, W + "add#WorkEffortParty", {workEffortId, partyId: id("ERIN"), roleTypeId: "Assignee"})
        doing("BOB", undefined, T + "set#TaskRecurrence", {workEffortId, rrule: "FREQ=WEEKLY"})
        const {error} = setStatus("BOB", HOME, workEffortId, "WeComplete")
        const next = rows(WORK + "RecurrenceInstance", {seriesWorkEffortId: workEffortId}).map(row => row.workEffortId)
        return {error, on: next.map(assignees)}
    },
    then({error, on}) {
        error == null
        on == ["BOB,ERIN"]
    }
})

feature("a phone's task list has a household's tasks while the person is in it", {
    when() {
        const workEffortId = made("CAROL", HOME, "Phone list", {assignToPartyId: id("DAN")})
        const listed = () =>
            // CalDAV's grant has no filters
            as("DAN", undefined, () =>
                Array.from(
                    ec.service.sync().name("mantle.work.CalendarDavServices.get#TaskObjectTags").disableAuthz().call().objectList,
                    object => object.workEffortId
                ).includes(workEffortId)
            )
        const before = listed()
        const membership = {householdMemberId: id("DAN") + "_" + HOME}
        system(() => call("update#mantle.party.HouseholdMember", {...membership, thruDate: ec.user.nowTimestamp}))
        const after = listed()
        system(() => call("update#mantle.party.HouseholdMember", {...membership, thruDate: null}))
        return {before, after}
    },
    then({before, after}) {
        before == true
        after == false
    }
})
