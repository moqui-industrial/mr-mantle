/* CC0 1.0 Universal plus Grant of Patent License. See LICENSE.md.
 * The one outbound delivery ledger (design-crosscut CX-DELIVERY, X8; Comms' contract built with mr-pass impl-shop P6, F24),
 * generalized from the Forum's ForumDelivery and DeliveryWorker: a source queues one delivery per event, recipient, channel
 * and template key; each attempt runs in a transaction of its own through send#EmailTemplate and records its outcome.
 *
 * - Sources: a MessageDeliverySource enumeration whose enumCode names the source's build service, called before each
 *   attempt with {deliveryId, eventKey, recipientPartyId}; it answers the template's bodyParameters (fresh: a link's token is
 *   made for the send and never stored here), or suppress with a reason when the event no longer holds (a refunded item). A
 *   source with no build service sends the parameters it queued (no secret among them).
 * - Consent: a transactional notice (the recipient's own purchase) needs no marketing consent and its snapshot says so; any
 *   other needs its purpose granted (get#PartyConsentState) at the hand-off, else it is suppressed. A topic's delivery
 *   (consentContactListId: a store's review requests, Commerce P9 follow-up) needs the recipient's latest consent of its
 *   purpose on that list granted instead. The snapshot is kept.
 * - Suppressions (impl-marketing P3): a destination blocked for every organization or the delivery's is suppressed at the
 *   attempt, after the consent and before the hand-off (MessageSuppressions.js): a hard bounce stops every delivery, any other
 *   block (a complaint, a staff block) a promotional one only (transactional N), never a transactional notice (the user's call,
 *   Nov 14).
 * - Sending profiles (impl-marketing P6, F13): a delivery that names one goes out through its relay, from its sender and reply-to,
 *   with the bounce address bounces+(deliveryId).(bounceKey)@ its bounce domain (VERP: the bounce intake finds the delivery by it,
 *   and only with its random key, so a forged report cannot name a delivery by a guessed id; P6 review), within its
 *   throttle and quiet hours (the delivery waits, no try counted); a profile that is not ready is a retryable outcome (its tries
 *   counted, then failed), so nothing goes out before its readiness. A delivery that names none is sent as before.
 * - Receipts (P6, F14): the later facts of a delivery (delivered, a soft or hard bounce, a complaint) are MessageDeliveryReceipt
 *   rows apart from its hand-off state (MessageDeliveryReports.js); record#DeliveryReceipt below stays the outcome of an attempt.
 * - A source's own message (impl-sales P10, impl-marketing P6 and P8): its build may answer the subject (used as given, never
 *   expanded), the body and the text alternative, handed to send#EmailTemplate over the template's; a send's test message is the
 *   first promotional source that does (P8), and a promotional delivery never names a transactional-only profile.
 * - A topic's delivery within an organization (impl-marketing P9: a Marketing send's recipient, queued with
 *   consentOrganizationPartyId): Marketing's evidenced rule at each attempt (organizationTopicConsent below): the purpose withdrawn by
 *   its global or organization row, the topic's list row withdrawn or the address's solicitation refused blocks; a granted consent of
 *   the topic or of the purpose in the organization admits. A topic's delivery queued without it is checked as before. The build
 *   may give the reply-to (the send's own, over the profile's), and the digest of what it tells now (contentDigest), kept with the
 *   delivery in place of the one it was queued with. resolve#Delivery reaches the deliveries of the reviewer's
 *   organizations (a system administrator every one) and keeps who resolved it, when and why.
 * - Outcomes: a Message-ID is sent; retryable is tried again with backoff (five tries, then failed); permanent is failed;
 *   anything else is uncertain and waits for review: never a blind resend.
 * - An attempt's identity before the hand-off (plans/archive/Data-Model-Review.md M7): the checks and the source's build run under the
 *   delivery's lock in one transaction, which ends by claiming it: the delivery sending (MdsSending) under a lease
 *   (leaseOwner, leaseExpireDate) and the attempt's row pending with its random attemptKey, committed before the hand-off,
 *   which goes out with the key in its X-Mantle-Delivery header and in no transaction of the ledger's; its answer is recorded
 *   in another. A worker that stops between leaves a delivery sending past its lease: run#Deliveries settles it by its
 *   last attempt's stored message (the provider's evidence: the framework's EmailMessage of the key, written before the
 *   transport and marked sent with its Message-ID after), else keeps it uncertain for an authorized review. An expired lease
 *   alone never proves the provider refused it. No message of the key: the transport was never reached, tried again.
 * - The stored message keeps no link's token and none of the codes its source names (secretList): struck out after each attempt,
 *   whatever its outcome (MessageLinks.js); the attempt's key in its header, the evidence, stays. The next attempt's message is
 *   made again by its source, with links of its own.
 * - Fair runs: run#Deliveries takes the due deliveries an organization or site at a time in turn, so one sender's backlog does
 *   not hold every other's behind it (as the forum's worker, SEC-PFS-107).
 * - A caller's transaction (inTransaction): the delivery is queued in it, so the business change, its result and the work for
 *   each destination commit together and a rollback leaves nothing to send; the caller attempts it once it commits.
 * - Text messages (impl-marketing P22, the channel MdcSms; Comms' owner contract): the attempt hands the source's text to the
 *   framework's org.moqui.SmsServices.send#SmsMessage as a promotional text when the delivery is, from the profile's number, after
 *   the same consent and suppression checks; its answer is the outcome (send#SmsMessage deliveryOutcome): accepted sent, the day's
 *   limit of the number waits for the next day untried, a STOP or the sms-consent hook's no suppressed, a refusal failed, a lost
 *   answer uncertain and never sent again. The framework keeps no row of such a text, so nothing after the hand-off is reported
 *   (F73): DeliveryAnalysis shows hand-off outcomes for SMS.
 * Reads and writes are the authority's own (authorization disabled); only Mantle services call these.
 */
// hemp: mr-mantle:process/DeliverMessage
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {find, one, rows, call, uncheckedCall, ms} = lib
const suppressions = ec.resource.script("component://mr-mantle/service/mantle/party/MessageSuppressions.js")
// loaded when a delivery names a sending profile, so the built sources do not depend on it
const profiles = () => ec.resource.script("component://mr-mantle/service/mantle/party/MessageSendingProfiles.js")
// The random key of a delivery's VERP bounce address (P6 review): letters and digits only, so it never meets the address's dot.
const newBounceKey = () =>
    ec.user
        .randomString(24)
        .replace(/[^A-Za-z0-9]/g, "")
        .slice(0, 16) || ec.user.randomCode(16)
const D = "mantle.party.MessageDelivery"
const ATTEMPT = "mantle.party.MessageDeliveryAttempt"
const limits = {tries: 5, batch: 200, maxBackoffMinutes: 60, leaseMinutes: 10}
// the header an email attempt carries its attemptKey in, which the stored message keeps (its evidence)
const ATTEMPT_HEADER = "X-Mantle-Delivery"
// the links and codes struck out of the stored copy of what an attempt sent
const links = () => ec.resource.script("component://mr-mantle/service/mantle/party/MessageLinks.js")
const newAttemptKey = () =>
    ec.user
        .randomString(24)
        .replace(/[^A-Za-z0-9]/g, "")
        .slice(0, 20) || ec.user.randomCode(20)
const seqOf = count => String(count).padStart(3, "0")
const {text} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const nowMs = () => ms(ec.user.nowTimestamp)

// queue: one delivery per event, recipient, channel and template key (an existing one is answered, never a second);
// sendNow tries it at once in its own transaction. {deliveryId, created, statusId}.
function queue(p) {
    const key = {
        eventKey: text(p.eventKey),
        recipientPartyId: text(p.recipientPartyId),
        channelEnumId: p.channelEnumId || "MdcEmail",
        templateKey: text(p.templateKey)
    }
    if (!key.eventKey || !key.recipientPartyId || !key.templateKey)
        throw new Error("A delivery needs its event, recipient and template")
    const source = one("moqui.basic.Enumeration", {enumId: p.sourceEnumId})
    if (!source || source.enumTypeId !== "MessageDeliverySource") throw new Error("Unknown delivery source " + p.sourceEnumId)
    // The order rule derives the recipient, template and revision. A direct queue request must
    // never turn a caller's choice of order and address into a bearer link. Retries use the saved row.
    if (source.enumId === "MdsrcSalesOrderConfirmation") {
        const sender = ec.artifactExecution.getStack()[1]
        if (!ec.artifactExecution.authzDisabled() || sender?.typeEnumId !== "AT_SERVICE" ||
            sender.name !== "mantle.order.SalesOrderServices.send#OrderConfirmation" ||
            key.channelEnumId !== "MdcEmail" || text(p.toAddress))
            throw new Error("Only an order event can queue a sales order confirmation")
    }
    const existing = one(D, key)
    if (existing) return {deliveryId: existing.messageDeliveryId, created: false, statusId: existing.statusId}
    const inTransaction = p.inTransaction === true || p.inTransaction === "true"
    if (inTransaction && (p.sendNow === true || p.sendNow === "true"))
        throw new Error("A delivery queued in the caller's transaction is attempted once it commits, never at once")
    // P6: a sending profile of the delivery's organization (its own when none is given)
    const sendingProfileId = text(p.sendingProfileId) || null
    let organizationPartyId = text(p.organizationPartyId) || null
    if (sendingProfileId) {
        const profile = one("mantle.party.MessageSendingProfile", {messageSendingProfileId: sendingProfileId})
        if (!profile) throw new Error("Unknown sending profile " + sendingProfileId)
        if (organizationPartyId && organizationPartyId !== profile.organizationPartyId)
            throw new Error("The sending profile " + sendingProfileId + " is another organization's")
        // P8 (P6 review F172): a promotional delivery goes from a promotional profile or one for both, never a transactional one
        if ((p.transactional === false || p.transactional === "N") && profile.purposeEnumId === "MtpTransactional")
            throw new Error("PROFILE_PURPOSE: The sending profile " + sendingProfileId + " is for transactional messages only")
        organizationPartyId = profile.organizationPartyId
    }
    // a store's delivery is its organization's
    if (!organizationPartyId && p.productStoreId)
        organizationPartyId =
            one("mantle.product.store.ProductStore", {productStoreId: p.productStoreId})?.organizationPartyId || null
    // the delivery is kept in a transaction of its own, so its attempts (each their own) see it, unless the caller's commits it
    // with its business change (inTransaction); a source whose event does not hold by then answers suppress from its build
    const made = (inTransaction ? call : createApart)(
        "create#" + D,
        Object.assign({}, key, {
            recordEntityName: text(p.recordEntityName) || null,
            recordId: text(p.recordId) || null,
            contentDigest: text(p.contentDigest) || null,
            sourceEnumId: p.sourceEnumId,
            toAddress: text(p.toAddress) || null,
            siteId: p.siteId || null,
            productStoreId: p.productStoreId || null,
            organizationPartyId,
            messageSendingProfileId: sendingProfileId,
            bounceKey: sendingProfileId ? newBounceKey() : null,
            transactional: p.transactional === false || p.transactional === "N" ? "N" : "Y",
            ...consentInputs(p),
            parametersJson: p.bodyParameters ? JSON.stringify(p.bodyParameters) : null,
            statusId: "MdsQueued",
            attemptCount: 0,
            nextAttemptDate: ec.user.nowTimestamp,
            createdDate: ec.user.nowTimestamp
        })
    )

    let statusId = "MdsQueued"
    if (p.sendNow === true || p.sendNow === "true") statusId = attemptNow(made.messageDeliveryId).statusId
    return {deliveryId: made.messageDeliveryId, created: true, statusId}
}
// A source's build apart from the attempt's transaction, its errors kept from it.
function buildApart(name, parameters) {
    ec.message.pushErrors()
    try {
        const out = ec.service.sync().name(name).parameters(parameters).disableAuthz().requireNewTransaction(true).call() || {}
        if (ec.message.hasError()) throw Object.assign(new Error(ec.message.getErrorsString()), ec.message.errorMark())
        return out
    } finally {
        ec.message.clearErrors()
        ec.message.popErrors()
    }
}
function createApart(name, parameters) {
    const out = ec.service.sync().name(name).parameters(parameters).disableAuthz().requireNewTransaction(true).call() || {}
    if (ec.message.hasError()) throw new Error(ec.message.getErrorsString())
    return out
}
// One attempt in a transaction of its own; a failure of the step itself is logged and the delivery stays due.
function attemptNow(deliveryId) {
    ec.message.pushErrors()
    try {
        const out =
            ec.service
                .sync()
                .name("mantle.party.MessageServices.attempt#Delivery")
                .parameters({deliveryId})
                .disableAuthz()
                .requireNewTransaction(true)
                .call() || {}
        if (ec.message.hasError()) throw new Error(ec.message.getErrorsString())
        return {statusId: out.statusId || null}
    } catch (error) {
        ec.logger.error("Message delivery " + deliveryId + " attempt failed: " + String(error.message).split("\n")[0])
        return {statusId: null}
    } finally {
        ec.message.clearErrors()
        ec.message.popErrors()
    }
}
// The consent snapshot at the hand-off: transactional, or the marketing purpose's state for the recipient.
// P8: a send's test message (MdsrcCampaignSendTest, impl-marketing P8) is promotional, so every suppression refuses it, and goes only
// to its policy's test allowlist, checked by test#Send: it asks no recipient's consent, and its snapshot says test.
const testSources = ["MdsrcCampaignSendTest"]
// What a promotional delivery's consent is asked by, as queued (the snapshot of each attempt is consentJson): the purpose; whether
// it goes unless that is withdrawn (R11: a notice sent for its site, the forum's); the list, and within an organization (P9,
// Marketing's rule) the organization and the address it goes to.
function consentInputs(p) {
    if (!p.marketingPurposeEnumId) return {}
    const listId = text(p.consentContactListId) || null
    const organizationPartyId = (listId && text(p.consentOrganizationPartyId)) || null
    return {
        consentPurposeEnumId: p.marketingPurposeEnumId,
        consentOptOut: p.consentOptOut === true || p.consentOptOut === "true" ? "Y" : null,
        consentContactListId: listId,
        consentOrganizationPartyId: organizationPartyId,
        consentContactMechId: (organizationPartyId && text(p.consentContactMechId)) || null
    }
}
const consentAsked = delivery => ({
    purposeEnumId: delivery.consentPurposeEnumId || null,
    optOut: delivery.consentOptOut === "Y",
    siteId: delivery.siteId || null,
    contactListId: delivery.consentContactListId || null,
    organizationPartyId: delivery.consentOrganizationPartyId || null,
    contactMechId: delivery.consentContactMechId || null
})
function consentOf(delivery) {
    const at = ec.l10n.format(ec.user.nowTimestamp, "yyyy-MM-dd'T'HH:mm:ssZ")
    if (delivery.transactional !== "N") return {transactional: true, at}
    if (testSources.includes(delivery.sourceEnumId)) return {transactional: false, test: true, granted: true, at}
    const queued = consentAsked(delivery)
    const purposeEnumId = queued.purposeEnumId || "PcpMarketingEmail"
    let granted = false
    try {
        if (queued.optOut) {
            // R11: a notice the member asked for (the forum's), sent unless its purpose is withdrawn: for its site (the site's
            // latest row, unless the latest global one withdraws it) or everywhere
            const state = call("mantle.party.ConsentServices.get#PartyConsentState", {
                partyId: delivery.recipientPartyId,
                siteId: queued.siteId || null
            })
            const row = Array.from(state.consentList || []).find(c => c.purposeEnumId === purposeEnumId && !c.contactMechId)
            granted = row?.statusId !== "PconWithdrawn"
        } else if (queued.contactListId && queued.organizationPartyId) {
            // P9: a topic within an organization (a Marketing send), Marketing's evidenced rule
            granted = organizationTopicConsent(delivery, queued, purposeEnumId)
        } else if (queued.contactListId) {
            // a topic: the latest consent of its purpose on its list
            const latest = Array.from(
                find("mantle.party.PartyConsent", {
                    partyId: delivery.recipientPartyId,
                    purposeEnumId,
                    contactListId: queued.contactListId
                })
                    .orderBy("-consentDate")
                    .orderBy("-partyConsentId")
                    .limit(1)
                    .list()
            )[0]
            granted = latest?.statusId === "PconGranted"
        } else {
            const state = call("mantle.party.ConsentServices.get#PartyConsentState", {partyId: delivery.recipientPartyId})
            granted = Array.from(state.grantedPurposeEnumIds || []).includes(purposeEnumId)
        }
    } catch (error) {
        ec.message.clearErrors()
        granted = false
    }
    return Object.assign(
        {transactional: false, purposeEnumId, granted, at},
        queued.optOut ? {optOut: true, siteId: queued.siteId || null} : {},
        queued.contactListId ? {contactListId: queued.contactListId} : {},
        queued.organizationPartyId ? {organizationPartyId: queued.organizationPartyId} : {}
    )
}
// ===== Marketing P9: a topic's consent within an organization (impl-marketing P9; MarketingEligibility.js classifyPeople's rule) =====
// The recipient's consent rows newest first: withdrawn when the purpose's latest global row or latest row of the organization
// withdraws, the topic's latest list row withdraws, or the address's solicitation is refused (its marketing purposes' latest global
// rows grant none: the consent allowSolicitation is derived from, 12 #26); else granted when the topic's list row grants (of the purpose, or of none) or the purpose's row
// of the organization (else the global one) grants. A row of another address does not count, but for a withdrawal of texts.
// the purposes that solicit through each kind of address (record#PartyConsent's)
const solicitationPurposes = {CmtEmailAddress: ["PcpMarketingEmail"], CmtTelecomNumber: ["PcpSms", "PcpPhone"]}
function organizationTopicConsent(delivery, queued, purposeEnumId) {
    const org = queued.organizationPartyId
    const mechId = queued.contactMechId || null
    const {consentCountsFor} = ec.resource.script("component://mr-mantle/service/mantle/party/MessageSms.js")
    const forAddress = row => !mechId || consentCountsFor(row, mechId)
    const consents = Array.from(
        find("mantle.party.PartyConsent", {partyId: delivery.recipientPartyId})
            .orderBy("-consentDate")
            .orderBy("-partyConsentId")
            .list()
    ).filter(row => (ms(row.consentDate) ?? 0) <= nowMs() && forAddress(row))
    const listRow = consents.find(row => row.contactListId === queued.contactListId) || null
    const purposeRows = consents.filter(
        row =>
            !row.contactListId &&
            !row.siteId &&
            row.purposeEnumId === purposeEnumId &&
            (!row.organizationPartyId || row.organizationPartyId === org)
    )
    const global = purposeRows.find(row => !row.organizationPartyId) || null
    const scoped = purposeRows.find(row => row.organizationPartyId === org) || null
    // the address's solicitation refused (12 #26: its consent's, of which allowSolicitation is the derived copy): its marketing
    // purposes' latest global rows, none granted
    const purposes = mechId
        ? solicitationPurposes[one("mantle.party.contact.ContactMech", {contactMechId: mechId})?.contactMechTypeEnumId] || []
        : []
    const latestOfAddress = new Map()
    for (const row of consents)
        if (
            row.contactMechId === mechId &&
            purposes.includes(row.purposeEnumId) &&
            !row.contactListId &&
            !row.organizationPartyId &&
            !row.siteId &&
            !latestOfAddress.has(row.purposeEnumId)
        )
            latestOfAddress.set(row.purposeEnumId, row)
    const refused = latestOfAddress.size > 0 && !Array.from(latestOfAddress.values()).some(row => row.statusId === "PconGranted")
    if (global?.statusId === "PconWithdrawn" || scoped?.statusId === "PconWithdrawn") return false
    if (listRow?.statusId === "PconWithdrawn" || refused) return false
    const listGranted = listRow?.statusId === "PconGranted" && (!listRow.purposeEnumId || listRow.purposeEnumId === purposeEnumId)
    return listGranted || (scoped || global)?.statusId === "PconGranted"
}
// Whether the reviewer may resolve or read a delivery: a system administrator every one; another holder of MESSAGE_DELIVERY_REVIEW
// the deliveries of the organizations they work for (the delivery's own, else its store's). A delivery of no organization is the
// system administrator's.
function reviewerReaches(delivery) {
    if (lib.access.systemAdmin()) return true
    const store =
        !delivery.organizationPartyId && delivery.productStoreId
            ? one("mantle.product.store.ProductStore", {productStoreId: delivery.productStoreId})
            : null
    const org = delivery.organizationPartyId || store?.organizationPartyId || null
    if (!org || !ec.user.userId) return false
    const info = ec.service.sync().name("mantle.party.PartyServices.get#PartyOrganizationInfo").disableAuthz().call() || {}
    return Array.from(info.userOrgIds || []).includes(org)
}
// ===== end of Marketing P9 =====
// Whether the address is suppressed for the delivery: a block of every organization, or of the delivery's organization (its
// own when queued with one, a seller's quote; else its store's, when it names one); for a transactional notice only a block that
// stops every delivery (a hard bounce), for a promotional one any.
function suppressedFor(delivery, toAddress) {
    const store =
        !delivery.organizationPartyId && delivery.productStoreId
            ? one("mantle.product.store.ProductStore", {productStoreId: delivery.productStoreId})
            : null
    const found = suppressions.suppressedOf(
        delivery.channelEnumId || "MdcEmail",
        [toAddress],
        delivery.organizationPartyId || store?.organizationPartyId || null,
        delivery.transactional !== "N"
    )
    return found.suppressed.length > 0
}
// attempt#Delivery (plans/archive/Data-Model-Review.md M7): prepare and claim in one transaction (prepareStep), the hand-off in none of
// the ledger's, and its answer recorded in another (recordStep). A delivery that is not queued or waiting is left as it is.
function attempt(p) {
    const claimed = ec.transaction.runRequireNew(null, "Message delivery " + p.deliveryId + " was not claimed", () =>
        prepareStep(p.deliveryId)
    )
    if (!claimed.handoff) return {statusId: claimed.statusId || null}
    const handoff = claimed.handoff
    // the fence: the claim is still this attempt's, its lease renewed, immediately before anything leaves; a worker that stalled
    // past its lease and was settled by a run (its attempt abandoned, another claimed) sends nothing
    const fenced = ec.transaction.runRequireNew(null, "Message delivery " + p.deliveryId + " was not fenced", () =>
        fenceStep(handoff)
    )
    if (!fenced.allowed) return {statusId: fenced.statusId || null}
    const out = handoff.channelEnumId === "MdcSms" ? handOffSms(handoff) : handOffEmail(handoff)
    try {
        return ec.transaction.runRequireNew(null, "Message delivery " + p.deliveryId + " outcome was not recorded", () =>
            recordStep(handoff, out)
        )
    } finally {
        // no stored message with the attempt's link or code, sent or not
        if (!out.sms && handoff.built.storeMessage !== false)
            links().strikeStored(
                out.emailMessageId || storedMessage(handoff.templateKey, handoff.attemptKey)?.emailMessageId,
                Array.from(handoff.built.secretList || [])
            )
    }
}
// Who queues a delivery may not find it by their filters: a customer's order confirmation, a message of no organization. The
// attempt queue#Delivery makes at once of the delivery it has just made (sendNow) writes its claim and outcome past them; any
// other attempt is held to the caller's.
function writeAttempt(delivery, name, parameters) {
    if (delivery.messageDeliveryId === parameters.messageDeliveryId && ec.artifactExecution.authzDisabled()) {
        const stack = ec.artifactExecution.getStack()
        const at = (index, name) => stack[index]?.typeEnumId === "AT_SERVICE" && stack[index].name === name
        if (at(0, "mantle.party.MessageServices.attempt#Delivery") && at(1, "mantle.party.MessageServices.queue#Delivery"))
            return ec.service.sync().name(name).parameters(parameters).disableAuthz().throwOnError(true).call()
    }
    return call(name, parameters)
}
// The writer of an attempt's outcome: the delivery's state with the attempt's row (created, or the claimed one updated).
function outcomeWriter(delivery, attempts, consent, claimedSeqId) {
    return (statusId, outcome, values = {}) => {
        writeAttempt(
            delivery,
            "update#" + D,
            Object.assign(
                {
                    messageDeliveryId: delivery.messageDeliveryId,
                    statusId,
                    attemptCount: attempts,
                    lastAttemptDate: ec.user.nowTimestamp,
                    leaseOwner: null,
                    leaseExpireDate: null
                },
                consent ? {consentJson: JSON.stringify(consent)} : {},
                values
            )
        )
        const row = {
            messageDeliveryId: delivery.messageDeliveryId,
            attemptSeqId: claimedSeqId || seqOf(attempts),
            outcome,
            providerMessageId: values.providerMessageId || null,
            emailMessageId: values.emailMessageId || null,
            error: values.lastError || null,
            secretDigests: null
        }
        if (claimedSeqId) writeAttempt(delivery, "update#" + ATTEMPT, row)
        else writeAttempt(delivery, "create#" + ATTEMPT, Object.assign(row, {attemptDate: ec.user.nowTimestamp}))
        return {statusId}
    }
}
// The step before the hand-off, under the delivery's lock: the consent, the profile, the source's build and the suppressions;
// a refusal is recorded as the attempt's outcome, and anything to send is claimed (the delivery sending under a lease, the
// attempt pending with its key) and answered as the hand-off, to send once this commits.
function prepareStep(deliveryId) {
    const delivery = find(D, {messageDeliveryId: deliveryId}).forUpdate(true).one()
    if (!delivery || !["MdsQueued", "MdsRetry"].includes(delivery.statusId)) return {statusId: delivery?.statusId}
    const attempts = Number(delivery.attemptCount || 0) + 1
    const consent = consentOf(delivery)
    const record = outcomeWriter(delivery, attempts, consent, null)
    if (!consent.transactional && !consent.granted)
        return record("MdsSuppressed", "suppressed", {lastError: "No consent for this message"})
    // P6: the sending profile's relay, sender and bounce address; its quiet hours and throttle make the delivery wait, untried,
    // and a profile that is not ready is a retryable outcome (nothing goes out before its readiness)
    let profileSend = {}
    if (delivery.messageSendingProfileId) {
        // a delivery queued before it had a key (none is sent without one)
        let bounceKey = text(delivery.bounceKey)
        if (!bounceKey) {
            bounceKey = newBounceKey()
            writeAttempt(delivery, "update#" + D, {messageDeliveryId: delivery.messageDeliveryId, bounceKey})
        }
        const decided = profiles().forDelivery(delivery.messageSendingProfileId, delivery.messageDeliveryId, bounceKey)
        if (decided.wait) {
            writeAttempt(delivery, "update#" + D, {
                messageDeliveryId: delivery.messageDeliveryId,
                nextAttemptDate: new Date(nowMs() + decided.wait.minutes * 60000),
                lastError: decided.wait.reason
            })
            return {statusId: delivery.statusId}
        }
        if (decided.refuse) return recordOutcome(attempts, {deliveryOutcome: "retryable", sendError: decided.refuse}, record)
        profileSend = decided.send
    }
    const source = one("moqui.basic.Enumeration", {enumId: delivery.sourceEnumId})
    let built
    try {
        // the source's build in a transaction of its own (Commerce F127): one that fails is recorded failed here,
        // where before its error left this attempt's transaction unable to record anything
        built = source?.enumCode
            ? buildApart(source.enumCode, {
                  deliveryId: delivery.messageDeliveryId,
                  eventKey: delivery.eventKey,
                  recipientPartyId: delivery.recipientPartyId
              })
            : {bodyParameters: lib.json(delivery.parametersJson, {})}
    } catch (error) {
        ec.message.clearErrors()
        return record("MdsFailed", "permanent", {
            lastError: ("The message could not be made: " + String(error.message).split("\n")[0]).slice(0, 255)
        })
    }
    if (built.suppress) return record("MdsSuppressed", "suppressed", {lastError: text(built.suppress).slice(0, 255) || null})
    const toAddress = text(built.toAddress) || text(delivery.toAddress)
    if (!toAddress) return record("MdsFailed", "permanent", {lastError: "The recipient has no address"})
    // a suppressed destination is never handed off (impl-marketing P3, F13): its block of every organization, or of the
    // delivery's (its own organization, else its store's); a hard bounce whatever the message, another block a promotional one only (the
    // user's call, Nov 14); a subscription never ends one
    if (suppressedFor(delivery, toAddress)) return record("MdsSuppressed", "suppressed", {lastError: "The address is suppressed"})
    if (delivery.channelEnumId === "MdcSms") {
        // Big-Reviews1 6.11 (D-11): a transactional text goes only with the recipient's recorded consent to texts with the
        // organization for the number, checked again at the hand-off (a promotional one is the sms-consent hook's, in
        // send#SmsMessage)
        if (
            delivery.transactional !== "N" &&
            !ec.resource
                .script("component://mr-mantle/service/mantle/party/MessageSms.js")
                .smsConsentWith(delivery.recipientPartyId, delivery.organizationPartyId, toAddress).granted
        )
            return record("MdsSuppressed", "suppressed", {lastError: "No recorded consent to texts"})
        const message = text(built.smsText || built.bodyText || built.body || built.bodyParameters?.smsText)
        if (!message) return record("MdsFailed", "permanent", {lastError: "The text is empty"})
        built = {smsText: message}
    }
    // the claim: written here and committed with this step, before anything leaves
    const attemptKey = newAttemptKey()
    const attemptSeqId = seqOf(attempts)
    writeAttempt(delivery, "update#" + D, {
        messageDeliveryId: delivery.messageDeliveryId,
        statusId: "MdsSending",
        attemptCount: attempts,
        lastAttemptDate: ec.user.nowTimestamp,
        leaseOwner: attemptKey,
        leaseExpireDate: new Date(nowMs() + limits.leaseMinutes * 60000),
        consentJson: JSON.stringify(consent),
        // the address it goes to, when its source gives it at the attempt (the forum's): what a bounce's block is of
        ...(text(delivery.toAddress) ? {} : {toAddress}),
        // what this attempt tells, when its source makes the message again from a record that may have changed since it was queued
        ...(text(built.contentDigest) ? {contentDigest: text(built.contentDigest)} : {})
    })
    writeAttempt(delivery, "create#" + ATTEMPT, {
        messageDeliveryId: delivery.messageDeliveryId,
        attemptSeqId,
        attemptDate: ec.user.nowTimestamp,
        attemptKey,
        // a message the source keeps out of the stored messages (a link it must not keep at rest) leaves no evidence: pending
        // without it, an outcome a stopped worker leaves is uncertain
        outcome: built.storeMessage === false ? "pending-unstored" : "pending",
        // by which a run finds the codes in the message of a worker that stopped, to strike them out as this attempt would
        secretDigests:
            Array.from(built.secretList || [])
                .map(code => secretDigest(attemptKey, text(code)))
                .join(",") || null
    })
    return {
        statusId: "MdsSending",
        handoff: {
            deliveryId: delivery.messageDeliveryId,
            attemptSeqId,
            attemptKey,
            attempts,
            priorStatusId: delivery.statusId,
            channelEnumId: delivery.channelEnumId || "MdcEmail",
            templateKey: delivery.templateKey,
            transactional: delivery.transactional,
            toAddress,
            built,
            profileSend
        }
    }
}
const secretDigest = (attemptKey, code) => ec.user.singleUseCodeHash(attemptKey + ":" + code)
// The codes a stopped attempt's stored message still holds, found by the digests its claim kept.
function codesLeft(attemptRow, emailMessageId) {
    const digests = text(attemptRow?.secretDigests).split(",").filter(Boolean)
    const message = digests.length ? one("moqui.basic.email.EmailMessage", {emailMessageId}) : null
    if (!message) return []
    const words = new Set([message.subject, message.body, message.bodyText].join(" ").match(/[A-Za-z0-9_-]{4,}/g) || [])
    return Array.from(words).filter(word => digests.includes(secretDigest(attemptRow.attemptKey, word)))
}
// The fence before the hand-off, under the delivery's lock: allowed only while the delivery is sending under this attempt's key,
// its lease not ended and the attempt still pending (not abandoned by a run); then the lease is renewed, so a run reconciles it
// only a whole lease after this, by which time send#EmailTemplate has stored the message of the key (its first step) and the run
// finds it.
function fenceStep(h) {
    const delivery = find(D, {messageDeliveryId: h.deliveryId}).forUpdate(true).one()
    const attemptRow = one(ATTEMPT, {messageDeliveryId: h.deliveryId, attemptSeqId: h.attemptSeqId})
    const allowed =
        !!delivery &&
        delivery.statusId === "MdsSending" &&
        delivery.leaseOwner === h.attemptKey &&
        (ms(delivery.leaseExpireDate) ?? 0) > nowMs() &&
        ["pending", "pending-unstored"].includes(attemptRow?.outcome)
    if (allowed)
        writeAttempt(delivery, "update#" + D, {messageDeliveryId: h.deliveryId, leaseExpireDate: new Date(nowMs() + limits.leaseMinutes * 60000)})
    else
        ec.logger.warn(
            "Message delivery " + h.deliveryId + " attempt " + h.attemptSeqId + " is no longer its own: not handed off"
        )
    return {allowed, statusId: delivery?.statusId || null}
}
// The email hand-off (no transaction of the ledger's): send#EmailTemplate in its own, the attempt's key in its header. Its
// answer, or an uncertain one when the call itself failed after it may have reached the transport.
function handOffEmail(h) {
    const built = h.built
    ec.message.pushErrors()
    try {
        let out =
            ec.service
                .sync()
                .name("org.moqui.mail.EmailServices.send#EmailTemplate")
                .parameters({
                    emailTemplateId: h.templateKey,
                    toAddresses: h.toAddress,
                    bodyParameters: built.bodyParameters || {},
                    // a source that makes its own subject (Comms' templates, P6), and the sending profile's relay, sender, reply-to
                    // and VERP bounce address (send#EmailTemplate's per-call values, F17)
                    ...(built.subject ? {subject: built.subject} : {}),
                    ...h.profileSend,
                    // P9: a source's own reply-to (a Marketing send's), over the profile's
                    ...(built.replyToAddresses ? {replyToAddresses: built.replyToAddresses} : {}),
                    // a thread's headers (the forum's reply under the earlier mail of its topic)
                    ...(built.inReplyTo ? {inReplyTo: built.inReplyTo} : {}),
                    ...(built.references ? {references: built.references} : {}),
                    // the message's type (an invoice's store notice: the store email type its readers find it by)
                    ...(built.emailTypeEnumId ? {emailTypeEnumId: built.emailTypeEnumId} : {}),
                    extraHeaders: Object.assign({}, built.extraHeaders || {}, {[ATTEMPT_HEADER]: h.attemptKey}),
                    // a source that makes its own body and attachments (Sales' quote and reminder, impl-sales P10: the issued PDF)
                    ...(built.body ? {body: built.body} : {}),
                    ...(built.bodyText ? {bodyText: built.bodyText} : {}),
                    ...(built.attachments ? {attachments: built.attachments} : {}),
                    // a source whose message holds a secret it must not keep at rest (an invitation's link): no stored message
                    ...(built.storeMessage === false ? {createEmailMessage: false} : {})
                })
                // its own transaction, as the SMS hand-off's: a refusal it notes as an error (no From address) is a rollback
                // there, never of this attempt's record (BOSS INS-UI-001)
                .requireNewTransaction(true)
                .call() || {}
        if (ec.message.hasError()) {
            const message = ec.message.getErrorsString()
            if (!out.deliveryOutcome) out = Object.assign({}, out, {deliveryOutcome: "permanent", sendError: message})
            // refused before any transport: its reason, else the error it noted
            else if (out.deliveryOutcome === "not-sent" && !text(out.sendError))
                out = Object.assign({}, out, {sendError: text(out.notSentReason) || message})
        }
        return out
    } catch (error) {
        // the call failed: the stored message of the key tells whether it reached the transport (recordStep)
        return {deliveryOutcome: "unknown", sendError: ("Not sent: " + String(error.message).split("\n")[0]).slice(0, 255)}
    } finally {
        ec.message.clearErrors()
        ec.message.popErrors()
    }
}
// ===== P22: the SMS channel's hand-off =====
// A text from the source's text through send#SmsMessage, promotional unless the delivery is transactional, from the profile's
// number (else the system's).
function handOffSms(h) {
    let out
    ec.message.pushErrors()
    try {
        out =
            ec.service
                .sync()
                .name("org.moqui.SmsServices.send#SmsMessage")
                .parameters({
                    contactNumber: h.toAddress,
                    message: h.built.smsText,
                    isPromotional: h.transactional === "N",
                    fromNumber: h.profileSend.fromNumber || null
                })
                // its own transaction: its refusal is an error there, never a rollback of this attempt's record
                .requireNewTransaction(true)
                .disableAuthz()
                .call() || {}
    } catch (error) {
        // whether it reached the provider is not known: never sent again on its own
        out = {deliveryOutcome: "uncertain", reasonCode: "failed", errorMessage: String(error.message).split("\n")[0]}
    } finally {
        ec.message.clearErrors()
        ec.message.popErrors()
    }
    return Object.assign({sms: true}, out)
}
// The step after the hand-off, under the delivery's lock: the answer recorded on the claimed attempt, while the delivery is still
// that attempt's (sending under its key, or kept uncertain by a run that found no evidence while it was out); a delivery a reviewer
// or a later attempt took since keeps its state, and the attempt's row its answer.
function recordStep(h, out) {
    const delivery = find(D, {messageDeliveryId: h.deliveryId}).forUpdate(true).one()
    if (!delivery) return {statusId: null}
    const current =
        (delivery.statusId === "MdsSending" && delivery.leaseOwner === h.attemptKey) ||
        (delivery.statusId === "MdsUncertain" && seqOf(Number(delivery.attemptCount || 0)) === h.attemptSeqId)
    const record = current
        ? outcomeWriter(delivery, h.attempts, null, h.attemptSeqId)
        : (statusId, outcome, values = {}) => {
              writeAttempt(delivery, "update#" + ATTEMPT, {
                  messageDeliveryId: h.deliveryId,
                  attemptSeqId: h.attemptSeqId,
                  outcome,
                  providerMessageId: values.providerMessageId || null,
                  emailMessageId: values.emailMessageId || null,
                  error: values.lastError || null
              })
              return {statusId: delivery.statusId}
          }
    if (out.sms) return recordSms(delivery, h, out, record, current)
    // a call that failed: its stored message tells (the same evidence a run reads after a lost worker)
    if (out.deliveryOutcome === "unknown") {
        const evidence = h.built.storeMessage === false ? null : storedEvidence(delivery, h.attemptKey)
        // no stored message of the key: the call failed before the transport, in this very worker (no other has the claim)
        if (evidence?.neverReached)
            return recordOutcome(h.attempts, {deliveryOutcome: "retryable", sendError: out.sendError}, record)
        return recordOutcome(h.attempts, evidence || {deliveryOutcome: "uncertain", sendError: out.sendError}, record)
    }
    return recordOutcome(h.attempts, out, record)
}
function recordSms(delivery, h, out, record, current) {
    if (out.successful === true || out.successful === "true")
        return recordOutcome(h.attempts, {messageId: text(out.messageId) || "sms:" + delivery.messageDeliveryId}, record)
    const reason = text(out.reasonCode)
    const error = ((reason ? reason + ": " : "") + text(out.errorMessage)).slice(0, 255)
    // the number's day of promotional texts is used: the next day, no try counted
    if (reason === "dailyLimit") {
        const tomorrow = new Date(nowMs())
        tomorrow.setUTCHours(24, 1, 0, 0)
        if (current)
            writeAttempt(delivery, "update#" + D, {
                messageDeliveryId: delivery.messageDeliveryId,
                statusId: h.priorStatusId,
                attemptCount: h.attempts - 1,
                leaseOwner: null,
                leaseExpireDate: null,
                nextAttemptDate: tomorrow,
                lastError: error || "The day's limit of texts"
            })
        writeAttempt(delivery, "delete#" + ATTEMPT, {messageDeliveryId: h.deliveryId, attemptSeqId: h.attemptSeqId})
        return {statusId: current ? h.priorStatusId : delivery.statusId}
    }
    // the person replied STOP, or the sms-consent hook says no: not consented, never a failure to retry
    if (reason === "optedOut" || reason === "consentRequired")
        return record("MdsSuppressed", "suppressed", {lastError: error || "No consent for this text"})
    return recordOutcome(h.attempts, {deliveryOutcome: text(out.deliveryOutcome) || "uncertain", sendError: error}, record)
}
// ===== end of P22 =====
// The outcome of a hand-off: a Message-ID sent; retryable again later (until the tries are used); permanent or not-sent
// (refused before any transport) failed; anything else uncertain, for review (design-crosscut CX-DELIVERY: an ambiguous send is never repeated on its own).
function recordOutcome(attempts, out, record) {
    const error = text(out.sendError).slice(0, 255) || null
    if (out.messageId)
        return record("MdsSent", "sent", {
            providerMessageId: String(out.messageId).slice(0, 255),
            emailMessageId: out.emailMessageId || null,
            sentDate: ec.user.nowTimestamp,
            lastError: null
        })
    if (out.deliveryOutcome === "retryable") {
        if (attempts >= limits.tries)
            return record("MdsFailed", "retryable", {
                emailMessageId: out.emailMessageId || null,
                lastError: error || "Not accepted after several tries"
            })
        // one never handed off (its worker stopped first) is due again at once; a refusal backs off
        const minutes = out.retryNow ? 0 : Math.min(limits.maxBackoffMinutes, Math.pow(2, attempts))
        return record("MdsRetry", "retryable", {
            emailMessageId: out.emailMessageId || null,
            nextAttemptDate: new Date(nowMs() + minutes * 60000),
            lastError: error || "The mail server could not be reached; tried again later"
        })
    }
    if (out.deliveryOutcome === "permanent")
        return record("MdsFailed", "permanent", {
            emailMessageId: out.emailMessageId || null,
            lastError: error || "The provider refused it"
        })
    // refused before it reached any transport (send#EmailTemplate's not-sent: no From address, no recipient in the server's
    // allowed domains): nothing went out, so a failure with its reason, never kept as uncertain (BOSS INS-UI-001)
    if (out.deliveryOutcome === "not-sent")
        return record("MdsFailed", "permanent", {
            emailMessageId: out.emailMessageId || null,
            lastError: text(out.notSentReason).slice(0, 255) || error || "Not sent: refused before reaching the mail server"
        })
    return record("MdsUncertain", "uncertain", {
        emailMessageId: out.emailMessageId || null,
        lastError: error || "The provider's acceptance is unknown"
    })
}
// The provider's evidence of an email attempt: the framework's stored message of the attempt's key (send#EmailTemplate writes it,
// committed, as its first step, before it renders and reaches the transport, and marks it sent with its Message-ID after). An
// answer as a hand-off's: sent; refused or not sent, with the message; uncertain with the message when it shows nothing settled
// (a draft or a ready message with no outcome: it may still go, or have gone), so the attempt keeps the message and the mail
// queue sees it as the ledger's; {neverReached} when there is no message of the key. The key is in the message's header block,
// which has no index: the find runs only for a delivery past its lease or a hand-off whose call failed, and is narrowed by the
// delivery's template.
const storedMessage = (emailTemplateId, attemptKey) =>
    Array.from(
        find("moqui.basic.email.EmailMessage", {emailTemplateId})
            .condition("headersString", "like", "%" + ATTEMPT_HEADER + ": " + attemptKey + "%")
            .orderBy("-messageDate,-emailMessageId")
            .limit(1)
            .list()
    )[0]
function storedEvidence(delivery, attemptKey) {
    if (!attemptKey || (delivery.channelEnumId || "MdcEmail") !== "MdcEmail") return null
    const message = storedMessage(delivery.templateKey, attemptKey)
    if (!message) return {neverReached: true}
    if (message.statusId === "ES_SENT" && message.messageId)
        return {messageId: message.messageId, emailMessageId: message.emailMessageId}
    if (message.statusId !== "ES_DRAFT" && ["retryable", "permanent", "not-sent"].includes(message.sendOutcome))
        return {
            deliveryOutcome: message.sendOutcome,
            emailMessageId: message.emailMessageId,
            sendError: text(message.sendError).slice(0, 255) || null
        }
    return {
        deliveryOutcome: "uncertain",
        emailMessageId: message.emailMessageId,
        sendError: "The hand-off began and its outcome was not recorded; the provider's acceptance is unknown"
    }
}
// A delivery still sending past its lease (its worker stopped between the claim and the answer): settled by its last attempt's
// evidence, else uncertain for an authorized review, never sent again on its own. An expired lease is no proof of a refusal.
function reconcileStep(p) {
    const delivery = find(D, {messageDeliveryId: p.deliveryId}).forUpdate(true).one()
    if (!delivery || delivery.statusId !== "MdsSending") return {statusId: delivery?.statusId || null}
    if ((ms(delivery.leaseExpireDate) ?? 0) > nowMs()) return {statusId: delivery.statusId}
    const attempts = Number(delivery.attemptCount || 0)
    const seqId = seqOf(attempts)
    const attemptRow = one(ATTEMPT, {messageDeliveryId: delivery.messageDeliveryId, attemptSeqId: seqId})
    const record = outcomeWriter(delivery, attempts, null, attemptRow ? seqId : null)
    // no stored message was kept for this attempt: nothing can settle it but a review
    const evidence =
        attemptRow?.outcome === "pending-unstored"
            ? null
            : storedEvidence(delivery, attemptRow?.attemptKey || delivery.leaseOwner)
    // never reached the transport: the stalled attempt is fenced off (abandoned: its worker, if it wakes, sends nothing) and the
    // delivery is due again at once, under a new claim
    if (evidence?.neverReached) {
        const lastError = "Not handed off before the worker's lease ended; tried again"
        return attempts >= limits.tries
            ? record("MdsFailed", "abandoned", {lastError})
            : record("MdsRetry", "abandoned", {nextAttemptDate: ec.user.nowTimestamp, lastError})
    }
    if (evidence) return recordOutcome(attempts, evidence, record)
    return record("MdsUncertain", "uncertain", {
        lastError: "The worker stopped after the hand-off began; the provider's acceptance is unknown"
    })
}
// receipt: a provider's later report of a delivery's last hand-off (a delivery report, a bounce): its outcome recorded as an
// attempt's would be, so an accepted one is sent, a refused one failed and an unknown one kept for review.
function receipt(p) {
    const delivery = find(D, {messageDeliveryId: p.deliveryId}).forUpdate(true).one()
    if (!delivery) throw new Error("Unknown delivery " + p.deliveryId)
    const attempts = Number(delivery.attemptCount || 0) + 1
    const record = (statusId, outcome, values = {}) => {
        call(
            "update#" + D,
            Object.assign(
                {
                    messageDeliveryId: delivery.messageDeliveryId,
                    statusId,
                    attemptCount: attempts,
                    leaseOwner: null,
                    leaseExpireDate: null
                },
                values
            )
        )
        call("create#" + ATTEMPT, {
            messageDeliveryId: delivery.messageDeliveryId,
            attemptSeqId: seqOf(attempts),
            attemptDate: ec.user.nowTimestamp,
            outcome: "receipt:" + outcome,
            providerMessageId: values.providerMessageId || null,
            error: values.lastError || null
        })
        return {statusId}
    }
    return recordOutcome(attempts, p.out || {}, record)
}
// The due deliveries, an organization or site at a time in turn (SEC-PFS-107, as the forum's worker): the scopes with any first (at
// most 1,000), then a share of max of each, oldest first; the scopes go in the order of their oldest, and take turns.
function fairDue(max) {
    const due = () =>
        find(D)
            .condition("statusId", "in", ["MdsQueued", "MdsRetry"])
            .condition("nextAttemptDate", "less-equals", ec.user.nowTimestamp)
    const scopes = Array.from(due().selectField("organizationPartyId").selectField("siteId").distinct(true).limit(1000).list())
    const share = Math.max(5, Math.ceil(max / Math.max(1, scopes.length)))
    const byField = (query, field, value) => (value ? query.condition(field, value) : query.condition(field, "is-null", null))
    const groups = scopes
        .map(scope =>
            Array.from(
                byField(byField(due(), "organizationPartyId", scope.organizationPartyId), "siteId", scope.siteId)
                    .orderBy("nextAttemptDate")
                    .orderBy("messageDeliveryId")
                    .limit(share)
                    .list()
            )
        )
        .filter(group => group.length)
        .sort((a, b) => (ms(a[0].nextAttemptDate) ?? 0) - (ms(b[0].nextAttemptDate) ?? 0))
    const out = []
    for (let i = 0; out.length < max && groups.some(group => i < group.length); i++)
        for (const group of groups) if (i < group.length && out.length < max) out.push(group[i])
    return out
}
// run#Deliveries (the run_MessageDeliveries job): first the deliveries left sending past their lease, each settled in its own
// transaction; then the queued and retrying ones that are due, an organization or site at a time in turn, each attempted in its
// own. An uncertain one is never picked. One that fails is logged by its id and the rest go on. {attempted, sent, failed, reconciled}.
function runDeliveries(p) {
    let reconciled = 0
    for (const row of Array.from(
        find(D, {statusId: "MdsSending"})
            .condition("leaseExpireDate", "less-equals", ec.user.nowTimestamp)
            .orderBy("leaseExpireDate")
            .limit(limits.batch)
            .list()
    )) {
        try {
            const lastAttempt = () =>
                one(ATTEMPT, {messageDeliveryId: row.messageDeliveryId, attemptSeqId: seqOf(Number(row.attemptCount || 0))})
            const claimed = lib.map(lastAttempt() || {})
            ec.transaction.runRequireNew(null, "Message delivery " + row.messageDeliveryId + " was not reconciled", () =>
                reconcileStep({deliveryId: row.messageDeliveryId})
            )
            // the message the stopped worker left, as after an attempt
            const left = lastAttempt()?.emailMessageId
            if (left) links().strikeStored(left, codesLeft(claimed, left))
            reconciled++
        } catch (error) {
            ec.message.clearErrors()
            ec.logger.error(
                "Message delivery " + row.messageDeliveryId + " was not reconciled: " + String(error.message).split("\n")[0]
            )
        }
    }
    const due = fairDue(Number(p.limit || limits.batch))
    let sent = 0,
        failed = 0
    for (const row of due) {
        const out = attemptNow(row.messageDeliveryId)
        if (out.statusId === "MdsSent") sent++
        else if (!out.statusId || out.statusId === "MdsFailed") failed++
    }
    return {attempted: due.length, sent, failed, reconciled}
}
// resolve#Delivery (a reviewer's decision on an uncertain delivery): sent (the provider shows it), failed, or tried again.
function resolveDelivery(p) {
    const delivery = find(D, {messageDeliveryId: p.deliveryId}).forUpdate(true).one()
    // P9: a reviewer of the delivery's organization (another's answers as missing)
    if (delivery && p.checkReach !== false && !reviewerReaches(delivery))
        lib.denied("RECORD_UNAVAILABLE", "Delivery " + text(p.deliveryId) + " is not available")
    if (!delivery || delivery.statusId !== "MdsUncertain") throw new Error("Only an uncertain delivery is resolved")
    const states = {sent: "MdsSent", failed: "MdsFailed", retry: "MdsRetry"}
    const statusId = states[p.outcome]
    if (!statusId) throw new Error("Choose sent, failed or retry")
    // the reviewer is answered above, or by the site: the delivery may be a store's or a site's, of no organization of its own
    uncheckedCall("update#" + D, {
        messageDeliveryId: delivery.messageDeliveryId,
        statusId,
        nextAttemptDate: statusId === "MdsRetry" ? ec.user.nowTimestamp : delivery.nextAttemptDate,
        lastError: text(p.note).slice(0, 255) || delivery.lastError,
        leaseOwner: null,
        leaseExpireDate: null,
        // P9: who resolved it, when and why
        resolvedByUserId: ec.user.userId || null,
        resolvedDate: ec.user.nowTimestamp,
        resolutionNote: text(p.note).slice(0, 4000) || null
    })
    return {statusId}
}
// requeue#Delivery (a source's retry of what it sent, impl-sales P10: a quote send to a recipient that failed): a failed or
// waiting delivery queued again from now, in a transaction of its own so the next attempt (each its own) sees it. A sent,
// suppressed or uncertain one is left as it is: an uncertain send is reviewed, never repeated blindly. A person who calls it with
// authorization on reaches the delivery as its reviewer does (reviewerReaches), and has another's answered as a missing one; a
// Mantle service or a site's page that calls it has decided who tries it again.
const outOfReach = delivery =>
    !!delivery && lib.personCall() && !ec.artifactExecution.authzDisabled() && !reviewerReaches(delivery)
function requeue(p) {
    if (outOfReach(one(D, {messageDeliveryId: p.deliveryId}))) return {statusId: null, requeued: false}
    return createApart("mantle.party.MessageServices.requeue#DeliveryStep", {deliveryId: p.deliveryId})
}
function requeueStep(p) {
    if (outOfReach(one(D, {messageDeliveryId: p.deliveryId}))) return {statusId: null, requeued: false}
    const delivery = find(D, {messageDeliveryId: p.deliveryId}).forUpdate(true).one()
    if (!delivery || !["MdsFailed", "MdsRetry"].includes(delivery.statusId))
        return {statusId: delivery?.statusId || null, requeued: false}
    // the caller is answered above, or decides who tries it again: the delivery may be a site's, of no organization of its own
    uncheckedCall("update#" + D, {
        messageDeliveryId: delivery.messageDeliveryId,
        statusId: "MdsQueued",
        nextAttemptDate: ec.user.nowTimestamp
    })
    return {statusId: "MdsQueued", requeued: true}
}
// The deliveries of an event (a source's own view of what went out), newest first.
const ofEvent = eventKey => rows(D, {eventKey}).sort((a, b) => (ms(b.createdDate) ?? 0) - (ms(a.createdDate) ?? 0))

// ===== the mail queue's owner contract (the framework's org.moqui.admin.OperationServices; impl-admin P12) =====
// The ledger owns the attempts of what it sends: a stored message one of its attempts made is never retried or settled beside
// it. It tries a waiting delivery again on its own, so it offers no retry; an uncertain delivery is reconciled by
// resolve#Delivery, with its own permission. A message of no delivery whose links were struck out (MessageLinks.js) is answered
// too, while it is known not to have arrived: a retry sends it with new links when all of them can be made again, and it may be closed.
const stateTexts = {
    MdsQueued: "Queued",
    MdsRetry: "Waiting to be tried again",
    MdsSent: "Sent",
    MdsFailed: "Failed",
    MdsUncertain: "Uncertain: waits for review",
    MdsSuppressed: "Suppressed",
    MdsSending: "Sending"
}
const lastAttemptSeqId = delivery => seqOf(Number(delivery.attemptCount || 0))
// The attempts of these stored messages, by message: the attempt that recorded the message, else the attempt whose key the
// message carries (X-Mantle-Delivery): a pending attempt's message, or one a run left uncertain, is the ledger's all the same.
function attemptsOfMessages(ids) {
    const byMessage = new Map()
    for (const attempt of Array.from(find(ATTEMPT).condition("emailMessageId", "in", ids).list()))
        byMessage.set(attempt.emailMessageId, attempt)
    const rest = ids.filter(id => !byMessage.has(id))
    if (!rest.length) return byMessage
    const keys = new Map()
    for (const message of Array.from(
        find("moqui.basic.email.EmailMessage")
            .condition("emailMessageId", "in", rest)
            .selectField("emailMessageId")
            .selectField("headersString")
            .list()
    )) {
        const key = new RegExp(ATTEMPT_HEADER + ":\\s*([A-Za-z0-9]+)").exec(String(message.headersString || ""))?.[1]
        if (key) keys.set(key, message.emailMessageId)
    }
    if (!keys.size) return byMessage
    for (const attempt of Array.from(find(ATTEMPT).condition("attemptKey", "in", Array.from(keys.keys())).list()))
        byMessage.set(keys.get(attempt.attemptKey), attempt)
    return byMessage
}
const LINKS_REF = "links"
// Those of these messages, which no attempt made, that hold a struck link or code and are known not to have arrived (bounced, or
// reported not delivered by a person), each with whether it may be sent again: when all that was struck out can be made again.
// One whose last send is uncertain is the mail queue's own to settle, and a sign-in message its own to close.
function linkedMessages(ids) {
    if (!ids.length) return []
    const signIn = ec.resource.script("component://framework/service/org/moqui/mail/RelayRules.js").signInTemplates()
    return Array.from(find("moqui.basic.email.EmailMessage").condition("emailMessageId", "in", ids).list())
        .filter(row => row.sendOutcome !== "uncertain" || row.sendSettlement === "notDelivered")
        .filter(row => !signIn.includes(text(row.emailTemplateId)))
        .map(row => row.emailMessageId)
        .filter(id => links().struckOf(id).length)
        .map(emailMessageId => ({emailMessageId, renewable: links().renewable(emailMessageId)}))
}
// The mail queue's retry of such a message, for who manages the queue, at the revision they read.
function resendLinked(p) {
    const refuse = (reasonCode, reason) => ({applied: false, reasonCode, reason})
    const emailMessageId = text(p.emailMessageId)
    if (!ec.user.hasPermission("ADMIN_OPERATION_MANAGE"))
        return refuse("PERMISSION_DENIED", "Sending a message again needs ADMIN_OPERATION_MANAGE")
    if (!linkedMessages([emailMessageId]).length || attemptsOfMessages([emailMessageId]).size)
        return refuse("NOT_FAILED", "Only a message known not to have arrived is sent again")
    ec.message.pushErrors()
    try {
        const out = links().resend(p, true)
        const failure = ec.message.hasError() ? ec.message.getErrorsString() : text(out.sendError)
        return failure ? refuse("SEND_FAILED", "Not sent: " + failure) : {applied: true, ownerStateText: "Sent with new links"}
    } catch (error) {
        const message = String(error.message).split("\n")[0]
        return refuse(["LINK_NOT_KEPT", "STALE_REVISION"].find(code => message.includes(code)) || "SEND_FAILED", message)
    } finally {
        ec.message.clearErrors()
        ec.message.popErrors()
    }
}
// find#MailOutcomeOwners: which of these stored messages are an attempt of a delivery, with the delivery's state.
function mailOutcomeOwners(p) {
    const ids = Array.from(p.emailMessageIdList || [])
        .map(text)
        .filter(Boolean)
        .slice(0, 500)
    if (!ids.length) return {ownerList: []}
    const attemptOf = attemptsOfMessages(ids)
    const linked = linkedMessages(ids.filter(id => !attemptOf.has(id)))
    const attempts = Array.from(attemptOf.entries()).map(([emailMessageId, attempt]) =>
        Object.assign({}, attempt, {emailMessageId})
    )
    const ownerList = linked.map(({emailMessageId, renewable}) => ({
        emailMessageId,
        ownerRef: LINKS_REF,
        ownerStateText: renewable ? "Sent again with new links" : "Its links or codes are not made again",
        retryEligible: renewable,
        reconcileEligible: false,
        // no delivery tries it again, so the queue may close it
        abandonEligible: true,
        selfRetrying: false
    }))
    if (!attempts.length) return {ownerList}
    const deliveries = new Map(
        Array.from(
            find(D)
                .condition("messageDeliveryId", "in", Array.from(new Set(attempts.map(attempt => attempt.messageDeliveryId))))
                .list()
        ).map(delivery => [delivery.messageDeliveryId, delivery])
    )
    for (const attempt of attempts) {
        const delivery = deliveries.get(attempt.messageDeliveryId)
        if (!delivery) continue
        const last = attempt.attemptSeqId === lastAttemptSeqId(delivery)
        ownerList.push({
            emailMessageId: attempt.emailMessageId,
            ownerRef: delivery.messageDeliveryId,
            ownerStateText: (stateTexts[delivery.statusId] || "Kept") + (last ? "" : " (an earlier attempt)"),
            retryEligible: false,
            reconcileEligible: last && delivery.statusId === "MdsUncertain",
            selfRetrying: ["MdsQueued", "MdsRetry", "MdsSending"].includes(delivery.statusId)
        })
    }
    return {ownerList}
}
// recover#OwnedMailOutcome: the reconciliation of an uncertain delivery by its last attempt's message: sent, or notSent (the
// ledger then tries it again itself). A retry of a delivery is never taken: the ledger's own run does that.
function recoverMailOutcome(p) {
    const refuse = (reasonCode, reason) => ({applied: false, reasonCode, reason})
    if (p.action === "retry" && text(p.ownerRef) === LINKS_REF) return resendLinked(p)
    if (p.action === "retry") return refuse("OWNER_RETRIES", "The delivery ledger tries a delivery again on its own")
    if (!["sent", "notSent"].includes(p.action)) throw new Error("Choose sent or notSent")
    if (!ec.user.hasPermission("MESSAGE_DELIVERY_REVIEW"))
        return refuse("PERMISSION_DENIED", "Reviewing deliveries needs MESSAGE_DELIVERY_REVIEW")
    const found = attemptsOfMessages([text(p.emailMessageId)]).get(text(p.emailMessageId))
    const attempt = found?.messageDeliveryId === text(p.ownerRef) ? found : null
    const delivery = attempt ? one(D, {messageDeliveryId: attempt.messageDeliveryId}) : null
    if (!delivery || delivery.statusId !== "MdsUncertain" || attempt.attemptSeqId !== lastAttemptSeqId(delivery))
        return refuse("NOT_UNCERTAIN", "Only the last attempt of an uncertain delivery is reconciled")
    // P9: a reviewer of the delivery's organization
    if (!reviewerReaches(delivery)) return refuse("NOT_UNCERTAIN", "Only the last attempt of an uncertain delivery is reconciled")
    const resolved = resolveDelivery({
        deliveryId: delivery.messageDeliveryId,
        outcome: p.action === "sent" ? "sent" : "retry",
        note: p.reason
    })
    return {applied: true, ownerStateText: stateTexts[resolved.statusId] || ""}
}

const operations = {
    queue,
    attempt,
    reconcile: reconcileStep,
    // whether a claimed attempt may hand off now (the fence), as a stalled worker's would be asked when it wakes
    mayHandOff: p =>
        ec.transaction.runRequireNew(null, "Message delivery " + p.deliveryId + " was not fenced", () => fenceStep(p)).allowed,
    // the claim alone, committed (what a worker leaves when it stops before the hand-off's answer): its attempt's key
    claim: p => {
        const claimed = ec.transaction.runRequireNew(null, "Message delivery " + p.deliveryId + " was not claimed", () =>
            prepareStep(p.deliveryId)
        )
        return {
            statusId: claimed.statusId || null,
            attemptSeqId: claimed.handoff?.attemptSeqId || null,
            attemptKey: claimed.handoff?.attemptKey || null,
            toAddress: claimed.handoff?.toAddress || null
        }
    },
    receipt,
    runDeliveries,
    resolveDelivery,
    mailOutcomeOwners,
    recoverMailOutcome,
    requeue,
    requeueStep
}
;({
    limits,
    ofEvent,
    reviewerReaches,
    stateTexts,
    execute: (op, parameters) => {
        if (!operations[op]) throw new Error("Unknown message delivery operation " + op)
        return operations[op](parameters || {})
    }
})
