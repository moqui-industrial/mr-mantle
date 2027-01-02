// Notes on a record changed and deleted (mantle.party.CommunicationServices update#RecordNote, delete#RecordNote,
// check#RecordNoteAccess, delete#CommunicationEventRows; mantle.request.RequestServices update#RequestComment,
// delete#RequestComment): the author changes a note, which is marked edited and notifies only the users newly mentioned;
// another user may not change it; a user in the ADMIN group deletes another's note; a note with replies and a message
// are refused. The Mantle side of IronStone Chatter's edit and delete. The notices of a note on a confidential record type
// (ConfidentialRecordType) go to their named users alone. A user mentioned who may not open the record is told without it,
// and with it once they may (SH-UI-009). New spec, no Groovy original.
function errorOf(name, params) {
    try { call(name, params) } catch (e) { ec.message.clearErrors(); return String(e.message) }
    return null
}
function as(username, run) {
    // this spec's own users have its password
    if (username.startsWith("rn.")) login(username, "Lantern-quartz-41!")
    else login(username)
    try { return run() } finally { login("john.doe") }
}
const effectiveTime = Date.now()
const minute = 60000
const at = (minutes) => ec.user.setEffectiveTime(effectiveTime + minutes * minute)
const REQUEST = "mantle.request.Request"
const WORK = "mantle.work.effort.WorkEffort"
const SHIPMENT = "mantle.shipment.Shipment"
const JOE = "ORG_ZIZI_JD"
const requestUrl = "/qapps/Commons/Requests/RequestDetail?requestId=RN-R1"
const grants = ec.resource.script("component://mr-mantle/test/ServiceGrants.js")
let miaUserId, noteId, joeNoteId, shipmentNoteId
const ce = (id) => ec.entity.find("mantle.party.communication.CommunicationEvent").condition("communicationEventId", id).one()
const count = (entityName, fields) => ec.entity.find(entityName).condition(fields).count()
// the notices of a topic a user has about this spec's request
const notices = (userId, topic) => Array.from(ec.entity.find("moqui.security.user.NotificationMessageUser").condition("userId", userId).list())
        .map((row) => ec.entity.find("moqui.security.user.NotificationMessage").condition("notificationMessageId", row.notificationMessageId).one())
        .filter((notice) => notice && notice.topic === topic && JSON.parse(notice.messageJson || "{}").recordId === "RN-R1")
const mention = (userId, name) => `<span data-mention-id="${userId}">@${name}</span>`
// a spec-local screen whose grant (an app root's: allow, inherited, the organization filter) joe.developer and Mia hold, and a
// call from it, so a recipient's access is checked under that grant (filter#RecordVisibleUsers)
const SCREEN = "component://mr-mantle/test/party/RecordNotesScreen.xml"
function fromScreen(run) {
    ec.artifactExecution.push(SCREEN, "AT_XML_SCREEN", "AUTHZA_VIEW", false)
    try { return run() } finally { ec.artifactExecution.pop() }
}
// the notices a user has without the record (SH-UI-009), newest last
const hiddenNotices = (userId) => Array.from(ec.entity.find("moqui.security.user.NotificationMessageUser").condition("userId", userId).list())
        .map((row) => ec.entity.find("moqui.security.user.NotificationMessage").condition("notificationMessageId", row.notificationMessageId).one())
        .filter((notice) => notice && notice.topic === "ChatterMentionHidden")
        .sort((a, b) => String(a.notificationMessageId).localeCompare(String(b.notificationMessageId)))

spec({
    stepwise: true,
    setupSpec() {
        login("john.doe")
        ec.user.setEffectiveTime(effectiveTime)
    },
    setup() { ec.artifactExecution.disableAuthz() },
    cleanup() { ec.artifactExecution.enableAuthz() },
})

feature("a request, a task and a shipment with notes, and a user to mention", {
    when() {
        at(1)
        call("create#mantle.request.Request", { requestId: "RN-R1", requestName: "Record notes request", requestTypeEnumId: "RqtSupport",
                statusId: "ReqSubmitted", requestDate: ec.user.nowTimestamp })
        call("mantle.work.TaskServices.create#Task", { workEffortId: "RN-T1", workEffortName: "Record notes task" })
        call("create#mantle.shipment.Shipment", { shipmentId: "RN-S1", shipmentTypeEnumId: "ShpTpSales", statusId: "ShipInput" })
        const partyId = call("mantle.party.PartyServices.create#Person", { firstName: "Mia", lastName: "Recordnote" }).partyId
        miaUserId = call("mantle.party.PartyServices.create#PartyUserAccount", { partyId, emailAddress: "rn.mia@example.com", username: "rn.mia",
                newPassword: "Lantern-quartz-41!", newPasswordVerify: "Lantern-quartz-41!" }).userId
        call("create#moqui.security.ArtifactGroup", { artifactGroupId: "RN_SCREEN", description: "Record notes spec screen" })
        call("create#moqui.security.ArtifactGroupMember", { artifactGroupId: "RN_SCREEN", artifactName: SCREEN, artifactTypeEnumId: "AT_XML_SCREEN",
                nameIsPattern: "N", inheritAuthz: "Y" })
        call("create#moqui.security.UserGroup", { userGroupId: "RN_SCREEN_USERS", description: "Record notes spec users" })
        call("create#moqui.security.ArtifactAuthz", { artifactAuthzId: "RN_SCREEN_USERS", userGroupId: "RN_SCREEN_USERS", artifactGroupId: "RN_SCREEN",
                authzTypeEnumId: "AUTHZT_ALLOW", authzActionEnumId: "AUTHZA_ALL" })
        call("create#moqui.security.ArtifactAuthzFilter", { artifactAuthzId: "RN_SCREEN_USERS", entityFilterSetId: "MANTLE_USER_ORG" })
        // from before the run's clock, which the grant is read at
        for (const userId of [JOE, miaUserId]) call("create#moqui.security.UserGroupMember", { userGroupId: "RN_SCREEN_USERS", userId,
                fromDate: effectiveTime - 60 * minute })
        // joe.developer is on the request, so he may open it; Mia is not
        call("create#mantle.request.RequestParty", { requestId: "RN-R1", partyId: JOE, roleTypeId: "Reporter", fromDate: ec.user.nowTimestamp })
        at(2)
        noteId = fromScreen(() => call("mantle.party.CommunicationServices.log#RecordNote", { recordEntityName: REQUEST, recordId: "RN-R1",
                subject: "Access", body: `<p>Please look at the access, ${mention(JOE, "Joe Developer")}</p>`, contentType: "text/html",
                mentionUserIds: [JOE], recordUrl: requestUrl }).communicationEventId)
        at(3)
        shipmentNoteId = call("mantle.party.CommunicationServices.log#RecordNote", { recordEntityName: SHIPMENT, recordId: "RN-S1",
                body: "Packed in two boxes" }).communicationEventId
        at(4)
        joeNoteId = as("joe.developer", () => {
            ec.artifactExecution.disableAuthz()
            return call("mantle.party.CommunicationServices.log#RecordNote", { recordEntityName: WORK, recordId: "RN-T1", body: "Joe's note on the task" })
                    .communicationEventId
        })
        return { joeMentions: notices(JOE, "ChatterMention").length, note: ce(noteId), joeNote: ce(joeNoteId) }
    },
    then({ joeMentions, note, joeNote }) {
        miaUserId != null
        joeMentions == 1
        note.editedDate == null
        joeNote.fromPartyId == JOE
    },
})

// SH-UI-009: Mia, mentioned, may not open the request: she is told who mentioned her, with no record, text or link
feature("the author changes a note: the text and edited date change, the subject stays, and only the user newly mentioned is notified", {
    when() {
        at(5)
        const out = fromScreen(() => call("mantle.party.CommunicationServices.update#RecordNote", { recordEntityName: REQUEST, recordId: "RN-R1",
                communicationEventId: noteId, contentType: "text/html", mentionUserIds: [JOE, miaUserId], recordUrl: requestUrl,
                body: `<p>Please look at the access today, ${mention(JOE, "Joe Developer")} and ${mention(miaUserId, "Mia Recordnote")}</p>` }))
        const entry = call("mantle.party.CommunicationServices.get#RecordTimeline", { recordEntityName: REQUEST, recordId: "RN-R1" }).entryList
                .find((item) => item.communicationEventId === noteId)
        return { out, note: ce(noteId), joeMentions: notices(JOE, "ChatterMention").length, miaMentions: notices(miaUserId, "ChatterMention"),
            miaHidden: hiddenNotices(miaUserId), joins: count("mantle.request.RequestCommEvent", { requestId: "RN-R1", communicationEventId: noteId }), entry }
    },
    then({ out, note, joeMentions, miaMentions, miaHidden, joins, entry }) {
        out.mentionedUserIds == [miaUserId]
        out.withheldUserIds == [miaUserId]
        miaMentions.length == 0
        miaHidden.length == 1
        miaHidden[0].titleText == "John Doe mentioned you on a record"
        !miaHidden[0].titleText.includes("RN-R1") && !miaHidden[0].titleText.includes("access")
        !String(miaHidden[0].messageJson).includes("RN-R1") && !String(miaHidden[0].messageJson).includes("access")
        !miaHidden[0].linkText
        out.editedDate != null
        note.body.includes("access today")
        note.subject == "Access"
        note.fromPartyId == "EX_JOHN_DOE"
        note.editedDate != null
        joins == 1
        joeMentions == 1
        entry.editedDate != null
    },
})

// SH-UI-009: once Mia is on the request she is told of it, its text and its link; the screen named (accessScreenLocation) as a
// caller from no screen names it
feature("a user mentioned who may open the record is told of it, with its text and link", {
    when() {
        at(5)
        call("create#mantle.request.RequestParty", { requestId: "RN-R1", partyId: ec.entity.find("moqui.security.UserAccount")
                .condition("userId", miaUserId).one().partyId, roleTypeId: "Reporter", fromDate: ec.user.nowTimestamp })
        const out = call("mantle.party.CommunicationServices.notify#RecordMention", { recordEntityName: REQUEST, recordId: "RN-R1",
                mentionUserIds: [miaUserId], subject: "Access", body: "<p>Please look at the access today</p>", recordUrl: requestUrl,
                accessScreenLocation: SCREEN })
        return { out, miaMentions: notices(miaUserId, "ChatterMention"), miaHidden: hiddenNotices(miaUserId).length }
    },
    then({ out, miaMentions, miaHidden }) {
        out.notifiedUserIds == [miaUserId]
        out.withheldUserIds.length == 0
        miaMentions.length == 1
        miaMentions[0].titleText.includes("RN-R1")
        miaMentions[0].titleText.includes("Access")
        miaMentions[0].linkText == requestUrl
        miaHidden == 1
    },
})

feature("a notice has the note as text, read once, and its mail writes that as text again", {
    when() {
        const body = '<p>Use &lt;b&gt; &amp; "bold",&nbsp;it&#39;s &amp;amp; here</p><p>&lt;img src=x&gt;</p>'
        const {summary} = call("mantle.party.CommunicationServices.make#RecordNotificationMessage",
            {recordEntityName: "mantle.request.Request", recordId: "RN-R1", body}).message
        const mail = mode => ec.screen.makeTest().rootScreen("component://framework/screen/NotificationEmail.xml").renderMode(mode)
            .render("", {title: summary, topic: "ChatterMention", sentDate: ec.user.nowTimestamp}).output
        return {summary, html: mail("html"), text: mail("text")}
    },
    then({summary, html, text}) {
        summary == 'Use <b> & "bold", it\'s &amp; here <img src=x>'
        html.includes("Use &lt;b&gt; &amp; &quot;bold&quot;, it&#39;s &amp;amp; here &lt;img src=x&gt;") == true
        text.includes(summary) == true
    }
})

feature("another user may change neither the note nor it as a request comment, and it stays as it was", {
    when() {
        at(6)
        const errors = as("joe.developer", () => {
            ec.artifactExecution.disableAuthz()
            return {
                update: errorOf("mantle.party.CommunicationServices.update#RecordNote", { recordEntityName: REQUEST, recordId: "RN-R1",
                    communicationEventId: noteId, body: "<p>Joe was here</p>" }),
                comment: errorOf("mantle.request.RequestServices.update#RequestComment", { requestId: "RN-R1", communicationEventId: noteId, body: "Joe was here" }),
            }
        })
        return { errors, note: ce(noteId) }
    },
    then({ errors, note }) {
        errors.update.includes("You may change only your own notes")
        errors.comment.includes("You may change only your own comments")
        note.body.includes("access today")
        !note.body.includes("Joe was here")
    },
})

feature("a user in the ADMIN group deletes another's note with its link", {
    when() {
        at(7)
        const out = call("mantle.party.CommunicationServices.delete#RecordNote", { recordEntityName: WORK, recordId: "RN-T1", communicationEventId: joeNoteId })
        return { out, note: ce(joeNoteId), joins: count("mantle.work.effort.WorkEffortCommEvent", { communicationEventId: joeNoteId }) }
    },
    then({ out, note, joins }) {
        out.deleted
        note == null
        joins == 0
    },
})

feature("a note with a reply is not deleted until the reply is; a note on a record without its own join goes with its CommunicationEventRecord", {
    when() {
        at(8)
        const replyId = call("mantle.party.CommunicationServices.log#RecordNote", { recordEntityName: SHIPMENT, recordId: "RN-S1", body: "Three boxes now",
                parentCommEventId: shipmentNoteId }).communicationEventId
        const refused = errorOf("mantle.party.CommunicationServices.delete#RecordNote", { recordEntityName: SHIPMENT, recordId: "RN-S1",
                communicationEventId: shipmentNoteId })
        const reply = call("mantle.party.CommunicationServices.delete#RecordNote", { recordEntityName: SHIPMENT, recordId: "RN-S1", communicationEventId: replyId })
        const note = call("mantle.party.CommunicationServices.delete#RecordNote", { recordEntityName: SHIPMENT, recordId: "RN-S1", communicationEventId: shipmentNoteId })
        return { refused, reply, note, left: count("mantle.party.communication.CommunicationEventRecord", { recordEntityName: SHIPMENT, recordId: "RN-S1" }),
            gone: ce(shipmentNoteId) == null && ce(replyId) == null }
    },
    then({ refused, reply, note, left, gone }) {
        refused.includes("This note has replies")
        reply.deleted
        note.deleted
        left == 0
        gone
    },
})

feature("a message is not changed as a note, and a note is not emptied", {
    when() {
        at(9)
        const messageId = call("mantle.party.CommunicationServices.create#Message", { subject: "Sent", body: "Sent body", fromPartyId: "EX_JOHN_DOE",
                toPartyId: JOE }).communicationEventId
        call("mantle.party.CommunicationServices.link#CommunicationEventRecord", { communicationEventId: messageId, recordEntityName: REQUEST, recordId: "RN-R1" })
        return {
            message: errorOf("mantle.party.CommunicationServices.update#RecordNote", { recordEntityName: REQUEST, recordId: "RN-R1", communicationEventId: messageId,
                body: "Changed" }),
            empty: errorOf("mantle.party.CommunicationServices.update#RecordNote", { recordEntityName: REQUEST, recordId: "RN-R1", communicationEventId: noteId,
                body: "<p> </p>" }),
            sent: ce(messageId),
        }
    },
    then({ message, empty, sent }) {
        message.includes("Only a note or a comment can be changed")
        empty.includes("A note needs its text")
        sent.body == "Sent body"
    },
})

feature("a request comment: its author changes and deletes it through update#RequestComment and delete#RequestComment", {
    when() {
        at(10)
        const commentId = call("mantle.request.RequestServices.add#RequestComment", { requestId: "RN-R1", subject: "Comment", body: "First" }).communicationEventId
        const updated = call("mantle.request.RequestServices.update#RequestComment", { requestId: "RN-R1", communicationEventId: commentId, subject: "Comment",
                body: "Second" })
        const edited = ce(commentId)
        call("mantle.request.RequestServices.delete#RequestComment", { requestId: "RN-R1", communicationEventId: commentId })
        // the edited note of the request through delete#RecordNote, which goes through delete#RequestComment
        const note = call("mantle.party.CommunicationServices.delete#RecordNote", { recordEntityName: REQUEST, recordId: "RN-R1", communicationEventId: noteId })
        return { updated, edited, gone: ce(commentId) == null, note, noteGone: ce(noteId) == null,
            joins: count("mantle.request.RequestCommEvent", { requestId: "RN-R1", communicationEventId: commentId }) }
    },
    then({ updated, edited, gone, note, noteGone, joins }) {
        updated.editedDate != null
        edited.body == "Second"
        edited.fromPartyId == "EX_JOHN_DOE"
        edited.editedDate != null
        gone
        joins == 0
        note.deleted
        noteGone
    },
})

// The user's call of Nov 12, 2026 (People follow-up 1): the notices of a note on a confidential record type
// (ConfidentialRecordType: IronStone People's employment, application and qualification) go to the users told alone, so a
// subscriber to every message of ChatterMention or RecordFollow (john.doe of the ADMIN group, as Tools sets it) receives none;
// a note on another app's record (a Projects work effort) still reaches the subscriber. SH-UI-009: Mia, who may open neither
// record, is told without it each time; a subscriber is told only of what they may open (Noel, holding no screen, is not),
// and a notice nobody may open is not kept.
feature("notices of an employment note go to their named users alone; one of a project note reaches a subscriber who may open it; Mia is told without either record", {
    when() {
        at(11)
        const EMPLOYMENT = "mantle.humanres.employment.Employment"
        const noelPartyId = call("mantle.party.PartyServices.create#Person", { firstName: "Noel", lastName: "Recordnote" }).partyId
        const noelUserId = call("mantle.party.PartyServices.create#PartyUserAccount", { partyId: noelPartyId, emailAddress: "rn.noel@example.com",
                username: "rn.noel", newPassword: "Lantern-quartz-41!", newPasswordVerify: "Lantern-quartz-41!" }).userId
        call("create#moqui.security.UserGroupMember", { userGroupId: "RN_SCREEN_USERS", userId: "EX_JOHN_DOE", fromDate: effectiveTime - 60 * minute })
        const subscriptions = ["ChatterMention", "RecordFollow"].flatMap((topic) => ["EX_JOHN_DOE", noelUserId].map((userId) => ({ topic, userId })))
        for (const subscription of subscriptions)
            ec.entity.makeValue("moqui.security.user.NotificationTopicUser").setAll(subscription).set("allNotifications", "Y").create()
        call("create#mantle.record.RecordFollower", { recordEntityName: EMPLOYMENT, recordId: "RN-EMP1", userId: miaUserId,
                notifyNotes: "Y", fromDate: ec.user.nowTimestamp })
        const notify = (name, params) => call(`mantle.party.CommunicationServices.${name}`, Object.assign({ authorUserId: JOE,
                body: "<p>About the review</p>", accessScreenLocation: SCREEN }, params))
        const told = (out) => Array.from(out.notifiedUserIds || []).slice().sort().join()
        try {
            const project = notify("notify#RecordMention", { recordEntityName: WORK, recordId: "RN-T1", mentionUserIds: [miaUserId] })
            return {
                employmentMention: told(notify("notify#RecordMention", { recordEntityName: EMPLOYMENT, recordId: "RN-EMP1", mentionUserIds: [miaUserId] })),
                employmentFollow: told(notify("notify#RecordFollowers", { recordEntityName: EMPLOYMENT, recordId: "RN-EMP1", kind: "notes" })),
                named: ["RN-T1", "RN-NONE"].map((recordId) => call("mantle.party.CommunicationServices.make#RecordNotificationMessage",
                        { recordEntityName: WORK, recordId }).message.recordName),
                projectMention: told(project), projectWithheld: Array.from(project.withheldUserIds || []), noelUserId,
                kept: Array.from(ec.entity.find("moqui.security.user.NotificationMessage").condition("topic", "in", ["ChatterMention", "RecordFollow"])
                        .condition("messageJson", "like", "%RN-EMP1%").list()).length,
                confidential: call("mantle.party.CommunicationServices.check#ConfidentialRecordType", { recordEntityName: "Employment" }).confidential,
            }
        } finally {
            for (const subscription of subscriptions) ec.entity.find("moqui.security.user.NotificationTopicUser").condition(subscription).deleteAll()
        }
    },
    then({ employmentMention, employmentFollow, named, projectMention, projectWithheld, noelUserId, kept, confidential }) {
        employmentMention == miaUserId
        employmentFollow == miaUserId
        kept == 0
        // a task by its own name
        named == ["Record notes task", "Work Effort RN-NONE"]
        projectMention == ["EX_JOHN_DOE", miaUserId].sort().join()
        !projectMention.includes(noelUserId)
        projectWithheld == [miaUserId]
        confidential == true
    },
})

// ACC-UI-044: a recipient is checked under their own organization filter (setup#UserOrganizationInfo before the check, as
// their app does when they open the record): a receivables reader of the invoice's organization may open it; one of another
// organization, holding the same grants, may not.
feature("an invoice's recipients are checked under their own organization filters", {
    when() {
        at(12)
        const customerPartyId = call("mantle.party.PartyServices.create#Person", { firstName: "Cora", lastName: "Recordnote" }).partyId
        call("create#mantle.account.invoice.Invoice", { invoiceId: "RN-INV1", invoiceTypeEnumId: "InvoiceSales", fromPartyId: "ORG_ZIZI_CORP",
                toPartyId: customerPartyId, statusId: "InvoiceInProcess", currencyUomId: "USD", invoiceDate: ec.user.nowTimestamp })
        call("create#moqui.security.UserGroup", { userGroupId: "RN_AR_VIEW", description: "Record notes spec receivables readers" })
        call("create#moqui.security.UserGroupPermission", { userGroupId: "RN_AR_VIEW", userPermissionId: "RECEIVABLE_VIEW", fromDate: 0 })
        const reader = (name, organizationPartyId) => {
            const partyId = call("mantle.party.PartyServices.create#Person", { firstName: name, lastName: "Recordnote" }).partyId
            const userId = call("mantle.party.PartyServices.create#PartyUserAccount", { partyId, emailAddress: `rn.${name.toLowerCase()}@example.com`,
                    username: `rn.${name.toLowerCase()}`, newPassword: "Lantern-quartz-41!", newPasswordVerify: "Lantern-quartz-41!" }).userId
            call("create#mantle.party.PartyRelationship", { partyRelationshipId: `RN_${name.toUpperCase()}`, fromPartyId: partyId,
                    toPartyId: organizationPartyId, relationshipTypeEnumId: "PrtAgent", fromDate: 0 })
            for (const userGroupId of ["RN_SCREEN_USERS", "RN_AR_VIEW"])
                call("create#moqui.security.UserGroupMember", { userGroupId, userId, fromDate: effectiveTime - 60 * minute })
            return userId
        }
        const own = reader("Alma", "ORG_ZIZI_CORP")
        const other = reader("Bert", "ORG_ZIZI_SERVICES")
        const visible = call("mantle.party.CommunicationServices.filter#RecordVisibleUsers", { recordEntityName: "mantle.account.invoice.Invoice",
                recordId: "RN-INV1", userIds: [own, other], accessScreenLocation: SCREEN }).visibleUserIds
        return { own, visible: Array.from(visible || []) }
    },
    then({ own, visible }) {
        visible == [own]
    },
})

// A private note (mantle/work/PrivateNotes.js) on a task all three may open: John of the ADMIN group writes it, Noel holds the
// right to read private notes, Mia the right to write them alone (both this spec's own users: the rights stay after it). What Mia asks of a private note she did not write answers as
// it does for one that never was, and nothing she reads or is told says there is one.
feature("a private note of a task is its author's and those with the right to read them; to anyone else it is not there", {
    when() {
        at(13)
        const COMM = "mantle.party.CommunicationServices"
        const EVENT = "mantle.party.communication.CommunicationEvent"
        const NONE = "RN-NONE"
        const more = effectiveTime - 60 * minute
        const account = (username) => ec.entity.find("moqui.security.UserAccount").condition("username", username).one()
        const noel = account("rn.noel"), miaAccount = account("rn.mia")
        call("create#moqui.security.UserGroupMember", { userGroupId: "RN_SCREEN_USERS", userId: noel.userId, fromDate: more })
        // the services' grant is of a group of these two: one of John's would narrow what he finds in a later spec of the run
        call("create#moqui.security.UserGroup", { userGroupId: "RN_NOTE_USERS", description: "Record notes spec private note users" })
        for (const [{ userId, partyId }, userPermissionId] of [[noel, "RECORD_NOTE_PRIVATE_VIEW"], [miaAccount, "RECORD_NOTE_PRIVATE_ADD"]]) {
            const userGroupId = "RN_" + userPermissionId
            call("create#moqui.security.UserGroup", { userGroupId, description: "Record notes spec: " + userPermissionId })
            call("create#moqui.security.UserGroupPermission", { userGroupId, userPermissionId, fromDate: 0 })
            for (const id of [userGroupId, "RN_NOTE_USERS"]) call("create#moqui.security.UserGroupMember", { userGroupId: id, userId, fromDate: more })
            call("create#mantle.work.effort.WorkEffortParty", { workEffortId: "RN-T1", partyId, roleTypeId: "Assignee", statusId: "WeptAssigned", fromDate: more })
            call("create#mantle.record.RecordFollower", { recordEntityName: WORK, recordId: "RN-T1", userId, notifyNotes: "Y", fromDate: more })
        }
        grants.services("RN_NOTE_USERS", ["get#RecordTimeline", "log#RecordNote", "update#RecordNote", "delete#RecordNote", "react#RecordNote", "reply#CommunicationEvent",
            "link#CommunicationEventRecord", "get#RecordLinkInfo"].map((name) => `${COMM}.${name}`), ["MANTLE_USER_ORG", "MANTLE_PRIVATE_CONTACT"])
        const task = { recordEntityName: WORK, recordId: "RN-T1" }
        // every notice a user has, with those still being sent
        const all = (userId) => {
            assert(ec.factory.waitWorkerPoolEmpty(50), "The notices were not sent")
            return count("moqui.security.user.NotificationMessageUser", { userId })
        }
        // the bodies of the task's notes a user reads in its timeline
        const authorized = (username, run) => as(username, () => {
            ec.artifactExecution.enableAuthz()
            try { return run() } finally { ec.artifactExecution.disableAuthz() }
        })
        const timelineOf = () => Array.from(call(`${COMM}.get#RecordTimeline`, Object.assign({ kinds: "notes" }, task)).entryList)
                .filter((entry) => entry.audienceEnumId === "RecPrivate").map((entry) => entry.body)
        const reads = (username) => authorized(username, timelineOf)
        const before = { noel: all(noel.userId), mia: all(miaUserId) }
        const logged = fromScreen(() => call(`${COMM}.log#RecordNote`, Object.assign({ body: `<p>The client will not pay ${mention(miaUserId, "Mia")}</p>`,
            contentType: "text/html", isPrivate: true, mentionUserIds: [miaUserId] }, task)))
        const id = logged.communicationEventId
        const told = { noel: all(noel.userId) - before.noel, mia: all(miaUserId) - before.mia }
        const links = ["mantle.work.effort.WorkEffortCommEvent", "mantle.party.communication.CommunicationEventRecord",
            "mantle.party.communication.CommunicationEventParty"].map((entityName) => count(entityName, { communicationEventId: id }))
        // what Mia asks of the note by its id, as of an id nothing has
        const asked = (communicationEventId) => authorized("rn.mia", () => [
            errorOf(`${COMM}.update#RecordNote`, Object.assign({ communicationEventId, body: "Mine now" }, task)),
            errorOf(`${COMM}.delete#RecordNote`, Object.assign({ communicationEventId }, task)),
            errorOf(`${COMM}.react#RecordNote`, Object.assign({ communicationEventId, reactionKey: "like" }, task)),
            errorOf("mantle.work.TaskServices.update#TaskComment", { workEffortId: task.recordId, communicationEventId, body: "Mine now" }),
            errorOf("mantle.work.TaskServices.delete#TaskComment", { workEffortId: task.recordId, communicationEventId }),
            errorOf(`${COMM}.log#RecordNote`, Object.assign({ body: "An answer", parentCommEventId: communicationEventId }, task)),
            errorOf(`${COMM}.reply#CommunicationEvent`, { parentCommEventId: communicationEventId, body: "An answer" }),
            errorOf(`${COMM}.link#CommunicationEventRecord`, Object.assign({ communicationEventId }, task)),
            errorOf(`${COMM}.get#RecordLinkInfo`, { recordEntityName: EVENT, recordId: communicationEventId }),
        ].map((answer) => String(answer).split(communicationEventId).join("")))
        const mia = { note: asked(id), none: asked(NONE), reads: reads("rn.mia") }
        // a find under a grant with the filters every app has gives none, to a reader of private notes either
        const plainId = call(`${COMM}.log#RecordNote`, Object.assign({ body: "A note for all" }, task)).communicationEventId
        const found = authorized("rn.noel", () => {
            ec.artifactExecution.push(`${COMM}.get#RecordTimeline`, "AT_SERVICE", "AUTHZA_ALL", true)
            try { return [id, plainId].map((communicationEventId) => count(EVENT, { communicationEventId })) } finally { ec.artifactExecution.pop() }
        })
        // her own she reads, and not the answer to it
        const own = authorized("rn.mia", () => call(`${COMM}.log#RecordNote`, Object.assign({ body: "Mia's private note", isPrivate: true }, task)).communicationEventId)
        const answer = call(`${COMM}.log#RecordNote`, Object.assign({ body: "An answer to Mia", parentCommEventId: own }, task))
        const both = { john: timelineOf(), noel: reads("rn.noel"), mia: reads("rn.mia") }
        const noelWrites = authorized("rn.noel", () => errorOf(`${COMM}.log#RecordNote`, Object.assign({ body: "Noel's", isPrivate: true }, task)))
        const elsewhere = errorOf(`${COMM}.log#RecordNote`, { recordEntityName: REQUEST, recordId: "RN-R1", body: "Not here", isPrivate: true })
        const made = errorOf(`create#${EVENT}`, { communicationEventTypeId: "Comment", audienceEnumId: "RecPrivate", isRecordNote: "Y", body: "Made" })
        // no other service writes one, whatever it is allowed
        const written = [errorOf(`update#${EVENT}`, { communicationEventId: id, audienceEnumId: "RecInternal" }), errorOf(`delete#${EVENT}`, { communicationEventId: id })]
        const deleted = call(`${COMM}.delete#RecordNote`, Object.assign({ communicationEventId: own }, task)).deleted
        // a task deleted takes its private notes with it
        call("mantle.work.TaskServices.create#Task", { workEffortId: "RN-T2", workEffortName: "Record notes task to delete" })
        const last = call(`${COMM}.log#RecordNote`, { recordEntityName: WORK, recordId: "RN-T2", body: "Gone with its task", isPrivate: true }).communicationEventId
        call("mantle.work.WorkEffortServices.delete#WorkEffort", { workEffortId: "RN-T2" })
        // a client contact reads none, whatever else they hold and whoever wrote it
        const privateNotes = () => ec.resource.script("component://mr-mantle/service/mantle/work/PrivateNotes.js")
        authorized("rn.mia", () => call(`${COMM}.log#RecordNote`, Object.assign({ body: "Mia's, before she is a client", isPrivate: true }, task)))
        const mayRead = () => [as("rn.noel", () => privateNotes().canRead()), as("rn.mia", () => privateNotes().list("RN-T1").length)]
        const asStaff = mayRead()
        // a reaction of one who reads the note, and a file, which a private note takes none of
        const react = (username, communicationEventId, reactionKey) => authorized(username, () =>
            errorOf(`${COMM}.react#RecordNote`, Object.assign({ communicationEventId, reactionKey }, task)))
        const reacted = [react("rn.noel", id, "like"), react("rn.noel", id, "like"), react("rn.mia", plainId, "wow"), react("rn.mia", plainId, "thanks")]
        const ownReaction = errorOf(`${COMM}.react#RecordNote`, Object.assign({ communicationEventId: id, reactionKey: "like" }, task))
        const reactions = [id, plainId].map((communicationEventId) => count("mantle.forum.ForumReaction", { communicationEventId }))
        // the same one asked for again before the first is committed
        const again = { communicationEventId: plainId, reactionKey: "agree" }
        const atOnce = authorized("rn.noel", () => {
            const ask = (service) => service.name(`${COMM}.react#RecordNote`).parameters({ ...again, ...task })
            const second = ec.transaction.runUseOrBegin(null, "Not reacted", () => {
                ask(ec.service.sync()).call()
                const future = ask(ec.service.async()).callFuture()
                for (const until = Date.now() + 300; Date.now() < until; );
                return future
            })
            try { second.get(); return null } catch (error) { return String(error) }
        })
        reactions.push(count("mantle.forum.ForumReaction", again))
        const withFile = errorOf(`${COMM}.log#RecordNote`, Object.assign({ body: "With a file", isPrivate: true,
            contentFiles: [uploadedFile("plan.txt", "The plan")] }, task))
        for (const userGroupId of ["RN_RECORD_NOTE_PRIVATE_VIEW", "RN_RECORD_NOTE_PRIVATE_ADD"])
            call("create#moqui.security.UserGroupPermission", { userGroupId, userPermissionId: "PROJECT_CLIENT", fromDate: 0 })
        const asClient = mayRead().concat(react("rn.mia", plainId, "like"))
        return { noel: noel.userId, logged, told, links, mia, found, both, answer, noelWrites, elsewhere, made, written, deleted, answerAfter: ce(answer.communicationEventId),
            gone: ce(own) == null && ce(last) == null, asStaff, asClient, reacted, ownReaction, reactions, atOnce, withFile }
    },
    then({ noel, logged, told, links, mia, found, both, answer, noelWrites, elsewhere, made, written, deleted, answerAfter, gone, asStaff, asClient,
            reacted, ownReaction, reactions, atOnce, withFile }) {
        logged.isPrivate == true
        logged.mentionedUserIds == []
        logged.unreachedUserIds == [miaUserId]
        logged.notifiedFollowerUserIds == [noel]
        told == { noel: 1, mia: 0 }
        links == [0, 0, 0]
        mia.reads == []
        mia.note.map((answer, i) => [answer, mia.none[i]]).filter(([note, none]) => note !== none) == []
        !mia.note.includes("null")
        found == [0, 1]
        both.john.length == 3
        both.noel == both.john
        both.mia == ["Mia's private note"]
        answer.isPrivate == true
        noelWrites.includes("may not write private notes")
        elsewhere.includes("Only a work item has private notes")
        made.includes("AUDIENCE_INVALID")
        written.every((error) => error?.includes("not found"))
        deleted == true
        answerAfter.parentCommEventId == null
        answerAfter.rootCommEventId == null
        gone
        asStaff == [true, 1]
        asClient.slice(0, 2) == [false, 0]
        asClient[2].includes("not found")
        reacted.map((error) => error && error.includes("Choose one of the reactions")) == [null, null, true, null]
        ownReaction.includes("your own note")
        reactions == [1, 1, 1]
        atOnce == null
        withFile.includes("A private note takes no files")
    },
})
