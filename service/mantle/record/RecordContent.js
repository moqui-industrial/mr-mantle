// The owning services upload bytes and decide who may change a file. These checks also apply to
// direct entity writes. A caller cannot supply another owner's scope or an unchecked digest.
const {find, one, denied, ms} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const INVOICE = "mantle.account.invoice.Invoice"
const CONTENT = "mantle.record.RecordContent"
const USE = "moqui.resource.ProtectedContentUse"

function scope(invoice) {
    const internal = partyId => partyId && one("mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"}) && partyId
    return {
        organizationPartyId: invoice.overrideOrgPartyId || internal(invoice.fromPartyId) || internal(invoice.toPartyId) || null,
        scopeFromPartyId: invoice.fromPartyId || null,
        scopeToPartyId: invoice.toPartyId || null,
        scopeOverrideOrgPartyId: invoice.overrideOrgPartyId || null
    }
}

function workingHash(row) {
    // Only open a local file under this record and this attachment. Other locations may be links.
    const location = String(row.contentLocation || "")
    const folder = one("mantle.record.RecordLinkType", {recordEntityName: row.recordEntityName})?.contentPath
    const safe = value => /^[A-Za-z0-9_-]{1,40}$/.test(value)
    if (!safe(folder) || !safe(row.recordId) || !safe(row.recordContentId) || /[\\?#\x00-\x1f]|%2e|%2f|%5c/i.test(location))
        return null
    const roots = [
        "dbresource://mantle/content",
        ec.factory.getConfValue("mantle@content-root"),
        ec.factory.getConfValue("mantle@content-large-root")
    ]
    const name = location.slice(location.lastIndexOf("/") + 1)
    if (!name || name === "." || name === "..") return null
    const path = "/" + folder + "/" + row.recordId + "/content_" + row.recordContentId + "/" + name
    const receipt = row.recordEntityName === INVOICE && row.contentTypeEnumId === "IctReceipt"
        && location === "dbresource://mantle/expense-claim/" + row.recordId + "/content_" + row.recordContentId + "/" + name
    if (!receipt && !roots.some(root => root && location === String(root).replace(/\/+$/, "") + path)) return null
    const ref = ec.resource.getLocationReference(location)
    return ref.getExists() && ref.isFile() ? ec.resource.digest(location, "sha256") : null
}

function evidence(row, lock) {
    if (!row.contentUseId || !row.contentHash) return null
    const query = find(USE, {contentUseId: row.contentUseId}).useCache(false)
    const use = (lock ? query.forNoKeyUpdate(true) : query).one()
    const imported = row.importedEvidenceStatus === "verified"
    const audience =
        row.audienceEnumId === "RecExternal" ? "external" : row.audienceEnumId === "RecPublic" ? "public" : "internal"
    let purpose = "attachment"
    if (row.recordEntityName === INVOICE) {
        if (imported) {
            if (row.contentTypeEnumId === "IctInvoiceDocument") purpose = "invoice-pdf"
            if (row.contentTypeEnumId === "IctSupportingDocument") purpose = "invoice-support"
        } else {
            const support = String(row.contentLocation || "").includes("/attachments/")
            if (!support && row.contentTypeEnumId !== "IctInvoiceDocument") return null
            purpose = support ? "invoice-support" : "invoice-pdf"
        }
    }
    if (
        !use ||
        use.verified !== "Y" ||
        use.blobId !== row.contentHash ||
        use.recordEntityName !== row.recordEntityName ||
        use.recordId !== row.recordId ||
        use.audience !== audience ||
        purpose !== use.purpose
    )
        return null
    return use
}

function guard(row, original, operation) {
    const immutable = () => denied("ISSUED_INVOICE_IMMUTABLE", "A protected attachment cannot be changed or removed")
    if (original?.isImmutable === "Y" || original?.importedEvidenceStatus) {
        if (operation === "delete") immutable()
        for (const key of [
            "recordEntityName",
            "recordId",
            "contentLocation",
            "contentHash",
            "contentUseId",
            "contentTypeEnumId",
            "isImmutable",
            "recordRevision",
            "audienceEnumId",
            "sequenceNum",
            "userId",
            "description",
            "importedEvidenceStatus"
        ]) {
            if (String(row[key] ?? "") !== String(original[key] ?? "")) immutable()
        }
        for (const key of ["fromDate", "thruDate", "contentDate", "observedDate"])
            if (ms(row[key]) !== ms(original[key])) immutable()
    }
    if (operation === "delete") return
    if (original && (original.recordEntityName !== row.recordEntityName || original.recordId !== row.recordId))
        denied("RECORD_FIXED", "An attachment cannot be moved to another record")
    const invalid = () => denied("RECORD_UNAVAILABLE", "Choose an available record for this attachment")
    const registration = one("mantle.record.RecordLinkType", {recordEntityName: row.recordEntityName})
    if (!registration?.contentPath || registration.disabled === "Y" || !row.recordId || row.recordEntityName !== INVOICE)
        invalid()
    const header = ec.entity.find(INVOICE).condition("invoiceId", row.recordId).useCache(false).forNoKeyUpdate(true).one()
    if (!header) invalid()
    for (const [key, value] of Object.entries(scope(header))) row[key] = value
    if (original?.isImmutable === "Y" || original?.importedEvidenceStatus) return
    if (row.importedEvidenceStatus || row.observedDate)
        denied("CONTENT_IMPORT_ONLY", "Only a historical import may record the original observation")
    if (
        row.contentTypeEnumId &&
        registration.contentEnumTypeId &&
        one("moqui.basic.Enumeration", {enumId: row.contentTypeEnumId})?.enumTypeId !== registration.contentEnumTypeId
    )
        denied("CONTENT_TYPE_INVALID", "Choose a file type for this record")
    if (row.audienceEnumId && one("moqui.basic.Enumeration", {enumId: row.audienceEnumId})?.enumTypeId !== "RecordAudience")
        denied("CONTENT_AUDIENCE_INVALID", "Choose a record audience")
    if (row.contentHash && !/^[0-9a-f]{64}$/.test(row.contentHash))
        denied("CONTENT_HASH_INVALID", "The content hash must be a lowercase SHA-256 digest")
    if (row.isImmutable === "Y" || row.contentUseId) {
        if (row.isImmutable !== "Y" || !evidence(row, true))
            denied("CONTENT_USE_INVALID", "A protected file must match the verified version for this record")
    } else if (
        row.contentHash &&
        (row.contentHash !== original?.contentHash || row.contentLocation !== original?.contentLocation)
    ) {
        if (workingHash(row) !== row.contentHash) denied("CONTENT_HASH_INVALID", "The digest does not match this record's file")
    } else if (original?.contentHash && !row.contentHash) {
        denied("CONTENT_HASH_REQUIRED", "Save the new version with its content hash")
    }
}

function verify(recordContentId) {
    const info = ec.service
        .sync()
        .name("mantle.party.CommunicationServices.get#RecordLinkInfo")
        .parameters({recordEntityName: CONTENT, recordId: recordContentId, checkOnly: true})
        .call()
    const row = info?.recordVisible && one(CONTENT, {recordContentId})
    if (!row) denied("RECORD_UNAVAILABLE", "Choose an available attachment")
    if (row.importedEvidenceStatus === "missing") return "missing"
    if (row.importedEvidenceStatus === "mismatch") return "changed"
    if (!row.contentHash || row.importedEvidenceStatus === "unverified") return "notRecorded"
    if (row.contentUseId || row.isImmutable === "Y") {
        const use = evidence(row, false)
        if (!use) return "missing"
        const {recordEntityName, recordId, audience, purpose} = use
        try {
            const bytes = ec.resource.readProtectedContent(row.contentUseId, {recordEntityName, recordId, audience, purpose})
            return ec.resource.digestBytes(bytes) === row.contentHash ? "unchanged" : "changed"
        } catch (error) {
            ec.logger.warn("Failed to verify protected attachment " + recordContentId)
            return "missing"
        }
    }
    const digest = workingHash(row)
    return !digest ? "missing" : digest === row.contentHash ? "unchanged" : "changed"
}
;({scope, guard, verify})
