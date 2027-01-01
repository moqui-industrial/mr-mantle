// The chores that a person has to do today as a number (service/mantle/work/ChoreFinds.js count#MyDueChores): that it is what find#MyChores has as theirs and due, what
// one puts off for oneself (WorkEffortServices.xml snooze#UserTodayItem), and whom a change of a chore sends new counts (entity/ShellCounts.eecas.xml). Bob arranges the
// chores of Jones Household, Carol and Sam (a child) do them, Dan is a guest, and Finn is of another household. It is Wednesday, January 6, 2049, noon in Chicago.
// Run: ./moq test mr-mantle --spec ChoreCounts
const prefix = "CHN"
const [HOME, OTHER] = [prefix + "_HOME", prefix + "_HOME2"]
const {id, system, make, organization, person, member, allow, as, grant} = ec.resource
    .script("component://mr-mantle/test/party/HouseholdFixture.js")
    .fixture({prefix, artifact: "mantle.spec.ChoreCounts", call, login})
const C = "mantle.work.ChoreServices."
const SNOOZE = "mantle.work.WorkEffortServices.snooze#UserTodayItem"
const [WORK, PARTY, HELP] = ["", "Party", ""].map(
    (end, at) => "mantle.work.effort.Work" + (at === 2 ? "HelpRequest" : "Effort" + end)
)
const TIME = "mantle.work.chore.ChoreOccurrence"
const DAY = 86400000
const NOON = Date.UTC(2049, 0, 6, 18)
const at = millis => ec.user.setEffectiveTime(millis)
const rows = (entity, conditions) =>
    Array.from(ec.entity.find(entity).condition(conditions).useCache(false).disableAuthz().list())
const codeOf = error => String(error || "").replace(/^(?:Error: )*([A-Z_]+): [^]*$/, "$1")
const run = (service, parameters = {}) => {
    try {
        const out = ec.service.sync().name(service).parameters(parameters).call() || {}
        return ec.message.hasError() ? {error: codeOf(ec.message.getErrorsString().trim())} : out
    } catch (error) {
        return {error: codeOf(error.message)}
    } finally {
        ec.message.clearErrors()
    }
}
const doing = (name, service, parameters, household = HOME) => as(name, household, () => run(service, parameters))
const daily = {scheduleEnumId: "ChsDays", rrule: "FREQ=DAILY"}
const anyone = {assignmentEnumId: "ChaAnyone"}
const isFor = name => ({partyIdList: [id(name)]})
const open = {}
function add(choreName, more, name = "BOB", household = HOME) {
    const {error, choreId} = run(C + "store#Chore", {choreName, ...more})
    if (error) throw new Error(choreName + " " + error)
    open[choreName] = rows(TIME, {choreId, outcomeEnumId: null})[0].workEffortId
}
// "due,late" of the number, and of what the list has as theirs and due and neither put off nor waiting for a look
const both = (name, household = HOME) =>
    as(name, household, () => {
        const {dueCount, lateCount, error} = run(C + "count#MyDueChores")
        const mine = Array.from(run(C + "find#MyChores", {daysAhead: 0}).occurrenceList || [])
        const due = mine.filter(({section, isPutOff, isReady}) => section === "todo" && !isPutOff && !isReady)
        return error || [dueCount + "," + lateCount, due.length + "," + due.filter(({isLate}) => isLate).length].join(" is ")
    })
const pushTo = (entityName, workEffortId, change = {}) =>
    Array.from(
        run("mantle.party.PartyServices.handle#ShellCountsChange", {entityName, eecaOperation: "update", workEffortId, ...change})
            .publishedUserIds || []
    )
        .sort()
        .join()
        .replaceAll(prefix + "_", "")

spec({
    setupSpec() {
        at(NOON)
        system(() => {
            organization(HOME, "Jones Household", true)
            organization(OTHER, "Smith Household", true)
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
            person("BOB", HOME, [HOME, OTHER])
            for (const name of ["CAROL", "SAM"]) person(name, HOME, [HOME])
            person("DAN", "_NA_", [])
            person("FINN", OTHER, [OTHER])
            for (const name of ["BOB", "CAROL"]) member(name, HOME, "HmkMember")
            member("SAM", HOME, "HmkChild")
            member("DAN", HOME, "HmkGuest")
            for (const name of ["BOB", "FINN"]) member(name, OTHER, "HmkMember")
            for (const permission of ["CHORE_VIEW", "CHORE_DO"]) {
                for (const name of ["BOB", "CAROL", "SAM"]) allow(name, HOME, permission)
                for (const name of ["BOB", "FINN"]) allow(name, OTHER, permission)
            }
            for (const household of [HOME, OTHER]) allow("BOB", household, "CHORE_EDIT")
            allow("BOB", HOME, "CHORE_ACCEPT")
            make("moqui.security.UserGroupMember", {userGroupId: prefix + "_USERS", userId: ec.user.userId, fromDate: 0})
        })
        // since Sunday, which is late by today
        at(NOON - 3 * DAY)
        as("BOB", HOME, () => add("Bins", {...daily, ...isFor("CAROL")}))
        at(NOON)
        as("BOB", HOME, () => {
            add("Dishes", {...daily, ...isFor("CAROL")})
            add("Porch", {...daily, ...anyone})
            add("Attic", {scheduleEnumId: "ChsWhenever", ...isFor("CAROL")})
            add("Gutters", {...daily, ...isFor("SAM"), lookRequired: true, lookReason: "An adult checks the ladder"})
        })
        // two have the dishes, as Sam helps
        const help = {workEffortId: open.Dishes, helpKindEnumId: "WhkHelp", askedPartyId: id("SAM")}
        const {workHelpRequestId} = doing("CAROL", C + "ask#ChoreQuestion", help)
        doing("SAM", C + "answer#ChoreQuestion", {workHelpRequestId, isAgreed: true})
        as("BOB", OTHER, () => add("Fence", {...daily, ...isFor("BOB")}))
    },
    setup() {
        at(NOON)
    },
    cleanup() {
        ec.message.clearErrors()
        at(null)
    }
})

feature("the number is what the list has: the person's own that are due, each once, in the household in use", {
    when() {
        const first = ["CAROL", "SAM", "BOB"].map(name => both(name))
        const others = [both("BOB", OTHER), both("FINN", OTHER), doing("DAN", C + "count#MyDueChores").dueCount]
        // moved to tomorrow, it is of no day until then
        const moved = [
            doing("CAROL", C + "move#ChoreOccurrence", {workEffortId: open.Bins, dueDate: "2049-01-07"}).error,
            both("CAROL")
        ]
        doing("CAROL", C + "move#ChoreOccurrence", {workEffortId: open.Bins})
        const taken = [doing("BOB", C + "take#ChoreOccurrence", {workEffortId: open.Porch}).isChanged, both("BOB")]
        doing("BOB", C + "release#ChoreOccurrence", {workEffortId: open.Porch})
        return {first, others, moved, taken}
    },
    then({first, others, moved, taken}) {
        first.join(" | ") == "2,1 is 2,1 | 2,0 is 2,0 | 0,0 is 0,0"
        others.join(" | ") == "1,0 is 1,0 | 0,0 is 0,0 | 0"
        moved.map(value => value || "").join(" | ") == " | 1,0 is 1,0"
        taken.join() == "true,1,0 is 1,0"
    }
})

feature("what one puts off counts for nobody else and until tomorrow, and a chore of somebody else's is not theirs to put off", {
    when() {
        const dateOf = name => String(rows(WORK, {workEffortId: open[name]})[0].estimatedCompletionDate)
        const dates = () => ["Dishes", "Porch"].map(dateOf).join()
        const before = dates()
        const put = (name, chore, more = {}) => doing(name, SNOOZE, {workEffortId: open[chore], ...more})
        const off = [put("CAROL", "Dishes").updatedCount, put("CAROL", "Porch").updatedCount, both("CAROL"), both("SAM")]
        const putOff = name =>
            Array.from(doing(name, C + "find#MyChores", {daysAhead: 0}).occurrenceList)
                .filter(row => row.isPutOff)
                .map(row => row.choreName)
                .sort()
                .join()
        const lists = [putOff("CAROL"), putOff("SAM"), putOff("BOB")]
        // she takes what she had put off: it is hers now, and to do
        doing("CAROL", C + "take#ChoreOccurrence", {workEffortId: open.Porch})
        const has = both("CAROL")
        doing("CAROL", C + "release#ChoreOccurrence", {workEffortId: open.Porch})
        const refused = [put("BOB", "Dishes"), put("DAN", "Porch"), doing("FINN", SNOOZE, {workEffortId: open.Porch}, OTHER)].map(
            out => !!out.error || !out.updatedCount
        )
        const kept = dates() === before
        at(NOON + DAY)
        const tomorrow = both("CAROL")
        at(NOON)
        put("CAROL", "Dishes", {unsnooze: true})
        return {off, lists, has, refused, kept, tomorrow, again: both("CAROL")}
    },
    then({off, lists, has, refused, kept, tomorrow, again}) {
        off.join(" | ") == "1 | 1 | 1,1 is 1,1 | 2,0 is 2,0"
        lists.join(" | ") == "Dishes,Porch |  | "
        has == "2,1 is 2,1"
        refused.join() == "true,true,true"
        kept == true
        tomorrow == "2,2 is 2,2"
        again == "2,1 is 2,1"
    }
})

feature("one that waits for a look counts for nobody, and comes back with one more thing", {
    when() {
        doing("SAM", C + "start#ChoreOccurrence", {workEffortId: open.Gutters})
        const ready = {workEffortId: open.Gutters, helpKindEnumId: "WhkReview", doneByPartyId: id("SAM")}
        const {workHelpRequestId} = doing("SAM", C + "ask#ChoreQuestion", ready)
        const waits = [both("SAM"), both("BOB")]
        doing("BOB", C + "answer#ChoreQuestion", {workHelpRequestId, isAgreed: false, answerText: "The left side too"})
        return {waits, back: both("SAM")}
    },
    then({waits, back}) {
        waits.join(" | ") == "1,0 is 1,0 | 0,0 is 0,0"
        back == "2,0 is 2,0"
    }
})

feature("a change of a chore sends new counts to who has it, and a look too, which touches no row of the task", {
    when() {
        const ruleIds = entityName =>
            Array.from(ec.entity.eecaRulesByEntityName.get(entityName)).map(
                rule => /id="([^"]*)"/.exec(String(rule.eecaNode))?.[1]
            )
        const change = (field, from, to) => ({oldValues: {[field]: from}, newValues: {[field]: to}})
        return {
            isRule: ruleIds(HELP).includes("WorkHelpRequestShellCounts"),
            closed: pushTo(WORK, open.Dishes, change("statusId", "WeInPlanning", "WeComplete")),
            look: pushTo(HELP, open.Gutters, change("answeredDate", null, new Date(NOON))),
            same: pushTo(HELP, open.Gutters, change("answeredDate", null, null)),
            // one that somebody else took: both who lost it and who has it, each by their own row
            lost: pushTo(PARTY, open.Dishes, {partyId: id("SAM"), ...change("thruDate", null, new Date(NOON))}),
            has: pushTo(PARTY, open.Dishes, {partyId: id("BOB"), eecaOperation: "create"}),
            off: pushTo("mantle.work.effort.WorkEffortSnooze", open.Porch, {
                partyId: id("CAROL"),
                ...change("snoozedThruDate", null, new Date(NOON))
            })
        }
    },
    then({isRule, closed, look, same, lost, has, off}) {
        isRule == true
        closed == "CAROL,SAM"
        look == "SAM"
        same == ""
        String([lost, has, off]) == "SAM,BOB,CAROL"
    }
})
