/* CC0 1.0 Universal plus Grant of Patent License. See LICENSE.md.
 * The links and codes of the messages Mantle sends, in the copy that is stored (mantle.party.MessageServices).
 *
 * - A link's token is kept as a digest by the record that made it, so the stored EmailMessage keeps none either: once a message
 *   has gone out, the token of each link in its body, its text and its headers is struck out (strikeStored): LINK-NOT-KEPT in
 *   its place. The rest of the message stays as sent.
 * - What was struck out is kept beside the message, never read from its text: a StoredMessageLink row for each link of
 *   ExternalAccess.js (its random id follows the mark in the text), and one with no capability for what cannot be made again here
 *   (an unsubscribe, a sign-up, a code). The same words typed into a message are text.
 * - When: the entity rule StoredMessageLinks (entity/EmailMessage.eecas.xml) as a message becomes sent, whoever sent it, or is
 *   closed unsent, and the delivery ledger after each attempt, whatever its outcome (it makes the message again for the next one). Another sender's
 *   message that has not gone out keeps its link, since the mail queue sends that very message later.
 * - Sending a stored message again (resend#EmailMessage): each struck link of ExternalAccess.js still in effect gets a new token for
 *   the same record, scopes and end, when that record is the message's own (ownersOf); anything else struck out is refused
 *   (LINK_NOT_KEPT): its record sends a new message. The framework's mail queue sends such a message through the ledger's owner
 *   service (MessageDeliveries.js), and any other call of send#EmailMessage for one is refused (requireLinks, MessageLinks.secas.xml).
 * - A mail account's own messages (the mail client's) are its user's copies and are left; a guest location link is blanked by
 *   its share (LocationRecordShares.js).
 */
// hemp: mr-mantle:process/DeliverMessage
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {find, one, rows, uncheckedCall} = lib
const {text} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const MESSAGE = "moqui.basic.email.EmailMessage"
const CAPABILITY = "mantle.party.ExternalAccessCapability"
const STRUCK = "mantle.party.StoredMessageLink"
const MARK = "LINK-NOT-KEPT"
const PARTS = ["body", "bodyText", "headersString"]
// a link's token parameter (token, recoveryToken, confirmToken and the like, or an unsubscribe's verifyCode), the path of an
// unsubscribe page or of a held message's or report's page, and the subject of a List-Unsubscribe mailto
const tokenPattern = () =>
    /([?&](?:amp;|#38;)?(?:[A-Za-z]*[tT]oken|verifyCode)(?:=|&#61;))([A-Za-z0-9_.~%-]{15,}[A-Za-z0-9_~%-])|(\/u\/|\/held-(?:report|mail)\/|unsubscribe%20)([A-Za-z0-9_-]{24,})/g
const externalAccess = () => ec.resource.script("component://mr-mantle/service/mantle/party/ExternalAccess.js")

// A striker of tokens and of these codes: {strike(text), struck()}. struck: what was struck out, a {markId, capabilityId} for each
// link of ExternalAccess.js, and one with no capabilityId when anything else was. A token met again (the HTML and the text) is one.
// A token has URL-safe characters only, so it reads in a link as it is.
function striker(codes = []) {
    const marks = new Map()
    const links = []
    let other = false
    const markOf = token => {
        if (!marks.has(token)) {
            const capabilityId = one(CAPABILITY, {tokenHash: ec.user.singleUseCodeHash(token)})?.externalAccessCapabilityId
            if (capabilityId) {
                const markId = ec.user.randomString(24)
                links.push({markId, capabilityId})
                marks.set(token, MARK + "." + markId)
            } else {
                other = true
                marks.set(token, MARK)
            }
        }
        return marks.get(token)
    }
    const strike = value => {
        if (!value) return value
        let out = String(value).replace(tokenPattern(), (whole, name, token, path, pathToken) =>
            String(token || pathToken).startsWith(MARK) ? whole : (name || path) + markOf(token || pathToken)
        )
        for (const code of codes.map(text).filter(Boolean))
            if (out.includes(code)) {
                other = true
                out = out.split(code).join("*".repeat(code.length))
            }
        return out
    }
    return {strike, struck: () => links.concat(other ? [{markId: ec.user.randomString(24), capabilityId: null}] : [])}
}
// The struck links (striker's struck) of texts made to work again for the records the message is of (ExternalAccess.js renew's
// owners): {restore(text), missing()}; missing: something that could not be made again.
function restorer(struck, owners) {
    const list = Array.from(struck || [])
    let lacking = list.some(link => !link.capabilityId)
    const tokens = new Map()
    return {
        restore: value => {
            if (!value) return value
            let out = String(value)
            for (const {markId, capabilityId} of list) {
                const mark = MARK + "." + markId
                if (!capabilityId || !out.includes(mark)) continue
                if (!tokens.has(markId)) tokens.set(markId, externalAccess().renew(capabilityId, owners))
                if (tokens.get(markId)) out = out.split(mark).join(tokens.get(markId))
                else lacking = true
            }
            return out
        },
        missing: () => lacking
    }
}
const struckOf = emailMessageId =>
    text(emailMessageId)
        ? rows(STRUCK, {emailMessageId: text(emailMessageId)}).map(row => ({
              markId: row.storedMessageLinkId,
              capabilityId: row.externalAccessCapabilityId || null
          }))
        : []
// The records a stored message is of: those it is filed with, and the record of the delivery that sent it.
function ownersOf(emailMessageId) {
    const owners = []
    for (const [entity, recordEntityName, field] of [
        ["mantle.account.invoice.InvoiceEmailMessage", "mantle.account.invoice.Invoice", "invoiceId"],
        ["mantle.order.OrderEmailMessage", "mantle.order.OrderHeader", "orderId"],
        ["mantle.request.RequestEmailMessage", "mantle.request.Request", "requestId"]
    ])
        for (const row of rows(entity, {emailMessageId})) owners.push({recordEntityName, recordId: row[field]})
    for (const attempt of rows("mantle.party.MessageDeliveryAttempt", {emailMessageId})) {
        const delivery = one("mantle.party.MessageDelivery", {messageDeliveryId: attempt.messageDeliveryId})
        if (delivery?.recordEntityName && delivery.recordId)
            owners.push({
                recordEntityName: delivery.recordEntityName,
                recordId: delivery.recordId,
                organizationPartyId: delivery.organizationPartyId || null
            })
    }
    return owners
}

// Whether everything struck out of a stored message can be made again, so that it may be sent again (resend).
function renewable(emailMessageId) {
    const owners = ownersOf(emailMessageId)
    return struckOf(emailMessageId).every(link => link.capabilityId && !!externalAccess().renewable(link.capabilityId, owners))
}

// The stored message with its links and these codes struck out, in a transaction of its own unless joined (the entity rule runs in
// the one that marks it sent). A failure is logged: the message has gone out, and nothing of its send is undone.
function strikeStored(emailMessageId, codes = [], join = false) {
    if (!text(emailMessageId)) return {struck: false}
    const work = () => {
        const message = find(MESSAGE, {emailMessageId}).forUpdate(true).one()
        if (!message || message.emailAccountId) return {struck: false}
        const {strike, struck} = striker(codes)
        const values = {}
        for (const part of PARTS.concat("subject")) {
            const kept = strike(message[part])
            if (kept !== message[part]) values[part] = kept
        }
        if (!Object.keys(values).length) return {struck: false}
        uncheckedCall("update#" + MESSAGE, Object.assign({emailMessageId}, values))
        for (const link of struck())
            uncheckedCall("create#" + STRUCK, {
                storedMessageLinkId: link.markId,
                emailMessageId,
                externalAccessCapabilityId: link.capabilityId
            })
        return {struck: true}
    }
    try {
        return join ? work() : ec.transaction.runRequireNew(null, "The links of message " + emailMessageId + " were not struck out", work)
    } catch (error) {
        ec.message.clearErrors()
        ec.logger.error("The links of stored message " + emailMessageId + " were not struck out: " + String(error.message).split("\n")[0])
        return {struck: false}
    }
}
const notKept = () =>
    lib.denied(
        "LINK_NOT_KEPT",
        "This message holds a link or a code that has ended or was made for that sending only. Send a new message from its record, which makes a new one."
    )

// The mail queue's claim of a message for a retry (the framework's claim#MailOutcomeRetry), or its release.
const claimRetry = p => ec.service.sync().name("org.moqui.admin.OperationServices.claim#MailOutcomeRetry").parameters(p).disableAuthz().call() || {}
// resend#EmailMessage: the caller has checked that the user may send this message again. The mail queue's retry (claimed: at the
// expectedRevision that the person read) claims the message in the transaction that makes its links again, so of two at once one
// sends, and one that a stopped server leaves is found as a send that may have gone.
function resend(p, claimed = false) {
    const emailMessageId = text(p.emailMessageId)
    const struck = struckOf(emailMessageId).length > 0
    if (struck) {
        // committed before the send, which marks the message in a transaction of its own
        ec.transaction.runRequireNew(null, "The links of message " + emailMessageId + " could not be made again", () => {
            if (claimed && claimRetry({emailMessageId, expectedRevision: text(p.expectedRevision)}).claimed !== true)
                lib.denied("STALE_REVISION", "The message changed since it was read; read it again and repeat")
            const message = find(MESSAGE, {emailMessageId}).forUpdate(true).one()
            const links = restorer(struckOf(emailMessageId), ownersOf(emailMessageId))
            const values = {}
            for (const part of PARTS) values[part] = links.restore(message[part])
            if (links.missing()) notKept()
            uncheckedCall("update#" + MESSAGE, Object.assign({emailMessageId}, values))
            find(STRUCK, {emailMessageId}).deleteAll()
        })
    }
    const send = () => ec.service.sync().name("org.moqui.mail.EmailServices.send#EmailMessage").parameters({emailMessageId}).call() || {}
    try {
        // in a transaction of its own, since the caller's has read the message with its links struck out
        return struck ? ec.transaction.runRequireNew(null, "Message " + emailMessageId + " could not be sent again", send) : send()
    } finally {
        if (struck) strikeStored(emailMessageId)
        if (struck && claimed)
            ec.transaction.runRequireNew(null, "The claim of message " + emailMessageId + " was not released", () =>
                claimRetry({emailMessageId, release: true})
            )
    }
}
// The rule MessageLinksKept, before send#EmailMessage: a message whose links were struck out goes out again only with new ones
// (resend). A message the caller may not send at all is left for the service to refuse as one that does not exist.
function requireLinks(p) {
    const emailMessageId = text(p.emailMessageId)
    if (!struckOf(emailMessageId).length) return
    // the ADMIN group, not Access.js systemAdmin(): the framework's own test of who sends a message that is not waiting (may_send).
    // A narrower one here would pass on a message with its links struck out, which the framework then sends
    if (
        !ec.artifactExecution.authzDisabled() &&
        !ec.user.isInGroup("ADMIN") &&
        !["ES_READY", "ES_BOUNCED"].includes(one(MESSAGE, {emailMessageId})?.statusId)
    )
        return
    ec.message.addError(
        "LINK_NOT_KEPT: " +
            ec.l10n.localize(
                "The links and codes of this message are not kept, so it is not sent again as it is. Send it again from its record, which makes new links."
            )
    )
}
;({
    // a text kept to be sent later (an invoice's message as issued), and that text with new links in place of the struck ones
    striker,
    restorer,
    struckOf,
    renewable,
    strikeStored,
    resend,
    requireLinks
})
