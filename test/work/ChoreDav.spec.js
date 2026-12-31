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
const times = ec.resource.script("component://mr-mantle/service/mantle/work/ChoreTimes.js")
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
const cancelled = (pressed = Number(ec.user.nowTimestamp)) => ({STATUS: "CANCELLED", "LAST-MODIFIED": utc(pressed)})
const open = (more = {}) => ({
    STATUS: null,
    COMPLETED: null,
    "PERCENT-COMPLETE": null,
    "LAST-MODIFIED": utc(Number(ec.user.nowTimestamp)),
    ...more
})
// What the phone gets for a put or a delete: the status of the answer, and "tag" where it has one
const answerOf = ({status, etag, created} = {}) => (status ? String(status) : created ? "201" : etag ? "204 tag" : "204")
const put = (workEffortId, data, ifMatch = null, more = {}) =>
    answerOf(dav("put", {objectName: nameIn(workEffortId), data, ifMatch, ...more}))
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
            for (const permission of ["CHORE_EDIT", "CHORE_ACCEPT"]) allow("BOB", HOME, permission)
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
            const skipped = [change(bins, cancelled(NOON + 10 * MINUTE)), how(bins), read(bins) === undefined, due(nextOf(bins))]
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
        skipped == ["204 tag", "WeCancelled,ChoSkipped,SAM,01-06 12:10", true, "01-07 00:00"]
        back == ["204 tag", "WeInPlanning,,,", "412"]
        both == ["204 tag", "204 tag", "WeComplete,ChoDone,SAM,01-06 13:00"]
        held.slice(0, 2) == Array(2).fill(["204", "WeComplete,ChoDone,SAM,01-06 13:00"])
        held[2] == ["204 tag", "WeComplete,ChoDone,SAM,01-06 12:30"]
    }
})

feature("one put says all that was changed: all of it is done or nothing, and what is so already is left alone", {
    when() {
        const [dishes, vacuum, beds] = opened(
            ["Dishes", {dueTime: "18:00", instructions: "Pans too", ...one("SAM")}],
            ...["Vacuum", "Beds"].map(name => [name, one("SAM")])
        )
        const revision = () => [time(dishes).revision, task(dishes).lastUpdatedStamp].map(String).join()
        const before = revision()
        return on("SAM", () => {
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
    },
    then({snoozed, alarms, begun, moved, together, named, refused}) {
        snoozed == ["204 tag", true]
        alarms == [false, true]
        begun == ["204 tag", "WeInProgress", 50, "204", "WeInProgress"]
        moved == ["204", "01-09 18:00", null, true]
        together == ["204 tag", "WeComplete,ChoDone,SAM,01-06 12:00", "Vacuum the stairs", "Vacuum"]
        named == ["409", "Vacuum the stairs"]
        refused == ["409", "Beds", "WeComplete,ChoDone,SAM,01-06 12:00"]
    }
})

feature("a phone that sends no tag, or the same twice, does nothing twice and takes back nothing that it does not know", {
    when() {
        const [dishes, vacuum, beds, bins, rake, mow, weed] = opened(
            ["Dishes", turns("SAM", "CAROL")],
            ["Vacuum", turns("BOB", "SAM")],
            ["Beds", one("BOB")],
            ["Bins", {passedEnumId: "ChpMovesOn", ...one("SAM")}],
            ...["Rake", "Mow", "Weed"].map(name => [name, {passedEnumId: "ChpMovesOn", ...one("SAM")}])
        )
        const soon = () => at(Number(ec.user.nowTimestamp) + MINUTE)
        const [{data: sams}, old, older, skip, bare] = on("SAM", () => [dishes, bins, rake, mow, weed].map(read))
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
        const unknown = on("BOB", () => [
            // Bob may take back what Sam did, and his phone only sends a note that he wrote before it knew
            put(vacuum, edited(bobs, edit)),
            how(vacuum),
            // nor what he did elsewhere after the phone wrote the note
            soon(),
            put(beds, edited(own, done())),
            put(beds, edited(own, edit)),
            how(beds),
            put(beds, edited(own, open())),
            how(beds)
        ])
        const evening = Date.UTC(2049, 0, 7, 5, 50)
        at(evening + 20 * MINUTE)
        logout()
        ec.service
            .sync()
            .name(C + "run#ChoreAdvance")
            .call()
        // the clock of this spec is not that of the server, which writes the stamps
        const stamped = {revisionNumber: 1, lastUpdatedStamp: new Date(evening + 20 * MINUTE)}
        system(() => chores.own(() => [mow, weed].forEach(each => task(each).setAll(stamped).update())))
        const passed = on("SAM", () => [
            put(bins, edited(old.data, done(evening)), old.etag),
            how(bins),
            put(bins, edited(old.data, done(evening))),
            how(bins),
            // after the day was over, and one that says nothing new
            put(rake, edited(older.data, done())),
            put(rake, edited(older.data, open())),
            how(rake),
            // pressed on the day, by a phone that says so by its last change alone
            put(mow, edited(skip.data, cancelled(evening))),
            how(mow),
            put(weed, edited(bare.data, {STATUS: "COMPLETED", "LAST-MODIFIED": utc(evening)})),
            how(weed),
            read(nextOf(rake)).data
        ])
        const data = passed.pop()
        const chore = rows(chores.CHORE, {choreId: time(rake).choreId})[0]
        const next = nextOf(rake)
        page("BOB", "pause#Chore", next, {choreId: chore.choreId, expectedRevision: String(chore.revision)})
        const paused = on("SAM", () => [put(next, edited(data, done())), how(next)])
        return {twice, second, unknown, passed, paused}
    },
    then({twice, second, unknown, passed, paused}) {
        twice == [["204 tag", "204 tag"], "WeComplete,ChoDone,SAM,01-06 12:00", "01-07 00:00", "204", "WeInPlanning,,,"]
        second == ["204", "WeComplete,ChoDone,CAROL,01-06 12:01"]
        unknown.slice(0, 2) == ["204", "WeComplete,ChoDone,SAM,01-06 12:01"]
        unknown.slice(3) == ["204 tag", "204", "WeComplete,ChoDone,BOB,01-06 12:03", "204 tag", "WeInPlanning,,,"]
        passed.slice(0, 2) == ["412", "WeCancelled,ChoPassed,,01-06 23:59"]
        passed.slice(2, 4) == ["204 tag", "WeComplete,ChoDone,SAM,01-06 23:50"]
        passed.slice(4, 7) == ["204", "204", "WeCancelled,ChoPassed,,01-06 23:59"]
        passed.slice(7, 9) == ["204 tag", "WeCancelled,ChoSkipped,SAM,01-06 23:50"]
        passed.slice(9) == ["204", "WeComplete,ChoDone,SAM,01-06 23:50"]
        paused == ["204", "WeCancelled,ChoWithdrawn,,"]
    }
})

feature('a delete is "I can\'t this time" for who has it, takes a helper off, and a finished one off that list alone', {
    when() {
        const [dishes, vacuum, beds, lamp] = opened(
            ["Dishes", turns("SAM", "BOB")],
            ["Vacuum", turns("SAM", "BOB")],
            ["Beds", one("SAM")],
            ["Lamp", one("SAM")]
        )
        const {workHelpRequestId} = page("SAM", "ask#ChoreQuestion", vacuum, {
            helpKindEnumId: "WhkHelp",
            askedPartyId: id("CAROL")
        })
        page("CAROL", "answer#ChoreQuestion", vacuum, {workHelpRequestId, isAgreed: true})
        const party = {partyId: id("CAROL"), roleTypeId: "Assignee", statusId: "WeptAssigned"}
        system(() => chores.own(() => make(WORK + "Party", {workEffortId: lamp, ...party, expectationEnumId: times.HELPS})))
        const helper = [who(lamp), on("CAROL", () => remove(lamp)), who(lamp)]
        let old = null
        const mine = on("SAM", () => [
            !!(old = read(dishes)),
            change(dishes, {STATUS: "IN-PROCESS"}),
            remove(dishes, old.etag),
            who(dishes),
            remove(dishes, read(dishes).etag),
            who(dishes),
            task(dishes).statusId,
            nameOf(time(dishes).turnPartyId),
            remove(dishes),
            put(dishes, edited(old.data, {STATUS: "IN-PROCESS", SEQUENCE: "2"})),
            who(dishes),
            // who gave it up has a tag that is no more, and may still say that they did it
            put(dishes, edited(old.data, done()), old.etag),
            put(dishes, edited(old.data, done())),
            how(dishes)
        ])
        const skipped = []
        const finished = on("SAM", () => [
            skipped.push(change(beds, cancelled()), remove(beds), how(beds)),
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
        // whoever had it has it again once it is taken back
        page("BOB", "reopen#ChoreOccurrence", vacuum)
        finished.push(who(vacuum), on("SAM", () => [!!read(vacuum), change(vacuum, done()), remove(vacuum)]).join())
        // but not who left the household since
        finished.push(on("CAROL", () => remove(vacuum)))
        const place = {householdMemberId: id("CAROL") + "_" + HOME}
        const until = thruDate => system(() => call("update#mantle.party.HouseholdMember", {...place, thruDate}))
        until(NOON)
        page("BOB", "reopen#ChoreOccurrence", vacuum)
        finished.push(who(vacuum))
        until(null)
        return {helper, mine, finished, skipped}
    },
    then({helper, mine, finished, skipped}) {
        helper == ["CAROL+SAM", "204", "SAM"]
        mine.slice(0, 8) == [true, "204 tag", "412", "SAM", "204", "anyone", "WeInPlanning", "SAM"]
        mine.slice(8) == ["404", "204", "anyone", "412", "204 tag", "WeComplete,ChoDone,SAM,01-06 12:00"]
        finished.slice(1) ==
            [
                "204 tag",
                "204",
                true,
                "CAROL",
                "WeComplete,ChoDone,SAM,01-06 12:00",
                true,
                "BOB",
                "CAROL+SAM",
                "true,204 tag,204",
                "204",
                "SAM"
            ]
        skipped == ["204 tag", "404", "WeCancelled,ChoSkipped,SAM,01-06 12:00"]
    }
})

feature("a phone does what its person may, in the chore's own household, and a chore they do not see is a name like any", {
    when() {
        const [plants, bins, sams] = opened(["Plants", turns("DAN", "SAM")], ["Bins", one("LEO")], ["Beds", one("SAM")])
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
        system(() =>
            rows("mantle.party.HouseholdMember", {partyId: id("LEO")})[0]
                .set("thruDate", NOON)
                .update()
        )
        strangers.push(strange("LEO", bins, text))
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
            how(sams),
            due(sams),
            // the Done counts, without what is not Carol's to change
            put(sams, edited(text, {...done(), DESCRIPTION: "Pans too", DUE: ";VALUE=DATE:20490109"})),
            how(sams),
            [who(sams), due(sams), task(sams).description].join()
        ])
        member.push(
            on("SAM", () => change(sams, open())),
            on("BOB", () => remove(sams)),
            how(sams)
        )
        return {strangers, left: [how(bins), who(bins)], guest, member}
    },
    then({strangers, left, guest, member}) {
        strangers == Array(4).fill(Array(2).fill("412,404,true,201"))
        left == ["WeInPlanning,,,", "LEO"]
        guest == ["204 tag", "204 tag", "WeComplete,ChoDone,DAN,01-06 12:00", "204 tag", "WeInPlanning,,,"]
        member.slice(0, 4) == ["204", "204", "WeInPlanning,,,", "01-06 00:00"]
        member.slice(4, 7) == ["204", "WeComplete,ChoDone,CAROL,01-06 12:00", "SAM,01-06 00:00,"]
        member.slice(7) == ["409", "404", "WeComplete,ChoDone,CAROL,01-06 12:00"]
    }
})

// Tasks.org: it asks for the tag of the list, reads what has another tag than it knows, and then sends what the person changed, with no tag, until one is an
// error. An answer with no tag leaves it the tag that it had
function tasksOrg() {
    const todos = new Map()
    let ctag = null
    return {
        todos,
        edit: (workEffortId, lines) => (todos.get(workEffortId).lines = lines),
        // {read, sent}: how many it reads, and the answers to what it sends
        sync() {
            const list = ec.service
                .sync()
                .name(DAV + "get#TaskObjectTags")
                .disableAuthz()
                .call()
            const found = new Map(Array.from(list.objectList, each => [each.workEffortId, each.etag]))
            const changed = list.ctag === ctag ? [] : [...found.keys()].filter(each => found.get(each) !== todos.get(each)?.etag)
            for (const each of changed) todos.set(each, {...read(each), lines: todos.get(each)?.lines})
            if (list.ctag !== ctag) for (const each of [...todos.keys()].filter(key => !found.has(key))) todos.delete(each)
            ctag = list.ctag
            const sent = []
            for (const [each, todo] of todos) {
                if (!todo.lines) continue
                const data = edited(todo.data, todo.lines)
                const {status, etag} = todo.lines.isDeleted
                    ? dav("delete", {objectName: nameIn(each)}) || {}
                    : dav("put", {objectName: nameIn(each), data})
                sent.push(status || 204)
                if (status) break
                if (todo.lines.isDeleted) todos.delete(each)
                else todos.set(each, {data, etag: etag || todo.etag})
            }
            return {read: changed.length, sent: sent.join()}
        }
    }
}

feature("a phone that sends no tag is never refused: it reads again what is not as it sent it, and has nothing more to send", {
    when() {
        const [fin, beds, dust] = opened(...["Fin", "Beds", "Dust"].map(name => [name, one("SAM")]))
        on("SAM", () => [change(fin, done()), change(beds, done()), change(nextOf(beds), {STATUS: "IN-PROCESS"})])
        const shut = closedDate =>
            system(() => call("update#mantle.party.HouseholdProfile", {organizationPartyId: HOME, closedDate}))
        const phone = tasksOrg()
        const first = on("SAM", () => {
            phone.sync()
            // the name of a finished one, and an Undo when the next one is under way
            phone.edit(fin, {SUMMARY: "Other"})
            phone.edit(beds, open())
            const syncs = [phone.sync(), phone.sync(), phone.sync()]
            return [...syncs, ...[fin, beds].map(each => phone.todos.get(each).data === read(each).data)]
        })
        // nothing is changed in a closed household
        shut(NOON)
        const tagged = []
        const closed = on("SAM", () => {
            tagged.push(change(dust, {...done(), SUMMARY: "Other"}), task(dust).workEffortName, remove(dust, read(dust).etag))
            phone.edit(dust, {isDeleted: true})
            return [phone.sync(), phone.sync(), phone.todos.has(dust), phone.sync()]
        })
        shut(null)
        return {first, closed, tagged, left: [task(fin).workEffortName, how(beds), who(dust)]}
    },
    then({first, closed, tagged, left}) {
        first == [{read: 0, sent: "204,204"}, {read: 2, sent: ""}, {read: 0, sent: ""}, true, true]
        closed == [{read: 0, sent: "204"}, {read: 1, sent: ""}, true, {read: 0, sent: ""}]
        tagged == ["409", "Dust", "409"]
        left == ["Fin", "WeComplete,ChoDone,SAM,01-06 12:00", "SAM"]
    }
})

feature("without a tag Done and Skip count, what an old copy says beside them does not undo a change, and an edit alone counts", {
    when() {
        const [trash, vacuum, lamp] = opened(...["Trash", "Vacuum", "Lamp"].map(name => [name, one("SAM")]))
        const texts = on("SAM", () => [trash, vacuum, lamp].map(each => read(each).data))
        at(NOON + 10 * MINUTE)
        as("BOB", HOME, () => {
            for (const workEffortId of [trash, vacuum]) call(C + "move#ChoreOccurrence", {workEffortId, dueDate: "2049-01-08"})
            const rename = (workEffortId, workEffortName) =>
                call("mantle.work.TaskServices.update#Task", {workEffortId, workEffortName})
            rename(vacuum, "Vacuum the stairs")
            rename(lamp, "The lamp")
        })
        at(NOON + HOUR)
        const later = NOON + 50 * MINUTE
        const stateOf = each => [how(each), task(each).workEffortName, task(each).description, due(each)]
        return on("SAM", () => ({
            // an edit alone, after Bob's: the day that it was before is what Sam says now
            back: [put(trash, edited(texts[0], {"LAST-MODIFIED": utc(later)})), due(trash)],
            // the note is Sam's own
            done: [put(vacuum, edited(texts[1], {...done(later), DESCRIPTION: "Bag is full"})), ...stateOf(vacuum)],
            // a name from before that of Bob, and one from after it
            named: [
                put(lamp, edited(texts[2], {SUMMARY: "Light", "LAST-MODIFIED": utc(NOON + 5 * MINUTE)})),
                task(lamp).workEffortName,
                put(lamp, edited(texts[2], {SUMMARY: "Light", ...cancelled(later)})),
                ...stateOf(lamp)
            ]
        }))
    },
    then({back, done, named}) {
        back == ["204 tag", "01-06 00:00"]
        done == ["204", "WeComplete,ChoDone,SAM,01-06 12:50", "Vacuum the stairs", "Bag is full", "01-08 00:00"]
        named.slice(0, 2) == ["204", "The lamp"]
        named.slice(2) == ["204 tag", "WeCancelled,ChoSkipped,SAM,01-06 12:50", "Light", null, "01-06 00:00"]
    }
})

feature("of a chore that asks for a look a phone starts, skips and gives up, and neither finishes nor changes it", {
    when() {
        const asks = {lookRequired: "Y", lookReason: "The ladder", ...one("SAM")}
        const [gutters, lamp, windows] = opened(...["Gutters", "Lamp", "Windows"].map(name => [name, asks]))
        at(NOON + HOUR)
        return on("SAM", () => {
            const {data} = read(gutters)
            const refused = [
                change(gutters, done()),
                ...[{SUMMARY: "Other"}, {DESCRIPTION: "Other"}, {DUE: ";VALUE=DATE:20490109"}].map(lines =>
                    change(gutters, lines)
                ),
                change(gutters, {...cancelled(), SUMMARY: "Other"}),
                put(gutters, edited(data, done())),
                how(gutters),
                task(gutters).workEffortName
            ]
            const start = {STATUS: "IN-PROCESS", "PERCENT-COMPLETE": "50", "LAST-MODIFIED": utc(NOON + 10 * MINUTE)}
            const begun = [change(gutters, start), task(gutters).statusId, wall(task(gutters).actualStartDate)]
            begun.push(task(gutters).percentComplete, change(gutters, done()))
            return {
                refused,
                begun,
                skipped: [change(gutters, cancelled()), how(gutters)],
                // from an old copy, with a name that is no phone's to give
                old: [
                    put(lamp, edited(read(lamp).data, {...cancelled(), SUMMARY: "Other"})),
                    how(lamp),
                    task(lamp).workEffortName
                ],
                given: [remove(windows, read(windows).etag), who(windows)]
            }
        })
    },
    then({refused, begun, skipped, old, given}) {
        refused.slice(0, 5) == Array(5).fill("409")
        refused.slice(5) == ["204", "WeInPlanning,,,", "Gutters"]
        begun == ["204", "WeInProgress", "01-06 12:10", null, "409"]
        skipped == ["204 tag", "WeCancelled,ChoSkipped,SAM,01-06 13:00"]
        old == ["204", "WeCancelled,ChoSkipped,SAM,01-06 13:00", "Lamp"]
        given == ["204", "anyone"]
    }
})

feature("what a phone may leave out or say too much of", {
    when() {
        const [dishes, vacuum, beds, rake] = opened(...["Dishes", "Vacuum", "Beds", "Rake"].map(name => [name, one("SAM")]))
        page("CAROL", "complete#ChoreOccurrence", rake)
        const all = on("SAM", () => ({
            // no name is no change, 100 percent is no Done, and 0 is no other priority than the one it has
            named: [
                change(dishes, {SUMMARY: null, "PERCENT-COMPLETE": "100"}),
                how(dishes),
                task(dishes).percentComplete,
                task(dishes).workEffortName
            ],
            urgent: [change(dishes, {PRIORITY: "1"}), change(dishes, {PRIORITY: "0"}), Number(task(dishes).priority)],
            // what the database cannot keep is an error, and no 204
            fault: [
                put(dishes, edited(read(dishes).data, {DESCRIPTION: "a\u0000b"})),
                ec.message.hasError(),
                ec.message.clearErrors()
            ],
            // a name that is taken already, and any tag
            made: [
                put(dishes, read(dishes).data, null, {ifNoneMatch: "*"}),
                put(dishes, edited(read(dishes).data, done()), "*"),
                how(dishes)
            ],
            bare: [change(vacuum, {STATUS: null, COMPLETED: utc(NOON)}), how(vacuum)],
            // finished by somebody else, so it is not skipped after all
            others: [change(rake, cancelled()), how(rake)],
            back: [change(beds, done()), change(beds, open({SUMMARY: "Beds too", DUE: ";VALUE=DATE:20490108"})), how(beds)]
        }))
        return {...all, back: [...all.back, task(beds).workEffortName, due(beds)]}
    },
    then({named, urgent, made, fault, bare, others, back}) {
        named == ["204 tag", "WeInPlanning,,,", null, "Dishes"]
        urgent == ["204 tag", "204 tag", 1]
        made == ["412", "204 tag", "WeComplete,ChoDone,SAM,01-06 12:00"]
        fault.slice(0, 2) == ["204", true]
        bare == ["204 tag", "WeComplete,ChoDone,SAM,01-06 12:00"]
        others == ["204", "WeComplete,ChoDone,CAROL,01-06 12:00"]
        back == ["204 tag", "204 tag", "WeInPlanning,,,", "Beds too", "01-08 00:00"]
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
