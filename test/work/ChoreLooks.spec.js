// A chore that asks for a look before it is done (service/mantle/work/ChoreLooks.js; mr-home plan/design-home-auto.md §4.6): its way from Start to "Looks
// good", that no other service of tasks goes past the look, that nobody looks at their own work and none waits for somebody who cannot come, that a time
// which waits does not pass with its day, and a look beside a Skip and beside another. Bob arranges the chores of Jones Household and may look, Carol may look too, Sam and
// Kit are children who do them, Lee sees them alone, Dan is a guest, Gran has no account and Finn is of another household. It is Wednesday, January 6,
// 2049, noon in Chicago, as in ChoreActs.spec.js.
// Run: ./moq test mr-mantle --spec ChoreLooks
const prefix = "CHL"
const [HOME, OTHER, BUSINESS] = [prefix + "_HOME", prefix + "_HOME2", prefix + "_BUS"]
const AT_WORK = "at work"
// A sign-in is what costs time here, so nobody signs in again after each act: what is read between the acts asks no rights, and system() signs in itself
const signIn = name => name !== "john.doe" && login(name)
const {id, make, organization, person, member, allow, as, grant, ...fixture} = ec.resource
    .script("component://mr-mantle/test/party/HouseholdFixture.js")
    .fixture({prefix, artifact: "mantle.spec.ChoreLooks", call, login: signIn})
const system = action => (login("john.doe"), fixture.system(action))
const chores = ec.resource.script("component://mr-mantle/service/mantle/work/ChoreAccess.js")
const [C, T, W] = ["Chore", "Task", "WorkEffort"].map(name => "mantle.work." + name + "Services.")
const WORK = "mantle.work.effort.WorkEffort"
const POLICY = WORK + "ProcessPolicy"
const HELP = "mantle.work.effort.WorkHelpRequest"
const DAY = 86400000
const NOON = Date.UTC(2049, 0, 6, 18)
const REASON = "The ladder: have an adult check it is steady"
const rows = (entity, conditions, orderBy = null) =>
    Array.from(ec.entity.find(entity).condition(conditions).orderBy(orderBy).useCache(false).disableAuthz().list())
const nameOf = partyId => (partyId ? partyId.substring(prefix.length + 1) : null)
const task = workEffortId => rows(WORK, {workEffortId})[0]
const time = workEffortId => rows(chores.OCCURRENCE, {workEffortId})[0]
const at = millis => ec.user.setEffectiveTime(millis)
const wall = value => (value ? ec.l10n.format(value, "MM-dd HH:mm", null, "America/Chicago") : null)
const codeOf = error => String(error || "").replace(/^(?:Error: )*([A-Z_]+): [^]*$/, "$1")

// The action as a person in a household, signed in once for all that is done in it
let current = null
function session(name, action, household = HOME) {
    current = name + "|" + household
    if (name === "john.doe") login(name)
    try {
        return as(name, household === AT_WORK ? undefined : household, action)
    } finally {
        current = null
    }
}
function doing(name, service, parameters, {household = HOME, unchecked = false} = {}) {
    const run = () => {
        try {
            const call = ec.service.sync().name(service).parameters(parameters)
            const out = (unchecked ? call.disableAuthz() : call).call() || {}
            const error = ec.message.hasError() ? ec.message.getErrorsString().trim() : null
            return error ? {error: codeOf(error), text: error} : out
        } catch (error) {
            return {error: codeOf(error.message), text: String(error.message)}
        } finally {
            ec.message.clearErrors()
        }
    }
    return current === name + "|" + household ? run() : as(name, household === AT_WORK ? undefined : household, run)
}
const act = (name, verb, workEffortId, more = {}, household = HOME) =>
    doing(name, C + verb + "#ChoreOccurrence", {workEffortId, ...more}, {household})
const ready = (name, workEffortId, more = {}, household = HOME) =>
    doing(name, C + "ask#ChoreQuestion", {workEffortId, helpKindEnumId: "WhkReview", ...more}, {household})
const ask = (name, workEffortId, helpKindEnumId, askedPartyId = null) =>
    doing(name, C + "ask#ChoreQuestion", {workEffortId, helpKindEnumId, askedPartyId})
const answer = (name, workHelpRequestId, isAgreed = true, more = {}, household = HOME) =>
    doing(name, C + "answer#ChoreQuestion", {workHelpRequestId, isAgreed, ...more}, {household})
// What became of an act: true, the words for one that changed nothing, or the code of its refusal
const did = ({error, isChanged, message}) => error || isChanged || message
const daily = {scheduleEnumId: "ChsDays", rrule: "FREQ=DAILY"}
const turns = (...names) => ({assignmentEnumId: "ChaTurns", partyIdList: names.map(id)})
const one = name => ({partyIdList: [id(name)]})
const look = (more = {}) => ({...daily, lookRequired: "Y", lookReason: REASON, ...more})
function add(choreName, more) {
    const {error, choreId} = doing("BOB", C + "store#Chore", {choreName, ...more})
    if (error) throw new Error(error)
    return choreId
}
const change = (choreId, more) =>
    did(doing("BOB", C + "store#Chore", {choreId, expectedRevision: Number(rows(chores.CHORE, {choreId})[0].revision), ...more}))
const openOf = choreId =>
    rows(chores.OCCURRENCE + "Detail", {choreId, outcomeEnumId: null})
        .filter(row => !chores.CLOSED.includes(row.statusId))
        .map(row => row.workEffortId)
        .join()
const opened = list => session("BOB", () => list.map(more => openOf(add("Clean the gutters", look(more)))))
const listed = (name, workEffortId) =>
    Array.from(doing(name, C + "find#ChoreOccurrences", {choreId: time(workEffortId).choreId}).occurrenceList || []).find(
        row => row.workEffortId === workEffortId
    )
const lookers = (name, workEffortId) =>
    listed(name, workEffortId)
        .lookPersonList.map(each => nameOf(each.partyId))
        .sort()
        .join("+")
const how = workEffortId => {
    const {outcomeEnumId, doneByPartyId, closedByPartyId, lookedByPartyId, doneDate} = time(workEffortId)
    return [
        task(workEffortId).statusId,
        outcomeEnumId,
        ...[doneByPartyId, closedByPartyId, lookedByPartyId].map(nameOf),
        wall(doneDate)
    ]
}
const question = workHelpRequestId => rows(HELP, {workHelpRequestId})[0]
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
                make("mantle.party.PartySetting", {
                    partyId,
                    partySettingTypeId: "OrganizationTimeZone",
                    settingValue: "America/Chicago"
                })
                make("mantle.party.HouseholdProfile", {organizationPartyId: partyId})
            }
            make("moqui.security.UserGroup", {userGroupId: prefix + "_USERS", description: "Chore users"})
            grant(prefix, prefix + "_USERS", ["MANTLE_USER_ORG", "MANTLE_PRIVATE_CONTACT"])
            person("BOB", BUSINESS, [BUSINESS, HOME])
            for (const name of ["CAROL", "SAM", "KIT", "LEE"]) person(name, HOME, [HOME])
            person("DAN", "_NA_", [])
            person("FINN", OTHER, [OTHER])
            make("mantle.party.Party", {partyId: id("GRAN"), partyTypeEnumId: "PtyPerson", ownerPartyId: HOME})
            make("mantle.party.Person", {partyId: id("GRAN"), firstName: "Gran", lastName: "Jones"})
            for (const name of ["BOB", "CAROL", "LEE", "GRAN"]) member(name, HOME, "HmkMember")
            for (const name of ["SAM", "KIT"]) member(name, HOME, "HmkChild")
            member("DAN", HOME, "HmkGuest")
            member("FINN", OTHER, "HmkMember")
            for (const [name, permissions] of [
                ["BOB", ["VIEW", "DO", "EDIT", "ACCEPT"]],
                ["CAROL", ["VIEW", "DO", "ACCEPT"]],
                ["SAM", ["VIEW", "DO"]],
                ["KIT", ["VIEW", "DO"]],
                ["LEE", ["VIEW"]],
                ["DAN", ["DO"]]
            ])
                for (const permission of permissions) allow(name, HOME, "CHORE_" + permission)
            make("moqui.security.UserGroupMember", {userGroupId: prefix + "_USERS", userId: ec.user.userId, fromDate: 0})
            for (const permission of ["VIEW", "DO", "EDIT", "ACCEPT"]) allow("FINN", OTHER, "CHORE_" + permission)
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

feature("it is started, said to be ready and looked at by somebody else, and is then done by who did it", {
    when() {
        const choreId = add("Clean the gutters", look(turns("SAM", "DAN")))
        const first = openOf(choreId)
        const may = name => {
            const {start, done, ready, look} = listed(name, first)?.may || {}
            return Object.entries({start, done, ready, look})
                .filter(([, is]) => is)
                .map(([verb]) => verb)
                .join()
        }
        const key = {operationKey: prefix + "-1"}
        const before = session("SAM", () => {
            const {lookReason, isReady} = listed("SAM", first)
            const refused = [did(act("SAM", "complete", first)), did(ready("SAM", first))]
            return [lookers("SAM", first), lookReason, isReady, may("SAM"), ...refused]
        })
        const seenBy = [before.shift()]
        const generically = () =>
            doing("john.doe", T + "set#TaskStatus", {workEffortId: first, statusId: "WeInProgress"}, {household: AT_WORK})
        const others = {
            elsewhere: [
                did(act("FINN", "start", first, {}, OTHER)),
                did(ready("BOB", first, {}, AT_WORK)),
                // an administrator with no organization, told by the services of tasks as of one that is not there
                ...session(
                    "john.doe",
                    () => [did(act("john.doe", "start", first, {}, AT_WORK)), generically().error.replace(first, "#")],
                    AT_WORK
                )
            ]
        }
        const {working, help, ...toAnyone} = session("SAM", () => {
            const working = [did(act("SAM", "start", first)), may("SAM"), did(act("SAM", "complete", first))]
            // what waits for a look needs no help
            const help = ask("SAM", first, "WhkHelp").workHelpRequestId
            const {workHelpRequestId, isChanged, occurrence} = ready("SAM", first, key)
            const twice = [ready("SAM", first, key).alreadyApplied, did(ready("SAM", first)), did(ask("SAM", first, "WhkSwap"))]
            const said = [isChanged, occurrence.state, occurrence.isReady, may("SAM")]
            const own = [did(answer("SAM", workHelpRequestId)), listed("SAM", first).lookRequestId === workHelpRequestId]
            return {working, help, workHelpRequestId, said, twice, own}
        })
        const {workHelpRequestId} = toAnyone
        const waiting = {
            help: !!question(help).thruDate,
            told: rows("moqui.security.user.NotificationMessageByUser", {topic: "WorkHelpAsked"}).filter(row =>
                row.userId.startsWith(prefix)
            ).length,
            // nobody gives a look who may not, and Kit, the guest and another household are told of no question
            kit: session("KIT", () => [did(answer("KIT", workHelpRequestId)), listed("KIT", first).lookRequestId]),
            unseen: [answer("FINN", workHelpRequestId, true, {}, OTHER), answer("BOB", workHelpRequestId, true, {}, AT_WORK)].map(
                did
            )
        }
        const more = session("CAROL", () => [
            may("CAROL"),
            listed("CAROL", first).lookRequestId === workHelpRequestId,
            did(answer("CAROL", workHelpRequestId, false)),
            did(answer("CAROL", workHelpRequestId, false, {answerText: "Tie the ladder"}))
        ])
        others.viewer = session("LEE", () => [
            ...[did(act("LEE", "start", first)), did(ready("LEE", first)), may("LEE")],
            listed("LEE", first).lookNote
        ])
        const [again, ...after] = session("SAM", () => {
            const {state, isReady, lookNote} = listed("SAM", first)
            at(NOON + 60000)
            return [ready("SAM", first).workHelpRequestId, state, isReady, lookNote]
        })
        const over = !!question(workHelpRequestId).thruDate
        at(NOON + DAY)
        const yes = {operationKey: prefix + "-2"}
        const good = session("BOB", () => {
            const refused = did(act("BOB", "complete", first))
            const out = answer("BOB", again, true, yes)
            const {occurrence, next} = out
            const {state, lookedByName, undoThruDate} = occurrence
            const twice = answer("BOB", again, true, yes).alreadyApplied
            return [did(out), state, lookedByName, next.dueDate, next.lookReason, wall(undoThruDate), twice, refused]
        })
        const late = [
            did(answer("CAROL", again)),
            ...session("SAM", () =>
                ["complete", "reopen"].map(verb => did(act("SAM", verb, first))).concat(did(ready("SAM", first)))
            )
        ]
        const record = how(first)
        const next = openOf(choreId)
        // giving it up takes back that it is ready
        const guest = session("DAN", () => {
            seenBy.push(lookers("DAN", next))
            const done = [did(act("DAN", "start", next)), did(ready("DAN", next)), listed("DAN", next).isReady]
            return [...done, did(act("DAN", "release", next)), listed("DAN", next).isReady, task(next).statusId]
        })
        const undo = listed("BOB", first).may.undo
        return {before, seenBy, others, working, toAnyone, waiting, more, after, over, good, late, record, guest, undo}
    },
    then({before, seenBy, others, working, toAnyone, waiting, more, after, over, good, late, record, guest, undo}) {
        before == [REASON, false, "start", "LOOK_REQUIRED", "NOT_STARTED"]
        // a guest is told of nobody who is not on the chore
        seenBy == ["BOB+CAROL", ""]
        others ==
            {
                viewer: ["PERMISSION_DENIED", "PERMISSION_DENIED", "", null],
                elsewhere: [...Array(3).fill("RECORD_UNAVAILABLE"), "Task # is not available"]
            }
        working == [true, "start,ready", "LOOK_REQUIRED"]
        toAnyone.said == [true, "started", true, "start"]
        toAnyone.own == ["PERMISSION_DENIED", true]
        toAnyone.twice == [true, "This waits for a look already", "LOOK_WAITS"]
        waiting ==
            {
                help: true,
                told: 0,
                kit: ["PERMISSION_DENIED", null],
                unseen: ["RECORD_UNAVAILABLE", "RECORD_UNAVAILABLE"]
            }
        more == ["start,look", true, "TEXT_REQUIRED", true]
        after == ["started", false, "Tie the ladder"]
        over == true
        // done when it was ready; the next date and Undo count from the look
        good == [true, "done", "BOB Household mode", "2049-01-08", REASON, "01-08 23:59", true, "LOOK_REQUIRED"]
        late == ["ANSWERED_ALREADY", "You have done this already", "PERMISSION_DENIED", "You have done this already"]
        record == ["WeComplete", "ChoDone", "SAM", "BOB", "BOB", "01-06 12:01"]
        guest == [true, true, true, true, false, "WeInPlanning"]
        undo == false
    }
})

feature("no other service of tasks, no phone and no row written past the services starts it, finishes it or takes it back", {
    when() {
        const [first, plain] = session("BOB", () => [
            openOf(add("Clean the gutters", look(one("SAM")))),
            openOf(add("Dishes", {...daily, ...one("SAM")}))
        ])
        const task1 = {workEffortId: first}
        const to = statusId => ({...task1, statusId})
        const generic = (name, household) =>
            session(
                name,
                () =>
                    [
                        [T + "set#TaskStatus", to("WeInProgress")],
                        [T + "set#TaskStatus", to("WeComplete")],
                        [T + "update#Task", to("WeComplete")],
                        [T + "update#Task", {...task1, workEffortName: "Gutters"}],
                        [T + "undo#TaskStatus", task1],
                        [W + "update#WorkEffort", to("WeCancelled")],
                        [W + "delete#WorkEffort", task1],
                        [T + "get#TaskAccess", {...task1, need: "update"}]
                    ].map(([service, parameters]) => doing(name, service, parameters, {household}).error),
                household
            )
        // the row itself, as a phone's request has it, which names no household. each: [verb, status]
        const rowBy = (name, ...each) => {
            const write = ([verb, statusId]) =>
                doing(name, verb + "#" + WORK, to(statusId), {household: AT_WORK, unchecked: true}).error
            return session(name, () => each.map(write), AT_WORK)
        }
        // which goes by the clock of the server, and not by the day of the spec
        system(() =>
            chores.own(() => {
                for (const workEffortId of [first, plain])
                    rows(WORK + "Party", {workEffortId})[0]
                        .set("fromDate", 0)
                        .update()
            })
        )
        const todo = [
            "BEGIN:VCALENDAR",
            "VERSION:2.0",
            "PRODID:-//Test//EN",
            "BEGIN:VTODO",
            "UID:x",
            "SUMMARY:Gutters",
            "STATUS:COMPLETED"
        ]
        const data = [...todo, "END:VTODO", "END:VCALENDAR", ""].join("\r\n")
        const phone = as("SAM", undefined, () => {
            // CalDAV's grant has no filters
            const dav = (name, parameters) =>
                ec.service
                    .sync()
                    .name("mantle.work.CalendarDavServices." + name)
                    .parameters(parameters)
                    .disableAuthz()
                    .call()
            const listed = Array.from(dav("get#TaskObjectTags", {}).objectList)
            const readOnly = workEffortId => listed.find(each => each.workEffortId === workEffortId)?.readOnly
            const {status} = dav("put#DavObject", {collectionId: "tasks", objectName: first + ".ics", data})
            return [readOnly(first), readOnly(plain), status]
        })
        // its files and notes are those of any other chore
        const {text, files, noted} = session("SAM", () => {
            const policy = workEffortId =>
                doing("SAM", "mantle.work.ProcessServices.get#EvidencePolicy", {workEffortId}, {unchecked: true}).managed
            const note = {recordEntityName: WORK, recordId: first, body: "Which ladder?"}
            return {
                text: doing("SAM", T + "get#TaskAccess", {...task1, need: "view"}).text,
                files: [first, plain].map(policy),
                noted: doing("SAM", "mantle.party.CommunicationServices.log#RecordNote", note).error
            }
        })
        const before = [
            ...rowBy("SAM", ["update", "WeInProgress"], ["store", "WeComplete"]),
            ...rowBy("FINN", ["update", "WeComplete"])
        ]
        const untouched = [task(first).statusId, time(first).outcomeEnumId]
        session("SAM", () => [act("SAM", "start", first), ready("SAM", first)])
        const waiting = [
            ...rowBy("SAM", ["update", "WeComplete"]),
            ...rowBy("BOB", ["store", "WeComplete"], ["update", "WeCancelled"])
        ]
        const {workHelpRequestId} = rows(HELP, {recordId: first})[0]
        // of the service that has the record alone
        const direct = session("BOB", () => {
            const parameters = {workHelpRequestId, recordEntityName: WORK, isAgreed: true}
            const {error} = doing("BOB", "mantle.work.HelpServices.answer#WorkHelp", parameters, {unchecked: true})
            answer("BOB", workHelpRequestId)
            return [error, doing("BOB", T + "undo#TaskStatus", task1).error]
        })
        const back = rowBy("BOB", ["update", "WeInPlanning"])
        return {
            sam: generic("SAM", HOME),
            finn: generic("FINN", OTHER),
            rows: before,
            phone,
            text,
            files,
            noted,
            untouched,
            waiting,
            direct,
            back,
            done: how(first).slice(0, 5)
        }
    },
    then(it) {
        it.sam == Array(8).fill("MANAGED_WORK")
        it.finn.filter(code => code === "MANAGED_WORK") == []
        it.rows == ["MANAGED_WORK", "MANAGED_WORK", "PERMISSION_DENIED"]
        // refused without an error, as this phone sends no tag (ChoreDav.spec.js)
        it.phone == [false, false, null]
        it.text.includes("Somebody looks at this chore") && !it.text.includes("Maintenance") && !it.text.includes("/")
        it.files == [false, false]
        it.noted == undefined
        it.untouched == ["WeInPlanning", null]
        it.waiting == Array(3).fill("MANAGED_WORK")
        it.direct == ["OWNER_REQUIRED", "MANAGED_WORK"]
        it.back == ["NOT_UNDONE_HERE"]
        it.done == ["WeComplete", "ChoDone", "SAM", "BOB", "BOB"]
    }
})

feature("nobody looks at their own work, however they came to it, and nobody waits for somebody who cannot come", {
    when() {
        const BOB = {lookPartyId: id("BOB")}
        const anyone = {assignmentEnumId: "ChaAnyone"}
        const [named, his, helped, others, begun, grans, asked, away] = opened([
            {...one("SAM"), ...BOB},
            {...turns("BOB", "SAM"), ...BOB},
            {...one("SAM"), ...BOB},
            one("SAM"),
            {...one("SAM"), ...BOB},
            one("GRAN"),
            one("SAM"),
            {...turns("SAM", "BOB"), ...BOB}
        ])
        const go = (name, workEffortId, more) => {
            act(name, "start", workEffortId)
            const out = ready(name, workEffortId, more)
            return out.workHelpRequestId || did(out)
        }
        const toWhom = requestId => nameOf(question(requestId).askedPartyId) || "anyone"
        const says = (name, requestId) => did(answer(name, requestId, false, {answerText: "Once more"}))
        const [chooses, namedId, helpId, askedId] = session("SAM", () => {
            for (const each of [named, helped]) act("SAM", "start", each)
            return [
                did(ready("SAM", named, {askedPartyId: id("CAROL")})),
                ready("SAM", named).workHelpRequestId,
                ask("SAM", helped, "WhkHelp", id("BOB")).workHelpRequestId,
                go("SAM", asked, {askedPartyId: id("BOB")})
            ]
        })
        // he does it himself in his turn, helps with one and takes himself off it, starts another, and is away for the last
        const hisId = session("BOB", () => {
            answer("BOB", helpId)
            act("BOB", "release", helped)
            act("BOB", "start", begun)
            const {choreId} = time(away)
            doing("BOB", C + "store#ChoreParticipants", {
                choreId,
                expectedRevision: Number(rows(chores.CHORE, {choreId})[0].revision),
                participantList: [{partyId: id("SAM")}, {partyId: id("BOB"), awayThruDate: "2049-01-09"}]
            })
            return go("BOB", his)
        })
        // "I did it" for somebody else, and one for somebody who has no account
        const [othersId, granId] = session("CAROL", () => [go("CAROL", others), go("CAROL", grans, {doneByPartyId: id("GRAN")})])
        const [helpedId, begunId, awayId, already, ...seen] = session("SAM", () => [
            ...[helped, begun, away].map(each => go("SAM", each)),
            did(ready("SAM", others)),
            ...[his, helped, others, begun].map(each => lookers("SAM", each))
        ])
        const asks = [namedId, hisId, helpedId, othersId, begunId, granId, awayId]
        const names = asks.map(toWhom)
        const notices = rows("moqui.security.user.NotificationMessageByUser", {topic: "WorkHelpAsked", userId: id("BOB")})
        const told = [notices.length, notices.some(row => /gutters|SAM/i.test(row.titleText))]
        const carol = session("CAROL", () => [namedId, hisId, othersId, granId, askedId].map(each => says("CAROL", each)))
        const bob = session("BOB", () => [
            ...[hisId, helpedId, begunId].map(each => says("BOB", each)),
            ...[othersId, granId].map(each => did(answer("BOB", each)))
        ])
        const doneBy = [others, grans].map(each => how(each)[2])
        // the one asked leaves: the look goes on to anyone, and is none of his when he is back
        const place = thruDate =>
            system(() =>
                rows("mantle.party.HouseholdMember", {partyId: id("BOB")})[0]
                    .set("thruDate", thruDate)
                    .update()
            )
        place(NOON)
        const {endOfPerson} = ec.resource.script("component://mr-mantle/service/mantle/work/WorkHelp.js")
        // while his place alone has ended, and once his questions have
        const between = lookers("SAM", asked)
        system(() => ec.transaction.runRequireNew(60, "Not ended", () => endOfPerson(HOME, id("BOB"))))
        const left = [between, toWhom(askedId), question(askedId).thruDate, toWhom(namedId)]
        left.push(
            ...session("CAROL", () => {
                const found = doing("CAROL", "mantle.work.HelpServices.find#WorkHelp", {recordId: asked}).requestList
                return [Array.from(found).map(row => row.mayAnswer), did(answer("CAROL", askedId))]
            })
        )
        // with nobody left who may look it is not said to be ready, and what waits is passed by
        const next = openOf(time(asked).choreId)
        const {staysOpen} = ec.resource.script("component://mr-mantle/service/mantle/work/ChoreLooks.js")
        const [chore] = rows(chores.CHORE, {choreId: time(named).choreId})
        const stays = () => staysOpen({chore, work: task(named), time: time(named)}, NOON + DAY)
        const staying = [stays()]
        system(() => call("update#mantle.party.HouseholdMember", {householdMemberId: id("CAROL") + "_" + HOME, thruDate: NOON}))
        const none = session("SAM", () => [lookers("SAM", named), did(act("SAM", "start", next))])
        staying.push(stays())
        system(() => call("update#mantle.party.HouseholdMember", {householdMemberId: id("CAROL") + "_" + HOME, thruDate: null}))
        place(null)
        // no such chore is made: for each who does it there is somebody else
        const only = system(
            () => rows("mantle.party.OrganizationPermission", {userId: id("CAROL"), userPermissionId: "CHORE_ACCEPT"})[0]
        )
        const makes = more => {
            const {error, choreId} = doing("BOB", C + "store#Chore", {choreName: "Gutters", ...look(more)})
            return error || !!choreId
        }
        system(() => only.set("thruDate", NOON).update())
        // nor does a guest who may look count, but for a chore that they are on
        system(() => allow("DAN", HOME, "CHORE_ACCEPT"))
        const made = session("BOB", () => [
            ...[turns("BOB", "SAM"), turns("BOB", "DAN"), one("SAM"), {...one("SAM"), lookPartyId: id("DAN")}].map(makes),
            doing("BOB", C + "store#ChoreParticipants", {
                choreId: time(asked).choreId,
                expectedRevision: Number(rows(chores.CHORE, {choreId: time(asked).choreId})[0].revision),
                participantList: [{partyId: id("BOB")}]
            }).error
        ])
        // of one for anyone he who alone may look is told so before the work, and not after it
        const [free, ...alone] = session("BOB", () => {
            const free = openOf(add("Clean the gutters", look(anyone)))
            const {may, lookProblem} = listed("BOB", free)
            const {error, text} = act("BOB", "start", free)
            return [
                free,
                may.start,
                error,
                text.includes(lookProblem) && lookProblem.includes("Somebody else can do it"),
                task(free).statusId
            ]
        })
        alone.push(
            ...session("SAM", () => [
                listed("SAM", free).lookProblem,
                did(act("SAM", "start", free)),
                listed("SAM", free).may.ready
            ])
        )
        system(() => {
            only.set("thruDate", null).update()
            rows("mantle.party.OrganizationPermission", {userId: id("DAN"), userPermissionId: "CHORE_ACCEPT"})[0].delete()
        })
        return {chooses, already, seen, names, told, carol, bob, doneBy, left, none, staying, made, alone}
    },
    then({chooses, already, seen, names, told, carol, bob, doneBy, left, none, staying, made, alone}) {
        // the one that the chore names is asked by name and told, and nobody else is chosen or answers
        chooses == "PERSON_UNAVAILABLE"
        already == "This waits for a look already"
        // his, one that he helped with, one that she did and one that he began
        seen == ["CAROL", "CAROL", "BOB", "CAROL"]
        names == ["BOB", ...Array(6).fill("anyone")]
        // for the two looks and the help
        told == [3, false]
        carol == ["PERMISSION_DENIED", true, "PERMISSION_DENIED", "PERMISSION_DENIED", "PERMISSION_DENIED"]
        bob == ["PERMISSION_DENIED", "PERMISSION_DENIED", "PERMISSION_DENIED", true, true]
        doneBy == ["CAROL", "GRAN"]
        left == ["CAROL", "anyone", null, "anyone", [true], true]
        none == ["", "LOOK_NOBODY"]
        staying == [true, false]
        made == ["LOOK_NOBODY", true, true, "PARTY_UNAVAILABLE", "LOOK_NOBODY"]
        alone == [false, "LOOK_NOBODY", true, "WeInPlanning", null, true, true]
    }
})

feature("who had a part in the work has it until the time is closed, and who asked opens the look to anyone", {
    when() {
        const HOUR = 3600000
        const BOB = {lookPartyId: id("BOB")}
        const [again, back, said, gaveUp, swapped, before, undone, named, lost, other] = opened([
            ...[one("SAM"), one("SAM"), one("SAM"), {assignmentEnumId: "ChaAnyone"}, one("CAROL"), one("CAROL"), one("SAM")],
            ...[
                {...one("SAM"), ...BOB},
                {...one("SAM"), ...BOB},
                {...one("SAM"), ...BOB}
            ]
        ])
        const more = {answerText: "Once more"}
        const go = (name, workEffortId, values) => {
            act(name, "start", workEffortId)
            return ready(name, workEffortId, values).workHelpRequestId
        }
        // a child who may look too, here alone
        system(() => allow("KIT", HOME, "CHORE_ACCEPT"))
        // begun by neither who has it or says that it is ready
        session("SAM", () => [said, swapped].forEach(each => act("SAM", "start", each)))
        const [againId, undoneId, swapId, laterId] = session("CAROL", () => {
            const [first, second, third] = [again, undone, back].map(each => go("CAROL", each))
            doing("CAROL", "mantle.work.HelpServices.withdraw#WorkHelp", {workHelpRequestId: third})
            return [first, second, ...[swapped, before].map(each => ask("CAROL", each, "WhkSwap", id("SAM")).workHelpRequestId)]
        })
        const saidId = session("BOB", () => {
            act("BOB", "start", gaveUp)
            answer("BOB", undoneId)
            return go("BOB", said, {doneByPartyId: id("CAROL")})
        })
        // who looks is told who is said to have done it, and nobody else is
        const doer = name => nameOf(listed(name, said).doneByPartyId)
        at(NOON + HOUR)
        const [otherId, ...toldOf] = session("SAM", () => {
            for (const each of [swapId, laterId]) answer("SAM", each)
            return [go("SAM", other), doer("SAM")]
        })
        toldOf.push(
            ...session("KIT", () => {
                const found = [lookers("KIT", said), doer("KIT")]
                answer("KIT", saidId, false, more)
                return found
            })
        )
        session("BOB", () => {
            act("BOB", "release", gaveUp)
            act("BOB", "reopen", undone)
            answer("BOB", againId, false, more)
            // the chore names somebody else since he was asked
            change(time(other).choreId, {lookPartyId: id("CAROL")})
        })
        at(NOON + 2 * HOUR)
        const {early, namedId, lostId, seen, waits} = session("SAM", () => {
            // pressed without a network, before there was one more thing, and after it
            const early = ready("SAM", again, {pressedDate: NOON + HOUR / 2}).message
            // to open a look that was answered meanwhile asks for no new one
            const stale = [ready("SAM", again, {isForAnyone: true}).isChanged]
            const {workHelpRequestId} = ready("SAM", again, {pressedDate: NOON + 1.5 * HOUR})
            // the one more thing counts too when a later Ready was taken back
            doing("SAM", "mantle.work.HelpServices.withdraw#WorkHelp", {workHelpRequestId})
            stale.push(ready("SAM", again, {pressedDate: NOON + HOUR / 2}).isChanged)
            ready("SAM", again, {pressedDate: NOON + 1.5 * HOUR})
            for (const each of [back, said, gaveUp, swapped, before, undone]) go("SAM", each)
            const [namedId, lostId] = [named, lost].map(each => go("SAM", each))
            const seen = [again, back, said, gaveUp, swapped, before, undone, named].map(each => lookers("SAM", each))
            const {may, isLookForAnyone} = listed("SAM", named)
            return {early: [early, ...stale], namedId, lostId, seen, waits: [may.swap, may.help, isLookForAnyone]}
        })
        const carols = session("CAROL", () => [did(answer("CAROL", namedId)), did(answer("CAROL", otherId, false, more))])
        // to anyone, at once, by who asked. Said again it stays so, and the one named finds it still
        const opens = session("SAM", () => {
            const {isChanged, workHelpRequestId} = ready("SAM", named, {isForAnyone: true})
            const twice = did(ready("SAM", named))
            const {isLookForAnyone} = listed("SAM", named)
            return [isChanged, workHelpRequestId === namedId, twice, isLookForAnyone, lookers("SAM", named)]
        })
        opens.push(
            session("BOB", () => {
                answer("BOB", rows(HELP, {recordId: again, thruDate: null})[0].workHelpRequestId)
                return listed("BOB", named).may.look
            })
        )
        // the one asked by name may look no more
        const right = rows("mantle.party.OrganizationPermission", {userId: id("BOB"), userPermissionId: "CHORE_ACCEPT"})[0]
        system(() => right.set("thruDate", NOON).update())
        carols.push(...session("CAROL", () => [did(answer("CAROL", lostId, false, more)), did(answer("CAROL", namedId))]))
        // the one more thing is of who had it then
        const notes = session("SAM", () => {
            const note = listed("SAM", lost).lookNote
            act("SAM", "release", lost)
            act("SAM", "take", lost)
            return [note, listed("SAM", lost).lookNote]
        })
        system(() => {
            right.set("thruDate", null).update()
            rows("mantle.party.OrganizationPermission", {userId: id("KIT"), userPermissionId: "CHORE_ACCEPT"})[0].delete()
        })
        return {toldOf, early, seen, waits, carols, opens, notes, done: how(again)}
    },
    then({toldOf, early, seen, waits, carols, opens, notes, done}) {
        toldOf == [null, "KIT", "CAROL"]
        early == ["There is one more thing to do first", false, false]
        // she said so and there was one more thing, took it back, was said to have done it by him; he gave it up, she gave it on after it was begun, and before; Undo
        seen == ["BOB+KIT", "BOB+KIT", "KIT", "CAROL+KIT", "BOB+KIT", "BOB+CAROL+KIT", "BOB+CAROL+KIT", "BOB"]
        waits == [false, false, false]
        carols == ["PERMISSION_DENIED", true, true, true]
        opens == [true, true, "This waits for a look already", true, "BOB+CAROL+KIT", true]
        notes == ["Once more", null]
        done == ["WeComplete", "ChoDone", "SAM", "BOB", "BOB", "01-06 13:30"]
    }
})

feature(
    "one that waits does not pass with its day, one that was sent back has that day, and a look is turned on and off for the next time",
    {
        when() {
            const movesOn = {passedEnumId: "ChpMovesOn"}
            const more = {...one("SAM"), ...movesOn}
            const [waits, sentBack, goneOn, started, given, off] = opened([more, more, more, more, more, one("SAM")])
            const plain = openOf(add("Dishes", {...daily, ...one("SAM")}))
            // it comes round some days after it was done, and not after the look, but never before that
            const every = {scheduleEnumId: "ChsAfterDone", rrule: null, intervalUomId: "TF_day", firstDueDate: "2049-01-06"}
            const [soon, sooner] = opened([5, 1].map(intervalQuantity => ({...every, intervalQuantity, ...one("SAM")})))
            const go = workEffortId => (act("SAM", "start", workEffortId), ready("SAM", workEffortId).workHelpRequestId)
            const [waitsId, sentBackId, , offId, skipped, soonId, soonerId] = session("SAM", () => {
                const ids = [waits, sentBack, goneOn, off].map(go)
                act("SAM", "start", started)
                const requestId = go(given)
                return [...ids, [did(act("SAM", "skip", given)), !!question(requestId).thruDate], go(soon), go(sooner)]
            })
            // what is turned on or off, and for what reason, holds from the next time on
            const [offChore, onChore] = [off, plain].map(workEffortId => time(workEffortId).choreId)
            session("BOB", () => {
                change(offChore, {lookRequired: "N"})
                change(onChore, {lookRequired: "Y", lookReason: "The knives"})
            })
            const still = session("SAM", () => {
                const found = [listed("SAM", off).lookReason, listed("SAM", plain).lookReason, did(act("SAM", "complete", off))]
                act("SAM", "complete", plain)
                return found
            })
            // one opened again after a pause is a next time too, and one that is taken back is the same
            const state = verb => {
                const {revision} = rows(chores.CHORE, {choreId: onChore})[0]
                doing("BOB", C + verb + "#Chore", {choreId: onChore, expectedRevision: Number(revision)})
            }
            const next = []
            const undone = session("BOB", () => {
                answer("BOB", offId)
                next.push(...[offChore, onChore].map(choreId => listed("BOB", openOf(choreId)).lookReason))
                const again = openOf(onChore)
                state("pause")
                change(onChore, {lookRequired: "N"})
                state("resume")
                next.push([openOf(onChore) === again, listed("BOB", again).lookReason])
                const back = did(act("BOB", "reopen", off))
                return [back, ...how(off), listed("BOB", off).lookReason, did(act("BOB", "complete", off))]
            })
            const outcomes = () => [waits, sentBack, goneOn, started].map(each => time(each).outcomeEnumId)
            // a day later: what nobody has looked at stays, and what was only started passes
            at(NOON + DAY)
            job()
            const passed = [outcomes()]
            answer("BOB", sentBackId, false, {answerText: "The spout too"})
            // taken back by who said it: that is not ready any more
            doing("SAM", "mantle.work.HelpServices.withdraw#WorkHelp", {
                workHelpRequestId: rows(HELP, {recordId: goneOn})[0].workHelpRequestId
            })
            job()
            passed.push(outcomes())
            at(NOON + 2 * DAY)
            job()
            passed.push(outcomes())
            const late = session("SAM", () => [
                did(ready("SAM", sentBack)),
                did(act("SAM", "complete", goneOn, {pressedDate: NOON + 60000})),
                nameOf(time(goneOn).doneByPartyId)
            ])
            const comes = workEffortId => wall(task(openOf(time(workEffortId).choreId)).estimatedCompletionDate)
            const looked = session("BOB", () => {
                for (const requestId of [soonId, soonerId]) answer("BOB", requestId)
                return [did(answer("BOB", waitsId)), ...how(waits).slice(1), ...[waits, soon, sooner].map(comes)]
            })
            return {still, next, undone, skipped, passed, late, looked}
        },
        then({still, next, undone, skipped, passed, late, looked}) {
            still == [REASON, null, "LOOK_REQUIRED"]
            next == [null, "The knives", [true, null]]
            undone == [true, "WeInPlanning", null, null, null, null, null, REASON, "LOOK_REQUIRED"]
            skipped == [true, true]
            passed ==
                [
                    [null, null, null, "ChoPassed"],
                    [null, null, null, "ChoPassed"],
                    [null, "ChoPassed", "ChoPassed", "ChoPassed"]
                ]
            late == ["The day for this is over", "The day for this is over", null]
            looked == [true, "ChoDone", "SAM", "BOB", "BOB", "01-06 12:00", "01-09 00:00", "01-11 00:00", "01-08 00:00"]
        }
    }
)

// Two calls [service, parameters, person] at the same moment, which wait one after the other for a third that holds the chore (as ChoreMoments.spec.js has it)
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
            const held = ec.cache.getCache("mantle.spec.choreLooks")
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
                ec.resource.script("component://mr-mantle/service/mantle/Access.js").enterHousehold(HOME)
                return ec.transaction.runRequireNew(30, "Not done", () => {
                    const out = ec.service.sync().name(service).parameters(parameters).disableAuthz().call() || {}
                    if (ec.message.hasError()) throw new Error(ec.message.getErrorsString())
                    return out.message || String(out.isChanged)
                })
            } catch (error) {
                ec.message.clearErrors()
                return String(error.message).replace(/^[^]*?\b([A-Z]+_[A-Z_]+): [^]*$/, "$1")
            }
        },
        {choreId, calls, HOME, now: Number(ec.user.nowTimestamp)},
        {timeout: 30, transaction: false}
    )

feature("a Skip from a page that is older than Ready leaves the look waiting, and one that has read it skips", {
    when() {
        const [first] = opened([one("SAM")])
        act("SAM", "start", first)
        const read = Number(time(first).revision)
        const {workHelpRequestId} = ready("SAM", first)
        const {isStale} = act("BOB", "skip", first, {expectedRevision: read})
        const left = [isStale, task(first).statusId, listed("BOB", first).isReady, !!question(workHelpRequestId).thruDate]
        const newer = did(act("BOB", "skip", first, {expectedRevision: Number(time(first).revision)}))
        return {left, newer, over: !!question(workHelpRequestId).thruDate}
    },
    then({left, newer, over}) {
        left == [true, "WeInProgress", true, false]
        newer == true
        over == true
    }
})

feature("a look beside a Skip, and two looks, at the same moment: the second finds what the first did", {
    when() {
        const three = opened([one("SAM"), one("SAM"), one("SAM")])
        const both = callsOf => {
            const first = three.pop()
            const {workHelpRequestId} = session("SAM", () => (act("SAM", "start", first), ready("SAM", first)))
            const good = name => [C + "answer#ChoreQuestion", {workHelpRequestId, isAgreed: true}, id(name)]
            const skip = [C + "skip#ChoreOccurrence", {workEffortId: first}, id("SAM")]
            const {choreId} = time(first)
            const said = atOnce(choreId, callsOf(good, skip))
            return [said.filter(Boolean).join(), ...how(first).slice(1, 5), wall(task(openOf(choreId)).estimatedCompletionDate)]
        }
        return {
            looked: both((good, skip) => [good("BOB"), skip]),
            skipped: both((good, skip) => [skip, good("BOB")]),
            twice: both(good => [good("BOB"), good("CAROL")])
        }
    },
    then({looked, skipped, twice}) {
        looked == ["true,You have done this already", "ChoDone", "SAM", "BOB", "BOB", "01-07 00:00"]
        skipped == ["true,QUESTION_ENDED", "ChoSkipped", "SAM", "SAM", null, "01-07 00:00"]
        twice == ["true,ANSWERED_ALREADY", "ChoDone", "SAM", "BOB", "BOB", "01-07 00:00"]
    }
})
