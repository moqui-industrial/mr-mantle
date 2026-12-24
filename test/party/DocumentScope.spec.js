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
            attachments: ids("mantle.record.RecordContent", "recordId"),
            invoiceLines: ids("mantle.account.invoice.InvoiceItem", "invoiceId"),
            invoices: ids("mantle.account.invoice.Invoice", "invoiceId"),
            payments: ids("mantle.account.payment.Payment", "paymentId"),
            budgets: ids("mantle.other.budget.Budget", "budgetId"),
            lines: ids("mantle.other.budget.BudgetItem", "budgetId"),
            periods: ids("mantle.other.budget.BudgetAndTimePeriod", "budgetId"),
            statements: ids("mantle.other.tax.TaxStatement", "taxStatementId"),
            purchasePolicies: ids("mantle.order.purchase.PurchasePolicy", "purchasePolicyId"),
            returnPolicies: ids("mantle.order.return.ReturnPolicy", "returnPolicyId"),
            returnReasons: ids("mantle.order.return.ReturnReasonPolicy", "returnReasonPolicyId"),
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
                make("mantle.order.purchase.PurchasePolicy", {purchasePolicyId: id, organizationPartyId: partyId, fromDate: 0})
                make("mantle.order.return.ReturnPolicy", {returnPolicyId: id, organizationPartyId: partyId})
                make("mantle.order.return.ReturnReasonPolicy", {returnReasonPolicyId: id, organizationPartyId: partyId})
                make("mantle.order.return.ReturnHeader", {returnId: id, vendorPartyId: partyId, customerPartyId: external,
                    statusId: "ReturnCreated"})
                make("mantle.order.return.ReturnItem", {returnId: id, returnItemSeqId: "01"})
                const parties = {fromPartyId: users.none, toPartyId: users.one, overrideOrgPartyId: partyId}
                make("mantle.account.invoice.Invoice", {invoiceId: id, ...parties, statusId: "InvoiceInProcess"})
                make("mantle.account.invoice.InvoiceItem", {invoiceId: id, invoiceItemSeqId: "01", amount: 100, quantity: 1,
                    invoiceOverrideOrgPartyId: partyId === orgA ? orgB : orgA})
                make("mantle.record.RecordContent", {recordEntityName: "mantle.account.invoice.Invoice", recordId: id,
                    scopeToPartyId: partyId === orgA ? orgB : orgA, organizationPartyId: partyId === orgA ? orgB : orgA})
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
            make("mantle.record.RecordContent", {recordEntityName: invoice, recordId: invoiceId, contentTypeEnumId: "IctReceipt"})
            ec.entity.find(invoice).condition("invoiceId", invoiceId).one().set("statusId", "InvoiceSent").update()
            ec.resource.script("component://mr-mantle/service/mantle/account/InvoiceOrganizations.js")
                .restore({invoiceId, organizationPartyId: orgB, direction: "payable", statusId: "InvoiceApproved"})
        })
        const failures = []
        for (const [who, active, allowance] of [["one", null, [orgA]], ["other", null, [orgB]], ["both", null, [orgA, orgB]],
            ["none", null, []], ["admin", orgA, [orgA]], ["admin", orgB, [orgB]]]) {
            found(users[who], active, () => {
                const byId = suffix => ec.entity.find(invoice + suffix).condition("invoiceId", invoiceId)
                if (byId("").count() !== Number(!!allowance.length) || byId("Item").count() !== Number(!!allowance.length))
                    failures.push([who, "shared"])
                const content = ec.entity.find("mantle.record.RecordContent").condition("recordEntityName", invoice).condition("recordId", invoiceId)
                if (content.count() !== Number(!!allowance.length)) failures.push([who, "content"])
                for (const suffix of ["Organization", "AndOrganization", "Finance"]) {
                    const rows = Array.from(byId(suffix).orderBy("organizationPartyId").list())
                    if (rows.map(row => row.organizationPartyId).join() !== allowance.join()) failures.push([who, suffix, "visibility"])
                    for (const row of rows) {
                        const buyer = row.organizationPartyId === orgB
                        if (row.statusId !== (buyer ? "InvoiceApproved" : "InvoiceSent")) failures.push([who, suffix, "state"])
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

feature("one shared payment and two applications expose only the reader's own books and bank legs", {
    when() {
        const paymentId = "PAY_" + prefix
        const payment = "mantle.account.payment.Payment"
        const invoiceId = "SALE_" + prefix
        system(() => {
            make("mantle.account.invoice.Invoice", {invoiceId, fromPartyId: orgA, toPartyId: orgB, statusId: "InvoiceInProcess"})
            make("mantle.account.invoice.InvoiceItem", {invoiceId, invoiceItemSeqId: "01", quantity: 1, amount: 100})
            make(payment, {paymentId, fromPartyId: orgB, toPartyId: orgA, statusId: "PmntProposed",
                paymentTypeEnumId: "PtInvoicePayment", amount: 100, amountUomId: "USD"})
            for (const amountApplied of [12, 28])
                make(payment + "Application", {paymentId, invoiceId, amountApplied, scopeFromPartyId: users.none})
        })
        const failures = []
        for (const [who, active, allowed] of [["one", null, [orgA]], ["other", null, [orgB]], ["both", null, [orgA, orgB]],
            ["none", null, []], ["admin", orgA, [orgA]], ["admin", orgB, [orgB]]]) {
            found(users[who], active, () => {
                const byId = suffix => ec.entity.find(payment + suffix).condition("paymentId", paymentId)
                for (const suffix of ["Organization", "Leg", "AndOrganization", "Finance", "OrgFindView"]) {
                    const rows = Array.from(byId(suffix).orderBy("organizationPartyId").list())
                    if (rows.map(row => row.organizationPartyId).join() !== allowed.join()) failures.push([who, suffix, rows.length])
                }
                if (byId("").count() !== Number(!!allowed.length) || byId("Application").count() !== (allowed.length ? 2 : 0))
                    failures.push([who, "shared"])
                const summary = Array.from(byId("OrgAndApplicationSummary")
                    .selectField("organizationPartyId,paymentId,amountApplied,toAmountApplied").orderBy("organizationPartyId").list())
                if (summary.map(row => row.organizationPartyId).join() !== allowed.join() ||
                    summary.some(row => !row.amountApplied?.eq(40))) failures.push([who, "summary", summary.length])
                const sum = Array.from(ec.entity.find("mantle.account.payment.SettlementAppliedPaymentId")
                    .condition("paymentId", paymentId).selectField("consumed").list())
                if (allowed.length ? sum.length !== 1 || !sum[0].consumed?.eq(40) : sum.some(r => r.consumed != null))
                    failures.push([who, "total", sum.length, String(sum[0]?.consumed)])
            })
        }
        return {failures}
    },
    then({failures}) {
        JSON.stringify(failures) == "[]"
    }
})

feature("a shared payment edit by one book updates the other leg without exposing it", {
    when() {
        const paymentId = "EDIT_" + prefix
        const payment = "mantle.account.payment.Payment"
        system(() => make(payment, {paymentId, fromPartyId: orgB, toPartyId: orgA, statusId: "PmntProposed",
            paymentTypeEnumId: "PtInvoicePayment", amount: 10, amountUomId: "USD"}))
        const change = () => ec.entity.find(payment).condition("paymentId", paymentId).one().set("amount", 24).update()
        const read = () => Array.from(ec.entity.find(payment + "Leg").condition("paymentId", paymentId).list())
        const visible = found(users.one, null, () => {
            ec.transaction.runUseOrBegin(null, "Change payment amount", change)
            return read()
        })
        const other = found(users.other, null, read)
        return {visible, other}
    },
    then({visible, other}) {
        visible.length == 1 && visible[0].organizationPartyId == orgA && visible[0].amount.eq(24)
        other.length == 1 && other[0].organizationPartyId == orgB && other[0].amount.eq(24)
    }
})

feature("an issuer's shared status reaches the other book without granting access to it", {
    when() {
        const invoiceId = "ISSUE_" + prefix
        const invoice = "mantle.account.invoice.Invoice"
        system(() => make(invoice, {invoiceId, fromPartyId: orgA, toPartyId: orgB, statusId: "InvoiceInProcess"}))
        const read = () => Array.from(ec.entity.find(invoice + "Organization").condition("invoiceId", invoiceId).list())
        const seller = found(users.one, null, () => {
            ec.transaction.runUseOrBegin(null, "Change invoice status", () =>
                ec.entity.find(invoice).condition("invoiceId", invoiceId).one().set("statusId", "InvoiceSent").update())
            return read()
        })
        const buyer = found(users.other, null, read)
        return {seller, buyer}
    },
    then({seller, buyer}) {
        seller.length == 1 && seller[0].organizationPartyId == orgA && seller[0].statusId == "InvoiceSent"
        buyer.length == 1 && buyer[0].organizationPartyId == orgB && buyer[0].statusId == "InvoiceSent"
    }
})

feature("each seller sees only its order and the same customer number and shared balance", {
    when() {
        const service = "mantle.order.OrderServices."
        const {lead, sibling, trade} = system(() => {
            const lead = call(service + "create#Order", {vendorPartyId:orgA, customerPartyId:users.none, displayId:"D1S_PUBLIC"})
            const sibling = call(service + "create#OrderPart", {orderId:lead.orderId, vendorPartyId:orgB, customerPartyId:users.none})
            const trade = call(service + "create#Order", {vendorPartyId:orgA, customerPartyId:orgB})
            for (const order of [lead,sibling,trade]) {
                const {orderId, orderPartSeqId} = order
                make("mantle.order.OrderItem", {orderId, orderPartSeqId, orderItemSeqId:"01", itemTypeEnumId:"ItemProduct",
                    quantity:1, unitAmount:orderId===sibling.orderId ? 40 : 60})
                ec.resource.script("component://mr-mantle/service/mantle/record/RecordNotes.js").create("mantle.order.OrderHeader", orderId, {body: "Private " + orderId, audienceEnumId: "RecInternal"})
                make("mantle.order.OrderContent", {orderId, description:"File " + orderId})
                make("mantle.order.OrderHoldReason", {orderId, orderPartSeqId, holdTypeEnumId:"OhtManual", holdComment:"Hold " + orderId})
            }
            make("mantle.account.payment.Payment", {orderId:lead.orderId, amount:30, amountUomId:"USD", statusId:"PmntPromised",
                isGroupPayment:"Y", fromPartyId:users.none, toPartyId:orgA, paymentTypeEnumId:"PtInvoicePayment"})
            return {lead, sibling, trade}
        })
        const failures = []
        const ids = [lead.orderId, sibling.orderId, trade.orderId]
        for (const [who, active, visible] of [["one",null,[0,2]], ["other",null,[1,2]], ["both",null,[0,1,2]],
                ["none",null,[]], ["admin",orgA,[0,2]], ["admin",orgB,[1,2]]]) {
            found(users[who], active, () => {
                const expected = visible.map(index=>ids[index]).sort().join()
                for (const suffix of ["Header","Part","Item","Content","HoldReason","CommunicationEvent","HeaderAndPart","ItemAndPart"]) {
                    const records = ec.entity.find("mantle.order.Order"+suffix).condition("orderId","in",ids).list()
                    if (Array.from(records, r=>r.orderId).sort().join() !== expected)
                        failures.push([who,active,suffix,Array.from(records,r=>r.orderId),expected])
                }
                const notes = ec.entity.find("mantle.party.communication.CommunicationEvent").condition("noteOrderId","in",ids).list()
                if (Array.from(notes, r => r.noteOrderId).sort().join() !== expected) failures.push(who + " order note bodies")
                const groups = ec.resource.script("component://mr-mantle/service/mantle/order/OrderGroups.js")
                for (const [index,{orderId}] of [lead,sibling].entries()) {
                    let data
                    try {
                        data = groups.info(orderId)
                    } catch (error) {
                        if (!String(error.message).includes("ORDER_UNAVAILABLE")) throw error
                        ec.message.clearErrors()
                    }
                    if (visible.includes(index) !== !!data || (data &&
                        (data.displayId !== "D1S_PUBLIC" || !data.remainingAmount.eq(30) || data.orderId || data.grandTotal)))
                        failures.push([who,active,index,data])
                }
            })
        }
        return {failures}
    },
    then({failures}) {
        JSON.stringify(failures) == "[]"
    }
})

feature("a seller holding a book of another organization's shared payment lists that book but not the header", {
    when() {
        const paymentId = prefix + "_GROUP"
        system(() => {
            const service = "mantle.order.OrderServices."
            const lead = call(service + "create#Order", {vendorPartyId: orgA, customerPartyId: users.none})
            const sibling = call(service + "create#OrderPart", {orderId: lead.orderId, vendorPartyId: orgB,
                customerPartyId: users.none})
            for (const [{orderId, orderPartSeqId}, unitAmount] of [[lead, 10], [sibling, 20]])
                make("mantle.order.OrderItem", {orderId, orderPartSeqId, orderItemSeqId: "01", itemTypeEnumId: "ItemProduct",
                    quantity: 1, unitAmount})
            make("mantle.account.payment.Payment", {paymentId, orderId: lead.orderId, amount: 30, amountUomId: "USD",
                statusId: "PmntPromised", isGroupPayment: "Y", fromPartyId: users.none, toPartyId: orgA,
                paymentTypeEnumId: "PtInvoicePayment"})
            const books = ec.resource.script("component://mr-mantle/service/mantle/account/PaymentOrganizations.js")
            ec.transaction.runUseOrBegin(null, "Add a seller book", () => books.addSeller(paymentId, orgB))
        })
        const read = ids => ({
            headers: ids("mantle.account.payment.Payment", "paymentId").filter(id => id === paymentId),
            books: Array.from(
                ec.entity.find("mantle.account.payment.PaymentAndOrganization").condition("paymentId", paymentId)
                    .orderBy("organizationPartyId").list()
            ).map(row => row.organizationPartyId)
        })
        const seen = {}
        for (const role of ["one", "other", "both", "none"]) seen[role] = found(users[role], null, read)
        const seller = system(() => user("seller", [orgB], ["RECEIVABLE_VIEW"], prefix + "_USER_GRANT"))
        const detail = found(seller, null, () => {
            const workflow = ec.resource.script("component://mr-mantle/service/mantle/account/PaymentWorkflow.js")
            return workflow.paymentScope({paymentId, organizationPartyId: orgB}).record.organizationPartyId
        })
        return {seen, detail}
    },
    then({seen, detail}) {
        detail == orgB
        seen.one.headers.length == 1 && seen.one.books.join() == orgA
        seen.other.headers.length == 0 && seen.other.books.join() == orgB
        seen.both.books.join() == [orgA, orgB].join()
        seen.none.headers.length == 0 && seen.none.books.length == 0
    }
})

feature("item, settlement and ledger summaries answer their organization's rows, with and without an invoice or payment", {
    when() {
        const key = {}
        system(() => {
            // a product another organization owns: the sale is the seller's own
            const productId = prefix + "_VIEW_PRODUCT"
            make("mantle.product.Product", {productId, productTypeEnumId: "PtAsset", productName: "Scope view",
                ownerPartyId: prefix + "_EXTERNAL"})
            const contact = prefix + "_PRIVATE"
            make("mantle.party.Party", {partyId: contact, partyTypeEnumId: "PtyPerson", privateOwnerUserId: users.both})
            for (const partyId of [orgA, orgB]) {
                const invoiceId = partyId + "_VIEW", paymentId = invoiceId, assetId = invoiceId
                const external = prefix + "_EXTERNAL"
                make("mantle.account.invoice.Invoice", {invoiceId, invoiceTypeEnumId: "InvoiceSales", statusId: "InvoiceInProcess",
                    fromPartyId: partyId, toPartyId: external, currencyUomId: "USD", referenceNumber: invoiceId})
                for (const [invoiceItemSeqId, quantity] of [["01", 1], ["02", 3]])
                    make("mantle.account.invoice.InvoiceItem", {invoiceId, invoiceItemSeqId, itemTypeEnumId: "ItemProduct",
                        productId, quantity, amount: 10})
                make("mantle.product.asset.Asset", {assetId, assetTypeEnumId: "AstTpInventory", ownerPartyId: partyId, productId})
                make("mantle.product.issuance.AssetIssuance", {assetIssuanceId: invoiceId, assetId, productId, invoiceId,
                    invoiceItemSeqId: "01", quantity: 1, organizationPartyId: partyId})
                make("mantle.account.payment.Payment", {paymentId, fromPartyId: external, toPartyId: partyId, amount: 40,
                    amountUomId: "USD", statusId: "PmntPromised", paymentTypeEnumId: "PtInvoicePayment"})
                // two applications to the one invoice
                for (const amountApplied of [15, 25])
                    make("mantle.account.payment.PaymentApplication", {paymentId, invoiceId, amountApplied,
                        appliedDate: ec.user.nowTimestamp})
                for (const [suffix, source] of [["_INV", {invoiceId, otherPartyId: external}], ["_PMT", {paymentId}], ["_NONE", {}],
                    ["_PRIV", {otherPartyId: contact}]]) {
                    const acctgTransId = partyId + suffix
                    make("mantle.ledger.transaction.AcctgTrans", {acctgTransId, organizationPartyId: partyId, amountUomId: "USD",
                        acctgTransTypeEnumId: "AttInternal", transactionDate: ec.user.nowTimestamp, isPosted: "N", ...source})
                    make("mantle.ledger.transaction.AcctgTransEntry", {acctgTransId, acctgTransEntrySeqId: "01",
                        glAccountId: "411000000", debitCreditFlag: "C", amount: 5})
                }
            }
        })
        const read = () => {
            const rows = (entity, like, fields) => {
                let query = ec.entity.find(entity).condition(like, "like", prefix + "%")
                if (fields) query = query.selectField(fields)
                return Array.from(query.list())
            }
            const invoice = "mantle.account.invoice."
            const own = (list, field) => list.filter(row => /_(VIEW|INV|PMT|NONE|PRIV)$/.test(row[field]))
            const sold = entity => own(rows(invoice + entity, "invoiceId", "invoiceId,productId,quantity"), "invoiceId")
                .map(row => row.invoiceId + ":" + toDecimal(row.quantity).toNumber()).join()
            return {
                sales: sold("InvoiceItemSalesSummary"),
                book: sold("InvoiceOrgItemSalesSummary"),
                issued: sold("InvoiceItemIssuanceSummary"),
                settled: own(rows("mantle.account.payment.SettlementInvoiceItems", "invoiceId"), "invoiceId")
                    .map(row => row.invoiceId + ":" + toDecimal(row.original).toNumber()).join(),
                ledger: own(rows("mantle.ledger.transaction.AcctgTransAndEntrySummary", "acctgTransId", "acctgTransId,amount"),
                    "acctgTransId").map(row => row.acctgTransId).sort().join(),
                // a find that names no fields gives a row for each group, not for each application or line
                applied: own(rows("mantle.account.payment.PaymentApplicationInvoiceSummary", "paymentId"), "paymentId")
                    .map(row => row.invoiceId + ":" + toDecimal(row.amountApplied).toNumber()).join()
            }
        }
        return Object.fromEntries(["one", "other", "both", "none"].map(role => [role, found(users[role], null, read)]))
    },
    then(r) {
        const seen = org => ({
            sales: org + "_VIEW:4", book: org + "_VIEW:4", issued: org + "_VIEW:1", settled: org + "_VIEW:40",
            ledger: ["_INV", "_NONE", "_PMT"].map(s => org + s).join(), applied: org + "_VIEW:40"
        })
        JSON.stringify(r.one) == JSON.stringify(seen(orgA))
        JSON.stringify(r.other) == JSON.stringify(seen(orgB))
        // the contact's owner sees the rows that name it
        r.both.ledger == [orgA, orgB].flatMap(org => ["_INV", "_NONE", "_PMT", "_PRIV"].map(s => org + s)).join()
        Object.values(r.none).join("") == ""
    }
})

// The children of one order, invoice and payment of each organization, and of an invoice and a payment between the two
feature("children are read by the organizations of their parent, and what one book keeps by that organization alone", {
    when() {
        const A = "mantle.account.", O = "mantle.order."
        const external = prefix + "_EXTERNAL", shared = prefix + "_KID_SHARED"
        const ids = {}
        system(() => {
            for (const org of [orgA, orgB]) {
                const invoiceId = org + "_KID"
                const {orderId, orderPartSeqId} = call(O + "OrderServices.create#Order", {vendorPartyId: org, customerPartyId: external})
                // a party added before the order had its first line, and a billing link after it
                make(O + "OrderPartParty", {orderId, orderPartSeqId, partyId: external, roleTypeId: "CustomerBillTo"})
                make(O + "OrderItem", {orderId, orderPartSeqId, orderItemSeqId: "01", itemTypeEnumId: "ItemProduct", quantity: 1, unitAmount: 5})
                make(A + "invoice.Invoice", {invoiceId, invoiceTypeEnumId: "InvoiceSales", statusId: "InvoiceInProcess", fromPartyId: org,
                    toPartyId: external, currencyUomId: "USD"})
                make(A + "invoice.InvoiceItem", {invoiceId, invoiceItemSeqId: "01", itemTypeEnumId: "ItemProduct", quantity: 1, amount: 5})
                make(O + "OrderItemBilling", {orderItemBillingId: invoiceId, orderId, orderItemSeqId: "01", invoiceId, invoiceItemSeqId: "01", quantity: 1, amount: 5})
                make(A + "payment.Payment", {paymentId: invoiceId, paymentTypeEnumId: "PtInvoicePayment", statusId: "PmntProposed", amount: 5,
                    amountUomId: "USD", fromPartyId: external, toPartyId: org})
                make(A + "payment.PortalPaymentAttempt", {paymentId: invoiceId, invoiceId, purposeEnumId: "PapInvoice"})
                ids[org] = {orderId, invoiceId}
            }
            // A bills B, which holds the bill, and B pays A by check
            make(A + "invoice.Invoice", {invoiceId: shared, invoiceTypeEnumId: "InvoiceSales", statusId: "InvoiceFinalized", fromPartyId: orgA,
                toPartyId: orgB, currencyUomId: "USD"})
            make(A + "invoice.InvoiceDueSchedule", {invoiceId: shared, dueScheduleSeqId: "01", amount: 5})
            make(A + "invoice.InvoiceHold", {invoiceHoldId: shared, invoiceId: shared, holdReasonEnumId: "IhrApReview", placedDate: ec.user.nowTimestamp})
            make("moqui.basic.email.EmailMessage", {emailMessageId: shared, subject: "Invoice"})
            make(A + "invoice.InvoiceEmailMessage", {invoiceId: shared, emailMessageId: shared})
            make(A + "method.PaymentMethod", {paymentMethodId: shared, ownerPartyId: orgB, paymentMethodTypeEnumId: "PmtBankAccount", fromDate: 0})
            make(A + "payment.Payment", {paymentId: shared, paymentTypeEnumId: "PtInvoicePayment", statusId: "PmntProposed", amount: 5,
                amountUomId: "USD", fromPartyId: orgB, toPartyId: orgA, paymentMethodId: shared})
            make(A + "method.BankAccountCheck", {paymentMethodId: shared, checkNumber: 7, paymentId: shared})
            make(A + "payment.PortalPaymentAttempt", {paymentId: shared, invoiceId: shared, purposeEnumId: "PapInvoice"})
        })
        const own = [ids[orgA].invoiceId, ids[orgB].invoiceId]
        const orders = [ids[orgA].orderId, ids[orgB].orderId]
        const read = () => {
            const at = (entity, field) => Array.from(
                ec.entity.find(entity).condition(field, "in", own.concat(shared, orders)).selectField(field).orderBy(field).list()
            ).map(row => own[orders.indexOf(row[field])] || row[field]).join()
            return {
                parties: [at(O + "OrderPartParty", "orderId"), at(O + "OrderPartPartyDetail", "orderId")],
                billing: [at(O + "OrderItemBilling", "invoiceId"), at(O + "OrderItemBillingQuantity", "invoiceId"), at(O + "OrderItemBillingDetail", "invoiceId"),
                    at(O + "OrderItemBillingTotal", "invoiceId")],
                attempts: at(A + "payment.PortalPaymentAttempt", "paymentId"),
                due: at(A + "invoice.InvoiceDueSchedule", "invoiceId"),
                holds: [at(A + "invoice.InvoiceHold", "invoiceId"), at(A + "invoice.InvoiceHoldDetail", "invoiceId")],
                held: Array.from(ec.entity.find(A + "invoice.InvoiceFinance").condition({invoiceId: shared}).condition("heldInvoiceId", "is-not-null", null)
                    .list()).map(row => row.organizationPartyId).join(),
                emails: at(A + "invoice.InvoiceEmailMessage", "invoiceId"),
                checks: [at(A + "method.BankAccountCheck", "paymentId"), at(A + "method.BankAccountCheckAndPayment", "paymentId")]
            }
        }
        const seen = {one: found(users.one, null, read), other: found(users.other, null, read), none: found(users.none, null, read),
            active: found(users.admin, orgB, read)}
        // the bill's parties corrected: what both share goes to the new issuer, and what each book keeps follows its book
        const moved = system(() => {
            const draft = prefix + "_KID_DRAFT"
            make(A + "invoice.Invoice", {invoiceId: draft, invoiceTypeEnumId: "InvoiceSales", statusId: "InvoiceIncoming", fromPartyId: external,
                toPartyId: orgA, currencyUomId: "USD"})
            make(A + "invoice.InvoiceDueSchedule", {invoiceId: draft, dueScheduleSeqId: "01", amount: 5})
            make(A + "invoice.InvoiceHold", {invoiceHoldId: draft, invoiceId: draft, holdReasonEnumId: "IhrApReview", placedDate: ec.user.nowTimestamp})
            const holder = () => ec.entity.find(A + "invoice.InvoiceHold").condition("invoiceHoldId", draft).one().organizationPartyId
            const before = holder()
            const {lastUpdatedStamp} = ec.entity.find(A + "invoice.Invoice").condition("invoiceId", draft).one()
            call("update#" + A + "invoice.Invoice", {invoiceId: draft, toPartyId: orgB, lastUpdatedStamp})
            let refused = ""
            try {
                make(A + "invoice.InvoiceHold", {invoiceId: draft, organizationPartyId: orgA, holdReasonEnumId: "IhrApReview"})
            } catch (error) {
                ec.message.clearErrors()
                refused = String(error.message)
            }
            return {before, after: holder(), refused,
                due: ec.entity.find(A + "invoice.InvoiceDueSchedule").condition("invoiceId", draft).one().invoiceToPartyId}
        })
        return {seen, own, shared, moved}
    },
    then({seen, own, shared, moved}) {
        const {one, other, none, active} = seen
        for (const [i, view] of [one, other].entries()) {
            assert(view.parties.every(text => text === own[i]), "order parties of " + i + ": " + view.parties)
            assert(view.billing.every(text => text === own[i]), "billing of " + i + ": " + view.billing)
            assert(view.due === shared, "shared due schedule of " + i + ": " + view.due)
        }
        one.attempts === [shared, own[0]].join() && other.attempts === own[1]
        one.holds.join("|") === "|" && one.held === "" && one.emails === shared && one.checks.join("|") === "|"
        other.holds.join() === [shared, shared].join() && other.held === orgB && other.emails === "" && other.checks.join() === [shared, shared].join()
        JSON.stringify(active) === JSON.stringify(other)
        JSON.stringify(none).replace(/[^A-Za-z]/g, "") === "partiesbillingattemptsdueholdsheldemailschecks"
        moved.before === orgA && moved.after === orgB && moved.due === orgB && moved.refused.includes("ORGANIZATION_DENIED")
    }
})

feature("a bill moved to another buyer takes its ended match to the new book and is refused while a match is applied", {
    when() {
        const A = "mantle.account.invoice."
        return system(() => {
            const supplier = prefix + "_MATCH_SUPPLIER"
            make("mantle.party.Party", {partyId: supplier, partyTypeEnumId: "PtyOrganization"})
            const bill = (invoiceId, statusId) => {
                make(A + "Invoice", {invoiceId, invoiceTypeEnumId: "InvoiceSales", statusId: "InvoiceIncoming", fromPartyId: supplier,
                    toPartyId: orgA, currencyUomId: "USD"})
                make(A + "InvoiceMatch", {invoiceMatchId: invoiceId, invoiceId, organizationPartyId: orgA, statusId})
                make(A + "InvoiceMatchLine", {invoiceMatchId: invoiceId, invoiceMatchLineSeqId: "01", invoiceId})
            }
            const move = (invoiceId, toPartyId = orgB) => {
                const {lastUpdatedStamp} = ec.entity.find(A + "Invoice").condition("invoiceId", invoiceId).one()
                try {
                    call("update#" + A + "Invoice", {invoiceId, toPartyId, lastUpdatedStamp})
                    return ""
                } catch (error) {
                    ec.message.clearErrors()
                    return String(error.message)
                }
            }
            const books = invoiceId => [
                ec.entity.find(A + "InvoiceMatch").condition("invoiceMatchId", invoiceId).useCache(false).one().organizationPartyId,
                ...Array.from(ec.entity.find(A + "InvoiceMatchLine").condition("invoiceMatchId", invoiceId).useCache(false).list())
                    .map(row => row.organizationPartyId)
            ].join()
            const ended = prefix + "_MATCH_ENDED", applied = prefix + "_MATCH_APPLIED"
            bill(ended, "ImUnapplied")
            bill(applied, "ImApplied")
            // to a buyer that is no organization of ours, the bill has no payable book for its match to follow
            const outside = prefix + "_MATCH_OUTSIDE", stranger = prefix + "_MATCH_STRANGER"
            make("mantle.party.Party", {partyId: stranger, partyTypeEnumId: "PtyOrganization"})
            bill(outside, "ImUnapplied")
            return {endedMove: move(ended), endedBooks: books(ended), appliedMove: move(applied), appliedBooks: books(applied),
                outsideMove: move(outside, stranger), outsideBooks: books(outside),
                appliedBuyer: ec.entity.find(A + "Invoice").condition("invoiceId", applied).useCache(false).one().toPartyId}
        })
    },
    then({endedMove, endedBooks, appliedMove, appliedBooks, appliedBuyer, outsideMove, outsideBooks}) {
        outsideMove.includes("MATCH_ORGANIZATION_UNKNOWN") && outsideBooks == [orgA, orgA].join()
        endedMove == "" && endedBooks == [orgB, orgB].join()
        appliedMove.includes("MATCH_APPLIED")
        appliedBooks == [orgA, orgA].join() && appliedBuyer == orgA
    }
})

// A part says whose it is by the record it hangs on (relationship@filter-through): the lines of a transaction, a shipment, a
// facility, an approval, and a payment method by its owner. The gateway and the method nobody of ours owns alone are everybody's.
feature("the parts of a record are found by those who find the record, directly and through a view", {
    when() {
        const shared = prefix + "_SHARED_PART"
        system(() => {
            const method = {paymentMethodTypeEnumId: "PmtBankAccount"}
            const productId = prefix + "_PART_PRODUCT"
            make("mantle.product.Product", {productId, productTypeEnumId: "PtAsset", ownerPartyId: "_NA_"})
            make("mantle.account.method.PaymentMethod", {...method, paymentMethodId: shared, ownerPartyId: users.none})
            make("mantle.account.method.BankAccount", {paymentMethodId: shared, bankName: "Supplier bank"})
            make("mantle.account.method.PaymentGatewayConfig", {paymentGatewayConfigId: shared, description: "Not in use yet"})
            for (const partyId of [orgA, orgB]) {
                const id = partyId + "_PART"
                make("mantle.ledger.transaction.AcctgTrans", {acctgTransId: id, organizationPartyId: partyId, amountUomId: "USD",
                    acctgTransTypeEnumId: "AttInternal", transactionDate: ec.user.nowTimestamp, isPosted: "N"})
                make("mantle.ledger.transaction.AcctgTransEntry", {acctgTransId: id, acctgTransEntrySeqId: "01",
                    glAccountId: "411000000", debitCreditFlag: "C", amount: 5})
                make("mantle.account.financial.FinancialAccount", {finAccountId: id, organizationPartyId: partyId, currencyUomId: "USD"})
                // the record alone: nothing to post
                ec.entity.makeValue("mantle.account.financial.FinancialAccountTrans").setAll({finAccountTransId: id, finAccountId: id,
                    amount: 1}).create()
                make("mantle.account.method.PaymentMethod", {...method, paymentMethodId: id, ownerPartyId: partyId})
                make("mantle.account.method.BankAccount", {paymentMethodId: id, bankName: "Our bank"})
                make("mantle.account.method.PaymentGatewayConfig", {paymentGatewayConfigId: id, description: partyId})
                make("mantle.account.method.PaymentGatewayOrganization", {paymentGatewayConfigId: id, organizationPartyId: partyId})
                make("mantle.approval.Approval", {approvalId: id, organizationPartyId: partyId})
                make("mantle.approval.ApprovalStep", {approvalStepId: id, approvalId: id})
                make("mantle.approval.ApprovalStepAssignment", {approvalStepAssignmentId: id, approvalStepId: id})
                make("mantle.edi.EdiInterchange", {ediInterchangeId: id, organizationPartyId: partyId})
                make("mantle.edi.EdiGroup", {ediInterchangeId: id, groupSeqId: "01"})
                make("mantle.facility.Facility", {facilityId: id, facilityTypeEnumId: "FcTpWarehouse", ownerPartyId: partyId})
                // a room of the warehouse has no owner of its own
                make("mantle.facility.Facility", {facilityId: id + "_ROOM", facilityTypeEnumId: "FcTpRoom", parentFacilityId: id})
                make("mantle.facility.FacilityLocation", {facilityId: id + "_ROOM", locationSeqId: "01"})
                make("mantle.product.asset.Asset", {assetId: id, assetTypeEnumId: "AstTpInventory", ownerPartyId: partyId, productId,
                    facilityId: id})
                make("mantle.product.asset.AssetIdentification", {assetIdentificationId: id, assetId: id,
                    identificationTypeEnumId: "AitMfgSerial", idValue: id})
                make("mantle.product.quality.QualityInspection", {qualityInspectionId: id, facilityId: id + "_ROOM"})
                make("mantle.product.quality.InspectionReading", {inspectionReadingId: id, qualityInspectionId: id})
                make("mantle.shipment.Shipment", {shipmentId: id, shipmentTypeEnumId: "ShpTpOutgoing", fromPartyId: partyId,
                    toPartyId: users.none})
                make("mantle.shipment.ShipmentItem", {shipmentId: id, productId, quantity: 1})
                make("mantle.shipment.ShipmentPackage", {shipmentId: id, shipmentPackageSeqId: "01"})
                make("mantle.shipment.ShipmentPackageContent", {shipmentId: id, shipmentPackageSeqId: "01", productId, quantity: 1})
            }
        })
        const parts = {
            "ledger.transaction.AcctgTransEntry": "acctgTransId",
            "ledger.transaction.AcctgTransEntryGlAccount": "acctgTransId",
            "account.financial.FinancialAccountTrans": "finAccountTransId",
            "account.method.PaymentMethod": "paymentMethodId",
            "account.method.PaymentMethodDetail": "paymentMethodId",
            "account.method.BankAccount": "paymentMethodId",
            "account.method.PaymentGatewayConfig": "paymentGatewayConfigId",
            "approval.ApprovalStep": "approvalStepId",
            "approval.ApprovalStepAssignment": "approvalStepAssignmentId",
            "edi.EdiGroup": "ediInterchangeId",
            "facility.FacilityLocation": "facilityId",
            "product.asset.AssetIdentification": "assetIdentificationId",
            "product.quality.InspectionReading": "inspectionReadingId",
            "shipment.ShipmentItem": "shipmentId",
            "shipment.ShipmentPackage": "shipmentId",
            "shipment.ShipmentPackageContent": "shipmentId"
        }
        const everybodys = ["account.method.PaymentMethod", "account.method.PaymentMethodDetail", "account.method.BankAccount",
            "account.method.PaymentGatewayConfig"]
        const read = ids =>
            Object.fromEntries(
                Object.entries(parts).map(([entity, field]) => [entity, ids("mantle." + entity, field).filter(id => id.includes("_PART"))])
            )
        const mismatches = []
        for (const [user, active, orgs] of [["one", null, [orgA]], ["both", null, [orgA, orgB]], ["none", null, []],
                ["admin", orgB, [orgB]]])
            for (const [entity, ids] of Object.entries(found(users[user], active, read))) {
                const room = entity === "facility.FacilityLocation" ? "_ROOM" : ""
                const expected = orgs.map(org => org + "_PART" + room).concat(everybodys.includes(entity) ? [shared] : [])
                if (ids.join() !== expected.join()) mismatches.push([user, entity, ids.join(), expected.join()])
            }
        return {mismatches}
    },
    then({mismatches}) {
        JSON.stringify(mismatches) == "[]"
    }
})

// Stock of one organization kept for the order of another is both organizations': its keeper's and its buyer's.
feature("a reservation is found by the stock's organization and by the order's", {
    when() {
        const assetReservationId = prefix + "_KEPT"
        system(() => {
            const productId = prefix + "_KEPT_PRODUCT"
            make("mantle.product.Product", {productId, productTypeEnumId: "PtAsset", ownerPartyId: "_NA_"})
            const {orderId} = call("mantle.order.OrderServices.create#Order", {vendorPartyId: orgB, customerPartyId: users.none})
            make("mantle.product.asset.Asset", {assetId: assetReservationId, assetTypeEnumId: "AstTpInventory", ownerPartyId: orgA,
                productId})
            make("mantle.product.issuance.AssetReservation", {assetReservationId, assetId: assetReservationId, orderId, productId,
                quantity: 1})
        })
        const read = ids => ids("mantle.product.issuance.AssetReservation", "assetReservationId").filter(id => id === assetReservationId).length
        return {
            keeper: found(users.one, null, read),
            buyer: found(users.other, null, read),
            nobody: found(users.none, null, read)
        }
    },
    then({keeper, buyer, nobody}) {
        keeper == 1 && buyer == 1
        nobody == 0
    }
})

// The filters list the user's facilities by id, so the list has the facility the request made.
feature("a facility and what hangs on it are made in one request, and found in it", {
    when() {
        const facilityId = prefix + "_NEW_SITE"
        return found(users.one, null, () =>
            withConf("artifact-execution-facade/artifact-execution[AT_ENTITY]@write-filters", "refuse", () =>
                ec.transaction.runUseOrBegin(null, "Make a facility", () => {
                    make("mantle.facility.Facility", {facilityId, facilityTypeEnumId: "FcTpWarehouse", ownerPartyId: orgA})
                    make("mantle.facility.FacilityLocation", {facilityId, locationSeqId: "01"})
                    return {
                        facilities: ec.entity.find("mantle.facility.Facility").condition("facilityId", facilityId).count(),
                        locations: ec.entity.find("mantle.facility.FacilityLocation").condition("facilityId", facilityId).count()
                    }
                })
            )
        )
    },
    then({facilities, locations}) {
        facilities == 1
        locations == 1
    }
})

// The host's protected read finds the relying record under the caller's authorization (crates/moqui-core/src/script/host/
// protected.rs): a user whose organization filter hides organization A's invoice reads none of its evidence, whatever the
// script names; its organization's user does, and so does code that disabled authorization.
feature("a protected use of one organization's invoice is read by its users and by system code, never through another's filter", {
    when() {
        const invoiceId = prefix + "_EVIDENCE_A"
        const action = {recordEntityName: "mantle.account.invoice.Invoice", recordId: invoiceId, purpose: "invoice-pdf", audience: "internal"}
        const kept = system(() => {
            make("mantle.account.invoice.Invoice", {invoiceId, fromPartyId: orgA, toPartyId: prefix + "_EXTERNAL",
                statusId: "InvoiceInProcess", currencyUomId: "USD"})
            return ec.resource.protectContent(new Uint8Array([5, 4, 3]), action)
        })
        const readAs = () => {
            try {
                return Array.from(ec.resource.readProtectedContent(kept.contentUseId, action)).join()
            } catch (error) {
                ec.message.clearErrors()
                return String(error.message)
            }
        }
        return {
            own: found(users.one, null, readAs),
            other: found(users.other, null, readAs),
            system: system(readAs)
        }
    },
    then({own, other, system}) {
        own == "5,4,3"
        other.includes("Access denied to protected content")
        system == "5,4,3"
    }
})
