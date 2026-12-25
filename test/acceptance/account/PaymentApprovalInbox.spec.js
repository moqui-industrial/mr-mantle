// An approver's inbox of bills with many holders of the permission in the organization: a measure of time, so an acceptance spec.
// The rules of a bill's approval are in test/account/PaymentBillApproval.
// Run: ./moq accept mr-mantle --spec PaymentApprovalInbox
const helper = () => ec.resource.script("component://mr-mantle/test/account/AccountingSettlementFixtures.js")
const call = (name, p) => helper().call(name, p)
let buyer
spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        buyer = helper().fixtures("BILL_BOX")
    },
    cleanupSpec() {
        if (buyer) helper().base.cleanupLocks(buyer.org)
    }
})
// A bill of the organization's supplier, received and not approved.
function bill() {
    const {invoiceId} = call("create#mantle.account.invoice.Invoice", {invoiceTypeEnumId: "InvoiceSales", fromPartyId: buyer.customer,
        toPartyId: buyer.org, statusId: "InvoiceIncoming", invoiceDate: buyer.timestamp, accountingDate: buyer.day, currencyUomId: "USD"})
    call("mantle.account.InvoiceServices.create#InvoiceItem", {invoiceId, quantity: "1", amount: "40", itemTypeEnumId: "ItemTimeEntry",
        overrideGlAccountId: "550000000", description: "Supplier work"})
    ec.resource.script("component://mr-mantle/service/mantle/account/InvoiceOrganizations.js")
        .set({invoiceId, organizationPartyId: buyer.org, direction: "payable", statusId: "InvoiceReceived"})
    return invoiceId
}

// an inbox read stays bounded with many holders of the kind's permission in the organization: each waiting bill's step reads the
// organization's users and their grants once (AccountingApprovers.usersOf, ProductAccess.heldBy), never every holder's
// organizations
feature("an approver's inbox read with two hundred holders in the organization stays fast", {
    when() {
        call("update#mantle.ledger.config.PartyAcctgPreference", {organizationPartyId: buyer.org, invoiceApprovalRequired: "Y"})
        const groupId = "BILL_BOX_HOLDERS"
        call("create#moqui.security.UserGroup", {userGroupId: groupId, description: "Many bill approvers"})
        for (const permission of ["INVOICE_APPROVE", "PAYABLE_VIEW", "ACCOUNTING_VIEW"])
            call("create#moqui.security.UserGroupPermission", {userGroupId: groupId, userPermissionId: permission, fromDate: 0})
        for (let index = 0; index < 200; index++) {
            const id = "BILL_BOX_HOLDER_" + index
            call("create#mantle.party.Party", {partyId: id, partyTypeEnumId: "PtyPerson"})
            call("create#mantle.party.PartyRelationship", {relationshipTypeEnumId: "PrtEmployee", fromPartyId: id, toPartyId: buyer.org,
                toRoleTypeId: "OrgInternal", fromDate: "2000-01-01 00:00:00"})
            call("create#moqui.security.UserAccount", {userId: id, username: id, partyId: id, timeZone: "America/Chicago",
                currentPassword: "16ac58bbfa332c1c55bd98b53e60720bfa90d394", passwordHashType: "SHA"})
            call("create#moqui.security.UserGroupMember", {userId: id, userGroupId: groupId, fromDate: 0})
        }
        const engine = ec.resource.script("component://mr-mantle/service/mantle/approval/Approvals.js")
        for (let index = 0; index < 5; index++) {
            const invoiceId = bill()
            const amount = "40"
            ec.transaction.runRequireNew(null, "Ask the bill's approval", () =>
                engine.request({approvalKindEnumId: "AakPayable", recordId: invoiceId, organizationPartyId: buyer.org, amount,
                    currencyUomId: "USD", systemRequest: true}))
        }
        login("BILL_BOX_HOLDER_7")
        ec.artifactExecution.disableAuthz()
        const started = Date.now()
        const read = engine.inbox(50, ["AakPayable"])
        const elapsed = Date.now() - started
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        return {lines: read.lines.length, elapsed}
    },
    then({lines, elapsed}) {
        lines >= 5
        elapsed < 3000
    }
})
