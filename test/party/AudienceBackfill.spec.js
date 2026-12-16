// The M2 promise (plans/archive/Data-Model-Review.md §9 row 6): a client sees the same messages before and after the audience
// backfill. Events of each kind, a case's and a project's and neither's, carry the audience Mantle's writers give them; what a
// customer or client is shown is what the readers show, the events of audience RecExternal. Then, in a transaction that is
// rolled back, their audience is cleared as on a database from before M2 (a status update's client flag in its old column),
// crates/moqui-host/tests/fixtures/import/audience-backfill.sql is applied, and what is shown is read again and compared. The review
// codes it writes are the documented set (Request.md "The audience on existing events").
// Run: ./moq test mr-mantle --spec AudienceBackfill
const P = "AB_"
const ORG = P + "ORG"
const sql = (text, limit = 500) => ec.entity.runSqlStatement("transactional", text, limit)
const quoted = ids => ids.map(id => "'" + id + "'").join(",")
const make = (entity, values) =>
    ec.service
        .sync()
        .name("create#" + entity)
        .parameters(values)
        .disableAuthz()
        .call()

function person(partyId, roleTypeId) {
    make("mantle.party.Party", {partyId, partyTypeEnumId: "PtyPerson"})
    make("mantle.party.Person", {partyId, firstName: "Audience", lastName: partyId})
    make("mantle.party.PartyRole", {partyId, roleTypeId})
}
// the events, each with the audience its writer gives it (fixture() makes them)
const events = {
    CASE_EMAIL: "RecExternal", // a customer's message on a case
    CASE_COMMENT: "RecInternal", // a note on a case
    CASE_MESSAGE: "RecInternal", // an internal message of a case
    PROJ_EMAIL: "RecExternal", // a client's message on a project
    PROJ_COMMENT: "RecInternal", // a note on a project
    PROJ_POSTED: "RecExternal", // a status update posted for the client
    PROJ_HELD: "RecInternal", // a status update kept from the client
    OTHER_EMAIL: "RecExternal", // a customer's message on no record
    OTHER_STAFF: "RecInternal" // a message between staff on no record
}
const ids = Object.keys(events).map(key => P + key)
function fixture() {
    if (
        ec.entity
            .find("mantle.party.Party")
            .condition({partyId: P + "CUSTOMER"})
            .one()
    )
        return
    make("mantle.party.Party", {partyId: ORG, partyTypeEnumId: "PtyOrganization"})
    make("mantle.party.Organization", {partyId: ORG, organizationName: "Audience backfill"})
    make("mantle.party.PartyRole", {partyId: ORG, roleTypeId: "OrgInternal"})
    person(P + "CUSTOMER", "Customer")
    person(P + "CLIENT", "ClientManager")
    person(P + "STAFF", "Employee")
    const requestId = P + "CASE",
        workEffortId = P + "PROJECT"
    make("mantle.request.Request", {
        requestId,
        requestTypeEnumId: "RqtSupport",
        organizationPartyId: ORG,
        statusId: "ReqSubmitted"
    })
    make("mantle.request.support.CaseProfile", {requestId})
    make("mantle.work.effort.WorkEffort", {workEffortId, workEffortTypeEnumId: "WetProject", statusId: "WeInProgress"})
    make("mantle.work.effort.WorkEffortParty", {workEffortId, partyId: P + "CLIENT", roleTypeId: "ClientManager", fromDate: 0})
    const event = (key, type, fromPartyId, toPartyId) =>
        make("mantle.party.communication.CommunicationEvent", {
            communicationEventId: P + key,
            communicationEventTypeId: type,
            statusId: "CeSent",
            fromPartyId,
            toPartyId,
            entryDate: ec.user.nowTimestamp,
            audienceEnumId: events[key]
        })
    for (const [key, type, from] of [
        ["CASE_EMAIL", "Email", P + "CUSTOMER"],
        ["CASE_COMMENT", "Comment", P + "STAFF"],
        ["CASE_MESSAGE", "Message", P + "STAFF"]
    ]) {
        event(key, type, from, ORG)
        make("mantle.request.RequestCommEvent", {requestId, communicationEventId: P + key})
    }
    for (const [key, type, from] of [
        ["PROJ_EMAIL", "Email", P + "CLIENT"],
        ["PROJ_COMMENT", "Comment", P + "STAFF"],
        ["PROJ_POSTED", "StatusUpdate", P + "STAFF"],
        ["PROJ_HELD", "StatusUpdate", P + "STAFF"]
    ]) {
        event(key, type, from, ORG)
        make("mantle.work.effort.WorkEffortCommEvent", {workEffortId, communicationEventId: P + key})
    }
    for (const key of ["PROJ_POSTED", "PROJ_HELD"])
        make("mantle.work.effort.WorkEffortUpdate", {
            workEffortId,
            communicationEventId: P + key,
            updateDate: ec.user.nowTimestamp,
            audienceEnumId: events[key]
        })
    event("OTHER_EMAIL", "Email", P + "CUSTOMER", ORG)
    event("OTHER_STAFF", "Email", P + "STAFF", ORG)
}
// what a customer or client is shown of the events: those of audience RecExternal; and each event's review code
function shown() {
    const rows = sql(
        "SELECT communication_event_id, audience_enum_id FROM communication_event WHERE communication_event_id IN (" +
            quoted(ids) +
            ") ORDER BY communication_event_id"
    ).records
    return Array.from(rows)
        .filter(row => row[1] === "RecExternal")
        .map(row => row[0])
}
// the backfill's statements, run one at a time; the last one lists the review codes
function backfill() {
    // the framework checkout the runtime is in (a test run's runtime may be a copy under its runtime/tmp)
    const checkout = String(ec.factory.getRuntimePath()).replace(/\/runtime(\/.*)?$/, "")
    const location = "file:" + checkout + "/crates/moqui-host/tests/fixtures/import/audience-backfill.sql"
    const statements = String(ec.resource.getLocationText(location))
        .split(/;\s*\n/)
        .map(text => text.trim())
        .filter(text => text.replace(/--[^\n]*/g, "").trim())
    for (const statement of statements) sql(statement)
}

spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        const was = ec.artifactExecution.disableEntityEca()
        try {
            ec.transaction.runRequireNew(null, "Audience backfill fixture", () => fixture())
        } finally {
            if (!was) ec.artifactExecution.enableEntityEca()
        }
    }
})

feature("a client is shown the same messages before and after the audience backfill, with the documented review codes", {
    when() {
        ec.artifactExecution.disableAuthz()
        const before = shown()
        const suspended = ec.transaction.suspend()
        let began = false
        try {
            began = ec.transaction.begin(null)
            // the database as before M2: no audience, a status update's client flag in its own column
            sql("ALTER TABLE work_effort_update ADD COLUMN IF NOT EXISTS client_visible char(1)")
            sql(
                "UPDATE work_effort_update SET client_visible = CASE WHEN audience_enum_id = 'RecExternal' THEN 'Y' ELSE 'N' END, " +
                    "audience_enum_id = NULL WHERE communication_event_id IN (" +
                    quoted(ids) +
                    ")"
            )
            sql("UPDATE communication_event SET audience_enum_id = NULL WHERE communication_event_id IN (" + quoted(ids) + ")")
            const cleared = shown()
            backfill()
            const after = shown()
            const codes = Array.from(
                sql(
                    "SELECT DISTINCT audience_review_code FROM communication_event WHERE audience_review_code IS NOT NULL AND " +
                        "communication_event_id IN (" +
                        quoted(ids) +
                        ")"
                ).records
            ).map(row => row[0])
            const updates = Array.from(
                sql(
                    "SELECT communication_event_id, audience_enum_id FROM work_effort_update WHERE communication_event_id IN (" +
                        quoted(ids) +
                        ") ORDER BY communication_event_id"
                ).records
            ).map(row => row.join(":"))
            return {before, cleared, after, codes, updates}
        } finally {
            if (began) ec.transaction.rollback("Audience backfill compared", null)
            if (suspended) ec.transaction.resume()
        }
    },
    then({before, cleared, after, codes, updates}) {
        before == [P + "CASE_EMAIL", P + "OTHER_EMAIL", P + "PROJ_EMAIL", P + "PROJ_POSTED"]
        // cleared, nothing is shown: why the backfill runs before any reader moves to the field
        cleared.length == 0
        after == before
        // the status update kept from the client (project) and the staff message on no record (participants) are reported
        codes.sort().join() == "participants,project"
        updates == [P + "PROJ_HELD:RecInternal", P + "PROJ_POSTED:RecExternal"]
    }
})
