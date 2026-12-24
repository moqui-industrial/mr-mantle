// Evidence an organization keeps (plans/archive/Data-Model-Review.md M1 and R38; Party.md "The content hash"): each kind is retained
// for the years the organization sets (EvidenceRetention, a dated policy in the one form of M4), forever with none set. Every
// writer of a protected use goes through protect, which dates the use's retention and records it with its organization
// (EvidenceUse); the uses past their date are listed (expired) and a permitted user releases them (release). Nothing is
// released on its own.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {find, one, call, uncheckedCall, denied, access, ms} = lib
const facilityScope = ec.resource.script("component://mr-mantle/service/mantle/facility/FacilityScope.js")
const POLICY = "mantle.record.EvidenceRetention"
const EVIDENCE = "mantle.record.EvidenceUse"
const CONTENT = "mantle.record.RecordContent"
// what release names in the shared context while it ends the attachments that held the use (RecordContent.js guard)
const RELEASE = "mantle.record.Evidence.release"
// the records other than attachments that keep a use as their evidence, which a release refuses while they are there
const HOLDERS = [
    ["mantle.sales.quote.SalesQuoteIssue", "quote issue", "salesQuoteIssueId"],
    ["mantle.humanres.expense.ExpenseClaimReceiptEvidence", "claim receipt", "receiptEvidenceId"]
]

const kindOf = purpose =>
    (purpose && find("moqui.basic.Enumeration", {enumTypeId: "EvidenceKind", enumCode: purpose}).useCache(true).one()) || null
const internal = partyId =>
    !!partyId && partyId !== "_NA_" && !!one("mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"})
// The organization's retention row of a kind in effect at a date, or null.
function policyAt(organizationPartyId, evidenceKindEnumId, at = ec.user.nowTimestamp) {
    if (!organizationPartyId || !evidenceKindEnumId) return null
    const rows = Array.from(find(POLICY, {organizationPartyId, evidenceKindEnumId}).useCache(false).list())
    return lib.rowInEffect(rows, at)
}
// The earliest date a use of the kind (its purpose) made at a date may be released, or null: kept forever.
function retainUntil(organizationPartyId, purpose, at = ec.user.nowTimestamp) {
    const years = policyAt(organizationPartyId, kindOf(purpose)?.enumId, at)?.retainYears
    if (years == null || years === "") return null
    const until = new Date(ms(at))
    until.setUTCFullYear(until.getUTCFullYear() + Number(years))
    return until
}
// ec.resource.protectContent for a Mantle writer: the use dated by the organization's retention of its kind and recorded
// with them, whichever organization that is or none: the writer has answered for the record. Returns the host's answer,
// {contentUseId, contentHash}.
function protect(bytes, use, organizationPartyId) {
    const organization = internal(organizationPartyId) ? organizationPartyId : null
    const retainUntilDate = retainUntil(organization, use.purpose)
    const kept = ec.resource.protectContent(bytes, Object.assign({}, use, {retainUntilDate}))
    uncheckedCall("create#" + EVIDENCE, {
        contentUseId: kept.contentUseId,
        organizationPartyId: organization,
        evidenceKindEnumId: kindOf(use.purpose)?.enumId || null,
        recordEntityName: use.recordEntityName,
        recordId: use.recordId,
        retainUntilDate,
        createdDate: ec.user.nowTimestamp
    })
    return kept
}

// An organization of the user's (EVIDENCE_ADMIN in it), or refused.
function organizationFor(organizationPartyId) {
    if (!ec.user.userId || !access.has("EVIDENCE_ADMIN")) denied("PERMISSION_DENIED", "EVIDENCE_ADMIN is required")
    if (!internal(organizationPartyId) || !facilityScope.owns(facilityScope.scope("COMMONS"), organizationPartyId))
        denied("RECORD_UNAVAILABLE", "Organization " + (organizationPartyId || "") + " is not available")
    return organizationPartyId
}
// store#EvidenceRetention: from now, the years an organization keeps a kind of evidence (empty: forever), with the reason; the
// row in effect ends then, its end's reason on its thruDate. ended Y ends it with no successor. Refuses an unknown kind
// (EVIDENCE_KIND_INVALID), years outside 0 to 100 (RETENTION_INVALID) and a change with no reason.
function store(p) {
    const organizationPartyId = organizationFor(p.organizationPartyId)
    const kind = p.evidenceKindEnumId && one("moqui.basic.Enumeration", {enumId: p.evidenceKindEnumId})
    if (kind?.enumTypeId !== "EvidenceKind") denied("EVIDENCE_KIND_INVALID", "Choose a kind of evidence")
    const changeReason = String(p.changeReason || "").trim()
    if (!changeReason) denied("CHANGE_REASON_REQUIRED", "Give the reason for the change")
    const years = p.retainYears == null || String(p.retainYears).trim() === "" ? null : Number(p.retainYears)
    if (years != null && !(Number.isInteger(years) && years >= 0 && years <= 100))
        denied("RETENTION_INVALID", "Keep evidence for 0 to 100 whole years, or leave the years empty to keep it forever")
    find("mantle.party.Party", {partyId: organizationPartyId}).forNoKeyUpdate(true).one()
    const now = ec.user.nowTimestamp
    const current = policyAt(organizationPartyId, kind.enumId, now)
    if (current) lib.endRow(POLICY, {evidenceRetentionId: current.evidenceRetentionId}, now, changeReason)
    if (p.ended === "Y" || p.ended === true) return {evidenceRetentionId: null}
    const created = call("create#" + POLICY, {
        organizationPartyId,
        evidenceKindEnumId: kind.enumId,
        retainYears: years,
        fromDate: now,
        changeReason
    })
    return {evidenceRetentionId: created.evidenceRetentionId}
}
// find#ExpiredEvidence: the organization's protected uses past their date and not released, the earliest first (at most 200).
function expired(p) {
    const organizationPartyId = organizationFor(p.organizationPartyId)
    let query = find(EVIDENCE, {organizationPartyId})
        .condition("releasedDate", "is-null", null)
        .condition("retainUntilDate", "is-not-null", null)
        .condition("retainUntilDate", "less-equals", ec.user.nowTimestamp)
    if (p.evidenceKindEnumId) query = query.condition("evidenceKindEnumId", p.evidenceKindEnumId)
    const rows = Array.from(query.orderBy("retainUntilDate,contentUseId").limit(200).list())
    return {expiredList: rows.map(row => lib.map(row))}
}
// release#Evidence: a use past its date, of an organization of the user's, released with the reason: the attachments that
// held it end, the framework releases the use (its bytes go once nothing else refers to them) and the release is recorded.
// Refuses a use still retained (EVIDENCE_RETAINED), one kept forever, one released, another organization's, and one a quote's
// issue or a claim's submitted receipt keeps as its own evidence (EVIDENCE_HELD).
function release(p) {
    const row = p.contentUseId && find(EVIDENCE, {contentUseId: p.contentUseId}).useCache(false).forUpdate(true).one()
    if (!row) denied("RECORD_UNAVAILABLE", "The evidence is not available")
    organizationFor(row.organizationPartyId)
    const reason = String(p.releaseReason || "").trim()
    if (!reason) denied("CHANGE_REASON_REQUIRED", "Give the reason for the release")
    if (row.releasedDate) denied("EVIDENCE_RELEASED", "The evidence was released already")
    if (!row.retainUntilDate || ms(row.retainUntilDate) > ms(ec.user.nowTimestamp))
        denied(
            "EVIDENCE_RETAINED",
            "The evidence is retained " + (row.retainUntilDate ? "until " + lib.dateText(row.retainUntilDate) : "forever")
        )
    const use = one("moqui.resource.ProtectedContentUse", {contentUseId: row.contentUseId})
    if (!use) denied("RECORD_UNAVAILABLE", "The evidence is not available")
    // a record that keeps the use as its own evidence (a quote's issue, a claim's submitted receipt) reads it while it is
    // there: the use is not released under it
    for (const [entity, label, idField] of HOLDERS) {
        const holder = find(entity, {contentUseId: row.contentUseId}).limit(1).list()[0]
        if (holder) denied("EVIDENCE_HELD", "The evidence is " + label + " " + holder[idField] + "'s; it is not released")
    }
    const context = ec.context.sharedMap
    const before = context[RELEASE]
    context[RELEASE] = row.contentUseId
    try {
        for (const held of Array.from(
            find(CONTENT, {contentUseId: row.contentUseId}).condition("thruDate", "is-null", null).list()
        ))
            call("update#" + CONTENT, {
                recordContentId: held.recordContentId,
                thruDate: ec.user.nowTimestamp,
                thruDate_changeReason: reason
            })
    } finally {
        context[RELEASE] = before
    }
    const {recordEntityName, recordId, purpose, audience} = use
    ec.resource.releaseProtectedContent(row.contentUseId, {recordEntityName, recordId, purpose, audience})
    call("update#" + EVIDENCE, {
        contentUseId: row.contentUseId,
        releasedDate: ec.user.nowTimestamp,
        releasedByUserId: ec.user.userId,
        releaseReason: reason.slice(0, 255)
    })
    return {contentUseId: row.contentUseId}
}
;({RELEASE, retainUntil, protect, store, expired, release})
