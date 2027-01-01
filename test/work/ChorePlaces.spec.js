// The chores of a household as its people come and go (service/mantle/work/ChorePlaces.js, ChoreGuests.js; mr-home plan/design-home-auto.md §1.1, §11): a guest who is
// named on one has Chores for as long, an invitation offers a chore, somebody who leaves has no turn any more, a person without an account gets one, and a chore is
// found by its name. Bob organizes Jones Household and arranges its chores, Carol does chores and may invite guests, Ruth may invite them and has no Chores, Sam and
// Tim are children, Dan and Meg are guests, and Gran has no account. Gus, Erin and Kit are of no household, and Wes works with Bob at Bob Jones Consulting.
// Run: ./moq test mr-mantle --spec ChorePlaces
const prefix = "CHP"
const [HOME, WORKS] = [prefix + "_HOME", prefix + "_WORKS"]
const Household = () => ec.resource.script("component://mr-mantle/service/mantle/party/Household.js")
const chores = ec.resource.script("component://mr-mantle/service/mantle/work/ChoreAccess.js")
const times = ec.resource.script("component://mr-mantle/service/mantle/work/ChoreTimes.js")
const {id, system, make, organization, person, allow, as, grant} = ec.resource
    .script("component://mr-mantle/test/party/HouseholdFixture.js")
    .fixture({prefix, artifact: "mantle.spec.ChorePlaces", call, login})
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const C = "mantle.work.ChoreServices."
const INVITES = "mantle.party.HouseholdInvitationServices."
const OUTSIDE = "mantle.party.HouseholdOutsideServices."
const S = "mantle.party.HouseholdServices."
const MEMBER = "mantle.party.HouseholdMember"
const WORK = "mantle.work.effort.WorkEffort"
const HELP = "mantle.work.effort.WorkHelpRequest"
const DAY = 86400000
const AT_WORK = "at work"
const rows = (entity, conditions, orderBy = null) =>
    Array.from(ec.entity.find(entity).condition(conditions).orderBy(orderBy).useCache(false).disableAuthz().list())
const open = list => list.filter(row => row.thruDate == null)
const nameOf = partyId => (partyId ? partyId.substring(prefix.length + 1) : null)
const codeOf = error => String(error || "").replace(/^[^]*?\b([A-Z]+_[A-Z_]+): [^]*$/, "$1")
// A service as a person in the household, just signed in: its answer, or {error: the code of its refusal}
const by = (name, service, parameters = {}, home = HOME) =>
    as(name, home === AT_WORK ? undefined : home, () => {
        signedInAgo(0)
        try {
            const out = call(service, parameters) || {}
            return ec.message.hasError() ? {error: codeOf(ec.message.getErrorsString().trim())} : out
        } catch (error) {
            return {error: codeOf(error.message)}
        } finally {
            ec.message.clearErrors()
        }
    })
const said = ({error}) => error || "yes"
function add(choreName, more = {}, name = "BOB") {
    const {error, choreId} = by(name, C + "store#Chore", {choreName, ...more})
    if (error) throw new Error(choreName + ": " + error)
    return choreId
}
const chore = choreId => rows(chores.CHORE, {choreId})[0]
const revised = (name, service, choreId, more = {}) =>
    said(by(name, C + service, {choreId, expectedRevision: String(chore(choreId).revision), ...more}))
const people = names => ({participantList: names.map(name => ({partyId: id(name)}))})
const on = choreId =>
    open(rows(chores.PARTICIPANT, {choreId}, "sequenceNum"))
        .map(row => nameOf(row.partyId))
        .join()
const who = workEffortId => chores.assigneesOf(workEffortId).map(nameOf).sort().join("+") || "nobody"
const time = workEffortId => rows(chores.OCCURRENCE, {workEffortId})[0]
const task = workEffortId => rows(WORK, {workEffortId})[0]
// Who has the open time of a chore, and whose turn it is
const now = choreId => {
    const workEffortId = times.openOf(choreId)
    return workEffortId ? who(workEffortId) + " of " + nameOf(time(workEffortId).turnPartyId) : ""
}
const act = (name, verb, workEffortId, more = {}) => said(by(name, C + verb + "#ChoreOccurrence", {workEffortId, ...more}))
const place = name => open(rows(MEMBER, {organizationPartyId: HOME, partyId: id(name)}))[0]
// Whether Chores is on for somebody, and whether they may do chores
function has(name) {
    const member = place(name)
    const app =
        member && open(rows("mantle.party.HouseholdMemberApp", {householdMemberId: member.householdMemberId, appKey: "Chores"}))
    const held = {organizationPartyId: HOME, userId: id(name), userPermissionId: "CHORE_DO"}
    return [app?.length ? "on" : "off", open(rows("mantle.party.OrganizationPermission", held)).length ? "does" : ""]
        .join(" ")
        .trim()
}
const turn = (name, isOn) =>
    said(
        by("BOB", S + "store#MemberApps", {
            organizationPartyId: HOME,
            householdMemberId: place(name).householdMemberId,
            appList: [{appKey: "Chores", on: isOn}]
        })
    )
const joins = (name, kind, bundle) =>
    Household().join({
        organizationPartyId: HOME,
        partyId: id(name),
        memberKindEnumId: "Hmk" + kind,
        householdBundleId: prefix + "_" + bundle
    })
const leaves = name =>
    said(
        by("BOB", S + "end#Member", {
            organizationPartyId: HOME,
            householdMemberId: place(name).householdMemberId,
            endReason: "Moved"
        })
    )
const daily = {scheduleEnumId: "ChsDays", rrule: "FREQ=DAILY"}
const one = name => ({partyIdList: [id(name)]})
const turns = (...names) => ({assignmentEnumId: "ChaTurns", partyIdList: names.map(id)})
const anyone = {assignmentEnumId: "ChaAnyone"}
const at = millis => ec.user.setEffectiveTime(millis)
function job(name = C + "run#ChoreAdvance") {
    logout()
    try {
        ec.service.sync().name(name).call()
    } finally {
        login("john.doe")
    }
}

spec({
    setupSpec() {
        system(() => {
            organization(HOME, "Jones Household", true)
            organization(WORKS, "Bob Jones Consulting", false)
            make("mantle.party.HouseholdProfile", {organizationPartyId: HOME})
            make("moqui.security.UserGroup", {userGroupId: prefix + "_USERS", description: "Chore places users"})
            grant(prefix, prefix + "_USERS", ["MANTLE_USER_ORG"])
            const bundle = (name, kind, permissions, appKeys) => {
                const householdBundleId = prefix + "_" + name
                make("mantle.party.HouseholdBundle", {householdBundleId, memberKindEnumId: "Hmk" + kind, description: name})
                for (const userPermissionId of permissions)
                    make("mantle.party.HouseholdBundlePermission", {
                        householdBundleId,
                        userPermissionId,
                        appKey: userPermissionId.startsWith("CHORE_") ? "Chores" : null
                    })
                for (const word of appKeys)
                    make("mantle.party.HouseholdBundleApp", {
                        householdBundleId,
                        appKey: word.replace("?", ""),
                        isOptional: word.startsWith("?") ? "Y" : "N"
                    })
            }
            const home = names => names.map(name => "HOUSEHOLD_" + name)
            const [SEE, DO, EDIT] = ["CHORE_VIEW", "CHORE_DO", "CHORE_EDIT"]
            bundle(
                "ORGANIZER",
                "Member",
                [...home(["VIEW", "MEMBER_MANAGE", "ACCESS_MANAGE", "GUEST_INVITE"]), SEE, DO, EDIT],
                ["Chores"]
            )
            bundle("MEMBER", "Member", [...home(["VIEW", "GUEST_INVITE"]), SEE, DO], ["Chores"])
            bundle("PLAIN", "Member", [...home(["VIEW", "GUEST_INVITE"]), SEE, DO], ["?Chores"])
            bundle("CHILD", "Child", [...home(["VIEW"]), SEE, DO], ["Chores"])
            bundle("GUEST", "Guest", [DO], ["?Chores"])
            person("BOB", WORKS, [WORKS])
            person("WES", WORKS, [WORKS])
            for (const name of ["CAROL", "RUTH", "SAM", "TIM", "LEO", "MAY"]) person(name, HOME, [])
            for (const name of ["DAN", "MEG", "GUS", "ERIN", "KIT"]) person(name, "_NA_", [])
            make("mantle.party.Party", {partyId: id("GRAN"), partyTypeEnumId: "PtyPerson", ownerPartyId: HOME})
            make("mantle.party.Person", {partyId: id("GRAN"), firstName: "Gran", lastName: "Jones"})
            joins("BOB", "Member", "ORGANIZER")
            joins("RUTH", "Member", "PLAIN")
            for (const name of ["CAROL", "LEO", "MAY", "GRAN"]) joins(name, "Member", "MEMBER")
            for (const name of ["SAM", "TIM"]) joins(name, "Child", "CHILD")
            for (const name of ["DAN", "MEG"]) joins(name, "Guest", "GUEST")
            // nobody else may look at the work of the others
            allow("LEO", HOME, "CHORE_ACCEPT")
        })
    },
    cleanup() {
        at(null)
    }
})

feature("a guest has Chores from the first chore that names them to the last, and keeps what an organizer switched by hand", {
    when() {
        const steps = [has("DAN")]
        const step = (answer, name = "DAN") => steps.push([answer, has(name)].join(", "))
        const first = add("Water the plants", one("DAN"))
        step("first")
        const second = add("Feed the fish", turns("SAM", "TIM"))
        step(revised("BOB", "store#ChoreParticipants", second, people(["SAM", "TIM", "DAN"])))
        step(revised("BOB", "end#Chore", first))
        step(revised("BOB", "pause#Chore", second))
        step(revised("BOB", "store#ChoreParticipants", second, people(["SAM", "TIM"])))
        const third = add("Sweep the porch", one("DAN"))
        step(said(by("BOB", C + "delete#Chore", {choreId: third, expectedRevision: String(chore(third).revision)})))
        // what an organizer turned off stays off as a chore is only written again, and what they turned on stays without one
        const fourth = add("Rake the leaves", one("DAN"))
        step(turn("DAN", false))
        step(revised("BOB", "store#Chore", fourth, {choreName: "Rake the lawn"}))
        step(turn("DAN", true))
        step(revised("BOB", "end#Chore", fourth))
        turn("DAN", false)
        // a Done ends the last one, and can be taken back for a day; the job looks after that
        const today = lib.calendarDateText(ec.user.nowDate)
        const last = add("Return the ladder", {...one("MEG"), ...daily, rrule: "FREQ=DAILY;COUNT=1", firstDueDate: today})
        step(act("MEG", "complete", times.openOf(last)), "MEG")
        job()
        step("the job", "MEG")
        at(Date.now() + 4 * DAY)
        job()
        step(chore(last).statusId, "MEG")
        return {steps, sams: has("SAM")}
    },
    then({steps, sams}) {
        steps ==
            [
                "off",
                "first, on does",
                "yes, on does",
                "yes, on does",
                "yes, on does",
                "yes, off",
                "yes, off",
                "yes, off",
                "yes, off",
                "yes, on does",
                "yes, on does",
                "yes, on does",
                "the job, on does",
                "ChoreEnded, off"
            ]
        sams == "on does"
    }
})

feature("who arranges the chores puts a guest on one, and who does chores and may invite guests, and nobody else", {
    when() {
        const names = (name, more, choreName = "Guest of " + name) => said(by(name, C + "store#Chore", {choreName, ...more}))
        const carols = add("Carry the wood", one("DAN"), "CAROL")
        const samsOwn = add("Walk the dog", {}, "SAM")
        const listed = name =>
            Array.from(by(name, C + "find#ChorePeople").nameList || [], row => nameOf(row.partyId))
                .sort()
                .join()
        const open = add("Bring in the mail", anyone, "CAROL")
        const guest = (name, verb, choreId, home) => said(by(name, C + verb + "#ChoreGuest", {choreId, partyId: id("DAN")}, home))
        const added = guest("CAROL", "add", open)
        return {
            named: ["BOB", "CAROL", "RUTH", "SAM", "DAN"].map(name => names(name, one("DAN"))),
            others: names("CAROL", turns("CAROL", "SAM")),
            listed: ["CAROL", "SAM"].map(listed),
            changes: [
                revised("CAROL", "store#Chore", carols, {choreName: "Carry wood"}),
                revised("SAM", "store#Chore", carols, {choreName: "Sam's"}),
                revised("DAN", "store#Chore", carols, {choreName: "Dan's"})
            ],
            added,
            anyones: [on(open), chore(open).assignmentEnumId, now(open)],
            // a change that says nothing of its people keeps the guest who finds it
            kept: [revised("CAROL", "store#Chore", open, {choreName: "Bring the mail in"}), on(open)],
            refused: [
                guest("SAM", "add", samsOwn),
                guest("RUTH", "add", samsOwn),
                guest("DAN", "remove", open),
                guest("WES", "add", samsOwn, AT_WORK),
                said(by("CAROL", C + "add#ChoreGuest", {choreId: samsOwn, partyId: id("TIM")}))
            ],
            together: [
                guest("CAROL", "add", samsOwn),
                guest("CAROL", "add", samsOwn),
                on(samsOwn),
                chore(samsOwn).assignmentEnumId,
                now(samsOwn)
            ],
            apart: [guest("CAROL", "remove", samsOwn), on(samsOwn), chore(samsOwn).assignmentEnumId, has("DAN")],
            left:
                (revised("BOB", "end#Chore", carols),
                revised("BOB", "end#Chore", open),
                ending("Guest of BOB"),
                ending("Guest of CAROL"),
                has("DAN"))
        }
    },
    then(it) {
        it.named == ["yes", "yes", "PERMISSION_DENIED", "PERMISSION_DENIED", "PERMISSION_DENIED"]
        it.others == "PERMISSION_DENIED"
        it.listed == ["CAROL,DAN,MEG", "SAM"]
        it.changes == ["yes", "PERMISSION_DENIED", "PERMISSION_DENIED"]
        it.added == "yes"
        it.anyones == ["DAN", "ChaAnyone", "nobody of null"]
        it.kept == ["yes", "DAN"]
        it.refused == ["PERMISSION_DENIED", "RECORD_UNAVAILABLE", "PERMISSION_DENIED", "RECORD_UNAVAILABLE", "PARTY_UNAVAILABLE"]
        it.together == ["yes", "yes", "SAM,DAN", "ChaTurns", "SAM of SAM"]
        it.apart == ["yes", "SAM", "ChaOne", "on does"]
        it.left == "off"
    }
})
const ending = choreName => {
    for (const {choreId} of rows(chores.CHORE, {organizationPartyId: HOME, choreName})) revised("BOB", "end#Chore", choreId)
}

feature("an invitation offers a chore and none of its times, and the guest's page tells of it and ends it", {
    when() {
        const choreId = add("Water the garden", {...daily, ...one("SAM")})
        const ended = add("Water the garden shed", one("SAM"))
        revised("BOB", "end#Chore", ended)
        const things = (name, more = {}) =>
            Array.from(
                by(name, INVITES + "find#InvitationThings", {organizationPartyId: HOME, term: "water the garden", ...more})
                    .thingList || []
            )
        const offered = things("CAROL")
        const key = "chore:" + choreId
        const invite = thingKey =>
            by("CAROL", INVITES + "invite#Person", {
                organizationPartyId: HOME,
                firstName: "Gus",
                lastName: "Jones",
                memberKindEnumId: "HmkGuest",
                householdBundleId: prefix + "_GUEST",
                thingList: [{thingKey}]
            })
        const refused = [ended, times.openOf(choreId)].map(recordId => invite("chore:" + recordId).error)
        const {householdInvitationId} = invite(key)
        const {invitationUrl} = by("CAROL", INVITES + "reveal#Link", {householdInvitationId, baseUrl: "https://home.example.com"})
        login(id("GUS"))
        const token = invitationUrl.split("/h/")[1]
        const shown = Array.from(
            call(INVITES + "get#InvitationSummary", {token}).thingList,
            row => row.typeText + ": " + row.name
        )
        call(INVITES + "accept#Invitation", {token})
        login("john.doe")
        const guest = {organizationPartyId: HOME, householdMemberId: place("GUS").householdMemberId}
        const hers = name =>
            Array.from(by(name, OUTSIDE + "find#GuestThings", guest).guestList[0].thingList, row =>
                [row.thingKey.replace(choreId, "ID"), row.typeText, row.name, row.canEnd].join()
            )
        const has1 = has("GUS")
        const found = Array.from(by("GUS", C + "find#Chores").choreList, row => row.choreName)
        const told = ["BOB", "CAROL", "MAY", "SAM"].map(hers)
        const end = name => said(by(name, OUTSIDE + "end#GuestThing", {...guest, thingKey: key}))
        return {
            offered: offered.map(row => [row.kind, row.typeText, row.name, row.whereText, row.thingKey === key].join()),
            none: ["RUTH", "SAM"].map(name => things(name).length),
            refused,
            shown,
            given: [on(choreId), now(choreId), has1],
            found,
            told,
            ended: [end("SAM"), end("CAROL"), on(choreId), has("GUS"), hers("BOB").length]
        }
    },
    then(it) {
        it.offered == ["chore,Chore,Water the garden,in turn with who does it,true"]
        it.none == [0, 0]
        it.refused == ["THING_UNAVAILABLE", "THING_UNAVAILABLE"]
        it.shown == ["Chore: Water the garden"]
        it.given == ["SAM,GUS", "SAM of SAM", "on does"]
        it.found == ["Water the garden"]
        it.told == [["chore:ID,Chore,Water the garden,true"], ["chore:ID,Chore,Water the garden,true"], [], []]
        it.ended == ["RECORD_UNAVAILABLE", "yes", "SAM", "off", 0]
    }
})

feature(
    "who leaves has no turn, reminder, look or question of a chore any more, what they did stays, and coming back brings nothing back",
    {
        when() {
            const round = add("Wash the dishes", {...daily, ...turns("SAM", "LEO", "TIM")})
            const [sams, leosTime] = ["SAM", "LEO"].map(name => {
                const workEffortId = times.openOf(round)
                act(name, "complete", workEffortId)
                return workEffortId
            })
            // whose turn it is when they go, one that they took, one that they began and asked about, and one whose work they look at
            act("BOB", "reopen", leosTime)
            const lawn = add("Mow the lawn", {...daily, dueTime: "23:00", ...one("LEO")})
            by("LEO", C + "store#ChoreReminder", {choreId: lawn, reminderMinutes: 60, reminderMethodEnumId: "WermNotification"})
            const bin = add("Empty the bin", anyone)
            act("LEO", "take", times.openOf(bin))
            const fence = add("Paint the fence", {...daily, ...turns("LEO", "SAM")})
            act("LEO", "start", times.openOf(fence))
            by("LEO", C + "ask#ChoreQuestion", {
                workEffortId: times.openOf(fence),
                helpKindEnumId: "WhkSwap",
                askedPartyId: id("CAROL")
            })
            const oven = add("Clean the oven", {
                ...one("SAM"),
                lookRequired: "Y",
                lookReason: "Is it off?",
                lookPartyId: id("LEO")
            })
            act("SAM", "start", times.openOf(oven))
            const look = by("SAM", C + "ask#ChoreQuestion", {
                workEffortId: times.openOf(oven),
                helpKindEnumId: "WhkReview"
            }).workHelpRequestId
            const snow = add("Shovel the snow", one("LEO"))
            revised("BOB", "end#Chore", snow)
            const mine = [round, lawn, bin, fence, oven]
            const state = () => ({
                chores: mine.map(choreId => [on(choreId), now(choreId)].join("; ")),
                reminders: rows(WORK + "Reminder", {partyId: id("LEO")}).filter(row => times.openOf(lawn) === row.workEffortId)
                    .length,
                questions: mine.flatMap(choreId => open(rows(HELP, {recordId: times.openOf(choreId)}))).length
            })
            const before = state()
            const openIds = mine.map(times.openOf).join()
            const left = leaves("LEO")
            const after = state()
            const needs = name => {
                const {choreList, error} = by(name, C + "find#UnassignedChores", {organizationPartyId: HOME})
                return error || Array.from(choreList, row => [row.choreName, row.formerName].join()).join("; ")
            }
            const told = {
                needs: ["BOB", "CAROL"].map(needs),
                isSame: openIds === mine.map(times.openOf).join(),
                fence: task(times.openOf(fence)).statusId,
                looks: [
                    chore(oven).lookPartyId,
                    rows(HELP, {workHelpRequestId: look})[0].askedPartyId,
                    act("SAM", "skip", times.openOf(oven))
                ],
                turns: chore(fence).assignmentEnumId,
                did: [time(leosTime), time(sams)].map(row => nameOf(row.doneByPartyId)),
                snow: [chore(snow).statusId, on(snow)]
            }
            // somebody is put on it, and the one who was away is a member again
            revised("BOB", "store#ChoreParticipants", lawn, people(["SAM"]))
            system(() => joins("LEO", "Member", "MEMBER"))
            return {before, left, after, told, again: state(), needed: needs("BOB"), has: has("LEO")}
        },
        then({before, left, after, told, again, needed, has}) {
            before.chores ==
                ["SAM,LEO,TIM; LEO of LEO", "LEO; LEO of LEO", "; LEO of null", "LEO,SAM; LEO of LEO", "SAM; SAM of SAM"]
            before.reminders == 1
            before.questions == 2
            left == "yes"
            after.chores == ["SAM,TIM; TIM of TIM", "; nobody of null", "; nobody of null", "SAM; SAM of SAM", "SAM; SAM of SAM"]
            after.reminders == 0
            // the look that they alone could give is asked of anyone, and the work can be skipped
            after.questions == 1
            told ==
                {
                    needs: ["Empty the bin,LEO Household mode; Mow the lawn,LEO Household mode", "PERMISSION_DENIED"],
                    isSame: true,
                    fence: "WeInPlanning",
                    looks: [null, null, "yes"],
                    turns: "ChaOne",
                    did: [null, "SAM"],
                    snow: ["ChoreEnded", ""]
                }
            again.chores == ["SAM,TIM; TIM of TIM", "SAM; SAM of SAM", "; nobody of null", "SAM; SAM of SAM", "SAM; SAM of SAM"]
            needed == ""
            has == "on does"
        }
    }
)

feature(
    "with an account of their own a person has the turns, the looks and the past of the place that was made for them, in that household alone",
    {
        when() {
            system(() => ["ERIN", "CAROL"].map(name => allow(name, HOME, "CHORE_ACCEPT")))
            const garden = add("Weed the beds", {...daily, ...turns("SAM", "GRAN")})
            const sams = times.openOf(garden)
            act("SAM", "complete", sams)
            const grans = times.openOf(garden)
            act("BOB", "complete", grans, {doneByPartyId: id("GRAN")})
            act("SAM", "complete", times.openOf(garden))
            const taken = add("Shake the rugs", anyone)
            act("BOB", "give", times.openOf(taken), {toPartyId: id("GRAN")})
            // Gran was said to have done this one, which was given back to do and is ready to look at
            const windows = add("Clean the windows", {...turns("SAM", "GRAN"), lookRequired: "Y", lookReason: "Are they dry?"})
            const window = times.openOf(windows)
            system(() =>
                chores.own(() => {
                    for (const name of ["GRAN", "SAM"])
                        call("update#" + chores.OCCURRENCE, {workEffortId: window, doneByPartyId: id(name)})
                    call("update#" + chores.OCCURRENCE, {workEffortId: window, doneByPartyId: null})
                })
            )
            act("SAM", "start", window)
            const question = by("SAM", C + "ask#ChoreQuestion", {
                workEffortId: window,
                helpKindEnumId: "WhkReview"
            }).workHelpRequestId
            const state = () => [
                [on(garden), now(garden), who(grans), nameOf(time(grans).doneByPartyId)].join("; "),
                [on(taken), now(taken)].join("; "),
                on(windows)
            ]
            const before = state()
            const member = place("GRAN")
            system(() => ec.transaction.runRequireNew(null, null, () => Household().takePlace(member, id("ERIN"))))
            const looks = ["ERIN", "CAROL"].map(name =>
                said(by(name, C + "answer#ChoreQuestion", {workHelpRequestId: question, isAgreed: true}))
            )
            const left = [chores.PARTICIPANT, WORK + "Party"].map(entity => rows(entity, {partyId: id("GRAN")}).length)
            return {before, after: state(), looks, left, has: has("ERIN"), found: by("ERIN", C + "find#MyChores").error || ""}
        },
        then({before, after, looks, left, has, found}) {
            before == ["SAM,GRAN; GRAN of GRAN; GRAN; GRAN", "; GRAN of null", "SAM,GRAN"]
            after == ["SAM,ERIN; ERIN of ERIN; ERIN; ERIN", "; ERIN of null", "SAM,ERIN"]
            // who was said to have done it does not look at it, whoever they are now
            looks == ["PERMISSION_DENIED", "yes"]
            left == [0, 0]
            has == "on does"
            found == ""
        }
    }
)

feature(
    "a member who becomes a guest keeps the chores and with them the app, but not one that was turned off, and the other way",
    {
        when() {
            const choreId = add("Polish the shoes", turns("MAY", "SAM"))
            const change = (kind, bundle) =>
                said(
                    by("BOB", S + "change#MemberKind", {
                        organizationPartyId: HOME,
                        householdMemberId: place("MAY").householdMemberId,
                        memberKindEnumId: "Hmk" + kind,
                        householdBundleId: prefix + "_" + bundle
                    })
                )
            const guest = [change("Guest", "GUEST"), on(choreId), has("MAY")]
            const member = [change("Member", "PLAIN"), on(choreId), has("MAY")]
            const off = [turn("MAY", false), change("Guest", "GUEST"), on(choreId), has("MAY")]
            // the next chore is a thing that is given
            add("Fold the towels", one("MAY"))
            const next = has("MAY")
            // the last day of a guest
            const {householdMemberId} = place("MAY")
            system(() => call("update#" + MEMBER, {householdMemberId, untilDate: Date.now() - 1000}))
            job(S + "end#PastGuests")
            const ended = [!place("MAY"), on(choreId), now(choreId), has("MAY")]
            return {guest, member, off, next, ended}
        },
        then({guest, member, off, next, ended}) {
            guest == ["yes", "MAY,SAM", "on does"]
            member == ["yes", "MAY,SAM", "on does"]
            off == ["yes", "yes", "MAY,SAM", "off"]
            next == "on does"
            ended == [true, "SAM", "SAM of SAM", "off"]
        }
    }
)

feature("a chore is found by its name, by who sees it, the ended ones last", {
    when() {
        const [bread, cake] = [add("Bake 100% bread", one("SAM")), add("Bake a cake", one("DAN"))]
        revised("BOB", "end#Chore", bread)
        const found = (name, text, home) => {
            const {choreList, error} = by(name, C + "search#Chores", {text}, home)
            return error || Array.from(choreList, row => row.choreName + (row.statusId === "ChoreEnded" ? " (ended)" : "")).join()
        }
        const some = by("BOB", C + "search#Chores", {text: "bake", limit: 1})
        return {
            found: ["BOB", "CAROL", "SAM", "RUTH", "DAN"].map(name => found(name, "BAKE")),
            words: [found("BOB", "100%"), found("BOB", "%"), found("BOB", "")],
            work: found("WES", "bake", AT_WORK),
            some: [some.choreList.length, some.hasMore]
        }
    },
    then(it) {
        const all = "Bake a cake,Bake 100% bread (ended)"
        it.found == [all, all, all, "", "Bake a cake"]
        it.words == ["Bake 100% bread (ended)", "Bake 100% bread (ended)", ""]
        it.work == "RECORD_UNAVAILABLE"
        it.some == [1, true]
    }
})

feature("who leaves, or takes a place, while the chore is done: both come through, and the next one has the next time", {
    when() {
        const work = (threadNum, {choreId, calls, HOME}) => {
            const until = test => {
                for (let i = 0; i < 300 && !test(); i++) sleep(10)
                return test()
            }
            const sql = "SELECT count(DISTINCT pid) FROM pg_locks WHERE NOT granted"
            const waiting = () => Number(ec.entity.runSqlStatement("transactional", sql, 1).records[0][0])
            const script = path => ec.resource.script("component://mr-mantle/service/mantle/" + path)
            const held = ec.cache.getCache("mantle.spec.chorePlaces")
            const [username, service, parameters] = threadNum ? calls[threadNum - 1] : ["john.doe"]
            login(username)
            ec.artifactExecution.disableAuthz()
            try {
                if (!threadNum)
                    return ec.transaction.runRequireNew(30, "Not held", () => {
                        script("work/ChoreTimes.js").holdChore(choreId)
                        held.put(choreId, 1)
                        return until(() => waiting() >= calls.length)
                    })
                until(() => held.get(choreId))
                if (username !== "john.doe") script("Access.js").enterHousehold(HOME)
                signedInAgo(0)
                return ec.transaction.runRequireNew(30, "Not done", () => {
                    if (service === "takePlace") script("party/Household.js").takePlace(...parameters)
                    else ec.service.sync().name(service).parameters(parameters).disableAuthz().call()
                    if (ec.message.hasError()) throw new Error(ec.message.getErrorsString())
                    return true
                })
            } catch (error) {
                ec.message.clearErrors()
                return String(error.message).slice(0, 200)
            }
        }
        const both = (choreName, name, callOf) => {
            system(() => {
                make("mantle.party.Party", {partyId: id(name), partyTypeEnumId: "PtyPerson", ownerPartyId: HOME})
                make("mantle.party.Person", {partyId: id(name), firstName: name, lastName: "Jones"})
                joins(name, "Member", "MEMBER")
            })
            const choreId = add(choreName, {...daily, ...turns("TIM", name)})
            const first = times.openOf(choreId)
            const done = [id("TIM"), C + "complete#ChoreOccurrence", {workEffortId: first}]
            const about = {choreId, HOME, calls: [done, callOf(place(name))]}
            const came = Array.from(parallel(3, work, about, {timeout: 30, transaction: false}))
            return [came.join(), time(first).outcomeEnumId, on(choreId), now(choreId)].join("; ")
        }
        const left = both("Dust the shelves", "IDA", ({householdMemberId}) => [
            id("BOB"),
            S + "end#Member",
            {organizationPartyId: HOME, householdMemberId, endReason: "Moved"}
        ])
        return {left, taken: both("Dust the lamps", "ROY", member => ["john.doe", "takePlace", [member.getMap(), id("KIT")]])}
    },
    then({left, taken}) {
        left == "true,true,true; ChoDone; TIM; TIM of TIM"
        taken == "true,true,true; ChoDone; TIM,KIT; KIT of KIT"
    }
})
