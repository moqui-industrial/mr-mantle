// An invoice paid from its customer's Billing page through a hosted gateway (PortalServices, Portal.js): what the page shows, what
// the job settles, and what ends a payment. The organization, users, site and test gateways are spec-local.
const settlement = () => ec.resource.script("component://mr-mantle/test/account/AccountingSettlementFixtures.js")
const fixtures = () => ec.resource.script("component://mr-mantle/test/account/PortalFixtures.js")
const captures = "mantle.account.PaymentTestServices."
const ATT = "mantle.account.payment.PortalPaymentAttempt"
let f, site
const {portal, access, publicSite} = fixtures()
const gateway = (...p) => fixtures().gateway(f.org, ...p)
const payThrough = id => fixtures().payThrough(f.org, id)
// Advance the effective clock to observe an existing attempt. Its creation stamp stays fixed.
function laterInvoice(token, elapsed) {
    ec.user.setEffectiveTime(Date.now() + elapsed)
    try {
        return portal("get#Invoice", {siteId: site, token})
    } finally {
        ec.user.setEffectiveTime(null)
    }
}
const invoice = (amount = "100") => settlement().invoice(f, amount)
const one = (entity, fields) => settlement().lib.one(entity, fields)

spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        f = settlement().fixtures("ACCT_PAGE")
        site = publicSite("ACCT_PAGE_SITE", f.org, "billing.page.example.test")
        gateway("ACCT_PAGE_HOSTED", "hostedPending", "alwaysApprove")
        gateway("ACCT_PAGE_WAIT", "hostedPending", "alwaysPending")
        gateway("ACCT_PAGE_DECLINE", "alwaysDecline", "alwaysApprove")
        gateway("ACCT_PAGE_LOST", "alwaysUnknown", "alwaysApprove")
        gateway("ACCT_PAGE_CONFLICT", "alwaysConflict", "alwaysApprove")
        gateway("ACCT_PAGE_LEFT", "hostedPending", "pageLeft")
        gateway("ACCT_PAGE_GONE", "hostedPending", "alwaysPending")
        gateway("ACCT_PAGE_EXPIRED", "hostedPending", "expired")
        gateway("ACCT_PAGE_ERROR", "hostedAuthorize", "hostedOnlyApprove", {captureServiceName: captures + "alwaysError#PaymentCapture"})
    },
    setup() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
    },
    cleanup() {
        login("john.doe")
    }
})

feature("a hosted payment stays pending until the gateway answers: the return's claim never pays it, and a retry resumes it", {
    when() {
        const invoiceId = invoice("60")
        payThrough("ACCT_PAGE_WAIT")
        login(f.users.ar)
        const token = access("create#AccessCapability", {recordType: "Invoice", recordId: invoiceId, scopes: "InvoicePay"}).token
        logout()
        const unconfirmed = portal("start#InvoicePayment", {siteId: site, token, operationId: "portal-pay-0001"})
        const started = portal("start#InvoicePayment", {siteId: site, token, operationId: "portal-pay-0002", confirm: true})
        const replay = portal("start#InvoicePayment", {siteId: site, token, operationId: "portal-pay-0002", confirm: true})
        const result = portal("get#PaymentResult", {siteId: site, token, attemptId: started.attempt.attemptId})
        const resumed = portal("start#InvoicePayment", {siteId: site, token, operationId: "portal-pay-0003", confirm: true})
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        const payments = settlement().lib.rows("mantle.account.payment.Payment", {forInvoiceId: invoiceId})
        return {unconfirmed, started, replay, result, resumed, payments, after: one("mantle.account.invoice.Invoice", {invoiceId})}
    },
    then({unconfirmed, started, replay, result, resumed, payments, after}) {
        unconfirmed.errorKind == "Unprocessable"
        started.attempt.state == "pending"
        started.attempt.nextAction == "continue"
        started.attempt.redirectUrl.startsWith(
            "https://billing.page.example.test/billing/InvoicePay/return?attemptId=" + started.attempt.attemptId
        )
        started.attempt.redirectUrl.includes("result=paid")
        replay.alreadyApplied == true
        replay.attempt.attemptId == started.attempt.attemptId
        result.attempt.state == "pending"
        result.invoice.dueText.includes("60.00")
        resumed.resumed == true
        resumed.attempt.attemptId == started.attempt.attemptId
        payments.length == 1
        payments[0].statusId == "PmntPromised"
        payments[0].paymentRefNum == "TEST-HOSTED-" + started.attempt.attemptId
        after.statusId == "InvoiceFinalized"
    }
})

feature("when the gateway approves, the result is paid and the payment is applied; a declined one can be tried again", {
    when() {
        const paidId = invoice("45"),
            declinedId = invoice("30")
        login(f.users.ar)
        const paidToken = access("create#AccessCapability", {recordType: "Invoice", recordId: paidId, scopes: "InvoicePay"}).token
        const declinedToken = access("create#AccessCapability", {recordType: "Invoice", recordId: declinedId, scopes: "InvoicePay"}).token
        login("john.doe")
        payThrough("ACCT_PAGE_HOSTED")
        logout()
        const started = portal("start#InvoicePayment", {siteId: site, token: paidToken, operationId: "portal-pay-0101", confirm: true})
        const result = portal("get#PaymentResult", {siteId: site, token: paidToken, attemptId: started.attempt.attemptId})
        const afterPaid = portal("get#Invoice", {siteId: site, token: paidToken})
        const again = portal("start#InvoicePayment", {siteId: site, token: paidToken, operationId: "portal-pay-0102", confirm: true})
        login("john.doe")
        payThrough("ACCT_PAGE_DECLINE")
        logout()
        const declined = portal("start#InvoicePayment", {siteId: site, token: declinedToken, operationId: "portal-pay-0103", confirm: true})
        const retry = portal("get#Invoice", {siteId: site, token: declinedToken})
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        return {started, result, afterPaid, again, declined, retry, paid: one("mantle.account.invoice.InvoiceAndOrganization", {direction: "receivable", invoiceId: paidId})}
    },
    then({started, result, afterPaid, again, declined, retry, paid}) {
        started.attempt.state == "pending"
        result.attempt.state == "paid"
        result.attempt.reference == "TEST-HOSTED-" + started.attempt.attemptId
        paid.statusId == "InvoicePmtRecvd"
        toDecimal(paid.unpaidTotal).eq(0)
        afterPaid.invoice.statusText == "Paid"
        afterPaid.capabilities.canPay == false
        again.errorKind == "Conflict"
        declined.attempt.state == "declined"
        declined.attempt.nextAction == "retry"
        retry.capabilities.canPay == true
        retry.attempt == null
    }
})

feature("pending attempts resolve: the invoice page asks the gateway, the job settles a payer who never returns, the return's reference reads without the link, and an attempt with nothing to ask fails", {
    when() {
        const pageId = invoice("41"),
            jobId = invoice("42"),
            stuckId = invoice("43")
        login(f.users.ar)
        const token = id => access("create#AccessCapability", {recordType: "Invoice", recordId: id, scopes: "InvoicePay"}).token
        const pageToken = token(pageId),
            jobToken = token(jobId),
            stuckToken = token(stuckId)
        login("john.doe")
        payThrough("ACCT_PAGE_HOSTED")
        logout()
        const pageStart = portal("start#InvoicePayment", {siteId: site, token: pageToken, operationId: "portal-res-0001", confirm: true})
        const pageView = portal("get#Invoice", {siteId: site, token: pageToken})
        const jobStart = portal("start#InvoicePayment", {siteId: site, token: jobToken, operationId: "portal-res-0002", confirm: true})
        const returnKey = decodeURIComponent(/[?&]returnToken=([^&]+)/.exec(jobStart.attempt.redirectUrl)[1])
        const wrongKey = portal("get#PaymentResult", {siteId: site, attemptId: jobStart.attempt.attemptId, returnKey: "x".repeat(40)})
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        const job = settlement().call("mantle.account.PortalServices.resolve#PortalPayments", {})
        logout()
        const byKey = portal("get#PaymentResult", {siteId: site, attemptId: jobStart.attempt.attemptId, returnKey})
        login("john.doe")
        payThrough("ACCT_PAGE_WAIT")
        logout()
        const stuckStart = portal("start#InvoicePayment", {siteId: site, token: stuckToken, operationId: "portal-res-0003", confirm: true})
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        // nothing was sent to the gateway, and the start-up grace has passed
        settlement().call("update#mantle.account.payment.Payment", {paymentId: stuckStart.attempt.attemptId, paymentRefNum: null})
        ec.entity
            .find("mantle.account.method.PaymentGatewayResponse")
            .condition({paymentId: stuckStart.attempt.attemptId})
            .deleteAll()
        logout()
        const stuckView = laterInvoice(stuckToken, 10 * 60000)
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        const status = paymentId => one("mantle.account.payment.Payment", {paymentId}).statusId
        return {
            pageStart,
            pageView,
            job,
            wrongKey,
            byKey,
            stuckView,
            jobStatus: status(jobStart.attempt.attemptId),
            stuckStatus: status(stuckStart.attempt.attemptId)
        }
    },
    then({pageStart, pageView, job, wrongKey, byKey, stuckView, jobStatus, stuckStatus}) {
        pageStart.attempt.state == "pending"
        pageView.attempt == null
        pageView.invoice.statusText == "Paid"
        job.resolved >= 1
        jobStatus == "PmntDelivered"
        wrongKey.errorKind == "NotFound"
        // the return's reference reads only the attempt's state (SEC-PSS-27)
        byKey.attempt.state == "paid"
        Object.keys(byKey.attempt).sort().join() == "attemptId,state"
        byKey.invoice == null
        stuckStatus == "PmntCancelled"
        stuckView.attempt == null
        stuckView.capabilities.canPay == true
    }
})

feature("a lost authorization answer stays pending, never cancelled, and the invoice page's lookup finds and captures it", {
    when() {
        const invoiceId = invoice("47")
        login(f.users.ar)
        const token = access("create#AccessCapability", {recordType: "Invoice", recordId: invoiceId, scopes: "InvoicePay"}).token
        login("john.doe")
        payThrough("ACCT_PAGE_LOST")
        logout()
        const started = portal("start#InvoicePayment", {siteId: site, token, operationId: "portal-lost-0001", confirm: true})
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        const status = () => one("mantle.account.payment.Payment", {paymentId: started.attempt.attemptId}).statusId
        const whileLost = status()
        logout()
        const view = portal("get#Invoice", {siteId: site, token})
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        return {started, whileLost, view, after: status()}
    },
    then({started, whileLost, view, after}) {
        started.attempt.state == "pending"
        started.attempt.nextAction == "wait"
        whileLost == "PmntPromised"
        after == "PmntDelivered"
        view.invoice.statusText == "Paid"
    }
})

feature("a refusal kept when the change that sent the payment failed ends the attempt, so the payer can try again", {
    when() {
        const invoiceId = invoice("48")
        login(f.users.ar)
        const token = access("create#AccessCapability", {recordType: "Invoice", recordId: invoiceId, scopes: "InvoicePay"}).token
        login("john.doe")
        payThrough("ACCT_PAGE_CONFLICT")
        logout()
        portal("start#InvoicePayment", {siteId: site, token, operationId: "portal-kept-0001", confirm: true})
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        const attemptId = one("mantle.account.payment.PortalPaymentAttempt", {invoiceId}).paymentId
        ec.entity
            .find("mantle.account.method.PaymentGatewaySend")
            .condition({paymentId: attemptId})
            .updateAll({answeredDate: ec.user.nowTimestamp, resultSuccess: "N", resultDeclined: "Y"})
        logout()
        const {attempt} = portal("get#PaymentResult", {siteId: site, token, attemptId})
        login("john.doe")
        return attempt
    },
    then(attempt) {
        attempt.state == "declined"
        attempt.nextAction == "retry"
    }
})

feature("a pay link never shows or captures a card authorization made in Accounting for the same invoice", {
    when() {
        const invoiceId = invoice("33")
        const c = settlement().call
        const bossPayment = c("mantle.account.PaymentServices.create#Payment", {
            fromPartyId: f.customer,
            toPartyId: f.org,
            paymentTypeEnumId: "PtInvoicePayment",
            paymentInstrumentEnumId: "PiCreditCard",
            paymentGatewayConfigId: "ACCT_PAGE_HOSTED",
            forInvoiceId: invoiceId,
            amount: "33",
            amountUomId: "USD",
            statusId: "PmntPromised",
            paymentRefNum: "BOSS-AUTH",
            effectiveDate: ec.user.nowTimestamp
        }).paymentId
        c("update#mantle.account.payment.Payment", {paymentId: bossPayment, statusId: "PmntAuthorized"})
        login(f.users.ar)
        const token = access("create#AccessCapability", {recordType: "Invoice", recordId: invoiceId, scopes: "InvoicePay"}).token
        login("john.doe")
        payThrough("ACCT_PAGE_WAIT")
        logout()
        const shown = portal("get#Invoice", {siteId: site, token})
        const bossResult = portal("get#PaymentResult", {siteId: site, token, attemptId: bossPayment})
        const started = portal("start#InvoicePayment", {siteId: site, token, operationId: "portal-boss-0001", confirm: true})
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        return {bossPayment, shown, bossResult, started, after: one("mantle.account.payment.Payment", {paymentId: bossPayment})}
    },
    then({bossPayment, shown, bossResult, started, after}) {
        shown.attempt == null
        bossResult.errorKind == "NotFound"
        started.attempt.attemptId != bossPayment
        after.statusId == "PmntAuthorized"
    }
})

feature("the return's reference reads for a day after its attempt settles and only while the invoice stands; a young attempt waits", {
    when() {
        const c = settlement().call
        const paidId = invoice("21"),
            waitId = invoice("22"),
            youngId = invoice("23")
        login(f.users.ar)
        const token = id => access("create#AccessCapability", {recordType: "Invoice", recordId: id, scopes: "InvoicePay"}).token
        const paidToken = token(paidId),
            waitToken = token(waitId),
            youngToken = token(youngId)
        const keyOf = out => decodeURIComponent(/[?&]returnToken=([^&]+)/.exec(out.attempt.redirectUrl)[1])
        login("john.doe")
        payThrough("ACCT_PAGE_HOSTED")
        logout()
        const paid = portal("start#InvoicePayment", {siteId: site, token: paidToken, operationId: "portal-key-0001", confirm: true})
        const paidKey = keyOf(paid)
        const paidRead = portal("get#PaymentResult", {siteId: site, attemptId: paid.attempt.attemptId, returnKey: paidKey})
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        c("update#mantle.account.payment.PortalPaymentAttempt", {
            paymentId: paid.attempt.attemptId,
            settledDate: new Date(Date.now() - 25 * 3600000)
        })
        payThrough("ACCT_PAGE_WAIT")
        logout()
        const paidLater = portal("get#PaymentResult", {siteId: site, attemptId: paid.attempt.attemptId, returnKey: paidKey})
        const wait = portal("start#InvoicePayment", {siteId: site, token: waitToken, operationId: "portal-key-0002", confirm: true})
        const waitKey = keyOf(wait)
        const waitRead = portal("get#PaymentResult", {siteId: site, attemptId: wait.attempt.attemptId, returnKey: waitKey})
        const young = portal("start#InvoicePayment", {siteId: site, token: youngToken, operationId: "portal-key-0003", confirm: true})
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        c("update#mantle.account.invoice.Invoice", {invoiceId: waitId, statusId: "InvoiceCancelled"})
        // the young attempt lost its reference and page at once: still within its start-up grace
        c("update#mantle.account.payment.Payment", {paymentId: young.attempt.attemptId, paymentRefNum: null})
        for (const row of settlement().lib.rows("mantle.account.method.PaymentGatewayResponse", {paymentId: young.attempt.attemptId}))
            c("update#mantle.account.method.PaymentGatewayResponse", {paymentGatewayResponseId: row.paymentGatewayResponseId, redirectUrl: null})
        logout()
        const waitCancelled = portal("get#PaymentResult", {siteId: site, attemptId: wait.attempt.attemptId, returnKey: waitKey})
        const youngView = portal("get#Invoice", {siteId: site, token: youngToken})
        login("john.doe")
        return {paidRead, paidLater, waitRead, waitCancelled, youngView}
    },
    then({paidRead, paidLater, waitRead, waitCancelled, youngView}) {
        paidRead.attempt.state == "paid"
        paidLater.errorKind == "NotFound"
        waitRead.attempt.state == "pending"
        waitRead.attempt.redirectUrl == null && waitRead.invoice == null
        waitCancelled.errorKind == "NotFound"
        youngView.attempt.state == "pending"
    }
})

feature("no age ends a payment the gateway may have: held, or authorized at a gateway that cannot be asked, it stays and no other is made; one whose page nobody paid on ends", {
    when() {
        const {call: c, lib} = settlement()
        const later = 8 * 86400000
        const start = (amount, gatewayId) => {
            login("john.doe")
            ec.artifactExecution.disableAuthz()
            const invoiceId = invoice(amount)
            login(f.users.ar)
            const {token} = access("create#AccessCapability", {recordType: "Invoice", recordId: invoiceId, scopes: "InvoicePay"})
            login("john.doe")
            payThrough(gatewayId)
            logout()
            const {attemptId} = portal("start#InvoicePayment", {siteId: site, token, operationId: "portal-old-" + invoiceId, confirm: true}).attempt
            login("john.doe")
            ec.artifactExecution.disableAuthz()
            return {invoiceId, token, attemptId}
        }
        const statusOf = ({attemptId}) => one("mantle.account.payment.Payment", {paymentId: attemptId}).statusId
        const held = start("24", "ACCT_PAGE_WAIT")
        const gone = start("25", "ACCT_PAGE_GONE")
        const left = start("26", "ACCT_PAGE_LEFT")
        // authorized with no reference kept: its status alone says the gateway has it
        c("update#mantle.account.payment.Payment", {paymentId: gone.attemptId, statusId: "PmntAuthorized", paymentRefNum: null})
        c("update#mantle.account.method.PaymentGatewayConfig", {
            paymentGatewayConfigId: "ACCT_PAGE_GONE",
            detailsServiceName: null,
            captureServiceName: tests + "removed#PaymentCapture"
        })
        logout()
        const heldView = laterInvoice(held.token, later),
            goneView = laterInvoice(gone.token, later),
            leftView = laterInvoice(left.token, later)
        ec.user.setEffectiveTime(Date.now() + later)
        let again
        try {
            again = portal("start#InvoicePayment", {siteId: site, token: held.token, operationId: "portal-old-again", confirm: true})
        } finally {
            ec.user.setEffectiveTime(null)
        }
        // the job asks about each in its turn, however many are open
        const young = start("27", "ACCT_PAGE_HOSTED")
        ec.entity.find(ATT).condition({purposeEnumId: "PapInvoice"}).updateAll({nextCheckDate: null})
        const open = lib.rows(ATT, {settledDate: null, purposeEnumId: "PapInvoice"}).length
        const job = limit => c("mantle.account.PortalServices.resolve#PortalPayments", {limit}).checked
        return {
            jobs: [job(open - 1), job(open), job(open)].join() === [open - 1, 1, 0].join(),
            held,
            heldView,
            goneView,
            leftView,
            again,
            payments: lib.rows("mantle.account.payment.Payment", {forInvoiceId: held.invoiceId}).length,
            statuses: [held, gone, left, young].map(statusOf).join()
        }
    },
    then({jobs, held, heldView, goneView, leftView, again, payments, statuses}) {
        statuses == "PmntPromised,PmntAuthorized,PmntCancelled,PmntDelivered"
        heldView.attempt.state == "pending"
        again.attempt.attemptId == held.attemptId
        payments == 1
        jobs
        goneView.attempt.state == "pending"
        leftView.attempt == null && leftView.capabilities.canPay
    }
})

feature("an authorized payment whose gateway can no longer capture, release or tell is settled by hand: captured there, or ended", {
    when() {
        const {call: c, lib} = settlement()
        gateway("ACCT_PAGE_OVER", "hostedAuthorize", "alwaysPending", {detailsServiceName: null, captureServiceName: null})
        const settle = outcome => {
            login("john.doe")
            ec.artifactExecution.disableAuthz()
            const invoiceId = invoice("31")
            login(f.users.ar)
            const {token} = access("create#AccessCapability", {recordType: "Invoice", recordId: invoiceId, scopes: "InvoicePay"})
            login("john.doe")
            payThrough("ACCT_PAGE_OVER")
            logout()
            const {attemptId: paymentId} = portal("start#InvoicePayment", {siteId: site, token, operationId: "page-over-" + invoiceId, confirm: true}).attempt
            login("john.doe")
            ec.artifactExecution.disableAuthz()
            // approved since, while the gateway could still tell
            ec.entity.find("mantle.account.method.PaymentGatewayResponse").condition({paymentId}).updateAll({resultSuccess: "Y"})
            c("update#mantle.account.payment.Payment", {paymentId, statusId: "PmntAuthorized"})
            const actions = username => {
                login(username)
                const out = c("mantle.account.PaymentServices.get#PaymentGatewayActions", {paymentId, organizationPartyId: f.org})
                return {list: Array.from(out.actionList).join(), sentDate: out.openOperation?.sentDate}
            }
            const clerk = actions(f.users.ar).list
            const {list, sentDate} = actions(f.users.treasury)
            c("mantle.account.PaymentServices.record#PaymentGatewayOutcome", {
                paymentId,
                organizationPartyId: f.org,
                sentDate,
                outcome,
                reason: "Seen in the gateway's own pages"
            })
            const {statusId, paymentRefNum} = one("mantle.account.payment.Payment", {paymentId})
            logout()
            const view = laterInvoice(token, 10 * 60000)
            login("john.doe")
            return {clerk, list, statusId, paymentRefNum, status: view.invoice.statusText, canPay: view.capabilities.canPay}
        }
        return {done: settle("done"), notDone: settle("notDone")}
    },
    then({done, notDone}) {
        done.clerk == ""
        done.list == "record"
        done.statusId == "PmntDelivered" && done.status == "Paid"
        notDone.statusId == "PmntPromised" && notDone.paymentRefNum == null
        notDone.status == "Open" && notDone.canPay
    }
})

feature("a capture the gateway answers with an error is sent again by the job, later each time, and never by the page", {
    when() {
        const invoiceId = invoice("29")
        login(f.users.ar)
        const {token} = access("create#AccessCapability", {recordType: "Invoice", recordId: invoiceId, scopes: "InvoicePay"})
        login("john.doe")
        payThrough("ACCT_PAGE_ERROR")
        logout()
        const {attemptId} = portal("start#InvoicePayment", {siteId: site, token, operationId: "page-error-0001", confirm: true}).attempt
        const captured = () => settlement().lib.rows("mantle.account.method.PaymentGatewayResponse", {paymentId: attemptId, paymentOperationEnumId: "PgoCapture"}).length
        const sent = []
        for (let n = 0; n < 2; n++) {
            portal("get#Invoice", {siteId: site, token})
            sent.push(captured())
        }
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        const job = () => {
            const out = settlement().call("mantle.account.PortalServices.resolve#PortalPayments", {})
            sent.push(captured())
            return out
        }
        const failed = job().failed
        job()
        const {checkCount} = one(ATT, {paymentId: attemptId})
        settlement().call("update#mantle.account.method.PaymentGatewayConfig", {
            paymentGatewayConfigId: "ACCT_PAGE_ERROR",
            captureServiceName: captures + "alwaysApprove#PaymentCapture"
        })
        ec.user.setEffectiveTime(Date.now() + 2 * 60000)
        try {
            job()
        } finally {
            ec.user.setEffectiveTime(null)
        }
        return {sent: sent.join(), failed, checkCount, after: one("mantle.account.payment.Payment", {paymentId: attemptId}).statusId}
    },
    then({sent, failed, checkCount, after}) {
        sent == "1,1,2,2,3"
        failed >= 1
        checkCount == 1
        after == "PmntDelivered"
    }
})

feature("a card is not captured for more than its invoice still owes: it is released, and the page says the invoice was paid", {
    when() {
        const {call: c, lib} = settlement()
        gateway("ACCT_PAGE_LATE", "hostedAuthorize", "hostedOnlyApprove", {releaseServiceName: captures + "alwaysApprove#PaymentRelease"})
        const paidByCheck = (amount, read) => {
            login("john.doe")
            ec.artifactExecution.disableAuthz()
            const invoiceId = invoice("37")
            login(f.users.ar)
            const {token} = access("create#AccessCapability", {recordType: "Invoice", recordId: invoiceId, scopes: "InvoicePay"})
            login("john.doe")
            payThrough("ACCT_PAGE_LATE")
            logout()
            const {attemptId} = portal("start#InvoicePayment", {siteId: site, token, operationId: "page-late-" + invoiceId, confirm: true}).attempt
            login("john.doe")
            ec.artifactExecution.disableAuthz()
            c("mantle.account.PaymentServices.apply#InvoicePayment", {invoiceId, paymentId: settlement().payment(f, amount)})
            logout()
            const view = portal(read, {siteId: site, token, attemptId})
            login("john.doe")
            ec.artifactExecution.disableAuthz()
            const operations = lib.rows("mantle.account.method.PaymentGatewayResponse", {paymentId: attemptId}).map(row => row.paymentOperationEnumId)
            return {view, operations: operations.sort().join(), statusId: one("mantle.account.payment.Payment", {paymentId: attemptId}).statusId}
        }
        return {paid: paidByCheck("37", "get#PaymentResult"), part: paidByCheck("7", "get#Invoice")}
    },
    then({paid, part}) {
        paid.view.attempt.state == "notNeeded" && paid.view.attempt.nextAction == "none"
        paid.view.invoice.statusText == "Paid"
        paid.operations == "PgoAuthorize,PgoRelease,PgoTxDetails"
        paid.statusId == "PmntCancelled"
        part.view.attempt.state == "notNeeded" && part.view.capabilities.canPay
        part.view.invoice.dueText.includes("30.00")
        part.statusId == "PmntCancelled"
    }
})

feature("an authorization that expired at the gateway ends its payment, held or approved, and the customer can pay again", {
    when() {
        const start = statusId => {
            login("john.doe")
            ec.artifactExecution.disableAuthz()
            const invoiceId = invoice("28")
            login(f.users.ar)
            const {token} = access("create#AccessCapability", {recordType: "Invoice", recordId: invoiceId, scopes: "InvoicePay"})
            login("john.doe")
            payThrough("ACCT_PAGE_EXPIRED")
            logout()
            const pay = n => portal("start#InvoicePayment", {siteId: site, token, operationId: "portal-exp-" + n + invoiceId, confirm: true})
            const {attemptId} = pay(1).attempt
            login("john.doe")
            ec.artifactExecution.disableAuthz()
            if (statusId) {
                ec.entity.find("mantle.account.method.PaymentGatewayResponse").condition({paymentId: attemptId}).updateAll({resultSuccess: "Y"})
                settlement().call("update#mantle.account.payment.Payment", {paymentId: attemptId, statusId})
            }
            logout()
            const view = portal("get#Invoice", {siteId: site, token})
            return {attemptId, view, again: pay(2).attempt.attemptId}
        }
        const held = start(),
            approved = start("PmntAuthorized")
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        const statusOf = ({attemptId}) => one("mantle.account.payment.Payment", {paymentId: attemptId}).statusId
        return {held, approved, statuses: [held, approved].map(statusOf).join()}
    },
    then({held, approved, statuses}) {
        statuses == "PmntCancelled,PmntCancelled"
        held.view.attempt == null && held.view.capabilities.canPay && held.again != held.attemptId
        approved.view.attempt == null && approved.view.capabilities.canPay && approved.again != approved.attemptId
    }
})
