// Purchase requests (impl-purchasing P10; design-purchasing §4, crosscut §3.11, R-PUR-01, R-PUR-06, F3, F4, F5): a requester's
// request of their organization with a line's unit and cost centre, its audit-logged revision and the approval refused once
// the request changed; the requester and another organization refused what is not theirs; the approval through the topic's
// handler making one requirement per line with the organization's role and reserving each line's maximum at the request
// stage, a refusal leaving it submitted; sourcing to one draft purchase order per supplier with the line's cost centre, the
// line with no supplier failing by name, the retry after its supplier is chosen making only its order, another conversion
// refused as already sourced and placeAndApproveOrders refused; the purchase order's approval converting the request's
// commitment (nothing counted twice); completing a partly sourced request with a reason, giving up the rest (P17, F127); a
// cancel releasing the unsourced demand and its commitment; and a project's work item
// completing leaving a purchase request in progress (CX-REQUEST). Standalone: a spec-local organization with its
// accounting configuration and budget, two suppliers, a product, groups and users, with artifact authorization disabled
// (the rules are the services' own permission checks). Run: ./moq test mr-mantle --spec PurchaseRequests
const prefix = "PUR_REQUEST_SPEC"
const org = prefix + "_ORG",
    otherOrg = prefix + "_OTHER_ORG",
    costCenter = prefix + "_CC",
    department = prefix + "_DEPT",
    supplierA = prefix + "_SUP_A",
    supplierB = prefix + "_SUP_B",
    product = prefix + "_PRODUCT",
    since = "2000-01-01T00:00:00Z"
const R = "mantle.request.RequestServices.",
    P = "mantle.order.PurchaseServices.",
    B = "mantle.other.BudgetServices.",
    O = "mantle.order.OrderServices."
const REQUEST = "mantle.request.Request"
const find = (entity, conditions = {}) => ec.entity.find(entity).condition(conditions).disableAuthz()
const one = (entity, conditions) => find(entity, conditions).one()
const revisionOf = orderId => Number(one("mantle.order.OrderHeader", {orderId}).orderRevision)
const rows = (entity, conditions) => Array.from(find(entity, conditions).list())
// the approval decisions of a record of a kind (the one approval model), oldest first
const decisionsOf = (approvalKindEnumId, recordId) =>
    rows("mantle.approval.Approval", {approvalKindEnumId, recordId})
        .flatMap(row => rows("mantle.approval.ApprovalDecision", {approvalId: row.approvalId}))
        .sort((a, b) => Number(a.decisionDate) - Number(b.decisionDate))
const state = {}

// a call as a user: its result with its error text ("" when it succeeds), in its own transaction
function run(username, service, parameters) {
    login(username)
    ec.artifactExecution.disableAuthz()
    ec.message.pushErrors()
    try {
        const out = ec.service.sync().name(service).parameters(parameters).requireNewTransaction(true).call() || {}
        return Object.assign({}, out, {error: ec.message.hasError() ? ec.message.getErrorsString() : ""})
    } catch (error) {
        return {error: String(error.message || error)}
    } finally {
        ec.message.clearErrors()
        ec.message.popErrors()
        login("john.doe")
        ec.artifactExecution.disableAuthz()
    }
}
function user(kind, permissions, organizationPartyId = org) {
    const id = prefix + "_" + kind
    call("create#moqui.security.UserGroup", {userGroupId: id, description: "Purchase request " + kind})
    for (const permission of permissions)
        call("create#moqui.security.UserGroupPermission", {userGroupId: id, userPermissionId: permission, fromDate: since})
    call("create#mantle.party.Party", {partyId: id, partyTypeEnumId: "PtyPerson"})
    call("create#mantle.party.Person", {partyId: id, firstName: "Request", lastName: kind})
    call("create#mantle.party.PartyRelationship", {
        relationshipTypeEnumId: "PrtAgent",
        fromPartyId: id,
        toPartyId: organizationPartyId,
        toRoleTypeId: "OrgInternal",
        fromDate: since
    })
    call("create#moqui.security.UserAccount", {
        userId: id,
        username: id,
        partyId: id,
        currentPassword: "16ac58bbfa332c1c55bd98b53e60720bfa90d394",
        passwordHashType: "SHA",
        timeZone: ec.user.userAccount?.timeZone || "America/Chicago"
    })
    call("create#moqui.security.UserGroupMember", {userId: id, userGroupId: id, fromDate: since})
    return id
}
function organization(partyId, name, roleTypeId, ownerPartyId) {
    call("create#mantle.party.Party", {partyId, partyTypeEnumId: "PtyOrganization", ownerPartyId: ownerPartyId || null})
    call("create#mantle.party.Organization", {partyId, organizationName: name})
    call("create#mantle.party.PartyRole", {partyId, roleTypeId})
}
const statusOf = requestId => one(REQUEST, {requestId}).statusId
const keysOf = requestId =>
    rows("mantle.request.RequestItem", {requestId})
        .map(row => requestId + ":" + row.requestItemSeqId)
        .sort()
// a submitted request of the requester with lines [supplierPartyId, quantity, maximumAmount], the first with the cost centre
function submittedRequest(name, lines) {
    const created = run(state.requester, R + "create#PurchaseRequest", {organizationPartyId: org, requestName: name})
    lines.forEach(([supplierPartyId, quantity, maximumAmount], index) =>
        run(state.requester, R + "store#PurchaseRequestItem", {
            requestId: created.requestId,
            productId: product,
            quantity,
            supplierPartyId,
            maximumAmount,
            costCenterId: index === 0 ? costCenter : null
        })
    )
    run(state.requester, R + "submit#PurchaseRequest", {requestId: created.requestId})
    return created.requestId
}
const approve = requestId => run(state.approver, R + "decide#PurchaseRequestApproval", {requestId})

spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        organization(org, "Purchase Request Spec Org", "OrgInternal")
        organization(otherOrg, "Purchase Request Spec Other Org", "OrgInternal")
        organization(costCenter, "Purchase Request Spec Workshop", "OrgInternal")
        call("create#mantle.party.PartyRelationship", {
            relationshipTypeEnumId: "PrtOrgRollup",
            fromPartyId: costCenter,
            fromRoleTypeId: "OrgInternal",
            toPartyId: org,
            toRoleTypeId: "OrgInternal",
            fromDate: since
        })
        // a People department under the organization (OrgDepartment): a unit, never a cost centre (impl-people P3, F49)
        organization(department, "Purchase Request Spec Department", "OrgDepartment")
        call("create#mantle.party.PartyRelationship", {
            relationshipTypeEnumId: "PrtOrgRollup",
            fromPartyId: department,
            fromRoleTypeId: "OrgDepartment",
            toPartyId: org,
            toRoleTypeId: "OrgInternal",
            fromDate: since
        })
        call("mantle.ledger.LedgerServices.init#PartyAccountingConfiguration", {
            organizationPartyId: org,
            sourcePartyId: "DefaultSettings",
            baseCurrencyUomId: "USD"
        })
        state.yearId = call("mantle.ledger.LedgerServices.get#OrganizationFiscalTimePeriods", {
            organizationPartyId: org,
            filterDate: ec.user.nowTimestamp,
            timePeriodTypeId: "FiscalYear"
        }).timePeriodList[0].timePeriodId
        organization(supplierA, "Request Spec Supplier A", "Supplier", org)
        organization(supplierB, "Request Spec Supplier B", "Supplier", org)
        call("create#mantle.product.Product", {
            productId: product,
            productName: product,
            productTypeEnumId: "PtAsset",
            assetTypeEnumId: "AstTpInventory",
            amountUomId: "OTH_ea",
            ownerPartyId: org,
            statusId: "PrdActive"
        })
        for (const vendorPartyId of [supplierA, supplierB])
            call("create#mantle.product.ProductPrice", {
                productId: product,
                vendorPartyId,
                pricePurposeEnumId: "PppPurchase",
                priceTypeEnumId: "PptCurrent",
                fromDate: since,
                minQuantity: 1,
                price: 10,
                priceUomId: "USD"
            })
        state.account = call("mantle.ledger.InvoiceAutoPostServices.get#InvoiceItemGlAccount", {
            organizationPartyId: org,
            itemTypeEnumId: "ItemProduct",
            productId: product,
            direction: "I"
        }).glAccountId
        state.requester = user("REQUESTER", [])
        state.otherRequester = user("OTHER_REQUESTER", [])
        state.outsider = user("OUTSIDER", [], otherOrg)
        state.buyer = user("BUYER", ["PURCHASE_ORDER_EDIT", "SUPPLIER_PRICE_VIEW"])
        state.approver = user("APPROVER", ["PURCHASE_APPROVE", "PURCHASE_ORDER_APPROVE"])
        state.gl = user("GL", ["BUDGET_EDIT", "ACCOUNTING_VIEW"])
        state.budgetApprover = user("BUDGETAPPROVE", ["BUDGET_APPROVE", "ACCOUNTING_VIEW"])
        // an approved budget on the product's account, so a request's maximum is reserved and a purchase order converts it
        login(state.gl)
        ec.artifactExecution.disableAuthz()
        state.budgetId = call(B + "create#Budget", {timePeriodId: state.yearId, description: "Request spec budget"}).budgetId
        call(B + "store#BudgetItem", {budgetId: state.budgetId, glAccountId: state.account, amount: 100000})
        login(state.budgetApprover)
        ec.artifactExecution.disableAuthz()
        call(B + "change#BudgetState", {budgetId: state.budgetId, action: "approve", recordRevision: call(B + "get#BudgetAmounts", {budgetId: state.budgetId}).recordRevision})
        login("john.doe")
        ec.artifactExecution.disableAuthz()
    },
    cleanupSpec() {
        ec.message.clearErrors()
        login("john.doe")
    }
})

feature(
    "a requester files a request of their organization with a line's unit and cost centre; another organization, another requester's request and a decision on a changed request are refused; the topic's approval makes one requirement per line with the organization's role and reserves the maximum",
    {
        when() {
            const outside = run(state.requester, R + "create#PurchaseRequest", {organizationPartyId: otherOrg, requestName: "X"})
            const created = run(state.requester, R + "create#PurchaseRequest", {
                organizationPartyId: org,
                requestName: "Shop supplies"
            })
            const requestId = created.requestId
            const line = run(state.requester, R + "store#PurchaseRequestItem", {
                requestId,
                productId: product,
                quantity: 4,
                maximumAmount: 50,
                costCenterId: costCenter
            })
            const badCostCenter = run(state.requester, R + "store#PurchaseRequestItem", {
                requestId,
                productId: product,
                quantity: 1,
                costCenterId: otherOrg
            })
            const departmentCostCenter = run(state.requester, R + "store#PurchaseRequestItem", {
                requestId,
                productId: product,
                quantity: 1,
                costCenterId: department
            })
            const otherEdit = run(state.otherRequester, R + "store#PurchaseRequestItem", {
                requestId,
                productId: product,
                quantity: 1
            })
            const outsiderRead = run(state.outsider, R + "get#PurchaseRequestProgress", {requestId})
            const submitted = run(state.requester, R + "submit#PurchaseRequest", {requestId})
            const notified = rows("moqui.security.user.NotificationMessage", {
                topic: "PurchaseRequestApproval",
                recordId: requestId
            })
            const requesterDecides = run(state.requester, R + "decide#PurchaseRequestApproval", {requestId})
            // the requester changes the quantity: a new revision, so a decision on the reviewed one is refused
            const changed = run(state.requester, R + "store#PurchaseRequestItem", {
                requestId,
                requestItemSeqId: line.requestItemSeqId,
                quantity: 5,
                changeReason: "One more"
            })
            // so does the most to pay for the line
            const limit = run(state.requester, R + "store#PurchaseRequestItem", {
                requestId,
                requestItemSeqId: line.requestItemSeqId,
                maximumAmount: 60
            })
            const stale = run(state.approver, R + "decide#PurchaseRequestApproval", {
                requestId,
                sourceRevision: submitted.sourceRevision
            })
            const refusedNoReason = run(state.approver, R + "decide#PurchaseRequestApproval", {requestId, decision: "refuse"})
            // the approval through the topic's handler, at the revision of the newest message
            const message = rows("moqui.security.user.NotificationMessage", {
                topic: "PurchaseRequestApproval",
                recordId: requestId
            })
                .map(row => JSON.parse(row.messageJson || "{}"))
                .sort((a, b) => Number(b.sourceRevision) - Number(a.sourceRevision))[0]
            const approved = run(state.approver, P + "approve#PurchaseSource", {
                recordEntityName: REQUEST,
                recordId: requestId,
                message
            })
            const item = one("mantle.request.RequestItem", {requestId, requestItemSeqId: line.requestItemSeqId})
            // the buyer of an approved line sends it as it is with its cost centre
            const bought = run(state.buyer, R + "store#PurchaseRequestItem", {
                requestId,
                requestItemSeqId: line.requestItemSeqId,
                productId: product,
                description: item.description,
                quantity: 5,
                quantityUomId: item.quantityUomId,
                requiredByDate: item.requiredByDate,
                maximumAmount: 60,
                costCenterId: costCenter
            })
            const audit = rows("moqui.entity.EntityAuditLog", {
                changedEntityName: "mantle.request.RequestItem",
                pkPrimaryValue: requestId,
                changedFieldName: "quantity"
            })
            const link = rows("mantle.request.requirement.RequirementRequestItem", {requestId})
            const requirement = link.length
                ? one("mantle.request.requirement.Requirement", {requirementId: link[0].requirementId})
                : {}
            const requirementParty = link.length
                ? rows("mantle.request.requirement.RequirementParty", {requirementId: link[0].requirementId})
                : []
            const reserved = rows("mantle.other.budget.BudgetCommitment", {recordId: requestId, stageEnumId: "BcsRequest"})
            const progress = run(state.requester, R + "get#PurchaseRequestProgress", {requestId}).progress || {}
            return {
                outside,
                created,
                line,
                badCostCenter,
                departmentCostCenter,
                otherEdit,
                outsiderRead,
                submitted,
                notified,
                requesterDecides,
                changed,
                limit,
                stale,
                refusedNoReason,
                approved,
                item,
                bought,
                audit,
                link,
                requirement,
                requirementParty,
                reserved,
                progress,
                status: statusOf(requestId)
            }
        },
        then(r) {
            r.outside.error.includes("RECORD_UNAVAILABLE")
            r.created.error == ""
            r.line.error == ""
            r.badCostCenter.error.includes("COST_CENTER_INVALID")
            r.departmentCostCenter.error.includes("COST_CENTER_INVALID")
            r.otherEdit.error.includes("PERMISSION_DENIED")
            r.outsiderRead.error.includes("RECORD_UNAVAILABLE")
            r.submitted.statusId == "ReqSubmitted"
            r.submitted.sourceRevision > 0
            r.notified.length >= 1
            r.requesterDecides.error.includes("PERMISSION_DENIED")
            r.changed.error == ""
            r.changed.sourceRevision > r.submitted.sourceRevision
            r.limit.sourceRevision > r.changed.sourceRevision
            r.stale.error.includes("STALE_REVISION")
            r.refusedNoReason.error.includes("REASON_REQUIRED")
            r.approved.error == ""
            r.item.quantityUomId == "OTH_ea"
            r.item.costCenterId == costCenter
            r.bought.error == ""
            r.audit.some(row => row.changeReason == "One more")
            r.link.length == 1
            r.requirement.statusId == "RqmtStApproved"
            r.requirement.requirementTypeEnumId == "RqTpProduct"
            r.requirement.quantity.toNumber() == 5
            r.requirement.quantityUomId == "OTH_ea"
            r.requirement.organizationPartyId == org && !r.requirementParty.some(row => row.roleTypeId == "OrgInternal")
            r.reserved.length == 1
            r.reserved[0].amount.toNumber() == 60
            r.reserved[0].statusId == "BcReserved"
            r.status == "ReqInProgress"
            r.progress.approval.stateText == "Approved"
            r.progress.itemRows[0].remainingText == "5"
        }
    }
)

feature("a refusal leaves the request submitted with the refused decision; its approvers are told the line with no amount", {
    when() {
        const requestId = submittedRequest("Refused supplies", [[supplierA, 2, null]])
        const unpriced = run(state.approver, R + "get#PurchaseRequestProgress", {requestId}).progress?.approval?.unpricedText
        const message =
            rows("moqui.security.user.NotificationMessage", {topic: "PurchaseRequestApproval", recordId: requestId}).map(row =>
                JSON.parse(row.messageJson || "{}")
            )[0] || {}
        const refused = run(state.approver, R + "decide#PurchaseRequestApproval", {
            requestId,
            decision: "refuse",
            reason: "Use stock"
        })
        const decision = decisionsOf("PasRequest", requestId)[0] || {}
        return {refused, decision, unpriced, message, status: statusOf(requestId)}
    },
    then(r) {
        r.unpriced == "Line 01 with no amount"
        String(r.message.amountText).includes("line 01 with no amount")
        r.refused.error == ""
        r.decision.decisionEnumId == "AdrRefused"
        r.status == "ReqSubmitted"
    }
})

feature("a buyer who changes a submitted request is one of its authors and another person approves it; one who corrects a draft may approve", {
    when() {
        const buyer = user("BUYER_APPROVER", ["PURCHASE_ORDER_EDIT", "PURCHASE_APPROVE"])
        const change = (requestId, quantity) =>
            run(buyer, R + "store#PurchaseRequestItem", {requestId, requestItemSeqId: "01", quantity})
        const decide = (userId, requestId) => run(userId, R + "decide#PurchaseRequestApproval", {requestId})
        const revisedId = submittedRequest("Revised supplies", [[supplierA, 2, 20]])
        // a line sent as it is changes nothing
        const same = change(revisedId, 2)
        const beforeChange = rows("mantle.approval.ApprovalContributor", {recordEntityName: REQUEST, recordId: revisedId}).length
        const changed = change(revisedId, 3)
        const own = decide(buyer, revisedId)
        const other = decide(state.approver, revisedId)
        const {requestId} = run(state.requester, R + "create#PurchaseRequest", {organizationPartyId: org, requestName: "Draft supplies"})
        run(state.requester, R + "store#PurchaseRequestItem", {requestId, productId: product, quantity: 1, maximumAmount: 10})
        const corrected = change(requestId, 2)
        run(state.requester, R + "submit#PurchaseRequest", {requestId})
        return {same, beforeChange, changed, own, other, corrected, ofDraft: decide(buyer, requestId)}
    },
    then(r) {
        r.same.error == "" && r.beforeChange == 0
        r.changed.error == ""
        r.own.error.includes("SELF_APPROVAL")
        r.other.error == "" && r.other.statusId == "ReqInProgress"
        r.corrected.error == ""
        r.ofDraft.error == "" && r.ofDraft.statusId == "ReqInProgress"
    }
})

feature(
    "sourcing makes one draft order per supplier with the line's cost centre and names the line with no supplier; the retry after its supplier is chosen makes only its order; another conversion is refused as already sourced; nothing is placed",
    {
        when() {
            const requestId = submittedRequest("Three lines", [
                [supplierA, 3, 40],
                [supplierB, 2, null],
                [null, 1, null]
            ])
            approve(requestId)
            state.sourcedRequestId = requestId
            const keys = keysOf(requestId)
            const requester = run(state.requester, R + "convert#PurchaseSourcing", {
                requestItemKeys: keys,
                operationKey: "spec-src-1"
            })
            const placing = run(state.buyer, R + "convert#PurchaseSourcing", {
                requestItemKeys: keys,
                operationKey: "spec-src-0",
                placeAndApproveOrders: "true"
            })
            const preview = run(state.buyer, R + "preview#PurchaseSourcing", {requestItemKeys: keys})
            const first = run(state.buyer, R + "convert#PurchaseSourcing", {requestItemKeys: keys, operationKey: "spec-src-1"})
            // the buyer chooses the third line's supplier, and retries the same operation
            run(state.buyer, R + "store#PurchaseRequestItem", {
                requestId,
                requestItemSeqId: keys[2].split(":")[1],
                supplierPartyId: supplierB
            })
            const retry = run(state.buyer, R + "convert#PurchaseSourcing", {requestItemKeys: keys, operationKey: "spec-src-1"})
            const again = run(state.buyer, R + "convert#PurchaseSourcing", {requestItemKeys: keys, operationKey: "spec-src-2"})
            const created = (first.results || []).filter(row => row.resultStatus == "CREATED")
            const orderA = created.find(row => row.supplierPartyId == supplierA)?.orderId
            const lineA = orderA ? rows("mantle.order.OrderItem", {orderId: orderA})[0] : {}
            const supply = rows("mantle.request.requirement.RequirementSupply", {requestId})
            const orderStatuses = [
                ...new Set(supply.map(row => one("mantle.order.OrderHeader", {orderId: row.orderId}).statusId))
            ]
            return {requester, placing, preview, first, retry, again, created, lineA, supply, orderStatuses}
        },
        then(r) {
            r.requester.error.includes("PERMISSION_DENIED")
            r.placing.error.includes("PLACE_NOT_ALLOWED")
            r.preview.groupRows.filter(row => row.resultStatus == "READY").length == 2
            r.preview.groupRows.some(row => row.errorCode == "MISSING_SUPPLIER" && row.retryable)
            r.first.createdCount == 2
            r.first.failedCount == 1
            r.first.results.some(row => row.errorCode == "MISSING_SUPPLIER")
            r.lineA.costCenterId == costCenter
            r.lineA.quantity.toNumber() == 3
            r.retry.createdCount == 1
            r.retry.existingCount == 2
            r.retry.failedCount == 0
            r.again.createdCount == 0
            r.again.results.every(row => row.errorCode == "ALREADY_SOURCED" && !row.retryable)
            r.supply.length == 3
            r.orderStatuses.join(",") == "OrderOpen"
        }
    }
)

feature("approving a sourced purchase order converts the request's commitment, so the amount is not counted twice", {
    when() {
        const requestId = state.sourcedRequestId
        const link = rows("mantle.request.RequestItemOrder", {requestId, requestItemSeqId: "01"})[0]
        const orderId = link.orderId
        const before = rows("mantle.other.budget.BudgetCommitment", {recordId: requestId, stageEnumId: "BcsRequest"})
        run(state.buyer, P + "place#PurchaseOrder", {orderId})
        const decided = run(state.approver, P + "decide#PurchaseApproval", {orderId, orderRevision: revisionOf(orderId)})
        const order = rows("mantle.other.budget.BudgetCommitment", {recordId: orderId, stageEnumId: "BcsOrder"})
        const parent = one("mantle.other.budget.BudgetCommitment", {budgetCommitmentId: before[0]?.budgetCommitmentId})
        // one of the three cancelled, which leaves 2 on the line
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        call("mantle.order.OrderServices.cancel#OrderItem", {
            orderId,
            orderItemSeqId: link.orderItemSeqId,
            cancelQuantity: 1
        })
        // a revision raising the line to the request's maximum (4 at 10): the new revision converts the request's remainder
        // and replaces the first order commitment, so 40 is held, not the request's 10 beside it (F-P10-6)
        run(state.buyer, O + "start#PurchaseRevision", {orderId, reason: "One more"})
        const applied = run(state.buyer, O + "apply#PurchaseRevision", {
            orderId,
            itemChanges: [{orderItemSeqId: link.orderItemSeqId, quantity: 4}],
            reason: "One more"
        })
        const revised = run(state.approver, P + "decide#PurchaseApproval", {orderId, orderRevision: revisionOf(orderId)})
        const after = rows("mantle.other.budget.BudgetCommitment", {recordId: orderId, stageEnumId: "BcsOrder"})
        const open = [
            ...rows("mantle.other.budget.BudgetCommitment", {recordId: requestId, stageEnumId: "BcsRequest"}),
            ...after
        ].filter(row => row.statusId == "BcReserved")
        const opened = open.reduce((total, row) => {
            const passed = after
                .filter(child => child.convertedFromId == row.budgetCommitmentId && child.statusId != "BcBlocked")
                .reduce((sum, child) => sum + child.amount.toNumber(), 0)
            return total + Math.max(0, row.amount.toNumber() - passed)
        }, 0)
        const orderedText = run(state.buyer, R + "get#PurchaseRequestProgress", {requestId}).progress?.itemRows.find(
            row => row.requestItemSeqId == "01"
        )?.orderedText
        return {before, decided, order, parent, applied, revised, after, opened, orderedText}
    },
    then(r) {
        r.orderedText == "4"
        r.before.length == 1
        r.decided.error == ""
        r.decided.statusId == "OrderApproved"
        r.order.length == 1
        r.order[0].convertedFromId == r.before[0].budgetCommitmentId
        r.order[0].amount.toNumber() == 30
        r.parent.statusId == "BcReserved"
        r.applied.error == ""
        r.revised.error == ""
        r.after.find(row => row.budgetCommitmentId == r.order[0].budgetCommitmentId).statusId == "BcReleased"
        r.after.some(
            row =>
                row.statusId == "BcReserved" &&
                row.amount.toNumber() == 40 &&
                row.convertedFromId == r.before[0].budgetCommitmentId
        )
        r.opened == 40
    }
})

// F127 (P17): a request sourced below its maximum completes with a reason, giving up the rest of its line and the request
// stage's commitment; one with nothing sourced is refused (cancel it), and a completed request is closed
feature("completing a partly sourced request needs a reason and releases the unsourced rest and its commitment", {
    when() {
        const requestId = submittedRequest("Completed supplies", [[supplierA, 5, 50]])
        approve(requestId)
        const nothing = run(state.buyer, R + "complete#PurchaseRequest", {requestId, reason: "Spec"})
        const sourced = run(state.buyer, R + "convert#PurchaseSourcing", {
            lines: [{requestId, requestItemSeqId: "01", quantity: 3}],
            operationKey: "spec-complete-1"
        })
        const canComplete = run(state.buyer, R + "get#PurchaseRequestProgress", {requestId}).progress?.canComplete
        const noReason = run(state.buyer, R + "complete#PurchaseRequest", {requestId})
        const completed = run(state.requester, R + "complete#PurchaseRequest", {requestId, reason: "Two are enough"})
        const again = run(state.buyer, R + "complete#PurchaseRequest", {requestId, reason: "Spec"})
        // the status given on the request's own form completes it the same way
        const byFormId = submittedRequest("Completed on its form", [[supplierA, 2, 20]])
        approve(byFormId)
        run(state.buyer, R + "convert#PurchaseSourcing", {
            lines: [{requestId: byFormId, requestItemSeqId: "01", quantity: 1}],
            operationKey: "spec-complete-2"
        })
        const byForm = {
            done: run(state.requester, R + "update#Request", {requestId: byFormId, statusId: "ReqCompleted"}),
            status: statusOf(byFormId),
            commitments: rows("mantle.other.budget.BudgetCommitment", {recordId: byFormId, stageEnumId: "BcsRequest"})
        }
        const requirementId = rows("mantle.request.requirement.RequirementRequestItem", {requestId})[0].requirementId
        return {
            nothing,
            sourced,
            canComplete,
            noReason,
            completed,
            again,
            byForm,
            status: statusOf(requestId),
            requirement: one("mantle.request.requirement.Requirement", {requirementId}),
            commitments: rows("mantle.other.budget.BudgetCommitment", {recordId: requestId, stageEnumId: "BcsRequest"}),
            orders: rows("mantle.request.RequestItemOrder", {requestId}).map(
                row => one("mantle.order.OrderHeader", {orderId: row.orderId}).statusId
            )
        }
    },
    then(r) {
        r.nothing.error.includes("NOTHING_SOURCED")
        r.sourced.createdCount == 1
        r.canComplete == true
        r.noReason.error.includes("REASON_REQUIRED")
        r.noReason.error.includes("line 01")
        r.completed.error == ""
        r.completed.shortItemSeqIds == ["01"]
        r.status == "ReqCompleted"
        r.requirement.statusId == "RqmtStOrdered"
        r.requirement.quantity.toNumber() == 3
        r.commitments.length == 1
        r.commitments.every(row => row.statusId == "BcReleased")
        r.completed.releasedCount == 1
        r.again.error.includes("REQUEST_CLOSED")
        r.byForm.done.error == "" && r.byForm.status == "ReqCompleted"
        r.byForm.commitments.length == 1 && r.byForm.commitments[0].statusId == "BcReleased"
        r.orders == ["OrderOpen"]
    }
})

feature("a cancel releases the unsourced demand and its commitment, and names the orders made from the request", {
    when() {
        const requestId = submittedRequest("Cancelled supplies", [[supplierA, 2, 25]])
        approve(requestId)
        const requirementId = rows("mantle.request.requirement.RequirementRequestItem", {requestId})[0].requirementId
        const noReason = run(state.requester, R + "cancel#PurchaseRequest", {requestId})
        const cancelled = run(state.requester, R + "cancel#PurchaseRequest", {requestId, reason: "Project dropped"})
        const commitments = rows("mantle.other.budget.BudgetCommitment", {recordId: requestId})
        const sourcedCancel = run(state.buyer, R + "cancel#PurchaseRequest", {requestId: state.sourcedRequestId, reason: "Spec"})
        return {
            noReason,
            cancelled,
            requirement: one("mantle.request.requirement.Requirement", {requirementId}),
            commitments,
            sourcedCancel,
            status: statusOf(requestId)
        }
    },
    then(r) {
        r.noReason.error.includes("REASON_REQUIRED")
        r.cancelled.error == ""
        r.status == "ReqCancelled"
        r.requirement.statusId == "RqmtStRejected"
        r.commitments.every(row => row.statusId == "BcReleased")
        r.cancelled.releasedCount == 1
        r.sourcedCancel.orderIds.length == 3
    }
})

// What the general request pages (mr-marble) ask here: requirePeople of a party, and a line saved with its form's whole row.
feature("a purchase request's people change by its requester or a buyer until it is approved; then a buyer still gives its assignee and a line's supplier", {
    when() {
        const people = (username, requestId, roleTypeId, newPartyId = null) => {
            login(username)
            try {
                ec.resource.script("component://mr-mantle/service/mantle/request/PurchaseRequests.js")
                    .requirePeople({requestId, roleTypeId, newPartyId})
                return ""
            } catch (error) {
                return String(error.message || error)
            } finally {
                login("john.doe")
                ec.artifactExecution.disableAuthz()
            }
        }
        const requestId = submittedRequest("Chairs", [[supplierA, 4, 60]])
        const open = [
            people(state.requester, requestId, "Approver"),
            people(state.buyer, requestId, "Assignee", state.buyer),
            people(state.otherRequester, requestId, "Assignee", state.otherRequester)
        ]
        approve(requestId)
        const line = one("mantle.request.RequestItem", {requestId})
        const row = {requestId, requestItemSeqId: line.requestItemSeqId, productId: line.productId, quantity: "4", maximumAmount: "60.00",
            description: line.description, requiredByDate: line.requiredByDate}
        const supplier = run(state.buyer, R + "store#PurchaseRequestItem", {...row, supplierPartyId: supplierB})
        const more = run(state.buyer, R + "store#PurchaseRequestItem", {...row, quantity: "9"})
        return {
            open,
            fixed: people(state.requester, requestId, "Approver"),
            assigned: people(state.buyer, requestId, "Assignee", state.buyer),
            supplier,
            more,
            stored: one("mantle.request.RequestItem", {requestId})
        }
    },
    then(r) {
        r.open[0] == "" && r.open[1] == ""
        r.open[2].includes("PERMISSION_DENIED")
        r.fixed.includes("REQUEST_CLOSED")
        r.assigned == ""
        r.supplier.error == "" && r.stored.supplierPartyId == supplierB
        r.more.error.includes("REQUEST_APPROVED") && r.stored.quantity.toNumber() == 4
    }
})

feature("the general request services give a purchase request its assignee by the same rule, an approved one too until it is closed", {
    when() {
        const requestId = submittedRequest("Lamps", [[supplierA, 2, 30]])
        approve(requestId)
        const assignees = () =>
            rows("mantle.request.RequestParty", {requestId, roleTypeId: "Assignee"})
                .filter(row => row.thruDate == null)
                .map(row => row.partyId)
        const give = (username, name, fields) => run(username, R + name, Object.assign({requestId}, fields)).error
        const byRequester = give(state.requester, "update#Request", {assignToPartyId: state.requester})
        const first = assignees()
        const byBuyer = give(state.buyer, "replace#RequestParty", {roleTypeId: "Assignee", newPartyId: state.buyer})
        const second = assignees()
        const byAnother = give(state.otherRequester, "replace#RequestParty", {roleTypeId: "Assignee", newPartyId: state.otherRequester})
        const third = assignees()
        // named again, the one who alone holds the role is no change; beside another assignee the buyer ends the other's role
        const again = give(state.otherRequester, "replace#RequestParty", {roleTypeId: "Assignee", newPartyId: state.buyer})
        call("create#mantle.request.RequestParty", {requestId, roleTypeId: "Assignee", partyId: state.requester, fromDate: ec.user.nowTimestamp})
        const both = assignees().length
        const byItsBuyer = give(state.buyer, "replace#RequestParty", {roleTypeId: "Assignee", newPartyId: state.buyer})
        const fourth = assignees()
        const period = rows("mantle.request.RequestParty", {requestId, roleTypeId: "Assignee"}).find(row => row.thruDate == null)
        const ended = give(state.buyer, "end#RequestPartyPeriod", {requestPartyId: period.requestPartyId})
        return {byRequester, first, byBuyer, second, byAnother, third, again, both, byItsBuyer, fourth, ended, last: assignees()}
    },
    then(r) {
        r.byRequester == "" && r.first == [state.requester]
        r.byBuyer == "" && r.second == [state.buyer]
        r.byAnother.includes("PERMISSION_DENIED") && r.third == [state.buyer]
        r.again == ""
        r.both == 2 && r.byItsBuyer == "" && r.fourth == [state.buyer]
        r.ended == "" && r.last == []
    }
})

feature("the general request services file, name, submit and cancel a purchase request for its requester; its approval is its approvers'", {
    when() {
        // the services granted to both, as an app grants them
        const authz = prefix + "_UPDATE"
        call("create#moqui.security.ArtifactGroup", {artifactGroupId: authz, description: "Spec request update"})
        for (const name of ["create#Request", "update#Request"])
            call("create#moqui.security.ArtifactGroupMember", {
                artifactGroupId: authz,
                artifactName: R + name,
                artifactTypeEnumId: "AT_SERVICE",
                inheritAuthz: "Y"
            })
        for (const userGroupId of [state.requester, state.approver])
            call("create#moqui.security.ArtifactAuthz", {
                userGroupId,
                artifactGroupId: authz,
                authzTypeEnumId: "AUTHZT_ALWAYS",
                authzActionEnumId: "AUTHZA_ALL"
            })
        const requestId = run(state.requester, R + "create#PurchaseRequest", {organizationPartyId: org, requestName: "Parts"}).requestId
        const ask = (user, name, fields) => {
            login(user)
            ec.artifactExecution.enableAuthz()
            try {
                ec.service.sync().name(R + name).parameters(fields).call()
                return ec.message.hasError() ? ec.message.getErrorsString() : ""
            } catch (error) {
                return String(error.message || error)
            } finally {
                ec.message.clearErrors()
                login("john.doe")
                ec.artifactExecution.disableAuthz()
            }
        }
        const update = (user, fields) => ask(user, "update#Request", Object.assign({requestId}, fields))
        const file = (user, requestName, statusId) =>
            ask(user, "create#Request", {requestTypeEnumId: "RqtPurchase", organizationPartyId: org, requestName, statusId})
        const filed = [
            file(state.requester, "Toner", "ReqSubmitted"),
            file(state.requester, "Toner in progress", "ReqInProgress"),
            file(state.approver, "Paper in progress", "ReqInProgress")
        ]
        const filedStatuses = ["Toner", "Toner in progress", "Paper in progress"].map(
            requestName => one(REQUEST, {requestName, organizationPartyId: org})?.statusId || "none"
        )
        const named = update(state.requester, {requestName: "Spare parts", statusId: "ReqSubmitted"})
        const started = update(state.requester, {statusId: "ReqInProgress"})
        const row = one(REQUEST, {requestId})
        const approved = update(state.approver, {statusId: "ReqInProgress"})
        const approvedStatus = statusOf(requestId)
        // the approval is not taken back by clearing the status
        const blanked = update(state.requester, {statusId: ""})
        const blankedStatus = statusOf(requestId)
        const cancelled = update(state.requester, {statusId: "ReqCancelled"})
        // one In Progress with no demand or budget (bought outside the system) is completed on its form as any request is
        const outsideId = one(REQUEST, {requestName: "Paper in progress", organizationPartyId: org}).requestId
        const outside = {done: ask(state.requester, "update#Request", {requestId: outsideId, statusId: "ReqCompleted"}), status: statusOf(outsideId)}
        // an approved request with its demand: its currency stays, its name may change, and its cancel lets the demand go
        const heldId = submittedRequest("Held supplies", [[supplierA, 2, 25]])
        approve(heldId)
        const requirementId = rows("mantle.request.requirement.RequirementRequestItem", {requestId: heldId})[0].requirementId
        const change = fields => ask(state.requester, "update#Request", Object.assign({requestId: heldId}, fields))
        const held = {
            currency: change({currencyUomId: "EUR"}),
            renamed: change({requestName: "Held supplies, spring"}),
            row: one(REQUEST, {requestId: heldId}),
            cancelled: change({statusId: "ReqCancelled", changeReason: "Not needed this spring"}),
            status: null
        }
        Object.assign(held, {
            status: statusOf(heldId),
            requirement: one("mantle.request.requirement.Requirement", {requirementId}),
            commitments: rows("mantle.other.budget.BudgetCommitment", {recordId: heldId})
        })
        return {
            filed,
            filedStatuses,
            named,
            started,
            row,
            approved,
            approvedStatus,
            blanked,
            blankedStatus,
            cancelled,
            outside,
            status: statusOf(requestId),
            held
        }
    },
    then(r) {
        r.filed[0] == ""
        r.filed[1].includes("is approved by those who approve requests of its type")
        r.filed[2] == ""
        r.filedStatuses == ["ReqSubmitted", "none", "ReqInProgress"]
        r.outside.done == "" && r.outside.status == "ReqCompleted"
        r.named == ""
        r.started.includes("is approved by those who approve requests of its type")
        r.row.requestName == "Spare parts"
        r.row.statusId == "ReqSubmitted"
        r.row.filedByPartyId == state.requester
        r.approved == ""
        r.approvedStatus == "ReqInProgress"
        r.blanked.includes("is approved by those who approve requests of its type")
        r.blankedStatus == "ReqInProgress"
        r.cancelled == ""
        r.status == "ReqCancelled"
        r.held.currency.includes("REQUEST_CLOSED")
        r.held.renamed == "" && r.held.row.requestName == "Held supplies, spring" && r.held.row.currencyUomId != "EUR"
        r.held.cancelled == "" && r.held.status == "ReqCancelled"
        r.held.requirement.statusId == "RqmtStRejected"
        r.held.commitments.length > 0 && r.held.commitments.every(row => row.statusId == "BcReleased")
    }
})

feature(
    "a project's work item linked to a purchase request completes and the request stays in progress, while a Purchase-type project request with no organization completes (CX-REQUEST)",
    {
        when() {
            call("mantle.work.ProjectServices.create#Project", {
                workEffortId: "PURREQP",
                workEffortName: "Purchase request project",
                visibilityEnumId: "WevWorkGroup",
                assignToPartyId: "EX_JOHN_DOE",
                assignRoleTypeId: "ProjectManager"
            })
            call("mantle.work.ProjectServices.store#ProjectProfile", {workEffortId: "PURREQP", modules: "requests"})
            const created = run(state.requester, R + "create#PurchaseRequest", {
                organizationPartyId: org,
                requestName: "Project supplies",
                rootWorkEffortId: "PURREQP"
            })
            run(state.requester, R + "store#PurchaseRequestItem", {requestId: created.requestId, productId: product, quantity: 1})
            run(state.requester, R + "submit#PurchaseRequest", {requestId: created.requestId})
            approve(created.requestId)
            const task = call(R + "make#RequestWorkItem", {
                requestId: created.requestId,
                workEffortName: "Fit the parts"
            }).workEffortId
            call("mantle.work.TaskServices.set#TaskStatus", {workEffortId: task, statusId: "WeInProgress"})
            call("mantle.work.TaskServices.set#TaskStatus", {workEffortId: task, statusId: "WeComplete"})
            // a Purchase-type request of the project with no organization (Commons' or Projects' own) follows its work as before
            const plain = call(R + "create#Request", {
                requestName: "Plain purchase",
                requestTypeEnumId: "RqtPurchase",
                rootWorkEffortId: "PURREQP",
                statusId: "ReqSubmitted"
            }).requestId
            const plainTask = call(R + "make#RequestWorkItem", {requestId: plain, workEffortName: "Buy it"}).workEffortId
            call("mantle.work.TaskServices.set#TaskStatus", {workEffortId: plainTask, statusId: "WeInProgress"})
            call("mantle.work.TaskServices.set#TaskStatus", {workEffortId: plainTask, statusId: "WeComplete"})
            return {status: statusOf(created.requestId), plainStatus: statusOf(plain)}
        },
        then(r) {
            r.status == "ReqInProgress"
            r.plainStatus == "ReqCompleted"
        }
    }
)
