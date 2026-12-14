// Organization filters must reach direct reads and joined views. Use ordinary and active grants.
const prefix = "D1S"
const orgA = prefix + "_ORG_A",
    orgB = prefix + "_ORG_B"
// the artifact a find runs under, authorized by the spec's grants with their filter sets
const artifact = "mantle.spec.DocumentScope"


function system(action) {
    login("john.doe")
    const was = ec.artifactExecution.disableAuthz()
    try {
        return action()
    } finally {
        if (!was) ec.artifactExecution.enableAuthz()
    }
}
const make = (entity, values) => call("create#" + entity, values)
function organization(partyId, name) {
    make("mantle.party.Party", {partyId, partyTypeEnumId: "PtyOrganization"})
    make("mantle.party.Organization", {partyId, organizationName: name})
    make("mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"})
}
// a user, agent of the organizations, in a spec group holding the permissions and, when named, the grant
function user(kind, organizationPartyIds, permissions, grantGroupId) {
    const id = prefix + "_" + kind.toUpperCase()
    make("mantle.party.Party", {partyId: id, partyTypeEnumId: "PtyPerson"})
    make("mantle.party.Person", {partyId: id, firstName: "Document scope", lastName: kind})
    for (const toPartyId of organizationPartyIds)
        make("mantle.party.PartyRelationship", {
            fromPartyId: id,
            toPartyId,
            relationshipTypeEnumId: "PrtAgent",
            toRoleTypeId: "OrgInternal",
            fromDate: 0
        })
    make("moqui.security.UserGroup", {userGroupId: id, description: "Document scope " + kind})
    for (const userPermissionId of permissions)
        make("moqui.security.UserGroupPermission", {userGroupId: id, userPermissionId, fromDate: 0})
    make("moqui.security.UserAccount", {
        userId: id,
        username: id,
        partyId: id,
        currentPassword: "16ac58bbfa332c1c55bd98b53e60720bfa90d394",
        passwordHashType: "SHA"
    })
    make("moqui.security.UserGroupMember", {userId: id, userGroupId: id, fromDate: 0})
    if (grantGroupId) make("moqui.security.UserGroupMember", {userId: id, userGroupId: grantGroupId, fromDate: 0})
    return id
}
// a grant of the spec's artifact to a group, with its type and filter set
function grant(groupId, authzTypeEnumId, entityFilterSetId) {
    make("moqui.security.UserGroup", {userGroupId: groupId, description: "Document scope grant " + groupId})
    make("moqui.security.ArtifactAuthz", {
        artifactAuthzId: groupId,
        userGroupId: groupId,
        artifactGroupId: prefix + "_ARTIFACT",
        authzTypeEnumId,
        authzActionEnumId: "AUTHZA_ALL"
    })
    make("moqui.security.ArtifactAuthzFilter", {artifactAuthzId: groupId, entityFilterSetId})
}
const users = {}
// The ids of each record kind the user finds under the spec's artifact, with authorization on and the user's
// organizations in the user context (as an app root's setup#UserOrganizationInfo puts them), the active organization set
// for the find.
function found(username, activeOrganizationPartyId = null, read = null) {
    login(username)
    ec.user.setPreference("ACTIVE_ORGANIZATION", activeOrganizationPartyId)
    const was = ec.artifactExecution.disableAuthz()
    call("mantle.party.PartyServices.setup#UserOrganizationInfo", {})
    ec.artifactExecution.enableAuthz()
    ec.artifactExecution.push(artifact, "AT_OTHER", "AUTHZA_VIEW", true)
    try {
        const ids = (entity, field) =>
            Array.from(
                ec.entity
                    .find(entity)
                    .condition(field, "like", prefix + "%")
                    .orderBy(field)
                    .list()
            ).map(row => row[field])
        if (read) return read(ids)
        return {
            requirements: ids("mantle.request.requirement.Requirement", "requirementId"),
            invoiceLines: ids("mantle.account.invoice.InvoiceItem", "invoiceId"),
            invoices: ids("mantle.account.invoice.Invoice", "invoiceId"),
            payments: ids("mantle.account.payment.Payment", "paymentId"),
            budgets: ids("mantle.other.budget.Budget", "budgetId"),
            lines: ids("mantle.other.budget.BudgetItem", "budgetId"),
            periods: ids("mantle.other.budget.BudgetAndTimePeriod", "budgetId"),
            statements: ids("mantle.other.tax.TaxStatement", "taxStatementId"),
            returns: ids("mantle.order.return.ReturnHeader", "returnId"),
            items: ids("mantle.order.return.ReturnItem", "returnId")
        }
    } finally {
        ec.artifactExecution.pop()
        if (was) ec.artifactExecution.disableAuthz()
        else ec.artifactExecution.enableAuthz()
        ec.user.setPreference("ACTIVE_ORGANIZATION", null)
        for (const name of ["userOrgIds", "filterOrgIds", "activeOrgId"]) ec.user.context.remove(name)
        login("john.doe")
    }
}
spec({
    setupSpec() {
        system(() => {
            organization(orgA, "Document scope A")
            organization(orgB, "Document scope B")
            make("moqui.security.ArtifactGroup", {artifactGroupId: prefix + "_ARTIFACT", description: "Document scope spec"})
            make("moqui.security.ArtifactGroupMember", {
                artifactGroupId: prefix + "_ARTIFACT",
                artifactName: artifact,
                artifactTypeEnumId: "AT_OTHER",
                nameIsPattern: "N",
                inheritAuthz: "Y"
            })
            grant(prefix + "_USER_GRANT", "AUTHZT_ALLOW", "MANTLE_USER_ORG")
            grant(prefix + "_ADMIN_GRANT", "AUTHZT_ALWAYS", "MANTLE_ACTIVE_ORG")

            for (const [role, orgs] of [["one", [orgA]], ["other", [orgB]], ["both", [orgA, orgB]], ["none", []]])
                users[role] = user(role, orgs, [], prefix + "_USER_GRANT")
            users.admin = user("admin", [orgA, orgB], [], prefix + "_ADMIN_GRANT")
            make("mantle.order.return.ReturnHeader", {returnId: prefix + "_SHARED", vendorPartyId: orgA, customerPartyId: orgB})
            make("mantle.order.return.ReturnItem", {returnId: prefix + "_SHARED", returnItemSeqId: "01"})
            const external = prefix + "_EXTERNAL"
            make("mantle.party.Party", {partyId: external, partyTypeEnumId: "PtyOrganization"})
            make("mantle.party.Organization", {partyId: external, organizationName: "External participant"})
            for (const partyId of [orgA, orgB]) {
                const id = partyId + "_DOC"
                make("mantle.request.requirement.Requirement", {requirementId: id, organizationPartyId: partyId})
                make("mantle.party.time.TimePeriod", {timePeriodId: id, partyId, timePeriodTypeId: "FiscalYear",
                    fromDate: "2026-01-01", thruDate: "2026-12-31"})
                make("mantle.other.budget.Budget", {budgetId: id, timePeriodId: id, statusId: "BudgetDraft"})
                make("mantle.other.budget.BudgetItem", {budgetId: id, budgetItemSeqId: "01", amount: 12})
                make("mantle.other.tax.TaxStatement", {taxStatementId: id, timePeriodId: id, partyId: users.none})
                make("mantle.order.return.ReturnHeader", {returnId: id, vendorPartyId: partyId, customerPartyId: external,
                    statusId: "ReturnCreated"})
                make("mantle.order.return.ReturnItem", {returnId: id, returnItemSeqId: "01"})
                const parties = {fromPartyId: users.none, toPartyId: users.one, overrideOrgPartyId: partyId}
                make("mantle.account.invoice.Invoice", {invoiceId: id, ...parties, statusId: "InvoiceInProcess"})
                make("mantle.account.invoice.InvoiceItem", {invoiceId: id, invoiceItemSeqId: "01", amount: 100, quantity: 1,
                    invoiceOverrideOrgPartyId: partyId === orgA ? orgB : orgA})
                make("mantle.account.payment.Payment", {paymentId: id, ...parties, statusId: "PmntProposed", amount: 100})
            }
            // A new role must not give a former customer access to earlier returns.
            make("mantle.party.PartyRole", {partyId: external, roleTypeId: "OrgInternal"})
            users.later = user("later", [external], [], prefix + "_USER_GRANT")
        })
    }
})

feature("exactly the authorized documents are visible directly, through a view and on child rows", {
    when() {
        const mismatches = []
        for (const [user, active, orgs] of [["one", null, [orgA]], ["other", null, [orgB]], ["both", null, [orgA, orgB]],
                ["none", null, []], ["later", null, []], ["admin", orgB, [orgB]]]) {
            for (const [kind, ids] of Object.entries(found(users[user], active))) {
                const shared = orgs.length && ["returns", "items"].includes(kind) ? [prefix + "_SHARED"] : []
                const expected = orgs.map(org => org + "_DOC").concat(shared).join()
                if (ids.join() !== expected) mismatches.push([user, kind, ids.join(), expected])
            }
        }
        return {mismatches}
    },
    then({mismatches}) {
        JSON.stringify(mismatches) == "[]"
    }
})

feature("a period and its budget determine the owner regardless of supplied values", {
    when() {
        return system(() => {
            const attempt = (entity, params) => {
                try {
                    make(entity, params)
                    return ""
                } catch (error) {
                    ec.message.clearErrors()
                    return String(error.message)
                }
            }
            const header = attempt("mantle.other.budget.Budget", {
                budgetId: prefix + "_BAD", timePeriodId: orgA + "_DOC", organizationPartyId: orgB
            })
            const child = attempt("mantle.other.budget.BudgetItem", {
                budgetId: orgA + "_DOC", budgetItemSeqId: "02", organizationPartyId: orgB
            })
            return {header, child}
        })
    },
    then({header, child}) {
        header.includes("OWNER_MISMATCH")
        child.includes("OWNER_MISMATCH")
    }
})

feature("stock documents and their views stay in the posting organization after a transfer", {
    when() {
        system(() => {
            const productId = prefix + "_PROD"
            make("mantle.product.Product", {productId, productTypeEnumId: "PtAsset", ownerPartyId: "_NA_"})
            for (const partyId of [orgA, orgB]) {
                const id = partyId + "_STOCK"
                const stock = {assetId: id, productId}
                const facilityId = id
                make("mantle.facility.Facility", {facilityId, facilityTypeEnumId: "FcTpWarehouse", ownerPartyId: partyId})
                make("mantle.product.asset.Asset", {...stock, facilityId, ownerPartyId: partyId, assetTypeEnumId: "AstTpInventory"})
                make("mantle.product.receipt.AssetReceipt", {...stock, assetReceiptId: id, quantityAccepted: 1})
                make("mantle.product.issuance.AssetIssuance", {...stock, assetIssuanceId: id, quantity: 1})
                make("mantle.product.asset.AssetDetail", {...stock, assetDetailId: id, effectiveDate: ec.user.nowTimestamp,
                    assetReceiptId: id, quantityOnHandDiff: 1, availableToPromiseDiff: 1})
                make("mantle.product.asset.PhysicalInventory", {physicalInventoryId: id, facilityId, partyId: users.none})
                make("mantle.product.asset.PhysicalInventoryCount", {physicalInventoryId: id, physicalInventoryCountId: id, facilityId})
                call("update#mantle.product.asset.Asset", {assetId: id, ownerPartyId: partyId === orgA ? orgB : orgA})
            }
        })
        const read = ids => ({
            details: ids("mantle.product.asset.AssetDetail", "assetDetailId"),
            joined: ids("mantle.product.asset.AssetAndDetail", "assetDetailId"),
            // This detail came from a receipt. Its optional issuance join must not hide the row.
            onHand: ids("mantle.product.asset.AssetOnHandDetail", "assetDetailId"),
            summary: ids("mantle.product.asset.AssetAndDetailSummary", "assetId"),
            valuation: ids("mantle.product.asset.AssetValuationSummary", "assetId"),
            receiptSummary: ids("mantle.product.receipt.AssetReceiptValuation", "assetReceiptId"),
            issueSummary: ids("mantle.product.issuance.AssetIssuanceValuation", "assetIssuanceId"),
            receipts: ids("mantle.product.receipt.AssetReceipt", "assetReceiptId"),
            issues: ids("mantle.product.issuance.AssetIssuance", "assetIssuanceId"),
            counts: ids("mantle.product.asset.PhysicalInventory", "physicalInventoryId"),
            lines: ids("mantle.product.asset.PhysicalInventoryCount", "physicalInventoryCountId")
        })
        const mismatches = []
        for (const [user, active, expected] of [["one", null, orgA + "_STOCK"], ["none", null, ""], ["admin", orgB, orgB + "_STOCK"]]) {
            for (const [kind, ids] of Object.entries(found(users[user], active, read)))
                if (ids.join() !== expected) mismatches.push([user, kind, ids.join(), expected])
        }
        return {mismatches}
    },
    then({mismatches}) {
        JSON.stringify(mismatches) == "[]"
    }
})

feature("a shared invoice exposes the line to either book and the approval only to the buyer", {
    when() {
        const invoiceId = "BILL_" + prefix
        const invoice = "mantle.account.invoice.Invoice"
        system(() => {
            make(invoice, {invoiceId, fromPartyId: orgA, toPartyId: orgB, statusId: "InvoiceInProcess"})
            make(invoice + "Item", {invoiceId, invoiceItemSeqId: "01", quantity: 1, amount: 100})
            ec.entity.find(invoice).condition("invoiceId", invoiceId).one().set("statusId", "InvoiceSent").update()
            ec.resource.script("component://mr-mantle/service/mantle/account/InvoiceOrganizations.js")
                .restore({invoiceId, organizationPartyId: orgB, direction: "payable", statusId: "InvoiceApproved", approvedByUserId: users.other})
        })
        const failures = []
        for (const [who, active, allowance] of [["one", null, [orgA]], ["other", null, [orgB]], ["both", null, [orgA, orgB]],
            ["none", null, []], ["admin", orgA, [orgA]], ["admin", orgB, [orgB]]]) {
            found(users[who], active, () => {
                const byId = suffix => ec.entity.find(invoice + suffix).condition("invoiceId", invoiceId)
                if (byId("").count() !== Number(!!allowance.length) || byId("Item").count() !== Number(!!allowance.length))
                    failures.push([who, "shared"])
                for (const suffix of ["Organization", "AndOrganization", "Finance"]) {
                    const rows = Array.from(byId(suffix).orderBy("organizationPartyId").list())
                    if (rows.map(row => row.organizationPartyId).join() !== allowance.join()) failures.push([who, suffix, "visibility"])
                    for (const row of rows) {
                        const buyer = row.organizationPartyId === orgB
                        if ((row.approvedByUserId || null) !== (buyer ? users.other : null) ||
                            row.statusId !== (buyer ? "InvoiceApproved" : "InvoiceSent")) failures.push([who, suffix, "state"])
                    }
                }
            })
        }
        return {failures}
    },
    then({failures}) {
        JSON.stringify(failures) == "[]"
    }
})
