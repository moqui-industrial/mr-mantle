/* Restricted public API. No generic service or entity dispatch. CC0 plus patent grant.
   The REST transport of the PASS authority: the client and browser-session checks of HTTP, the SSO front channel's
   redirects, the route to its operation, then PassAuthority.js, which the host's gRPC transport calls too. */
const routes = ec.resource.script('component://mr-mantle/script/PassRoutes.js')
/* Operations a bearer link's token authorizes without a signed-in session; their services check the token. */
const TOKEN_WRITES = [
    'startInvoicePayment',
    'submitSupplierBill',
    // Purchasing P16: a quote's and a purchase order's link
    'saveQuoteResponse',
    'submitQuoteResponse',
    'acknowledgePurchaseOrder',
    'reportDropShipDelivery',
    // Customer Service P13: a feedback invitation's link
    'submitCaseFeedback',
    // Customer Service P15: a queue's form token, a case's CaseView link, an article view's rating nonce and an RMA link
    'createCustomerCase',
    'replyCustomerCase',
    'requestCaseReopen',
    'cancelCustomerCase',
    'rateArticle',
    'addReturnEvidence',
    'withdrawCustomerReturn',
    // Shop P1: none yet; P4 adds the cart writes
    // Shop P4: a cart's writes, authorized by the session's cart capability (input.token); the first add makes the cart
    // with no capability yet (impl-shop F44: an anonymous write, as applyOptOut is), its creations rate limited by the
    // requester
    'addCartItem',
    'updateCartItem',
    'removeCartItem',
    'applyPromoCode',
    'removePromoCode',
    // Shop P5: the checkout's writes and its capability reads (POSTs, F75), authorized by the session's cart capability
    // (input.token), the checkout's reference and key (a provider's return, a refreshed frontend) or a guest's order link;
    // getCart with them
    'getCart',
    'beginCheckout',
    'getCheckout',
    'resumeCheckout',
    'setCheckoutContact',
    'setCheckoutAddresses',
    'getDeliveryOptions',
    'selectDelivery',
    'getPaymentOptions',
    'selectPayment',
    'submitCheckout',
    'getCheckoutPaymentResult',
    'getCheckoutPaymentForm',
    'getOrderConfirmation',
    // Shop P6: reads and writes a guest's order link (orderToken) or a list link's token (email preferences) authorizes,
    // and the Support operations an order link admits (F27); the Support reads with a capability are POSTs (F75)
    'findShopOrders',
    'getShopOrder',
    'getShopOrderDocument',
    'getDownloads',
    'issueDownload',
    'getEmailPreferences',
    'storeEmailPreferences',
    'applyOneClickUnsubscribe',
    'getCaseIntake',
    'getReturnableOrder',
    'requestCustomerReturn',
    'requestOrderCancel',
    // SEC-PSS-23: an order link asks for the code its cancel, return and case need
    'sendOrderChangeCode',
    // Commerce P10: a cart recovery link's one-time token (input.token); the authority asks a visitor to sign in first
    'recoverCart',
    // IronStone Sales P13: a quote link's acceptance or decline (input.token)
    'respondSalesQuote',
    // IronStone Marketing P7: a subscription request (anonymous: PASS's request key, its limits and the neutral receipt bound it)
    // and its confirmation link's POST (input.token)
    'requestSubscription',
    'verifySubscription',
    // IronStone Marketing P12: a form's answer (anonymous for a public publication: PASS's request key, its limits and the neutral
    // receipt bound it; an invitation's link with input.token)
    'submitMarketingForm',
    // IronStone Marketing P15: a tracking event of the redirect, the pixel or a page carrying a code (anonymous: the authority's limits
    // per client and code and per site bound it, and its answer is the same; a personalized link's or pixel's input.token)
    'recordTrackingEvent',
    // IronStone Marketing P17: a registration's reservation (anonymous: PASS's request key and the authority's limits bound it) and
    // its completion, payment, read and cancellation by its capability (input.token) or the provider's return (input.key)
    'reserveRegistration',
    'completeRegistration',
    'startRegistrationPayment',
    // the provider's posted form of a pending payment, by the capability (the user's call, Nov 15)
    'getRegistrationPaymentForm',
    'getRegistration',
    'cancelRegistration',
]
const fail = (kind, message) => {
    const e = new Error(message)
    e.moquiErrorKind = kind
    throw e
}
/* Wrong client secrets by address (an IPv6 one by its network, clientNetwork), as the host's gRPC listener counts them
   (pass_authority FAILURE_LIMIT, 10 in ten minutes; SEC-PSA-03): each wrong one is counted in the framework's attempt
   buckets (record#Attempt, in its own transaction) and logged, and an address that has used them up is refused every call
   that names a secret, right or wrong, until its window ends, so a secret cannot be guessed at the webapp's general rate;
   each wrong one is also noted for the web protection's auth-failure ban (ec.web.noteAuthFailure). */
const SECRET_FAILURES = 10,
    SECRET_WINDOW = 600000
function checkSecret(request, account, clientId, clientSecret) {
    const address = account.clientNetwork(request.remoteAddr) || 'unknown'
    const key = 'pass-client-secret:' + address
    if (!account.execute('recordAttempt', { key, limit: SECRET_FAILURES, windowMillis: SECRET_WINDOW, peek: true }).allowed)
        fail('Tarpit', 'Too many wrong client secrets; wait')
    if (account.clientRegistered(clientId, clientSecret, null)) return
    ec.service
        .sync()
        .throwOnError(true)
        .name('org.moqui.public.AccountServices.record#Attempt')
        .parameters({ input: { key, limit: SECRET_FAILURES, windowMillis: SECRET_WINDOW } })
        .requireNewTransaction(true)
        .call()
    // the web protection's auth-failure ban counts it too, as a wrong password (the host takes it after this request)
    ec.web?.noteAuthFailure()
    ec.logger.warn('PASS authority: a wrong client secret for ' + String(clientId).slice(0, 64) + ' from ' + address)
}
/* A file is never a page of the site (SEC-PSF-08): its type is PassAuthority.js servedType's, and it runs nothing. */
const SANDBOX = "default-src 'none'; sandbox"
/* Whether a file is sandboxed: always, but a PDF shown inline, which a browser will not display in a sandbox and whose
   viewer has an origin of its own (the framework's web::user_file_inline; PASS's Facade.js sandboxed). */
const sandboxed = (type, disposition) =>
    !(String(disposition || '') === 'inline' && String(type || '').split(';')[0].trim().toLowerCase() === 'application/pdf')
/* The bytes a ranged download reads and writes at a time. */
const RANGE_WINDOW = 1024 * 1024
/* A ranged file (Shop P6, a granted download): Accept-Ranges, a 206 of the range asked or a 416 outside the file, the bytes
   read as the authority (the file may sit in the database resource store). */
function streamRanged(response, file) {
    const range = file.range
    response.setHeader('Cache-Control', 'no-store')
    response.setHeader('Accept-Ranges', 'bytes')
    response.setHeader(
        'Content-Disposition',
        'attachment; filename="' + String(file.filename).replace(/["\\\r\n]/g, '_') + '"',
    )
    if (range && range.unsatisfiable) {
        response.setStatus(416)
        response.setHeader('Content-Range', 'bytes */' + file.size)
        return
    }
    const start = range ? range.start : 0
    const end = range ? range.end : file.size - 1
    if (range) {
        response.setStatus(206)
        response.setHeader('Content-Range', 'bytes ' + start + '-' + end + '/' + file.size)
    }
    response.setContentType(file.contentType)
    response.setHeader('Content-Security-Policy', SANDBOX)
    const wasDisabled = ec.artifactExecution.disableAuthz()
    try {
        // only the range is read, a window at a time (Shop F88)
        const stream = ec.resource.getLocationReference(file.location).openStream()
        try {
            for (let at = start; at <= end; ) {
                const bytes = stream.read(at, Math.min(RANGE_WINDOW, end - at + 1))
                if (!bytes.length) break
                response.write(bytes)
                at += bytes.length
            }
        } finally {
            stream.close()
        }
    } finally {
        if (!wasDisabled) ec.artifactExecution.enableAuthz()
    }
}
/* An answer of PassAuthority.handle as HTTP: the error envelope with its status, a file, or JSON. */
function respond(response, answer) {
    if (answer.error) {
        const { status, ...body } = answer.error
        response.setStatus(status)
        response.setContentType('application/json')
        response.setHeader('Cache-Control', 'no-store')
        if (status === 429) response.setHeader('Retry-After', '10')
        response.write(JSON.stringify(body))
        return
    }
    // Smithy DG5: the authority's operation wrote the response itself (a run's artifact, send#RunArtifact)
    if (answer.sent) return
    if (answer.download && answer.download.size != null) {
        // Shop P6: a granted download, streamed in pieces with its byte range (206, or 416 outside the file)
        streamRanged(response, answer.download)
        return
    }
    if (answer.download) {
        const file = answer.download
        // the authority checked the asker; the file is read as the authority (a record's content may sit in the database
        // resource store, which the delegated public account may not read itself), a window at a time as the ranged
        // download is (SEC-PSA-08): the first window is read before anything is written, so a file that cannot be read
        // answers as an error, not as a partial download
        const wasDisabled = ec.artifactExecution.disableAuthz()
        try {
            const stream = file.contentBytes ? null : ec.resource.getLocationReference(file.location).openStream()
            if (!stream && !file.contentBytes) throw new Error('The file of a download is not there: ' + file.location)
            try {
                let bytes = file.contentBytes || stream.read(0, RANGE_WINDOW)
                response.setContentType(file.contentType)
                if (sandboxed(file.contentType, file.disposition)) response.setHeader('Content-Security-Policy', SANDBOX)
                // Shop P8 (F75): a public product image of the current generation is the one file a shared cache may keep
                response.setHeader('Cache-Control', file.cacheControl || 'no-store')
                response.setHeader(
                    'Content-Disposition',
                    file.disposition +
                        '; filename="' +
                        String(file.filename).replace(/["\\\r\n]/g, '_') +
                        '"',
                )
                for (let at = 0; bytes.length; bytes = stream.read(at, RANGE_WINDOW)) {
                    response.write(bytes)
                    if (!stream) break
                    at += bytes.length
                }
            } finally {
                stream?.close()
            }
        } finally {
            if (!wasDisabled) ec.artifactExecution.enableAuthz()
        }
        return
    }
    response.setContentType('application/json')
    response.write(JSON.stringify(answer.result))
}
/* The end of a write that a frontend's credential signed in: its visit ends, which a record it made may name (an order), and
   the session made for it starts over with nobody in it. So the call leaves no sign-in, and its cookie opens nothing. */
function endBorrowed() {
    const wasDisabled = ec.artifactExecution.disableAuthz()
    try {
        const visit = ec.user.visitId && ec.entity.find('moqui.server.Visit').condition('visitId', ec.user.visitId).one()
        if (visit && !visit.thruDate) {
            visit.set('thruDate', ec.user.nowTimestamp)
            visit.update()
        }
        ec.web.renewSession?.()
    } catch (error) {
        // the answer is already given
        ec.logger.error("The session of a frontend's call did not end: " + error.message)
    } finally {
        if (!wasDisabled) ec.artifactExecution.enableAuthz()
    }
}
;({
    // Shop P4: the list PassAuthority.js and PASS's Transport.js keep equal
    TOKEN_WRITES,
    // an authority's answer as HTTP (the windowed download's spec, SEC-PSA-08)
    respond,
    service(request, response) {
        const authority = ec.resource.script(
            'component://mr-mantle/script/PassAuthority.js',
        )
        let borrowed = false,
            accountAction = false
        const reading = ['GET', 'HEAD'].includes(request.method.toUpperCase())
        try {
            const parts = request.requestURI.split('/').filter(Boolean)
            if (
                parts.slice(0, 6).join('/') !==
                'rest/s1/pass/v1/sites/' + parts[5]
            ) {
                fail('NotFound', 'Resource not found')
            }
            const siteId = parts[5],
                path = parts.slice(6),
                method = request.method.toUpperCase()
            // the delegated credential: one token after "Bearer "; an empty or malformed one is none, so it skips no check
            const bearer =
                    (/^Bearer (\S+)$/.exec(
                        request.getHeader('authorization') || '',
                    ) || [])[1] || '',
                clientId = request.getHeader('x-pass-client') || '',
                clientSecret = request.getHeader('x-pass-client-secret') || ''
            // a frontend's call carries its credential each time, so it leaves no session here: a read declines it, a write
            // ends it (endBorrowed), as a record may name its visit. An account action goes on in the session of its sign-in.
            borrowed = !!bearer && !ec.user.userId
            accountAction = path[0] === 'account'
            if (borrowed && reading && !accountAction) ec.web.declineSession?.()
            const account = ec.resource.script(
                'component://framework/service/org/moqui/public/Account.js',
            )
            if (clientId && clientSecret) checkSecret(request, account, clientId, clientSecret)
            const registeredClient = account.clientRegistered(
                clientId,
                clientSecret,
                siteId,
            )
            // A credential is only good from the deployment it was issued to; PassAuthority checks the credential.
            if (bearer && !registeredClient)
                fail('AuthenticationRequired', 'Registered client required')
            // A write a bearer link's token authorizes (a payment, a supplier's bill) comes from the registered
            // deployment that served the link's page, with no session of its own.
            // A login key in a header logged its user in for this request (the framework's api_key or login_key, as the
            // Dev AIDE sends an installed app's key): it carries no ambient cookie authority, so it skips the session
            // token, and the authority lets it call only an installed app's operations (APP_KEY_OPERATIONS). A session
            // whose user came by such a header is held to the same, with no key to show.
            const headerKey =
                    request.getHeader('api_key') ||
                    request.getHeader('login_key') ||
                    '',
                headerLogin = !!ec.web.sessionAttributes?.moquiHeaderLogin
            const tokenWrite =
                registeredClient &&
                routes.some(
                    ([verb, pattern, op]) =>
                        TOKEN_WRITES.includes(op) &&
                        verb === method &&
                        pattern.split('/').length === path.length &&
                        pattern
                            .split('/')
                            .every(
                                (part, i) =>
                                    part.startsWith('{') || part === path[i],
                            ),
                )
            if (
                !['GET', 'HEAD'].includes(method) &&
                !(path[0] === 'account' && registeredClient) &&
                !(path.join('/') === 'opt-out' && method === 'POST') &&
                !tokenWrite &&
                !bearer &&
                !headerKey &&
                !System.secretEquals(request.getHeader('x-csrf-token'), ec.web.sessionToken)
            )
                fail('Unauthorized', 'Invalid session token')
            response.setHeader('Cache-Control', 'no-store')
            response.setHeader('X-Content-Type-Options', 'nosniff')
            const raw = { ...request.getParameterMap() }
            if (raw._requestBodyJsonParseError || raw._requestBodyJsonList)
                fail('Unprocessable', 'JSON object required')
            delete raw.moquiSessionToken
            delete raw._requestBodyText
            delete raw._fileUploadList
            const call = {
                siteId,
                delegation: bearer,
                clientId,
                clientSecret,
                visitorAddress: request.getHeader('x-pass-client-ip') || '',
                sessionChecked: true,
                headerKey,
                headerLogin,
            }
            if (path[0] === 'account') {
                if (['sso', 'sso-complete'].includes(path[1])) {
                    // The SSO front channel: the browser is redirected to the provider and back here.
                    if (method !== 'GET' || headerKey || headerLogin)
                        fail(
                            'Unauthorized',
                            'Registered sign-in client required',
                        )
                    if (Object.keys(raw).some((k) => k !== 'handoffId'))
                        fail('Unprocessable', 'Unsupported sign-in field')
                    const action = path[1] === 'sso' ? 'start' : 'complete'
                    if (
                        action === 'complete' &&
                        !ec.user.userId &&
                        ec.web.sessionAttributes.moquiPreAuthcUsername
                    ) {
                        response.sendRedirect(
                            '/Login?returnTo=' +
                                encodeURIComponent(
                                    request.requestURI +
                                        '?handoffId=' +
                                        encodeURIComponent(raw.handoffId),
                                ),
                        )
                        return
                    }
                    const result = ec.service
                        .sync()
                        .throwOnError(true)
                        .name(
                            'org.moqui.public.AccountServices.' +
                                action +
                                '#Sso',
                        )
                        .parameters({
                            input: { ...raw, siteId, clientId, clientSecret },
                        })
                        .call().result
                    if (result.redirectUrl)
                        response.sendRedirect(result.redirectUrl)
                    return
                }
                // own names only: a name of Object.prototype (`constructor`) is no action (SEC-PSA-13)
                if (Object.hasOwn(authority.SSO_ACTIONS, path[1])) {
                    if (method !== 'POST' || !registeredClient)
                        fail(
                            'Unauthorized',
                            'Registered sign-in client required',
                        )
                } else if (
                    method !== 'POST' ||
                    !Object.hasOwn(authority.ACCOUNT_ACTIONS, path[1])
                ) {
                    fail('NotFound', 'Resource not found')
                }
                respond(
                    response,
                    authority.handle({
                        ...call,
                        operation: 'account.' + path[1],
                        input: raw,
                    }),
                )
                return
            }
            for (const [verb, pattern, op] of routes) {
                const expected = pattern.split('/')
                if (verb !== method || expected.length !== path.length) continue
                const ids = {}
                let matches = true
                for (let i = 0; i < expected.length; i++) {
                    if (expected[i].startsWith('{'))
                        try {
                            ids[expected[i].slice(1, -1)] = decodeURIComponent(
                                path[i],
                            )
                        } catch (e) {
                            fail('NotFound', 'Resource not found')
                        }
                    else if (expected[i] !== path[i]) matches = false
                }
                if (!matches) continue
                respond(
                    response,
                    authority.handle({
                        ...call,
                        operation: op,
                        input: { ...raw, ...ids },
                        file: ec.web.multiPartParameters.file,
                    }),
                )
                return
            }
            fail('NotFound', 'Resource not found')
        } catch (error) {
            // refused before an operation ran: the log line names the site and the client asked for
            const siteId = String(request.requestURI || '').split('/').filter(Boolean)[5]
            respond(response, { error: authority.envelope(error, { siteId, clientId: request.getHeader('x-pass-client') }) })
        } finally {
            if (borrowed && !reading && !accountAction && ec.user.userId) endBorrowed()
            if (borrowed) ec.user.logoutLocal()
        }
    },
})
