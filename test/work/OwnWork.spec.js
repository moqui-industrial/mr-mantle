// Where a person's own work is shown (service/mantle/party/Households.js here): a household's tasks in that household's request, a
// business's in a business's, and what is of no organization in both; the same for the find of tasks, for Today and for the
// badge, which counts what its page lists. Bob is in Jones Household and at Bob Jones Consulting; Dan is a guest, on one task.
// Run: ./moq test mr-mantle --spec OwnWork
const prefix = "HOW"
const HOME = prefix + "_HOME",
    OTHER = prefix + "_HOME2",
    BUSINESS = prefix + "_BUS"
const {id, system, make, organization, person, member, as, grant} = ec.resource
    .script("component://mr-mantle/test/party/HouseholdFixture.js")
    .fixture({prefix, artifact: "mantle.spec.OwnWork", call, login})
const same = (found, wanted) => JSON.stringify(found) === JSON.stringify(wanted)
const past = -86400000
const owners = {HOME, OTHER, WORK: BUSINESS, NOBODY: null}
const name = workEffortId => workEffortId.substring(prefix.length + 1)
const trusted = (service, parameters) => ec.service.sync().name(service).parameters(parameters).disableAuthz().call()

function shown() {
    const listed = Array.from(
        ec.entity.find("mantle.work.effort.WorkEffort").condition("workEffortName", "Own work").orderBy("workEffortId").list()
    ).map(row => name(row.workEffortId))
    const today = trusted("mantle.work.WorkEffortServices.get#UserTodayItems", {})
    const onToday = [...today.overdue, ...today.dueToday].map(item => name(item.workEffortId)).sort()
    const {counts} = trusted("mantle.party.PartyServices.get#ShellCounts", {})
    const projects = trusted("mantle.work.ProjectServices.get#VisibleProjectInfo", {})
    return {
        listed: listed.join(),
        today: onToday.join(),
        badge: counts.today === onToday.length,
        projects: Array.from(projects.memberProjectIds).map(name).join()
    }
}

spec({
    stepwise: true,
    setupSpec() {
        system(() => {
            organization(HOME, "Jones Household", true)
            organization(OTHER, "Smith Household", true)
            organization(BUSINESS, "Bob Jones Consulting", false)
            make("moqui.security.UserGroup", {userGroupId: prefix + "_USERS", description: "Own work users"})
            grant(prefix, prefix + "_USERS", ["MANTLE_USER_ORG", "MANTLE_PRIVATE_CONTACT"])
            person("BOB", BUSINESS, [BUSINESS, HOME, OTHER])
            person("DAN", "_NA_", [])
            member("BOB", HOME, "HmkMember")
            member("BOB", OTHER, "HmkMember")
            member("DAN", HOME, "HmkGuest")
            const yesterday = Number(ec.user.nowTimestamp) + past
            const work = (key, workEffortTypeEnumId, organizationPartyId, workEffortName, people) => {
                make("mantle.work.effort.WorkEffort", {
                    workEffortId: id(key),
                    workEffortTypeEnumId,
                    workEffortName,
                    ownerPartyId: organizationPartyId,
                    statusId: "WeInProgress",
                    estimatedCompletionDate: yesterday
                })
                for (const partyId of people)
                    make("mantle.work.effort.WorkEffortParty", {
                        workEffortId: id(key),
                        partyId: id(partyId),
                        roleTypeId: "Assignee",
                        statusId: "WeptAssigned",
                        fromDate: 0
                    })
            }
            for (const [key, organizationPartyId] of Object.entries(owners))
                work(key, "WetTask", organizationPartyId, "Own work", ["BOB"])
            work("GUEST", "WetTask", HOME, "Own work", ["DAN"])
            work("PLAN", "WetProject", HOME, "Own project", ["BOB"])
            work("JOB", "WetProject", BUSINESS, "Own project", ["BOB"])
        })
    },
    cleanup() {
        ec.message.clearErrors()
    }
})

feature("a person's own work is shown by the request it is asked in, the badge as its page", {
    when() {
        return {
            business: as("BOB", undefined, shown),
            home: as("BOB", HOME, shown),
            other: as("BOB", OTHER, shown),
            guest: as("DAN", HOME, shown),
            nowhere: as("DAN", null, shown)
        }
    },
    then({business, home, other, guest, nowhere}) {
        same(business, {listed: "NOBODY,WORK", today: "NOBODY,WORK", badge: true, projects: "JOB"})
        same(home, {listed: "GUEST,HOME,NOBODY", today: "HOME,NOBODY", badge: true, projects: "PLAN"})
        same(other, {listed: "NOBODY,OTHER", today: "NOBODY,OTHER", badge: true, projects: ""})
        same(guest, {listed: "GUEST", today: "GUEST", badge: true, projects: ""})
        same(nowhere, {listed: "", today: "", badge: true, projects: ""})
    }
})

feature("a phone's task list has every task the person is on", {
    when() {
        const {objectList} = as("BOB", undefined, () => trusted("mantle.work.CalendarDavServices.get#TaskObjectTags", {}))
        return {
            tasks: Array.from(objectList, object => name(object.workEffortId))
                .sort()
                .join()
        }
    },
    then({tasks}) {
        tasks === "HOME,NOBODY,OTHER,WORK"
    }
})
