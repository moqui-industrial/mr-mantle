// The notices of the changes of a household's work are quiet (service/mantle/work/WorkNotices.js; mr-home plan/design-projects.md
// HP-NOTICE): a change of status tells nobody, and other changes those who chose to follow them, in the words of a home. A business's
// notices are as they were. Bob, Carol and Sam are of Jones Household; Bob and Erin work at Bob Jones Consulting.
// And whose name a task keeps when they have left.
// Run: ./moq test mr-mantle --spec HouseholdNotices
const prefix = "HNQ"
const HOME = prefix + "_HOME",
    BUSINESS = prefix + "_BUS"
const SCREEN = "component://mr-mantle/test/work/HouseholdNotices.xml"
const {id, system, make, organization, person, member, as, grant} = ec.resource
    .script("component://mr-mantle/test/party/HouseholdFixture.js")
    .fixture({prefix, artifact: "mantle.spec.HouseholdNotices", call, login})
const T = "mantle.work.TaskServices.",
    W = "mantle.work.WorkEffortServices."
const WORK = "mantle.work.effort.WorkEffort"
const rows = (entity, conditions) =>
    Array.from(ec.entity.find(entity).condition(conditions).useCache(false).disableAuthz().list())

// A service of a page that the person has open, and who was told of the item by it: {name: summary}
function told(name, household, workEffortId, service, parameters) {
    const topic = "WorkItemChanged"
    const notices = () =>
        rows("moqui.security.user.NotificationMessageByUser", {topic}).filter(
            row => JSON.parse(row.messageJson).recordId === workEffortId
        )
    const before = new Set(notices().map(row => row.notificationMessageId))
    as(name, household, () => {
        ec.artifactExecution.push(SCREEN, "AT_XML_SCREEN", "AUTHZA_VIEW", true)
        try {
            ec.service
                .sync()
                .name(service)
                .parameters({workEffortId, ...parameters})
                .throwOnError(true)
                .call()
        } finally {
            ec.artifactExecution.pop()
        }
    })
    assert(ec.factory.waitWorkerPoolEmpty(50), "The notices were not sent")
    return notices()
        .filter(row => !before.has(row.notificationMessageId))
        .map(row => row.userId.substring(prefix.length + 1) + ": " + JSON.parse(row.messageJson).summary)
        .sort()
}
function item(ownerPartyId, assignees, followers) {
    const workEffortId = system(() =>
        call(T + "create#Task", {workEffortName: "Notices", ownerPartyId, priority: 5})
    ).workEffortId
    system(() => {
        for (const name of assignees)
            make(WORK + "Party", {
                workEffortId,
                partyId: id(name),
                roleTypeId: "Assignee",
                statusId: "WeptAssigned",
                fromDate: ec.user.nowTimestamp
            })
        for (const name of followers)
            make("mantle.record.RecordFollower", {
                recordEntityName: WORK,
                recordId: workEffortId,
                userId: id(name),
                fromDate: ec.user.nowTimestamp,
                notifyChanges: "Y"
            })
    })
    return workEffortId
}

spec({
    setupSpec() {
        system(() => {
            organization(HOME, "Jones Household", true)
            organization(BUSINESS, "Bob Jones Consulting", false)
            make("moqui.security.UserGroup", {userGroupId: prefix + "_USERS", description: "Household notice users"})
            grant(prefix, prefix + "_USERS", ["MANTLE_USER_ORG", "MANTLE_PRIVATE_CONTACT"])
            make("moqui.security.ArtifactGroupMember", {
                artifactGroupId: id("ARTIFACT"),
                artifactName: SCREEN,
                artifactTypeEnumId: "AT_XML_SCREEN",
                inheritAuthz: "Y"
            })
            person("BOB", BUSINESS, [BUSINESS, HOME])
            person("ERIN", BUSINESS, [BUSINESS])
            for (const name of ["CAROL", "SAM", "LEE"]) person(name, HOME, [HOME])
            for (const name of ["BOB", "CAROL", "LEE"]) member(name, HOME, "HmkMember")
            member("SAM", HOME, "HmkChild")
        })
    },
    cleanup() {
        ec.message.clearErrors()
    }
})

feature("a change of status of a household's task tells nobody, another change who chose to follow it", {
    when() {
        const workEffortId = item(HOME, ["SAM", "BOB"], ["CAROL", "LEE"])
        const set = statusId => told("SAM", HOME, workEffortId, T + "set#TaskStatus", {statusId})
        const status = [...set("WeInProgress"), ...set("WeComplete"), ...set("WeInProgress")]
        const renamed = told("SAM", HOME, workEffortId, T + "update#Task", {workEffortName: "Notices of home"})
        // who is put on it has it in their Today
        const given = told("BOB", HOME, workEffortId, W + "add#WorkEffortParty", {partyId: id("CAROL"), roleTypeId: "Assignee"})
        return {status, renamed, given}
    },
    then({status, renamed, given}) {
        status == []
        renamed == ["CAROL: Title: Notices → Notices of home", "LEE: Title: Notices → Notices of home"]
        given.map(line => line.split(":")[0]) == ["LEE"]
    }
})

// Whom the feed of all changes of tasks, or of requests, (send#DataDocumentNotifications) tells of an item as it is now, changed by the person
function fed(name, household, recordId, topic = "MantleTask") {
    return system(() => {
        if (!rows("moqui.security.user.NotificationTopic", {topic}).length)
            make("moqui.security.user.NotificationTopic", {topic, persistOnSend: "Y"})
        // a name that no notice of the server's own feed has
        const marker = "Fed " + recordId + " by " + name
        const [document] = Array.from(
            ec.entity.getDataDocuments(topic, {[topic === "MantleTask" ? "workEffortId" : "requestId"]: recordId})
        )
        document.name = marker
        const service = "mantle.party.PartyServices.send#DataDocumentNotifications"
        as(name, household, () =>
            ec.service
                .sync()
                .name(service)
                .parameters({documentList: [document]})
                .disableAuthz()
                .call()
        )
        assert(ec.factory.waitWorkerPoolEmpty(50), "The notices were not sent")
        return rows("moqui.security.user.NotificationMessageByUser", {topic})
            .filter(row => JSON.parse(row.messageJson).name === marker)
            .map(row => row.userId.substring(prefix.length + 1))
            .sort()
            .join()
    })
}

feature("the feed of all changes of tasks tells nobody of a household's, and of a business's whom it told before", {
    when() {
        const [home, business] = [item(HOME, ["SAM", "BOB"], ["CAROL"]), item(BUSINESS, ["BOB", "ERIN"], [])]
        const put = {partyId: id("LEE"), roleTypeId: "Assignee"}
        // who chose to follow it is told by WorkItemChanged as before, of a person put on it too
        const followed = told("SAM", HOME, home, W + "add#WorkEffortParty", put)
        return {home: [fed("SAM", HOME, home), fed("BOB", HOME, home)], followed, business: fed("ERIN", undefined, business)}
    },
    then({home, followed, business}) {
        home == ["", ""]
        followed.map(line => line.split(":")[0]) == ["CAROL"]
        business == "BOB"
    }
})

feature("a problem that somebody reported is told by this feed to a business's people, and to nobody of a household", {
    when() {
        const reported = (organizationPartyId, name) => {
            const requestId = id("R_" + name)
            system(() => {
                make("mantle.request.Request", {
                    requestId,
                    requestTypeEnumId: "RqtMaintenance",
                    requestName: "It hums",
                    statusId: "ReqSubmitted",
                    organizationPartyId,
                    filedByPartyId: id(name),
                    requestDate: ec.user.nowTimestamp
                })
                make("mantle.request.RequestParty", {
                    requestId,
                    partyId: id(name),
                    roleTypeId: "Assignee",
                    fromDate: ec.user.nowTimestamp
                })
            })
            return requestId
        }
        const [home, business] = [reported(HOME, "SAM"), reported(BUSINESS, "BOB")]
        return {home: fed("BOB", HOME, home, "MantleRequest"), business: fed("ERIN", undefined, business, "MantleRequest")}
    },
    then({home, business}) {
        home == ""
        business == "BOB"
    }
})

feature("a business's task tells its assignees of its status, in a business's words", {
    when() {
        const workEffortId = item(BUSINESS, ["BOB", "ERIN"], [])
        return {status: told("ERIN", undefined, workEffortId, T + "set#TaskStatus", {statusId: "WeInProgress"})}
    },
    then({status}) {
        status == ["BOB: Status: In Planning → In Progress"]
    }
})

feature("a done task and its history keep the name of who left, a guest's too, for the household's people alone", {
    when() {
        const PEOPLE = ["NED", "GUS"]
        const OTHER = prefix + "_HOME2"
        system(() => {
            organization(OTHER, "Smith Household", true)
            for (const [name, home, kind] of [
                ["NED", HOME, "HmkMember"],
                ["GUS", HOME, "HmkGuest"],
                ["DAN", HOME, "HmkGuest"],
                ["FINN", OTHER, "HmkMember"]
            ]) {
                person(name, "_NA_", [])
                member(name, home, kind)
            }
        })
        const workEffortId = item(HOME, [], [])
        for (const name of ["NED", "GUS", "DAN"])
            told("CAROL", HOME, workEffortId, W + "add#WorkEffortParty", {partyId: id(name), roleTypeId: "Assignee"})
        told("CAROL", HOME, workEffortId, T + "set#TaskStatus", {statusId: "WeComplete"})
        const script = file => ec.resource.script("component://mr-mantle/service/mantle/work/" + file)
        const names = (name, household) =>
            as(name, household, () => PEOPLE.map(who => script("HouseholdTasks.js").nameHere(id(who)) || "-").join())
        const history = name =>
            as(name, HOME, () => {
                const said = JSON.stringify(Array.from(script("WorkHistory.js").entries(workEffortId, null, 50)))
                return PEOPLE.filter(who => said.includes(who + " Household mode")).join()
            })
        const before = names("DAN", HOME)
        system(() => {
            for (const name of PEOPLE)
                call("update#mantle.party.HouseholdMember", {
                    householdMemberId: id(name) + "_" + HOME,
                    thruDate: ec.user.nowTimestamp
                })
        })
        return {
            before,
            inside: [names("CAROL", HOME), names("SAM", HOME)],
            saved: [history("CAROL"), history("SAM")],
            // a guest who is on it, another household, a business
            others: [names("DAN", HOME), names("FINN", OTHER), names("BOB", undefined)]
        }
    },
    then({before, inside, saved, others}) {
        const both = "NED Household mode,GUS Household mode"
        before == both
        inside == [both, both]
        saved == ["NED,GUS", "NED,GUS"]
        others == ["-,-", "-,-", "-,-"]
    }
})
