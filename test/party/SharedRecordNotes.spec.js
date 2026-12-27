// An internal note on a record two internal organizations share (an invoice that is one's receivable and the other's
// payable, a payment between them, an order one sells to the other) is its writer's organization's alone (mr-moqui
// plans/archive/Big-Reviews1.md 2.6, Q5): the note stores the writer's organization (noteWriterOrganizationPartyId) and the
// organization filters show it to that organization's staff and to a grant with no organization filter (ADMIN's). A
// note for the other side (RecExternal) and a note with no writer's organization (one written before, or by no user)
// keep the record's visibility.
const prefix = "SRN"
const orgA = prefix + "_ORG_A",
    orgB = prefix + "_ORG_B"
const artifact = "mantle.spec.SharedRecordNotes"
// a spec-local screen the users' grant covers, for a notice's check of who may open the record (filter#RecordVisibleUsers)
const SCREEN = "component://mr-mantle/test/party/SharedRecordNotesScreen.xml"
const EVENT = "mantle.party.communication.CommunicationEvent"
const INVOICE = "mantle.account.invoice.Invoice"
const PAYMENT = "mantle.account.payment.Payment"
const ORDER = "mantle.order.OrderHeader"
const notes = () => ec.resource.script("component://mr-mantle/service/mantle/record/RecordNotes.js")
const make = (entity, values) => call("create#" + entity, values)
const users = {}
const records = {}
const ids = {}

function system(action) {
    login("john.doe")
    const was = ec.artifactExecution.disableAuthz()
    try {
        return action()
    } finally {
        if (!was) ec.artifactExecution.enableAuthz()
    }
}
function clearOrganizations() {
    for (const name of ["userOrgIds", "filterOrgIds", "activeOrgId"]) ec.user.context.remove(name)
}
function user(kind, organizationPartyIds, grantGroupId) {
    const id = prefix + "_" + kind.toUpperCase()
    make("mantle.party.Party", {partyId: id, partyTypeEnumId: "PtyPerson"})
    make("mantle.party.Person", {partyId: id, firstName: "Shared notes", lastName: kind})
    for (const toPartyId of organizationPartyIds)
        make("mantle.party.PartyRelationship", {
            fromPartyId: id,
            toPartyId,
            relationshipTypeEnumId: "PrtAgent",
            toRoleTypeId: "OrgInternal",
            fromDate: 0
        })
    make("moqui.security.UserAccount", {
        userId: id,
        username: id,
        partyId: id,
        currentPassword: "16ac58bbfa332c1c55bd98b53e60720bfa90d394",
        passwordHashType: "SHA"
    })
    make("moqui.security.UserGroupMember", {userId: id, userGroupId: grantGroupId, fromDate: 0})
    return id
}
function grant(groupId, authzTypeEnumId, entityFilterSetId) {
    make("moqui.security.UserGroup", {userGroupId: groupId, description: "Shared notes grant " + groupId})
    make("moqui.security.ArtifactAuthz", {
        artifactAuthzId: groupId,
        userGroupId: groupId,
        artifactGroupId: prefix + "_ARTIFACT",
        authzTypeEnumId,
        authzActionEnumId: "AUTHZA_ALL"
    })
    if (entityFilterSetId) make("moqui.security.ArtifactAuthzFilter", {artifactAuthzId: groupId, entityFilterSetId})
}
// a note written by the user (authorization off, as a domain service writes it after its own access check)
function write(username, recordEntityName, recordId, body, audienceEnumId = "RecInternal") {
    login(username)
    clearOrganizations()
    const was = ec.artifactExecution.disableAuthz()
    try {
        return notes().create(recordEntityName, recordId, {body, audienceEnumId})
    } finally {
        if (!was) ec.artifactExecution.enableAuthz()
        clearOrganizations()
        login("john.doe")
    }
}
// the bodies of the spec's notes the user finds under the spec's artifact, with the organization filters of its grant
function seen(username, activeOrganizationPartyId = null) {
    login(username)
    ec.user.setPreference("ACTIVE_ORGANIZATION", activeOrganizationPartyId)
    const was = ec.artifactExecution.disableAuthz()
    call("mantle.party.PartyServices.setup#UserOrganizationInfo", {})
    ec.artifactExecution.enableAuthz()
    ec.artifactExecution.push(artifact, "AT_OTHER", "AUTHZA_VIEW", true)
    try {
        return Array.from(ec.entity.find(EVENT).condition("communicationEventId", "in", Object.values(ids)).list())
            .map(row => row.body)
            .sort()
    } finally {
        ec.artifactExecution.pop()
        if (was) ec.artifactExecution.disableAuthz()
        else ec.artifactExecution.enableAuthz()
        ec.user.setPreference("ACTIVE_ORGANIZATION", null)
        clearOrganizations()
        login("john.doe")
    }
}
spec({
    stepwise: true,
    setupSpec() {
        system(() => {
            for (const [partyId, organizationName] of [
                [orgA, "Shared notes A"],
                [orgB, "Shared notes B"]
            ]) {
                make("mantle.party.Party", {partyId, partyTypeEnumId: "PtyOrganization"})
                make("mantle.party.Organization", {partyId, organizationName})
                make("mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"})
            }
            make("moqui.security.ArtifactGroup", {artifactGroupId: prefix + "_ARTIFACT", description: "Shared notes spec"})
            make("moqui.security.ArtifactGroupMember", {
                artifactGroupId: prefix + "_ARTIFACT",
                artifactName: artifact,
                artifactTypeEnumId: "AT_OTHER",
                nameIsPattern: "N",
                inheritAuthz: "Y"
            })
            make("moqui.security.ArtifactGroupMember", {
                artifactGroupId: prefix + "_ARTIFACT",
                artifactName: SCREEN,
                artifactTypeEnumId: "AT_XML_SCREEN",
                nameIsPattern: "N",
                inheritAuthz: "Y"
            })
            grant(prefix + "_USER_GRANT", "AUTHZT_ALLOW", "MANTLE_USER_ORG")
            make("moqui.security.UserGroupPermission", {
                userGroupId: prefix + "_USER_GRANT",
                userPermissionId: "ACCOUNTING_VIEW",
                fromDate: 0
            })
            // an app root's ADMIN grant: always, no organization filter
            grant(prefix + "_ADMIN_GRANT", "AUTHZT_ALWAYS", null)
            users.a = user("a", [orgA], prefix + "_USER_GRANT")
            users.b = user("b", [orgB], prefix + "_USER_GRANT")
            users.both = user("both", [orgA, orgB], prefix + "_USER_GRANT")
            users.admin = user("admin", [], prefix + "_ADMIN_GRANT")
            // A's staff with RECORD_NOTE_ADMIN (MarbleErpFull's), which changes and deletes another's note
            users.noteAdmin = user("noteadmin", [orgA], prefix + "_USER_GRANT")
            make("moqui.security.UserGroup", {userGroupId: prefix + "_NOTE_ADMIN", description: "Shared notes note admin"})
            make("moqui.security.UserGroupPermission", {
                userGroupId: prefix + "_NOTE_ADMIN",
                userPermissionId: "RECORD_NOTE_ADMIN",
                fromDate: 0
            })
            make("moqui.security.UserGroupMember", {userId: users.noteAdmin, userGroupId: prefix + "_NOTE_ADMIN", fromDate: 0})
            // one's receivable is the other's payable; a payment between them; an order A sells to B
            records.invoiceId = make(INVOICE, {
                fromPartyId: orgA,
                toPartyId: orgB,
                statusId: "InvoiceInProcess",
                invoiceTypeEnumId: "InvoiceSales"
            }).invoiceId
            records.paymentId = make(PAYMENT, {
                fromPartyId: orgB,
                toPartyId: orgA,
                statusId: "PmntProposed",
                amount: 100,
                amountUomId: "USD"
            }).paymentId
            records.orderId = call("mantle.order.OrderServices.create#Order", {
                vendorPartyId: orgA,
                customerPartyId: orgB
            }).orderId
        })
    }
})

feature("an internal note on a shared invoice, payment and order is seen by its writer's organization and ADMIN only", {
    when() {
        ids.aInvoice = write(users.a, INVOICE, records.invoiceId, "A internal invoice")
        ids.aPayment = write(users.a, PAYMENT, records.paymentId, "A internal payment")
        ids.aOrder = write(users.a, ORDER, records.orderId, "A internal order")
        ids.bInvoice = write(users.b, INVOICE, records.invoiceId, "B internal invoice")
        ids.aShared = write(users.a, INVOICE, records.invoiceId, "A for both invoice", "RecExternal")
        // no writer's organization: a note from before, or one no user wrote
        ids.older = system(() => notes().create(ORDER, records.orderId, {body: "No writer order"}))
        const stored = system(() =>
            Object.fromEntries(
                ["aInvoice", "aPayment", "aOrder", "bInvoice", "older"].map(key => [
                    key,
                    ec.entity.find(EVENT).condition("communicationEventId", ids[key]).one().noteWriterOrganizationPartyId ?? null
                ])
            )
        )
        return {
            stored,
            a: seen(users.a),
            b: seen(users.b),
            both: seen(users.both),
            bothAsB: seen(users.both, orgB),
            admin: seen(users.admin)
        }
    },
    then({stored, a, b, both, bothAsB, admin}) {
        a == ["A for both invoice", "A internal invoice", "A internal order", "A internal payment", "No writer order"]
        b == ["A for both invoice", "B internal invoice", "No writer order"]
        both.length == 6
        bothAsB == ["A for both invoice", "B internal invoice", "No writer order"]
        admin.length == 6
        stored.aInvoice == orgA && stored.aPayment == orgA && stored.aOrder == orgA && stored.bInvoice == orgB
        stored.older == null
    }
})

// the follower's notice of a note holds its text only when the follower may read the note (filter#RecordVisibleUsers)
feature("a follower of the other organization is told of an internal note without its text, and of a note for both with it", {
    when() {
        system(() =>
            make("mantle.record.RecordFollower", {recordEntityName: INVOICE, recordId: records.invoiceId, userId: users.b})
        )
        const notices = topic =>
            system(() =>
                Array.from(ec.entity.find("moqui.security.user.NotificationMessageUser").condition("userId", users.b).list())
                    .map(row =>
                        ec.entity
                            .find("moqui.security.user.NotificationMessage")
                            .condition("notificationMessageId", row.notificationMessageId)
                            .one()
                    )
                    .filter(notice => notice && notice.topic === topic)
                    .map(notice => String(notice.messageJson))
            )
        const log = (username, body) => {
            login(username)
            clearOrganizations()
            const was = ec.artifactExecution.disableAuthz()
            call("mantle.party.PartyServices.setup#UserOrganizationInfo", {})
            ec.artifactExecution.push(SCREEN, "AT_XML_SCREEN", "AUTHZA_VIEW", false)
            try {
                call("mantle.party.CommunicationServices.log#RecordNote", {
                    recordEntityName: INVOICE,
                    recordId: records.invoiceId,
                    body
                })
            } finally {
                ec.artifactExecution.pop()
                if (!was) ec.artifactExecution.enableAuthz()
                clearOrganizations()
                login("john.doe")
            }
        }
        log(users.a, "A private follow note")
        // john.doe works for neither organization: his note has no writer's organization, and B's follower may read it
        log("john.doe", "Shared follow note")
        return {hidden: notices("RecordFollowHidden").length, shown: notices("RecordFollow")}
    },
    then({hidden, shown}) {
        shown.length == 1 && shown[0].includes("Shared follow note")
        hidden == 1
    }
})

// another organization's internal note is not changed, deleted, answered into view or copied by A's staff
feature("A's note administrator neither changes nor deletes B's internal note on the shared order, and changes A's", {
    when() {
        const bNote = write(users.b, ORDER, records.orderId, "B order note")
        const aNote = write(users.a, ORDER, records.orderId, "A order note")
        const as = (username, run) => {
            login(username)
            clearOrganizations()
            const was = ec.artifactExecution.disableAuthz()
            try {
                run()
                return ""
            } catch (error) {
                ec.message.clearErrors()
                return String(error.message)
            } finally {
                if (!was) ec.artifactExecution.enableAuthz()
                clearOrganizations()
                login("john.doe")
            }
        }
        const service = "mantle.order.OrderServices."
        const changeB = as(users.noteAdmin, () =>
            call(service + "update#OrderNote", {orderId: records.orderId, communicationEventId: bNote, noteText: "Changed by A"})
        )
        const deleteB = as(users.noteAdmin, () =>
            call(service + "delete#OrderNote", {orderId: records.orderId, communicationEventId: bNote})
        )
        const changeA = as(users.noteAdmin, () =>
            call(service + "update#OrderNote", {
                orderId: records.orderId,
                communicationEventId: aNote,
                noteText: "A order note, edited"
            })
        )
        const body = id => system(() => ec.entity.find(EVENT).condition("communicationEventId", id).one()?.body ?? null)
        return {changeB, deleteB, changeA, bBody: body(bNote), aBody: body(aNote)}
    },
    then({changeB, deleteB, changeA, bBody, aBody}) {
        changeB.includes("NOTE_UNAVAILABLE") && deleteB.includes("NOTE_UNAVAILABLE")
        bBody == "B order note"
        changeA == "" && aBody == "A order note, edited"
    }
})

feature("a reply takes its internal thread's writer's organization, and a clone copies only the notes its cloner may read", {
    when() {
        const root = write(users.b, INVOICE, records.invoiceId, "B thread root")
        // a user of both organizations, with none active: alone, the reply would have no writer's organization
        login(users.both)
        clearOrganizations()
        const was = ec.artifactExecution.disableAuthz()
        let reply
        try {
            reply = notes().create(INVOICE, records.invoiceId, {
                body: "Reply to B",
                parentCommEventId: root,
                rootCommEventId: root
            })
        } finally {
            if (!was) ec.artifactExecution.enableAuthz()
            clearOrganizations()
            login("john.doe")
        }
        // B's internal reply to A's note for both sides is B's: a root for both sides gives the reply nothing
        const sharedRoot = write(users.a, INVOICE, records.invoiceId, "A thread root for both", "RecExternal")
        login(users.b)
        clearOrganizations()
        const wasB = ec.artifactExecution.disableAuthz()
        let bReply
        try {
            bReply = notes().create(INVOICE, records.invoiceId, {
                body: "B reply to A",
                parentCommEventId: sharedRoot,
                rootCommEventId: sharedRoot
            })
        } finally {
            if (!wasB) ec.artifactExecution.enableAuthz()
            clearOrganizations()
            login("john.doe")
        }
        const clone = system(
            () => call("mantle.order.OrderServices.create#Order", {vendorPartyId: orgA, customerPartyId: orgB}).orderId
        )
        login(users.a)
        clearOrganizations()
        const wasCopy = ec.artifactExecution.disableAuthz()
        try {
            ec.resource.script("component://mr-mantle/service/mantle/order/OrderNotes.js").copy(records.orderId, clone)
        } finally {
            if (!wasCopy) ec.artifactExecution.enableAuthz()
            clearOrganizations()
            login("john.doe")
        }
        const copied = system(() =>
            Array.from(notes().list(ORDER, clone))
                .map(row => row.body)
                .sort()
        )
        const writerOf = id =>
            system(() => ec.entity.find(EVENT).condition("communicationEventId", id).one().noteWriterOrganizationPartyId)
        return {replyOrg: writerOf(reply), bReplyOrg: writerOf(bReply), copied}
    },
    then({replyOrg, bReplyOrg, copied}) {
        replyOrg == orgB && bReplyOrg == orgB
        !copied.includes("B order note") && copied.includes("A order note, edited") && copied.includes("No writer order")
    }
})
