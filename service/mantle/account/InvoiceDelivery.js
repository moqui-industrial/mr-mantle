/* CC0 1.0 Universal plus Grant of Patent License. See LICENSE.md.
 * An invoice's delivery through the one outbound ledger (plans/archive/Data-Model-Review.md M7, Invoice delivery; Accounting.md,
 * "Invoice delivery"): send#Invoice and send#InvoiceStoreEmail queue one MessageDelivery per valid destination in the
 * transaction that issues the invoice and records the operation's result, so the issued version, the replay answer and the
 * work for each destination commit together and a rollback leaves nothing to send. A finalized invoice becomes InvoiceSent
 * once one destination is queued. The attempts run after the commit (attempt#InvoiceDeliveries), and the ledger's job tries
 * what a missed wakeup left, settles a worker that stopped after the hand-off by its stored message, and backs off a temporary
 * refusal; each destination's later outcome (sent, failed, uncertain for review) is its own and is shown by find#InvoiceDeliveries.
 *
 * - The message as issued: the subject, sender and body send#Invoice made, kept with its digest under
 *   dbresource://mantle/content/invoice-delivery/, and the issued PDF and supporting files by their protected versions (the
 *   immutable RecordContent rows): each attempt sends those bytes, verified, never a new rendering. The pay link's token is not
 *   kept (MessageLinks.js): each attempt's message has one of its own.
 * - A store's notice (InvoiceFinalizedSendEmail, when the invoice is finalized): the store's template with its parameters, once
 *   for an invoice, type and address (the event key); the finalize of send#Invoice (its ISSUE_REASON) queues none, as the
 *   issued message is its notice.
 * - The invoice's emails (InvoiceEmailMessage): linked when an attempt records its stored message (the InvoiceDeliveryMessage
 *   entity rule), as the direct sends linked theirs.
 */
// hemp: mr-mantle:process/IssueInvoice
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {find, one, call} = lib
const D = "mantle.party.MessageDelivery"
const INVOICE = "mantle.account.invoice.Invoice"
const C = "mantle.record.RecordContent"
const folder = "dbresource://mantle/content/invoice-delivery/"
const {text} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
// The reason send#Invoice finalizes a draft with (change#InvoiceState's changeReason, the update's statusId_changeReason): the
// store notice's rule queues nothing for that finalize, whose issued message is the invoice's notice. A parameter of the finalize
// itself, so it holds in that call alone and goes with its transaction.
const ISSUE_REASON = "Finalize invoice for delivery"
const messageLinks = () => ec.resource.script("component://mr-mantle/service/mantle/party/MessageLinks.js")

// The message send#Invoice made, kept for its attempts: {location, hash}.
function keepMessage(p) {
    const {strike, struck} = messageLinks().striker()
    const body = strike(p.body || "")
    const bodyText = strike(p.bodyText || "")
    const json = JSON.stringify({
        subject: p.subject || null,
        fromAddress: p.fromAddress || null,
        fromName: p.fromName || null,
        body,
        bodyText,
        // what was struck out of them, by which each attempt makes its link
        links: struck()
    })
    const location = folder + p.invoiceId + "/" + ec.resource.digestText(p.key).slice(0, 32) + ".json"
    ec.resource.getLocationReference(location).putText(json)
    return {location, hash: ec.resource.digestText(json)}
}
// The protected bytes of an issued file of the invoice (its PDF or a frozen supporting file), verified against its row.
function issuedBytes(invoiceId, file) {
    const row = one(C, {recordContentId: file.recordContentId})
    if (!row || row.recordEntityName !== INVOICE || row.recordId !== invoiceId || !row.contentUseId || !row.contentHash)
        throw new Error("The issued file " + file.recordContentId + " of invoice " + invoiceId + " is not available")
    const bytes = ec.resource.readProtectedContent(row.contentUseId, {
        recordEntityName: INVOICE,
        recordId: invoiceId,
        purpose: file.purpose,
        audience: "internal"
    })
    if (!bytes || !System.secretEquals(ec.resource.digestBytes(bytes), row.contentHash))
        throw new Error("The issued file " + file.recordContentId + " of invoice " + invoiceId + " does not match its digest")
    return bytes
}
// build#InvoiceMessage (the ledger's MdsrcInvoice, each attempt): the message as issued with its files; suppressed once the
// invoice is cancelled or gone.
function buildMessage(p) {
    const delivery = one(D, {messageDeliveryId: p.deliveryId})
    const queued = lib.json(delivery?.parametersJson, {}) || {}
    const invoice = queued.invoiceId ? one(INVOICE, {invoiceId: queued.invoiceId}) : null
    if (!invoice) return {suppress: "The invoice is gone"}
    if (invoice.statusId === "InvoiceCancelled") return {suppress: "The invoice was cancelled"}
    const stored = ec.resource.getLocationReference(text(queued.messageLocation)).getText()
    if (!stored || ec.resource.digestText(stored) !== queued.messageHash)
        throw new Error("The message of invoice " + invoice.invoiceId + " as issued is not available")
    const message = JSON.parse(stored)
    // the pay link's new token; an invoice paid since goes out as issued, and its link says that nothing is due
    const links = messageLinks().restorer(message.links, [
        {
            recordEntityName: INVOICE,
            recordId: invoice.invoiceId,
            organizationPartyId: delivery.organizationPartyId,
            partyId: delivery.recipientPartyId
        }
    ])
    return {
        bodyParameters: {
            invoiceId: invoice.invoiceId,
            subject: message.subject,
            fromAddress: message.fromAddress,
            fromName: message.fromName
        },
        body: links.restore(message.body),
        bodyText: links.restore(message.bodyText),
        attachments: Array.from(queued.files || []).map(file => ({
            fileName: file.fileName,
            contentType: file.contentType,
            contentBytes: issuedBytes(invoice.invoiceId, file)
        }))
    }
}
// build#InvoiceStoreMessage (MdsrcInvoiceStoreEmail): the store template's parameters as queued, with the message's type;
// suppressed once the invoice is cancelled or gone.
function buildStoreMessage(p) {
    const delivery = one(D, {messageDeliveryId: p.deliveryId})
    const queued = lib.json(delivery?.parametersJson, {}) || {}
    const invoice = queued.invoiceId ? one(INVOICE, {invoiceId: queued.invoiceId}) : null
    if (!invoice) return {suppress: "The invoice is gone"}
    if (invoice.statusId === "InvoiceCancelled") return {suppress: "The invoice was cancelled"}
    const {emailTypeEnumId, ...bodyParameters} = queued
    return Object.assign({bodyParameters}, emailTypeEnumId ? {emailTypeEnumId} : {})
}
// attempt#InvoiceDeliveries (after the send commits): each queued delivery given, each in its own transaction; one that fails is
// logged by its id and the rest go on. A delivery not queued any more (sent, or taken by the ledger's job) is left.
function attemptDeliveries(p) {
    let attempted = 0
    const ids = Array.from(p.deliveryIdList || [])
        .map(text)
        .filter(Boolean)
    for (const deliveryId of ids) {
        ec.message.pushErrors()
        try {
            ec.service.sync().name("mantle.party.MessageServices.attempt#Delivery").parameters({deliveryId}).disableAuthz().call()
            attempted++
        } catch (error) {
            ec.logger.error("Invoice delivery " + deliveryId + " was not attempted: " + String(error.message).split("\n")[0])
        } finally {
            ec.message.clearErrors()
            ec.message.popErrors()
        }
    }
    return {attempted}
}
// The ledger's state of a delivery in words, for the invoice's screens.
const stateTexts = {
    MdsQueued: "Queued for delivery",
    MdsSending: "Sending",
    MdsRetry: "Waiting to be tried again",
    MdsSent: "Sent",
    MdsFailed: "Failed",
    MdsSuppressed: "Not sent: suppressed",
    MdsUncertain: "Uncertain: waits for review"
}
// What a reader of the invoice is told of a delivery not sent, by its state; the provider's own text (which may name servers or
// other addresses) only to a reviewer of deliveries (MESSAGE_DELIVERY_REVIEW).
const reasonTexts = {
    MdsRetry: "The mail server did not take it yet; it is tried again",
    MdsFailed: "Not delivered: the mail server or the address refused it",
    MdsSuppressed: "Not sent: the address is blocked, or the message no longer applies",
    MdsUncertain: "Whether it went out is not known; a reviewer of deliveries decides"
}
// find#InvoiceDeliveries: each destination of the invoice's deliveries (its sends and its store notices) from the organization
// the reader works for, newest first, with its current outcome.
function findDeliveries(p) {
    const scope = ec.resource
        .script("component://mr-mantle/service/mantle/account/InvoiceWorkflow.js")
        .execute("scope", {invoiceId: p.invoiceId, organizationPartyId: p.organizationPartyId, need: "read"})
    const rows = Array.from(
        find(D, {recordEntityName: INVOICE, recordId: scope.invoice.invoiceId})
            .orderBy("-createdDate")
            .orderBy("-messageDeliveryId")
            .limit(500)
            .list()
    ).filter(row => !row.organizationPartyId || row.organizationPartyId === scope.organizationPartyId)
    const receipts = {}
    const reviewer = ec.user.hasPermission("MESSAGE_DELIVERY_REVIEW")
    const receiptText = enumId => {
        if (!enumId) return ""
        if (!(enumId in receipts)) receipts[enumId] = one("moqui.basic.Enumeration", {enumId})?.description || enumId
        return receipts[enumId]
    }
    return {
        deliveryList: rows.map(row => ({
            deliveryId: row.messageDeliveryId,
            toAddress: row.toAddress || "",
            sourceEnumId: row.sourceEnumId,
            kind: row.sourceEnumId === "MdsrcInvoiceStoreEmail" ? "Store notice" : "Invoice",
            statusId: row.statusId,
            stateText: stateTexts[row.statusId] || row.statusId,
            sent: row.statusId === "MdsSent",
            uncertain: row.statusId === "MdsUncertain",
            failed: ["MdsFailed", "MdsSuppressed"].includes(row.statusId),
            attemptCount: Number(row.attemptCount || 0),
            lastError:
                row.statusId === "MdsSent" ? "" : reviewer ? text(row.lastError).slice(0, 255) : reasonTexts[row.statusId] || "",
            receiptText: receiptText(row.receiptEnumId),
            createdDate: row.createdDate || null,
            lastAttemptDate: row.lastAttemptDate || null,
            sentDate: row.sentDate || null
        }))
    }
}
// The InvoiceDeliveryMessage rule: an attempt of an invoice's delivery that recorded its stored message files it with the invoice
// (InvoiceEmailMessage), once.
function linkMessage(p) {
    const emailMessageId = text(p.emailMessageId)
    if (!emailMessageId) return {}
    const delivery = one(D, {messageDeliveryId: p.deliveryId})
    if (delivery?.recordEntityName !== INVOICE || !delivery.recordId) return {}
    if (one("mantle.account.invoice.InvoiceEmailMessage", {invoiceId: delivery.recordId, emailMessageId})) return {}
    call("create#mantle.account.invoice.InvoiceEmailMessage", {
        invoiceId: delivery.recordId,
        emailMessageId,
        organizationPartyId: delivery.organizationPartyId || null
    })
    return {}
}

const operations = {buildMessage, buildStoreMessage, attemptDeliveries, findDeliveries, linkMessage}
;({
    ISSUE_REASON,
    keepMessage,
    stateTexts,
    execute: (op, parameters) => {
        if (!operations[op]) throw new Error("Unknown invoice delivery operation " + op)
        return operations[op](parameters || {})
    }
})
