// The token of an invitation, one copy of its rules for a staff invitation (Invitations.js) and a household's
// (HouseholdInvitations.js): 43 random characters in the form a token route takes, kept only as its hash in the invitation's
// tokenHash, and found by that hash. A new one takes the place of the one before, so an invitation has one link at a time. The token is
// never stored, listed or logged: it is in the mail that goes out, or shown to who made it. CC0 plus patent grant.
const {one} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {text} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")

const hashOf = token => ec.user.singleUseCodeHash(String(token))
// 43 characters of [A-Za-z0-9_-] (the token route's form), 256 bits
const newToken = () => ec.user.randomString(43)
const validToken = token => /^[A-Za-z0-9_-]{8,128}$/.test(String(token ?? ""))
const byToken = (entityName, token) => (validToken(token) ? one(entityName, {tokenHash: hashOf(token)}) : null)

// The template's mail server can send: it has an SMTP host (Admin's first setup check reads the same).
function canSendMail(emailTemplateId) {
    const template = one("moqui.basic.email.EmailTemplate", {emailTemplateId})
    const server = template?.emailServerId ? one("moqui.basic.email.EmailServer", {emailServerId: template.emailServerId}) : null
    return !!text(server?.smtpHost)
}
// The site an invitation's link goes to: the one given, the mail template's or its server's, else the webapp's own: a link to
// pass on by hand is a whole address too.
function siteRoot(emailTemplateId, baseUrl) {
    let root = text(baseUrl)
    if (!root) {
        const template = one("moqui.basic.email.EmailTemplate", {emailTemplateId})
        if (template?.webHostName) root = "https://" + template.webHostName
        else if (template?.emailServerId)
            root = text(one("moqui.basic.email.EmailServer", {emailServerId: template.emailServerId})?.webBaseUrl)
    }
    if (!root && ec.web) root = text(ec.web.getWebappRootUrl(true, null))
    return root.replace(/\/+$/, "")
}
// The session of the request, by its visit, or its own key where the server keeps no visits: that of who accepted is told what comes
// next, and nobody else who has the link
function currentSession() {
    try {
        return ec.user.sessionKey || null
    } catch (error) {
        return null
    }
}

;({hashOf, newToken, validToken, byToken, canSendMail, siteRoot, currentSession})
