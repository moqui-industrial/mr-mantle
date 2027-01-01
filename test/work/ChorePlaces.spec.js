// The chores of a household as its people come and go (service/mantle/work/ChorePlaces.js, ChoreGuests.js; mr-home plan/design-home-auto.md §1.1, §11): a guest who is
// named on one has Chores for as long, an invitation offers a chore, somebody who leaves has no turn any more, a person without an account gets one, and a chore is
// found by its name. Bob organizes Jones Household and arranges its chores, Carol does chores and may invite guests, Ruth may invite them and has no Chores, Sam and
// Tim are children, Ann arranges chores and does none, Dan and Meg are guests, and so are Kit, a child at the Lake Household, and Ned, whose account is a child's. Gran has no
// account, and a place at the lake too. Gus, Erin and Pat are of no household, and Wes works with Bob at Bob Jones Consulting.
// Run: ./moq test mr-mantle --spec ChorePlaces
const prefix = "CHP"
const [HOME, WORKS, LAKE] = ["_HOME", "_WORKS", "_LAKE"].map(name => prefix + name)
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
const joins = (name, kind, bundle, organizationPartyId = HOME) =>
    Household().join({
        organizationPartyId,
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
const guestOn = (name, verb, choreId, whom = "DAN", home = HOME) =>
    said(by(name, C + verb + "#ChoreGuest", {choreId, partyId: id(whom)}, home))
const daily = {scheduleEnumId: "ChsDays", rrule: "FREQ=DAILY"}
const one = name => ({partyIdList: [id(name)]})
const turns = (...names) => ({assignmentEnumId: "ChaTurns", partyIdList: names.map(id)})
const anyone = {assignmentEnumId: "ChaAnyone"}
// As the chores' own services write, in a transaction
const written = body => system(() => ec.transaction.runRequireNew(null, null, () => chores.own(body)))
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
            organization(LAKE, "Lake Household", true)
            for (const organizationPartyId of [HOME, LAKE]) make("mantle.party.HouseholdProfile", {organizationPartyId})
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
            for (const name of ["CAROL", "RUTH", "SAM", "TIM", "LEO", "MAY", "ANN"]) person(name, HOME, [])
            make("moqui.security.UserGroup", {userGroupId: prefix + "_GUARDED", description: "Chore places guarded"})
            make("moqui.security.UserGroupPermission", {
                userGroupId: prefix + "_GUARDED",
                userPermissionId: "GUARDED_ACCOUNT",
                fromDate: 0
            })
            for (const name of ["DAN", "MEG", "GUS", "ERIN", "PAT", "KIT"]) person(name, "_NA_", [])
            person("NED", "_NA_", [], [prefix + "_GUARDED"])
            make("mantle.party.Party", {partyId: id("GRAN"), partyTypeEnumId: "PtyPerson", ownerPartyId: HOME})
            make("mantle.party.Person", {partyId: id("GRAN"), firstName: "Gran", lastName: "Jones"})
            joins("BOB", "Member", "ORGANIZER")
            for (const name of ["RUTH", "ANN"]) joins(name, "Member", "PLAIN")
            for (const name of ["CAROL", "LEO", "MAY", "GRAN"]) joins(name, "Member", "MEMBER")
            for (const name of ["SAM", "TIM"]) joins(name, "Child", "CHILD")
            joins("KIT", "Child", "CHILD", LAKE)
            joins("GRAN", "Member", "MEMBER", LAKE)
            for (const name of ["DAN", "MEG", "KIT", "NED"]) joins(name, "Guest", "GUEST")
            // nobody else may look at the work of the others
            allow("LEO", HOME, "CHORE_ACCEPT")
            allow("SAM", HOME, "HOUSEHOLD_GUEST_INVITE")
            for (const permission of ["CHORE_VIEW", "CHORE_EDIT"]) allow("ANN", HOME, permission)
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
        // what an organizer turned off stays off until the next chore or time is given, which no Undo is, and what they turned on stays without a chore
        const today = lib.calendarDateText(ec.user.nowDate)
        const once = {...daily, rrule: "FREQ=DAILY;COUNT=1", firstDueDate: today}
        const leaves = add("Rake the leaves", {...one("NED"), ...once})
        step("leaves", "NED")
        step(turn("NED", false), "NED")
        step(revised("BOB", "store#Chore", leaves, {choreName: "Rake the lawn"}), "NED")
        const raked = times.openOf(leaves)
        act("BOB", "complete", raked, {doneByPartyId: id("NED")})
        step([act("BOB", "reopen", raked), now(leaves)].join(), "NED")
        const moss = add("Scrape the moss", turns("SAM", "NED"))
        step("moss", "NED")
        turn("NED", false)
        for (const verb of ["pause", "resume"]) revised("BOB", verb + "#Chore", moss)
        job()
        step("resumed", "NED")
        // who does no chores gives nobody Chores with a time
        for (const name of ["ANN", "BOB"]) step(act(name, "give", times.openOf(moss), {toPartyId: id("NED")}), "NED")
        turn("NED", false)
        step(guestOn("BOB", "remove", moss, "NED"), "NED")
        step(guestOn("BOB", "add", moss, "NED"), "NED")
        for (const isOn of [false, true]) step(turn("NED", isOn), "NED")
        for (const choreId of [leaves, moss]) revised("BOB", "end#Chore", choreId)
        step("ended", "NED")
        // a Done ends the last one, and can be taken back for a day; the job looks after that
        const last = add("Return the ladder", {...one("MEG"), ...once})
        step(act("MEG", "complete", times.openOf(last)), "MEG")
        job()
        step("the job", "MEG")
        at(Date.now() + 4 * DAY)
        job()
        step(chore(last).statusId, "MEG")
        at(null)
        // also where another chore of theirs ends meanwhile
        const [hedge, other] = [add("Cut the hedge", {...one("KIT"), ...once}), add("Carry the boxes", one("KIT"))]
        const cut = times.openOf(hedge)
        act("KIT", "complete", cut)
        step(revised("BOB", "end#Chore", other), "KIT")
        step(act("KIT", "reopen", cut), "KIT")
        // an Undo brings back what the rule had turned off
        act("KIT", "complete", cut)
        written(() => Household().keepApp(place("KIT"), "Chores", {isWanted: false}))
        step("by the rule", "KIT")
        step(act("BOB", "reopen", cut), "KIT")
        revised("BOB", "end#Chore", hedge)
        // one time that they were given and that somebody else closed for them comes back to them, who are on the chore no more
        const lamps = add("Dust the lamps", {...daily, ...turns("SAM", "KIT")})
        const dusted = times.openOf(lamps)
        act("BOB", "give", dusted, {toPartyId: id("KIT")})
        act("BOB", "complete", dusted, {doneByPartyId: id("KIT")})
        step(guestOn("BOB", "remove", lamps, "KIT"), "KIT")
        step([act("BOB", "reopen", dusted), now(lamps)].join(), "KIT")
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
                "leaves, on does",
                "yes, off",
                "yes, off",
                "yes,NED of NED, off",
                "moss, on does",
                "resumed, off",
                "PARTY_UNAVAILABLE, off",
                "yes, on does",
                "yes, off",
                "yes, on does",
                "yes, off",
                "yes, on does",
                "ended, on does",
                "yes, on does",
                "the job, on does",
                "ChoreEnded, off",
                "yes, on does",
                "yes, on does",
                "by the rule, off",
                "yes, on does",
                "yes, on does",
                "yes,KIT of SAM, on does"
            ]
        sams == "on does"
    }
})

feature("who arranges the chores puts a guest on one, and who may invite guests on a chore that is theirs to change, and nobody else", {
    when() {
        const names = (name, more, choreName = "Guest of " + name) => said(by(name, C + "store#Chore", {choreName, ...more}))
        const carols = add("Carry the wood", one("DAN"), "CAROL")
        const carolsOwn = add("Stack the wood", {}, "CAROL")
        const samsOwn = add("Walk the dog", {}, "SAM")
        const [tims, bobs] = [add("Brush the dog", {}, "TIM"), add("Fill the bath", one("DAN"))]
        const listed = name =>
            Array.from(by(name, C + "find#ChorePeople").nameList || [], row => nameOf(row.partyId))
                .sort()
                .join()
        const open = add("Bring in the mail", anyone, "CAROL")
        const added = guestOn("CAROL", "add", open)
        // one that Bob added, with the two and a guest on it, and one with another member too
        const shared = (name, ...others) => {
            const choreId = add("Shared with " + name, turns(name, "DAN", ...others))
            const answers = [
                revised(name, "store#Chore", choreId, {instructions: "Gently"}),
                guestOn(name, "remove", choreId),
                guestOn(name, "add", choreId),
                on(choreId)
            ]
            revised("BOB", "end#Chore", choreId)
            return answers.join()
        }
        return {
            named: ["BOB", "CAROL", "SAM", "ANN", "RUTH", "TIM", "DAN"].map(name => names(name, one("DAN"))),
            others: names("CAROL", turns("CAROL", "SAM")),
            shared: [shared("CAROL"), shared("SAM"), shared("TIM"), shared("CAROL", "MAY"), shared("SAM", "MAY")],
            listed: ["CAROL", "SAM", "ANN", "TIM"].map(listed),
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
                guestOn("ANN", "add", samsOwn),
                guestOn("RUTH", "add", samsOwn),
                guestOn("DAN", "remove", open),
                guestOn("WES", "add", samsOwn, "DAN", AT_WORK),
                guestOn("CAROL", "add", carolsOwn, "TIM")
            ],
            // somebody else's, whatever its people are
            notTheirs: [
                ...["CAROL", "SAM"].map(name => guestOn(name, "add", tims)),
                ...["CAROL", "SAM"].map(name => guestOn(name, "remove", bobs)),
                guestOn("SAM", "add", open, "MEG"),
                on(tims),
                on(bobs)
            ],
            // a child puts no child on one: who is a child at another household, or has the account of one
            children: ["KIT", "NED"].flatMap(name => [guestOn("SAM", "add", samsOwn, name), names("SAM", one(name))]),
            adults: ["KIT", "NED"].map(name => guestOn("CAROL", "add", carolsOwn, name)),
            bySam: [guestOn("SAM", "add", samsOwn), on(samsOwn), guestOn("SAM", "remove", samsOwn), on(samsOwn)],
            apart: ["KIT", "NED"].map(name => guestOn("CAROL", "remove", carolsOwn, name)),
            together: [
                guestOn("CAROL", "add", carolsOwn),
                guestOn("CAROL", "add", carolsOwn),
                on(carolsOwn),
                chore(carolsOwn).assignmentEnumId,
                now(carolsOwn)
            ],
            alone: [guestOn("CAROL", "remove", carolsOwn), on(carolsOwn), chore(carolsOwn).assignmentEnumId, has("DAN")],
            left:
                ([carols, open, bobs].forEach(choreId => revised("BOB", "end#Chore", choreId)),
                ["BOB", "CAROL", "SAM"].forEach(name => ending("Guest of " + name)),
                has("DAN"))
        }
    },
    then(it) {
        const no = "PERMISSION_DENIED"
        it.named == ["yes", "yes", "yes", no, no, no, no]
        it.others == no
        it.shared ==
            [
                "yes,yes,yes,CAROL,DAN",
                "yes,yes,yes,SAM,DAN",
                // who may invite nobody changes it, and puts no guest on it nor takes one off
                ["yes", no, no, "TIM,DAN"].join(),
                [no, no, no, "CAROL,DAN,MAY"].join(),
                [no, no, no, "SAM,DAN,MAY"].join()
            ]
        it.listed == ["CAROL,DAN,KIT,MEG,NED", "DAN,MEG,SAM", "ANN,BOB,CAROL,GRAN,LEO,MAY,RUTH,SAM,TIM", "TIM"]
        it.changes == ["yes", no, no]
        it.added == "yes"
        it.anyones == ["DAN", "ChaAnyone", "nobody of null"]
        it.kept == ["yes", "DAN"]
        it.refused == [no, "RECORD_UNAVAILABLE", no, "RECORD_UNAVAILABLE", "PARTY_UNAVAILABLE"]
        it.notTheirs == [no, no, no, no, no, "TIM", "DAN"]
        it.children == [no, no, no, no]
        it.adults == ["yes", "yes"]
        it.bySam == ["yes", "SAM,DAN", "yes", "SAM"]
        it.apart == ["yes", "yes"]
        it.together == ["yes", "yes", "CAROL,DAN", "ChaTurns", "CAROL of CAROL"]
        it.alone == ["yes", "CAROL", "ChaOne", "on does"]
        it.left == "off"
    }
})
const ending = choreName => {
    for (const {choreId} of rows(chores.CHORE, {organizationPartyId: HOME, choreName})) revised("BOB", "end#Chore", choreId)
}

feature("an invitation offers a chore that is the inviter's to change and none of its times, and the guest's page tells of it and ends it", {
    when() {
        const choreId = add("Water the garden", {...daily, ...one("CAROL")}, "CAROL")
        const sams = add("Water the garden path", one("SAM"))
        const ended = add("Water the garden shed", {}, "CAROL")
        revised("CAROL", "end#Chore", ended)
        const things = name =>
            Array.from(
                by(name, INVITES + "find#InvitationThings", {organizationPartyId: HOME, term: "water the garden"}).thingList || []
            )
        const offered = things("CAROL")
        const key = "chore:" + choreId
        const invite = (...recordIds) =>
            by("CAROL", INVITES + "invite#Person", {
                organizationPartyId: HOME,
                firstName: "Gus",
                lastName: "Jones",
                memberKindEnumId: "HmkGuest",
                householdBundleId: prefix + "_GUEST",
                thingList: recordIds.map(recordId => ({thingKey: "chore:" + recordId}))
            })
        const refused = [ended, sams, times.openOf(choreId)].map(recordId => invite(recordId).error)
        // one that is somebody else's by the time that it is accepted
        const passed = add("Water the garden trough", {}, "CAROL")
        const {householdInvitationId} = invite(choreId, passed)
        revised("BOB", "store#ChoreParticipants", passed, people(["SAM"]))
        const {invitationUrl} = by("CAROL", INVITES + "reveal#Link", {householdInvitationId, baseUrl: "https://home.example.com"})
        login(id("GUS"))
        const token = invitationUrl.split("/h/")[1]
        const {thingList, appKeys} = call(INVITES + "get#InvitationSummary", {token})
        const shown = [...Array.from(thingList, row => row.typeText + ": " + row.name), Array.from(appKeys).join()]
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
            none: ["RUTH", "TIM"].map(name => things(name).length),
            refused,
            shown,
            given: [on(choreId), now(choreId), has1, on(passed)],
            found,
            told,
            ended: [end("SAM"), end("CAROL"), on(choreId), has("GUS"), hers("BOB").length]
        }
    },
    then(it) {
        it.offered == ["chore,Chore,Water the garden,in turn with who does it,true"]
        it.none == [0, 0]
        it.refused == ["THING_UNAVAILABLE", "THING_UNAVAILABLE", "THING_UNAVAILABLE"]
        it.shown == ["Chore: Water the garden", "Chores"]
        it.given == ["CAROL,GUS", "CAROL of CAROL", "on does", "SAM"]
        it.found == ["Water the garden"]
        it.told == [["chore:ID,Chore,Water the garden,true"], ["chore:ID,Chore,Water the garden,true"], [], []]
        it.ended == ["RECORD_UNAVAILABLE", "yes", "CAROL", "off", 0]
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
            // one that they had by a swap, one that somebody gave them, and one for anyone that they gave back long before
            const [desk, socks, shelf] = [
                add("Tidy the desk", {...daily, ...one("SAM")}),
                add("Sort the socks", {...daily, ...one("SAM")}),
                add("Dust the shelf", anyone)
            ]
            const {workHelpRequestId} = by("SAM", C + "ask#ChoreQuestion", {
                workEffortId: times.openOf(desk),
                helpKindEnumId: "WhkSwap",
                askedPartyId: id("LEO")
            })
            by("LEO", C + "answer#ChoreQuestion", {workHelpRequestId, isAgreed: true})
            act("BOB", "give", times.openOf(socks), {toPartyId: id("LEO")})
            for (const verb of ["take", "release"]) act("LEO", verb, times.openOf(shelf))
            const had = [desk, socks, shelf].map(now)
            const notices = () =>
                ["SAM", "CAROL"].map(name => rows("moqui.security.user.NotificationMessageUser", {userId: id(name)}).length).join()
            const noticed = notices()
            const before = state()
            const openIds = mine.map(times.openOf).join()
            const left = leaves("LEO")
            const after = state()
            const needs = name => {
                const {choreList, error} = by(name, C + "find#UnassignedChores", {organizationPartyId: HOME})
                return error || Array.from(choreList, row => [row.choreName, row.formerName].join()).join("; ")
            }
            const told = {
                had,
                back: [desk, socks, shelf].map(now),
                isQuiet: noticed === notices(),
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
                    had: ["LEO of SAM", "LEO of SAM", "nobody of null"],
                    // the swap goes back to whose turn it is
                    back: ["SAM of SAM", "nobody of SAM", "nobody of null"],
                    isQuiet: true,
                    needs: [
                        "Empty the bin,LEO Household mode; Mow the lawn,LEO Household mode; Sort the socks,LEO Household mode",
                        "PERMISSION_DENIED"
                    ],
                    isSame: true,
                    fence: "WeInPlanning",
                    looks: [null, null, "yes"],
                    turns: "ChaOne",
                    did: [null, "SAM"],
                    snow: ["ChoreEnded", ""]
                }
            again.chores == ["SAM,TIM; TIM of TIM", "SAM; SAM of SAM", "; nobody of null", "SAM; SAM of SAM", "SAM; SAM of SAM"]
            // nobody has taken them, and who had them is here again and was not given them back
            needed == "Empty the bin,LEO Household mode; Sort the socks,LEO Household mode"
            has == "on does"
        }
    }
)

feature(
    "with an account of their own a person has the turns, the looks and the past of the place that was made for them, in that household alone",
    {
        when() {
            system(() => ["ERIN", "CAROL"].map(name => allow(name, HOME, "CHORE_ACCEPT")))
            // of the same person at another household nothing changes
            const boat = by("KIT", C + "store#Chore", {choreName: "Bail the boat", ...daily}, LAKE).choreId
            written(() => {
                const [kits] = rows(chores.PARTICIPANT, {choreId: boat})
                call("update#" + chores.PARTICIPANT, {...kits.getMap(), thruDate: Date.now()})
                make(chores.PARTICIPANT, {choreId: boat, partyId: id("GRAN"), fromDate: Date.now(), sequenceNum: 1})
                times.settle(boat)
            })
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
                on(windows),
                [on(boat), now(boat)].join("; ")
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
            before == ["SAM,GRAN; GRAN of GRAN; GRAN; GRAN", "; GRAN of null", "SAM,GRAN", "GRAN; GRAN of GRAN"]
            after == ["SAM,ERIN; ERIN of ERIN; ERIN; ERIN", "; ERIN of null", "SAM,ERIN", "GRAN; GRAN of GRAN"]
            // who was said to have done it does not look at it, whoever they are now
            looks == ["PERMISSION_DENIED", "yes"]
            // those of the other household
            left == [1, 1]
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

feature("a chore is found by who has Chores in the household's own request, no more of them than were asked for", {
    when() {
        add("Bake 100% bread", one("SAM"))
        add("Bake a cake", one("DAN"))
        const found = (name, text, home) => {
            const {choreList, error} = by(name, C + "search#Chores", {text}, home)
            return error || Array.from(choreList, row => row.choreName).join()
        }
        const some = by("BOB", C + "search#Chores", {text: "bake", limit: 1})
        return {
            found: ["SAM", "RUTH"].map(name => found(name, "BAKE")),
            words: [found("BOB", "100%"), found("BOB", "")],
            work: found("WES", "bake", AT_WORK),
            some: [some.choreList.length, some.hasMore]
        }
    },
    then(it) {
        it.found == ["Bake 100% bread,Bake a cake", ""]
        it.words == ["Bake 100% bread", ""]
        it.work == "RECORD_UNAVAILABLE"
        it.some == [1, true]
    }
})

feature("what is given to somebody, or taken or swapped by them, as their place ends is not theirs afterwards, and the job lets go of one that is", {
    when() {
        const work = (threadNum, {first, second, key, HOME}) => {
            const until = (test, tries) => {
                for (let i = 0; i < tries && !test(); i++) sleep(10)
            }
            const sql = "SELECT count(DISTINCT pid) FROM pg_locks WHERE NOT granted"
            const waiting = () => Number(ec.entity.runSqlStatement("transactional", sql, 1).records[0][0])
            const done = ec.cache.getCache("mantle.spec.choreGiven")
            const [username, service, parameters] = threadNum ? second : first
            if (threadNum) until(() => done.get(key), 500)
            login(username)
            ec.artifactExecution.disableAuthz()
            try {
                ec.resource.script("component://mr-mantle/service/mantle/Access.js").enterHousehold(HOME)
                signedInAgo(0)
                return ec.transaction.runRequireNew(30, "Not done", () => {
                    ec.service.sync().name(service).parameters(parameters).disableAuthz().call()
                    if (ec.message.hasError()) throw new Error(ec.message.getErrorsString())
                    if (threadNum) return true
                    // done and not committed, until the other waits for it or is through
                    done.put(key, 1)
                    until(() => waiting() > 0, 100)
                    return true
                })
            } catch (error) {
                return String(error.message).slice(0, 200)
            } finally {
                // what follows the commit of one whose place has ended by then is not for here
                ec.message.clearErrors()
            }
        }
        const joined = name => {
            system(() => {
                person(name, HOME, [])
                joins(name, "Member", "MEMBER")
            })
            return place(name).householdMemberId
        }
        const given = (choreName, name, more, callOf) => {
            const householdMemberId = joined(name)
            const choreId = add(choreName, {...daily, ...more})
            const first = callOf(times.openOf(choreId))
            const second = [id("BOB"), S + "end#Member", {organizationPartyId: HOME, householdMemberId, endReason: "Moved"}]
            const about = {first, second, key: choreName, HOME}
            const came = Array.from(parallel(2, work, about, {timeout: 30, transaction: false}))
            return [came.join(), !!place(name), now(choreId)].join("; ")
        }
        const give = given("Iron the shirts", "UMA", one("SAM"), workEffortId => [
            id("BOB"),
            C + "give#ChoreOccurrence",
            {workEffortId, toPartyId: id("UMA")}
        ])
        const take = given("Iron the sheets", "VIC", anyone, workEffortId => [
            id("VIC"),
            C + "take#ChoreOccurrence",
            {workEffortId}
        ])
        const start = given("Iron the towels", "XAN", anyone, workEffortId => [
            id("XAN"),
            C + "start#ChoreOccurrence",
            {workEffortId}
        ])
        const swap = given("Iron the socks", "ZOE", one("SAM"), workEffortId => {
            const question = {workEffortId, helpKindEnumId: "WhkSwap", askedPartyId: id("ZOE")}
            const {workHelpRequestId} = by("SAM", C + "ask#ChoreQuestion", question)
            return [id("ZOE"), C + "answer#ChoreQuestion", {workHelpRequestId, isAgreed: true}]
        })
        // one of somebody who is gone, and one that they help with, as if neither had been held
        const householdMemberId = joined("YUL")
        const [late, helped] = [add("Press the shirts", {...daily, ...one("SAM")}), add("Press the sheets", {...daily, ...one("SAM")})]
        written(() => {
            const openId = times.openOf(late)
            times.take(times.assignees(openId), ec.user.nowTimestamp)
            times.give(openId, id("YUL"))
            times.give(times.openOf(helped), id("YUL"), {expectationEnumId: times.HELPS})
            call("update#" + MEMBER, {householdMemberId, thruDate: ec.user.nowTimestamp})
        })
        const before = [late, helped].map(now)
        job()
        const needs = Array.from(
            by("BOB", C + "find#UnassignedChores", {organizationPartyId: HOME}).choreList,
            row => row.choreName
        ).filter(choreName => /^(Iron|Press)/.test(choreName))
        return {give, take, start, swap, before, after: [late, helped].map(now), needs}
    },
    then(it) {
        it.give == "true,true; false; nobody of SAM"
        it.take == "true,true; false; nobody of null"
        it.start == "true,true; false; nobody of null"
        it.swap == "true,true; false; SAM of SAM"
        it.before == ["YUL of SAM", "SAM+YUL of SAM"]
        it.after == ["nobody of SAM", "SAM of SAM"]
        it.needs == ["Iron the sheets", "Iron the shirts", "Iron the towels", "Press the shirts"]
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
        return {left, taken: both("Dust the lamps", "ROY", member => ["john.doe", "takePlace", [member.getMap(), id("PAT")]])}
    },
    then({left, taken}) {
        left == "true,true,true; ChoDone; TIM; TIM of TIM"
        taken == "true,true,true; ChoDone; TIM,PAT; PAT of PAT"
    }
})
