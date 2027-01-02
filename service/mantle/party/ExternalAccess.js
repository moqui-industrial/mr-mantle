// External access (CX-PORTALS): one record of an organization for an outside party, reached through a bearer token or
// by a signed-in contact of that party. The record types are listed here with the permission an internal user needs to
// issue or revoke their capabilities; an app's Mantle services (PortalServices, and later Purchasing's and Customer
// Service's) call check() first and keep no token rules of their own. Deny by default: an unknown record type, scope,
// expired, revoked or foreign token is unavailable, and says nothing about the record.
const lib = ec.resource.script("component://mr-mantle/service/mantle/account/InvoiceWorkflowLib.js")
const {find, one, rows, call, uncheckedCall, denied} = lib
const C = "mantle.party.ExternalAccessCapability"
const issuedInvoice = ec.resource.script("component://mr-mantle/service/mantle/ledger/InvoiceBalances.js").issuedStatuses
const closedOrder = ["OrderOpen", "OrderRequested", "OrderProposed", "OrderRejected", "OrderCancelled"]
// a supplier's quote (Purchasing P11): a purchase order requested of the supplier or proposed by it (F32)
const quoteStatuses = ["OrderRequested", "OrderProposed"]
const internal = partyId => !!partyId && !!one("mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"})
// The purchase part of an order: the buying organization (internal) as customer, an outside supplier as vendor.
function purchasePart(orderId) {
    const part = rows("mantle.order.OrderPart", {orderId}).find(
        row => internal(row.customerPartyId) && row.vendorPartyId && !internal(row.vendorPartyId)
    )
    return part
        ? {organizationPartyId: part.customerPartyId, partyId: part.vendorPartyId, orderPartSeqId: part.orderPartSeqId}
        : null
}
// Each record type: what it is for an outside party (organization, party) when it may be reached at all, the
// permissions (any one of them) to issue or revoke its capabilities, and its page (by the first scope with one of its own).
const records = {
    Invoice: {
        entityName: "mantle.account.invoice.Invoice",
        permissions: ["RECEIVABLE_EDIT"],
        scopes: ["InvoicePay"],
        page: {app: "billing", path: "/InvoicePay?token="},
        // Shop P6 (design-shop §9 AccountOverview, R-SHP-W06): the customer's own verified account reaches its invoice
        self: true,
        resolve(recordId) {
            const invoice = one("mantle.account.invoice.InvoiceAndOrganization", {invoiceId: recordId, direction: "receivable"})
            if (!invoice || !issuedInvoice.includes(invoice.statusId) || invoice.organizationPartyId !== invoice.fromPartyId || !internal(invoice.fromPartyId)) return null
            if (internal(invoice.toPartyId)) return null
            return {organizationPartyId: invoice.fromPartyId, partyId: invoice.toPartyId}
        }
    },
    // a purchase order: AP's bill link (PAYABLE_EDIT, Accounting P18), and the buyer's link mailed with the order
    // (PURCHASE_ORDER_EDIT, send#PurchaseOrder; Purchasing P16), which opens OrderAcknowledgement with BillUpload beside it
    Order: {
        entityName: "mantle.order.OrderHeader",
        permissions: ["PAYABLE_EDIT", "PURCHASE_ORDER_EDIT"],
        scopes: ["BillUpload", "OrderAcknowledgement"],
        page: {app: "supplier", path: "/BillUpload?token="},
        pages: {OrderAcknowledgement: "/OrderAcknowledgement?token="},
        resolve(recordId) {
            const order = one("mantle.order.OrderHeader", {orderId: recordId})
            if (!order || closedOrder.includes(order.statusId)) return null
            return purchasePart(recordId)
        }
    },
    // a supplier's quote order while it is requested or proposed (Purchasing P16, F32): the RFQ's link mailed to the
    // supplier (send#QuoteRequest), which opens QuoteResponse
    Quote: {
        entityName: "mantle.order.OrderHeader",
        permissions: ["PURCHASE_ORDER_EDIT"],
        scopes: ["QuoteResponse"],
        page: {app: "supplier", path: "/QuoteResponse?token="},
        resolve(recordId) {
            const order = one("mantle.order.OrderHeader", {orderId: recordId})
            if (!order || !quoteStatuses.includes(order.statusId)) return null
            return purchasePart(recordId)
        }
    },
    // a service queue's intake token (Customer Service P6, F10, F61): the queue's public form (the Support app's
    // NewCustomerCase, P15) takes it; a queue has no outside party, so the record kind is party-less and only a token reaches
    // it, never a signed-in contact
    RequestCategory: {
        entityName: "mantle.request.RequestCategory",
        permissions: ["SUPPORT_POLICY_EDIT"],
        scopes: ["CaseIntake"],
        page: {app: "support", path: "/NewCustomerCase?token="},
        partyless: true,
        resolve(recordId) {
            const category = one("mantle.request.RequestCategory", {requestCategoryId: recordId})
            if (!category || !internal(category.ownerPartyId)) return null
            const queue = Array.from(
                find("mantle.request.support.ServiceQueue", {requestCategoryId: recordId})
                    .condition(ec.entity.conditionFactory.makeCondition("fromDate", "is-not-null", null))
                    .conditionDate("fromDate", "thruDate", ec.user.nowTimestamp)
                    .list()
            )[0]
            return queue ? {organizationPartyId: category.ownerPartyId, partyId: null} : null
        }
    },
    // a support case, read by its customer's contacts (Customer Service P6 registers it; the Support app's CustomerCase
    // reads it, P15): a case (a CaseProfile) of an internal organization (its OrgInternal party) for its customer
    Request: {
        entityName: "mantle.request.Request",
        permissions: ["SUPPORT_CASE_EDIT"],
        scopes: ["CaseView"],
        page: {app: "support", path: "/CustomerCase?token="},
        // P15: the customer's own account reaches it (self), and a contact reaches only a case they filed or report, unless
        // a customer administrator (organization-wide visibility; design §8 Access)
        self: true,
        contactAllows(recordId, grantRows) {
            if (grantRows.some(row => row.administrator === "Y")) return true
            const partyId = ec.user.userAccount?.partyId
            if (!partyId) return false
            if (one("mantle.request.Request", {requestId: recordId})?.filedByPartyId === partyId) return true
            return rows("mantle.request.RequestParty", {requestId: recordId, partyId}).some(
                row => ["Reporter", "Customer"].includes(row.roleTypeId) && lib.entityLib.active(row)
            )
        },
        resolve(recordId) {
            if (!recordId || !one("mantle.request.support.CaseProfile", {requestId: recordId})) return null
            const parties = rows("mantle.request.RequestParty", {requestId: recordId}).filter(row => lib.entityLib.active(row))
            const organizationPartyId = one("mantle.request.Request", {requestId: recordId})?.organizationPartyId
            const partyId = parties.find(row => row.roleTypeId === "Customer")?.partyId
            if (!internal(organizationPartyId) || !partyId || internal(partyId)) return null
            return {organizationPartyId, partyId}
        }
    },
    // a customer return's RMA (Customer Service P9, F61): the link mailed with the authorization (send#ReturnAuthorization),
    // which the Support app's CustomerReturn takes (P15); a customer return of an internal organization (its vendor) to a
    // customer that is not one, while it is not cancelled
    ReturnHeader: {
        entityName: "mantle.order.return.ReturnHeader",
        permissions: ["RETURN_AUTHORIZE", "SUPPORT_CASE_EDIT"],
        scopes: ["ReturnRma"],
        page: {app: "support", path: "/CustomerReturn?token="},
        // P15: the customer's own account reaches it (self)
        self: true,
        resolve(recordId) {
            const header = one("mantle.order.return.ReturnHeader", {returnId: recordId})
            if (!header || header.statusId === "ReturnCancelled") return null
            if (!internal(header.vendorPartyId) || !header.customerPartyId || internal(header.customerPartyId)) return null
            return {organizationPartyId: header.vendorPartyId, partyId: header.customerPartyId}
        }
    },
    // a Commons form invitation (FormInvitation, crosscut X16; Customer Service P13, F61): the link mailed with it, which the
    // Support app's Feedback page takes for case feedback (CaseFeedback scope); an invitation of an internal organization to
    // an outside party while it is not withdrawn, expired or undeliverable (an answered one stays reachable, to show its
    // receipt). The links are made by the invitation's send job (CaseFeedback.js), never by a user.
    // impl-marketing P12 (F80): Marketing's survey invitations, the scope MarketingSurvey, issued under Marketing's dispatch or
    // content permission (an invitation send's build#CampaignDelivery makes one per attempt, never a user) and opening the
    // organization's Marketing mount (SubmitForm); a case feedback link never opens a Marketing form, nor the reverse.
    FormInvitation: {
        entityName: "mantle.party.FormInvitation",
        permissions: ["SUPPORT_CASE_MANAGE"],
        scopes: ["CaseFeedback", "MarketingSurvey"],
        scopePermissions: {MarketingSurvey: ["MARKETING_DISPATCH", "MARKETING_CONTENT_EDIT"]},
        scopePages: {MarketingSurvey: {app: "marketing", path: "/SubmitForm?token=", target: "organization"}},
        page: {app: "support", path: "/Feedback?token="},
        resolve(recordId) {
            const invitation = one("mantle.party.FormInvitation", {formInvitationId: recordId})
            if (!invitation || ["FinRevoked", "FinSuppressed", "FinFailed", "FinExpired"].includes(invitation.statusId))
                return null
            if (!internal(invitation.organizationPartyId) || !invitation.partyId || internal(invitation.partyId)) return null
            // impl-people P16: a form whose purpose takes no invited recipients (People's private purposes) has no link
            if (!ec.resource.script("component://mr-mantle/service/mantle/party/FormPublication.js").linkAllowed(invitation.formId))
                return null
            return {organizationPartyId: invitation.organizationPartyId, partyId: invitation.partyId}
        }
    },
    // impl-marketing P17 (F80; design-marketing §13 Registration): an event reservation's places, reached by its buyer: the scopes
    // RegistrationView (MyRegistration) and RegistrationCancel (CancelRegistration), issued only by the registration services (a
    // reservation's receipt, MarketingPortal.js reserve), never by a user, and opening the organization's Marketing mount; the
    // buyer's own verified account reaches it by the self relationship. A capability reads its own reservation alone. The
    // receipt of a free registration held for its buyer's address adds RegistrationConfirm, which confirms it (SEC-PSS-88).
    EventRegistration: {
        // recordId is the reservation's: one link manages every registration it made
        entityName: "mantle.work.registration.EventReservation",
        permissions: ["MARKETING_EVENT_MANAGE"],
        scopes: ["RegistrationView", "RegistrationCancel", "RegistrationConfirm"],
        page: {app: "marketing", path: "/Registration?token="},
        self: true,
        resolve(recordId) {
            const reservation = recordId ? one("mantle.work.registration.EventReservation", {eventReservationId: recordId}) : null
            const policy = reservation
                ? one("mantle.work.registration.EventRegistrationOffer", {eventRegistrationOfferId: reservation.eventRegistrationOfferId})
                : null
            if (!policy || !internal(policy.organizationPartyId) || !reservation.buyerPartyId) return null
            return {organizationPartyId: policy.organizationPartyId, partyId: reservation.buyerPartyId}
        }
    },
    // a customer's sales order (mr-pass impl-shop P5, X6, F16): the customer-direction kind of a placed order of an internal
    // organization (its sales part's vendor) to an outside customer: OrderView, the guest's order link a Shop checkout
    // issues at its confirmation; Download (P6) and RenewalAction (P7) follow. The customer's own verified account reaches
    // it by the self relationship. Customer Service staff may issue or revoke a link (a resent order link).
    // Sales P13 (impl-sales §4, F17, F42, F48; design-sales §10.1): the quote scopes QuoteView and QuoteRespond, a quote of
    // an internal seller (its purpose OrpSalesQuote) issued to an outside customer once it is out of draft; their capability
    // binds the issue's commercial revision (recordRevision, required: only send#Quote makes them, never create#AccessCapability),
    // ends no later than the offer, is issued under SALES_QUOTE_SEND and opens the organization's Sales mount (CustomerQuote),
    // while OrderView keeps Shop's page; a signed-in contact reaches a quote by a grant of the sales app. The quote's issue,
    // response and receipt rules are SalesPortal.js'.
    // Sales P17 (impl-sales §4, F42, F48; design-sales §10 CustomerOrder): OrderView's page goes by the order's store: a storeless
    // order's link opens the organization's Sales mount (CustomerOrder; the storeless confirmation's link, SalesOrders.js), a
    // store order's keeps Shop's page on the store's site. One order has one public page.
    // SEC-PSS-23: OrderChange, an emailed code's capability for one order link (openChangeCode below), never on a mailed link
    // (unissued: create refuses it) and never a token's scope: a guest's cancel, return and case by the link need its code.
    SalesOrder: {
        entityName: "mantle.order.OrderHeader",
        permissions: ["SUPPORT_CASE_EDIT"],
        // DownloadFile (SEC-PSS-03): issue#Download's capability of minutes, which streams a file and is no order link
        scopes: ["OrderView", "Download", "DownloadFile", "RenewalAction", "QuoteView", "QuoteRespond", "OrderChange"],
        unissued: ["OrderChange"],
        page: {app: "shop", path: "/Orders/Status?token="},
        scopePages: {
            QuoteView: {app: "sales", path: "/CustomerQuote?token=", target: "organization"},
            QuoteRespond: {app: "sales", path: "/CustomerQuote?token=", target: "organization"}
        },
        scopePermissions: {QuoteView: ["SALES_QUOTE_SEND"], QuoteRespond: ["SALES_QUOTE_SEND"]},
        boundScopes: ["QuoteView", "QuoteRespond"],
        self: true,
        // Shop P6 (F82): the link's site is the order's store's Shop site (a Shop mount targets a store, not the organization)
        siteTarget: recordId => one("mantle.order.OrderHeader", {orderId: recordId})?.productStoreId || null,
        // Sales P17: a storeless order's OrderView opens the Sales mount targeting the organization; a store order's, Shop's page
        recordPage(recordId, scopes) {
            if (!scopes.includes("OrderView")) return null
            const order = one("mantle.order.OrderHeader", {orderId: recordId})
            return order && !order.productStoreId ? {app: "sales", path: "/CustomerOrder?token=", target: "organization"} : null
        },
        resolve(recordId, scope) {
            const order = one("mantle.order.OrderHeader", {orderId: recordId})
            if (!order) return null
            if (quoteScopes.includes(scope)) {
                // a quote out of draft: proposed, or placed or cancelled after its response (the receipt stays reachable)
                if (order.orderPurposeEnumId !== "OrpSalesQuote" || ["OrderOpen", "OrderBeingChanged"].includes(order.statusId))
                    return null
            } else if (
                ["OrderOpen", "OrderRequested", "OrderProposed", "OrderRejected"].includes(order.statusId) ||
                // Sales P19 (the user's call of Nov 14): a storeless order's OrderView link outlives its cancellation, opening the
                // order marked Cancelled and read only (SalesPortal.js); a store order's link (Shop's page) and every other scope
                // still end with it
                (order.statusId === "OrderCancelled" && (scope !== "OrderView" || order.productStoreId))
            )
                return null
            const part = rows("mantle.order.OrderPart", {orderId: recordId}).find(
                row => internal(row.vendorPartyId) && row.customerPartyId && !internal(row.customerPartyId)
            )
            return part ? {organizationPartyId: part.vendorPartyId, partyId: part.customerPartyId} : null
        }
    }
}
// Sales P13: the scopes of a customer's quote (the SalesOrder kind), which never share a capability with an order's
const quoteScopes = ["QuoteView", "QuoteRespond"]
// The page of a scope: its own (scopePages: app, path, and the site's target, the record's organization), else the record's (Sales
// P17: recordPage, a storeless order's OrderView), else the kind's.
function pageOf(kind, scopes, recordId) {
    const scope = (scopes || []).find(name => kind.scopePages?.[name])
    if (scope) return kind.scopePages[scope]
    const own = recordId && kind.recordPage ? kind.recordPage(recordId, scopes || []) : null
    if (own) return own
    return {app: kind.page.app, path: pagePath(kind, scopes || []), target: null}
}
// The app whose contact grants reach a scope of a kind (Sales P13: a quote's, the sales app's; else the kind's page's).
const appOf = (kind, scope) => kind.scopePages?.[scope]?.app || kind.page.app
// The issuer's check: one of the record type's permissions, then the organization (InvoiceWorkflowLib's rule). Sales P13: a scope
// with permissions of its own (a quote's, SALES_QUOTE_SEND) asks those instead.
function requirePermissions(kind, organizationPartyId, scopes) {
    const scoped = scopeList(scopes).find(scope => kind.scopePermissions?.[scope])
    const permissions = scoped ? kind.scopePermissions[scoped] : kind.permissions
    const held = permissions.find(permission => lib.entityLib.access.has(permission))
    if (!held) denied("PERMISSION_DENIED", permissions.join(" or ") + " authority is required")
    lib.organization(organizationPartyId, held)
}
// The page a capability's link opens: the first of its scopes with a page of its own, else the record type's.
function pagePath(kind, scopes) {
    const scope = scopes.find(name => kind.pages?.[name])
    return scope ? kind.pages[scope] : kind.page.path
}
const unavailable = () => {
    const error = new Error("This link is not available")
    error.moquiErrorKind = "NotFound"
    throw error
}
// The record for a scope (Sales P13: a quote's scopes resolve a quote, the others an order).
function recordOf(recordType, recordId, scope) {
    const kind = records[recordType]
    return kind && recordId ? kind.resolve(recordId, scope) : null
}
// An internal user issuing or revoking: the record type's permission (or its scopes', Sales P13) in the record's organization.
function requireIssuer(recordType, recordId, scopes) {
    const kind = records[recordType]
    if (!kind) denied("RECORD_TYPE_INVALID", "External access is not available for this record")
    const record = recordOf(recordType, recordId, scopeList(scopes)[0])
    if (!record) denied("RECORD_UNAVAILABLE", "This record cannot be shared outside the organization now")
    requirePermissions(kind, record.organizationPartyId, scopes)
    return record
}
function scopeList(scopes) {
    return (Array.isArray(scopes) ? scopes : String(scopes || "").split(","))
        .map(scope => String(scope).trim())
        .filter(Boolean)
}
// A new capability with its token, shown once; the caller has checked who may issue it.
function create(p) {
    const kind = records[p.recordType]
    const scopes = scopeList(p.scopes)
    if (
        !kind ||
        !scopes.length ||
        scopes.some(scope => !kind.scopes.includes(scope) || kind.unissued?.includes(scope))
    )
        denied("SCOPE_INVALID", "Choose what the link allows")
    // Sales P13: a bound scope (a quote's) is never mixed with another kind of scope and always names the revision it binds
    const bound = scopes.filter(scope => kind.boundScopes?.includes(scope))
    if (bound.length && (bound.length !== scopes.length || p.recordRevision == null || p.recordRevision === ""))
        denied("SCOPE_INVALID", "Choose what the link allows")
    const record = recordOf(p.recordType, p.recordId, scopes[0])
    if (!record) denied("RECORD_UNAVAILABLE", "This record cannot be shared outside the organization now")
    // a link lasts validDays (60 by default) or to thruDate, never more than 366 days
    const days = Math.min(Math.max(Number(p.validDays || 60), 1), 366)
    const latest = Date.now() + 366 * 86400000
    const thruDate = new Date(p.thruDate ? Math.min(lib.ms(p.thruDate), latest) : Date.now() + days * 86400000)
    if (!(lib.ms(thruDate) > Date.now())) denied("EXPIRY_INVALID", "Choose an expiry in the future")
    const token = ec.user.randomString(48)
    const fields = {
        organizationPartyId: record.organizationPartyId,
        partyId: record.partyId,
        recordType: p.recordType,
        recordEntityName: kind.entityName,
        recordId: p.recordId,
        scopes: scopes.join(","),
        tokenHash: ec.user.singleUseCodeHash(token),
        issuerKind: p.issuerKind === "contact" ? "contact" : "organization",
        recordRevision: p.recordRevision == null || p.recordRevision === "" ? null : Number(p.recordRevision),
        fromDate: ec.user.nowTimestamp,
        thruDate,
        createdByUserId: ec.user.userId
    }
    // The internal confirmation builder supplies the placed order. Its one view link is
    // issued by the seller, even if a customer placed the order from a public portal.
    const caller = ec.artifactExecution.authzDisabled() && ec.artifactExecution.getStack()[0]
    const confirmation = p.recordType === "SalesOrder" && fields.scopes === "OrderView" &&
        fields.issuerKind === "organization" && caller?.typeEnumId === "AT_SERVICE" &&
        caller.name === "mantle.order.SalesOrderServices.build#OrderConfirmationMessage"
    const out = confirmation
        ? ec.service.sync().name("create#" + C).parameters(fields).disableAuthz().throwOnError(true).call()
        : call("create#" + C, fields)
    // the link: the record's page of the organization's first published site with the app (Sales P13: a scope's own page, on a
    // site whose mount of its app targets the organization)
    const apps = ec.resource.script("component://mr-mantle/service/mantle/public/PublicApps.js")
    const page = pageOf(kind, scopes, p.recordId)
    const target = page.target === "organization" || !kind.siteTarget ? record.organizationPartyId : kind.siteTarget(p.recordId)
    const siteId = apps.sitesFor(page.app, target)[0]
    const url = siteId ? apps.pageUrl(siteId, page.app, page.path + encodeURIComponent(token)) : null
    return {capabilityId: out.externalAccessCapabilityId, token, url, thruDate, organizationPartyId: record.organizationPartyId}
}
// The capability whose link a stored message sent again may have anew, or null: for one that ended or was revoked, for a record
// that may not be reached now, and for one that is none of the message's own (owners: recordEntityName and recordId, with the
// organizationPartyId and partyId where the message names them).
function renewable(capabilityId, owners) {
    const row = capabilityId ? one(C, {externalAccessCapabilityId: capabilityId}) : null
    const same = (given, value) => !given || String(given) === String(value)
    const own =
        !!row &&
        Array.from(owners || []).some(
            owner =>
                owner.recordEntityName === row.recordEntityName &&
                String(owner.recordId) === String(row.recordId) &&
                same(owner.organizationPartyId, row.organizationPartyId) &&
                same(owner.partyId, row.partyId)
        )
    if (!own) return null
    if (row.revokedDate || row.boundCapabilityId || !lib.entityLib.active(row)) return null
    const record = recordOf(row.recordType, row.recordId, scopeList(row.scopes)[0])
    if (!record || record.organizationPartyId !== row.organizationPartyId || record.partyId !== row.partyId) return null
    return row
}
// A new token for what a renewable capability allows, as a capability of its own with the same record, scopes, revision, issuer
// and end: a stored message sent again (MessageLinks.js), whose own token is not kept. The token, or null. The caller has checked
// who may send the message; the new link stays its first issuer's, and ends with the one it was renewed from (revoke).
function renew(capabilityId, owners) {
    const row = renewable(capabilityId, owners)
    if (!row) return null
    const token = ec.user.randomString(48)
    uncheckedCall("create#" + C, {
        organizationPartyId: row.organizationPartyId,
        partyId: row.partyId,
        recordType: row.recordType,
        recordEntityName: row.recordEntityName,
        recordId: row.recordId,
        scopes: row.scopes,
        tokenHash: ec.user.singleUseCodeHash(token),
        issuerKind: row.issuerKind,
        recordRevision: row.recordRevision ?? null,
        fromDate: ec.user.nowTimestamp,
        thruDate: row.thruDate,
        createdByUserId: row.createdByUserId || null,
        renewedFromCapabilityId: row.externalAccessCapabilityId
    })
    return token
}
// The capability a token names while it is in effect, or null. Every lookup counts against the requester's limit
// before the lookup, so a requester over it is refused whether its token is good or not.
// The requester as the framework's sign-in limits know it: a registered PASS deployment's browser address, else the
// request's own (behind a proxy, configure the framework's trusted proxies so this is the browser's).
const account = () => ec.resource.script("component://framework/service/org/moqui/public/Account.js")
const TOKEN_LOOKUPS = 100
// The digest a capability is kept by (the token itself is never stored), and the requester's lookup throttle: each lookup
// of a scope counts against the requester's limit in a ten-minute window, in its own transaction, before the lookup, and
// one over it is refused (Tarpit, RATE_LIMITED). Shop P4 (impl-shop F16) exports both for StoreCartAccess (ShopCart.js),
// so a cart's capability uses the same digest and throttle as a link's.
const tokenHash = token => ec.user.singleUseCodeHash(String(token))
function throttle(scope, limit, message) {
    const allowed = ec.service
        .sync()
        .throwOnError(true)
        .name("org.moqui.public.AccountServices.record#Attempt")
        .parameters({input: {key: scope + ":" + account().requesterKey(), limit, windowMillis: 600000}})
        .requireNewTransaction(true)
        .call().result.allowed
    if (!allowed) {
        const error = new Error("RATE_LIMITED: " + (message || "Wait before trying another link"))
        error.moquiErrorKind = "Tarpit"
        throw error
    }
}
function tokenCapability(token) {
    throttle("access-token", TOKEN_LOOKUPS)
    const text = String(token || "")
    const row = text.length >= 32 && text.length <= 128 ? one(C, {tokenHash: tokenHash(text)}) : null
    return row && !row.revokedDate && lib.entityLib.active(row) ? row : null
}
// A signed-in user's contact grant (ExternalAccessContact, in effect): made by redeeming an invitation for one app of
// one organization, for one outside party. A CRM contact relationship gives no portal access.
const G = "mantle.party.ExternalAccessContact"
function grants(organizationPartyId, app) {
    const userPartyId = ec.user.userAccount?.partyId
    if (!userPartyId || !organizationPartyId || !app) return []
    return rows(G, {partyId: userPartyId, organizationPartyId, app}).filter(row => lib.entityLib.active(row))
}
function contactOf(partyId, organizationPartyId, app) {
    return !!partyId && grants(organizationPartyId, app).some(row => row.outsidePartyId === partyId)
}
// The self relationship (Customer Service P15; design-customer-service §8 Access, review X6): a signed-in account whose own
// party is the outside party, not internal and not working for an internal organization, with its current email address
// verified (a PASS account's VerifiedAddress of that address), reaches that party's records of a kind that allows it with no invitation. A
// customer contact's account is a different party, so this never reaches a colleague's or an employer's records.
function selfOf(partyId) {
    const account = ec.user.userAccount
    if (!account?.partyId || !partyId || account.partyId !== partyId || internal(partyId)) return false
    if (account.disabled === "Y") return false
    const works = rows("mantle.party.PartyRelationship", {fromPartyId: partyId}).some(
        row =>
            ["PrtEmployee", "PrtAgent", "PrtMember", "PrtRepresentative"].includes(row.relationshipTypeEnumId) &&
            lib.entityLib.active(row) &&
            internal(row.toPartyId)
    )
    if (works) return false
    // the account's current address verified (a changed email needs fresh verification; an older verified one is not it)
    return ec.resource.script("component://mr-mantle/service/mantle/public/ConfirmedAddress.js").verified(account.userId)
}
// What a page may reach: a token's record within its scope, or a record whose outside party the signed-in user is a
// contact of. organizationPartyId, when given, is the organization the page serves (its app mount's target).
function check(p) {
    const kind = records[p.recordType]
    if (!kind || !kind.scopes.includes(p.scope) || kind.unissued?.includes(p.scope)) unavailable()
    if (p.token) {
        const row = tokenCapability(p.token)
        if (
            !row ||
            row.recordType !== p.recordType ||
            (p.recordId && row.recordId !== p.recordId) ||
            !scopeList(row.scopes).includes(p.scope) ||
            (p.organizationPartyId && row.organizationPartyId !== p.organizationPartyId)
        )
            unavailable()
        const record = recordOf(row.recordType, row.recordId, p.scope)
        if (!record || record.organizationPartyId !== row.organizationPartyId || record.partyId !== row.partyId) unavailable()
        return {
            via: "token",
            capabilityId: row.externalAccessCapabilityId,
            recordId: row.recordId,
            recordRevision: row.recordRevision ?? null,
            thruDate: row.thruDate,
            ...record
        }
    }
    // a contact needs the organization the page serves, and a grant for this record type's app there; a party-less kind (a
    // queue's intake) is reached only by its token
    const record = recordOf(p.recordType, p.recordId, p.scope)
    if (kind.partyless || !record || !p.organizationPartyId || record.organizationPartyId !== p.organizationPartyId)
        unavailable()
    // P15: the account's own party (self), else a contact grant, which a kind may narrow (a case: the contact's own unless an
    // administrator)
    const via = accountVia(kind, record, p)
    if (!via) unavailable()
    return {via, capabilityId: null, recordId: p.recordId, recordRevision: null, thruDate: null, ...record}
}
// How the signed-in account reaches a record, "self" or "contact", else null
function accountVia(kind, record, p) {
    if (kind.self && selfOf(record.partyId)) return "self"
    const held = grants(p.organizationPartyId, appOf(kind, p.scope)).filter(row => row.outsidePartyId === record.partyId)
    return held.length && (!kind.contactAllows || kind.contactAllows(p.recordId, held)) ? "contact" : null
}
// Whether check() opens a record for the signed-in account, for a list that shows no more than that
function opens(p) {
    const kind = records[p.recordType]
    const record = recordOf(p.recordType, p.recordId, p.scope)
    return !!record && !kind.partyless && record.organizationPartyId === p.organizationPartyId && !!accountVia(kind, record, p)
}
// ===== an emailed code for an order link's writes (SEC-PSS-23) =====
// A guest's order link reads its order; its cancel, return and case need a code mailed to the order's address. The code's
// capability (scope OrderChange) is bound to the link that asked for it (boundCapabilityId), lasts CHANGE_CODE_MINUTES, is
// used once and ends at its CHANGE_CODE_TRIES-th wrong try. The code itself is made by the delivery's build at each attempt
// (mintChangeCode) and only its digest, over the link and the code, is kept.
const CHANGE_CODE_MINUTES = 15
const CHANGE_CODE_TRIES = 5
const changeCodeDigest = (linkCapabilityId, code) => tokenHash("order-change:" + linkCapabilityId + ":" + code)
// A new code's capability for a link (check()'s answer for a token), in a transaction of its own so the delivery's attempt
// sees it; the link's earlier codes end. Its capabilityId.
function openChangeCode(link) {
    return ec.transaction.runRequireNew(null, "The order change code could not be made", () => {
        for (const row of rows(C, {boundCapabilityId: link.capabilityId}))
            if (!row.revokedDate) call("update#" + C, {externalAccessCapabilityId: row.externalAccessCapabilityId, revokedDate: ec.user.nowTimestamp})
        return call("create#" + C, {
            organizationPartyId: link.organizationPartyId,
            partyId: link.partyId,
            recordType: "SalesOrder",
            recordEntityName: records.SalesOrder.entityName,
            recordId: link.recordId,
            scopes: "OrderChange",
            issuerKind: "organization",
            boundCapabilityId: link.capabilityId,
            failedTries: 0,
            fromDate: ec.user.nowTimestamp,
            thruDate: new Date(Date.now() + CHANGE_CODE_MINUTES * 60000),
            createdByUserId: ec.user.userId || null
        }).externalAccessCapabilityId
    })
}
// The code's capability while it may still be used (not used, ended or expired), else null.
function openCode(capabilityId, forUpdate) {
    const row = capabilityId ? find(C, {externalAccessCapabilityId: capabilityId}).forUpdate(!!forUpdate).one() : null
    return row && row.scopes === "OrderChange" && row.boundCapabilityId && !row.revokedDate && lib.entityLib.active(row)
        ? row
        : null
}
// The delivery's build: a fresh eight-digit code for the capability, its digest replacing any before (an earlier attempt's
// code no longer works). {code, thruDate, recordId, organizationPartyId, partyId}, or null when the capability is used,
// ended or expired.
function mintChangeCode(capabilityId) {
    const row = openCode(capabilityId, true)
    if (!row) return null
    const code = ec.user.randomCode(8)
    call("update#" + C, {externalAccessCapabilityId: row.externalAccessCapabilityId, tokenHash: changeCodeDigest(row.boundCapabilityId, code)})
    return {
        code,
        thruDate: row.thruDate,
        recordId: row.recordId,
        organizationPartyId: row.organizationPartyId,
        partyId: row.partyId
    }
}
// A write by an order link with its code: "ok" (the code used, in the caller's transaction, so a write that fails leaves it
// usable until it expires), "wrong" (its try counted in a transaction of its own, the last ending it) or "expired" (no code
// of the link may be used: none asked, used, ended or expired).
function useChangeCode(linkCapabilityId, code) {
    const open = rows(C, {boundCapabilityId: linkCapabilityId})
        .filter(row => row.tokenHash && openCode(row.externalAccessCapabilityId))
        .sort((a, b) => lib.ms(b.fromDate) - lib.ms(a.fromDate))[0]
    if (!open) return "expired"
    const given = String(code ?? "").trim()
    if (/^[0-9]{8}$/.test(given) && System.secretEquals(changeCodeDigest(linkCapabilityId, given), open.tokenHash)) {
        const locked = openCode(open.externalAccessCapabilityId, true)
        if (!locked || locked.tokenHash !== open.tokenHash) return "expired"
        call("update#" + C, {externalAccessCapabilityId: locked.externalAccessCapabilityId, revokedDate: ec.user.nowTimestamp})
        return "ok"
    }
    ec.transaction.runRequireNew(null, "The order change code's try could not be counted", () => {
        const locked = openCode(open.externalAccessCapabilityId, true)
        if (!locked) return
        const tries = Number(locked.failedTries || 0) + 1
        call(
            "update#" + C,
            Object.assign(
                {externalAccessCapabilityId: locked.externalAccessCapabilityId, failedTries: tries},
                tries >= CHANGE_CODE_TRIES ? {revokedDate: ec.user.nowTimestamp} : {}
            )
        )
    })
    return "wrong"
}
// The outside parties a signed-in user is a contact of, for an app of an organization.
function contactParties(organizationPartyId, app) {
    return [...new Set(grants(organizationPartyId, app).map(row => row.outsidePartyId))]
}
// The outside parties a signed-in user may act for on an app of an organization (Customer Service P15): each contact grant's
// party with whether it is a customer administrator, and the account's own party through the self relationship when it is
// a party of the app's kind (selfRole, a Customer for Support). [{partyId, administrator, via}]
function actingParties(organizationPartyId, app, selfRole = null) {
    const byParty = new Map()
    for (const row of grants(organizationPartyId, app)) {
        const was = byParty.get(row.outsidePartyId)
        byParty.set(row.outsidePartyId, {
            partyId: row.outsidePartyId,
            administrator: !!was?.administrator || row.administrator === "Y",
            via: "contact"
        })
    }
    const own = ec.user.userAccount?.partyId
    if (own && selfRole && !byParty.has(own) && one("mantle.party.PartyRole", {partyId: own, roleTypeId: selfRole}) && selfOf(own))
        byParty.set(own, {partyId: own, administrator: true, via: "self"})
    return Array.from(byParty.values())
}
// The issuer's permission for a capability's own organization, so a link to a record since cancelled can be revoked.
function requireCapabilityIssuer(row) {
    const kind = records[row.recordType]
    if (!kind) denied("RECORD_TYPE_INVALID", "External access is not available for this record")
    requirePermissions(kind, row.organizationPartyId, row.scopes)
}
function revoke(p) {
    const row = find(C, {externalAccessCapabilityId: p.capabilityId}).forUpdate(true).one()
    if (!row) denied("CAPABILITY_UNAVAILABLE", "This link is not available")
    requireCapabilityIssuer(row)
    // and the links that a message sent again had made from it, and from those
    const ending = [row]
    for (const link of ending) {
        if (!link.revokedDate)
            call("update#" + C, {externalAccessCapabilityId: link.externalAccessCapabilityId, revokedDate: ec.user.nowTimestamp, revokedByUserId: ec.user.userId})
        ending.push(...rows(C, {renewedFromCapabilityId: link.externalAccessCapabilityId}))
    }
    return {capabilityId: row.externalAccessCapabilityId, revoked: true}
}
// End a record's links in effect for a scope made by one kind of issuer (the organization, or a contact; null for both); the
// caller has checked who may. A new pay link replaces its issuer kind's earlier ones, never the other kind's.
function revokeActive(recordType, recordId, scope, issuerKind = "organization") {
    for (const row of rows(C, {recordType, recordId}))
        if (
            !row.revokedDate &&
            lib.entityLib.active(row) &&
            scopeList(row.scopes).includes(scope) &&
            (issuerKind == null || (row.issuerKind || "organization") === issuerKind)
        )
            call("update#" + C, {externalAccessCapabilityId: row.externalAccessCapabilityId, revokedDate: ec.user.nowTimestamp, revokedByUserId: ec.user.userId})
}
// The links of a record, newest first, without their tokens.
function list(p) {
    const found = Array.from(find(C, {recordType: p.recordType, recordId: p.recordId}).orderBy("-fromDate").limit(50).list())
    if (found.length) requireCapabilityIssuer(found[0])
    else requireIssuer(p.recordType, p.recordId)
    const now = Date.now()
    return found.map(row => ({
        capabilityId: row.externalAccessCapabilityId,
        scopes: row.scopes,
        fromDate: row.fromDate,
        thruDate: row.thruDate,
        revokedDate: row.revokedDate,
        active: !row.revokedDate && lib.ms(row.thruDate) > now
    }))
}
// The links in effect a user may end, newest first, without their tokens (Big-Reviews1 6.10): those the user made, or with
// all every one whose issuing permission the user holds in its organization, the same rule revoke() asks. Each with its
// record, outside party, scopes, dates and maker; a link of a kind or organization the user may not issue for is left out,
// not refused. The read is narrowed first to the record kinds the user holds a permission of and, unless the user sees
// every organization, to the user's organizations; at most 200 are listed of the newest 1000 so narrowed, and truncated
// says when more were left unread. {capabilityList, truncated}
function issued(p) {
    const cf = ec.entity.conditionFactory
    const holds = permissions => permissions.some(permission => lib.entityLib.access.has(permission))
    const kinds = Object.keys(records).filter(
        name => holds(records[name].permissions || []) || Object.values(records[name].scopePermissions || {}).some(holds)
    )
    if (!kinds.length || !ec.user.userId) return {capabilityList: [], truncated: false}
    let query = find(C, {})
        .condition("revokedDate", "is-null", null)
        .condition(cf.makeCondition("thruDate", "greater", ec.user.nowTimestamp))
        .condition("recordType", "in", kinds)
    if (!p.all) query = query.condition("createdByUserId", ec.user.userId)
    if (!lib.access.systemAdmin() && !lib.entityLib.access.areaAdmin("ACCOUNTING")) {
        const partyId = ec.user.userAccount?.partyId
        const orgIds = partyId
            ? Array.from(call("mantle.party.PartyServices.get#PartyOrganizationInfo", {partyId}).userOrgIds || [])
            : []
        if (!orgIds.length) return {capabilityList: [], truncated: false}
        query = query.condition("organizationPartyId", "in", orgIds)
    }
    const READ = 1000
    const candidates = Array.from(query.orderBy("-fromDate").limit(READ + 1).list())
    let truncated = candidates.length > READ
    const mayIssue = new Map()
    const found = []
    const read = candidates.slice(0, READ)
    for (const [index, row] of read.entries()) {
        const key = [row.recordType, row.organizationPartyId, row.scopes].join("|")
        if (!mayIssue.has(key)) {
            let allowed = false
            ec.message.pushErrors()
            try {
                requireCapabilityIssuer(row)
                allowed = !ec.message.hasError()
            } catch (error) {
                allowed = false
            } finally {
                ec.message.clearErrors()
                ec.message.popErrors()
            }
            mayIssue.set(key, allowed)
        }
        if (!mayIssue.get(key)) continue
        found.push(row)
        if (found.length >= 200) {
            truncated = truncated || index < read.length - 1
            break
        }
    }
    const names = lib.entityLib.partyNames(found.flatMap(row => [row.partyId, row.organizationPartyId]))
    const users = new Map()
    const userName = userId => {
        if (!userId) return null
        if (!users.has(userId)) {
            const account = one("moqui.security.UserAccount", {userId})
            users.set(userId, account ? account.userFullName || account.username : userId)
        }
        return users.get(userId)
    }
    const capabilityList = found.map(row => ({
        capabilityId: row.externalAccessCapabilityId,
        recordType: row.recordType,
        recordId: row.recordId,
        organizationPartyId: row.organizationPartyId,
        organizationName: names[row.organizationPartyId] || row.organizationPartyId,
        partyId: row.partyId,
        partyName: names[row.partyId] || null,
        scopes: row.scopes,
        issuerKind: row.issuerKind || "organization",
        fromDate: row.fromDate,
        thruDate: row.thruDate,
        createdByUserId: row.createdByUserId || null,
        createdByName: userName(row.createdByUserId),
        active: true
    }))
    return {capabilityList, truncated}
}
// An invitation to an app's pages bound to an outside party (a customer for Billing, a supplier for Supplier): an
// internal user with the record kind's permission in the organization the app serves. Redeeming it (redeem#Invitation)
// gives the account's party a contact grant for that app, organization and party.
// A supplier contact is invited by AP (PAYABLE_EDIT, Accounting P18) or by a buyer from Supplier360 (PURCHASE_ORDER_EDIT,
// Purchasing P16).
// A customer contact is invited to the Support app by a Customer Service user holding SUPPORT_CONTACT_INVITE (Customer
// Service P13 registers the app, F57; P15 invites from ContactDetail).
const appKinds = {
    billing: {permissions: ["RECEIVABLE_EDIT"]},
    supplier: {permissions: ["PAYABLE_EDIT", "PURCHASE_ORDER_EDIT"]},
    // P15 (F57): a customer may be a person (a consumer) under the Support app
    support: {permissions: ["SUPPORT_CONTACT_INVITE"], persons: true},
    // Sales P13 (design-sales §4 Invite to Sales, §10.1): a customer's contact invited to PASS Sales by a holder of
    // SALES_CUSTOMER_INVITE, the customer a person or an organization, as Support's
    sales: {permissions: ["SALES_CUSTOMER_INVITE"], persons: true}
}
// Whether a party has the role an app's contacts are of: a Support or Sales invitation is for a customer of the organization
// (Customer Service P15)
const roleFits = (app, partyId) =>
    !["support", "sales"].includes(app) || !!one("mantle.party.PartyRole", {partyId, roleTypeId: "Customer"})
// Why an invitation's access is not given any more when it is redeemed, by what invite() checks of the party and the app; null
// when it is. Who invited is not asked again: an invitation outlasts the inviter's own work.
function outdated(scope) {
    if (internal(scope.partyId)) return "the party is an internal organization"
    if (!roleFits(scope.app, scope.partyId)) return "the party is no customer"
    const apps = ec.resource.script("component://mr-mantle/service/mantle/public/PublicApps.js")
    return apps.sitesFor(scope.app, scope.organizationPartyId).length ? null : "the organization has no published site with the app"
}
function invite(p) {
    const app = appKinds[p.app]
    if (!app) denied("APP_INVALID", "Choose the app to invite the contact to")
    requirePermissions(app, p.organizationPartyId)
    const party = one("mantle.party.Party", {partyId: p.partyId})
    if (!party || internal(p.partyId) || (party.partyTypeEnumId !== "PtyOrganization" && !app.persons))
        denied("PARTY_INVALID", "Choose an outside organization")
    if (!party.partyTypeEnumId || !["PtyOrganization", "PtyPerson"].includes(party.partyTypeEnumId))
        denied("PARTY_INVALID", "Choose an outside organization or person")
    if (!roleFits(p.app, p.partyId)) denied("PARTY_INVALID", "Choose a customer")
    const apps = ec.resource.script("component://mr-mantle/service/mantle/public/PublicApps.js")
    const siteId = apps.sitesFor(p.app, p.organizationPartyId)[0]
    if (!siteId) denied("SITE_UNAVAILABLE", "The organization has no published site with this app")
    const email = String(p.emailAddress || "").trim().toLowerCase()
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) denied("EMAIL_INVALID", "Enter the contact's email address")
    // the earlier invitations of the address to the same access end: the new one says what it gives
    openInvitations(email, {outsidePartyId: p.partyId, organizationPartyId: p.organizationPartyId, app: p.app}).forEach(revokeInvitation)
    const token = ec.user.randomString(32) + ec.user.randomString(32)
    const invitationId = ec.user.randomString(32)
    const expiresAt = new Date(Date.now() + 14 * 86400000)
    // the site with the organization's app may be another organization's
    uncheckedCall("create#mantle.public.PublicSiteInvitation", {
        publicSiteInvitationId: invitationId,
        siteId,
        tokenHash: ec.user.singleUseCodeHash(token),
        emailHash: ec.user.singleUseCodeHash(email),
        scopes: JSON.stringify([
            Object.assign(
                {app: p.app, partyId: p.partyId, organizationPartyId: p.organizationPartyId},
                // P15: a customer administrator sees the customer's cases, not only their own
                p.app === "support" && (p.administrator === true || p.administrator === "Y" || p.administrator === "true")
                    ? {administrator: "Y"}
                    : {}
            )
        ]),
        inviterPartyId: ec.user.userAccount?.partyId,
        expireDate: expiresAt
    })
    return {
        invitationId,
        siteId,
        token,
        expiresAt,
        invitationUrl: apps.pageUrl(siteId, "account", "/Invitation?token=" + encodeURIComponent(token))
    }
}
// On redeem: the account's party gets a contact grant for each app, organization and outside party the invitation names, but for
// one that does not fit any more, which is logged.
function bindContact(partyId, scopes) {
    for (const scope of Array.isArray(scopes) ? scopes : []) {
        if (!scope?.partyId || !scope.organizationPartyId || !appKinds[scope.app]) continue
        const reason = outdated(scope)
        if (reason) {
            ec.logger.warn(`Invitation redeemed by party ${partyId}: no access to ${scope.app} of ${scope.organizationPartyId} for ${scope.partyId}, ${reason}`)
            continue
        }
        const key = {partyId, outsidePartyId: scope.partyId, organizationPartyId: scope.organizationPartyId, app: scope.app}
        const administrator = scope.administrator === "Y" ? "Y" : null
        const current = rows(G, key).find(row => lib.entityLib.active(row))
        if (!current) call("create#" + G, {...key, administrator, fromDate: ec.user.nowTimestamp})
        else if (administrator && current.administrator !== "Y")
            call("update#" + G, {externalAccessContactId: current.externalAccessContactId, administrator})
    }
}
// ===== the contacts who hold a grant, and its end =====
// Whether the caller may invite, and so list and end, the contacts of an app of an organization.
function mayInvite(app, organizationPartyId) {
    const kind = appKinds[app]
    if (!kind) return false
    ec.message.pushErrors()
    try {
        requirePermissions(kind, organizationPartyId)
        return !ec.message.hasError()
    } catch (error) {
        return false
    } finally {
        ec.message.clearErrors()
        ec.message.popErrors()
    }
}
const addressText = value => String(value ?? "").trim().toLowerCase()
const accountsOf = partyId => rows("moqui.security.UserAccount", {partyId})
// Whether a grant is a contact's: the account is the contact's own, or has one of the contact's email addresses, as the
// invitation went to one and the account a person makes on a public site is a party of its own.
function grantOf(contactPartyId) {
    const emails = emailsOf([contactPartyId])
    return row => row.partyId === contactPartyId || accountsOf(row.partyId).some(account => emails.has(addressText(account.emailAddress)))
}
// The email addresses of parties, past ones too unless current; addressRows each with its party.
const emailsOf = (partyIds, current = false) => new Set(addressRows(partyIds, current).map(({email}) => email))
function addressRows(partyIds, current = false) {
    if (!partyIds.length) return []
    const query = ec.entity
        .find("mantle.party.contact.PartyContactMechInfo")
        .condition("partyId", "in", partyIds)
        .condition("contactMechTypeEnumId", "CmtEmailAddress")
    if (current) query.conditionDate("fromDate", "thruDate", ec.user.nowTimestamp)
    return Array.from(query.disableAuthz().list(), row => ({partyId: row.partyId, email: addressText(row.infoString)})).filter(({email}) => email)
}
// The people who reach the records of an outside party (outsidePartyId) by a grant in effect, or with contactPartyId that one
// contact of it, on the apps and in the organizations the caller may invite to; the others are left out.
function contacts(p) {
    const allowed = new Map()
    const may = row => {
        const key = row.app + "|" + row.organizationPartyId
        if (!allowed.has(key)) allowed.set(key, mayInvite(row.app, row.organizationPartyId))
        return allowed.get(key)
    }
    const ofContact = p.contactPartyId ? grantOf(p.contactPartyId) : () => true
    const found = p.outsidePartyId
        ? rows(G, {outsidePartyId: p.outsidePartyId}).filter(row => lib.entityLib.active(row) && may(row) && ofContact(row))
        : []
    const names = lib.entityLib.partyNames(found.flatMap(row => [row.partyId, row.organizationPartyId]))
    return found
        .sort((a, b) => lib.ms(b.fromDate) - lib.ms(a.fromDate))
        .map(row => ({
            externalAccessContactId: row.externalAccessContactId,
            partyId: row.partyId,
            partyName: names[row.partyId] || row.partyId,
            emailAddress: accountsOf(row.partyId).find(account => account.emailAddress)?.emailAddress || null,
            outsidePartyId: row.outsidePartyId,
            organizationPartyId: row.organizationPartyId,
            organizationName: names[row.organizationPartyId] || row.organizationPartyId,
            app: row.app,
            administrator: row.administrator === "Y",
            fromDate: row.fromDate
        }))
}
// A grant ends at a time, and with it the links the contact made to records of that party on the app; the party's other
// contacts and the organization's own links stay. An invitation not used yet, of the same party and app to an address of the
// account or of the contact it is, is revoked, or it would give the grant again.
function endGrant(row, thruDate = ec.user.nowTimestamp) {
    const until = lib.ms(thruDate)
    if (!row.thruDate || lib.ms(row.thruDate) > until)
        call("update#" + G, {externalAccessContactId: row.externalAccessContactId, thruDate})
    const {outsidePartyId, organizationPartyId, app} = row
    const accounts = accountsOf(row.partyId)
    for (const account of accounts)
        for (const link of rows(C, {createdByUserId: account.userId, issuerKind: "contact", partyId: outsidePartyId, organizationPartyId}))
            if (
                !link.revokedDate &&
                lib.ms(link.thruDate) > until &&
                scopeList(link.scopes).some(scope => records[link.recordType] && appOf(records[link.recordType], scope) === app)
            )
                call("update#" + C, {
                    externalAccessCapabilityId: link.externalAccessCapabilityId,
                    ...(until > lib.ms(ec.user.nowTimestamp) ? {thruDate} : {revokedDate: ec.user.nowTimestamp, revokedByUserId: ec.user.userId})
                })
    const own = accounts.map(account => addressText(account.emailAddress)).filter(Boolean)
    for (const email of new Set([...own, ...otherAddresses(row, own)])) openInvitations(email, row).forEach(revokeInvitation)
}
// The other addresses of the contact of the outside party whose grant it is (grantOf's rule), but for those another contact has
// too; none when its account's address (own) is of several contacts, as a shared mailbox's grant is nobody's in particular.
function otherAddresses(row, own) {
    const contactIds = [
        ...new Set(
            rows("mantle.party.PartyRelationship", {toPartyId: row.outsidePartyId})
                .filter(related => contactTypes.includes(related.relationshipTypeEnumId) && lib.entityLib.active(related))
                .map(related => related.fromPartyId)
        )
    ]
    const emails = addressRows(contactIds)
    const named = contactIds.includes(row.partyId) ? [row.partyId] : emails.filter(({email}) => own.includes(email)).map(({partyId}) => partyId)
    const [contactPartyId, ...others] = new Set(named)
    if (!contactPartyId || others.length) return []
    const shared = emailsOf(contactIds.filter(partyId => partyId !== contactPartyId), true)
    return emails.filter(({partyId, email}) => partyId === contactPartyId && !shared.has(email)).map(({email}) => email)
}
// The invitations to an address that are not used yet and give a grant as invited reads it
const openInvitations = (email, row) =>
    rows("mantle.public.PublicSiteInvitation", {emailHash: ec.user.singleUseCodeHash(email)}).filter(
        invitation => !invitation.redeemedDate && !invitation.revokedDate && invited(invitation, row)
    )
const revokeInvitation = invitation =>
    uncheckedCall("update#mantle.public.PublicSiteInvitation", {
        publicSiteInvitationId: invitation.publicSiteInvitationId,
        revokedDate: ec.user.nowTimestamp
    })
// Whether an invitation gives a grant of the same party, organization and app; of the party alone when row names no app.
function invited(invitation, row) {
    let scopes = []
    try {
        scopes = JSON.parse(invitation.scopes || "[]")
    } catch (error) {
        return false
    }
    return (
        Array.isArray(scopes) &&
        scopes.some(
            scope =>
                scope?.partyId === row.outsidePartyId &&
                (!row.app || (scope.app === row.app && scope.organizationPartyId === row.organizationPartyId))
        )
    )
}
// End a contact's access now, for who may invite to the app in the organization.
function endContact(p) {
    const row = find(G, {externalAccessContactId: p.externalAccessContactId}).forUpdate(true).one()
    if (!row || row.outsidePartyId !== p.outsidePartyId || !appKinds[row.app])
        denied("RECORD_UNAVAILABLE", "This contact's access is not available")
    requirePermissions(appKinds[row.app], row.organizationPartyId)
    if (lib.entityLib.active(row)) endGrant(row)
    return {externalAccessContactId: row.externalAccessContactId}
}
// A person's membership of a public site ended (the site's staff, or the person leaving): the grants on the apps the site
// mounts, in the organizations it mounts them for, end with it. A grant is the app's and the organization's, so one stays while
// the person is an active member of another site that serves the same app for the same organization.
function endMember(p) {
    if (!p.siteId || !p.partyId || !p.thruDate) return
    const held = rows(G, {partyId: p.partyId}).filter(row => !row.thruDate || lib.ms(row.thruDate) > lib.ms(p.thruDate))
    if (!held.length) return
    const apps = ec.resource.script("component://mr-mantle/service/mantle/public/PublicApps.js")
    const mounts = rows("mantle.public.PublicSiteApp", {siteId: p.siteId})
    const memberElsewhere = row =>
        apps.sitesFor(row.app, row.organizationPartyId).some(siteId => {
            const other = siteId === p.siteId ? null : one("mantle.public.PublicSiteParty", {siteId, partyId: p.partyId})
            return other?.statusId === "PspActive" && lib.entityLib.active(other)
        })
    for (const row of held)
        if (mounts.some(m => m.appCode === row.app && m.targetId === row.organizationPartyId) && !memberElsewhere(row))
            endGrant(row, p.thruDate)
}
// The types of a person's relationship to a customer or supplier they are a contact of.
const contactTypes = ["PrtContact", "PrtEmployee", "PrtRepresentative"]
// A person's relationship to an outside party ended (or gets its end): the grants of that person there end with it, unless
// another of these relationships to the party goes on. A person's own party, and one with no such relationship, are untouched, as
// is a grant matched by an email address that another contact who stays has too (a shared mailbox): it is ended by who may invite.
// An invitation to the person's address there, not used yet, goes with it, for one who has no grant as well. With leaving the
// person goes whatever relationship is still on record (a contact deleted).
function endRelated(p) {
    if (!p.partyId || !p.outsidePartyId || !p.thruDate) return
    const until = lib.ms(p.thruDate)
    const ending = rows(G, {outsidePartyId: p.outsidePartyId})
        .filter(row => !row.thruDate || lib.ms(row.thruDate) > until)
        .filter(grantOf(p.partyId))
    const waiting = [...emailsOf([p.partyId])]
        .map(email => ({email, invitations: openInvitations(email, {outsidePartyId: p.outsidePartyId})}))
        .filter(row => row.invitations.length)
    if (!ending.length && !waiting.length) return
    const staying = rows("mantle.party.PartyRelationship", {toPartyId: p.outsidePartyId})
        .filter(row => contactTypes.includes(row.relationshipTypeEnumId) && (!row.thruDate || lib.ms(row.thruDate) > until))
        .map(row => row.fromPartyId)
        .filter(partyId => !p.leaving || partyId !== p.partyId)
    if (staying.includes(p.partyId)) return
    const shared = emailsOf([...new Set(staying)], true)
    for (const {email, invitations} of waiting) if (!shared.has(email)) invitations.forEach(revokeInvitation)
    const others = row => staying.includes(row.partyId) || accountsOf(row.partyId).some(account => shared.has(addressText(account.emailAddress)))
    for (const row of ending) if (row.partyId === p.partyId || !others(row)) endGrant(row, p.thruDate)
}
;({
    records,
    recordOf,
    requireIssuer,
    create,
    renew,
    renewable,
    check,
    opens,
    tokenCapability,
    // Shop P4 (F16): the capability digest and the lookup throttle, for StoreCartAccess
    tokenHash,
    throttle,
    contactOf,
    contactParties,
    // Customer Service P15: the self relationship and the parties a signed-in user acts for
    selfOf,
    actingParties,
    revoke,
    revokeActive,
    list,
    issued,
    // Sales P13: the quote scopes of the SalesOrder kind
    quoteScopes,
    // SEC-PSS-23: an order link's emailed code
    CHANGE_CODE_MINUTES,
    openChangeCode,
    mintChangeCode,
    useChangeCode,
    invite,
    bindContact,
    contacts,
    endContact,
    endMember,
    endRelated
})
