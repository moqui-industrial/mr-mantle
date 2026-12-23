// An invoice's supporting files sent with it: the choices a sender reviews by an opaque content version, the frozen copies
// sent (immutable RecordContent rows, as the issued PDF is), and the guard that keeps issued files as they were sent.
const lib = ec.resource.script("component://mr-mantle/service/mantle/account/InvoiceWorkflowLib.js")
const {find, one, call, denied} = lib
const C = "mantle.record.RecordContent"
const INVOICE = "mantle.account.invoice.Invoice"
const invoiceKey = recordId => ({recordEntityName: INVOICE, recordId})
const maxAttachmentCount = 10,
    maxAttachmentBytes = 10485760,
    maxTotalAttachmentBytes = 20971520
const issuedFolder = "dbresource://mantle/content/invoice-issued/"
// Match DbResource's db_parts: both prefixes and empty slash-separated segments name the same resource.
function canonicalDbLocation(value) {
    const location = String(value || "")
    if (!location.startsWith("dbresource:")) return location
    const rest = location.startsWith("dbresource://")
        ? location.slice("dbresource://".length)
        : location.slice("dbresource:".length)
    return "dbresource://" + rest.split("/").filter(Boolean).join("/")
}
function isIssued(row) {
    return (
        !!row &&
        (row.isImmutable === "Y" ||
            !!row.importedEvidenceStatus ||
            canonicalDbLocation(row.contentLocation).startsWith(issuedFolder))
    )
}
function selection(p) {
    if (p.attachmentContentIdList != null && typeof p.attachmentContentIdList === "string")
        denied("ATTACHMENT_SELECTION_INVALID", "Choose invoice attachment identifiers")
    const ids = [...new Set(Array.from(p.attachmentContentIdList || []).map(String))].sort()
    if (ids.length > maxAttachmentCount) denied("ATTACHMENT_COUNT_LIMIT", "Select at most ten supporting attachments")
    if (ids.some(id => !/^[A-Za-z0-9_-]{1,40}$/.test(id))) denied("ATTACHMENT_UNAVAILABLE", "An attachment is not available")
    const versions = Object.fromEntries(ids.map(id => [id, String(p.attachmentVersions?.[id] || "")]))
    if (ids.some(id => !versions[id])) denied("STALE_ATTACHMENT", "Review each selected attachment before sending")
    return {ids, versions}
}
// A supporting file is one saved in the invoice's own content folder, under the content roots, never an issued file.
function source(row) {
    if (row.importedEvidenceStatus && row.importedEvidenceStatus !== "verified") unavailable()
    if (claimReceipt(row)) unavailable()
    const location = canonicalDbLocation(row.contentLocation)
    const roots = [
        ...new Set(
            [
                "dbresource://mantle/content",
                ec.factory.getConfValue("mantle@content-root"),
                ec.factory.getConfValue("mantle@content-large-root")
            ]
                .filter(root => root && String(root).startsWith("dbresource:"))
                .map(root => canonicalDbLocation(root).replace(/\/+$/, ""))
        )
    ]
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(row.recordId) || !/^[A-Za-z0-9_-]{1,40}$/.test(row.recordContentId))
        denied("ATTACHMENT_LOCATION_INVALID", "The attachment is not a supported local invoice file")
    if (isIssued(row)) denied("ATTACHMENT_ARCHIVED_INVOICE", "An issued invoice file cannot be a supporting attachment")
    const prefix = roots.find(root =>
        location.startsWith(root + "/invoice/" + row.recordId + "/content_" + row.recordContentId + "/")
    )
    const relative = prefix ? location.slice(prefix.length + 1) : ""
    if (
        !prefix ||
        /[\\?#\x00-\x1f]|%2e|%2f|%5c/i.test(location) ||
        location
            .slice("dbresource://".length)
            .split("/")
            .some(part => !part || part === "." || part === "..") ||
        relative.split("/").length !== 4
    )
        denied("ATTACHMENT_LOCATION_INVALID", "The attachment is not a supported local invoice file")
    const ref = ec.resource.getLocationReference(location)
    if (!ref.getExists() || !ref.isFile()) denied("ATTACHMENT_UNAVAILABLE", "The selected attachment file is missing")
    const size = Number(ref.getSize())
    if (!Number.isSafeInteger(size) || size < 0 || size > maxAttachmentBytes)
        denied("ATTACHMENT_SIZE_LIMIT", "Each supporting attachment must be at most 10 MiB")
    const fileName = String(ref.getFileName())
        .replace(/[\\/:?*"<>\x00-\x1f\x7f]/g, "_")
        .slice(0, 180)
    return {ref, fileName, contentType: ref.getContentType() || "application/octet-stream", contentSize: size}
}
function read(row, metadata, byteBudget) {
    const stream = metadata.ref.getInputStream()
    if (!stream) denied("ATTACHMENT_UNAVAILABLE", "The selected attachment file is missing")
    try {
        const size = Number(stream.size)
        if (!Number.isSafeInteger(size) || size < 0 || size > maxAttachmentBytes || size > byteBudget)
            denied("ATTACHMENT_TOTAL_SIZE_LIMIT", "Supporting attachments must total at most 20 MiB")
        const bytes = stream.readAllBytes()
        if (bytes.length !== size || size !== metadata.contentSize)
            denied("STALE_ATTACHMENT", "An attachment changed; review it before sending")
        const contentHash = ec.resource.digestBytes(bytes)
        if (row.importedEvidenceStatus && (!row.contentHash || !System.secretEquals(row.contentHash, contentHash))) unavailable()
        const attachmentVersion = lib.hash({
            invoiceContentId: row.recordContentId,
            lastUpdatedStamp: String(row.lastUpdatedStamp),
            location: row.contentLocation,
            fileName: metadata.fileName,
            contentType: metadata.contentType,
            size,
            contentHash
        })
        return {bytes, contentHash, attachmentVersion}
    } finally {
        stream.close()
    }
}
// Each file a sender may attach, with its version; the others annotated with the reason they cannot be.
function project(invoiceId, records) {
    const attachmentRows = [],
        annotations = {}
    let remaining = maxTotalAttachmentBytes,
        incomplete = records.length > 100
    for (const row of records.slice(0, 100)) {
        if (isIssued(row)) {
            annotations[row.recordContentId] = {
                attachable: false,
                issued: true,
                attachmentReasonCode: "ATTACHMENT_ARCHIVED_INVOICE"
            }
            continue
        }
        try {
            const metadata = source(row)
            if (metadata.contentSize > remaining) {
                incomplete = true
                annotations[row.recordContentId] = {attachable: false, attachmentReasonCode: "ATTACHMENT_DISCOVERY_LIMIT"}
                continue
            }
            const reviewed = read(row, metadata, remaining)
            remaining -= metadata.contentSize
            const option = {
                invoiceContentId: row.recordContentId,
                fileName: metadata.fileName,
                contentType: metadata.contentType,
                contentSize: metadata.contentSize,
                attachmentVersion: reviewed.attachmentVersion,
                description: row.description,
                contentDate: row.contentDate,
                contentDateText: lib.policy.dateText(row.contentDate),
                attachable: true
            }
            attachmentRows.push(option)
            annotations[row.recordContentId] = option
        } catch (error) {
            const reasonCode = String(error.message).split(":")[0]
            annotations[row.recordContentId] = {attachable: false, attachmentReasonCode: reasonCode}
            ec.logger.warn("Invoice " + invoiceId + " file " + row.recordContentId + " cannot be attached: " + error.message)
        }
    }
    return {attachmentRows, annotations, incomplete, maxAttachmentCount, maxAttachmentBytes, maxTotalAttachmentBytes}
}
function contentRecords(invoiceId, ids = null) {
    let query = find(C, invoiceKey(invoiceId))
        .conditionDate("fromDate", "thruDate", null)
        .orderBy("-contentDate,recordContentId")
        .limit(101)
    if (ids) query = query.condition("recordContentId", "in", ids)
    return Array.from(query.list())
}
// get#InvoiceDeliveryAttachments: the files of a receivable a sender (RECEIVABLE_EDIT) may attach.
function options(p) {
    const scope = lib.writeInvoice(p, false)
    if (!scope.receivable) denied("INVOICE_DIRECTION_INVALID", "Only customer invoice attachments are sent here")
    const ids = p.attachmentContentIdList?.length ? Array.from(p.attachmentContentIdList).map(String) : null
    if (ids && ids.length > 100) denied("ATTACHMENT_COUNT_LIMIT", "Review at most one hundred attachment identifiers")
    return project(scope.record.invoiceId, contentRecords(scope.record.invoiceId, ids))
}
// The annotations of an invoice's files for its detail: attachable with a version, or issued.
function annotate(p) {
    const records = contentRecords(p.invoiceId)
    const projected = p.canSend ? project(p.invoiceId, records) : {annotations: {}, incomplete: false}
    const contentRows = records
        .slice(0, 100)
        .map(row =>
            Object.assign(
                lib.display(row),
                {invoiceContentId: row.recordContentId, invoiceId: row.recordId, attachable: false, issued: isIssued(row)},
                projected.annotations[row.recordContentId] || {}
            )
        )
    return {contentRows, incomplete: projected.incomplete}
}
// Copy the selected files, at the versions the sender reviewed, under the issued folder of this sending, each recorded as an
// immutable InvoiceContent; a copy already made for the same version is used again.
function freeze(p) {
    const selected = selection(p)
    if (!selected.ids.length) return {attachmentList: [], attachmentRows: []}
    const records = Array.from(
        find(C, invoiceKey(p.invoiceId))
            .condition("recordContentId", "in", selected.ids)
            .conditionDate("fromDate", "thruDate", null)
            .orderBy("recordContentId")
            .forUpdate(true)
            .list()
    )
    if (records.length !== selected.ids.length)
        denied("ATTACHMENT_UNAVAILABLE", "A selected attachment does not belong to this invoice")
    const attachmentList = [],
        attachmentRows = []
    let remaining = maxTotalAttachmentBytes
    for (const row of records) {
        const metadata = source(row),
            reviewed = read(row, metadata, remaining)
        if (reviewed.attachmentVersion !== selected.versions[row.recordContentId])
            denied("STALE_ATTACHMENT", "An attachment changed; review it before sending")
        remaining -= metadata.contentSize
        const location =
            issuedFolder +
            p.invoiceId +
            "/" +
            p.issueKey +
            "/attachments/" +
            reviewed.contentHash.slice(0, 24) +
            "/" +
            metadata.fileName
        let copy = one(C, {...invoiceKey(p.invoiceId), contentLocation: location})
        if (!copy) {
            copy = keep(
                p.invoiceId,
                "invoice-support",
                reviewed.bytes,
                location,
                row.contentTypeEnumId,
                "Sent copy of " + metadata.fileName,
                reviewed.attachmentVersion
            )
        } else {
            if (!System.secretEquals(copy.contentHash, reviewed.contentHash)) unavailable()
            reviewed.bytes = retained(copy, "invoice-support")
        }
        attachmentList.push({fileName: metadata.fileName, contentType: metadata.contentType, contentBytes: reviewed.bytes})
        attachmentRows.push({
            invoiceContentId: copy.recordContentId,
            contentUseId: copy.contentUseId,
            sourceInvoiceContentId: row.recordContentId,
            fileName: metadata.fileName,
            contentType: metadata.contentType,
            contentSize: metadata.contentSize,
            contentHash: reviewed.contentHash,
            attachmentVersion: reviewed.attachmentVersion
        })
    }
    return {attachmentList, attachmentRows}
}
// The working path remains for record file navigation. Decisions, sends and downloads
// use only the protected version, after checking access through its invoice.
const unavailable = () => denied("ATTACHMENT_UNAVAILABLE", "The protected invoice file is not available")
const use = (invoiceId, purpose) => ({...invoiceKey(invoiceId), purpose, audience: "internal"})
function keep(invoiceId, purpose, bytes, contentLocation, contentTypeEnumId, description, recordRevision) {
    // retained as the invoice's organization keeps the kind (R38)
    const organizationPartyId = ec.resource
        .script("component://mr-mantle/service/mantle/record/RecordContent.js")
        .scope(one(INVOICE, {invoiceId}) || {}).organizationPartyId
    const kept = ec.resource
        .script("component://mr-mantle/service/mantle/record/Evidence.js")
        .protect(bytes, use(invoiceId, purpose), organizationPartyId)
    ec.resource.getLocationReference(contentLocation).putBytes(bytes)
    const created = call("create#" + C, {
        ...invoiceKey(invoiceId),
        contentLocation,
        contentTypeEnumId,
        description,
        recordRevision,
        isImmutable: "Y",
        contentUseId: kept.contentUseId,
        contentHash: kept.contentHash
    })
    return {recordContentId: created.recordContentId, contentUseId: kept.contentUseId, contentHash: kept.contentHash}
}
function retained(row, purpose) {
    if (
        row?.recordEntityName !== INVOICE ||
        !row.contentHash ||
        !row.contentUseId ||
        (row.importedEvidenceStatus ? row.importedEvidenceStatus !== "verified" : row.isImmutable !== "Y")
    )
        unavailable()
    const bytes = ec.resource.readProtectedContent(row.contentUseId, use(row.recordId, purpose))
    if (!bytes || !System.secretEquals(ec.resource.digestBytes(bytes), row.contentHash)) unavailable()
    return bytes
}
function issue(p) {
    const imported =
        p.copyOnly &&
        !p.previous &&
        find(C, {...invoiceKey(p.invoiceId), contentTypeEnumId: "IctInvoiceDocument"})
            .condition("importedEvidenceStatus", "verified")
            .orderBy("-contentDate,-recordContentId")
            .limit(1)
            .list()[0]
    if (p.previous || imported) {
        const row = p.previous || imported
        if (row.recordId !== p.invoiceId) unavailable()
        return {
            invoiceContentId: row.recordContentId,
            pdfBytes: retained(row, "invoice-pdf"),
            contentHash: row.recordRevision || row.contentHash,
            pdfHash: row.contentHash,
            contentUseId: row.contentUseId
        }
    }
    const pdfBytes = ec.resource.xslFoTransform(p.printHtml, null, null, "application/pdf")
    const row = keep(
        p.invoiceId,
        "invoice-pdf",
        pdfBytes,
        p.pdfLocation,
        "IctInvoiceDocument",
        "Issued invoice " + p.invoiceId,
        p.contentHash
    )
    return {
        invoiceContentId: row.recordContentId,
        pdfBytes,
        contentHash: p.contentHash,
        pdfHash: row.contentHash,
        contentUseId: row.contentUseId
    }
}
function file(p) {
    lib.readInvoice(p)
    const row = one(C, {recordContentId: p.invoiceContentId})
    if (!row || row.recordId !== p.invoiceId || !isIssued(row)) unavailable()
    if (row.importedEvidenceStatus) {
        if (row.contentTypeEnumId === "IctReceipt" && one("mantle.humanres.expense.ExpenseClaim", {invoiceId: p.invoiceId}))
            unavailable()
        const purpose = one("moqui.resource.ProtectedContentUse", {contentUseId: row.contentUseId})?.purpose
        if (!["invoice-pdf", "invoice-support", "attachment"].includes(purpose)) unavailable()
        const pdf = purpose === "invoice-pdf"
        return {
            contentBytes: retained(row, purpose),
            fileName: pdf ? "Invoice-" + p.invoiceId + ".pdf" : "Attachment-" + row.recordContentId,
            contentType: pdf ? "application/pdf" : "application/octet-stream"
        }
    }
    const location = canonicalDbLocation(row.contentLocation)
    if (!location.startsWith(issuedFolder + p.invoiceId + "/")) unavailable()
    const ref = ec.resource.getLocationReference(location)
    return {
        contentBytes: retained(row, location.includes("/attachments/") ? "invoice-support" : "invoice-pdf"),
        fileName: ref.getFileName(),
        contentType: ref.getContentType()
    }
}
// An explicit provider for Assist. Authorize the invoice before looking up its content. Keep the
// supporting-file and protected-use checks of the record owner, including expiry and audience.
function documentFile(p) {
    lib.readInvoice(p)
    const content = ec.resource.script("component://mr-mantle/service/mantle/record/RecordContent.js")
    const row = content.one(INVOICE, p.invoiceId, p.invoiceContentId)
    if (!row || claimReceipt(row) || (row.audienceEnumId && row.audienceEnumId !== "RecInternal")) unavailable()
    let purpose = null
    let fileName
    if (isIssued(row)) {
        if (!row.contentUseId || !row.contentHash || row.isImmutable !== "Y" ||
                (row.importedEvidenceStatus && row.importedEvidenceStatus !== "verified")) unavailable()
        const use = one("moqui.resource.ProtectedContentUse", {contentUseId: row.contentUseId})
        if (use?.audience !== "internal" || !["invoice-pdf", "invoice-support", "attachment"].includes(use.purpose)) unavailable()
        purpose = use.purpose
        const blob = one("moqui.resource.ContentBlob", {blobId: row.contentHash})
        if (blob?.blobSize == null || blob.blobSize > 16 * 1024 * 1024) unavailable()
        fileName = purpose === "invoice-pdf" ? "Invoice-" + p.invoiceId + ".pdf"
            : String(row.contentLocation || "").split("/").pop() || "Attachment-" + row.recordContentId
    } else {
        fileName = source(row).fileName
    }
    const contentBytes = content.bytes(INVOICE, p.invoiceId, p.invoiceContentId, purpose)
    return {contentBytes, fileName, contentType: ec.resource.contentTypeOf(fileName) || "application/octet-stream"}
}
function claimReceipt(row) {
    return row.contentTypeEnumId === "IctReceipt" && one("mantle.humanres.expense.ExpenseClaim", {invoiceId: row.recordId})
}
function assertMutable(p) {
    const row = find(C, {recordContentId: p.invoiceContentId}).forUpdate(true).one()
    if (row?.recordEntityName !== INVOICE || (p.invoiceId && p.invoiceId !== row.recordId) || !lib.entityLib.active(row))
        unavailable()
    if (claimReceipt(row)) unavailable()
    if (isIssued(row)) denied("ISSUED_INVOICE_IMMUTABLE", "An issued invoice file cannot be replaced or removed")
    return {invoiceId: row.recordId}
}
// Guard even the alternate dbresource: spelling and repeated slashes.
function guardContent(p) {
    const original = p.originalValue
    const candidate = p.entityValue
    // The common guard protects all imported metadata. Historical paths differ from this service's issued folder.
    if (original?.importedEvidenceStatus) return {}
    if (!isIssued(original) && !isIssued(candidate)) return {}
    if (
        p.eecaOperation === "delete" ||
        candidate.recordEntityName !== INVOICE ||
        candidate.isImmutable !== "Y" ||
        !canonicalDbLocation(candidate.contentLocation).startsWith(issuedFolder + candidate.recordId + "/")
    )
        denied("ISSUED_INVOICE_IMMUTABLE", "An issued invoice file cannot be replaced or removed")
    if (p.eecaOperation === "create") {
        if (one(C, {contentLocation: candidate.contentLocation}))
            denied("ISSUED_INVOICE_IMMUTABLE", "This issued location is in use")
        return {}
    }
    for (const field of [
        "recordContentId",
        "recordId",
        "contentLocation",
        "contentDate",
        "userId",
        "isImmutable",
        "contentHash",
        "contentUseId"
    ]) {
        const before = original?.[field],
            after = candidate[field]
        if (field === "contentDate" ? lib.ms(before) !== lib.ms(after) : String(before ?? "") !== String(after ?? ""))
            denied("ISSUED_INVOICE_IMMUTABLE", "An issued invoice file's identity cannot be changed")
    }
    return {}
}

// Whose a file added to an invoice is. A person's call needs the edit permission of the invoice's side in an organization the
// user works in, and the file is the user's; a Mantle service checks its own and may name another.
function uploader(p) {
    if (!lib.entityLib.personCall()) return p.userId || ec.user.userId
    lib.writeInvoice({invoiceId: p.invoiceId}, false)
    return ec.user.userId
}

const operations = {options, annotate, freeze, assertMutable, guardContent, uploader, issue, file, documentFile}
;({
    execute: (op, parameters) => {
        if (!operations[op]) denied("OPERATION_UNKNOWN", "Unknown invoice attachment operation " + op)
        return operations[op](parameters)
    }
})
