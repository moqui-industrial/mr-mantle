// Called after Expense.js has authorized the claim. A draft points at a working
// record file. Reviewers and downloads of submitted claims use the submitted bytes.
const {find, one, rows, denied, active} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {call} = ec.resource.script("component://mr-mantle/service/mantle/humanres/PeopleRecords.js")
const INVOICE = "mantle.account.invoice.Invoice",
    CLAIM = "mantle.humanres.expense.ExpenseClaim"
const CONTENT = "mantle.record.RecordContent",
    EVIDENCE = CLAIM + "ReceiptEvidence"
const unavailable = () => denied("RECORD_UNAVAILABLE", "This receipt is not available")
const use = recordId => ({recordEntityName: CLAIM, recordId, purpose: "claim-receipt", audience: "internal"})
const draft = claim => ["EcsDraft", "EcsReturned"].includes(claim.statusId)
function bytesOf(invoiceId, row) {
    if (
        !row ||
        row.recordEntityName !== INVOICE ||
        row.recordId !== invoiceId ||
        row.contentTypeEnumId !== "IctReceipt" ||
        !active(row)
    )
        unavailable()
    if (row.importedEvidenceStatus) {
        if (row.importedEvidenceStatus !== "verified" || !row.contentHash || !row.contentUseId) unavailable()
        const bytes = ec.resource.readProtectedContent(row.contentUseId, {
            recordEntityName: INVOICE,
            recordId: invoiceId,
            purpose: "attachment",
            audience: "internal"
        })
        if (!bytes?.length || bytes.length > 10485760 || !System.secretEquals(row.contentHash, ec.resource.digestBytes(bytes)))
            unavailable()
        return bytes
    }
    const path = "dbresource://mantle/expense-claim/" + invoiceId + "/content_" + row.recordContentId + "/"
    if (
        !row.contentLocation?.startsWith(path) ||
        row.isImmutable === "Y" ||
        !/^[A-Za-z0-9_-]{1,40}$/.test(invoiceId) ||
        !/^[A-Za-z0-9_-]{1,40}$/.test(row.recordContentId) ||
        !/^[A-Za-z0-9_ -][A-Za-z0-9._ -]*$/.test(row.contentLocation.slice(path.length))
    )
        unavailable()
    const stream = ec.resource.getLocationReference(row.contentLocation).getInputStream()
    if (!stream) unavailable()
    try {
        if (!Number.isSafeInteger(Number(stream.size)) || stream.size < 1 || stream.size > 10485760) unavailable()
        const bytes = stream.readAllBytes()
        if (bytes.length !== Number(stream.size)) unavailable()
        return bytes
    } finally {
        stream.close()
    }
}
// Text extraction accepts a location. Give it a private snapshot of the exact bytes
// hashed for the cache key, never the mutable source between two separate reads.
function extract(invoiceId, row) {
    const bytes = bytesOf(invoiceId, row)
    const suffix = String(row.description || "").match(/\.[a-zA-Z0-9]{1,8}$/)?.[0] || ".bin"
    const path = "runtime://tmp/receipt-" + ec.user.randomString(32) + suffix
    const file = ec.resource.getLocationReference(path)
    try {
        file.putBytes(bytes)
        return ec.resource.extractText(path, "receipt-" + ec.resource.digestBytes(bytes), 8000)
    } finally {
        if (file.getExists()) file.delete()
    }
}
// The bytes of a receipt that is a photo, by its name (Expense.js takes the names of a photo, a PDF or a text file), else null.
const photo = (invoiceId, row) =>
    /\.(jpe?g|png|gif|webp|heic|heif|bmp|tiff?)$/i.test(String(row.description || "")) ? bytesOf(invoiceId, row) : null
function lines(invoiceId) {
    const byContent = new Map()
    for (const item of rows(CLAIM + "Item", {invoiceId})) {
        if (!item.receiptContentId) continue
        if (!byContent.has(item.receiptContentId)) byContent.set(item.receiptContentId, [])
        byContent.get(item.receiptContentId).push(item.invoiceItemSeqId)
    }
    return byContent
}
function working(invoiceId, lock = false) {
    const query = find(CONTENT, {recordEntityName: INVOICE, recordId: invoiceId, contentTypeEnumId: "IctReceipt"})
        .conditionDate("fromDate", "thruDate", null)
        .orderBy("recordContentId")
        .useCache(false)
    const list = Array.from((lock ? query.forUpdate(true) : query).list()).filter(
        row => row.importedEvidenceStatus || (row.isImmutable !== "Y" && row.contentLocation)
    )
    const byContent = lines(invoiceId)
    if (lock && Array.from(byContent.keys()).some(id => !list.some(row => row.recordContentId === id))) unavailable()
    return list.flatMap(row =>
        (byContent.get(row.recordContentId) || [null]).map(invoiceItemSeqId => ({
            recordContentId: row.recordContentId,
            invoiceItemSeqId,
            fileName: row.description || "receipt",
            working: row
        }))
    )
}
function retire(invoiceId, recordContentId) {
    if (!recordContentId || lines(invoiceId).get(recordContentId)?.length > 1) return
    const row = find(CONTENT, {recordContentId}).forUpdate(true).one()
    if (!row || row.thruDate || row.importedEvidenceStatus) return
    if (row.recordId !== invoiceId || row.recordEntityName !== INVOICE || row.contentTypeEnumId !== "IctReceipt") unavailable()
    row.set("thruDate", ec.user.nowTimestamp).update()
}
function snapshot(invoiceId) {
    const receiptRevisionId = ec.entity.sequencedIdPrimary(EVIDENCE, 0, 50)
    const prior = new Map()
    for (const {working: row, recordContentId, invoiceItemSeqId, fileName} of working(invoiceId, true)) {
        if (!prior.has(recordContentId)) prior.set(recordContentId, bytesOf(invoiceId, row))
        const bytes = prior.get(recordContentId)
        if (row.contentHash && !System.secretEquals(row.contentHash, ec.resource.digestBytes(bytes)))
            denied(
                "STALE_RECEIPT",
                "The receipt changed since it was attached. Review the file and attach it again before submitting."
            )
        // retained as the claim's employer keeps receipts (R38)
        const organizationPartyId = one(CLAIM, {invoiceId})?.organizationPartyId || null
        const kept = ec.resource
            .script("component://mr-mantle/service/mantle/record/Evidence.js")
            .protect(bytes, use(invoiceId), organizationPartyId)
        call("create#" + EVIDENCE, {
            invoiceId,
            receiptRevisionId,
            recordContentId,
            invoiceItemSeqId,
            fileName,
            contentUseId: kept.contentUseId,
            contentHash: kept.contentHash
        })
    }
    return receiptRevisionId
}
function selection(claim, revision) {
    const invoiceId = claim.invoiceId
    const receiptRevisionId = revision || (!draft(claim) && claim.receiptRevisionId)
    if (receiptRevisionId) return rows(EVIDENCE, {invoiceId, receiptRevisionId})
    if (!draft(claim)) {
        if (working(invoiceId).length || lines(invoiceId).size) unavailable()
        return []
    }
    return working(invoiceId)
}
function read(invoiceId, row) {
    if (!row) unavailable()
    if (row.working) return bytesOf(invoiceId, row.working)
    const bytes = ec.resource.readProtectedContent(row.contentUseId, use(invoiceId))
    if (!bytes || !System.secretEquals(ec.resource.digestBytes(bytes), row.contentHash)) unavailable()
    return bytes
}
function verify(claim) {
    const selected = selection(claim)
    const byContent = lines(claim.invoiceId)
    for (const [id, sequences] of byContent) {
        if (sequences.some(seq => !selected.some(row => row.recordContentId === id && row.invoiceItemSeqId === seq)))
            unavailable()
    }
    for (const row of selected) read(claim.invoiceId, row)
}
function guard(row, operation) {
    if (
        operation !== "create" ||
        !Array.from(ec.artifactExecution.getStackArray() || []).some(
            frame => frame.typeEnumId === "AT_SERVICE" && frame.name === "mantle.humanres.ExpenseServices.submit#Claim"
        )
    )
        denied("RECEIPT_FIXED", "Only submitting the claim can record its receipt evidence")
    const retained = one("moqui.resource.ProtectedContentUse", {contentUseId: row.contentUseId})
    if (
        !retained ||
        retained.verified !== "Y" ||
        retained.blobId !== row.contentHash ||
        Object.entries(use(row.invoiceId)).some(([key, value]) => retained[key] !== value)
    )
        unavailable()
}
;({snapshot, selection, read, verify, retire, extract, photo, guard})
