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
const queue = values =>
    call(
        M + "queue#Delivery",
        Object.assign({sourceEnumId: ids.source, templateKey: ids.sent, bodyParameters: {title: "Spec notice"}}, values)
    )

spec({
    setupSpec() {
        capture.enable()
        login("john.doe")
        ec.artifactExecution.disableAuthz()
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
        return {first, again, tried, rows: list("mantle.party.MessageDelivery", {eventKey: key.eventKey}), sent: capture.count()}
    },
    then({first, again, tried, rows, sent}) {
        first.created == true && first.stateEnumId == "MdsSent"
        again.created == false && again.deliveryId == first.deliveryId
        tried.stateEnumId == "MdsSent"
        rows.length == 1
        sent == 1
        JSON.parse(rows[0].consentJson).transactional == true
        rows[0].providerMessageId != null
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
            without: one("mantle.party.MessageDelivery", {deliveryId: without.deliveryId}),
            granted: one("mantle.party.MessageDelivery", {deliveryId: granted.deliveryId})
        }
    },
    then({without, granted}) {
        without.stateEnumId == "MdsSuppressed"
        JSON.parse(without.consentJson).granted == false
        granted.stateEnumId == "MdsSent"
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
        const waiting = one("mantle.party.MessageDelivery", {deliveryId: retry.deliveryId})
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
        const uncertain = one("mantle.party.MessageDelivery", {deliveryId: sent.deliveryId})
        const resolved = call(M + "resolve#Delivery", {
            deliveryId: sent.deliveryId,
            outcome: "sent",
            note: "The provider's log shows it"
        })
        return {
            waiting,
            job,
            uncertain,
            resent: capture.count(),
            resolved,
            attempts: list("mantle.party.MessageDeliveryAttempt", {deliveryId: sent.deliveryId})
        }
    },
    then({waiting, job, uncertain, resent, resolved, attempts}) {
        waiting.stateEnumId == "MdsRetry"
        waiting.nextAttemptDate != null
        waiting.lastError != null
        uncertain.stateEnumId == "MdsUncertain"
        resent == 0
        resolved.stateEnumId == "MdsSent"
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
        const attempt = one("mantle.party.MessageDeliveryAttempt", {deliveryId: waiting.deliveryId, attemptSeqId: "001"})
        const listed = outcome(attempt.emailMessageId)
        const retried = call(O + "retry#MailOutcome", {emailMessageId: attempt.emailMessageId, expectedRevision: listed.revision})
        // the same hand-off lost part way: the delivery and its message are uncertain
        call("update#mantle.party.MessageDelivery", {deliveryId: waiting.deliveryId, stateEnumId: "MdsUncertain"})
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
        // a forum notice (a stored message of a site's notice template) is the forum worker's, which tries it again itself
        call("create#mantle.public.PublicSite", {siteId: "MDL_FORUM_SITE"})
        call("create#mantle.forum.ForumMailSettings", {siteId: "MDL_FORUM_SITE", templateId: ids.sent})
        call("create#moqui.basic.email.EmailMessage", {
            emailMessageId: "MDL_FORUM_NOTICE",
            statusId: "ES_READY",
            emailTemplateId: ids.sent,
            sendOutcome: "retryable",
            sendError: "451 try again later"
        })
        const forum = outcome("MDL_FORUM_NOTICE")
        const forumRetried = call(O + "retry#MailOutcome", {emailMessageId: "MDL_FORUM_NOTICE", expectedRevision: forum.revision})
        call("delete#mantle.forum.ForumMailSettings", {siteId: "MDL_FORUM_SITE"})
        return {
            listed,
            retried,
            uncertain,
            again,
            settled,
            forum,
            forumRetried,
            sends: capture.count(),
            delivery: one("mantle.party.MessageDelivery", {deliveryId: waiting.deliveryId}),
            message: one("moqui.basic.email.EmailMessage", {emailMessageId: attempt.emailMessageId})
        }
    },
    then(r) {
        r.listed.ownerKind === "registered"
        r.listed.ownerKey === "mantleDeliveryLedger"
        r.listed.ownerRef === r.delivery.deliveryId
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
        r.delivery.stateEnumId === "MdsSent"
        r.settled.state === "settled"
        r.message.statusId === "ES_READY"
        r.message.sendOutcome === "uncertain"
        r.message.sendSettlement === "delivered"
        r.forum.ownerKey === "forumDeliveries"
        r.forum.retryEligible === false
        r.forumRetried.reasonCode === "OWNER_RETRIES"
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
            sendingProfileId: "MDL_NOTICES",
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
        own.stateEnumId == "MdsSent"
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
        const row = one("mantle.party.MessageDelivery", {deliveryId: granted.deliveryId})
        return {granted, withdrawn, legacy, row, consent: JSON.parse(row.consentJson || "{}")}
    },
    then({granted, withdrawn, legacy, row, consent}) {
        granted.stateEnumId == "MdsSent"
        row.organizationPartyId == "MDL_ORG9"
        consent.organizationPartyId == "MDL_ORG9"
        consent.granted == true
        withdrawn.stateEnumId == "MdsSuppressed"
        legacy.stateEnumId == "MdsSuppressed"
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
                deliveryId: queue({
                    eventKey,
                    templateKey,
                    recipientPartyId: ids.buyer,
                    toAddress: "buyer@ledger.example.test",
                    sendNow: true
                }).deliveryId
            })
        return {noFrom: send("spec:refused-1", "MDL_NOFROM"), filtered: send("spec:refused-2", "MDL_FILTERED"), sent: capture.count()}
    },
    then({noFrom, filtered, sent}) {
        sent == 0
        noFrom.stateEnumId == "MdsFailed"
        String(noFrom.lastError).includes("From address is empty")
        filtered.stateEnumId == "MdsFailed"
        String(filtered.lastError).includes("allowed")
    }
})
