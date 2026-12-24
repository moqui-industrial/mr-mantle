/* CC0 1.0 Universal plus Grant of Patent License. See LICENSE.md.
 * The links and codes of the messages Mantle sends, in the copy that is stored (mantle.party.MessageServices).
 *
 * - A link's token is kept as a digest by the record that made it, so the stored EmailMessage keeps none either: once a message
 *   has gone out, the token of each link in its body, its text and its headers is struck out (strikeStored): LINK-NOT-KEPT in
 *   its place, with the capability's id after it for a link of ExternalAccess.js. The rest of the message stays as sent.
 * - When: the entity rule StoredMessageLinks (entity/EmailMessage.eecas.xml) as a message becomes sent, whoever sent it, and the
 *   delivery ledger after each attempt, whatever its outcome (it makes the message again for the next one). Another sender's
 *   message that has not gone out keeps its link, since the mail queue sends that very message later.
 * - Sending a stored message again (resend#EmailMessage): each struck link of ExternalAccess.js still in effect gets a new token for
 *   the same record, scopes and end; a link that ended, or of another kind (an unsubscribe, a sign-up), cannot be made here and
 *   is refused: its record sends a new message.
 * - A mail account's own messages (the mail client's) are its user's copies and are left; a guest location link is blanked by
 *   its share (LocationRecordShares.js).
 */
// hemp: mr-mantle:process/DeliverMessage
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {find, one, uncheckedCall} = lib
const {text} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const MESSAGE = "moqui.basic.email.EmailMessage"
const CAPABILITY = "mantle.party.ExternalAccessCapability"
const MARK = "LINK-NOT-KEPT"
const PARTS = ["body", "bodyText", "headersString"]
// a link's token parameter (token, recoveryToken, confirmToken and the like, or an unsubscribe's verifyCode), an unsubscribe
// page's path, and the subject of a List-Unsubscribe mailto
const tokenPattern = () =>
    /([?&](?:amp;|#38;)?(?:[A-Za-z]*[tT]oken|verifyCode)(?:=|&#61;))([A-Za-z0-9_.~%-]{15,}[A-Za-z0-9_~%-])|(\/u\/|unsubscribe%20)([A-Za-z0-9_-]{24,})/g
const markPattern = () => new RegExp(MARK + "(?:\\.([A-Za-z0-9_-]+))?", "g")
const externalAccess = () => ec.resource.script("component://mr-mantle/service/mantle/party/ExternalAccess.js")

// A function that strikes the tokens of a text, and these codes; a token met again (the HTML and the text) is looked up once.
// A token has URL-safe characters only, so it reads in a link as it is.
function striker(codes = []) {
    const marks = new Map()
    const markOf = token => {
        if (!marks.has(token)) {
            const capability = one(CAPABILITY, {tokenHash: ec.user.singleUseCodeHash(token)})
            marks.set(token, capability ? MARK + "." + capability.externalAccessCapabilityId : MARK)
        }
        return marks.get(token)
    }
    return value => {
        if (!value) return value
        let out = String(value).replace(tokenPattern(), (whole, name, token, path, pathToken) =>
            String(token || pathToken).startsWith(MARK) ? whole : (name || path) + markOf(token || pathToken)
        )
        for (const code of codes.map(text).filter(Boolean)) out = out.split(code).join("*".repeat(code.length))
        return out
    }
}
// The struck links of texts made to work again: {restore(text), missing()}; missing: a link that could not be made again.
function restorer() {
    const tokens = new Map()
    let lacking = false
    const tokenOf = capabilityId => {
        if (!tokens.has(capabilityId)) tokens.set(capabilityId, externalAccess().renew(capabilityId))
        return tokens.get(capabilityId)
    }
    return {
        restore: value =>
            value
                ? String(value).replace(markPattern(), (whole, capabilityId) => {
                      const token = capabilityId ? tokenOf(capabilityId) : null
                      if (!token) lacking = true
                      return token || whole
                  })
                : value,
        missing: () => lacking
    }
}
const isStruck = message => PARTS.some(part => String(message?.[part] || "").includes(MARK))

// The stored message with its links and these codes struck out, in a transaction of its own unless joined (the entity rule runs in
// the one that marks it sent). A failure is logged: the message has gone out, and nothing of its send is undone.
function strikeStored(emailMessageId, codes = [], join = false) {
    if (!text(emailMessageId)) return {struck: false}
    const work = () => {
        const message = find(MESSAGE, {emailMessageId}).forUpdate(true).one()
        if (!message || message.emailAccountId) return {struck: false}
        const strike = striker(codes)
        const values = {}
        for (const part of PARTS.concat("subject")) {
            const kept = strike(message[part])
            if (kept !== message[part]) values[part] = kept
        }
        if (!Object.keys(values).length) return {struck: false}
        uncheckedCall("update#" + MESSAGE, Object.assign({emailMessageId}, values))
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

// resend#EmailMessage: the caller has checked that the user may send this message again.
function resend(p) {
    const emailMessageId = text(p.emailMessageId)
    const message = one(MESSAGE, {emailMessageId})
    const struck = !!message && isStruck(message)
    if (struck) {
        // committed before the send, which marks the message in a transaction of its own; the entity rule leaves it, as the
        // message was sent before
        ec.transaction.runRequireNew(null, "The links of message " + emailMessageId + " could not be made again", () => {
            const links = restorer()
            const values = {}
            for (const part of PARTS) values[part] = links.restore(message[part])
            if (links.missing())
                lib.denied(
                    "LINK_NOT_KEPT",
                    "This message holds a link that has ended or was made for that sending only. Send a new message from its record, which makes a new link."
                )
            uncheckedCall("update#" + MESSAGE, Object.assign({emailMessageId}, values))
        })
    }
    const send = () => ec.service.sync().name("org.moqui.mail.EmailServices.send#EmailMessage").parameters({emailMessageId}).call() || {}
    try {
        // in a transaction of its own, since the caller's has read the message with its links struck out
        return struck ? ec.transaction.runRequireNew(null, "Message " + emailMessageId + " could not be sent again", send) : send()
    } finally {
        if (struck) strikeStored(emailMessageId)
    }
}
;({
    MARK,
    // a text kept to be sent later (an invoice's message as issued), and that text with new links in place of the struck ones
    strikeText: value => striker()(value),
    restorer,
    strikeStored,
    resend
})
