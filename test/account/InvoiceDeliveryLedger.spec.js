// An invoice's delivery through the outbound ledger (plans/archive/Data-Model-Review.md M7, Invoice delivery; §9 row 7; Accounting.md,
// "Invoice delivery"; service/mantle/account/InvoiceDelivery.js): send#Invoice commits the issued version, the operation's
// result and one delivery per valid destination together, and nothing goes out before the commit; a rollback leaves nothing to
// send; a finalized invoice is Sent once one destination is queued; committed work the dispatch did not send is sent by the
// ledger's job, a temporary refusal backing off; a worker that stopped after a hand-off is settled per destination by the
// provider's evidence (the stored message of the attempt), else kept for review; a replay answers the recorded result.
// Standalone: its own fixtures (LEDGER_SEND). Run: ./moq test mr-mantle --spec InvoiceDeliveryLedger
const helper = () => ec.resource.script("component://mr-mantle/test/ledger/AccountingReceivablesFixtures.js")
const native = (name, p) => helper().call("mantle.account.InvoiceServices." + name, p)
const capture = ec.factory.getTool("MailCapture")
const D = "mantle.party.MessageDelivery"
const drained = () => assert(ec.factory.waitWorkerPoolEmpty(50), "Invoice mail worker pool did not drain")
// the captured messages to these addresses (other specs' deliveries may go out in the same run)
const sentTo = addresses =>
    Array.from(capture.getMessages()).filter(message => Array.from(message.toList || []).some(to => addresses.includes(to)))
        .length
const delivery = deliveryId => helper().lib.one(D, {messageDeliveryId: deliveryId})
const ofInvoice = invoiceId => helper().lib.rows(D, {recordEntityName: "mantle.account.invoice.Invoice", recordId: invoiceId})
let f
const sendOf = (invoice, key, toAddresses) => ({
    invoiceId: invoice.invoiceId,
    organizationPartyId: f.org,
    operationKey: key,
    sourceVersion: helper().lib.fingerprint(invoice),
    emailTemplateId: f.emailTemplateId,
    toAddresses
})
spec({
    setupSpec() {
        // the issued PDF needs the renderer: with no Chromium the error skips the spec with its reason
        ec.resource.xslFoTransform("<html><body>Invoice delivery</body></html>", null, null, "application/pdf")
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        f = helper().fixtures("LEDGER_SEND")
        helper().grantInvoiceSend(f)
        capture.enable()
    },
    setup() {
        ec.artifactExecution.disableAuthz()
    },
    cleanup() {
        capture.enable()
        login("john.doe")
    },
    cleanupSpec() {
        capture.reset()
    }
})

feature("nothing goes out before the commit, a rollback leaves nothing to send, and the first durable queue makes it Sent", {
    when() {
        login(f.users.ar)
        const invoice = helper().draft(f)
        capture.clear()
        // the send in a transaction of the caller's: its deliveries are there, queued, and nothing has gone out
        const began = ec.transaction.begin(null)
        let sent, inside, before
        try {
            sent = native("send#Invoice", sendOf(invoice, "ledger-send-commit", "first@example.com,second@example.com"))
            inside = ofInvoice(invoice.invoiceId)
            before = sentTo(["first@example.com", "second@example.com"])
            ec.transaction.commit(began)
        } catch (error) {
            ec.transaction.rollback(began, "Spec send failed", error)
            throw error
        }
        drained()
        const after = ofInvoice(invoice.invoiceId)
        // the same send rolled back: no delivery, no issue, no receipt, still a draft
        const other = helper().draft(f)
        const rolled = ec.transaction.begin(null)
        native("send#Invoice", sendOf(other, "ledger-send-rollback", "rollback@example.com"))
        ec.transaction.rollback(rolled, "Spec rollback", null)
        drained()
        // no valid destination: finalized, not sent
        const none = helper().draft(f)
        const nothing = native("send#Invoice", sendOf(none, "ledger-send-none", "not-an-address"))
        drained()
        return {
            sent,
            inside,
            before,
            after,
            sentCount: sentTo(["first@example.com", "second@example.com"]),
            rolledDeliveries: ofInvoice(other.invoiceId).length,
            rolledInvoice: helper().lib.one(helper().lib.invoiceEntity, {invoiceId: other.invoiceId}),
            rolledReceipt: helper().lib.one("mantle.ledger.transaction.PostingOperation", {operationKey: "ledger-send-rollback"}),
            nothing
        }
    },
    then(r) {
        r.sent.statusId == "InvoiceSent"
        r.sent.successCount == 2
        r.inside.length == 2
        r.inside.every(row => row.statusId == "MdsQueued" && row.sourceEnumId == "MdsrcInvoice")
        r.before == 0
        r.after.every(row => row.statusId == "MdsSent")
        r.sentCount == 2
        r.rolledDeliveries == 0
        r.rolledInvoice.statusId == "InvoiceInProcess"
        r.rolledReceipt == null
        r.nothing.successCount == 0
        r.nothing.statusId == "InvoiceFinalized"
    }
})

feature(
    "committed work the dispatch did not send is sent by the job, a temporary refusal backing off, and a replay answers the result",
    {
        when() {
            login(f.users.ar)
            const invoice = helper().draft(f)
            // the mail server refuses for now (nothing taken): the dispatch after the commit leaves both waiting
            capture.disable()
            const start = Date.now()
            const parameters = sendOf(invoice, "ledger-send-later", "later-a@example.com,later-b@example.com")
            const sent = native("send#Invoice", parameters)
            drained()
            capture.enable()
            const waiting = ofInvoice(invoice.invoiceId)
            const replay = native("send#Invoice", parameters)
            // the backoff has passed: the job sends what is due, each once
            for (const row of waiting)
                helper().call("update#" + D, {messageDeliveryId: row.messageDeliveryId, nextAttemptDate: new Date(Date.now() - 1000)})
            capture.clear()
            helper().call("mantle.party.MessageServices.run#Deliveries", {limit: 200})
            const shown = native("get#InvoiceFinanceDetail", {invoiceId: invoice.invoiceId})
            const listed = helper().call("mantle.account.InvoiceDeliveryServices.find#InvoiceDeliveries", {
                invoiceId: invoice.invoiceId,
                organizationPartyId: f.org
            })
            return {
                start,
                sent,
                waiting,
                replay,
                count: sentTo(["later-a@example.com", "later-b@example.com"]),
                after: ofInvoice(invoice.invoiceId),
                shown,
                listed
            }
        },
        then(r) {
            r.sent.statusId == "InvoiceSent"
            r.waiting.length == 2
            r.waiting.every(
                row =>
                    row.statusId == "MdsRetry" &&
                    row.attemptCount == 1 &&
                    Number(ec.user.timestampMillis(row.nextAttemptDate)) >= r.start + 60000
            )
            r.replay.alreadyApplied == true
            r.replay.recipientResults.map(row => row.deliveryId).join() ==
                r.sent.recipientResults.map(row => row.deliveryId).join()
            r.count == 2
            r.after.length == 2 && r.after.every(row => row.statusId == "MdsSent" && row.attemptCount == 2)
            // the invoice's emails: the refused tries' messages and the two sent
            r.shown.deliveryRows.filter(row => row.statusId == "ES_SENT").length == 2
            r.listed.deliveryList.length == 2 && r.listed.deliveryList.every(row => row.sent && row.stateText == "Sent")
        }
    }
)

feature("a worker that stopped after the hand-off: each destination settled by its own evidence, or kept for review", {
    when() {
        login(f.users.ar)
        const invoice = helper().draft(f)
        capture.disable()
        const sent = native(
            "send#Invoice",
            sendOf(invoice, "ledger-send-lost", "lost-a@example.com,lost-b@example.com,lost-c@example.com")
        )
        drained()
        capture.enable()
        const ledger = ec.resource.script("component://mr-mantle/service/mantle/party/MessageDeliveries.js")
        const [a, b, c] = sent.recipientResults.map(row => row.deliveryId)
        // each claimed again (its attempt's key committed) and the worker gone
        const claimed = {
            a: ledger.execute("claim", {deliveryId: a}),
            b: ledger.execute("claim", {deliveryId: b}),
            c: ledger.execute("claim", {deliveryId: c})
        }
        capture.clear()
        // a: the provider took it (its stored message sent with a Message-ID), the answer never recorded
        const taken = helper().call("org.moqui.mail.EmailServices.send#EmailTemplate", {
            emailTemplateId: f.emailTemplateId,
            toAddresses: "lost-a@example.com",
            bodyParameters: {
                invoiceId: invoice.invoiceId,
                subject: "Invoice",
                fromAddress: "accounts@example.com",
                fromName: "Accounts"
            },
            body: "<p>Invoice</p>",
            extraHeaders: {"X-Mantle-Delivery": claimed.a.attemptKey}
        })
        // b: the transport reached and no answer written (ready, no outcome)
        helper().call("create#moqui.basic.email.EmailMessage", {
            emailMessageId: "LEDGER_SEND_LOST_B",
            statusId: "ES_READY",
            emailTemplateId: f.emailTemplateId,
            toAddresses: "lost-b@example.com",
            headersString: "X-Mantle-Delivery: " + claimed.b.attemptKey + "\r\n"
        })
        // c: never handed off
        for (const deliveryId of [a, b, c])
            helper().call("update#" + D, {messageDeliveryId: deliveryId, leaseExpireDate: new Date(Date.now() - 60000)})
        const lost = ["lost-a@example.com", "lost-b@example.com", "lost-c@example.com"]
        const before = sentTo(lost)
        helper().call("mantle.party.MessageServices.run#Deliveries", {limit: 200})
        drained()
        const listed = helper().call("mantle.account.InvoiceDeliveryServices.find#InvoiceDeliveries", {
            invoiceId: invoice.invoiceId,
            organizationPartyId: f.org
        }).deliveryList
        return {
            claimed,
            taken,
            a: delivery(a),
            b: delivery(b),
            c: delivery(c),
            resent: sentTo(lost) - before,
            listed,
            emails: helper().lib.rows("mantle.account.invoice.InvoiceEmailMessage", {invoiceId: invoice.invoiceId})
        }
    },
    then(r) {
        r.claimed.a.statusId == "MdsSending" && !!r.claimed.a.attemptKey
        // the provider's evidence settles a: sent, never again
        r.a.statusId == "MdsSent" && r.a.providerMessageId == r.taken.messageId
        // b's outcome is unknown: an authorized review decides
        r.b.statusId == "MdsUncertain"
        // c never reached the transport: sent once by the same run
        r.c.statusId == "MdsSent"
        r.resent == 1
        r.listed.find(row => row.deliveryId == r.b.messageDeliveryId).uncertain == true
        r.listed.find(row => row.deliveryId == r.b.messageDeliveryId).stateText.startsWith("Uncertain")
        // a reader of the invoice is told why in words of the state, never the provider's own text
        r.listed.find(row => row.deliveryId == r.b.messageDeliveryId).lastError.startsWith("Whether it went out is not known")
        // the sent messages are the invoice's emails
        r.emails.some(row => row.emailMessageId == r.taken.emailMessageId)
    }
})
