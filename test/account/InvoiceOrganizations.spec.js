// One issued document can have two books. A buyer's decision never changes the issue or its seller's side.
const I = "mantle.account.invoice.Invoice"
const O = I + "Organization"
const books = ec.resource.script("component://mr-mantle/service/mantle/account/InvoiceOrganizations.js")
// a book's approval is on the one approval model (AakInvoice, AakPayable)
const approvals = ec.resource.script("component://mr-mantle/service/mantle/account/InvoiceApprovals.js")
const approverOf = (invoiceId, organizationPartyId, direction) =>
    approvals.bookApproval({invoiceId, organizationPartyId, direction}).approvedByUserId
const row = (entity, fields) => ec.entity.find(entity).condition(fields).disableAuthz().one()
const seller = "BOOKS_AR"
const buyer = "BOOKS_AP"
const person = "BOOKS_EXT"
function rejected(service, fields) {
    try {
        call(service, fields)
        return ""
    } catch (error) {
        ec.message.clearErrors()
        return String(error.message)
    }
}
spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        for (const partyId of [seller, buyer, person]) {
            call("create#mantle.party.Party", {partyId, partyTypeEnumId: "PtyOrganization"})
            if (partyId !== person) call("create#mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"})
        }
    },
    setup() {
        ec.artifactExecution.disableAuthz()
    }
})

feature("the buyer's private approval survives shared delivery and is absent from the seller's view", {
    when() {
        const {invoiceId} = call("create#" + I, {
            fromPartyId: seller,
            toPartyId: buyer,
            statusId: "InvoiceFinalized",
            invoiceTypeEnumId: "InvoiceSales"
        })
        const key = {invoiceId, organizationPartyId: buyer, direction: "payable"}
        const direct = rejected("update#" + O, {...key, statusId: "InvoiceApproved"})
        const wrong = rejected("update#" + I, {
            invoiceId,
            lastUpdatedStamp: row(I, {invoiceId}).lastUpdatedStamp,
            statusId: "InvoiceApproved"
        })
        books.restore({...key, statusId: "InvoiceApproved"})
        approvals.approveBook(key, false)
        call("update#" + I, {invoiceId, lastUpdatedStamp: row(I, {invoiceId}).lastUpdatedStamp, statusId: "InvoiceSent"})
        const broad = books.forInvoice(invoiceId)
        const view = I + "AndOrganization"
        return {
            direct,
            wrong,
            header: row(I, {invoiceId}),
            count: broad.length,
            ap: row(view, key),
            ar: row(view, {invoiceId, organizationPartyId: seller, direction: "receivable"}),
            apApprover: approverOf(invoiceId, buyer, "payable"),
            arApprover: approverOf(invoiceId, seller, "receivable")
        }
    },
    then(r) {
        r.count == 2 && r.header.statusId == "InvoiceSent"
        r.direct.includes("INVOICE_WORKFLOW_REQUIRED") && r.wrong.includes("STATE_TRANSITION_INVALID")
        r.ap.statusId == "InvoiceApproved" && r.apApprover == ec.user.userId
        r.ap.sharedStatusId == "InvoiceSent" && r.ar.statusId == "InvoiceSent" && r.arApprover == null
    }
})
feature("an incoming bill is finalized on receipt without a seller book or a posting", {
    when() {
        const {invoiceId} = call("create#" + I, {
            fromPartyId: person,
            toPartyId: buyer,
            statusId: "InvoiceIncoming",
            invoiceTypeEnumId: "InvoiceSales"
        })
        const out = books.set({invoiceId, direction: "payable", statusId: "InvoiceReceived"})
        return {
            out,
            header: row(I, {invoiceId}),
            book: books.requireSide(invoiceId, buyer, "payable"),
            count: books.forInvoice(invoiceId).length,
            postings: ec.entity.find("mantle.ledger.transaction.AcctgTrans").condition("invoiceId", invoiceId).count()
        }
    },
    then(r) {
        r.count == 1 && r.header.statusId == "InvoiceFinalized" && r.book.statusId == "InvoiceReceived"
        r.postings == 0 && r.out.statusChanged
    }
})

feature("reopening a supplier credit that settled as issued does not grant approval", {
    when() {
        const {invoiceId} = call("create#" + I, {
            fromPartyId: buyer,
            toPartyId: person,
            statusId: "InvoiceFinalized",
            invoiceTypeEnumId: "InvoiceCreditMemo"
        })
        const key = {invoiceId, organizationPartyId: buyer, direction: "payable"}
        books.set({...key, statusId: "InvoicePmtSent", paidDate: ec.user.nowTimestamp})
        const settled = books.requireSide(invoiceId, buyer, "payable").statusId
        books.unpay(invoiceId)
        return {
            settled,
            account: books.requireSide(invoiceId, buyer, "payable"),
            approver: approverOf(invoiceId, buyer, "payable")
        }
    },
    then(r) {
        r.settled == "InvoicePmtSent"
        r.account.statusId == "InvoiceFinalized" && r.approver == null && r.account.paidDate == null
    }
})

feature("a payment in the buyer's book needs the buyer's approval, and the seller's receipt neither waits for it nor gives it", {
    when() {
        call("create#mantle.ledger.config.PartyAcctgPreference", {organizationPartyId: buyer, invoiceApprovalRequired: "Y"})
        const {invoiceId} = call("create#" + I, {
            fromPartyId: seller,
            toPartyId: buyer,
            statusId: "InvoiceFinalized",
            invoiceTypeEnumId: "InvoiceSales"
        })
        const check = "mantle.account.PaymentServices.check#InvoiceStatusForPayment"
        const paying = rejected(check, {invoiceId, organizationPartyId: buyer, direction: "payable"})
        const receiving = rejected(check, {invoiceId, organizationPartyId: seller, direction: "receivable"})
        // neither side named: the active organization's, else refused
        const unnamed = rejected(check, {invoiceId})
        const outsider = rejected(check, {invoiceId, organizationPartyId: person})
        const active = [buyer, seller].map(partyId => {
            ec.user.setPreference("ACTIVE_ORGANIZATION", partyId)
            try {
                return rejected(check, {invoiceId})
            } finally {
                ec.user.setPreference("ACTIVE_ORGANIZATION", null)
            }
        })
        return {
            paying,
            receiving,
            unnamed,
            outsider,
            active,
            account: books.requireSide(invoiceId, buyer, "payable"),
            approver: approverOf(invoiceId, buyer, "payable")
        }
    },
    then(r) {
        r.paying.includes("APPROVAL_REQUIRED") && r.receiving == ""
        r.unnamed.includes("ORGANIZATION_REQUIRED") && r.outsider.includes("ORGANIZATION_REQUIRED")
        r.active[0].includes("APPROVAL_REQUIRED") && r.active[1] == ""
        r.account.statusId == "InvoiceFinalized" && r.approver == null
    }
})
