// Accounting's customer and supplier pages on CX-PORTALS: ExternalAccessServices' capabilities, tokens and contact
// invitations, and PortalServices' invoice reads and payment through a hosted gateway, as the PASS Billing app calls
// them. The organizations, users, site and test gateways are spec-local. PASS's Portals spec covers the pages and the
// supplier's scanned upload.
const settlement = () => ec.resource.script("component://mr-mantle/test/account/AccountingSettlementFixtures.js")
const tests = "mantle.account.PaymentTestServices."
const capture = ec.factory.getTool("MailCapture")
let f, other, site, otherSite
// A portal operation as PASS calls it: its result, or the error kind a page shows.
function portal(name, input) {
    try {
        return ec.service
            .sync()
            .throwOnError(true)
            .name("mantle.account.PortalServices." + name)
            .parameters({input})
            .call().result
    } catch (error) {
        ec.message.clearErrors()
        return {errorKind: error.moquiErrorKind || "Error", errorMessage: String(error.message)}
    }
}
// Advance the effective clock to observe an existing attempt. Its creation stamp stays fixed.
function laterInvoice(token, elapsed) {
    ec.user.setEffectiveTime(Date.now() + elapsed)
    try {
        return portal("get#Invoice", {siteId: site, token})
    } finally {
        ec.user.setEffectiveTime(null)
    }
}
const access = (name, p) => settlement().call("mantle.party.ExternalAccessServices." + name, p)
const rejected = (name, p) => settlement().rejected("mantle.party.ExternalAccessServices." + name, p)
const invoice = (amount = "100") => settlement().invoice(f, amount)
const one = (entity, fields) => settlement().lib.one(entity, fields)
function gateway(id, authorize, details) {
    settlement().call("create#mantle.account.method.PaymentGatewayConfig", {
        paymentGatewayConfigId: id,
        paymentGatewayTypeEnumId: "PgtTest",
        description: "Portal gateway " + id,
        authorizeServiceName: tests + authorize + "#PaymentAuthorization",
        captureServiceName: tests + "alwaysApprove#PaymentCapture",
        detailsServiceName: tests + details + "#PaymentDetails"
    })
    settlement().call("create#mantle.account.method.PaymentGatewayOrganization", {
        organizationPartyId: f.org,
        paymentGatewayConfigId: id,
        fromDate: 0,
        disabled: "N"
    })
}
const payThrough = paymentGatewayConfigId =>
    settlement().call("mantle.ledger.LedgerServices.store#OrganizationSwitches", {organizationPartyId: f.org, settings: {invoicePayGatewayConfigId: paymentGatewayConfigId}, changeReason: "Spec switch"})
function publicSite(siteId, org, hostname) {
    const c = settlement().call
    c("create#mantle.public.PublicSite", {
        siteId,
        name: siteId,
        statusId: "PsiPublished",
        registrationModeEnumId: "PrmInvitation",
        locale: "en",
        timeZone: "UTC",
        policyRevision: 1,
        generation: 1
    })
    c("create#mantle.public.PublicSiteParty", {siteId, partyId: ec.user.userAccount.partyId, statusId: "PspActive", roleEnumId: "PsroOwner", revision: 1})
    c("mantle.public.SiteServices.store#Mounts", {
        input: {
            siteId,
            expectedRevision: 1,
            mounts: [
                {app: "forum", pathPrefix: "/forum"},
                {app: "account", pathPrefix: "/account"},
                {app: "billing", pathPrefix: "/billing", targetId: org},
                {app: "supplier", pathPrefix: "/supplier", targetId: org}
            ],
            hosts: [{hostname, canonical: true}]
        }
    })
    return siteId
}
spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        f = settlement().fixtures("ACCT_PORTAL")
        ec.resource.script("component://mr-mantle/test/ledger/AccountingReceivablesFixtures.js").grantInvoiceSend(f)
        other = settlement().fixtures("ACCT_PORTAL_OTHER")
        site = publicSite("ACCT_PORTAL_SITE", f.org, "billing.portal.example.test")
        otherSite = publicSite("ACCT_PORTAL_OTHER_SITE", other.org, "billing.other.example.test")
        gateway("ACCT_PORTAL_HOSTED", "hostedPending", "alwaysApprove")
        gateway("ACCT_PORTAL_WAIT", "hostedPending", "alwaysPending")
        gateway("ACCT_PORTAL_DECLINE", "alwaysDecline", "alwaysApprove")
        gateway("ACCT_PORTAL_LOST", "alwaysUnknown", "alwaysApprove")
        gateway("ACCT_PORTAL_CONFLICT", "alwaysConflict", "alwaysApprove")
        gateway("ACCT_PORTAL_LEFT", "hostedPending", "pageLeft")
        gateway("ACCT_PORTAL_GONE", "hostedPending", "alwaysPending")
        gateway("ACCT_PORTAL_EXPIRED", "hostedPending", "expired")
        capture.enable()
    },
    setup() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
    },
    cleanup() {
        login("john.doe")
    },
    cleanupSpec() {
        capture.reset()
    }
})

feature("AR issues an invoice's capability in its organization; AP, another organization's user and a draft cannot", {
    when() {
        const invoiceId = invoice()
        const draft = settlement().base.draft(f).invoiceId
        login(f.users.ar)
        const issued = access("create#AccessCapability", {recordType: "Invoice", recordId: invoiceId, scopes: "InvoicePay"})
        const draftRefused = rejected("create#AccessCapability", {recordType: "Invoice", recordId: draft, scopes: "InvoicePay"})
        const scopeRefused = rejected("create#AccessCapability", {recordType: "Invoice", recordId: invoiceId, scopes: "BillUpload"})
        login(f.users.ap)
        const apRefused = rejected("create#AccessCapability", {recordType: "Invoice", recordId: invoiceId, scopes: "InvoicePay"})
        login(other.users.ar)
        const otherRefused = rejected("create#AccessCapability", {recordType: "Invoice", recordId: invoiceId, scopes: "InvoicePay"})
        login("john.doe")
        const row = one("mantle.party.ExternalAccessCapability", {externalAccessCapabilityId: issued.capabilityId})
        return {issued, row, draftRefused, scopeRefused, apRefused, otherRefused, check: access("check#AccessToken", {token: issued.token})}
    },
    then({issued, row, draftRefused, scopeRefused, apRefused, otherRefused, check}) {
        issued.token.length == 48
        issued.url == "https://billing.portal.example.test/billing/InvoicePay?token=" + issued.token
        row.tokenHash != issued.token
        row.organizationPartyId == f.org
        row.partyId == f.customer
        row.createdByUserId == f.users.ar
        draftRefused.includes("RECORD_UNAVAILABLE")
        scopeRefused.includes("SCOPE_INVALID")
        apRefused.includes("PERMISSION_DENIED")
        otherRefused.includes("ORGANIZATION_DENIED")
        check.valid == true
        check.recordType == "Invoice"
    }
})

feature("AP issues a purchase order's bill link for its supplier, listed and revoked without its token; AR cannot", {
    when() {
        const c = settlement().call
        c("create#mantle.party.Party", {partyId: "ACCT_PORTAL_SUPPLIER", partyTypeEnumId: "PtyOrganization"})
        c("create#mantle.order.OrderHeader", {orderId: "ACCT_PORTAL_PO", statusId: "OrderApproved", currencyUomId: "USD"})
        c("create#mantle.order.OrderPart", {
            orderId: "ACCT_PORTAL_PO",
            orderPartSeqId: "01",
            vendorPartyId: "ACCT_PORTAL_SUPPLIER",
            customerPartyId: f.org
        })
        login(f.users.ap)
        const issued = access("create#AccessCapability", {recordType: "Order", recordId: "ACCT_PORTAL_PO", scopes: "BillUpload"})
        const listed = access("find#AccessCapabilities", {recordType: "Order", recordId: "ACCT_PORTAL_PO"}).capabilityList
        access("revoke#AccessCapability", {capabilityId: issued.capabilityId})
        const after = access("find#AccessCapabilities", {recordType: "Order", recordId: "ACCT_PORTAL_PO"}).capabilityList
        login(f.users.ar)
        const arRefused = rejected("create#AccessCapability", {recordType: "Order", recordId: "ACCT_PORTAL_PO", scopes: "BillUpload"})
        return {issued, listed, after, arRefused}
    },
    then({issued, listed, after, arRefused}) {
        issued.url == "https://billing.portal.example.test/supplier/BillUpload?token=" + issued.token
        listed.length == 1
        listed[0].active == true
        listed[0].token === undefined
        listed[0].scopes == "BillUpload"
        after[0].active == false
        arRefused.includes("PERMISSION_DENIED")
    }
})

// Big-Reviews1 6.10: with no record, find#AccessCapabilities lists the links in effect the user may end: their own, or with all
// every one whose issuing permission they hold in its organization (revoke's rule), another user's too; another organization's
// link and a kind they may not issue are left out, and a revoked link is not listed
feature("the links a user may end: their own, and with all every one of the kinds and organizations they may issue; a revoked one is gone", {
    when() {
        const c = settlement().call
        c("create#mantle.order.OrderHeader", {orderId: "ACCT_PORTAL_PO2", statusId: "OrderApproved", currencyUomId: "USD"})
        c("create#mantle.order.OrderPart", {
            orderId: "ACCT_PORTAL_PO2",
            orderPartSeqId: "01",
            vendorPartyId: "ACCT_PORTAL_SUPPLIER",
            customerPartyId: f.org
        })
        login(f.users.ap)
        const bill = access("create#AccessCapability", {recordType: "Order", recordId: "ACCT_PORTAL_PO2", scopes: "BillUpload"})
        login(f.users.ar)
        const pay = access("create#AccessCapability", {recordType: "Invoice", recordId: invoice("30"), scopes: "InvoicePay"})
        // another organization's pay link, made by its own receivables clerk
        login(other.users.ar)
        const foreign = access("create#AccessCapability", {
            recordType: "Invoice",
            recordId: settlement().invoice(other, "20"),
            scopes: "InvoicePay"
        })
        login(f.users.ap)
        const apOwn = access("find#AccessCapabilities", {}).capabilityList
        const apAll = access("find#AccessCapabilities", {all: true}).capabilityList
        const halfNamed = rejected("find#AccessCapabilities", {recordType: "Order"})
        // a receivables editor of the organization who made none of them
        login(f.users.edit)
        const editOwn = access("find#AccessCapabilities", {}).capabilityList
        const editAll = access("find#AccessCapabilities", {all: true})
        login(f.users.ar)
        const arOwn = access("find#AccessCapabilities", {}).capabilityList
        access("revoke#AccessCapability", {capabilityId: pay.capabilityId})
        const arAfter = access("find#AccessCapabilities", {}).capabilityList
        login(f.users.edit)
        const editAfter = access("find#AccessCapabilities", {all: true}).capabilityList
        const ids = list => list.map(row => row.capabilityId)
        return {bill, pay, foreign, apOwn, apAll, halfNamed, editOwn, editAll, arOwn, arAfter, editAfter, ids}
    },
    then({bill, pay, foreign, apOwn, apAll, halfNamed, editOwn, editAll, arOwn, arAfter, editAfter, ids}) {
        ids(apOwn).includes(bill.capabilityId)
        apOwn.every(row => row.createdByUserId === f.users.ap && row.token === undefined && row.active)
        apOwn.find(row => row.capabilityId === bill.capabilityId).recordId == "ACCT_PORTAL_PO2"
        apOwn.find(row => row.capabilityId === bill.capabilityId).scopes == "BillUpload"
        ids(apAll).includes(bill.capabilityId)
        !ids(apAll).includes(pay.capabilityId)
        halfNamed.includes("RECORD_REQUIRED")
        editOwn.length == 0
        ids(editAll.capabilityList).includes(pay.capabilityId)
        editAll.capabilityList.find(row => row.capabilityId === pay.capabilityId).createdByUserId == f.users.ar
        !ids(editAll.capabilityList).includes(foreign.capabilityId)
        !ids(editAll.capabilityList).includes(bill.capabilityId)
        editAll.truncated == false
        ids(arOwn).includes(pay.capabilityId)
        !ids(arOwn).includes(bill.capabilityId)
        !ids(arAfter).includes(pay.capabilityId)
        !ids(editAfter).includes(pay.capabilityId)
    }
})

feature("a pay link shows only its invoice's public fields; another invoice, another organization's site, a revoked or an expired token say unavailable", {
    when() {
        const invoiceId = invoice("80"),
            otherInvoiceId = invoice("25")
        login(f.users.ar)
        const issued = access("create#AccessCapability", {recordType: "Invoice", recordId: invoiceId, scopes: "InvoicePay"})
        const expiring = access("create#AccessCapability", {recordType: "Invoice", recordId: invoiceId, scopes: "InvoicePay"})
        logout()
        const shown = portal("get#Invoice", {siteId: site, token: issued.token})
        const wrongInvoice = portal("get#Invoice", {siteId: site, token: issued.token, invoiceId: otherInvoiceId})
        const wrongSite = portal("get#Invoice", {siteId: otherSite, token: issued.token})
        const noToken = portal("get#Invoice", {siteId: site, invoiceId})
        const forged = portal("get#Invoice", {siteId: site, token: "x".repeat(48)})
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        settlement().call("update#mantle.party.ExternalAccessCapability", {externalAccessCapabilityId: expiring.capabilityId, thruDate: new Date(Date.now() - 1000)})
        login(f.users.ar)
        access("revoke#AccessCapability", {capabilityId: issued.capabilityId})
        logout()
        const revoked = portal("get#Invoice", {siteId: site, token: issued.token})
        const expired = portal("get#Invoice", {siteId: site, token: expiring.token})
        return {invoiceId, shown, wrongInvoice, wrongSite, noToken, forged, revoked, expired}
    },
    then({invoiceId, shown, wrongInvoice, wrongSite, noToken, forged, revoked, expired}) {
        shown.invoice.invoiceId == invoiceId
        shown.invoice.dueText.includes("80.00")
        shown.invoice.lines.length == 1
        Object.keys(shown.invoice).sort().join() ==
            "currencyUomId,due,dueDateText,dueText,fromName,invoiceDateText,invoiceId,lines,paidText,statusText,toName,totalText"
        Object.keys(shown.invoice.lines[0]).sort().join() == "amountText,description,quantity,totalText"
        shown.capabilities.canShare == false
        ;[wrongInvoice, wrongSite, noToken, forged, revoked, expired].every(out => out.errorKind == "NotFound")
        !JSON.stringify([wrongInvoice, wrongSite, revoked]).includes(invoiceId)
    }
})

feature("a hosted payment stays pending until the gateway answers: the return's claim never pays it, and a retry resumes it", {
    when() {
        const invoiceId = invoice("60")
        payThrough("ACCT_PORTAL_WAIT")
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
            "https://billing.portal.example.test/billing/InvoicePay/return?attemptId=" + started.attempt.attemptId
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
        payThrough("ACCT_PORTAL_HOSTED")
        logout()
        const started = portal("start#InvoicePayment", {siteId: site, token: paidToken, operationId: "portal-pay-0101", confirm: true})
        const result = portal("get#PaymentResult", {siteId: site, token: paidToken, attemptId: started.attempt.attemptId})
        const afterPaid = portal("get#Invoice", {siteId: site, token: paidToken})
        const again = portal("start#InvoicePayment", {siteId: site, token: paidToken, operationId: "portal-pay-0102", confirm: true})
        login("john.doe")
        payThrough("ACCT_PORTAL_DECLINE")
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

feature("an invited contact redeems into a contact of the customer, with no user group, and sees and shares only its invoices", {
    when() {
        const invoiceId = invoice("70"),
            otherCustomerInvoice = settlement().invoice(other, "20")
        login(f.users.ap)
        const apRefused = rejected("invite#Contact", {
            organizationPartyId: f.org,
            app: "billing",
            partyId: f.customer,
            emailAddress: "payer@customer.example"
        })
        login(f.users.ar)
        const invited = access("invite#Contact", {
            organizationPartyId: f.org,
            app: "billing",
            partyId: f.customer,
            emailAddress: "Payer@Customer.example"
        })
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        const c = settlement().call
        c("create#mantle.party.Party", {partyId: "ACCT_PORTAL_PAYER", partyTypeEnumId: "PtyPerson"})
        c("create#mantle.party.Person", {partyId: "ACCT_PORTAL_PAYER", firstName: "Portal", lastName: "Payer"})
        c("create#moqui.security.UserAccount", {
            userId: "ACCT_PORTAL_PAYER",
            username: "acct.portal.payer",
            partyId: "ACCT_PORTAL_PAYER",
            emailAddress: "payer@customer.example",
            currentPassword: "16ac58bbfa332c1c55bd98b53e60720bfa90d394",
            passwordHashType: "SHA"
        })
        c("create#moqui.security.public.VerifiedAddress", {
            userId: "ACCT_PORTAL_PAYER",
            emailAddress: "payer@customer.example",
            verifiedDate: ec.user.nowTimestamp
        })
        login("acct.portal.payer")
        const before = portal("find#Invoices", {siteId: site})
        c("mantle.public.SiteServices.redeem#Invitation", {input: {siteId: site, token: invited.token}})
        const list = portal("find#Invoices", {siteId: site})
        const shown = portal("get#Invoice", {siteId: site, invoiceId})
        const foreign = portal("get#Invoice", {siteId: otherSite, invoiceId: otherCustomerInvoice})
        const shared = portal("issue#InvoiceAccess", {siteId: site, invoiceId})
        logout()
        const anonymousList = portal("find#Invoices", {siteId: site})
        const viaShared = portal("get#Invoice", {siteId: site, token: shared.token})
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        const groups = settlement().lib.rows("moqui.security.UserGroupMember", {userId: "ACCT_PORTAL_PAYER"})
        return {apRefused, invited, before, list, shown, foreign, shared, anonymousList, viaShared, groups, invoiceId}
    },
    then({apRefused, invited, before, list, shown, foreign, shared, anonymousList, viaShared, groups, invoiceId}) {
        apRefused.includes("PERMISSION_DENIED")
        invited.invitationUrl.startsWith("https://billing.portal.example.test/account/Invitation?token=")
        before.invoiceList.length == 0
        list.invoiceList.some(row => row.invoiceId == invoiceId)
        list.invoiceList.every(row => row.toName.includes("ACCT_PORTAL customer"))
        shown.invoice.invoiceId == invoiceId
        shown.capabilities.canShare == true
        foreign.errorKind == "NotFound"
        shared.url.startsWith("https://billing.portal.example.test/billing/InvoicePay?token=")
        anonymousList.errorKind == "AuthenticationRequired"
        viaShared.invoice.invoiceId == invoiceId
        viaShared.capabilities.canShare == false
        groups.length == 0
    }
})

feature("send#Invoice carries the pay link of the organization's Billing site", {
    when() {
        login(f.users.ar)
        const draft = settlement().base.draft(f, "55")
        capture.clear()
        const sent = settlement().call("mantle.account.InvoiceServices.send#Invoice", {
            invoiceId: draft.invoiceId,
            organizationPartyId: f.org,
            operationKey: "portal-send-0001",
            emailTemplateId: f.emailTemplateId,
            toAddresses: "payer@customer.example",
            lastUpdatedStamp: draft.lastUpdatedStamp
        })
        // the invoice mail is attempted after the commit, in the worker pool (as AccountingDelivery's drained())
        assert(ec.factory.waitWorkerPoolEmpty(50), "Invoice mail worker pool did not drain")
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        const links = settlement().lib.rows("mantle.party.ExternalAccessCapability", {recordId: draft.invoiceId})
        return {sent, message: capture.last(), links}
    },
    then({sent, message, links}) {
        sent.successCount == 1
        message.body.includes("https://billing.portal.example.test/billing/InvoicePay?token=")
        message.body.includes("View and pay this invoice online")
        links.length == 1
        links[0].scopes == "InvoicePay"
    }
})

feature("Billing and Supplier mounts take an internal organization from an operator, survive a core save and add readiness", {
    when() {
        const c = settlement().call
        const mounts = input => settlement().rejected("mantle.public.SiteServices.store#Mounts", {input})
        const revision = () => one("mantle.public.PublicSite", {siteId: site}).policyRevision
        const notInternal = mounts({
            siteId: site,
            expectedRevision: revision(),
            mounts: [{app: "billing", pathPrefix: "/billing", targetId: f.customer}]
        })
        const forumTarget = mounts({
            siteId: site,
            expectedRevision: revision(),
            mounts: [{app: "forum", pathPrefix: "/forum", targetId: f.org}]
        })
        c("mantle.public.SiteServices.store#Mounts", {
            input: {siteId: site, expectedRevision: revision(), mounts: [{app: "forum", pathPrefix: "/forum"}, {app: "account", pathPrefix: "/account"}]}
        })
        const kept = settlement().lib.rows("mantle.public.PublicSiteApp", {siteId: site}).map(row => row.appCode + ":" + (row.targetId || ""))
        payThrough("ACCT_PORTAL_HOSTED")
        const ready = c("mantle.public.SiteServices.check#Readiness", {input: {siteId: site}}).result.checks
        payThrough(null)
        const unready = c("mantle.public.SiteServices.check#Readiness", {input: {siteId: site}}).result.checks
        return {notInternal, forumTarget, kept, ready, unready}
    },
    then({notInternal, forumTarget, kept, ready, unready}) {
        notInternal.includes("Choose the organization")
        forumTarget.includes("takes no target")
        kept.sort().join() == ["account:", "billing:" + f.org, "forum:", "supplier:" + f.org].join()
        ready.find(c => c.name == "billing payment gateway").ready == true
        ready.find(c => c.name == "billing organization").ready == true
        unready.find(c => c.name == "billing payment gateway").ready == false
    }
})

feature("a contact grant holds for its organization's Billing app only; another organization's site, the Supplier app and a CRM contact relationship give nothing", {
    when() {
        const c = settlement().call
        // an invoice of the other organization to the same customer, and a purchase order the customer supplies
        const otherOrgInvoice = settlement().invoice({...other, customer: f.customer}, "15")
        const ownInvoice = invoice("16")
        c("create#mantle.order.OrderHeader", {orderId: "ACCT_PORTAL_PO_CUST", statusId: "OrderApproved", currencyUomId: "USD"})
        c("create#mantle.order.OrderPart", {orderId: "ACCT_PORTAL_PO_CUST", orderPartSeqId: "01", vendorPartyId: f.customer, customerPartyId: f.org})
        // a person who is only a CRM contact of the customer
        c("create#mantle.party.Party", {partyId: "ACCT_PORTAL_CRM", partyTypeEnumId: "PtyPerson"})
        c("create#moqui.security.UserAccount", {
            userId: "ACCT_PORTAL_CRM",
            username: "acct.portal.crm",
            partyId: "ACCT_PORTAL_CRM",
            currentPassword: "16ac58bbfa332c1c55bd98b53e60720bfa90d394",
            passwordHashType: "SHA"
        })
        c("create#mantle.party.PartyRelationship", {
            fromPartyId: "ACCT_PORTAL_CRM",
            toPartyId: f.customer,
            relationshipTypeEnumId: "PrtContact",
            fromDate: 0
        })
        login("acct.portal.payer")
        const own = portal("get#Invoice", {siteId: site, invoiceId: ownInvoice})
        const otherOrg = portal("get#Invoice", {siteId: otherSite, invoiceId: otherOrgInvoice})
        const supplierApp = portal("get#Submission", {siteId: site, orderId: "ACCT_PORTAL_PO_CUST"})
        login("acct.portal.crm")
        const crm = portal("get#Invoice", {siteId: site, invoiceId: ownInvoice})
        const crmList = portal("find#Invoices", {siteId: site})
        return {own, otherOrg, supplierApp, crm, crmList}
    },
    then({own, otherOrg, supplierApp, crm, crmList}) {
        !!own.invoice
        otherOrg.errorKind == "NotFound"
        supplierApp.errorKind == "NotFound"
        crm.errorKind == "NotFound"
        crmList.invoiceList.length == 0
    }
})

feature("the posting guard lets only the marked portal payment through: another source with no user, or with a public account, is refused", {
    when() {
        const c = settlement().call
        // promised payments of another organization, delivered below by no user and by a public account
        const promised = () =>
            c("mantle.account.PaymentServices.create#Payment", {
                fromPartyId: other.customer,
                toPartyId: other.org,
                paymentTypeEnumId: "PtInvoicePayment",
                paymentInstrumentEnumId: "PiCompanyCheck",
                amount: "12",
                amountUomId: "USD",
                statusId: "PmntPromised",
                effectiveDate: ec.user.nowTimestamp
            }).paymentId
        const ids = [promised(), promised(), promised()]
        const unmarked = () =>
            settlement().rejected("update#mantle.account.payment.Payment", {
                paymentId: ids.shift(),
                statusId: "PmntDelivered",
                effectiveDate: ec.user.nowTimestamp
            })
        logout()
        ec.artifactExecution.disableAuthz()
        const noUser = unmarked()
        // a marker naming another payment does not help either
        ec.context.sharedMap["mantle.portalPaymentId"] = "ACCT_PORTAL_NOT_THIS"
        const otherMarked = unmarked()
        delete ec.context.sharedMap["mantle.portalPaymentId"]
        login("acct.portal.payer")
        ec.artifactExecution.disableAuthz()
        const publicAccount = unmarked()
        return {noUser, otherMarked, publicAccount}
    },
    then({noUser, otherMarked, publicAccount}) {
        noUser.includes("Posting organization is not available")
        otherMarked.includes("Posting organization is not available")
        publicAccount.includes("Posting organization is not available")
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
        payThrough("ACCT_PORTAL_HOSTED")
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
        payThrough("ACCT_PORTAL_WAIT")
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
        payThrough("ACCT_PORTAL_LOST")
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
        payThrough("ACCT_PORTAL_CONFLICT")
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
            paymentGatewayConfigId: "ACCT_PORTAL_HOSTED",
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
        payThrough("ACCT_PORTAL_WAIT")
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

feature("a new pay link ends the invoice's earlier ones, an expiry is capped at a year, and an issuer revokes a link to a cancelled invoice", {
    when() {
        const invoiceId = invoice("27")
        login(f.users.ar)
        const first = settlement().call("mantle.account.PortalServices.issue#InvoiceAccess", {input: {invoiceId}}).result
        const second = settlement().call("mantle.account.PortalServices.issue#InvoiceAccess", {input: {invoiceId}}).result
        const far = access("create#AccessCapability", {
            recordType: "Invoice",
            recordId: invoiceId,
            scopes: "InvoicePay",
            thruDate: new Date(Date.now() + 5 * 366 * 86400000)
        })
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        settlement().call("update#mantle.account.invoice.Invoice", {invoiceId, statusId: "InvoiceCancelled"})
        login(f.users.ar)
        const revoked = access("revoke#AccessCapability", {capabilityId: far.capabilityId})
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        const row = id => one("mantle.party.ExternalAccessCapability", {externalAccessCapabilityId: id})
        return {first: row(first.capabilityId), second: row(second.capabilityId), far: row(far.capabilityId), revoked}
    },
    then({first, second, far, revoked}) {
        first.revokedDate != null
        second.revokedDate == null
        Number(far.thruDate) <= Date.now() + 367 * 86400000
        revoked.revoked == true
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
        payThrough("ACCT_PORTAL_HOSTED")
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
        payThrough("ACCT_PORTAL_WAIT")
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
        const held = start("24", "ACCT_PORTAL_WAIT")
        const gone = start("25", "ACCT_PORTAL_GONE")
        const left = start("26", "ACCT_PORTAL_LEFT")
        c("update#mantle.account.payment.Payment", {paymentId: gone.attemptId, statusId: "PmntAuthorized"})
        c("update#mantle.account.method.PaymentGatewayConfig", {
            paymentGatewayConfigId: "ACCT_PORTAL_GONE",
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
        // the job asks about the young ones however many old ones are open
        const young = start("27", "ACCT_PORTAL_HOSTED")
        ec.entity.runSqlStatement(
            "transactional",
            "UPDATE portal_payment_attempt SET created_date = created_date - INTERVAL '8 days' WHERE payment_id = '" + held.attemptId + "'",
            1
        )
        const open = lib.rows("mantle.account.payment.PortalPaymentAttempt", {settledDate: null, purposeEnumId: "PapInvoice"}).length
        const job = c("mantle.account.PortalServices.resolve#PortalPayments", {limit: open - 1})
        return {
            open,
            job,
            held,
            heldView,
            goneView,
            leftView,
            again,
            payments: lib.rows("mantle.account.payment.Payment", {forInvoiceId: held.invoiceId}).length,
            statuses: [held, gone, left, young].map(statusOf).join()
        }
    },
    then({open, job, held, heldView, goneView, leftView, again, payments, statuses}) {
        statuses == "PmntPromised,PmntAuthorized,PmntCancelled,PmntDelivered"
        heldView.attempt.state == "pending"
        again.attempt.attemptId == held.attemptId
        payments == 1
        job.checked == open
        goneView.attempt.state == "pending"
        leftView.attempt == null && leftView.capabilities.canPay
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
            payThrough("ACCT_PORTAL_EXPIRED")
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

feature("a contact's shared pay link never ends the organization's emailed link; each kind replaces only its own", {
    when() {
        const invoiceId = invoice("19")
        const issue = input => settlement().call("mantle.account.PortalServices.issue#InvoiceAccess", {input}).result
        login(f.users.ar)
        const emailed = issue({invoiceId})
        login("acct.portal.payer")
        const shared = issue({siteId: site, invoiceId})
        const sharedAgain = issue({siteId: site, invoiceId})
        const revoked = id => {
            login("john.doe")
            ec.artifactExecution.disableAuthz()
            return one("mantle.party.ExternalAccessCapability", {externalAccessCapabilityId: id}).revokedDate != null
        }
        const emailedAfterShares = revoked(emailed.capabilityId)
        login(f.users.ar)
        const emailedAgain = issue({invoiceId})
        return {
            emailedAfterShares,
            emailed: revoked(emailed.capabilityId),
            shared: revoked(shared.capabilityId),
            sharedAgain: revoked(sharedAgain.capabilityId),
            emailedAgain: revoked(emailedAgain.capabilityId)
        }
    },
    then({emailedAfterShares, emailed, shared, sharedAgain, emailedAgain}) {
        emailedAfterShares == false
        emailed == true
        shared == true
        sharedAgain == false
        emailedAgain == false
    }
})

feature("Billing's and the bill upload's posts count against the requester first (SEC-PSS-26)", {
    when() {
        const invoiceId = invoice("12")
        login(f.users.ar)
        const token = access("create#AccessCapability", {recordType: "Invoice", recordId: invoiceId, scopes: "InvoicePay"}).token
        logout()
        // a requester of this feature's own, its posts' bucket filled to the limit for this window (record#Attempt's, Account.js)
        const requester = "spec:billing-post-throttle"
        const timeMillis = ec.user.timestampMillis(ec.user.nowTimestamp)
        const bucketId = ec.user.singleUseCodeHash(
            "billing-post:" + requester + ":" + Math.floor(timeMillis / 600000)
        )
        settlement().call("org.moqui.CounterServices.adjust#BucketCounter", {
            counterScope: "PublicAccount", counterKey: bucketId,
            timeMillis, windowMillis: 600000, delta: 60
        })
        const as = (who, name, input) => {
            ec.user.context.passRequester = who
            try {
                return portal(name, input)
            } finally {
                ec.user.context.remove("passRequester")
            }
        }
        const pay = {siteId: site, token, operationId: "portal-throttle-01"}
        const result = {
            payment: as(requester, "start#InvoicePayment", {...pay, confirm: true}),
            bill: as(requester, "submit#SupplierBill", {siteId: site, token: "b".repeat(48), operationId: "portal-throttle-02"}),
            share: as(requester, "issue#InvoiceAccess", {siteId: site, invoiceId}),
            // another requester's post goes on to the payment's own checks
            other: as("spec:billing-post-other", "start#InvoicePayment", pay)
        }
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        ec.entity.find("moqui.server.BucketCounter").condition("bucketId", bucketId).deleteAll()
        return result
    },
    then({payment, bill, share, other}) {
        payment.errorKind == "Tarpit"
        bill.errorKind == "Tarpit"
        share.errorKind == "Tarpit"
        other.errorKind == "Unprocessable"
        other.errorMessage.includes("Confirm the payment")
    }
})
feature("token lookups count before the lookup: past the limit even a good token is refused, with no hit or miss told", {
    when() {
        const invoiceId = invoice("11")
        login(f.users.ar)
        const token = access("create#AccessCapability", {recordType: "Invoice", recordId: invoiceId, scopes: "InvoicePay"}).token
        logout()
        let refusedAt = null
        for (let i = 0; i < 150 && refusedAt == null; i++) {
            const out = portal("get#Invoice", {siteId: site, token: i % 2 ? token : "y".repeat(48)})
            if (out.errorKind == "Tarpit") refusedAt = i
        }
        const good = portal("get#Invoice", {siteId: site, token})
        const bad = portal("get#Invoice", {siteId: site, token: "z".repeat(48)})
        login("john.doe")
        return {refusedAt, good, bad}
    },
    then({refusedAt, good, bad}) {
        refusedAt != null
        good.errorKind == "Tarpit"
        bad.errorKind == "Tarpit"
    },
    // the bucket this feature filled goes, so a later spec's links (mr-pass Portals, on a worker soon after) are not
    // refused for this requester for the rest of the ten minutes; other limits' buckets stay
    cleanup() {
        const old = ec.artifactExecution.disableAuthz()
        try {
            ec.entity.find("moqui.server.BucketCounter").condition("counterScope", "PublicAccount").condition("countValue", "greater", 100).deleteAll()
        } finally {
            if (!old) ec.artifactExecution.enableAuthz()
        }
    }
})

feature("an inviter lists a customer's contacts and ends one's access with the links that contact made; the others keep theirs, and a contact relationship that ends takes its access along, but for a mailbox another contact shares", {
    when() {
        const c = settlement().call
        const emailOf = name => name + "@leaving.example"
        const contact = name => {
            const id = "ACCT_PORTAL_" + name.toUpperCase()
            login(f.users.ar)
            const {token} = access("invite#Contact", {organizationPartyId: f.org, app: "billing", partyId: f.customer, emailAddress: emailOf(name)})
            login("john.doe")
            ec.artifactExecution.disableAuthz()
            c("create#mantle.party.Party", {partyId: id, partyTypeEnumId: "PtyPerson"})
            c("create#mantle.party.Person", {partyId: id, firstName: name, lastName: "Contact"})
            c("create#moqui.security.UserAccount", {
                userId: id,
                username: id.toLowerCase(),
                partyId: id,
                emailAddress: emailOf(name),
                currentPassword: "16ac58bbfa332c1c55bd98b53e60720bfa90d394",
                passwordHashType: "SHA"
            })
            c("create#moqui.security.public.VerifiedAddress", {userId: id, emailAddress: emailOf(name), verifiedDate: ec.user.nowTimestamp})
            login(id.toLowerCase())
            c("mantle.public.SiteServices.redeem#Invitation", {input: {siteId: site, token}})
            return id
        }
        // two invoices, as a contact's new link replaces the earlier one of the same invoice
        const invoiceId = invoice("35"),
            leaverInvoice = invoice("36")
        const [leaver, stayer, mover] = ["leaver", "stayer", "mover"].map(contact)
        const opens = username => {
            login(username.toLowerCase())
            return !!portal("get#Invoice", {siteId: site, invoiceId}).invoice
        }
        const linkOf = username => {
            login(username.toLowerCase())
            return portal("issue#InvoiceAccess", {siteId: site, invoiceId}).capabilityId
        }
        const madeByStayer = linkOf(stayer)
        login(f.users.ar)
        const madeByOrganization = access("create#AccessCapability", {recordType: "Invoice", recordId: invoiceId, scopes: "InvoicePay"}).capabilityId
        login(leaver.toLowerCase())
        const madeByLeaver = portal("issue#InvoiceAccess", {siteId: site, invoiceId: leaverInvoice}).capabilityId
        const listed = username => {
            login(username)
            return access("find#Contacts", {outsidePartyId: f.customer}).contactList.filter(row => [leaver, stayer, mover].includes(row.partyId))
        }
        const forAr = listed(f.users.ar)
        const forAp = listed(f.users.ap)
        const grantId = forAr.find(row => row.partyId == leaver).externalAccessContactId
        login(f.users.ap)
        const apRefused = rejected("end#Contact", {externalAccessContactId: grantId, outsidePartyId: f.customer})
        login(f.users.ar)
        access("end#Contact", {externalAccessContactId: grantId, outsidePartyId: f.customer})
        const afterEnd = listed(f.users.ar).map(row => row.partyId).sort()
        const active = capabilityId => {
            login("john.doe")
            ec.artifactExecution.disableAuthz()
            return !one("mantle.party.ExternalAccessCapability", {externalAccessCapabilityId: capabilityId}).revokedDate
        }
        const links = [madeByLeaver, madeByStayer, madeByOrganization].map(active)
        const stays = opens(stayer)
        // the customer's own record of the third contact, a person of the same email address
        const recorded = (partyId, name) => {
            login("john.doe")
            ec.artifactExecution.disableAuthz()
            c("create#mantle.party.Party", {partyId, partyTypeEnumId: "PtyPerson"})
            const contactMechId = c("create#mantle.party.contact.ContactMech", {contactMechTypeEnumId: "CmtEmailAddress", infoString: emailOf(name)}).contactMechId
            c("create#mantle.party.contact.PartyContactMech", {partyId, contactMechId, contactMechPurposeId: "EmailPrimary", fromDate: 0})
            const relationship = {fromPartyId: partyId, toPartyId: f.customer, relationshipTypeEnumId: "PrtContact", fromDate: 0}
            return c("create#mantle.party.PartyRelationship", relationship).partyRelationshipId
        }
        const moverRelationship = recorded("ACCT_PORTAL_MOVER_CRM", "mover")
        // two recorded contacts of the one mailbox the second contact signs in with
        const mailboxRelationship = recorded("ACCT_PORTAL_BOX_A", "stayer")
        recorded("ACCT_PORTAL_BOX_B", "stayer")
        const whileContact = opens(mover)
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        for (const partyRelationshipId of [moverRelationship, mailboxRelationship])
            c("update#mantle.party.PartyRelationship", {partyRelationshipId, thruDate: ec.user.nowTimestamp})
        const afterRelationship = listed(f.users.ar).map(row => row.partyId)
        return {leaver, stayer, mover, forAr, forAp, apRefused, afterEnd, links, stays, whileContact, afterRelationship, still: opens(stayer)}
    },
    then({leaver, stayer, mover, forAr, forAp, apRefused, afterEnd, links, stays, whileContact, afterRelationship, still}) {
        forAr.map(row => row.partyId).sort().join() == [leaver, mover, stayer].sort().join()
        forAr.every(row => row.app == "billing" && row.organizationPartyId == f.org)
        forAp.length == 0
        apRefused.includes("PERMISSION_DENIED")
        afterEnd.join() == [mover, stayer].sort().join()
        links.join() == "false,true,true"
        stays == true
        whileContact == true
        afterRelationship.join() == stayer
        still == true
    }
})
