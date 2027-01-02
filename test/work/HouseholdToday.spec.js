// The Today of a home (service/mantle/work/HouseholdToday.js, WorkScope.js; mr-home plan/design-core-apps.md §5): what is on it in the household,
// in HOME with none and in a business's request, the fields of an item, what the person may do with it, the household's calendar, and the
// items of sources; the badge counts what the page lists. It is Wednesday 10 June 2026, 2 pm in Chicago. Bob is in Jones Household and at Bob
// Jones Consulting, Carol, in Tokyo, where it is the 11th already, in the household alone, Sam a child of it and Dan a guest. Eve is in both as
// Bob is, and has what is kept from a home's day.
// Run: ./moq test mr-mantle --spec HouseholdToday
const prefix = "HTD"
const HOME = prefix + "_HOME",
    OTHER = prefix + "_HOME2",
    BUSINESS = prefix + "_BUS"
const {id, system, make, organization, person, member, as, grant} = ec.resource
    .script("component://mr-mantle/test/party/HouseholdFixture.js")
    .fixture({prefix, artifact: "mantle.spec.HouseholdToday", call, login})
const WORK = "mantle.work.effort.WorkEffort",
    TODAY = "mantle.work.WorkEffortServices.get#UserTodayItems",
    CHORE = prefix + "_WEP_CHORE"
const [FAMILY, TEAM, OWN] = ["CAL_FAMILY", "CAL_TEAM", "CAL_BOB"].map(id)
const midnight = Date.UTC(2026, 5, 10, 5)
const at = hours => new Date(midnight + hours * 3600000)
const day = 24
const nameOf = key =>
    String(key || "")
        .replace(/^.*:/, "")
        .substring(prefix.length + 1)
const sorted = list => Array.from(list).sort().join()

function task(key, ownerPartyId, people, more = {}) {
    make(WORK, {
        workEffortId: id(key),
        workEffortTypeEnumId: "WetTask",
        workEffortName: key,
        ownerPartyId,
        statusId: "WeInPlanning",
        ...more
    })
    for (const name of people) on(key, name)
}
function event(key, ownerName, calendarIds, people, more = {}) {
    make(WORK, {
        workEffortId: id(key),
        workEffortTypeEnumId: "WetEvent",
        workEffortName: key,
        ownerPartyId: id(ownerName),
        statusId: "WeInPlanning",
        ...more
    })
    for (const calendarId of calendarIds) make("mantle.work.calendar.CalendarWorkEffort", {calendarId, workEffortId: id(key)})
    for (const name of people) on(key, name)
}
const on = (key, name, roleTypeId = "Assignee", more = {}) =>
    make(WORK + "Party", {workEffortId: id(key), partyId: id(name), roleTypeId, statusId: "WeptAssigned", fromDate: 0, ...more})
const linked = (key, recordEntityName, recordId) => make(WORK + "Record", {workEffortId: id(key), recordEntityName, recordId})
const due = hours => ({estimatedCompletionDate: at(hours)})
const planned = hours => ({estimatedStartDate: at(hours)})
const from = (start, end) => ({...planned(start), ...due(end)})

const read = parameters =>
    ec.service
        .sync()
        .name(TODAY)
        .parameters(parameters || {})
        .call()
const itemsOf = out => Array.from(out.groupList || []).flatMap(group => Array.from(group.items))
const itemOf = (out, key) => itemsOf(out).find(item => nameOf(item.itemKey) === key)
const groupOf = (out, key) =>
    sorted(Array.from(out.groupList.find(group => group.key === key).items, item => nameOf(item.itemKey)))
// A person's day, by its groups in a home, and whether the badge counts what the page lists as from earlier and today
function shown(name, household) {
    return as(name, household, () => {
        const out = read()
        const names = list => sorted(Array.from(list, item => nameOf(item.itemKey || ":" + item.workEffortId)))
        const {counts} = ec.service.sync().name("mantle.party.PartyServices.get#ShellCounts").disableAuthz().call()
        const now = [...out.overdue, ...out.dueToday]
        const late = Array.from(out.overdue).filter(item => !household || item.isLate)
        return {
            out,
            earlier: names(out.overdue),
            today: names(out.dueToday),
            later: names(out.laterToday),
            anyone: out.groupList ? groupOf(out, "anyone") : null,
            badge: counts.today === now.length && counts.overdue === late.length,
            failed: Array.from(out.failedSources).length
        }
    })
}
const actions = item => Array.from(item.actions, action => action.key).join()

spec({
    setupSpec() {
        login("john.doe")
        ec.user.setEffectiveTime(midnight + 14 * 3600000)
        system(() => {
            organization(HOME, "Jones Household", true)
            organization(OTHER, "Smith Household", true)
            organization(BUSINESS, "Bob Jones Consulting", false)
            make("moqui.security.UserGroup", {userGroupId: prefix + "_USERS", description: "Household Today users"})
            grant(prefix, prefix + "_USERS", ["MANTLE_USER_ORG", "MANTLE_PRIVATE_CONTACT"])
            for (const name of ["BOB", "EVE"]) person(name, BUSINESS, [BUSINESS, HOME])
            for (const name of ["CAROL", "SAM"]) person(name, HOME, [HOME])
            person("DAN", "_NA_", [])
            person("FINN", OTHER, [OTHER])
            for (const name of ["BOB", "EVE", "CAROL", "SAM", "DAN", "FINN"])
                call("update#moqui.security.UserAccount", {
                    userId: id(name),
                    timeZone: name === "CAROL" ? "Asia/Tokyo" : "America/Chicago"
                })
            for (const name of ["BOB", "EVE", "CAROL"]) member(name, HOME, "HmkMember")
            member("SAM", HOME, "HmkChild")
            member("DAN", HOME, "HmkGuest")
            member("FINN", OTHER, "HmkMember")
            // a purpose that an app has a source for
            make("moqui.basic.Enumeration", {enumId: CHORE, enumTypeId: "WorkEffortPurpose", description: "Chore of the spec"})
            make("moqui.basic.EnumGroupMember", {enumGroupEnumId: "EngTaskOwnService", enumId: CHORE})

            task("LATE", HOME, ["BOB"], due(-1))
            task("PLANNED", HOME, ["BOB"], planned(-day))
            task("AHEAD", HOME, ["BOB"], from(-day, 2 * day))
            // 5 am in Chicago is 7 pm of the day before today in Tokyo
            task("DUE", HOME, ["BOB", "CAROL"], due(5))
            task("UNDER", HOME, ["BOB"], {...due(20), parentWorkEffortId: id("DUE")})
            task("BEGUN", HOME, ["SAM"], {...due(20), statusId: "WeInProgress"})
            task("GUESTS", HOME, ["DAN"], due(20))
            task("FREE", HOME, [], due(20))
            task("FREELATE", HOME, [], due(-day))
            task("UNDATED", HOME, [])
            task("CHORE", HOME, [], {...due(20), purposeEnumId: CHORE})
            task("OWNCHORE", id("BOB"), ["BOB"], {...due(20), purposeEnumId: CHORE})
            // Bob follows a task of Sam's
            on("BEGUN", "BOB", "Watcher")
            task("CAROLS", HOME, ["CAROL"], due(30))
            task("OWN", id("BOB"), ["BOB"], due(20))
            task("WORK", BUSINESS, ["BOB"], due(20))
            task("FINNS", OTHER, [], due(20))

            for (const [calendarId, ownerPartyId, readers] of [
                [FAMILY, HOME, ["BOB", "CAROL", "SAM"]],
                [TEAM, BUSINESS, ["BOB"]],
                [OWN, id("BOB"), []]
            ]) {
                make("mantle.work.calendar.Calendar", {
                    calendarId,
                    calendarName: calendarId,
                    calendarKindEnumId: "CalkShared",
                    ownerPartyId,
                    isDefault: "N"
                })
                for (const name of readers)
                    make("mantle.work.calendar.CalendarShare", {
                        calendarId,
                        userId: id(name),
                        permissionEnumId: name === "SAM" ? "CalpEdit" : "CalpView",
                        fromDate: 0
                    })
            }
            // Wednesdays at 4 pm since January, nobody on it
            event("SOCCER", "CAROL", [FAMILY], [], from(17 - 154 * day, 18 - 154 * day))
            make(WORK + "Recurrence", {workEffortId: id("SOCCER"), rrule: "FREQ=WEEKLY;BYDAY=WE", timeZone: "America/Chicago"})
            event("DINNER", "CAROL", [FAMILY], ["BOB"], {...from(19, 20), location: "Kitchen"})
            event("VISIT", "CAROL", [FAMILY], ["DAN"], from(13, 16))
            event("ENDED", "CAROL", [FAMILY], [], from(8, 9))
            event("SURPRISE", "CAROL", [FAMILY], ["CAROL"], {
                ...from(21, 22),
                location: "Bakery",
                visibilityEnumId: "WevRestricted"
            })
            event("MEETING", "BOB", [TEAM], ["BOB"], from(15, 16))
            event("SHARED", "BOB", [OWN, FAMILY], ["BOB"], from(16, 17))
            // of the business, with the family invited to see it: not the household's
            event("PARADE", "BOB", [], ["BOB"], from(18, 19))
            make("mantle.work.calendar.CalendarWorkEffort", {calendarId: FAMILY, workEffortId: id("PARADE"), viewOnly: "Y"})
            event("DENTIST", "BOB", [], ["BOB"], from(15, 16))

            const eve = id("EVE")
            // private tasks of Eve's: one as it is made, one she gave away, an item of a project of hers
            task("MINE", eve, [], due(20))
            task("GIVEN", eve, ["BUS"], due(20))
            make(WORK, {
                workEffortId: id("PROJECT"),
                workEffortTypeEnumId: "WetProject",
                workEffortName: "PROJECT",
                ownerPartyId: eve,
                statusId: "WeInProgress"
            })
            task("ITEM", eve, [], {...due(20), rootWorkEffortId: id("PROJECT")})
            // of a confidential case, of a confidential issue, and events of the business
            task("CASED", eve, ["EVE"], due(20))
            make("mantle.request.Request", {
                requestId: id("CASE"),
                requestName: "Confidential case",
                requestTypeEnumId: "RqtHrCase",
                statusId: "ReqSubmitted"
            })
            make("mantle.request.RequestWorkEffort", {requestId: id("CASE"), workEffortId: id("CASED")})
            make(WORK, {workEffortId: id("HOLES"), workEffortTypeEnumId: "WetProject", workEffortName: "HOLES", statusId: "WeInProgress"})
            task("ISSUE", eve, ["EVE"], {...due(20), rootWorkEffortId: id("HOLES")})
            make("moqui.resource.GitRepository", {repositoryId: id("REPO"), repositoryName: "htd-repo"})
            make("mantle.smithy.SmithyRepository", {repositoryId: id("REPO"), confidentialWorkEffortId: id("HOLES")})
            make("mantle.smithy.SmithyIssue", {
                repositoryId: id("REPO"),
                issueNumber: 1,
                workEffortId: id("ISSUE"),
                confidential: "Y"
            })
            event("OFFSITE", "BUS", [], ["EVE"], from(15, 16))
            event("TRAINING", "EVE", [], ["EVE"], {...from(16, 17), purposeEnumId: "WepTraining"})
            make("mantle.humanres.ability.TrainingSession", {workEffortId: id("TRAINING"), organizationPartyId: BUSINESS})
            // snoozed until tomorrow, and one that waits for another
            const snoozed = {snoozedThruDate: at(33)}
            task("SNOOZED", HOME, [], due(20))
            on("SNOOZED", "EVE", "Assignee", snoozed)
            event("NAP", "EVE", [], [], from(17, 18))
            on("NAP", "EVE", "Assignee", snoozed)
            task("BLOCKED", HOME, ["EVE"], due(20))
            make(WORK + "Assoc", {
                workEffortId: id("BLOCKED"),
                toWorkEffortId: id("UNDATED"),
                workEffortAssocTypeEnumId: "WeatDependsOn",
                fromDate: 0
            })
            // linked to records of the business, of the household and of Eve's own
            for (const key of ["ORDER", "OFFICE", "MANUAL", "NOTE", "PLAN"]) task(key, eve, ["EVE"], due(20))
            task("CALLSAM", HOME, ["EVE"], due(20))
            make("mantle.order.OrderHeader", {orderId: id("ORDER"), orderName: "Paper", statusId: "OrderOpen", entryDate: at(0)})
            make("mantle.order.OrderPart", {orderId: id("ORDER"), orderPartSeqId: "01", vendorPartyId: BUSINESS})
            linked("ORDER", "mantle.order.OrderHeader", id("ORDER"))
            make("mantle.facility.Facility", {facilityId: id("OFFICE"), facilityName: "Office", ownerPartyId: BUSINESS})
            linked("OFFICE", "mantle.facility.Facility", id("OFFICE"))
            linked("CALLSAM", "mantle.party.Party", id("SAM"))
            // pages: of a space open to all, of her notes, and one there that is for others
            for (const wikiSpaceId of [id("SPACE"), "NOTES_" + eve])
                make("moqui.resource.wiki.WikiSpace", {wikiSpaceId, restrictView: "N"})
            for (const [key, wikiSpaceId, restrictView] of [
                ["MANUAL", id("SPACE"), "N"],
                ["NOTE", "NOTES_" + eve, "N"],
                ["PLAN", "NOTES_" + eve, "Y"]
            ]) {
                make("moqui.resource.wiki.WikiPage", {wikiPageId: id(key), wikiSpaceId, pagePath: key, restrictView})
                make(WORK.replace("WorkEffort", "WikiPageWorkEffort"), {wikiPageId: id(key), workEffortId: id(key)})
            }
        })
    },
    cleanupSpec() {
        // whatever runs after has no purpose of this spec
        system(() => {
            call("delete#moqui.basic.EnumGroupMember", {enumGroupEnumId: "EngTaskOwnService", enumId: CHORE})
        })
    },
    cleanup() {
        ec.message.clearErrors()
    }
})

feature("a person's day in the household, in their business, in HOME with none and in another household, the badge as the page", {
    when: () => ({
        home: shown("BOB", HOME),
        business: shown("BOB", undefined),
        nowhere: shown("BOB", null),
        other: shown("FINN", OTHER)
    }),
    then({home, business, nowhere, other}) {
        home.earlier == "AHEAD,LATE,PLANNED"
        home.today == "DUE,OWN,UNDER,VISIT"
        home.later == "DENTIST,DINNER,PARADE,SHARED,SOCCER,SURPRISE"
        home.anyone == "FREE,FREELATE"
        business.earlier == ""
        business.today == "OWN,WORK"
        business.later == "DENTIST,MEETING,PARADE,SHARED"
        business.anyone == null
        nowhere.today == "OWN"
        nowhere.later == "DENTIST,PARADE,SHARED"
        nowhere.anyone == ""
        other.today == ""
        other.anyone == "FINNS"
        ;[home, business, nowhere, other].every(({badge, failed}) => badge && failed === 0)
    }
})

feature("a child has the day of a member, a guest what names them, and each the days of their own time zone", {
    when: () => ({sam: shown("SAM", HOME), dan: shown("DAN", HOME), carol: shown("CAROL", HOME)}),
    then({sam, dan, carol}) {
        sam.today == "BEGUN,VISIT"
        sam.anyone == "FREE,FREELATE"
        sam.later == "DINNER,PARADE,SHARED,SOCCER,SURPRISE"
        dan.today == "GUESTS,VISIT"
        dan.later == ""
        dan.anyone == ""
        // the 11th in Tokyo: what was due on the 10th is late there, and the evening of Chicago is today's
        carol.earlier == "DUE"
        itemOf(carol.out, "DUE").isLate == true
        carol.today == "CAROLS,VISIT"
        carol.later == "DINNER,PARADE,SHARED,SOCCER,SURPRISE"
        ;[sam, dan, carol].every(({badge, failed}) => badge && failed === 0)
    }
})

feature("what a person has no part in they put off for themself alone, and nobody puts off what is not on their day", {
    when() {
        const snooze = (name, key, more = {}) =>
            as(name, HOME, () => {
                try {
                    ec.service
                        .sync()
                        .name("mantle.work.WorkEffortServices.snooze#UserTodayItem")
                        .parameters({workEffortId: id(key), ...more})
                        .call()
                    return ec.message.hasError()
                } finally {
                    ec.message.clearErrors()
                }
            })
        const refused = [
            snooze("EVE", "MINE"),
            snooze("SAM", "SOCCER"),
            snooze("SAM", "FREE"),
            snooze("BOB", "MINE"),
            snooze("SAM", "OWN")
        ].join()
        const off = {eve: shown("EVE", HOME), sam: shown("SAM", HOME), carol: shown("CAROL", HOME)}
        // given to him since, and followed by her before she put it off
        system(() => {
            on("FREE", "SAM")
            on("FREELATE", "CAROL", "Watcher")
        })
        const refusedAfter = snooze("CAROL", "FREELATE")
        const since = {sam: shown("SAM", HOME), carol: shown("CAROL", HOME)}
        system(() => {
            for (const [key, name] of [
                ["FREE", "SAM"],
                ["FREELATE", "CAROL"]
            ])
                ec.entity
                    .find(WORK + "Party")
                    .condition({workEffortId: id(key), partyId: id(name)})
                    .deleteAll()
        })
        for (const [name, key] of [
            ["EVE", "MINE"],
            ["SAM", "SOCCER"],
            ["SAM", "FREE"]
        ])
            snooze(name, key, {unsnooze: true})
        return {refused, off, refusedAfter, since, back: {eve: shown("EVE", HOME), sam: shown("SAM", HOME)}}
    },
    then({refused, off, refusedAfter, since, back}) {
        refused == "false,false,false,true,true"
        // what he put off while it was anybody's is on his day once he has it to do
        since.sam.today.split(",").includes("FREE") == true
        since.sam.badge == true
        refusedAfter == false
        off.carol.anyone == "FREE,FREELATE"
        since.carol.anyone == ""
        off.eve.today.includes("MINE") == false
        off.sam.later == "DINNER,PARADE,SHARED,SURPRISE"
        off.sam.anyone == "FREELATE"
        off.carol.later.includes("SOCCER") == true
        Object.keys(off)
            .filter(key => !off[key].badge)
            .join() == ""
        back.eve.today.includes("MINE") == true
        back.sam.later == "DINNER,PARADE,SHARED,SOCCER,SURPRISE"
        back.sam.anyone == "FREE,FREELATE"
    }
})

feature("the household's day has what others have, late to nobody else, and none of it for a guest", {
    when() {
        const all = name => as(name, HOME, () => read({wholeHousehold: true}))
        const keys = out =>
            sorted(
                itemsOf(out)
                    .filter(item => item.inHousehold && item.kind === "task")
                    .map(item => nameOf(item.itemKey))
            )
        const [sam, dan] = [all("SAM"), all("DAN")]
        return {
            sam: keys(sam),
            dan: keys(dan),
            late: itemOf(sam, "LATE").isLate,
            own: itemsOf(all("BOB")).find(item => nameOf(item.itemKey) === "OWN").inHousehold
        }
    },
    then({sam, dan, late, own}) {
        ;["LATE", "DUE", "GUESTS", "FREE", "BEGUN"].every(key => sam.split(",").includes(key)) == true
        sam.split(",").some(key => ["OWN", "MINE", "WORK"].includes(key)) == false
        dan == "GUESTS"
        late == false
        own == false
    }
})

feature("the badge of who owns a private task that nobody is on is told of it, and nobody's of a household's free one", {
    when() {
        const told = (key, eecaOperation, values = {}) =>
            system(() =>
                Array.from(
                    call("mantle.party.PartyServices.handle#ShellCountsChange", {
                        entityName: WORK,
                        eecaOperation,
                        workEffortId: id(key),
                        ...values
                    }).publishedUserIds || []
                ).join()
            )
        const done = {newValues: {statusId: "WeComplete"}, oldValues: {statusId: "WeInPlanning"}}
        return {
            made: told("MINE", "create"),
            done: told("MINE", "update", done),
            given: told("GIVEN", "update", done),
            free: told("FREE", "update", done)
        }
    },
    then({made, done, given, free}) {
        made == id("EVE")
        done == id("EVE")
        given.includes(id("EVE")) == false
        free == ""
    }
})

feature("an item of a business's day has the fields it had, and one of a home's what its page needs besides", {
    when() {
        const {business, home} = {business: shown("BOB", undefined).out, home: shown("BOB", HOME).out}
        return {
            business,
            home,
            meeting: business.laterToday.find(item => nameOf(":" + item.workEffortId) === "MEETING"),
            of: key => itemOf(home, key)
        }
    },
    then({business, home, meeting, of}) {
        Object.keys(meeting).sort().join() ==
            "allDay,assignees,canUpdate,dueDate,endDate,hasCallLink,kind,priority,record,source,startDate,statusId,title,workEffortId"
        business.groupList == null
        home.sourceGroups.length == 0
        home.groupList.map(group => group.label).join() == "From earlier,Today,Later today,Also yours,Anyone can do these"
        of("LATE").itemKey == WORK + ":" + id("LATE")
        of("LATE").appKey == "Commons"
        // only what is past its due date is late
        ;["LATE", "PLANNED", "AHEAD", "DUE", "FREELATE"].filter(key => of(key).isLate).join() == "LATE,FREELATE"
        of("PLANNED").dueDate == null
        of("LATE").stateText == "To do"
        of("LATE").state == "toDo"
        of("SOCCER").state == null
        sorted(of("DUE").forPartyIds) == [id("BOB"), id("CAROL")].join()
        of("DUE")
            .assignees.map(person => person.partyId)
            .join() == id("CAROL")
        of("FREE").forPartyIds.length == 0
        of("SOCCER").forPartyIds.length == 0
        of("DINNER").forPartyIds.join() == id("BOB")
        of("UNDER").note == "DUE"
        of("DINNER").note == "Kitchen"
        of("SOCCER").instanceStart.startsWith("2026-06-10T16:00") == true
        // no mark means that nobody else sees it
        ;["LATE", "FREE", "OWN", "DENTIST", "SHARED", "SOCCER"].filter(key => !of(key).othersSee).join() == "OWN,DENTIST"
    }
})

feature(
    "a private event of another member is as the calendar's rule has it: Busy to who reads the calendar, itself to who edits it",
    {
        when: () => ({bob: itemOf(shown("BOB", HOME).out, "SURPRISE"), sam: itemOf(shown("SAM", HOME).out, "SURPRISE")}),
        then({bob, sam}) {
            bob.title == "Busy"
            bob.workEffortId == null
            ;[bob.note, bob.statusId, bob.record].every(value => value == null)
            bob.forPartyIds.length == 0
            sam.title == "SURPRISE"
        }
    }
)

feature("a household's calendar that a person turned off is not on their day, but for what they are on", {
    when() {
        const hide = ids => as("BOB", HOME, () => ec.user.setPreference("CALENDAR_HIDDEN", ids))
        hide(FAMILY)
        const off = shown("BOB", HOME)
        hide("")
        return {off, on: shown("BOB", HOME).later}
    },
    then({off, on}) {
        off.later == "DENTIST,DINNER,PARADE,SHARED"
        off.today == "DUE,OWN,UNDER"
        off.badge == true
        on == "DENTIST,DINNER,PARADE,SHARED,SOCCER,SURPRISE"
    }
})

feature("of the events marked for all users a home has those of nobody, as the holidays, and not one that somebody marked so at work", {
    when() {
        const [allUsers, start] = [{visibilityEnumId: "WevAllUsers"}, 40 * day]
        system(() => {
            event("HOLIDAY", "EVE", [], [], {...from(start, start + 1), ...allUsers, ownerPartyId: null})
            event("STANDUP", "EVE", [TEAM], [], {...from(start + 1, start + 2), ...allUsers})
        })
        const seenBy = (name, household) =>
            as(name, household, () => {
                const both = ["HOLIDAY", "STANDUP"].map(id)
                const {eventList} = ec.service
                    .sync()
                    .name("mantle.work.EventServices.get#FullCalendarData")
                    .parameters({start: at(start - 1), end: at(start + 3), partyIdList: [id(name)], includeAllUsers: true})
                    .call()
                const may = workEffortId =>
                    ec.service
                        .sync()
                        .name("mantle.work.EventServices.check#EventAccess")
                        .parameters({workEffortId, permission: "none"})
                        .call().canView
                const found = ec.entity.find(WORK).condition("workEffortId", "in", both).list()
                return [Array.from(eventList || []), Array.from(found), both.filter(may).map(workEffortId => ({workEffortId}))]
                    .map(list => sorted(list.map(row => row.workEffortId.substring(prefix.length + 1))))
                    .join(" / ")
            })
        return {
            home: ["CAROL", "SAM"].map(name => seenBy(name, HOME)),
            // who reads the calendar of work it is in may open it wherever they are; it is not listed at home
            reader: seenBy("BOB", HOME),
            owner: seenBy("EVE", HOME),
            business: seenBy("BOB", undefined)
        }
    },
    then({home, reader, owner, business}) {
        home.join("; ") == "HOLIDAY / HOLIDAY / HOLIDAY; HOLIDAY / HOLIDAY / HOLIDAY"
        reader == "HOLIDAY / HOLIDAY / HOLIDAY,STANDUP"
        owner.endsWith("HOLIDAY,STANDUP") == true
        business == "HOLIDAY,STANDUP / HOLIDAY,STANDUP / HOLIDAY,STANDUP"
    }
})

feature(
    "a private task that names nobody is its owner's to do; what a business or an app keeps, a snooze and other work hold in a home",
    {
        when: () => ({home: shown("EVE", HOME), nowhere: shown("EVE", null), business: shown("EVE", undefined)}),
        then({home, nowhere, business}) {
            home.today == "BLOCKED,CALLSAM,MANUAL,MINE,NOTE,OFFICE,ORDER,PLAN"
            home.later == ""
            nowhere.today == "MANUAL,MINE,NOTE,OFFICE,ORDER,PLAN"
            itemOf(home.out, "MINE").forPartyIds.join() == id("EVE")
            itemOf(home.out, "MINE").othersSee == false
            actions(itemOf(home.out, "MINE")) == "done,start"
            // not to be done before the task it waits for
            actions(itemOf(home.out, "BLOCKED")) == "start"
            // a business's is of whom a task names, and has the events of the business
            business.today == "CASED,MANUAL,NOTE,OFFICE,ORDER,PLAN"
            business.later == "OFFSITE,TRAINING"
            ;[home, nowhere].every(({badge, failed}) => badge && failed === 0)
        }
    }
)

feature("a home's item names the record it is linked to when that is of the home or of the person, by its name alone", {
    when() {
        const [home, business] = [shown("EVE", HOME).out, shown("EVE", undefined).out]
        return {
            named: key => itemOf(home, key).record?.recordName ?? null,
            order: business.dueToday.find(item => nameOf(":" + item.workEffortId) === "ORDER").record.recordName
        }
    },
    then({named, order}) {
        named("CALLSAM") == "SAM Household mode"
        named("NOTE") == "NOTE"
        ;["ORDER", "OFFICE", "MANUAL", "PLAN"].filter(named).join() == ""
        order.startsWith("Order " + id("ORDER"))
    }
})

feature("an item offers what the person may do now, and each of it is done by its service", {
    when() {
        const T = "mantle.work.TaskServices."
        const doing = (name, service, parameters) =>
            as(name, HOME, () => {
                ec.service.sync().name(service).parameters(parameters).call()
                return ec.message.hasError() ? ec.message.getErrorsString() : ""
            })
        const offered = name => {
            const {out} = shown(name, HOME)
            return key => actions(itemOf(out, key))
        }
        const [bob, sam, dan] = ["BOB", "SAM", "DAN"].map(offered)
        const first = {
            held: bob("DUE"),
            under: bob("UNDER"),
            own: bob("OWN"),
            free: bob("FREE"),
            begun: sam("BEGUN"),
            guest: dan("GUESTS"),
            event: bob("DINNER")
        }
        const workEffortId = id("FREE")
        const errors = [
            doing("SAM", "mantle.work.WorkEffortServices.add#WorkEffortParty", {
                workEffortId,
                partyId: id("SAM"),
                roleTypeId: "Assignee"
            })
        ]
        const taken = shown("SAM", HOME)
        const others = shown("BOB", HOME).anyone
        errors.push(doing("SAM", T + "set#TaskStatus", {workEffortId, statusId: "WeInProgress"}))
        const working = itemOf(shown("SAM", HOME).out, "FREE")
        errors.push(doing("SAM", T + "set#TaskStatus", {workEffortId, statusId: "WeComplete"}))
        errors.push(doing("DAN", T + "set#TaskStatus", {workEffortId: id("GUESTS"), statusId: "WeComplete"}))
        errors.push(doing("BOB", T + "set#TaskStatus", {workEffortId: id("OWN"), statusId: "WeComplete"}))
        errors.push(doing("BOB", T + "set#TaskStatus", {workEffortId: id("UNDER"), statusId: "WeComplete"}))
        return {first, errors, taken: taken.today, others, working, done: shown("SAM", HOME).today, free: offered("BOB")("DUE")}
    },
    then({first, errors, taken, others, working, done, free}) {
        // not to be done before the task under it
        first.held == "start"
        first.under == "done,start"
        first.own == "done,start"
        first.free == "take,done"
        first.begun == "done"
        first.guest == "done,start"
        first.event == ""
        errors.join("") == ""
        taken == "BEGUN,FREE,VISIT"
        others == "FREELATE"
        working.state == "working"
        actions(working) == "done"
        done == "BEGUN,VISIT"
        free == "done,start"
    }
})

feature("a source is given the household, its version of a thing takes the place of Mantle's, and one that fails is named", {
    when() {
        const service = name => "mantle.todaytest.TodayTestServices.get#" + name
        const sourceServiceNames = [
            {service: service("ChoreItems"), label: "Chores", appKey: "Chores"},
            {service: service("MealItems"), label: "Meals", appKey: "Meals"},
            {service: service("Nothing"), label: "Broken"},
            {service: service("NullAction"), label: "Null"},
            {service: service("OddLists"), label: "Odd"}
        ]
        const out = as("BOB", HOME, () => read({sourceServiceNames}))
        const at = as("BOB", undefined, () => read({sourceServiceNames: sourceServiceNames.slice(0, 1)}))
        const of = key => itemsOf(out).filter(item => item.itemKey === key)
        return {
            out,
            at,
            chore: of("spec.Chore:1")[0],
            meals: of("spec.Meal:1"),
            lessons: of("spec.Lesson:1"),
            odd: [1, 2].flatMap(number => of("spec.Odd:" + number)),
            tasks: of(WORK + ":" + id("DUE"))
        }
    },
    then({out, at, chore, meals, lessons, odd, tasks}) {
        chore.title == "Feed the cat for " + HOME
        chore.appKey == "Chores"
        chore.source == "Chores"
        actions(chore) == "a,b,c"
        // what the contract names, and nothing else that a source says of an action or of a person
        Object.keys(chore.actions[0]).sort().join() ==
            "anyoneText,isButton,isTextOptional,key,label,mayWait,needsPerson,needsText,personList,revision,textLabel,url"
        chore.actions.map(action => action.needsPerson).join() == "true,false,false"
        JSON.stringify(chore.actions[0].personList) == '[{"partyId":"ONE","name":"One"}]'
        // the app's own version, not another source's word of it
        meals.map(item => item.title).join() == "Dinner"
        // two occurrences of one event, each once
        lessons.map(item => item.title).join() == "Lesson 09:00,Lesson 14:00"
        tasks.map(item => item.title).join() == "Water the plants as a chore"
        out.dueToday.some(item => item.workEffortId === id("DUE")) == false
        out.failedSources.map(failure => failure.label).join() == "Broken,Null"
        // a list that is none is left out, and what does not belong in one
        odd.map(item => item.title).join() == "Odd people,Odd words"
        JSON.stringify(odd.map(item => item.detailList)) == '[[],["One flake"]]'
        JSON.stringify(odd.map(item => item.actions.map(action => action.personList.map(person => person.name)))) ==
            '[[["One"],[]],[]]'
        // a business's is asked and answered as before
        at.sourceGroups[0].items[0].title == "Feed the cat for null"
        at.sourceGroups[0].label == "Chores"
    }
})
