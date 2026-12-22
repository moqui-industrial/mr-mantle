// Equal bytes can have independent authorities. The invoice and the protected use must both match every
// time a citation is reopened. Run ./moq accept mr-mantle --spec RecordDocumentIsolation
const fixture = () => ec.resource.script("component://mr-mantle/test/ledger/AccountingReceivablesFixtures.js")
function issue(f, bytes, purpose = "invoice-support") {
    login(f.users.ar)
    ec.artifactExecution.disableAuthz()
    const {invoiceId} = fixture().draft(f)
    const key = {recordEntityName: "mantle.account.invoice.Invoice", recordId: invoiceId}
    const kept = ec.resource.script("component://mr-mantle/service/mantle/record/Evidence.js")
        .protect(bytes, {...key, purpose, audience: "internal"}, f.org)
    const contentLocation = "dbresource://mantle/content/invoice-issued/" + invoiceId + "/attachments/prices.txt"
    const {recordContentId} = fixture().call("create#mantle.record.RecordContent", {...key,
        contentLocation, contentTypeEnumId: "IctNote", description: "Prices", isImmutable: "Y",
        contentUseId: kept.contentUseId, contentHash: kept.contentHash})
    return {kind: "record", providerId: "invoice", recordId: invoiceId, recordContentId}
}
const read = source => call("org.moqui.resource.DocumentSourceServices.open#DocumentSource", {source})
let a, b, first, second, wrong
spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        a = fixture().fixtures("ACC_DOC_A")
        b = fixture().fixtures("ACC_DOC_B")
        for (const userGroupId of [a.users.ar, b.users.ar])
            fixture().call("create#moqui.security.UserGroupPermission", {userGroupId, userPermissionId: "AgentUse", fromDate: 0})
        const ref = ec.resource.getLocationReference("dbresource://spec/acc-doc/prices.txt")
        ref.putText("Same prices")
        const stream = ref.openStream()
        const bytes = stream.readAllBytes()
        stream.close()
        first = issue(a, bytes)
        second = issue(b, bytes)
        try { issue(a, bytes, "invoice-pdf") }
        catch (e) {
            wrong = String(e).includes("CONTENT_USE_INVALID")
            ec.message.clearErrors()
        }
    }
})
feature("the same attachment in two organizations is visible only with the matching invoice and purpose", {
    when() {
        login(a.users.ar)
        ec.artifactExecution.enableAuthz()
        const mine = read(first)
        const other = read(second)
        const mixed = read({...first, recordContentId: second.recordContentId})
        const mismatched = read({...first, providerId: "attachment"})
        login(b.users.ar)
        ec.artifactExecution.enableAuthz()
        return {mine, other, mixed, mismatched, again: read(second), reversed: read(first)}
    },
    then({mine, other, mixed, mismatched, again, reversed}) {
        wrong == true
        mine.fileName == "prices.txt" && again.fileName == "prices.txt"
        Array.from(mine.contentBytes) == Array.from(again.contentBytes)
        [other, mixed, mismatched, reversed].every(out => out.reasonCode === "unavailable" && out.contentBytes == null)
    }
})
