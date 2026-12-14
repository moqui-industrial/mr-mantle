// File identity includes the record type. Verification checks the current bytes, not caller-supplied metadata.
const CONTENT = "mantle.record.RecordContent"
const INVOICE = "mantle.account.invoice.Invoice"
const COMM = "mantle.party.CommunicationServices"
const verify = recordContentId => call("mantle.record.RecordServices.verify#RecordContent", {recordContentId}).verification
function refused(name, parameters) {
    try {
        call(name, parameters)
        return false
    } catch (error) {
        ec.message.clearErrors()
        return String(error.message)
    }
}
spec({
    setup() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
    },
    cleanup() {
        ec.artifactExecution.enableAuthz()
    }
})

feature("the registry routes an invoice to its attachments and checks their current bytes on demand", {
    when() {
        const recordId = "PROOF_INVOICE"
        const parent = {recordEntityName: INVOICE, recordId}
        call("create#" + INVOICE, {
            invoiceId: recordId,
            fromPartyId: "ORG_ZIZI_RETAIL",
            toPartyId: "EX_JOHN_DOE",
            statusId: "InvoiceInProcess"
        })
        const info = call(COMM + ".get#RecordLinkInfo", parent)
        const created = call("create#" + CONTENT, {...parent, contentTypeEnumId: "IctReceipt"})
        const key = {recordContentId: created.recordContentId}
        const contentLocation =
            "dbresource://mantle/content/invoice/" + recordId + "/content_" + key.recordContentId + "/record.txt"
        const reference = ec.resource.getLocationReference(contentLocation)
        const before = verify(key.recordContentId)
        reference.putText("working")
        const contentHash = ec.resource.digestText("working")
        call("update#" + CONTENT, {...key, contentLocation, contentHash})
        const observed = verify(key.recordContentId)
        const forgery = refused("update#" + CONTENT, {...key, contentHash: ec.resource.digestText("forged")})
        const crossing = refused("update#" + CONTENT, {...key, contentLocation: "file:///outside", contentHash})
        const issued = refused("update#" + CONTENT, {...key, isImmutable: "Y"})
        const history = refused("create#" + CONTENT, {...parent, importedEvidenceStatus: "verified"})
        const timeline = () => call(COMM + ".get#RecordTimeline", {...parent, kinds: "files"}).entryList.length
        const shown = timeline()
        reference.putText("changed")
        const changed = verify(key.recordContentId)
        reference.delete()
        const missing = verify(key.recordContentId)
        call("update#" + CONTENT, {...key, thruDate: ec.user.nowTimestamp})
        return {
            type: info.contentEntity,
            before,
            observed,
            changed,
            missing,
            shown,
            ended: timeline(),
            forgery,
            crossing,
            issued,
            history
        }
    },
    then({type, before, observed, changed, missing, shown, ended, forgery, crossing, issued, history}) {
        type.entityName == CONTENT
        type.recordEntityName == INVOICE
        type.contentEnumTypeId == "InvoiceContentType"
        type.contentPath == "invoice"
        before == "notRecorded"
        observed == "unchanged"
        changed == "changed"
        missing == "missing"
        shown == 1
        ended == 0
        forgery.includes("CONTENT_HASH_INVALID")
        crossing.includes("CONTENT_HASH_INVALID")
        issued.includes("CONTENT_USE_INVALID")
        history.includes("CONTENT_IMPORT_ONLY")
    }
})

feature("only a retained invoice file can be bound to this invoice, with the correct purpose, bytes and audience", {
    when() {
        const recordId = "PROOF_RETAINED"
        const parent = {recordEntityName: INVOICE, recordId}
        call("create#" + INVOICE, {
            invoiceId: recordId,
            fromPartyId: "ORG_ZIZI_RETAIL",
            toPartyId: "EX_JOHN_DOE",
            statusId: "InvoiceInProcess"
        })
        const bytes = new Uint8Array([255, 0, 1])
        const action = {...parent, purpose: "invoice-pdf", audience: "internal", retainUntilDate: new Date(1)}
        const keep = fields => ec.resource.protectContent(bytes, {...action, ...fields})
        const contentLocation = "dbresource://mantle/content/invoice-issued/" + recordId + "/sample.pdf"
        const fields = {...parent, contentLocation, contentTypeEnumId: "IctInvoiceDocument", isImmutable: "Y"}
        const failures = [{recordId: "ANOTHER"}, {purpose: "claim-receipt"}, {audience: "external"}].map(input =>
            refused("create#" + CONTENT, {...fields, ...keep(input)})
        )
        const version = keep({})
        const {recordContentId} = call("create#" + CONTENT, {...fields, ...version})
        const checked = verify(recordContentId)
        const blocked = refused("delete#" + CONTENT, {recordContentId})
        ec.resource.releaseProtectedContent(version.contentUseId, action)
        return {checked, blocked, failures, released: verify(recordContentId)}
    },
    then({checked, blocked, failures, released}) {
        failures.every(result => result.includes("CONTENT_USE_INVALID"))
        checked == "unchanged"
        blocked.includes("ISSUED_INVOICE_IMMUTABLE")
        released == "missing"
    }
})

feature("two record types with the same id keep separate files, immutable copies and histories", {
    when() {
        const files = ec.resource.script("component://mr-mantle/service/mantle/record/RecordContent.js")
        const party = "mantle.party.Party",
            facility = "mantle.facility.Facility"
        const id = "RC_DOCK",
            target = "RC_TARGET"
        for (const partyId of [id, target]) call("create#" + party, {partyId, partyTypeEnumId: "PtyPerson"})
        call("create#" + facility, {facilityId: id, ownerPartyId: "ORG_ZIZI_RETAIL", facilityName: "Test dock"})
        const doc = files.create(facility, id, {
            contentTypeEnumId: "FcntInternal",
            fileName: "manifest.txt",
            contentText: "manifest"
        })
        const attachment = files.create(party, id, {fileName: "note.txt", contentBytes: new Uint8Array([110, 111, 116, 101])})
        const lookup = files.lookup(party, doc)
        const row = files.one(facility, id, doc)
        const visible = files.findMany(facility, [id]).count()
        const parent = {recordEntityName: party, recordId: id}
        const slot = refused("create#" + CONTENT, {...parent, contentTypeEnumId: "PcntLogoImage"})
        const attributes = ["locale", "assetLabel"].map(field => refused("create#" + CONTENT, {...parent, [field]: "other"}))
        const immutable = files.retain(party, id, {fileName: "note.txt"}, files.bytes(party, id, attachment))
        const use = files.one(party, id, immutable).contentUseId
        const moved = ec.transaction.runUseOrBegin(null, "Move files", () => files.move(party, id, target))
        const copy = files.find(party, target).condition("isImmutable", "Y").list()[0]
        const distinct = copy.contentUseId !== use && copy.recordContentId !== immutable
        const verified = verify(copy.recordContentId)
        const before = files.find(party, id).count()
        ec.transaction.runUseOrBegin(null, "End file", () => files.end(facility, id, doc))
        return {
            lookup,
            row,
            visible,
            slot,
            attributes,
            moved,
            distinct,
            verified,
            before,
            active: files.find(facility, id).count(),
            history: files.find(facility, id, true).count()
        }
    },
    then({lookup, row, visible, slot, attributes, moved, distinct, verified, before, active, history}) {
        lookup == null
        row.organizationPartyId == "ORG_ZIZI_RETAIL"
        row.contentHash == ec.resource.digestText("manifest")
        row.contentLocation.includes("/facility/RC_DOCK/content_")
        visible == 1
        slot.includes("PARTY_SLOT")
        attributes.every(error => error.includes("CONTENT_TYPE_INVALID"))
        moved == 2
        distinct
        verified == "unchanged"
        before == 1
        active == 0
        history == 1
    }
})

feature("imported files are listed with their evidence status, and only a verified one is reused", {
    when() {
        const files = ec.resource.script("component://mr-mantle/service/mantle/record/RecordContent.js")
        const recordId = "PROOF_IMPORTED"
        call("create#" + INVOICE, {
            invoiceId: recordId,
            fromPartyId: "ORG_ZIZI_RETAIL",
            toPartyId: "EX_JOHN_DOE",
            statusId: "InvoiceInProcess"
        })
        // rows as the historical import writes them, with the entity rules off
        const imported = {}
        const was = ec.artifactExecution.disableEntityEca()
        try {
            for (const status of ["unverified", "missing"])
                imported[status] = call("create#" + CONTENT, {
                    recordEntityName: INVOICE,
                    recordId,
                    contentTypeEnumId: "IctReceipt",
                    contentLocation: "dbresource://java/" + status + ".pdf",
                    importedEvidenceStatus: status,
                    observedDate: ec.user.nowTimestamp
                }).recordContentId
        } finally {
            if (!was) ec.artifactExecution.enableEntityEca()
        }
        const listed = Array.from(files.find(INVOICE, recordId).list()).map(row => row.importedEvidenceStatus).sort()
        let missing
        try {
            files.bytes(INVOICE, recordId, imported.missing)
        } catch (error) {
            ec.message.clearErrors()
            missing = String(error.message)
        }
        return {listed, verification: verify(imported.unverified), missing}
    },
    then({listed, verification, missing}) {
        listed.join() == "missing,unverified"
        verification == "notRecorded"
        missing.includes("RECORD_UNAVAILABLE")
    }
})
