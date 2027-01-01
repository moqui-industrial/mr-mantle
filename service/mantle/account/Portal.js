// Accounting's customer and supplier pages, the PASS Billing and Supplier apps (impl-accounting P18): what a public page
// may read and do with an invoice or a purchase order. Every operation first finds the organization the page serves (the
// app mount's target on a published site) and checks the capability or the signed-in contact (ExternalAccess.check);
// it answers allow-listed projections, never Party, internal notes, costs or other parties' records. A refusal a page
// shows is a PASS error kind (NotFound, Unprocessable, Conflict, Unavailable, AuthenticationRequired).
// hemp: mr-mantle:process/PayInvoiceOnline
const lib = ec.resource.script("component://mr-mantle/service/mantle/account/InvoiceWorkflowLib.js")
const access = ec.resource.script("component://mr-mantle/service/mantle/party/ExternalAccess.js")
const apps = ec.resource.script("component://mr-mantle/service/mantle/public/PublicApps.js")
const {find, one, rows, call} = lib
const I = lib.invoiceEntity,
    P = "mantle.account.payment.Payment",
    R = "mantle.account.method.PaymentGatewayResponse",
    SUB = "mantle.account.invoice.SupplierBillSubmission"
const issued = ec.resource.script("component://mr-mantle/service/mantle/ledger/InvoiceBalances.js").issuedStatuses
const fail = (kind, message) => {
    const error = new Error(message)
    error.moquiErrorKind = kind
    throw error
}
const unavailable = () => fail("NotFound", "This page is not available")
const text = value => (value == null ? null : String(value))
// a document's day in its organization's zone, the same for every visitor
const day = (value, organizationPartyId) => (value == null ? null : lib.entityLib.bookDay(null, value, organizationPartyId))
const money = (value, currencyUomId) => lib.entityLib.money(value, currencyUomId)
const moneyText = (value, currencyUomId) => ec.l10n.formatCurrency(money(value, currencyUomId), currencyUomId)
const name = partyId => {
    const org = partyId && one("mantle.party.Organization", {partyId})
    if (org) return org.organizationName || partyId
    const person = partyId && one("mantle.party.Person", {partyId})
    return person ? [person.firstName, person.lastName].filter(Boolean).join(" ") : ""
}
// The organization an app of a published site serves.
function served(siteId, app) {
    const site = siteId && one("mantle.public.PublicSite", {siteId})
    if (!site || site.statusId !== "PsiPublished") unavailable()
    const mount = apps.mount(siteId, app)
    if (!mount?.targetId) unavailable()
    return mount.targetId
}
// A Billing or bill upload post counts against its requester first (SEC-PSS-26), as Supplier's and Support's posts do: a
// payment start calls the gateway, a bill makes an incoming invoice and its file, a shared link a capability.
const POST_LIMIT = 60
const throttle = () => access.throttle("billing-post", POST_LIMIT, "Too many attempts. Wait a few minutes and try again.")
function operationId(p) {
    const value = String(p.operationId || "")
    if (!/^[A-Za-z0-9_-]{8,40}$/.test(value)) fail("Unprocessable", "Reload the page and try again")
    return value
}

// ---- Billing: an invoice and its payment ----

function invoiceView(invoiceId, organizationPartyId = null) {
    const invoice = one(I, {invoiceId})
    const org = organizationPartyId || lib.entityLib.internalOrganizationOf(invoice)
    const totals = lib.totals(invoice),
        currency = invoice.currencyUomId
    const lines = rows("mantle.account.invoice.InvoiceItem", {invoiceId})
        .sort((a, b) => String(a.invoiceItemSeqId).localeCompare(String(b.invoiceItemSeqId)))
        .map(line => ({
            description: line.description || "",
            quantity: text(line.quantity ?? 1),
            amountText: moneyText(line.amount ?? 0, currency),
            totalText: moneyText(lib.lineTotal(line, currency), currency)
        }))
    const paid = totals.invoiceTotal.subtract(totals.unpaidTotal)
    return {
        invoiceId,
        fromName: name(invoice.fromPartyId),
        toName: name(invoice.toPartyId),
        invoiceDateText: day(invoice.invoiceDate, org),
        dueDateText: invoice.dueDate == null ? null : lib.entityLib.calendarDateText(invoice.dueDate),
        currencyUomId: currency,
        statusText: totals.unpaidTotal.compare(0) <= 0 ? "Paid" : "Open",
        lines,
        totalText: moneyText(totals.invoiceTotal, currency),
        paidText: moneyText(paid, currency),
        dueText: moneyText(totals.unpaidTotal, currency),
        due: text(money(totals.unpaidTotal, currency))
    }
}
// The organization's invoice payment gateway, when it has one bound and enabled.
function payGateway(organizationPartyId) {
    const gatewayId = lib.policy.accountingPolicy(organizationPartyId).invoicePayGatewayConfigId
    if (!gatewayId) return null
    const binding = rows("mantle.account.method.PaymentGatewayOrganization", {
        organizationPartyId,
        paymentGatewayConfigId: gatewayId
    }).find(row => row.disabled !== "Y" && lib.entityLib.active(row))
    return binding ? gatewayId : null
}
// The payments started from these pages (PortalPaymentAttempt), newest first: never one made in Accounting for the
// same invoice, which a pay link's holder must not see, refresh or capture.
const ATT = "mantle.account.payment.PortalPaymentAttempt"
// An invoice attempt: Billing's purpose, or empty for one made before attempts had purposes (Shop P5, X9).
const invoiceAttempt = row => !row.purposeEnumId || row.purposeEnumId === "PapInvoice"
function attempts(invoiceId) {
    return rows(ATT, {invoiceId})
        .filter(invoiceAttempt)
        .sort((a, b) => lib.ms(b.createdDate) - lib.ms(a.createdDate))
        .map(row => one(P, {paymentId: row.paymentId}))
        .filter(Boolean)
}
// Whether an attempt is not over: one whose capture was declined is not until its approval is released.
const pending = row => ["PmntPromised", "PmntAuthorized"].includes(row.statusId) || stands(row)
const stands = row => row.statusId === "PmntDeclined" && !!gatewaySends().standing(row)
// The outcome of an attempt whose invoice was paid another way before its card was charged.
const NOT_NEEDED = "notNeeded"
// The outcome of an attempt the gateway has nothing of.
const FAILED = "failed"
const gatewaySends = () => ec.resource.script("component://mr-mantle/service/mantle/account/GatewaySends.js")
const paymentAttempts = () => ec.resource.script("component://mr-mantle/service/mantle/account/PaymentAttempts.js")
// The gateway's page the payer pays on, or null.
const redirectOf = paymentId =>
    Array.from(
        find(R, {paymentId}).condition("redirectUrl", "is-not-null", null).orderBy("-transactionDate").limit(1).list()
    )[0]?.redirectUrl || null
// Whether its gateway may have something of a pending payment: it is authorized, has a reference, or its last answer was
// lost or left it undecided (held for review, its page open). It may still be approved there, so only the gateway's own
// answer ends it.
const atGateway = payment =>
    payment.statusId === "PmntAuthorized" ||
    !!payment.paymentRefNum ||
    gatewaySends().unrecorded(payment.paymentId) ||
    !!gatewaySends().undecided(payment)
function attemptView(payment, organizationPartyId = null) {
    const state = ["PmntDelivered", "PmntConfirmed"].includes(payment.statusId)
        ? "paid"
        : pending(payment)
          ? "pending"
          : payment.statusId === "PmntDeclined" && one(ATT, {paymentId: payment.paymentId})?.outcome !== FAILED
            ? "declined"
            : one(ATT, {paymentId: payment.paymentId})?.outcome === NOT_NEEDED
              ? NOT_NEEDED
              : "failed"
    const redirectUrl = state === "pending" ? redirectOf(payment.paymentId) : null
    return {
        attemptId: payment.paymentId,
        state,
        amountText: moneyText(payment.amount, payment.amountUomId),
        dateText: day(payment.effectiveDate, organizationPartyId || lib.entityLib.internalOrganizationOf(payment)),
        reference: state === "paid" ? payment.paymentRefNum || payment.paymentId : null,
        redirectUrl: redirectUrl && /^(https:\/\/|\/(?!\/))/.test(redirectUrl) ? redirectUrl : null,
        nextAction: state === "pending" ? (redirectUrl ? "continue" : "wait") : ["paid", NOT_NEEDED].includes(state) ? "none" : "retry"
    }
}
function checkInvoice(p, recordId = p.invoiceId) {
    const organizationPartyId = served(p.siteId, "billing")
    return access.check({token: p.token, scope: "InvoicePay", recordType: "Invoice", recordId, organizationPartyId})
}
// The gateway calls for one checked portal payment run with it named to the posting guard (PostingGuard.PORTAL_PAYMENT),
// which lets that payment's own posting through the user's organization check, as no user of the organization makes it.
const PORTAL_PAYMENT = ec.resource.script("component://mr-mantle/service/mantle/ledger/PostingGuard.js").PORTAL_PAYMENT
function asPortalPayment(paymentId, work) {
    const shared = ec.context.sharedMap,
        before = shared[PORTAL_PAYMENT]
    shared[PORTAL_PAYMENT] = paymentId
    try {
        return work()
    } finally {
        if (before == null) delete shared[PORTAL_PAYMENT]
        else shared[PORTAL_PAYMENT] = before
    }
}
// How long an attempt its gateway has nothing of may wait (it may still be being sent).
const STARTING_MS = 5 * 60000
// Whether a pending attempt has failed without asking the gateway, which has nothing of it after its start-up grace. No age
// ends one the gateway may have: approved there later, its customer would have paid twice.
function failedWithoutAnswer(payment, attempt) {
    const age = lib.ms(ec.user.nowTimestamp) - (lib.ms(attempt?.createdDate) ?? 0)
    return age > STARTING_MS && !atGateway(payment)
}
// Record when an attempt stopped being pending, which bounds how long its return reference reads it.
function settle(paymentId) {
    const payment = one(P, {paymentId}),
        attempt = one(ATT, {paymentId})
    if (attempt && !attempt.settledDate && !pending(payment))
        call("update#" + ATT, {paymentId, settledDate: ec.user.nowTimestamp})
    return payment
}
// End an attempt the gateway has nothing of. One that a person recorded as not done, and its gateway may still approve, can take
// that approval: it is declined, not cancelled.
function end(paymentId) {
    const asked = gatewaySends().notDone({paymentId}).length > 0
    if (asked) call("update#" + ATT, {paymentId, outcome: FAILED})
    call("update#" + P, {paymentId, statusId: asked ? "PmntDeclined" : "PmntCancelled"})
}
// Whether the payment's invoice still owes all of it.
function owed(payment) {
    const invoice = one(I, {invoiceId: payment.forInvoiceId})
    return issued.includes(invoice.statusId) && lib.totals(invoice).unpaidTotal.compare(payment.amount) >= 0
}
// Finish an authorized portal payment: capture it, or release it when its invoice does not owe all of it any more. One whose
// capture is declined is released too, so that its customer can pay another way with nothing held. Whether the gateway refused
// it.
function finish(paymentId, again = false) {
    // its gateway took money that is not recorded: Accounting settles that, and a release could give it back
    if (gatewaySends().takenThere(one(P, {paymentId}))) return true
    const needed = owed(one(P, {paymentId}))
    if (!needed) call("update#" + ATT, {paymentId, outcome: NOT_NEEDED})
    const refused = operate(paymentId, needed ? "capture" : "release", again)
    return stands(one(P, {paymentId})) ? giveBack(paymentId, again) : refused
}
const refusedAnswer = answer => answer?.resultUnknown !== "Y" && (answer?.resultError === "Y" || answer?.resultDeclined === "Y")
const refusedOf = (paymentId, paymentOperationEnumId) => rows(R, {paymentId, paymentOperationEnumId}).filter(refusedAnswer).length
// Release the approval a declined capture left. Whether it may still stand.
function giveBack(paymentId, again) {
    if (refusedOf(paymentId, "PgoRelease") && !again) return true
    return !!gatewaySends().useStanding(one(P, {paymentId}), {release: true})?.reasonCode
}
// Capture or release the payment. What the gateway refused before is sent again, under a key of its own, only when the caller
// says so (again: the job, which waits longer each time); one whose answer is not known keeps its key and is looked up. Whether
// it refused.
function operate(paymentId, operation, again) {
    const paymentOperationEnumId = {capture: "PgoCapture", release: "PgoRelease"}[operation]
    const before = refusedOf(paymentId, paymentOperationEnumId)
    if (before && !again) return true
    const {paymentGatewayResponse} = call("mantle.account.PaymentServices." + operation + "#SinglePayment", {
        paymentId,
        operationKey: ["pay", operation, paymentId, before || null].filter(Boolean).join("-")
    })
    if (!refusedAnswer(paymentGatewayResponse)) return false
    ec.logger.error("The gateway refused to " + operation + " portal payment " + paymentId + ": " + paymentGatewayResponse.reasonMessage)
    return true
}
// Look the gateway up for a pending portal payment, in a transaction of its own, then capture or release an authorization under the
// payment's lock: the outcome is the gateway's, never what the payer's browser carries back. An attempt that failed without an
// answer is cancelled. {statusId, failed}: failed when the gateway refused that.
function refresh({paymentId, again}) {
    const before = one(P, {paymentId})
    const wasThere = pending(before) && atGateway(before)
    if (wasThere && !(stands(before) && !gatewaySends().unrecorded(paymentId)))
        asPortalPayment(paymentId, () => {
            try {
                lib.entityLib.probe("mantle.account.PaymentServices.get#SinglePaymentGatewayDetails", {paymentId})
            } catch (error) {
                ec.logger.warn("Invoice payment " + paymentId + " lookup failed: " + String(error.message).split("\n")[0])
            }
        })
    const payment = lockedToFinish(paymentId)
    let failed = false
    const settled = () => ({statusId: settle(paymentId).statusId, failed})
    if (!pending(payment)) return settled()
    if (failedWithoutAnswer(payment, one(ATT, {paymentId}))) {
        end(paymentId)
        return settled()
    }
    if (!atGateway(payment)) {
        // the gateway says it has nothing of it any more (it expired there)
        if (wasThere) end(paymentId)
        return settled()
    }
    asPortalPayment(paymentId, () => {
        if (stands(payment) && !gatewaySends().unrecorded(paymentId)) {
            failed = giveBack(paymentId, again)
            return
        }
        if (payment.statusId === "PmntAuthorized") failed = finish(paymentId, again)
    })
    // nor once an approval is given back
    const after = one(P, {paymentId})
    if (pending(after) && !atGateway(after)) end(paymentId)
    return settled()
}
// The payment with its row locked, after its organization (OrderLocks.js) unless it still waits for its payer.
function lockedToFinish(paymentId) {
    if (one(P, {paymentId}).statusId !== "PmntPromised") gatewaySends().organizationsFirst(paymentId, "capture")
    return find(P, {paymentId}).forUpdate(true).one()
}
// refresh for a page, in a transaction of its own: a payment whose gateway cannot be asked, or whose capture fails, stays as it
// is, and the page still shows it.
function asked(paymentId) {
    try {
        lib.entityLib.probe("mantle.account.PortalServices.refresh#PortalPayment", {input: {paymentId}})
    } catch (error) {
        ec.logger.error("Portal payment " + paymentId + " was not resolved: " + String(error.message).split("\n")[0])
    }
    return one(P, {paymentId})
}
// The invoice's attempt still pending after asking the gateway, or one that ended now as the invoice was paid another way, as a
// page shows it; or null.
function openAttempt(invoiceId, organizationPartyId) {
    for (const payment of attempts(invoiceId).filter(pending)) {
        const view = attemptView(asked(payment.paymentId), organizationPartyId)
        if (["pending", NOT_NEEDED].includes(view.state)) return view
    }
    return null
}
function getInvoice(p) {
    const checked = checkInvoice(p)
    const invoice = one(I, {invoiceId: checked.recordId})
    const gatewayId = payGateway(checked.organizationPartyId)
    const open = openAttempt(invoice.invoiceId, checked.organizationPartyId)
    const view = invoiceView(invoice.invoiceId, checked.organizationPartyId)
    return {
        invoice: view,
        attempt: open,
        capabilities: {canPay: !!gatewayId && toDecimal(view.due).compare(0) > 0, canShare: checked.via === "contact"}
    }
}
// The customers of the organization the signed-in account reads the invoices of: those it is a Billing contact of and (Shop P6,
// R-SHP-W06) its own party through the self relationship.
function billedParties(organizationPartyId) {
    const own = ec.user.userAccount?.partyId
    return access
        .contactParties(organizationPartyId, "billing")
        .concat(own && access.selfOf(own) ? [own] : [])
        .filter((partyId, index, all) => all.indexOf(partyId) === index)
}
// The issued invoices of the organization to these customers: the one filter of the list and of every count beside it.
const invoicesOf = (organizationPartyId, parties) =>
    find("mantle.account.invoice.InvoiceAndOrganization", {organizationPartyId, direction: "receivable"})
        .condition("fromPartyId", organizationPartyId)
        .condition("toPartyId", "in", parties)
        .condition("statusId", "in", issued)
// How many of them are still to be paid (invoiceView's Open).
const openInvoiceCount = (organizationPartyId, parties) =>
    Number(invoicesOf(organizationPartyId, parties).condition("unpaidTotal", "greater-than", 0).count())
const signInToInvoices = () => fail("AuthenticationRequired", "Sign in to see your invoices")
// The invoices of the customers the signed-in user is a Billing contact of, from the organization the site serves.
function findInvoices(p) {
    const organizationPartyId = served(p.siteId, "billing")
    if (!ec.user.userId) signInToInvoices()
    const parties = billedParties(organizationPartyId)
    if (!parties.length) return {invoiceList: []}
    const list = Array.from(
        invoicesOf(organizationPartyId, parties).orderBy("-invoiceDate").orderBy("invoiceId").limit(50).list()
    )
    return {
        invoiceList: list.map(row => {
            const view = invoiceView(row.invoiceId, organizationPartyId)
            return {
                invoiceId: row.invoiceId,
                toName: view.toName,
                invoiceDateText: view.invoiceDateText,
                dueDateText: view.dueDateText,
                totalText: view.totalText,
                dueText: view.dueText,
                statusText: view.statusText
            }
        })
    }
}
// A pay link to share: a Billing contact gets a new capability for an invoice of a customer it is a contact of. An
// internal user (send#Invoice) gets one with RECEIVABLE_EDIT in the invoice's organization, on its first published
// Billing site. A new link replaces the invoice's earlier ones.
function issueInvoiceAccess(p) {
    let siteId
    if (p.siteId) {
        throttle()
        if (checkInvoice(p).via !== "contact") unavailable()
        siteId = p.siteId
    } else {
        siteId = apps.sitesFor("billing", access.requireIssuer("Invoice", p.invoiceId).organizationPartyId)[0]
        if (!siteId) return {issued: false}
    }
    // a contact's link ends its own earlier links, the organization's its own: a contact never ends the emailed link
    const issuerKind = p.siteId ? "contact" : "organization"
    access.revokeActive("Invoice", p.invoiceId, "InvoicePay", issuerKind)
    const created = access.create({recordType: "Invoice", recordId: p.invoiceId, scopes: "InvoicePay", validDays: 120, issuerKind})
    const url = apps.pageUrl(siteId, "billing", "/InvoicePay?token=" + encodeURIComponent(created.token))
    return {issued: !!url, capabilityId: created.capabilityId, token: created.token, url, expiresAt: created.thruDate}
}
// The attempt to pay, in a transaction of its own under the invoice's lock, so the gateway is not called holding it: a
// retried request answers its attempt, an attempt still pending is resumed, else a promised card payment for what is
// due and its PortalPaymentAttempt, with the reference the gateway's return will carry (returnKey, shown once).
function beginPayment(p) {
    const invoice = find(I, {invoiceId: p.invoiceId}).forUpdate(true).one()
    const operation = lib.entityLib.operation(
        {operationKey: p.operationId}, "InvoicePayStart", p.organizationPartyId, {invoiceId: invoice.invoiceId}, false
    )
    if (operation.old) return Object.assign(lib.previous(operation), {alreadyApplied: true})
    // an attempt still pending is resumed; start#InvoicePayment asks its gateway after this transaction, not under the
    // invoice's lock. One that failed without an answer is cancelled here, which needs no gateway.
    for (const payment of attempts(invoice.invoiceId).filter(pending)) {
        if (!failedWithoutAnswer(payment, one(ATT, {paymentId: payment.paymentId})))
            return {attemptId: payment.paymentId, resumed: true}
        call("update#" + P, {paymentId: payment.paymentId, statusId: "PmntCancelled"})
        settle(payment.paymentId)
    }
    const due = lib.totals(invoice).unpaidTotal
    if (due.compare(0) <= 0) fail("Conflict", "Nothing is due on this invoice")
    lib.entityLib.beginPosting(operation)
    const paymentId = call("mantle.account.PaymentServices.create#Payment", {
        fromPartyId: invoice.toPartyId,
        toPartyId: invoice.fromPartyId,
        paymentTypeEnumId: "PtInvoicePayment",
        paymentInstrumentEnumId: "PiCreditCard",
        paymentGatewayConfigId: p.gatewayId,
        forInvoiceId: invoice.invoiceId,
        amount: money(due, invoice.currencyUomId),
        amountUomId: invoice.currencyUomId,
        statusId: "PmntPromised",
        effectiveDate: ec.user.nowTimestamp,
        comments: "Paid from the invoice's Billing page"
    }).paymentId
    const returnKey = ec.user.randomString(40)
    call("create#" + ATT, {
        paymentId,
        // Accounting's typed attempts (AC-02, X9; Shop P5): Billing's are invoice attempts
        purposeEnumId: "PapInvoice",
        invoiceId: invoice.invoiceId,
        siteId: p.siteId,
        externalAccessCapabilityId: p.capabilityId,
        contactPartyId: p.capabilityId ? null : ec.user.userAccount?.partyId,
        returnKeyHash: ec.user.singleUseCodeHash(returnKey),
        createdDate: ec.user.nowTimestamp
    })
    lib.complete(operation, P, paymentId, {attemptId: paymentId, resumed: false})
    return {attemptId: paymentId, resumed: false, returnKey}
}
function startInvoicePayment(p) {
    throttle()
    const checked = checkInvoice(p)
    const key = operationId(p)
    if (!(p.confirm === true || p.confirm === "true")) fail("Unprocessable", "Confirm the payment")
    const gatewayId = payGateway(checked.organizationPartyId)
    if (!gatewayId) fail("Unavailable", "Payment is not available for this invoice")
    const begun = ec.service
        .sync()
        .throwOnError(true)
        .name("mantle.account.PortalServices.begin#InvoicePayment")
        .parameters({
            input: {
                invoiceId: checked.recordId,
                organizationPartyId: checked.organizationPartyId,
                siteId: p.siteId,
                capabilityId: checked.capabilityId,
                gatewayId,
                operationId: key
            }
        })
        .requireNewTransaction(true)
        .call().result
    const paymentId = begun.attemptId
    if (!begun.returnKey)
        return {
            attempt: attemptView(asked(paymentId), checked.organizationPartyId),
            resumed: !!begun.resumed,
            alreadyApplied: !!begun.alreadyApplied
        }
    // a new attempt: the gateway, under the payment's lock only, in a transaction of its own; then its capture
    // the key as returnToken, a name the request log's secret rule leaves out (SEC-PSS-27)
    const returnUrl = apps.pageUrl(
        p.siteId,
        "billing",
        "/InvoicePay/return?attemptId=" + encodeURIComponent(paymentId) + "&returnToken=" + encodeURIComponent(begun.returnKey)
    )
    asPortalPayment(paymentId, () => {
        lib.entityLib.probe("mantle.account.PaymentServices.authorize#SinglePayment", {
            paymentId,
            operationKey: "pay-auth-" + paymentId,
            returnUrl
        })
        if (lockedToFinish(paymentId).statusId === "PmntAuthorized") finish(paymentId)
    })
    // pending with nothing of it at the gateway: failed, not left to be resumed
    const after = one(P, {paymentId})
    if (pending(after) && !atGateway(after))
        call("update#" + P, {paymentId, statusId: "PmntCancelled"})
    return {attempt: attemptView(settle(paymentId), checked.organizationPartyId), resumed: false}
}
// An attempt's outcome, for its invoice's link or contact: the attempt and its invoice. For the reference its gateway return
// carries (returnToken, or returnKey from a frontend before SEC-PSS-27: the authority's REST takes it as a query parameter,
// which its request log keeps unless the name says token), only the attempt's state (attemptView's), on
// the site it was started from: no amount, reference, payment page or invoice (SEC-PSS-27), which need the link or a sign-in.
const RETURN_READ_MS = 86400000
function getPaymentResult(p) {
    const row = p.attemptId && one(ATT, {paymentId: p.attemptId})
    // only an invoice attempt is Billing's (a Shop checkout's has its own result, ShopCheckout.js)
    if (!row || !invoiceAttempt(row)) unavailable()
    const returnToken = p.returnToken || p.returnKey
    if (returnToken) {
        // the reference reads while the attempt is pending or for a day after it settled, and only while the invoice can
        // still be reached (issued, not cancelled), on the organization's site it came from
        const organizationPartyId = served(p.siteId, "billing")
        const record = access.recordOf("Invoice", row.invoiceId)
        const settledLongAgo = row.settledDate && Date.now() - lib.ms(row.settledDate) > RETURN_READ_MS
        if (
            row.siteId !== p.siteId ||
            !System.secretEquals(ec.user.singleUseCodeHash(String(returnToken)), row.returnKeyHash) ||
            record?.organizationPartyId !== organizationPartyId ||
            settledLongAgo
        )
            unavailable()
        const {attemptId, state} = attemptView(asked(row.paymentId), organizationPartyId)
        return {attempt: {attemptId, state}}
    }
    const checked = checkInvoice(p, row.invoiceId)
    return {
        attempt: attemptView(asked(row.paymentId), checked.organizationPartyId),
        invoice: invoiceView(row.invoiceId, checked.organizationPartyId)
    }
}
// The job (resolve_PortalPayments): the invoice attempts due for a look (PaymentAttempts.js due and checked, later each time),
// each asked of its gateway in its own transaction; one that fails, or whose capture the gateway refuses, is named and counted
// and the rest go on.
function resolvePending(p) {
    const ids = paymentAttempts()
        .due("invoice", p.limit || 200)
        .map(row => row.paymentId)
    let resolved = 0,
        failed = 0
    for (const paymentId of ids) {
        try {
            // counted first, so that one that fails waits its turn too
            ec.transaction.runRequireNew(null, "Error counting the look at portal payment " + paymentId, () =>
                paymentAttempts().checked(paymentId)
            )
            const {result} = ec.service
                .sync()
                .throwOnError(true)
                .name("mantle.account.PortalServices.refresh#PortalPayment")
                .parameters({input: {paymentId, again: true}})
                .requireNewTransaction(true)
                .call()
            if (result.failed) failed++
            else if (!pending(one(P, {paymentId}))) resolved++
        } catch (error) {
            ec.message.clearErrors()
            failed++
            ec.logger.error("Portal payment " + paymentId + " was not resolved: " + String(error.message).split("\n")[0])
        }
    }
    return {checked: ids.length, resolved, failed}
}

// ---- Supplier: a purchase order's bill ----

function checkOrder(p) {
    const organizationPartyId = served(p.siteId, "supplier")
    return access.check({token: p.token, scope: "BillUpload", recordType: "Order", recordId: p.orderId, organizationPartyId})
}
// The order the bill page shows. Its total is the live order's, so it is left out when that is not the order the supplier
// has (SEC-PSS-24): for a link of an earlier revision (SupplierPortal.js answers such a link nothing of the new one), and
// while a revision the buyer applied waits for its approval (not sent yet).
function orderView(orderId, checked) {
    const order = one("mantle.order.OrderHeader", {orderId})
    const behind = checked?.recordRevision != null && Number(checked.recordRevision) < Number(order.orderRevision ?? 1)
    const unsent =
        !behind &&
        !!ec.resource
            .script("component://mr-mantle/service/mantle/order/PurchaseRevisions.js")
            .awaitingApproval({orderId, order})
    return {
        orderId,
        orderName: order.orderName || null,
        placedDateText: day(order.placedDate || order.entryDate, checked?.organizationPartyId),
        totalText: order.grandTotal == null || behind || unsent ? null : moneyText(order.grandTotal, order.currencyUomId),
        currencyUomId: order.currencyUomId
    }
}
function submissionView(row) {
    const invoice = row.invoiceId && one("mantle.account.invoice.InvoiceAndOrganization", {invoiceId: row.invoiceId, organizationPartyId: row.organizationPartyId, direction: "payable"})
    const state = !invoice
        ? "Received"
        : invoice.statusId === "InvoiceCancelled"
          ? "Not accepted"
          : ["InvoiceIncoming", "InvoiceReceived"].includes(invoice.statusId)
            ? "Received for review"
            : "Accepted for payment"
    return {
        submissionId: row.supplierBillSubmissionId,
        orderId: row.orderId,
        referenceNumber: row.referenceNumber,
        billReference: row.invoiceId,
        receivedDateText: lib.entityLib.dateText(row.receivedDate),
        filename: row.filename,
        stateText: state
    }
}
function submissions(checked) {
    return Array.from(
        find(SUB, {organizationPartyId: checked.organizationPartyId, supplierPartyId: checked.partyId, orderId: checked.recordId})
            .orderBy("-receivedDate")
            .limit(20)
            .list()
    ).map(submissionView)
}
function getSubmission(p) {
    const checked = checkOrder(p)
    const list = submissions(checked)
    let submission = null
    if (p.submissionId) {
        submission = list.find(row => row.submissionId === p.submissionId) || null
        if (!submission) unavailable()
    }
    return {order: orderView(checked.recordId, checked), submissionList: list, submission}
}
// Stage the file under PASS's media root and scan it, as Forum stages an attachment; refuse it unless it is clean. The rules
// are the shared PortalMedia.js (F58, Customer Service P15); noun names the file in the refusals (Purchasing's quote and
// acknowledgement files use it too, P16), a bill kept under bills/, the supplier's other files under supplier/.
const portalMedia = () => ec.resource.script("component://mr-mantle/service/mantle/party/PortalMedia.js")
function stage(file, noun = "bill") {
    return portalMedia().stage(file, noun, noun === "bill" ? "bills" : "supplier")
}
// At most five of a supplier's bills for one order wait for review (SEC-PSS-26): while five are neither approved nor
// rejected (no invoice yet, or one still incoming or received), a sixth is refused, so an order's link cannot fill Accounts
// Payable's queue. A repeat of a submission still answers the first.
const OPEN_BILL_LIMIT = 5
const openBillStatuses = ["InvoiceIncoming", "InvoiceReceived"]
function openBillCount(scope, orderId) {
    const invoiceIds = rows(SUB, {...scope, orderId}).map(row => row.invoiceId)
    const billed = invoiceIds.filter(Boolean)
    const waiting = billed.length
        ? Number(find("mantle.account.invoice.InvoiceAndOrganization", {direction: "payable", organizationPartyId: scope.organizationPartyId}).condition("invoiceId", "in", billed).condition("statusId", "in", openBillStatuses).count())
        : 0
    return invoiceIds.length - billed.length + waiting
}
function submitSupplierBill(p) {
    throttle()
    const checked = checkOrder(p)
    const key = operationId(p)
    // the organization first, as import#Bill locks it, so two submissions of one reference are serialized
    find("mantle.party.Party", {partyId: checked.organizationPartyId}).forNoKeyUpdate(true).one()
    const scope = {organizationPartyId: checked.organizationPartyId, supplierPartyId: checked.partyId}
    const repeat = rows(SUB, {...scope, operationId: key})[0]
    if (repeat) return {submission: submissionView(repeat), alreadyApplied: true}
    const reference = String(p.referenceNumber || "").trim()
    if (!reference || reference.length > 60) fail("Unprocessable", "Enter your bill number")
    const earlier = rows(SUB, {...scope, referenceNumber: reference})[0]
    if (earlier) return {submission: submissionView(earlier), alreadyApplied: true}
    if (openBillCount(scope, checked.recordId) >= OPEN_BILL_LIMIT)
        fail(
            "Conflict",
            "Five bills for this order are waiting for the buyer's review; send another when one of them is accepted or declined"
        )
    const order = one("mantle.order.OrderHeader", {orderId: checked.recordId})
    let amount = null
    if (p.amount != null && String(p.amount).trim() !== "")
        try {
            amount = lib.amount(p.amount, order.currencyUomId)
        } catch (error) {
            fail("Unprocessable", "Enter the bill's amount in " + order.currencyUomId)
        }
    let invoiceDate = null
    if (p.invoiceDate != null && String(p.invoiceDate).trim() !== "") {
        // a day is the buying organization's
        try {
            invoiceDate = lib.entityLib.momentOf(String(p.invoiceDate).trim(), checked.organizationPartyId)
        } catch (error) {
            fail("Unprocessable", "Enter the bill date as a date")
        }
    }
    const staged = stage(p.file)
    let imported
    try {
        imported = ec.resource
            .script("component://mr-mantle/service/mantle/account/Payables.js")
            .execute("portalBill", {
                ...scope,
                referenceNumber: reference,
                invoiceDate,
                amount,
                currencyUomId: order.currencyUomId,
                orderId: checked.recordId,
                orderPartSeqId: checked.orderPartSeqId,
                description: "Bill " + reference + " for order " + checked.recordId,
                stagedLocation: staged.location,
                stagedFilename: staged.filename,
                fileDescription: "Supplier bill " + reference
            })
    } catch (error) {
        if (lib.entityLib.reasonCode(error) === "BILL_DUPLICATE")
            fail("Conflict", "Bill " + reference + " was already received; contact the buyer if it needs a change")
        throw error
    } finally {
        try {
            ec.resource.getLocationReference(staged.location).delete()
        } catch (error) {
            ec.logger.warn("Staged supplier bill file " + staged.location + " was not removed")
        }
    }
    const row = call("create#" + SUB, {
        ...scope,
        orderId: checked.recordId,
        externalAccessCapabilityId: checked.capabilityId,
        operationId: key,
        referenceNumber: reference,
        invoiceId: imported.invoiceId,
        attached: imported.attached ? "Y" : "N",
        filename: staged.filename,
        byteSize: staged.byteSize,
        receivedDate: ec.user.nowTimestamp,
        submittedByUserId: ec.user.userId
    })
    return {submission: submissionView(one(SUB, {supplierBillSubmissionId: row.supplierBillSubmissionId})), alreadyApplied: false}
}

// ---- Readiness of a site's Billing or Supplier app ----

function appReadiness(p) {
    const checks = [{name: "organization", ready: !!p.targetId && apps.targets.organization(p.targetId)}]
    if (p.app === "billing")
        checks.push({name: "payment gateway", ready: !!p.targetId && checks[0].ready && !!payGateway(p.targetId)})
    if (p.app === "supplier")
        checks.push({
            name: "bill scanning",
            ready: !!portalMedia().scannerService() && !!ec.factory.getConfValue("pass@media-root")
        })
    checks.push({name: "canonical host", ready: !!apps.pageUrl(p.siteId, p.app, "/")})
    return {checks}
}

// The PASS Account hub's Billing card (Shop P6, F6): the open invoices the signed-in account reaches (its contacts' and its
// own through the self relationship).
function accountCard(p) {
    const organizationPartyId = served(p.siteId, "billing")
    if (!ec.user.userId) signInToInvoices()
    const parties = billedParties(organizationPartyId)
    const all = parties.length ? Number(invoicesOf(organizationPartyId, parties).count()) : 0
    return {
        title: "Invoices",
        lines: [all ? openInvoiceCount(organizationPartyId, parties) + " open of " + all : "No invoices"],
        url: apps.pageUrl(p.siteId, "billing", "/Invoices")
    }
}
// get#PortalCounts: how many invoices wait to be paid by the customers the account acts for; null for an account that acts for
// none.
function portalCounts(p) {
    const organizationPartyId = served(p.siteId, "billing")
    if (!ec.user.userId) signInToInvoices()
    const parties = billedParties(organizationPartyId)
    return {counts: parties.length ? {invoices: openInvoiceCount(organizationPartyId, parties)} : null}
}

const operations = {
    accountCard,
    portalCounts,
    beginPayment,
    resolvePending,
    // Billing's refresh never touches another purpose's attempt (X9)
    refreshPayment: p => {
        const row = p.paymentId && one(ATT, {paymentId: p.paymentId})
        return row && invoiceAttempt(row) ? refresh(p) : {statusId: null}
    },
    getInvoice,
    findInvoices,
    issueInvoiceAccess,
    startInvoicePayment,
    getPaymentResult,
    getSubmission,
    submitSupplierBill,
    appReadiness
}
;({
    execute(op, input) {
        if (!operations[op]) fail("NotFound", "Unknown portal operation")
        // the checks above are this module's; Mantle's reads and writes below them run without artifact authorization
        const was = ec.artifactExecution.disableAuthz()
        try {
            return operations[op](input || {})
        } finally {
            if (!was) ec.artifactExecution.enableAuthz()
        }
    },
    // P16: Purchasing's supplier pages stage their files the same way (SupplierPortal.js)
    stage
})
