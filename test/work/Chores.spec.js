// The chores of a household as records (service/mantle/work/Chores.js, ChoreFinds.js, ChoreAccess.js; mr-home plan/design-home-auto.md §1.1, §4.3, §10):
// who may do what with one time of a chore, who adds and changes a chore and names others on it, what each person finds, that every other service of tasks
// keeps to the same, and that no list of tasks has a chore but a phone's. Bob arranges the chores of Jones Household and works at Bob Jones Consulting, Carol
// looks after its things, Sam and Kit are children of it, Lee sees its chores and does none, Dan is a guest; Finn is of another household and Erin of the
// business alone. Nothing makes the times of a chore yet: the spec makes them.
// Run: ./moq test mr-mantle --spec Chores
const prefix = "CHR"
const HOME = prefix + "_HOME",
    OTHER = prefix + "_HOME2",
    BUSINESS = prefix + "_BUS"
const {id, system, make, organization, person, member, allow, as, grant} = ec.resource
    .script("component://mr-mantle/test/party/HouseholdFixture.js")
    .fixture({prefix, artifact: "mantle.spec.Chores", call, login})
const chores = ec.resource.script("component://mr-mantle/service/mantle/work/ChoreAccess.js")
const C = "mantle.work.ChoreServices.",
    T = "mantle.work.TaskServices.",
    W = "mantle.work.WorkEffortServices."
const WORK = "mantle.work.effort.WorkEffort"
const rows = (entity, conditions) =>
    Array.from(ec.entity.find(entity).condition(conditions).useCache(false).disableAuthz().list())
const stored = choreId => rows(chores.CHORE, {choreId})[0]
const nameOf = partyId => (partyId ? partyId.substring(prefix.length + 1) : null)
const day = offset =>
    ec.l10n.format(new Date(Number(ec.user.nowTimestamp) + offset * 86400000), "yyyy-MM-dd", null, "America/Chicago")

// A service called by a person in a household (undefined: in a business's request), and its answer or {error}
function doing(name, household, service, parameters = {}) {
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
// One time of a chore, as its services will make it
let times = 0
function time(choreId, names, {scheduledDate = day(0), statusId = "WeInPlanning", ...occurrence} = {}) {
    const workEffortId = id("TIME" + ++times)
    system(() =>
        chores.own(() => {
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
                occurrenceKey: String(times),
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
            make("moqui.security.UserGroup", {userGroupId: prefix + "_USERS", description: "Chore users"})
            grant(prefix, prefix + "_USERS", ["MANTLE_USER_ORG", "MANTLE_PRIVATE_CONTACT"])
            person("BOB", BUSINESS, [BUSINESS, HOME])
            for (const name of ["CAROL", "SAM", "KIT", "LEE"]) person(name, HOME, [HOME])
            person("DAN", "_NA_", [])
            person("FINN", OTHER, [OTHER])
            person("ERIN", BUSINESS, [BUSINESS])
            for (const name of ["BOB", "CAROL", "LEE"]) member(name, HOME, "HmkMember")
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
            make("mantle.product.asset.Asset", {assetId: id("OVEN"), assetName: "Oven", ownerPartyId: HOME})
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
                arranger: "sees,works,start,done,move,skip",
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
                guestNamed: one("BOB", "DAN"),
                outsider: one("BOB", "ERIN"),
                neighbor: one("FINN", "FINN", OTHER),
                wrongHome: store("FINN", OTHER, {choreName: "Sweep", organizationPartyId: HOME}),
                atWork: store("BOB", undefined, {choreName: "Sweep"}),
                noHome: store("BOB", null, {choreName: "Sweep"}),
                colleague: store("ERIN", undefined, {choreName: "Sweep", organizationPartyId: HOME}),
                administrator: store("john.doe", undefined, {choreName: "Sweep", organizationPartyId: HOME}),
                noName: store("BOB", HOME, {choreName: " "}),
                turnsOfOne: store("BOB", HOME, {choreName: "Sweep", assignmentEnumId: "ChaTurns", partyIdList: [id("SAM")]})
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
            again: [made1.choreId === made2.choreId, !!made1.alreadyApplied, made2.alreadyApplied],
            anothersKey: store("BOB", HOME, {choreName: "Water plants", operationKey: prefix + "-1"})
        }
    },
    then({first, kept, stale, shared, notAlone, others, anyones, again, anothersKey}) {
        first == ""
        kept == ["Tidy the desk", "Pencils too", "SAM", 2]
        stale == "REVISION_CHANGED"
        shared == ""
        notAlone == "PERMISSION_DENIED"
        others == ["PERMISSION_DENIED", "RECORD_UNAVAILABLE"]
        anyones == "PERMISSION_DENIED"
        again == [true, false, true]
        anothersKey == "RECORD_UNAVAILABLE"
    }
})

feature("a schedule is of one kind, with its days in the zone of the chore", {
    when() {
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
            whenever: fields("BOB", "Defrost", {...days, scheduleEnumId: "ChsWhenever"}),
            refused: {
                none: refused({scheduleEnumId: "ChsDays"}),
                hourly: refused({...days, rrule: "FREQ=HOURLY"}),
                timeInRule: refused({...days, rrule: "FREQ=DAILY;BYHOUR=8,18"}),
                unreadable: refused({...days, rrule: "FREQ=WEEKLY;BYDAY=XX"}),
                noInterval: refused({scheduleEnumId: "ChsAfterDone", intervalQuantity: 0, intervalUomId: "TF_day"}),
                hours: refused({scheduleEnumId: "ChsAfterDone", intervalQuantity: 2, intervalUomId: "TF_hr"}),
                time: refused({...days, dueTime: "25:00"}),
                zone: refused({...days, timeZone: "Mars/Base"})
            }
        }
    },
    then({days, firstDueDate, changed, whenever, refused}) {
        days == ["FREQ=WEEKLY;BYDAY=TU", null, null, "18:00", "ChpMovesOn"]
        firstDueDate == "2027-01-05"
        changed == [null, 3, "TF_wk", "18:00"]
        whenever == [null, null, null, null, "ChpStays"]
        refused ==
            {
                none: "SCHEDULE_REQUIRED",
                hourly: "SCHEDULE_INVALID",
                timeInRule: "SCHEDULE_INVALID",
                unreadable: "SCHEDULE_INVALID",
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
        const [last] = past({isOpen: false})
        const seesRow = (name, household) =>
            as(
                name,
                household,
                () =>
                    ec.entity.find(chores.CHORE).condition({choreId: childs}).count() +
                    ec.entity.find(chores.OCCURRENCE).condition({choreId: childs}).count()
            )
        const linked = (name, household, recordId) =>
            as(name, household, () =>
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
        return {
            all: [all("LEE", HOME), all("DAN", HOME), all("FINN", OTHER), all("BOB", undefined), all("john.doe", undefined)],
            mine: [mine("SAM"), mine("DAN")],
            may: listed("DAN", HOME, C + "find#ChoreOccurrences", "occurrenceList", {isOpen: true}).find(
                row => row.workEffortId === guestTime
            ).may.release,
            past: [
                last.state,
                last.doneByName,
                last.doneDay === day(0),
                past({isOpen: false}).length,
                past({partyId: id("SAM")}).map(row => row.workEffortId === childTime)
            ],
            rows: [
                seesRow("LEE", HOME),
                seesRow("DAN", HOME),
                seesRow("FINN", OTHER),
                seesRow("BOB", undefined),
                seesRow("john.doe", undefined)
            ],
            linked: [
                linked("SAM", HOME, childs),
                linked("LEE", HOME, childs),
                linked("DAN", HOME, childs),
                linked("DAN", HOME, guests),
                linked("BOB", undefined, childs)
            ]
        }
    },
    then({all, mine, may, past, rows, linked}) {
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
        may == true
        past == ["done", "SAM Household mode", true, 1, [true]]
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
        const [first, second, third] = [time(choreId, ["SAM"]), time(choreId, ["SAM"]), time(choreId, ["DAN"])]
        const states = {
            viewer: to("LEE", first, "WeInProgress"),
            guest: to("DAN", first, "WeInProgress"),
            anothersSkip: to("LEE", first, "WeCancelled"),
            atWork: to("BOB", first, "WeComplete", true),
            administrator: to("john.doe", first, "WeComplete", true),
            own: to("SAM", first, "WeInProgress"),
            iDidIt: to("KIT", first, "WeComplete"),
            guestsOwn: to("DAN", third, "WeComplete")
        }
        const undone = {
            undo: refusal("KIT", HOME, T + "undo#TaskStatus", {workEffortId: first}),
            reopened: to("BOB", first, "WeInPlanning")
        }
        const change = (name, fields) => refusal(name, HOME, T + "update#Task", {workEffortId: second, ...fields})
        const alone = {
            words: change("SAM", {workEffortName: "Vacuum upstairs"}),
            wordsOfOthers: change("LEE", {workEffortName: "Vacuum"}),
            kind: change("BOB", {purposeEnumId: "WepToDo"}),
            dates: refusal("SAM", HOME, T + "set#TaskDates", {workEffortId: second, dueDay: day(1)}),
            repeats: refusal("BOB", HOME, T + "set#TaskRecurrence", {workEffortId: second, rrule: "FREQ=DAILY"}),
            given: refusal("BOB", HOME, W + "add#WorkEffortParty", {
                workEffortId: second,
                partyId: id("KIT"),
                roleTypeId: "Assignee"
            }),
            left: refusal("SAM", HOME, W + "remove#WorkEffortParty", {workEffortId: second, partyId: id("SAM")}),
            deleted: refusal("CAROL", HOME, W + "delete#WorkEffort", {workEffortId: second}),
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
            as(name, undefined, () => {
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
            byPhone("ERIN", {statusId: "WeComplete"}),
            byPhone("LEE", {statusId: "WeComplete"}),
            byPhone("KIT", {ownerPartyId: id("KIT")}),
            byPhone("SAM", {statusId: "WeComplete"})
        ]
        return {
            phones,
            states,
            now: [state(first), state(third)],
            undone,
            alone,
            access: [access("SAM", HOME), access("LEE", HOME), access("DAN", HOME), access("BOB", undefined)]
        }
    },
    then({phones, states, now, undone, alone, access}) {
        phones == ["PERMISSION_DENIED", "PERMISSION_DENIED", "CHORES_ONLY", ""]
        states.viewer == "You may not change task Vacuum"
        states.anothersSkip == "You may not change task Vacuum"
        !!states.guest && !!states.atWork && !!states.administrator
        states.own == ""
        states.iDidIt == ""
        states.guestsOwn == ""
        now == ["WeComplete", "WeComplete"]
        undone == {undo: "NOT_UNDONE_HERE", reopened: "NOT_UNDONE_HERE"}
        alone.words == ""
        !!alone.wordsOfOthers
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
            phone
        }
    },
    then({mine, calendar, today, things, invited, search, phone}) {
        mine == false
        calendar == false
        today == false
        things == [false, true]
        invited == [true, false, 1]
        search == true
        phone == true
    }
})
