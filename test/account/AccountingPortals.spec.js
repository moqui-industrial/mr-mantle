// Accounting's customer and supplier pages on CX-PORTALS: ExternalAccessServices' capabilities, tokens and contact
// invitations, and PortalServices' invoice reads, as the PASS Billing app calls them (AccountingPortalPayments.spec.js pays).
// The organizations, users, site and test gateway are spec-local. PASS's Portals spec covers the pages and the supplier's
// scanned upload.
const settlement = () => ec.resource.script("component://mr-mantle/test/account/AccountingSettlementFixtures.js")
const fixtures = () => ec.resource.script("component://mr-mantle/test/account/PortalFixtures.js")
const capture = ec.factory.getTool("MailCapture")
let f, other, site, otherSite
const {portal, access, publicSite} = fixtures()
const gateway = (...p) => fixtures().gateway(f.org, ...p)
const payThrough = id => fixtures().payThrough(f.org, id)
const rejected = (name, p) => settlement().rejected("mantle.party.ExternalAccessServices." + name, p)
const invoice = (amount = "100") => settlement().invoice(f, amount)
const one = (entity, fields) => settlement().lib.one(entity, fields)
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

feature("send#Invoice carries the pay link of the organization's Billing site; the stored message keeps none, and sending it again makes one", {
    when() {
        login(f.users.ar)
        const draft = settlement().base.draft(f, "55")
        capture.clear()
        // a note may say anything: the words of a struck link, with another invoice's link named, are text
        const typed = "LINK-NOT-KEPT." + settlement().lib.rows("mantle.party.ExternalAccessCapability", {recordType: "Invoice"})[0].externalAccessCapabilityId
        const sent = settlement().call("mantle.account.InvoiceServices.send#Invoice", {
            invoiceId: draft.invoiceId,
            organizationPartyId: f.org,
            operationKey: "portal-send-0001",
            emailTemplateId: f.emailTemplateId,
            toAddresses: "payer@customer.example",
            note: typed,
            lastUpdatedStamp: draft.lastUpdatedStamp
        })
        // the invoice mail is attempted after the commit, in the worker pool (as AccountingDelivery's drained())
        assert(ec.factory.waitWorkerPoolEmpty(50), "Invoice mail worker pool did not drain")
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        const links = settlement().lib.rows("mantle.party.ExternalAccessCapability", {recordId: draft.invoiceId})
        const message = capture.last()
        const emailMessageId = settlement().lib.rows("mantle.account.invoice.InvoiceEmailMessage", {invoiceId: draft.invoiceId})[0].emailMessageId
        const storedMessage = () => one("moqui.basic.email.EmailMessage", {emailMessageId})
        const stored = storedMessage()
        const tokenOf = mail => (/InvoicePay\?token=([A-Za-z0-9_-]{48})/.exec(mail.body) || [])[1]
        settlement().call("mantle.party.MessageServices.resend#EmailMessage", {emailMessageId})
        const again = capture.last()
        const opened = token => portal("get#Invoice", {siteId: site, token}).invoice?.invoiceId
        // sent by a service that keeps no delivery and returned: the mail queue's retry makes the link again when the invoice is
        // the message's own
        const returned = filed => {
            const {emailMessageId: id} = settlement().call("create#moqui.basic.email.EmailMessage", {
                statusId: "ES_READY",
                emailServerId: stored.emailServerId,
                fromAddress: stored.fromAddress,
                toAddresses: "payer@customer.example",
                subject: "Copy",
                body: "<p>https://billing.portal.example.test/billing/InvoicePay?token=" + tokenOf(message) + "</p>"
            })
            if (filed) settlement().call("create#mantle.account.invoice.InvoiceEmailMessage", {invoiceId: draft.invoiceId, emailMessageId: id})
            settlement().call("org.moqui.mail.EmailServices.send#EmailMessage", {emailMessageId: id})
            settlement().call("update#moqui.basic.email.EmailMessage", {emailMessageId: id, statusId: "ES_BOUNCED"})
            const O = "org.moqui.admin.OperationServices."
            const row = settlement().call(O + "find#MailOutcomes", {emailMessageId: id, state: "all"}).outcomeList[0]
            const recover = revision => settlement().call("mantle.party.MessageServices.recover#OwnedMailOutcome", {
                emailMessageId: id, ownerRef: row.ownerRef, action: "retry", expectedRevision: revision})
            // one that somebody else has begun or changed since is not sent beside them
            const stale = recover("1")
            const sends = capture.count()
            const unfiled = filed ? null : recover(row.revision)
            const done = settlement().call(O + "retry#MailOutcome", {emailMessageId: id, expectedRevision: row.revision})
            return {row, stale, unfiled, done, sends: capture.count() - sends, last: capture.last(), after: one("moqui.basic.email.EmailMessage", {emailMessageId: id})}
        }
        const retried = returned(true)
        const foreign = returned(false)
        const retriedOpens = opened(tokenOf(retried.last))
        const openedFirst = opened(tokenOf(message))
        const openedAgain = opened(tokenOf(again))
        // the link of the first message ended: the one that sending it again made ends with it
        login(f.users.ar)
        access("revoke#AccessCapability", {capabilityId: links[0].externalAccessCapabilityId})
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        const afterRevoke = [opened(tokenOf(message)), opened(tokenOf(again))]
        return {
            afterRevoke, typed, retried, foreign, retriedOpens,
            sent, message, links, stored, again, storedAgain: storedMessage(), invoiceId: draft.invoiceId,
            token: tokenOf(message), newToken: tokenOf(again), opens: openedFirst, opensAgain: openedAgain
        }
    },
    then({afterRevoke, typed, retried, foreign, retriedOpens, sent, message, links, stored, again, storedAgain, invoiceId, token, newToken, opens, opensAgain}) {
        message.body.includes(typed) && stored.body.includes(typed) && again.body.includes(typed)
        links.every(link => link.createdByUserId == links[0].createdByUserId)
        retried.row.retryEligible == true && retried.row.abandonEligible == true && retried.stale.reasonCode == "STALE_REVISION"
        retried.done.applied == true && retried.sends == 1 && retriedOpens == invoiceId
        retried.after.statusId == "ES_SENT" && retried.after.sendClaimDate == null && retried.after.body.includes("token=LINK-NOT-KEPT")
        foreign.row.retryEligible == false && foreign.row.abandonEligible == true
        foreign.unfiled.reasonCode == "LINK_NOT_KEPT" && foreign.done.applied != true && foreign.sends == 0
        foreign.after.statusId == "ES_BOUNCED" && foreign.after.sendClaimDate == null
        sent.successCount == 1
        message.body.includes("https://billing.portal.example.test/billing/InvoicePay?token=")
        message.body.includes("View and pay this invoice online")
        links.length > 0 && links.every(link => link.scopes == "InvoicePay")
        opens == invoiceId
        stored.statusId == "ES_SENT" && stored.body.includes("/billing/InvoicePay?token=LINK-NOT-KEPT")
        !stored.body.includes(token) && !String(stored.bodyText).includes(token)
        afterRevoke.every(shown => shown == null)
        again.toList.join() == message.toList.join() && newToken != token
        opensAgain == invoiceId
        !storedAgain.body.includes(newToken) && storedAgain.body.includes("InvoicePay?token=LINK-NOT-KEPT")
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
        // get#PortalCounts beside the list: a paid invoice and another customer's of the organization are there to be left out
        const counts = (username, siteId = site) => {
            login(username)
            return portal("get#PortalCounts", {siteId})
        }
        // the list beside the number
        const counted = () => {
            const {counts: found} = counts("acct.portal.payer")
            const rows = portal("find#Invoices", {siteId: site}).invoiceList
            return {found, open: rows.filter(row => row.dueText != "$0.00").length, all: rows.length, ids: rows.map(row => row.invoiceId)}
        }
        const asOperator = () => {
            login("john.doe")
            ec.artifactExecution.disableAuthz()
        }
        asOperator()
        const paid = invoice("17")
        const unpaid = counted()
        asOperator()
        c("mantle.account.PaymentServices.apply#InvoicePayment", {invoiceId: paid, paymentId: settlement().payment(f, "17")})
        settlement().invoice({...f, customer: other.customer}, "18")
        const settled = counted()
        const noContact = counts("acct.portal.crm")
        const elsewhere = counts("acct.portal.payer", otherSite)
        asOperator()
        const {externalAccessContactId} = one("mantle.party.ExternalAccessContact", {partyId: "ACCT_PORTAL_PAYER", app: "billing"})
        const grantUntil = thruDate => {
            asOperator()
            c("update#mantle.party.ExternalAccessContact", {externalAccessContactId, thruDate})
        }
        grantUntil(ec.user.nowTimestamp)
        const ended = counts("acct.portal.payer")
        grantUntil(null)
        logout()
        const anonymous = portal("get#PortalCounts", {siteId: site})
        asOperator()
        return {own, otherOrg, otherOrgInvoice, supplierApp, crm, crmList, unpaid, settled, noContact, elsewhere, ended, anonymous}
    },
    then({own, otherOrg, otherOrgInvoice, supplierApp, crm, crmList, unpaid, settled, noContact, elsewhere, ended, anonymous}) {
        // the number is that of the list's rows still to be paid, and nothing else is told
        JSON.stringify(unpaid.found) == JSON.stringify({invoices: unpaid.open})
        !settled.ids.includes(otherOrgInvoice)
        settled.found.invoices == settled.open && settled.open < settled.all
        settled.found.invoices == unpaid.found.invoices - 1
        // who is no contact has none; the contact, who is a party of their own with a verified address, has their own alone, which are none:
        // on the site of another organization with an invoice to the customer, and once the grant is ended
        noContact.counts === null && elsewhere.counts.invoices === 0 && ended.counts.invoices === 0
        anonymous.errorKind == "AuthenticationRequired"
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

feature("inviting a contact again ends their earlier invitation, and deleting the contact ends the access it gave", {
    when() {
        const c = settlement().call
        const id = "ACCT_PORTAL_GOER",
            emailAddress = "goer@leaving.example"
        const invite = emailAddress => {
            login(f.users.ar)
            return access("invite#Contact", {organizationPartyId: f.org, app: "billing", partyId: f.customer, emailAddress})
        }
        const [first, second] = [invite(emailAddress), invite(emailAddress)]
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        for (const partyId of [id, id + "_CRM"]) c("create#mantle.party.Party", {partyId, partyTypeEnumId: "PtyPerson"})
        c("create#mantle.party.Person", {partyId: id, firstName: "Goer", lastName: "Contact"})
        c("create#moqui.security.UserAccount", {userId: id, username: id.toLowerCase(), partyId: id, emailAddress,
            currentPassword: "16ac58bbfa332c1c55bd98b53e60720bfa90d394", passwordHashType: "SHA"})
        c("create#moqui.security.public.VerifiedAddress", {userId: id, emailAddress, verifiedDate: ec.user.nowTimestamp})
        // the customer's contact, with the account's address and another
        for (const infoString of [emailAddress, "goer@home.example"]) {
            const {contactMechId} = c("create#mantle.party.contact.ContactMech", {contactMechTypeEnumId: "CmtEmailAddress", infoString})
            c("create#mantle.party.contact.PartyContactMech", {partyId: id + "_CRM", contactMechId, contactMechPurposeId: "EmailPrimary", fromDate: 0})
        }
        c("create#mantle.party.PartyRelationship", {fromPartyId: id + "_CRM", toPartyId: f.customer, relationshipTypeEnumId: "PrtContact", fromDate: 0})
        const redeem = token => {
            login(id.toLowerCase())
            try {
                return ec.service.sync().throwOnError(true).name("mantle.public.SiteServices.redeem#Invitation")
                    .parameters({input: {siteId: site, token}}).call().result.state
            } catch (error) {
                ec.message.clearErrors()
                return error.moquiErrorKind
            }
        }
        const redeemed = [redeem(first.token), redeem(second.token)]
        const held = () => {
            login(f.users.ar)
            return access("find#Contacts", {outsidePartyId: f.customer}).contactList.filter(row => row.partyId == id)
        }
        const open = invitationId => !one("mantle.public.PublicSiteInvitation", {publicSiteInvitationId: invitationId}).revokedDate
        // ending the access ends an invitation to the contact's other address too
        const elsewhere = invite("goer@home.example")
        const before = held()
        login(f.users.ar)
        access("end#Contact", {externalAccessContactId: before[0].externalAccessContactId, outsidePartyId: f.customer})
        const ended = [held().length, open(elsewhere.invitationId)]
        const third = invite(emailAddress)
        const back = [redeem(third.token), held().length]
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        const deleted = c("mantle.party.ContactBookServices.delete#Contact", {partyId: id + "_CRM"})
        return {redeemed, before: before.length, ended, back, gone: deleted.removed || deleted.disabled, after: held().length}
    },
    then({redeemed, before, ended, back, gone, after}) {
        redeemed == ["NotFound", "active"]
        before == 1
        ended == [0, false]
        back == ["active", 1]
        gone == true
        after == 0
    }
})

feature("the end of a contact's membership of the site ends their access to its portal pages, while a suspension leaves it", {
    when() {
        // the contact who stays in the feature above
        const partyId = "ACCT_PORTAL_STAYER"
        const invoiceId = invoice("37")
        const membership = () => one("mantle.public.PublicSiteParty", {siteId: site, partyId})
        const opens = () => {
            login(partyId.toLowerCase())
            const reached = !!portal("get#Invoice", {siteId: site, invoiceId}).invoice
            login("john.doe")
            ec.artifactExecution.disableAuthz()
            return reached
        }
        const suspend = statusId => settlement().call("update#mantle.public.PublicSiteParty", {siteId: site, partyId, statusId})
        suspend("PspSuspended")
        const whileSuspended = opens()
        suspend("PspActive")
        login(partyId.toLowerCase())
        settlement().call("mantle.public.SiteServices.leave#Site", {input: {siteId: site, expectedRevision: membership().revision}})
        return {whileSuspended, afterEnd: opens(), statusId: membership().statusId}
    },
    then({whileSuspended, afterEnd, statusId}) {
        whileSuspended == true
        afterEnd == false
        statusId == "PspEnded"
    }
})
