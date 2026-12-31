// One time of a household's chore on a person's phone, by CalDAV (service/mantle/work/ChoreDav.js; mr-home plan/design-home-auto.md §4.4): Completed,
// Cancelled, In process and open again, a delete, what a phone sends with them, one that sends it twice or without a tag, and what a phone gets that may not.
// The phones here send what they were given with the lines changed that Reminders of Apple, OpenTasks with DAVx5, Tasks.org and Thunderbird change. The
// acts themselves are ChoreActs.spec.js's. Bob arranges the chores of Jones Household and works at Bob Jones Consulting, Carol and Sam (a child) do them,
// Dan is a guest, Leo has left, Finn is of another household and Erin works with Bob. It is Wednesday, January 6, 2049, noon in Chicago, unless a
// feature says another moment.
// Run: ./moq test mr-mantle --spec ChoreDav
const prefix = "CHV"
const [HOME, OTHER, BUSINESS] = [prefix + "_HOME", prefix + "_HOME2", prefix + "_BUS"]
const {id, system, make, organization, person, member, allow, as, grant} = ec.resource
    .script("component://mr-mantle/test/party/HouseholdFixture.js")
    .fixture({prefix, artifact: "mantle.spec.ChoreDav", call, login})
const chores = ec.resource.script("component://mr-mantle/service/mantle/work/ChoreAccess.js")
const C = "mantle.work.ChoreServices."
const DAV = "mantle.work.CalendarDavServices."
const WORK = "mantle.work.effort.WorkEffort"
const CHICAGO = "America/Chicago"
const [MINUTE, HOUR, DAY] = [60000, 3600000, 86400000]
const NOON = Date.UTC(2049, 0, 6, 18)
const rows = (entity, conditions, orderBy = null) =>
    Array.from(ec.entity.find(entity).condition(conditions).orderBy(orderBy).useCache(false).disableAuthz().list())
const nameOf = partyId => (partyId ? partyId.substring(prefix.length + 1) : null)
const task = workEffortId => rows(WORK, {workEffortId})[0]
const time = workEffortId => rows(chores.OCCURRENCE, {workEffortId})[0]
const at = millis => ec.user.setEffectiveTime(millis)
const wall = value => (value ? ec.l10n.format(value, "MM-dd HH:mm", null, CHICAGO) : null)

// ===== a page =====
function page(name, verb, workEffortId, more = {}, household = HOME) {
    return as(name, household, () => {
        const out = ec.service
            .sync()
            .name(C + verb)
            .parameters({workEffortId, ...more})
            .call()
        if (ec.message.hasError()) throw new Error(ec.message.getErrorsString())
        return out
    })
}
const openOf = choreId =>
    rows(chores.OCCURRENCE + "Detail", {choreId, outcomeEnumId: null})
        .filter(row => !chores.CLOSED.includes(row.statusId))
        .map(row => row.workEffortId)
        .join()
const daily = {scheduleEnumId: "ChsDays", rrule: "FREQ=DAILY"}
const turns = (...names) => ({assignmentEnumId: "ChaTurns", partyIdList: names.map(id)})
const one = name => ({partyIdList: [id(name)]})
// The open times of new daily chores, [name, more], added by Bob
const opened = (...list) =>
    as("BOB", HOME, () =>
        list.map(([choreName, more]) => openOf(call(C + "store#Chore", {choreName, ...daily, ...more}).choreId))
    )
const nextOf = workEffortId => openOf(time(workEffortId).choreId)
const who = workEffortId => chores.assigneesOf(workEffortId).map(nameOf).sort().join("+") || "anyone"
const due = workEffortId => wall(task(workEffortId).estimatedCompletionDate)
const how = workEffortId => {
    const {outcomeEnumId, doneByPartyId, doneDate} = time(workEffortId)
    return [task(workEffortId).statusId, outcomeEnumId, nameOf(doneByPartyId), wall(doneDate)].join()
}

// ===== a phone =====
// body as a person's phone: a request of its own, whose grant has no filters
const on = (name, body) =>
    as(name, undefined, () => {
        const was = ec.artifactExecution.disableAuthz()
        try {
            return body()
        } finally {
            if (!was) ec.artifactExecution.enableAuthz()
        }
    })
const dav = (service, parameters) =>
    ec.service
        .sync()
        .name(DAV + service + "#DavObject" + (service === "get" ? "s" : ""))
        .parameters({collectionId: "tasks", ...parameters})
        .call()
const nameIn = workEffortId => workEffortId + ".ics"
// What the phone reads, {etag, data}; undefined for what its list has not
const read = workEffortId => Array.from(dav("get", {objectNameList: [nameIn(workEffortId)], withData: true}).objectList || [])[0]
const utc = millis => new Date(millis).toISOString().replace(/[-:]|\.\d+/g, "")
// A to-do with lines set, and those that are null taken out
const edited = (data, lines) => {
    const names = Object.keys(lines)
    const kept = data.split("\r\n").filter(line => !names.includes(line.split(/[:;]/)[0]))
    const set = names.filter(name => lines[name] != null).map(name => name + (/^;/.test(lines[name]) ? "" : ":") + lines[name])
    kept.splice(kept.indexOf("END:VTODO"), 0, ...set)
    return kept.join("\r\n")
}
const done = (pressed = Number(ec.user.nowTimestamp)) => ({
    STATUS: "COMPLETED",
    COMPLETED: utc(pressed),
    "PERCENT-COMPLETE": "100",
    "LAST-MODIFIED": utc(pressed)
})
const cancelled = () => ({STATUS: "CANCELLED", "LAST-MODIFIED": utc(Number(ec.user.nowTimestamp))})
const open = (more = {}) => ({
    STATUS: null,
    COMPLETED: null,
    "PERCENT-COMPLETE": null,
    "LAST-MODIFIED": utc(Number(ec.user.nowTimestamp)),
    ...more
})
// What the phone gets for a put or a delete: the status of the answer, and "tag" where it has one
const answerOf = ({status, etag, created}) => (status ? String(status) : created ? "201" : etag ? "204 tag" : "204")
const put = (workEffortId, data, ifMatch = null) => answerOf(dav("put", {objectName: nameIn(workEffortId), data, ifMatch}))
const remove = (workEffortId, ifMatch = null) => answerOf(dav("delete", {objectName: nameIn(workEffortId), ifMatch}))
// Reads it, changes these lines and sends it with its tag
function change(workEffortId, lines) {
    const {etag, data} = read(workEffortId)
    return put(workEffortId, edited(data, lines), etag)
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
            make("moqui.security.UserGroup", {userGroupId: prefix + "_USERS", description: "Chore phones"})
            grant(prefix, prefix + "_USERS", ["MANTLE_USER_ORG", "MANTLE_PRIVATE_CONTACT"])
            person("BOB", BUSINESS, [BUSINESS, HOME])
            person("ERIN", BUSINESS, [BUSINESS])
            for (const name of ["CAROL", "SAM"]) person(name, HOME, [HOME])
            for (const name of ["DAN", "LEO"]) person(name, "_NA_", [])
            person("FINN", OTHER, [OTHER])
            for (const name of ["BOB", "CAROL", "LEO"]) member(name, HOME, "HmkMember")
            member("SAM", HOME, "HmkChild")
            member("DAN", HOME, "HmkGuest")
            member("FINN", OTHER, "HmkMember")
            for (const name of ["BOB", "CAROL", "SAM", "LEO"])
                for (const permission of ["CHORE_VIEW", "CHORE_DO"]) allow(name, HOME, permission)
            allow("BOB", HOME, "CHORE_EDIT")
            allow("DAN", HOME, "CHORE_DO")
            allow("FINN", OTHER, "CHORE_EDIT")
            for (const name of ["BOB", "CAROL", "SAM", "LEO", "DAN", "FINN", "ERIN"])
                rows("moqui.security.UserAccount", {userId: id(name)})[0]
                    .set("timeZone", CHICAGO)
                    .update()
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

feature("Completed is Done when the phone says, open again is Undo, Cancelled is Skip, and each may be taken back", {
    when() {
        const [dishes, bins, late, ahead, bare, zoned] = opened(
            ["Dishes", {dueTime: "18:00", ...turns("SAM", "CAROL")}],
            ...["Bins", "Beds", "Dust", "Rake", "Sweep"].map(name => [name, one("SAM")])
        )
        at(NOON + HOUR)
        return on("SAM", () => {
            const first = [change(dishes, done(NOON + 20 * MINUTE)), how(dishes), due(nextOf(dishes)), who(nextOf(dishes))]
            const next = nextOf(dishes)
            // OpenTasks says that it is under way when one is not done after all
            const undone = [change(dishes, open({STATUS: "IN-PROCESS", "PERCENT-COMPLETE": "50"})), how(dishes), who(dishes)]
            undone.push(task(dishes).percentComplete, time(next).outcomeEnumId, openOf(time(dishes).choreId) === dishes)
            const skipped = [change(bins, cancelled()), how(bins), read(bins) === undefined, due(nextOf(bins))]
            const {etag, data} = read(late)
            const [skip, tag] = [
                edited(data, cancelled()),
                dav("put", {objectName: nameIn(late), data: edited(data, cancelled()), ifMatch: etag}).etag
            ]
            // taken back before the phone has read its list again, by the tag that it was given
            const back = [put(late, edited(skip, open()), 'W/"' + tag + '"'), how(late), put(late, skip, tag)]
            // skipped, and then it was done after all
            const both = [change(late, cancelled()), put(late, edited(data, done())), how(late)]
            // in the future, a day alone, and in the phone's zone
            const held = [
                [change(ahead, done(NOON + 3 * DAY)), how(ahead)],
                [change(bare, {STATUS: "COMPLETED", COMPLETED: ";VALUE=DATE:20490101"}), how(bare)],
                [change(zoned, {STATUS: "COMPLETED", COMPLETED: ";TZID=America/New_York:20490106T133000"}), how(zoned)]
            ]
            return {first, undone, skipped, back, both, held}
        })
    },
    then({first, undone, skipped, back, both, held}) {
        first == ["204 tag", "WeComplete,ChoDone,SAM,01-06 12:20", "01-07 18:00", "CAROL"]
        undone == ["204", "WeInPlanning,,,", "SAM", null, "ChoWithdrawn", true]
        skipped == ["204 tag", "WeCancelled,ChoSkipped,SAM,01-06 13:00", true, "01-07 00:00"]
        back == ["204 tag", "WeInPlanning,,,", "412"]
        both == ["204 tag", "204 tag", "WeComplete,ChoDone,SAM,01-06 13:00"]
        held.slice(0, 2) == Array(2).fill(["204", "WeComplete,ChoDone,SAM,01-06 13:00"])
        held[2] == ["204 tag", "WeComplete,ChoDone,SAM,01-06 12:30"]
    }
})

feature("one put says all that was changed: all of it is done or nothing, and what is so already is left alone", {
    when() {
        const [dishes, vacuum, beds, dust] = opened(
            ["Dishes", {dueTime: "18:00", instructions: "Pans too", ...one("SAM")}],
            ...["Vacuum", "Beds", "Dust"].map(name => [name, one("SAM")])
        )
        const revision = () => [time(dishes).revision, task(dishes).lastUpdatedStamp].map(String).join()
        const before = revision()
        const said = on("SAM", () => {
            const {etag, data} = read(dishes)
            // a snooze, an alarm and a start that says the due time again, as Reminders writes them, with a sequence of its own
            const alarm = "BEGIN:VALARM\r\nACTION:DISPLAY\r\nTRIGGER:-PT15M\r\nEND:VALARM\r\nEND:VTODO"
            const same = {"X-MOZ-SNOOZE-TIME": utc(NOON + HOUR), DTSTART: utc(Date.UTC(2049, 0, 7)), SEQUENCE: "4", PRIORITY: "0"}
            const snoozed = [put(dishes, edited(data, same).replace("END:VTODO", alarm), etag), revision() === before]
            const alarms = [read(dishes).data.includes("VALARM"), read(dishes).etag === etag]
            const begun = [
                change(dishes, {STATUS: "IN-PROCESS", "PERCENT-COMPLETE": "50"}),
                task(dishes).statusId,
                Number(task(dishes).percentComplete),
                // it stays under way, whatever a phone that knows no such status says
                change(dishes, {STATUS: "NEEDS-ACTION"}),
                task(dishes).statusId
            ]
            const all = {SUMMARY: "All the dishes", DESCRIPTION: null, DUE: ";VALUE=DATE:20490109"}
            const moved = [change(dishes, all), due(dishes), task(dishes).description, !!time(dishes).movedDate]
            const together = [change(vacuum, {...done(), SUMMARY: "Vacuum the stairs"}), how(vacuum), task(vacuum).workEffortName]
            together.push(task(nextOf(vacuum)).workEffortName)
            // a finished one keeps its name
            const named = [change(vacuum, {SUMMARY: "Other"}), task(vacuum).workEffortName]
            // the next one is under way, so nothing of an Undo with another name is done
            change(beds, done())
            change(nextOf(beds), {STATUS: "IN-PROCESS"})
            const refused = [change(beds, open({SUMMARY: "Other"})), task(beds).workEffortName, how(beds)]
            return {snoozed, alarms, begun, moved, together, named, refused}
        })
        // a closed household can only be read
        const shut = closedDate =>
            system(() => call("update#mantle.party.HouseholdProfile", {organizationPartyId: HOME, closedDate}))
        shut(NOON)
        const closed = on("SAM", () => [change(dust, {...done(), SUMMARY: "Other"}), task(dust).workEffortName, remove(dust)])
        shut(null)
        return {...said, closed}
    },
    then({snoozed, alarms, begun, moved, together, named, refused, closed}) {
        snoozed == ["204 tag", true]
        alarms == [false, true]
        begun == ["204 tag", "WeInProgress", 50, "204", "WeInProgress"]
        moved == ["204", "01-09 18:00", null, true]
        together == ["204 tag", "WeComplete,ChoDone,SAM,01-06 12:00", "Vacuum the stairs", "Vacuum"]
        named == ["409", "Vacuum the stairs"]
        refused == ["409", "Beds", "WeComplete,ChoDone,SAM,01-06 12:00"]
        closed == ["409", "Dust", "409"]
    }
})

feature("a phone that sends no tag, or the same twice, does nothing twice and takes back nothing that it does not know", {
    when() {
        const [dishes, vacuum, beds, bins, rake] = opened(
            ["Dishes", turns("SAM", "CAROL")],
            ["Vacuum", turns("BOB", "SAM")],
            ["Beds", one("BOB")],
            ["Bins", {passedEnumId: "ChpMovesOn", ...one("SAM")}],
            ["Rake", {passedEnumId: "ChpMovesOn", ...one("SAM")}]
        )
        const soon = () => at(Number(ec.user.nowTimestamp) + MINUTE)
        const sams = on("SAM", () => read(dishes).data)
        const [bobs, own] = on("BOB", () => [read(vacuum).data, read(beds).data])
        const sent = edited(sams, done())
        const twice = [on("SAM", () => [put(dishes, sent), put(dishes, sent)]), how(dishes), due(nextOf(dishes))]
        // taken back on a page, and what was lost on the way comes once more
        page("SAM", "reopen#ChoreOccurrence", dishes)
        twice.push(
            on("SAM", () => put(dishes, sent)),
            how(dishes)
        )
        soon()
        page("CAROL", "complete#ChoreOccurrence", dishes)
        page("SAM", "complete#ChoreOccurrence", vacuum)
        const edit = open({DESCRIPTION: "The blue one"})
        soon()
        const second = [on("SAM", () => put(dishes, edited(sams, done()))), how(dishes)]
        // Bob may take back what Sam did, and his phone only sends a note that he wrote before it knew
        const unknown = [on("BOB", () => put(vacuum, edited(bobs, edit))), how(vacuum)]
        // nor what he did on a page after the phone wrote the note
        page("BOB", "complete#ChoreOccurrence", beds)
        unknown.push(
            on("BOB", () => put(beds, edited(own, edit))),
            how(beds)
        )
        soon()
        unknown.push(
            on("BOB", () => put(beds, edited(own, open()))),
            how(beds)
        )

        const [old, older] = on("SAM", () => [read(bins), read(rake)])
        const evening = Date.UTC(2049, 0, 7, 5, 50)
        at(evening + 20 * MINUTE)
        logout()
        ec.service
            .sync()
            .name(C + "run#ChoreAdvance")
            .call()
        const passed = on("SAM", () => [
            put(bins, edited(old.data, done(evening)), old.etag),
            how(bins),
            put(bins, edited(old.data, done(evening))),
            how(bins),
            // after the day was over, and one that says nothing new
            put(rake, edited(older.data, done())),
            put(rake, edited(older.data, open())),
            how(rake)
        ])
        const chore = rows(chores.CHORE, {choreId: time(rake).choreId})[0]
        const next = nextOf(rake)
        const {data} = on("SAM", () => read(next))
        page("BOB", "pause#Chore", next, {choreId: chore.choreId, expectedRevision: String(chore.revision)})
        const paused = on("SAM", () => [put(next, edited(data, done())), how(next)])
        return {twice, second, unknown, passed, paused}
    },
    then({twice, second, unknown, passed, paused}) {
        twice == [["204 tag", "204 tag"], "WeComplete,ChoDone,SAM,01-06 12:00", "01-07 00:00", "204", "WeInPlanning,,,"]
        second == ["204", "WeComplete,ChoDone,CAROL,01-06 12:01"]
        unknown.slice(0, 2) == ["204", "WeComplete,ChoDone,SAM,01-06 12:01"]
        unknown.slice(2) == ["204", "WeComplete,ChoDone,BOB,01-06 12:02", "204 tag", "WeInPlanning,,,"]
        passed.slice(0, 2) == ["412", "WeCancelled,ChoPassed,,01-06 23:59"]
        passed.slice(2, 4) == ["204 tag", "WeComplete,ChoDone,SAM,01-06 23:50"]
        passed.slice(4) == ["204", "204", "WeCancelled,ChoPassed,,01-06 23:59"]
        paused == ["409", "WeCancelled,ChoWithdrawn,,"]
    }
})

feature('a delete is "I can\'t this time" for who has it, takes a helper off, and a finished one off that list alone', {
    when() {
        const [dishes, vacuum, beds] = opened(
            ["Dishes", turns("SAM", "BOB")],
            ["Vacuum", turns("SAM", "BOB")],
            ["Beds", one("SAM")]
        )
        const {workHelpRequestId} = page("SAM", "ask#ChoreQuestion", vacuum, {
            helpKindEnumId: "WhkHelp",
            askedPartyId: id("CAROL")
        })
        page("CAROL", "answer#ChoreQuestion", vacuum, {workHelpRequestId, isAgreed: true})
        const helper = [who(vacuum), on("CAROL", () => remove(vacuum)), who(vacuum)]
        const old = on("SAM", () => read(dishes))
        const mine = on("SAM", () => [
            change(dishes, {STATUS: "IN-PROCESS"}),
            remove(dishes, old.etag),
            who(dishes),
            remove(dishes, read(dishes).etag),
            who(dishes),
            task(dishes).statusId,
            nameOf(time(dishes).turnPartyId),
            remove(dishes),
            put(dishes, edited(old.data, {STATUS: "IN-PROCESS"})),
            who(dishes),
            // who gave it up has a tag that is no more, and may still say that they did it
            put(dishes, edited(old.data, done()), old.etag),
            put(dishes, edited(old.data, done())),
            how(dishes)
        ])
        page("CAROL", "answer#ChoreQuestion", vacuum, {
            workHelpRequestId: page("SAM", "ask#ChoreQuestion", vacuum, {helpKindEnumId: "WhkHelp", askedPartyId: id("CAROL")})
                .workHelpRequestId,
            isAgreed: true
        })
        const finished = on("SAM", () => [
            change(vacuum, done()),
            remove(vacuum),
            read(vacuum) === undefined,
            who(vacuum),
            how(vacuum)
        ])
        finished.push(
            on("CAROL", () => !!read(vacuum)),
            who(nextOf(vacuum))
        )
        // taken back after that, it is with who else had it
        page("BOB", "reopen#ChoreOccurrence", vacuum)
        finished.push(who(vacuum))
        const skipped = on("SAM", () => [change(beds, cancelled()), remove(beds), how(beds)])
        return {helper, mine, finished, skipped}
    },
    then({helper, mine, finished, skipped}) {
        helper == ["CAROL+SAM", "204", "SAM"]
        mine.slice(0, 7) == ["204 tag", "412", "SAM", "204", "anyone", "WeInPlanning", "SAM"]
        mine.slice(7) == ["404", "204", "anyone", "412", "204 tag", "WeComplete,ChoDone,SAM,01-06 12:00"]
        finished == ["204 tag", "204", true, "CAROL", "WeComplete,ChoDone,SAM,01-06 12:00", true, "BOB", "CAROL"]
        skipped == ["204 tag", "404", "WeCancelled,ChoSkipped,SAM,01-06 12:00"]
    }
})

feature("a phone does what its person may, in the chore's own household, and a chore they do not see is a name like any", {
    when() {
        const [plants, bins, sams, look] = opened(
            ["Plants", turns("DAN", "SAM")],
            ["Bins", one("LEO")],
            ["Beds", one("SAM")],
            ["Ladder", one("SAM")]
        )
        const text = on("SAM", () => read(sams).data)
        // what each gets for the chore's name, and for a name that nothing has
        const none = prefix + "-nothing"
        const strange = (name, workEffortId, data) =>
            on(name, () =>
                [workEffortId, none].map(each => {
                    const uid = "UID:" + [name, each].join("-")
                    const own = data.replace(/UID:.*/, uid)
                    return [
                        put(each, edited(own, done()), "0123456789abcdef"),
                        remove(each),
                        read(each) === undefined,
                        // it is a new to-do of their own
                        put(each, edited(own, done()))
                    ].join()
                })
            )
        const strangers = ["ERIN", "FINN", "DAN"].map(name => strange(name, sams, text))
        const leos = on("LEO", () => read(bins).data)
        system(() =>
            rows("mantle.party.HouseholdMember", {partyId: id("LEO")})[0]
                .set("thruDate", NOON)
                .update()
        )
        strangers.push(strange("LEO", bins, leos))
        const guest = on("DAN", () => [
            change(plants, {STATUS: "IN-PROCESS"}),
            change(plants, done()),
            how(plants),
            change(plants, open()),
            how(plants)
        ])
        // who does chores did it for Sam, and neither moves nor skips it, nor takes back what another did
        const member = on("CAROL", () => [
            put(sams, edited(text, {DUE: ";VALUE=DATE:20490109"})),
            put(sams, edited(text, cancelled())),
            put(sams, edited(text, done())),
            how(sams),
            who(sams)
        ])
        member.push(
            on("SAM", () => change(sams, open())),
            on("BOB", () => remove(sams)),
            how(sams)
        )
        system(() =>
            make(WORK + "ProcessPolicy", {
                workEffortId: look,
                fromDate: 0,
                processPolicyEnumId: "WppMaintenanceProcedure",
                guardsExecution: "Y"
            })
        )
        const looked = on("SAM", () => [!!read(look), change(look, done()), remove(look), how(look), who(look)])
        return {strangers, left: [how(bins), who(bins)], guest, member, looked}
    },
    then({strangers, left, guest, member, looked}) {
        strangers == Array(4).fill(Array(2).fill("412,404,true,201"))
        left == ["WeInPlanning,,,", "LEO"]
        guest == ["204 tag", "204 tag", "WeComplete,ChoDone,DAN,01-06 12:00", "204 tag", "WeInPlanning,,,"]
        member.slice(0, 5) == ["409", "409", "204 tag", "WeComplete,ChoDone,CAROL,01-06 12:00", "SAM"]
        member.slice(5) == ["409", "404", "WeComplete,ChoDone,CAROL,01-06 12:00"]
        looked == [true, "403", "403", "WeInPlanning,,,", "SAM"]
    }
})

// A phone's put, with its tag or without, beside a Done on a page, which holds the chore first or waits for it. Answers what the phone got and what is so
function beside(isPageFirst, hasTag) {
    const [workEffortId] = opened(["At once", turns("SAM", "BOB")])
    const {etag, data} = on("SAM", () => read(workEffortId))
    const work = (threadNum, {workEffortId, choreId, HOME, now, people, data, etag, isPageFirst}) => {
        ec.user.setEffectiveTime(now)
        const until = test => {
            for (let i = 0; i < 300 && !test(); i++) sleep(10)
        }
        const held = ec.cache.getCache("mantle.spec.choreDav")
        const waiting = () =>
            Number(
                ec.entity.runSqlStatement("transactional", "SELECT count(DISTINCT pid) FROM pg_locks WHERE NOT granted", 1)
                    .records[0][0]
            )
        const isPage = threadNum === 1
        const isFirst = isPage === isPageFirst
        login(["john.doe", ...people][threadNum])
        ec.artifactExecution.disableAuthz()
        const call = (service, parameters) => {
            const out = ec.service.sync().name(service).parameters(parameters).disableAuthz().call() || {}
            if (ec.message.hasError()) throw new Error(ec.message.getErrorsString())
            return out
        }
        try {
            if (!threadNum) {
                // both wait for the chore, one after the other
                ec.transaction.runRequireNew(30, "Not held", () => {
                    ec.entity.find("mantle.work.chore.Chore").condition({choreId}).forUpdate(true).one()
                    held.put(choreId, 1)
                    until(() => waiting() === 1)
                    held.put(choreId, 2)
                    until(() => waiting() === 2)
                })
                return ""
            }
            until(() => Number(held.get(choreId) || 0) >= (isFirst ? 1 : 2))
            if (isPage) {
                ec.resource.script("component://mr-mantle/service/mantle/Access.js").enterHousehold(HOME)
                const {isChanged, message} = call("mantle.work.ChoreServices.complete#ChoreOccurrence", {workEffortId})
                return message || String(isChanged)
            }
            const parameters = {collectionId: "tasks", objectName: workEffortId + ".ics", data, ifMatch: etag}
            const {status, etag: tag} = call("mantle.work.CalendarDavServices.put#DavObject", parameters)
            return status ? String(status) : tag ? "204 tag" : "204"
        } catch (error) {
            ec.message.clearErrors()
            return String(error.message).slice(0, 200)
        }
    }
    const about = {
        workEffortId,
        choreId: time(workEffortId).choreId,
        HOME,
        now: NOON,
        people: ["CAROL", "SAM"].map(id),
        data: edited(data, done()),
        etag: hasTag ? etag : null,
        isPageFirst
    }
    const [, page, phone] = Array.from(parallel(3, work, about, {timeout: 30, transaction: false}))
    return [page, phone, nameOf(time(workEffortId).doneByPartyId), due(nextOf(workEffortId))]
}

feature("a phone's Done beside a Done on a page: the second finds what the first did, and one time is open", {
    when() {
        return {tagged: beside(true, true), untagged: beside(true, false), phoneFirst: beside(false, true)}
    },
    then({tagged, untagged, phoneFirst}) {
        tagged == ["true", "412", "CAROL", "01-07 00:00"]
        untagged.slice(0, 1) == ["true"]
        untagged.slice(2) == ["CAROL", "01-07 00:00"]
        phoneFirst == ["SAM Household mode did this", "204 tag", "SAM", "01-07 00:00"]
    }
})
