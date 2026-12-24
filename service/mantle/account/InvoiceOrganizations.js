// Internal bookkeeping only. User-facing services resolve access through InvoiceWorkflowLib first.
// A shared header describes one issued document. Its books keep separate decisions and settlement.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {one, find, call, denied, map, pick} = lib
const HEADER = "mantle.account.invoice.Invoice"
const BOOK = "mantle.account.invoice.InvoiceOrganization"
const ACCESS = "InvoiceOrganizationWrite"
const SHARED = ["InvoiceInProcess", "InvoiceIncoming", "InvoiceFinalized", "InvoiceSent", "InvoiceAcked", "InvoiceCancelled"]
// issued and not yet paid (InvoiceBalances openStatuses)
const balances = ec.resource.script("component://mr-mantle/service/mantle/ledger/InvoiceBalances.js")
const ISSUED = balances.openStatuses
const PRIVATE = {
    receivable: ["InvoicePmtRecvd", "InvoiceWriteOff"],
    payable: ["InvoiceReceived", "InvoiceApproved", "InvoicePmtSent", "InvoiceBilledThrough"]
}
const FIELDS = ["statusId", "paidDate", "acctgTransResultEnumId"]
// a book's approval is on the one approval model (AakInvoice, AakPayable): who approved it and who drafted it are read there
const approvals = () => ec.resource.script("component://mr-mantle/service/mantle/account/InvoiceApprovals.js")
// the user the system works for, when it drafts an invoice of another company of ours
const otherCompany = () => ec.resource.script("component://mr-mantle/service/mantle/party/OtherCompany.js")
const keyOf = p => ({invoiceId: p.invoiceId, organizationPartyId: p.organizationPartyId, direction: p.direction})
const internal = partyId => partyId && !!one("mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"})
const isCredit = (header, book) => balances.isCredit({...map(header), ...keyOf(book)})
const unavailable = () => denied("ORGANIZATION_DENIED", "Choose an available organization of the invoice")
const invalid = () => denied("STATE_TRANSITION_INVALID", "This status does not belong to this side of the invoice")
function forInvoice(invoiceId) {
    return Array.from(find(BOOK, {invoiceId}).useCache(false).orderBy("-direction,organizationPartyId").list())
}
function side(invoiceId, organizationPartyId, direction) {
    if (organizationPartyId && direction) return one(BOOK, {invoiceId, organizationPartyId, direction})
    const found = forInvoice(invoiceId).filter(
        row =>
            (!organizationPartyId || organizationPartyId === row.organizationPartyId) &&
            (!direction || direction === row.direction)
    )
    return found.length === 1 ? found[0] : null
}
function requireSide(invoiceId, organizationPartyId, direction) {
    return side(invoiceId, organizationPartyId, direction) || unavailable()
}
// The invoice as one book holds it: the header, the book's own fields and its approval (approvedByUserId, approvedDate,
// isSelfApproved: the last approval of the book, voided by a later change or not), with its drafter (draftedByUserId).
function project(invoice, book) {
    if (!invoice || !book || invoice.invoiceId !== book.invoiceId) unavailable()
    const approval = approvals().bookApproval(book)
    return Object.assign(map(invoice), pick(book, FIELDS), keyOf(book), {
        approvedByUserId: approval.approvedByUserId,
        approvedDate: approval.approvedDate,
        isSelfApproved: approval.isSelfApproved,
        draftedByUserId: approvals().drafterOf(book.invoiceId),
        sharedStatusId: invoice.statusId,
        financeDirection: book.direction,
        financeOrganizationPartyId: book.organizationPartyId
    })
}
function authorized(key, write) {
    const context = ec.context.sharedMap
    const before = context[ACCESS]
    context[ACCESS] = JSON.stringify(keyOf(key))
    try {
        return write()
    } finally {
        context[ACCESS] = before
    }
}
function guard(row) {
    if (ec.context.sharedMap[ACCESS] !== JSON.stringify(keyOf(row)))
        denied("INVOICE_WORKFLOW_REQUIRED", "Use the authorized invoice workflow")
    if (row.statusId && !SHARED.includes(row.statusId) && !PRIVATE[row.direction]?.includes(row.statusId)) invalid()
}
function checkHeader(row, original) {
    if (row.statusId && !SHARED.includes(row.statusId)) invalid()
    if (!original) return
    if (original.statusId && !row.statusId) invalid()
    if (
        keyChanged(row, original) &&
        !["InvoiceIncoming", "InvoiceInProcess"].includes(original.statusId) &&
        !externalOnly(row, original)
    )
        denied("INVOICE_ORGANIZATION_FIXED", "The invoice has already been issued")
}
// An external counterparty may be merged after issue. Neither endpoint can become or cease to be a book.
function externalOnly(row, original) {
    return (
        ["overrideOrgPartyId", "creditForInvoiceId", "invoiceTypeEnumId"].every(
            key => (row[key] || null) === (original[key] || null)
        ) &&
        ["fromPartyId", "toPartyId"].every(
            key =>
                row[key] === original[key] || (row[key] && original[key] && !internal(row[key]) && !internal(original[key]))
        )
    )
}
function removeCancelled(invoiceId) {
    const header = find(HEADER, {invoiceId}).forUpdate(true).one()
    if (!header || header.statusId !== "InvoiceCancelled") invalid()
    for (const book of forInvoice(invoiceId)) authorized(book, () => book.delete())
}
function removeDraft(invoiceId) {
    const header = find(HEADER, {invoiceId}).forUpdate(true).one()
    if (!header || !["InvoiceIncoming", "InvoiceInProcess"].includes(header.statusId)) invalid()
    for (const book of forInvoice(invoiceId)) {
        if (book.acctgTransResultEnumId || approvals().everApproved(book)) invalid()
        authorized(book, () => book.delete())
    }
}
function editable(header) {
    if (["InvoiceIncoming", "InvoiceInProcess"].includes(header.statusId)) return true
    const rows = forInvoice(header.invoiceId)
    return rows.length === 1 && rows[0].direction === "payable" && rows[0].statusId === "InvoiceReceived"
}
const keyChanged = (row, original) =>
    ["fromPartyId", "toPartyId", "overrideOrgPartyId", "creditForInvoiceId", "invoiceTypeEnumId"].some(
        key => (row[key] || null) !== (original[key] || null)
    )

function books(row) {
    const {invoiceId, fromPartyId, toPartyId, overrideOrgPartyId} = row
    if (row.creditForInvoiceId) {
        const original = one(HEADER, {invoiceId: row.creditForInvoiceId})
        if (
            !original ||
            !(
                (original.fromPartyId === toPartyId && original.toPartyId === fromPartyId) ||
                (original.fromPartyId === fromPartyId && original.toPartyId === toPartyId)
            )
        )
            unavailable()
        return forInvoice(row.creditForInvoiceId).map(book => {
            if (overrideOrgPartyId && overrideOrgPartyId !== book.organizationPartyId) unavailable()
            return {...keyOf(book), invoiceId}
        })
    }
    const reverse = row.invoiceTypeEnumId === "InvoiceCreditMemo"
    const wanted = []
    for (const [partyId, direction] of [
        [fromPartyId, reverse ? "payable" : "receivable"],
        [toPartyId, reverse ? "receivable" : "payable"]
    ]) {
        if (internal(partyId)) wanted.push({invoiceId, organizationPartyId: partyId, direction})
    }
    if (!overrideOrgPartyId) return wanted
    if (!internal(overrideOrgPartyId) || wanted.length !== 1) return []
    return [{...wanted[0], organizationPartyId: overrideOrgPartyId}]
}
// A book of the invoice; the user who drafts it, or whose work the system drafts it for, is the invoice's creator contributor
// (ApprovalContributor).
function insert(key, statusId, draftedByUserId) {
    const row = ec.entity.makeValue(BOOK).setAll({...key, statusId})
    authorized(key, () => row.create())
    if (draftedByUserId) approvals().contributeInvoice(key.invoiceId, {userId: draftedByUserId, creator: true})
}
function sync(row, original) {
    if (original && !keyChanged(row, original) && row.statusId === original.statusId) return
    // The authorized shared change reaches both books. Return no private values
    // and restore the caller's filters before returning from the entity rule.
    const disabled = ec.artifactExecution.disableAuthz()
    try {
        syncBooks(row, original)
    } finally {
        if (!disabled) ec.artifactExecution.enableAuthz()
    }
}
function syncBooks(row, original) {
    const invoiceId = row.invoiceId
    const existing = forInvoice(invoiceId)
    if (!original || (keyChanged(row, original) && !externalOnly(row, original))) {
        const wanted = books(row)
        const same = (a, b) => a.organizationPartyId === b.organizationPartyId && a.direction === b.direction
        for (const old of existing) {
            if (wanted.some(key => same(old, key))) continue
            if (
                old.acctgTransResultEnumId ||
                approvals().everApproved(old) ||
                !["InvoiceInProcess", "InvoiceIncoming"].includes(old.statusId)
            )
                denied("INVOICE_ORGANIZATION_FIXED", "The invoice organization cannot be changed")
            authorized(old, () => old.delete())
        }
        for (const key of wanted) {
            if (!existing.some(old => same(key, old)))
                insert(
                    key,
                    row.statusId,
                    ["InvoiceInProcess", "InvoiceIncoming"].includes(row.statusId) ? ec.user.userId || otherCompany().worker() : null
                )
        }
        if (!original) return
    }
    if (original.statusId === row.statusId) return
    for (const book of forInvoice(invoiceId)) {
        if (ISSUED.includes(row.statusId) && PRIVATE[book.direction].includes(book.statusId)) continue
        // Supplier receipt and approval are separate transitions. Never mirror Finalized over Incoming in that path.
        if (book.direction === "payable" && book.statusId === "InvoiceIncoming" && row.statusId === "InvoiceFinalized")
            continue
        if (book.statusId === row.statusId) continue
        authorized(book, () => book.set("statusId", row.statusId).update())
    }
}
// Static import paths with EECAs disabled must initialize the shared row before restoring any proven side status.
function initialize(invoiceId, direction) {
    const row = one(HEADER, {invoiceId})
    if (!row) unavailable()
    const wanted = books(row)
    if (
        !wanted.length &&
        row.overrideOrgPartyId &&
        internal(row.overrideOrgPartyId) &&
        ["receivable", "payable"].includes(direction) &&
        !internal(row.fromPartyId) &&
        !internal(row.toPartyId)
    )
        wanted.push({invoiceId, organizationPartyId: row.overrideOrgPartyId, direction})
    for (const key of wanted) if (!side(invoiceId, key.organizationPartyId, key.direction)) insert(key, row.statusId, null)
    return forInvoice(invoiceId)
}
function mutate(p, importing) {
    const {invoiceId, organizationPartyId, direction, statusId} = p
    const header = find(HEADER, {invoiceId}).useCache(false).forNoKeyUpdate(true).one()
    if (!header) unavailable()
    if (importing && !forInvoice(invoiceId).length) initialize(invoiceId, direction)
    const book = requireSide(invoiceId, organizationPartyId, direction)
    if (statusId && statusId !== book.statusId) {
        if (!(
            PRIVATE[book.direction].includes(statusId) ||
            (book.direction === "receivable" && book.statusId === "InvoicePmtRecvd" && statusId === header.statusId) ||
            (book.direction === "payable" &&
                book.statusId === "InvoicePmtSent" &&
                isCredit(header, book) &&
                statusId === header.statusId)
        ))
            invalid()
        if (
            header.statusId === "InvoiceIncoming" &&
            book.direction === "payable" &&
            ["InvoiceReceived", "InvoiceApproved"].includes(statusId)
        ) {
            if (importing) header.set("statusId", "InvoiceFinalized").update()
            else
                call("update#" + HEADER, {
                    invoiceId,
                    lastUpdatedStamp: header.lastUpdatedStamp,
                    statusId: "InvoiceFinalized"
                })
        } else if (!ISSUED.includes(header.statusId)) invalid()
    }
    if (
        !importing &&
        statusId === "InvoicePmtSent" &&
        ISSUED.includes(book.statusId) &&
        !isCredit(header, book)
    )
        invalid()
    const values = pick(p, FIELDS)
    return authorized(book, () => {
        if (importing) {
            book.setAll(values).update()
            return keyOf(book)
        }
        return call("update#" + BOOK, {...keyOf(book), ...values, statusId_changeReason: p.statusId_changeReason})
    })
}
const set = p => ec.transaction.runUseOrBegin(null, "Change invoice book", () => mutate(p, false))
const restore = p => ec.transaction.runUseOrBegin(null, "Restore invoice book", () => mutate(p, true))

// An explicit workflow direction may disambiguate a new return or an override. A credit follows its source.
function draft(invoiceId, organizationPartyId, direction) {
    if (!organizationPartyId && !direction) return
    if (!internal(organizationPartyId) || !["receivable", "payable"].includes(direction)) unavailable()
    const header = one(HEADER, {invoiceId})
    if (!header || !["InvoiceInProcess", "InvoiceIncoming"].includes(header.statusId)) unavailable()
    const existing = forInvoice(invoiceId)
    if (existing.some(row => row.organizationPartyId === organizationPartyId && row.direction === direction)) return
    if (
        !existing.length &&
        header.overrideOrgPartyId === organizationPartyId &&
        !internal(header.fromPartyId) &&
        !internal(header.toPartyId)
    ) {
        insert({invoiceId, organizationPartyId, direction}, header.statusId, ec.user.userId)
        return
    }
    if (
        header.creditForInvoiceId ||
        !["InvoiceReturn", "InvoiceCreditMemo"].includes(header.invoiceTypeEnumId) ||
        !existing.some(row => row.organizationPartyId === organizationPartyId)
    )
        unavailable()
    for (const row of existing) authorized(row, () => row.delete())
    for (const row of existing) {
        const own = row.organizationPartyId === organizationPartyId
        insert(
            {
                invoiceId,
                organizationPartyId: row.organizationPartyId,
                direction: own ? direction : direction === "receivable" ? "payable" : "receivable"
            },
            header.statusId,
            ec.user.userId
        )
    }
}
function update(p) {
    if (lib.personCall()) denied("INVOICE_WORKFLOW_REQUIRED", "Use the authorized invoice workflow")
    // The XML context resolves missing optional parameters to null. Only explicit values are assignments here.
    return set({...keyOf(p), ...Object.fromEntries(FIELDS.filter(k => p[k] != null).map(k => [k, p[k]]))})
}
function change(p) {
    if (SHARED.includes(p.statusId)) return call("update#" + HEADER, p)
    const direction = PRIVATE.payable.includes(p.statusId) ? "payable" : "receivable"
    return set({...p, direction})
}
function unpay(invoiceId, statusId) {
    const header = one(HEADER, {invoiceId})
    if (statusId === "InvoiceCancelled") {
        if (header.statusId !== statusId) call("update#" + HEADER, {invoiceId, statusId})
        return
    }
    for (const row of forInvoice(invoiceId)) {
        if (row.statusId === "InvoicePmtRecvd") restore({...keyOf(row), statusId: header.statusId, paidDate: null})
        if (row.statusId === "InvoicePmtSent") {
            // A supplier credit may settle as issued. Reopening a payment must not manufacture an approval.
            const credit = isCredit(header, row)
            const previous =
                credit &&
                find("moqui.entity.EntityAuditLog", {
                    changedEntityName: BOOK,
                    pkPrimaryValue: invoiceId,
                    pkSecondaryValue: row.organizationPartyId,
                    changedFieldName: "statusId",
                    newValueText: "InvoicePmtSent"
                })
                    .orderBy("-changedDate,-auditHistorySeqId")
                    .limit(1)
                    .list()[0]?.oldValueText
            const approved = !credit || previous === "InvoiceApproved" || (!previous && approvals().everApproved(row))
            restore({...keyOf(row), statusId: approved ? "InvoiceApproved" : header.statusId, paidDate: null})
        }
    }
}
;({
    removeCancelled,
    removeDraft,
    editable,
    forInvoice,
    side,
    requireSide,
    project,
    guard,
    checkHeader,
    sync,
    initialize,
    set,
    restore,
    update,
    change,
    draft,
    unpay
})
