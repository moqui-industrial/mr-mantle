/* The PASS authority's operations after the transport's own checks (mr-moqui plans/archive/Edge-Node.md §5.5): one function
   for the REST servlet (PassApi.js) and the host's PassAuthority gRPC service (PassAuthorityServices.handle#Call).
   Restricted public API: no generic service or entity dispatch. CC0 plus patent grant. */
const routes = ec.resource.script('component://mr-mantle/script/PassRoutes.js')
// Smithy's operations are in their own file (mr-pass plan/design-smithy.md §4.1); a name is in one of the two
const schema = {
    ...ec.resource.script(
        'component://mr-mantle/service/mantle/forum/ForumSchema.js',
    ),
    ...ec.resource.script(
        'component://mr-mantle/service/mantle/smithy/SmithySchema.js',
    ),
}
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
/* The operations an installed app's login key may call (mr-moqui plans/archive/design-dev-aide.md §21.4 to §21.8: the Dev AIDE
   connected to a group server by the app sign-in, /sso/appToken): its merge requests, fork, agreement, review threads
   (getMergeRequestChanges answers them) and reviews, pipeline runs and their re-runs, and issues. A request whose user
   came by any other login key (an access token, a session's key, a scoped key) calls no PASS operation (mr-pass
   plan/design-smithy.md §5.5); the key's account has its normal rights, and a write is idempotent by its operationId as
   a page's is. */
const APP_KEY_OPERATIONS = [
    'findMergeRequests',
    'getMergeRequest',
    'createMergeRequest',
    'forkRepository',
    'getAgreement',
    'getMergeRequestChanges',
    'createReviewComment',
    'resolveReviewThread',
    // §21.4 a review (approve, comment, request changes); merging stays on the server's page
    'submitReview',
    // §21.5 the checks: runs and their jobs read, a run re-run and a job retried by who may
    'findPipelineRuns',
    'getPipelineRun',
    'getJobRun',
    'getJobLog',
    'rerunPipelineRun',
    'retryJobRun',
    // §21.6 the repository's issues: listed, read, and filed by Quick create
    'findIssues',
    'getIssue',
    'createIssue',
]
/* Reads only a registered frontend makes over its authority connection, never a browser (Shop P2: a theme release's
   manifest and files, which a remote frontend verifies and renders). */
const CLIENT_READS = [
    'getShopThemeRelease',
    'getShopThemeFiles',
    // Shop F55: a release's binary asset by digest (a download)
    'getShopThemeAsset',
]
/* Operations answered as a file (download: the result's location stays here, the transport streams it). */
const DOWNLOADS = [
    'getAttachment',
    'getExport',
    'getCaseFile',
    'getReturnLabel',
    // Shop P4 (F61): a public product image
    'getShopProductImage',
    // Shop P6: a granted download, streamed with its range
    'getShopDownload',
    // Commerce P9: an approved review's image
    'getShopReviewImage',
    // Shop F55: a theme release's binary asset by digest, inline and immutable
    'getShopThemeAsset',
    // Smithy (mr-pass plan/design-smithy.md §15.2): a tree as a zip or tar.gz, a file the framework wrote
    'downloadArchive',
    // IronStone Sales P13: an issued quote's PDF
    'getSalesQuoteDocument',
    // IronStone Sales P17: an order's confirmation as placed
    'getSalesOrderDocument',
    // Smithy DG5 (§15.6): a run's artifact or report
    'downloadArtifact',
    // Smithy DG7 (§15.8): a release's file
    'downloadReleaseAsset',
]
/* The type a file is answered with (SEC-PSF-08): its own when inert (an image, a font, audio or video, a PDF, plain text
   or CSV, an archive), else application/octet-stream, so no file a visitor uploaded or pushed (a release file named x.js)
   is a script or a style sheet for the frontend's origin. PASS's Facade.js keeps the same list for local mode. */
const INERT_TYPES =
    /^(?:image\/(?:png|jpeg|gif|webp|avif|svg\+xml)|font\/(?:woff2?|ttf|otf)|(?:audio|video)\/[a-z0-9.+-]+|application\/(?:pdf|zip|gzip|x-gzip|x-tar|octet-stream)|text\/(?:plain|csv))$/
function servedType(type) {
    const base = String(type || '').split(';')[0].trim().toLowerCase()
    return INERT_TYPES.test(base) ? String(type) : 'application/octet-stream'
}
/* The Cache-Control a download may name in place of no-store, each an exact value: a public product image of the current
   generation (Shop P8, F75) for any, a theme asset by digest (Shop F55) only for its own operation. The framework's
   transports pass only these (pass_authority.rs download_cache_control). */
const DOWNLOAD_CACHE = {
    'public, max-age=60': null,
    'public, max-age=31536000, immutable': 'getShopThemeAsset',
}
const downloadCache = (operation, value) =>
    typeof value === 'string' &&
    Object.hasOwn(DOWNLOAD_CACHE, value) &&
    (DOWNLOAD_CACHE[value] == null || DOWNLOAD_CACHE[value] === operation)
/* account.<action>: the framework's account service verb of each. */
const ACCOUNT_ACTIONS = {
    session: 'start',
    challenge: 'complete',
    code: 'send',
    registration: 'begin',
    verification: 'verify',
    recovery: 'request',
    logout: 'end',
    security: 'manage',
    factorrecovery: 'manage',
}
/* The input of manage#FactorRecovery for a visitor's: the site, and the address of its own page for the mails to link to,
   are the authority's to say, over whatever the visitor sent. */
const factorRecoveryInput = (raw, siteId) => ({
    ...raw,
    siteId,
    pageUrl: ec.resource
        .script('component://mr-mantle/service/mantle/public/PublicApps.js')
        .pageUrl(siteId, 'account', '/FactorRecovery'),
    issuer:
        ec.entity.find('mantle.public.PublicSite').condition('siteId', siteId).disableAuthz().one()?.name || null,
})
const ACCOUNT_FIELDS = [
    'username',
    'password',
    'code',
    'factorId',
    'emailAddress',
    'token',
    'action',
    'oldPassword',
    'newPassword',
    'newPasswordVerify',
    'endCredentials',
    'visitId',
    'invitationToken',
]
/* The SSO back channel; its front channel (sso, sso-complete) is browser redirects, which only the servlet serves. */
const SSO_ACTIONS = { 'sso-prepare': 'prepare', 'sso-exchange': 'exchange' }
const SSO_FIELDS = ['handoffId', 'authFlowId', 'state', 'code', 'verifier']
const STATUS = {
    AuthenticationRequired: 401,
    Unauthorized: 403,
    NotFound: 404,
    Conflict: 409,
    Unprocessable: 422,
    Tarpit: 429,
    MethodNotAllowed: 405,
}
const MESSAGES = {
    401: 'Sign in to continue',
    403: 'Action is not permitted',
    404: 'Resource not found',
    409: 'State changed; reload and compare',
    422: 'Invalid request fields',
    429: 'Too many requests',
}
/* The reasons a refusal may name to a frontend (design-shop §7.3; impl-shop P1, F4): a service's message starts with its
   code, Mantle's "CODE: text" (EntityLib's denied) or "CODE[field]: text" for a field's; the envelope answers the code's
   camelCase form when it is listed here, and nothing else of an unlisted one. */
const REASONS = [
    'notAvailable',
    'signInRequired',
    'accessDenied',
    'staleRevision',
    'reviewRequired',
    'quoteExpired',
    'paymentDeclined',
    'rateLimited',
    'providerUnavailable',
    // a change of a site's or a category's rights asks a recent sign-in (Forum.js reauthenticate)
    'reauthRequired',
    // Shop P1: the operator's mount refusals
    'mountTaken',
    'rootNotAllowed',
    'targetInvalid',
    // Shop P4: the cart's refusals
    'itemUnavailable',
    'promoCodeInvalid',
    'checkoutPending',
    'valueInvalid',
    // Smithy (mr-pass plan/design-smithy.md §4.1)
    'addressUnconfirmed',
    'nameTaken',
    'nameInvalid',
    'quotaExceeded',
    'limitReached',
    'repositoryArchived',
    'agreementUnsigned',
    'checksRequired',
    'squashFoldsSignature',
    'fileChanged',
    'notEditable',
    'policyRefused',
    'notBuilt',
    // Smithy DG2: a credential change by an account with no password to give again needs a fresh sign-in
    'recentSignInRequired',
    // IronStone Sales P13: a quote above the seller's threshold is accepted signed in; a quote answered already
    'acceptanceSignInRequired',
    'responseRecorded',
    // Smithy DG6: a repository a moderator hid is not forked (design-smithy §12.3)
    'repositoryHidden',
    // Smithy DG8: the GitHub import (design-smithy §15.9)
    'sourceRefused',
    'importActive',
    'numbersTaken',
    // Smithy F6: a push mirror's new address, username or host key without its secret again
    'secretRequired',
    // Smithy: a deployment's lease is opened by an approver of its environment's vault
    'vaultApproverRequired',
]
const CODED = /^([A-Z][A-Z0-9_]+|[a-z][a-zA-Z0-9]+)(?:\[([A-Za-z][A-Za-z0-9_.]{0,63})\])?: ([^]*)$/
/* Text a framework failure carries rather than a refusal a service wrote: a database or script error, a qualified entity or
   service name, a location. A nested call's failure reaches the message facade, and so an Unprocessable, with such text;
   the envelope keeps its fixed message for it, and the log has the detail. */
const INTERNAL =
    /:\/\/|\w#\w|\b(?:sql|database|constraint|exception|TypeError|ReferenceError|SyntaxError|RangeError|InternalError)\b|is not a function|is not defined|cannot read propert/i
const QUALIFIED = /\b[a-z][a-z0-9]*(?:\.[a-z][a-z0-9]*)+\.[A-Z]\w*/
const internal = (text) => INTERNAL.test(text) || QUALIFIED.test(text)
const camel = (code) =>
    /^[A-Z]/.test(code)
        ? code.toLowerCase().replace(/_([a-z0-9])/g, (_, c) => c.toUpperCase())
        : code
/* A refusal's first line as {reason, field, text}: the listed reason its code names (else null) and its text without the
   code. */
function refusal(message) {
    // a refusal that crossed service calls reads "Error: Error: CODE: text"
    const line = String(message || '')
        .split('\n')[0]
        .replace(/^(?:Error: )+/, '')
    const m = CODED.exec(line)
    if (!m) return { reason: null, field: null, text: line }
    const reason = REASONS.includes(camel(m[1])) ? camel(m[1]) : null
    // an unlisted lower-case word is the text's own, not a code
    if (!reason && /^[a-z]/.test(m[1])) return { reason: null, field: null, text: line }
    return { reason, field: reason ? m[2] || null : null, text: m[3] }
}
const fail = (kind, message) => {
    const e = new Error(message)
    e.moquiErrorKind = kind
    throw e
}
const account = () =>
    ec.resource.script(
        'component://framework/service/org/moqui/public/Account.js',
    )
function asSystem(work) {
    const was = ec.artifactExecution.disableAuthz()
    try {
        return work()
    } finally {
        if (!was) ec.artifactExecution.enableAuthz()
    }
}
/* The kind of login key the request's header login used, as the framework tells it (ec.user.loginKeyKind): device (an
   installed app's: a UserLoginKey with a deviceName, as /sso/appToken and a REST login with deviceName make it), token
   (an access token: a description) or session (getLoginKey's); null for any other login, and when the request names no
   key. A scoped key (create#UserScopedKey's) never reaches here: only its one service's login takes it. */
function keyKind(key) {
    if (!key || !ec.user.userId) return null
    return ec.user.loginKeyKind || null
}
const callService = (name, input) =>
    ec.service.sync().throwOnError(true).name(name).parameters({ input }).call()
        .result
/* The log line of a failure: which request, whose (the account's id, or a visitor), at which site, for which operation and
   from which registered client, and why. A name the caller sent is cut to a plain word. */
const word = (value) =>
    String(value || '-')
        .replace(/[^\w.-]/g, '_')
        .slice(0, 64)
function failureLine(correlationId, kind, error, p) {
    return (
        `PASS request ${correlationId} failed (${kind}) user ${ec.user.userId || 'visitor'} site ${word(p?.siteId)}` +
        ` operation ${word(p?.operation)} client ${word(p?.clientId)}: ` +
        String(error?.message || 'Request failed').split('\n')[0]
    )
}
/* The error envelope of a failure, logged under a correlation id; the detail stays in the log. p: the request, as handle
   takes it. */
function envelope(error, p) {
    // a refusal with no kind of its own (EntityLib.denied()'s moquiRefusal, mr-moqui MD5-5) is a Conflict, not Unavailable
    const kind = error?.moquiErrorKind || (error?.moquiRefusal ? 'Conflict' : 'Unavailable')
    const status = STATUS[kind] || 503
    const correlationId = ec.user.randomString(24)
    ec.logger.warn(failureLine(correlationId, kind, error, p))
    ec.message.clearErrors()
    // the refusal's reason, and for a request's own fault (Unprocessable, Conflict) its text, as a local page shows them
    // (F4, Purchasing F170); any other kind keeps its fixed message
    const { reason, field, text } = refusal(error?.message)
    const own =
        (kind === 'Unprocessable' || kind === 'Conflict') &&
        text &&
        !internal(text)
    return {
        code: kind,
        reason,
        message: own
            ? text.slice(0, 300)
            : MESSAGES[status] || 'Authority temporarily unavailable',
        fieldErrors:
            field && own ? [{ field, reason, message: text.slice(0, 300) }] : [],
        correlationId,
        status,
    }
}
/* One operation. p: {operation, siteId, input, delegation (the bearer credential), clientId, clientSecret,
   clientVerified (the transport authenticated the client: the gRPC listener's secret or the edge link), visitorAddress
   (rate limits only), file (an upload), sessionChecked (the servlet checked the browser session's CSRF token, or the
   request came with a login key), headerKey (the login key of the request's api_key or login_key header), headerLogin
   (the session's user came by such a header)}.
   Answers {result} (with download: {location, contentType, filename, disposition} for a file, or sent: true when the
   operation sent the file as the response itself) or {error}. */
function handle(p) {
    // what the framework's Account.js reads of this call, set only here and only for its length: the requester's rate
    // limit key and whether its visitors share it, and the client the transport authenticated (never a flag in a
    // service's input); and when a delegated visitor signed in (passSignedInAt, RecentSignIn.js) and by which
    // delegation (passDelegationId, AccountHub.js)
    ec.user.context.remove('passRequester')
    ec.user.context.remove('passRequesterShared')
    ec.user.context.remove('passVerifiedClient')
    ec.user.context.remove('passSignedInAt')
    ec.user.context.remove('passDelegationId')
    try {
        return run(p || {})
    } catch (error) {
        return { error: envelope(error, p) }
    } finally {
        ec.user.context.remove('passRequester')
        ec.user.context.remove('passRequesterShared')
        ec.user.context.remove('passVerifiedClient')
        ec.user.context.remove('passSignedInAt')
        ec.user.context.remove('passDelegationId')
    }
}
function run(p) {
    const operation = String(p.operation || ''),
        siteId = String(p.siteId || ''),
        clientId = String(p.clientId || ''),
        input = { ...(p.input || {}) }
    if (!siteId) fail('NotFound', 'Resource not found')
    // A user who came by a login key calls only the installed app's operations, and only with a device's key: an access
    // token is for git and the framework's REST (design-smithy §5.5), and a session a key made carries no more
    if (
        (p.headerKey || p.headerLogin) &&
        (keyKind(p.headerKey) !== 'device' || !APP_KEY_OPERATIONS.includes(operation))
    )
        fail(
            'Unauthorized',
            "accessDenied: A login key calls only an installed app's operations, and an access token none; sign in to the site",
        )
    const registered =
        !!clientId &&
        account().clientRegistered(
            clientId,
            p.clientSecret || '',
            siteId,
            p.clientVerified === true,
        )
    // SEC-PSA-05: a registered client asks only of its own sites; for another its call is not answered as an anonymous one
    if (
        clientId &&
        !registered &&
        account().clientRegistered(clientId, p.clientSecret || '', null, p.clientVerified === true)
    )
        fail('NotFound', 'Resource not found')
    if (registered && p.clientVerified === true)
        ec.user.context.passVerifiedClient = clientId
    // A registered deployment names its browser's address, for the account rate limits only.
    if (registered && (p.visitorAddress || !ec.web?.request))
        ec.user.context.passRequester =
            'client:' +
            clientId +
            ':' +
            account().clientNetwork(String(p.visitorAddress || '').slice(0, 64))
    // one that names none has one requester for all of its visitors
    ec.user.context.passRequesterShared = registered && !p.visitorAddress
    let delegation = null
    if (p.delegation) {
        // A credential is only good from the deployment it was issued to.
        if (!registered)
            fail('AuthenticationRequired', 'Registered client required')
        delegation = asSystem(() =>
            account().authenticateDelegation(p.delegation, clientId, siteId),
        )
        // when this visitor signed in (the delegation's issue), for a check of a recent sign-in (RecentSignIn.js,
        // SEC-PFS-63): the account's login history is anyone's sign-in, not this session's
        if (delegation.createdDate)
            ec.user.context.passSignedInAt = ec.user.timestampMillis(delegation.createdDate)
        ec.user.context.passDelegationId = delegation.delegatedSessionId
    }
    const action = operation.startsWith('account.') ? operation.slice(8) : null
    const route =
        action == null ? routes.find(([, , op]) => op === operation) : null
    // A write needs the visitor's session: the servlet's CSRF check, a delegation, or a write a registered deployment
    // makes with none (an account action, an opt-out, a bearer link's token).
    if (!p.sessionChecked) {
        const write = action != null || (route && route[0] !== 'GET')
        if (
            write &&
            !(action != null && registered) &&
            operation !== 'applyOptOut' &&
            !(registered && TOKEN_WRITES.includes(operation)) &&
            !delegation
        )
            fail('Unauthorized', 'Invalid session token')
    }
    if (action != null)
        return accountAction(action, p, input, siteId, registered, delegation)
    if (!route || !schema[operation]) fail('NotFound', 'Resource not found')
    if (CLIENT_READS.includes(operation) && !registered)
        fail('NotFound', 'Resource not found')
    const def = schema[operation]
    // the file comes as p.file: the servlet's multipart part, or the gRPC upload
    if (def.fields.includes('file')) delete input.file
    if (input.siteId != null && input.siteId !== '' && input.siteId !== siteId)
        fail('Unprocessable', 'Unsupported request field: siteId')
    const full = { ...input, siteId }
    const unsupported = Object.keys(full).filter((k) => !def.fields.includes(k))
    if (unsupported.length)
        fail(
            'Unprocessable',
            'Unsupported request field: ' + unsupported.join(',').slice(0, 120),
        )
    if (def.fields.includes('file')) full.file = p.file
    const result = callService(def.service, full)
    // a file the transport streams: a forum attachment, an export, and the Support app's case file and return label (P15)
    if (DOWNLOADS.includes(operation)) {
        const file = result.attachment || result.export || result.file
        // the file's place stays here; the transport streams it
        const { location, contentBytes, range, sent, ...shown } = result
        // Smithy DG5: a run's artifact the engine sent as this request's response (send#RunArtifact): nothing to stream
        if (sent === true) return { result: shown, sent: true }
        return {
            result: shown,
            download: {
                location,
                contentBytes,
                contentType: servedType(file.mimeType),
                filename: String(file.filename),
                disposition:
                    file.variant === 'thumbnail' || file.inline === true
                        ? 'inline'
                        : 'attachment',
                // Shop P6: a ranged file's size and the range asked
                ...(file.ranged ? { size: file.size, range: range || null } : {}),
                // Shop P8 (F75): a public product image of the current generation may be kept by a shared cache, and a
                // theme asset by digest (F55) kept for good
                ...(downloadCache(operation, file.cacheControl) ? { cacheControl: file.cacheControl } : {}),
            },
        }
    }
    return { result }
}
function accountAction(action, p, raw, siteId, registered, delegation) {
    // own names only: a name of Object.prototype (`constructor`) is no action (SEC-PSA-13)
    if (Object.hasOwn(SSO_ACTIONS, action)) {
        if (!registered)
            fail('Unauthorized', 'Registered sign-in client required')
        if (Object.keys(raw).some((k) => !SSO_FIELDS.includes(k)))
            fail('Unprocessable', 'Unsupported sign-in field')
        return {
            result: callService(
                'org.moqui.public.AccountServices.' +
                    SSO_ACTIONS[action] +
                    '#Sso',
                {
                    ...raw,
                    siteId,
                    clientId: p.clientId,
                    clientSecret: p.clientSecret,
                },
            ),
        }
    }
    if (!Object.hasOwn(ACCOUNT_ACTIONS, action)) fail('NotFound', 'Resource not found')
    if (Object.keys(raw).some((k) => !ACCOUNT_FIELDS.includes(k)))
        fail('Unprocessable', 'Unsupported account field')
    return asSystem(() => {
        if (action === 'registration') {
            const s = ec.entity
                .find('mantle.public.PublicSite')
                .condition('siteId', siteId)
                .one()
            if (!s || s.statusId !== 'PsiPublished')
                fail('Unauthorized', 'Registration is closed')
            if (s.registrationModeEnumId !== 'PrmOpen') {
                if (s.registrationModeEnumId !== 'PrmInvitation' || !raw.invitationToken)
                    fail('Unauthorized', 'Registration is closed')
                callService('mantle.public.SiteServices.inspect#Invitation', {
                    siteId,
                    token: raw.invitationToken,
                    emailAddress: raw.emailAddress,
                })
            }
        }
        if (action === 'logout' && delegation) {
            delegation.set('revokedDate', ec.user.nowTimestamp)
            delegation.update()
        }
        const noun = ['registration', 'verification'].includes(action)
            ? 'Registration'
            : action === 'recovery'
              ? 'Recovery'
              : action === 'security'
                ? 'Account'
                : action === 'factorrecovery'
                  ? 'FactorRecovery'
                  : action === 'code'
                    ? 'SessionCode'
                    : 'Session'
        let result = callService(
            'org.moqui.public.AccountServices.' +
                ACCOUNT_ACTIONS[action] +
                '#' +
                noun,
            action === 'factorrecovery' ? factorRecoveryInput(raw, siteId) : raw,
        )
        if (result.authenticated && p.clientId)
            result = {
                ...result,
                ...callService(
                    'org.moqui.public.AccountServices.issue#Delegation',
                    {
                        siteId,
                        clientId: p.clientId,
                        clientSecret: p.clientSecret || '',
                    },
                ),
            }
        return { result }
    })
}
;({
    handle,
    envelope,
    refusal,
    internal,
    REASONS,
    ACCOUNT_ACTIONS,
    factorRecoveryInput,
    SSO_ACTIONS,
    // Shop P4: the list PassApi.js and PASS's Transport.js keep equal
    TOKEN_WRITES,
    // the Dev AIDE's operations by an installed app's key, and the kind of a key
    APP_KEY_OPERATIONS,
    keyKind,
    // Shop F55: the Cache-Control a download may name, as the framework's transports keep it
    downloadCache,
    servedType,
})
