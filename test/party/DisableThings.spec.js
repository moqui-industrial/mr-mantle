// What waits for a new owner in a disable that an operator asks for in Admin (mantle.party.IdentityServices start#Lifecycle, and
// read#LeaverResources by the daily job): one asked for ahead is looked at again on its date; a thing that is not theirs to hand on any
// more is done with, by the job or as somebody tries to hand it on; it all stays with who has the account opened again, and what is the
// person's with who works on with another account. The owner asked is a stand-in for the app's, over real calendars. Standalone
// (LeaverThingsFixtures). A separation's things are EmploymentLeaverThings'.
// Run: ./moq test mr-mantle --spec DisableThings
const prefix = "DTHG_SPEC"
const {
    S,
    state,
    as,
    person,
    runDueJob,
    day,
    setupOwners,
    withOwners,
    nowMs,
    calendar,
    things,
    thing,
    handOn,
    statusOf,
    ownerOf,
    disable
} = ec.resource.script("component://mr-mantle/test/party/LeaverThingsFixtures.js")({prefix, tag: "dthg", title: "Disable Spec"})
const SHARE = "mantle.work.calendar.CalendarShare"
const worker = name => person(name, [state.orgA], "dthg." + name.toLowerCase())
// nobody else has the calendar from now on
const unshare = calendarId =>
    ec.entity.find(SHARE).condition({calendarId}).disableAuthz().updateAll({thruDate: ec.user.nowTimestamp})
// a disable of the person from the date on, or at once, with their calendars of the names waiting in it
const disabled = (who, date, ...names) => {
    const calendars = names.map(name => [calendar(who, name), name])
    return {operationId: disable(who, date, calendars).operationId, ids: calendars.map(([calendarId]) => calendarId)}
}
const reasonOf = (operationId, name) => thing(operationId, name).reasonCode

spec({
    setupSpec() {
        setupOwners()
    },
    cleanupSpec() {
        ec.message.clearErrors()
        ec.artifactExecution.disableAuthz()
        login("john.doe")
    }
})

feature(
    "a disable asked for ahead is looked at on its date: what nobody else uses any more is done with, and what is shared since waits",
    {
        when() {
            const who = worker("Ahead")
            const date = nowMs() + 5 * day
            const {operationId, ids} = disabled(who, date, "Team", "Room")
            unshare(ids[0])
            calendar(who, "Since")
            return withOwners("find#LeaverResources", () => {
                runDueJob([who])
                const before = things(operationId)
                runDueJob([who], date)
                return {before, onDate: things(operationId), reason: reasonOf(operationId, "Team"), status: statusOf(operationId)}
            })
        },
        then({before, onDate, reason, status}) {
            before == "Room:Waiting,Team:Waiting"
            onDate == "Room:Waiting,Since:Waiting,Team:Skipped"
            reason == "NOT_THEIRS" && status == "Attention"
        }
    }
)

feature(
    "a thing that is not theirs to hand on any more is done with as somebody hands it on, and one that is goes to its new owner",
    {
        when() {
            const who = worker("Once")
            const {operationId, ids} = disabled(who, null, "Plans", "Notes")
            unshare(ids[0])
            return withOwners("find#LeaverResources", () => {
                const [plans, notes] = ["Plans", "Notes"].map(name => handOn(operationId, name))
                return {
                    plans: [plans.applied, plans.reasonCode, plans.error].join(),
                    notes: notes.applied,
                    things: things(operationId),
                    status: statusOf(operationId),
                    owners: ids
                        .map(ownerOf)
                        .map(partyId => (partyId === who.partyId ? "who" : partyId === state.heir.partyId ? "heir" : ""))
                        .join()
                }
            })
        },
        then({plans, notes, things, status, owners}) {
            plans == "false,NOT_THEIRS,"
            notes == true
            things == "Notes:Done,Plans:Skipped"
            status == "Completed" && owners == "who,heir"
        }
    }
)

feature("what waits in the disable of an account stays with its user once it is opened again", {
    when() {
        const who = worker("Again")
        const {operationId} = disabled(who, null, "Mine")
        const before = things(operationId)
        const restored = as(state.operator.username, S + "start#Lifecycle", {
            userId: who.userId,
            kind: "restore",
            reason: "A mistake"
        })
        return {
            before,
            restored,
            after: things(operationId),
            reason: reasonOf(operationId, "Mine"),
            status: statusOf(operationId)
        }
    },
    then({before, restored, after, reason, status}) {
        before == "Mine:Waiting"
        restored.applied == true && restored.error == ""
        after == "Mine:Skipped" && reason == "RESTORED" && status == "Completed"
    }
})

feature("the calendars of a person who works on with another account stay with them as one is disabled", {
    when() {
        const who = worker("Both")
        const {operationId} = disabled(who, null, "Shared")
        call("mantle.party.PartyServices.create#PartyUserAccount", {
            partyId: who.partyId,
            emailAddress: "dthg.both.two@example.com",
            username: "dthg.both.two",
            newPassword: "Lantern-quartz-41!",
            newPasswordVerify: "Lantern-quartz-41!"
        })
        return withOwners("find#LeaverResources", () => {
            runDueJob([who])
            return {things: things(operationId), reason: reasonOf(operationId, "Shared")}
        })
    },
    then({things, reason}) {
        things == "Shared:Skipped" && reason == "STAYS"
    }
})
