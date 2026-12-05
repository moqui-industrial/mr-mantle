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
 *   may give the reply-to (the send's own, over the profile's). resolve#Delivery reaches the deliveries of the reviewer's
 *   organizations (a system administrator every one) and keeps who resolved it, when and why.
 * - Outcomes: a Message-ID is sent; retryable is tried again with backoff (five tries, then failed); permanent is failed;
 *   anything else is uncertain and waits for review: never a blind resend.
 * - Text messages (impl-marketing P22, the channel MdcSms; Comms' owner contract): the attempt hands the source's text to the
 *   framework's org.moqui.SmsServices.send#SmsMessage as a promotional text when the delivery is, from the profile's number, after
 *   the same consent and suppression checks; its answer is the outcome (send#SmsMessage deliveryOutcome): accepted sent, the day's
 *   limit of the number waits for the next day untried, a STOP or the sms-consent hook's no suppressed, a refusal failed, a lost
 *   answer uncertain and never sent again. The framework keeps no row of such a text, so nothing after the hand-off is reported
 *   (F73): DeliveryAnalysis shows hand-off outcomes for SMS.
 * Reads and writes are the authority's own (authorization disabled); only Mantle services call these.
 */
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {find, one, rows, call, ms} = lib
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
const limits = {tries: 5, batch: 200, maxBackoffMinutes: 60}
const text = value => (value == null ? "" : String(value).trim())
const nowMs = () => ms(ec.user.nowTimestamp)

// queue: one delivery per event, recipient, channel and template key (an existing one is answered, never a second);
// sendNow tries it at once in its own transaction. {deliveryId, created, stateEnumId}.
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
    const existing = one(D, key)
    if (existing) return {deliveryId: existing.deliveryId, created: false, stateEnumId: existing.stateEnumId}
    // P6: a sending profile of the delivery's organization (its own when none is given)
    const sendingProfileId = text(p.sendingProfileId) || null
    let organizationPartyId = text(p.organizationPartyId) || null
    if (sendingProfileId) {
        const profile = one("mantle.party.MessageSendingProfile", {sendingProfileId})
        if (!profile) throw new Error("Unknown sending profile " + sendingProfileId)
        if (organizationPartyId && organizationPartyId !== profile.organizationPartyId)
            throw new Error("The sending profile " + sendingProfileId + " is another organization's")
        // P8 (P6 review F172): a promotional delivery goes from a promotional profile or one for both, never a transactional one
        if ((p.transactional === false || p.transactional === "N") && profile.purposeEnumId === "MtpTransactional")
            throw new Error("PROFILE_PURPOSE: The sending profile " + sendingProfileId + " is for transactional messages only")
        organizationPartyId = profile.organizationPartyId
    }
    // the delivery is kept in a transaction of its own, so its attempts (each their own) see it; a source whose event does
    // not hold by then answers suppress from its build
    const made = createApart(
        "create#" + D,
        Object.assign({}, key, {
            sourceEnumId: p.sourceEnumId,
            toAddress: text(p.toAddress) || null,
            siteId: p.siteId || null,
            productStoreId: p.productStoreId || null,
            organizationPartyId,
            sendingProfileId,
            bounceKey: sendingProfileId ? newBounceKey() : null,
            transactional: p.transactional === false || p.transactional === "N" ? "N" : "Y",
            consentJson: p.marketingPurposeEnumId
                ? JSON.stringify(
                      Object.assign(
                          {purposeEnumId: p.marketingPurposeEnumId},
                          text(p.consentContactListId) ? {contactListId: text(p.consentContactListId)} : {},
                          // P9: a topic's delivery within an organization (Marketing's rule), for the address it goes to
                          text(p.consentContactListId) && text(p.consentOrganizationPartyId)
                              ? {
                                    organizationPartyId: text(p.consentOrganizationPartyId),
                                    contactMechId: text(p.consentContactMechId) || null
                                }
                              : {}
                      )
                  )
                : null,
            parametersJson: p.bodyParameters ? JSON.stringify(p.bodyParameters) : null,
            stateEnumId: "MdsQueued",
            attempts: 0,
            nextAttemptDate: ec.user.nowTimestamp,
            createdDate: ec.user.nowTimestamp
        })
    )

    let stateEnumId = "MdsQueued"
    if (p.sendNow === true || p.sendNow === "true") stateEnumId = attemptNow(made.deliveryId).stateEnumId
    return {deliveryId: made.deliveryId, created: true, stateEnumId}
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
        return {stateEnumId: out.stateEnumId || null}
    } catch (error) {
        ec.logger.error("Message delivery " + deliveryId + " attempt failed: " + String(error.message).split("\n")[0])
        return {stateEnumId: null}
    } finally {
        ec.message.clearErrors()
        ec.message.popErrors()
    }
}
// The consent snapshot at the hand-off: transactional, or the marketing purpose's state for the recipient.
// P8: a send's test message (MdsrcCampaignSendTest, impl-marketing P8) is promotional, so every suppression refuses it, and goes only
// to its policy's test allowlist, checked by test#Send: it asks no recipient's consent, and its snapshot says test.
const testSources = ["MdsrcCampaignSendTest"]
function consentOf(delivery) {
    const at = ec.l10n.format(ec.user.nowTimestamp, "yyyy-MM-dd'T'HH:mm:ssZ")
    if (delivery.transactional !== "N") return {transactional: true, at}
    if (testSources.includes(delivery.sourceEnumId)) return {transactional: false, test: true, granted: true, at}
    const queued = lib.json(delivery.consentJson, {}) || {}
    const purposeEnumId = queued.purposeEnumId || "PcpMarketingEmail"
    let granted = false
    try {
        if (queued.contactListId && queued.organizationPartyId) {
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
        queued.contactListId ? {contactListId: queued.contactListId} : {},
        queued.organizationPartyId ? {organizationPartyId: queued.organizationPartyId} : {}
    )
}
// ===== Marketing P9: a topic's consent within an organization (impl-marketing P9; MarketingEligibility.js classifyPeople's rule) =====
// The recipient's consent rows newest first: withdrawn when the purpose's latest global row or latest row of the organization
// withdraws, the topic's latest list row withdraws, or the address's solicitation is refused (a current PartyContactMech of the
// address with allowSolicitation N); else granted when the topic's list row grants (of the purpose, or of none) or the purpose's row
// of the organization (else the global one) grants. A row of another address does not count.
function organizationTopicConsent(delivery, queued, purposeEnumId) {
    const org = queued.organizationPartyId
    const mechId = queued.contactMechId || null
    const forAddress = row => !row.contactMechId || !mechId || row.contactMechId === mechId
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
            row.purposeEnumId === purposeEnumId &&
            (!row.organizationPartyId || row.organizationPartyId === org)
    )
    const global = purposeRows.find(row => !row.organizationPartyId) || null
    const scoped = purposeRows.find(row => row.organizationPartyId === org) || null
    const refused =
        !!mechId &&
        Array.from(
            find("mantle.party.contact.PartyContactMech", {partyId: delivery.recipientPartyId, contactMechId: mechId})
                .conditionDate("fromDate", "thruDate", ec.user.nowTimestamp)
                .list()
        ).some(row => row.allowSolicitation === "N")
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
// attempt#Delivery: the delivery locked; a queued or retrying one is built by its source, its consent snapshotted, and
// handed to send#EmailTemplate; the outcome recorded with the attempt. A sent, failed, suppressed or uncertain one is left.
function attemptStep(p) {
    const delivery = find(D, {deliveryId: p.deliveryId}).forUpdate(true).one()
    if (!delivery || !["MdsQueued", "MdsRetry"].includes(delivery.stateEnumId)) return {stateEnumId: delivery?.stateEnumId}
    const attempts = Number(delivery.attempts || 0) + 1
    const consent = consentOf(delivery)
    const record = (stateEnumId, outcome, values = {}) => {
        call(
            "update#" + D,
            Object.assign({deliveryId: delivery.deliveryId, stateEnumId, attempts, consentJson: JSON.stringify(consent)}, values)
        )
        call("create#" + ATTEMPT, {
            deliveryId: delivery.deliveryId,
            attemptSeqId: String(attempts).padStart(3, "0"),
            attemptDate: ec.user.nowTimestamp,
            outcome,
            providerMessageId: values.providerMessageId || null,
            emailMessageId: values.emailMessageId || null,
            error: values.lastError || null
        })
        return {stateEnumId}
    }
    if (!consent.transactional && !consent.granted)
        return record("MdsSuppressed", "suppressed", {lastError: "No consent for this message"})
    // P6: the sending profile's relay, sender and bounce address; its quiet hours and throttle make the delivery wait, untried,
    // and a profile that is not ready is a retryable outcome (nothing goes out before its readiness)
    let profileSend = {}
    if (delivery.sendingProfileId) {
        // a delivery queued before it had a key (none is sent without one)
        let bounceKey = text(delivery.bounceKey)
        if (!bounceKey) {
            bounceKey = newBounceKey()
            call("update#" + D, {deliveryId: delivery.deliveryId, bounceKey})
        }
        const decided = profiles().forDelivery(delivery.sendingProfileId, delivery.deliveryId, bounceKey)
        if (decided.wait) {
            call("update#" + D, {
                deliveryId: delivery.deliveryId,
                nextAttemptDate: new Date(nowMs() + decided.wait.minutes * 60000),
                lastError: decided.wait.reason
            })
            return {stateEnumId: delivery.stateEnumId}
        }
        if (decided.refuse)
            return recordOutcome(delivery, attempts, {deliveryOutcome: "retryable", sendError: decided.refuse}, record)
        profileSend = decided.send
    }
    const source = one("moqui.basic.Enumeration", {enumId: delivery.sourceEnumId})
    let built
    try {
        // the source's build in a transaction of its own (Commerce F127): one that fails is recorded failed here,
        // where before its error left this attempt's transaction unable to record anything
        built = source?.enumCode
            ? buildApart(source.enumCode, {
                  deliveryId: delivery.deliveryId,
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
    // P22: a text message through the framework's SMS sender
    if (delivery.channelEnumId === "MdcSms") return attemptSms(delivery, attempts, built, toAddress, profileSend, record)
    let out
    try {
        out =
            ec.service
                .sync()
                .name("org.moqui.mail.EmailServices.send#EmailTemplate")
                .parameters({
                    emailTemplateId: delivery.templateKey,
                    toAddresses: toAddress,
                    bodyParameters: built.bodyParameters || {},
                    // a source that makes its own subject (Comms' templates, P6), and the sending profile's relay, sender, reply-to
                    // and VERP bounce address (send#EmailTemplate's per-call values, F17)
                    ...(built.subject ? {subject: built.subject} : {}),
                    ...profileSend,
                    // P9: a source's own reply-to (a Marketing send's), over the profile's
                    ...(built.replyToAddresses ? {replyToAddresses: built.replyToAddresses} : {}),
                    ...(built.extraHeaders ? {extraHeaders: built.extraHeaders} : {}),
                    // a source that makes its own body and attachments (Sales' quote and reminder, impl-sales P10: the issued PDF)
                    ...(built.body ? {body: built.body} : {}),
                    ...(built.bodyText ? {bodyText: built.bodyText} : {}),
                    ...(built.attachments ? {attachments: built.attachments} : {})
                })
                // its own transaction, as the SMS hand-off's: a refusal it notes as an error (no From address) is a rollback
                // there, never of this attempt's record (BOSS INS-UI-001)
                .requireNewTransaction(true)
                .call() || {}
        if (ec.message.hasError()) {
            const message = ec.message.getErrorsString()
            ec.message.clearErrors()
            if (!out.deliveryOutcome) out = Object.assign({}, out, {deliveryOutcome: "permanent", sendError: message})
            // refused before any transport: its reason, else the error it noted
            else if (out.deliveryOutcome === "not-sent" && !text(out.sendError))
                out = Object.assign({}, out, {sendError: text(out.notSentReason) || message})
        }
    } catch (error) {
        ec.message.clearErrors()
        return record("MdsFailed", "permanent", {lastError: ("Not sent: " + String(error.message).split("\n")[0]).slice(0, 255)})
    }
    return recordOutcome(delivery, attempts, out, record)
}
// ===== P22: the SMS channel's hand-off =====
// A text from the source's text (smsText, else its text alternative) through send#SmsMessage, promotional unless the delivery is
// transactional, from the profile's number (else the system's): its answer recorded as the attempt's outcome.
function attemptSms(delivery, attempts, built, toAddress, profileSend, record) {
    const message = text(built.smsText || built.bodyText || built.body)
    if (!message) return record("MdsFailed", "permanent", {lastError: "The text is empty"})
    let out
    ec.message.pushErrors()
    try {
        out =
            ec.service
                .sync()
                .name("org.moqui.SmsServices.send#SmsMessage")
                .parameters({
                    contactNumber: toAddress,
                    message,
                    isPromotional: delivery.transactional === "N",
                    fromNumber: profileSend.fromNumber || null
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
    if (out.successful === true || out.successful === "true")
        return recordOutcome(delivery, attempts, {messageId: text(out.messageId) || "sms:" + delivery.deliveryId}, record)
    const reason = text(out.reasonCode)
    const error = ((reason ? reason + ": " : "") + text(out.errorMessage)).slice(0, 255)
    // the number's day of promotional texts is used: the next day, no try counted
    if (reason === "dailyLimit") {
        const tomorrow = new Date(nowMs())
        tomorrow.setUTCHours(24, 1, 0, 0)
        call("update#" + D, {
            deliveryId: delivery.deliveryId,
            nextAttemptDate: tomorrow,
            lastError: error || "The day's limit of texts"
        })
        return {stateEnumId: delivery.stateEnumId}
    }
    // the person replied STOP, or the sms-consent hook says no: not consented, never a failure to retry
    if (reason === "optedOut" || reason === "consentRequired")
        return record("MdsSuppressed", "suppressed", {lastError: error || "No consent for this text"})
    return recordOutcome(
        delivery,
        attempts,
        {deliveryOutcome: text(out.deliveryOutcome) || "uncertain", sendError: error},
        record
    )
}
// ===== end of P22 =====
// The outcome of a hand-off: a Message-ID sent; retryable again later (until the tries are used); permanent or not-sent
// (refused before any transport) failed; anything else uncertain, for review (design-crosscut CX-DELIVERY: an ambiguous send is never repeated on its own).
function recordOutcome(delivery, attempts, out, record) {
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
        const minutes = Math.min(limits.maxBackoffMinutes, Math.pow(2, attempts))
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
// receipt: a provider's later report of a delivery's last hand-off (a delivery report, a bounce): its outcome recorded as an
// attempt's would be, so an accepted one is sent, a refused one failed and an unknown one kept for review.
function receipt(p) {
    const delivery = find(D, {deliveryId: p.deliveryId}).forUpdate(true).one()
    if (!delivery) throw new Error("Unknown delivery " + p.deliveryId)
    const attempts = Number(delivery.attempts || 0) + 1
    const record = (stateEnumId, outcome, values = {}) => {
        call("update#" + D, Object.assign({deliveryId: delivery.deliveryId, stateEnumId, attempts}, values))
        call("create#" + ATTEMPT, {
            deliveryId: delivery.deliveryId,
            attemptSeqId: String(attempts).padStart(3, "0"),
            attemptDate: ec.user.nowTimestamp,
            outcome: "receipt:" + outcome,
            providerMessageId: values.providerMessageId || null,
            error: values.lastError || null
        })
        return {stateEnumId}
    }
    return recordOutcome(delivery, attempts, p.out || {}, record)
}
// run#Deliveries (the run_MessageDeliveries job): queued and retrying deliveries that are due, oldest first, each in its
// own transaction; an uncertain one is never picked. {attempted, sent, failed}.
function runDeliveries(p) {
    const due = Array.from(
        find(D)
            .condition("stateEnumId", "in", ["MdsQueued", "MdsRetry"])
            .condition("nextAttemptDate", "less-equals", ec.user.nowTimestamp)
            .orderBy("nextAttemptDate")
            .limit(Number(p.limit || limits.batch))
            .list()
    )
    let sent = 0,
        failed = 0
    for (const row of due) {
        const out = attemptNow(row.deliveryId)
        if (out.stateEnumId === "MdsSent") sent++
        else if (!out.stateEnumId || out.stateEnumId === "MdsFailed") failed++
    }
    return {attempted: due.length, sent, failed}
}
// resolve#Delivery (a reviewer's decision on an uncertain delivery): sent (the provider shows it), failed, or tried again.
function resolveDelivery(p) {
    const delivery = find(D, {deliveryId: p.deliveryId}).forUpdate(true).one()
    // P9: a reviewer of the delivery's organization (another's answers as missing)
    if (delivery && p.checkReach !== false && !reviewerReaches(delivery))
        lib.denied("RECORD_UNAVAILABLE", "Delivery " + text(p.deliveryId) + " is not available")
    if (!delivery || delivery.stateEnumId !== "MdsUncertain") throw new Error("Only an uncertain delivery is resolved")
    const states = {sent: "MdsSent", failed: "MdsFailed", retry: "MdsRetry"}
    const stateEnumId = states[p.outcome]
    if (!stateEnumId) throw new Error("Choose sent, failed or retry")
    call("update#" + D, {
        deliveryId: delivery.deliveryId,
        stateEnumId,
        nextAttemptDate: stateEnumId === "MdsRetry" ? ec.user.nowTimestamp : delivery.nextAttemptDate,
        lastError: text(p.note).slice(0, 255) || delivery.lastError,
        // P9: who resolved it, when and why
        resolvedByUserId: ec.user.userId || null,
        resolvedDate: ec.user.nowTimestamp,
        resolutionNote: text(p.note).slice(0, 4000) || null
    })
    return {stateEnumId}
}
// requeue#Delivery (a source's retry of what it sent, impl-sales P10: a quote send to a recipient that failed): a failed or
// waiting delivery queued again from now, in a transaction of its own so the next attempt (each its own) sees it. A sent,
// suppressed or uncertain one is left as it is: an uncertain send is reviewed, never repeated blindly.
function requeue(p) {
    return createApart("mantle.party.MessageServices.requeue#DeliveryStep", {deliveryId: p.deliveryId})
}
function requeueStep(p) {
    const delivery = find(D, {deliveryId: p.deliveryId}).forUpdate(true).one()
    if (!delivery || !["MdsFailed", "MdsRetry"].includes(delivery.stateEnumId))
        return {stateEnumId: delivery?.stateEnumId || null, requeued: false}
    call("update#" + D, {deliveryId: delivery.deliveryId, stateEnumId: "MdsQueued", nextAttemptDate: ec.user.nowTimestamp})
    return {stateEnumId: "MdsQueued", requeued: true}
}
// The deliveries of an event (a source's own view of what went out), newest first.
const ofEvent = eventKey => rows(D, {eventKey}).sort((a, b) => (ms(b.createdDate) ?? 0) - (ms(a.createdDate) ?? 0))

// ===== the mail queue's owner contract (the framework's org.moqui.admin.OperationServices; impl-admin P12) =====
// The ledger owns the attempts of what it sends: a stored message one of its attempts made is never retried or settled beside
// it. It tries a waiting delivery again on its own, so it offers no retry; an uncertain delivery is reconciled by
// resolve#Delivery, with its own permission.
const stateTexts = {
    MdsQueued: "Queued",
    MdsRetry: "Waiting to be tried again",
    MdsSent: "Sent",
    MdsFailed: "Failed",
    MdsUncertain: "Uncertain: waits for review",
    MdsSuppressed: "Suppressed"
}
const lastAttemptSeqId = delivery => String(Number(delivery.attempts || 0)).padStart(3, "0")
// find#MailOutcomeOwners: which of these stored messages are an attempt of a delivery, with the delivery's state.
function mailOutcomeOwners(p) {
    const ids = Array.from(p.emailMessageIdList || [])
        .map(text)
        .filter(Boolean)
        .slice(0, 500)
    if (!ids.length) return {ownerList: []}
    const attempts = Array.from(find(ATTEMPT).condition("emailMessageId", "in", ids).list())
    if (!attempts.length) return {ownerList: []}
    const deliveries = new Map(
        Array.from(
            find(D)
                .condition("deliveryId", "in", Array.from(new Set(attempts.map(attempt => attempt.deliveryId))))
                .list()
        ).map(delivery => [delivery.deliveryId, delivery])
    )
    const ownerList = []
    for (const attempt of attempts) {
        const delivery = deliveries.get(attempt.deliveryId)
        if (!delivery) continue
        const last = attempt.attemptSeqId === lastAttemptSeqId(delivery)
        ownerList.push({
            emailMessageId: attempt.emailMessageId,
            ownerRef: delivery.deliveryId,
            ownerStateText: (stateTexts[delivery.stateEnumId] || "Kept") + (last ? "" : " (an earlier attempt)"),
            retryEligible: false,
            reconcileEligible: last && delivery.stateEnumId === "MdsUncertain",
            selfRetrying: ["MdsQueued", "MdsRetry"].includes(delivery.stateEnumId)
        })
    }
    return {ownerList}
}
// recover#OwnedMailOutcome: the reconciliation of an uncertain delivery by its last attempt's message: sent, or notSent (the
// ledger then tries it again itself). A retry is never taken: the ledger's own run does that.
function recoverMailOutcome(p) {
    const refuse = (reasonCode, reason) => ({applied: false, reasonCode, reason})
    if (p.action === "retry") return refuse("OWNER_RETRIES", "The delivery ledger tries a delivery again on its own")
    if (!["sent", "notSent"].includes(p.action)) throw new Error("Choose sent or notSent")
    if (!ec.user.hasPermission("MESSAGE_DELIVERY_REVIEW"))
        return refuse("PERMISSION_DENIED", "Reviewing deliveries needs MESSAGE_DELIVERY_REVIEW")
    const attempt = one(ATTEMPT, {deliveryId: text(p.ownerRef), emailMessageId: text(p.emailMessageId)})
    const delivery = attempt ? one(D, {deliveryId: attempt.deliveryId}) : null
    if (!delivery || delivery.stateEnumId !== "MdsUncertain" || attempt.attemptSeqId !== lastAttemptSeqId(delivery))
        return refuse("NOT_UNCERTAIN", "Only the last attempt of an uncertain delivery is reconciled")
    // P9: a reviewer of the delivery's organization
    if (!reviewerReaches(delivery)) return refuse("NOT_UNCERTAIN", "Only the last attempt of an uncertain delivery is reconciled")
    const resolved = resolveDelivery({
        deliveryId: delivery.deliveryId,
        outcome: p.action === "sent" ? "sent" : "retry",
        note: p.reason
    })
    return {applied: true, ownerStateText: stateTexts[resolved.stateEnumId] || ""}
}

const operations = {
    queue,
    attempt: attemptStep,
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
