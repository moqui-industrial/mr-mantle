// Called after the domain service has authorized the parent and requested operation.
// Every lookup constrains the parent type, even when another entity has the same id.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {find, one, denied, ms, call, uncheckedCall} = lib
const INVOICE = "mantle.account.invoice.Invoice"
const CONTENT = "mantle.record.RecordContent"
const USE = "moqui.resource.ProtectedContentUse"
const PARTY = "mantle.party.Party"
const REQUEST = "mantle.request.Request"
const fileKinds = () => ec.resource.script("component://mr-mantle/service/mantle/record/FileKinds.js")
const unavailable = () => denied("RECORD_UNAVAILABLE", "Choose an available record attachment")
const allowed = [
    "contentTypeEnumId",
    "contentLocation",
    "description",
    "fromDate",
    "thruDate",
    "contentDate",
    "userId",
    "sequenceNum",
    "recordRevision",
    "audienceEnumId",
    "locale",
    "assetUsageEnumId",
    "assetLabel"
]
const metadata = fields => Object.fromEntries(allowed.filter(k => fields[k] !== undefined).map(k => [k, fields[k]]))
const audience = row =>
    row.audienceEnumId === "RecExternal" ? "external" : row.audienceEnumId === "RecPublic" ? "public" : "internal"
// The files of a record now, an imported one whatever its evidence status: an unverified or missing original is
// listed with its importedEvidenceStatus, and only its reuse (a decision, copy or send) needs verified bytes (M1).
function available(query) {
    return query.conditionDate("fromDate", "thruDate", null)
}
function findFiles(recordEntityName, recordId, history = false) {
    if (!recordEntityName || !recordId) unavailable()
    const query = find(CONTENT, {recordEntityName, recordId})
    return history ? query : available(query)
}
function findMany(recordEntityName, recordIds) {
    if (!recordEntityName || !recordIds) unavailable()
    return available(find(CONTENT, {recordEntityName}).condition("recordId", "in", recordIds.length ? recordIds : [null]))
}
function lookup(recordEntityName, recordContentId, lock = false) {
    if (!recordContentId || !recordEntityName) return null
    const query = available(find(CONTENT, {recordEntityName, recordContentId}))
    return (lock ? query.forUpdate(true) : query).limit(1).list()[0] || null
}
function oneFile(recordEntityName, recordId, recordContentId, lock = false) {
    const row = lookup(recordEntityName, recordContentId, lock)
    return row && recordId && row.recordId === recordId ? row : null
}
// Whether a file is kept as it is: issued, held as evidence, or brought in by an import.
const isProtected = row => row.isImmutable === "Y" || !!row.contentUseId || !!row.importedEvidenceStatus
function mutable(recordEntityName, recordId, id) {
    const row = oneFile(recordEntityName, recordId, id, true)
    if (!row || isProtected(row)) unavailable()
    return row
}
function parentOf(recordEntityName, recordId, lock = false) {
    const registration = recordEntityName && one("mantle.record.RecordLinkType", {recordEntityName})
    if (!recordId || !registration?.contentPath || registration.disabled === "Y") unavailable()
    const keys = Object.keys(ec.entity.makeValue(recordEntityName).getPrimaryKeys())
    if (keys.length !== 1) unavailable()
    const query = find(recordEntityName, {[keys[0]]: recordId}).useCache(false)
    const parent = (lock ? query.forNoKeyUpdate(true) : query).one()
    // a private note has no files
    if (!parent || parent.audienceEnumId === "RecPrivate") unavailable()
    return {parent: parent.getMap(), registration}
}
const internal = partyId =>
    partyId && partyId !== "_NA_" && one("mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"}) && partyId
function scope(invoice) {
    return {
        organizationPartyId: invoice.overrideOrgPartyId || internal(invoice.fromPartyId) || internal(invoice.toPartyId) || null,
        scopeFromPartyId: invoice.fromPartyId || null,
        scopeToPartyId: invoice.toPartyId || null,
        scopeOverrideOrgPartyId: invoice.overrideOrgPartyId || null
    }
}
function parentScope(type, p) {
    if (type === INVOICE || type === "mantle.account.payment.Payment") return scope(p)
    const fields = scope({})
    if (type === "mantle.order.return.ReturnHeader") {
        fields.scopeFromPartyId = p.returnVendorPartyId || internal(p.vendorPartyId) || null
        fields.scopeToPartyId = p.returnCustomerPartyId || internal(p.customerPartyId) || null
    }
    if (type === "mantle.party.communication.CommunicationEvent") {
        fields.scopeFromPartyId = p.fromPartyId || null
        fields.scopeToPartyId = p.toPartyId || null
    }
    let org = p.organizationPartyId || internal(p.ownerPartyId)
    if (type === "mantle.humanres.employment.Employment")
        org = one("mantle.party.PartyRelationship", {partyRelationshipId: p.partyRelationshipId})?.toPartyId
    if (type === "mantle.product.maintenance.AssetMaintenance" && p.assetId)
        org = internal(one("mantle.product.asset.Asset", {assetId: p.assetId})?.ownerPartyId)
    if (type === "mantle.product.quality.QualityInspection" && p.facilityId && !org)
        org = internal(one("mantle.facility.Facility", {facilityId: p.facilityId})?.ownerPartyId)
    // a box names no organization: its place's, or that of what the place is in
    if (type === "mantle.product.asset.Container" && p.facilityId)
        org = internal(
            ec.resource
                .script("component://mr-mantle/service/mantle/facility/FacilityScope.js")
                .facilityOrganization(p.facilityId)
        )
    fields.organizationPartyId = org && org !== "_NA_" ? org : null
    return fields
}

// For a file service whose record has no rule of its own to ask (a message): in a person's call, the record is one the user sees.
function requireVisible(recordEntityName, recordId) {
    if (!lib.personCall() || ec.artifactExecution.authzDisabled()) return
    const asked = {recordEntityName, recordId, checkOnly: true, withRecords: true}
    if (!call("mantle.party.CommunicationServices.get#RecordLinkInfo", asked).recordVisible) unavailable()
}
// The same for a change of one of its files: the user's own, or any of a message or note they wrote (RecordNotes.js author); a
// system administrator's, any.
function requireChange(recordEntityName, recordId, recordContentId) {
    if (!lib.personCall() || ec.artifactExecution.authzDisabled()) return
    requireVisible(recordEntityName, recordId)
    const row = oneFile(recordEntityName, recordId, recordContentId) || unavailable()
    if (row.userId === ec.user.userId || lib.access.systemAdmin()) return
    const notes = ec.resource.script("component://mr-mantle/service/mantle/record/RecordNotes.js")
    if (!notes.author(parentOf(recordEntityName, recordId).parent)) denied("PERMISSION_DENIED", "You may change only your own files")
}
// Whether the filters of the user's grant hold a record's files to its organizations: it names one of ours, and is not a kind
// that people see and work on whatever its organization is: those on a request, a task or a message, and those of the facility
// that keeps another company's asset.
const seenByPeople = [
    REQUEST,
    "mantle.work.effort.WorkEffort",
    "mantle.party.communication.CommunicationEvent",
    "mantle.product.asset.Asset",
    "mantle.product.maintenance.AssetMaintenance"
]
function heldToOrganization(type, id) {
    if (seenByPeople.includes(type)) return false
    const fields = parentScope(type, parentOf(type, id).parent)
    return Object.values(fields).some(partyId => internal(partyId))
}
// The write of a file's row, as the user, once the service has answered for the record: past the filters for a kind of
// seenByPeople, and for a record none of our organizations is named by (a person, an agreement of outside parties, a package
// of several organizations), which no filter lets anyone write.
function writeRow(verb, type, id, fields) {
    return (heldToOrganization(type, id) ? call : uncheckedCall)(verb + "#" + CONTENT, fields)
}
// The same for a row in hand (verb: update, delete), which writes what was set on it alone: an update service would give an
// empty userId its default.
function writeValue(verb, row) {
    const checked = heldToOrganization(row.recordEntityName, row.recordId) || ec.artifactExecution.disableAuthz()
    try {
        row[verb]()
    } finally {
        if (!checked) ec.artifactExecution.enableAuthz()
    }
}

const safe = value => !!value && /^[A-Za-z0-9_-]{1,40}$/.test(value)
function folderOf(type, id) {
    const {parent, registration} = parentOf(type, id)
    if (type === REQUEST && parent.requestTypeEnumId === "RqtHrCase") return "peoplecase"
    if (type === "mantle.product.maintenance.AssetMaintenance") {
        if (parent.assetId && !safe(parent.assetId)) unavailable()
        return "asset/" + (parent.assetId || "_NA_") + "/maintenance"
    }
    if (!safe(registration.contentPath)) unavailable()
    return registration.contentPath
}
// An uploaded file's name as one name in its folder, whatever the upload called it.
const fileName = name =>
    String(name || "file")
        .replace(/[\\/\x00-\x1f?#%:*"<>|]/g, "_")
        .replace(/^\.+/, "")
        .slice(0, 180) || "file"
function pathFor(type, id, fileId, name) {
    if (!safe(id) || !safe(fileId)) unavailable()
    const filename = fileName(name)
    const root =
        ec.factory.getConfValue(
            ResourceReference.isTextFilename(filename) ? "mantle@content-root" : "mantle@content-large-root"
        ) || "dbresource://mantle/content"
    return String(root).replace(/\/+$/, "") + "/" + folderOf(type, id) + "/" + id + "/content_" + fileId + "/" + filename
}
function validLocation(row) {
    if (!safe(row.recordId) || !safe(row.recordContentId)) return false
    const location = String(row.contentLocation || "")
    if (/[\\?#\x00-\x1f]|%2e|%2f|%5c/i.test(location)) return false
    const name = location.slice(location.lastIndexOf("/") + 1)
    if (!name || name === "." || name === "..") return false
    const suffix = "/" + row.recordId + "/content_" + row.recordContentId + "/" + name
    if (
        row.recordEntityName === INVOICE &&
        row.contentTypeEnumId === "IctReceipt" &&
        location === "dbresource://mantle/expense-claim" + suffix
    )
        return true
    const roots = [
        "dbresource://mantle/content",
        ec.factory.getConfValue("mantle@content-root"),
        ec.factory.getConfValue("mantle@content-large-root")
    ]
    const path = "/" + folderOf(row.recordEntityName, row.recordId) + suffix
    return roots.some(root => root && location === String(root).replace(/\/+$/, "") + path)
}
function workingHash(row) {
    if (!validLocation(row)) return null
    const ref = ec.resource.getLocationReference(row.contentLocation)
    return ref.getExists() && ref.isFile() ? ec.resource.digest(row.contentLocation, "sha256") : null
}
function write(row, file) {
    const name = file.getName?.() || file.name
    fileKinds().check(name, file)
    const location = pathFor(row.recordEntityName, row.recordId, row.recordContentId, name)
    const stream = file.getInputStream()
    try {
        ec.resource.getLocationReference(location).putStream(stream)
    } finally {
        stream.close()
    }
    const contentSize = ec.resource.getLocationReference(location).getSize()
    return {contentLocation: location, contentHash: ec.resource.digest(location, "sha256"), contentSize}
}
// Refuse a person's file past what one user may keep on records (mantle@record-files-per-user, @record-bytes-per-user), or with
// `kept`, its row, one that replaces a file of theirs: an uploaded file, or a text a person's call gives. What the server
// makes or copies itself is not asked.
function checkRoom(userId, size, kept = null) {
    if (!userId) return
    const use = () => {
        const total = available(ec.entity.find(CONTENT + "UserTotal").condition({userId}))
            .selectFields(["fileCount", "byteTotal"])
            .disableAuthz()
            .list()[0]
        return {files: Number(total?.fileCount || 0), bytes: Number(String(total?.byteTotal ?? 0))}
    }
    const more = Number(size || 0) - Number(kept?.contentSize || 0)
    const limits = ec.resource.script("component://mr-mantle/service/mantle/other/Limits.js")
    if (limits.noRoom("record-files-per-user", "record-bytes-per-user", more, use, kept ? 0 : 1))
        denied("FILES_LIMIT", "You have as many files as one user may keep here: remove some first")
}
const sizeOf = file => file.size ?? file.getSize?.() ?? 0
// A text given as a file, by the malware scan: an uploaded one was scanned as it arrived, and bytes are the server's copy
// of a record's file (move).
function checkText(fields) {
    if (fields.contentFile || fields.contentBytes != null || !fields.contentText) return
    ec.resource
        .script("component://framework/service/org/moqui/resource/MalwareScan.js")
        .check([{content: String(fields.contentText), fileName: fileName(fields.fileName || "content.txt")}], "a record's file")
}
function create(recordEntityName, recordId, fields = {}) {
    checkText(fields)
    const recordContentId = ec.entity.sequencedIdPrimary(CONTENT, 0, 50)
    const row = {...metadata(fields), recordEntityName, recordId, recordContentId}
    const owner = row.userId || ec.user.userId
    if (fields.contentFile) checkRoom(owner, sizeOf(fields.contentFile))
    else if (fields.contentText != null && lib.personCall()) checkRoom(owner, String(fields.contentText).length)
    if (fields.contentFile) Object.assign(row, write(row, fields.contentFile))
    else if (fields.contentText != null || fields.contentBytes != null) {
        row.contentLocation = pathFor(recordEntityName, recordId, recordContentId, fields.fileName || "content.txt")
        const ref = ec.resource.getLocationReference(row.contentLocation)
        if (fields.contentBytes != null) ref.putBytes(fields.contentBytes)
        else ref.putText(String(fields.contentText))
        row.contentHash = workingHash(row)
        row.contentSize = ref.getSize()
    } else if (row.contentLocation) {
        row.contentHash = workingHash(row)
        if (row.contentHash) row.contentSize = ec.resource.getLocationReference(row.contentLocation).getSize()
    }
    writeRow("create", recordEntityName, recordId, row)
    return recordContentId
}
function update(recordEntityName, recordId, recordContentId, fields = {}) {
    const row = mutable(recordEntityName, recordId, recordContentId)
    const patch = metadata(fields)
    if (fields.contentFile) checkRoom(row.userId, sizeOf(fields.contentFile), row)
    if (fields.contentFile) Object.assign(patch, write(row, fields.contentFile))
    else if (patch.contentLocation) patch.contentHash = workingHash({...row.getMap(), ...patch})
    writeRow("update", recordEntityName, recordId, {recordContentId, ...patch})
    return recordContentId
}
function end(recordEntityName, recordId, recordContentId, thruDate = ec.user.nowTimestamp) {
    return update(recordEntityName, recordId, recordContentId, {thruDate})
}
function save(recordEntityName, recordId, recordContentId, contentFile) {
    const row = mutable(recordEntityName, recordId, recordContentId)
    checkRoom(row.userId, sizeOf(contentFile), row)
    const patch = write(row, contentFile)
    writeRow("update", recordEntityName, recordId, {recordContentId, ...patch})
    return patch.contentLocation
}
// The digest of a file whose bytes were replaced where they are: a new version, or an earlier one put back.
function rehash(recordEntityName, recordId, recordContentId) {
    const row = mutable(recordEntityName, recordId, recordContentId)
    row.contentHash = workingHash(row) || unavailable()
    row.contentSize = ec.resource.getLocationReference(row.contentLocation).getSize()
    writeValue("update", row)
}
// A file ended by its removal, of a row read locked, once its bytes are back where they were.
function restore(row, thruDate = null) {
    if (isProtected(row)) unavailable()
    row.thruDate = thruDate
    row.contentHash = workingHash(row) || unavailable()
    writeValue("update", row)
}
// A file's row deleted with its record's own (a message's), whose service answers for its bytes.
function remove(row) {
    if (isProtected(row)) unavailable()
    writeValue("delete", row)
}
// The same host can hold ordinary attachments and different protected outputs. A
// payment receipt, for example, cannot be used as a check image for the same payment.
function purposeOf(row) {
    const type = row.contentTypeEnumId
    if (row.importedEvidenceStatus)
        return row.recordEntityName === INVOICE && type === "IctInvoiceDocument" ? "invoice-pdf" : "attachment"
    switch (row.recordEntityName) {
        case REQUEST:
            if (type === "RqCntCaseSummary") return "case-summary"
            if (type === "RqCntRfqPublished") return "published-rfq"
            break
        case "mantle.account.payment.Payment":
            return (
                {PctReceipt: "payment-receipt", PctCheckImage: "payment-check", PctPaymentDocument: "payment-detail"}[type] ||
                "payment-evidence"
            )
        case "mantle.party.agreement.Agreement":
            if (type === "AcntApprovedVersion") return "approved-agreement"
            if (type === "AcntDocument") return "accepted-agreement"
            break
        case "mantle.other.budget.Budget":
            return "approved-budget"
        case "mantle.marketing.campaign.CampaignSend":
            return "prepared-attachment"
        case "mantle.shipment.ShipmentPackageLabel":
            return "shipping-label"
        case "mantle.order.return.ReturnHeader":
            return (
                {
                    RtcntAuthorization: "return-authorization",
                    RtcntReturnLabel: "return-label",
                    RtcntCustomerEvidence: "return-evidence"
                }[type] || "attachment"
            )
    }
    return "attachment"
}
// Whether name, a folder in a record's own content folder, is that of a file of this type (pathFor: content_<its id>).
function isTypeFolder(recordEntityName, contentTypeEnumId, name) {
    const recordContentId = /^content_(.+)$/i.exec(name)?.[1]
    if (!recordContentId) return false
    // a store may read a folder's name in any case
    const ids = [recordContentId, recordContentId.toUpperCase(), recordContentId.toLowerCase()]
    return (
        ec.entity
            .find(CONTENT)
            .condition({recordEntityName, contentTypeEnumId})
            .condition("recordContentId", "in", ids)
            .disableAuthz()
            .count() > 0
    )
}
const RETAIN = "mantle.record.RecordContent.retain"
const evidenceLib = () => ec.resource.script("component://mr-mantle/service/mantle/record/Evidence.js")
// The organization whose evidence a record's kept file is: the one its attachments are scoped to (parentScope).
const organizationOf = (recordEntityName, recordId) =>
    parentScope(recordEntityName, parentOf(recordEntityName, recordId).parent).organizationPartyId
function retain(recordEntityName, recordId, fields, bytes, purpose = null) {
    const recordContentId = ec.entity.sequencedIdPrimary(CONTENT, 0, 50)
    const row = {...metadata(fields), recordEntityName, recordId, recordContentId, isImmutable: "Y"}
    if (recordEntityName === REQUEST)
        row.audienceEnumId = ec.resource
            .script("component://mr-mantle/service/mantle/request/RequestContent.js")
            .audience(row.contentTypeEnumId)
    purpose ||= purposeOf(row)
    if (purpose !== purposeOf(row)) unavailable()
    const kept = evidenceLib().protect(
        bytes,
        {recordEntityName, recordId, purpose, audience: audience(row)},
        organizationOf(recordEntityName, recordId)
    )
    if (!row.contentLocation)
        row.contentLocation = pathFor(recordEntityName, recordId, recordContentId, fields.fileName || "document.pdf")
    ec.resource.getLocationReference(row.contentLocation).putBytes(bytes)
    const context = ec.context.sharedMap
    const before = context[RETAIN]
    context[RETAIN] = kept.contentUseId
    try {
        writeRow("create", recordEntityName, recordId, {
            ...row,
            contentUseId: kept.contentUseId,
            contentHash: kept.contentHash
        })
    } finally {
        context[RETAIN] = before
    }
    return recordContentId
}
function bytes(recordEntityName, recordId, id, expectedPurpose = null) {
    const row = oneFile(recordEntityName, recordId, id)
    if (!row || (expectedPurpose && row.isImmutable !== "Y")) unavailable()
    let data
    if (row.importedEvidenceStatus === "unverified" && !expectedPurpose) {
        // the bytes observed at import, shown as unverified; never the source of a reuse
        const use = observed(row)
        if (!use) unavailable()
        const {purpose, audience} = use
        data = ec.resource.readObservedContent(use.contentUseId, {recordEntityName, recordId, purpose, audience})
    } else if (row.isImmutable === "Y" || row.contentUseId) {
        const use = evidence(row, false)
        if (!use || (expectedPurpose && use.purpose !== expectedPurpose)) unavailable()
        data = ec.resource.readProtectedContent(use.contentUseId, {
            recordEntityName,
            recordId,
            purpose: use.purpose,
            audience: use.audience
        })
    } else {
        if (!validLocation(row)) unavailable()
        const stream = ec.resource.getLocationReference(row.contentLocation).openStream()
        if (!stream) unavailable()
        try {
            data = stream.readAllBytes()
        } finally {
            stream.close()
        }
    }
    if (row.contentHash && ec.resource.digestBytes(data) !== row.contentHash) unavailable()
    return data
}
function move(type, source, target) {
    if (type !== PARTY || !target || target === source) unavailable()
    const files = Array.from(findFiles(type, source).forUpdate(true).list())
    for (const row of files) {
        const fields = metadata(row.getMap())
        if (row.contentUseId || row.isImmutable === "Y") {
            // The original identifier and sealed action still belong to the retired party.
            fields.fileName =
                String(row.contentLocation || "")
                    .split("/")
                    .pop() || "attachment"
            delete fields.contentLocation
            retain(type, target, fields, bytes(type, source, row.recordContentId))
            continue
        }
        if (row.contentLocation) {
            fields.fileName = String(row.contentLocation).split("/").pop()
            fields.contentBytes = bytes(type, source, row.recordContentId)
            delete fields.contentLocation
        }
        create(type, target, fields)
        end(type, source, row.recordContentId)
    }
    return files.length
}

function evidence(row, lock) {
    if (!row.contentUseId || !row.contentHash) return null
    const query = find(USE, {contentUseId: row.contentUseId}).useCache(false)
    const use = (lock ? query.forNoKeyUpdate(true) : query).one()
    const imported = row.importedEvidenceStatus === "verified"
    let purpose = purposeOf(row)
    if (row.recordEntityName === INVOICE && !imported) {
        const support = String(row.contentLocation || "").includes("/attachments/")
        if (!support && row.contentTypeEnumId !== "IctInvoiceDocument") return null
        purpose = support ? "invoice-support" : "invoice-pdf"
    }
    if (
        !use ||
        use.verified !== "Y" ||
        use.blobId !== row.contentHash ||
        use.recordEntityName !== row.recordEntityName ||
        use.recordId !== row.recordId ||
        use.audience !== audience(row) ||
        purpose !== use.purpose
    )
        return null
    return use
}

// The use of an imported file whose observed bytes were never matched to an original: the same action, purpose and
// audience as a verified use (evidence), with verified N.
function observed(row) {
    if (!row.contentUseId || !row.contentHash) return null
    const use = find(USE, {contentUseId: row.contentUseId}).useCache(false).one()
    if (
        !use ||
        use.verified === "Y" ||
        use.blobId !== row.contentHash ||
        use.recordEntityName !== row.recordEntityName ||
        use.recordId !== row.recordId ||
        use.audience !== audience(row) ||
        use.purpose !== purposeOf(row)
    )
        return null
    return use
}

function guard(row, original, operation) {
    const immutable = () =>
        denied(
            (original?.recordEntityName || row.recordEntityName) === INVOICE
                ? "ISSUED_INVOICE_IMMUTABLE"
                : "RECORD_CONTENT_IMMUTABLE",
            "A protected attachment cannot be changed or removed"
        )
    if (original?.isImmutable === "Y" || original?.importedEvidenceStatus) {
        if (operation === "delete") immutable()
        // what the release of the use past its retention ends (Evidence.js release): its thruDate alone
        const shared = ec.context.sharedMap
        const releasing = !!original.contentUseId && shared[evidenceLib().RELEASE] === original.contentUseId && !original.thruDate
        // what a verification of the imported file changes (verifyImported): its use and its status, to verified
        const verifying =
            shared[VERIFY] === original.recordContentId &&
            original.importedEvidenceStatus === "unverified" &&
            row.importedEvidenceStatus === "verified"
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
            "locale",
            "assetUsageEnumId",
            "assetLabel",
            "userId",
            "description",
            "importedEvidenceStatus"
        ]) {
            if (verifying && ["contentUseId", "importedEvidenceStatus"].includes(key)) continue
            // a write gives an empty userId its default (the caller); a verification keeps the import's, empty
            if (verifying && key === "userId" && !original.userId) {
                row.userId = null
                continue
            }
            if (String(row[key] ?? "") !== String(original[key] ?? "")) immutable()
        }
        for (const key of ["fromDate", "thruDate", "contentDate", "observedDate"])
            if (ms(row[key]) !== ms(original[key]) && !(releasing && key === "thruDate")) immutable()
        if (verifying && !evidence(row, true)) denied("CONTENT_USE_INVALID", "A verified file must match its verified version")
    }
    if (operation === "delete") return
    if (original && (original.recordEntityName !== row.recordEntityName || original.recordId !== row.recordId))
        denied("RECORD_FIXED", "An attachment cannot be moved to another record")
    const {parent, registration} = parentOf(row.recordEntityName, row.recordId, true)
    for (const [key, value] of Object.entries(parentScope(row.recordEntityName, parent))) row[key] = value
    if (original?.isImmutable === "Y" || original?.importedEvidenceStatus) return
    if (
        (row.locale && row.recordEntityName !== "mantle.product.bom.ProductBom") ||
        ((row.assetUsageEnumId || row.assetLabel) && row.recordEntityName !== "mantle.marketing.campaign.CampaignSend")
    )
        denied("CONTENT_TYPE_INVALID", "Choose attachment attributes for this record")
    if (row.recordEntityName === PARTY) {
        row.contentTypeEnumId ||= "PcntUserDefined"
        if (!["PcntInternal", "PcntUserDefined"].includes(row.contentTypeEnumId)) denied("PARTY_SLOT", "Use a typed party slot")
    }
    if (row.recordEntityName === REQUEST) {
        row.audienceEnumId = ec.resource
            .script("component://mr-mantle/service/mantle/request/RequestContent.js")
            .audience(row.contentTypeEnumId)
        if (
            ["RqCntCaseSummary", "RqCntRfqPublished"].includes(row.contentTypeEnumId) &&
            row.isImmutable !== "Y" &&
            !original?.importedEvidenceStatus
        )
            denied("CONTENT_USE_INVALID", "Use the issuing service for a published document")
    }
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
        if (
            row.isImmutable !== "Y" ||
            (row.recordEntityName !== INVOICE && ec.context.sharedMap[RETAIN] !== row.contentUseId) ||
            !evidence(row, true)
        )
            denied("CONTENT_USE_INVALID", "A protected file must match the verified version for this record")
    } else if (
        row.contentHash &&
        (row.contentHash !== original?.contentHash || row.contentLocation !== original?.contentLocation)
    ) {
        // A delegated create need not grant the uploader read access to DbResource. Verify the
        // exact file of the validated parent and attachment, without exposing its bytes or digest.
        const wasDisabled = ec.artifactExecution.disableAuthz()
        try {
            if (workingHash(row) !== row.contentHash) denied("CONTENT_HASH_INVALID", "The digest does not match this record's file")
        } finally {
            if (!wasDisabled) ec.artifactExecution.enableAuthz()
        }
    } else if (original?.contentHash && !row.contentHash) {
        denied("CONTENT_HASH_REQUIRED", "Save the new version with its content hash")
    }
}

// verify#ImportedEvidence (R43): an imported file whose bytes no original attested (unverified) verified by a holder of
// EVIDENCE_VERIFY who did not import it (the user the import recorded on the attachment), after checking it: the bytes the
// import observed, which must still have the digest the verifier saw (contentHash), are kept as a verified use of the
// record, retained as the organization keeps the kind (Evidence.js), and the attachment points at it, verified, so a
// decision, copy or send may reuse it. The proof is a RecordContentVerification row: who, when, the digest seen and both
// uses. A file whose import recorded no user (an offline import has no user of its own, so whoever ran it is not known) needs
// a second verifier: the first verification is recorded with no use and the file stays unverified, and another holder who
// saw the same digest verifies it. Refuses a file that is not unverified (EVIDENCE_NOT_UNVERIFIED), the importer
// (EVIDENCE_SELF_VERIFY), the first verifier again (EVIDENCE_SECOND_VERIFIER) and bytes that differ from the digest given or
// recorded (EVIDENCE_CHANGED).
const VERIFY = "mantle.record.RecordContent.verify"
const VERIFICATION = "mantle.record.RecordContentVerification"
function verifyImported(p) {
    if (!ec.user.userId || !lib.access.has("EVIDENCE_VERIFY")) denied("PERMISSION_DENIED", "EVIDENCE_VERIFY is required")
    const seen = String(p.contentHash || "").trim()
    if (!/^[0-9a-f]{64}$/.test(seen))
        denied("CONTENT_HASH_INVALID", "Give the SHA-256 of the bytes you verified, in lowercase hex")
    const info = ec.service
        .sync()
        .name("mantle.party.CommunicationServices.get#RecordLinkInfo")
        .parameters({recordEntityName: CONTENT, recordId: p.recordContentId, checkOnly: true})
        .disableAuthz()
        .call()
    const row = info?.recordVisible && find(CONTENT, {recordContentId: p.recordContentId}).useCache(false).forUpdate(true).one()
    if (!row || row.thruDate) denied("RECORD_UNAVAILABLE", "Choose an available attachment")
    if (row.importedEvidenceStatus !== "unverified")
        denied("EVIDENCE_NOT_UNVERIFIED", "Only an imported file no original attested is verified")
    if (row.userId && row.userId === ec.user.userId)
        denied("EVIDENCE_SELF_VERIFY", "Whoever imported a file does not verify it; another verifier does")
    const use = observed(row)
    if (!use) unavailable()
    const {recordEntityName, recordId, purpose} = use
    const data = ec.resource.readObservedContent(use.contentUseId, {recordEntityName, recordId, purpose, audience: use.audience})
    const digest = ec.resource.digestBytes(data)
    if (digest !== seen || digest !== row.contentHash)
        denied("EVIDENCE_CHANGED", "The file's bytes are not the ones verified: check it again")
    // get#RecordLinkInfo has said the verifier sees the attachment, which its organization fields alone need not
    const proof = fields =>
        uncheckedCall("create#" + VERIFICATION, {
            recordContentId: row.recordContentId,
            verifiedByUserId: ec.user.userId,
            verifiedDate: ec.user.nowTimestamp,
            contentHash: digest,
            observedContentUseId: use.contentUseId,
            note: p.note ? String(p.note).slice(0, 255) : null,
            ...fields
        }).verificationId
    if (!row.userId) {
        const first = Array.from(
            find(VERIFICATION, {recordContentId: row.recordContentId, contentHash: digest})
                .condition("contentUseId", "is-null", null)
                .list()
        )
        if (first.some(earlier => earlier.verifiedByUserId === ec.user.userId))
            denied("EVIDENCE_SECOND_VERIFIER", "A file whose importer is not known needs another verifier than the first")
        if (!first.length) return {verificationId: proof({}), contentUseId: null, verified: false}
    }
    const kept = evidenceLib().protect(
        data,
        {recordEntityName, recordId, purpose: purposeOf(row), audience: audience(row)},
        row.organizationPartyId || organizationOf(recordEntityName, recordId)
    )
    const context = ec.context.sharedMap
    const before = context[VERIFY]
    context[VERIFY] = row.recordContentId
    try {
        row.set("contentUseId", kept.contentUseId)
        row.set("importedEvidenceStatus", "verified")
        writeValue("update", row)
    } finally {
        context[VERIFY] = before
    }
    return {verificationId: proof({contentUseId: kept.contentUseId}), contentUseId: kept.contentUseId, verified: true}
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
;({
    scope,
    guard,
    verify,
    verifyImported,
    validLocation,
    fileName,
    find: findFiles,
    findMany,
    lookup,
    one: oneFile,
    create,
    update,
    end,
    save,
    rehash,
    restore,
    remove,
    retain,
    bytes,
    isTypeFolder,
    requireVisible,
    requireChange,
    move
})
