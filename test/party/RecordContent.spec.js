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
