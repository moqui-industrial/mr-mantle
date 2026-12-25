// The PASS authority's one function after the transport's checks (script/PassAuthority.js, mr-moqui plans/archive/Edge-Node.md
// §5.5), which the REST servlet (script/PassApi.js) and the host's gRPC PassAuthority (PassAuthorityServices.handle#Call)
// both call: an operation runs its schema service, a field the schema does not list and a delegation that is missing or
// not good are refused with the REST API's error envelope, an account action runs the framework's account service and
// a registered client's sign-in gets a delegation; and the servlet still answers a route through it. The site and the
// registered client are spec-local.
const SITE = "PASS_AUTHORITY_SPEC"
const CLIENT = "paspec"
const OTHER_SITE = "PASS_AUTHORITY_SPEC_B"
const authority = () => ec.resource.script("component://mr-mantle/script/PassAuthority.js")
const handle = p => authority().handle({siteId: SITE, input: {}, ...p})
function sys(work) {
    const was = ec.artifactExecution.disableAuthz()
    try {
        return work()
    } finally {
        if (!was) ec.artifactExecution.enableAuthz()
    }
}
// A request and response as the servlet API gives them to PassApi.js: the response keeps its status, headers and body.
function servlet(method, path, headers = {}, remoteAddr = null) {
    const request = {
        requestURI: "/rest/s1/pass/v1/sites/" + SITE + "/" + path,
        method,
        remoteAddr,
        getHeader: name => headers[String(name).toLowerCase()] ?? null,
        getParameterMap: () => ({})
    }
    const response = {
        status: 200,
        headers: {},
        body: "",
        setStatus(status) {
            this.status = status
        },
        setHeader(name, value) {
            this.headers[name.toLowerCase()] = value
        },
        setContentType(type) {
            this.headers["content-type"] = type
        },
        write(text) {
            this.body += text
        },
        sendRedirect(url) {
            this.redirect = url
        }
    }
    ec.resource.script("component://mr-mantle/script/PassApi.js").service(request, response)
    return {status: response.status, headers: response.headers, body: JSON.parse(response.body || "null")}
}
spec({
    setupSpec() {
        setConf("pass-authority/client[" + CLIENT + "]@secret", "pass-authority-spec-secret")
        setConf("pass-authority/client[" + CLIENT + "]@sites", SITE)
        login("john.doe")
        sys(() =>
            call("create#mantle.public.PublicSite", {
                siteId: SITE,
                ownerPartyId: "ORG_ZIZI_SERVICES",
                name: SITE,
                statusId: "PsiPublished",
                registrationModeEnumId: "PrmClosed",
                locale: "en",
                timeZone: "UTC",
                policyRevision: 1,
                generation: 1
            })
        )
        // a published site the spec's client does not serve (SEC-PSA-05)
        sys(() =>
            call("create#mantle.public.PublicSite", {
                siteId: OTHER_SITE,
                ownerPartyId: "ORG_ZIZI_SERVICES",
                name: OTHER_SITE,
                statusId: "PsiPublished",
                registrationModeEnumId: "PrmClosed",
                locale: "en",
                timeZone: "UTC",
                policyRevision: 1,
                generation: 1
            })
        )
        logout()
    },
    cleanupSpec() {
        login("john.doe")
    }
})
feature("an operation runs its schema service and a field the schema does not list is the envelope's 422", {
    when() {
        // whether the visitors of a call's client share one requester: those of a registered client that names no address
        const shared = [{}, {visitorAddress: "203.0.113.9"}, {clientId: null}].map(extra => {
            let during = null
            // a call's delegation is read once its client is known
            const call = {
                ...{siteId: SITE, input: {}, operation: "getSiteInfo", clientId: CLIENT, clientVerified: true, ...extra},
                get delegation() {
                    during = ec.user.context.passRequesterShared
                    return null
                }
            }
            authority().handle(call)
            return [during, ec.user.context.passRequesterShared ?? null]
        })
        return {
            shared,
            info: handle({operation: "getSiteInfo"}),
            client: handle({operation: "getSiteInfo", clientId: CLIENT, clientVerified: true, visitorAddress: "203.0.113.9"}),
            extra: handle({operation: "getSiteInfo", input: {bogus: "x"}}),
            otherSite: handle({operation: "getSiteInfo", input: {siteId: "ANOTHER_SITE"}}),
            unrouted: handle({operation: "createSite", input: {name: "No"}}),
            noSite: handle({operation: "getSiteInfo", siteId: ""})
        }
    },
    then({shared, info, client, extra, otherSite, unrouted, noSite}) {
        // nothing of it is left after the call
        shared == [[true, null], [false, null], [false, null]]
        info.result.site.siteId == SITE
        !info.result.capabilities.canManageSite
        !info.error
        client.result.capabilities != null
        extra.error.code == "Unprocessable"
        extra.error.status == 422
        // the request's own fault names itself (impl-shop P1, F4)
        extra.error.message == "Unsupported request field: bogus"
        extra.error.correlationId.length == 24
        extra.error.fieldErrors.length == 0
        !extra.result
        otherSite.error.status == 422
        // an operator's operation has no route, so no transport reaches it
        unrouted.error.code == "NotFound"
        noSite.error.status == 404
    }
})
feature("a delegation needs a registered client and a good credential, and a write needs a session or a delegation", {
    when() {
        return {
            noClient: handle({operation: "getSiteInfo", delegation: "not-a-credential"}),
            wrongSecret: handle({operation: "getSiteInfo", delegation: "x", clientId: CLIENT, clientSecret: "wrong"}),
            otherSite: handle({
                operation: "getSiteInfo",
                siteId: "ANOTHER_SITE",
                delegation: "x",
                clientId: CLIENT,
                clientVerified: true
            }),
            badCredential: handle({
                operation: "getSiteInfo",
                delegation: "not-a-credential",
                clientId: CLIENT,
                clientVerified: true
            }),
            write: handle({operation: "joinCategory", input: {contactListId: "NONE"}, clientId: CLIENT, clientVerified: true}),
            optOut: handle({operation: "applyOptOut", input: {token: "not-a-token"}})
        }
    },
    then({noClient, wrongSecret, otherSite, badCredential, write, optOut}) {
        noClient.error.code == "AuthenticationRequired"
        noClient.error.status == 401
        wrongSecret.error.status == 401
        // the client is registered for its own sites only: another site's call is not found (SEC-PSA-05)
        otherSite.error.status == 404
        badCredential.error.code == "AuthenticationRequired"
        write.error.code == "Unauthorized"
        write.error.status == 403
        // an opt-out takes no session: its service checks the token
        optOut.error.code != "Unauthorized"
    }
})
feature("a registered client reads only its own sites: another site's call is Not Found, not an anonymous read (SEC-PSA-05)", {
    when() {
        return {
            verified: handle({operation: "getSiteInfo", siteId: OTHER_SITE, clientId: CLIENT, clientVerified: true}),
            bySecret: handle({operation: "getSiteInfo", siteId: OTHER_SITE, clientId: CLIENT, clientSecret: "pass-authority-spec-secret"}),
            // a wrong secret is no registered client: it reads as anyone does
            wrongSecret: handle({operation: "getSiteInfo", siteId: OTHER_SITE, clientId: CLIENT, clientSecret: "wrong"}),
            anonymous: handle({operation: "getSiteInfo", siteId: OTHER_SITE}),
            own: handle({operation: "getSiteInfo", clientId: CLIENT, clientVerified: true})
        }
    },
    then({verified, bySecret, wrongSecret, anonymous, own}) {
        verified.error.status == 404
        !verified.result
        bySecret.error.status == 404
        wrongSecret.result.site.siteId == OTHER_SITE
        anonymous.result.site.siteId == OTHER_SITE
        own.result.site.siteId == SITE
    }
})
feature("the servlet counts wrong client secrets by address: past ten, a secret from there is refused, right or wrong (SEC-PSA-03)", {
    when() {
        const address = "203.0.113.77"
        const secret = value => ({"x-pass-client": CLIENT, "x-pass-client-secret": value})
        const wrong = Array.from({length: 10}, () => servlet("GET", "site", secret("guess"), address).status)
        const right = servlet("GET", "site", secret("pass-authority-spec-secret"), address)
        const another = servlet("GET", "site", secret("pass-authority-spec-secret"), "203.0.113.78")
        // no secret at all is not counted
        const none = servlet("GET", "site", {}, address)
        return {wrong, right, another, none}
    },
    then({wrong, right, another, none}) {
        // a wrong secret reads as anyone does, and is counted
        wrong.every(status => status == 200)
        right.status == 429
        right.body.code == "Tarpit"
        another.status == 200
        none.status == 200
    },
    // this feature's bucket goes, so no later spec's call from the address is refused for the rest of the window
    cleanup() {
        const window = Math.floor(ec.user.timestampMillis(ec.user.nowTimestamp) / 600000)
        const buckets = [window, window - 1].map(at => ec.user.singleUseCodeHash("pass-client-secret:203.0.113.77:" + at))
        sys(() => ec.entity.find("moqui.server.BucketCounter").condition("bucketId", "in", buckets).deleteAll())
    }
})
feature("an account action runs the account service, and a registered client's sign-in gets a working delegation", {
    when() {
        const session = handle({
            operation: "account.session",
            input: {username: "john.doe", password: "moqui"},
            clientId: CLIENT,
            clientVerified: true,
            visitorAddress: "203.0.113.9"
        })
        const credential = session.result?.credential
        const signedIn = handle({operation: "getSiteInfo", delegation: credential, clientId: CLIENT, clientVerified: true})
        const out = handle({operation: "account.logout", delegation: credential, clientId: CLIENT, clientVerified: true})
        const revoked = handle({operation: "getSiteInfo", delegation: credential, clientId: CLIENT, clientVerified: true})
        logout()
        return {
            session,
            credential,
            signedIn,
            out,
            revoked,
            recovery: handle({
                operation: "account.recovery",
                input: {emailAddress: "nobody@example.test"},
                clientId: CLIENT,
                clientVerified: true
            }),
            extraField: handle({
                operation: "account.session",
                input: {username: "x", role: "admin"},
                clientId: CLIENT,
                clientVerified: true
            }),
            unknown: handle({operation: "account.everything", clientId: CLIENT, clientVerified: true}),
            ssoUnregistered: handle({operation: "account.sso-prepare", input: {authFlowId: "X"}, sessionChecked: true}),
            frontChannel: handle({operation: "account.sso", input: {handoffId: "x"}, clientId: CLIENT, clientVerified: true})
        }
    },
    then({session, credential, signedIn, out, revoked, recovery, extraField, unknown, ssoUnregistered, frontChannel}) {
        session.result.authenticated == true
        credential.length == 64
        session.result.subject.handle == "john.doe"
        !signedIn.error
        out.result.authenticated == false
        revoked.error.code == "AuthenticationRequired"
        recovery.result.message.includes("recovery instructions")
        extraField.error.code == "Unprocessable"
        unknown.error.code == "NotFound"
        ssoUnregistered.error.code == "Unauthorized"
        // the SSO front channel is the servlet's redirects only
        frontChannel.error.code == "NotFound"
    }
})
// Every kind of factor over the authority, each side with its session: mr-moqui crates/moqui-host/tests/it/edge_pass.rs.
feature("a registered client's sign-in has a code sent to a factor it was offered, and the code gives the delegation", {
    when() {
        const userId = "PASPEC_MAIL", capture = ec.factory.getTool("MailCapture")
        const mailFrom = address => sys(() => {
            const template = ec.entity.find("moqui.basic.email.EmailTemplate").condition("emailTemplateId", "SINGLE_USE_CODE").one()
            const was = template.fromAddress
            template.set("fromAddress", address)
            template.update()
            return was
        })
        const templateFrom = mailFrom("sign-in@example.test")
        sys(() => {
            call("create#moqui.security.UserAccount", {userId, username: "paspec.mail", disabled: "N",
                currentPassword: ec.user.hashPassword("Harbour-quartz-62!"), passwordHashType: "argon2", passwordBase64: "N"})
            call("create#moqui.security.UserAuthcFactor", {factorId: "PASPEC_MAIL_1", userId, factorTypeEnumId: "UafEmail",
                factorOption: "paspec.mail@example.test", needsValidation: "N", fromDate: Date.now() - 60000})
        })
        logout()
        const action = (name, input) =>
            handle({operation: "account." + name, input, clientId: CLIENT, clientVerified: true, visitorAddress: "203.0.113.14"})
        const code = () => action("code", {factorId: "PASPEC_MAIL_1"})
        capture.enable()
        try {
            const nobody = code()
            const started = action("session", {username: "paspec.mail", password: "Harbour-quartz-62!"})
            const sent = code(), again = code()
            ec.factory.waitWorkerPoolEmpty(50)
            // its own only: in a full run a mail that an earlier spec left to a worker may arrive now
            const own = () => capture.getMessages().filter(row => Array.from(row.toList).includes("paspec.mail@example.test"))
            const mails = own().length, mail = own().at(-1)
            const done = action("challenge", {code: mail?.body.match(/code is: (\d{6})/)?.[1]})
            // the signed-in visitor's own forms: each call by the delegation, with no session of the authority's kept between
            const by = (credential, name, input) => {
                logout()
                ec.web.renewSession()
                return handle({operation: "account." + name, input, clientId: CLIENT, clientVerified: true, delegation: credential})
            }
            const credential = done.result.credential
            const offered = by(credential, "security", {action: "factors"})
            sys(() => ec.entity.find("moqui.security.UserAuthcFactor").condition({userId, factorTypeEnumId: "UafSingleUse"}).list()
                .forEach(row => { row.set("fromDate", Date.now() - 60000); row.update() }))
            by(credential, "code", {factorId: "PASPEC_MAIL_1"})
            ec.factory.waitWorkerPoolEmpty(50)
            const formCode = own().at(-1)?.body.match(/code is: (\d{6})/)?.[1]
            // another sign-in of the account, at the same site
            const other = sys(() => {
                logout()
                ec.user.internalLoginUser("paspec.mail")
                return call("org.moqui.public.AccountServices.issue#Delegation", {input: {siteId: SITE, clientId: CLIENT,
                    clientSecret: "pass-authority-spec-secret"}}).result.credential
            })
            const fresh = "Granite-willow-73!"
            const change = held => by(held, "security",
                {action: "password", oldPassword: "Harbour-quartz-62!", newPassword: fresh, newPasswordVerify: fresh, code: formCode})
            const elsewhere = change(other), changed = change(credential)
            return {nobody, started, sent, again, mails, to: Array.from(mail?.toList || []), done, offered, other, elsewhere, changed}
        } finally {
            capture.reset()
            mailFrom(templateFrom)
            logout()
        }
    },
    then({nobody, started, sent, again, mails, to, done, offered, other, elsewhere, changed}) {
        started.result.authenticated == false
        started.result.secondFactorRequired == true
        started.result.sendableFactors == [{factorId: "PASPEC_MAIL_1", factorTypeEnumId: "UafEmail", address: "p•••@example.test"}]
        sent.result.message == nobody.result.message
        !JSON.stringify(sent).includes("paspec.mail@")
        again.error.status == 429
        mails == 1
        to == ["paspec.mail@example.test"]
        done.result.authenticated == true
        done.result.credential.length == 64
        offered.result.sendableFactors == started.result.sendableFactors
        other.length == 64
        !elsewhere.result?.updateSuccessful
        changed.result.updateSuccessful == true
    }
})
// A lost second factor's recovery over the authority (mr-moqui docs/security/Factor-Recovery.md): the frontend passes on what
// its visitor sent, and the authority says the site and the page that the mails link to.
feature("a registered client's visitor recovers a lost factor: the link is the site's own page, and the new factor gives the delegation", {
    when() {
        const userId = "PASPEC_LOST", PASSWORD = "Harbour-quartz-62!", capture = ec.factory.getTool("MailCapture")
        // a customer is offered a recovery where each of its mails can be sent
        const recoveryMail = (fromAddress, emailServerId) => sys(() => {
            for (const kind of ["LINK", "NOTICE", "CODE", "DONE"]) {
                const template = ec.entity.find("moqui.basic.email.EmailTemplate").condition("emailTemplateId", "FACTOR_RECOVERY_" + kind).one()
                template.setAll({fromAddress, emailServerId})
                template.update()
            }
        })
        sys(() => call("store#moqui.basic.email.EmailServer", {emailServerId: "PASPEC_RELAY", smtpHost: "relay.example.test"}))
        recoveryMail("sign-in@example.test", "PASPEC_RELAY")
        login("john.doe")
        sys(() => {
            // its owner gives the site a host and an account app
            call("create#mantle.public.PublicSiteParty", {siteId: SITE, partyId: ec.user.userAccount.partyId, statusId: "PspActive",
                roleEnumId: "PsroOwner", revision: 1})
            call("mantle.public.SiteServices.store#Mounts", {input: {siteId: SITE, expectedRevision: 1,
                mounts: [{app: "forum", pathPrefix: "/forum"}, {app: "account", pathPrefix: "/my"}],
                hosts: [{hostname: "paspec.example.test", canonical: true}]}})
            call("create#moqui.security.UserAccount", {userId, username: "paspec.lost", emailAddress: "paspec.lost@example.test", disabled: "N",
                currentPassword: ec.user.hashPassword(PASSWORD), passwordHashType: "argon2", passwordBase64: "N"})
            call("create#moqui.security.UserAuthcFactor", {factorId: "PASPEC_LOST_1", userId, factorTypeEnumId: "UafTotp",
                factorOption: ec.user.totpSecret(), needsValidation: "N", fromDate: Date.now() - 60000})
        })
        const action = (name, input) =>
            handle({operation: "account." + name, input, clientId: CLIENT, clientVerified: true, visitorAddress: "203.0.113.15"})
        const recover = (step, input) => action("factorrecovery", {action: step, ...input})
        const row = () => sys(() => ec.entity.find("moqui.security.FactorRecovery").condition({userId}).one())
        logout()
        ec.web.renewSession()
        capture.enable()
        try {
            const mailed = () => {
                ec.factory.waitWorkerPoolEmpty(50)
                return Array.from(capture.getMessages()).filter(mail => Array.from(mail.toList).includes("paspec.lost@example.test"))
            }
            const nobody = recover("request", {}), none = mailed().length
            action("session", {username: "paspec.lost", password: PASSWORD})
            const named = [{siteId: OTHER_SITE}, {pageUrl: "https://elsewhere.example.test/FactorRecovery"}].map(input => recover("request", input))
            const asked = recover("request", {})
            const link = String(mailed()[0]?.bodyText || mailed()[0]?.body).match(/https?:[^\s"<]*FactorRecovery\?startToken=([\w-]+)/) || []
            const started = recover("start", {token: link[1]})
            // the wait is the framework's spec's: the code as the job mails it
            sys(() => {
                const waiting = row()
                waiting.setAll({statusId: "FrecReady", codeHash: ec.user.hashPassword("4171520963827710"), expireDate: Date.now() + 3600000})
                waiting.update()
            })
            const used = recover("use", {code: "4171 5209 6382 7710"})
            const enrolment = recover("enrolment", {})
            const code = ec.resource.script("component://framework/test/Authenticator.js").code(enrolment.result.qrSecret)
            const done = recover("confirm", {code})
            return {nobody, none, named, asked, link: link[0], site: row().siteId, started, used, enrolment, done}
        } finally {
            capture.reset()
            recoveryMail("", "SYSTEM")
            logout()
        }
    },
    then({nobody, none, named, asked, link, site, started, used, enrolment, done}) {
        nobody.result == {requested: true}
        none == 0
        named.every(out => out.error.status == 422)
        asked.result == nobody.result
        link.startsWith("https://paspec.example.test/my/FactorRecovery?startToken=")
        site == SITE
        started.result.started == true
        used.result.opened == true
        used.result.credential == null
        enrolment.result.open == true
        enrolment.result.qrIssuer == SITE
        done.result.authenticated == true
        done.result.credential.length == 64
    }
})
// OWASP ASVS 5.0.0 7.5.2 (mr-pass docs/ASVS-Matrix.md): the account's web session here and its sign-ins at a remote frontend are
// listed by a key, one or all the others end at once, and only within five minutes of the caller's own sign-in; the page is
// mr-pass Account/Sessions, over the same two operations in either mode.
// A frontend's sign-in is one row, its credential and its web session here, and both end with it.
// Does not prove: that the cookie of an ended web session opens nothing (mr-pass V7SessionManagement does).
feature("v5.0.0-7.5.2: an account sees where it is signed in, and ends a session there only after a recent sign-in", {
    when() {
        const signIn = () =>
            handle({
                operation: "account.session",
                input: {username: "john.doe", password: "moqui"},
                clientId: CLIENT,
                clientVerified: true
            }).result.credential
        const first = signIn()
        const second = signIn()
        const {userId} = ec.user
        const DELEGATED = "moqui.security.public.DelegatedSession"
        const web = (visitId, ownerId) =>
            sys(() => {
                call("create#moqui.server.Visit", {visitId, userId: ownerId, fromDate: ec.user.nowTimestamp, initialUserAgent: "Mozilla/5.0 (X11; Linux x86_64; rv:120.0) Gecko/20100101 Firefox/120.0"})
                call("create#moqui.server.HttpSession", {sessionId: visitId, userId: ownerId, visitId, sessionToken: "secret-" + visitId})
            })
        web("PASPEC_WEB_OWN", userId)
        // one signed in just now, whose session the server has not written yet: its visit alone
        sys(() => call("create#moqui.server.Visit", {visitId: "PASPEC_WEB_NEW", userId, fromDate: ec.user.nowTimestamp}))
        // the web session of each of the two frontends' sign-ins, as over HTTP
        for (const [credential, visitId] of [[first, "PASPEC_WEB_FIRST"], [second, "PASPEC_WEB_SECOND"]]) {
            web(visitId, userId)
            sys(() => {
                const row = ec.entity.find(DELEGATED).condition("tokenHash", ec.user.singleUseCodeHash(credential)).one()
                row.set("visitId", visitId)
                row.update()
            })
        }
        web("PASPEC_WEB_OTHER", "PASPEC_NOBODY")
        const as = (delegation, operation, input) =>
            handle({operation, input, delegation, clientId: CLIENT, clientVerified: true})
        const end = input => as(first, "endAccountSessions", input)
        const listed = as(first, "findAccountSessions").result
        const current = listed.sessions.find(row => row.current)
        // a sign-in of six minutes ago at the same frontend, made as a value: its createdDate is when it was issued
        const old = "paspec-old-delegation".padEnd(64, "0")
        sys(() => {
            const row = ec.entity.makeValue(DELEGATED)
            row.set("delegatedSessionId", "PASPEC_OLD")
            row.set("userId", userId)
            row.set("clientId", CLIENT)
            row.set("siteId", SITE)
            row.set("tokenHash", ec.user.singleUseCodeHash(old))
            row.set("createdDate", new Date(current.startedDate - 6 * 60000))
            row.set("expireDate", new Date(current.startedDate + 9 * 60000))
            row.create()
        })
        const late = as(old, "endAccountSessions", {allOthers: "true"})
        const stillListed = as(first, "findAccountSessions").result.sessions.length
        const own = end({sessionKey: current.sessionKey})
        const foreign = end({sessionKey: "PASPEC_WEB_OTHER"})
        const one = end({sessionKey: "PASPEC_WEB_OWN"})
        const secondBefore = as(second, "getSiteInfo")
        const visitEnded = visitId => sys(() => !!ec.entity.find("moqui.server.Visit").condition({visitId}).one().thruDate)
        const secondKey = as(second, "findAccountSessions").result.sessions.find(row => row.current).sessionKey
        const frontend = end({sessionKey: secondKey})
        const webEnded = {second: visitEnded("PASPEC_WEB_SECOND"), first: visitEnded("PASPEC_WEB_FIRST")}
        // more than the page shows
        sys(() => {
            for (let i = 0; i < 105; i++) call("create#moqui.server.Visit", {visitId: "PASPEC_WEB_" + i, userId, fromDate: ec.user.nowTimestamp})
        })
        const many = as(first, "findAccountSessions").result
        const others = end({allOthers: "true"})
        const open = sys(() => Array.from(ec.entity.find("moqui.server.Visit").condition({userId, thruDate: null}).condition("visitId", "like", "PASPEC_WEB_%").list()).map(row => row.visitId))
        const secondAfter = as(second, "getSiteInfo")
        const firstAfter = as(first, "getSiteInfo")
        logout()
        const visitor = handle({operation: "findAccountSessions"})
        // on this server's own site, a session with no sign-in of its own (a login key's, an internal login)
        ec.user.internalLoginUser("john.doe")
        const local = handle({operation: "endAccountSessions", input: {allOthers: "true"}, sessionChecked: true})
        logout()
        const session = sessionId => sys(() => ec.entity.find("moqui.server.HttpSession").condition({sessionId}).one())
        const left = {own: session("PASPEC_WEB_OWN"), other: session("PASPEC_WEB_OTHER")}
        sys(() => ec.entity.find("moqui.server.HttpSession").condition("sessionId", "PASPEC_WEB_OTHER").deleteAll())
        return {listed, late, stillListed, own, foreign, one, secondBefore, frontend, webEnded, many, others, open, secondAfter, firstAfter, visitor, local, left}
    },
    then({listed, late, stillListed, own, foreign, one, secondBefore, frontend, webEnded, many, others, open, secondAfter, firstAfter, visitor, local, left}) {
        const browser = listed.sessions.find(row => row.sessionKey == "PASPEC_WEB_OWN")
        browser.client == "Firefox on Linux"
        listed.sessions.filter(row => row.current).length == 1
        listed.sessions.filter(row => row.sessionKey.startsWith("delegation:") && row.client == SITE).length == 2
        !listed.sessions.some(row => row.sessionKey == "PASPEC_WEB_OTHER")
        listed.sessions.some(row => row.sessionKey == "PASPEC_WEB_NEW")
        !listed.sessions.some(row => ["PASPEC_WEB_FIRST", "PASPEC_WEB_SECOND"].includes(row.sessionKey))
        !JSON.stringify(listed).includes("secret-")
        // not recent: refused, and every session is still there
        late.error.status == 401 && late.error.reason == "reauthRequired"
        stillListed == listed.sessions.length + 1
        local.error.reason == "reauthRequired"
        visitor.error.status == 401
        // the caller's own ends by signing out, and another account's is none of its own
        own.error.reason == "notAvailable" && foreign.error.reason == "notAvailable"
        left.other != null
        // the controls: with a recent sign-in one named ends, then all but the caller's
        one.result.ended == 1 && left.own == null
        !secondBefore.error
        // a frontend's ends with its web session, which is not listed again; the caller's own goes on
        frontend.result.ended == 1 && webEnded.second && !webEnded.first
        !frontend.result.sessions.some(row => row.sessionKey == "PASPEC_WEB_SECOND")
        many.sessions.length == 100 && many.more >= 6
        others.result.sessions.length == 1 && others.result.more == 0
        open.join() == "PASPEC_WEB_FIRST"
        secondAfter.error.code == "AuthenticationRequired"
        !firstAfter.error
    }
})
feature("only the authority's call marks its client verified: a flag in an account service's input is not trusted", {
    when() {
        const account = ec.resource.script("component://framework/service/org/moqui/public/Account.js")
        const refusal = input => {
            try {
                account.execute("issueDelegation", {siteId: SITE, clientId: CLIENT, ...input})
                return ""
            } catch (error) {
                return String(error.message)
            } finally {
                ec.message.clearErrors()
            }
        }
        login("john.doe")
        const flagged = refusal({clientVerified: true})
        const secret = refusal({clientSecret: "pass-authority-spec-secret"})
        logout()
        const session = handle({
            operation: "account.session",
            input: {username: "john.doe", password: "moqui"},
            clientId: CLIENT,
            clientVerified: true
        })
        const left = {
            verified: ec.user.context.passVerifiedClient ?? null,
            requester: ec.user.context.passRequester ?? null
        }
        logout()
        return {flagged, secret, session, left}
    },
    then({flagged, secret, session, left}) {
        flagged.includes("Unregistered deployment or site")
        secret == ""
        // in the authority's call the transport's verification is the client's
        session.result.credential.length == 64
        // and nothing of it is left after the call
        left.verified == null
        left.requester == null
    }
})
feature("the servlet answers a route through the authority, and a failure with the envelope and its status", {
    when() {
        return {
            info: servlet("GET", "site"),
            missing: servlet("GET", "no/such/route"),
            unregistered: servlet("GET", "site", {authorization: "Bearer x"}),
            // an empty or malformed bearer is no credential: a write still needs the session token
            emptyBearer: servlet("POST", "categories/NONE/membership", {authorization: "Bearer "}),
            spacedBearer: servlet("POST", "categories/NONE/membership", {authorization: "Bearer a b"})
        }
    },
    then({info, missing, unregistered, emptyBearer, spacedBearer}) {
        info.status == 200
        info.headers["cache-control"] == "no-store"
        info.body.capabilities != null
        missing.status == 404
        missing.body.code == "NotFound"
        missing.body.correlationId.length == 24
        !("status" in missing.body)
        // a credential from no registered deployment
        unregistered.status == 401
        unregistered.body.code == "AuthenticationRequired"
        emptyBearer.status == 403
        emptyBearer.body.code == "Unauthorized"
        spacedBearer.status == 403
    }
})
feature("a refusal's listed reason, its field and the text of a request's own fault go through the envelope; nothing else does", {
    when() {
        const refused = (kind, message) => {
            const e = new Error(message)
            e.moquiErrorKind = kind
            return authority().envelope(e)
        }
        return {
            // a Shop read of a site with no Shop mount, through the authority as a remote frontend calls it
            concealed: handle({operation: "getShopContext", clientId: CLIENT, clientVerified: true}),
            stale: refused("Conflict", "Error: Error: STALE_REVISION: This changed; reload"),
            field: refused("Unprocessable", "TARGET_INVALID[targetId]: Choose the store the shop app serves"),
            unlisted: refused("Unprocessable", "STORE_LIMITED: A store-limited staff member does not start stores"),
            hidden: refused("NotFound", "NOT_AVAILABLE: Store PASS_X of ORG_Y is closed"),
            plain: refused("Unauthorized", "secret detail"),
            // a nested call's failure in the message facade is an Unprocessable too; its text stays in the log
            internal: refused("Unprocessable", "Error creating mantle.order.OrderItem: error returned from database: duplicate key"),
            script: refused("Conflict", "TypeError: cannot read property 'x' of undefined")
        }
    },
    then({concealed, stale, field, unlisted, hidden, plain, internal, script}) {
        concealed.error.code == "NotFound"
        concealed.error.reason == "notAvailable"
        concealed.error.message == "Resource not found"
        stale.reason == "staleRevision"
        stale.message == "This changed; reload"
        field.reason == "targetInvalid"
        field.fieldErrors[0].field == "targetId"
        field.fieldErrors[0].message == "Choose the store the shop app serves"
        unlisted.reason == null
        unlisted.message == "A store-limited staff member does not start stores"
        // a NotFound says nothing beyond its reason
        hidden.reason == "notAvailable"
        !hidden.message.includes("PASS_X")
        plain.reason == null
        plain.message == "Action is not permitted"
        internal.message == "Invalid request fields"
        script.message == "State changed; reload and compare"
    }
})
// Shop F55: a theme release's asset by digest is a registered frontend's read only, and the immutable Cache-Control goes
// only with that download (a product image naming it is answered no-store)
// The lines the script log takes while work runs, as "level text"; they go on to the log too.
function logged(work) {
    const lines = []
    const warn = ec.logger.warn
    ec.logger.warn = text => {
        lines.push("warn " + text)
        warn.call(ec.logger, text)
    }
    try {
        work()
    } finally {
        ec.logger.warn = warn
    }
    return lines
}
// OWASP ASVS 5.0.0 16.2.1 and 16.3.2 (mr-pass docs/ASVS-Matrix.md): each refusal a remote frontend or a REST client gets is a
// warning in the log, from the authority (handle) and from the servlet, for what it refuses before an operation runs. On a
// site that calls Mantle in this server the service call logs its own failure, with the user (the framework's log line).
// Does not prove: that the line reaches the file (the framework's rows of V16).
feature("v5.0.0-16.3.2: a refusal is logged with the user, the site, the operation and the client", {
    when() {
        logout()
        const visitor = logged(() => handle({operation: "createSite"}))
        const route = logged(() => servlet("GET", "no/such/route", {"x-pass-client": CLIENT}))
        const member = logged(() => {
            login("john.doe")
            handle({operation: "createSite", clientId: CLIENT, clientVerified: true})
        })
        const {userId} = ec.user
        const forged = logged(() => handle({siteId: "A\nPASS request 2 failed", operation: "b user admin"}))
        logout()
        // the control: what is answered logs no refusal
        const answered = logged(() => servlet("GET", "site"))
        return {visitor, route, member, forged, answered, userId}
    },
    then({visitor, route, member, forged, answered, userId}) {
        visitor.length == 1 && route.length == 1 && member.length == 1 && forged.length == 1
        /^warn PASS request [\w-]+ failed \(NotFound\) user visitor site PASS_AUTHORITY_SPEC operation createSite client -: /.test(visitor[0])
        route[0].includes(` user visitor site ${SITE} operation - client ${CLIENT}: Resource not found`)
        member[0].includes(` user ${userId} site ${SITE} operation createSite client ${CLIENT}: `)
        // what the caller sent adds no line and no words of its own
        !forged[0].includes("\n")
        forged[0].includes(" site A_PASS_request_2_failed operation b_user_admin client -: ")
        answered.length == 0
    }
})
feature("a theme asset by digest is a registered frontend's download, and only it may be immutable", {
    when() {
        const input = {releaseId: "R1", path: "assets/hero.png", digest: "0".repeat(64)}
        return {
            browser: handle({operation: "getShopThemeAsset", input}),
            frontend: handle({operation: "getShopThemeAsset", input, clientId: CLIENT, clientVerified: true}),
            cache: authority().downloadCache
        }
    },
    then({browser, frontend, cache}) {
        browser.error.status == 404
        // registered, it reaches the release check: this site has no Shop mount
        frontend.error.status == 404
        !frontend.download
        cache("getShopThemeAsset", "public, max-age=31536000, immutable")
        !cache("getShopProductImage", "public, max-age=31536000, immutable")
        cache("getShopProductImage", "public, max-age=60")
        !cache("getShopThemeAsset", "public, max-age=31536000")
    }
})
// SEC-PSA-12: handle#Call takes its client as verified only when the gRPC transport put that client in the user context for
// the call; the clientVerified parameter alone, which any in-process caller could pass, is not enough
feature("handle#Call trusts clientVerified only for the client the transport checked (SEC-PSA-12)", {
    when() {
        const viaService = () =>
            ec.service
                .sync()
                .name("mantle.pass.PassAuthorityServices.handle#Call")
                .parameters({operation: "getSiteInfo", siteId: OTHER_SITE, input: {}, clientId: CLIENT, clientVerified: true})
                .call()
        const alone = viaService()
        ec.user.context.passTransportClient = CLIENT
        try {
            return {alone, checked: viaService()}
        } finally {
            ec.user.context.remove("passTransportClient")
        }
    },
    then({alone, checked}) {
        // unverified and with no secret the client is no registered client: an anonymous read of the site
        !alone.error
        alone.result.site.siteId == OTHER_SITE
        // verified, the client is held to its own sites (SEC-PSA-05): another site is Not Found
        checked.error.status == 404
    }
})
// SEC-PSA-13: an account or sign-in action is a name of its own table, never one Object.prototype has
feature("an account action named for a property of every object is Not Found (SEC-PSA-13)", {
    when() {
        return {
            statuses: ["constructor", "toString", "__proto__", "hasOwnProperty"].map(
                action => handle({operation: "account." + action, clientId: CLIENT, clientVerified: true}).error?.status
            )
        }
    },
    then({statuses}) {
        statuses == [404, 404, 404, 404]
    }
})
// SEC-PSA-81: a client whose secret is left as the conf's CHANGEME placeholder is no client, with that secret or any
feature("a client secret left as the CHANGEME placeholder registers no client (SEC-PSA-81)", {
    when() {
        const account = ec.resource.script("component://framework/service/org/moqui/public/Account.js")
        setConf("pass-authority/client[paspec_placeholder]@secret", "CHANGEME")
        setConf("pass-authority/client[paspec_placeholder]@sites", SITE)
        setConf("pass-authority/client[paspec_suffix]@secret", "pass-CHANGEME")
        setConf("pass-authority/client[paspec_suffix]@sites", SITE)
        return {
            placeholder: account.clientRegistered("paspec_placeholder", "CHANGEME", SITE),
            suffix: account.clientRegistered("paspec_suffix", "pass-CHANGEME", SITE),
            real: account.clientRegistered(CLIENT, "pass-authority-spec-secret", SITE)
        }
    },
    then({placeholder, suffix, real}) {
        placeholder == false
        suffix == false
        real == true
    }
})
// SEC-PSA-08: a REST download is written a window at a time, never read whole into the script first
feature("a REST download is streamed in windows of a mebibyte (SEC-PSA-08)", {
    when() {
        const location = "dbresource://pass-authority-spec/big.bin"
        const size = 2 * 1024 * 1024 + 5
        sys(() => ec.resource.getLocationReference(location).putText("x".repeat(size)))
        const writes = []
        const response = {
            headers: {},
            setStatus() {},
            setHeader(name, value) {
                this.headers[name.toLowerCase()] = value
            },
            setContentType(type) {
                this.headers["content-type"] = type
            },
            write(bytes) {
                writes.push(bytes.length)
            }
        }
        ec.resource.script("component://mr-mantle/script/PassApi.js").respond(response, {
            result: {},
            download: {location, contentType: "application/octet-stream", filename: "big.bin", disposition: "attachment"}
        })
        return {writes, size, headers: response.headers}
    },
    then({writes, size, headers}) {
        writes == [1048576, 1048576, 5]
        writes.reduce((sum, length) => sum + length, 0) == size
        headers["content-disposition"] == 'attachment; filename="big.bin"'
    }
})
feature("registration opens on a published open site and is closed on a closed or disabled one", {
    when() {
        // the site's registration and state are its ids (PublicSite.registrationModeEnumId, statusId; Data-Model-Review #31)
        const site = fields => sys(() => call("update#mantle.public.PublicSite", {siteId: SITE, ...fields}))
        const register = () =>
            handle({
                operation: "account.registration",
                clientId: CLIENT,
                clientVerified: true,
                input: {emailAddress: "registration.pas@example.test", username: "registration.pas", password: "Lagoon-quartz-1234!"}
            })
        const closed = register()
        site({registrationModeEnumId: "PrmOpen"})
        const open = register()
        site({statusId: "PsiDisabled"})
        const disabled = register()
        site({statusId: "PsiPublished", registrationModeEnumId: "PrmClosed"})
        return {closed, open, disabled}
    },
    then({closed, open, disabled}) {
        // a closed site's refusal is the envelope's 403; an open one goes on to the account service
        closed.error.code == "Unauthorized"
        open.error?.code != "Unauthorized"
        disabled.error.code == "Unauthorized"
    }
})
