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

feature("v5.0.0-5.2.4: a user has no more files and bytes on records than the deployer gives, and a removed one is not counted", {
    when() {
        const files = ec.resource.script("component://mr-mantle/service/mantle/record/RecordContent.js")
        const party = "mantle.party.Party", partyId = "RC_QUOTA"
        call("create#" + party, {partyId, partyTypeEnumId: "PtyPerson"})
        const upload = text => {
            const reference = ec.resource.getLocationReference("dbresource://mantle/content/spec/rc-quota.txt")
            reference.putText(text)
            return {name: "note.txt", size: text.length, getInputStream: () => reference.openStream()}
        }
        // of a user with no files yet
        const userId = "RC_QUOTA_USER"
        call("create#moqui.security.UserAccount", {userId, username: "rc.quota", userFullName: "Quota"})
        const add = text => {
            try {
                return files.create(party, partyId, {userId, contentTypeEnumId: "PcntInternal", contentFile: upload(text)})
            } catch (error) {
                ec.message.clearErrors()
                return String(error.message)
            }
        }
        const replace = (id, text) => {
            try {
                return files.update(party, partyId, id, {contentFile: upload(text)})
            } catch (error) {
                ec.message.clearErrors()
                return String(error.message)
            }
        }
        const inTransaction = body => ec.transaction.runUseOrBegin(null, "Change a file", body)
        const free = add("first file")
        const byCount = withConf("mantle@record-files-per-user", "2", () => {
            const second = add("second"), third = add("third")
            inTransaction(() => files.end(party, partyId, second))
            return {second, third, after: add("third")}
        })
        const byBytes = withConf("mantle@record-bytes-per-user", "20", () => ({
            fits: add("12345"), over: add("123456"), same: inTransaction(() => replace(free, "10 letters")),
            grown: inTransaction(() => replace(free, "more than ten letters"))
        }))
        const others = withConf("mantle@record-files-per-user", "1", () =>
            files.create(party, partyId, {contentTypeEnumId: "PcntInternal", userId: null, fileName: "made.txt", contentBytes: new Uint8Array([49])}))
        return {free, byCount, byBytes, others, size: Number(files.one(party, partyId, byBytes.fits).contentSize)}
    },
    then({free, byCount, byBytes, others, size}) {
        !free.includes("FILES_LIMIT")
        !byCount.second.includes("FILES_LIMIT")
        byCount.third.includes("FILES_LIMIT")
        !byCount.after.includes("FILES_LIMIT")
        !byBytes.fits.includes("FILES_LIMIT")
        byBytes.over.includes("FILES_LIMIT")
        byBytes.same == free
        byBytes.grown.includes("FILES_LIMIT")
        !!others
        size == 5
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

// Evidence (R38, R43; service/mantle/record/Evidence.js and RecordContent.js verifyImported)
const RS = "mantle.record.RecordServices."
const evidenceLib = () => ec.resource.script("component://mr-mantle/service/mantle/record/Evidence.js")
const ORG = "ORG_ZIZI_RETAIL"
// a user of its own group, one of ADMIN (every permission and organization) when admin
function evidenceUser(userId, admin) {
    if (ec.entity.find("moqui.security.UserAccount").condition({userId}).one()) return userId
    call("create#mantle.party.Party", {partyId: userId, partyTypeEnumId: "PtyPerson"})
    call("create#mantle.party.Person", {partyId: userId, firstName: "Evidence", lastName: userId})
    call("create#moqui.security.UserAccount", {userId, username: userId, partyId: userId, userFullName: "Evidence " + userId,
        currentPassword: "16ac58bbfa332c1c55bd98b53e60720bfa90d394", passwordHashType: "SHA"})
    if (admin) call("create#moqui.security.UserGroupMember", {userId, userGroupId: "ADMIN", fromDate: 0})
    return userId
}
// a call as a user, its error text or ""
function as(userId, name, parameters) {
    login(userId)
    ec.artifactExecution.disableAuthz()
    try {
        return {...call(name, parameters), error: ""}
    } catch (error) {
        ec.message.clearErrors()
        return {error: String(error.message)}
    } finally {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
    }
}
const code = out => (/([A-Z][A-Z0-9_]+):/.exec(out.error || "") || [])[1] || ""

feature("an organization's retention dates each protected use; what is past its date is listed and released, never before", {
    when() {
        const files = ec.resource.script("component://mr-mantle/service/mantle/record/RecordContent.js")
        const keeper = evidenceUser("EVIDENCE_KEEPER", true), plain = evidenceUser("EVIDENCE_PLAIN", false)
        const store = (evidenceKindEnumId, retainYears, userId = keeper) =>
            as(userId, RS + "store#EvidenceRetention", {organizationPartyId: ORG, evidenceKindEnumId, retainYears,
                changeReason: "Retention of " + evidenceKindEnumId})
        const refusals = {
            permission: code(store("EvkInvoicePdf", 7, plain)),
            years: code(store("EvkInvoicePdf", 101)),
            kind: code(store("RecInternal", 7))
        }
        store("EvkInvoicePdf", 5)
        const twice = store("EvkInvoicePdf", 7)
        store("EvkAttachment", 0)
        const policies = Array.from(ec.entity.find("mantle.record.EvidenceRetention")
            .condition({organizationPartyId: ORG, evidenceKindEnumId: "EvkInvoicePdf"}).useCache(false).list())
        // a kept file of a party the organization owns: retained 0 years, so past its date at once
        const partyId = "RC_EVIDENCE_PARTY"
        call("create#mantle.party.Party", {partyId, partyTypeEnumId: "PtyPerson", ownerPartyId: ORG})
        const recordContentId = files.retain("mantle.party.Party", partyId, {fileName: "kept.txt"}, new Uint8Array([1, 2, 3]))
        const kept = ec.entity.find(CONTENT).condition({recordContentId}).useCache(false).one()
        // an issued invoice PDF retained 7 years, and a claim receipt, with no retention set, kept forever
        const bytes = new Uint8Array([9, 8, 7])
        const longUse = evidenceLib().protect(bytes, {recordEntityName: INVOICE, recordId: "PROOF_RETAINED", purpose: "invoice-pdf",
            audience: "internal"}, ORG).contentUseId
        const foreverUse = evidenceLib().protect(bytes, {recordEntityName: INVOICE, recordId: "PROOF_RETAINED",
            purpose: "claim-receipt", audience: "internal"}, ORG).contentUseId
        const until = contentUseId => ec.entity.find("moqui.resource.ProtectedContentUse").condition({contentUseId}).one()
            .retainUntilDate
        // past its date too, and a quote's issue keeps it as its evidence
        const heldUse = evidenceLib().protect(bytes, {recordEntityName: INVOICE, recordId: "PROOF_RETAINED", purpose: "attachment",
            audience: "internal"}, ORG).contentUseId
        const eca = ec.artifactExecution.disableEntityEca()
        try {
            call("create#mantle.sales.quote.SalesQuoteIssue", {salesQuoteIssueId: "RC_HELD_ISSUE", contentUseId: heldUse})
        } finally {
            if (!eca) ec.artifactExecution.enableEntityEca()
        }
        const dates = {keptUntil: until(kept.contentUseId), longUntil: until(longUse), forever: until(foreverUse)}
        const expired = as(keeper, RS + "find#ExpiredEvidence", {organizationPartyId: ORG}).expiredList || []
        const release = (contentUseId, userId = keeper) =>
            as(userId, RS + "release#Evidence", {contentUseId, releaseReason: "Past its retention"})
        const early = code(release(longUse)), forever = code(release(foreverUse)), denied = code(release(kept.contentUseId, plain))
        const held = release(heldUse)
        const released = release(kept.contentUseId)
        const again = code(release(kept.contentUseId))
        return {
            refusals, twice, policies: policies.map(row => row.retainYears + ":" + (row.thruDate ? "ended" : "current")).sort(),
            keptUntil: dates.keptUntil, longYears: new Date(Number(dates.longUntil)).getUTCFullYear() - new Date().getUTCFullYear(),
            forever: dates.forever, listed: expired.map(row => row.contentUseId), keptUse: kept.contentUseId, longUse,
            early, foreverRefusal: forever, denied, released, again, held: held.error,
            ended: !!ec.entity.find(CONTENT).condition({recordContentId}).useCache(false).one().thruDate,
            record: ec.entity.find("mantle.record.EvidenceUse").condition({contentUseId: kept.contentUseId}).useCache(false).one(),
            useLeft: !!ec.entity.find("moqui.resource.ProtectedContentUse").condition({contentUseId: kept.contentUseId}).useCache(false).one()
        }
    },
    then(r) {
        r.refusals.permission == "PERMISSION_DENIED" && r.refusals.years == "RETENTION_INVALID" && r.refusals.kind == "EVIDENCE_KIND_INVALID"
        r.twice.error == "" && r.policies.join() == "5:ended,7:current"
        r.keptUntil != null && r.longYears == 7 && r.forever == null
        r.listed.includes(r.keptUse) && !r.listed.includes(r.longUse)
        r.early == "EVIDENCE_RETAINED" && r.foreverRefusal == "EVIDENCE_RETAINED" && r.denied == "PERMISSION_DENIED"
        r.released.error == "" && r.again == "EVIDENCE_RELEASED"
        r.held.includes("EVIDENCE_HELD") && r.held.includes("RC_HELD_ISSUE")
        r.ended && !r.useLeft
        r.record.releasedByUserId == "EVIDENCE_KEEPER" && r.record.releaseReason == "Past its retention"
    }
})

feature("an imported file is verified by another holder of EVIDENCE_VERIFY, with its proof, and is then reused", {
    when() {
        const files = ec.resource.script("component://mr-mantle/service/mantle/record/RecordContent.js")
        const verifier = evidenceUser("EVIDENCE_VERIFIER", true), importer = evidenceUser("EVIDENCE_IMPORTER", true)
        const plain = evidenceUser("EVIDENCE_PLAIN", false)
        const recordId = "PROOF_VERIFY"
        call("create#" + INVOICE, {invoiceId: recordId, fromPartyId: ORG, toPartyId: "EX_JOHN_DOE", statusId: "InvoiceInProcess"})
        // the bytes the import observed, with no original digest: a use of the invoice not verified, as the import makes it
        const bytes = new Uint8Array([4, 5, 6, 7])
        const action = {recordEntityName: INVOICE, recordId, purpose: "attachment", audience: "internal"}
        const stored = ec.resource.protectContent(bytes, action)
        const observedUse = (userId, n) => {
            // as the import writes it (protected::protect with imported evidence), which no script may: in SQL
            const contentUseId = "RC_OBSERVED_" + n
            ec.entity.runSqlStatement("transactional", "INSERT INTO protected_content_use (content_use_id, record_entity_name, " +
                "record_id, purpose, audience, blob_id, observed_date, verified, created_date) VALUES ('" + contentUseId + "', '" +
                INVOICE + "', '" + recordId + "', 'attachment', 'internal', '" + stored.contentHash + "', now(), 'N', now())", 1)
            const was = ec.artifactExecution.disableEntityEca()
            try {
                return call("create#" + CONTENT, {recordEntityName: INVOICE, recordId, contentTypeEnumId: "IctReceipt",
                    contentLocation: "dbresource://java/observed" + n + ".pdf", contentHash: stored.contentHash, contentUseId,
                    importedEvidenceStatus: "unverified", observedDate: ec.user.nowTimestamp, userId}).recordContentId
            } finally {
                if (!was) ec.artifactExecution.enableEntityEca()
            }
        }
        const own = observedUse(verifier, 1), other = observedUse(importer, 2), unknown = observedUse(null, 3)
        // an import that recorded no user (the row's default is the caller, so it is cleared as the import leaves it)
        ec.entity.runSqlStatement("transactional", "UPDATE record_content SET user_id = NULL WHERE record_content_id = '" + unknown + "'", 1)
        const verify = (userId, recordContentId, contentHash = stored.contentHash) =>
            as(userId, RS + "verify#ImportedEvidence", {recordContentId, contentHash})
        const before = (() => {
            try {
                files.bytes(INVOICE, recordId, other, "attachment")
                return ""
            } catch (error) {
                ec.message.clearErrors()
                return String(error.message)
            }
        })()
        const refusals = {
            permission: code(verify(plain, other)),
            self: code(verify(verifier, own)),
            changed: code(verify(verifier, other, ec.resource.digestText("other bytes")))
        }
        const verified = verify(verifier, other)
        const row = ec.entity.find(CONTENT).condition({recordContentId: other}).useCache(false).one()
        const proof = ec.entity.find("mantle.record.RecordContentVerification").condition({recordContentId: other}).one()
        const reused = Array.from(files.bytes(INVOICE, recordId, other)).join()
        // with no importer known, two verifiers: the first is recorded and the file waits, the same one again is refused
        const firstOfTwo = verify(verifier, unknown)
        const waiting = ec.entity.find(CONTENT).condition({recordContentId: unknown}).useCache(false).one().importedEvidenceStatus
        const sameAgain = code(verify(verifier, unknown))
        const secondOfTwo = verify(importer, unknown)
        const twoProofs = Array.from(ec.entity.find("mantle.record.RecordContentVerification").condition({recordContentId: unknown})
            .orderBy("verifiedDate,verificationId").list()).map(row => row.verifiedByUserId + ":" + (row.contentUseId ? "use" : "first"))
        const unknownRow = ec.entity.find(CONTENT).condition({recordContentId: unknown}).useCache(false).one()
        const unknownStatus = unknownRow.importedEvidenceStatus + ":" + (unknownRow.userId || "")
        return {before, refusals, verified, row, proof, reused, again: code(verify(verifier, other)), hash: stored.contentHash,
            two: {firstOfTwo, waiting, sameAgain, secondOfTwo, twoProofs, unknownStatus},
            newUse: ec.entity.find("moqui.resource.ProtectedContentUse").condition({contentUseId: verified.contentUseId}).one()}
    },
    then({before, refusals, verified, row, proof, reused, again, hash, newUse, two}) {
        two.firstOfTwo.error == "" && two.firstOfTwo.verified == false && two.waiting == "unverified"
        two.sameAgain == "EVIDENCE_SECOND_VERIFIER"
        two.secondOfTwo.verified == true && two.unknownStatus == "verified:"
        two.twoProofs.join() == "EVIDENCE_VERIFIER:first,EVIDENCE_IMPORTER:use"

        before.includes("RECORD_UNAVAILABLE")
        refusals.permission == "PERMISSION_DENIED" && refusals.self == "EVIDENCE_SELF_VERIFY" && refusals.changed == "EVIDENCE_CHANGED"
        verified.error == "" && row.importedEvidenceStatus == "verified" && row.contentUseId == verified.contentUseId
        newUse.verified == "Y" && newUse.blobId == hash
        proof.verifiedByUserId == "EVIDENCE_VERIFIER" && proof.contentHash == hash && proof.observedContentUseId == "RC_OBSERVED_2"
        proof.contentUseId == verified.contentUseId && proof.verifiedDate != null
        reused == "4,5,6,7"
        again == "EVIDENCE_NOT_UNVERIFIED"
    }
})

// The host reads a protected use only for a relying record the caller can read (crates/moqui-core/src/script/host/protected.rs):
// a use whose record is not there reads nothing, whatever the script names.
feature("a protected read finds its relying record first", {
    when() {
        const action = {recordEntityName: INVOICE, recordId: "RC_NO_SUCH_INVOICE", purpose: "invoice-pdf", audience: "internal"}
        const kept = ec.resource.protectContent(new Uint8Array([3, 3, 3]), action)
        let refused = ""
        try {
            ec.resource.readProtectedContent(kept.contentUseId, action)
        } catch (error) {
            ec.message.clearErrors()
            refused = String(error.message)
        }
        return {refused}
    },
    then({refused}) {
        refused.includes("Access denied to protected content")
    }
})
