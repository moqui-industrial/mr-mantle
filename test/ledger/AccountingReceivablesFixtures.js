// Shared standalone fixture builder: spec-local organizations, users with finance permissions and an invoice email
// template, with no application dependency.
const lib = ec.resource.script("component://mr-mantle/service/mantle/account/InvoiceWorkflowLib.js")
// Fixture commands read the version they change. Keep explicitly supplied versions for stale-write tests.
function versioned(name, fields) {
    if (!fields || "lastUpdatedStamp" in fields) return fields
    const id = name === "update#mantle.account.invoice.Invoice" ? "invoiceId" :
        name === "update#mantle.account.payment.Payment" ? "paymentId" : null
    if (!id) return fields
    const current = ec.entity.find(name.slice(7)).condition(id, fields[id]).useCache(false).one()
    return {...fields, lastUpdatedStamp: current?.lastUpdatedStamp}
}
const call = (name, fields) => lib.call(name, versioned(name, fields))
// This fixture has no application screen. Give the sender an inheritable grant on send#Invoice
// so the after-commit callback can verify that grant again in the same organization.
function grantInvoiceSend(f) {
    ec.resource.script("component://mr-mantle/test/ServiceGrants.js").services(f.users.ar, ["mantle.account.InvoiceServices.send#Invoice"])
}
// An organization with its books, a customer and users. Its fiscal periods are all of those from last year through the next: a spec
// posts on a day before today too, which early in a year is last year's, and early in a month another month's. With allPeriods
// false they are today's and the next, for a spec that makes the months before itself.
function fixtures(prefix, {allPeriods = true} = {}) {
    const org = prefix + "_ORG",
        customer = prefix + "_CUSTOMER"
    call("create#mantle.party.Party", {partyId: org, partyTypeEnumId: "PtyOrganization"})
    call("create#mantle.party.Organization", {partyId: org, organizationName: prefix + " finance organization"})
    call("create#mantle.party.PartyRole", {partyId: org, roleTypeId: "OrgInternal"})
    // the organization keeps its books in Chicago, where the fixtures' users are: its book days (EntityLib.bookDay) are
    // counted there whoever enters a record
    call("create#mantle.party.PartySetting", {partyId: org, partySettingTypeId: "OrganizationTimeZone", settingValue: "America/Chicago"})
    call("mantle.ledger.LedgerServices.init#PartyAccountingConfiguration", {
        organizationPartyId: org,
        sourcePartyId: "DefaultSettings",
        baseCurrencyUomId: "USD",
        startYear: allPeriods ? String(Number(ec.l10n.format(ec.user.nowTimestamp, "yyyy")) - 1) : null
    })
    call("mantle.ledger.LedgerServices.store#OrganizationSwitches", {organizationPartyId: org, settings: {postingGuardEnabled: "Y"}, changeReason: "Spec switch"})
    call("create#mantle.party.Party", {partyId: customer, partyTypeEnumId: "PtyOrganization"})
    call("create#mantle.party.Organization", {partyId: customer, organizationName: prefix + " customer"})
    call("create#mantle.party.PartyRole", {partyId: customer, roleTypeId: "Customer"})
    const users = {}
    for (const [kind, permissions] of Object.entries({
        ar: ["RECEIVABLE_EDIT", "RECEIVABLE_VIEW"],
        ap: ["PAYABLE_EDIT", "PAYABLE_VIEW"],
        edit: ["RECEIVABLE_EDIT"],
        approve: ["INVOICE_APPROVE", "ACCOUNTING_VIEW"],
        read: ["ACCOUNTING_VIEW"],
        treasury: ["ACCOUNTING_VIEW", "PAYMENT_EDIT", "BANK_RECONCILE"],
        tax: ["ACCOUNTING_VIEW", "TAX_STATEMENT_EDIT"],
        financeadmin: ["ACCOUNTING_ADMIN", "RECEIVABLE_EDIT", "RECEIVABLE_VIEW"]
    })) {
        const id = prefix + "_" + kind.toUpperCase()
        users[kind] = id
        call("create#moqui.security.UserGroup", {userGroupId: id, description: "Native finance " + kind})
        for (const permission of permissions)
            call("create#moqui.security.UserGroupPermission", {userGroupId: id, userPermissionId: permission, fromDate: 0})
        call("create#mantle.party.Party", {partyId: id, partyTypeEnumId: "PtyPerson"})
        call("create#moqui.security.UserAccount", {
            userId: id,
            username: id,
            partyId: id,
            currentPassword: "16ac58bbfa332c1c55bd98b53e60720bfa90d394",
            passwordHashType: "SHA",
            timeZone: ec.user.userAccount?.timeZone || "America/Chicago"
        })
        call("create#moqui.security.UserGroupMember", {userId: id, userGroupId: id, fromDate: 0})
        call("create#mantle.party.PartyRelationship", {
            partyRelationshipId: id,
            fromPartyId: id,
            toPartyId: org,
            relationshipTypeEnumId: "PrtAgent",
            fromDate: 0
        })
    }
    // Invoices and statements are sent through send#EmailTemplate from the organization's billing address, by this
    // spec-local template on a server the mail capture intercepts.
    const server = prefix + "_SMTP",
        emailTemplateId = prefix + "_INVOICE_EMAIL"
    call("create#moqui.basic.email.EmailServer", {
        emailServerId: server,
        smtpHost: "127.0.0.1",
        smtpPort: "9",
        smtpStartTls: "N",
        smtpSsl: "N"
    })
    call("create#moqui.basic.email.EmailTemplate", {
        emailTemplateId,
        description: "Native finance invoice",
        emailServerId: server,
        fromAddress: "${fromAddress}",
        fromName: "${fromName}",
        subject: "${subject}"
    })
    call("mantle.party.ContactServices.create#EmailAddress", {
        partyId: org,
        emailAddress: "accounts@native.example",
        contactMechPurposeId: "EmailBilling"
    })
    return {org, customer, users, emailTemplateId}
}
function draft(f, amount = "100", currencyUomId = "USD") {
    const made = call("mantle.account.InvoiceServices.create#Receivable", {
        organizationPartyId: f.org,
        customerPartyId: f.customer,
        currencyUomId
    })
    call("mantle.account.InvoiceServices.store#InvoiceDraftItem", {
        invoiceId: made.invoiceId,
        itemTypeEnumId: "ItemTimeEntry",
        quantity: "1",
        amount,
        description: "Approved consulting"
    })
    return lib.one("mantle.account.invoice.InvoiceAndOrganization", {invoiceId: made.invoiceId, organizationPartyId: f.org, direction: "receivable"})
}
function rejected(name, p) {
    try {
        lib.probe(name, versioned(name, p))
        return ""
    } catch (error) {
        return error.message
    }
}
function cleanupLocks(organizationPartyId) {
    for (const [entity, field] of [
        ["mantle.ledger.config.AccountingLockException", "accountingLockExceptionId"],
        ["mantle.ledger.config.AccountingLock", "accountingLockId"]
    ]) {
        for (const row of lib.rows(entity, {organizationPartyId})) {
            try {
                call("delete#" + entity, {[field]: row[field]})
            } catch (error) {
                ec.logger.error("Native fixture cleanup " + entity + " " + row[field] + ": " + error.message)
            }
        }
    }
}
;({fixtures, grantInvoiceSend, draft, rejected, cleanupLocks, call, lib})
