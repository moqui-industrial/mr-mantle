// A guest with a chore (service/mantle/work/ChoreGuests.js, ChorePlaces.js; mr-home plan/design-home-auto.md §1.1): who is named on one has Chores for as long, who may put a guest
// on a chore, and an invitation offers one. Bob organizes Jones Household and arranges its chores, Carol does chores and may invite
// guests, Ruth may invite them and has no Chores, May is a member, Sam and Tim are children, Ann arranges chores and does none. Dan and Meg are guests, and so are Kit, a child
// at the Lake Household, and Ned, whose account is a child's. Gus is of no household, and Wes works with Bob at Bob Jones Consulting.
// Run: ./moq test mr-mantle --spec ChoreGuests
const prefix = "CHG"
const {
    HOME,
    WORKS,
    LAKE,
    organizations,
    id,
    system,
    make,
    person,
    allow,
    Household,
    chores,
    times,
    C,
    AT_WORK,
    rows,
    nameOf,
    by,
    said,
    add,
    chore,
    revised,
    people,
    on,
    now,
    act,
    place,
    has,
    turn,
    joins,
    daily,
    one,
    turns,
    anyone,
    written,
    job
} = ec.resource
    .script("component://mr-mantle/test/work/ChorePlacesFixture.js")
    .places({prefix, artifact: "mantle.spec.ChoreGuests", call, login, logout, signedInAgo})
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const INVITES = "mantle.party.HouseholdInvitationServices."
const OUTSIDE = "mantle.party.HouseholdOutsideServices."
const DAY = 86400000
const guestOn = (name, verb, choreId, whom = "DAN", home = HOME) =>
    said(by(name, C + verb + "#ChoreGuest", {choreId, partyId: id(whom)}, home))
const at = millis => ec.user.setEffectiveTime(millis)

spec({
    setupSpec() {
        system(() => {
            organizations()
            for (const name of ["BOB", "WES"]) person(name, WORKS, [WORKS])
            for (const name of ["CAROL", "RUTH", "SAM", "TIM", "MAY", "ANN"]) person(name, HOME, [])
            make("moqui.security.UserGroup", {userGroupId: prefix + "_GUARDED", description: "Chore guests guarded"})
            make("moqui.security.UserGroupPermission", {
                userGroupId: prefix + "_GUARDED",
                userPermissionId: "GUARDED_ACCOUNT",
                fromDate: 0
            })
            for (const name of ["DAN", "MEG", "GUS", "KIT"]) person(name, "_NA_", [])
            person("NED", "_NA_", [], [prefix + "_GUARDED"])
            joins("BOB", "Member", "ORGANIZER")
            for (const name of ["RUTH", "ANN"]) joins(name, "Member", "PLAIN")
            for (const name of ["CAROL", "MAY"]) joins(name, "Member", "MEMBER")
            for (const name of ["SAM", "TIM"]) joins(name, "Child", "CHILD")
            joins("KIT", "Child", "CHILD", LAKE)
            for (const name of ["DAN", "MEG", "KIT", "NED"]) joins(name, "Guest", "GUEST")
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

feature(
    "who arranges the chores puts a guest on one, and who may invite guests on a chore that is theirs to change, and nobody else",
    {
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
            // the other two ways to change who is on one: Tim takes no guest off by them, and nobody leaves what somebody else added to guests alone
            const onlyOn = name => ({assignmentEnumId: "ChaOne", ...one(name)})
            const keeps = (name, changes) => {
                const choreId = add("Kept with " + name, turns(name, "DAN", "MEG"))
                const answers = changes.map(more =>
                    revised(name, more.participantList ? "store#ChoreParticipants" : "store#Chore", choreId, more)
                )
                const kept = on(choreId)
                revised("BOB", "end#Chore", choreId)
                return [...answers, kept].join()
            }
            const kept = [
                keeps("TIM", [onlyOn("TIM"), anyone, people(["TIM", "MEG"]), people(["MEG", "DAN", "TIM"])]),
                keeps("CAROL", [onlyOn("DAN"), people(["DAN", "MEG"]), people(["CAROL", "MEG"])])
            ]
            const carolsGift = add("Kept by Carol", turns("CAROL", "DAN"), "CAROL")
            const given = [revised("CAROL", "store#Chore", carolsGift, {assignmentEnumId: "ChaOne", ...one("DAN")}), on(carolsGift)]
            revised("BOB", "end#Chore", carolsGift)
            return {
                kept,
                given,
                named: ["CAROL", "SAM", "ANN", "RUTH", "TIM"].map(name => names(name, one("DAN"))),
                shared: [shared("CAROL"), shared("TIM"), shared("CAROL", "MAY")],
                listed: ["CAROL", "SAM", "ANN"].map(listed),
                change: revised("SAM", "store#Chore", carols, {choreName: "Sam's"}),
                added,
                anyones: [on(open), chore(open).assignmentEnumId, now(open)],
                // a change that says nothing of its people keeps the guest who finds it
                renamed: [revised("CAROL", "store#Chore", open, {choreName: "Bring the mail in"}), on(open)],
                refused: [
                    guestOn("DAN", "remove", open),
                    guestOn("WES", "add", samsOwn, "DAN", AT_WORK),
                    guestOn("CAROL", "add", carolsOwn, "TIM")
                ],
                // somebody else's, whatever its people are
                notTheirs: [
                    guestOn("CAROL", "add", tims),
                    guestOn("SAM", "remove", bobs),
                    guestOn("SAM", "add", open, "MEG"),
                    on(tims),
                    on(bobs)
                ],
                // a child puts no child on one: who is a child at another household, or has the account of one
                children: [guestOn("SAM", "add", samsOwn, "KIT"), names("SAM", one("NED"))],
                adults: ["KIT", "NED"].map(name => guestOn("CAROL", "add", open, name)),
                bySam: [guestOn("SAM", "add", samsOwn), on(samsOwn), guestOn("SAM", "remove", samsOwn), on(samsOwn)],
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
                    ["CAROL", "SAM"].forEach(name => ending("Guest of " + name)),
                    has("DAN"))
            }
        },
        then(it) {
            const no = "PERMISSION_DENIED"
            it.named == ["yes", "yes", no, no, no]
            it.shared ==
                [
                    "yes,yes,yes,CAROL,DAN",
                    // who may invite nobody changes it, and puts no guest on it nor takes one off
                    ["yes", no, no, "TIM,DAN"].join(),
                    [no, no, no, "CAROL,DAN,MAY"].join()
                ]
            it.kept == [[no, no, no, "yes", "MEG,DAN,TIM"].join(), [no, no, "yes", "CAROL,MEG"].join()]
            it.given == ["yes", "DAN"]
            it.listed == ["CAROL,DAN,KIT,MEG,NED", "DAN,MEG,SAM", "ANN,BOB,CAROL,MAY,RUTH,SAM,TIM"]
            it.change == no
            it.added == "yes"
            it.anyones == ["DAN", "ChaAnyone", "nobody of null"]
            it.renamed == ["yes", "DAN"]
            it.refused == [no, "RECORD_UNAVAILABLE", "PARTY_UNAVAILABLE"]
            it.notTheirs == [no, no, no, "TIM", "DAN"]
            it.children == [no, no]
            it.adults == ["yes", "yes"]
            it.bySam == ["yes", "SAM,DAN", "yes", "SAM"]
            it.together == ["yes", "yes", "CAROL,DAN", "ChaTurns", "CAROL of CAROL"]
            it.alone == ["yes", "CAROL", "ChaOne", "on does"]
            it.left == "off"
        }
    }
)
const ending = choreName => {
    for (const {choreId} of rows(chores.CHORE, {organizationPartyId: HOME, choreName})) revised("BOB", "end#Chore", choreId)
}

feature(
    "an invitation offers a chore that is the inviter's to change and none of its times, and the guest's page tells of it and ends it",
    {
        when() {
            const choreId = add("Water the garden", {...daily, ...one("CAROL")}, "CAROL")
            const sams = add("Water the garden path", one("SAM"))
            const ended = add("Water the garden shed", {}, "CAROL")
            revised("CAROL", "end#Chore", ended)
            const things = name =>
                Array.from(
                    by(name, INVITES + "find#InvitationThings", {organizationPartyId: HOME, term: "water the garden"})
                        .thingList || []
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
            const {invitationUrl} = by("CAROL", INVITES + "reveal#Link", {
                householdInvitationId,
                baseUrl: "https://home.example.com"
            })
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
            const told = ["BOB", "CAROL", "SAM"].map(hers)
            const end = name => said(by(name, OUTSIDE + "end#GuestThing", {...guest, thingKey: key}))
            return {
                offered: offered.map(row => [row.kind, row.typeText, row.name, row.whereText, row.thingKey === key].join()),
                none: ["RUTH", "TIM"].map(name => things(name).length),
                refused,
                shown,
                given: [on(choreId), now(choreId), has1, on(passed)],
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
            it.told == [["chore:ID,Chore,Water the garden,true"], ["chore:ID,Chore,Water the garden,true"], []]
            it.ended == ["RECORD_UNAVAILABLE", "yes", "CAROL", "off", 0]
        }
    }
)
