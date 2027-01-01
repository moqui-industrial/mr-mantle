// The chores of a household as records (service/mantle/work/Chores.js, ChoreFinds.js, ChoreAccess.js; mr-home plan/design-home-auto.md §1.1, §4.3, §10):
// who may do what with one time of a chore, who adds and changes a chore and names others on it, what each person finds, that every other service of tasks
// keeps to the same, and that no list of tasks has a chore but a phone's. Bob arranges the chores of Jones Household and works at Bob Jones Consulting, Carol
// looks after its things, Sam and Kit are children of it, Lee sees its chores and does none, Mia is a member who may see none, Dan is a guest; Finn is of another household and Erin of the
// business alone. The spec makes the times of a chore itself, in place of the one that comes with it (ChoreTimes.spec.js).
// Run: ./moq test mr-mantle --spec Chores
const prefix = "CHR"
const HOME = prefix + "_HOME",
    OTHER = prefix + "_HOME2",
    BUSINESS = prefix + "_BUS"
const {id, system, make, organization, person, member, allow, as, grant} = ec.resource
    .script("component://mr-mantle/test/party/HouseholdFixture.js")
    .fixture({prefix, artifact: "mantle.spec.Chores", call, login})
const chores = ec.resource.script("component://mr-mantle/service/mantle/work/ChoreAccess.js")
const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const C = "mantle.work.ChoreServices.",
    T = "mantle.work.TaskServices.",
    W = "mantle.work.WorkEffortServices.",
    RECORD = "mantle.party.CommunicationServices."
const WORK = "mantle.work.effort.WorkEffort"
const rows = (entity, conditions) =>
    Array.from(ec.entity.find(entity).condition(conditions).useCache(false).disableAuthz().list())
const stored = choreId => rows(chores.CHORE, {choreId})[0]
const nameOf = partyId => (partyId ? partyId.substring(prefix.length + 1) : null)
const day = offset =>
    ec.l10n.format(new Date(Number(ec.user.nowTimestamp) + offset * 86400000), "yyyy-MM-dd", null, "America/Chicago")

// The action as a person in a household, who is signed in once for all that by() does in it: no other person's, and nothing of the system's
let current = null
function session(name, household, action) {
    current = name + "|" + household
    try {
        return as(name, household, action)
    } finally {
        current = null
    }
}
const by = (name, household, action) => (current === name + "|" + household ? action() : as(name, household, action))
// A service called by a person in a household (undefined: in a business's request), and its answer or {error}
function doing(name, household, service, parameters = {}) {
    return by(name, household, () => {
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
const store = (name, household, parameters) => refusal(name, household, C + "store#Chore", parameters)
function made(name, choreName, more = {}) {
    const {choreId, error} = doing(name, HOME, C + "store#Chore", {choreName, ...more})
    if (error) throw new Error(error)
    return choreId
}
const people = choreId =>
    chores
        .peopleOf(choreId)
        .map(row => nameOf(row.partyId))
        .join()
// One time of a chore as the spec has it, in place of the one that its services made
let times = 0
const isTheirs = ({occurrenceKey}) => !occurrenceKey.startsWith(prefix)
function time(choreId, names, {scheduledDate = day(0), statusId = "WeInPlanning", ...occurrence} = {}) {
    const workEffortId = id("TIME" + ++times)
    system(() =>
        chores.own(() => {
            for (const {workEffortId} of rows(chores.OCCURRENCE, {choreId}).filter(isTheirs)) {
                call("delete#" + chores.OCCURRENCE, {workEffortId})
                for (const row of rows(WORK + "Party", {workEffortId})) row.delete()
                call("delete#" + WORK, {workEffortId})
            }
            make(WORK, {
                workEffortId,
                workEffortTypeEnumId: "WetTask",
                purposeEnumId: chores.PURPOSE,
                statusFlowId: chores.FLOW,
                visibilityEnumId: "WevWorkGroup",
                workEffortName: stored(choreId).choreName,
                organizationPartyId: HOME,
                ownerPartyId: HOME,
                statusId,
                estimatedCompletionDate: scheduledDate && scheduledDate + " 12:00:00"
            })
            for (const name of names)
                make(WORK + "Party", {
                    workEffortId,
                    partyId: id(name),
                    roleTypeId: "Assignee",
                    fromDate: 0,
                    statusId: "WeptAssigned"
                })
            make(chores.OCCURRENCE, {
                workEffortId,
                choreId,
                occurrenceKey: prefix + times,
                scheduledDate,
                revision: 1,
                ...occurrence
            })
        })
    )
    return workEffortId
}
const state = workEffortId => rows(WORK, {workEffortId})[0].statusId
const listed = (name, household, service, field, parameters) => {
    const out = doing(name, household, service, parameters)
    return out.error ? out.error.replace(/^Error: /, "").split(":")[0] : Array.from(out[field] || [])
}
const names = list =>
    Array.isArray(list)
        ? list
              .map(row => row.choreName)
              .sort()
              .join()
        : list

spec({
    setupSpec() {
        system(() => {
            organization(HOME, "Jones Household", true)
            organization(OTHER, "Smith Household", true)
            organization(BUSINESS, "Bob Jones Consulting", false)
            for (const partyId of [HOME, OTHER])
                make("mantle.party.PartySetting", {
                    partyId,
                    partySettingTypeId: "OrganizationTimeZone",
                    settingValue: "America/Chicago"
                })
            make("mantle.party.HouseholdProfile", {organizationPartyId: HOME})
            make("moqui.security.UserGroup", {userGroupId: prefix + "_USERS", description: "Chore users"})
            grant(prefix, prefix + "_USERS", ["MANTLE_USER_ORG", "MANTLE_PRIVATE_CONTACT"])
            person("BOB", BUSINESS, [BUSINESS, HOME])
            for (const name of ["CAROL", "SAM", "KIT", "LEE", "MIA"]) person(name, HOME, [HOME])
            person("DAN", "_NA_", [])
            person("FINN", OTHER, [OTHER])
            person("ERIN", BUSINESS, [BUSINESS])
            for (const name of ["BOB", "CAROL", "LEE", "MIA"]) member(name, HOME, "HmkMember")
            for (const name of ["SAM", "KIT"]) member(name, HOME, "HmkChild")
            member("DAN", HOME, "HmkGuest")
            member("FINN", OTHER, "HmkMember")
            for (const [name, permissions] of [
                ["BOB", ["CHORE_VIEW", "CHORE_DO", "CHORE_EDIT", "CHORE_ACCEPT"]],
                [
                    "CAROL",
                    [
                        "CHORE_VIEW",
                        "CHORE_DO",
                        "CHORE_EDIT",
                        "MAINTENANCE_RESOURCE_VIEW",
                        "HOUSEHOLD_VIEW",
                        "HOUSEHOLD_MEMBER_MANAGE",
                        "HOUSEHOLD_ACCESS_MANAGE"
                    ]
                ],
                ["SAM", ["CHORE_VIEW", "CHORE_DO"]],
                ["KIT", ["CHORE_VIEW", "CHORE_DO", "CHORE_EDIT"]],
                ["LEE", ["CHORE_VIEW"]],
                ["DAN", ["CHORE_DO"]]
            ])
                for (const permission of permissions) allow(name, HOME, permission)
            for (const permission of ["CHORE_VIEW", "CHORE_DO", "CHORE_EDIT"]) allow("FINN", OTHER, permission)
            make("mantle.facility.Facility", {facilityId: id("KITCHEN"), facilityName: "Kitchen", ownerPartyId: HOME})
            make("mantle.facility.Facility", {facilityId: id("SHED"), facilityName: "Shed", ownerPartyId: OTHER})
            make("mantle.product.asset.Asset", {
                ...{assetId: id("OVEN"), assetName: "Oven", ownerPartyId: HOME},
                assetTypeEnumId: "AstTpEquipment"
            })
            // the administrator of the server has the grant too
            make("moqui.security.UserGroupMember", {userGroupId: prefix + "_USERS", userId: ec.user.userId, fromDate: 0})
        })
    },
    cleanup() {
        ec.message.clearErrors()
    }
})

feature("what a person may do with one time of a chore", {
    when() {
        const can = values =>
            Object.entries(chores.may({isHere: true, isOpen: true, ...values}))
                .filter(([, may]) => may)
                .map(([name]) => name)
                .join()
        const child = {hasView: true, hasDo: true}
        const arranger = {...child, hasEdit: true}
        const closed = {isOpen: false, isUndoTime: true}
        return {
            open: {
                assignee: can({...child, isNamed: true, isAssignee: true}),
                anothers: can(child),
                anyones: can({...child, isForAnyone: true}),
                arranger: can(arranger),
                viewer: can({hasView: true}),
                guest: can({hasDo: true}),
                guestNamed: can({hasDo: true, isNamed: true, isForAnyone: true}),
                elsewhere: can({...arranger, isAssignee: true, isHere: false})
            },
            closed: {
                closer: can({...child, ...closed, isCloser: true}),
                others: can({...child, ...closed}),
                arranger: can({...arranger, ...closed}),
                tooLate: can({...arranger, ...closed, isUndoTime: false}),
                withdrawn: can({...arranger, ...closed, isWithdrawn: true}),
                passed: can({...arranger, ...closed, isPassed: true}),
                passedPressedBefore: can({...child, ...closed, isPassed: true, isAssignee: true, isPressedInTime: true})
            }
        }
    },
    then({open, closed}) {
        open ==
            {
                assignee: "sees,works,start,done,move,skip,swap,help,release",
                anothers: "sees,works,start,done",
                anyones: "sees,works,start,done,take",
                arranger: "sees,works,start,done,move,skip,give",
                viewer: "sees",
                guest: "",
                guestNamed: "sees,works,start,done,take",
                elsewhere: ""
            }
        closed ==
            {
                closer: "sees,works,undo",
                others: "sees,works",
                arranger: "sees,works,undo",
                tooLate: "sees,works",
                withdrawn: "sees,works",
                passed: "sees,works",
                passedPressedBefore: "sees,works,done,skip"
            }
    }
})

feature("who adds a chore, and whom they put on it", {
    when() {
        const own = made("SAM", "Feed the fish")
        const row = stored(own)
        const one = (name, whom, household = HOME) => store(name, household, {choreName: "Sweep", partyIdList: [id(whom)]})
        const neighbor = one("FINN", "FINN", OTHER)
        system(() => make("mantle.party.HouseholdProfile", {organizationPartyId: OTHER, closedDate: ec.user.nowTimestamp}))
        const turns = made("BOB", "Dishes", {assignmentEnumId: "ChaTurns", partyIdList: ["SAM", "KIT", "BOB"].map(id)})
        return {
            own: [
                people(own),
                nameOf(row.organizationPartyId),
                row.statusId,
                row.scheduleEnumId,
                row.assignmentEnumId,
                nameOf(row.createdByPartyId)
            ],
            turns: people(turns),
            anyone: people(made("SAM", "Look at the tap", {assignmentEnumId: "ChaAnyone"})),
            refused: {
                childForAdult: one("SAM", "BOB"),
                childForChild: one("KIT", "SAM"),
                childWhoArranges: one("KIT", "BOB"),
                viewer: store("LEE", HOME, {choreName: "Sweep"}),
                guest: store("DAN", HOME, {choreName: "Sweep"}),
                ...session("BOB", HOME, () => ({
                    guestNamed: one("BOB", "DAN"),
                    outsider: one("BOB", "ERIN"),
                    noName: store("BOB", HOME, {choreName: " "}),
                    turnsOfOne: store("BOB", HOME, {choreName: "Sweep", assignmentEnumId: "ChaTurns", partyIdList: [id("SAM")]})
                })),
                neighbor,
                closedHome: one("FINN", "FINN", OTHER),
                wrongHome: store("FINN", OTHER, {choreName: "Sweep", organizationPartyId: HOME}),
                atWork: store("BOB", undefined, {choreName: "Sweep"}),
                noHome: store("BOB", null, {choreName: "Sweep"}),
                colleague: store("ERIN", undefined, {choreName: "Sweep", organizationPartyId: HOME}),
                administrator: store("john.doe", undefined, {choreName: "Sweep", organizationPartyId: HOME})
            }
        }
    },
    then({own, turns, anyone, refused}) {
        own == ["SAM", "HOME", "ChoreActive", "ChsWhenever", "ChaOne", "SAM"]
        turns == "SAM,KIT,BOB"
        anyone == ""
        refused ==
            {
                childForAdult: "PERMISSION_DENIED",
                childForChild: "PERMISSION_DENIED",
                childWhoArranges: "",
                viewer: "PERMISSION_DENIED",
                guest: "PERMISSION_DENIED",
                guestNamed: "",
                outsider: "PARTY_UNAVAILABLE",
                neighbor: "",
                closedHome: "HOUSEHOLD_CLOSED",
                wrongHome: "RECORD_UNAVAILABLE",
                atWork: "RECORD_UNAVAILABLE",
                noHome: "RECORD_UNAVAILABLE",
                colleague: "RECORD_UNAVAILABLE",
                administrator: "RECORD_UNAVAILABLE",
                noName: "NAME_REQUIRED",
                turnsOfOne: "PEOPLE_REQUIRED"
            }
    }
})

feature("a chore is changed by who arranges the chores, or by the one who is alone on it; not from an old page, nor made twice", {
    when() {
        const choreId = made("SAM", "Tidy the desk")
        const change = (name, expectedRevision, more) => store(name, HOME, {choreId, expectedRevision, ...more})
        const first = change("SAM", 1, {instructions: "Pencils too"})
        const kept = {...stored(choreId).getMap(), people: people(choreId)}
        const stale = change("BOB", 1, {choreName: "Tidy the room"})
        const shared = change("BOB", 2, {assignmentEnumId: "ChaTurns", partyIdList: [id("SAM"), id("KIT")]})
        const notAlone = change("SAM", 3, {choreName: "Nothing"})
        const others = ["LEE", "DAN"].map(name => change(name, 3, {choreName: "Nothing"}))
        const anyones = made("BOB", "Rake leaves", {assignmentEnumId: "ChaAnyone"})
        const again = () => doing("SAM", HOME, C + "store#Chore", {choreName: "Water plants", operationKey: prefix + "-1"})
        const [made1, made2] = [again(), again()]
        return {
            first,
            kept: [kept.choreName, kept.instructions, kept.people, Number(kept.revision)],
            stale,
            shared,
            notAlone,
            others,
            anyones: store("SAM", HOME, {choreId: anyones, expectedRevision: 1, choreName: "Rake"}),
            ownForAnyone: store("SAM", HOME, {
                choreId: made("SAM", "Sort the books", {assignmentEnumId: "ChaAnyone"}),
                expectedRevision: 1,
                choreName: "Sort the shelf"
            }),
            again: [made1.choreId === made2.choreId, !!made1.alreadyApplied, made2.alreadyApplied],
            anothersKey: store("BOB", HOME, {choreName: "Water plants", operationKey: prefix + "-1"})
        }
    },
    then({first, kept, stale, shared, notAlone, others, anyones, ownForAnyone, again, anothersKey}) {
        first == ""
        kept == ["Tidy the desk", "Pencils too", "SAM", 2]
        stale == "REVISION_CHANGED"
        shared == ""
        notAlone == "PERMISSION_DENIED"
        others == ["PERMISSION_DENIED", "RECORD_UNAVAILABLE"]
        anyones == "PERMISSION_DENIED"
        ownForAnyone == ""
        again == [true, false, true]
        anothersKey == "RECORD_UNAVAILABLE"
    }
})

feature("a schedule is of one kind, with its days in the zone of the chore", {
    when: () =>
        session("BOB", HOME, () => {
            const fields = (...given) => {
                const row = stored(made(...given))
                return [
                    row.rrule,
                    row.intervalQuantity == null ? null : Number(row.intervalQuantity),
                    row.intervalUomId,
                    row.dueTime,
                    row.passedEnumId
                ]
            }
            const days = {
                scheduleEnumId: "ChsDays",
                rrule: "RRULE:freq=weekly;byday=TU",
                firstDueDate: "2027-01-05",
                dueTime: "18:00",
                passedEnumId: "ChpMovesOn"
            }
            const choreId = made("BOB", "Put the bins out", days)
            const firstDueDate = ec.resource
                .script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
                .calendarDateText(stored(choreId).firstDueDate)
            const refused = more => store("BOB", HOME, {choreName: "Bins", ...more})
            const rules = ["HOURLY", "DAILY;BYHOUR=8,18", "DAILY;BYHOUR =8", "DAILY;FREQ=HOURLY", "WEEKLY;BYDAY=XX"]
            store("BOB", HOME, {
                choreId,
                expectedRevision: 1,
                scheduleEnumId: "ChsAfterDone",
                intervalQuantity: 3,
                intervalUomId: "TF_wk"
            })
            const changed = stored(choreId)
            return {
                days: fields("BOB", "Bins", days),
                firstDueDate,
                changed: [changed.rrule, Number(changed.intervalQuantity), changed.intervalUomId, changed.dueTime],
                // the end is a day of the household's: 22:59 on January 31 there
                until: fields("BOB", "Bins", {...days, rrule: "FREQ=DAILY;UNTIL=20270201T045959Z"})[0],
                whenever: fields("BOB", "Defrost", {...days, scheduleEnumId: "ChsWhenever"}),
                refused: {
                    none: refused({scheduleEnumId: "ChsDays"}),
                    rules: rules.filter(rule => refused({...days, rrule: "FREQ=" + rule}) !== "SCHEDULE_INVALID"),
                    noInterval: refused({scheduleEnumId: "ChsAfterDone", intervalQuantity: 0, intervalUomId: "TF_day"}),
                    hours: refused({scheduleEnumId: "ChsAfterDone", intervalQuantity: 2, intervalUomId: "TF_hr"}),
                    time: refused({...days, dueTime: "25:00"}),
                    zone: refused({...days, timeZone: "Mars/Base"})
                }
            }
        }),
    then({days, firstDueDate, changed, until, whenever, refused}) {
        days == ["FREQ=WEEKLY;BYDAY=TU", null, null, "18:00", "ChpMovesOn"]
        firstDueDate == "2027-01-05"
        changed == [null, 3, "TF_wk", "18:00"]
        until == "FREQ=DAILY;UNTIL=20270131"
        whenever == [null, null, null, null, "ChpStays"]
        refused ==
            {
                none: "SCHEDULE_REQUIRED",
                rules: [],
                noInterval: "SCHEDULE_INVALID",
                hours: "SCHEDULE_INVALID",
                time: "TIME_INVALID",
                zone: "TIME_ZONE_REQUIRED"
            }
    }
})

feature(
    "a place or a thing is the household's, chosen by who sees its things; a look needs its reason and who arranges the chores",
    {
        when() {
            const place = (name, facilityId) => store(name, HOME, {choreName: "Mop", facilityId: id(facilityId)})
            const choreId = made("CAROL", "Clean the oven", {
                facilityId: id("KITCHEN"),
                assetId: id("OVEN"),
                partyIdList: [id("SAM")]
            })
            const kept = store("SAM", HOME, {choreId, expectedRevision: 1, helpNote: "An adult helps with the racks"})
            const of = name => {
                const [chore] = listed(name, HOME, C + "find#Chores", "choreList", {choreId})
                return [chore.placeName, chore.thingName, chore.facilityId || null]
            }
            const look = (name, more) => store(name, HOME, {choreName: "Ladder", lookRequired: "Y", ...more})
            const looked = made("BOB", "Gutters", {
                partyIdList: [id("SAM")],
                lookRequired: "Y",
                lookReason: "The ladder",
                lookPartyId: id("BOB")
            })
            return {
                place: [place("CAROL", "KITCHEN"), place("CAROL", "SHED"), place("BOB", "KITCHEN"), place("SAM", "KITCHEN")],
                kept: [kept, nameOf(stored(choreId).facilityId)],
                named: [of("SAM"), of("CAROL")],
                look: {
                    noReason: look("BOB", {}),
                    child: look("SAM", {lookReason: "The ladder"}),
                    whoMayNot: look("BOB", {lookReason: "The ladder", lookPartyId: id("CAROL")}),
                    themself: look("BOB", {lookReason: "The ladder", lookPartyId: id("BOB")}),
                    whoLooksDoesIt: store("BOB", HOME, {choreId: looked, expectedRevision: 1, partyIdList: [id("BOB")]}),
                    whoLooksIsPutOnIt: refusal("BOB", HOME, C + "store#ChoreParticipants", {
                        choreId: looked,
                        expectedRevision: 1,
                        participantList: [{partyId: id("BOB")}]
                    }),
                    takenOff: store("SAM", HOME, {choreId: looked, expectedRevision: 1, lookRequired: "N"})
                }
            }
        },
        then({place, kept, named, look}) {
            place == ["", "RECORD_UNAVAILABLE", "RECORD_UNAVAILABLE", "RECORD_UNAVAILABLE"]
            kept == ["", "KITCHEN"]
            named ==
                [
                    ["Kitchen", "Oven", null],
                    ["Kitchen", "Oven", prefix + "_KITCHEN"]
                ]
            look ==
                {
                    noReason: "REASON_REQUIRED",
                    child: "PERMISSION_DENIED",
                    whoMayNot: "PARTY_UNAVAILABLE",
                    themself: "PARTY_UNAVAILABLE",
                    whoLooksDoesIt: "PARTY_UNAVAILABLE",
                    whoLooksIsPutOnIt: "PARTY_UNAVAILABLE",
                    takenOff: "PERMISSION_DENIED"
                }
        }
    }
)

feature("each person's own reminder and time away", {
    when() {
        const choreId = made("BOB", "Walk the dog", {
            assignmentEnumId: "ChaTurns",
            partyIdList: ["SAM", "KIT", "DAN"].map(id),
            scheduleEnumId: "ChsAfterDone",
            intervalQuantity: 1,
            intervalUomId: "TF_day",
            dueTime: "08:00"
        })
        const remind = (name, more) => refusal(name, HOME, C + "store#ChoreReminder", {choreId, ...more})
        const answers = {
            own: remind("SAM", {reminderMinutes: 30}),
            guest: remind("DAN", {reminderTime: "07:15", reminderMethodEnumId: "WermEmail"}),
            both: remind("SAM", {reminderMinutes: 30, reminderTime: "07:15"}),
            notOn: remind("BOB", {reminderTime: "07:15"})
        }
        const reminderOf = name => listed(name, HOME, C + "find#Chores", "choreList", {choreId})[0].reminder
        const away = (name, revision, list) =>
            refusal(name, HOME, C + "store#ChoreParticipants", {
                choreId,
                expectedRevision: revision,
                participantList: list.map(([who, awayThruDate]) => ({partyId: id(who), awayThruDate}))
            })
        const said = away("SAM", 1, [["SAM", "2027-02-01"]])
        return {
            answers,
            reminders: [reminderOf("SAM"), reminderOf("DAN").reminderTime, reminderOf("BOB")],
            away: [
                said,
                away("SAM", 2, [["KIT", "2027-02-01"]]),
                away("SAM", 2, [["KIT"], ["SAM"], ["DAN"]]),
                away("BOB", 2, [["DAN"], ["SAM", "2027-02-01"]])
            ],
            now: people(choreId),
            awayThru: listed("BOB", HOME, C + "find#Chores", "choreList", {choreId})[0].personList.map(row => row.awayThruDate)
        }
    },
    then({answers, reminders, away, now, awayThru}) {
        answers == {own: "", guest: "", both: "REMINDER_INVALID", notOn: "NOT_ON_CHORE"}
        reminders == [{reminderMinutes: 30, reminderTime: null, reminderMethodEnumId: "WermNotification"}, "07:15", null]
        away == ["", "PERMISSION_DENIED", "PERMISSION_DENIED", ""]
        now == "DAN,SAM"
        awayThru == [null, "2027-02-01"]
    }
})

feature("who sees the household's chores finds them all, a guest the ones that name them, and nobody else one", {
    when() {
        const text = "Seen"
        const guests = made("BOB", "Seen by Dan", {partyIdList: [id("DAN")]})
        const childs = made("SAM", "Seen by Sam")
        const anyones = made("BOB", "Seen by anyone", {assignmentEnumId: "ChaAnyone"})
        const swapped = made("BOB", "Seen by swap", {partyIdList: [id("KIT")]})
        const [guestTime, childTime] = [time(guests, ["DAN"]), time(childs, ["SAM"], {scheduledDate: day(-2)})]
        time(anyones, [], {scheduledDate: null})
        time(swapped, ["DAN"], {scheduledDate: day(2)})
        time(guests, ["KIT"], {
            statusId: "WeComplete",
            outcomeEnumId: "ChoDone",
            turnPartyId: id("SAM"),
            doneByPartyId: id("KIT"),
            lookedByPartyId: id("BOB"),
            scheduledDate: day(-5)
        })
        const whoOf = name => {
            const row = listed(name, HOME, C + "find#ChoreOccurrences", "occurrenceList", {choreId: guests, isOpen: false})[0]
            return [row.turnPartyId, row.turnName, row.doneByPartyId, row.doneByName, row.lookedByName].map(value => !!value)
        }
        // as a record: its page, its files, its followers and what is written on it
        const swappedTime = time(guests, ["SAM"], {scheduledDate: day(20)})
        const onRecord = (name, recordId) => {
            const record = {recordEntityName: WORK, recordId}
            const seen = doing(name, HOME, RECORD + "get#RecordLinkInfo", {...record, checkOnly: true}).recordVisible
            const isTask = doing(name, HOME, T + "get#TaskAccess", {workEffortId: recordId, need: "check"}).visible
            return [seen, isTask, !doing(name, HOME, RECORD + "log#RecordNote", {...record, body: "Hello"}).error].map(Boolean)
        }
        time(childs, ["SAM"], {
            statusId: "WeComplete",
            outcomeEnumId: "ChoDone",
            doneByPartyId: id("SAM"),
            doneDate: ec.user.nowTimestamp,
            scheduledDate: day(-9)
        })
        time(childs, [], {statusId: "WeCancelled", outcomeEnumId: "ChoWithdrawn", scheduledDate: day(-1)})
        const all = (name, household) => names(listed(name, household, C + "find#Chores", "choreList", {text}))
        const mine = name =>
            listed(name, HOME, C + "find#MyChores", "occurrenceList")
                .filter(row => row.choreName.startsWith(text))
                .map(row => [row.section, row.choreName, row.isLate].join(" "))
        const past = more => listed("LEE", HOME, C + "find#ChoreOccurrences", "occurrenceList", {choreId: childs, ...more})
        const seesRow = (name, household) =>
            by(
                name,
                household,
                () =>
                    ec.entity.find(chores.CHORE).condition({choreId: childs}).count() +
                    ec.entity.find(chores.OCCURRENCE).condition({choreId: childs}).count()
            )
        const linked = (name, household, recordId) =>
            by(name, household, () =>
                ["check#ChoreVisible", "check#ChoreEditable"]
                    .map(service =>
                        ec.service
                            .sync()
                            .name(C + service)
                            .parameters({recordEntityName: chores.CHORE, recordId})
                            .call()
                    )
                    .map(out => !!(out.recordVisible || out.canChange))
            )
        const [SAM, FINN, BOB, admin] = [
            session("SAM", HOME, () => ({mine: mine("SAM"), linked: linked("SAM", HOME, childs)})),
            session("FINN", OTHER, () => ({all: all("FINN", OTHER), rows: seesRow("FINN", OTHER)})),
            session("BOB", undefined, () => ({
                all: all("BOB", undefined),
                rows: seesRow("BOB", undefined),
                linked: linked("BOB", undefined, childs)
            })),
            session("john.doe", undefined, () => ({all: all("john.doe", undefined), rows: seesRow("john.doe", undefined)}))
        ]
        const LEE = session("LEE", HOME, () => {
            const [last] = past({isOpen: false})
            return {
                all: all("LEE", HOME),
                who: whoOf("LEE"),
                record: onRecord("LEE", childTime),
                past: [
                    last.state,
                    last.doneByName,
                    last.doneDay === day(0),
                    past({isOpen: false}).length,
                    past({partyId: id("SAM")}).map(row => row.workEffortId === childTime),
                    // by the day it was done, and not with a person
                    [
                        {doneFromDate: day(0)},
                        {doneFromDate: day(1)},
                        {doneThruDate: day(-1)},
                        {doneFromDate: day(0), partyId: id("SAM")}
                    ].map(more => past(more).length)
                ],
                rows: seesRow("LEE", HOME),
                linked: linked("LEE", HOME, childs)
            }
        })
        const DAN = session("DAN", HOME, () => ({
            all: all("DAN", HOME),
            mine: mine("DAN"),
            who: whoOf("DAN"),
            records: [onRecord("DAN", childTime), onRecord("DAN", swappedTime)],
            readsNotes: households.guestTasks().includes(swappedTime),
            may: listed("DAN", HOME, C + "find#ChoreOccurrences", "occurrenceList", {isOpen: true}).find(
                row => row.workEffortId === guestTime
            ).may.release,
            rows: seesRow("DAN", HOME),
            linked: [linked("DAN", HOME, childs), linked("DAN", HOME, guests)]
        }))
        const MIA = session("MIA", HOME, () => onRecord("MIA", childTime))
        return {
            all: [LEE, DAN, FINN, BOB, admin].map(each => each.all),
            mine: [SAM.mine, DAN.mine],
            who: [LEE.who, DAN.who],
            records: [LEE.record, MIA, ...DAN.records],
            guestReadsNotes: DAN.readsNotes,
            may: DAN.may,
            past: LEE.past,
            rows: [LEE, DAN, FINN, BOB, admin].map(each => each.rows),
            linked: [SAM.linked, LEE.linked, ...DAN.linked, BOB.linked]
        }
    },
    then({all, mine, who, records, guestReadsNotes, may, past, rows, linked}) {
        all ==
            [
                "Seen by Dan,Seen by Sam,Seen by anyone,Seen by swap",
                "Seen by Dan,Seen by swap",
                "",
                "RECORD_UNAVAILABLE",
                "RECORD_UNAVAILABLE"
            ]
        mine ==
            [
                ["todo Seen by Sam true", "anyone Seen by anyone false", "done Seen by Sam false"],
                ["todo Seen by Dan false", "coming Seen by swap false"]
            ]
        who ==
            [
                [true, true, true, true, true],
                [false, false, true, true, false]
            ]
        records ==
            [
                [true, true, true],
                [false, false, false],
                [false, false, false],
                [true, true, true]
            ]
        guestReadsNotes == true
        may == true
        past == ["done", "SAM Household mode", true, 1, [true], [1, 0, 0, 0]]
        rows == [4, 0, 0, 0, 0]
        linked ==
            [
                [true, true],
                [true, false],
                [false, false],
                [true, false],
                [false, false]
            ]
    }
})

feature("every other service of tasks keeps to what each may do with a chore", {
    when() {
        const choreId = made("BOB", "Vacuum", {partyIdList: [id("SAM")]})
        const to = (name, workEffortId, statusId, isAtWork = false) =>
            refusal(name, isAtWork ? undefined : HOME, T + "set#TaskStatus", {workEffortId, statusId})
        const [first, second, third, fourth] = [["SAM"], ["SAM"], ["DAN"], ["DAN"]].map(names => time(choreId, names))
        const change = (name, fields) => refusal(name, HOME, T + "update#Task", {workEffortId: second, ...fields})
        const states = {
            ...session("LEE", HOME, () => ({
                viewer: to("LEE", first, "WeInProgress"),
                anothersSkip: to("LEE", first, "WeCancelled"),
                wordsOfOthers: change("LEE", {workEffortName: "Vacuum"})
            })),
            guest: to("DAN", first, "WeInProgress"),
            atWork: to("BOB", first, "WeComplete", true),
            administrator: to("john.doe", first, "WeComplete", true),
            // Sam does chores and arranges none
            ...session("SAM", HOME, () => ({
                own: to("SAM", first, "WeInProgress"),
                othersSkip: to("SAM", third, "WeCancelled"),
                // an end written ahead of its Done, which would then keep it
                othersEnd: refusal("SAM", HOME, T + "update#Task", {
                    workEffortId: fourth,
                    actualCompletionDate: Date.UTC(2020, 0, 1),
                    percentComplete: 50
                }),
                othersDone: to("SAM", fourth, "WeComplete")
            })),
            iDidIt: to("KIT", first, "WeComplete"),
            guestsOwn: to("DAN", third, "WeComplete")
        }
        const undone = {
            undo: refusal("KIT", HOME, T + "undo#TaskStatus", {workEffortId: first}),
            reopened: to("BOB", first, "WeInPlanning")
        }
        const alone = {
            ...session("SAM", HOME, () => ({
                words: change("SAM", {workEffortName: "Vacuum upstairs"}),
                dates: refusal("SAM", HOME, T + "set#TaskDates", {workEffortId: second, dueDay: day(1)}),
                left: refusal("SAM", HOME, W + "remove#WorkEffortParty", {workEffortId: second, partyId: id("SAM")})
            })),
            deleted: refusal("CAROL", HOME, W + "delete#WorkEffort", {workEffortId: second}),
            ...session("BOB", HOME, () => ({
                kind: change("BOB", {purposeEnumId: "WepToDo"}),
                repeats: refusal("BOB", HOME, T + "set#TaskRecurrence", {workEffortId: second, rrule: "FREQ=DAILY"}),
                given: refusal("BOB", HOME, W + "add#WorkEffortParty", {
                    workEffortId: second,
                    partyId: id("KIT"),
                    roleTypeId: "Assignee"
                }),
                copied: refusal("BOB", HOME, W + "clone#WorkEffort", {baseWorkEffortId: second}),
                under: refusal("BOB", HOME, T + "create#SimpleTask", {
                    workEffortName: "Stairs",
                    ownerPartyId: HOME,
                    parentWorkEffortId: second
                }),
                made: refusal("BOB", HOME, T + "create#Task", {
                    workEffortName: "Stairs",
                    ownerPartyId: HOME,
                    purposeEnumId: chores.PURPOSE
                })
            }))
        }
        const access = (name, household) => {
            const {visible, canUpdate, canDelete} = doing(name, household, T + "get#TaskAccess", {
                workEffortId: second,
                need: "check"
            })
            return [visible, canUpdate, canDelete].map(Boolean)
        }
        // the row itself, as CalDAV writes it for a phone, whose request names no household
        const byPhone = (name, fields) =>
            by(name, undefined, () => {
                try {
                    const write = ec.service.sync().name("update#" + WORK)
                    write
                        .parameters({workEffortId: second, ...fields})
                        .disableAuthz()
                        .call()
                    return ec.message.hasError() ? ec.message.getErrorsString() : ""
                } catch (error) {
                    return String(error.message)
                } finally {
                    ec.message.clearErrors()
                }
            }).replace(/^(?:Error: )?([A-Z_]+): [^]*$/, "$1")
        const phones = [
            ...session("ERIN", undefined, () => [
                byPhone("ERIN", {statusId: "WeComplete"}),
                byPhone("ERIN", {workEffortTypeEnumId: "WetEvent", statusId: "WeCancelled"})
            ]),
            byPhone("LEE", {statusId: "WeComplete"}),
            ...session("KIT", undefined, () => [byPhone("KIT", {ownerPartyId: id("KIT")}), byPhone("KIT", {isTemplate: "Y"})]),
            byPhone("SAM", {statusId: "WeComplete"}),
            // the end of one that is closed is nobody's to write again
            byPhone("KIT", {actualCompletionDate: 0})
        ]
        // who tapped Done for somebody else closed it, and may take it back
        const closed = {work: {statusId: "WeComplete"}, occurrence: {doneByPartyId: id("LEE"), closedByPartyId: id("SAM")}}
        const isCloser = name =>
            as(name, HOME, () => chores.valuesOf({...closed, namedIds: [], assigneeIds: [], rights: {}}).isCloser)
        return {
            phones,
            closers: [isCloser("SAM"), isCloser("LEE")],
            states,
            now: [state(first), state(third)],
            undone,
            alone,
            access: [access("SAM", HOME), access("LEE", HOME), access("DAN", HOME), access("BOB", undefined)]
        }
    },
    then({phones, closers, states, now, undone, alone, access}) {
        phones == ["PERMISSION_DENIED", "CHORES_ONLY", "PERMISSION_DENIED", "CHORES_ONLY", "CHORES_ONLY", "", "PERMISSION_DENIED"]
        closers == [true, false]
        states.viewer == "You may not change task Vacuum"
        states.anothersSkip == "You may not change task Vacuum"
        !!states.guest && !!states.atWork && !!states.administrator
        states.own == ""
        states.othersSkip == "PERMISSION_DENIED"
        states.othersEnd == "PERMISSION_DENIED"
        states.othersDone == ""
        states.iDidIt == ""
        states.guestsOwn == ""
        now == ["WeComplete", "WeComplete"]
        undone == {undo: "NOT_UNDONE_HERE", reopened: "NOT_UNDONE_HERE"}
        alone.words == ""
        !!states.wordsOfOthers
        alone.kind == "CHORES_ONLY"
        alone.dates == ""
        alone.repeats == "CHORES_ONLY"
        alone.given == "CHORES_ONLY"
        alone.left == "CHORES_ONLY"
        alone.deleted == "CHORES_ONLY"
        alone.copied == "CHORES_ONLY"
        alone.under == "CHORES_ONLY"
        alone.made == "CHORES_ONLY"
        access ==
            [
                [true, true, false],
                [true, false, false],
                [false, false, false],
                [false, false, false]
            ]
    }
})

feature("no list of tasks has a chore, but a phone's", {
    when() {
        const choreId = made("BOB", "Take out paper", {partyIdList: [id("DAN")]})
        const workEffortId = time(choreId, ["DAN", "BOB"])
        const has = (list, field) => list.some(row => row[field] === workEffortId)
        const inHome = (name, service, field, key, parameters) => has(listed(name, HOME, service, field, parameters), key)
        const task = doing("CAROL", HOME, T + "create#SimpleTask", {
            workEffortName: "A task",
            ownerPartyId: HOME,
            assignToPartyId: id("DAN")
        })
        // what Mia had as she leaves: the task waits for an organizer, and the chore for who arranges the chores
        const left = time(choreId, ["MIA"])
        const leftTask = doing("CAROL", HOME, T + "create#SimpleTask", {
            workEffortName: "Left",
            ownerPartyId: HOME,
            assignToPartyId: id("MIA")
        })
        const ended = refusal("CAROL", HOME, "mantle.party.HouseholdServices.end#Member", {
            organizationPartyId: HOME,
            endReason: "Moved out",
            householdMemberId: id("MIA") + "_" + HOME
        })
        const waiting = listed("CAROL", HOME, "mantle.party.HouseholdServices.find#UnassignedTasks", "taskList", {
            organizationPartyId: HOME
        })
        const things = listed("CAROL", HOME, "mantle.party.HouseholdOutsideServices.find#GuestThings", "guestList", {
            organizationPartyId: HOME
        })
        // what a guest may be invited to
        const invited = as("CAROL", HOME, () => {
            const {options, chosen} = ec.resource.script("component://mr-mantle/service/mantle/party/HouseholdInvited.js")
            const keys = Array.from(options(HOME, "")).map(row => row.thingKey)
            const key = keys.find(each => each.includes(task.workEffortId)) || ""
            const named = chosen(HOME, [key, key.replace(task.workEffortId, workEffortId)])
            return [!!key, keys.some(each => each.includes(workEffortId)), named.length]
        })
        const phone = as("BOB", undefined, () => {
            const was = ec.artifactExecution.disableAuthz()
            try {
                const out = ec.service
                    .sync()
                    .name("mantle.work.CalendarDavServices.get#DavObjects")
                    .parameters({collectionId: "tasks"})
                    .call()
                return JSON.stringify(Array.from(out.objectList || [])).includes(workEffortId)
            } finally {
                if (!was) ec.artifactExecution.enableAuthz()
            }
        })
        const clauses = as("BOB", HOME, () =>
            JSON.stringify(
                ec.resource
                    .script("component://mr-mantle/service/mantle/search/HomeSearch.js")
                    .clauses("MantleTask", (name, clause) => clause)
            )
        )
        return {
            mine: inHome("BOB", T + "get#MyTasks", "taskList", "workEffortId"),
            calendar: inHome("BOB", T + "get#FullCalendarData", "eventList", "id", {
                partyId: id("BOB"),
                start: day(-3),
                end: day(3)
            }),
            today: JSON.stringify(doing("BOB", HOME, W + "get#UserTodayItems", {})).includes(workEffortId),
            things: [JSON.stringify(things).includes(workEffortId), JSON.stringify(things).includes(task.workEffortId)],
            invited,
            search: clauses.split(chores.PURPOSE).length > 1,
            left: [ended, chores.assigneesOf(left), waiting.map(row => row.workEffortId).join() === leftTask.workEffortId],
            phone
        }
    },
    then({mine, calendar, today, things, invited, search, left, phone}) {
        mine == false
        calendar == false
        today == false
        things == [false, true]
        invited == [true, false, 1]
        search == true
        left == ["", [], true]
        phone == true
    }
})

feature("the chores of two parties that are one person go with their merge, and keep the party from being removed", {
    when() {
        const [alone, both] = [made("BOB", "Merged alone"), made("BOB", "Merged of both", {partyIdList: [id("LEE")]})]
        const field = ["turnPartyId", "doneByPartyId", "closedByPartyId", "lookedByPartyId"]
        const workEffortId = time(alone, [])
        const twice = id("LEE_TWICE")
        const removal = ec.resource.script("component://mr-mantle/service/mantle/party/PartyRemoval.js")
        return system(() => {
            make("mantle.party.Party", {partyId: twice, partyTypeEnumId: "PtyPerson", ownerPartyId: HOME})
            make("mantle.party.Person", {partyId: twice, firstName: "Lee", lastName: "Twice"})
            for (const choreId of [alone, both])
                make(chores.PARTICIPANT, {choreId, partyId: twice, fromDate: 0, sequenceNum: 2, awayThruDate: "2027-02-01"})
            call("update#" + chores.CHORE, {choreId: alone, lookPartyId: twice, createdByPartyId: twice})
            call("update#" + chores.OCCURRENCE, {workEffortId, ...Object.fromEntries(field.map(name => [name, twice]))})
            const refers = removal.references(twice, 100).filter(name => name.startsWith("mantle.work.chore."))
            call("mantle.party.DuplicateServices.merge#Parties", {toPartyId: id("LEE"), fromPartyId: twice})
            const [chore, occurrence] = [stored(alone), rows(chores.OCCURRENCE, {workEffortId})[0]]
            return {
                refers: refers.length,
                left: removal.references(twice, 100).filter(name => name.startsWith("mantle.work.chore.")),
                now: [chore.lookPartyId, chore.createdByPartyId, ...field.map(name => occurrence[name])].map(nameOf).join(),
                people: [people(alone), people(both)]
            }
        })
    },
    then(it) {
        it.refers == 7
        it.left == []
        it.now == "LEE,LEE,LEE,LEE,LEE,LEE"
        it.people == ["BOB,LEE", "LEE"]
    }
})
