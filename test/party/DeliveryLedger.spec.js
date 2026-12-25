// The one outbound delivery ledger (design-crosscut CX-DELIVERY, X8; mr-pass impl-shop P6, F24; mantle.party.MessageServices
// over MessageDeliveries.js): one delivery per event, recipient, channel and template, sent once whatever the retries; the
// consent snapshot taken at the hand-off (a transactional notice's, a marketing message's granted or not, which suppresses
// it); a retryable outcome waits for the job, and an uncertain one is kept for review and never sent again on its own.
// Standalone: spec-local parties, templates and source. Run: ./moq test mr-mantle --spec DeliveryLedger
const M = "mantle.party.MessageServices."
const capture = ec.factory.getTool("MailCapture")
const ids = {source: "MdsrcSpecLedger", sent: "MDL_SENT", down: "MDL_DOWN", buyer: "MDL_BUYER", reader: "MDL_READER"}
const one = (entity, fields) => ec.entity.find(entity).condition(fields).disableAuthz().one()
const list = (entity, fields) => Array.from(ec.entity.find(entity).condition(fields).disableAuthz().list())
// the captured sends to this spec's addresses: the capture is the server's, so mail an earlier spec's service worker sends late is
// in its count() too
const ledgerAddress = to => String(to).endsWith("@ledger.example.test")
const ledgerSends = () => Array.from(capture.getMessages()).filter(m => Array.from(m.toList || []).some(ledgerAddress)).length
const queue = values =>
    call(
        M + "queue#Delivery",
        Object.assign({sourceEnumId: ids.source, templateKey: ids.sent, bodyParameters: {title: "Spec notice"}}, values)
    )

const deliveryFixture = ec.resource.script("component://mr-mantle/test/party/DeliveryFixtures.js")
let deliveryGrant

spec({
    setupSpec() {
        capture.enable()
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        deliveryGrant = deliveryFixture.grantAdminTemplate()
        call("create#moqui.basic.Enumeration", {
            enumId: ids.source,
            enumTypeId: "MessageDeliverySource",
            description: "Spec ledger source"
        })
        call("create#moqui.basic.email.EmailServer", {
            emailServerId: "MDL_SMTP",
            smtpHost: "127.0.0.1",
            smtpPort: "9",
            smtpStartTls: "N"
        })
        // a server no one can reach: a send to it is retryable (nothing was sent)
        call("create#moqui.basic.email.EmailServer", {
            emailServerId: "MDL_NOWHERE",
            smtpHost: "mail.nowhere.invalid",
            smtpPort: "25",
            smtpStartTls: "N"
        })
        for (const [emailTemplateId, emailServerId] of [
            [ids.sent, "MDL_SMTP"],
            [ids.down, "MDL_NOWHERE"]
        ])
            call("create#moqui.basic.email.EmailTemplate", {
                emailTemplateId,
                emailServerId,
                fromAddress: "notices@ledger.example.test",
                subject: "Ledger " + emailTemplateId,
                bodyScreenLocation: "component://framework/screen/ScreenRenderEmail.xml"
            })
        for (const partyId of [ids.buyer, ids.reader]) {
            call("create#mantle.party.Party", {partyId, partyTypeEnumId: "PtyPerson"})
            call("create#mantle.party.Person", {partyId, firstName: "Ledger", lastName: partyId})
        }
        call("mantle.party.ConsentServices.store#PartyConsent", {
            partyId: ids.reader,
            purposeEnumId: "PcpMarketingEmail",
            statusId: "PconGranted"
        })
    },
    cleanupSpec() {
        deliveryFixture.remove(deliveryGrant)
        ec.artifactExecution.enableAuthz()
        capture.reset()
    }
})

feature("one delivery per event and recipient, sent once; a transactional notice's consent snapshot", {
    when() {
        capture.clear()
        const key = {eventKey: "spec:order-1", recipientPartyId: ids.buyer, toAddress: "buyer@ledger.example.test"}
        const first = queue(Object.assign({sendNow: true}, key))
        const again = queue(Object.assign({sendNow: true}, key))
        const tried = call(M + "attempt#Delivery", {deliveryId: first.deliveryId})
        return {first, again, tried, rows: list("mantle.party.MessageDelivery", {eventKey: key.eventKey}), sent: ledgerSends()}
    },
    then({first, again, tried, rows, sent}) {
        first.created == true && first.statusId == "MdsSent"
        again.created == false && again.deliveryId == first.deliveryId
        tried.statusId == "MdsSent"
        rows.length == 1
        sent == 1
        JSON.parse(rows[0].consentJson).transactional == true
        rows[0].providerMessageId != null
    }
})

feature("a message of no organization is sent at once when a user held to their organizations queues it", {
    when() {
        const grants = ec.resource.script("component://mr-mantle/test/ServiceGrants.js")
        const scope = ec.resource.script("component://mr-mantle/test/party/RecordScopeFixtures.js")("MDLQ", "Ledger queue")
        const organizationPartyId = "MDLQ_ORG"
        scope.organization(organizationPartyId, "Ledger queue")
        scope.grants()
        const username = scope.user("STAFF", [organizationPartyId], ["MESSAGE_DELIVERY_REVIEW"], "MDLQ_USER_GRANT")
        grants.services(username, ["queue#Delivery", "resolve#Delivery", "requeue#Delivery", "requeue#DeliveryStep"].map(name => M + name))
        const queued = grants.granted(username, () =>
            queue({eventKey: "spec:notice-1", recipientPartyId: ids.buyer, toAddress: "notice@ledger.example.test", sendNow: true})
        )
        login("john.doe")
        const messageDeliveryId = queued.deliveryId
        const delivery = one("mantle.party.MessageDelivery", {messageDeliveryId})
        const attempts = list("mantle.party.MessageDeliveryAttempt", {messageDeliveryId}).map(row => row.outcome)
        // one of their organization's store whose outcome is not known: they record it, and try it again
        scope.system(() => {
            scope.make("mantle.product.store.ProductStore", {productStoreId: "MDLQ_STORE", storeName: "Ledger queue", organizationPartyId})
            call("update#mantle.party.MessageDelivery", {messageDeliveryId, productStoreId: "MDLQ_STORE", statusId: "MdsUncertain"})
        })
        const later = grants.granted(username, () => [
            call(M + "resolve#Delivery", {deliveryId: messageDeliveryId, outcome: "failed", note: "Not at the provider"}).statusId,
            call(M + "requeue#Delivery", {deliveryId: messageDeliveryId}).statusId
        ])
        login("john.doe")
        // one of another organization is a missing one to them; the last update is for the runs of the features below too
        scope.system(() => {
            scope.organization("MDLQ_OTHER", "Ledger queue other")
            call("update#mantle.party.MessageDelivery", {messageDeliveryId, statusId: "MdsFailed", organizationPartyId: "MDLQ_OTHER"})
        })
        const others = grants.granted(username, () =>
            ["requeue#Delivery", "requeue#DeliveryStep"].map(name => call(M + name, {deliveryId: messageDeliveryId}).statusId ?? null))
        login("john.doe")
        const kept = one("mantle.party.MessageDelivery", {messageDeliveryId}).statusId
        return {queued, delivery, attempts, later, others, kept}
    },
    then({queued, delivery, attempts, later, others, kept}) {
        others == [null, null] && kept == "MdsFailed"
        later == ["MdsFailed", "MdsQueued"]
        queued.statusId == "MdsSent"
        delivery.organizationPartyId == null && delivery.statusId == "MdsSent"
        attempts == ["sent"]
    }
})

feature("a marketing message is sent only with its consent, which its snapshot keeps", {
    when() {
        const marketing = {transactional: false, marketingPurposeEnumId: "PcpMarketingEmail", sendNow: true}
        const without = queue(
            Object.assign(
                {eventKey: "spec:news-1", recipientPartyId: ids.buyer, toAddress: "buyer@ledger.example.test"},
                marketing
            )
        )
        const granted = queue(
            Object.assign(
                {eventKey: "spec:news-1", recipientPartyId: ids.reader, toAddress: "reader@ledger.example.test"},
                marketing
            )
        )
        return {
            without: one("mantle.party.MessageDelivery", {messageDeliveryId: without.deliveryId}),
            granted: one("mantle.party.MessageDelivery", {messageDeliveryId: granted.deliveryId})
        }
    },
    then({without, granted}) {
        without.statusId == "MdsSuppressed"
        JSON.parse(without.consentJson).granted == false
        granted.statusId == "MdsSent"
        JSON.parse(granted.consentJson).granted == true
    }
})

feature("a retryable outcome waits for the job; an uncertain one is kept for review and never resent", {
    when() {
        capture.disable()
        const retry = queue({
            eventKey: "spec:order-2",
            recipientPartyId: ids.buyer,
            toAddress: "buyer@ledger.example.test",
            templateKey: ids.down,
            sendNow: true
        })
        capture.enable()
        const waiting = one("mantle.party.MessageDelivery", {messageDeliveryId: retry.deliveryId})
        // a sent notice the provider later reports it cannot confirm
        const sent = queue({
            eventKey: "spec:order-3",
            recipientPartyId: ids.buyer,
            toAddress: "buyer@ledger.example.test",
            sendNow: true
        })
        call(M + "record#DeliveryReceipt", {
            deliveryId: sent.deliveryId,
            out: {deliveryOutcome: "uncertain", sendError: "The provider lost the session"}
        })
        capture.clear()
        const job = call(M + "run#Deliveries", {limit: 50})
        const uncertain = one("mantle.party.MessageDelivery", {messageDeliveryId: sent.deliveryId})
        const resolved = call(M + "resolve#Delivery", {
            deliveryId: sent.deliveryId,
            outcome: "sent",
            note: "The provider's log shows it"
        })
        return {
            waiting,
            job,
            uncertain,
            resent: ledgerSends(),
            resolved,
            attempts: list("mantle.party.MessageDeliveryAttempt", {messageDeliveryId: sent.deliveryId})
        }
    },
    then({waiting, job, uncertain, resent, resolved, attempts}) {
        waiting.statusId == "MdsRetry"
        waiting.nextAttemptDate != null
        waiting.lastError != null
        uncertain.statusId == "MdsUncertain"
        resent == 0
        resolved.statusId == "MdsSent"
        attempts.length == 2
    }
})

// The framework's mail queue (org.moqui.admin.OperationServices; mr-boss impl-admin P12): the ledger answers for the stored
// messages its attempts made, so the queue offers no retry beside the ledger's own and reconciles an uncertain one through it.
feature("the mail queue leaves the ledger's messages to the ledger, and reconciles an uncertain one through it", {
    when() {
        const O = "org.moqui.admin.OperationServices."
        const outcome = emailMessageId => call(O + "find#MailOutcomes", {emailMessageId, state: "all"}).outcomeList[0]
        capture.disable()
        const waiting = queue({
            eventKey: "spec:order-9",
            recipientPartyId: ids.buyer,
            toAddress: "buyer@ledger.example.test",
            templateKey: ids.down,
            sendNow: true
        })
        capture.enable()
        capture.clear()
        const attempt = one("mantle.party.MessageDeliveryAttempt", {messageDeliveryId: waiting.deliveryId, attemptSeqId: "001"})
        const listed = outcome(attempt.emailMessageId)
        const retried = call(O + "retry#MailOutcome", {emailMessageId: attempt.emailMessageId, expectedRevision: listed.revision})
        // the same hand-off lost part way: the delivery and its message are uncertain
        call("update#mantle.party.MessageDelivery", {messageDeliveryId: waiting.deliveryId, statusId: "MdsUncertain"})
        call("update#moqui.basic.email.EmailMessage", {emailMessageId: attempt.emailMessageId, sendOutcome: "uncertain"})
        const uncertain = outcome(attempt.emailMessageId)
        const again = call(O + "retry#MailOutcome", {
            emailMessageId: attempt.emailMessageId,
            expectedRevision: uncertain.revision
        })
        const settled = call(O + "reconcile#MailOutcome", {
            emailMessageId: attempt.emailMessageId,
            resolution: "delivered",
            reason: "The provider's log shows it",
            expectedRevision: uncertain.revision
        })
        // a forum notice is a delivery of the ledger too (decision R11): the forum registers no owner of its own
        const forumOwner = one("moqui.server.MailOutcomeOwner", {ownerKey: "forumDeliveries"})
        return {
            listed,
            retried,
            uncertain,
            again,
            settled,
            forumOwner,
            sends: ledgerSends(),
            delivery: one("mantle.party.MessageDelivery", {messageDeliveryId: waiting.deliveryId}),
            message: one("moqui.basic.email.EmailMessage", {emailMessageId: attempt.emailMessageId})
        }
    },
    then(r) {
        r.listed.ownerKind === "registered"
        r.listed.ownerKey === "mantleDeliveryLedger"
        r.listed.ownerRef === r.delivery.messageDeliveryId
        r.listed.state === "retryable"
        r.listed.retryEligible === false
        r.listed.abandonEligible === false
        r.retried.applied === false
        r.retried.reasonCode === "OWNER_RETRIES"
        r.uncertain.reconcileEligible === true
        r.again.reasonCode === "RECONCILE_REQUIRED"
        r.settled.applied === true
        // the ledger's own record is the ledger's (resolve#Delivery); the stored message is never marked Sent by a person:
        // it keeps what the transport left, with the settlement beside it
        r.delivery.statusId === "MdsSent"
        r.settled.state === "settled"
        r.message.statusId === "ES_READY"
        r.message.sendOutcome === "uncertain"
        r.message.sendSettlement === "delivered"
        r.forumOwner == null
        r.sends === 0
    }
})

// impl-marketing P8 (F13): a source's build gives its own subject, body and text alternative, which go out as given (the subject is
// never expanded again); a promotional delivery never names a transactional-only sending profile
feature("a source's own subject, body and text go out as given; a promotional delivery refuses a transactional profile", {
    when() {
        capture.clear()
        const base = "dbresource://mantle/spec-ledger/own/"
        ec.resource.getLocationReference(base + "body.html.fancy-locked").putText("<p>Own body for ${firstName}</p>")
        ec.resource.getLocationReference(base + "text.fancy-locked").putText("Own text for ${firstName}")
        call("create#mantle.party.Party", {partyId: "MDL_ORG", partyTypeEnumId: "PtyOrganization"})
        call("create#mantle.party.MessageTemplate", {
            messageTemplateId: "MDL_OWN",
            organizationPartyId: "MDL_ORG",
            templateName: "Own content",
            channelEnumId: "MdcEmail",
            purposeEnumId: "MtpTransactional",
            emailTemplateId: ids.sent,
            fromDate: new Date(Date.now() - 86400000)
        })
        call("create#mantle.party.MessageTemplateContent", {
            messageTemplateId: "MDL_OWN",
            contentSeqId: "001",
            // the escape is the literal text ${own}: what the source answers is never a template again
            subject: "Own \\${own} for ${firstName}",
            bodyLocation: base + "body.html.fancy-locked",
            bodyTextLocation: base + "text.fancy-locked",
            variablesJson: JSON.stringify([{name: "firstName", label: "First name", fallback: "you"}]),
            fromDate: new Date(Date.now() - 86400000)
        })
        const own = queue({
            sourceEnumId: "MdsrcMessageTemplate",
            eventKey: "spec:own-1",
            recipientPartyId: ids.buyer,
            toAddress: "buyer@ledger.example.test",
            organizationPartyId: "MDL_ORG",
            bodyParameters: {firstName: "Lee"},
            sendNow: true
        })
        const message = Array.from(capture.getMessages()).find(m =>
            Array.from(m.toList || []).includes("buyer@ledger.example.test")
        )
        call("create#mantle.party.MessageSendingProfile", {
            messageSendingProfileId: "MDL_NOTICES",
            organizationPartyId: "MDL_ORG",
            channelEnumId: "MdcEmail",
            emailServerId: "MDL_SMTP",
            fromAddress: "notices@ledger.example.test",
            purposeEnumId: "MtpTransactional",
            fromDate: new Date(Date.now() - 86400000)
        })
        let refused = ""
        try {
            queue({
                eventKey: "spec:promo-1",
                recipientPartyId: ids.reader,
                toAddress: "reader@ledger.example.test",
                sendingProfileId: "MDL_NOTICES",
                transactional: false,
                marketingPurposeEnumId: "PcpMarketingEmail"
            })
        } catch (error) {
            refused = String(error.message)
        }
        ec.message.clearErrors()
        return {own, message: message || {}, refused, promo: list("mantle.party.MessageDelivery", {eventKey: "spec:promo-1"})}
    },
    then({own, message, refused, promo}) {
        own.statusId == "MdsSent"
        message.subject == "Own ${own} for Lee"
        String(message.body).includes("Own body for Lee")
        refused.includes("PROFILE_PURPOSE")
        promo.length == 0
    }
})

// Marketing P9: a topic's delivery within an organization (a Marketing send's recipient) reads Marketing's evidenced rule: the purpose
// granted in the organization admits it without a list row, a global withdrawal refuses it; the same topic delivery queued without an
// organization keeps the list's own rule (no list row, no consent). The delivery carries its organization.
feature("a topic's delivery within an organization reads the organization's consent; one without keeps the list's rule", {
    when() {
        call("create#mantle.party.Party", {partyId: "MDL_ORG9", partyTypeEnumId: "PtyOrganization"})
        call("create#mantle.marketing.contact.ContactList", {
            contactListId: "MDL_TOPIC",
            contactListName: "Ledger topic",
            contactListTypeEnumId: "NEWSLETTER",
            ownerPartyId: "MDL_ORG9"
        })
        for (const [partyId, statusId, organizationPartyId] of [
            ["MDL_GRANTED", "PconGranted", "MDL_ORG9"],
            ["MDL_WITHDRAWN", "PconGranted", "MDL_ORG9"]
        ]) {
            call("create#mantle.party.Party", {partyId, partyTypeEnumId: "PtyPerson"})
            call("create#mantle.party.PartyConsent", {
                partyId,
                purposeEnumId: "PcpMarketingEmail",
                organizationPartyId,
                statusId,
                consentDate: new Date(Date.now() - 86400000),
                sourceEnumId: "PcsForm"
            })
        }
        // a later global withdrawal, which an organization's grant never undoes
        call("create#mantle.party.PartyConsent", {
            partyId: "MDL_WITHDRAWN",
            purposeEnumId: "PcpMarketingEmail",
            statusId: "PconWithdrawn",
            consentDate: new Date(Date.now() - 3600000),
            sourceEnumId: "PcsForm"
        })
        const topicDelivery = (eventKey, partyId, organization) =>
            queue({
                eventKey,
                recipientPartyId: partyId,
                toAddress: partyId.toLowerCase() + "@ledger.example.test",
                transactional: false,
                marketingPurposeEnumId: "PcpMarketingEmail",
                consentContactListId: "MDL_TOPIC",
                organizationPartyId: "MDL_ORG9",
                ...(organization ? {consentOrganizationPartyId: "MDL_ORG9"} : {}),
                sendNow: true
            })
        const granted = topicDelivery("spec:topic-org-1", "MDL_GRANTED", true)
        const withdrawn = topicDelivery("spec:topic-org-2", "MDL_WITHDRAWN", true)
        const legacy = topicDelivery("spec:topic-list-1", "MDL_GRANTED", false)
        const row = one("mantle.party.MessageDelivery", {messageDeliveryId: granted.deliveryId})
        return {granted, withdrawn, legacy, row, consent: JSON.parse(row.consentJson || "{}")}
    },
    then({granted, withdrawn, legacy, row, consent}) {
        granted.statusId == "MdsSent"
        row.organizationPartyId == "MDL_ORG9"
        consent.organizationPartyId == "MDL_ORG9"
        consent.granted == true
        withdrawn.statusId == "MdsSuppressed"
        legacy.statusId == "MdsSuppressed"
    }
})

// BOSS INS-UI-001: a message send#EmailTemplate refuses before it reaches any transport answers deliveryOutcome not-sent with
// its reason: nothing went out, so the delivery is failed with that reason, never kept as uncertain for review. Both the
// refusal that adds an error (no From address) and the one that adds none (no recipient in the server's allowed domains).
feature("a message refused before it is sent is a failed delivery with the reason, not an uncertain one", {
    when() {
        call("create#moqui.basic.email.EmailServer", {
            emailServerId: "MDL_DOMAINS",
            smtpHost: "127.0.0.1",
            smtpPort: "9",
            smtpStartTls: "N",
            allowedToDomains: "allowed.example.test"
        })
        for (const [emailTemplateId, emailServerId, fromAddress] of [
            ["MDL_NOFROM", "MDL_SMTP", ""],
            ["MDL_FILTERED", "MDL_DOMAINS", "notices@ledger.example.test"]
        ])
            call("create#moqui.basic.email.EmailTemplate", {
                emailTemplateId,
                emailServerId,
                fromAddress,
                subject: "Ledger " + emailTemplateId,
                bodyScreenLocation: "component://framework/screen/ScreenRenderEmail.xml"
            })
        capture.clear()
        const send = (eventKey, templateKey) =>
            one("mantle.party.MessageDelivery", {
                messageDeliveryId: queue({
                    eventKey,
                    templateKey,
                    recipientPartyId: ids.buyer,
                    toAddress: "buyer@ledger.example.test",
                    sendNow: true
                }).deliveryId
            })
        return {
            noFrom: send("spec:refused-1", "MDL_NOFROM"),
            filtered: send("spec:refused-2", "MDL_FILTERED"),
            sent: ledgerSends()
        }
    },
    then({noFrom, filtered, sent}) {
        sent == 0
        noFrom.statusId == "MdsFailed"
        String(noFrom.lastError).includes("From address is empty")
        filtered.statusId == "MdsFailed"
        String(filtered.lastError).includes("allowed")
    }
})

// plans/archive/Data-Model-Review.md M7: an attempt's identity is committed before the hand-off (the claim: the delivery sending under a
// lease, the attempt's row pending with its key, which goes out in the message's X-Mantle-Delivery header). A worker that stops
// before the answer is recorded leaves a delivery sending past its lease, which run#Deliveries settles by the stored message of
// the key: sent with its Message-ID, never sent again; a message whose acceptance is unknown, uncertain for review; no message at
// all (the transport never reached), tried again.
feature(
    "a delivery left sending is settled by its stored message, kept for review without one, or tried again when never handed off",
    {
        when() {
            const ledger = ec.resource.script("component://mr-mantle/service/mantle/party/MessageDeliveries.js")
            const D = "mantle.party.MessageDelivery"
            // a claim committed, then the worker gone: its lease ended
            const claimOf = eventKey => {
                const queued = queue({eventKey, recipientPartyId: ids.buyer, toAddress: "buyer@ledger.example.test"})
                const claimed = ledger.execute("claim", {deliveryId: queued.deliveryId})
                return Object.assign({deliveryId: queued.deliveryId}, claimed)
            }
            const expire = deliveryId => call("update#" + D, {messageDeliveryId: deliveryId, leaseExpireDate: new Date(Date.now() - 60000)})
            const handOff = claimed =>
                call("org.moqui.mail.EmailServices.send#EmailTemplate", {
                    emailTemplateId: ids.sent,
                    toAddresses: claimed.toAddress,
                    bodyParameters: {title: "Your code is 48213377"},
                    extraHeaders: {"X-Mantle-Delivery": claimed.attemptKey}
                })
            capture.clear()
            // accepted by the provider, the answer never recorded
            const accepted = claimOf("spec:lost-1")
            const sending = one(D, {messageDeliveryId: accepted.deliveryId})
            const pending = one("mantle.party.MessageDeliveryAttempt", {messageDeliveryId: accepted.deliveryId, attemptSeqId: "001"})
            // the claim of a message with a code keeps the code's digest
            call("update#mantle.party.MessageDeliveryAttempt", {
                messageDeliveryId: accepted.deliveryId,
                attemptSeqId: "001",
                secretDigests: ec.user.singleUseCodeHash(accepted.attemptKey + ":48213377")
            })
            const handed = handOff(accepted)
            // the hand-off began, its acceptance unknown (the stored message ready, no outcome)
            const unknown = claimOf("spec:lost-2")
            // what send#EmailTemplate leaves when the transport is reached and no answer is written: ready, no outcome
            call("create#moqui.basic.email.EmailMessage", {
                emailMessageId: "MDL_LOST_2",
                statusId: "ES_READY",
                emailTemplateId: ids.sent,
                toAddresses: unknown.toAddress,
                headersString: "X-Mantle-Delivery: " + unknown.attemptKey + "\r\n"
            })
            // never handed off
            const never = claimOf("spec:lost-3")
            // a run before the lease ends leaves them
            const early = call(M + "run#Deliveries", {limit: 50})
            const stillSending = one(D, {messageDeliveryId: accepted.deliveryId}).statusId
            for (const row of [accepted, unknown, never]) expire(row.deliveryId)
            const sendsBefore = ledgerSends()
            const run = call(M + "run#Deliveries", {limit: 50})
            const settled = one("mantle.party.MessageDeliveryAttempt", {messageDeliveryId: accepted.deliveryId, attemptSeqId: "001"})
            return {
                settled,
                kept: one("moqui.basic.email.EmailMessage", {emailMessageId: settled.emailMessageId}),
                accepted,
                sending,
                pending,
                handed,
                early,
                stillSending,
                run,
                sentRow: one(D, {messageDeliveryId: accepted.deliveryId}),
                unknownRow: one(D, {messageDeliveryId: unknown.deliveryId}),
                neverRow: one(D, {messageDeliveryId: never.deliveryId}),
                neverAttempts: list("mantle.party.MessageDeliveryAttempt", {messageDeliveryId: never.deliveryId}),
                resent: ledgerSends() - sendsBefore
            }
        },
        then(r) {
            r.accepted.statusId == "MdsSending"
            r.sending.leaseOwner == r.accepted.attemptKey && r.sending.leaseExpireDate != null
            r.sending.attemptCount == 1 && r.sending.lastAttemptDate != null
            r.pending.outcome == "pending" && r.pending.attemptKey == r.accepted.attemptKey
            r.early.reconciled == 0 && r.stillSending == "MdsSending"
            r.run.reconciled == 3
            // the provider's evidence settles it: sent, with its Message-ID, never sent again
            r.sentRow.statusId == "MdsSent"
            r.sentRow.providerMessageId == r.handed.messageId
            r.sentRow.leaseOwner == null
            // the code it held is struck out, as the worker would have done
            r.kept.body.includes("Your code is ********") && !String(r.kept.bodyText).includes("48213377")
            r.settled.secretDigests == null
            // no evidence of the outcome: an authorized review decides
            r.unknownRow.statusId == "MdsUncertain"
            // never reached the transport: tried again by the same run, sent once
            r.neverRow.statusId == "MdsSent"
            r.neverAttempts.length == 2
            r.neverAttempts[0].outcome == "abandoned"
            r.resent == 1
        }
    }
)

// M7: a temporary refusal backs off (two minutes after the first try, growing), and the due deliveries are taken an organization
// at a time in turn, so one sender's backlog does not hold another's behind it
feature("a temporary refusal backs off; a run takes each organization's due deliveries in turn", {
    when() {
        capture.disable()
        const before = Date.now()
        const refused = queue({
            eventKey: "spec:backoff-1",
            recipientPartyId: ids.buyer,
            toAddress: "buyer@ledger.example.test",
            templateKey: ids.down,
            sendNow: true
        })
        capture.enable()
        const waiting = one("mantle.party.MessageDelivery", {messageDeliveryId: refused.deliveryId})
        for (const partyId of ["MDL_BUSY", "MDL_QUIET"])
            call("create#mantle.party.Party", {partyId, partyTypeEnumId: "PtyOrganization"})
        // the busy organization's backlog is older than the quiet one's single delivery
        const backlog = []
        for (let i = 0; i < 6; i++)
            backlog.push(
                queue({
                    eventKey: "spec:busy-" + i,
                    recipientPartyId: ids.buyer,
                    toAddress: "buyer@ledger.example.test",
                    organizationPartyId: "MDL_BUSY"
                }).deliveryId
            )
        const quiet = queue({
            eventKey: "spec:quiet-1",
            recipientPartyId: ids.buyer,
            toAddress: "buyer@ledger.example.test",
            organizationPartyId: "MDL_QUIET"
        }).deliveryId
        // everything else due is set aside for this run
        const others = list("mantle.party.MessageDelivery", {statusId: "MdsQueued"}).filter(
            row => !backlog.includes(row.messageDeliveryId) && row.messageDeliveryId !== quiet
        )
        for (const row of others)
            call("update#mantle.party.MessageDelivery", {
                messageDeliveryId: row.messageDeliveryId,
                nextAttemptDate: new Date(Date.now() + 86400000)
            })
        for (const deliveryId of backlog)
            call("update#mantle.party.MessageDelivery", {messageDeliveryId: deliveryId, nextAttemptDate: new Date(Date.now() - 3600000)})
        call(M + "run#Deliveries", {limit: 2})
        return {
            before,
            waiting,
            quiet: one("mantle.party.MessageDelivery", {messageDeliveryId: quiet}).statusId,
            busySent: backlog.filter(id => one("mantle.party.MessageDelivery", {messageDeliveryId: id}).statusId === "MdsSent").length
        }
    },
    then({before, waiting, quiet, busySent}) {
        waiting.statusId == "MdsRetry"
        waiting.attemptCount == 1
        Number(ec.user.timestampMillis(waiting.nextAttemptDate)) >= before + 60000
        quiet == "MdsSent"
        busySent == 1
    }
})

// Review of M7: an attempt whose stored message shows no outcome is kept uncertain with that message, and the message is the ledger's
// whether its attempt recorded it or only carries its key: the framework's mail queue never offers it to be sent again beside the
// ledger, before the run (pending) or after (uncertain)
feature("an uncertain attempt keeps its stored message, which the mail queue knows as the ledger's", {
    when() {
        const O = "org.moqui.admin.OperationServices."
        const outcome = emailMessageId => call(O + "find#MailOutcomes", {emailMessageId, state: "all"}).outcomeList[0]
        const ledger = ec.resource.script("component://mr-mantle/service/mantle/party/MessageDeliveries.js")
        const queued = queue({eventKey: "spec:owned-1", recipientPartyId: ids.buyer, toAddress: "buyer@ledger.example.test"})
        const claimed = ledger.execute("claim", {deliveryId: queued.deliveryId})
        call("create#moqui.basic.email.EmailMessage", {
            emailMessageId: "MDL_OWNED_1",
            statusId: "ES_READY",
            emailTemplateId: ids.sent,
            toAddresses: "buyer@ledger.example.test",
            headersString: "X-Mantle-Delivery: " + claimed.attemptKey + "\r\n"
        })
        // in flight: the attempt has not recorded the message, its key names it
        const pending = outcome("MDL_OWNED_1")
        call("update#mantle.party.MessageDelivery", {
            messageDeliveryId: queued.deliveryId,
            leaseExpireDate: new Date(Date.now() - 60000)
        })
        call(M + "run#Deliveries", {limit: 50})
        return {
            pending,
            settled: outcome("MDL_OWNED_1"),
            delivery: one("mantle.party.MessageDelivery", {messageDeliveryId: queued.deliveryId}),
            attempt: one("mantle.party.MessageDeliveryAttempt", {messageDeliveryId: queued.deliveryId, attemptSeqId: "001"})
        }
    },
    then({pending, settled, delivery, attempt}) {
        pending.ownerKind === "registered" && pending.ownerRef === delivery.messageDeliveryId
        pending.retryEligible === false && pending.reconcileEligible === false
        delivery.statusId == "MdsUncertain"
        attempt.outcome == "uncertain" && attempt.emailMessageId == "MDL_OWNED_1"
        settled.ownerKind === "registered" && settled.ownerKey === "mantleDeliveryLedger"
        settled.retryEligible === false && settled.abandonEligible === false
    }
})

// Review of M7: a worker that stalled past its lease before the hand-off is fenced: the run that found no message of its key abandons
// its attempt and a new claim sends the delivery once; the stalled worker, when it wakes, may not hand off
feature("a stalled first attempt that resumes after reconciliation does not send", {
    when() {
        const ledger = ec.resource.script("component://mr-mantle/service/mantle/party/MessageDeliveries.js")
        const address = "stalled@ledger.example.test"
        const sentTo = () => Array.from(capture.getMessages()).filter(m => Array.from(m.toList || []).includes(address)).length
        const queued = queue({eventKey: "spec:stalled-1", recipientPartyId: ids.buyer, toAddress: address})
        const stalled = ledger.execute("claim", {deliveryId: queued.deliveryId})
        const fence = Object.assign({deliveryId: queued.deliveryId}, stalled)
        const beforeExpiry = ledger.execute("mayHandOff", fence)
        call("update#mantle.party.MessageDelivery", {
            messageDeliveryId: queued.deliveryId,
            leaseExpireDate: new Date(Date.now() - 60000)
        })
        const expired = ledger.execute("mayHandOff", fence)
        call(M + "run#Deliveries", {limit: 50})
        const woke = ledger.execute("mayHandOff", fence)
        return {
            beforeExpiry,
            expired,
            woke,
            sent: sentTo(),
            delivery: one("mantle.party.MessageDelivery", {messageDeliveryId: queued.deliveryId}),
            first: one("mantle.party.MessageDeliveryAttempt", {messageDeliveryId: queued.deliveryId, attemptSeqId: "001"})
        }
    },
    then({beforeExpiry, expired, woke, sent, delivery, first}) {
        beforeExpiry === true
        expired === false
        woke === false
        first.outcome == "abandoned"
        delivery.statusId == "MdsSent" && delivery.attemptCount == 2
        sent == 1
    }
})

feature("a returned message of no delivery whose link is not made again is closed from the mail queue; sign-in mail keeps its own way", {
    when() {
        const O = "org.moqui.admin.OperationServices."
        const token = ec.user.randomString(48)
        const row = emailMessageId => call(O + "find#MailOutcomes", {emailMessageId, state: "all"}).outcomeList[0]
        const attention = emailMessageId => Number(call(O + "find#MailOutcomes", {emailMessageId}).outcomeCount)
        const returned = (emailMessageId, emailTemplateId, link) => {
            const message = {emailMessageId, emailServerId: one("moqui.basic.email.EmailTemplate", {emailTemplateId: ids.sent}).emailServerId}
            call("create#moqui.basic.email.EmailMessage", {...message, statusId: "ES_READY", emailTemplateId, subject: "Returned",
                fromAddress: "notices@ledger.example.test", toAddresses: "returned@ledger.example.test", body: "<p>" + link + "</p>"})
            call("org.moqui.mail.EmailServices.send#EmailMessage", {emailMessageId})
            call("update#moqui.basic.email.EmailMessage", {emailMessageId, statusId: "ES_BOUNCED"})
            const [stored, before] = [one("moqui.basic.email.EmailMessage", {emailMessageId}).body, row(emailMessageId)]
            const retry = call(O + "retry#MailOutcome", {emailMessageId, expectedRevision: before.revision})
            const close = call(O + "reconcile#MailOutcome", {emailMessageId, resolution: "abandon", reason: "Wrong address",
                expectedRevision: before.revision})
            return {stored, before, retry, close, state: row(emailMessageId).state, open: attention(emailMessageId)}
        }
        // a message closed before it went keeps no link's token either
        call("create#moqui.basic.email.EmailMessage", {emailMessageId: "MDL_UNSENT", statusId: "ES_READY", emailTemplateId: ids.sent,
            toAddresses: "returned@ledger.example.test", sendOutcome: "retryable", sendError: "Not taken",
            body: "https://ledger.example.test/u/" + token})
        const unsentClose = call(O + "reconcile#MailOutcome", {emailMessageId: "MDL_UNSENT", resolution: "abandon", reason: "Not needed",
            expectedRevision: row("MDL_UNSENT").revision})
        return {
            token,
            unsubscribe: returned("MDL_RETURNED", ids.sent, "https://ledger.example.test/u/" + token),
            signIn: returned("MDL_SIGN_IN", "PASSWORD_RESET", "https://ledger.example.test/reset?token=" + token),
            unsentClose,
            unsent: one("moqui.basic.email.EmailMessage", {emailMessageId: "MDL_UNSENT"})
        }
    },
    then({token, unsubscribe, signIn, unsentClose, unsent}) {
        [unsubscribe, signIn].every(row => row.stored.includes("LINK-NOT-KEPT") && !row.stored.includes(token))
        unsubscribe.before.ownerKind === "registered"
        unsubscribe.before.nextStep.includes("from its own record, or close it")
        signIn.before.ownerKind === "mailService" && signIn.before.signIn === true
        signIn.before.nextStep.includes("the person asks for a new one") && signIn.retry.reasonCode == "SIGN_IN_MAIL"
        for (const row of [unsubscribe, signIn]) {
            assert(row.before.retryEligible === false && row.before.abandonEligible === true)
            assert(row.retry.applied !== true && row.close.applied === true && row.state === "cancelled" && row.open === 0)
        }
        unsentClose.applied === true && unsent.statusId == "ES_CANCELLED" && unsent.body == "https://ledger.example.test/u/LINK-NOT-KEPT"
    }
})

feature("the stored copy of a sent or refused message keeps no link's token; the attempt's evidence stays", {
    when() {
        const token = ec.user.randomString(48)
        const typed = "a typed LINK-NOT-KEPT.4821"
        const title = "Open https://ledger.example.test/u/" + token + "?verifyCode=" + token.slice(0, 22) + " to confirm, or https://ledger.example.test/held-mail/" +
            token + ", " + typed
        const stored = (eventKey, templateKey, bodyParameters = {title}) => {
            const queued = queue({eventKey, templateKey, recipientPartyId: ids.buyer, toAddress: "links@ledger.example.test",
                bodyParameters, sendNow: true})
            const attempt = one("mantle.party.MessageDeliveryAttempt", {messageDeliveryId: queued.deliveryId, attemptSeqId: "001"})
            return {statusId: queued.statusId, attempt, message: one("moqui.basic.email.EmailMessage", {emailMessageId: attempt.emailMessageId})}
        }
        const sent = stored("spec:links-1", ids.sent)
        const captured = Array.from(capture.getMessages()).find(m => Array.from(m.toList || []).includes("links@ledger.example.test"))
        capture.disable()
        const refused = stored("spec:links-2", ids.down)
        capture.enable()
        const sendAgain = service => {
            try {
                call(service, {emailMessageId: sent.message.emailMessageId})
                return ""
            } catch (error) {
                ec.message.clearErrors()
                return String(error.message)
            }
        }
        const again = sendAgain(M + "resend#EmailMessage")
        const asItIs = sendAgain("org.moqui.mail.EmailServices.send#EmailMessage")
        // a message that only has the words typed goes out again as it is
        const plain = stored("spec:links-3", ids.sent, {title: typed})
        const plainAgain = call(M + "resend#EmailMessage", {emailMessageId: plain.message.emailMessageId})
        return {token, typed, sent, refused, captured, again, asItIs, plain, plainAgain}
    },
    then({token, typed, sent, refused, captured, again, asItIs, plain, plainAgain}) {
        captured.body.includes("/u/" + token + "?verifyCode=" + token.slice(0, 22))
        sent.statusId == "MdsSent" && refused.statusId == "MdsRetry"
        [sent, refused].every(row => row.message.body.includes("/u/LINK-NOT-KEPT?verifyCode=LINK-NOT-KEPT"))
        [sent, refused].every(row => row.message.body.includes("/held-mail/LINK-NOT-KEPT") && row.message.body.includes(typed))
        [sent, refused].every(row => !row.message.body.includes(token.slice(0, 22)) && !String(row.message.bodyText).includes(token.slice(0, 22)))
        [sent, refused].every(row => row.message.headersString.includes("X-Mantle-Delivery: " + row.attempt.attemptKey))
        // a link made for that sending only is not made again here
        again.includes("LINK_NOT_KEPT") && asItIs.includes("LINK_NOT_KEPT")
        plain.message.body.includes(typed) && !!plainAgain.messageId
    }
})
